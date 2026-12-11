import json
from pathlib import Path
import pytest
from app.models import VoiceGenerationJob
from app.services import voice_generation, voice_checkpoints, storage
from tests.test_voice_generation import client, recording, configured, submit, options
from tests.test_retakes import wav_bytes


def test_partial_sentence_is_playable_and_resume_only_generates_missing(client, recording, configured, reference_webm_file, monkeypatch):
    from scripts import run_tts
    sid = recording[0]
    spoken = []
    def speak(text, path):
        spoken.append(text)
        if len(spoken) == 2:
            job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
            assert job['status'] == 'GENERATING'
            assert len(job['readySegments']) == 1
            assert client.get(f"/api/sessions/{sid}/voice-jobs/{job['id']}/sentences/0/audio").status_code == 200
            raise ValueError('simulated engine failure')
        Path(path).write_bytes(wav_bytes()[0])
    monkeypatch.setattr(run_tts, 'load_engine', lambda request: speak)
    monkeypatch.setattr(voice_generation, 'run_adapter', lambda model, settings, request, output, log: run_tts.generate_script(json.loads(request.read_text()), str(output)))
    assert submit(client, sid, reference_webm_file, dict(model='index-tts-2.5', text='第一句。第二句。', language='zh')).status_code == 202
    failed = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert failed['status'] == 'FAILED' and failed['canResume']
    assert failed['completedSegments'] == 1 and failed['resultVersionId'] is None
    prefix = f"/api/sessions/{sid}/voice-jobs/{failed['id']}"
    before = client.get(prefix + '/sentences/0/audio').content
    download = client.get(prefix + '/sentences/0/audio', params={'download': 'true', 'name': '标题/第1句'})
    assert download.status_code == 200 and download.content == before
    assert download.headers['content-disposition'].startswith('attachment;')
    assert "filename*=utf-8''%E6%A0%87%E9%A2%98%20%E7%AC%AC1%E5%8F%A5.wav" in download.headers['content-disposition']
    assert client.get(prefix + '/sentences/0/audio').headers['content-disposition'].startswith('inline;')
    assert client.get(prefix + '/sentences/1/audio').status_code == 404
    assert client.get(f"/api/sessions/other/voice-jobs/{failed['id']}/sentences/0/audio").status_code == 404
    assert client.post(prefix + '/resume').status_code == 202
    completed = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert completed['status'] == 'COMPLETED'
    assert spoken == ['第一句。', '第二句。', '第二句。']
    assert client.get(prefix + '/sentences/0/audio').content == before
    assert client.post(prefix + '/resume').status_code == 409


def test_queued_stop_is_idempotent_and_resume_is_exclusive(client, recording, configured, reference_webm_file, monkeypatch):
    monkeypatch.setattr(voice_generation, 'run', lambda job_id: None)
    sid = recording[0]
    job = submit(client, sid, reference_webm_file).json()
    prefix = f"/api/sessions/{sid}/voice-jobs/{job['id']}"
    assert client.post(prefix + '/stop').json()['status'] == 'CANCELLED'
    assert client.post(prefix + '/stop').json()['status'] == 'CANCELLED'
    assert client.post(prefix + '/resume').json()['status'] == 'QUEUED'
    assert client.post(prefix + '/resume').status_code == 409
    assert submit(client, sid, reference_webm_file).status_code == 409


def test_stop_during_generation_retains_completed_sentence(client, recording, configured, reference_webm_file, monkeypatch):
    sid = recording[0]
    def adapter(model, settings, request, output, log):
        data = json.loads(request.read_text())
        directory = Path(data['segments_directory'])
        (directory / '0.wav').write_bytes(wav_bytes()[0])
        job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
        stopped = client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/stop").json()
        assert stopped['stopRequested']
        voice_generation.check_stopped(request.parent)
    monkeypatch.setattr(voice_generation, 'run_adapter', adapter)
    submit(client, sid, reference_webm_file)
    job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert job['status'] == 'CANCELLED' and job['canResume']
    assert len(job['readySegments']) == 1


def test_recovery_preserves_reference_and_excludes_incomplete_wavs(client, recording, configured, reference_webm_file, monkeypatch, isolated_backend):
    monkeypatch.setattr(voice_generation, 'run', lambda job_id: None)
    sid = recording[0]
    data = submit(client, sid, reference_webm_file).json()
    with isolated_backend() as db:
        job = db.get(VoiceGenerationJob, data['id'])
        work, assets = voice_checkpoints.paths(job)
        assets.mkdir()
        (assets / '0.wav').write_bytes(wav_bytes()[0][:-20])
        assert voice_checkpoints.ready(job) == []
    voice_generation.recover_interrupted_jobs()
    failed = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert failed['status'] == 'FAILED' and failed['canResume']
    assert (work / 'reference.wav').exists()
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{data['id']}/resume").status_code == 202
    assert not (assets / '0.wav').exists()


def test_dialogue_partial_group_survives_failure_and_resume(client, configured, reference_webm_file, monkeypatch):
    from tests.test_dialogue import submit as submit_dialogue, create_workspace, latest
    from scripts import run_tts
    import sys
    monkeypatch.setenv('CLEANCUT_TTS_QWEN_PYTHON', sys.executable)
    monkeypatch.setenv('CLEANCUT_TTS_QWEN_MODEL_DIR', voice_generation.model_config('index-tts-2.5')[1]['model_dir'])
    spoken = []
    def speak(text, path):
        spoken.append(text)
        if len(spoken) == 2:
            raise ValueError('interrupted group')
        Path(path).write_bytes(wav_bytes()[0])
    monkeypatch.setattr(run_tts, 'load_engine', lambda request: speak)
    def adapter(model, settings, request, output, log):
        data = json.loads(request.read_text())
        try:
            run_tts.generate_utterances(data, str(output))
        finally:
            voice_checkpoints.collect_group(data)
    monkeypatch.setattr(voice_generation, 'run_adapter', adapter)
    sid = create_workspace(client)
    submit_dialogue(client, sid, reference_webm_file)
    failed = latest(client, sid)
    assert failed['status'] == 'FAILED' and failed['canResume']
    assert [s['text'] for s in failed['readySegments']] == ['开场。']
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{failed['id']}/resume").status_code == 202
    completed = latest(client, sid)
    assert completed['status'] == 'COMPLETED', completed
    assert spoken.count('开场。') == 1
    assert spoken.count('结束。') == 2
    assert [s['text'] for s in completed['options']['segments']] == ['开场。','欢迎。','结束。']


def test_adapter_stop_terminates_its_process_group(tmp_path, monkeypatch):
    import subprocess
    marker = tmp_path / 'stop'
    request = tmp_path / 'request.json'
    request.write_text(json.dumps({'stop_file': str(marker)}))
    class Process:
        pid = 12345
        ended = False
        def wait(self, timeout=None):
            if timeout is not None:
                marker.touch()
                raise subprocess.TimeoutExpired('fake', timeout)
            self.ended = True
            return -9
        def poll(self):
            return -9 if self.ended else None
    process = Process()
    killed = []
    monkeypatch.setattr(voice_generation.subprocess, 'Popen', lambda *a, **kw: process)
    monkeypatch.setattr(voice_generation.os, 'killpg', lambda pid, sig: killed.append(pid))
    with pytest.raises(voice_generation.GenerationStopped):
        voice_generation.run_adapter('index-tts-2.5', {'python':'python','repo_dir':''}, request, tmp_path/'out', tmp_path/'log')
    assert killed == [12345] and process.ended
