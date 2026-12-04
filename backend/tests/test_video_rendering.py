import json
import subprocess
import pytest
from app.services.video_rendering import write_video
from app.services.rendering import RenderInputError


def test_video_cuts_match_audio_duration(tmp_path):
    source, audio, output = (tmp_path / name for name in ['source.mp4','master.wav','result.mp4'])
    subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=s=64x64:r=25:d=3','-f','lavfi','-i','sine=duration=3','-c:v','mpeg4','-c:a','aac','-shortest',str(source)],check=True)
    subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=duration=2','-c:a','pcm_s16le',str(audio)],check=True)
    timeline=[dict(kind='original',sample_rate=1000,source_start_frame=0,source_end_frame=1000),dict(kind='original',sample_rate=1000,source_start_frame=2000,source_end_frame=3000)]
    write_video(source,audio,output,timeline)
    info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(output)]))
    streams={s['codec_type']:s for s in info['streams']}
    assert set(streams)=={'video','audio'}
    assert abs(float(streams['video']['duration'])-2)<.08
    assert abs(float(streams['audio']['duration'])-2)<.08


def test_replacement_video_rejected_without_output(tmp_path):
    output=tmp_path/'out.mp4'
    with pytest.raises(RenderInputError,match='替换'):
        write_video(tmp_path/'source',tmp_path/'audio',output,[dict(kind='replacement')])
    assert not output.exists()


def test_video_export_endpoint_uses_saved_timeline(isolated_backend, tmp_path):
    from fastapi.testclient import TestClient
    from app.main import app
    from app.services import storage
    source=tmp_path/'input.mp4'
    subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','testsrc2=s=64x64:r=25:d=1','-f','lavfi','-i','sine=duration=1','-c:v','mpeg4','-c:a','aac','-shortest',str(source)],check=True)
    with TestClient(app) as client:
        sid=client.post('/api/sessions',json={'title':'video','captureMode':'batch'}).json()['id']
        uploaded=client.post(f'/api/sessions/{sid}/import',files={'file':('input.mp4',source.read_bytes(),'video/mp4')})
        assert uploaded.json()['liveAnalysisStatus']=='FINALIZED'
        assert client.post(f'/api/sessions/{sid}/decisions',json={'startMs':200,'endMs':400}).status_code==201
        rendered=client.post(f'/api/sessions/{sid}/render')
        assert rendered.status_code==201
        version=rendered.json()['version']['id']
        response=client.get(f'/api/sessions/{sid}/render/{version}/video')
        assert response.status_code==200,response.text
        assert response.headers['content-type']=='video/mp4'
        assert b'ftyp' in response.content[:32]
        assert not list(storage.session_dir(sid).glob('video-*.mp4'))
        assert client.get(f'/api/sessions/{sid}/render/missing/video').status_code==404
