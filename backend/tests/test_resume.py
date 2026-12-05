"""服务重启后自动续跑：中断的任务标记失败并另建新任务重跑，每项最多续跑一次。"""
import asyncio

from app.models import AudioQualityReport, EnhancementJob, RecordingSession, TranscriptionJob
from app.services import diarization, stub_pipeline, transcription
from tests.test_pipeline import _create_session, _put_audio
from tests.test_regressions import prepared_session
from tests.test_transcription import source  # noqa: F401  复用 fixture


def test_transcription_resumes_once_with_same_parameters(isolated_backend, source):
    with isolated_backend() as db:
        db.add(TranscriptionJob(session_id=source[0], source_version_id=source[1], model="small",
                                requested_language="zh", status="TRANSCRIBING", progress=0.4))
        db.commit()
    [new_id] = transcription.recover_interrupted_jobs()
    with isolated_backend() as db:
        old = db.query(TranscriptionJob).filter(TranscriptionJob.id != new_id).one()
        new = db.get(TranscriptionJob, new_id)
        assert old.status == "FAILED" and "自动重新开始" in old.error_message
        assert (new.status, new.progress, new.model, new.requested_language, new.resume_count) == ("QUEUED", 0.0, "small", "zh", 1)
        new.status = "TRANSCRIBING"          # 续跑的任务又被重启打断
        db.commit()
    assert transcription.recover_interrupted_jobs() == []
    with isolated_backend() as db:
        new = db.get(TranscriptionJob, new_id)
        assert new.status == "FAILED" and "请重试" in new.error_message
        assert db.query(TranscriptionJob).count() == 2


def test_finished_jobs_are_left_alone(isolated_backend, source):
    with isolated_backend() as db:
        db.add(TranscriptionJob(session_id=source[0], source_version_id=source[1], model="base", status="COMPLETED", progress=1))
        db.commit()
    assert transcription.recover_interrupted_jobs() == []


def test_enhancement_resume_copies_options(isolated_backend):
    session_id = _create_session(isolated_backend, processing_status="PROCESSING")
    with isolated_backend() as db:
        db.add(EnhancementJob(session_id=session_id, mode="strong", status="PROCESSING", declip_mode="on", dereverb=True))
        db.add(EnhancementJob(session_id=session_id, mode="light", status="COMPLETED"))
        db.commit()
    [new_id] = stub_pipeline.recover_interrupted_enhancements()
    with isolated_backend() as db:
        new = db.get(EnhancementJob, new_id)
        assert (new.mode, new.declip_mode, new.dereverb, new.status, new.resume_count) == ("strong", "on", True, "QUEUED", 1)
        assert db.get(RecordingSession, session_id).processing_status == "QUEUED"
        assert sorted(j.status for j in db.query(EnhancementJob).all()) == ["COMPLETED", "FAILED", "QUEUED"]


def test_speaker_analysis_resume_is_capped(isolated_backend, monkeypatch):
    session_id = _create_session(isolated_backend)
    with isolated_backend() as db:
        db.add(AudioQualityReport(session_id=session_id, quality_grade="GOOD", grade_reason="", integrated_lufs=-16,
                                  true_peak_dbtp=-1, noise_floor_dbfs=-60, estimated_snr_db=30, clipping_ratio=0,
                                  hum_probability=0, reverb_score=0, speech_coverage=0.8, silence_coverage=0.2,
                                  noise_types=[], speaker_analysis_status="running"))
        db.commit()
    monkeypatch.setattr(diarization, "available", lambda: True)
    assert diarization.recover_interrupted() == [session_id]
    with isolated_backend() as db:
        report = db.get(AudioQualityReport, session_id)
        assert (report.speaker_analysis_status, report.speaker_analysis_resumes) == ("pending", 1)
        report.speaker_analysis_status = "running"
        db.commit()
    assert diarization.recover_interrupted() == []
    with isolated_backend() as db:
        assert db.get(AudioQualityReport, session_id).speaker_analysis_status == "failed"


async def test_restart_reruns_interrupted_finalization_and_enhancement(isolated_backend, clean_webm_file, noisy_webm_file):
    """模拟进程在录后分析中途、增强中途被杀：重启后两者都自动完成。"""
    # 1) 录后分析：原始音频已就位，会话卡在 FINALIZING
    stuck = _create_session(isolated_backend, capture_status="STOPPED", live_analysis_status="FINALIZING")
    _put_audio(stuck, clean_webm_file)
    # 2) 增强：会话已分析完成，增强任务卡在 PROCESSING
    ready = await prepared_session(isolated_backend, noisy_webm_file)
    with isolated_backend() as db:
        db.add(EnhancementJob(session_id=ready, mode="balanced", status="PROCESSING", declip_mode="off"))
        db.commit()

    resumed = stub_pipeline.resume_after_restart()
    assert resumed["finalization"] == [stuck] and len(resumed["enhancement"]) == 1
    await asyncio.gather(*list(stub_pipeline._resumed_tasks))

    with isolated_backend() as db:
        session = db.get(RecordingSession, stuck)
        assert session.live_analysis_status == "FINALIZED" and session.finalize_resumes == 1
        assert db.get(AudioQualityReport, stuck) is not None
        new_job = db.get(EnhancementJob, resumed["enhancement"][0])
        assert new_job.status in ("COMPLETED", "COMPLETED_WITH_FALLBACK") and new_job.result_version_id


async def test_session_stuck_after_a_resume_is_failed(isolated_backend, clean_webm_file):
    stuck = _create_session(isolated_backend, capture_status="STOPPED", live_analysis_status="FINALIZING", finalize_resumes=1)
    _put_audio(stuck, clean_webm_file)
    assert stub_pipeline.resume_after_restart()["finalization"] == []
    with isolated_backend() as db:
        assert db.get(RecordingSession, stuck).live_analysis_status == "FAILED"
