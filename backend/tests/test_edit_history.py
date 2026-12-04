from app.models import EditDecision, EditHistory
from tests.test_rendering import recording, client, add_decision
from tests.test_retakes import upload


def revisions(client, session_id):
    return {d['id']: d['revision'] for d in client.get(f'/api/sessions/{session_id}/decisions').json()}


def restore(client, session_id, direction, expected=None):
    return client.post(f'/api/sessions/{session_id}/history/{direction}', json={
        'expectedRevisions': revisions(client, session_id) if expected is None else expected})


def test_delete_undo_redo_survives_reload_and_keeps_render_history(client, recording):
    sid = recording[0]
    created = client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 500, 'endMs': 1000}).json()
    output = client.post(f'/api/sessions/{sid}/render').json()
    assert restore(client, sid, 'undo').json() == []
    assert client.get(f'/api/sessions/{sid}/render').json()['stale']
    for _ in range(3):
        response = restore(client, sid, 'redo')
        assert response.status_code == 200
        decision = response.json()[0]
        assert decision['id'] == created['id'] and decision['revision'] > created['revision']
        created = decision
        assert restore(client, sid, 'undo').json() == []
    assert client.get(f"/api/sessions/{sid}/versions/{output['version']['id']}/audio").status_code == 200


def test_new_edit_discards_redo_and_stale_restore_is_rejected(client, recording):
    sid = recording[0]
    client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 100, 'endMs': 200})
    old = revisions(client, sid)
    client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 400, 'endMs': 500})
    assert restore(client, sid, 'undo', old).status_code == 409
    assert restore(client, sid, 'undo').status_code == 200
    client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 700, 'endMs': 800})
    assert not client.get(f'/api/sessions/{sid}/history').json()['canRedo']
    assert restore(client, sid, 'redo').status_code == 409


def test_retake_undo_restores_superseded_choices(client, recording, isolated_backend):
    sid = recording[0]
    old_id = add_decision(isolated_backend, sid, 600, 800)
    response = upload(client, recording)
    assert response.status_code == 201
    assert restore(client, sid, 'undo').status_code == 200
    choices = client.get(f'/api/sessions/{sid}/decisions').json()
    assert len(choices) == 1 and choices[0]['id'] == old_id and choices[0]['accepted']
    assert restore(client, sid, 'redo').status_code == 200
    assert len(client.get(f'/api/sessions/{sid}/decisions').json()) == 2
    assert client.delete(f'/api/sessions/{sid}').status_code == 204
    with isolated_backend() as db:
        assert db.query(EditHistory).count() == 0


def test_external_candidates_prevent_history_overwrite(client, recording, isolated_backend):
    sid = recording[0]
    client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 100, 'endMs': 200})
    add_decision(isolated_backend, sid, 900, 1000, source='transcript_rule', accepted=None)
    assert not client.get(f'/api/sessions/{sid}/history').json()['canUndo']
    assert restore(client, sid, 'undo').status_code == 409
    assert len(client.get(f'/api/sessions/{sid}/decisions').json()) == 2


def test_revision_cannot_be_reused_after_undoing_adjacent_commands(client, recording):
    sid = recording[0]
    decision = client.post(f'/api/sessions/{sid}/decisions', json={'startMs': 100, 'endMs': 200}).json()
    path = f"/api/sessions/{sid}/decisions/{decision['id']}"
    changed = client.patch(path, json={'accepted': False, 'expectedRevision': decision['revision']}).json()
    assert restore(client, sid, 'undo').status_code == 200
    latest = revisions(client, sid)[decision['id']]
    assert restore(client, sid, 'undo').json() == []
    recreated = restore(client, sid, 'redo').json()[0]
    assert recreated['revision'] > latest
    assert client.patch(path, json={'accepted': False, 'expectedRevision': changed['revision']}).status_code == 409
