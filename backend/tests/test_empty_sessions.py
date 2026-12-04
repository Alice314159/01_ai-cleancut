import json
import pytest
from app import config
from app.models import RecordingSession, Warning as WarningModel, VoiceGenerationJob
from app.services import empty_sessions
from tests.test_api import client


def create(client, mode='live'):
    return client.post('/api/sessions', json={'captureMode': mode}).json()['id']


def test_empty_placeholder_is_hidden_and_discard_is_idempotent(client, isolated_backend):
    sid = create(client)
    assert client.get('/api/sessions').json() == []
    # The active page can still use its temporary identifier before any recording exists.
    assert client.get(f'/api/sessions/{sid}').status_code == 200
    directory = config.AUDIO_DIR / sid
    directory.mkdir()
    (directory / 'raw.webm').touch()
    with isolated_backend() as db:
        db.add(WarningModel(session_id=sid, scope='session', code='no_audio', message='empty', stage='merge'))
        db.commit()
    url = f'/api/sessions/{sid}/discard-empty'
    assert client.post(url).json() == {'discarded': True}
    assert client.post(url).json() == {'discarded': True}
    assert client.get(f'/api/sessions/{sid}').status_code == 404
    assert not directory.exists()
    with isolated_backend() as db:
        assert db.query(WarningModel).filter_by(session_id=sid).count() == 0


@pytest.mark.parametrize('status', ['RECORDING', 'PAUSED', 'IMPORTING', 'DEVICE_LOST', 'RECONNECTING'])
def test_zero_duration_active_capture_is_not_discarded(client, isolated_backend, status):
    sid = create(client)
    with isolated_backend() as db:
        db.get(RecordingSession, sid).capture_status = status
        db.commit()
    assert client.post(f'/api/sessions/{sid}/discard-empty').json() == {'discarded': False}
    assert any(item['id'] == sid for item in client.get('/api/sessions').json())


@pytest.mark.parametrize('field,value', [('total_duration_ms', 1), ('committed_duration_ms', 1),
                                      ('live_analysis_status', 'FINALIZING'), ('processing_status', 'QUEUED')])
def test_duration_and_processing_are_checked_on_server(client, isolated_backend, field, value):
    sid = create(client)
    with isolated_backend() as db:
        setattr(db.get(RecordingSession, sid), field, value)
        db.commit()
    assert client.post(f'/api/sessions/{sid}/discard-empty').json()['discarded'] is False


def test_received_audio_is_kept_even_if_duration_is_unknown(client):
    sid = create(client)
    directory = config.AUDIO_DIR / sid
    directory.mkdir()
    path = directory / 'raw.webm'
    path.write_bytes(b'received audio awaiting analysis')
    assert client.post(f'/api/sessions/{sid}/discard-empty').json()['discarded'] is False
    assert client.get('/api/sessions').json()[0]['id'] == sid
    assert path.read_bytes() == b'received audio awaiting analysis'


def test_voice_draft_without_generated_audio_is_kept(client):
    sid = create(client, 'script')
    assert client.put(f'/api/sessions/{sid}/drafts/single', data={
        'state': json.dumps({'text': '尚未生成的文稿'}), 'revision': '0', 'keys': '[]'}).status_code == 200
    assert client.post(f'/api/sessions/{sid}/discard-empty').json()['discarded'] is False
    assert client.get('/api/sessions').json()[0]['hasVoiceDraft'] is True


def test_voice_job_and_restart_cleanup_preserve_work(client, isolated_backend):
    empty = create(client)
    job_sid = create(client, 'script')
    with isolated_backend() as db:
        db.add(VoiceGenerationJob(session_id=job_sid, model='index-tts-2.5', status='FAILED', options={'text':'文稿'}))
        db.commit()
    empty_sessions.recover()
    assert client.get(f'/api/sessions/{empty}').status_code == 404
    assert client.get(f'/api/sessions/{job_sid}').status_code == 200
    assert client.post(f'/api/sessions/{job_sid}/discard-empty').json()['discarded'] is False


def test_listing_does_not_delete_a_placeholder_in_an_open_editor(client):
    sid = create(client)
    assert client.get('/api/sessions').json() == []
    assert client.get(f'/api/sessions/{sid}').status_code == 200


def test_connected_recorder_cannot_be_discarded_before_start(client):
    from app.ws.connection_manager import manager
    sid = create(client)
    # A WebSocket has connected but has not sent its start control yet.
    manager._active[sid] = object()
    try:
        assert client.post(f'/api/sessions/{sid}/discard-empty').json()['discarded'] is False
    finally:
        manager.disconnect(sid)
    assert client.post(f'/api/sessions/{sid}/discard-empty').json()['discarded'] is True
