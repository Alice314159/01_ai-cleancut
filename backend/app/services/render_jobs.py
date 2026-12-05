"""
后台生成成片：接口立即返回任务，前端按进度显示；长录音不再卡在一个 HTTP 请求里，
页面刷新或离开再回来也能接着看进度。实际剪接仍由 rendering.render_session 完成，
结果照旧在最后一步原子发布，失败时原有成片保留。
"""
import logging
from pathlib import Path
import shutil
import threading
import time

from sqlalchemy import text

from app import db as db_module
from app.models import RenderJob
from app.services import rendering, storage, transcription

logger = logging.getLogger(__name__)

ACTIVE_STATUSES = ("QUEUED", "RUNNING")
# 各阶段在总进度里所占的区间（有 / 无响度标准化）
_RANGES = {
    True: {"decode": (0.0, 0.35), "cut": (0.35, 0.8), "loudness": (0.8, 0.97), "publish": (0.97, 1.0)},
    False: {"decode": (0.0, 0.4), "cut": (0.4, 0.97), "loudness": (0.97, 0.97), "publish": (0.97, 1.0)},
}
_PROGRESS_INTERVAL_S = 0.25


class RenderJobError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


def check_inputs(db, session_id: str) -> None:
    """不解码就能发现的问题（未决策项、保护冲突、重录缺失…）当场报错，不建任务。"""
    try:
        session = rendering.validate_session(db, session_id)
        rendering.render_source(db, session_id)
        decisions = rendering.decision_snapshot(db, session_id)
        cuts = rendering.accepted_cuts(decisions, session.total_duration_ms)
        rendering.accepted_replacements(db, session_id, decisions, cuts, session.total_duration_ms)
    except rendering.RenderConflict as exc:
        raise RenderJobError(409, str(exc)) from exc
    except rendering.RenderInputError as exc:
        raise RenderJobError(422, str(exc)) from exc


def enqueue(db, session_id: str, smooth_cuts: bool, loudness_target: str | None) -> tuple[RenderJob, bool]:
    """返回 (任务, 是否新建)。同一会话已有进行中的任务时直接返回它。"""
    db.rollback()
    db.execute(text("BEGIN IMMEDIATE"))
    running = db.query(RenderJob).filter_by(session_id=session_id).filter(RenderJob.status.in_(ACTIVE_STATUSES)).first()
    if running:
        db.commit()
        return running, False
    try:
        check_inputs(db, session_id)
    except RenderJobError:
        db.rollback()
        raise
    job = RenderJob(session_id=session_id, smooth_cuts=smooth_cuts, loudness_target=loudness_target)
    db.add(job)
    db.commit()
    db.refresh(job)
    return job, True


def latest(db, session_id: str) -> RenderJob | None:
    return db.query(RenderJob).filter_by(session_id=session_id).order_by(
        RenderJob.created_at_ns.desc(), RenderJob.id.desc()).first()


def _reporter(job_id: str, with_loudness: bool):
    ranges = _RANGES[with_loudness]
    state = {"stage": None, "value": -1.0, "at": 0.0}

    def report(stage: str, fraction: float) -> None:
        low, high = ranges[stage]
        value = round(low + (high - low) * max(0.0, min(1.0, fraction)), 3)
        now = time.monotonic()
        if stage == state["stage"] and (value - state["value"] < 0.01 or now - state["at"] < _PROGRESS_INTERVAL_S):
            return
        state.update(stage=stage, value=value, at=now)
        with db_module.SessionLocal() as db:
            db.query(RenderJob).filter_by(id=job_id, status="RUNNING").update(
                {RenderJob.stage: stage, RenderJob.progress: value}, synchronize_session=False)
            db.commit()

    return report


def _finish(job_id: str, **fields) -> None:
    with db_module.SessionLocal() as db:
        db.query(RenderJob).filter_by(id=job_id, status="RUNNING").update(
            {getattr(RenderJob, k): v for k, v in fields.items()}, synchronize_session=False)
        db.commit()


def run(job_id: str) -> None:
    """在工作线程里执行。"""
    with db_module.SessionLocal() as db:
        db.rollback()
        db.execute(text("BEGIN IMMEDIATE"))
        job = db.get(RenderJob, job_id)
        if job is None or job.status != "QUEUED":
            db.rollback()
            return
        job.status, job.stage, job.progress = "RUNNING", "decode", 0.0
        session_id, smooth, target = job.session_id, job.smooth_cuts, job.loudness_target
        db.commit()
    try:
        with db_module.SessionLocal() as db:
            output = rendering.render_session(db, session_id, smooth_cuts=smooth, loudness_target=target,
                                              progress=_reporter(job_id, bool(target)))
            version_id = output.version_id
            needs_transcript = any(d["action"] == "REPLACE_AUDIO" and d["accepted"] for d in output.decisions)
    except rendering.RenderConflict as exc:
        _finish(job_id, status="FAILED", error_code=409, error_message=str(exc))
        return
    except rendering.RenderInputError as exc:
        _finish(job_id, status="FAILED", error_code=422, error_message=str(exc))
        return
    except OSError:
        logger.exception("成片写入失败：%s", job_id)
        _finish(job_id, status="FAILED", error_code=500, error_message="成片文件写入失败，原有版本已保留")
        return
    except Exception as exc:  # noqa: BLE001
        logger.exception("生成成片失败：%s", job_id)
        _finish(job_id, status="FAILED", error_code=500, error_message=f"生成成片失败：{str(exc)[:300]}")
        return
    _finish(job_id, status="COMPLETED", stage="done", progress=1.0, output_version_id=version_id)
    if needs_transcript and transcription.dependency_available():
        # 含重录的成片需要重新识别文字，和同步接口的行为一致
        from app.services import render_transcription
        with db_module.SessionLocal() as db:
            queued, started = render_transcription.enqueue(db, session_id, version_id)
            queued_id = queued.id
        if started:
            threading.Thread(target=render_transcription.run, args=(queued_id,), daemon=True).start()


def _remove_partial_files(session_id: str) -> None:
    """被杀掉的渲染留下的临时目录和未发布的成片文件。已发布的成片都登记在 AudioVersion 里。"""
    from app.models import AudioVersion

    folder = Path(storage.session_dir(session_id))
    for temp in list(folder.glob(".render-*")) + list(folder.glob(".retake-render-*")):
        shutil.rmtree(temp, ignore_errors=True)
    with db_module.SessionLocal() as db:
        published = {name for (name,) in db.query(AudioVersion.filename).filter_by(session_id=session_id).all()}
    for path in folder.glob("master_*.wav"):
        if path.name not in published:
            path.unlink(missing_ok=True)


def recover_interrupted() -> list[str]:
    """启动时：中断的任务标记失败、清理残留文件，未超过续跑上限的另建新任务，返回新任务 id。"""
    resumed = []
    sessions = set()
    with db_module.SessionLocal() as db:
        for job in db.query(RenderJob).filter(RenderJob.status.in_(ACTIVE_STATUSES)).all():
            job.status = "FAILED"
            job.error_code = 500
            sessions.add(job.session_id)
            if job.resume_count < transcription.MAX_RESUMES:
                job.error_message = "服务重启中断了生成成片，已自动重新开始。"
                clone = RenderJob(session_id=job.session_id, smooth_cuts=job.smooth_cuts,
                                  loudness_target=job.loudness_target, resume_count=job.resume_count + 1)
                db.add(clone)
                db.flush()
                resumed.append(clone.id)
            else:
                job.error_message = "服务重启中断了生成成片，请重试。原有成片已保留。"
        db.commit()
    for session_id in sessions:
        _remove_partial_files(session_id)
    return resumed
