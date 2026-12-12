"""Verify engine-specific argument mapping without loading weights or downloading models."""
from types import SimpleNamespace as NS
import sys
import pytest
from scripts import run_tts


@pytest.fixture()
def fake_runtime(monkeypatch):
    monkeypatch.setitem(sys.modules, 'torch', NS(cuda=NS(is_available=lambda: False), float32='float32', float16='float16'))
    monkeypatch.setitem(sys.modules, 'soundfile', NS(write=lambda *args, **kwargs: None))


def request(model, **kwargs):
    return dict(model=model, model_dir='/models', reference_audio='/reference.wav', text='目标文字',
                reference_text='参考文字', language='zh', style='', speed=1, emotion_strength=.6, **kwargs)


def test_qwen_clone_does_not_receive_custom_voice_instruction(fake_runtime, monkeypatch):
    calls = {}
    class Model:
        @classmethod
        def from_pretrained(cls, path, **kwargs):
            calls['load'] = kwargs
            return cls()
        def create_voice_clone_prompt(self, **kwargs):
            calls['reference'] = kwargs
            return ['cached-reference']
        def generate_voice_clone(self, **kwargs):
            calls['generate'] = kwargs
            return [[0]], 24000
    monkeypatch.setitem(sys.modules, 'qwen_tts', NS(Qwen3TTSModel=Model))
    run_tts.generate(request('qwen3-tts-base'), '/output.wav')
    assert calls['load']['local_files_only']
    assert calls['load']['device_map'] == 'cpu'
    assert calls['reference']['ref_text'] == '参考文字'
    assert calls['generate']['voice_clone_prompt'] == ['cached-reference']
    assert 'instruct' not in calls['generate']


def test_index_converts_speed_to_duration_and_keeps_style_separate(fake_runtime, monkeypatch):
    calls = {}
    class Model:
        def __init__(self, **kwargs):
            calls['load'] = kwargs
        def infer(self, **kwargs):
            calls['generate'] = kwargs
    monkeypatch.setitem(sys.modules, 'indextts', NS())
    monkeypatch.setitem(sys.modules, 'indextts.infer_v2_5', NS(IndexTTS2=Model))
    data = request('index-tts-2.5')
    data.update(style='平静', speed=1.25, emotion_strength=.4)
    run_tts.generate(data, '/output.wav')
    assert calls['load']['use_qwen_emo'] is True
    assert calls['generate']['duration_factor'] == .8
    assert calls['generate']['text'] == '目标文字'
    assert calls['generate']['emo_text'] == '平静'
    assert calls['generate']['emo_alpha'] == .4


def test_runner_exits_when_its_owner_is_gone():
    import subprocess
    from pathlib import Path
    completed = subprocess.run([sys.executable, '-c',
        'from scripts.run_tts import start_lifetime_guard; import time; '
        'start_lifetime_guard({"owner_pid":-1}); time.sleep(3)'],
        cwd=Path(__file__).resolve().parents[1], timeout=5, capture_output=True)
    assert completed.returncode == 130


def test_pictographs_are_not_sent_to_the_model():
    assert run_tts.speakable('🎧 E23｜毕业的不是我 👍🏻') == 'E23｜毕业的不是我'
    assert run_tts.speakable('第一句，“你好！”') == '第一句，“你好！”'
    assert run_tts.speakable('🎧') == '🎧'


def test_model_audio_is_written_without_clipping_or_nan(tmp_path):
    import numpy as np
    import wave
    output = tmp_path / 'out.wav'
    run_tts.write_pcm16(str(output), np.array([0.5, 1.6, -2.0, np.nan, np.inf], dtype=np.float32), 24000)
    with wave.open(str(output)) as audio:
        assert audio.getsampwidth() == 2
        samples = np.frombuffer(audio.readframes(10), np.int16)
    assert samples[3] == 0 and samples[4] == 0
    assert abs(int(samples[2])) < 32767 and samples[1] > samples[0] > 0


def test_engine_receives_speakable_text(fake_runtime, monkeypatch):
    seen = []
    class Model:
        @classmethod
        def from_pretrained(cls, path, **kwargs):
            return cls()
        def create_voice_clone_prompt(self, **kwargs):
            return ['ref']
        def generate_voice_clone(self, **kwargs):
            seen.append(kwargs['text'])
            return [[0]], 24000
    monkeypatch.setitem(sys.modules, 'qwen_tts', NS(Qwen3TTSModel=Model))
    run_tts.generate(dict(request('qwen3-tts-base'), text='🎧 欢迎回来'), '/output.wav')
    assert seen == ['欢迎回来']



@pytest.mark.parametrize('text,language', [
    ('In the heart of eastern China, there is a place.', 'en'),
    ('我们得像蚂蚁搬家一样，一点一点往家里凑。', 'zh'),
    ('今天用 Python 写了一个 demo。', 'zh'),
    ('12345，。', 'zh'),
])
def test_auto_language_detection(text, language):
    assert run_tts.detect_language(text) == language
