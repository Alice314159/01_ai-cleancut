from app.models import VoiceGenerationJob, SessionDraft, RoleAssignment
from app.services import voice_generation
from tests.test_voice_generation import client, recording, configured, submit, write_candidate


def test_candidate_names_final_marker_and_delete_preserve_other_results(client, recording, configured, reference_webm_file, monkeypatch, isolated_backend):
    monkeypatch.setattr(voice_generation, 'run_adapter', lambda m,s,r,o,l: write_candidate(r,o))
    sid = recording[0]
    submit(client,sid,reference_webm_file)
    submit(client,sid,reference_webm_file)
    jobs = client.get(f'/api/sessions/{sid}/voice-jobs').json()
    first, second = jobs
    prefix = f'/api/sessions/{sid}/voice-jobs/'
    assert client.patch(prefix+first['id'],json={'name':'自然版','final':True}).status_code == 200
    assert client.patch(prefix+second['id'],json={'final':True}).status_code == 200
    jobs = client.get(f'/api/sessions/{sid}/voice-jobs').json()
    assert jobs[0]['options']['candidate_name'] == '自然版'
    assert not jobs[0]['options']['candidate_final'] and jobs[1]['options']['candidate_final']
    assert client.patch(prefix+first['id'],json={'name':'x'*81}).status_code == 422
    with isolated_backend() as db:
        db.add(RoleAssignment(session_id=sid,role='REFERENCE_SOURCE',audio_version_id=first['resultVersionId']))
        db.commit()
    assert client.delete(prefix+first['id']).status_code == 409
    assert client.delete(prefix+second['id']).status_code == 204
    assert client.get(f"/api/sessions/{sid}/versions/{first['resultVersionId']}/audio").status_code == 200
    assert client.get(f"/api/sessions/{sid}/versions/{second['resultVersionId']}/audio").status_code == 404
    assert len(client.get(f'/api/sessions/{sid}/voice-jobs').json()) == 1


def test_mode_is_saved_per_project_and_running_job_takes_precedence(client, recording, isolated_backend):
    sid = recording[0]
    url = f'/api/sessions/{sid}/voice-studio'
    assert client.get(url).json()['mode'] == 'single'
    assert client.put(url,json={'mode':'dialogue'}).status_code == 200
    assert client.get(url).json()['mode'] == 'dialogue'
    assert client.put(url,json={'mode':'invalid'}).status_code == 422
    with isolated_backend() as db:
        db.add(VoiceGenerationJob(session_id=sid,model='index-tts-2.5',options={'text':'hello'},status='QUEUED'))
        db.commit()
    assert client.get(url).json()['mode'] == 'single'
    assert client.get('/api/sessions/missing/voice-studio').status_code == 404


def test_ignored_review_flags_persist_without_changing_asr_and_reset_on_regeneration(client, recording, configured, reference_webm_file, monkeypatch):
    monkeypatch.setattr(voice_generation, 'run_adapter', lambda m,s,r,o,l: write_candidate(r,o))
    sid=recording[0]
    submit(client,sid,reference_webm_file)
    url=f'/api/sessions/{sid}/voice-jobs'
    job=client.get(url).json()[0]
    prefix=url+'/'+job['id']
    index=job['options']['segments'][0]['index']
    original=job['verification']
    response=client.patch(prefix,json={'ignored_index':index,'ignored':True})
    assert response.status_code==200
    reread=client.get(url).json()[0]
    assert reread['options']['ignored_review_indexes']==[index]
    assert reread['verification']==original
    assert client.patch(prefix,json={'ignored_index':999,'ignored':True}).status_code==422
    assert client.patch(prefix,json={'ignored_index':index}).status_code==422
    assert client.post(prefix+'/regenerate',json={'index':index,'text':'新的句子。'}).status_code==202
    assert not client.get(url).json()[0]['options'].get('ignored_review_indexes')
    assert client.patch(prefix,json={'ignored_index':index,'ignored':False}).json()['options']['ignored_review_indexes']==[]
