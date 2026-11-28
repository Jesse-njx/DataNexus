"""Demo-schema classification candidates.

These are NOT HS / Customs Tariff codes. IDs are prefixed DEMO- and always start with status "proposed".
Reviewers should consult the official CBSA Customs Tariff for real classification.
"""
from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ClassificationCandidate, Product
from .fields import load_field_states

CBSA_TARIFF_URL = "https://www.cbsa-asfc.gc.ca/trade-commerce/tariff-tarif/menu-eng.html"
EDITION = "demo-schema-2026.1"
JURISDICTION = "CA-demo"
METHOD = "rule:demo-keyword-classifier@1"

DEMO_HEADINGS = [
    (re.compile(r"\bpump", re.I), "DEMO-CAND-PUMP-LIQUID", "Demo heading: liquid pumps (illustrative, not an HS code)"),
    (re.compile(r"\bvalve", re.I), "DEMO-CAND-VALVE", "Demo heading: taps, cocks and valves (illustrative, not an HS code)"),
    (re.compile(r"\b(elbow|fitting|coupling|tee)\b", re.I), "DEMO-CAND-PIPE-FITTING", "Demo heading: pipe fittings (illustrative, not an HS code)"),
]
MATERIAL_SUFFIX = {"stainless steel": "SS", "cast iron": "CI", "ductile iron": "DI", "brass": "CU", "bronze": "CU"}


def propose(db: Session, product: Product) -> list[ClassificationCandidate]:
    states = load_field_states(db, product)
    name_state = states["name"]
    texts = [(c["raw_value"], c) for c in name_state["candidates"]]
    if name_state["status"] == "reviewed" and name_state["value"]:
        texts.insert(0, (str(name_state["value"].get("value")), None))
    created = []
    for rx, code, label in DEMO_HEADINGS:
        hits = [(t, c) for t, c in texts if isinstance(t, str) and rx.search(t)]
        if not hits:
            continue
        ev_ids = [e["id"] for _, c in hits if c for e in c["evidence"]]
        mat_state = states["materials"]
        mat_note = ""
        if mat_state["value"]:
            names = [m.get("name") for m in mat_state["value"].get("value", [])]
            suffix = next((MATERIAL_SUFFIX[n] for n in names if n in MATERIAL_SUFFIX), None)
            if suffix:
                code_full = f"{code}-{suffix}"
                ev_ids += [e["id"] for c in mat_state["candidates"] for e in c["evidence"]]
                mat_note = f" Material ({', '.join(names)}) refines the demo sub-heading."
            else:
                code_full = code
        else:
            code_full = code
            if mat_state["status"] == "conflict":
                mat_note = " Material is still in conflict, so no material sub-heading was proposed."
        reason = f"Keyword '{rx.pattern.strip(chr(92) + 'b()')}' matched the product name in source evidence.{mat_note} Demo schema only - verify against the official Customs Tariff."
        existing = db.scalar(
            select(ClassificationCandidate).where(
                ClassificationCandidate.product_id == product.id, ClassificationCandidate.code == code_full, ClassificationCandidate.edition == EDITION
            )
        )
        if existing:
            existing.reason, existing.evidence_ids = reason, sorted(set(ev_ids))
            created.append(existing)
            continue
        cc = ClassificationCandidate(
            workspace_id=product.workspace_id, product_id=product.id, code=code_full, label=label, jurisdiction=JURISDICTION,
            edition=EDITION, reason=reason, evidence_ids=sorted(set(ev_ids)), status="proposed", method=METHOD,
        )
        db.add(cc)
        created.append(cc)
    db.flush()
    return created


def serialize(c: ClassificationCandidate) -> dict:
    return {
        "id": str(c.id), "code": c.code, "label": c.label, "jurisdiction": c.jurisdiction, "edition": c.edition,
        "reason": c.reason, "evidence_ids": c.evidence_ids, "status": c.status, "method": c.method,
        "is_demo_schema": True, "reference_url": CBSA_TARIFF_URL, "created_at": c.created_at.isoformat(),
    }
