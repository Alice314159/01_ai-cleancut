import json
import pytest
from app.models import AudioVersion, VoiceGenerationJob
from app.services import voice_generation
from tests.test_rendering import recording, client
from tests.test_retakes import wav_bytes


def write_candidate(request_path, output):
    from scripts import run_tts
    from pathlib import Path
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(run_tts, 'load_engine', lambda request: lambda text, path: Path(path).write_bytes(wav_bytes()[0]))
        run_tts.generate_script(json.loads(request_path.read_text()), str(output))


def options(**kwargs):
    return dict(model='index-tts-2.5', text='这是一段新的配音。', language='zh', **kwargs)


@pytest.fixture()
def configured(tmp_path, monkeypatch):
    import sys
    model_dir = tmp_path / 'models'
    model_dir.mkdir()
    monkeypatch.setenv('CLEANCUT_TTS_INDEX_PYTHON', sys.executable)
    monkeypatch.setenv('CLEANCUT_TTS_INDEX_MODEL_DIR', str(model_dir))
    monkeypatch.setenv('CLEANCUT_TTS_INDEX_REPO_DIR', str(tmp_path))
    monkeypatch.setenv('CLEANCUT_TTS_QWEN_MODEL_DIR', '')


def submit(client, sid, reference_webm_file, params=None):
    return client.post(f'/api/sessions/{sid}/voice-jobs', data={'options': json.dumps(params or options())},
                       files={'file': ('reference.webm', reference_webm_file.read_bytes(), 'audio/webm')})


def test_models_report_configuration_and_capabilities(client, monkeypatch):
    for item in voice_generation.CATALOG:
        monkeypatch.setenv('CLEANCUT_TTS_' + item['env'] + '_MODEL_DIR', '')
    catalog = client.get('/api/voice-models').json()
    assert len(catalog) == 3
    assert all(not item['configured'] for item in catalog)
    assert next(item for item in catalog if item['id'] == 'qwen3-tts-base')['style'] is False


def test_unconfigured_model_does_not_create_fake_success(client, recording, reference_webm_file, monkeypatch, isolated_backend):
    monkeypatch.setenv('CLEANCUT_TTS_INDEX_MODEL_DIR', '')
    assert submit(client, recording[0], reference_webm_file).status_code == 503
    with isolated_backend() as db:
        assert db.query(VoiceGenerationJob).count() == 0


def test_candidate_generation_is_separate_from_apply_and_can_be_undone(client, recording, reference_webm_file, configured, monkeypatch, isolated_backend):
    sid = recording[0]
    seen = []
    def adapter(model, settings, request_path, output, log):
        seen.append(json.loads(request_path.read_text()))
        write_candidate(request_path, output)
    monkeypatch.setattr(voice_generation, 'run_adapter', adapter)
    response = submit(client, sid, reference_webm_file, options(style='平静自然', speed=1.2))
    assert response.status_code == 202
    job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert job['status'] == 'COMPLETED' and job['resultVersionId']
    assert seen[0]['style'] == '平静自然' and seen[0]['speed'] == 1.2
    assert client.get(f'/api/sessions/{sid}/decisions').json() == []
    assert client.get(f"/api/sessions/{sid}/versions/{job['resultVersionId']}/audio").status_code == 200
    applied = client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/apply", json={
        'startMs': 500, 'endMs': 1000, 'sourceVersionId': recording[1], 'expectedRevisions': {}})
    assert applied.status_code == 201
    decision = applied.json()
    assert decision['text'] == '这是一段新的配音。'
    with isolated_backend() as db:
        assert db.get(AudioVersion, decision['replacementVersionId']).engine == 'index-tts-2.5'
    assert client.post(f'/api/sessions/{sid}/history/undo', json={'expectedRevisions': {decision['id']: decision['revision']}}).json() == []
    assert client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]['status'] == 'COMPLETED'
    assert not list(recording[3].parent.glob('.tts_*'))


def test_failed_retry_preserves_previous_candidate(client, recording, reference_webm_file, configured, monkeypatch):
    monkeypatch.setattr(voice_generation, 'run_adapter', lambda model, settings, request, output, log: write_candidate(request, output))
    assert submit(client, recording[0], reference_webm_file).status_code == 202
    first = client.get(f'/api/sessions/{recording[0]}/voice-jobs').json()[0]
    def fail(*args):
        raise ValueError('模型测试失败')
    monkeypatch.setattr(voice_generation, 'run_adapter', fail)
    assert submit(client, recording[0], reference_webm_file).status_code == 202
    jobs = client.get(f'/api/sessions/{recording[0]}/voice-jobs').json()
    assert jobs[0]['status'] == 'FAILED'
    assert jobs[1]['resultVersionId'] == first['resultVersionId']


def test_rejects_unsupported_options_and_short_reference(client, recording, configured, reference_webm_file):
    sid = recording[0]
    assert submit(client, sid, reference_webm_file, dict(model='qwen3-tts-base', text='hello', style='happy', reference_text='hello')).status_code == 422
    assert submit(client, sid, reference_webm_file, options(speed=float('inf'))).status_code == 422
    response = client.post(f'/api/sessions/{sid}/voice-jobs', data={'options': json.dumps(options())},
                           files={'file': ('short.wav', wav_bytes()[0], 'audio/wav')})
    assert response.status_code == 422 and '3～30' in response.json()['detail']


def test_active_generation_blocks_delete_and_restart_marks_failed(client, recording, isolated_backend):
    sid = recording[0]
    with isolated_backend() as db:
        job = VoiceGenerationJob(session_id=sid, model='index-tts-2.5', status='GENERATING', options=options())
        db.add(job); db.commit(); job_id = job.id
    assert client.delete(f'/api/sessions/{sid}').status_code == 409
    voice_generation.recover_interrupted_jobs()
    with isolated_backend() as db:
        assert db.get(VoiceGenerationJob, job_id).status == 'FAILED'
    assert client.delete(f'/api/sessions/{sid}').status_code == 204


def test_script_workspace_generates_without_source_audio_and_can_be_imported(client, reference_webm_file, configured, monkeypatch):
    from app.services import speech_script
    sid = client.post('/api/sessions', json={'captureMode': 'script', 'title': '文稿'}).json()['id']
    captured = []
    def adapter(model, settings, request_path, output, log):
        request = json.loads(request_path.read_text())
        captured.extend(request['parts'])
        write_candidate(request_path, output)
    monkeypatch.setattr(voice_generation, 'run_adapter', adapter)
    script = '第一句。\n第二句。[pause:0.8s]第三句。'
    response = submit(client, sid, reference_webm_file, dict(model='index-tts-2.5', text=script, long_form=True, paragraph_pause_ms=500))
    assert response.status_code == 202
    assert captured == speech_script.plan(script, 500)
    job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert job['status'] == 'COMPLETED' and job['progress'] == 1 and job['totalSegments'] == 3
    payload = client.get(f"/api/sessions/{sid}/versions/{job['resultVersionId']}/audio").content
    new_sid = client.post('/api/sessions', json={'captureMode': 'batch'}).json()['id']
    result = client.post(f'/api/sessions/{new_sid}/import', files={'file': ('narration.wav', payload, 'audio/wav')})
    assert result.status_code == 201 and result.json()['liveAnalysisStatus'] == 'FINALIZED'
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/apply", json={
        'startMs': 0, 'endMs': 100, 'sourceVersionId': 'none', 'expectedRevisions': {}}).status_code == 409


def test_script_plan_endpoint_rejects_bad_marks(client):
    response = client.post('/api/voice-script/plan', json={'text': '你好[停顿:600ms]世界', 'paragraphPauseMs': 400})
    assert response.status_code == 200 and response.json()['pauseMs'] == 600
    assert client.post('/api/voice-script/plan', json={'text': '你好[停顿:bad]'}).status_code == 422


def test_engine_config_file_is_refreshed_without_process_restart(tmp_path, monkeypatch):
    from app.services import voice_generation
    config_file=tmp_path/'local.env'
    runtime=tmp_path/'python runtime';runtime.write_text('test')
    model=tmp_path/'model weights';model.mkdir()
    monkeypatch.setattr(voice_generation,'LOCAL_CONFIG_PATH',config_file)
    config_file.write_text(f"CLEANCUT_TTS_QWEN_PYTHON='{runtime}'\nCLEANCUT_TTS_QWEN_MODEL_DIR='{model}'\n")
    assert voice_generation.model_config('qwen3-tts-base')[2] is True
    config_file.write_text(f"CLEANCUT_TTS_QWEN_PYTHON='{runtime}'\nCLEANCUT_TTS_QWEN_MODEL_DIR='{tmp_path / 'missing'}'\n")
    assert voice_generation.model_config('qwen3-tts-base')[2] is False


def test_saved_voice_generates_without_audio_upload(client, recording, configured, monkeypatch):
    from tests.conftest import reference_wav_bytes
    reference=client.post('/api/voice-library',data={'name':'已有声音','options':json.dumps(options())},files={'file':('ref.wav',reference_wav_bytes(),'audio/wav')})
    assert reference.status_code==201
    profile_id=reference.json()['id']
    monkeypatch.setattr(voice_generation,'run_adapter',lambda model,settings,request_path,output,log:write_candidate(request_path, output))
    response=client.post(f'/api/sessions/{recording[0]}/voice-jobs',data={'options':json.dumps(options(voice_profile_id=profile_id))})
    assert response.status_code==202,response.text
    latest=client.get(f'/api/sessions/{recording[0]}/voice-jobs').json()[0]
    assert latest['status']=='COMPLETED'
    assert latest['options']['voice_profile_id']==profile_id
    assert client.get(f'/api/voice-library/{profile_id}/audio').status_code==200
