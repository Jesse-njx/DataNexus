"""Real export files: CSV, JSON and an audit ZIP with evidence. Snapshots lock product versions."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import uuid
import zipfile
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..jobs.executor import emit
from ..models import Document, Export, Manufacturer, Product
from .classification import CBSA_TARIFF_URL, serialize as ser_class
from .fields import display_value, load_field_states
from .storage import store
from .validation import JURISDICTION, SCHEMA_VERSION, readiness, stored_results
from ..models import ClassificationCandidate

EXPORT_SCHEMA_VERSION = "dn-export@1.0"
CSV_COLUMNS = ["sku", "name", "manufacturer", "materials", "length_mm", "width_mm", "height_mm", "diameter_mm", "mass_kg",
               "country_of_origin", "intended_use", "product_status", "product_version", "review_status", "readiness",
               "unresolved_issues", "source_refs"]
DRAFT_WARNING = "DRAFT EXPORT - contains records that are NOT reviewed / NOT ready. Not for customs or regulatory submission."
FORMULA_PREFIX = ("=", "+", "-", "@", "\t", "\r", "\n", "|", "%")


def csv_safe(v) -> str:
    """Neutralise spreadsheet formula injection (OWASP): prefix risky leading characters with a quote."""
    s = "" if v is None else str(v)
    if s.startswith(FORMULA_PREFIX):
        return "'" + s
    return s


def _num(state):
    v = state["value"]
    return v.get("value") if isinstance(v, dict) else None


def product_record(db: Session, p: Product) -> dict:
    states = load_field_states(db, p)
    results = stored_results(db, p)
    r = readiness(results)
    man = db.get(Manufacturer, p.manufacturer_id)
    fields = {}
    refs = []
    doc_cache: dict = {}
    for fp, st in states.items():
        ev = []
        for c in st["candidates"]:
            if c["document_id"] not in doc_cache:
                doc_cache[c["document_id"]] = db.get(Document, uuid.UUID(c["document_id"]))
            d = doc_cache[c["document_id"]]
            for e in c["evidence"]:
                ev.append({"evidence_id": e["id"], "candidate_id": c["id"], "document_id": c["document_id"], "filename": c["document_name"],
                           "document_sha256": d.sha256 if d else None, "source_url": d.source_url if d else None,
                           "quote": e["quote"], "anchor": {k: v for k, v in e["anchor"].items() if k != "bbox"}, "method": c["method"]})
                refs.append(f"{c['document_name']}#{_anchor_str(e['anchor'])}")
        fields[fp] = {"status": st["status"], "value": st["value"], "verified": st["verified"], "had_conflict": st["had_conflict"],
                      "revision": st["revision"], "evidence": ev}
    classes = db.scalars(select(ClassificationCandidate).where(ClassificationCandidate.product_id == p.id)).all()
    review_status = "reviewed" if all(states[f]["status"] in ("reviewed",) for f in ("name", "materials", "mass", "country_of_origin")) else "not_fully_reviewed"
    return {
        "product_id": str(p.id), "sku": p.sku, "name": p.name, "manufacturer": man.name if man else None, "status": p.status,
        "version": p.version, "review_status": review_status, "readiness": r, "fields": fields,
        "validation": results, "classification_candidates": [ser_class(c) for c in classes], "source_refs": sorted(set(refs)),
        "_states": states,
    }


def _anchor_str(a: dict) -> str:
    if a.get("page"):
        return f"page={a['page']}"
    if a.get("row") is not None:
        return f"row={a['row']}&col={a.get('column')}"
    return f"selector={a.get('selector')}"


def build_csv(records: list[dict], meta: dict) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    if meta["draft"]:
        w.writerow([csv_safe("# " + DRAFT_WARNING)])
    w.writerow([csv_safe(f"# schema_version={meta['schema_version']} export_schema={EXPORT_SCHEMA_VERSION} jurisdiction={meta['jurisdiction']} created_at={meta['created_at']} export_id={meta['export_id']} records_sha256={meta['records_sha256']}")])
    w.writerow(CSV_COLUMNS)
    for r in records:
        s = r["_states"]
        row = [r["sku"], display_value(s["name"]["value"]), r["manufacturer"], display_value(s["materials"]["value"]),
               _num(s["dimensions.length"]), _num(s["dimensions.width"]), _num(s["dimensions.height"]), _num(s["dimensions.diameter"]),
               _num(s["mass"]), display_value(s["country_of_origin"]["value"]), display_value(s["intended_use"]["value"]),
               r["status"], r["version"], r["review_status"], f"{r['readiness']['passed_required']}/{r['readiness']['applicable_required']}",
               ";".join(r["readiness"]["failed_rules"]), " | ".join(r["source_refs"])]
        w.writerow([csv_safe(v) for v in row])
    return buf.getvalue().encode("utf-8")


def _public(records):
    return [{k: v for k, v in r.items() if k != "_states"} for r in records]


def records_hash(records) -> str:
    return hashlib.sha256(json.dumps(_public(records), sort_keys=True, default=str).encode()).hexdigest()


def build_json(records, meta) -> bytes:
    doc = {**meta, "export_schema": EXPORT_SCHEMA_VERSION, "warning": DRAFT_WARNING if meta["draft"] else None,
           "disclaimer": "Evidence-backed product data for human review. Not a customs ruling or legal compliance guarantee.",
           "tariff_reference": CBSA_TARIFF_URL, "records": _public(records)}
    return json.dumps(doc, indent=2, default=str, ensure_ascii=False).encode("utf-8")


def build_zip(db, records, meta) -> bytes:
    out = io.BytesIO()
    files: dict[str, bytes] = {
        "products.json": build_json(records, meta),
        "products.csv": build_csv(records, meta),
        "evidence.json": json.dumps([{"sku": r["sku"], "field": fp, **e} for r in records for fp, f in r["fields"].items() for e in f["evidence"]], indent=2).encode(),
        "validation.json": json.dumps({r["sku"]: {"readiness": r["readiness"], "results": r["validation"]} for r in records}, indent=2, default=str).encode(),
    }
    readme = (f"DataNexus audit package\nexport_id: {meta['export_id']}\ncreated_at: {meta['created_at']}\nschema_version: {meta['schema_version']}\n"
              f"jurisdiction: {meta['jurisdiction']} (demo schema, not an official requirement set)\n"
              + (f"\n!!! {DRAFT_WARNING}\n" if meta["draft"] else "") +
              "\nmanifest.json lists the SHA-256 of every file in this package.\n")
    files["README.txt"] = readme.encode()
    manifest = {**meta, "files": {n: {"sha256": hashlib.sha256(b).hexdigest(), "bytes": len(b)} for n, b in files.items()}}
    files["manifest.json"] = json.dumps(manifest, indent=2).encode()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
        for n, b in files.items():
            zi = zipfile.ZipInfo(n, date_time=(2026, 1, 1, 0, 0, 0))
            zi.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(zi, b)
    return out.getvalue()


def run_export(job_id: uuid.UUID) -> dict:
    db = SessionLocal()
    try:
        ex = db.scalar(select(Export).where(Export.job_id == job_id))
        ex.status = "running"
        db.commit()
        emit(job_id, "export", "running", 0.1, f"Building {ex.format.upper()} export for {len(ex.product_ids)} product(s)")
        products = []
        for pid in ex.product_ids:
            p = db.scalar(select(Product).where(Product.id == uuid.UUID(pid), Product.workspace_id == ex.workspace_id))
            if p is None or p.version != ex.product_versions.get(pid):
                ex.status = "failed"
                db.commit()
                raise RuntimeError("Product changed after the export snapshot was requested; request a new export.")
            products.append(p)
        products.sort(key=lambda p: p.normalized_sku)
        records = [product_record(db, p) for p in products]
        meta = {"export_id": str(ex.id), "schema_version": SCHEMA_VERSION, "jurisdiction": JURISDICTION, "created_at": datetime.now(timezone.utc).isoformat(),
                "draft": ex.draft, "product_versions": ex.product_versions, "record_count": len(records), "records_sha256": records_hash(records)}
        if ex.format == "csv":
            data = build_csv(records, meta)
        elif ex.format == "json":
            data = build_json(records, meta)
        else:
            data = build_zip(db, records, meta)
        key = store().new_key("exports")
        store().put_bytes(key, data)
        ex.object_key = key
        ex.sha256 = hashlib.sha256(data).hexdigest()
        ex.size = len(data)
        ex.row_count = len(records)
        ex.filename = f"datanexus-{'DRAFT-' if ex.draft else ''}export-{str(ex.id)[:8]}.{ex.format}"
        ex.status = "succeeded"
        db.commit()
        emit(job_id, "export", "succeeded", 0.95, f"{ex.filename} ({ex.size} bytes, sha256 {ex.sha256[:12]}…)", {"export_id": str(ex.id)})
        return {"export_id": str(ex.id), "filename": ex.filename, "sha256": ex.sha256, "rows": ex.row_count}
    finally:
        db.close()
