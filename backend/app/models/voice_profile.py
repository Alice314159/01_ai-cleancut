import time
import uuid
from sqlalchemy import String, JSON, BigInteger
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base

class VoiceProfile(Base):
    __tablename__ = 'voice_profiles'
    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: 'voice_'+uuid.uuid4().hex)
    name: Mapped[str] = mapped_column(String(100), unique=True)
    options: Mapped[dict] = mapped_column(JSON)
    created_at_ns: Mapped[int] = mapped_column(BigInteger, default=time.time_ns)
