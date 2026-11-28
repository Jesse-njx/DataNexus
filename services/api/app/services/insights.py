"""Read-only views computed from the database: operator console, pipeline work summary, readiness report,
the combined product graph and the OCR inspection used by the document scanner.

Nothing here estimates or extrapolates. Every number is a count or a timestamp difference over stored rows,
and every response says how each number is computed so the UI can show it next to the value.
"""
from __future__ import annotations

import hashlib
import html
import json
import uuid
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import (
    AuditLog, Document, DocumentChunk, Evidence, Export, Job, JobEvent, Manufacturer, PipelineRun, Product, ProductFieldCandidate,
    ProductFieldRevision, User,
)
from ..parsers.worker import OCR_MIN_CONFIDENCE
from .fields import DIMENSION_FIELDS, REQUIRED_FIELDS, display_value, load_field_states, quality_counts
from .validation import DEMO_RULESET_KEY, DEMO_RULESET_VERSION, readiness, stored_results

REQUIRED_SCALAR = ("name", "materials", "mass", "country_of_origin")


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _elapsed_seconds(job: Job | None) -> float | None:
    if job is None or job.started_at is None or job.finished_at is None:
        return None
    return round((job.finished_at - job.started_at).total_seconds(), 2)


def _field_tally(states_by_product: dict) -> dict:
    """Counts over current field states. A 'field' is one (product, field_path) pair."""
    with_evidence = conflict = reviewed = populated = 0
    missing = 0
    for states in states_by_product.values():
        missing += quality_counts(states)["missing"]
        for st in states.values():
            if st["status"] == "conflict":
                conflict += 1
            if st["status"] == "reviewed":
                reviewed += 1
            if st["value"] is not None or st["status"] == "conflict":
                populated += 1
            if any(c["evidence"] for c in st["candidates"]):
                with_evidence += 1
    return {"fields_with_evidence": with_evidence, "fields_in_conflict": conflict, "fields_missing_required": missing,
            "fields_reviewed": reviewed, "fields_populated": populated}


# ------------------------------------------------------------------ pipeline work summary
def work_summary(db: Session, ws_id, run: PipelineRun) -> dict:
    job = db.get(Job, run.job_id)
    doc_ids = [uuid.UUID(d) for d in run.document_ids]
    docs = db.scalars(select(Document).where(Document.workspace_id == ws_id, Document.id.in_(doc_ids))).all() if doc_ids else []
    parsed = [d for d in docs if d.status in ("parsed", "extracted", "irrelevant")]
    ocr_lines = db.scalar(select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id.in_(doc_ids), DocumentChunk.column == "ocr")) or 0 if doc_ids else 0
    pids = [uuid.UUID(p) for p in run.product_ids or []]
    prods = db.scalars(select(Product).where(Product.workspace_id == ws_id, Product.id.in_(pids))).all() if pids else []
    states = {p.id: load_field_states(db, p) for p in prods}
    cand_q = select(func.count(ProductFieldCandidate.id)).where(ProductFieldCandidate.pipeline_run_id == run.id)
    new_candidates = db.scalar(cand_q) or 0
    evidence_rows = db.scalar(select(func.count(Evidence.id)).join(ProductFieldCandidate, Evidence.candidate_id == ProductFieldCandidate.id)
                              .where(ProductFieldCandidate.pipeline_run_id == run.id)) or 0
    at_end = (run.stats_json or {}).get("quality") or {}
    return {
        "pipeline_id": str(run.id), "job_id": str(run.job_id), "status": run.status,
        "started_at": _iso(job.started_at if job else None), "finished_at": _iso(job.finished_at if job else None),
        "elapsed_seconds": _elapsed_seconds(job),
        "documents_total": len(run.document_ids), "documents_parsed": len(parsed),
        "documents_irrelevant": sum(1 for d in docs if d.relevance == "irrelevant"),
        "documents_failed": sum(1 for d in docs if d.status == "failed"),
        "ocr_lines": ocr_lines, "products": len(prods), "candidates_created": new_candidates, "evidence_rows_created": evidence_rows,
        "current": _field_tally(states),
        "at_pipeline_end": {"fields_in_conflict": at_end.get("conflict"), "fields_missing_required": at_end.get("missing"),
                            "fields_reviewed": at_end.get("reviewed")},
        "how_computed": {
            "elapsed_seconds": "job.finished_at - job.started_at, both written by the worker",
            "documents_parsed": "input documents whose status is parsed, extracted or irrelevant (not failed)",
            "fields_with_evidence": "(product, field) pairs with at least one extracted candidate that has a stored quote and anchor",
            "fields_in_conflict": "(product, field) pairs whose candidates disagree after normalisation and have no reviewer revision",
            "fields_missing_required": "required fields with no candidate (the dimension group counts once)",
            "fields_reviewed": "(product, field) pairs with a reviewer revision",
            "candidates_created": "candidate rows inserted by this run (re-runs reuse existing rows)",
        },
        "note": "Counts only. No time or cost savings are estimated.",
    }


# ------------------------------------------------------------------ operator console
def dashboard(db: Session, ws_id) -> dict:
    prods = db.scalars(select(Product).where(Product.workspace_id == ws_id).order_by(Product.normalized_sku)).all()
    states = {p.id: load_field_states(db, p) for p in prods}
    tally = _field_tally(states)
    totals = {"passed_required": 0, "applicable_required": 0}
    attention = []
    per_product = []
    for p in prods:
        r = readiness(stored_results(db, p))
        totals["passed_required"] += r["passed_required"]
        totals["applicable_required"] += r["applicable_required"]
        st = states[p.id]
        per_product.append({"id": str(p.id), "sku": p.sku, "name": p.name, "status": p.status, "readiness": r})
        for fp, s in st.items():
            if s["status"] == "conflict":
                vals = sorted({display_value(c["normalized_value"]) for c in s["candidates"]})
                attention.append({"kind": "conflict", "product_id": str(p.id), "sku": p.sku, "field_path": fp, "severity": 0,
                                  "detail": f"{len(s['candidate_groups'])} sources disagree: " + " vs ".join(vals[:3])})
        for fp in REQUIRED_SCALAR:
            if st[fp]["status"] == "missing":
                attention.append({"kind": "missing", "product_id": str(p.id), "sku": p.sku, "field_path": fp, "severity": 1,
                                  "detail": "No source contains this required field; it stays empty until a reviewer enters it."})
        if all(st[d]["status"] == "missing" for d in DIMENSION_FIELDS):
            attention.append({"kind": "missing", "product_id": str(p.id), "sku": p.sku, "field_path": "dimensions.length", "severity": 1,
                              "detail": "No dimension found in any source."})
        unreviewed = [fp for fp in REQUIRED_SCALAR if st[fp]["status"] in ("single_source", "corroborated")]
        if unreviewed:
            attention.append({"kind": "needs_review", "product_id": str(p.id), "sku": p.sku, "field_path": unreviewed[0], "severity": 2,
                              "detail": f"{len(unreviewed)} required field(s) extracted but not yet confirmed by a reviewer: {', '.join(unreviewed)}"})
    attention.sort(key=lambda a: (a["severity"], a["sku"], a["field_path"]))

    docs = db.scalars(select(Document).where(Document.workspace_id == ws_id, Document.deleted_at.is_(None))).all()
    chunks = db.scalar(select(func.count(DocumentChunk.id)).where(DocumentChunk.workspace_id == ws_id)) or 0
    cands = db.scalar(select(func.count(ProductFieldCandidate.id)).where(ProductFieldCandidate.workspace_id == ws_id)) or 0
    latest = db.scalar(select(PipelineRun).where(PipelineRun.workspace_id == ws_id).order_by(PipelineRun.created_at.desc()).limit(1))
    latest_export = db.scalar(select(Export).where(Export.workspace_id == ws_id, Export.status == "succeeded").order_by(Export.created_at.desc()).limit(1))
    users = {u.id: u.display_name for u in db.scalars(select(User)).all()}
    activity = db.scalars(select(AuditLog).where(AuditLog.workspace_id == ws_id, AuditLog.action.notin_(["auth.demo_login", "auth.logout", "ai.command"]))
                          .order_by(AuditLog.ts.desc()).limit(40)).all()
    return {
        "kpis": {
            "products": {"value": len(prods), "ready": sum(1 for p in prods if p.status == "ready"),
                         "how": "Product records created by entity resolution (manufacturer + normalised SKU); 'ready' = marked ready by a reviewer."},
            "evidence": {"value": tally["fields_with_evidence"], "of": tally["fields_populated"],
                         "how": "Fields with at least one quote anchored to a page, row, element or OCR line, out of fields that have a value or a conflict."},
            "attention": {"value": tally["fields_in_conflict"] + tally["fields_missing_required"], "conflicts": tally["fields_in_conflict"],
                          "missing": tally["fields_missing_required"],
                          "how": "Conflicting fields (sources disagree, no reviewer decision) plus required fields no source contains."},
            "readiness": {**totals, "reviewed_fields": tally["fields_reviewed"],
                          "how": f"Required rules passed / required rules that apply, summed over products ({DEMO_RULESET_KEY}@{DEMO_RULESET_VERSION}, illustrative)."},
        },
        "funnel": [
            {"stage": "Documents", "value": len(docs), "how": "stored documents in this workspace"},
            {"stage": "Chunks parsed", "value": chunks, "how": "text chunks with an anchor (page, row, element or OCR line)"},
            {"stage": "Candidates", "value": cands, "how": "extracted field values, each with a quote"},
            {"stage": "Fields with evidence", "value": tally["fields_with_evidence"], "how": "(product, field) pairs backed by a quote"},
            {"stage": "Reviewed by a human", "value": tally["fields_reviewed"], "how": "(product, field) pairs with a reviewer revision"},
        ],
        "products": per_product,
        "attention": attention,
        "latest_pipeline": ({"id": str(latest.id), "job_id": str(latest.job_id), "status": latest.status,
                             "elapsed_seconds": _elapsed_seconds(db.get(Job, latest.job_id)), "created_at": _iso(latest.created_at),
                             "documents": len(latest.document_ids)} if latest else None),
        "latest_export": ({"id": str(latest_export.id), "filename": latest_export.filename, "sha256": latest_export.sha256,
                           "created_at": _iso(latest_export.created_at), "draft": latest_export.draft} if latest_export else None),
        "activity": [{"id": str(a.id), "action": a.action, "actor": users.get(a.actor_id) if a.actor_id else "system", "ts": a.ts.isoformat(),
                      "resource_type": a.resource_type, "resource_id": a.resource_id} for a in activity],
        "source": "computed from database",
    }


# ------------------------------------------------------------------ readiness report
def _anchor_text(a: dict | None) -> str:
    a = a or {}
    if a.get("column") == "ocr" and a.get("page"):
        return f"page {a['page']}, OCR line"
    if a.get("page"):
        return f"page {a['page']}"
    if a.get("row") is not None:
        return f"row {a['row']}, column {a.get('column')}"
    if a.get("selector"):
        last = str(a["selector"]).split(">")[-1].strip()
        return f"page element {last[:40]}"
    return "-"


def product_report(db: Session, p: Product) -> dict:
    states = load_field_states(db, p)
    results = stored_results(db, p)
    r = readiness(results)
    man = db.get(Manufacturer, p.manufacturer_id)
    users = {u.id: u.display_name for u in db.scalars(select(User)).all()}
    fields = []
    for fp, st in states.items():
        if st["status"] == "missing" and fp not in REQUIRED_SCALAR and not (fp == "dimensions.length" and all(states[d]["status"] == "missing" for d in DIMENSION_FIELDS)):
            continue  # optional fields with no source are omitted (still null in the record)
        rev = st["revision"]
        chosen = None
        if rev and rev.get("selected_candidate_id"):
            chosen = next((c for c in st["candidates"] if c["id"] == rev["selected_candidate_id"]), None)
        sources = []
        pool = [chosen] if chosen else st["candidates"]
        # one quote per agreeing value keeps the report to a page; conflicts show every side
        if not chosen and st["status"] != "conflict":
            pool = pool[:1]
        more = (len({c["document_id"] for c in st["candidates"]}) - len({c["document_id"] for c in pool})) if st["candidates"] else 0
        for c in pool:
            for e in c["evidence"][:1]:
                sources.append({"document": c["document_name"], "quote": e["quote"], "anchor": _anchor_text({**(c.get("anchor") or {}), **e["anchor"]}),
                                "value": display_value(c["normalized_value"]), "method": c["method"]})
        reviewer = None
        if rev:
            reviewer = {"name": users.get(uuid.UUID(rev["reviewed_by"])) if rev.get("reviewed_by") else None, "reason": rev["reason"],
                        "version": rev["version"], "at": rev["created_at"], "manual": rev.get("selected_candidate_id") is None}
        fields.append({"field_path": fp, "status": st["status"], "value": display_value(st["value"]) if st["value"] is not None else None,
                       "required": fp in REQUIRED_FIELDS or fp.startswith("dimensions."), "had_conflict": st["had_conflict"],
                       "sources": sources, "more_sources": max(0, more), "reviewer": reviewer})
    exp = None
    for e in db.scalars(select(Export).where(Export.workspace_id == p.workspace_id, Export.status == "succeeded").order_by(Export.created_at.desc())).all():
        if str(p.id) in (e.product_ids or []):
            exp = {"id": str(e.id), "filename": e.filename, "sha256": e.sha256, "created_at": _iso(e.created_at), "draft": e.draft,
                   "product_version": (e.product_versions or {}).get(str(p.id)), "current_version": p.version}
            break
    missing = [f["field_path"] for f in fields if f["status"] == "missing"]
    applicable = [x for x in results if x["requirement"] == "required" and x["status"] != "not_applicable"]
    body = {
        "product": {"id": str(p.id), "sku": p.sku, "name": p.name, "status": p.status, "version": p.version,
                    "manufacturer": man.name if man else None, "manufacturer_synthetic": bool(man and man.synthetic)},
        "ruleset": f"{DEMO_RULESET_KEY}@{DEMO_RULESET_VERSION}",
        "readiness": r,
        "rules": [{"rule_id": x["rule_id"], "requirement": x["requirement"], "status": x["status"],
                   "message": (x["details"] or {}).get("message") or (x["details"] or {}).get("explain")} for x in results],
        "rules_passed": sum(1 for x in applicable if x["status"] == "pass"), "rules_applicable": len(applicable),
        "fields": fields, "missing": missing, "export": exp,
    }
    body["report_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()
    body["generated_at"] = datetime.now(timezone.utc).isoformat()
    body["disclaimer"] = ("Evidence-backed product data for human review. Readiness counts rules of an illustrative demo ruleset; "
                          "it is not a customs ruling or a legal compliance guarantee. Demo data is synthetic.")
    return body


_STATUS_LABEL = {"reviewed": "Reviewed", "conflict": "Conflict", "missing": "Missing", "corroborated": "Corroborated (not reviewed)",
                 "single_source": "Single source (not reviewed)"}


def render_report_html(rep: dict) -> str:
    """Self-contained printable HTML. Every dynamic value is escaped."""
    e = lambda v: html.escape("" if v is None else str(v))  # noqa: E731
    p = rep["product"]
    rows = []
    for f in rep["fields"]:
        src = "".join(f"<div class='q'>&ldquo;{e(s['quote'])}&rdquo;</div><div class='m'>{e(s['document'])} &middot; {e(s['anchor'])}"
                      f"{' &middot; value ' + e(s['value']) if f['status'] == 'conflict' else ''}</div>" for s in f["sources"]) or "<span class='m'>no source</span>"
        if f.get("more_sources"):
            src += f"<div class='m'>+ {e(f['more_sources'])} more source document(s) agree</div>"
        rv = f["reviewer"]
        review = (f"<b>{e(rv['name'])}</b> &middot; v{e(rv['version'])}<div class='m'>&ldquo;{e(rv['reason'])}&rdquo;</div>"
                  f"{'<div class=m>value entered manually</div>' if rv['manual'] else ''}") if rv else "<span class='m'>not reviewed</span>"
        rows.append(f"<tr class='s-{e(f['status'])}'><td><code>{e(f['field_path'])}</code>{' <span class=m>req</span>' if f['required'] else ''}</td>"
                    f"<td>{e(f['value']) if f['value'] is not None else '<span class=m>null</span>'}</td><td>{e(_STATUS_LABEL.get(f['status'], f['status']))}</td>"
                    f"<td>{src}</td><td>{review}</td></tr>")
    rules = "".join(f"<li class='r-{e(x['status'])}'><code>{e(x['rule_id'])}</code> {e(x['status'])} &middot; {e(x['requirement'])} &middot; {e(x['message'])}</li>"
                    for x in rep["rules"])
    ex = rep["export"]
    export_html = (f"<p>Latest export containing this product: <code>{e(ex['filename'])}</code>{' (DRAFT)' if ex['draft'] else ''}, "
                   f"product version {e(ex['product_version'])} (current {e(ex['current_version'])}).<br>SHA-256 <code>{e(ex['sha256'])}</code></p>"
                   if ex else "<p>No export containing this product has been generated yet.</p>")
    missing = ", ".join(f"<code>{e(m)}</code>" for m in rep["missing"]) or "none"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Readiness report {e(p['sku'])}</title>
<style>
body{{font:13px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:#111;margin:24px;max-width:1000px}}
h1{{font-size:20px;margin:0}} h2{{font-size:14px;margin:18px 0 6px;text-transform:uppercase;letter-spacing:.06em;color:#444}}
table{{border-collapse:collapse;width:100%}} td,th{{border-top:1px solid #ddd;padding:6px 6px;vertical-align:top;text-align:left}}
th{{font-size:11px;text-transform:uppercase;color:#555}} code{{font:12px ui-monospace,monospace}} .m{{color:#666;font-size:11px}} .q{{font-style:italic}}
.s-conflict td:nth-child(3){{color:#b42318;font-weight:600}} .s-missing td:nth-child(3){{color:#b54708;font-weight:600}} .s-reviewed td:nth-child(3){{color:#067647;font-weight:600}}
.r-fail{{color:#b42318}} .r-pass{{color:#067647}} .r-not_applicable{{color:#777}} ul{{padding-left:18px;margin:4px 0}}
.box{{border:1px solid #ccc;border-radius:6px;padding:8px 10px;margin-top:10px}}
@media print{{body{{margin:0}} tr{{page-break-inside:avoid}}}}
</style></head><body>
<h1>Readiness report &middot; {e(p['sku'])} {e(p['name'])}</h1>
<div class="m">{e(p['manufacturer'])}{' (synthetic manufacturer)' if p['manufacturer_synthetic'] else ''} &middot; product version {e(p['version'])} &middot; status {e(p['status'])} &middot; generated {e(rep['generated_at'])}</div>
<div class="box"><b>Required rules passed: {e(rep['rules_passed'])} of {e(rep['rules_applicable'])} that apply</b> ({e(rep['ruleset'])}). Missing: {missing}.</div>
<h2>Fields</h2>
<table><thead><tr><th>Field</th><th>Value</th><th>Status</th><th>Source quote &middot; location</th><th>Review</th></tr></thead><tbody>{''.join(rows)}</tbody></table>
<h2>Rules</h2><ul>{rules}</ul>
<h2>Export</h2>{export_html}
<p class="m">Report content SHA-256 <code>{e(rep['report_sha256'])}</code>. {e(rep['disclaimer'])}</p>
</body></html>"""


# ------------------------------------------------------------------ combined graph (products, fields, documents)
def full_graph(db: Session, ws_id, limit: int = 25) -> dict:
    from ..routers.products import product_graph  # local import: router module owns the subgraph builder

    prods = db.scalars(select(Product).where(Product.workspace_id == ws_id).order_by(Product.normalized_sku).limit(limit + 1)).all()
    nodes: dict[str, dict] = {}
    edges: dict[str, dict] = {}
    for p in prods[:limit]:
        ns, es = product_graph(db, p, expand=set())
        for n in ns:
            if n["type"] == "tariff":
                continue
            nodes.setdefault(n["id"], n)
        for ed in es:
            if ed["source"] in nodes and ed["target"] in nodes:
                edges.setdefault(ed["id"], ed)
    return {"nodes": list(nodes.values()), "edges": list(edges.values()), "truncated": len(prods) > limit,
            "how": "Products, their fields and source documents from database joins. extracted_from edges are evidence links "
                   "(field -> document that holds the quote); contradicts edges join a conflict to its field."}


# ------------------------------------------------------------------ OCR inspection (document scanner)
def document_ocr(db: Session, doc: Document) -> dict:
    chunks = db.scalars(select(DocumentChunk).where(DocumentChunk.document_id == doc.id, DocumentChunk.column == "ocr").order_by(DocumentChunk.seq)).all()
    # the OCR stage event persisted every recognised line with its confidence, plus the lines it dropped
    ev = None
    for e in db.scalars(select(JobEvent).join(Job, Job.id == JobEvent.job_id)
                        .where(Job.workspace_id == doc.workspace_id, JobEvent.stage == "ocr", JobEvent.status == "item").order_by(JobEvent.ts)).all():
        d = e.data_json or {}
        if d.get("document_id") == str(doc.id) and not d.get("cached"):
            ev = d
            break
    conf = {l["selector"]: l.get("confidence") for l in (ev or {}).get("lines") or [] if l.get("selector")}
    cands = db.scalars(select(ProductFieldCandidate).where(ProductFieldCandidate.document_id == doc.id)).all()
    prod = {p.id: p for p in db.scalars(select(Product).where(Product.id.in_({c.product_id for c in cands}))).all()} if cands else {}
    evs = {e.candidate_id: e for e in db.scalars(select(Evidence).where(Evidence.candidate_id.in_([c.id for c in cands]))).all()} if cands else {}
    by_chunk: dict[str, list[dict]] = {}
    extracted = []
    for c in cands:
        e = evs.get(c.id)
        item = {"candidate_id": str(c.id), "field_path": c.field_path, "value": display_value(c.normalized_value_json), "raw": c.raw_value_json,
                "quote": e.quote if e else None, "chunk_id": str(c.source_chunk_id), "product_id": str(c.product_id),
                "sku": prod[c.product_id].sku if c.product_id in prod else None, "method": c.method}
        extracted.append(item)
        by_chunk.setdefault(str(c.source_chunk_id), []).append(item)
    lines = [{"chunk_id": str(ch.id), "page": ch.page, "text": ch.text, "bbox": ch.bbox, "confidence": conf.get(ch.selector),
              "fields": [x["field_path"] for x in by_chunk.get(str(ch.id), [])]} for ch in chunks]
    return {
        "document": {"id": str(doc.id), "filename": doc.filename, "kind": doc.kind, "status": doc.status, "relevance": doc.relevance,
                     "file_url": f"/api/v1/documents/{doc.id}/file"},
        "ocr_ran": bool(chunks) or ev is not None, "pages": (ev or {}).get("pages"),
        "min_confidence": OCR_MIN_CONFIDENCE, "kept": lines, "dropped": (ev or {}).get("dropped") or [],
        "extracted": sorted(extracted, key=lambda x: x["field_path"]),
        "note": ("Lines below the confidence threshold are never used as evidence. Fields are extracted only from 'Label: value' lines, "
                 "and only when a SKU is found in the image or its filename; nothing is guessed."),
    }
