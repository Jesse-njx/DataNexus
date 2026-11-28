from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections import defaultdict

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, get_db
from ..errors import ApiError
from ..jobs import executor as jobs
from ..models import Document, Job, JobEvent, Manufacturer, PipelineRun
from ..security.auth import Ctx, current
from ..services.common import audit, idempotent_job, job_accepted, parse_uuid, remember_key
from ..services.pipeline import PIPELINE_VERSION, STAGES, cache_key, run_pipeline

router = APIRouter(prefix="/api/v1", tags=["pipelines"])


class PipelineIn(BaseModel):
    document_ids: list[str] = Field(min_length=1, max_length=50)
    manufacturer_id: str
    schema_version: str = Field(default="dn-product-schema@1.0", pattern=r"^dn-product-schema@1\.0$")
    jurisdiction: str = Field(default="CA-demo", pattern=r"^CA-demo$")


def start_pipeline(db: Session, ctx: Ctx, request: Request | None, body: PipelineIn, idem_key: str | None) -> Job:
    ctx.require("run_pipeline")
    payload = body.model_dump()
    payload["document_ids"] = sorted(set(payload["document_ids"]))
    prior = idempotent_job(db, ctx, "pipelines", idem_key, payload)
    if prior:
        return prior
    man = db.scalar(select(Manufacturer).where(Manufacturer.id == parse_uuid(body.manufacturer_id, "manufacturer"), Manufacturer.workspace_id == ctx.workspace_id))
    if man is None:
        raise ApiError(404, "not_found", "Manufacturer not found.")
    ids = [parse_uuid(d, "document") for d in payload["document_ids"]]
    docs = db.scalars(select(Document).where(Document.id.in_(ids), Document.workspace_id == ctx.workspace_id, Document.deleted_at.is_(None))).all()
    if len(docs) != len(ids):
        raise ApiError(404, "not_found", "One or more documents were not found in this workspace.")
    settings = ctx.workspace.settings_json or {}
    use_llm = bool(settings.get("allow_external_model")) and get_settings().ai_live
    job = Job(workspace_id=ctx.workspace_id, kind="pipeline", created_by=ctx.user_id, params_json={**payload, "use_llm": use_llm})
    db.add(job)
    db.flush()
    order = [str(d.id) for d in sorted(docs, key=lambda d: d.filename)]
    run = PipelineRun(workspace_id=ctx.workspace_id, job_id=job.id, manufacturer_id=man.id, document_ids=order, schema_version=body.schema_version,
                      jurisdiction=body.jurisdiction, pipeline_version=PIPELINE_VERSION, cache_key=cache_key([d.sha256 for d in docs], body.schema_version, body.jurisdiction),
                      stats_json={"_params": {"use_llm": use_llm}})
    db.add(run)
    remember_key(db, ctx, "pipelines", idem_key, payload, job.id)
    audit(db, request, ctx, "pipeline.start", "pipeline", run.id, details={"documents": len(docs), "use_llm": use_llm})
    db.commit()
    jobs.submit(job.id, run_pipeline)
    return job


@router.post("/pipelines", status_code=202)
def create_pipeline(body: PipelineIn, request: Request, idempotency_key: str | None = Header(None), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    job = start_pipeline(db, ctx, request, body, idempotency_key)
    run = db.scalar(select(PipelineRun).where(PipelineRun.job_id == job.id))
    return {**job_accepted(job), "pipeline_id": str(run.id)}


def pipeline_payload(db: Session, run: PipelineRun) -> dict:
    job = db.get(Job, run.job_id)
    stats = run.stats_json or {}
    return {
        "id": str(run.id), "job_id": str(run.job_id), "status": run.status, "job_status": job.status if job else None, "error": job.error if job else None,
        "document_ids": run.document_ids, "manufacturer_id": str(run.manufacturer_id), "schema_version": run.schema_version,
        "jurisdiction": run.jurisdiction, "pipeline_version": run.pipeline_version, "cache_key": run.cache_key,
        "stages": [{"stage": s, **{k: v for k, v in (stats.get(s) or {"status": "pending"}).items()}} for s in STAGES],
        "quality": stats.get("quality"), "product_ids": run.product_ids, "created_at": run.created_at.isoformat(),
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }


def get_run(db, ctx, pid) -> PipelineRun:
    u = parse_uuid(pid, "pipeline")
    run = db.scalar(select(PipelineRun).where(PipelineRun.workspace_id == ctx.workspace_id, (PipelineRun.id == u) | (PipelineRun.job_id == u)))
    if run is None:
        raise ApiError(404, "not_found", "Pipeline not found.")
    return run


@router.get("/pipelines")
def list_pipelines(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    runs = db.scalars(select(PipelineRun).where(PipelineRun.workspace_id == ctx.workspace_id).order_by(PipelineRun.created_at.desc()).limit(25)).all()
    return {"items": [pipeline_payload(db, r) for r in runs], "next_cursor": None}


@router.get("/pipelines/{pid}")
def get_pipeline(pid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return pipeline_payload(db, get_run(db, ctx, pid))


@router.post("/pipelines/{pid}/retry", status_code=202)
def retry_pipeline(pid: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Re-run with the same inputs. Parsed chunks are cached, so only failed stages/documents do new work."""
    run = get_run(db, ctx, pid)
    body = PipelineIn(document_ids=run.document_ids, manufacturer_id=str(run.manufacturer_id), schema_version=run.schema_version, jurisdiction=run.jurisdiction)
    job = start_pipeline(db, ctx, request, body, None)
    new = db.scalar(select(PipelineRun).where(PipelineRun.job_id == job.id))
    return {**job_accepted(job), "pipeline_id": str(new.id)}


# ------------------------------------------------------------------ jobs
def get_job(db, ctx, jid) -> Job:
    j = db.scalar(select(Job).where(Job.id == parse_uuid(jid, "job"), Job.workspace_id == ctx.workspace_id))
    if j is None:
        raise ApiError(404, "not_found", "Job not found.")
    return j


def ev_dict(e: JobEvent) -> dict:
    return {"id": str(e.id), "job_id": str(e.job_id), "seq": e.seq, "stage": e.stage, "status": e.status, "progress": e.progress, "message": e.message,
            "data": e.data_json, "ts": e.ts.isoformat()}


@router.get("/jobs/{jid}")
def job_status(jid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    j = get_job(db, ctx, jid)
    return {"id": str(j.id), "kind": j.kind, "status": j.status, "progress": j.progress, "error": j.error, "result": j.result_json,
            "created_at": j.created_at.isoformat(), "started_at": j.started_at.isoformat() if j.started_at else None,
            "finished_at": j.finished_at.isoformat() if j.finished_at else None}


@router.post("/jobs/{jid}/cancel", status_code=202)
def cancel(jid: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    j = get_job(db, ctx, jid)
    if j.created_by != ctx.user_id and ctx.role != "owner":
        raise ApiError(403, "forbidden", "Only the job creator or an owner can cancel it.")
    if j.status in jobs.TERMINAL:
        raise ApiError(409, "job_finished", f"Job already {j.status}.")
    j.cancel_requested = True
    audit(db, request, ctx, "job.cancel", "job", j.id)
    db.commit()
    return {"job_id": str(j.id), "status": "cancel_requested"}


_sse_conns: dict[str, int] = defaultdict(int)
_sse_lock = threading.Lock()
MAX_SSE_PER_USER = 6


def _events_after(job_id: uuid.UUID, after: int) -> tuple[list[dict], str]:
    db = SessionLocal()
    try:
        rows = db.scalars(select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.seq > after).order_by(JobEvent.seq).limit(200)).all()
        status = db.scalar(select(Job.status).where(Job.id == job_id))
        return [ev_dict(e) for e in rows], status
    finally:
        db.close()


@router.get("/jobs/{jid}/events")
async def events(jid: str, request: Request, after: int = 0, format: str = "sse", last_event_id: str | None = Header(None), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    j = get_job(db, ctx, jid)
    start = after
    if last_event_id and last_event_id.isdigit():
        start = max(start, int(last_event_id))  # reconnect: resume after the last delivered seq (no duplicates)
    if format == "json":  # bounded polling fallback
        items, status = _events_after(j.id, start)
        return {"items": items, "status": status, "next_cursor": items[-1]["seq"] if items else start}
    key = str(ctx.user_id)
    with _sse_lock:
        if _sse_conns[key] >= MAX_SSE_PER_USER:
            raise ApiError(429, "too_many_streams", "Too many open event streams.", headers={"Retry-After": "5"})
        _sse_conns[key] += 1
    job_id = j.id

    async def gen():
        last = start
        idle = 0.0
        try:
            yield "retry: 2000\n\n"
            while True:
                if await request.is_disconnected():
                    break
                items, status = await asyncio.to_thread(_events_after, job_id, last)
                for e in items:
                    last = e["seq"]
                    yield f"id: {e['seq']}\nevent: job_event\ndata: {json.dumps(e)}\n\n"
                    idle = 0.0
                terminal = any(e["stage"] == "job" and e["status"] in jobs.TERMINAL for e in items)
                if terminal or (not items and status in jobs.TERMINAL):
                    yield "event: end\ndata: {}\n\n"
                    break
                await asyncio.sleep(0.25)
                idle += 0.25
                if idle >= 15:
                    idle = 0.0
                    yield ": heartbeat\n\n"
        finally:
            with _sse_lock:
                _sse_conns[key] -= 1

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
