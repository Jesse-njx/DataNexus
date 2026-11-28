from __future__ import annotations

import time
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Header, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal, get_db
from ..errors import ApiError
from ..jobs import executor as jobs
from ..models import Document, DocumentChunk, Job, Manufacturer, WebSource
from ..security import ssrf
from ..security.auth import Ctx, current
from ..services.common import audit, idempotent_job, job_accepted, parse_uuid, remember_key
from ..services.documents import ingest_bytes, ingest_stream, serialize
from ..services.storage import store

router = APIRouter(prefix="/api/v1", tags=["documents"])


def get_doc(db: Session, ctx: Ctx, doc_id: str) -> Document:
    d = db.scalar(select(Document).where(Document.id == parse_uuid(doc_id, "document"), Document.workspace_id == ctx.workspace_id))
    if d is None:
        raise ApiError(404, "not_found", "Document not found.")
    return d


@router.post("/documents", status_code=201)
def upload(request: Request, files: list[UploadFile] = File(...), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("upload")
    st = get_settings()
    if len(files) > st.max_files_per_request:
        raise ApiError(413, "too_many_files", f"At most {st.max_files_per_request} files per request.")
    out = []
    for f in files:
        doc, created = ingest_stream(db, ctx.workspace_id, ctx.user_id, f.file, f.filename or "upload")
        audit(db, request, ctx, "document.upload", "document", doc.id, details={"kind": doc.kind, "size": doc.size, "duplicate": not created})
        out.append({**serialize(doc), "duplicate": not created})
    db.commit()
    return {"items": out}


@router.get("/documents")
def list_documents(ctx: Ctx = Depends(current), db: Session = Depends(get_db), limit: int = 100):
    limit = max(1, min(limit, 100))
    docs = db.scalars(select(Document).where(Document.workspace_id == ctx.workspace_id, Document.deleted_at.is_(None))
                      .order_by(Document.created_at, Document.filename).limit(limit)).all()
    return {"items": [serialize(d) for d in docs], "next_cursor": None}


@router.get("/documents/{doc_id}")
def get_document(doc_id: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return serialize(get_doc(db, ctx, doc_id))


@router.delete("/documents/{doc_id}", status_code=204)
def delete_document(doc_id: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Logical delete. The stored object and chunks are retained while evidence references them (retention policy)."""
    ctx.require("delete_document")
    d = get_doc(db, ctx, doc_id)
    d.deleted_at = datetime.now(timezone.utc)
    audit(db, request, ctx, "document.delete", "document", d.id)
    db.commit()
    from fastapi import Response

    return Response(status_code=204)


@router.get("/documents/{doc_id}/chunks")
def chunks(doc_id: str, cursor: int = 0, limit: int = 100, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    d = get_doc(db, ctx, doc_id)
    limit = max(1, min(limit, 500))
    rows = db.scalars(select(DocumentChunk).where(DocumentChunk.document_id == d.id, DocumentChunk.seq >= cursor)
                      .order_by(DocumentChunk.seq).limit(limit + 1)).all()
    nxt = rows[limit].seq if len(rows) > limit else None
    return {"items": [{"id": str(c.id), "seq": c.seq, "page": c.page, "row": c.row, "column": c.column, "selector": c.selector, "text": c.text,
                       "bbox": c.bbox, "parser_version": c.parser_version} for c in rows[:limit]], "next_cursor": nxt}


@router.get("/documents/{doc_id}/preview")
def preview(doc_id: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Safe preview as JSON (never raw HTML). PDFs/images are rendered client-side from /file."""
    d = get_doc(db, ctx, doc_id)
    rows = db.scalars(select(DocumentChunk).where(DocumentChunk.document_id == d.id).order_by(DocumentChunk.seq).limit(5000)).all()
    base = serialize(d)
    items = [{"id": str(c.id), "seq": c.seq, "page": c.page, "row": c.row, "column": c.column, "selector": c.selector, "text": c.text, "bbox": c.bbox} for c in rows]
    if d.kind in ("csv", "xlsx"):
        header = [c for c in items if c["row"] == 0]
        cols = [c["column"] for c in header]
        table: dict[int, dict] = {}
        for c in items:
            if c["row"] and c["row"] > 0:
                table.setdefault(c["row"], {"row": c["row"], "cells": {}})["cells"][c["column"]] = {"text": c["text"], "chunk_id": c["id"]}
        return {**base, "type": "table", "columns": cols, "rows": [table[k] for k in sorted(table)]}
    if d.kind == "pdf":
        return {**base, "type": "pdf", "file_url": f"/api/v1/documents/{d.id}/file", "chunks": items}
    if d.kind == "image":
        ocr_lines = sum(1 for c in items if c["column"] == "ocr")
        return {**base, "type": "image", "file_url": f"/api/v1/documents/{d.id}/file", "chunks": items, "ocr": "done" if ocr_lines else "not run"}
    return {**base, "type": "text", "chunks": items}


@router.get("/documents/{doc_id}/file")
def file(doc_id: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    d = get_doc(db, ctx, doc_id)
    inline = d.kind in ("pdf", "image")
    headers = {"Content-Security-Policy": "sandbox; default-src 'none'", "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=300"}
    # read into memory (uploads are capped) so a concurrent delete/reset yields a clean 404, never a truncated 500
    try:
        body = store().get_bytes(d.object_key)
    except FileNotFoundError:
        raise ApiError(404, "not_found", "Document file is no longer stored.")
    from urllib.parse import quote
    headers["Content-Disposition"] = f"{'inline' if inline else 'attachment'}; filename*=UTF-8''{quote(d.filename)}"
    return Response(body, media_type=d.mime if inline else "application/octet-stream", headers=headers)


# ------------------------------------------------------------------ web import
class WebSourceIn(BaseModel):
    url: str = Field(min_length=8, max_length=2048)
    manufacturer_id: str | None = None


_last_fetch: dict[tuple, float] = {}


def _ws_serialize(w: WebSource) -> dict:
    return {"id": str(w.id), "url": w.url, "final_url": w.final_url, "status": w.status, "http_status": w.http_status, "error": w.error,
            "fetched_at": w.fetched_at.isoformat() if w.fetched_at else None, "document_id": str(w.document_id) if w.document_id else None,
            "job_id": str(w.job_id) if w.job_id else None, "created_at": w.created_at.isoformat()}


def _run_fetch(job_id):
    db = SessionLocal()
    try:
        w = db.scalar(select(WebSource).where(WebSource.job_id == job_id))
        st = get_settings()
        jobs.emit(job_id, "fetch", "running", 0.1, f"Validating {w.url}")
        kw = dict(max_bytes=st.web_fetch_max_bytes, timeout=st.web_fetch_timeout_seconds, max_redirects=st.web_fetch_max_redirects)
        try:
            if not ssrf.robots_allows(w.url, timeout=st.web_fetch_timeout_seconds, max_redirects=st.web_fetch_max_redirects):
                raise ssrf.FetchBlocked("robots.txt disallows fetching this URL.")
            res = ssrf.fetch(w.url, **kw)
        except ssrf.FetchBlocked as e:
            w.status, w.error = "blocked", str(e)
            db.commit()
            jobs.emit(job_id, "fetch", "error", 0.9, f"Blocked: {e}")
            return {"status": "blocked", "error": str(e)}
        except ssrf.FetchFailed as e:
            w.status, w.error, w.http_status = "failed", str(e), e.http_status
            db.commit()
            jobs.emit(job_id, "fetch", "error", 0.9, f"Failed: {e}")
            return {"status": "failed", "error": str(e)}
        now = datetime.now(timezone.utc)
        host = res.final_url.split("/")[2]
        doc, _ = ingest_bytes(db, w.workspace_id, w.created_by, res.body, f"{host}.html", source_url=res.final_url, http_status=res.status, fetched_at=now)
        w.status, w.http_status, w.final_url, w.fetched_at, w.document_id = "fetched", res.status, res.final_url, now, doc.id
        db.commit()
        jobs.emit(job_id, "fetch", "succeeded", 0.95, f"Stored snapshot ({len(res.body)} bytes, HTTP {res.status})", {"document_id": str(doc.id)})
        return {"status": "fetched", "document_id": str(doc.id)}
    finally:
        db.close()


@router.post("/sources/web", status_code=202)
def web_import(body: WebSourceIn, request: Request, idempotency_key: str | None = Header(None), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("web_import")
    st = get_settings()
    if not st.web_import_enabled:
        raise ApiError(503, "web_import_disabled", "Web import is disabled on this deployment.")
    try:
        _, host, _, _ = ssrf.validate_url(body.url)  # fail fast on obviously bad URLs (re-checked in the job)
    except ssrf.FetchBlocked as e:
        audit(db, request, ctx, "source.web", "web_source", None, "blocked", {"reason": str(e)})
        db.commit()
        raise ApiError(422, "url_blocked", str(e))
    if body.manufacturer_id:
        if not db.scalar(select(Manufacturer).where(Manufacturer.id == parse_uuid(body.manufacturer_id), Manufacturer.workspace_id == ctx.workspace_id)):
            raise ApiError(404, "not_found", "Manufacturer not found.")
    payload = body.model_dump()
    prior = idempotent_job(db, ctx, "sources.web", idempotency_key, payload)
    if prior:
        return job_accepted(prior)
    k = (str(ctx.workspace_id), host)
    if time.monotonic() - _last_fetch.get(k, -1e9) < st.web_fetch_min_interval_seconds:
        raise ApiError(429, "rate_limited", "Please wait before fetching from the same domain again.", headers={"Retry-After": str(int(st.web_fetch_min_interval_seconds))})
    _last_fetch[k] = time.monotonic()
    job = Job(workspace_id=ctx.workspace_id, kind="web_fetch", created_by=ctx.user_id, params_json=payload)
    db.add(job)
    db.flush()
    w = WebSource(workspace_id=ctx.workspace_id, url=body.url, status="queued", job_id=job.id, created_by=ctx.user_id)
    db.add(w)
    remember_key(db, ctx, "sources.web", idempotency_key, payload, job.id)
    audit(db, request, ctx, "source.web", "web_source", w.id)
    db.commit()
    jobs.submit(job.id, _run_fetch)
    return job_accepted(job)


@router.get("/sources/web")
def list_web(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    rows = db.scalars(select(WebSource).where(WebSource.workspace_id == ctx.workspace_id).order_by(WebSource.created_at.desc()).limit(50)).all()
    return {"items": [_ws_serialize(w) for w in rows], "next_cursor": None}
