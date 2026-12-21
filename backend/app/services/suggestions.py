"""Transcript rules for review suggestions, never automatic deletion or semantic judgments."""
from difflib import SequenceMatcher
import unicodedata

from sqlalchemy import text

from app.models import EditDecision, RecordingSession, TranscriptToken, TranscriptionJob
from app.services.transcription import ACTIVE_STATUSES, source_for_session


def _normalize(text):
    return ''.join(c for c in unicodedata.normalize('NFKC', text).casefold() if c.isalnum())


def candidates(tokens, duration_ms):
    """All review suggestions in time order: literal repeats and fillers first, then
    re-read clauses that do not overlap them."""
    literal = list(_literal_candidates(tokens, duration_ms))
    repeats = [c for c in literal if c['action'] == 'DELETE_REPETITION']
    retakes = [c for c in _retake_candidates(tokens, duration_ms)
               if not any(c['start_ms'] < o['end_ms'] and o['start_ms'] < c['end_ms'] for o in repeats)]
    # A filler inside a re-read take is removed with that take; one suggestion, not two.
    literal = [c for c in literal if c['action'] != 'DELETE_FILLER' or not any(
        r['start_ms'] <= c['start_ms'] and c['end_ms'] <= r['end_ms'] for r in retakes)]
    retakes = [c for c in retakes if not any(c['start_ms'] < o['end_ms'] and o['start_ms'] < c['end_ms'] for o in literal)]
    return sorted(literal + retakes, key=lambda c: c['start_ms'])


# Clause boundaries: punctuation restored from the segment text, or a clear pause.
_CLAUSE_END = set('，。！？；：,.!?;:…')
# 400 ms: a re-read usually starts after a short breath, often with no comma in the transcript.
_CLAUSE_PAUSE_MS = 400
# Re-read detection limits. The second take must start soon after the first one.
RETAKE_MAX_GAP_MS = 3000
RETAKE_MAX_SPAN_MS = 15000
RETAKE_MIN_CHARS = 2
RETAKE_FULL_MIN_CHARS = 4
RETAKE_SIMILARITY = 0.8
# Leave a short natural pause before the kept take instead of butting it against earlier speech.
RETAKE_KEEP_PAUSE_MS = 150


# Hesitation sounds, including the homophones faster-whisper writes for them.
_FILLER_CHARS = set('嗯恩唔呃额啊哦噢')
_FILLER_WORDS = {'um', 'uh', 'erm', 'ah', 'hmm', 'mm'}
RETAKE_MAX_FILLERS_BETWEEN = 2


def _is_filler(text):
    return not text or text in _FILLER_WORDS or all(c in _FILLER_CHARS for c in text)


def _clauses(tokens):
    """Split timed tokens into clauses: (first index, last index, normalized text)."""
    clauses, start = [], 0
    for i, token in enumerate(tokens):
        last = i == len(tokens) - 1
        ends = token.text.rstrip()[-1:] in _CLAUSE_END
        pause = not last and tokens[i + 1].start_ms - token.end_ms > _CLAUSE_PAUSE_MS
        if last or ends or pause:
            clauses.append((start, i, _normalize(''.join(t.text for t in tokens[start:i + 1]))))
            start = i + 1
    return clauses


def _is_retake(first, second):
    """True when `second` re-reads `first`: a near-identical clause, or `first` is a false
    start that `second` begins again (e.g. "我们今天来讲" then "我们今天来讲一下剪辑")."""
    if len(first) < RETAKE_MIN_CHARS:
        return False
    if second.startswith(first) and len(second) > len(first):
        return True
    if len(first) < RETAKE_FULL_MIN_CHARS:
        return False
    head = second[:len(first) + 2]
    return max(SequenceMatcher(None, first, head).ratio(),
               SequenceMatcher(None, first, second).ratio()) >= RETAKE_SIMILARITY


def _retake_candidates(tokens, duration_ms):
    """Suggest deleting earlier takes of a clause that the speaker read again, keeping the last.

    Matching is fuzzy (similar characters, not identical text), so wording that only looks
    alike can be flagged; every suggestion stays pending until the user listens and confirms.
    """
    if any(t.end_ms is None or not 0 <= t.start_ms < t.end_ms <= duration_ms for t in tokens):
        return
    clauses = _clauses(tokens)
    content = [c for c in clauses if not _is_filler(c[2])]
    for (a0, a1, first), (b0, b1, second) in zip(content, content[1:]):
        # Filler clauses between the takes ("我们今天来讲，嗯，我们今天来讲一下") are skipped
        # when pairing and removed together with the first take.
        between = [c for c in clauses if a1 < c[0] < b0]
        if len(between) > RETAKE_MAX_FILLERS_BETWEEN:
            continue
        gap = tokens[b0].start_ms - tokens[a1].end_ms
        if not 0 <= gap <= RETAKE_MAX_GAP_MS or tokens[b1].end_ms - tokens[a0].start_ms > RETAKE_MAX_SPAN_MS:
            continue
        if not _is_retake(first, second):
            continue
        start, kept = tokens[a0].start_ms, tokens[b0].start_ms
        end = max(tokens[a1].end_ms, kept - RETAKE_KEEP_PAUSE_MS)
        yield dict(start_ms=start, end_ms=end, action='DELETE_REPETITION',
                   text=''.join(t.text for t in tokens[a0:a1 + 1]),
                   reason=f'疑似说错后重读：这一句和 {kept / 1000:.3f} 秒起的下一句很像，建议删掉前一遍、保留后一遍。'
                          '文字相近不一定是重读，请试听确认。')


def _literal_candidates(tokens, duration_ms):
    """Detect adjacent repeated transcript spans (from a repeated word through a full sentence).

    These are review suggestions only. Matching is literal after punctuation/Unicode
    normalization; semantic paraphrases must not be deleted automatically.
    """
    normalized = [_normalize(t.text) for t in tokens]

    def valid(start, end):
        group = tokens[start:end]
        return bool(group) and all(t.end_ms is not None and 0 <= t.start_ms < t.end_ms <= duration_ms for t in group) and all(
            0 <= b.start_ms - a.end_ms <= 2000 for a, b in zip(group, group[1:])) and group[-1].end_ms - group[0].start_ms <= 30000

    i = 0
    while i < len(tokens):
        best = None
        for size in range(1, min(40, (len(tokens) - i) // 2) + 1):
            unit = normalized[i:i + size]
            if not all(unit):
                continue
            copies = 1
            while normalized[i + copies * size:i + (copies + 1) * size] == unit and valid(i, i + (copies + 1) * size):
                copies += 1
            removed = size * (copies - 1)
            if copies > 1 and (best is None or removed > best[0]):
                best = removed, size * copies
        if best:
            removed, consumed = best
            reference = tokens[i + removed]
            yield dict(start_ms=tokens[i].start_ms, end_ms=tokens[i + removed - 1].end_ms,
                       action='DELETE_REPETITION', text=''.join(t.text for t in tokens[i:i + removed]),
                       reason=f'检测到相邻词句重复，建议只保留一次（从 {tokens[i].start_ms / 1000:.3f} 秒起，建议保留 {reference.start_ms / 1000:.3f} 秒后的版本）。也可能是口吃或刻意强调，请试听确认。')
            i += consumed
            continue
        # faster-whisper transcribes the same hesitation sound with different homophone
        # characters (恩/唔 for "嗯", 额 for "呃"); match those too, not just one spelling.
        if normalized[i] in {'嗯', '恩', '唔', '呃', '额', 'um', 'uh', 'erm'} and valid(i, i + 1):
            yield dict(start_ms=tokens[i].start_ms, end_ms=tokens[i].end_ms, action='DELETE_FILLER',
                       text=tokens[i].text, reason='独立语气词规则命中；可能表达回应或犹豫，请结合上下文试听确认。')
        i += 1


def generate(db, session_id, job_id):
    # Serialize generation with transcript publication and other writers to avoid duplicate candidates.
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    session = db.get(RecordingSession, session_id)
    if session is None or session.live_analysis_status != 'FINALIZED':
        raise ValueError('录音尚未就绪')
    if db.query(TranscriptionJob).filter_by(session_id=session_id).filter(TranscriptionJob.status.in_(ACTIVE_STATUSES)).first():
        raise ValueError('请等待当前转写完成')
    job = db.get(TranscriptionJob, job_id)
    source = source_for_session(db, session_id)
    tokens = db.query(TranscriptToken).filter_by(session_id=session_id).order_by(TranscriptToken.seq).all()
    if not job or job.session_id != session_id or job.status != 'COMPLETED' or not source or source.id != job.source_version_id or not tokens or any(t.job_id != job_id or t.end_ms is None for t in tokens):
        raise ValueError('转写已变化或缺少真实词级时间戳，请刷新后重试')
    added = add_candidates(db, session, tokens)
    db.commit()
    return added


def add_candidates(db, session, tokens, *, repetitions_only=False):
    """Stage suggestions in the caller's transaction, preserving reviewed choices."""
    session_id = session.id
    existing = db.query(EditDecision).filter_by(session_id=session_id).all()
    added = 0
    for candidate in candidates(tokens, session.total_duration_ms):
        if repetitions_only and candidate['action'] != 'DELETE_REPETITION':
            continue
        # Preserve every prior choice, including rejected suggestions and protected ranges.
        if any(d.start_ms < candidate['end_ms'] and candidate['start_ms'] < d.end_ms for d in existing):
            continue
        decision = EditDecision(session_id=session_id, source='transcript_rule', confidence=1.0,
                                accepted=None, review_required=True, hard_protected=False, **candidate)
        db.add(decision)
        existing.append(decision)
        added += 1
    return added
