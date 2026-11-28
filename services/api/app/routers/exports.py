from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Header, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..errors import ApiError
from ..jobs import executor as jobs
from ..models import Export, Job, Product
from ..security.auth import Ctx, current
from ..services.common import audit, idempotent_job, job_accepted, parse_uuid, remember_key
from ..services.exports import DRAFT_WARNING, product_record
from ..services.exports import run_export
from ..services.fields import display_value
from ..services.storage import store
from ..services.validation import JURISDICTION, SCHEMA_VERSION

router = APIRouter(prefix="/api/v1", tags=["exports"])


class ExportIn(BaseModel):
    product_ids: list[str] = Field(min_length=1, max_length=100)
    format: str = Field(pattern="^(csv|json|zip)$")
    draft: bool = False
    expected_versions: dict[str, int]


def _ser(e: Export) -> dict:
    return {"id": str(e.id), "job_id": str(e.job_id), "format": e.format, "draft": e.draft, "status": e.status, "filename": e.filename, "sha256": e.sha256,
            "size": e.size, "row_count": e.row_count, "product_ids": e.product_ids, "product_versions": e.product_versions,
            "schema_version": e.schema_version, "jurisdiction": e.jurisdiction, "created_at": e.created_at.isoformat(),
            "download_url": f"/api/v1/exports/{e.id}/download" if e.status == "succeeded" else None}


def _products(db, ctx, ids) -> list[Product]:
    uids = [parse_uuid(i, "product") for i in ids]
    rows = db.scalars(select(Product).where(Product.id.in_(uids), Product.workspace_id == ctx.workspace_id)).all()
    if len(rows) != len(set(uids)):
        raise ApiError(404, "not_found", "One or more products were not found in this workspace.")
    return rows


@router.post("/exports/preview")
def preview(body: ExportIn, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """What the export would contain, and the unresolved issues, before any file is generated."""
    rows = sorted(_products(db, ctx, body.product_ids), key=lambda p: p.normalized_sku)
    recs = []
    for p in rows:
        r = product_record(db, p)
        s = r.pop("_states")
        recs.append({"product_id": r["product_id"], "sku": r["sku"], "name": r["name"], "status": r["status"], "version": r["version"],
                     "review_status": r["review_status"], "readiness": r["readiness"],
                     "fields": {fp: {"status": st["status"], "display": display_value(st["value"])} for fp, st in s.items()},
                     "source_ref_count": len(r["source_refs"])})
    not_ready = [r["sku"] for r in recs if r["status"] != "ready"]
    return {"records": recs, "not_ready": not_ready, "requires_draft": bool(not_ready), "warning": DRAFT_WARNING if not_ready else None,
            "schema_version": SCHEMA_VERSION, "jurisdiction": JURISDICTION}


@router.post("/exports", status_code=202)
def create_export(body: ExportIn, request: Request, idempotency_key: str | None = Header(None), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("export")
    payload = body.model_dump()
    prior = idempotent_job(db, ctx, "exports", idempotency_key, payload)
    if prior:
        ex = db.scalar(select(Export).where(Export.job_id == prior.id))
        return {**job_accepted(prior), "export_id": str(ex.id)}
    rows = _products(db, ctx, body.product_ids)
    versions = {}
    for p in rows:
        exp = body.expected_versions.get(str(p.id))
        if exp is None or exp != p.version:
            raise ApiError(409, "version_conflict", f"{p.sku} changed since the preview (expected v{exp}, current v{p.version}). Refresh the preview.")
        versions[str(p.id)] = p.version
    not_ready = [p.sku for p in rows if p.status != "ready"]
    if not_ready and not body.draft:
        raise ApiError(409, "not_ready", "Unreviewed records cannot be exported as ready. Export as draft (with warning) or finish review.",
                       extra={"not_ready": not_ready})
    job = Job(workspace_id=ctx.workspace_id, kind="export", created_by=ctx.user_id, params_json=payload)
    db.add(job)
    db.flush()
    ex = Export(workspace_id=ctx.workspace_id, job_id=job.id, format=body.format, draft=body.draft or bool(not_ready), product_ids=[str(p.id) for p in rows],
                product_versions=versions, schema_version=SCHEMA_VERSION, jurisdiction=JURISDICTION, created_by=ctx.user_id)
    db.add(ex)
    remember_key(db, ctx, "exports", idempotency_key, payload, job.id)
    audit(db, request, ctx, "export.create", "export", ex.id, details={"format": body.format, "draft": ex.draft, "products": len(rows)})
    db.commit()
    jobs.submit(job.id, run_export)
    return {**job_accepted(job), "export_id": str(ex.id)}


@router.get("/exports")
def list_exports(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    rows = db.scalars(select(Export).where(Export.workspace_id == ctx.workspace_id).order_by(Export.created_at.desc()).limit(25)).all()
    return {"items": [_ser(e) for e in rows], "next_cursor": None}


@router.get("/exports/{eid}")
def get_export(eid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    e = db.scalar(select(Export).where(Export.id == parse_uuid(eid, "export"), Export.workspace_id == ctx.workspace_id))
    if e is None:
        raise ApiError(404, "not_found", "Export not found.")
    return _ser(e)


@router.get("/exports/{eid}/download")
def download(eid: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    e = db.scalar(select(Export).where(Export.id == parse_uuid(eid, "export"), Export.workspace_id == ctx.workspace_id))
    if e is None:
        raise ApiError(404, "not_found", "Export not found.")
    if e.status != "succeeded" or not e.object_key:
        raise ApiError(409, "not_ready", "Export is not finished yet.")
    audit(db, request, ctx, "export.download", "export", e.id)
    db.commit()
    mt = {"csv": "text/csv; charset=utf-8", "json": "application/json", "zip": "application/zip"}[e.format]
    return FileResponse(store().path(e.object_key), media_type=mt, filename=e.filename,
                        headers={"X-Content-SHA256": e.sha256 or "", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"})


_ = uuid
