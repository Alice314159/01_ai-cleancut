"""Frame-accurate video cuts paired with the immutable rendered audio timeline."""
import os
import subprocess
import tempfile
import uuid
from pathlib import Path
from app import config
from app.services import media_jobs
from app.services.rendering import RenderInputError


def write_video(source: Path, audio: Path, destination: Path, timeline: list[dict]):
    if not timeline:
        raise RenderInputError('缺少成片时间轴，请重新渲染音频')
    if any(piece['kind'] != 'original' for piece in timeline):
        raise RenderInputError('包含替换配音的视频暂不支持同步画面，请使用仅删除区间的剪辑')
    probe = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', str(source)], capture_output=True, timeout=30)
    if probe.returncode or not probe.stdout.strip():
        raise RenderInputError('原始素材没有可解码的视频画面')
    destination.parent.mkdir(parents=True, exist_ok=True)
    # Export a private temporary file; publish only a complete successful result.
    staged = destination.with_name(f'.{uuid.uuid4().hex}.mp4')
    try:
        with tempfile.TemporaryDirectory(prefix='cleancut-video-') as temp:
            filters = []
            for i, piece in enumerate(timeline):
                rate = piece['sample_rate']
                start, end = piece['source_start_frame'] / rate, piece['source_end_frame'] / rate
                filters.append(f'[0:v:0]trim=start={start:.9f}:end={end:.9f},setpts=PTS-STARTPTS[v{i}]')
            filters.append(''.join(f'[v{i}]' for i in range(len(timeline))) + f'concat=n={len(timeline)}:v=1:a=0[outv]')
            graph = Path(temp) / 'filters.txt'
            graph.write_text(';\n'.join(filters), encoding='utf-8')
            output_seconds = sum((p['source_end_frame'] - p['source_start_frame']) / p['sample_rate'] for p in timeline)
            result = media_jobs.run_ffmpeg(['ffmpeg', '-v', 'error', '-nostdin', '-i', str(source), '-i', str(audio), '-filter_complex', ';'.join(filters), '-map', '[outv]', '-map', '1:a:0', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', str(staged)], timeout=config.MEDIA_PROCESS_TIMEOUT, duration_seconds=output_seconds)
            if result.returncode:
                raise RenderInputError('视频渲染失败：' + result.stderr.decode(errors='replace')[-500:])
        os.replace(staged, destination)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RenderInputError('视频渲染失败或超时，原始文件未修改') from error
    finally:
        staged.unlink(missing_ok=True)
