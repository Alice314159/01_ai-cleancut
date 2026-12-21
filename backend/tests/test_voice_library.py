import pytest
from fastapi.testclient import TestClient
from tests.conftest import reference_wav_bytes

@pytest.fixture
def client(isolated_backend):
    from app.main import app
    with TestClient(app) as client:yield client


def test_named_reference_persists_independently_of_sessions(client, isolated_backend):
    import json
    options={'model':'index-tts-2.5','reference_text':'测试参考声音','language':'zh','style':'自然','speed':1.1,'emotion_strength':.6}
    result=client.post('/api/voice-library',data={'name':'自然口播','options':json.dumps(options)},files={'file':('reference.wav',reference_wav_bytes(),'audio/wav')})
    assert result.status_code==201,result.text
    voice=result.json();voice_id=voice['id']
    assert voice['kind']=='reference_profile'
    assert voice['options']['speed']==1.1
    assert client.get(f'/api/voice-library/{voice_id}/audio').content[:4]==b'RIFF'
    assert client.post('/api/voice-library',data={'name':'自然口播','options':json.dumps(options)},files={'file':('r.wav',reference_wav_bytes())}).status_code==409
    assert client.patch(f'/api/voice-library/{voice_id}',json={'name':'我的声音'}).status_code==200
    from app.main import app
    with TestClient(app) as restarted:
        assert restarted.get('/api/voice-library').json()[0]['name']=='我的声音'
        assert restarted.get(f'/api/voice-library/{voice_id}/audio').status_code==200


def test_bad_reference_does_not_leave_profile(client):
    response=client.post('/api/voice-library',data={'name':'broken','options':'{"model":"index-tts-2.5"}'},files={'file':('bad.wav',b'broken')})
    assert response.status_code==422
    assert client.get('/api/voice-library').json()==[]
    assert client.get('/api/voice-library/missing/audio').status_code==404


def test_auto_name_handles_existing_name(client):
    import json
    payload={'name':'我的声音-20261116-01','auto_name':'true','options':json.dumps({'model':'index-tts-2.5'})}
    first=client.post('/api/voice-library',data=payload,files={'file':('ref.wav',reference_wav_bytes())})
    second=client.post('/api/voice-library',data=payload,files={'file':('ref.wav',reference_wav_bytes())})
    assert first.status_code==201
    assert second.status_code==201
    assert first.json()['name']=='我的声音-20261116-01'
    assert second.json()['name']=='我的声音-20261116-02'


def test_reference_decoding_does_not_hold_database_write_lock(client, isolated_backend, monkeypatch):
    from app.models import RecordingSession
    from app.routers import voice_library
    sid = client.post('/api/sessions', json={'captureMode': 'script'}).json()['id']
    normalize = voice_library.normalize_reference
    def normalize_with_concurrent_write(source, destination):
        with isolated_backend() as db:
            db.get(RecordingSession, sid).title = 'updated while decoding'
            db.commit()
        normalize(source, destination)
    monkeypatch.setattr(voice_library, 'normalize_reference', normalize_with_concurrent_write)
    response = client.post('/api/voice-library', data={'name': 'unlocked', 'options': '{"model":"index-tts-2.5"}'},
                           files={'file': ('reference.wav', reference_wav_bytes())})
    assert response.status_code == 201, response.text
    assert client.get('/api/sessions/' + sid).json()['title'] == 'updated while decoding'


def test_concurrent_auto_names_are_allocated_after_decoding(client, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from app.routers import voice_library
    normalize = voice_library.normalize_reference
    ready = Barrier(2)
    def simultaneous_decode(source, destination):
        normalize(source, destination)
        ready.wait(timeout=5)
    monkeypatch.setattr(voice_library, 'normalize_reference', simultaneous_decode)
    audio = reference_wav_bytes()
    def save():
        return client.post('/api/voice-library',
                           data={'name': '我的声音-20261128-01', 'auto_name': 'true', 'options': '{"model":"index-tts-2.5"}'},
                           files={'file': ('reference.wav', audio)})
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(save) for _ in range(2)]
        responses = [future.result(timeout=10) for future in futures]
    assert [response.status_code for response in responses] == [201, 201]
    assert {response.json()['name'] for response in responses} == {'我的声音-20261128-01', '我的声音-20261128-02'}


def test_failed_commit_removes_published_reference(isolated_backend, monkeypatch):
    from io import BytesIO
    from fastapi import UploadFile
    from app.routers import voice_library
    from app.models import VoiceProfile
    with isolated_backend() as db:
        def fail_commit():
            raise RuntimeError('commit failed')
        monkeypatch.setattr(db, 'commit', fail_commit)
        with pytest.raises(RuntimeError, match='commit failed'):
            voice_library.save_profile('rollback', False, '{"model":"index-tts-2.5"}',
                                       UploadFile(file=BytesIO(reference_wav_bytes()), filename='ref.wav'), db)
    with isolated_backend() as db:
        assert db.query(VoiceProfile).count() == 0
    assert not list(voice_library.directory().glob('*.wav'))


def test_saved_voice_can_be_deleted_with_its_recording(client):
    import json
    from app.routers.voice_library import directory
    options = {'model': 'index-tts-2.5'}
    voice = client.post('/api/voice-library', data={'name': '要删的声音', 'options': json.dumps(options)},
                        files={'file': ('ref.wav', reference_wav_bytes())}).json()
    kept = client.post('/api/voice-library', data={'name': '留下的声音', 'options': json.dumps(options)},
                       files={'file': ('ref.wav', reference_wav_bytes())}).json()
    recording = directory() / (voice['id'] + '.wav')
    assert recording.is_file()
    assert client.delete(f"/api/voice-library/{voice['id']}").status_code == 204
    assert not recording.exists()
    assert [v['id'] for v in client.get('/api/voice-library').json()] == [kept['id']]
    assert client.get(f"/api/voice-library/{voice['id']}/audio").status_code == 404
    assert client.delete(f"/api/voice-library/{voice['id']}").status_code == 404
    # The name is free again.
    again = client.post('/api/voice-library', data={'name': '要删的声音', 'options': json.dumps(options)},
                        files={'file': ('ref.wav', reference_wav_bytes())})
    assert again.status_code == 201


def test_deleted_voice_cannot_start_new_generation(isolated_backend):
    import pytest
    from app.services import voice_generation
    with isolated_backend() as db, pytest.raises(ValueError, match='已不存在'):
        voice_generation.saved_reference(db, 'voice_missing')


def test_saved_voice_properties_can_be_edited(client):
    import json
    options = {'model': 'index-tts-2.5', 'reference_text': '旧文字', 'language': 'zh', 'style': '自然', 'speed': 1.0, 'emotion_strength': .6}
    voice = client.post('/api/voice-library', data={'name': '我的声音', 'options': json.dumps(options)},
                        files={'file': ('ref.wav', reference_wav_bytes())}).json()
    quality = voice['quality']
    changed = client.patch(f"/api/voice-library/{voice['id']}", json={
        'name': '我的声音 · 慢一点', 'options': {'reference_text': '新文字', 'speed': 0.9, 'style': '温和', 'language': 'auto'}})
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert body['name'] == '我的声音 · 慢一点'
    assert body['options']['reference_text'] == '新文字'
    assert body['options']['speed'] == 0.9 and body['options']['style'] == '温和' and body['options']['language'] == 'auto'
    assert body['options']['model'] == 'index-tts-2.5'      # untouched fields stay
    assert body['quality'] == quality                       # same recording, same quality report
    listed = client.get('/api/voice-library').json()[0]
    assert listed['options']['speed'] == 0.9
    # Values outside the allowed range are refused and nothing changes.
    assert client.patch(f"/api/voice-library/{voice['id']}", json={'options': {'speed': 5}}).status_code == 422
    assert client.get('/api/voice-library').json()[0]['options']['speed'] == 0.9
    assert client.patch(f"/api/voice-library/{voice['id']}", json={'options': {'model': 'unknown'}}).status_code == 422
    # Renaming alone still works as before.
    assert client.patch(f"/api/voice-library/{voice['id']}", json={'name': '只改名字'}).json()['options']['speed'] == 0.9
