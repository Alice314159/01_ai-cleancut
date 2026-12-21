"""User preferences that the server needs (for example for automatic transcription)."""
import json
import os
import threading

from app import config

TRANSCRIPTION_QUALITIES = ("fast", "accurate")
_lock = threading.Lock()


def _read() -> dict:
    try:
        data = json.loads(config.SETTINGS_PATH.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def transcription_quality() -> str:
    value = _read().get("transcription_quality")
    return value if value in TRANSCRIPTION_QUALITIES else "fast"


def set_transcription_quality(quality: str) -> None:
    if quality not in TRANSCRIPTION_QUALITIES:
        raise ValueError("unknown transcription quality")
    with _lock:
        data = _read()
        data["transcription_quality"] = quality
        staged = config.SETTINGS_PATH.with_suffix(".json.tmp")
        staged.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(staged, config.SETTINGS_PATH)
