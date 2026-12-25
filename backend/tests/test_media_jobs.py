import subprocess
import threading
import time

import pytest

from app.services import media_jobs


def _wait(client, sid, job_id, timeout=60):
    end = time.time() + timeout
    while time.time() < end:
        body = client.get(f'/api/sessions/{sid}/media-jobs/{job_id}').json()
        if body['status'] != 'RUNNING':
            return body
        time.sleep(0.05)
    raise AssertionError('job did not finish')


def _video_session(client, tmp_path, seconds=1):
    source = tmp_path / 'input.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f'testsrc2=s=64x64:r=25:d={seconds}', '-f', 'lavfi', '-i', f'sine=duration={seconds}',
                    '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', str(source)], check=True)
    sid = client.post('/api/sessions', json={'title': 'video', 'captureMode': 'batch'}).json()['id']
    assert client.post(f'/api/sessions/{sid}/import', files={'file': ('input.mp4', source.read_bytes(), 'video/mp4')}).status_code in (200, 201)
    assert client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 200, 'endMs': 400}).status_code == 201
    return sid


def test_render_job_reports_completion_and_version(isolated_backend, tmp_path):
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as client:
        sid = _video_session(client, tmp_path)
        started = client.post(f'/api/sessions/{sid}/render-jobs', json={'smoothCuts': True})
        assert started.status_code == 202
        done = _wait(client, sid, started.json()['id'])
        assert done['status'] == 'COMPLETED' and done['progress'] == 1
        current = client.get(f'/api/sessions/{sid}/render').json()
        assert current['version']['id'] == done['versionId']


def test_video_job_file_is_served_once_and_removed(isolated_backend, tmp_path):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.services import storage
    with TestClient(app) as client:
        sid = _video_session(client, tmp_path)
        version = client.post(f'/api/sessions/{sid}/render').json()['version']['id']
        started = client.post(f'/api/sessions/{sid}/render/{version}/video-jobs')
        assert started.status_code == 202
        done = _wait(client, sid, started.json()['id'])
        assert done['status'] == 'COMPLETED' and done['fileReady'], done
        response = client.get(f'/api/sessions/{sid}/media-jobs/{done["id"]}/file')
        assert response.status_code == 200 and b'ftyp' in response.content[:32]
        assert not list(storage.session_dir(sid).glob('video-*.mp4'))
        assert client.get(f'/api/sessions/{sid}/media-jobs/{done["id"]}/file').status_code == 409
        assert client.get(f'/api/sessions/missing/media-jobs/{done["id"]}').status_code == 404


def test_cancel_kills_running_ffmpeg_and_leaves_no_file(isolated_backend, tmp_path):
    job = media_jobs.start('s-cancel', 'video', lambda job: media_jobs.run_ffmpeg(
        ['ffmpeg', '-v', 'error', '-nostdin', '-re', '-f', 'lavfi', '-i', 'sine=duration=30', '-f', 'null', '-'],
        timeout=60, duration_seconds=30), expected_seconds=30)
    deadline = time.time() + 10
    while job.process is None and time.time() < deadline:
        time.sleep(0.02)
    time.sleep(1.5)
    assert job.status == 'RUNNING' and 0 < job.progress < 0.5
    media_jobs.cancel(job)
    deadline = time.time() + 10
    while job.status == 'RUNNING' and time.time() < deadline:
        time.sleep(0.02)
    assert job.status == 'CANCELLED'
    assert job.process is None


def test_one_media_job_per_session(isolated_backend):
    gate = threading.Event()
    first = media_jobs.start('s-busy', 'render', lambda job: gate.wait(5) and {})
    with pytest.raises(media_jobs.Busy):
        media_jobs.start('s-busy', 'video', lambda job: {})
    gate.set()
    deadline = time.time() + 5
    while first.status == 'RUNNING' and time.time() < deadline:
        time.sleep(0.02)
    assert first.status == 'COMPLETED'


def test_report_outside_job_is_noop_and_cancel_stops_python_loop(isolated_backend):
    media_jobs.report(0.5)
    stop = threading.Event()

    def work(job):
        for i in range(1000):
            media_jobs.report(i / 1000)
            stop.wait(0.01)
        return {}
    job = media_jobs.start('s-loop', 'render', work)
    time.sleep(0.2)
    media_jobs.cancel(job)
    deadline = time.time() + 5
    while job.status == 'RUNNING' and time.time() < deadline:
        time.sleep(0.02)
    assert job.status == 'CANCELLED' and job.progress < 0.9
