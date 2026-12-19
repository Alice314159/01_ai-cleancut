"""Application startup and shutdown hooks."""

from contextlib import asynccontextmanager

from app.db import init_db


@asynccontextmanager
async def lifespan(app):
    init_db()

    # Mark interrupted work consistently before the API accepts new requests.
    from app.services.transcription import recover_interrupted_jobs
    from app.services import empty_sessions, render_transcription, voice_generation, voice_verification
    from app.services.capture_pipeline import (
        recover_interrupted_enhancements,
        recover_interrupted_finalizations,
        recover_interrupted_recordings,
    )

    recover_interrupted_jobs()
    voice_generation.recover_interrupted_jobs()
    voice_verification.recover()
    render_transcription.recover_interrupted_jobs()
    recover_interrupted_enhancements()
    recover_interrupted_finalizations()
    await recover_interrupted_recordings()
    empty_sessions.recover()

    yield
