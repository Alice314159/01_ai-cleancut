import json
from fastapi.testclient import TestClient


def test_incomplete_voice_draft_restores_state_and_audio_and_checks_revision(isolated_backend):
    from app.main import app
    with TestClient(app) as client:
        sid=client.post('/api/sessions',json={'captureMode':'script','title':'incomplete'}).json()['id']
        url=f'/api/sessions/{sid}/drafts/single'
        assert client.get(url).json()['state'] is None
        state={'text':'尚未完成的文稿','voiceStep':2,'language':'zh','modelId':'qwen3-tts-base','referenceText':'参考文字'}
        payload={'state':json.dumps(state),'revision':'0','keys':'["reference"]'}
        result=client.put(url,data=payload,files={'files':('reference.wav',b'RIFF-test','audio/wav')})
        assert result.status_code==200,result.text
        assert result.json()['revision']==1
        restored=client.get(url).json()
        assert restored['state']==state
        assert restored['files']['reference']['name']=='reference.wav'
        assert client.get(url+'/files/reference').content==b'RIFF-test'
        assert client.put(url,data=payload).status_code==422
        payload['keys']='[]'
        assert client.put(url,data=payload).status_code==409
        assert client.get(url).json()['state']==state
        row=next(item for item in client.get('/api/sessions').json() if item['id']==sid)
        assert row['hasVoiceDraft'] is True
        assert row['hasRender'] is False
    with TestClient(app) as restarted:
        assert restarted.get(url).json()['state']['voiceStep']==2
        assert restarted.get(url+'/files/reference').content==b'RIFF-test'
        assert restarted.delete('/api/sessions/'+sid).status_code==204
        from app.models import SessionDraft
        with isolated_backend() as db:assert db.query(SessionDraft).count()==0


def test_drafts_reuse_identical_reference_and_do_not_change_other_scope(isolated_backend):
    from app.main import app
    from app.services import storage
    with TestClient(app) as client:
        sid=client.post('/api/sessions',json={'captureMode':'script'}).json()['id']
        url=f'/api/sessions/{sid}/drafts/dialogue'
        for revision in range(2):
            response=client.put(url,data={'state':json.dumps({'dialogueStep':revision}),'revision':str(revision),'keys':'["老师/旁白"]'},files={'files':('ref.wav',b'audio','audio/wav')})
            assert response.status_code==200,response.text
        assert len(list(storage.session_dir(sid).glob('draft-ref-*')))==1
        assert client.get(url+'/files/老师%2F旁白').content==b'audio'
        assert client.get(f'/api/sessions/{sid}/drafts/single').json()['revision']==0


def test_replaced_and_removed_references_are_cleaned_only_after_success(isolated_backend):
    from app.main import app
    from app.services import storage
    with TestClient(app) as client:
        sid = client.post('/api/sessions', json={'captureMode': 'script'}).json()['id']
        url = f'/api/sessions/{sid}/drafts/single'
        def save(revision, content):
            data = {'state': '{}', 'revision': str(revision), 'keys': '["reference"]' if content else '[]'}
            return client.put(url, data=data, files={'files': ('ref.wav', content, 'audio/wav')} if content else None)
        assert save(0, b'first').status_code == 200
        assert save(1, b'second').status_code == 200
        directory = storage.session_dir(sid)
        assert [p.read_bytes() for p in directory.glob('draft-ref-*')] == [b'second']
        # A stale writer must neither replace the reference nor retain its uploaded file.
        assert save(1, b'conflict').status_code == 409
        assert client.get(url + '/files/reference').content == b'second'
        assert len(list(directory.glob('draft-ref-*'))) == 1
        assert save(2, None).status_code == 200
        assert client.get(url).json()['files'] == {}
        assert not list(directory.glob('draft-ref-*'))


def test_cleanup_failure_does_not_invalidate_committed_draft(isolated_backend, monkeypatch):
    from pathlib import Path
    from app.main import app
    from app.services import storage
    with TestClient(app) as client:
        sid = client.post('/api/sessions', json={'captureMode': 'script'}).json()['id']
        url = f'/api/sessions/{sid}/drafts/single'
        assert client.put(url, data={'state': '{}', 'revision': '0', 'keys': '["r"]'},
                          files={'files': ('r.wav', b'old')}).status_code == 200
        old = next(storage.session_dir(sid).glob('draft-ref-*'))
        unlink = Path.unlink
        def fail_old(path, *args, **kwargs):
            if path == old:
                raise PermissionError('cleanup denied')
            return unlink(path, *args, **kwargs)
        monkeypatch.setattr(Path, 'unlink', fail_old)
        response = client.put(url, data={'state': '{"text":"new"}', 'revision': '1', 'keys': '["r"]'},
                              files={'files': ('r.wav', b'new')})
        assert response.status_code == 200
        assert response.json()['revision'] == 2
        assert client.get(url + '/files/r').content == b'new'
        assert client.get(url).json()['state']['text'] == 'new'
