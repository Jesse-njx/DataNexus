"""Review with optimistic concurrency, readiness changes, ready gating, real exports, CSV injection, row counts."""
import csv
import io
import json
import zipfile

from sqlalchemy import func, select

from app.db import SessionLocal
from app.models import AuditLog, Product
from app.services.exports import csv_safe


def field(detail, fp):
    return next(f for f in detail["fields"] if f["field_path"] == fp)


def detail(c, pid):
    return c.get(f"/api/v1/products/{pid}").json()


def resolve_all(c, pid):
    """Reviewer confirms every populated required field (selecting the HTML/PDF candidate on conflicts)."""
    d = detail(c, pid)
    for fp in ("name", "materials", "mass", "country_of_origin", "dimensions.length", "dimensions.width", "dimensions.height", "dimensions.diameter"):
        f = field(d, fp)
        if f["status"] in ("missing", "reviewed"):
            continue
        cand = next(x for x in f["candidates"] if x["document_kind"] != "csv") if f["status"] == "conflict" else f["candidates"][0]
        r = c.patch(f"/api/v1/products/{pid}/fields/{fp}", json={"selected_candidate_id": cand["id"], "reason": "Matches the signed data sheet", "expected_version": d["version"]})
        assert r.status_code == 200, r.text
        d = detail(c, pid)
    return d


def test_review_conflict_changes_readiness_and_keeps_history(demo):
    c, prods, _ = demo
    c.login("reviewer")
    pid = prods["P-100"]["id"]
    d = detail(c, pid)
    before = d["readiness"]
    mat = field(d, "materials")
    ss = next(x for x in mat["candidates"] if x["document_kind"] == "pdf")
    r = c.patch(f"/api/v1/products/{pid}/fields/materials", json={"selected_candidate_id": ss["id"], "reason": "PDF data sheet is the controlled document", "expected_version": d["version"]})
    assert r.status_code == 200, r.text
    assert r.json()["version"] == d["version"] + 1
    d2 = detail(c, pid)
    after = d2["readiness"]
    assert after["passed_required"] > before["passed_required"]
    assert "NO-CONFLICT" not in after["failed_rules"]
    m2 = field(d2, "materials")
    assert m2["status"] == "reviewed" and m2["had_conflict"] and len(m2["candidates"]) == 3  # originals preserved
    assert m2["revision"]["reason"].startswith("PDF data sheet") and m2["revision"]["previous_value"] is None
    db = SessionLocal()
    assert db.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.action == "product.field_review")) >= 1
    db.close()


def test_stale_version_conflict_and_precondition(demo):
    c, prods, _ = demo
    c.login("reviewer")
    pid = prods["V-200"]["id"]
    d = detail(c, pid)
    cand = field(d, "mass")["candidates"][0]
    body = {"selected_candidate_id": cand["id"], "reason": "Weighed sample unit"}
    assert c.patch(f"/api/v1/products/{pid}/fields/mass", json=body).status_code == 428
    ok = c.patch(f"/api/v1/products/{pid}/fields/mass", json=body, headers={"If-Match": f'W/"{d["version"]}"'})
    assert ok.status_code == 200
    stale = c.patch(f"/api/v1/products/{pid}/fields/mass", json={**body, "expected_version": d["version"]})
    assert stale.status_code == 409 and stale.json()["code"] == "version_conflict"
    assert stale.headers["content-type"].startswith("application/problem+json")


def test_review_input_validation(demo):
    c, prods, _ = demo
    c.login("reviewer")
    pid = prods["F-300"]["id"]
    v = detail(c, pid)["version"]
    assert c.patch(f"/api/v1/products/{pid}/fields/not_a_field", json={"value": "x", "reason": "because", "expected_version": v}).status_code == 422
    assert c.patch(f"/api/v1/products/{pid}/fields/country_of_origin", json={"value": "Atlantis", "reason": "because", "expected_version": v}).status_code == 422
    assert c.patch(f"/api/v1/products/{pid}/fields/country_of_origin", json={"value": "Canada", "reason": "no", "expected_version": v}).status_code == 422
    other = detail(c, prods["P-100"]["id"])
    foreign = field(other, "name")["candidates"][0]["id"]
    assert c.patch(f"/api/v1/products/{pid}/fields/name", json={"selected_candidate_id": foreign, "reason": "wrong product", "expected_version": v}).status_code == 422
    r = c.patch(f"/api/v1/products/{pid}/fields/country_of_origin", json={"value": "Canada", "reason": "Confirmed with plant manager by phone", "expected_version": v})
    assert r.status_code == 200 and r.json()["value"]["value"] == "CA"


def test_ready_gate_and_exports(demo):
    c, prods, _ = demo
    c.login("reviewer")
    pid = prods["P-100"]["id"]
    d = detail(c, pid)
    r = c.post(f"/api/v1/products/{pid}/status", json={"status": "ready", "expected_version": d["version"]})
    assert r.status_code == 409 and r.json()["code"] == "not_ready"
    ids = [p["id"] for p in prods.values()]
    vers = {p["id"]: detail(c, p["id"])["version"] for p in prods.values()}
    r = c.post("/api/v1/exports", json={"product_ids": ids, "format": "csv", "draft": False, "expected_versions": vers})
    assert r.status_code == 409 and r.json()["code"] == "not_ready"
    # draft export works, carries a warning and matches DB row count
    r = c.post("/api/v1/exports", json={"product_ids": ids, "format": "csv", "draft": True, "expected_versions": vers}, headers={"Idempotency-Key": "exp-1"})
    assert r.status_code == 202
    ex = c.get(f"/api/v1/exports/{r.json()['export_id']}").json()
    assert ex["status"] == "succeeded" and ex["draft"]
    dl = c.get(ex["download_url"])
    assert dl.status_code == 200 and dl.headers["x-content-sha256"] == ex["sha256"]
    text = dl.text
    assert "DRAFT EXPORT" in text.splitlines()[0]
    rows = list(csv.reader(io.StringIO(text)))
    data = [r for r in rows if r and not r[0].startswith(("#", "'#")) and r[0] != "sku"]
    db = SessionLocal()
    assert len(data) == db.scalar(select(func.count()).select_from(Product)) == ex["row_count"] == 3
    db.close()
    assert any("schema_version=" in r[0] for r in rows[:2])
    # replay of the same Idempotency-Key returns the same job; different body -> 409
    r2 = c.post("/api/v1/exports", json={"product_ids": ids, "format": "csv", "draft": True, "expected_versions": vers}, headers={"Idempotency-Key": "exp-1"})
    assert r2.json()["job_id"] == r.json()["job_id"]
    r3 = c.post("/api/v1/exports", json={"product_ids": ids, "format": "json", "draft": True, "expected_versions": vers}, headers={"Idempotency-Key": "exp-1"})
    assert r3.status_code == 409
    # stale expected version
    r4 = c.post("/api/v1/exports", json={"product_ids": ids, "format": "json", "draft": True, "expected_versions": {k: v - 1 if v > 1 else 99 for k, v in vers.items()}})
    assert r4.status_code == 409

    # full review of P-100 -> ready -> non-draft JSON + audit ZIP
    d = resolve_all(c, pid)
    assert d["readiness"]["failed_rules"] == [], d["readiness"]
    r = c.post(f"/api/v1/products/{pid}/status", json={"status": "ready", "expected_version": d["version"]})
    assert r.status_code == 200 and r.json()["status"] == "ready"
    v = r.json()["version"]
    r = c.post("/api/v1/exports", json={"product_ids": [pid], "format": "json", "draft": False, "expected_versions": {pid: v}})
    ex = c.get(f"/api/v1/exports/{r.json()['export_id']}").json()
    doc = json.loads(c.get(ex["download_url"]).content)
    assert doc["draft"] is False and doc["warning"] is None and doc["schema_version"] and doc["records_sha256"]
    rec = doc["records"][0]
    assert rec["review_status"] == "reviewed" and rec["source_refs"]
    assert rec["fields"]["materials"]["value"]["value"][0] == {"name": "stainless steel", "grade": "316"}
    assert rec["fields"]["country_of_origin"]["evidence"][0]["document_sha256"]
    r = c.post("/api/v1/exports", json={"product_ids": [pid], "format": "zip", "draft": False, "expected_versions": {pid: v}})
    ex = c.get(f"/api/v1/exports/{r.json()['export_id']}").json()
    zf = zipfile.ZipFile(io.BytesIO(c.get(ex["download_url"]).content))
    assert {"products.json", "products.csv", "evidence.json", "validation.json", "manifest.json", "README.txt"} <= set(zf.namelist())
    manifest = json.loads(zf.read("manifest.json"))
    import hashlib

    for n, meta in manifest["files"].items():
        assert hashlib.sha256(zf.read(n)).hexdigest() == meta["sha256"]


def test_csv_formula_injection_is_neutralised(demo):
    assert csv_safe("=1+2") == "'=1+2" and csv_safe("+SUM(A1)") == "'+SUM(A1)" and csv_safe("@x") == "'@x" and csv_safe("-2") == "'-2"
    assert csv_safe("Pump") == "Pump"
    c, prods, _ = demo
    c.login("reviewer")
    pid = prods["F-300"]["id"]
    v = detail(c, pid)["version"]
    payload = "=HYPERLINK(\"http://evil.example\",\"x\")"
    r = c.patch(f"/api/v1/products/{pid}/fields/name", json={"value": payload, "reason": "injection test value", "expected_version": v})
    assert r.status_code == 200
    v = detail(c, pid)["version"]
    r = c.post("/api/v1/exports", json={"product_ids": [pid], "format": "csv", "draft": True, "expected_versions": {pid: v}})
    ex = c.get(f"/api/v1/exports/{r.json()['export_id']}").json()
    rows = list(csv.reader(io.StringIO(c.get(ex["download_url"]).text)))
    name_cells = [r[1] for r in rows if len(r) > 1 and r[0] == "F-300"]
    assert name_cells and name_cells[0].startswith("'=")


def test_classification_is_demo_schema_and_proposed(demo):
    c, prods, _ = demo
    c.login("analyst")
    r = c.post(f"/api/v1/products/{prods['V-200']['id']}/classification/propose")
    assert r.status_code == 200
    items = r.json()["items"]
    assert items and all(i["code"].startswith("DEMO-") and i["status"] == "proposed" and i["is_demo_schema"] for i in items)
    assert r.json()["reference_url"].startswith("https://www.cbsa-asfc.gc.ca/")
    assert items[0]["evidence_ids"]
