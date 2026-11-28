"""Acceptance tests (spec section 4): fixtures -> SKUs, unit conversion, conflicts kept, missing stays null,
idempotent re-run, evidence quotes match parsed source."""
from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import DocumentChunk, Evidence, Product, ProductFieldCandidate


def field(detail, fp):
    return next(f for f in detail["fields"] if f["field_path"] == fp)


def test_demo_fixtures_produce_expected_skus(demo):
    c, prods, _ = demo
    assert sorted(prods) == ["F-300", "P-100", "V-200"]
    docs = {d["filename"]: d for d in c.get("/api/v1/documents").json()["items"]}
    assert docs["social-committee-newsletter.docx"]["relevance"] == "irrelevant"
    assert docs["northbridge-spec-sheet.pdf"]["page_count"] == 2
    assert all(len(d["sha256"]) == 64 for d in docs.values())
    assert prods["P-100"]["image_url"] and prods["V-200"]["image_url"] and prods["F-300"]["image_url"] is None


def test_unit_conversion_to_mm_and_kg(demo):
    c, prods, _ = demo
    p = c.get(f"/api/v1/products/{prods['P-100']['id']}").json()
    length = field(p, "dimensions.length")
    assert length["status"] == "corroborated"
    raws = sorted(cand["normalized_value"]["raw_unit"] for cand in length["candidates"])
    assert raws == ["cm", "in", "mm"]  # 31.75 cm, 12.5 in, 317.5 mm all agree
    assert {cand["normalized_value"]["value"] for cand in length["candidates"]} == {"317.5"}
    assert all(cand["normalized_value"]["unit"] == "mm" for cand in length["candidates"])
    f = c.get(f"/api/v1/products/{prods['F-300']['id']}").json()
    mass = field(f, "mass")
    assert mass["value"]["value"] == "0.45" and mass["value"]["unit"] == "kg"
    # HTML (450 g), CSV (0.45) and OCR of the image-only scanned PDF all normalise to 0.45 kg
    assert {x["document_name"] for x in mass["candidates"]} == {"northbridge-catalogue.html", "northbridge-price-list.csv",
                                                                 "northbridge-F-300-inspection-scan.pdf"}
    assert {x["normalized_value"]["value"] for x in mass["candidates"]} == {"0.45"} and mass["status"] == "corroborated"
    assert field(f, "dimensions.diameter")["value"]["value"] == "25.4"


def test_conflicts_are_kept_not_overwritten(demo):
    c, prods, _ = demo
    p = c.get(f"/api/v1/products/{prods['P-100']['id']}").json()
    mat = field(p, "materials")
    assert mat["status"] == "conflict" and mat["value"] is None
    assert len(mat["candidates"]) == 3 and len(mat["candidate_groups"]) == 2
    names = sorted({cand["normalized_value"]["value"][0]["name"] for cand in mat["candidates"]})
    assert names == ["cast iron", "stainless steel"]
    v = c.get(f"/api/v1/products/{prods['V-200']['id']}").json()
    assert field(v, "mass")["status"] == "conflict"
    assert {cand["normalized_value"]["value"] for cand in field(v, "mass")["candidates"]} == {"2.4", "3.1"}


def test_missing_country_is_not_invented(demo):
    c, prods, _ = demo
    f = c.get(f"/api/v1/products/{prods['F-300']['id']}").json()
    coo = field(f, "country_of_origin")
    assert coo["status"] == "missing" and coo["value"] is None and coo["candidates"] == []
    assert "REQ-COO" in f["readiness"]["failed_rules"]


def test_every_evidence_quote_matches_its_source_chunk(demo):
    c, prods, _ = demo
    db = SessionLocal()
    try:
        rows = db.execute(select(Evidence, DocumentChunk).join(DocumentChunk, Evidence.chunk_id == DocumentChunk.id)).all()
        assert rows
        for ev, ch in rows:
            a = ev.anchor_json
            assert ch.text[a["start"]:a["end"]] == ev.quote
    finally:
        db.close()
    p = c.get(f"/api/v1/products/{prods['P-100']['id']}").json()
    pdf_mat = next(x for x in field(p, "materials")["candidates"] if x["document_kind"] == "pdf")
    assert pdf_mat["anchor"]["page"] == 1
    e = c.get(f"/api/v1/evidence/{pdf_mat['evidence'][0]['id']}").json()
    assert e["quote_matches_source"] and e["quote"] == "Stainless steel AISI 316"
    csv_mat = next(x for x in field(p, "materials")["candidates"] if x["document_kind"] == "csv")
    assert csv_mat["anchor"]["row"] == 1 and csv_mat["anchor"]["column"] == "material"


def test_rerun_is_idempotent(demo):
    c, prods, loaded = demo
    db = SessionLocal()
    n_c = db.scalar(select(func.count()).select_from(ProductFieldCandidate))
    n_p = db.scalar(select(func.count()).select_from(Product))
    db.close()
    r = c.post(f"/api/v1/pipelines/{loaded['pipeline_id']}/retry")
    assert r.status_code == 202
    assert c.get(f"/api/v1/jobs/{r.json()['job_id']}").json()["status"] == "succeeded"
    r2 = c.post("/api/v1/demo/load")  # same files again: deduplicated by SHA-256
    assert all(d["duplicate"] for d in r2.json()["documents"])
    db = SessionLocal()
    assert db.scalar(select(func.count()).select_from(ProductFieldCandidate)) == n_c
    assert db.scalar(select(func.count()).select_from(Product)) == n_p
    db.close()
    pl = c.get(f"/api/v1/pipelines/{r.json()['pipeline_id']}").json()
    resolve = next(s for s in pl["stages"] if s["stage"] == "resolve")
    assert resolve["candidates_new"] == 0 and resolve["candidates_existing"] == n_c


def test_pipeline_events_are_ordered_and_terminal_once(demo):
    c, _, loaded = demo
    ev = c.get(f"/api/v1/jobs/{loaded['job_id']}/events?format=json").json()["items"]
    seqs = [e["seq"] for e in ev]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    prog = [e["progress"] for e in ev]
    assert prog == sorted(prog)
    assert sum(1 for e in ev if e["stage"] == "job" and e["status"] in ("succeeded", "failed", "cancelled")) == 1
    stages = {e["stage"] for e in ev}
    assert {"intake", "parse", "ocr", "extract", "resolve", "validate", "review", "export"} <= stages
    # resume after seq 10 (Last-Event-ID semantics) yields no duplicates
    later = c.get(f"/api/v1/jobs/{loaded['job_id']}/events?format=json", headers={"Last-Event-ID": "10"}).json()["items"]
    assert later[0]["seq"] == 11


def test_sse_stream(demo):
    c, _, loaded = demo
    with c.tc.stream("GET", f"/api/v1/jobs/{loaded['job_id']}/events", headers={"Last-Event-ID": "70"}) as r:
        assert r.headers["content-type"].startswith("text/event-stream")
        body = "".join(r.iter_text())
    assert "id: 71" in body and "event: end" in body and "id: 70\n" not in body


def test_deterministic_results_after_reset(fresh):
    def snapshot():
        r = fresh.post("/api/v1/demo/load")
        out = {}
        for p in fresh.get("/api/v1/products").json()["items"]:
            d = fresh.get(f"/api/v1/products/{p['id']}").json()
            out[p["sku"]] = (d["readiness"]["passed_required"], d["readiness"]["applicable_required"],
                             tuple((f["field_path"], f["status"], str(f["value"])) for f in d["fields"]))
        return r, out

    _, a = snapshot()
    assert fresh.post("/api/v1/demo/reset").status_code == 200
    _, b = snapshot()
    assert a == b


def test_scanned_pdf_is_read_by_ocr_with_anchored_evidence(demo):
    """The scan has no text layer; values come from local OCR and keep page + bbox evidence."""
    c, prods, _ = demo
    docs = {d["filename"]: d for d in c.get("/api/v1/documents").json()["items"]}
    scan = docs["northbridge-F-300-inspection-scan.pdf"]
    assert scan["relevance"] == "relevant"
    chunks = c.get(f"/api/v1/documents/{scan['id']}/chunks").json()["items"]
    assert chunks and all(ch["column"] == "ocr" and ch["selector"].startswith("ocr:page[1]/line[") for ch in chunks)
    f = c.get(f"/api/v1/products/{prods['F-300']['id']}").json()
    ocr_cands = [x for fld in f["fields"] for x in fld["candidates"] if x["document_name"] == scan["filename"]]
    assert {x["field_path"] for x in ocr_cands} >= {"materials", "mass"}
    for x in ocr_cands:
        assert x["method"] == "rule:ocr-key-value@1"
        ev = x["evidence"][0]
        assert ev["anchor"]["page"] == 1 and len(ev["anchor"]["bbox"]) == 4
        chunk = next(ch for ch in chunks if ch["id"] == ev["chunk_id"])
        assert chunk["text"][ev["anchor"]["start"]:ev["anchor"]["end"]] == ev["quote"]
    # no country appears in the scan, so it must still be missing (OCR does not invent values)
    assert next(fld for fld in f["fields"] if fld["field_path"] == "country_of_origin")["status"] == "missing"


def test_image_ocr_links_sku_from_printed_text(demo):
    c, prods, _ = demo
    docs = {d["filename"]: d for d in c.get("/api/v1/documents").json()["items"]}
    img = docs["P-100_pump_illustrative.png"]
    chunks = c.get(f"/api/v1/documents/{img['id']}/chunks").json()["items"]
    ocr = [ch for ch in chunks if ch["column"] == "ocr"]
    assert any("P-100 Centrifugal Pump" in ch["text"] for ch in ocr) and all(ch["bbox"] for ch in ocr)
