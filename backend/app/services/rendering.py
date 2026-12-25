"""Render accepted cuts from an uncut source, preserving its rate and channels."""
from app import config
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import uuid
import wave

import numpy as np

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.models import AudioVersion, EditDecision, EnhancementJob, RecordingSession, RenderOutput, RoleAssignment
from app.services import audio_cleanup, media_jobs, storage, transcript_export

DELETE_ACTIONS = {"DELETE_REPETITION", "DELETE_STUTTER", "DELETE_FILLER", "DELETE_SELECTION"}
ACTIVE_JOBS = ["QUEUED", "PROCESSING", "QUALITY_CHECKING"]


class RenderConflict(Exception):
    pass


class RenderInputError(Exception):
    pass


def decision_snapshot(db: Session, session_id: str) -> list[dict]:
    return [dict(id=d.id, start_ms=d.start_ms, end_ms=d.end_ms, action=d.action,
                 accepted=d.accepted, hard_protected=d.hard_protected,
                 **({"replacement_version_id": d.replacement_version_id,
                     "replacement_duration_ms": d.replacement_duration_ms} if d.action == "REPLACE_AUDIO" else {}))
            for d in db.query(EditDecision).filter_by(session_id=session_id).order_by(EditDecision.id).all()]


def fingerprint(source_id: str, decisions: list[dict]) -> str:
    payload = json.dumps([source_id, decisions], sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode()).hexdigest()


def render_source(db: Session, session_id: str) -> AudioVersion:
    role = db.query(RoleAssignment).filter_by(session_id=session_id, role="RENDER_SOURCE").first()
    source = db.get(AudioVersion, role.audio_version_id) if role else None
    if source is None or source.session_id != session_id or source.version_type == "master" or not source.filename:
        raise RenderConflict("完整时间轴的音频源尚未就绪")
    return source


def is_stale(db: Session, output: RenderOutput) -> bool:
    try:
        source = render_source(db, output.session_id)
    except RenderConflict:
        return True
    return fingerprint(source.id, decision_snapshot(db, output.session_id)) != output.fingerprint


def validate_session(db: Session, session_id: str) -> RecordingSession:
    session = db.get(RecordingSession, session_id)
    if session is None or session.capture_status != "STOPPED" or session.live_analysis_status != "FINALIZED":
        raise RenderConflict("请先完成录制分析")
    if db.query(EnhancementJob).filter(EnhancementJob.session_id == session_id,
                                      EnhancementJob.status.in_(ACTIVE_JOBS)).first():
        raise RenderConflict("增强处理中，请完成后再渲染")
    return session


def accepted_cuts(decisions: list[dict], duration_ms: int) -> list[tuple[int, int]]:
    protected = [(d["start_ms"], d["end_ms"]) for d in decisions
                 if d["hard_protected"] or d["action"] == "KEEP_PROTECTED"]
    cuts = []
    for decision in decisions:
        if decision["hard_protected"] or decision["action"] == "KEEP_PROTECTED":
            continue
        # Pending suggestions are deliberately excluded from the render. Users can
        # render the currently accepted edits while leaving review suggestions open.
        if decision["accepted"] is None:
            continue
        if not decision["accepted"]:
            continue
        if decision["action"] == "REPLACE_AUDIO":
            continue
        if decision["action"] not in DELETE_ACTIONS:
            raise RenderInputError("当前只支持删除区间；请拒绝尚不支持的静音压缩等决策")
        start, end = decision["start_ms"], decision["end_ms"]
        if not 0 <= start < end <= duration_ms:
            raise RenderInputError("删除区间超出原始时间轴，请修正或拒绝该决策")
        if any(start < p_end and end > p_start for p_start, p_end in protected):
            raise RenderConflict("删除区间与保护区间重叠，请拒绝冲突决策")
        cuts.append((start, end))
    merged: list[tuple[int, int]] = []
    for start, end in sorted(cuts):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    if merged == [(0, duration_ms)]:
        raise RenderInputError("不能删除全部音频，请至少保留一个片段")
    return merged


@dataclass
class RenderedAudio:
    sample_rate: int
    sample_count: int
    removed_duration_ms: int
    timeline: list[dict] | None = None


def timeline_for_pieces(pieces, rate):
    """Sample-exact output offsets; replacement spans retain their original source range."""
    cursor = 0
    timeline = []
    for start, end, original_start, original_end, replacement in pieces:
        length = end - start
        timeline.append(dict(output_start_frame=cursor, output_end_frame=cursor + length,
                             source_start_frame=original_start, source_end_frame=original_end,
                             kind="replacement" if replacement else "original", sample_rate=rate))
        cursor += length
    return timeline


# Cut edges come from estimated transcript word times. With smoothing on, each edge may move
# up to this far to the quietest nearby spot, so a cut lands in a pause instead of mid-word.
SNAP_WINDOW_MS = 40
SNAP_FRAME_MS = 5
# Only move an edge when the quiet spot is clearly quieter than the original edge.
SNAP_MIN_GAIN = 0.5


def _frame_levels(audio, start: int, end: int, frame: int) -> np.ndarray:
    """RMS level of consecutive `frame`-sample frames in [start, end) over all channels.

    Channels are not summed first: out-of-phase stereo would cancel and look silent."""
    audio.setpos(start)
    data = audio.readframes(end - start)
    channels = audio.getnchannels()
    pcm = np.frombuffer(data, dtype='<i2').reshape(-1, channels).astype(np.float32)
    count = len(pcm) // frame
    if count == 0:
        return np.zeros(0, dtype=np.float32)
    return np.sqrt(np.mean(pcm[:count * frame].reshape(count, frame * channels) ** 2, axis=1))


def _snap_edge(audio, edge: int, low: int, high: int, rate: int) -> int:
    """Move one cut edge within [low, high] to the quietest frame, if clearly quieter."""
    frame = max(1, round(rate * SNAP_FRAME_MS / 1000))
    reach = round(rate * SNAP_WINDOW_MS / 1000)
    lo, hi = max(low, edge - reach), min(high, edge + reach)
    if hi - lo < 2 * frame:
        return edge
    levels = _frame_levels(audio, lo, hi, frame)
    if not len(levels):
        return edge
    here = levels[min(len(levels) - 1, max(0, (edge - lo) // frame))]
    best = int(np.argmin(levels))
    if levels[best] > SNAP_MIN_GAIN * here:
        return edge
    return min(hi, max(lo, lo + best * frame + frame // 2))


def snap_cuts(audio, removed: list[tuple[int, int]], frames: int, rate: int) -> list[tuple[int, int]]:
    """Snap sorted, non-overlapping sample cuts to nearby quiet points, keeping their order."""
    snapped: list[tuple[int, int]] = []
    for index, (start, end) in enumerate(removed):
        previous_end = snapped[-1][1] if snapped else 0
        next_start = removed[index + 1][0] if index + 1 < len(removed) else frames
        new_start = start if start == 0 else _snap_edge(audio, start, previous_end, end - 1, rate)
        new_end = end if end == frames else _snap_edge(audio, end, new_start + 1, next_start, rate)
        snapped.append((new_start, new_end))
    return snapped


def write_render(source: Path, destination: Path, cuts: list[tuple[int, int]], smooth_cuts: bool = False) -> RenderedAudio:
    # Decode to temporary PCM on disk, avoiding a full recording held in memory.
    with tempfile.TemporaryDirectory(prefix=".render-", dir=destination.parent) as temp:
        decoded = Path(temp) / "decoded.wav"
        try:
            result = media_jobs.run_ffmpeg(
                ["ffmpeg", "-v", "error", "-nostdin", "-i", str(source), "-vn",
                 "-c:a", "pcm_s16le", str(decoded)], timeout=config.MEDIA_PROCESS_TIMEOUT, start=0.0, end=0.6,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise RenderInputError("音频解码失败或超时，未生成导出版本") from exc
        if result.returncode:
            raise RenderInputError("音频无法解码，未生成导出版本")
        try:
            with wave.open(str(decoded), "rb") as audio:
                rate, frames = audio.getframerate(), audio.getnframes()
                removed = [(round(start * rate / 1000), round(end * rate / 1000)) for start, end in cuts]
                if any(not 0 <= start < end <= frames for start, end in removed):
                    raise RenderInputError("删除区间超出源文件的实际采样范围")
                if smooth_cuts and audio.getsampwidth() == 2:
                    removed = snap_cuts(audio, removed, frames, rate)
                retained: list[tuple[int, int]] = []
                cursor = 0
                for start, end in removed:
                    if start > cursor:
                        retained.append((cursor, start))
                    cursor = end
                if cursor < frames:
                    retained.append((cursor, frames))
                count = sum(end - start for start, end in retained)
                if count == 0:
                    raise RenderInputError("不能删除全部音频，请至少保留一个片段")
                written = 0
                with wave.open(str(destination), "wb") as output:
                    output.setnchannels(audio.getnchannels())
                    output.setsampwidth(audio.getsampwidth())
                    output.setframerate(rate)
                    for start, end in retained:
                        audio.setpos(start)
                        remaining = end - start
                        while remaining:
                            block = min(remaining, 65536)
                            data = audio.readframes(block)
                            if len(data) != block * audio.getnchannels() * audio.getsampwidth():
                                raise RenderInputError("源音频读取不完整，未生成导出版本")
                            if smooth_cuts:
                                # Fade only cut edges, with identical gains across all channels.
                                # Gains use segment offsets so block boundaries cannot restart a fade.
                                fade = min(round(rate * 0.005), (end - start) // 2)
                                if fade >= 2:
                                    positions = np.arange(end - start - remaining, end - start - remaining + block)
                                    gain = np.ones(block)
                                    if start > 0:
                                        gain *= np.clip(positions / (fade - 1), 0, 1)
                                    if end < frames:
                                        gain *= np.clip((end - start - 1 - positions) / (fade - 1), 0, 1)
                                    pcm = np.frombuffer(data, dtype='<i2').reshape(-1, audio.getnchannels())
                                    data = np.rint(pcm * gain[:, None]).astype('<i2').tobytes()
                            output.writeframesraw(data)
                            remaining -= block
                            written += block
                            media_jobs.report(0.6 + 0.35 * written / count)
                return RenderedAudio(rate, count, round((frames - count) * 1000 / rate),
                                     timeline_for_pieces([(a, b, a, b, False) for a, b in retained], rate))
        except (wave.Error, EOFError) as exc:
            raise RenderInputError("源音频格式不可用") from exc


def render_session(db: Session, session_id: str, smooth_cuts: bool = False) -> RenderOutput:
    session = validate_session(db, session_id)
    source = render_source(db, session_id)
    decisions = decision_snapshot(db, session_id)
    cuts = accepted_cuts(decisions, session.total_duration_ms)
    replacements = accepted_replacements(db, session_id, decisions, cuts, session.total_duration_ms)
    signature = fingerprint(source.id, decisions)
    source_id = source.id
    source_path = Path(storage.session_dir(session_id)) / source.filename
    if not source_path.is_file():
        raise RenderConflict("音频源文件缺失")
    # Release the read transaction during decoding; revalidate under a write lock before publishing.
    db.rollback()
    version_id = f"av_{uuid.uuid4().hex}"
    output_path = Path(storage.session_dir(session_id)) / f"master_{version_id}.wav"
    published = False
    try:
        if replacements:
            rendered = write_replacement_render(source_path, output_path, cuts, replacements, smooth_cuts)
        else:
            rendered = write_render(source_path, output_path, cuts, smooth_cuts=True) if smooth_cuts else write_render(source_path, output_path, cuts)
        db.execute(text("BEGIN IMMEDIATE"))
        validate_session(db, session_id)
        current_source = render_source(db, session_id)
        if fingerprint(current_source.id, decision_snapshot(db, session_id)) != signature:
            raise RenderConflict("渲染期间音频源或决策已变化，请按最新选择重新渲染")
        version = AudioVersion(
            id=version_id, session_id=session_id, version_type="master", label="剪辑成片",
            duration_ms=round(rendered.sample_count * 1000 / rendered.sample_rate),
            sample_count=rendered.sample_count, sample_rate=rendered.sample_rate,
            latency_ms=0, engine=("pcm_replace_fade" if smooth_cuts else "pcm_replace") if replacements else ("pcm_cut_fade" if smooth_cuts else "pcm_cut"), engine_version="1.0", determinism="deterministic",
            processing_locality="local", filename=output_path.name,
        )
        db.add(version)
        db.flush()
        output = RenderOutput(
            session_id=session_id, version_id=version.id, source_version_id=source_id,
            fingerprint=signature, decisions=decisions,
            transcript_snapshot=transcript_export.snapshot(db, session_id),
            cut_ranges=[{"start_ms": start, "end_ms": end} for start, end in cuts],
            removed_duration_ms=rendered.removed_duration_ms,
            timeline=rendered.timeline,
        )
        db.add(output)
        role = db.query(RoleAssignment).filter_by(session_id=session_id, role="EXPORT_SOURCE").first()
        if role:
            role.upgraded_from = role.audio_version_id
            role.audio_version_id = version.id
        else:
            db.add(RoleAssignment(session_id=session_id, role="EXPORT_SOURCE", audio_version_id=version.id))
        # RENDER_SOURCE remains uncut, so subsequent renders never cut an already shortened file.
        db.flush()
        stale_files = audio_cleanup.prune(db, session_id)
        db.commit()
        published = True
        audio_cleanup.delete_files(stale_files)
        db.refresh(output)
        return output
    except Exception:
        db.rollback()
        raise
    finally:
        if not published:
            output_path.unlink(missing_ok=True)


def accepted_replacements(db, session_id, decisions, cuts, duration_ms):
    replacements = []
    occupied = list(cuts) + [(d['start_ms'], d['end_ms']) for d in decisions
                             if d['hard_protected'] or d['action'] == 'KEEP_PROTECTED']
    for d in sorted(decisions, key=lambda d: d['start_ms']):
        if d['action'] != 'REPLACE_AUDIO' or d['accepted'] is not True or d['hard_protected']:
            continue
        start, end = d['start_ms'], d['end_ms']
        if not 0 <= start < end <= duration_ms:
            raise RenderInputError('重录区间超出原始时间轴')
        if any(start < b and a < end for a, b in occupied):
            raise RenderConflict('重录与删除、保护或其他重录区间重叠，请拒绝冲突决策后再生成')
        version = db.get(AudioVersion, d.get('replacement_version_id')) if d.get('replacement_version_id') else None
        if not version or version.session_id != session_id or version.version_type != 'retake' or not version.filename:
            raise RenderConflict('重录音频版本缺失，请重新录制该片段')
        path = Path(storage.session_dir(session_id)) / version.filename
        if not path.is_file():
            raise RenderConflict('重录音频文件缺失，请重新录制该片段')
        replacements.append((start, end, path))
        occupied.append((start, end))
    return replacements


def write_replacement_render(source, destination, cuts, replacements, smooth_cuts=False):
    """Splice immutable takes into the original timeline without changing speaking speed."""
    with tempfile.TemporaryDirectory(prefix='.retake-render-', dir=destination.parent) as temp:
        decoded = Path(temp) / 'source.wav'
        write_render(source, decoded, [])
        with wave.open(str(decoded), 'rb') as original:
            rate, channels, frames = original.getframerate(), original.getnchannels(), original.getnframes()
            edits = sorted([(a, b, None) for a, b in cuts] + replacements, key=lambda item: item[0])
            spans = [(round(a * rate / 1000), round(b * rate / 1000), take) for a, b, take in edits]
            if smooth_cuts:
                # Same as write_render: plain deletions move to nearby pauses. Replacement
                # edges stay exact, because the retake was recorded for that precise range.
                for i, (start, end, take) in enumerate(spans):
                    if take is not None or not 0 <= start < end <= frames:
                        continue
                    low = spans[i - 1][1] if i else 0
                    high = spans[i + 1][0] if i + 1 < len(spans) else frames
                    if low > start or high < end:
                        continue
                    new_start = start if start == 0 else _snap_edge(original, start, low, end - 1, rate)
                    new_end = end if end == frames else _snap_edge(original, end, new_start + 1, high, rate)
                    spans[i] = (new_start, new_end, None)
            pieces = []
            cursor = 0
            for index, (start, end, replacement) in enumerate(spans):
                if not cursor <= start < end <= frames:
                    raise RenderInputError('剪辑区间重叠或超出源文件实际采样范围')
                if start > cursor:
                    pieces.append((decoded, cursor, start, cursor, start, False))
                if replacement:
                    take = Path(temp) / f'take-{index}.wav'
                    try:
                        result = subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-i', str(replacement),
                                                 '-vn', '-ar', str(rate), '-ac', str(channels),
                                                 '-c:a', 'pcm_s16le', str(take)], capture_output=True, timeout=config.MEDIA_PROCESS_TIMEOUT)
                    except (OSError, subprocess.TimeoutExpired) as exc:
                        raise RenderInputError('重录音频解码失败或超时') from exc
                    if result.returncode:
                        raise RenderInputError('重录音频无法解码')
                    with wave.open(str(take), 'rb') as audio:
                        if audio.getnframes() == 0:
                            raise RenderInputError('重录音频为空')
                        pieces.append((take, 0, audio.getnframes(), start, end, True))
                cursor = end
            if cursor < frames:
                pieces.append((decoded, cursor, frames, cursor, frames, False))
            count = sum(end - start for _, start, end, *_ in pieces)
            if not count:
                raise RenderInputError('成片不能为空')
            with wave.open(str(destination), 'wb') as output:
                output.setnchannels(channels)
                output.setsampwidth(2)
                output.setframerate(rate)
                done = 0
                for index, (path, start, end, *_) in enumerate(pieces):
                    with wave.open(str(path), 'rb') as audio:
                        audio.setpos(start)
                        offset, length = 0, end - start
                        fade = min(round(rate * 0.005), length // 2)
                        while offset < length:
                            block = min(65536, length - offset)
                            data = audio.readframes(block)
                            if len(data) != block * channels * 2:
                                raise RenderInputError('音频读取不完整，未生成成片')
                            if smooth_cuts and fade >= 2:
                                positions = np.arange(offset, offset + block)
                                gain = np.ones(block)
                                if index > 0:
                                    gain *= np.clip(positions / (fade - 1), 0, 1)
                                if index < len(pieces) - 1:
                                    gain *= np.clip((length - 1 - positions) / (fade - 1), 0, 1)
                                pcm = np.frombuffer(data, dtype='<i2').reshape(-1, channels)
                                data = np.rint(pcm * gain[:, None]).astype('<i2').tobytes()
                            output.writeframesraw(data)
                            offset += block
                            done += block
                            media_jobs.report(0.6 + 0.35 * done / count)
            return RenderedAudio(rate, count, round((frames - count) * 1000 / rate),
                                 timeline_for_pieces([piece[1:] for piece in pieces], rate))
