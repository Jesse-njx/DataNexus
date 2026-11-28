from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Header, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from ..db import get_db
from ..errors import ApiError
from ..models import ClassificationCandidate, Document, Evidence, Manufacturer, Product, ProductFieldCandidate, ProductFieldRevision
from ..security.auth import Ctx, current
from ..services import classification
from ..services.common import audit, parse_uuid
from ..services.extraction import FIELD_PATHS, normalize_field
from ..services.fields import REQUIRED_FIELDS, display_value, load_field_states, quality_counts
from ..services.validation import readiness, stored_results, validate_product

router = APIRouter(prefix="/api/v1", tags=["products"])


def get_product(db: Session, ctx: Ctx, pid: str) -> Product:
    p = db.scalar(select(Product).where(Product.id == parse_uuid(pid, "product"), Product.workspace_id == ctx.workspace_id))
    if p is None:
        raise ApiError(404, "not_found", "Product not found.")
    return p


def summary(db, p: Product, states=None) -> dict:
    states = states or load_field_states(db, p)
    res = stored_results(db, p)
    counts = quality_counts(states)
    return {"id": str(p.id), "sku": p.sku, "name": p.name, "status": p.status, "version": p.version,
            "image_url": f"/api/v1/documents/{p.image_document_id}/file" if p.image_document_id else None,
            "field_counts": counts, "readiness": readiness(res), "updated_at": p.updated_at.isoformat()}


@router.get("/products")
def list_products(query: str | None = None, status: str | None = None, limit: int = 25, cursor: str | None = None,
                  ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    limit = max(1, min(limit, 100))
    q = select(Product).where(Product.workspace_id == ctx.workspace_id)
    if query:
        like = f"%{query[:80]}%"
        q = q.where(or_(Product.sku.ilike(like), Product.name.ilike(like)))
    if status in ("needs_review", "ready"):
        q = q.where(Product.status == status)
    if cursor:
        q = q.where(Product.normalized_sku > cursor[:80])
    rows = db.scalars(q.order_by(Product.normalized_sku).limit(limit + 1)).all()
    nxt = rows[limit - 1].normalized_sku if len(rows) > limit else None
    return {"items": [summary(db, p) for p in rows[:limit]], "next_cursor": nxt}


@router.get("/products/{pid}")
def product_detail(pid: str, response: Response, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    p = get_product(db, ctx, pid)
    states = load_field_states(db, p)
    man = db.get(Manufacturer, p.manufacturer_id)
    doc_ids = sorted({c["document_id"] for st in states.values() for c in st["candidates"]})
    docs = db.scalars(select(Document).where(Document.id.in_([uuid.UUID(d) for d in doc_ids]))).all() if doc_ids else []
    classes = db.scalars(select(ClassificationCandidate).where(ClassificationCandidate.product_id == p.id).order_by(ClassificationCandidate.code)).all()
    results = stored_results(db, p)
    response.headers["ETag"] = f'W/"{p.version}"'
    return {
        **summary(db, p, states),
        "manufacturer": {"id": str(man.id), "name": man.name, "synthetic": man.synthetic} if man else None,
        "fields": [{**st, "display": display_value(st["value"]), "required": _is_required(fp, states)} for fp, st in states.items()],
        "documents": [{"id": str(d.id), "filename": d.filename, "kind": d.kind, "page_count": d.page_count, "source_url": d.source_url, "sha256": d.sha256} for d in docs],
        "validation": results,
        "classification_candidates": [classification.serialize(c) for c in classes],
        "tariff_reference_url": classification.CBSA_TARIFF_URL,
    }


class FieldReview(BaseModel):
    selected_candidate_id: str | None = None
    value: str | None = Field(default=None, max_length=500)
    reason: str = Field(min_length=5, max_length=1000)
    expected_version: int | None = Field(default=None, ge=1)


def _expected(if_match: str | None, body_version: int | None) -> int:
    v = body_version
    if if_match:
        tag = if_match.strip().removeprefix("W/").strip('"')
        if not tag.isdigit():
            raise ApiError(400, "invalid_if_match", "If-Match must carry the product version.")
        v = int(tag)
    if v is None:
        raise ApiError(428, "precondition_required", "Send expected_version or If-Match to avoid overwriting concurrent edits.")
    return v


def bump_version(db: Session, p: Product, expected: int) -> int:
    """Atomic optimistic-concurrency check: UPDATE ... WHERE version = expected."""
    res = db.execute(update(Product).where(Product.id == p.id, Product.version == expected).values(version=expected + 1, status="needs_review")
                     .execution_options(synchronize_session=False))
    if res.rowcount != 1:
        db.rollback()
        cur = db.scalar(select(Product.version).where(Product.id == p.id))
        raise ApiError(409, "version_conflict", "This product was changed by someone else. Refresh to see the latest version.", extra={"current_version": cur})
    db.refresh(p)
    return p.version


@router.patch("/products/{pid}/fields/{field_path}")
def review_field(pid: str, field_path: str, body: FieldReview, request: Request, response: Response, if_match: str | None = Header(None),
                 ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("review")
    if field_path not in FIELD_PATHS:
        raise ApiError(422, "invalid_field", "Field path is not in the schema whitelist.")
    p = get_product(db, ctx, pid)
    expected = _expected(if_match, body.expected_version)
    if (body.selected_candidate_id is None) == (body.value is None):
        raise ApiError(422, "invalid_review", "Provide exactly one of selected_candidate_id or value.")
    states = load_field_states(db, p)
    before = states[field_path]["value"]
    if body.selected_candidate_id:
        cand = db.scalar(select(ProductFieldCandidate).where(ProductFieldCandidate.id == parse_uuid(body.selected_candidate_id, "candidate"),
                                                              ProductFieldCandidate.product_id == p.id, ProductFieldCandidate.field_path == field_path))
        if cand is None:
            raise ApiError(422, "invalid_candidate", "Candidate does not belong to this product field.")
        value = cand.normalized_value_json
        selected = cand.id
    else:
        norm = normalize_field(field_path, body.value or "")
        if norm is None:
            raise ApiError(422, "invalid_value", "Value could not be normalised for this field (check unit or country name).")
        value = {**norm, "method": f"reviewer-entered; {norm.get('method')}"}
        selected = None
    new_version = bump_version(db, p, expected)
    db.add(ProductFieldRevision(workspace_id=p.workspace_id, product_id=p.id, field_path=field_path, value_json=value, previous_value_json=before,
                                review_state="reviewed", selected_candidate_id=selected, reviewed_by=ctx.user_id, reason=body.reason.strip(), version=new_version))
    if field_path == "name" and isinstance(value, dict):
        p.name = value.get("value")
    db.flush()
    res = validate_product(db, p)
    audit(db, request, ctx, "product.field_review", "product", p.id,
          details={"field_path": field_path, "version": new_version, "mode": "candidate" if selected else "manual"})
    db.commit()
    response.headers["ETag"] = f'W/"{new_version}"'
    return {"product_id": str(p.id), "version": new_version, "field_path": field_path, "value": value, "readiness": res["readiness"]}


@router.post("/products/{pid}/validate")
def validate(pid: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("validate")
    p = get_product(db, ctx, pid)
    res = validate_product(db, p)
    audit(db, request, ctx, "product.validate", "product", p.id)
    db.commit()
    return res


class StatusIn(BaseModel):
    status: str = Field(pattern="^(ready|needs_review)$")
    expected_version: int | None = Field(default=None, ge=1)


@router.post("/products/{pid}/status")
def set_status(pid: str, body: StatusIn, request: Request, if_match: str | None = Header(None), ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("mark_ready")
    p = get_product(db, ctx, pid)
    expected = _expected(if_match, body.expected_version)
    res = validate_product(db, p)
    if body.status == "ready" and res["readiness"]["failed_rules"]:
        db.rollback()
        raise ApiError(409, "not_ready", "Unreviewed or failing records cannot be marked ready.", extra={"failed_rules": res["readiness"]["failed_rules"]})
    bump_version(db, p, expected)
    p.status = body.status
    db.flush()
    validate_product(db, p)
    audit(db, request, ctx, "product.status", "product", p.id, details={"status": body.status, "version": p.version})
    db.commit()
    return summary(db, p)


@router.post("/products/{pid}/classification/propose")
def propose(pid: str, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("classify")
    p = get_product(db, ctx, pid)
    cands = classification.propose(db, p)
    validate_product(db, p)
    audit(db, request, ctx, "product.classification_propose", "product", p.id, details={"count": len(cands)})
    db.commit()
    return {"items": [classification.serialize(c) for c in cands], "reference_url": classification.CBSA_TARIFF_URL,
            "notice": "Demo-schema candidates only. These are not HS / Customs Tariff codes; confirm with the official tariff."}


class ClassReview(BaseModel):
    status: str = Field(pattern="^(accepted_for_reference|rejected)$")
    reason: str = Field(min_length=5, max_length=1000)


@router.patch("/products/{pid}/classification/{cid}")
def review_class(pid: str, cid: str, body: ClassReview, request: Request, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    ctx.require("review")
    p = get_product(db, ctx, pid)
    c = db.scalar(select(ClassificationCandidate).where(ClassificationCandidate.id == parse_uuid(cid), ClassificationCandidate.product_id == p.id))
    if c is None:
        raise ApiError(404, "not_found", "Candidate not found.")
    c.status = body.status
    audit(db, request, ctx, "product.classification_review", "classification", c.id, details={"status": body.status})
    db.commit()
    return classification.serialize(c)


@router.get("/evidence/{eid}")
def evidence(eid: str, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    e = db.scalar(select(Evidence).where(Evidence.id == parse_uuid(eid, "evidence"), Evidence.workspace_id == ctx.workspace_id))
    if e is None:
        raise ApiError(404, "not_found", "Evidence not found.")
    c = db.get(ProductFieldCandidate, e.candidate_id)
    d = db.get(Document, e.document_id)
    from ..models import DocumentChunk, PipelineRun

    ch = db.get(DocumentChunk, e.chunk_id)
    run = db.get(PipelineRun, c.pipeline_run_id) if c.pipeline_run_id else None
    revs = db.scalars(select(ProductFieldRevision).where(ProductFieldRevision.selected_candidate_id == c.id)).all()
    return {
        "id": str(e.id), "quote": e.quote, "anchor": e.anchor_json, "chunk_text": ch.text if ch else None, "parser_version": ch.parser_version if ch else None,
        "quote_matches_source": bool(ch and e.quote in ch.text),
        "document": {"id": str(d.id), "filename": d.filename, "kind": d.kind, "sha256": d.sha256, "source_url": d.source_url,
                     "fetched_at": d.fetched_at.isoformat() if d.fetched_at else None},
        "candidate": {"id": str(c.id), "field_path": c.field_path, "raw_value": c.raw_value_json, "normalized_value": c.normalized_value_json,
                      "method": c.method, "model_version": c.model_version, "extracted_at": c.created_at.isoformat()},
        "pipeline": {"id": str(run.id), "version": run.pipeline_version} if run else None,
        "history": [{"version": r.version, "reason": r.reason, "created_at": r.created_at.isoformat()} for r in revs],
    }


def _is_required(fp: str, states: dict) -> bool:
    """`dimensions` is required as "at least one dimension": a dimension sub-field is flagged required only
    when every dimension is missing (then `dimensions.length` stands in for the group)."""
    if fp in REQUIRED_FIELDS:
        return True
    if fp.startswith("dimensions."):
        dims = [st for k, st in states.items() if k.startswith("dimensions.")]
        return fp == "dimensions.length" and all(st["status"] == "missing" for st in dims)
    return False


# ------------------------------------------------------------------ graph
KIND_OF = {"materials": "material", "country_of_origin": "origin", "manufacturing_country": "origin"}


def _ntype(fp: str) -> str:
    return KIND_OF.get(fp, "dimensions" if fp.startswith("dimensions") or fp == "mass" else "field")


def product_graph(db: Session, p: Product, expand: set[str] | None = None) -> tuple[list, list]:
    """Subgraph for one product. Evidence nodes are materialised for fields in `expand` (default: conflicting
    fields); other fields link straight to their source documents with `extracted_from` edges."""
    states = load_field_states(db, p)
    if expand is None:
        expand = {fp for fp, st in states.items() if st["status"] == "conflict"}
    nodes, edges = [], []
    pid = f"product:{p.id}"
    nodes.append({"id": pid, "type": "product", "label": p.sku, "sublabel": p.name, "status": p.status, "ref": str(p.id)})
    man = db.get(Manufacturer, p.manufacturer_id)
    if man:
        mid = f"manufacturer:{man.id}"
        nodes.append({"id": mid, "type": "supplier", "label": man.name, "sublabel": "synthetic manufacturer" if man.synthetic else "manufacturer"})
        edges.append({"id": f"{pid}->{mid}", "source": pid, "target": mid, "type": "belongs_to"})
    seen_docs: set[str] = set()
    for fp, st in states.items():
        if st["status"] == "missing" and fp not in REQUIRED_FIELDS:
            continue
        fid = f"field:{p.id}:{fp}"
        nodes.append({"id": fid, "type": _ntype(fp), "label": fp,
                      "sublabel": display_value(st["value"]) or ("CONFLICT" if st["status"] == "conflict" else "missing (null)"),
                      "status": st["status"], "ref": str(p.id), "field_path": fp, "expandable": bool(st["candidates"]), "expanded": fp in expand})
        edges.append({"id": f"{fid}->{pid}", "source": fid, "target": pid, "type": "belongs_to"})
        if st["status"] in ("conflict", "missing"):
            iid = f"issue:{p.id}:{fp}"
            label = "Conflict" if st["status"] == "conflict" else "Missing"
            sub = f"{len(st['candidate_groups'])} differing values" if st["status"] == "conflict" else "no source; kept null"
            nodes.append({"id": iid, "type": "issue", "label": f"{label}: {fp}", "sublabel": sub, "status": st["status"], "ref": str(p.id), "field_path": fp})
            edges.append({"id": f"{iid}->{fid}", "source": iid, "target": fid, "type": "contradicts" if st["status"] == "conflict" else "belongs_to",
                          "field_path": fp, "product_id": str(p.id)})
        for c in st["candidates"]:
            did = f"document:{c['document_id']}"
            if did not in seen_docs:
                seen_docs.add(did)
                nodes.append({"id": did, "type": "source", "label": c["document_name"], "sublabel": c["document_kind"], "ref": c["document_id"]})
            if fp in expand:
                for e in c["evidence"]:
                    eid = f"evidence:{e['id']}"
                    nodes.append({"id": eid, "type": "evidence", "label": f"\u201c{e['quote'][:40]}\u201d", "sublabel": display_value(c["normalized_value"]),
                                  "ref": e["id"], "field_path": fp, "product_id": str(p.id)})
                    edges.append({"id": f"{eid}->{fid}", "source": eid, "target": fid, "type": "supports", "field_path": fp})
                    edges.append({"id": f"{eid}->{did}", "source": eid, "target": did, "type": "extracted_from"})
            else:
                eid = f"{fid}->{did}"
                if not any(x["id"] == eid for x in edges):
                    edges.append({"id": eid, "source": fid, "target": did, "type": "extracted_from", "field_path": fp})
        if st["status"] == "conflict" and fp in expand:
            reps = []
            for g in st["candidate_groups"]:
                c = next((c for c in st["candidates"] if c["id"] in g and c["evidence"]), None)
                if c:
                    reps.append(f"evidence:{c['evidence'][0]['id']}")
            for a in range(len(reps)):
                for b in range(a + 1, len(reps)):
                    edges.append({"id": f"{reps[a]}x{reps[b]}", "source": reps[a], "target": reps[b], "type": "contradicts", "field_path": fp, "product_id": str(p.id)})
    for c in db.scalars(select(ClassificationCandidate).where(ClassificationCandidate.product_id == p.id)).all():
        cid = f"tariff:{c.id}"
        nodes.append({"id": cid, "type": "tariff", "label": c.code, "sublabel": f"{c.status} · demo schema", "status": c.status, "ref": str(p.id)})
        edges.append({"id": f"{cid}->{pid}", "source": cid, "target": pid, "type": "suggested_by"})
    return nodes, edges


@router.get("/products/{pid}/graph")
def graph_for_product(pid: str, expand: str | None = None, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    p = get_product(db, ctx, pid)
    exp = None
    if expand:
        exp = set(FIELD_PATHS) if expand == "all" else {f for f in expand.split(",") if f in FIELD_PATHS}
        exp |= {fp for fp, st in load_field_states(db, p).items() if st["status"] == "conflict"}
    nodes, edges = product_graph(db, p, exp)
    return {"nodes": nodes, "edges": edges, "truncated": False}


@router.get("/graph")
def workspace_graph(document_id: str | None = None, limit: int = 25, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    """Overview: products, their source documents, supplier and open issues (conflict / missing required).
    Field and evidence nodes are loaded on demand via /products/{id}/graph."""
    limit = max(1, min(limit, 100))
    prods = db.scalars(select(Product).where(Product.workspace_id == ctx.workspace_id).order_by(Product.normalized_sku).limit(limit + 1)).all()
    nodes: list[dict] = []
    edges: list[dict] = []
    seen: set[str] = set()

    def add(n):
        if n["id"] not in seen:
            seen.add(n["id"])
            nodes.append(n)

    for p in prods[:limit]:
        states = load_field_states(db, p)
        doc_ids = sorted({c["document_id"] for st in states.values() for c in st["candidates"]})
        if document_id and document_id not in doc_ids:
            continue
        pid = f"product:{p.id}"
        add({"id": pid, "type": "product", "label": p.sku, "sublabel": p.name, "status": p.status, "ref": str(p.id)})
        man = db.get(Manufacturer, p.manufacturer_id)
        if man:
            add({"id": f"manufacturer:{man.id}", "type": "supplier", "label": man.name, "sublabel": "synthetic manufacturer" if man.synthetic else "manufacturer"})
            edges.append({"id": f"{pid}->m", "source": pid, "target": f"manufacturer:{man.id}", "type": "belongs_to"})
        for did in doc_ids:
            c = next(c for st in states.values() for c in st["candidates"] if c["document_id"] == did)
            add({"id": f"document:{did}", "type": "source", "label": c["document_name"], "sublabel": c["document_kind"], "ref": did})
            n = sum(1 for st in states.values() for c in st["candidates"] if c["document_id"] == did)
            edges.append({"id": f"{pid}->{did}", "source": pid, "target": f"document:{did}", "type": "extracted_from", "label": f"{n} values"})
        for fp, st in states.items():
            if st["status"] == "conflict" or (st["status"] == "missing" and fp in ("name", "materials", "mass", "country_of_origin")):
                iid = f"issue:{p.id}:{fp}"
                add({"id": iid, "type": "issue", "label": f"{'Conflict' if st['status'] == 'conflict' else 'Missing'}: {fp}",
                     "sublabel": f"{len(st['candidate_groups'])} differing values" if st["status"] == "conflict" else "no source; kept null",
                     "status": st["status"], "ref": str(p.id), "field_path": fp})
                edges.append({"id": f"{iid}->{pid}", "source": iid, "target": pid, "type": "contradicts" if st["status"] == "conflict" else "belongs_to",
                              "field_path": fp, "product_id": str(p.id)})
        if p.image_document_id:
            d = db.get(Document, p.image_document_id)
            add({"id": f"document:{d.id}", "type": "source", "label": d.filename, "sublabel": "image (illustrative)", "ref": str(d.id)})
            edges.append({"id": f"{pid}->img", "source": pid, "target": f"document:{d.id}", "type": "extracted_from", "label": "image"})
    return {"nodes": nodes, "edges": edges, "truncated": len(prods) > limit}
