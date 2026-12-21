"""Download/cache the local transcription models without uploading any audio.

    python scripts/prepare_asr.py             # the default ("fast") model
    python scripts/prepare_asr.py --accurate  # also the larger "more accurate" model
"""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app import config
from app.services.transcription import get_model

if __name__ == '__main__':
    names = [config.ASR_MODEL] + ([config.ASR_ACCURATE_MODEL] if '--accurate' in sys.argv[1:] else [])
    for name in names:
        print(f'Preparing local ASR model: {name}', flush=True)
        get_model(name, str(config.ASR_MODEL_DIR), config.ASR_LOCAL_FILES_ONLY)
    print(f'Model ready in {config.ASR_MODEL_DIR}', flush=True)
