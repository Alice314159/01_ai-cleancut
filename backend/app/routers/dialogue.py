from copy import deepcopy
import json
from pathlib import Path
import re
import shutil
import tempfile
import textwrap
import zipfile

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AudioVersion, RecordingSession, VoiceGenerationJob
from app.schemas.dialogue import DialogueOptions, DialoguePlanIn, RegenerateLineIn
from app.schemas.voice_generation import VoiceJobOut
from app.services import dialogue, dialogue_script, storage, transcript_export, voice_generation

router = APIRouter(prefix='/api', tags=['dialogue'])


def out(db, job):
    result = VoiceJobOut.model_validate(job)
    progress_data = {}
    result.total_segments = sum('text' in part for part in job.options.get('parts', []))
    version = db.get(AudioVersion, job.result_version_id) if job.result_version_id else None
    result.result_duration_ms = version.duration_ms if version else None
    if job.status == 'COMPLETED':
        result.progress = 1
        result.completed_segments = result.total_segments
    elif job.status == 'GENERATING':
        work = Path(storage.session_dir(job.session_id)) / ('.' + job.id)
        try:
            data = json.loads((work / 'progress.json').read_text())
            progress_data = data
            completed = int(data['completed'])
            group = data.get('group')
            if isinstance(group, str) and re.fullmatch(r'group-\d+', group):
                try:
                    group_data=json.loads((work / group / 'progress.json').read_text())
                    completed += int(group_data['completed'])
                    progress_data=group_data
                except (OSError, ValueError, KeyError, TypeError):
                    pass
            result.completed_segments = max(0, min(result.total_segments, completed))
            result.progress = min(.99, result.completed_segments / max(1, result.total_segments))
        except (OSError, ValueError, KeyError, TypeError):
            pass
    from app.services.voice_progress import enrich
    from app.services import voice_checkpoints
    return voice_checkpoints.enrich(enrich(result,job,progress_data), job)


def get_job(db, sid, job_id):
    job = db.get(VoiceGenerationJob, job_id)
    if not job or job.session_id != sid or job.options.get('kind') != 'dialogue':
        raise HTTPException(404, '多人配音候选不存在')
    return job


def claim(db, sid, options):
    db.rollback()
    db.execute(text('BEGIN IMMEDIATE'))
    session = db.get(RecordingSession, sid)
    if not session:
        raise HTTPException(404, 'session not found')
    if session.capture_mode != 'script':
        raise HTTPException(409, '请在文稿配音会话中生成多人对话')
    if db.query(VoiceGenerationJob.id).filter_by(session_id=sid).filter(VoiceGenerationJob.status.in_(voice_generation.ACTIVE)).first():
        raise HTTPException(409, '此会话有生成任务正在处理，请稍候')
    job = VoiceGenerationJob(session_id=sid, model='multi-role', options=options)
    db.add(job)
    session.processing_status = 'QUEUED'
    db.commit()
    return job


def failed(db, job, error):
    job.status = 'FAILED'
    job.error_message = str(error)[:400] if isinstance(error, ValueError) else '参考声音准备失败'
    session = db.get(RecordingSession, job.session_id)
    if session:
        session.processing_status = 'FAILED'
    db.commit()


@router.post('/dialogue/plan')
def plan_dialogue(body: DialoguePlanIn):
    try:
        return dialogue_script.plan(body.text, body.paragraph_pause_ms)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get('/sessions/{sid}/dialogue-jobs', response_model=list[VoiceJobOut])
def list_jobs(sid: str, db: Session = Depends(get_db)):
    if db.get(RecordingSession, sid) is None:
        raise HTTPException(404, 'session not found')
    jobs = db.query(VoiceGenerationJob).filter_by(session_id=sid).order_by(VoiceGenerationJob.created_at_ns.desc()).all()
    return [out(db, job) for job in jobs if job.options.get('kind') == 'dialogue']


@router.post('/sessions/{sid}/dialogue-jobs', response_model=VoiceJobOut, status_code=202)
def start(sid: str, background_tasks: BackgroundTasks, options: str = Form(...),
          files: list[UploadFile] = File(default=[]), db: Session = Depends(get_db)):
    try:
        body = DialogueOptions.model_validate_json(options)
        planned = dialogue_script.plan(body.text, body.paragraph_pause_ms)
        if len(files) != sum(not body.roles[name].voice_profile_id for name in planned['roles']):
            raise ValueError('每个角色都需要一份对应的参考录音')
        for name, role in body.roles.items():
            if not voice_generation.validate_options(role.voice_options())[2]:
                raise ValueError(f'角色“{name}”的模型尚未配置')
    except (ValueError, ValidationError) as exc:
        raise HTTPException(422, str(exc)) from exc
    saved = {**body.model_dump(), 'kind': 'dialogue', 'long_form': True,
             'parts': planned['parts'], 'role_order': planned['roles'], 'line_overrides': {}}
    job = claim(db, sid, saved)
    directory = dialogue.assets(sid, job.id)
    try:
        references = directory / 'references'
        references.mkdir(parents=True)
        total = 0
        uploaded=iter(files)
        for index, name in enumerate(planned['roles']):
            profile_id=body.roles[name].voice_profile_id
            if profile_id:
                shutil.copy2(voice_generation.saved_reference(db,profile_id),references/f'{index}.wav')
                from app.services.reference_quality import inspect_reference
                quality = inspect_reference(references / f'{index}.wav')
                if quality['level'] == 'unusable':
                    raise ValueError(f'角色“{name}”：' + quality['messages'][0])
                continue
            file=next(uploaded)
            upload = references / f'{index}.upload'
            size = 0
            with upload.open('wb') as destination:
                while chunk := file.file.read(1024 * 1024):
                    size += len(chunk)
                    total += len(chunk)
                    if size > 20 * 1024 * 1024 or total > 60 * 1024 * 1024:
                        raise ValueError('每个参考录音最多 20 MB，合计最多 60 MB')
                    destination.write(chunk)
            voice_generation.normalize_reference(upload, references / f'{index}.wav')
            from app.services.reference_quality import inspect_reference
            quality = inspect_reference(references / f'{index}.wav')
            if quality['level'] == 'unusable':
                raise ValueError(f'角色“{name}”：' + quality['messages'][0])
            upload.unlink()
    except Exception as exc:
        shutil.rmtree(directory, ignore_errors=True)
        failed(db, job, exc)
        raise HTTPException(422, job.error_message) from exc
    background_tasks.add_task(dialogue.run, job.id)
    return out(db, job)


@router.post('/sessions/{sid}/dialogue-jobs/{job_id}/regenerate', response_model=VoiceJobOut, status_code=202)
def regenerate(sid: str, job_id: str, body: RegenerateLineIn, background_tasks: BackgroundTasks, db: Session = Depends(get_db)):
    parent = get_job(db, sid, job_id)
    if parent.status != 'COMPLETED':
        raise HTTPException(409, '请等待整篇生成成功后再重新生成单句')
    options = deepcopy(parent.options)
    parts = dialogue.effective_parts(options)
    part = next((part for part in parts if part.get('index') == body.index and 'text' in part), None)
    if part is None:
        raise HTTPException(422, '台词序号不存在')
    override = {**options.get('line_overrides', {}).get(str(body.index), {}), 'text': body.text}
    if body.style is not None:
        override['style'] = body.style
    if body.speed is not None:
        override['speed'] = body.speed
    options['line_overrides'][str(body.index)] = override
    options.pop('ignored_review_indexes', None)
    options.pop('candidate_name', None)
    options.pop('candidate_final', None)
    options.pop('segments', None)
    options['parent_job_id'] = parent.id
    options['regenerated_index'] = body.index
    try:
        if not voice_generation.validate_options(dialogue.line_options(options, {**part, **override}))[2]:
            raise ValueError('此角色的模型尚未配置')
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    source = dialogue.assets(sid, parent.id)
    if not (source / 'references').is_dir():
        raise HTTPException(409, '此候选的参考声音缺失，请重新生成整篇')
    job = claim(db, sid, options)
    destination = dialogue.assets(sid, job.id)
    try:
        shutil.copytree(source / 'references', destination / 'references')
        for retained in parts:
            if 'text' in retained and retained['index'] != body.index:
                shutil.copy2(source / f"{retained['index']}.wav", destination / f"{retained['index']}.wav")
    except OSError as exc:
        shutil.rmtree(destination, ignore_errors=True)
        failed(db, job, ValueError('旧候选片段缺失，请重新生成整篇'))
        raise HTTPException(409, job.error_message) from exc
    background_tasks.add_task(dialogue.run, job.id)
    return out(db, job)


def subtitle(job):
    chunks = []
    for index, segment in enumerate(job.options.get('segments', []), 1):
        content = f"[{segment['role']}] {segment['text']}"
        content = '\n'.join(textwrap.wrap(content, width=42, break_long_words=True))
        chunks.append(f"{index}\n{transcript_export.timestamp(segment['startMs'])} --> {transcript_export.timestamp(segment['endMs'])}\n{content}\n\n")
    return ''.join(chunks)


@router.get('/sessions/{sid}/dialogue-jobs/{job_id}/export')
def export(sid: str, job_id: str, background_tasks: BackgroundTasks, format: str = 'srt', db: Session = Depends(get_db)):
    job = get_job(db, sid, job_id)
    if job.status != 'COMPLETED' or not job.options.get('segments'):
        raise HTTPException(409, '多人配音尚未就绪')
    if format == 'srt':
        return Response(subtitle(job), media_type='text/plain; charset=utf-8', headers={
            'Content-Disposition': 'attachment; filename="dialogue.srt"', 'Cache-Control': 'no-store'})
    if format != 'zip':
        raise HTTPException(422, '只支持 srt 或 zip 导出')
    folder = Path(tempfile.mkdtemp(prefix='cleancut-dialogue-export-'))
    try:
        directory = dialogue.assets(sid, job.id)
        parts = dialogue.effective_parts(job.options)
        version = db.get(AudioVersion, job.result_version_id)
        archive = folder / 'dialogue.zip'
        manifest = {'sampleRate': dialogue.RATE, 'timing': 'utterance boundaries, not word alignment',
                    'segments': job.options['segments'], 'roles': []}
        with zipfile.ZipFile(archive, 'w', compression=zipfile.ZIP_DEFLATED) as zipped:
            zipped.write(Path(storage.session_dir(sid)) / version.filename, 'dialogue.wav')
            zipped.writestr('dialogue.srt', subtitle(job))
            for index, role in enumerate(job.options['role_order'], 1):
                path = folder / f'role_{index:02}.wav'
                dialogue.assemble(directory, parts, path, role=role)
                zipped.write(path, path.name)
                manifest['roles'].append({'name': role, 'file': path.name})
                path.unlink()
            zipped.writestr('manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
    except Exception as exc:
        shutil.rmtree(folder, ignore_errors=True)
        raise HTTPException(409, '配音文件不完整，无法导出') from exc
    background_tasks.add_task(shutil.rmtree, folder, True)
    return FileResponse(archive, media_type='application/zip', filename='dialogue.zip')
