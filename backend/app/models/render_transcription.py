import time
import uuid

from sqlalchemy import BigInteger, Float, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class RenderTranscriptionJob(Base):
    """A transcript belongs to one immutable rendered audio version, never the source timeline."""
    __tablename__ = 'render_transcription_jobs'

    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: f'masr_{uuid.uuid4().hex}')
    session_id: Mapped[str] = mapped_column(ForeignKey('recording_sessions.id'), index=True)
    source_version_id: Mapped[str] = mapped_column(ForeignKey('audio_versions.id'), index=True)
    created_at_ns: Mapped[int] = mapped_column(BigInteger, default=time.time_ns)
    model: Mapped[str] = mapped_column(String)
    requested_language: Mapped[str] = mapped_column(String, default='auto')
    detected_language: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default='QUEUED')
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)
    tokens: Mapped[list | None] = mapped_column(JSON, nullable=True)
    # 服务重启时被中断、自动重新排队的次数；超过上限就不再自动重试，避免反复崩溃
    resume_count: Mapped[int] = mapped_column(Integer, default=0)
