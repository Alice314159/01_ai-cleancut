"""Immutable multi-role candidates, reusable lines and timeline-aligned export."""
from collections import defaultdict
from copy import deepcopy
import time
import json
from pathlib import Path
import shutil
import subprocess
import wave

from sqlalchemy import text
from app import db as db_module
from app.models import AudioVersion, RecordingSession, VoiceGenerationJob
from app.schemas.dialogue import RoleVoice
from app.services import storage, voice_generation

RATE = 24000


def assets(session_id, job_id):
    return Path(storage.session_dir(session_id)) / (job_id + '_assets')


def effective_parts(options):
    parts = deepcopy(options['parts'])
    for part in parts:
        if 'text' in part:
            part.update(options.get('line_overrides', {}).get(str(part['index']), {}))
    return parts


def line_options(options, part):
    config = deepcopy(options['roles'][part['role']])
    for key in ('style', 'speed'):
        if key in part:
            config[key] = part[key]
    if 'style' in part and not part['style'].strip():
        config['emotion_strength'] = .6
    return RoleVoice.model_validate(config).voice_options(part['text'])


def normalize_line(source, destination):
    result = subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-i', str(source), '-t', '301', '-vn',
                             '-ar', str(RATE), '-ac', '1', '-c:a', 'pcm_s16le', str(destination)],
                            capture_output=True, timeout=120)
    if result.returncode:
        raise ValueError('角色音频格式转换失败')
    with wave.open(str(destination), 'rb') as audio:
        if not 0 < audio.getnframes() <= RATE * 300:
            raise ValueError('单句音频需大于零且不超过五分钟')


def silence(output, frames):
    while frames:
        count = min(frames, 65536)
        output.writeframesraw(bytes(count * 2))
        frames -= count


def assemble(directory, parts, destination, role=None):
    """Role stems include silence over other speakers, so every track stays aligned."""
    segments = []
    cursor = 0
    with wave.open(str(destination), 'wb') as output:
        output.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        for part in parts:
            if 'pause_ms' in part:
                frames = round(part['pause_ms'] * RATE / 1000)
                silence(output, frames)
                cursor += frames
            else:
                with wave.open(str(directory / f"{part['index']}.wav"), 'rb') as audio:
                    if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (RATE, 1, 2):
                        raise ValueError('角色片段格式不一致')
                    frames = audio.getnframes()
                    if role is None or part['role'] == role:
                        remaining = frames
                        while remaining:
                            count = min(remaining, 65536)
                            data = audio.readframes(count)
                            if len(data) != count * 2:
                                raise ValueError('角色片段读取不完整')
                            output.writeframesraw(data)
                            remaining -= count
                    else:
                        silence(output, frames)
                segments.append(dict(index=part['index'], role=part['role'], text=part['text'],
                                     startMs=round(cursor * 1000 / RATE), endMs=round((cursor + frames) * 1000 / RATE),
                                     startFrame=cursor, endFrame=cursor + frames, durationMs=round(frames * 1000 / RATE)))
                cursor += frames
            if cursor > RATE * 1800:
                raise ValueError('多人配音总长不能超过三十分钟')
    return segments, cursor


def progress(path, completed, total, group=None):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(dict(completed=completed, total=total, group=group)))
    temporary.replace(path)


def run(job_id):
    with voice_generation._lock, db_module.SessionLocal() as db:
        job = db.get(VoiceGenerationJob, job_id)
        if not job or job.status != 'QUEUED':
            return
        directory = assets(job.session_id, job.id)
        work = Path(storage.session_dir(job.session_id)) / ('.' + job.id)
        output = Path(storage.session_dir(job.session_id)) / (job.id + '.wav')
        published = False
        try:
            work.mkdir(exist_ok=True)
            options = deepcopy(job.options)
            parts = effective_parts(options)
            spoken = [part for part in parts if 'text' in part]
            job.status = 'GENERATING'
            job.started_at_ns = time.time_ns()
            session = db.get(RecordingSession, job.session_id)
            session.processing_status = 'PROCESSING'
            db.commit()
            from app.services.voice_checkpoints import collect_group
            for saved_request in work.glob('group-*/request.json'):
                collect_group(json.loads(saved_request.read_text()))
            missing = [part for part in spoken if not (directory / f"{part['index']}.wav").is_file()]
            ready = len(spoken) - len(missing)
            groups = defaultdict(list)
            for part in missing:
                config = line_options(options, part)
                _, settings, configured = voice_generation.validate_options(config)
                if not configured:
                    raise ValueError(f"角色“{part['role']}”的模型尚未配置")
                key = (part['role'], json.dumps(config.model_dump(exclude={'text', 'long_form', 'paragraph_pause_ms'}), sort_keys=True))
                groups[key].append(part)
            for group_index, ((role, _), utterances) in enumerate(groups.items()):
                voice_generation.check_stopped(work)
                config = line_options(options, utterances[0])
                _, settings, _ = voice_generation.validate_options(config)
                group_dir = work / f'group-{group_index}'
                group_dir.mkdir(exist_ok=True)
                raw_dir = group_dir / 'lines'
                reference_index = options['role_order'].index(role)
                request = {**config.model_dump(), **settings, 'model_dir': settings['model_dir'],
                           'reference_audio': str(directory / 'references' / f'{reference_index}.wav'),
                           'parts_directory': str(raw_dir), 'checkpoint_directory': str(directory), 'stop_file': str(work / 'stop'),
                           'utterances': [dict(index=part['index'], text=part['text']) for part in utterances],
                           'parts': [{'text': part['text']} for part in utterances], 'long_form': True}
                request_path = group_dir / 'request.json'
                request_path.write_text(json.dumps(request, ensure_ascii=False))
                progress(work / 'progress.json', ready, len(spoken), group_dir.name)
                voice_generation.run_adapter(config.model, settings, request_path, group_dir / 'done', group_dir / 'runner.log')
                for part in utterances:
                    if not (directory / f"{part['index']}.wav").exists():
                        normalize_line(raw_dir / f"{part['index']}.wav", directory / f"{part['index']}.wav")
                    ready += 1
                progress(work / 'progress.json', ready, len(spoken))
            voice_generation.check_stopped(work)
            segments, frames = assemble(directory, parts, output)
            db.rollback()
            db.execute(text('BEGIN IMMEDIATE'))
            job = db.get(VoiceGenerationJob, job_id)
            voice_generation.check_stopped(work)
            for segment in segments:
                part = next(part for part in spoken if part['index'] == segment['index'])
                config = line_options(options, part)
                segment.update(model=config.model, style=config.style, speed=config.speed)
                path = directory / f"{segment['index']}.wav"
                version = AudioVersion(session_id=job.session_id, version_type='voice', label=f"{segment['role']} · 台词 {segment['index'] + 1}",
                    duration_ms=segment['durationMs'], sample_count=segment['endFrame'] - segment['startFrame'], sample_rate=RATE,
                    filename=str(path.relative_to(Path(storage.session_dir(job.session_id)))), engine=config.model,
                    engine_version='dialogue-1', determinism='stochastic')
                db.add(version)
                db.flush()
                segment['audioVersionId'] = version.id
            version = AudioVersion(session_id=job.session_id, version_type='voice', label='多人配音合成',
                duration_ms=round(frames * 1000 / RATE), sample_count=frames, sample_rate=RATE, filename=output.name,
                engine='multi-role', engine_version='dialogue-1', determinism='stochastic')
            db.add(version)
            db.flush()
            job.result_version_id = version.id
            job.options = {**options, 'segments': segments}
            job.status = 'COMPLETED'
            from app.services import voice_verification
            voice_verification.queue(db, job)
            job.finished_at_ns = time.time_ns()
            session = db.get(RecordingSession, job.session_id)
            session.processing_status = 'DONE'
            session.total_duration_ms = version.duration_ms
            db.commit()
            published = True
        except Exception as exc:
            db.rollback()
            job = db.get(VoiceGenerationJob, job_id)
            if job:
                job.status = 'CANCELLED' if isinstance(exc, voice_generation.GenerationStopped) else 'FAILED'
                job.finished_at_ns = time.time_ns()
                job.error_message = str(exc)[:400] if isinstance(exc, ValueError) else '多人配音失败，请检查模型环境'
                session = db.get(RecordingSession, job.session_id)
                if session:
                    session.processing_status = 'FAILED'
                db.commit()
        finally:
            if published:
                shutil.rmtree(work, ignore_errors=True)
            else:
                output.unlink(missing_ok=True)
    if published:
        voice_verification.run(job_id)
