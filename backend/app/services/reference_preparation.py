"""Bounded local reference preparation; acoustic scoring is not speaker diarization."""
import base64
import subprocess
import tempfile
import wave
from pathlib import Path
import numpy as np
from app import config
from app.services import transcription


def choose_window(samples, rate=24000):
    block=rate//4
    count=len(samples)//block
    if count<12:raise ValueError('音频不足 3 秒，请上传更长的录音')
    frames=samples[:count*block].reshape(count,block).astype(np.float32)/32768
    rms=np.sqrt(np.mean(frames*frames,axis=1))
    active=(rms>.01).astype(float)
    width=min(48,count)  # Up to 12 seconds; enough speech without a long prompt.
    scores=np.convolve(active,np.ones(width),mode='valid')
    start=int(np.argmax(scores))
    if scores[start]<8:raise ValueError('没有找到足够清晰的有效声音，请换一段单人讲话录音')
    return start*block,min(len(samples),(start+width)*block)


def prepare(source):
    warnings=[]
    with tempfile.TemporaryDirectory(prefix='cleancut-reference-') as temporary:
        raw=Path(temporary)/'scan.pcm'
        try:
            result=subprocess.run(['ffmpeg','-v','error','-nostdin','-i',str(source),'-t','180','-map','0:a:0','-ac','1','-ar','24000','-f','s16le',str(raw)],capture_output=True,timeout=180)
        except (OSError,subprocess.TimeoutExpired) as error:raise ValueError('音频读取失败或超时') from error
        if result.returncode:raise ValueError('无法读取音轨，请检查音频格式')
        samples=np.fromfile(raw,dtype='<i2')
        start,end=choose_window(samples)
        reference=Path(temporary)/'reference.wav'
        with wave.open(str(reference),'wb') as output:
            output.setnchannels(1);output.setsampwidth(2);output.setframerate(24000);output.writeframes(samples[start:end].tobytes())
        text=''
        if transcription.dependency_available():
            # No surprise model download while importing reference audio.
            acquired=transcription._model_lock.acquire(blocking=False)
            if acquired:
                try:
                    model=transcription.get_model(config.ASR_MODEL,str(config.ASR_MODEL_DIR),True)
                    segments,info=model.transcribe(str(reference),beam_size=5,vad_filter=True,condition_on_previous_text=False)
                    text=''.join(segment.text for segment in segments).strip()
                    if info.language=='zh':
                        try:
                            from zhconv import convert
                            text=convert(text,'zh-hans')
                        except ImportError:pass
                    if not text:warnings.append('未识别到文字，可试听后补充对应文字。')
                except Exception:
                    warnings.append('本地转写模型未就绪或识别失败，请补充这段录音对应的文字。')
                finally:transcription._model_lock.release()
            else:warnings.append('本机正在执行其他转写，已完成选段；可稍后重试自动识别或补充文字。')
        else:warnings.append('未安装转写引擎，已完成自动选段，请补充对应文字。')
        warnings.append('仅扫描前 3 分钟并按声音活跃度选段，不能保证单人或无背景音乐，请试听确认。')
        from app.services.reference_quality import inspect_reference
        quality = inspect_reference(reference)
        return dict(audioBase64=base64.b64encode(reference.read_bytes()).decode(),text=text,startSeconds=start/24000,endSeconds=end/24000,durationSeconds=(end-start)/24000,warnings=warnings,quality=quality)
