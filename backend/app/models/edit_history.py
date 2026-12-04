from sqlalchemy import Boolean, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base


class EditHistory(Base):
    __tablename__ = 'edit_history'
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(ForeignKey('recording_sessions.id'), index=True)
    label: Mapped[str] = mapped_column(String)
    before: Mapped[list] = mapped_column(JSON)
    after: Mapped[list] = mapped_column(JSON)
    applied: Mapped[bool] = mapped_column(Boolean, default=True)
