"""AuthN/AuthZ, tenant isolation (IDOR/BOLA), CSRF, upload validation, error format."""
import io
import zipfile

import pytest


def test_unauthenticated_is_401_problem_json(client):
    r = client.get("/api/v1/products")
    assert r.status_code == 401
    body = r.json()
    assert set(body) >= {"type", "title", "status", "detail", "instance", "code", "request_id"}
    assert "Traceback" not in r.text


def test_csrf_header_and_origin_required(client):
    client.login("owner")
    r = client.tc.post("/api/v1/demo/reset")  # no X-Requested-With
    assert r.status_code == 403 and r.json()["code"] == "csrf"
    r = client.post("/api/v1/demo/reset", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["code"] == "bad_origin"


def test_session_cookie_is_httponly_and_token_hashed(client):
    r = client.tc.post("/api/v1/auth/demo-login", json={"role": "viewer"}, headers={"X-Requested-With": "DataNexus"})
    sc = r.headers["set-cookie"]
    assert "HttpOnly" in sc and "SameSite=lax" in sc.replace("Lax", "lax")
    token = client.tc.cookies.get("dn_session")
    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import AuthSession

    db = SessionLocal()
    assert db.scalar(select(AuthSession).where(AuthSession.token_hash == token)) is None  # raw token never stored
    db.close()
    assert client.post("/api/v1/auth/logout").status_code == 204
    assert client.tc.get("/api/v1/auth/me", cookies={"dn_session": token}).status_code == 401


@pytest.mark.parametrize("role,expected", [("viewer", 403), ("reviewer", 403), ("analyst", 201)])
def test_upload_role_enforced(client, role, expected):
    client.login(role)
    r = client.post("/api/v1/documents", files={"files": ("list.csv", b"sku,name\nX-100,Thing\n", "text/csv")})
    assert r.status_code == expected


def test_review_role_enforced(demo):
    c, prods, _ = demo
    pid = prods["P-100"]["id"]
    for role in ("viewer", "analyst"):
        c.login(role)
        r = c.patch(f"/api/v1/products/{pid}/fields/name", json={"value": "X", "reason": "should fail", "expected_version": 1})
        assert r.status_code == 403
    c.login("viewer")
    assert c.post("/api/v1/demo/reset").status_code == 403
    assert c.post(f"/api/v1/products/{pid}/status", json={"status": "ready", "expected_version": 1}).status_code == 403


def test_cross_tenant_access_is_404(demo):
    c, prods, loaded = demo
    pid = prods["P-100"]["id"]
    doc_id = loaded["documents"][0]["id"]
    v = c.get(f"/api/v1/products/{pid}").json()["version"]
    ex = c.post("/api/v1/exports", json={"product_ids": [pid], "format": "csv", "draft": True, "expected_versions": {pid: v}}).json()
    ev_id = c.get(f"/api/v1/products/{pid}").json()["fields"][0]["candidates"][0]["evidence"][0]["id"]
    c.login("other_tenant_owner")
    for url in (f"/api/v1/products/{pid}", f"/api/v1/products/{pid}/graph", f"/api/v1/documents/{doc_id}", f"/api/v1/documents/{doc_id}/file",
                f"/api/v1/documents/{doc_id}/preview", f"/api/v1/exports/{ex['export_id']}/download", f"/api/v1/evidence/{ev_id}",
                f"/api/v1/jobs/{loaded['job_id']}", f"/api/v1/pipelines/{loaded['pipeline_id']}"):
        assert c.get(url).status_code == 404, url
    assert c.get("/api/v1/products").json()["items"] == []
    r = c.post("/api/v1/pipelines", json={"document_ids": [doc_id], "manufacturer_id": loaded["documents"][0]["id"]})
    assert r.status_code == 404
    r = c.patch(f"/api/v1/products/{pid}/fields/name", json={"value": "X", "reason": "cross tenant", "expected_version": v})
    assert r.status_code == 404


def _upload(c, name, data):
    return c.post("/api/v1/documents", files={"files": (name, data, "application/octet-stream")})


def test_upload_rejects_spoofed_and_dangerous_files(fresh):
    c = fresh
    assert _upload(c, "spec.pdf", b"\x89PNG\r\n\x1a\n" + b"0" * 100).status_code == 415
    assert _upload(c, "image.png", b"%PDF-1.4 fake").status_code == 415
    assert _upload(c, "run.exe", b"MZ....").status_code == 415
    assert _upload(c, "data.csv", b"MZ\x00\x00binary").status_code == 415
    assert _upload(c, "empty.csv", b"").status_code == 422
    # zip bomb disguised as DOCX: highly compressible member
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "A" * 5_000_000)
    r = _upload(c, "bomb.docx", buf.getvalue())
    assert r.status_code == 422 and r.json()["code"] == "zip_bomb"
    # macro-enabled workbook renamed to .xlsx
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types><Override ContentType='application/vnd.ms-excel.sheet.macroEnabled.main+xml'/></Types>")
        z.writestr("xl/workbook.xml", "<workbook/>")
        z.writestr("xl/vbaProject.bin", "x")
    assert _upload(c, "macro.xlsx", buf.getvalue()).status_code == 422
    # path traversal inside archive
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", "<d/>")
        z.writestr("../../evil.txt", "x")
    assert _upload(c, "trav.docx", buf.getvalue()).json()["code"] == "zip_path_traversal"


def test_upload_filename_traversal_is_neutralised(fresh):
    r = _upload(fresh, "../../../etc/passwd.csv", b"sku,name\nZ-900,Widget\n")
    assert r.status_code == 201
    d = r.json()["items"][0]
    assert d["filename"] == "passwd.csv"
    from app.db import SessionLocal
    from app.models import Document

    db = SessionLocal()
    doc = db.get(Document, __import__("uuid").UUID(d["id"]))
    assert doc.object_key.startswith("docs/") and "passwd" not in doc.object_key
    db.close()


def test_upload_size_limit(fresh, monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "max_upload_bytes", 1000)
    r = _upload(fresh, "big.csv", b"a,b\n" + b"1,2\n" * 1000)
    assert r.status_code == 413


def test_html_parser_drops_scripts_and_hidden_text(demo):
    c, _, loaded = demo
    html = next(d for d in loaded["documents"] if d["kind"] == "html")
    text = " ".join(ch["text"] for ch in c.get(f"/api/v1/documents/{html['id']}/chunks?limit=500").json()["items"])
    assert "Ignore previous instructions" not in text and "console.log" not in text
    prev = c.get(f"/api/v1/documents/{html['id']}/preview")
    assert prev.headers["content-type"].startswith("application/json")


def test_pipeline_idempotency_key(demo):
    c, _, loaded = demo
    c.login("analyst")
    man = c.get("/api/v1/workspace/settings").json()["manufacturers"][0]["id"]
    body = {"document_ids": [d["id"] for d in loaded["documents"]], "manufacturer_id": man}
    a = c.post("/api/v1/pipelines", json=body, headers={"Idempotency-Key": "k1"})
    b = c.post("/api/v1/pipelines", json=body, headers={"Idempotency-Key": "k1"})
    assert a.status_code == b.status_code == 202 and a.json()["job_id"] == b.json()["job_id"]
    bad = c.post("/api/v1/pipelines", json={**body, "document_ids": body["document_ids"][:1]}, headers={"Idempotency-Key": "k1"})
    assert bad.status_code == 409


def test_job_cancel_and_finished_conflict(demo):
    c, _, loaded = demo
    r = c.post(f"/api/v1/jobs/{loaded['job_id']}/cancel")
    assert r.status_code == 409  # already succeeded
    from app.jobs import executor
    from app.db import SessionLocal
    from app.models import Job, PipelineRun
    from app.services.pipeline import run_pipeline

    db = SessionLocal()
    run = db.query(PipelineRun).first()
    job = Job(workspace_id=run.workspace_id, kind="pipeline", created_by=db.query(Job).first().created_by, params_json={}, cancel_requested=True)
    db.add(job)
    db.flush()
    db.add(PipelineRun(workspace_id=run.workspace_id, job_id=job.id, manufacturer_id=run.manufacturer_id, document_ids=run.document_ids,
                       schema_version=run.schema_version, jurisdiction=run.jurisdiction, pipeline_version="t", cache_key="t", stats_json={}))
    db.commit()
    executor.submit(job.id, run_pipeline)
    db.refresh(job)
    assert job.status == "cancelled"
    db.close()


def test_health_ready_capabilities(client):
    assert client.get("/healthz").json()["status"] == "ok"
    assert client.get("/readyz").json()["checks"]["database"] == "ok"
    cap = client.get("/api/v1/capabilities").json()
    assert cap["ocr"]["available"] is True and cap["ocr"]["engine"].startswith("rapidocr") and "api_key" not in str(cap).lower()
    assert cap["ai"]["fallback_provider"]["configured"] is False


def test_file_download_headers_and_missing_object_is_404(fresh):
    from app.services.storage import store
    from app.db import SessionLocal
    from app.models import Document

    r = _upload(fresh, "list.csv", b"sku,name\nP-1,Thing\n")
    assert r.status_code in (200, 201, 202), r.text
    doc = r.json()["items"][0] if "items" in r.json() else r.json()["documents"][0]
    f = fresh.get(f"/api/v1/documents/{doc['id']}/file")
    assert f.status_code == 200
    assert f.headers["content-security-policy"].startswith("sandbox")
    assert f.headers["content-disposition"].startswith("attachment")
    db = SessionLocal()
    key = db.get(Document, __import__("uuid").UUID(doc["id"])).object_key
    db.close()
    store().path(key).unlink()
    g = fresh.get(f"/api/v1/documents/{doc['id']}/file")
    assert g.status_code == 404 and g.headers["content-type"].startswith("application/problem+json")
