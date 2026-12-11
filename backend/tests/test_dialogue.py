import io
import json
from pathlib import Path
import sys
import wave
import zipfile

import numpy as np
import pytest
from app.services import dialogue_script, voice_generation
from tests.test_voice_generation import client, configured

TEXT = '旁白：开场。\n老师：欢迎。\n旁白：结束。'


def role(model='index-tts-2.5'):
    return dict(model=model, reference_text='参考语音内容', language='zh', style='', speed=1, emotion_strength=.6)


def create_workspace(client):
    return client.post('/api/sessions', json={'captureMode': 'script', 'title': '多人文稿'}).json()['id']


@pytest.fixture()
def dialogue_engine(configured, monkeypatch, tmp_path):
    monkeypatch.setenv('CLEANCUT_TTS_QWEN_PYTHON', sys.executable)
    monkeypatch.setenv('CLEANCUT_TTS_QWEN_MODEL_DIR', str(tmp_path / 'models'))
    calls = []
    def adapter(model, settings, request_path, output, log_path):
        request = json.loads(request_path.read_text())
        calls.append(request)
        directory = Path(request['parts_directory'])
        directory.mkdir(parents=True)
        for part in request['utterances']:
            value = 1000 + sum(map(ord, part['text'])) % 1000
            with wave.open(str(directory / f"{part['index']}.wav"), 'wb') as audio:
                audio.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
                audio.writeframes(np.full(2400, value, dtype='<i2').tobytes())
        output.write_text('done')
    monkeypatch.setattr(voice_generation, 'run_adapter', adapter)
    return calls


def submit(client, sid, reference, **changes):
    options = dict(text=TEXT, roles={'旁白': role(), '老师': role('qwen3-tts-base')}, paragraph_pause_ms=200, confirmed=True)
    options.update(changes)
    return client.post(f'/api/sessions/{sid}/dialogue-jobs', data={'options': json.dumps(options)}, files=[
        ('files', ('a.webm', reference.read_bytes(), 'audio/webm')),
        ('files', ('b.webm', reference.read_bytes(), 'audio/webm')),
    ])


def latest(client, sid):
    return client.get(f'/api/sessions/{sid}/dialogue-jobs').json()[0]


def audio_bytes(client, sid, version):
    response = client.get(f'/api/sessions/{sid}/versions/{version}/audio')
    assert response.status_code == 200
    return response.content


def samples(payload):
    with wave.open(io.BytesIO(payload)) as audio:
        assert audio.getframerate() == 24000 and audio.getnchannels() == 1
        return np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2')


def test_role_labels_continuations_and_standalone_pauses():
    result = dialogue_script.plan('开场\n【老师】你好。\n下一句。\n[pause:0.4s]\n我：[停顿:200ms]谢谢。', 100)
    assert result['roles'] == ['旁白', '老师', '我']
    assert [p['role'] for p in result['parts'] if 'text' in p] == ['旁白', '老师', '老师', '我']
    assert result['warnings']
    assert any(p.get('pause_ms') == 400 for p in result['parts'])
    assert all('【老师】' not in p.get('text', '') for p in result['parts'])
    assert dialogue_script.plan('https://example.com')['roles'] == ['旁白']
    with pytest.raises(ValueError):
        dialogue_script.plan('\n'.join(f'角色{i}：你好' for i in range(9)))


def test_generation_groups_speakers_but_assembles_original_dialogue_order(client, dialogue_engine, reference_webm_file):
    sid = create_workspace(client)
    assert submit(client, sid, reference_webm_file).status_code == 202
    job = latest(client, sid)
    assert job['status'] == 'COMPLETED', job
    assert len(dialogue_engine) == 2
    assert [p['index'] for p in dialogue_engine[0]['utterances']] == [0, 2]
    assert [p['index'] for p in dialogue_engine[1]['utterances']] == [1]
    assert dialogue_engine[0]['model'] != dialogue_engine[1]['model']
    lines = job['options']['segments']
    assert [p['role'] for p in lines] == ['旁白', '老师', '旁白']
    assert [(p['startMs'], p['endMs']) for p in lines] == [(0, 100), (300, 400), (600, 700)]
    whole = samples(audio_bytes(client, sid, job['resultVersionId']))
    assert len(whole) == 16800
    assert np.all(whole[2400:7200] == 0)
    assert client.get(f'/api/sessions/{sid}/voice-jobs').json() == []


def test_regenerates_only_one_line_and_preserves_old_audio(client, dialogue_engine, reference_webm_file):
    sid = create_workspace(client)
    submit(client, sid, reference_webm_file)
    old = latest(client, sid)
    old_master = audio_bytes(client, sid, old['resultVersionId'])
    old_lines = [audio_bytes(client, sid, line['audioVersionId']) for line in old['options']['segments']]
    dialogue_engine.clear()
    response = client.post(f"/api/sessions/{sid}/dialogue-jobs/{old['id']}/regenerate", json={'index': 1, 'text': '新的欢迎语。', 'speed': 1, 'style': ''})
    assert response.status_code == 202
    new = latest(client, sid)
    assert new['status'] == 'COMPLETED', new
    assert len(dialogue_engine) == 1 and dialogue_engine[0]['utterances'] == [{'index': 1, 'text': '新的欢迎语。'}]
    new_lines = [audio_bytes(client, sid, line['audioVersionId']) for line in new['options']['segments']]
    assert old_lines[0] == new_lines[0] and old_lines[2] == new_lines[2]
    assert old_lines[1] != new_lines[1]
    assert audio_bytes(client, sid, old['resultVersionId']) == old_master
    assert new['options']['segments'][1]['text'] == '新的欢迎语。'


def test_export_stems_are_aligned_and_references_are_not_exported(client, dialogue_engine, reference_webm_file):
    sid = create_workspace(client)
    submit(client, sid, reference_webm_file)
    job = latest(client, sid)
    path = f"/api/sessions/{sid}/dialogue-jobs/{job['id']}/export"
    subtitles = client.get(path + '?format=srt').text
    assert '[老师] 欢迎。' in subtitles and '00:00:00,300 --> 00:00:00,400' in subtitles
    response = client.get(path + '?format=zip')
    assert response.status_code == 200
    with zipfile.ZipFile(io.BytesIO(response.content)) as zipped:
        assert set(zipped.namelist()) == {'dialogue.wav', 'dialogue.srt', 'role_01.wav', 'role_02.wav', 'manifest.json'}
        whole, first, second = [samples(zipped.read(name)) for name in ('dialogue.wav', 'role_01.wav', 'role_02.wav')]
        assert len(whole) == len(first) == len(second)
        np.testing.assert_array_equal(first.astype(np.int32) + second.astype(np.int32), whole)
        assert np.all(second[:7200] == 0) and np.all(second[9600:] == 0)
        assert json.loads(zipped.read('manifest.json'))['roles'][1]['name'] == '老师'
    assert client.delete(f'/api/sessions/{sid}').status_code == 204


def test_requires_confirmed_role_map_and_each_reference(client, dialogue_engine, reference_webm_file):
    sid = create_workspace(client)
    assert submit(client, sid, reference_webm_file, confirmed=False).status_code == 422
    assert submit(client, sid, reference_webm_file, roles={'旁白': role()}).status_code == 422
    assert client.get(f'/api/sessions/{sid}/dialogue-jobs').json() == []


def test_failed_local_regeneration_does_not_replace_old_candidate(client, dialogue_engine, reference_webm_file, monkeypatch):
    sid = create_workspace(client)
    submit(client, sid, reference_webm_file)
    old = latest(client, sid)
    payload = audio_bytes(client, sid, old['resultVersionId'])
    def fail(*args):
        raise ValueError('角色模型测试失败')
    monkeypatch.setattr(voice_generation, 'run_adapter', fail)
    assert client.post(f"/api/sessions/{sid}/dialogue-jobs/{old['id']}/regenerate", json={'index': 0, 'text': '更新台词'}).status_code == 202
    assert latest(client, sid)['status'] == 'FAILED'
    assert audio_bytes(client, sid, old['resultVersionId']) == payload


def test_interrupted_dialogue_retains_checkpoints_and_existing_candidates(client, dialogue_engine, reference_webm_file):
    from app import db as db_module
    from app.models import VoiceGenerationJob
    from app.services import dialogue, storage
    sid = create_workspace(client)
    submit(client, sid, reference_webm_file)
    completed = latest(client, sid)
    with db_module.SessionLocal() as db:
        job = VoiceGenerationJob(session_id=sid, model='multi-role', options={'kind': 'dialogue'}, status='GENERATING')
        db.add(job); db.commit(); job_id = job.id
    retained = dialogue.assets(sid, job_id)
    retained.mkdir()
    (retained / 'private-reference.wav').write_bytes(b'partial reference')
    work = Path(storage.session_dir(sid)) / ('.' + job_id)
    work.mkdir()
    voice_generation.recover_interrupted_jobs()
    assert retained.exists() and work.exists()
    assert dialogue.assets(sid, completed['id']).exists()
    assert audio_bytes(client, sid, completed['resultVersionId'])


def test_saved_role_voices_need_no_uploads(client,dialogue_engine):
    from tests.conftest import reference_wav_bytes
    profile=client.post('/api/voice-library',data={'name':'角色声音','options':json.dumps(role())},files={'file':('ref.wav',reference_wav_bytes())})
    assert profile.status_code==201
    profile_id=profile.json()['id']
    roles={'旁白':{**role(),'voice_profile_id':profile_id},'老师':{**role('qwen3-tts-base'),'voice_profile_id':profile_id}}
    sid=create_workspace(client)
    response=client.post(f'/api/sessions/{sid}/dialogue-jobs',data={'options':json.dumps({'text':TEXT,'roles':roles,'confirmed':True})})
    assert response.status_code==202,response.text
    assert latest(client,sid)['status']=='COMPLETED'


def test_long_dialogue_has_no_segment_cap_but_marked_pauses_are_capped():
    result = dialogue_script.plan('\n'.join(f'{"甲" if i % 2 else "乙"}：第{i}句。' for i in range(200)), 500)
    assert sum('text' in part for part in result['parts']) == 200
    assert all('paragraph' not in part for part in result['parts'])
    with pytest.raises(ValueError, match='停顿'):
        dialogue_script.plan('甲：开始' + '[停顿:5s]继续' * 25)
