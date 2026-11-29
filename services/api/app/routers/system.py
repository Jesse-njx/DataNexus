from __future__ import annotations

import shutil

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from ..config import REPO_ROOT, get_settings
from ..db import get_db
from ..errors import ApiError
from ..models import AuditLog, Manufacturer, Workspace
from ..providers.ai import monitor_status
from ..security.auth import Ctx, current
from ..services.command import run_command, spoken_summary, workspace_summary
from ..services.common import audit
from ..services.documents import ingest_bytes, serialize
from ..services.seed import DEMO_MANUFACTURER, reset_workspace
from ..services.storage import store
from ..parsers.worker import OCR_ENGINE, OCR_MIN_CONFIDENCE
from ..services.pipeline import ocr_available
from .pipelines import PipelineIn, start_pipeline

router = APIRouter(tags=["system"])
DEMO_DIR = REPO_ROOT / "fixtures" / "demo"
DEMO_FILES = [
    "northbridge-catalogue.html",
    "northbridge-spec-sheet.pdf",
    "northbridge-price-list.csv",
    "northbridge-F-300-inspection-scan.pdf",
    "P-100_pump_illustrative.png",
    "V-200_ball_valve_illustrative.png",
    "social-committee-newsletter.docx",
]


@router.get("/healthz")
def healthz():
    return {"status": "ok"}


@router.get("/readyz")
def readyz(db: Session = Depends(get_db)):
    checks = {}
    try:
        db.execute(text("SELECT 1"))
        checks["database"] = "ok"
    except Exception:
        checks["database"] = "error"
    try:
        store()
        checks["object_storage"] = "ok"
    except Exception:
        checks["object_storage"] = "error"
    checks["demo_fixtures"] = "ok" if all((DEMO_DIR / f).exists() for f in DEMO_FILES) else "missing"
    ok = checks["database"] == "ok" and checks["object_storage"] == "ok"
    if not ok:
        raise ApiError(503, "not_ready", "Dependencies unavailable.", extra={"checks": checks})
    return {"status": "ready", "checks": checks}


@router.get("/api/v1/capabilities")
def capabilities():
    st = get_settings()
    db_kind = "postgresql" if st.database_url.startswith("postgres") else "sqlite"
    return {
        "ai": {"mode": st.ai_mode, "live": st.ai_live, "model": st.ai_model if st.ai_live else None,
               "fallback_provider": {"configured": st.ai_fallback_configured or st.ai_backup_configured,
                                     "model": " then ".join(m for m in (st.ai_fallback_model if st.ai_fallback_configured else None,
                                                                        st.ai_backup_model if st.ai_backup_configured else None) if m) or None,
                                     "used_when": "primary times out, is unreachable, or returns 5xx/429/402; each tried once, in order"},
               "backup_model": {"configured": st.ai_backup_configured, "model": st.ai_backup_model if st.ai_backup_configured else None,
                                "uses_primary_credentials": True},
               "reasoning_effort": st.ai_reasoning_effort or None,
               "endpoint_probe": monitor_status(),
               "used_for": ["hard-case prose extraction (opt-in per workspace)", "command drawer tool calls"],
               "final_fallback": "deterministic extraction + rule-based commands"},
        "ocr": ({"available": True, "engine": OCR_ENGINE, "runs": "locally in the sandboxed parser worker (no external service)",
                 "applies_to": ["images", "PDF pages without a text layer"], "min_confidence": OCR_MIN_CONFIDENCE,
                 "evidence": "page + bounding box per OCR line"} if ocr_available() else
                {"available": False, "reason": "OCR engine (rapidocr-onnxruntime) not installed; images are linked by filename only."}),
        "virus_scan": {"available": False, "reason": "No antivirus scanner configured; uploads are type/size/structure-checked only."},
        "web_import": {"available": st.web_import_enabled, "mode": "single page", "protections": [
            "http/https only", "ports 80/443", "DNS resolution with private/loopback/link-local/metadata blocking", "pinned connection IP",
            "per-redirect revalidation (max 3)", "size/MIME/time limits", "robots.txt", "per-domain rate limit"]},
        "tts": {"available": "browser", "provider": "window.speechSynthesis (client-side, user-initiated)"},
        "stt": {"available": "browser-dependent", "provider": "Web Speech API if present (may send audio to the browser vendor; user consent required)"},
        "tariff_data": {"available": False, "reason": "No official tariff snapshot loaded; demo-schema candidates only.",
                        "reference_url": "https://www.cbsa-asfc.gc.ca/trade-commerce/tariff-tarif/menu-eng.html"},
        "database": db_kind, "queue": "in-process bounded executor (Redis not required)",
        "graph_3d": {"available": True, "renderer": "SVG with perspective projection and a 3D force layout (no WebGL, no extra dependency)",
                     "data": "GET /api/v1/graph/full", "fallback": "2D graph (the review interface)"},
        "document_scanner": {"available": ocr_available(), "input": "camera photo or image file", "path": "normal upload validation -> pipeline OCR stage"},
    }


class SettingsIn(BaseModel):
    language: str = Field(default="en", pattern="^(en|fr)$")
    allow_external_model: bool = False


@router.get("/api/v1/workspace/settings")
def get_ws_settings(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    mans = db.scalars(select(Manufacturer).where(Manufacturer.workspace_id == ctx.workspace_id).order_by(Manufacturer.name)).all()
    return {"settings": ctx.workspace.settings_json, "manufacturers": [{"id": str(m.id), "name": m.name, "synthetic": m.synthetic} for m in mans],
            "schemas": [{"id": "dn-product-schema@1.0", "label": "DataNexus product schema 1.0 (demo)"}]}


@router.put("/api/v1/workspace/settings")
def put_ws_settings(body: SettingsIn, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("settings")
    ws = db.get(Workspace, ctx.workspace_id)
    ws.settings_json = {**(ws.settings_json or {}), **body.model_dump()}
    audit(db, request, ctx, "workspace.settings", "workspace", ws.id, details=body.model_dump())
    db.commit()
    return {"settings": ws.settings_json}


def _load_demo(db: Session, request: Request | None, ctx: Ctx, run: bool = True) -> dict:
    """Ingest the bundled synthetic fixtures through the normal upload validation path, then start a pipeline."""
    ctx.require("upload")
    docs = []
    for name in DEMO_FILES:
        data = (DEMO_DIR / name).read_bytes()
        d, created = ingest_bytes(db, ctx.workspace_id, ctx.user_id, data, name, is_sample=True)
        docs.append({**serialize(d), "duplicate": not created})
        audit(db, request, ctx, "document.upload", "document", d.id, details={"sample": True, "duplicate": not created})
    db.commit()
    out = {"documents": docs}
    if run:
        man = db.scalar(select(Manufacturer).where(Manufacturer.workspace_id == ctx.workspace_id, Manufacturer.name == DEMO_MANUFACTURER))
        if man is None:
            raise ApiError(503, "not_seeded", "Demo manufacturer missing; run the seed.")
        job = start_pipeline(db, ctx, request, PipelineIn(document_ids=[d["id"] for d in docs], manufacturer_id=str(man.id)), None)
        from ..models import PipelineRun

        pr = db.scalar(select(PipelineRun).where(PipelineRun.job_id == job.id))
        out.update(job_id=str(job.id), pipeline_id=str(pr.id), events_url=f"/api/v1/jobs/{job.id}/events")
    return out


def seed_demo_dataset(db: Session) -> bool:
    """Start-up: a demo visitor of any role should land on real data, so an empty demo workspace gets the bundled
    files run through the real pipeline (inline, as the sample Analyst). Returns True if it loaded anything."""
    from ..jobs import executor
    from ..models import Membership, User
    from ..services.pipeline import count_documents
    from ..services.seed import DEMO_SLUG, DEMO_USERS
    from ..security.auth import Ctx as _Ctx

    ws = db.scalar(select(Workspace).where(Workspace.slug == DEMO_SLUG))
    if ws is None or count_documents(db, ws.id):
        return False
    email = next(e for r, e, _ in DEMO_USERS if r == "analyst")
    user = db.scalar(select(User).where(User.email == email))
    if user is None or db.scalar(select(Membership).where(Membership.workspace_id == ws.id, Membership.user_id == user.id)) is None:
        return False
    was_sync = executor._sync_mode
    executor.set_sync(True)
    try:
        _load_demo(db, None, _Ctx(user=user, workspace=ws, role="analyst", session=None))  # type: ignore[arg-type]
    finally:
        executor.set_sync(was_sync)
    return True


@router.post("/api/v1/demo/load", status_code=202)
def load_demo(request: Request, run: bool = True, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    return _load_demo(db, request, ctx, run)


@router.post("/api/v1/demo/reset")
def reset_demo(request: Request, reload: bool = False, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """reload=true puts the demo dataset straight back (and starts its pipeline), so the workspace is never left empty."""
    ctx.require("reset_demo")
    ws = db.get(Workspace, ctx.workspace_id)
    if not ws.is_demo:
        raise ApiError(403, "forbidden", "Only demo workspaces can be reset.")
    counts = reset_workspace(db, ws)
    out: dict = {"reset": True, "deleted": counts}
    if reload:
        out["reloaded"] = _load_demo(db, request, ctx)
    return out


@router.get("/api/v1/audit")
def audit_log(limit: int = 50, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    limit = max(1, min(limit, 100))
    rows = db.scalars(select(AuditLog).where(AuditLog.workspace_id == ctx.workspace_id).order_by(AuditLog.ts.desc()).limit(limit)).all()
    return {"items": [{"id": str(a.id), "action": a.action, "resource_type": a.resource_type, "resource_id": a.resource_id, "result": a.result,
                       "actor_id": str(a.actor_id) if a.actor_id else None, "ts": a.ts.isoformat(), "details": a.details_json or {}} for a in rows], "next_cursor": None}


@router.get("/api/v1/summary")
def summary(ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    s = workspace_summary(db, ctx.workspace_id)
    return {"text": spoken_summary(s), "product_count": s["product_count"], "fields_requiring_review": s["fields_requiring_review"],
            "source": "computed from database"}


class CommandIn(BaseModel):
    message: str = Field(min_length=1, max_length=500)
    workspace_id: str | None = None
    product_id: str | None = None


@router.post("/api/v1/ai/command")
def ai_command(body: CommandIn, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("ai_command")
    if body.workspace_id and body.workspace_id != str(ctx.workspace_id):
        raise ApiError(403, "forbidden", "Workspace mismatch.")
    st = get_settings()
    sess = db.merge(ctx.session)
    allow = st.ai_live and sess.ai_requests < st.ai_max_requests_per_session and bool((ctx.workspace.settings_json or {}).get("allow_external_model"))
    if allow:
        sess.ai_requests += 1
    if allow:
        why = None
    elif not st.ai_live:
        why = "AI is not configured on this server (AI_MODE is not live); using rule-based commands."
    elif not (ctx.workspace.settings_json or {}).get("allow_external_model"):
        why = "External model access is off for this workspace; using rule-based commands. An Owner can enable it in Ingestion settings."
    else:
        why = "Per-session AI request limit reached; using rule-based commands."
    res = run_command(db, ctx.workspace_id, body.message, body.product_id, allow, why)
    audit(db, request, ctx, "ai.command", "command", None, details={
        "mode": res["mode"], "answered_by": res.get("provider"), "model_reported": res.get("model"),
        "attempts": [{k: a.get(k) for k in ("provider", "requested_model", "ok", "error")} for a in res.get("attempts") or []]})
    db.commit()
    return res


_ = shutil
