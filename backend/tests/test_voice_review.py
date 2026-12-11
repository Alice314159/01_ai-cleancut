"""Reference quality, advisory ASR, and immutable single-line replacement end to end."""
import io
import json
from pathlib import Path
from types import SimpleNamespace
import wave

import numpy as np
import pytest
from app.models import VoiceGenerationJob
from app.services import reference_quality, speech_script, transcription, voice_generation, voice_verification
from scripts import run_tts
from tests.test_rendering import client
from tests.test_voice_generation import configured, submit


def pcm(samples, rate=24000):
    output = io.BytesIO()
    with wave.open(output, 'wb') as audio:
        audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
        audio.writeframes(np.asarray(samples, dtype='<i2').tobytes())
    return output.getvalue()


def speech(noise, seconds=10):
    from tests.conftest import speechlike_samples
    return (speechlike_samples(seconds, noise, sample_rate=24000) * 32767).astype('<i2')


@pytest.mark.parametrize('samples,level,message', [
    (np.zeros(72000), 'unusable', '有效声音不足'),
    (np.full(72000, 32767), 'unusable', '需达到 70 分'),
    (speech(0.0003), 'pass', None),
    (speech(0.005), 'warning', '底噪'),
    (speech(0.012), 'unusable', '底噪'),
])
def test_reference_acoustic_results(tmp_path, samples, level, message):
    path = tmp_path / 'ref.wav'
    path.write_bytes(pcm(samples))
    result = reference_quality.inspect_reference(path)
    assert result['level'] == level
    assert '不能确认是否单人' in result['limitations']
    assert (result['score'] >= 70) == (level != 'unusable')
    if message:
        assert message in result['messages'][0]
    else:
        assert result['score'] >= 85 and result['messages'] == []


def test_reference_score_flags_background_music_and_clipping():
    music = reference_quality.score_reference(noise_floor_db=-38, contrast_db=18, pause_tonality_db=45,
                                              active_seconds=12, rms_dbfs=-20, clipping_ratio=0)
    assert music[0] < 70
    assert {item['key'] for item in music[1] if item['hint']} == {'noise', 'contrast', 'music'}
    clean = reference_quality.score_reference(noise_floor_db=-75, contrast_db=48, pause_tonality_db=45,
                                              active_seconds=12, rms_dbfs=-24, clipping_ratio=0)
    assert clean[0] == 100 and not any(item['hint'] for item in clean[1])
    clipped = reference_quality.score_reference(noise_floor_db=-75, contrast_db=48, pause_tonality_db=20,
                                                active_seconds=12, rms_dbfs=-10, clipping_ratio=.02)
    assert {item['key'] for item in clipped[1] if item['hint']} == {'clipping', 'level'}


def test_silent_reference_rejected_and_saved_reference_can_be_checked(client):
    result = client.post('/api/voice-library', data={'name': '静音', 'options': json.dumps({'model': 'index-tts-2.5'})},
                         files={'file': ('ref.wav', pcm(np.zeros(72000)), 'audio/wav')})
    assert result.status_code == 422 and '有效声音不足' in result.json()['detail']
    result = client.post('/api/voice-library', data={'name': '嘈杂', 'options': json.dumps({'model': 'index-tts-2.5'})},
                         files={'file': ('ref.wav', pcm(speech(0.012)), 'audio/wav')})
    assert result.status_code == 422 and '需达到 70 分' in result.json()['detail']
    result = client.post('/api/voice-library', data={'name': '示例', 'options': json.dumps({'model': 'index-tts-2.5'})},
                         files={'file': ('ref.wav', pcm(speech(0.0003)), 'audio/wav')})
    assert result.status_code == 201 and result.json()['quality']['score'] >= 85
    checked = client.post(f"/api/voice-library/{result.json()['id']}/check")
    assert checked.status_code == 200 and checked.json() == result.json()['quality']


@pytest.mark.parametrize('expected,recognized,kind', [
    ('你好，世界！', '你好世界', None),
    ('Hello WORLD.', 'hello world!', None),
    ('今天去公园', '今天公园', 'possible_omission'),
    ('今天天气好', '今天天气很好', 'possible_extra'),
    ('你好世界', '你好你好世界', 'possible_repeat'),
    ('今天去公园', '今天去果园', 'possible_misread'),
])
def test_comparison_is_advisory_and_ignores_punctuation(expected, recognized, kind):
    report = voice_verification.compare(expected, recognized)
    assert report['matches'] is (kind is None)
    if kind:
        assert kind in [issue['kind'] for issue in report['issues']]
    assert report['expected'] == expected and report['recognized'] == recognized


def test_sentence_boundaries_keep_quotes_decimals_and_pauses():
    text = '他说：“你好！”然后离开。\nIt is 3.14. Next sentence![pause:250ms]结束。'
    parts = speech_script.sentence_plan(text, 600)
    assert parts == [dict(text='他说：“你好！”'), dict(text='然后离开。'), dict(pause_ms=600),
                     dict(text='It is 3.14.'), dict(text='Next sentence!'), dict(pause_ms=250), dict(text='结束。')]


@pytest.fixture()
def candidate(client, configured, reference_webm_file, monkeypatch):
    calls = []
    def speak(text, output):
        calls.append(text)
        # Distinct duration and bytes, so reuse and timeline changes are observable.
        Path(output).write_bytes(pcm(np.full(len(text) * 2400, 1000 + sum(map(ord, text)) % 5000)))
    monkeypatch.setattr(run_tts, 'load_engine', lambda request: speak)
    monkeypatch.setattr(voice_generation, 'run_adapter', lambda model, settings, request, output, log:
                        run_tts.generate_script(json.loads(request.read_text()), str(output)))
    sid = client.post('/api/sessions', json={'captureMode': 'script'}).json()['id']
    script = '你好世界。[pause:250ms]今天去公园。\n下次再见。'
    result = submit(client, sid, reference_webm_file, {'model': 'index-tts-2.5', 'text': script, 'long_form': True})
    assert result.status_code == 202, result.text
    job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert job['status'] == 'COMPLETED', job
    assert job['verification']['status'] == 'UNAVAILABLE'
    assert job['referenceCheck']['durationSeconds'] >= 3
    return sid, job, calls


def audio(client, sid, version_id):
    response = client.get(f'/api/sessions/{sid}/versions/{version_id}/audio')
    assert response.status_code == 200
    return response.content


def test_regenerates_only_one_sentence_and_preserves_original(client, candidate):
    sid, old, calls = candidate
    before = audio(client, sid, old['resultVersionId'])
    segments = old['options']['segments']
    assert calls == [line['text'] for line in segments]
    old_pieces = [audio(client, sid, line['audioVersionId']) for line in segments]
    index = segments[1]['index']
    calls.clear()
    response = client.post(f"/api/sessions/{sid}/voice-jobs/{old['id']}/regenerate", json={'index': index, 'text': '今天一起去公园。'})
    assert response.status_code == 202, response.text
    updated = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert updated['status'] == 'COMPLETED', updated
    assert calls == ['今天一起去公园。']
    assert updated['id'] != old['id'] and updated['options']['parent_job_id'] == old['id']
    assert updated['options']['text'] == old['options']['text'].replace('今天去公园。', '今天一起去公园。')
    new_segments = updated['options']['segments']
    assert audio(client, sid, new_segments[0]['audioVersionId']) == old_pieces[0]
    assert audio(client, sid, new_segments[2]['audioVersionId']) == old_pieces[2]
    assert audio(client, sid, new_segments[1]['audioVersionId']) != old_pieces[1]
    assert new_segments[1]['startMs'] == segments[1]['startMs']
    assert new_segments[2]['startMs'] == segments[2]['startMs'] + 200
    assert new_segments[1]['startMs'] - new_segments[0]['endMs'] == 250
    assert new_segments[2]['startMs'] - new_segments[1]['endMs'] == 600
    assert audio(client, sid, old['resultVersionId']) == before
    assert updated['verification']['status'] == 'UNAVAILABLE'


@pytest.mark.parametrize('body', [dict(index=1, text='静音不能改'), dict(index=-1, text='错误'),
                                      dict(index=100, text='错误'), dict(index=0, text=' '),
                                      dict(index=0, text='你好[pause:100ms]'), dict(index=True, text='错误')])
def test_regeneration_rejects_invalid_line(client, candidate, body):
    sid, old, calls = candidate
    calls.clear()
    result = client.post(f"/api/sessions/{sid}/voice-jobs/{old['id']}/regenerate", json=body)
    assert result.status_code == 422
    assert calls == []
    assert len(client.get(f'/api/sessions/{sid}/voice-jobs').json()) == 1


def test_failed_regeneration_leaves_old_candidate(client, candidate, monkeypatch):
    sid, old, _ = candidate
    before = audio(client, sid, old['resultVersionId'])
    def fail(*args):
        raise ValueError('模拟引擎失败')
    monkeypatch.setattr(voice_generation, 'run_adapter', fail)
    result = client.post(f"/api/sessions/{sid}/voice-jobs/{old['id']}/regenerate", json=dict(index=0, text='你好世界。'))
    assert result.status_code == 202
    latest = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert latest['status'] == 'FAILED'
    assert audio(client, sid, old['resultVersionId']) == before
    from app.services import storage
    assert (Path(storage.session_dir(sid)) / (latest['id'] + '_assets')).exists()
    assert latest['canResume']
    assert len(latest['readySegments']) == 2


def test_verification_retry_records_differences_and_handles_model_failure(client, candidate, monkeypatch):
    sid, job, _ = candidate
    transcript = iter(['你好世界', '今天公园', '下次再见'])
    def recognize(path, **kwargs):
        assert 'initial_prompt' not in kwargs and kwargs['condition_on_previous_text'] is False
        return iter([SimpleNamespace(text=next(transcript))]), None
    monkeypatch.setattr(transcription, 'dependency_available', lambda: True)
    monkeypatch.setattr(transcription, 'get_model', lambda *args: SimpleNamespace(transcribe=recognize))
    url = f"/api/sessions/{sid}/voice-jobs/{job['id']}/verify"
    assert client.post(url).status_code == 202
    current = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    report = current['verification']
    assert report['status'] == 'COMPLETED' and report['issueCount'] == 1
    assert report['segments'][1]['issues'][0]['kind'] == 'possible_omission'
    assert [line['index'] for line in report['segments']] == [0, 2, 4]
    assert '不保证' in report['disclaimer']
    def missing(*args):
        raise RuntimeError('offline cache missing')
    monkeypatch.setattr(transcription, 'get_model', missing)
    assert client.post(url).status_code == 202
    current = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert current['verification']['status'] == 'FAILED'
    assert current['verification']['errorCode'] == 'MODEL_UNAVAILABLE'
    assert current['verification']['segments'] == report['segments']
    assert current['verification']['resultsFromPreviousCheck'] is True
    assert current['verification']['runId'] != report['runId']
    assert current['status'] == 'COMPLETED' and current['resultVersionId'] == job['resultVersionId']
    audio(client, sid, job['resultVersionId'])


def test_active_verification_blocks_delete_duplicate_and_recovers(client, candidate, isolated_backend):
    sid, job, _ = candidate
    with isolated_backend() as db:
        saved = db.get(VoiceGenerationJob, job['id'])
        saved.verification = {'status': 'RUNNING'}
        db.commit()
    assert client.delete(f'/api/sessions/{sid}').status_code == 409
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/verify").status_code == 409
    voice_verification.recover()
    current = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert current['status'] == 'COMPLETED' and current['verification']['status'] == 'FAILED'
    assert client.delete(f'/api/sessions/{sid}').status_code == 204


def test_review_routes_are_session_scoped(client, candidate):
    _, job, calls = candidate
    other = client.post('/api/sessions', json={'captureMode': 'script'}).json()['id']
    calls.clear()
    assert client.post(f"/api/sessions/{other}/voice-jobs/{job['id']}/verify").status_code == 404
    assert client.post(f"/api/sessions/{other}/voice-jobs/{job['id']}/regenerate", json=dict(index=0, text='你好')).status_code == 404
    assert calls == []


def test_existing_candidates_survive_review_column_migration(candidate, isolated_backend):
    from app import db as db_module
    from sqlalchemy import text
    _, job, _ = candidate
    with db_module.engine.begin() as connection:
        connection.execute(text('ALTER TABLE voice_generation_jobs DROP COLUMN reference_check'))
        connection.execute(text('ALTER TABLE voice_generation_jobs DROP COLUMN verification'))
    db_module.init_db()
    db_module.init_db()
    with isolated_backend() as db:
        saved = db.get(VoiceGenerationJob, job['id'])
        assert saved.status == 'COMPLETED' and saved.result_version_id == job['resultVersionId']
        assert saved.reference_check is None and saved.verification is None


def test_legacy_candidate_can_be_verified_but_cannot_regenerate(client, candidate, isolated_backend, monkeypatch):
    sid, job, calls = candidate
    with isolated_backend() as db:
        saved = db.get(VoiceGenerationJob, job['id'])
        saved.options = {key: value for key, value in saved.options.items() if key not in ('segments', 'parts')}
        db.commit()
    calls.clear()
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/regenerate", json=dict(index=0, text='你好')).status_code == 409
    monkeypatch.setattr(transcription, 'dependency_available', lambda: True)
    monkeypatch.setattr(transcription, 'get_model', lambda *args: SimpleNamespace(transcribe=lambda *args, **kwargs:
        (iter([SimpleNamespace(text='你好世界今天去公园下次再见')]), None)))
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/verify").status_code == 202
    current = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert current['verification']['status'] == 'COMPLETED'
    assert current['verification']['issueCount'] == 0
    assert current['verification']['segments'][0]['audioVersionId'] == job['resultVersionId']
    assert calls == []


def test_one_asr_failure_preserves_other_results_and_retry_succeeds(client, candidate, monkeypatch):
    sid, job, _ = candidate
    calls = []
    def transcribe(path, **kwargs):
        calls.append(Path(path).name)
        if Path(path).name == '2.wav':
            def broken_stream():
                yield SimpleNamespace(text='今天')
                raise RuntimeError('failure while consuming segments')
            return broken_stream(), None
        return iter([SimpleNamespace(text='你好世界' if Path(path).name == '0.wav' else '下次再见')]), None
    monkeypatch.setattr(transcription, 'dependency_available', lambda: True)
    monkeypatch.setattr(transcription, 'get_model', lambda *args: SimpleNamespace(transcribe=transcribe))
    url = f"/api/sessions/{sid}/voice-jobs/{job['id']}/verify"
    assert client.post(url).status_code == 202
    report = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]['verification']
    assert calls == ['0.wav', '2.wav', '4.wav']
    assert report['status'] == 'PARTIAL' and report['failedSegments'] == 1
    assert report['segments'][0]['matches'] and report['segments'][2]['matches']
    assert report['segments'][1]['errorCode'] == 'TRANSCRIPTION_FAILED'
    assert report['segments'][1]['matches'] is False
    assert report['resultsFromPreviousCheck'] is False
    assert report['completed'] == report['total'] == 3
    monkeypatch.setattr(transcription, 'get_model', lambda *args: SimpleNamespace(transcribe=lambda path, **kwargs:
        (iter([SimpleNamespace(text={'0.wav': '你好世界', '2.wav': '今天去公园', '4.wav': '下次再见'}[Path(path).name])]), None)))
    assert client.post(url).status_code == 202
    retried = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]['verification']
    assert retried['status'] == 'COMPLETED' and retried['failedSegments'] == 0
    assert retried['issueCount'] == 0 and retried['runId'] != report['runId']
    assert not any('errorCode' in line for line in retried['segments'])


def test_missing_sentence_audio_is_distinguished_from_recognition_failure(client, candidate, monkeypatch, isolated_backend):
    from app.models import AudioVersion
    from app.services import storage
    sid, job, _ = candidate
    with isolated_backend() as db:
        version = db.get(AudioVersion, job['options']['segments'][1]['audioVersionId'])
        (Path(storage.session_dir(sid)) / version.filename).unlink()
    calls = []
    def transcribe(path, **kwargs):
        calls.append(Path(path).name)
        return iter([SimpleNamespace(text='测试')]), None
    monkeypatch.setattr(transcription, 'dependency_available', lambda: True)
    monkeypatch.setattr(transcription, 'get_model', lambda *args: SimpleNamespace(transcribe=transcribe))
    assert client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/verify").status_code == 202
    report = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]['verification']
    assert report['status'] == 'PARTIAL'
    assert report['segments'][1]['errorCode'] == 'AUDIO_MISSING'
    assert calls == ['0.wav', '4.wav']
    audio(client, sid, job['resultVersionId'])


def test_recovery_keeps_completed_sentence_results(client, candidate, isolated_backend):
    sid, job, _ = candidate
    completed = [dict(index=0, expected='你好世界。', recognized='你好世界', matches=True, issues=[], issueCount=0)]
    with isolated_backend() as db:
        saved = db.get(VoiceGenerationJob, job['id'])
        saved.verification = dict(status='RUNNING', segments=completed, completed=1, total=3, runId='interrupted')
        db.commit()
    voice_verification.recover()
    report = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]['verification']
    assert report['status'] == 'FAILED' and report['segments'] == completed
    assert report['completed'] == 1 and report['total'] == 3


def test_regeneration_does_not_match_words_inside_pause_markers(client, candidate, reference_webm_file):
    sid, _, calls = candidate
    result = submit(client, sid, reference_webm_file, {'model': 'index-tts-2.5', 'text': '说明[pause:500ms]500ms', 'long_form': True})
    assert result.status_code == 202
    job = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert job['status'] == 'COMPLETED'
    calls.clear()
    result = client.post(f"/api/sessions/{sid}/voice-jobs/{job['id']}/regenerate", json=dict(index=2, text='半秒'))
    assert result.status_code == 202, result.text
    updated = client.get(f'/api/sessions/{sid}/voice-jobs').json()[0]
    assert updated['status'] == 'COMPLETED'
    assert updated['options']['text'] == '说明[pause:500ms]半秒'
    assert calls == ['半秒']
    assert updated['options']['segments'][1]['startMs'] - updated['options']['segments'][0]['endMs'] == 500


@pytest.mark.parametrize('separator', ['\r', '\r\n', '\u2028', '\u2029', '\v', '\x85'])
def test_single_sentence_rejects_other_line_breaks(separator):
    from app.schemas.voice_generation import RegenerateVoiceLineIn
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        RegenerateVoiceLineIn(index=0, text='第一句' + separator + '第二句')
