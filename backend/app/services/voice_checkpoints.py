"""Completed sentence files are immutable checkpoints, independent of final candidates."""
from pathlib import Path
import wave
from app.services import storage


def paths(job):
    root = Path(storage.session_dir(job.session_id))
    return root / ('.' + job.id), root / (job.id + '_assets')


def parts(job):
    if job.options.get('kind') == 'dialogue':
        from app.services.dialogue import effective_parts
        return [(p['index'], p) for p in effective_parts(job.options) if 'text' in p]
    return [(i, p) for i, p in enumerate(job.options.get('parts', [])) if 'text' in p]


def duration(path):
    try:
        with wave.open(str(path), 'rb') as audio:
            frames, rate = audio.getnframes(), audio.getframerate()
            if frames <= 0 or rate <= 0 or audio.getsampwidth() != 2:
                return None
            audio.setpos(frames - 1)
            if len(audio.readframes(1)) != audio.getnchannels() * audio.getsampwidth():
                return None
            return round(frames * 1000 / rate)
    except (OSError, EOFError, wave.Error):
        return None


def ready(job):
    _, assets = paths(job)
    result = []
    for ordinal, (index, part) in enumerate(parts(job)):
        ms = duration(assets / f'{index}.wav')
        if ms is not None:
            result.append(dict(index=index, ordinal=ordinal, text=part['text'], role=part.get('role'), durationMs=ms))
    return result


def enrich(result, job):
    work, assets = paths(job)
    result.stop_requested = (work / 'stop').exists() and job.status in ('QUEUED', 'GENERATING')
    result.can_resume = job.status in ('FAILED', 'CANCELLED') and (
        (assets / 'references').is_dir() if job.options.get('kind') == 'dialogue'
        else (work / 'reference.wav').is_file() or (assets / 'reference.wav').is_file())
    if job.status != 'COMPLETED':
        result.ready_segments = ready(job)
        result.completed_segments = len(result.ready_segments)
        result.progress = min(.99, result.completed_segments / max(1, result.total_segments))
    return result


def collect_group(request):
    """Promote only complete atomically published engine output to normalized checkpoints."""
    if not request.get('checkpoint_directory'):
        return
    from app.services.dialogue import normalize_line
    destination = Path(request['checkpoint_directory'])
    for part in request['utterances']:
        source = Path(request['parts_directory']) / f"{part['index']}.wav"
        target = destination / source.name
        if target.exists() or duration(source) is None:
            continue
        temporary = target.with_suffix('.pending.wav')
        temporary.unlink(missing_ok=True)
        normalize_line(source, temporary)
        temporary.replace(target)
