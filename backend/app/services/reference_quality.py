"""Short-reference acoustic checks. Activity is not speaker or music identification."""
import wave
import numpy as np


def inspect_reference(path):
    with wave.open(str(path), 'rb') as audio:
        rate, frames = audio.getframerate(), audio.getnframes()
        if audio.getnchannels() != 1 or audio.getsampwidth() != 2 or not 3 <= frames / rate <= 30:
            raise ValueError('参考录音需为 3～30 秒单声道 PCM16 音频')
        samples = np.frombuffer(audio.readframes(frames), dtype='<i2').astype(np.float32) / 32768
    width = max(1, rate // 50)
    rms = np.array([np.sqrt(np.mean(samples[i:i + width] ** 2)) for i in range(0, frames, width)])
    active = rms > .01
    activity_seconds = min(frames / rate, float(np.sum(active)) * width / rate)
    overall = float(np.sqrt(np.mean(samples ** 2)))
    clipping = float(np.mean(np.abs(samples) >= .99))
    quiet, loud = np.percentile(rms, [10, 90])
    contrast = 20 * np.log10(max(float(loud), 1e-9) / max(float(quiet), 1e-9))
    messages = []
    level = 'pass'
    if overall < .001 or activity_seconds < .5:
        level = 'unusable'
        messages.append('有效声音不足，请换一段清晰、正常音量的讲话录音。')
    else:
        if activity_seconds < 3:
            messages.append('有效声音较短，建议提供至少约 3 秒清晰讲话。')
        if float(np.mean(active)) < .5:
            messages.append('较多片段音量很低或为静音，建议缩短空白。')
        if overall < .018:
            messages.append('整体音量偏低，建议靠近麦克风重新录制。')
        if clipping > .005:
            messages.append('检测到明显削波，建议降低录音增益后重录。')
        if quiet > .008 and contrast < 10:
            messages.append('音量起伏较小，可能有持续背景声；也可能是连续讲话，请试听确认。')
        if messages:
            level = 'warning'
    return dict(level=level, durationSeconds=round(frames / rate, 2),
                activeSeconds=round(activity_seconds, 2), activityRatio=round(float(np.mean(active)), 3),
                rmsDbfs=round(20 * np.log10(max(overall, 1e-9)), 1),
                clippingRatio=round(clipping, 4), levelContrastDb=round(float(contrast), 1),
                messages=messages,
                limitations='声音活跃度不等于有效讲话；本检查不能确认单人、无音乐或文字准确，请试听并核对参考文字。')
