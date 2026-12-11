import io
import json
from pathlib import Path
import wave
import numpy as np
import pytest
from pydantic import ValidationError
from app.services import speech_script
from app.schemas.voice_generation import VoiceOptions
from scripts import run_tts


def test_explicit_pauses_and_paragraphs_do_not_reach_spoken_text():
    parts = speech_script.plan('第一段。[停顿:600ms]Second paragraph.\n最后一段。', 800)
    assert parts == [{'text': '第一段。'}, {'pause_ms': 600}, {'text': 'Second paragraph.'}, {'pause_ms': 800}, {'text': '最后一段。'}]
    assert speech_script.spoken_text('你好[pause:0.5s]世界') == '你好世界'


@pytest.mark.parametrize('text', ['[停顿:600ms]', '你好[停顿:-1ms]', '你好[pause:6s]', '你好[停顿:0.5ms]', '你好[pause:bad]'])
def test_invalid_pause_scripts_are_rejected(text):
    with pytest.raises(ValueError):
        speech_script.plan(text)


def test_long_text_is_bounded_without_losing_content():
    text = '这是完整的一句话，用于验证不会丢失文字。' * 150
    parts = speech_script.plan(text)
    assert ''.join(part.get('text', '') for part in parts) == text
    assert all(len(part.get('text', '')) <= 240 for part in parts)
    with pytest.raises(ValidationError):
        VoiceOptions(model='index-tts-2.5', text=text)
    assert VoiceOptions(model='index-tts-2.5', text=text, long_form=True).long_form


def test_script_engine_loads_once_and_writes_exact_silence(tmp_path, monkeypatch):
    calls = []
    loads = []
    rate = 24000
    def engine(request):
        loads.append(1)
        def speak(text, path):
            calls.append(text)
            with wave.open(path, 'wb') as audio:
                audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
                audio.writeframes(np.full(2400, 1234, dtype='<i2').tobytes())
        return speak
    monkeypatch.setattr(run_tts, 'load_engine', engine)
    path = tmp_path / 'script.wav'
    parts = speech_script.plan('第一句[pause:0.5s]第二句[停顿:100ms]')
    run_tts.generate_script({'parts': parts, 'text': 'unused', 'long_form': True}, str(path))
    assert loads == [1] and calls == ['第一句', '第二句']
    with wave.open(str(path), 'rb') as audio:
        samples = np.frombuffer(audio.readframes(audio.getnframes()), dtype='<i2')
    assert len(samples) == 4800 + 14400
    assert np.all(samples[:2400] == 1234)
    assert np.all(samples[2400:14400] == 0)
    assert np.all(samples[14400:16800] == 1234)
    assert np.all(samples[16800:] == 0)
    progress=json.loads((tmp_path / 'progress.json').read_text())
    assert progress['completed']==2 and progress['total']==2
    assert progress['phase']=='finalizing'
    assert progress['completed_chars']==progress['total_chars']
    assert progress['generation_elapsed']>=0
    assert not list(tmp_path.glob('segments-*'))


def test_role_runner_reuses_one_engine_for_nonadjacent_utterances(tmp_path, monkeypatch):
    loads, calls = [], []
    def engine(request):
        loads.append(request['model'])
        def speak(text, path):
            calls.append(text)
            with wave.open(path, 'wb') as audio:
                audio.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
                audio.writeframes(np.full(2400, 300, dtype='<i2').tobytes())
        return speak
    monkeypatch.setattr(run_tts, 'load_engine', engine)
    path = tmp_path / 'done'
    directory = tmp_path / 'lines'
    run_tts.generate_utterances({'model': 'index-tts-2.5', 'parts_directory': str(directory),
        'utterances': [{'index': 0, 'text': '开头'}, {'index': 3, 'text': '结尾'}]}, str(path))
    assert loads == ['index-tts-2.5'] and calls == ['开头', '结尾']
    assert set(p.name for p in directory.iterdir()) == {'0.wav', '3.wav'}
    assert path.is_file()
    assert json.loads((tmp_path / 'progress.json').read_text())['completed'] == 2


def test_paragraph_pauses_do_not_count_as_spoken_segments():
    text='\n'.join(['这是一个短句。']*100)
    parts=speech_script.plan(text,600)
    assert sum(bool(p.get('text')) for p in parts)==100
    assert sum(p.get('pause_ms',0) for p in parts)==59400


def test_no_segment_cap_and_paragraph_pauses_are_not_capped():
    parts=speech_script.plan('\n'.join(['正文']*300),5000)
    assert sum(bool(p.get('text')) for p in parts)==300
    assert all(set(p) <= {'text','pause_ms'} for p in parts)
    assert len(speech_script.sentence_plan('一句。'*300))==300


def test_marked_pause_limit_reports_actual_total():
    with pytest.raises(ValueError,match='当前 125 秒'):
        speech_script.plan('正文'+'[停顿:5s]正文'*25,0)


def test_edited_segment_plan_has_no_segment_cap():
    from app.schemas.voice_generation import VoiceOptions
    text = '\n'.join(f'第{i}行，开学的时候，毕业的不是我。' for i in range(300))
    parts = speech_script.plan(text, 600, 65)
    assert sum('text' in part for part in parts) == 300
    options = VoiceOptions.model_validate({'model': 'qwen3-tts-base', 'text': text, 'longForm': True,
                                           'segmentTarget': 65, 'segmentPlan': parts})
    assert len(options.segment_plan) == len(parts)


def test_edited_segment_plan_still_rejects_bad_edits():
    text = '第一句。\n第二句。[停顿:5s]第三句。'
    parts = speech_script.plan(text, 600)
    assert speech_script.validate_parts(text, parts) == parts
    with pytest.raises(ValueError, match='不一致'):
        speech_script.validate_parts(text, [p for p in parts if p.get('text') != '第二句。'])
    with pytest.raises(ValueError, match='静音片段过多'):
        speech_script.validate_parts(text, parts + [{'pause_ms': 5000}] * 10)
    marked = '正文' + '[停顿:5s]正文' * 25
    with pytest.raises(ValueError, match='当前 125 秒'):
        speech_script.validate_parts(marked, [{'text': '正文'}] + [{'pause_ms': 5000}, {'text': '正文'}] * 25)
