"""Empty capture placeholders are temporary, not saved workspace materials."""
import shutil
from sqlalchemy import select, text, union
from app import config, db as db_module
from app.models import (
    RecordingSession, AudioVersion, SessionDraft, VoiceGenerationJob, TranscriptionJob,
    RenderTranscriptionJob, EnhancementJob, RenderOutput, EditDecision, EditHistory,
    RoleAssignment, TranscriptToken, AudioQualityReport, LiveSignal, QualityEvent,
    Warning as WarningModel,
)
from app.ws.connection_manager import manager

# Any user content or processing history is retained even if duration is not known yet.
CONTENT_TABLES = (AudioVersion, SessionDraft, VoiceGenerationJob, TranscriptionJob,
                  RenderTranscriptionJob, EnhancementJob, RenderOutput, EditDecision,
                  EditHistory, RoleAssignment, TranscriptToken, AudioQualityReport)


def content_session_ids(db):
    rows = db.execute(union(*(select(model.session_id) for model in CONTENT_TABLES)))
    return {row[0] for row in rows}


def is_empty(session, content_ids):
    if session.id in content_ids or session.total_duration_ms > 0 or session.committed_duration_ms > 0:
        return False
    if session.capture_status in ('RECORDING', 'PAUSED', 'IMPORTING', 'DEVICE_LOST', 'RECONNECTING'):
        return False
    if session.live_analysis_status == 'FINALIZING' or session.processing_status in ('QUEUED', 'PROCESSING', 'QUALITY_CHECKING'):
        return False
    if session.original_media or session.audio_filename or manager.is_connected(session.id):
        return False
    directory = config.AUDIO_DIR / session.id
    try:
        # Keep received bytes even if decoding failed or duration has not been published.
        return not directory.exists() or not any(path.is_file() and path.stat().st_size > 0 for path in directory.rglob('*'))
    except OSError:
        return False


def discard(db, session_id):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    session = db.get(RecordingSession, session_id)
    if session is None:
        db.rollback()
        return True
    content_ids = {session_id} if any(db.query(model.session_id).filter_by(session_id=session_id).first() is not None for model in CONTENT_TABLES) else set()
    if not is_empty(session, content_ids):
        db.rollback()
        return False
    for model in (WarningModel, LiveSignal, QualityEvent):
        db.query(model).filter_by(session_id=session_id).delete(synchronize_session=False)
    db.delete(session)
    db.commit()
    shutil.rmtree(config.AUDIO_DIR / session_id, ignore_errors=True)
    return True


def recover():
    """Called before accepting requests; clear placeholders left by closing the app."""
    with db_module.SessionLocal() as db:
        ids = [row[0] for row in db.query(RecordingSession.id).filter(
            RecordingSession.total_duration_ms == 0, RecordingSession.committed_duration_ms == 0)]
        for session_id in ids:
            discard(db, session_id)


def is_cleanup_draft(db, session):
    """Explicit cleanup only: empty editor settings may be removed, user content may not."""
    from app.services.session_titles import GENERIC
    if session.title not in GENERIC or session.capture_mode != 'script':
        return False
    drafts = db.query(SessionDraft).filter_by(session_id=session.id).all()
    for draft in drafts:
        state = draft.state or {}
        if draft.files or any(state.get(key) for key in ('text', 'referenceText', 'reference_text', 'voiceProfileId', 'roles')):
            return False
    for model in CONTENT_TABLES:
        if model is not SessionDraft and db.query(model.session_id).filter_by(session_id=session.id).first():
            return False
    return is_empty(session, set())


def cleanup_draft(db, session_id):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    session = db.get(RecordingSession, session_id)
    if not session or not is_cleanup_draft(db, session):
        db.rollback()
        return False
    for model in (SessionDraft, WarningModel, LiveSignal, QualityEvent):
        db.query(model).filter_by(session_id=session_id).delete(synchronize_session=False)
    db.delete(session)
    db.commit()
    shutil.rmtree(config.AUDIO_DIR / session_id, ignore_errors=True)
    return True
