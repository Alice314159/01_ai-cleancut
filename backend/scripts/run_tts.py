"""Run inside the selected engine's independently installed Python environment."""
import json
import time
import os
import logging
import math
from array import array
from pathlib import Path
import sys
from contextlib import nullcontext


logger = logging.getLogger('cleancut.tts')


def log_event(event, **fields):
    logger.info(json.dumps({'event': event, 'time': time.time(), **fields}, ensure_ascii=False))


def inspect_pcm16(path):
    """Check decoded PCM integrity and collect conservative clipping/silence indicators."""
    import wave
    with wave.open(str(path), 'rb') as audio:
        channels, rate, frames = audio.getnchannels(), audio.getframerate(), audio.getnframes()
        width = audio.getsampwidth()
        if frames <= 0 or rate <= 0 or channels not in (1, 2) or width != 2:
            raise ValueError('模型输出必须是非空、单声道或双声道 PCM16 音频')
        count = peak = clipped = total = 0
        square_sum = 0
        while raw := audio.readframes(65536):
            samples = array('h')
            samples.frombytes(raw[:len(raw) - len(raw) % 2])
            if not samples:
                continue
            count += len(samples)
            block_peak = max(abs(value) for value in samples)
            peak = max(peak, block_peak)
            clipped += sum(abs(value) >= 32760 for value in samples)
            total += sum(samples)
            square_sum += sum(value * value for value in samples)
        if not count:
            raise ValueError('模型输出没有有效 PCM 音频帧')
        if count != frames * channels:
            raise ValueError(f'PCM 音频帧数不完整：期望 {frames * channels} 个采样，实际 {count} 个')
        rms = math.sqrt(square_sum / count)
        clipping_ratio = clipped / count
        dc = abs(total / count)
        if peak < 100 or rms < 30:
            raise ValueError('模型输出接近静音，未保存此片段')
        return {
            'sampleRate': rate, 'channels': channels, 'frames': frames,
            'durationMs': round(frames * 1000 / rate), 'peak': peak,
            'rms': round(rms, 2), 'clippingRatio': round(clipping_ratio, 6),
            'dcOffset': round(dc, 2),
            'warnings': (['possible_clipping'] if clipping_ratio > 0.001 else []) +
                        (['dc_offset'] if dc > max(500, peak * 0.08) else []),
        }


def start_lifetime_guard(request):
    """Do not leave an orphan model writing checkpoints after the API process exits."""
    import threading
    owner = request.get('owner_pid')
    stop = request.get('stop_file')
    if not owner and not stop:
        return
    def watch():
        while True:
            if (owner and os.getppid() != owner) or (stop and Path(stop).exists()):
                os._exit(130)
            time.sleep(.2)
    threading.Thread(target=watch, daemon=True).start()


def detect_language(text):
    """'en' when Latin letters clearly dominate, otherwise 'zh' (Chinese with English words stays Chinese)."""
    cjk = sum(1 for char in text if '\u3400' <= char <= '\u9fff' or '\uf900' <= char <= '\ufaff')
    latin = sum(1 for char in text if char.isascii() and char.isalpha())
    return 'en' if latin > 2 * cjk else 'zh'


def speakable(text):
    """Drop emoji and other pictographs that speech models cannot read; they tend to come out as noise."""
    import unicodedata
    kept = ''.join(ch for ch in text if unicodedata.category(ch) not in ('So', 'Cs', 'Co', 'Cf')
                   and not 0xFE00 <= ord(ch) <= 0xFE0F and not 0x1F3FB <= ord(ch) <= 0x1F3FF)
    return kept.strip() or text


def write_pcm16(output, samples, rate):
    """Write model float audio as PCM16 without clipping: NaN/inf become silence, overs are scaled down."""
    import wave
    import numpy as np
    samples = np.nan_to_num(np.asarray(samples, dtype=np.float32), nan=0.0, posinf=0.0, neginf=0.0)
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    if peak > 0.98:
        samples = samples * (0.98 / peak)
    # Standard-library WAV writer: no soundfile/libsndfile needed in the backend environment.
    frames = samples.reshape(len(samples), -1) if samples.ndim > 1 else samples.reshape(-1, 1)
    pcm = np.rint(frames * 32767).astype('<i2')
    with wave.open(str(output), 'wb') as audio:
        audio.setnchannels(pcm.shape[1])
        audio.setsampwidth(2)
        audio.setframerate(int(rate))
        audio.writeframes(pcm.tobytes())


def load_engine(request):
    speak = _load_engine(request)
    return lambda text, output: speak(speakable(text), output)


def _load_engine(request):
    repo = request.get('repo_dir')
    if repo:
        sys.path.insert(0, repo)
        sys.path.insert(0, str(Path(repo) / 'third_party' / 'Matcha-TTS'))
    import torch
    model_id = request['model']
    reference = request['reference_audio']
    style = request.get('style', '').strip()
    speed = request.get('speed', 1)
    model_dir = request['model_dir']
    if model_id == 'qwen3-tts-base':
        from qwen_tts import Qwen3TTSModel
        device = os.environ.get('CLEANCUT_TTS_DEVICE', 'cuda:0' if torch.cuda.is_available() else 'cpu')
        model = Qwen3TTSModel.from_pretrained(model_dir, device_map=device,
                    dtype=torch.float32 if device == 'cpu' else torch.float16,
                    attn_implementation='sdpa', local_files_only=True)
        prompt = model.create_voice_clone_prompt(ref_audio=reference, ref_text=request['reference_text'])
        def speak(text, output):
            waves, rate = model.generate_voice_clone(text=text,
                    language={'zh': 'Chinese', 'en': 'English', 'auto': 'Auto'}[request['language']],
                    voice_clone_prompt=prompt, max_new_tokens=4096)
            write_pcm16(output, waves[0], rate)
    elif model_id == 'index-tts-2.5':
        from indextts.infer_v2_5 import IndexTTS2
        model = IndexTTS2(cfg_path=str(Path(model_dir) / 'config.yaml'), model_dir=model_dir,
                          use_bf16=torch.cuda.is_available(), use_qwen_emo=bool(style))
        def speak(text, output):
            lang = detect_language(text) if request['language'] == 'auto' else request['language']
            kwargs = dict(spk_audio_prompt=reference, text=text, lang=lang.upper(),
                          output_path=output, duration_factor=1 / speed, use_random=False)
            if style:
                kwargs.update(use_emo_text=True, emo_text=style, emo_alpha=request['emotion_strength'])
            model.infer(**kwargs)
    elif model_id == 'cosyvoice-3':
        from cosyvoice.cli.cosyvoice import AutoModel
        model = AutoModel(model_dir=model_dir)
        def speak(text, output):
            if style:
                stream = model.inference_instruct2(text, 'You are a helpful assistant. ' + style + '<|endofprompt|>',
                                                   reference, stream=False, speed=speed)
            else:
                stream = model.inference_zero_shot(text, 'You are a helpful assistant.<|endofprompt|>' + request['reference_text'],
                                                   reference, stream=False, speed=speed)
            chunks = [item['tts_speech'].detach().cpu() for item in stream]
            if not chunks:
                raise ValueError('模型未生成声音')
            write_pcm16(output, torch.cat(chunks, dim=1).squeeze(0).numpy(), model.sample_rate)
    else:
        raise ValueError('Unknown model')
    return speak


def report_progress(output, **values):
    path=Path(output).parent/'progress.json'
    staged=path.with_suffix('.tmp')
    staged.write_text(json.dumps({**values,'updated_at':time.time()}))
    os.replace(staged,path)


def generate(request, output):
    load_engine(request)(request['text'], output)


def generate_script(request, output):
    import wave
    import tempfile
    parts = request.get('parts') or [{'text': request['text']}]
    report_progress(output,phase='loading_model',completed=0)
    log_event('model_loading', model=request.get('model'), segment_count=sum(bool(part.get('text')) for part in parts))
    speak = load_engine(request)
    log_event('model_ready', model=request.get('model'))
    generation_start=time.monotonic()
    completed_chars=0
    total_chars=sum(len(part.get('text','')) for part in parts)
    total = sum(bool(part.get('text')) for part in parts)
    completed = 0
    progress = Path(output).parent / 'progress.json'
    def report(phase='synthesizing',current_text=None):
        report_progress(output,phase=phase,completed=completed,total=total,completed_chars=completed_chars,total_chars=total_chars,generation_elapsed=time.monotonic()-generation_start,current_text=current_text)
    retained = request.get('segments_directory')
    manifest = []
    with (nullcontext(retained) if retained else tempfile.TemporaryDirectory(prefix='segments-', dir=Path(output).parent)) as folder:
        Path(folder).mkdir(parents=True, exist_ok=True)
        # Generate the first spoken segment to establish the engine's real audio format.
        rate = channels = width = None
        count = 0
        pending_pause = 0
        with wave.open(str(output), 'wb') as destination:
            for index, part in enumerate(parts):
                if 'pause_ms' in part:
                    pending_pause += part['pause_ms']
                    continue
                segment = Path(folder) / f'{index}.wav'
                report(current_text=part['text'][:120])
                segment_started = time.monotonic()
                log_event('segment_started', index=index, completed=completed, total=total,
                          characters=len(part['text']))
                if not retained or not segment.is_file():
                    temporary = segment.with_suffix('.pending.wav')
                    speak(part['text'], str(temporary))
                    inspect_pcm16(temporary)
                    temporary.replace(segment)
                quality = inspect_pcm16(segment)
                with wave.open(str(segment), 'rb') as audio:
                    if rate is None:
                        rate, channels, width = audio.getframerate(), audio.getnchannels(), audio.getsampwidth()
                        destination.setparams((channels, width, rate, 0, 'NONE', 'not compressed'))
                    if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (rate, channels, width) or width != 2:
                        raise ValueError('模型各分段输出格式不一致或不是 PCM16')
                    silence = round(pending_pause * rate / 1000)
                    while silence:
                        block = min(silence, 65536)
                        destination.writeframesraw(bytes(block * channels * width))
                        silence -= block
                        count += block
                    pending_pause = 0
                    start_frame = count
                    if audio.getnframes() <= 0:
                        raise ValueError('模型生成的片段为空')
                    while data := audio.readframes(65536):
                        destination.writeframesraw(data)
                        count += len(data) // (channels * width)
                        if count * channels * width > (300 if request.get('long_form') else 60) * 1024 * 1024:
                            raise ValueError('生成音频超过大小上限')
                        if count > rate * (3600 if request.get('long_form') else 300):
                            raise ValueError('生成音频超过时长限制')
                    manifest.append(dict(index=index, text=part['text'], startFrame=start_frame, endFrame=count,
                                         sampleRate=rate, startMs=round(start_frame * 1000 / rate),
                                         endMs=round(count * 1000 / rate), durationMs=round((count-start_frame)*1000/rate),
                                         audioQuality=quality))
                log_event('segment_completed', index=index, duration_ms=quality['durationMs'],
                          inference_seconds=round(time.monotonic() - segment_started, 3),
                          sample_rate=quality['sampleRate'], channels=quality['channels'],
                          peak=quality['peak'], rms=quality['rms'],
                          clipping_ratio=quality['clippingRatio'], warnings=quality['warnings'])
                if not retained:
                    segment.unlink()
                completed += 1
                completed_chars+=len(part['text'])
                report('finalizing' if completed==total else 'synthesizing')
            silence = round(pending_pause * rate / 1000) if rate else 0
            if rate and count + silence > rate * (3600 if request.get('long_form') else 300):
                raise ValueError('生成音频超过时长限制')
            while silence:
                block = min(silence, 65536)
                destination.writeframesraw(bytes(block * channels * width))
                silence -= block
        if retained:
            (Path(output).parent / 'segments.json').write_text(json.dumps(manifest, ensure_ascii=False))
    log_event('script_completed', completed=completed, total=total, output_bytes=Path(output).stat().st_size)




def generate_utterances(request, output):
    import wave
    report_progress(output,phase='loading_model',completed=0)
    speak = load_engine(request)
    directory = Path(request['parts_directory'])
    directory.mkdir(parents=True, exist_ok=True)
    utterances = request['utterances']
    for completed, part in enumerate(utterances, 1):
        destination = directory / f"{part['index']}.wav"
        report_progress(output,phase='synthesizing',completed=completed-1,total=len(utterances),current_text=part['text'][:120])
        temporary = destination.with_suffix('.pending.wav')
        speak(part['text'], str(temporary))
        with wave.open(str(temporary), 'rb') as audio:
            if audio.getsampwidth() != 2 or not 0 < audio.getnframes() <= audio.getframerate() * 300:
                raise ValueError('角色单句音频需为 PCM16 且不超过五分钟')
        temporary.replace(destination)
        progress = Path(output).parent / 'progress.json'
        temp = progress.with_suffix('.tmp')
        temp.write_text(json.dumps(dict(completed=completed, total=len(utterances),phase='synthesizing',updated_at=time.time())))
        os.replace(temp, progress)
    Path(output).write_text('utterances-completed')


if __name__ == '__main__':
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    request = json.loads(Path(sys.argv[1]).read_text())
    start_lifetime_guard(request)
    try:
        (generate_utterances if request.get('utterances') else generate_script)(request, sys.argv[2])
    except BaseException:
        logger.exception('tts_runner_failed model=%s', request.get('model'))
        raise
