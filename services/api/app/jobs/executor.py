"""Bounded in-process job executor (demo-grade; Redis/RQ is optional and not required).

State machine: queued -> running -> succeeded | failed | cancelled. Events have a monotonically increasing
seq and progress; exactly one terminal event per job. Running jobs are lost on restart (marked failed at boot).
"""
from __future__ import annotations

import logging
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Callable

from sqlalchemy import func, select, update

from ..config import get_settings
from ..db import SessionLocal
from ..models import Job, JobEvent

log = logging.getLogger("datanexus.jobs")
TERMINAL = {"succeeded", "failed", "cancelled"}
_executor: ThreadPoolExecutor | None = None
_lock = threading.Lock()
_seq_lock = threading.Lock()
_sync_mode = False  # tests can run jobs inline


class Cancelled(Exception):
    pass


def executor() -> ThreadPoolExecutor:
    global _executor
    with _lock:
        if _executor is None:
            _executor = ThreadPoolExecutor(max_workers=get_settings().job_workers, thread_name_prefix="dn-job")
        return _executor


def set_sync(v: bool) -> None:
    global _sync_mode
    _sync_mode = v


def emit(job_id: uuid.UUID, stage: str, status: str, progress: float, message: str, data: dict | None = None) -> JobEvent:
    with _seq_lock:
        db = SessionLocal()
        try:
            last = db.execute(select(func.max(JobEvent.seq), func.max(JobEvent.progress)).where(JobEvent.job_id == job_id)).one()
            seq = (last[0] or 0) + 1
            prog = max(float(progress), float(last[1] or 0.0))  # progress never goes backwards
            ev = JobEvent(job_id=job_id, seq=seq, stage=stage, status=status, progress=min(prog, 1.0), message=message[:2000], data_json=data or {})
            db.add(ev)
            db.execute(update(Job).where(Job.id == job_id).values(progress=ev.progress))
            db.commit()
            return ev
        finally:
            db.close()


def check_cancel(job_id: uuid.UUID) -> None:
    db = SessionLocal()
    try:
        if db.scalar(select(Job.cancel_requested).where(Job.id == job_id)):
            raise Cancelled()
    finally:
        db.close()


def _set_status(job_id, status, error=None, result=None):
    db = SessionLocal()
    try:
        job = db.get(Job, job_id)
        if job is None:
            return
        now = datetime.now(timezone.utc)
        job.status = status
        if status == "running":
            job.started_at = now
        if status in TERMINAL:
            job.finished_at = now
        if error:
            job.error = error[:2000]
        if result is not None:
            job.result_json = result
        db.commit()
    finally:
        db.close()


def submit(job_id: uuid.UUID, fn: Callable[[uuid.UUID], dict]) -> None:
    def run():
        _set_status(job_id, "running")
        emit(job_id, "job", "running", 0.0, "Job started")
        try:
            result = fn(job_id) or {}
        except Cancelled:
            _set_status(job_id, "cancelled")
            emit(job_id, "job", "cancelled", 1.0, "Job cancelled by user")
            return
        except Exception as e:  # noqa: BLE001
            log.exception("job failed", extra={"job_id": str(job_id)})
            _set_status(job_id, "failed", error=f"{type(e).__name__}: {e}"[:500])
            emit(job_id, "job", "failed", 1.0, "Job failed", {"error": f"{type(e).__name__}"})
            return
        _set_status(job_id, "succeeded", result=result)
        emit(job_id, "job", "succeeded", 1.0, "Job finished", result)

    if _sync_mode:
        run()
    else:
        executor().submit(run)


def recover_interrupted() -> int:
    """Jobs that were running when the process died cannot resume with the in-process executor."""
    db = SessionLocal()
    try:
        jobs = db.scalars(select(Job).where(Job.status.in_(["queued", "running"]))).all()
        for j in jobs:
            j.status = "failed"
            j.error = "Interrupted by API restart (in-process executor does not persist running tasks)."
            j.finished_at = datetime.now(timezone.utc)
        db.commit()
        for j in jobs:
            emit(j.id, "job", "failed", 1.0, "Interrupted by API restart")
        return len(jobs)
    finally:
        db.close()
