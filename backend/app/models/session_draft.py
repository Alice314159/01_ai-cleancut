from sqlalchemy import ForeignKey, JSON, Integer, String
from sqlalchemy.orm import Mapped, mapped_column
from app.db import Base

class SessionDraft(Base):
    __tablename__='session_drafts'
    id: Mapped[str]=mapped_column(String,primary_key=True)
    session_id: Mapped[str]=mapped_column(ForeignKey('recording_sessions.id'),index=True)
    scope: Mapped[str]=mapped_column(String)
    state: Mapped[dict]=mapped_column(JSON)
    files: Mapped[dict]=mapped_column(JSON,default=dict)
    revision: Mapped[int]=mapped_column(Integer,default=1)
