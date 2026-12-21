from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.models import TranscriptionJob
from app.services import app_settings, transcription
from tests.test_transcription import source, engine  # noqa: F401  (fixtures)


def test_quality_defaults_to_fast_and_is_saved(isolated_backend, tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ASR_MODEL_DIR', tmp_path / 'models')
    client = TestClient(app)
    body = client.get('/api/settings/transcription').json()
    assert body == {'quality': 'fast', 'fastModel': config.ASR_MODEL, 'accurateModel': config.ASR_ACCURATE_MODEL,
                    'accurateModelReady': False}
    assert client.put('/api/settings/transcription', json={'quality': 'accurate'}).json()['quality'] == 'accurate'
    assert app_settings.transcription_quality() == 'accurate'
    assert transcription.model_for() == config.ASR_ACCURATE_MODEL
    assert transcription.model_for('fast') == config.ASR_MODEL
    assert client.put('/api/settings/transcription', json={'quality': 'best'}).status_code == 422


def test_cached_accurate_model_is_reported_ready(isolated_backend, tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ASR_MODEL_DIR', tmp_path / 'models')
    (tmp_path / 'models' / f'models--Systran--faster-whisper-{config.ASR_ACCURATE_MODEL}').mkdir(parents=True)
    assert TestClient(app).get('/api/settings/transcription').json()['accurateModelReady'] is True


def test_transcription_uses_the_chosen_model(isolated_backend, source, engine, monkeypatch):  # noqa: F811
    monkeypatch.setattr(transcription, 'run_transcription', lambda job_id: None)  # only the queued job matters here
    client = TestClient(app)
    client.put('/api/settings/transcription', json={'quality': 'accurate'})
    started = client.post(f'/api/sessions/{source[0]}/transcription', json={'language': 'auto'})
    assert started.status_code == 202, started.text
    assert started.json()['model'] == config.ASR_ACCURATE_MODEL
    with isolated_backend() as db:
        db.query(TranscriptionJob).update({TranscriptionJob.status: 'COMPLETED'})
        db.commit()
    override = client.post(f'/api/sessions/{source[0]}/transcription', json={'language': 'zh', 'quality': 'fast'})
    assert override.status_code == 202, override.text
    assert override.json()['model'] == config.ASR_MODEL


def test_missing_model_explains_the_download(monkeypatch, tmp_path):
    import pytest
    monkeypatch.setattr(config, 'ASR_MODEL_DIR', tmp_path / 'models')
    def offline(*args):
        raise OSError('no network')
    monkeypatch.setattr(transcription, 'get_model', offline)
    with pytest.raises(RuntimeError, match='首次使用需要联网下载'):
        transcription.load_model('small')
