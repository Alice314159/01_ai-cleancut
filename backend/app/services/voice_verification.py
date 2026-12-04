"""Advisory ASR comparison of immutable voice candidates, never a pronunciation verdict."""
from difflib import SequenceMatcher
from pathlib import Path
import time
import unicodedata
import uuid
from sqlalchemy import text
from app import config, db as db_module
from app.models import AudioVersion, VoiceGenerationJob
from app.services import storage, transcription, speech_script

ACTIVE = ('QUEUED', 'RUNNING')
DISCLAIMER = '自动转写也可能出错；差异仅供定位试听，不代表模型一定读错，也不保证无差异就完全正确。'


def normalize(value):
    try:
        from zhconv import convert
        value = convert(value, 'zh-hans')
    except ImportError:
        pass
    return ''.join(char for char in unicodedata.normalize('NFKC', value).casefold() if char.isalnum())


def compare(expected, recognized):
    left, right = normalize(expected), normalize(recognized)
    issues = []
    for tag, a, b, c, d in SequenceMatcher(None, left, right, autojunk=False).get_opcodes():
        if tag == 'equal':
            continue
        kind = {'delete': 'possible_omission', 'insert': 'possible_extra', 'replace': 'possible_misread'}[tag]
        if tag == 'insert' and len(right[c:d]) >= 2 and right[c:d] in left:
            kind = 'possible_repeat'
        issues.append(dict(kind=kind, expected=left[a:b], recognized=right[c:d]))
    return dict(expected=expected, recognized=recognized, issues=issues[:40],
                issueCount=len(issues), matches=not issues)


def queue(db, job):
    if job.status != 'COMPLETED' or not job.result_version_id:
        raise ValueError('请等待配音生成完成后再核对')
    if (job.verification or {}).get('status') in ACTIVE:
        raise ValueError('此候选正在核对，请稍候')
    previous = job.verification or {}
    job.verification = {'status': 'QUEUED', 'message': '等待本机转写核对', 'disclaimer': DISCLAIMER,
                        'runId': uuid.uuid4().hex,
                        'segments': previous.get('segments', []),
                        'resultsFromPreviousCheck': bool(previous.get('segments'))}


def check_segment(db, job, model, segment):
    result = dict(index=segment['index'], expected=segment['text'], recognized='', issues=[],
                  issueCount=0, matches=False, audioVersionId=segment['audioVersionId'],
                  startMs=segment.get('startMs', 0), endMs=segment.get('endMs', 0))
    version = db.get(AudioVersion, segment['audioVersionId'])
    path = Path(storage.session_dir(job.session_id)) / version.filename if version and version.filename else None
    if not version or version.session_id != job.session_id or not path or not path.is_file():
        return {**result, 'errorCode': 'AUDIO_MISSING', 'errorMessage': '本句音频缺失，未完成核对。'}
    result['endMs'] = segment.get('endMs', version.duration_ms)
    language = job.options.get('roles', {}).get(segment.get('role'), {}).get('language', job.options.get('language', 'auto'))
    try:
        words, _ = model.transcribe(str(path), language=None if language == 'auto' else language,
                                    beam_size=5, condition_on_previous_text=False)
        recognized = ''.join(part.text for part in words).strip()
        return {**result, **compare(segment['text'], recognized)}
    except Exception:
        return {**result, 'errorCode': 'TRANSCRIPTION_FAILED', 'errorMessage': '本句转写失败，可试听并重新核对。'}


def run(job_id):
    with db_module.SessionLocal() as db:
        db.execute(text('BEGIN IMMEDIATE'))
        job = db.get(VoiceGenerationJob, job_id)
        if not job or (job.verification or {}).get('status') != 'QUEUED':
            db.rollback()
            return
        job.verification = {**job.verification, 'status': 'RUNNING', 'message': '正在逐句核对'}
        db.commit()
        run_id = job.verification.get('runId')
        stage = 'setup'
        try:
            if not transcription.dependency_available():
                report = dict(status='UNAVAILABLE', errorCode='ENGINE_UNAVAILABLE', message='未安装本机转写引擎，可试听或准备引擎后重新核对。')
            else:
                # No downloads, no TTS prompt conditioning: recognize only the actual output.
                with transcription._model_lock:
                    stage = 'model'
                    model = transcription.get_model(config.ASR_MODEL, str(config.ASR_MODEL_DIR), True)
                    stage = 'sentences'
                    segments = job.options.get('segments') or [dict(index=0,
                        text=speech_script.spoken_text(job.options['text']), audioVersionId=job.result_version_id, startMs=0)]
                    results = []
                    for segment in segments:
                        results.append(check_segment(db, job, model, segment))
                        job.verification = dict(status='RUNNING', message='正在逐句核对',
                                                runId=run_id,
                                                completed=len(results), total=len(segments), segments=list(results),
                                                resultsFromPreviousCheck=False, disclaimer=DISCLAIMER)
                        db.commit()
                    failed = sum(bool(item.get('errorCode')) for item in results)
                    report = dict(status=('FAILED' if failed == len(results) else 'PARTIAL') if failed else 'COMPLETED', segments=results,
                                  failedSegments=failed, completed=len(results), total=len(segments),
                                  issueCount=sum(item['issueCount'] for item in results),
                                  message=f'{failed} 句未能核对，已保留其他句子的结果；可重新核对。' if failed else
                                          '核对完成，请试听存在差异的片段。' if any(item['issues'] for item in results) else '未发现文字差异，仍建议试听。')
        except Exception:
            db.rollback()
            report = dict(status='FAILED', errorCode='MODEL_UNAVAILABLE' if stage == 'model' else 'CHECK_FAILED',
                          message='本机转写模型未能加载，请检查已下载的模型缓存后重新核对；配音候选仍可试听。' if stage == 'model' else
                                  '本机核对中断，已完成的结果保留；可重新核对，配音候选仍可试听和使用。')
        job = db.get(VoiceGenerationJob, job_id)
        if job:
            # Preserve the latest available results if setup failed before any new sentence.
            job.verification = {**job.verification, **report, 'disclaimer': DISCLAIMER, 'checkedAtNs': time.time_ns()}
            db.commit()


def recover():
    with db_module.SessionLocal() as db:
        jobs = db.query(VoiceGenerationJob).filter(VoiceGenerationJob.verification['status'].as_string().in_(ACTIVE)).all()
        for job in jobs:
            job.verification = {**job.verification, 'status': 'FAILED',
                                'message': '服务重启中断了核对，可重新核对；已完成的逐句结果和配音保留。', 'disclaimer': DISCLAIMER}
        db.commit()
