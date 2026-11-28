"""Operator console, pipeline work summary, readiness report, combined graph and document scanner (OCR inspection)."""
from __future__ import annotations

import io

from PIL import Image, ImageDraw, ImageFont

from app.parsers import worker


def _mats(prods):
    return prods["P-100"]["id"]


def test_dashboard_counts_come_from_the_database(demo):
    c, prods, _ = demo
    d = c.get("/api/v1/dashboard").json()
    k = d["kpis"]
    assert k["products"]["value"] == 3 and k["products"]["ready"] == 0
    assert k["attention"]["conflicts"] == 2 and k["attention"]["missing"] == 1
    assert k["attention"]["value"] == 3
    assert 0 < k["evidence"]["value"] <= k["evidence"]["of"]
    assert all(v["how"] for v in k.values())
    kinds = {(a["sku"], a["field_path"], a["kind"]) for a in d["attention"]}
    assert ("P-100", "materials", "conflict") in kinds and ("V-200", "mass", "conflict") in kinds
    assert ("F-300", "country_of_origin", "missing") in kinds
    # conflicts are listed before missing fields, which come before plain "needs review" rows
    assert [a["kind"] for a in d["attention"]][:2] == ["conflict", "conflict"]
    assert all(a["product_id"] for a in d["attention"])
    assert [f["stage"] for f in d["funnel"]][0] == "Documents" and d["funnel"][0]["value"] == 7
    assert d["latest_pipeline"]["status"] in ("succeeded", "partial") and d["latest_pipeline"]["elapsed_seconds"] is not None
    assert d["latest_export"] is None
    assert any(a["action"] == "pipeline.start" for a in d["activity"])


def test_dashboard_empty_workspace(fresh):
    d = fresh.get("/api/v1/dashboard").json()
    assert d["kpis"]["products"]["value"] == 0 and d["attention"] == [] and d["latest_pipeline"] is None


def test_pipeline_work_summary_and_review_is_reflected(demo):
    c, prods, load = demo
    s = c.get(f"/api/v1/pipelines/{load['pipeline_id']}/summary").json()
    assert s["documents_total"] == 7 and s["documents_parsed"] == 7 and s["documents_irrelevant"] == 1
    assert s["elapsed_seconds"] is not None and s["elapsed_seconds"] >= 0
    assert s["current"]["fields_in_conflict"] == 2 and s["current"]["fields_missing_required"] == 1 and s["current"]["fields_reviewed"] == 0
    assert s["at_pipeline_end"]["fields_in_conflict"] == 2
    assert s["current"]["fields_with_evidence"] > 0 and s["candidates_created"] > 0 and s["ocr_lines"] > 0
    assert "hour" not in str(s).lower() and "$" not in str(s)
    pid = prods["P-100"]["id"]
    detail = c.get(f"/api/v1/products/{pid}").json()
    mat = next(f for f in detail["fields"] if f["field_path"] == "materials")
    pdf = next(x for x in mat["candidates"] if x["document_name"] == "northbridge-spec-sheet.pdf")
    r = c.patch(f"/api/v1/products/{pid}/fields/materials", json={"selected_candidate_id": pdf["id"], "reason": "PDF is the controlled document",
                                                                  "expected_version": detail["version"]})
    assert r.status_code == 200, r.text
    s2 = c.get(f"/api/v1/pipelines/{load['pipeline_id']}/summary").json()
    assert s2["current"]["fields_reviewed"] == 1 and s2["current"]["fields_in_conflict"] == 1
    assert s2["at_pipeline_end"]["fields_in_conflict"] == 2  # the run's own record does not change


def test_readiness_report_json_and_html(demo):
    c, prods, _ = demo
    pid = prods["P-100"]["id"]
    detail = c.get(f"/api/v1/products/{pid}").json()
    mat = next(f for f in detail["fields"] if f["field_path"] == "materials")
    pdf = next(x for x in mat["candidates"] if x["document_name"] == "northbridge-spec-sheet.pdf")
    c.login("reviewer")
    assert c.patch(f"/api/v1/products/{pid}/fields/materials", json={"selected_candidate_id": pdf["id"], "reason": "Spec sheet <controlled> copy",
                                                                     "expected_version": detail["version"]}).status_code == 200
    rep = c.get(f"/api/v1/products/{pid}/report").json()
    f = next(x for x in rep["fields"] if x["field_path"] == "materials")
    assert f["status"] == "reviewed" and f["reviewer"]["name"].startswith("Rosa") and f["reviewer"]["reason"] == "Spec sheet <controlled> copy"
    assert f["sources"] and f["sources"][0]["document"] == "northbridge-spec-sheet.pdf" and f["sources"][0]["anchor"].startswith("page")
    assert rep["rules_applicable"] == rep["readiness"]["applicable_required"] and rep["rules_passed"] == rep["readiness"]["passed_required"]
    assert rep["export"] is None and len(rep["report_sha256"]) == 64
    f300 = c.get(f"/api/v1/products/{prods['F-300']['id']}/report").json()
    assert "country_of_origin" in f300["missing"]
    # export, then the report names the export hash
    ver = c.get(f"/api/v1/products/{pid}").json()["version"]
    e = c.post("/api/v1/exports", json={"product_ids": [pid], "format": "csv", "draft": True, "expected_versions": {pid: ver}}).json()
    exp = c.get(f"/api/v1/exports/{e['export_id']}").json()
    rep2 = c.get(f"/api/v1/products/{pid}/report").json()
    assert rep2["export"]["sha256"] == exp["sha256"]
    h = c.get(f"/api/v1/products/{pid}/report.html")
    assert h.status_code == 200 and h.headers["content-type"].startswith("text/html")
    assert "attachment" in h.headers["content-disposition"] and "P-100" in h.headers["content-disposition"]
    assert "Spec sheet &lt;controlled&gt; copy" in h.text and "<controlled>" not in h.text
    assert exp["sha256"] in h.text and "@media print" in h.text


def test_report_is_tenant_scoped(demo, client):
    c, prods, _ = demo
    pid = prods["P-100"]["id"]
    c.login("other_tenant_owner")
    assert c.get(f"/api/v1/products/{pid}/report").status_code == 404
    assert c.get(f"/api/v1/products/{pid}/report.html").status_code == 404


def test_full_graph_has_fields_documents_and_conflicts(demo):
    c, prods, _ = demo
    g = c.get("/api/v1/graph/full").json()
    types = {n["type"] for n in g["nodes"]}
    assert {"product", "source", "issue"} <= types
    ids = {n["id"] for n in g["nodes"]}
    assert all(e["source"] in ids and e["target"] in ids for e in g["edges"])
    conflicts = [e for e in g["edges"] if e["type"] == "contradicts"]
    assert {e["field_path"] for e in conflicts} == {"materials", "mass"}
    assert any(e["type"] == "extracted_from" and e["source"].startswith("field:") for e in g["edges"])


def test_ocr_lines_below_threshold_are_reported_as_dropped():
    class FakeEngine:
        def __call__(self, image):
            box = [[0, 0], [10, 0], [10, 5], [0, 5]]
            return [(box, "Material: brass", 0.95), (box, "smudge", 0.31), (box, "x", 0.99)], None

    dropped: list = []
    kept = worker._ocr_lines(FakeEngine(), None, 1, dropped=dropped)
    assert [k["text"] for k in kept] == ["Material: brass"]
    assert {d["text"] for d in dropped} == {"smudge", "x"}
    assert next(d for d in dropped if d["text"] == "smudge")["reason"].startswith("confidence below")


def _label_photo() -> bytes:
    im = Image.new("RGB", (900, 360), "white")
    dr = ImageDraw.Draw(im)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 34)
    except OSError:
        font = ImageFont.load_default()
    for i, line in enumerate(["SKU: F-300", "Material: Ductile iron", "Net weight: 1.2 kg"]):
        dr.text((40, 40 + i * 90), line, fill="black", font=font)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_scanner_photo_goes_through_upload_and_pipeline_ocr(demo):
    c, prods, _ = demo
    r = c.post("/api/v1/documents", files={"files": ("camera-scan.jpg", _label_photo(), "image/jpeg")})
    assert r.status_code == 201, r.text
    doc = r.json()["items"][0]
    man = c.get("/api/v1/workspace/settings").json()["manufacturers"][0]["id"]
    j = c.post("/api/v1/pipelines", json={"document_ids": [doc["id"]], "manufacturer_id": man})
    assert j.status_code == 202, j.text
    o = c.get(f"/api/v1/documents/{doc['id']}/ocr").json()
    assert o["ocr_ran"] is True and o["kept"], o
    assert all(line["bbox"] and line["confidence"] is not None and line["confidence"] >= o["min_confidence"] for line in o["kept"])
    assert isinstance(o["dropped"], list)
    assert any("F-300" in line["text"] for line in o["kept"])
    fields = {x["field_path"] for x in o["extracted"]}
    assert "materials" in fields and all(x["sku"] == "F-300" and x["quote"] for x in o["extracted"])
    # the field's evidence line is marked on the kept line it came from
    assert any(line["fields"] for line in o["kept"])


def test_scanner_requires_upload_role(demo, client):
    c, _, _ = demo
    c.login("reviewer")
    r = c.post("/api/v1/documents", files={"files": ("camera-scan.jpg", _label_photo(), "image/jpeg")})
    assert r.status_code == 403
