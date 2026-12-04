import json
from app import config
from app.models import RecordingSession, VoiceGenerationJob
from tests.test_api import client


def create(client):
    return client.post('/api/sessions',json={'captureMode':'script','title':'文稿配音'}).json()['id']


def save(client,sid,state,revision=0):
    return client.put(f'/api/sessions/{sid}/drafts/single',data={'state':json.dumps(state),'revision':str(revision),'keys':'[]'})


def test_generic_titles_derive_from_script_and_manual_titles_win(client):
    sid=create(client)
    save(client,sid,{'text':'你好世界。[停顿:500ms]\n这是今天的故事。'})
    listed=client.get('/api/sessions').json()[0]
    assert listed['title']=='你好世界。 这是今天的故事。'
    assert client.get(f'/api/sessions/{sid}').json()['title']==listed['title']
    assert client.patch(f'/api/sessions/{sid}',json={'title':'我的第三期播客'}).status_code==200
    save(client,sid,{'text':'新的文稿'},1)
    assert client.get('/api/sessions').json()[0]['title']=='我的第三期播客'


def test_legacy_voice_job_supplies_title_without_draft(client,isolated_backend):
    sid=create(client)
    with isolated_backend() as db:
        db.add(VoiceGenerationJob(session_id=sid,model='test',status='FAILED',options={'text':'旧项目的具体内容'}));db.commit()
    row=client.get('/api/sessions').json()[0]
    assert row['title']=='旧项目的具体内容' and not row['emptyDraft']


def test_cleanup_rechecks_content_after_preview(client):
    empty=create(client); changed=create(client)
    for sid in (empty,changed):assert save(client,sid,{'text':'','modelId':'qwen3-tts-base'}).status_code==200
    assert all(row['emptyDraft'] for row in client.get('/api/sessions').json())
    save(client,changed,{'text':'刚输入的文稿，不能删除'},1)
    result=client.post('/api/sessions/cleanup-empty-drafts',json={'ids':[empty,changed]}).json()
    assert result=={'removed':[empty],'skipped':[changed]}
    assert client.get(f'/api/sessions/{empty}').status_code==404
    assert client.get(f'/api/sessions/{changed}').status_code==200


def test_cleanup_keeps_unknown_audio_and_named_drafts(client):
    audio=create(client); named=create(client)
    for sid in (audio,named):save(client,sid,{'text':''})
    (config.AUDIO_DIR/audio/'partial.wav').write_bytes(b'not yet decoded')
    client.patch(f'/api/sessions/{named}',json={'title':'保留我的计划'})
    result=client.post('/api/sessions/cleanup-empty-drafts',json={'ids':[audio,named]}).json()
    assert result['removed']==[] and len(result['skipped'])==2


def test_cleanup_keeps_active_generation_even_without_audio(client,isolated_backend):
    sid=create(client);save(client,sid,{'text':''})
    with isolated_backend() as db:
        db.get(RecordingSession,sid).processing_status='QUEUED';db.commit()
    assert client.post('/api/sessions/cleanup-empty-drafts',json={'ids':[sid]}).json()['removed']==[]
