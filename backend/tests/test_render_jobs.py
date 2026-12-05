"""后台生成成片：进度、与同步接口一致的结果和错误、去重、删除保护、重启后续跑与残留清理。"""
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest

from app.models import AudioVersion, RenderJob
from app.services import render_jobs, rendering, storage
from tests.test_rendering import add_decision, client, read_output, recording  # noqa: F401  复用 fixture


def wait_for(client, session_id, job_id, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        job = client.get(f'/api/sessions/{session_id}/render/jobs/{job_id}').json()
        if job['status'] in ('COMPLETED', 'FAILED'):
            return job
        time.sleep(0.05)
    raise AssertionError('render job did not finish')


def test_job_renders_same_audio_as_sync_endpoint(client, recording, isolated_backend):
    session_id, _, samples, _ = recording
    add_decision(isolated_backend, session_id, 500, 1000)
    response = client.post(f'/api/sessions/{session_id}/render/jobs', json={'smoothCuts': True})
    assert response.status_code == 202 and response.json()['status'] in ('QUEUED', 'RUNNING', 'COMPLETED')
    job = wait_for(client, session_id, response.json()['id'])
    assert job['status'] == 'COMPLETED' and job['stage'] == 'done' and job['progress'] == 1.0
    output = client.get(f'/api/sessions/{session_id}/render').json()
    assert output['version']['id'] == job['outputVersionId']
    from_job = read_output(client, session_id, output)
    from_sync = read_output(client, session_id, client.post(f'/api/sessions/{session_id}/render', json={'smoothCuts': True}).json())
    assert np.array_equal(from_job, from_sync) and len(from_job) == len(samples) - 24000
    assert client.get(f'/api/sessions/{session_id}/render/jobs/latest').json()['id'] == job['id']


@pytest.mark.parametrize('start,end,code', [(0, 3000, 422), (2000, 4000, 422)])
def test_input_errors_are_reported_immediately(client, recording, isolated_backend, start, end, code):
    session_id = recording[0]
    add_decision(isolated_backend, session_id, start, end)
    assert client.post(f'/api/sessions/{session_id}/render/jobs').status_code == code
    with isolated_backend() as db:
        assert db.query(RenderJob).count() == 0


def test_protected_conflict_is_409(client, recording, isolated_backend):
    session_id = recording[0]
    add_decision(isolated_backend, session_id, 700, 900, hard_protected=True, action='KEEP_PROTECTED', accepted=None)
    add_decision(isolated_backend, session_id, 500, 1000)
    assert client.post(f'/api/sessions/{session_id}/render/jobs').status_code == 409


def test_one_active_job_per_session_and_delete_guard(client, recording, monkeypatch):
    session_id = recording[0]
    monkeypatch.setattr(render_jobs, 'run', lambda job_id: None)       # 任务停在排队
    first = client.post(f'/api/sessions/{session_id}/render/jobs').json()
    second = client.post(f'/api/sessions/{session_id}/render/jobs', json={'smoothCuts': True}).json()
    assert first['id'] == second['id'] and first['status'] == 'QUEUED'
    assert client.delete(f'/api/sessions/{session_id}').status_code == 409
    assert client.get(f'/api/sessions/{session_id}/render/jobs/rj_nope').status_code == 404


def test_failure_during_render_is_recorded_and_keeps_old_output(client, recording, isolated_backend):
    session_id, _, _, path = recording
    with isolated_backend() as db:
        job, created = render_jobs.enqueue(db, session_id, False, None)
        job_id = job.id
    path.unlink()                                   # 入队后源文件丢失
    render_jobs.run(job_id)
    job = client.get(f'/api/sessions/{session_id}/render/jobs/{job_id}').json()
    assert job['status'] == 'FAILED' and job['errorCode'] == 409 and '缺失' in job['errorMessage']
    assert client.get(f'/api/sessions/{session_id}/render').status_code == 404


def test_progress_is_reported_in_order(recording, isolated_backend, monkeypatch):
    session_id = recording[0]
    add_decision(isolated_backend, session_id, 500, 1000)
    seen = []
    original = rendering.render_session
    monkeypatch.setattr(render_jobs, '_PROGRESS_INTERVAL_S', 0)

    def spy(db, sid, **kwargs):
        report = kwargs['progress']
        def wrapped(stage, fraction):
            seen.append((stage, fraction))
            report(stage, fraction)
        kwargs['progress'] = wrapped
        return original(db, sid, **kwargs)

    monkeypatch.setattr(rendering, 'render_session', spy)
    with isolated_backend() as db:
        job_id = render_jobs.enqueue(db, session_id, False, 'podcast')[0].id
    render_jobs.run(job_id)
    stages = [stage for stage, _ in seen]
    assert stages[0] == 'decode' and 'cut' in stages and 'loudness' in stages and stages[-1] == 'publish'
    order = {'decode': 0, 'cut': 1, 'loudness': 2, 'publish': 3}
    assert [order[s] for s in stages] == sorted(order[s] for s in stages)
    with isolated_backend() as db:
        job = db.get(RenderJob, job_id)
        assert job.status == 'COMPLETED' and job.loudness_target == 'podcast'


def test_decode_progress_follows_ffmpeg(tmp_path):
    source = tmp_path / 'tone.wav'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=40', '-ar', '16000', str(source)], check=True)
    fractions = []
    rendering.decode_to_wav(source, tmp_path / 'out.wav', 40_000, lambda stage, f: fractions.append(f))
    assert fractions[-1] == 1.0 and fractions == sorted(fractions)
    with pytest.raises(rendering.RenderInputError):
        rendering.decode_to_wav(tmp_path / 'missing.wav', tmp_path / 'x.wav', 1000)


def test_restart_requeues_and_cleans_partial_files(client, recording, isolated_backend):
    session_id, source_id, _, _ = recording
    folder = Path(storage.session_dir(session_id))
    (folder / '.render-abc').mkdir()
    (folder / '.render-abc' / 'decoded.wav').write_bytes(b'x')
    (folder / 'master_av_orphan.wav').write_bytes(b'x')
    with isolated_backend() as db:
        published = db.get(AudioVersion, source_id).filename
        db.add(RenderJob(session_id=session_id, status='RUNNING', stage='cut', progress=0.5, smooth_cuts=True))
        db.commit()
    [new_id] = render_jobs.recover_interrupted()
    assert not (folder / '.render-abc').exists() and not (folder / 'master_av_orphan.wav').exists()
    assert (folder / published).exists()
    with isolated_backend() as db:
        new = db.get(RenderJob, new_id)
        assert (new.status, new.smooth_cuts, new.resume_count) == ('QUEUED', True, 1)
    render_jobs.run(new_id)
    with isolated_backend() as db:
        assert db.get(RenderJob, new_id).status == 'COMPLETED'
    # 续跑过一次后再被打断：不再自动重试
    with isolated_backend() as db:
        db.get(RenderJob, new_id).status = 'RUNNING'
        db.commit()
    assert render_jobs.recover_interrupted() == []
