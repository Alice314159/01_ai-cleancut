"""Long media work (rendering the edited audio, exporting the cut video) as cancellable jobs.

Jobs live in this process only, like the other background work here (single local worker).
Code deep inside a job reports progress and checks for cancellation through `report()` and
`run_ffmpeg()`; outside a job both behave like the plain calls they replace.
"""
from __future__ import annotations

import subprocess
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

ACTIVE = ("RUNNING",)
FINISHED_KEEP_SECONDS = 3600


class Cancelled(Exception):
    pass


class Busy(Exception):
    pass


@dataclass
class Job:
    id: str
    session_id: str
    kind: str  # render | video
    expected_seconds: float = 0.0
    status: str = "RUNNING"  # RUNNING | COMPLETED | FAILED | CANCELLED
    progress: float = 0.0
    message: str | None = None
    result: dict = field(default_factory=dict)
    file: Path | None = None
    finished_at: float | None = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    process: subprocess.Popen | None = None


_jobs: dict[str, Job] = {}
_lock = threading.Lock()
_local = threading.local()


def current() -> Job | None:
    return getattr(_local, "job", None)


def report(fraction: float) -> None:
    """Record progress (0..1) for the running job and stop it if it was cancelled."""
    job = current()
    if job is None:
        return
    job.progress = max(job.progress, min(0.99, max(0.0, fraction)))
    if job.cancel_event.is_set():
        raise Cancelled()


def _forget_old() -> None:
    now = time.time()
    for job_id, job in list(_jobs.items()):
        if job.finished_at and now - job.finished_at > FINISHED_KEEP_SECONDS:
            if job.file:
                job.file.unlink(missing_ok=True)
            _jobs.pop(job_id, None)


def start(session_id: str, kind: str, work: Callable[[Job], dict], expected_seconds: float = 0.0,
          describe_error: Callable[[Exception], str | None] = lambda exc: None) -> Job:
    """Run `work(job)` in a background thread; one media job per session at a time."""
    with _lock:
        _forget_old()
        if any(j.session_id == session_id and j.status in ACTIVE for j in _jobs.values()):
            raise Busy("此素材正在生成成片或导出视频，请等待完成或先取消")
        job = Job(id=f"media_{uuid.uuid4().hex}", session_id=session_id, kind=kind, expected_seconds=expected_seconds)
        _jobs[job.id] = job

    def run():
        _local.job = job
        try:
            job.result = work(job) or {}
            job.progress = 1.0
            job.status = "COMPLETED"
        except Cancelled:
            job.status = "CANCELLED"
            job.message = "已取消，原有成片和文件都没有改动"
        except Exception as exc:  # reported to the page; the work cleans up its own files
            job.status = "FAILED"
            job.message = describe_error(exc) or f"处理失败：{str(exc)[:300]}"
        finally:
            job.process = None
            job.finished_at = time.time()
            _local.job = None

    threading.Thread(target=run, name=f"cleancut-{kind}", daemon=True).start()
    return job


def get(job_id: str) -> Job | None:
    return _jobs.get(job_id)


def cancel(job: Job) -> None:
    job.cancel_event.set()
    process = job.process
    if process is not None and process.poll() is None:
        process.kill()


def describe(job: Job) -> dict[str, Any]:
    return {"id": job.id, "kind": job.kind, "status": job.status, "progress": round(job.progress, 3),
            "message": job.message, "versionId": job.result.get("version_id"),
            "fileReady": bool(job.file and job.file.is_file())}


def run_ffmpeg(command: list[str], *, timeout: float, start: float = 0.0, end: float = 1.0,
               duration_seconds: float | None = None) -> subprocess.CompletedProcess:
    """Run ffmpeg; inside a job, turn its progress into job progress and allow cancelling it."""
    job = current()
    if job is None:
        return subprocess.run(command, capture_output=True, timeout=timeout)
    duration = duration_seconds or job.expected_seconds
    command = [command[0], "-progress", "pipe:1", "-nostats", *command[1:]]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    job.process = process
    errors: list[bytes] = []
    reader = threading.Thread(target=lambda: errors.append(process.stderr.read()), daemon=True)
    reader.start()
    deadline = time.monotonic() + timeout
    try:
        for raw in process.stdout:
            line = raw.decode(errors="replace").strip()
            if line.startswith(("out_time_us=", "out_time_ms=")) and duration > 0:
                try:
                    seconds = int(line.split("=", 1)[1]) / 1_000_000
                except ValueError:
                    continue
                report(start + (end - start) * min(1.0, seconds / duration))
            elif job.cancel_event.is_set():
                raise Cancelled()
            if time.monotonic() > deadline:
                raise subprocess.TimeoutExpired(command, timeout)
        process.wait(timeout=max(1.0, deadline - time.monotonic()))
        if job.cancel_event.is_set():
            raise Cancelled()
    except BaseException:
        if process.poll() is None:
            process.kill()
            process.wait()
        raise
    finally:
        reader.join(timeout=5)
        job.process = None
    return subprocess.CompletedProcess(command, process.returncode, b"", b"".join(errors))
