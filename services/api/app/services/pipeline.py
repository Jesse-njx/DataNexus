"""Evidence-first pipeline: intake -> parse -> OCR -> extraction -> entity resolution -> validation -> review -> export.

Idempotent per (document hash, parser/extractor version): chunks are cached, candidates are unique on
(product, field, chunk, method), and reviewed revisions are never touched by a re-run.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
import uuid
from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import SessionLocal
from ..jobs.executor import check_cancel, emit
from ..models import Document, DocumentChunk, Evidence, Manufacturer, PipelineRun, Product, ProductFieldCandidate
from ..parsers.runner import ParseError, parse_file
from ..parsers.worker import OCR_ENGINE, PARSER_VERSION
from .extraction import EXTRACTOR_VERSION, ChunkView, RawCandidate, extract
from .fields import load_field_states, quality_counts
from .llm_extract import llm_extract_candidates
from .normalize import NORMALIZER_VERSION, normalize_sku
from .storage import store
from .validation import validate_product

log = logging.getLogger("datanexus.pipeline")
OCR_VERSION = f"dn-ocr@1.0+{OCR_ENGINE}"


def ocr_available() -> bool:
    import importlib.util

    return importlib.util.find_spec("rapidocr_onnxruntime") is not None and importlib.util.find_spec("onnxruntime") is not None


PIPELINE_VERSION = f"dn-pipeline@1.0+{PARSER_VERSION}+{EXTRACTOR_VERSION}+{NORMALIZER_VERSION}" + (f"+{OCR_VERSION}" if ocr_available() else "")
STAGES = ["intake", "parse", "ocr", "extract", "resolve", "validate", "review", "export"]


def cache_key(doc_hashes: list[str], schema_version: str, jurisdiction: str) -> str:
    raw = json.dumps({"docs": sorted(doc_hashes), "pv": PIPELINE_VERSION, "schema": schema_version, "j": jurisdiction})
    return hashlib.sha256(raw.encode()).hexdigest()


class StageTimer:
    def __init__(self, stats: dict, stage: str):
        self.stats, self.stage = stats, stage

    def __enter__(self):
        self.t0 = time.perf_counter()
        self.stats.setdefault(self.stage, {"status": "running", "records": 0, "errors": 0})
        return self.stats[self.stage]

    def __exit__(self, *exc):
        s = self.stats[self.stage]
        s["duration_ms"] = round((time.perf_counter() - self.t0) * 1000, 1)
        if s["status"] == "running":
            s["status"] = "partial" if s.get("errors") else "succeeded"
        return False


def _chunk_views(db: Session, doc: Document) -> list[ChunkView]:
    rows = db.scalars(
        select(DocumentChunk).where(DocumentChunk.document_id == doc.id, DocumentChunk.parser_version.in_([PARSER_VERSION, OCR_VERSION])).order_by(DocumentChunk.seq)
    ).all()
    return [ChunkView(id=str(c.id), seq=c.seq, text=c.text, page=c.page, row=c.row, column=c.column, selector=c.selector, bbox=c.bbox) for c in rows]


def run_pipeline(job_id: uuid.UUID) -> dict:
    db = SessionLocal()

    def E(*a, **k):
        db.commit()  # SQLite has a single writer: never hold a write txn while emitting
        return emit(job_id, *a, **k)

    try:
        run = db.scalar(select(PipelineRun).where(PipelineRun.job_id == job_id))
        run.status = "running"
        db.commit()
        ws_id = run.workspace_id
        stats: dict = {}
        n_docs = len(run.document_ids)
        docs = db.scalars(
            select(Document).where(Document.workspace_id == ws_id, Document.id.in_([uuid.UUID(d) for d in run.document_ids]), Document.deleted_at.is_(None))
        ).all()
        docs.sort(key=lambda d: run.document_ids.index(str(d.id)))
        params = (db.get(PipelineRun, run.id).stats_json or {}).get("_params", {})
        use_llm = bool(params.get("use_llm"))

        # ---------------- intake
        with StageTimer(stats, "intake") as s:
            E("intake", "running", 0.02, f"Received {n_docs} document(s)")
            for d in docs:
                E("intake", "item", 0.05, f"{d.filename} ({d.kind}, {d.size} bytes)",
                     {"document_id": str(d.id), "kind": d.kind, "filename": d.filename, "sha256": d.sha256, "size": d.size})
                s["records"] += 1
            if len(docs) != n_docs:
                s["errors"] = n_docs - len(docs)
            E("intake", s["status"] if s["status"] != "running" else "succeeded", 0.08, f"{len(docs)} document(s) accepted", {"records": s["records"]})
        stats["intake"]["status"] = "succeeded" if not stats["intake"]["errors"] else "partial"
        check_cancel(job_id)

        # ---------------- parse
        parsed: dict[uuid.UUID, list[ChunkView]] = {}
        needs_ocr: list[Document] = []
        with StageTimer(stats, "parse") as s:
            E("parse", "running", 0.1, "Parsing documents in isolated worker processes")
            for i, d in enumerate(docs):
                cached = _chunk_views(db, d)
                if cached:
                    parsed[d.id] = cached
                    s["records"] += len(cached)
                    if d.kind == "image" or (d.kind == "pdf" and all(c.column == "ocr" for c in cached)):
                        needs_ocr.append(d)
                    E("parse", "item", 0.1 + 0.2 * (i + 1) / max(1, len(docs)), f"{d.filename}: {len(cached)} chunks (cached, {PARSER_VERSION})",
                         {"document_id": str(d.id), "chunks": len(cached), "cached": True})
                    continue
                t0 = time.perf_counter()
                try:
                    out = parse_file(d.kind, str(store().path(d.object_key)), d.filename)
                except ParseError as e:
                    d.status, d.error = "failed", str(e)
                    db.commit()
                    s["errors"] += 1
                    E("parse", "error", 0.1 + 0.2 * (i + 1) / max(1, len(docs)), f"{d.filename}: {e}", {"document_id": str(d.id), "error": str(e)})
                    continue
                for c in out["chunks"]:
                    db.add(DocumentChunk(document_id=d.id, workspace_id=ws_id, seq=c["seq"], page=c.get("page"), row=c.get("row"), column=c.get("column"),
                                         selector=c.get("selector"), text=c["text"], bbox=c.get("bbox"), parser_version=PARSER_VERSION))
                d.page_count = out.get("page_count")
                d.status = "parsed"
                d.error = None
                meta = {k: out[k] for k in ("pages", "row_count", "removed_hidden_nodes") if k in out}
                d_settings = dict(meta)
                db.commit()
                if out.get("needs_ocr"):
                    needs_ocr.append(d)
                parsed[d.id] = _chunk_views(db, d)
                s["records"] += len(out["chunks"])
                E("parse", "item", 0.1 + 0.2 * (i + 1) / max(1, len(docs)),
                     f"{d.filename}: {len(out['chunks'])} chunks in {round((time.perf_counter() - t0) * 1000)} ms",
                     {"document_id": str(d.id), "chunks": len(out["chunks"]), "cached": False, "meta": d_settings})
            E("parse", "partial" if s["errors"] else "succeeded", 0.3, f"{s['records']} chunks, {s['errors']} error(s)", {"records": s["records"], "errors": s["errors"]})
        check_cancel(job_id)

        # ---------------- OCR (local rapidocr-onnxruntime in the sandboxed parser worker; no external service)
        with StageTimer(stats, "ocr") as s:
            if not needs_ocr:
                s["status"] = "skipped"
                E("ocr", "skipped", 0.33, "No document needs OCR")
            elif not ocr_available():
                s["status"] = "skipped"
                s["skipped_documents"] = len(needs_ocr)
                E("ocr", "skipped", 0.33, f"OCR engine not installed; {len(needs_ocr)} image/scanned document(s) used by filename only",
                  {"documents": [str(d.id) for d in needs_ocr], "reason": "rapidocr-onnxruntime not installed"})
            else:
                E("ocr", "running", 0.31, f"OCR on {len(needs_ocr)} image/scanned document(s) with {OCR_ENGINE} (runs locally)")
                for i, d in enumerate(needs_ocr):
                    prog = 0.31 + 0.03 * (i + 1) / len(needs_ocr)
                    have = db.scalar(select(func.count(DocumentChunk.id)).where(DocumentChunk.document_id == d.id, DocumentChunk.parser_version == OCR_VERSION))
                    if have:
                        s["records"] += have
                        E("ocr", "item", prog, f"{d.filename}: {have} OCR line(s) (cached, {OCR_VERSION})", {"document_id": str(d.id), "lines": have, "cached": True})
                        continue
                    t0 = time.perf_counter()
                    try:
                        out = parse_file(f"ocr-{d.kind}", str(store().path(d.object_key)), d.filename)
                    except ParseError as e:
                        s["errors"] += 1
                        E("ocr", "error", prog, f"{d.filename}: OCR failed ({e})", {"document_id": str(d.id), "error": str(e)})
                        continue
                    base = (db.scalar(select(func.max(DocumentChunk.seq)).where(DocumentChunk.document_id == d.id)) or -1) + 1
                    for j, c in enumerate(out["chunks"]):
                        db.add(DocumentChunk(document_id=d.id, workspace_id=ws_id, seq=base + j, page=c.get("page"), row=None, column="ocr",
                                             selector=c["selector"], text=c["text"], bbox=c.get("bbox"), parser_version=OCR_VERSION))
                    if d.kind == "pdf" and out.get("page_count"):
                        d.page_count = out["page_count"]
                    db.commit()
                    parsed[d.id] = _chunk_views(db, d)
                    s["records"] += len(out["chunks"])
                    E("ocr", "item", prog, f"{d.filename}: {len(out['chunks'])} OCR line(s) in {round((time.perf_counter() - t0) * 1000)} ms",
                      {"document_id": str(d.id), "lines": len(out["chunks"]), "cached": False, "engine": OCR_ENGINE,
                       "sample": [{"text": c["text"], "confidence": c.get("confidence"), "bbox": c.get("bbox")} for c in out["chunks"][:3]],
                       # persisted so the scanner view can show every recognised line, including the ones that were dropped
                       "pages": out.get("pages"),
                       "lines": [{"selector": c["selector"], "page": c.get("page"), "text": c["text"], "confidence": c.get("confidence"),
                                  "bbox": c.get("bbox")} for c in out["chunks"][:300]],
                       "dropped": out.get("dropped", [])})
                s["status"] = "partial" if s["errors"] else "succeeded"
                E("ocr", s["status"], 0.34, f"{s['records']} OCR line(s), {s['errors']} error(s)", {"records": s["records"], "errors": s["errors"]})
        check_cancel(job_id)

        # ---------------- extraction
        all_cands: list[tuple[Document, RawCandidate]] = []
        image_for: dict[str, Document] = {}
        unresolved_rows: list[dict] = []
        with StageTimer(stats, "extract") as s:
            E("extract", "running", 0.35, "Deterministic extraction (SKU regex, label/column maps, unit parsing)")
            samples = 0
            for d in docs:
                chunks = parsed.get(d.id)
                if not chunks:
                    continue
                cands, info = extract(d.kind, chunks)
                if d.kind == "image" and info.get("image_for_sku"):
                    image_for[info["image_for_sku"]] = d
                unresolved_rows += [{**r, "document_id": str(d.id)} for r in info.get("rows_without_sku", [])]
                relevant = bool(cands) or bool(info.get("skus"))
                d.relevance = "relevant" if relevant else "irrelevant"
                d.status = "extracted" if relevant else "irrelevant"
                for c in cands:
                    all_cands.append((d, c))
                    if samples < 36:
                        samples += 1
                        E("extract", "sample", 0.4, f"{c.sku} · {c.field_path}",
                             {"document_id": str(d.id), "filename": d.filename, "kind": d.kind, "chunk_text": c.chunk.text, "quote": c.quote,
                              "start": c.start, "end": c.end, "sku": c.sku, "field_path": c.field_path, "normalized": c.normalized, "method": c.method,
                              "anchor": {"page": c.chunk.page, "row": c.chunk.row, "column": c.chunk.column, "selector": c.chunk.selector}})
                s["records"] += len(cands)
                E("extract", "item", 0.45, f"{d.filename}: {len(cands)} candidate(s){'' if relevant else ' - no product data, marked irrelevant'}",
                     {"document_id": str(d.id), "candidates": len(cands), "relevance": d.relevance})
            db.commit()
            # LLM for hard cases (prose), only if enabled by the workspace setting AND a live provider
            llm_info = {"used": False}
            if use_llm:
                known = sorted({c.sku for _, c in all_cands})
                try:
                    llm_cands, llm_info = llm_extract_candidates(db, ws_id, [d for d in docs if d.relevance == "relevant" and d.kind in ("html", "docx")], parsed, known)
                    for d, c in llm_cands:
                        all_cands.append((d, c))
                        E("extract", "sample", 0.5, f"{c.sku} · {c.field_path} (LLM, quote verified)",
                             {"document_id": str(d.id), "filename": d.filename, "kind": d.kind, "chunk_text": c.chunk.text, "quote": c.quote, "start": c.start,
                              "end": c.end, "sku": c.sku, "field_path": c.field_path, "normalized": c.normalized, "method": c.method,
                              "anchor": {"selector": c.chunk.selector}})
                    s["records"] += len(llm_cands)
                except Exception as e:  # provider failures never break the deterministic result
                    llm_info = {"used": False, "error": f"{type(e).__name__}: {str(e)[:160]}"}
                E("extract", "item", 0.55, "LLM hard-case extraction: " + (
                    f"{llm_info.get('accepted', 0)} accepted, {llm_info.get('rejected', 0)} rejected (quote/source checks); answered by {llm_info.get('answered_by')} provider, model reported: {llm_info.get('model')}" if llm_info.get("used")
                    else llm_info.get("error") or llm_info.get("skipped") or "skipped"), {"llm": llm_info})
            else:
                E("extract", "item", 0.55, "LLM hard-case extraction skipped (external model access is off for this workspace or AI disabled)", {"llm": {"used": False}})
            s["llm"] = llm_info
            E("extract", "succeeded", 0.6, f"{s['records']} field candidate(s) with evidence", {"records": s["records"]})
        check_cancel(job_id)

        # ---------------- entity resolution
        product_ids: list[str] = []
        with StageTimer(stats, "resolve") as s:
            E("resolve", "running", 0.62, "Matching records by manufacturer + normalised SKU")
            by_sku: dict[str, list[tuple[Document, RawCandidate]]] = defaultdict(list)
            for d, c in all_cands:
                by_sku[normalize_sku(c.sku)].append((d, c))
            for sku in image_for:
                by_sku.setdefault(sku, [])
            new_c = dup_c = created = 0
            for nsku, items in sorted(by_sku.items()):
                if not items and nsku not in {normalize_sku(c.sku) for _, c in all_cands}:
                    # image whose SKU matches no extracted record: do not create a product from a filename alone
                    if not db.scalar(select(Product).where(Product.workspace_id == ws_id, Product.normalized_sku == nsku)):
                        continue
                p = db.scalar(select(Product).where(Product.workspace_id == ws_id, Product.manufacturer_id == run.manufacturer_id, Product.normalized_sku == nsku))
                if p is None:
                    p = Product(workspace_id=ws_id, manufacturer_id=run.manufacturer_id, sku=items[0][1].sku if items else nsku, normalized_sku=nsku, version=1, status="needs_review")
                    db.add(p)
                    db.flush()
                    created += 1
                if nsku in image_for:
                    p.image_document_id = image_for[nsku].id
                for d, c in items:
                    exists = db.scalar(select(ProductFieldCandidate.id).where(
                        ProductFieldCandidate.product_id == p.id, ProductFieldCandidate.field_path == c.field_path,
                        ProductFieldCandidate.source_chunk_id == uuid.UUID(c.chunk.id), ProductFieldCandidate.method == c.method))
                    if exists:
                        dup_c += 1
                        continue
                    pc = ProductFieldCandidate(workspace_id=ws_id, product_id=p.id, field_path=c.field_path, raw_value_json=c.raw,
                                               normalized_value_json=c.normalized, source_chunk_id=uuid.UUID(c.chunk.id), document_id=d.id,
                                               method=c.method, model_version=c.model_version, status=c.status, pipeline_run_id=run.id)
                    db.add(pc)
                    db.flush()
                    db.add(Evidence(workspace_id=ws_id, candidate_id=pc.id, document_id=d.id, chunk_id=pc.source_chunk_id, quote=c.quote,
                                    anchor_json={"page": c.chunk.page, "row": c.chunk.row, "column": c.chunk.column, "selector": c.chunk.selector,
                                                 "start": c.start, "end": c.end, "bbox": c.chunk.bbox}))
                    new_c += 1
                db.flush()
                states = load_field_states(db, p)
                if p.name is None and states["name"]["value"]:
                    p.name = states["name"]["value"]["value"]
                conflicts = [fp for fp, st in states.items() if st["status"] == "conflict"]
                product_ids.append(str(p.id))
                E("resolve", "item", 0.7, f"{p.sku}: {sum(1 for st in states.values() if st['candidates'])} field(s), {len(conflicts)} conflict(s)",
                     {"product_id": str(p.id), "sku": p.sku, "conflicts": conflicts,
                      "missing": [fp for fp, st in states.items() if st["status"] == "missing"]})
            db.commit()
            s.update(records=len(product_ids), products_created=created, candidates_new=new_c, candidates_existing=dup_c,
                     unresolved_records=unresolved_rows)
            msg = f"{len(product_ids)} product record(s) ({created} new), {new_c} new candidate(s), {dup_c} already present"
            if unresolved_rows:
                msg += f"; {len(unresolved_rows)} row(s) without SKU listed for manual merge review (no auto-merge)"
            E("resolve", "succeeded", 0.75, msg, {"records": len(product_ids), "unresolved": unresolved_rows})
        check_cancel(job_id)

        # ---------------- validation
        totals = {"missing": 0, "conflict": 0, "reviewed": 0, "unverified": 0}
        with StageTimer(stats, "validate") as s:
            E("validate", "running", 0.78, "Running declarative ruleset demo-ca-export@1.0.0")
            for pid in product_ids:
                p = db.get(Product, uuid.UUID(pid))
                res = validate_product(db, p)
                db.commit()
                states = load_field_states(db, p)
                for k, v in quality_counts(states).items():
                    totals[k] += v
                r = res["readiness"]
                s["records"] += len(res["results"])
                E("validate", "item", 0.85, f"{p.sku}: {r['passed_required']}/{r['applicable_required']} required rules pass",
                     {"product_id": pid, "sku": p.sku, "readiness": r})
            E("validate", "succeeded", 0.9, f"{s['records']} rule result(s) stored", {"quality": totals})
        s_review = stats.setdefault("review", {"records": 0, "errors": 0})
        s_review.update(status="waiting", records=totals["conflict"], duration_ms=0)
        E("review", "waiting", 0.95, f"Human review required: {totals['conflict']} conflict(s); reviewed fields: {totals['reviewed']}", {"quality": totals})
        stats["export"] = {"status": "idle", "records": 0, "errors": 0, "duration_ms": 0}
        E("export", "idle", 0.97, "Exports are created explicitly by a reviewer after review", {})

        run = db.get(PipelineRun, run.id)
        stats["_params"] = params
        stats["quality"] = totals
        run.stats_json = stats
        run.product_ids = product_ids
        run.status = "partial" if any(v.get("status") == "partial" for k, v in stats.items() if isinstance(v, dict) and k in STAGES) else "succeeded"
        run.finished_at = datetime.now(timezone.utc)
        db.commit()
        return {"pipeline_id": str(run.id), "product_ids": product_ids, "quality": totals, "status": run.status}
    finally:
        db.close()


def count_documents(db: Session, ws_id) -> int:
    return db.scalar(select(func.count()).select_from(Document).where(Document.workspace_id == ws_id, Document.deleted_at.is_(None))) or 0


def get_or_create_manufacturer(db: Session, ws_id, name: str, synthetic: bool = False) -> Manufacturer:
    m = db.scalar(select(Manufacturer).where(Manufacturer.workspace_id == ws_id, Manufacturer.name == name))
    if m is None:
        m = Manufacturer(workspace_id=ws_id, name=name, synthetic=synthetic, country="CA" if synthetic else None)
        db.add(m)
        db.flush()
    return m


_ = os  # keep import for type-checkers
