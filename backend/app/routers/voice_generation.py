import shutil
import json
from copy import deepcopy
from pathlib import Path
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field, ValidationError
from typing import Literal
from sqlalchemy import text
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import AudioVersion, RecordingSession, VoiceGenerationJob
from app.schemas.decision import EditDecisionOut
from app.schemas.voice_generation import ApplyVoiceIn, VoiceJobOut, VoiceOptions, ScriptPlanIn, RegenerateVoiceLineIn, RetryVoiceSegmentIn
from app.services import rendering, retakes, storage, voice_generation, speech_script, voice_verification, reference_quality

router = APIRouter(prefix='/api', tags=['voice-generation'])


def job_out(db, job):
    result = VoiceJobOut.model_validate(job)
    progress_data = {}
    version = db.get(AudioVersion, job.result_version_id) if job.result_version_id else None
    result.result_duration_ms = version.duration_ms if version else None
    try:
        parts = job.options.get('parts') or speech_script.plan(job.options['text'], job.options.get('paragraph_pause_ms', 600))
        result.total_segments = sum(bool(part.get('text')) for part in parts)
    except (ValueError, KeyError):
        result.total_segments = 0
    if job.status == 'COMPLETED':
        result.completed_segments = result.total_segments
        result.progress = 1
    elif job.status == 'GENERATING':
        try:
            path = Path(storage.session_dir(job.session_id)) / ('.' + job.id) / 'progress.json'
            progress = json.loads(path.read_text())
            progress_data = progress
            result.completed_segments = min(result.total_segments, max(0, int(progress['completed'])))
            result.progress = min(.99, result.completed_segments / max(1, result.total_segments))
        except (OSError, ValueError, KeyError, TypeError):
            pass
    from app.services.voice_progress import enrich
    from app.services import voice_checkpoints
    return voice_checkpoints.enrich(enrich(result,job,progress_data), job)


@router.get('/voice-models')
def list_models():
    return voice_generation.models()


@router.get('/sessions/{session_id}/voice-jobs', response_model=list[VoiceJobOut])
def list_jobs(session_id: str, db: Session = Depends(get_db)):
    if db.get(RecordingSession, session_id) is None:
        raise HTTPException(404, 'session not found')
    return [job_out(db, job) for job in db.query(VoiceGenerationJob).filter_by(session_id=session_id).order_by(VoiceGenerationJob.created_at_ns.desc()).all() if job.options.get('kind') != 'dialogue']


@router.get('/sessions/{session_id}/voice-jobs/{job_id}/diagnostics')
def voice_job_diagnostics(session_id: str, job_id: str, db: Session = Depends(get_db)):
    job = owned_job(db, session_id, job_id)
    work = Path(storage.session_dir(session_id)) / ('.' + job.id)
    failure = {}
    try:
        failure = json.loads((work / 'failure.json').read_text())
    except (OSError, ValueError):
        pass
    try:
        with (work / 'runner.log').open('rb') as log_file:
            log_file.seek(0, 2)
            log_file.seek(max(0, log_file.tell() - 65536))
            lines = log_file.read().decode('utf-8', errors='replace').splitlines()[-100:]
    except OSError:
        lines = []
    return {'failure': failure, 'runnerLog': '\n'.join(lines)}


@router.post('/sessions/{session_id}/voice-jobs', response_model=VoiceJobOut, status_code=202)
def start_job(session_id: str, background_tasks: BackgroundTasks, options: str = Form(...),
              file: UploadFile | None = File(None), db: Session = Depends(get_db)):
    try:
        parsed = VoiceOptions.model_validate_json(options)
        _, _, configured = voice_generation.validate_options(parsed)
        target_size = parsed.segment_target if parsed.long_form and parsed.model == 'qwen3-tts-base' else None
        parts = ([part.model_dump(exclude_none=True) for part in parsed.segment_plan]
                 if parsed.segment_plan is not None else
                 speech_script.sentence_plan(parsed.text, parsed.paragraph_pause_ms, target_size))
        speech_script.validate_parts(parsed.text, parts, target_size)
    except (ValidationError, ValueError) as exc:
        raise HTTPException(422, str(exc)) from exc
    if not configured:
        raise HTTPException(503, '此模型尚未配置，请先准备独立环境和模型文件')
    try:
        stored_reference=voice_generation.saved_reference(db,parsed.voice_profile_id) if parsed.voice_profile_id else None
        if stored_reference is None and file is None:raise ValueError('请先选择已有声音或新建声音')
    except ValueError as error:raise HTTPException(422,str(error)) from error
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    session = db.get(RecordingSession, session_id)
    if session is None:
        raise HTTPException(404, 'session not found')
    try:
        if session.capture_mode != 'script':
            rendering.validate_session(db, session_id)
        elif not parsed.long_form:
            raise rendering.RenderConflict('文稿配音会话请使用长文模式')
    except rendering.RenderConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    if db.query(VoiceGenerationJob).filter_by(session_id=session_id).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '此会话已有声音生成任务，请等待完成')
    # Claim before touching session files so deletion and duplicate requests cannot race.
    job = VoiceGenerationJob(session_id=session_id, model=parsed.model, options={**parsed.model_dump(), 'parts': parts})
    db.add(job)
    if session.capture_mode == 'script':
        session.processing_status = 'QUEUED'
    db.commit()
    directory = Path(storage.session_dir(session_id)) / ('.' + job.id)
    try:
        directory.mkdir()
        if stored_reference is not None:
            shutil.copy2(stored_reference,directory/'reference.wav')
        else:
            upload = directory / 'upload'
            size = 0
            with upload.open('wb') as destination:
                while chunk := file.file.read(1024 * 1024):
                    size += len(chunk)
                    if size > 20 * 1024 * 1024:
                        raise ValueError('参考录音不能超过 20 MB')
                    destination.write(chunk)
            if not size:
                raise ValueError('参考录音为空')
            voice_generation.normalize_reference(upload, directory / 'reference.wav')
            upload.unlink()
        job.reference_check = reference_quality.inspect_reference(directory / 'reference.wav')
        if job.reference_check['level'] == 'unusable':
            raise ValueError(job.reference_check['messages'][0])
        db.commit()
    except Exception as exc:
        shutil.rmtree(directory, ignore_errors=True)
        job.status = 'FAILED'
        if session.capture_mode == 'script':
            session.processing_status = 'FAILED'
        job.error_message = str(exc)[:300] if isinstance(exc, ValueError) else '参考录音保存失败'
        db.commit()
        raise HTTPException(422, job.error_message) from exc
    background_tasks.add_task(voice_generation.run, job.id)
    db.refresh(job)
    return job_out(db, job)


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/apply', response_model=EditDecisionOut, status_code=201)
def apply_job(session_id: str, job_id: str, body: ApplyVoiceIn, db: Session = Depends(get_db)):
    job = db.get(VoiceGenerationJob, job_id)
    if not job or job.session_id != session_id:
        raise HTTPException(404, '配音候选不存在')
    if job.options.get('long_form'):
        raise HTTPException(409, '整篇配音请先导入为新的剪辑会话，再选择片段')
    if job.status != 'COMPLETED' or not job.result_version_id:
        raise HTTPException(409, '请等待生成完成并试听候选')
    version = db.get(AudioVersion, job.result_version_id)
    if not version or not version.filename:
        raise HTTPException(409, '候选音频缺失，请重新生成')
    try:
        # Reuse the existing transactional retake path, including its second snapshot check.
        with (Path(storage.session_dir(session_id)) / version.filename).open('rb') as source:
            return retakes.create(db, session_id, source, body.start_ms, body.end_ms,
                                 body.source_version_id, body.expected_revisions,
                                 engine=job.model, label='AI 配音替换', spoken_text=speech_script.spoken_text(job.options['text']))
    except rendering.RenderConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except rendering.RenderInputError as exc:
        raise HTTPException(422, str(exc)) from exc
    except OSError as exc:
        raise HTTPException(409, '候选音频读取失败，原音频未改变') from exc


@router.post('/voice-script/plan')
def plan_script(body: ScriptPlanIn):
    try:
        target_size = body.segment_target if body.model == 'qwen3-tts-base' else None
        parts = speech_script.sentence_plan(body.text, body.paragraph_pause_ms, target_size)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return dict(parts=parts, totalSegments=sum(bool(part.get('text')) for part in parts),
                pauseMs=sum(part.get('pause_ms', 0) for part in parts))


def replace_part_text(source_text, parts, target_index, replacement):
    searchable = speech_script.MARKER.sub(lambda match: '\0' * len(match.group()), source_text)
    cursor = 0
    for index, part in enumerate(parts):
        if 'text' not in part:
            continue
        start = searchable.find(part['text'], cursor)
        if start < 0:
            raise ValueError('文稿与分段预览不匹配，请重新生成预览')
        end = start + len(part['text'])
        cursor = end
        if index == target_index:
            return source_text[:start] + replacement + source_text[end:]
    raise ValueError('语句片段不存在')


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/verify', response_model=VoiceJobOut, status_code=202)
def verify_job(session_id: str, job_id: str, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = db.get(VoiceGenerationJob, job_id)
    if not job or job.session_id != session_id:
        raise HTTPException(404, '配音候选不存在')
    try:
        voice_verification.queue(db, job)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    db.commit()
    background_tasks.add_task(voice_verification.run, job.id)
    return job_out(db, job)


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/regenerate', response_model=VoiceJobOut, status_code=202)
def regenerate_line(session_id: str, job_id: str, body: RegenerateVoiceLineIn,
                    background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    # Claim the new task before copying files; deletion checks the same write lock.
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    parent = db.get(VoiceGenerationJob, job_id)
    if not parent or parent.session_id != session_id or parent.options.get('kind') == 'dialogue':
        raise HTTPException(404, '单人配音候选不存在')
    if parent.status != 'COMPLETED' or not parent.options.get('segments') or not parent.options.get('parts'):
        raise HTTPException(409, '此候选没有可复用的逐句音频，请先重新生成整篇')
    if db.query(VoiceGenerationJob.id).filter_by(session_id=session_id).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '此会话有生成任务正在处理，请稍候')
    options = deepcopy(parent.options)
    parts = options['parts']
    if body.index >= len(parts) or 'text' not in parts[body.index]:
        raise HTTPException(422, '语句片段不存在')
    # Keep the original whitespace and pause spelling (including near-limit scripts).
    searchable = speech_script.MARKER.sub(lambda match: '\0' * len(match.group()), options['text'])
    cursor = 0
    for index, part in enumerate(parts):
        if 'text' not in part:
            continue
        start = searchable.find(part['text'], cursor)
        if start < 0:
            raise HTTPException(409, '文稿与片段不匹配，请重新生成整篇')
        cursor = start + len(part['text'])
        if index == body.index:
            options['text'] = options['text'][:start] + body.text + options['text'][cursor:]
            break
    parts[body.index]['text'] = body.text
    options.pop('ignored_review_indexes', None)
    options.pop('candidate_name', None)
    options.pop('candidate_final', None)
    options.pop('segments')
    options['parent_job_id'] = parent.id
    options['regenerated_index'] = body.index
    try:
        parsed = VoiceOptions.model_validate(options)
        if not voice_generation.validate_options(parsed)[2]:
            raise ValueError('模型尚未配置，无法重新生成')
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    source = Path(storage.session_dir(session_id)) / (parent.id + '_assets')
    if not (source / 'reference.wav').is_file():
        raise HTTPException(409, '此候选的参考声音缺失，请重新生成整篇')
    job = VoiceGenerationJob(session_id=session_id, model=parent.model, options=options,
                             reference_check=parent.reference_check)
    db.add(job)
    session = db.get(RecordingSession, session_id)
    if not session:
        raise HTTPException(404, 'session not found')
    if session.capture_mode == 'script':
        session.processing_status = 'QUEUED'
    db.commit()
    work = Path(storage.session_dir(session_id)) / ('.' + job.id)
    destination = Path(storage.session_dir(session_id)) / (job.id + '_assets')
    try:
        work.mkdir()
        destination.mkdir()
        shutil.copy2(source / 'reference.wav', work / 'reference.wav')
        for index, part in enumerate(parts):
            if 'text' in part and index != body.index:
                shutil.copy2(source / f'{index}.wav', destination / f'{index}.wav')
    except OSError as error:
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(destination, ignore_errors=True)
        job.status = 'FAILED'
        job.error_message = '旧候选片段缺失或无法复制，请重新生成整篇。'
        if session.capture_mode == 'script':
            session.processing_status = 'FAILED'
        db.commit()
        raise HTTPException(409, job.error_message) from error
    background_tasks.add_task(voice_generation.run, job.id)
    return job_out(db, job)


def owned_job(db, session_id, job_id):
    job = db.get(VoiceGenerationJob, job_id)
    if not job or job.session_id != session_id:
        raise HTTPException(404, '配音任务不存在')
    return job


def task_out(db, job):
    if job.options.get('kind') == 'dialogue':
        from app.routers.dialogue import out
        return out(db, job)
    return job_out(db, job)


@router.get('/sessions/{session_id}/voice-jobs/{job_id}/sentences/{index}/audio')
def sentence_audio(session_id: str, job_id: str, index: int, download: bool = False, name: str | None = None,
                   db: Session = Depends(get_db)):
    from fastapi.responses import FileResponse
    from app.services import voice_checkpoints as checkpoints
    job = owned_job(db, session_id, job_id)
    if index not in {i for i, _ in checkpoints.parts(job)}:
        raise HTTPException(404, '语句片段不存在')
    path = checkpoints.paths(job)[1] / f'{index}.wav'
    if checkpoints.duration(path) is None:
        raise HTTPException(404, '本句尚未生成完成')
    from app.services import storage
    return FileResponse(path, media_type='audio/wav', filename=storage.download_name(name, f'sentence-{index + 1}', '.wav'),
                        content_disposition_type='attachment' if download else 'inline')


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/stop', response_model=VoiceJobOut)
def stop_job(session_id: str, job_id: str, db: Session = Depends(get_db)):
    from app.services import voice_checkpoints as checkpoints
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = owned_job(db, session_id, job_id)
    if job.status in voice_generation.ACTIVE:
        work, _ = checkpoints.paths(job)
        work.mkdir(exist_ok=True)
        (work / 'stop').touch()
        if job.status == 'QUEUED':
            import time
            job.status = 'CANCELLED'
            job.finished_at_ns = time.time_ns()
            job.error_message = '已停止生成，可继续剩余部分。'
            session = db.get(RecordingSession, session_id)
            if session.capture_mode == 'script':
                session.processing_status = 'FAILED'
        db.commit()
    return task_out(db, job)


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/resume', response_model=VoiceJobOut, status_code=202)
def resume_job(session_id: str, job_id: str, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    from app.services import voice_checkpoints as checkpoints, dialogue
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = owned_job(db, session_id, job_id)
    if job.status not in ('FAILED', 'CANCELLED'):
        raise HTTPException(409, '仅能继续已停止或失败的任务')
    if db.query(VoiceGenerationJob.id).filter_by(session_id=session_id).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '此会话有生成任务正在处理，请稍候')
    if not task_out(db, job).can_resume:
        raise HTTPException(409, '参考声音缺失，请返回准备配音重新生成')
    work, assets = checkpoints.paths(job)
    work.mkdir(exist_ok=True)
    if job.options.get('kind') != 'dialogue' and not (work / 'reference.wav').exists():
        shutil.copy2(assets / 'reference.wav', work / 'reference.wav')
    # A truncated legacy checkpoint must not be treated as a completed sentence.
    for index, _ in checkpoints.parts(job):
        piece = assets / f'{index}.wav'
        if piece.exists() and checkpoints.duration(piece) is None:
            piece.unlink()
    (work / 'stop').unlink(missing_ok=True)
    job.status = 'QUEUED'
    job.error_message = None
    job.started_at_ns = None
    job.finished_at_ns = None
    session = db.get(RecordingSession, session_id)
    if session.capture_mode == 'script':
        session.processing_status = 'QUEUED'
    db.commit()
    background_tasks.add_task(dialogue.run if job.options.get('kind') == 'dialogue' else voice_generation.run, job.id)
    return task_out(db, job)


@router.post('/sessions/{session_id}/voice-jobs/{job_id}/retry-segment', response_model=VoiceJobOut, status_code=202)
def retry_failed_segment(session_id: str, job_id: str, body: RetryVoiceSegmentIn,
                         background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    from app.services import voice_checkpoints as checkpoints
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = owned_job(db, session_id, job_id)
    if job.status not in ('FAILED', 'CANCELLED'):
        raise HTTPException(409, '仅能修改并重试失败或已停止的任务')
    if not job.options.get('long_form') or job.model != 'qwen3-tts-base':
        raise HTTPException(409, '单段缩短重试目前适用于 Qwen3-TTS Base 长文稿')
    if db.query(VoiceGenerationJob.id).filter_by(session_id=session_id).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '此会话已有声音生成任务，请等待完成')
    parts = deepcopy(job.options.get('parts') or [])
    if body.index >= len(parts) or 'text' not in parts[body.index]:
        raise HTTPException(422, '语句片段不存在')
    work, assets = checkpoints.paths(job)
    reference = work / 'reference.wav'
    if not reference.is_file() and (assets / 'reference.wav').is_file():
        work.mkdir(exist_ok=True)
        shutil.copy2(assets / 'reference.wav', reference)
    if not reference.is_file():
        raise HTTPException(409, '参考声音缺失，请返回准备页重新选择声音')
    try:
        full_text = replace_part_text(job.options['text'], parts, body.index, body.text)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
    parts[body.index]['text'] = body.text
    job.options = {**job.options, 'text': full_text, 'parts': parts}
    # Keep all successful sentence checkpoints, but regenerate this edited sentence.
    (assets / f'{body.index}.wav').unlink(missing_ok=True)
    (work / 'stop').unlink(missing_ok=True)
    job.status = 'QUEUED'
    job.error_message = None
    job.started_at_ns = None
    job.finished_at_ns = None
    session = db.get(RecordingSession, session_id)
    if session and session.capture_mode == 'script':
        session.processing_status = 'QUEUED'
    db.commit()
    background_tasks.add_task(voice_generation.run, job.id)
    return job_out(db, job)


class CandidateMetadata(BaseModel):
    ignored_index: int | None = Field(default=None, ge=0, strict=True)
    ignored: bool | None = None
    name: str | None = Field(default=None, max_length=80)
    final: bool | None = None


@router.patch('/sessions/{session_id}/voice-jobs/{job_id}', response_model=VoiceJobOut)
def update_candidate(session_id: str, job_id: str, body: CandidateMetadata, db: Session = Depends(get_db)):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = owned_job(db, session_id, job_id)
    if job.status != 'COMPLETED' or not job.result_version_id:
        raise HTTPException(409, '请先完成生成')
    if body.final:
        for other in db.query(VoiceGenerationJob).filter_by(session_id=session_id).all():
            if other.id != job.id and other.options.get('candidate_final'):
                other.options = {**other.options, 'candidate_final': False}
    metadata = {}
    if body.ignored_index is not None:
        if body.ignored is None or body.ignored_index not in {line['index'] for line in job.options.get('segments', [])}:
            raise HTTPException(422, '句子不存在或忽略标记无效')
        ignored = set(job.options.get('ignored_review_indexes', []))
        if body.ignored:
            ignored.add(body.ignored_index)
        else:
            ignored.discard(body.ignored_index)
        metadata['ignored_review_indexes'] = sorted(ignored)
    if body.name is not None:
        metadata['candidate_name'] = body.name.strip()
    if body.final is not None:
        metadata['candidate_final'] = body.final
    job.options = {**job.options, **metadata}
    db.commit()
    return task_out(db, job)


@router.delete('/sessions/{session_id}/voice-jobs/{job_id}', status_code=204)
def delete_candidate(session_id: str, job_id: str, db: Session = Depends(get_db)):
    from fastapi.responses import Response
    from sqlalchemy import select
    from app.db import Base
    from app.services.voice_checkpoints import paths
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    job = owned_job(db, session_id, job_id)
    if db.query(VoiceGenerationJob.id).filter_by(session_id=session_id).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '请先停止生成，再删除候选')
    if (job.verification or {}).get('status') in ('QUEUED', 'RUNNING'):
        raise HTTPException(409, '配音正在核对，请等待完成再删除')
    versions = db.query(AudioVersion).filter_by(session_id=session_id).all()
    owned = [v for v in versions if v.filename == job.id + '.wav' or (v.filename or '').startswith(job.id + '_assets/')]
    ids = [v.id for v in owned]
    # Do not break downstream edits, transcription, exports or undo history.
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if any(fk.target_fullname == 'audio_versions.id' for fk in column.foreign_keys):
                if ids and db.execute(select(column).where(column.in_(ids)).limit(1)).first():
                    raise HTTPException(409, '此候选仍被剪辑或导出使用，暂时不能删除')
    from app.models import EditHistory
    if ids and any(any(i in json.dumps(h.before) + json.dumps(h.after) for i in ids) for h in db.query(EditHistory).filter_by(session_id=session_id).all()):
        raise HTTPException(409, '此候选仍被剪辑历史使用')
    for version in owned:
        db.delete(version)
    db.delete(job)
    db.flush()
    session = db.get(RecordingSession, session_id)
    if session.capture_mode == 'script':
        remaining = db.query(VoiceGenerationJob).filter_by(session_id=session_id, status='COMPLETED').order_by(VoiceGenerationJob.created_at_ns.desc()).first()
        version = db.get(AudioVersion, remaining.result_version_id) if remaining else None
        session.total_duration_ms = version.duration_ms if version else 0
        session.processing_status = 'DONE' if version else 'IDLE'
    work, assets = paths(job)
    db.commit()
    shutil.rmtree(work, ignore_errors=True)
    shutil.rmtree(assets, ignore_errors=True)
    (assets.parent / (job.id + '.wav')).unlink(missing_ok=True)
    return Response(status_code=204)


class StudioMode(BaseModel):
    mode: Literal['single', 'dialogue']


@router.get('/sessions/{session_id}/voice-studio')
def studio_mode(session_id: str, db: Session = Depends(get_db)):
    from app.models import SessionDraft
    if not db.get(RecordingSession, session_id):
        raise HTTPException(404, '项目不存在')
    jobs = db.query(VoiceGenerationJob).filter_by(session_id=session_id).order_by(VoiceGenerationJob.created_at_ns.desc()).all()
    active = next((job for job in jobs if job.status in voice_generation.ACTIVE), None)
    saved = db.get(SessionDraft, session_id + ':studio')
    if active:
        mode = 'dialogue' if active.options.get('kind') == 'dialogue' else 'single'
    elif saved and saved.state.get('mode') in ('single', 'dialogue'):
        mode = saved.state['mode']
    elif jobs:
        mode = 'dialogue' if jobs[0].options.get('kind') == 'dialogue' else 'single'
    else:
        mode = 'dialogue' if db.get(SessionDraft, session_id + ':dialogue') and not db.get(SessionDraft, session_id + ':single') else 'single'
    return {'mode': mode}


@router.put('/sessions/{session_id}/voice-studio')
def save_studio_mode(session_id: str, body: StudioMode, db: Session = Depends(get_db)):
    from app.models import SessionDraft
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    if not db.get(RecordingSession, session_id):
        raise HTTPException(404, '项目不存在')
    draft = db.get(SessionDraft, session_id + ':studio')
    if draft:
        draft.state = {'mode': body.mode}
        draft.revision += 1
    else:
        db.add(SessionDraft(id=session_id + ':studio', session_id=session_id, scope='studio', state={'mode': body.mode}, files={}))
    db.commit()
    return {'mode': body.mode}
