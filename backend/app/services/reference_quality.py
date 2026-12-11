"""Short-reference acoustic checks and a 0–100 score.

The score only measures signal properties (background noise, speech-to-pause
contrast, steady tones in pauses, speech length, level, clipping). It cannot
identify speakers or confirm the reference text.
"""
import wave
import numpy as np

PASS_SCORE = 70
GOOD_SCORE = 85


def _ramp(value, worst, best):
    """1.0 at ``best`` or beyond, 0.0 at ``worst`` or beyond, linear between."""
    if best == worst:
        return 1.0
    return float(min(1.0, max(0.0, (value - worst) / (best - worst))))


def _pause_tonality(samples, rate, width, frame_db):
    """Median peak-to-median spectral ratio (dB) in the quietest frames.

    Steady music or hum in pauses shows as narrow peaks; room noise is flat.
    """
    quiet = np.where(frame_db <= np.percentile(frame_db, 15))[0]
    size = 1024
    window = np.hanning(size)
    freqs = np.fft.rfftfreq(size, 1 / rate)
    band = (freqs > 80) & (freqs < 4000)
    ratios = []
    for index in quiet:
        chunk = samples[index * width:index * width + size]
        if len(chunk) < size:
            continue
        power = np.abs(np.fft.rfft(chunk * window))[band] ** 2 + 1e-12
        ratios.append(10 * np.log10(power.max() / np.median(power)))
    return float(np.median(ratios)) if ratios else 0.0


def score_reference(*, noise_floor_db, contrast_db, pause_tonality_db, active_seconds, rms_dbfs, clipping_ratio):
    """Return (score, items). Each item: key, label, score, max, hint (None when fine)."""
    tonal_penalty = 0.0 if noise_floor_db <= -55 else 1 - _ramp(pause_tonality_db, 40, 30)
    if active_seconds >= 3:
        duration = 5 + 10 * _ramp(active_seconds, 3, 6)
    else:
        duration = 5 * _ramp(active_seconds, 0.5, 3)
    if rms_dbfs < -30:
        level = _ramp(rms_dbfs, -45, -30)
    else:
        level = _ramp(rms_dbfs, -6, -14)
    parts = [
        ('noise', '背景安静', 30, _ramp(noise_floor_db, -35, -60),
         f'停顿处底噪约 {noise_floor_db:.0f} dB，请在安静房间录音，关掉风扇、空调和背景音乐。'),
        ('contrast', '人声清晰', 20, _ramp(contrast_db, 15, 40),
         f'人声比背景只高约 {contrast_db:.0f} dB，请靠近麦克风（约 20 厘米），并减少环境声。'),
        ('music', '无背景音乐', 15, 1 - tonal_penalty,
         '停顿处有持续音调，疑似背景音乐或电器嗡声；请换无伴奏录音，或先做人声分离。'),
        ('duration', '有效时长', 15, duration / 15,
         f'有效讲话约 {active_seconds:.1f} 秒，建议 6～20 秒连续清晰讲话。'),
        ('level', '音量合适', 10, level,
         f'整体音量约 {rms_dbfs:.0f} dBFS，' + ('偏低，请靠近麦克风或提高增益。' if rms_dbfs < -30 else '偏高，请降低录音增益。')),
        ('clipping', '无爆音', 10, _ramp(clipping_ratio, .01, .001),
         f'削波约 {clipping_ratio * 100:.1f}%，请降低录音增益后重录。'),
    ]
    items = []
    for key, label, maximum, fraction, hint in parts:
        points = round(maximum * fraction, 1)
        items.append(dict(key=key, label=label, score=points, max=maximum,
                          hint=hint if fraction < .8 else None))
    return round(sum(item['score'] for item in items)), items


def inspect_reference(path):
    with wave.open(str(path), 'rb') as audio:
        rate, frames = audio.getframerate(), audio.getnframes()
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or not 3 <= frames / rate <= 30:
            raise ValueError('参考录音需为 3～30 秒单声道 PCM16 音频')
        samples = np.frombuffer(audio.readframes(frames), dtype='<i2').astype(np.float32) / 32768
    width = max(1, rate // 50)
    rms = np.array([np.sqrt(np.mean(samples[i:i + width] ** 2)) for i in range(0, frames, width)])
    frame_db = 20 * np.log10(np.maximum(rms, 1e-6))
    active = rms > .01
    activity_seconds = min(frames / rate, float(np.sum(active)) * width / rate)
    overall = float(np.sqrt(np.mean(samples ** 2)))
    rms_dbfs = 20 * np.log10(max(overall, 1e-9))
    clipping = float(np.mean(np.abs(samples) >= .99))
    quiet, loud = np.percentile(rms, [10, 90])
    contrast = 20 * np.log10(max(float(loud), 1e-9) / max(float(quiet), 1e-9))
    noise_floor = float(np.percentile(frame_db, 10))
    tonality = _pause_tonality(samples, rate, width, frame_db)
    messages = []
    if overall < .001 or activity_seconds < .5:
        score, items = 0, []
        level = 'unusable'
        messages.append('有效声音不足，请换一段清晰、正常音量的讲话录音。')
    else:
        score, items = score_reference(noise_floor_db=noise_floor, contrast_db=contrast,
                                       pause_tonality_db=tonality, active_seconds=activity_seconds,
                                       rms_dbfs=rms_dbfs, clipping_ratio=clipping)
        hints = [item['hint'] for item in sorted(items, key=lambda item: item['score'] - item['max'])
                 if item['hint']]
        if score < PASS_SCORE:
            level = 'unusable'
            reason = hints[0] if hints else '请换一段更清晰的录音。'
            messages.append(f'参考声音评分 {score} 分，需达到 {PASS_SCORE} 分才能使用。{reason}')
            messages.extend(hints[1:])
        else:
            messages.extend(hints)
            level = 'pass' if score >= GOOD_SCORE and not hints else 'warning'
    return dict(level=level, score=score, passScore=PASS_SCORE, scoreItems=items,
                durationSeconds=round(frames / rate, 2),
                activeSeconds=round(activity_seconds, 2), activityRatio=round(float(np.mean(active)), 3),
                rmsDbfs=round(rms_dbfs, 1), noiseFloorDb=round(noise_floor, 1),
                clippingRatio=round(clipping, 4), levelContrastDb=round(float(contrast), 1),
                messages=messages,
                limitations='评分只衡量录音条件（底噪、背景音乐、音量、时长、削波），不能确认是否单人讲话或文字准确，请试听并核对参考文字。')
