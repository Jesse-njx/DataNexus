"""Operator console, pipeline work summary, readiness report, combined graph and OCR inspection (all read-only)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..db import get_db
from ..security.auth import Ctx, current
from ..services import insights
from .documents import get_doc
from .pipelines import get_run
from .products import get_product

router = APIRouter(prefix="/api/v1", tags=["insights"])


@router.get("/dashboard")
def dashboard(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return insights.dashboard(db, ctx.workspace_id)


@router.get("/pipelines/{pid}/summary")
def pipeline_summary(pid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return insights.work_summary(db, ctx.workspace_id, get_run(db, ctx, pid))


@router.get("/products/{pid}/report")
def product_report(pid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return insights.product_report(db, get_product(db, ctx, pid))


@router.get("/products/{pid}/report.html")
def product_report_html(pid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    p = get_product(db, ctx, pid)
    body = insights.render_report_html(insights.product_report(db, p))
    safe_sku = "".join(ch for ch in p.sku if ch.isalnum() or ch in "-_") or "product"
    return Response(body, media_type="text/html; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="readiness-report-{safe_sku}-v{p.version}.html"',
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Content-Type-Options": "nosniff"})


@router.get("/graph/full")
def graph_full(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return insights.full_graph(db, ctx.workspace_id)


@router.get("/documents/{doc_id}/ocr")
def document_ocr(doc_id: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return insights.document_ocr(db, get_doc(db, ctx, doc_id))
