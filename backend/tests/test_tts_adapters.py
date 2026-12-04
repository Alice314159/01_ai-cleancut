"""Verify engine-specific argument mapping without loading weights or downloading models."""
from types import SimpleNamespace as NS
import sys
import pytest
from scripts import run_tts


@pytest.fixture()
def fake_runtime(monkeypatch):
    monkeypatch.setitem(sys.modules, 'torch', NS(cuda=NS(is_available=lambda: False), float32='float32', float16='float16'))
    monkeypatch.setitem(sys.modules, 'soundfile', NS(write=lambda *args: None))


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
