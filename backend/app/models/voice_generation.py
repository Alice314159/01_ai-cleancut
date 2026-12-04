import time
import uuid
from sqlalchemy import BigInteger, ForeignKey, JSON, String
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base


class VoiceGenerationJob(Base):
    __tablename__ = 'voice_generation_jobs'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: f'tts_{uuid.uuid4().hex}')
    session_id: Mapped[str] = mapped_column(ForeignKey('recording_sessions.id'), index=True)
    created_at_ns: Mapped[int] = mapped_column(BigInteger, default=time.time_ns)
    started_at_ns: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    finished_at_ns: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    model: Mapped[str] = mapped_column(String)
    status: Mapped[str] = mapped_column(String, default='QUEUED')
    options: Mapped[dict] = mapped_column(JSON)
    result_version_id: Mapped[str | None] = mapped_column(String, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)
    reference_check: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    verification: Mapped[dict | None] = mapped_column(JSON, nullable=True)
