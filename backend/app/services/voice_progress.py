import time

def enrich(result,job,data=None):
    data=data or {}
    active=job.status in ('QUEUED','GENERATING')
    origin=job.started_at_ns or job.created_at_ns
    end=time.time_ns() if active else job.finished_at_ns
    result.elapsed_seconds=max(0,(end-origin)/1e9) if end and origin else None
    result.phase={'QUEUED':'queued','COMPLETED':'completed','FAILED':'failed','CANCELLED':'cancelled'}.get(job.status,data.get('phase','preparing'))
    result.current_segment=min(result.total_segments,result.completed_segments+1) if active else result.completed_segments
    result.current_text=data.get('current_text')
    updated=data.get('updated_at')
    if isinstance(updated,(int,float)):result.last_update_seconds=max(0,time.time()-updated)
    done=data.get('completed_chars',0);total=data.get('total_chars',0);elapsed=data.get('generation_elapsed',0)
    if active and done>0 and total>done and elapsed>0:
        estimate=elapsed*(total-done)/done-(result.last_update_seconds or 0)
        if estimate>0:result.eta_seconds=estimate
    elif active and result.completed_segments>=2 and result.completed_segments<result.total_segments and job.started_at_ns:
        result.eta_seconds=result.elapsed_seconds/result.completed_segments*(result.total_segments-result.completed_segments)
    return result
