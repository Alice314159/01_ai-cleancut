"""Start, follow and cancel long media work: rendering the edited audio and exporting the cut video."""
import threading
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app import db as db_module
from app.models import AudioVersion, RecordingSession, RenderOutput
from app.schemas.render import RenderOptionsIn
from app.services import media_jobs, render_transcription, rendering, storage, video_rendering

router = APIRouter(prefix="/api/sessions/{session_id}", tags=["media-jobs"])


def _error_text(exc: Exception) -> str | None:
    if isinstance(exc, (rendering.RenderConflict, rendering.RenderInputError)):
        return str(exc)
    if isinstance(exc, OSError):
        return "文件写入失败，原有版本已保留"
    return None


def _job_or_404(session_id: str, job_id: str) -> media_jobs.Job:
    job = media_jobs.get(job_id)
    if job is None or job.session_id != session_id:
        raise HTTPException(404, "任务不存在或已过期")
    return job


@router.post("/render-jobs", status_code=202)
def start_render(session_id: str, body: RenderOptionsIn | None = None):
    with db_module.SessionLocal() as db:
        session = db.get(RecordingSession, session_id)
        if session is None:
            raise HTTPException(404, "session not found")
        expected = session.total_duration_ms / 1000
    smooth = body.smooth_cuts if body else False

    def work(job):
        with db_module.SessionLocal() as db:
            output = rendering.render_session(db, session_id, smooth_cuts=smooth)
            if any(d["action"] == "REPLACE_AUDIO" and d["accepted"] for d in output.decisions):
                transcription_job, started = render_transcription.enqueue(db, session_id, output.version_id)
                if started:
                    threading.Thread(target=render_transcription.run, args=(transcription_job.id,), daemon=True).start()
            return {"version_id": output.version_id}

    try:
        job = media_jobs.start(session_id, "render", work, expected_seconds=expected, describe_error=_error_text)
    except media_jobs.Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    return media_jobs.describe(job)


@router.post("/render/{version_id}/video-jobs", status_code=202)
def start_video(session_id: str, version_id: str):
    with db_module.SessionLocal() as db:
        output = db.query(RenderOutput).filter_by(session_id=session_id, version_id=version_id).first()
        version = db.get(AudioVersion, version_id)
        if output is None or version is None or not version.filename:
            raise HTTPException(404, "render not found")
        timeline, audio_name = output.timeline, version.filename
    folder = Path(storage.session_dir(session_id))

    def work(job):
        destination = folder / f"video-{uuid.uuid4().hex}.mp4"
        video_rendering.write_video(Path(storage.raw_chunk_path(session_id)), folder / audio_name, destination, timeline)
        job.file = destination
        return {"version_id": version_id}

    try:
        job = media_jobs.start(session_id, "video", work, describe_error=_error_text)
    except media_jobs.Busy as exc:
        raise HTTPException(409, str(exc)) from exc
    return media_jobs.describe(job)


@router.get("/media-jobs/{job_id}")
def job_status(session_id: str, job_id: str):
    return media_jobs.describe(_job_or_404(session_id, job_id))


@router.post("/media-jobs/{job_id}/cancel")
def cancel_job(session_id: str, job_id: str):
    job = _job_or_404(session_id, job_id)
    if job.status in media_jobs.ACTIVE:
        media_jobs.cancel(job)
    return media_jobs.describe(job)


@router.get("/media-jobs/{job_id}/file")
def job_file(session_id: str, job_id: str, download: bool = True):
    job = _job_or_404(session_id, job_id)
    if job.status != "COMPLETED" or not job.file or not job.file.is_file():
        raise HTTPException(409, "文件还没有准备好，或已经下载过")
    path, job.file = job.file, None
    return FileResponse(path, media_type="video/mp4", filename="CleanCut-video.mp4",
                        background=BackgroundTask(path.unlink, missing_ok=True))
