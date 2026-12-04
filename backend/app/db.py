from collections.abc import Generator

import time

from sqlalchemy import create_engine, event, inspect
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import DATABASE_URL

engine = create_engine(
    DATABASE_URL,
    connect_args={"check_same_thread": False},  # SQLite + 多线程/WS 访问需要这个
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    # 导入全部模型模块，确保它们在 metadata 上注册，再建表。
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    from app.db_migrations import migrate_legacy_schema

    migrate_legacy_schema(engine)


# Record content edits, not background progress polling/transcription updates.
@event.listens_for(Session, "before_flush")
def stamp_content_edits(db, flush_context, instances):
    from app.models import RecordingSession, EditDecision, EditHistory, RenderOutput
    changed = set()
    for item in list(db.new) + list(db.dirty) + list(db.deleted):
        if isinstance(item, (EditDecision, EditHistory, RenderOutput)) and (item not in db.dirty or db.is_modified(item)):
            changed.add(item.session_id)
        elif isinstance(item, RecordingSession) and item in db.dirty:
            state = inspect(item)
            if any(state.attrs[field].history.has_changes() for field in ("title", "project_id")):
                changed.add(item.id)
    for session_id in changed:
        item = db.get(RecordingSession, session_id)
        if item is not None and item not in db.deleted:
            item.last_edited_at_ns = time.time_ns()
