"""Remove audio files of superseded outputs so a session's folder stops growing.

Every render writes a full-length master WAV and every enhancement a full-length denoised
WAV. Rows stay (other records point at them); only the file goes and `filename` becomes
None, which the API already reports as "no audio file". Kept:
  - the newest KEEP_MASTERS renders and KEEP_DENOISED enhancement results,
  - anything a role, an edit decision (replacement audio) or an active job points at,
  - original recordings and every other version type.
Call `prune` inside the caller's transaction after its own changes, commit, then delete
the returned paths, so a failed commit never loses audio that is still referenced.
"""
from pathlib import Path

from app.models import AudioVersion, EditDecision, EnhancementJob, RenderOutput, RoleAssignment
from app.models.render_transcription import RenderTranscriptionJob
from app.services import storage

KEEP_MASTERS = 2
KEEP_DENOISED = 3
_ACTIVE = ("QUEUED", "PROCESSING", "QUALITY_CHECKING", "LOADING_MODEL", "TRANSCRIBING")


def prune(db, session_id: str) -> list[Path]:
    protected = {r.audio_version_id for r in db.query(RoleAssignment).filter_by(session_id=session_id)}
    protected |= {d.replacement_version_id for d in db.query(EditDecision).filter_by(session_id=session_id)
                  if d.replacement_version_id}
    protected |= {j.source_version_id for j in db.query(RenderTranscriptionJob).filter_by(session_id=session_id)
                  if j.status in _ACTIVE}

    renders = db.query(RenderOutput).filter_by(session_id=session_id).order_by(RenderOutput.id.desc()).all()
    for output in renders[:KEEP_MASTERS]:
        protected |= {output.version_id, output.source_version_id}
    stale_masters = [r.version_id for r in renders[KEEP_MASTERS:]]

    jobs = db.query(EnhancementJob).filter_by(session_id=session_id).order_by(EnhancementJob.created_at_ns.desc()).all()
    results = [j.result_version_id for j in jobs if j.result_version_id]
    protected |= set(results[:KEEP_DENOISED])
    protected |= {j.result_version_id for j in jobs if j.status in _ACTIVE and j.result_version_id}
    stale_denoised = results[KEEP_DENOISED:]

    directory = Path(storage.session_dir(session_id))
    removed = []
    for version_id in stale_masters + stale_denoised:
        if version_id in protected:
            continue
        version = db.get(AudioVersion, version_id)
        if version is None or version.session_id != session_id or not version.filename:
            continue
        if version.version_type not in ("master", "denoised"):
            continue
        removed.append(directory / version.filename)
        version.filename = None
    return removed


def delete_files(paths: list[Path]) -> None:
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass
