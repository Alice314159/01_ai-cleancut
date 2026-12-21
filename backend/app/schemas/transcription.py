from typing import Literal

from app.schemas.common import CamelModel


class CreateTranscriptionIn(CamelModel):
    language: Literal["auto", "zh", "en"] = "auto"
    # None uses the preference saved in Settings.
    quality: Literal["fast", "accurate"] | None = None


class TranscriptionSettingsIn(CamelModel):
    quality: Literal["fast", "accurate"]


class TranscriptionSettingsOut(CamelModel):
    quality: Literal["fast", "accurate"]
    fast_model: str
    accurate_model: str
    accurate_model_ready: bool


class PreviewSegmentOut(CamelModel):
    text: str
    start_ms: int
    end_ms: int


class TranscriptionJobOut(CamelModel):
    id: str
    source_version_id: str
    model: str
    requested_language: str
    detected_language: str | None
    status: str
    progress: float
    error_message: str | None
    preview: list[PreviewSegmentOut] | None = None
