"""Field state = f(candidates, revisions). Nothing here invents values: no candidates -> missing (null)."""
from __future__ import annotations

import uuid
from collections import defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Document, DocumentChunk, Evidence, Product, ProductFieldCandidate, ProductFieldRevision
from .extraction import FIELD_PATHS
from .normalize import comparable

REQUIRED_FIELDS = ("name", "materials", "mass", "country_of_origin", "dimensions")
DIMENSION_FIELDS = ("dimensions.length", "dimensions.width", "dimensions.height", "dimensions.diameter")


def _cand_dict(c: ProductFieldCandidate, ev: list[Evidence], docs: dict, chunks: dict) -> dict:
    doc = docs.get(c.document_id)
    ch = chunks.get(c.source_chunk_id)
    return {
        "id": str(c.id),
        "field_path": c.field_path,
        "raw_value": c.raw_value_json,
        "normalized_value": c.normalized_value_json,
        "method": c.method,
        "model_version": c.model_version,
        "status": c.status,
        "document_id": str(c.document_id),
        "document_name": doc.filename if doc else None,
        "document_kind": doc.kind if doc else None,
        "chunk_id": str(c.source_chunk_id),
        "anchor": {"page": ch.page, "row": ch.row, "column": ch.column, "selector": ch.selector} if ch else None,
        "extracted_at": c.created_at.isoformat(),
        "evidence": [
            {"id": str(e.id), "quote": e.quote, "anchor": e.anchor_json, "document_id": str(e.document_id), "chunk_id": str(e.chunk_id)}
            for e in ev
        ],
    }


def load_field_states(db: Session, product: Product) -> dict[str, dict[str, Any]]:
    cands = db.scalars(select(ProductFieldCandidate).where(ProductFieldCandidate.product_id == product.id)).all()
    cand_ids = [c.id for c in cands]
    evs = db.scalars(select(Evidence).where(Evidence.candidate_id.in_(cand_ids))).all() if cand_ids else []
    ev_by: dict[uuid.UUID, list[Evidence]] = defaultdict(list)
    for e in evs:
        ev_by[e.candidate_id].append(e)
    doc_ids = {c.document_id for c in cands}
    docs = {d.id: d for d in db.scalars(select(Document).where(Document.id.in_(doc_ids))).all()} if doc_ids else {}
    chunk_ids = {c.source_chunk_id for c in cands}
    chunks = {c.id: c for c in db.scalars(select(DocumentChunk).where(DocumentChunk.id.in_(chunk_ids))).all()} if chunk_ids else {}
    revs = db.scalars(
        select(ProductFieldRevision).where(ProductFieldRevision.product_id == product.id).order_by(ProductFieldRevision.version)
    ).all()
    latest_rev: dict[str, ProductFieldRevision] = {}
    history: dict[str, list[dict]] = defaultdict(list)
    for r in revs:
        latest_rev[r.field_path] = r
        history[r.field_path].append(
            {
                "id": str(r.id),
                "version": r.version,
                "value": r.value_json,
                "previous_value": r.previous_value_json,
                "selected_candidate_id": str(r.selected_candidate_id) if r.selected_candidate_id else None,
                "reviewed_by": str(r.reviewed_by),
                "reason": r.reason,
                "created_at": r.created_at.isoformat(),
            }
        )
    by_field: dict[str, list[ProductFieldCandidate]] = defaultdict(list)
    for c in cands:
        by_field[c.field_path].append(c)

    states: dict[str, dict[str, Any]] = {}
    for fp in FIELD_PATHS:
        cs = sorted(by_field.get(fp, []), key=lambda c: (docs[c.document_id].filename if c.document_id in docs else '', chunks[c.source_chunk_id].seq if c.source_chunk_id in chunks else 0, c.method))
        groups: dict[str, list[ProductFieldCandidate]] = defaultdict(list)
        for c in cs:
            groups[comparable(fp, c.normalized_value_json)].append(c)
        cand_dicts = [_cand_dict(c, ev_by.get(c.id, []), docs, chunks) for c in cs]
        rev = latest_rev.get(fp)
        if rev is not None:
            status = "reviewed"
            value = rev.value_json
        elif not cs:
            status, value = "missing", None
        elif len(groups) > 1:
            status, value = "conflict", None  # both candidates kept; no automatic winner
        else:
            status = "corroborated" if len({c.document_id for c in cs}) > 1 else "single_source"
            value = cs[0].normalized_value_json
        agreeing = [[str(c.id) for c in g] for g in groups.values()]
        states[fp] = {
            "field_path": fp,
            "status": status,
            "value": value,
            "unit": (value or {}).get("unit") if isinstance(value, dict) else None,
            "source_count": len({c.document_id for c in cs}),
            "candidate_groups": agreeing,
            "candidates": cand_dicts,
            "had_conflict": len(groups) > 1,
            "revision": history[fp][-1] if history.get(fp) else None,
            "history": history.get(fp, []),
            "verified": status == "reviewed",
        }
    return states


def display_value(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, dict):
        inner = v.get("value")
        if isinstance(inner, list):
            return "; ".join(f"{m.get('name')}{(' ' + m['grade']) if m.get('grade') else ''}" for m in inner)
        if "unit" in v:
            return f"{inner} {v['unit']}"
        return str(inner)
    return str(v)


def quality_counts(states: dict[str, dict]) -> dict[str, int]:
    """missing = required fields with no value (dimensions counted once); others count populated fields."""
    c = {"missing": 0, "conflict": 0, "reviewed": 0, "unverified": 0}
    for fp in ("name", "materials", "mass", "country_of_origin"):
        if states[fp]["status"] == "missing":
            c["missing"] += 1
    if all(states[p]["status"] == "missing" for p in DIMENSION_FIELDS):
        c["missing"] += 1
    for st in states.values():
        if st["status"] == "conflict":
            c["conflict"] += 1
        elif st["status"] == "reviewed":
            c["reviewed"] += 1
        elif st["status"] in ("single_source", "corroborated"):
            c["unverified"] += 1
    return c
