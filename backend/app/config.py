"""
全局配置。先用简单的模块级常量，接环境变量时改成 pydantic-settings 也不影响调用方。
"""
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("CLEANCUT_DATA_DIR", str(BASE_DIR / "data")))
AUDIO_DIR = DATA_DIR / "audio"
DB_PATH = DATA_DIR / "cleancut.db"

DATABASE_URL = f"sqlite:///{DB_PATH}"

# CORS：本地开发时前端跑在 vite 默认端口
CORS_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://appassets.androidplatform.net",
]

AUDIO_DIR.mkdir(parents=True, exist_ok=True)

# Local CPU transcription. Model files are downloaded once; audio is never uploaded.
ASR_MODEL = os.environ.get("CLEANCUT_ASR_MODEL", "base")
ASR_MODEL_DIR = Path(os.environ.get("CLEANCUT_ASR_MODEL_DIR", str(DATA_DIR / "models")))
ASR_LOCAL_FILES_ONLY = os.environ.get("CLEANCUT_ASR_OFFLINE", "0") == "1"
# "More accurate" transcription: a larger model, about 2-3x slower on CPU; downloaded on first use.
ASR_ACCURATE_MODEL = os.environ.get("CLEANCUT_ASR_ACCURATE_MODEL", "small")
# Small preferences the user changes in the app (kept next to the database).
SETTINGS_PATH = DATA_DIR / "settings.json"
# CPU threads for transcription: all cores up to 8 (more gives little for whisper on CPU).
ASR_THREADS = max(1, int(os.environ.get("CLEANCUT_ASR_THREADS", "0")) or min(8, os.cpu_count() or 4))

# Desktop imports: stream uploads to disk; no fixed ten-minute duration limit.
MAX_IMPORT_BYTES = max(1, int(os.environ.get("CLEANCUT_MAX_IMPORT_MB", "4096"))) * 1024 * 1024
MEDIA_PROCESS_TIMEOUT = max(1, int(os.environ.get("CLEANCUT_MEDIA_TIMEOUT_SECONDS", "3600")))
