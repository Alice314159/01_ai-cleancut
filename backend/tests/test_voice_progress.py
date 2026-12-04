from types import SimpleNamespace
from app.schemas.voice_generation import VoiceJobOut
from app.services.voice_progress import enrich


def fixture(status='GENERATING',done=1):
    job=SimpleNamespace(status=status,created_at_ns=100_000_000_000,started_at_ns=110_000_000_000,finished_at_ns=None)
    output=VoiceJobOut(id='test',session_id='test',model='test',status=status,options={},result_version_id=None,error_message=None,completed_segments=done,total_segments=4)
    return job,output


def test_eta_excludes_loading_and_uses_processed_characters(monkeypatch):
    monkeypatch.setattr('app.services.voice_progress.time.time',lambda:140)
    monkeypatch.setattr('app.services.voice_progress.time.time_ns',lambda:140_000_000_000)
    job,out=fixture()
    result=enrich(out,job,{'phase':'synthesizing','updated_at':135,'generation_elapsed':20,'completed_chars':100,'total_chars':400,'current_text':'当前段'})
    assert result.elapsed_seconds==30
    assert result.eta_seconds==55
    assert result.current_segment==2
    assert result.current_text=='当前段'


def test_first_segment_has_no_fabricated_eta():
    job,out=fixture(done=0)
    result=enrich(out,job,{'phase':'loading_model','completed':0})
    assert result.eta_seconds is None
    assert result.phase=='loading_model'


def test_finished_duration_stays_fixed():
    job,out=fixture(status='COMPLETED',done=4)
    job.finished_at_ns=150_000_000_000
    assert enrich(out,job).elapsed_seconds==40
