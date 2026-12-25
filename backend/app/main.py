from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import CORS_ORIGINS
from app.lifecycle import lifespan
from app.pairing import PairingCodeMiddleware
from app.routers import (
    dialogue,
    documents,
    enhancement,
    media_jobs,
    recording_ws,
    review,
    session_drafts,
    sessions,
    transcription,
    voice_generation,
    voice_library,
)


app = FastAPI(title="AI CleanCut API", version="2.1.0", lifespan=lifespan)

# Added before CORS so CORS stays outermost: refusals still carry CORS headers and
# preflight requests are answered without the pairing code.
app.add_middleware(PairingCodeMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(session_drafts.router)
app.include_router(voice_library.router)
app.include_router(documents.router)
app.include_router(dialogue.router)
app.include_router(voice_generation.router)
app.include_router(sessions.router)
app.include_router(enhancement.router)
app.include_router(review.router)
app.include_router(media_jobs.router)
app.include_router(transcription.router)
app.include_router(transcription.settings_router)
app.include_router(recording_ws.router)


@app.get("/api/health")
def health():
    return {"status": "ok"}
