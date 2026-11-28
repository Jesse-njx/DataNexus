"""Declarative validation rule engine.

A rule is data: {rule_id, version, field_path, requirement, severity, predicate:{op,...}, applies_if?, message}.
readiness = passed required rules / applicable required rules. It is a data-completeness ratio for the
selected demo schema, NOT a probability of legal compliance.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any, Callable

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..models import ClassificationCandidate, Product, ValidationIssue, ValidationRuleset
from .fields import DIMENSION_FIELDS, REQUIRED_FIELDS, load_field_states
from .normalize import ISO_ALPHA2

DEMO_RULESET_KEY = "demo-ca-export"
DEMO_RULESET_VERSION = "1.0.0"
SCHEMA_VERSION = "dn-product-schema@1.0"
JURISDICTION = "CA-demo"

DEMO_RULES: list[dict[str, Any]] = [
    {"rule_id": "REQ-NAME", "version": "1", "field_path": "name", "requirement": "required", "severity": "error",
     "predicate": {"op": "present"}, "message": "Product name is required."},
    {"rule_id": "REQ-MATERIAL", "version": "1", "field_path": "materials", "requirement": "required", "severity": "error",
     "predicate": {"op": "present"}, "message": "At least one material is required."},
    {"rule_id": "REQ-MASS", "version": "1", "field_path": "mass", "requirement": "required", "severity": "error",
     "predicate": {"op": "present"}, "message": "Net mass is required."},
    {"rule_id": "UNIT-MASS-KG", "version": "1", "field_path": "mass", "requirement": "required", "severity": "error",
     "predicate": {"op": "unit_in", "units": ["kg"]}, "applies_if": {"op": "present"}, "message": "Mass must be normalised to kg."},
    {"rule_id": "RANGE-MASS", "version": "1", "field_path": "mass", "requirement": "required", "severity": "error",
     "predicate": {"op": "range", "min": "0.001", "max": "20000"}, "applies_if": {"op": "present"}, "message": "Mass must be between 0.001 and 20000 kg."},
    {"rule_id": "REQ-DIMENSION", "version": "1", "field_path": "dimensions", "requirement": "required", "severity": "error",
     "predicate": {"op": "any_present", "paths": list(DIMENSION_FIELDS)}, "message": "At least one dimension (length/width/height/diameter) is required."},
    {"rule_id": "UNIT-DIM-MM", "version": "1", "field_path": "dimensions", "requirement": "required", "severity": "error",
     "predicate": {"op": "all_units_in", "paths": list(DIMENSION_FIELDS), "units": ["mm"]}, "applies_if": {"op": "any_present", "paths": list(DIMENSION_FIELDS)},
     "message": "Dimensions must be normalised to mm."},
    {"rule_id": "REQ-COO", "version": "1", "field_path": "country_of_origin", "requirement": "required", "severity": "error",
     "predicate": {"op": "present"}, "message": "Country of origin is required and must come from a source or a reviewer."},
    {"rule_id": "ISO-COO", "version": "1", "field_path": "country_of_origin", "requirement": "required", "severity": "error",
     "predicate": {"op": "iso_country"}, "applies_if": {"op": "present"}, "message": "Country of origin must be an ISO 3166-1 alpha-2 code."},
    {"rule_id": "EVIDENCE", "version": "1", "field_path": "*", "requirement": "required", "severity": "error",
     "predicate": {"op": "has_evidence"}, "message": "Every populated field needs source evidence or a reviewer revision."},
    {"rule_id": "NO-CONFLICT", "version": "1", "field_path": "*", "requirement": "required", "severity": "error",
     "predicate": {"op": "no_conflict"}, "message": "Conflicting candidates must be resolved by a reviewer."},
    {"rule_id": "UNIQUE-SKU", "version": "1", "field_path": "sku", "requirement": "required", "severity": "error",
     "predicate": {"op": "unique_sku"}, "message": "SKU must be unique per manufacturer in the workspace."},
    {"rule_id": "HUMAN-REVIEW", "version": "1", "field_path": "required", "requirement": "required", "severity": "error",
     "predicate": {"op": "reviewed", "paths": list(REQUIRED_FIELDS)}, "message": "All required fields must be confirmed by a reviewer."},
    {"rule_id": "REC-DESCRIPTION", "version": "1", "field_path": "description", "requirement": "recommended", "severity": "warning",
     "predicate": {"op": "present"}, "message": "A description helps classification review."},
    {"rule_id": "REC-USE", "version": "1", "field_path": "intended_use", "requirement": "recommended", "severity": "warning",
     "predicate": {"op": "present"}, "message": "Intended use helps classification review."},
    {"rule_id": "REC-CLASSIFICATION", "version": "1", "field_path": "classification", "requirement": "recommended", "severity": "info",
     "predicate": {"op": "classification_proposed"}, "message": "Propose a (demo-schema) classification candidate for reviewer reference."},
]


class Ctx:
    def __init__(self, db: Session, product: Product, states: dict[str, dict]):
        self.db, self.product, self.states = db, product, states

    def value(self, fp: str):
        st = self.states.get(fp)
        return st["value"] if st else None

    def status(self, fp: str) -> str:
        st = self.states.get(fp)
        return st["status"] if st else "missing"


def _present(ctx: Ctx, fp: str) -> bool:
    if fp == "dimensions":
        return any(ctx.value(p) is not None for p in DIMENSION_FIELDS)
    return ctx.value(fp) is not None


Pred = Callable[[Ctx, dict, dict], tuple[bool, dict]]


def p_present(ctx, rule, pr):
    ok = _present(ctx, rule["field_path"])
    st = ctx.status(rule["field_path"]) if rule["field_path"] != "dimensions" else None
    return ok, {"field_status": st, "explain": "value present" if ok else ("unresolved conflict - no value selected yet" if st == "conflict" else "no value in any source (kept null)")}


def p_any_present(ctx, rule, pr):
    found = [p for p in pr["paths"] if ctx.value(p) is not None]
    return bool(found), {"present_paths": found}


def p_unit_in(ctx, rule, pr):
    v = ctx.value(rule["field_path"])
    unit = v.get("unit") if isinstance(v, dict) else None
    return unit in pr["units"], {"unit": unit, "allowed": pr["units"]}


def p_all_units_in(ctx, rule, pr):
    bad = []
    for p in pr["paths"]:
        v = ctx.value(p)
        if v is not None and (not isinstance(v, dict) or v.get("unit") not in pr["units"]):
            bad.append(p)
    return not bad, {"bad_paths": bad}


def p_range(ctx, rule, pr):
    v = ctx.value(rule["field_path"])
    try:
        num = Decimal(str(v.get("value")))
    except (InvalidOperation, AttributeError, TypeError):
        return False, {"explain": "not numeric"}
    ok = Decimal(pr["min"]) <= num <= Decimal(pr["max"])
    return ok, {"value": str(num), "min": pr["min"], "max": pr["max"]}


def p_iso_country(ctx, rule, pr):
    v = ctx.value(rule["field_path"])
    code = v.get("value") if isinstance(v, dict) else v
    return isinstance(code, str) and code in ISO_ALPHA2, {"value": code}


def p_has_evidence(ctx, rule, pr):
    missing = []
    for fp, st in ctx.states.items():
        if st["value"] is None:
            continue
        if st["status"] == "reviewed":
            rev = st["revision"] or {}
            if not rev.get("reason"):
                missing.append(fp)
            continue
        if not any(c["evidence"] for c in st["candidates"]):
            missing.append(fp)
    return not missing, {"fields_without_evidence": missing}


def p_no_conflict(ctx, rule, pr):
    conflicts = [fp for fp, st in ctx.states.items() if st["status"] == "conflict"]
    return not conflicts, {"conflicting_fields": conflicts}


def p_unique_sku(ctx, rule, pr):
    n = ctx.db.scalar(
        select(func.count()).select_from(Product).where(
            Product.workspace_id == ctx.product.workspace_id,
            Product.manufacturer_id == ctx.product.manufacturer_id,
            Product.normalized_sku == ctx.product.normalized_sku,
        )
    )
    return n == 1, {"count": n}


def p_reviewed(ctx, rule, pr):
    pending = []
    for fp in pr["paths"]:
        if fp == "dimensions":
            dims = [p for p in DIMENSION_FIELDS if ctx.value(p) is not None or ctx.status(p) == "conflict"]
            pending += [p for p in dims if ctx.status(p) != "reviewed"]
            if not dims:
                pending.append("dimensions")
        elif ctx.status(fp) != "reviewed":
            pending.append(fp)
    return not pending, {"unreviewed_fields": pending}


def p_classification(ctx, rule, pr):
    n = ctx.db.scalar(select(func.count()).select_from(ClassificationCandidate).where(ClassificationCandidate.product_id == ctx.product.id))
    return (n or 0) > 0, {"candidates": n}


PREDICATES: dict[str, Pred] = {
    "present": p_present,
    "any_present": p_any_present,
    "unit_in": p_unit_in,
    "all_units_in": p_all_units_in,
    "range": p_range,
    "iso_country": p_iso_country,
    "has_evidence": p_has_evidence,
    "no_conflict": p_no_conflict,
    "unique_sku": p_unique_sku,
    "reviewed": p_reviewed,
    "classification_proposed": p_classification,
}


def get_ruleset(db: Session) -> ValidationRuleset:
    rs = db.scalar(select(ValidationRuleset).where(ValidationRuleset.key == DEMO_RULESET_KEY, ValidationRuleset.version == DEMO_RULESET_VERSION))
    if rs is None:
        rs = ValidationRuleset(
            key=DEMO_RULESET_KEY, version=DEMO_RULESET_VERSION, jurisdiction=JURISDICTION, schema_version=SCHEMA_VERSION,
            label="Demo export-readiness schema (illustrative; not an official CBSA requirement set)", rules_json=DEMO_RULES,
        )
        db.add(rs)
        db.flush()
    return rs


def evaluate(db: Session, product: Product, rules: list[dict]) -> list[dict]:
    states = load_field_states(db, product)
    ctx = Ctx(db, product, states)
    results = []
    for rule in rules:
        pred = rule["predicate"]
        applies = True
        if rule.get("applies_if"):
            cond = rule["applies_if"]
            applies, _ = PREDICATES[cond["op"]](ctx, rule, cond)
        if not applies:
            results.append({**_meta(rule), "status": "not_applicable", "details": {"explain": "precondition not met"}})
            continue
        ok, details = PREDICATES[pred["op"]](ctx, rule, pred)
        results.append({**_meta(rule), "status": "pass" if ok else "fail", "details": {**details, "message": rule["message"]}})
    return results


def _meta(rule):
    return {k: rule[k] for k in ("rule_id", "version", "field_path", "requirement", "severity")}


def readiness(results: list[dict]) -> dict:
    req = [r for r in results if r["requirement"] == "required" and r["status"] != "not_applicable"]
    passed = [r for r in req if r["status"] == "pass"]
    return {
        "passed_required": len(passed),
        "applicable_required": len(req),
        "ratio": (len(passed) / len(req)) if req else 0.0,
        "failed_rules": [r["rule_id"] for r in req if r["status"] == "fail"],
    }


def validate_product(db: Session, product: Product) -> dict:
    """Re-run all rules and replace the stored results for this product (inside the caller's transaction)."""
    rs = get_ruleset(db)
    results = evaluate(db, product, rs.rules_json)
    db.execute(delete(ValidationIssue).where(ValidationIssue.product_id == product.id))
    for r in results:
        db.add(
            ValidationIssue(
                workspace_id=product.workspace_id, product_id=product.id, ruleset_id=rs.id, rule_id=r["rule_id"],
                rule_version=r["version"], field_path=r["field_path"], requirement=r["requirement"], severity=r["severity"],
                status=r["status"], details_json=r["details"], product_version=product.version,
            )
        )
    db.flush()
    return {"ruleset": {"key": rs.key, "version": rs.version, "jurisdiction": rs.jurisdiction, "label": rs.label}, "results": results, "readiness": readiness(results)}


def stored_results(db: Session, product: Product) -> list[dict]:
    rows = db.scalars(select(ValidationIssue).where(ValidationIssue.product_id == product.id)).all()
    order = {r["rule_id"]: i for i, r in enumerate(DEMO_RULES)}
    return sorted(
        [
            {"rule_id": r.rule_id, "version": r.rule_version, "field_path": r.field_path, "requirement": r.requirement,
             "severity": r.severity, "status": r.status, "details": r.details_json, "product_version": r.product_version}
            for r in rows
        ],
        key=lambda r: order.get(r["rule_id"], 99),
    )
