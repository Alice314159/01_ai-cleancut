import io
import wave
import numpy as np
import pytest
from fastapi.testclient import TestClient
from app.services import reference_preparation as service
from tests.test_import import _wav_bytes


def test_automatic_reference_accepts_long_audio(isolated_backend,monkeypatch):
    from app.main import app
    monkeypatch.setattr(service.transcription,'dependency_available',lambda:False)
    with TestClient(app) as client:
        result=client.post('/api/voice-library/prepare',files={'file':('long.wav',_wav_bytes(35,channels=1),'audio/wav')})
        assert result.status_code==200,result.text
        data=result.json()
        assert 3<=data['durationSeconds']<=12
        assert data['text']==''
        import base64
        with wave.open(io.BytesIO(base64.b64decode(data['audioBase64'])),'rb') as reference:
            assert reference.getframerate()==24000
            assert reference.getnframes()/24000==data['durationSeconds']
        assert client.get('/api/voice-library').json()==[]


def test_silence_and_short_audio_rejected():
    with pytest.raises(ValueError):service.choose_window(np.zeros(24000*10,dtype=np.int16))
    with pytest.raises(ValueError):service.choose_window(np.ones(24000,dtype=np.int16)*1000)


def test_automatic_text_comes_from_selected_clip(isolated_backend,monkeypatch):
    from types import SimpleNamespace
    from app.main import app
    monkeypatch.setattr(service.transcription,'dependency_available',lambda:True)
    class Model:
        def transcribe(self,path,**kwargs):
            assert path.endswith('reference.wav')
            return iter([SimpleNamespace(text='这是参考片段')]),SimpleNamespace(language='zh')
    monkeypatch.setattr(service.transcription,'get_model',lambda *args:Model())
    with TestClient(app) as client:
        result=client.post('/api/voice-library/prepare',files={'file':('long.wav',_wav_bytes(15,channels=1))})
        assert result.status_code==200
        assert result.json()['text']=='这是参考片段'
