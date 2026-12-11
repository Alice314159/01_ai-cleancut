"""Optional isolated local TTS adapters. No model substitution or automatic downloads."""
import time
import json
import logging
import os
import shlex
from pathlib import Path
import shutil
import signal
import subprocess
import threading
import wave

from sqlalchemy import text
from app import db as db_module
from app.models import AudioVersion, VoiceGenerationJob, RecordingSession
from app.services import rendering, storage, speech_script

ACTIVE = ('QUEUED', 'GENERATING')
_lock = threading.Lock()
logger = logging.getLogger(__name__)
CATALOG = (
    dict(id='index-tts-2.5', name='IndexTTS 2.5', env='INDEX', style=True, speed=True, referenceText=False,
         note='独立语气描述、情绪强度、语速；需配置本机运行环境。'),
    dict(id='cosyvoice-3', name='CosyVoice 3', env='COSY', style=True, speed=True, referenceText=True,
         note='参考录音需对应文字；支持语气指令，朗读语言随文本识别。'),
    dict(id='qwen3-tts-base', name='Qwen3-TTS Base', env='QWEN', style=False, speed=False, referenceText=True,
         note='克隆参考音色；此适配器不提供独立语气或语速指令。'),
)


LOCAL_CONFIG_PATH = Path(__file__).resolve().parents[3] / '.env.local'


def local_engine_settings():
    """Read values, never execute a shell config; refreshed for each request."""
    result={}
    try:
        for raw in LOCAL_CONFIG_PATH.read_text().splitlines():
            line=raw.strip()
            if line.startswith('export '):line=line[7:].lstrip()
            if '=' not in line or line.startswith('#'):continue
            key,value=line.split('=',1)
            key=key.strip()
            if not key.startswith('CLEANCUT_TTS_'):continue
            parts=shlex.split(value,comments=True)
            if len(parts)==1:result[key]=parts[0]
    except (OSError,ValueError):pass
    return result


def model_config(model_id):
    item = next((m for m in CATALOG if m['id'] == model_id), None)
    if item is None:
        raise ValueError('不支持的声音模型')
    prefix = 'CLEANCUT_TTS_' + item['env']
    local=local_engine_settings()
    settings = {key: local.get(prefix + '_' + key.upper(), os.environ.get(prefix + '_' + key.upper(), '')) for key in ('python', 'model_dir', 'repo_dir')}
    configured = bool(settings['python'] and Path(settings['python']).is_file()
                      and settings['model_dir'] and Path(settings['model_dir']).is_dir()
                      and (item['env'] == 'QWEN' or (settings['repo_dir'] and Path(settings['repo_dir']).is_dir())))
    return item, settings, configured


def models():
    result=[]
    for item in CATALOG:
        _,settings,configured=model_config(item['id'])
        prefix='CLEANCUT_TTS_'+item['env']
        missing=[]
        if not settings['python'] or not Path(settings['python']).is_file():missing.append('未设置有效的独立 Python 环境')
        if not settings['model_dir'] or not Path(settings['model_dir']).is_dir():missing.append('未设置已下载的模型目录')
        if item['env']!='QWEN' and (not settings['repo_dir'] or not Path(settings['repo_dir']).is_dir()):missing.append('未设置模型源码目录')
        result.append({**{k:v for k,v in item.items() if k!='env'},'configured':configured,'configurationIssues':missing,'environmentPrefix':prefix})
    return result


def validate_options(options):
    item, settings, configured = model_config(options.model)
    if item['env'] == 'COSY' and options.language != 'auto':
        raise ValueError('此适配器由文本识别语言，请选择自动识别')
    if item['env'] == 'INDEX' and options.language == 'auto':
        raise ValueError('此适配器需要明确选择中文或英文')
    if item['env'] == 'INDEX' and not options.style.strip() and options.emotion_strength != 0.6:
        raise ValueError('请先填写语气描述，再调整情绪强度')
    if options.style.strip() and not item['style']:
        raise ValueError('此模型不支持独立语气描述，请清空语气或更换模型')
    if options.speed != 1 and not item['speed']:
        raise ValueError('此模型不支持当前语速参数')
    if options.emotion_strength != 0.6 and item['env'] != 'INDEX':
        raise ValueError('此模型不支持情绪强度参数')
    if item['referenceText'] and not options.reference_text.strip():
        raise ValueError('此模型需要填写参考录音对应的文字')
    return item, settings, configured


def saved_reference(db, profile_id):
    from app.models import VoiceProfile
    from app import config
    profile=db.get(VoiceProfile,profile_id)
    if profile is None:raise ValueError('所选声音已不存在，请重新选择或新建声音')
    path=config.AUDIO_DIR.parent/'voices'/(profile.id+'.wav')
    if not path.is_file():raise ValueError('所选声音的参考录音缺失，请在声音库修复')
    return path


def normalize_reference(source, destination):
    try:
        result = subprocess.run(['ffmpeg', '-v', 'error', '-nostdin', '-i', str(source), '-t', '31',
                                 '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', str(destination)],
                                capture_output=True, timeout=60)
        if result.returncode:
            raise ValueError('参考录音无法解码')
        with wave.open(str(destination), 'rb') as audio:
            seconds = audio.getnframes() / audio.getframerate()
        if not 3 <= seconds <= 30:
            raise ValueError('参考录音需为 3～30 秒，请截取单人清晰讲话')
    except (OSError, subprocess.TimeoutExpired, wave.Error) as exc:
        raise ValueError('参考录音解码失败或超时') from exc


class GenerationStopped(ValueError):
    pass


def check_stopped(work):
    if (work / 'stop').exists():
        raise GenerationStopped('已停止生成，可继续剩余部分。')


def run_adapter(model_id, settings, request_path, output, log_path):
    runner = Path(__file__).resolve().parents[2] / 'scripts' / 'run_tts.py'
    env = {**os.environ, **local_engine_settings(), 'HF_HUB_OFFLINE': '1', 'TRANSFORMERS_OFFLINE': '1'}
    request = json.loads(request_path.read_text())
    request['owner_pid'] = os.getpid()
    request_path.write_text(json.dumps(request, ensure_ascii=False))
    timeout = min(3600, max(600, sum(bool(part.get('text')) for part in request.get('parts', [])) * 180))
    with log_path.open('wb') as log:
        process = subprocess.Popen([settings['python'], str(runner), str(request_path), str(output)],
                                   cwd=settings['repo_dir'] or str(runner.parent), env=env,
                                   stdout=log, stderr=log, start_new_session=True)
        deadline = time.monotonic() + timeout
        try:
            while True:
                from app.services.voice_checkpoints import collect_group
                collect_group(request)
                if request.get('stop_file') and Path(request['stop_file']).exists():
                    raise GenerationStopped('已停止生成，可继续剩余部分。')
                try:
                    returncode = process.wait(timeout=.3)
                    collect_group(request)
                    break
                except subprocess.TimeoutExpired:
                    if time.monotonic() >= deadline:
                        raise ValueError('本机声音生成超过时限，已停止；可继续剩余部分')
        finally:
            if process.poll() is None:
                if os.name == 'posix':
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                else:
                    process.kill()
                process.wait()
    if request.get('stop_file') and Path(request['stop_file']).exists():
        raise GenerationStopped('已停止生成，可继续剩余部分。')
    if returncode or not output.is_file():
        # Do not echo reference text, filesystem paths, or library tracebacks to the UI.
        logger.error('TTS adapter failed for model %s (exit %s)', model_id, returncode)
        raise ValueError('声音模型运行失败，请检查独立环境、模型文件和设备兼容性')


def recover_interrupted_jobs():
    with db_module.SessionLocal() as db:
        jobs = db.query(VoiceGenerationJob).filter(VoiceGenerationJob.status.in_(ACTIVE)).all()
        for job in jobs:
            from app.services.voice_checkpoints import paths, collect_group
            work, _ = paths(job)
            for request_path in work.glob('group-*/request.json'):
                try:
                    collect_group(json.loads(request_path.read_text()))
                except (OSError, ValueError):
                    logger.warning('Could not recover a dialogue checkpoint')
            job.status = 'FAILED'
            session = db.get(RecordingSession, job.session_id)
            if session and session.capture_mode == 'script':
                session.processing_status = 'FAILED'
            job.error_message = '服务退出中断了声音生成，可继续剩余部分。'
            job.finished_at_ns = time.time_ns()
        db.commit()


def run(job_id):
    # Only one TTS process at a time; each engine gets its own Python dependencies.
    with _lock, db_module.SessionLocal() as db:
        job = db.get(VoiceGenerationJob, job_id)
        if not job or job.status != 'QUEUED':
            return
        directory = Path(storage.session_dir(job.session_id))
        work = directory / ('.' + job.id)
        output = directory / (job.id + '.wav')
        assets = directory / (job.id + '_assets')
        published = False
        stage = '初始化'
        job_started = time.monotonic()
        try:
            logger.info('voice generation started job_id=%s session_id=%s model=%s', job.id, job.session_id, job.model)
            _, settings, configured = model_config(job.model)
            if not configured:
                raise ValueError('模型尚未配置，无法生成声音')
            job.status = 'GENERATING'
            job.started_at_ns = time.time_ns()
            session = db.get(RecordingSession, job.session_id)
            if session and session.capture_mode == 'script':
                session.processing_status = 'PROCESSING'
            db.commit()
            assets.mkdir(exist_ok=True)
            shutil.copy2(work / 'reference.wav', assets / 'reference.wav')
            parts = job.options.get('parts') or speech_script.sentence_plan(job.options['text'], job.options.get('paragraph_pause_ms', 600))
            request = {**job.options, 'model_dir': settings['model_dir'], 'repo_dir': settings['repo_dir'],
                       'reference_audio': str(work / 'reference.wav'), 'parts': parts,
                       'segments_directory': str(assets), 'stop_file': str(work / 'stop')}
            request_path = work / 'request.json'
            request_path.write_text(json.dumps(request, ensure_ascii=False))
            raw = work / 'generated.wav'
            stage = '本地模型推理'
            run_adapter(job.model, settings, request_path, raw, work / 'runner.log')
            check_stopped(work)
            long_form = job.options.get('long_form', False)
            if raw.stat().st_size > (300 if long_form else 60) * 1024 * 1024:
                raise ValueError('生成音频超过大小上限，请缩短文字后重试')
            stage = '合并并校验完整音频'
            rendered = rendering.write_render(raw, output, [])
            segments = json.loads((work / 'segments.json').read_text())
            if [segment['index'] for segment in segments] != [index for index, part in enumerate(parts) if 'text' in part]:
                raise ValueError('逐句音频不完整，未发布候选')
            duration = round(rendered.sample_count * 1000 / rendered.sample_rate)
            if not 0 < duration <= (1800000 if long_form else 300000):
                raise ValueError('生成音频超过时长上限，请缩短文字后重试')
            if len(segments) != sum('text' in part for part in parts):
                raise ValueError(f'逐句音频数量不完整：需要 {sum("text" in part for part in parts)} 段，实际 {len(segments)} 段')
            quality_warnings = [
                {'index': segment['index'], 'warnings': segment.get('audioQuality', {}).get('warnings', []),
                 'peak': segment.get('audioQuality', {}).get('peak'),
                 'rms': segment.get('audioQuality', {}).get('rms'),
                 'clippingRatio': segment.get('audioQuality', {}).get('clippingRatio'),
                 'dcOffset': segment.get('audioQuality', {}).get('dcOffset')}
                for segment in segments if segment.get('audioQuality', {}).get('warnings')
            ]
            db.rollback()
            db.execute(text('BEGIN IMMEDIATE'))
            job = db.get(VoiceGenerationJob, job_id)
            check_stopped(work)
            stage = '逐段音频校验'
            for segment in segments:
                index = segment['index']
                if not 0 <= index < len(parts) or parts[index].get('text') != segment['text']:
                    raise ValueError('逐句音频与文稿不匹配')
                piece = assets / f'{index}.wav'
                with wave.open(str(piece), 'rb') as audio:
                    if audio.getnframes() != segment['endFrame'] - segment['startFrame'] or audio.getframerate() != rendered.sample_rate:
                        raise ValueError('逐句音频长度或格式不匹配')
                line_version = AudioVersion(session_id=job.session_id, version_type='voice', label=f'配音片段 {index+1}',
                    duration_ms=segment['durationMs'], sample_count=segment['endFrame']-segment['startFrame'],
                    sample_rate=rendered.sample_rate, filename=str(piece.relative_to(directory)),
                    engine=job.model, engine_version='sentence-1', determinism='stochastic')
                db.add(line_version)
                db.flush()
                segment['audioVersionId'] = line_version.id
            job.options = {**job.options, 'parts': parts, 'segments': segments,
                           'audio_quality': {'status': 'WARNINGS' if quality_warnings else 'PASSED',
                                             'checkedSegments': len(segments), 'warnings': quality_warnings}}
            version = AudioVersion(session_id=job.session_id, version_type='voice' if long_form else 'retake', label='文稿配音' if long_form else 'AI 配音候选',
                                   duration_ms=duration, sample_count=rendered.sample_count,
                                   sample_rate=rendered.sample_rate, filename=output.name,
                                   engine=job.model, engine_version='adapter-1', determinism='stochastic')
            db.add(version)
            db.flush()
            job.result_version_id = version.id
            job.status = 'COMPLETED'
            from app.services import voice_verification
            voice_verification.queue(db, job)
            job.finished_at_ns = time.time_ns()
            session = db.get(RecordingSession, job.session_id)
            if session and session.capture_mode == 'script':
                session.processing_status = 'DONE'
                session.total_duration_ms = duration
            db.commit()
            published = True
        except Exception as exc:
            progress = {}
            try:
                progress = json.loads((work / 'progress.json').read_text())
            except (OSError, ValueError, TypeError):
                pass
            elapsed = round(time.monotonic() - job_started, 2)
            logger.exception('voice generation failed job_id=%s session_id=%s model=%s stage=%s elapsed_seconds=%s progress=%s/%s',
                             job_id, job.session_id if job else '', job.model if job else '', stage,
                             elapsed, progress.get('completed', 0), progress.get('total', 0))
            try:
                (work / 'failure.json').write_text(json.dumps({
                    'job_id': job_id, 'model': job.model if job else None, 'stage': stage,
                    'error_type': type(exc).__name__, 'error': str(exc),
                    'completed': progress.get('completed', 0), 'total': progress.get('total', 0),
                    'phase': progress.get('phase'), 'elapsed_seconds': elapsed,
                    'logged_at_ns': time.time_ns(),
                }, ensure_ascii=False, indent=2))
            except OSError:
                logger.exception('could not save voice failure report job_id=%s', job_id)
            db.rollback()
            job = db.get(VoiceGenerationJob, job_id)
            if job:
                job.status = 'CANCELLED' if isinstance(exc, GenerationStopped) else 'FAILED'
                job.finished_at_ns = time.time_ns()
                session = db.get(RecordingSession, job.session_id)
                if session and session.capture_mode == 'script':
                    session.processing_status = 'FAILED'
                detail = str(exc) if isinstance(exc, (ValueError, RuntimeError, OSError)) else f'{type(exc).__name__}: {exc}'
                job.error_message = f'{detail[:260]}（阶段：{stage}；已运行 {elapsed:g} 秒；详细日志可展开查看）'
                db.commit()
        finally:
            if published:
                shutil.rmtree(work, ignore_errors=True)
            else:
                output.unlink(missing_ok=True)
    if published:
        # ASR has its own lock and must not occupy the TTS engine slot.
        voice_verification.run(job_id)
