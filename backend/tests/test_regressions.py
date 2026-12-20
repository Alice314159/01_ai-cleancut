"""Regression coverage for version history, failure semantics and repeated processing."""
import asyncio
import threading
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text

from app import db as db_module
from app.models import (
    AudioQualityReport,
    AudioVersion,
    EnhancementJob,
    RecordingSession,
    RoleAssignment,
    TranscriptToken,
    Warning as WarningModel,
)
from app.services import audio_analysis, storage, capture_pipeline
from app.services.capture_pipeline import on_capture_stop, run_enhancement
from tests.test_pipeline import _create_session, _put_audio


def new_job(factory, session_id, mode="balanced"):
    with factory() as db:
        job = EnhancementJob(session_id=session_id, mode=mode)
        db.add(job)
        db.commit()
        return job.id


async def prepared_session(factory, audio):
    session_id = _create_session(factory)
    _put_audio(session_id, audio)
    await on_capture_stop(session_id)
    return session_id


async def test_repeated_enhancements_keep_earlier_audio(isolated_backend, noisy_webm_file):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    first_id = new_job(isolated_backend, session_id, "light")
    await run_enhancement(first_id)
    with isolated_backend() as db:
        first = db.get(EnhancementJob, first_id)
        version = db.get(AudioVersion, first.result_version_id)
        first_path = Path(storage.session_dir(session_id)) / version.filename
        original_bytes = first_path.read_bytes()
    second_id = new_job(isolated_backend, session_id, "strong")
    await run_enhancement(second_id)
    with isolated_backend() as db:
        second = db.get(EnhancementJob, second_id)
        second_version = db.get(AudioVersion, second.result_version_id)
        second_path = Path(storage.session_dir(session_id)) / second_version.filename
        assert first_path != second_path
        assert first_path.read_bytes() == original_bytes
        assert second_path.read_bytes() != original_bytes


async def test_old_enhancement_results_are_cleaned_up_but_in_use_one_stays(isolated_backend, noisy_webm_file):
    from app.services import audio_cleanup
    from app.models import RoleAssignment
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    jobs = []
    for _ in range(audio_cleanup.KEEP_DENOISED + 2):
        jobs.append(new_job(isolated_backend, session_id, "light"))
        await run_enhancement(jobs[-1])
    folder = Path(storage.session_dir(session_id))
    with isolated_backend() as db:
        results = [db.get(AudioVersion, db.get(EnhancementJob, j).result_version_id) for j in jobs]
        in_use = {r.audio_version_id for r in db.query(RoleAssignment).filter_by(session_id=session_id)}
        kept = [v for v in results if v.filename]
        assert all(v.id in [k.id for k in kept] for v in results[-audio_cleanup.KEEP_DENOISED:])
        assert all(not v.filename for v in results[:2] if v.id not in in_use)
        assert all((folder / v.filename).is_file() for v in kept)
        assert all(db.get(AudioVersion, version_id).filename for version_id in in_use)


async def test_decode_failure_does_not_publish_version_or_replace_roles(isolated_backend, noisy_webm_file):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    with isolated_backend() as db:
        before = {r.role: r.audio_version_id for r in db.query(RoleAssignment).all()}
    Path(storage.raw_chunk_path(session_id)).write_bytes(b"corrupt recording")
    job_id = new_job(isolated_backend, session_id)
    await run_enhancement(job_id)
    with isolated_backend() as db:
        job = db.get(EnhancementJob, job_id)
        assert job.status == "FAILED"
        assert job.enhancement_success is False
        assert job.result_version_id is None
        assert job.error_message
        assert db.query(AudioVersion).count() == 1
        assert {r.role: r.audio_version_id for r in db.query(RoleAssignment).all()} == before


async def test_failed_voice_protection_keeps_current_output(isolated_backend, noisy_webm_file, monkeypatch):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    first_id = new_job(isolated_backend, session_id)
    await run_enhancement(first_id)
    with isolated_backend() as db:
        before = {r.role: r.audio_version_id for r in db.query(RoleAssignment).all()}
    monkeypatch.setattr(audio_analysis, "compute_voice_protection", lambda *a, **kw:
                        audio_analysis.VoiceProtectionResult(12.0, 0.1, 40.0, 0.2, 0.5))
    second_id = new_job(isolated_backend, session_id)
    await run_enhancement(second_id)
    with isolated_backend() as db:
        job = db.get(EnhancementJob, second_id)
        assert job.status == "COMPLETED"
        assert job.enhancement_success is False
        assert job.result_version_id is not None  # Candidate remains available for listening.
        assert {r.role: r.audio_version_id for r in db.query(RoleAssignment).all()} == before


async def test_off_mode_does_not_denoise(isolated_backend, noisy_webm_file, monkeypatch):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    def unexpected(*args, **kwargs):
        raise AssertionError("off mode must not invoke denoising")
    monkeypatch.setattr(audio_analysis, "spectral_subtract_denoise", unexpected)
    job_id = new_job(isolated_backend, session_id, "off")
    await run_enhancement(job_id)
    with isolated_backend() as db:
        job = db.get(EnhancementJob, job_id)
        assert job.status == "COMPLETED"
        assert job.actual_chain == []
        assert job.noise_reduction_db == 0


async def test_slow_decode_does_not_block_event_loop(isolated_backend, noisy_webm_file, monkeypatch):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    entered = threading.Event()
    released = threading.Event()
    real_decode = audio_analysis.decode_pcm
    def slow_decode(*args, **kwargs):
        entered.set()
        if not released.wait(timeout=2):
            raise AssertionError("event loop could not release decoder")
        return real_decode(*args, **kwargs)
    monkeypatch.setattr(audio_analysis, "decode_pcm", slow_decode)
    task = asyncio.create_task(run_enhancement(new_job(isolated_backend, session_id)))
    try:
        for _ in range(100):
            if entered.is_set():
                break
            await asyncio.sleep(0.005)
        assert entered.is_set()
        assert not task.done()
    finally:
        released.set()
        await task


def test_latest_job_uses_creation_order_not_random_id(isolated_backend):
    session_id = _create_session(isolated_backend)
    with isolated_backend() as db:
        db.add(EnhancementJob(id="job_zzzzzz", session_id=session_id, mode="light", status="COMPLETED", created_at_ns=1))
        db.add(EnhancementJob(id="job_aaaaaa", session_id=session_id, mode="strong", status="PROCESSING", created_at_ns=2))
        db.commit()
    from app.main import app
    with TestClient(app) as client:
        response = client.get(f"/api/sessions/{session_id}/enhancement")
        assert response.json()["id"] == "job_aaaaaa"
        assert client.get(f"/api/sessions/{session_id}/enhancement/job_zzzzzz").json()["id"] == "job_zzzzzz"


def test_existing_database_migrates_without_losing_jobs(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE enhancement_jobs (id TEXT PRIMARY KEY)"))
        connection.execute(text("INSERT INTO enhancement_jobs (id) VALUES ('job_z'), ('job_a')"))
    monkeypatch.setattr(db_module, "engine", engine)
    db_module.init_db()
    db_module.init_db()  # Repeated startup is safe.
    assert "created_at_ns" in {c["name"] for c in inspect(engine).get_columns("enhancement_jobs")}
    with engine.connect() as connection:
        assert connection.execute(text("SELECT id FROM enhancement_jobs ORDER BY created_at_ns DESC")).scalars().all() == ["job_a", "job_z"]
    engine.dispose()


async def test_completed_job_cannot_overwrite_its_result(isolated_backend, noisy_webm_file):
    session_id = await prepared_session(isolated_backend, noisy_webm_file)
    job_id = new_job(isolated_backend, session_id)
    await run_enhancement(job_id)
    with isolated_backend() as db:
        version_id = db.get(EnhancementJob, job_id).result_version_id
        count = db.query(AudioVersion).count()
    await run_enhancement(job_id)
    with isolated_backend() as db:
        assert db.query(AudioVersion).count() == count
        assert db.get(EnhancementJob, job_id).result_version_id == version_id


@pytest.mark.parametrize("decoder", [audio_analysis.decode_pcm, audio_analysis.decode_tail_pcm])
def test_decoder_timeout_is_reported_as_decode_error(tmp_path, monkeypatch, decoder):
    import subprocess
    path = tmp_path / 'recording.webm'
    path.write_bytes(b'input')
    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired('ffmpeg', 10)
    monkeypatch.setattr(audio_analysis.subprocess, 'run', timeout)
    with pytest.raises(audio_analysis.DecodeError, match='超时'):
        decoder(path)


async def test_concurrent_capture_stop_does_not_duplicate_publish(isolated_backend, clean_webm_file):
    """
    WS 断线兜底、HTTP /stop 兜底、导入接口都可能对同一 session_id 并发调用
    on_capture_stop；这里模拟两个几乎同时发生的调用，确认只有一个真正跑完解码
    发布，另一个在 claim 阶段就看到 FINALIZING 而原样返回，不会各插一套
    AudioVersion/AudioQualityReport/角色。
    """
    session_id = _create_session(isolated_backend)
    _put_audio(session_id, clean_webm_file)
    await asyncio.gather(on_capture_stop(session_id), on_capture_stop(session_id))
    with isolated_backend() as db:
        assert db.query(AudioVersion).filter_by(session_id=session_id).count() == 1
        assert db.query(AudioQualityReport).filter_by(session_id=session_id).count() == 1
        assert db.query(RoleAssignment).filter_by(session_id=session_id).count() == 5
        session = db.get(RecordingSession, session_id)
        assert session.live_analysis_status == "FINALIZED"
        assert session.capture_status == "STOPPED"


def test_recover_interrupted_finalizations_marks_stuck_finalizing_as_failed(isolated_backend):
    """服务重启时，上次卡在 FINALIZING 的会话不该永远卡住等一个不会再来的完成。"""
    session_id = _create_session(isolated_backend, capture_status="STOPPED", live_analysis_status="FINALIZING")
    capture_pipeline.recover_interrupted_finalizations()
    with isolated_backend() as db:
        session = db.get(RecordingSession, session_id)
        assert session.live_analysis_status == "FAILED"
        assert session.capture_status == "STOPPED"
        assert session.server_merge_status == "FAILED"
        assert session.processing_status == "FAILED"
        assert db.query(WarningModel).filter_by(session_id=session_id).count() == 1


def test_recover_interrupted_finalizations_resets_stuck_importing_to_idle(isolated_backend):
    """
    导入的上传/发布阶段被中断时还没调用过 on_capture_stop（否则早就不是 IMPORTING
    了），raw.webm 还不存在或仍是旧内容，所以直接退回 IDLE 允许重新导入，而不是
    标记失败；顺带清掉残留的临时文件，不让它们跨重启一直堆积。
    """
    session_id = _create_session(isolated_backend, capture_mode="batch", capture_status="IMPORTING")
    temp_path = Path(storage.raw_chunk_path(session_id) + ".importing")
    temp_path.write_bytes(b"partial upload")

    capture_pipeline.recover_interrupted_finalizations()

    with isolated_backend() as db:
        session = db.get(RecordingSession, session_id)
        assert session.capture_status == "IDLE"
    assert not temp_path.exists()


async def test_closed_notification_socket_does_not_fail_capture(isolated_backend, clean_webm_file):
    from fastapi import WebSocketDisconnect
    from app.ws.connection_manager import manager
    class ClosedSocket:
        async def accept(self):
            pass
        async def send_json(self, payload):
            raise WebSocketDisconnect()
    session_id = _create_session(isolated_backend)
    _put_audio(session_id, clean_webm_file)
    socket = ClosedSocket()
    await manager.connect(session_id, socket)
    try:
        await on_capture_stop(session_id)
        with isolated_backend() as db:
            assert db.get(RecordingSession, session_id).live_analysis_status == 'FINALIZED'
    finally:
        manager.disconnect(session_id, socket)


def test_transcript_ids_keep_uuid_entropy(isolated_backend, monkeypatch):
    """UUIDs sharing six leading hex digits must both publish successfully."""
    import uuid
    session_id = _create_session(isolated_backend)
    ids = iter([uuid.UUID('abcdef00000040008000000000000001'),
                uuid.UUID('abcdef00000040008000000000000002')])
    monkeypatch.setattr(uuid, 'uuid4', lambda: next(ids))
    with isolated_backend() as db:
        db.add_all([TranscriptToken(session_id=session_id, text='one', start_ms=0, end_ms=100, seq=0),
                    TranscriptToken(session_id=session_id, text='two', start_ms=100, end_ms=200, seq=1)])
        db.commit()
        assert db.query(TranscriptToken).count() == 2


def test_sessions_sort_by_creation_time_not_random_id(isolated_backend):
    with isolated_backend() as db:
        db.add_all([RecordingSession(id='rs_zzzzzz', title='older', created_at_ns=1, total_duration_ms=1000),
                    RecordingSession(id='rs_aaaaaa', title='newer', created_at_ns=2, total_duration_ms=1000)])
        db.commit()
    from app.main import app
    with TestClient(app) as client:
        assert [s['title'] for s in client.get('/api/sessions').json()] == ['newer', 'older']


def test_legacy_sessions_gain_stable_creation_order(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy_sessions.db'}")
    with engine.begin() as connection:
        connection.execute(text('CREATE TABLE recording_sessions (id TEXT PRIMARY KEY)'))
        connection.execute(text("INSERT INTO recording_sessions (id) VALUES ('rs_z'), ('rs_a')"))
    monkeypatch.setattr(db_module, 'engine', engine)
    db_module.init_db()
    db_module.init_db()
    with engine.connect() as connection:
        assert connection.execute(text(
            'SELECT id FROM recording_sessions ORDER BY created_at_ns DESC'
        )).scalars().all() == ['rs_a', 'rs_z']
    engine.dispose()


@pytest.mark.parametrize('status', ['RECORDING', 'PAUSED'])
def test_startup_recovers_interrupted_capture(isolated_backend, clean_webm_file, status):
    session_id = _create_session(isolated_backend, capture_status=status)
    _put_audio(session_id, clean_webm_file)
    from app.main import app
    with TestClient(app) as client:
        session = client.get(f'/api/sessions/{session_id}').json()
        assert session['captureStatus'] == 'STOPPED'
        assert session['liveAnalysisStatus'] == 'FINALIZED'
        assert session['totalDurationMs'] > 0
        assert any(w['code'] == 'recording_interrupted' for w in session['warnings'])
    with TestClient(app) as client:
        assert len(client.get(f'/api/sessions/{session_id}/versions').json()) == 1
        session = client.get(f'/api/sessions/{session_id}').json()
        assert sum(w['code'] == 'recording_interrupted' for w in session['warnings']) == 1
        assert client.delete(f'/api/sessions/{session_id}').status_code == 204
        assert client.get(f'/api/sessions/{session_id}/decisions').status_code == 404
        assert client.get(f'/api/sessions/{session_id}/transcript').status_code == 404


def test_startup_discards_interrupted_recording_without_any_audio(isolated_backend):
    session_id = _create_session(isolated_backend, capture_status='RECORDING')
    from app.main import app
    with TestClient(app) as client:
        assert client.get(f'/api/sessions/{session_id}').status_code == 404
        assert client.get('/api/sessions').json() == []


def test_database_uses_wal_and_waits_for_locks(isolated_backend):
    from app import db as db_module
    with db_module.engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA journal_mode").scalar().lower() == "wal"
        assert connection.exec_driver_sql("PRAGMA busy_timeout").scalar() == 30000


def test_open_read_does_not_block_a_write_commit(isolated_backend):
    """A progress poll in the middle of a read must not hold up a background task's commit."""
    from app import db as db_module
    reader = db_module.engine.connect()
    writer = db_module.engine.connect()
    try:
        reader.exec_driver_sql("BEGIN")
        reader.exec_driver_sql("SELECT count(*) FROM recording_sessions").scalar()
        writer.exec_driver_sql("PRAGMA busy_timeout=200")  # fail fast instead of waiting
        writer.exec_driver_sql("BEGIN IMMEDIATE")
        writer.exec_driver_sql("CREATE TABLE wal_probe (x INTEGER)")
        writer.exec_driver_sql("COMMIT")
    finally:
        reader.exec_driver_sql("ROLLBACK")
        reader.close()
        writer.close()
