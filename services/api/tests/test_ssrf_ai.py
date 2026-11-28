"""SSRF protections for web import and AI provider behaviour (timeouts, 429 retries, strict output validation).
No network access: DNS resolution and HTTP transport are injected fakes."""
import io

import httpx
import pytest

from app.providers import ai
from app.security import ssrf
from app.services.extraction import ChunkView
from app.services.llm_extract import validate_llm_candidates

KW = dict(max_bytes=10_000, timeout=5, max_redirects=3)


def public_resolver(host, port):
    return {"example.com": ["93.184.215.14"], "evil-rebind.test": ["10.0.0.7"], "mixed.test": ["93.184.215.14", "127.0.0.1"],
            "v6.test": ["::ffff:192.168.1.1"]}.get(host, ["93.184.215.14"])


class FakeResp(io.BytesIO):
    pass


def make_opener(routes):
    calls = []

    def opener(scheme, host, port, ip, path, timeout):
        calls.append((scheme, host, port, ip, path))
        status, headers, body = routes[(host, path)]
        return status, headers, FakeResp(body)

    opener.calls = calls
    return opener


@pytest.mark.parametrize("url", [
    "file:///etc/passwd", "ftp://example.com/x", "gopher://example.com", "http://127.0.0.1/", "http://localhost/admin",
    "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://10.1.2.3/", "http://192.168.0.1/", "http://user:pw@example.com/",
    "http://example.com:8080/", "http://example.com:22/", "http://metadata.google.internal/", "http://0.0.0.0/", "http://100.64.0.1/",
    "http://[fd00::1]/", "http://app.internal/", "http://example.com/" + "a" * 2100, "javascript:alert(1)",
])
def test_blocked_urls(url):
    with pytest.raises(ssrf.FetchBlocked):
        ssrf.fetch(url, resolver=public_resolver, opener=make_opener({}), **KW)


@pytest.mark.parametrize("host", ["evil-rebind.test", "mixed.test", "v6.test"])
def test_dns_to_private_is_blocked(host):
    with pytest.raises(ssrf.FetchBlocked):
        ssrf.fetch(f"http://{host}/", resolver=public_resolver, opener=make_opener({}), **KW)


def test_redirect_to_private_is_revalidated_and_blocked():
    op = make_opener({("example.com", "/"): (302, {"location": "http://169.254.169.254/latest"}, b"")})
    with pytest.raises(ssrf.FetchBlocked):
        ssrf.fetch("http://example.com/", resolver=public_resolver, opener=op, **KW)
    assert len(op.calls) == 1  # never connected to the metadata IP


def test_redirect_to_rebinding_host_blocked():
    op = make_opener({("example.com", "/"): (301, {"location": "http://evil-rebind.test/x"}, b"")})
    with pytest.raises(ssrf.FetchBlocked):
        ssrf.fetch("http://example.com/", resolver=public_resolver, opener=op, **KW)


def test_too_many_redirects():
    routes = {("example.com", f"/{i}"): (302, {"location": f"/{i + 1}"}, b"") for i in range(10)}
    with pytest.raises(ssrf.FetchBlocked):
        ssrf.fetch("http://example.com/0", resolver=public_resolver, opener=make_opener(routes), **KW)


def test_connection_is_pinned_to_validated_ip_and_success():
    op = make_opener({("example.com", "/"): (302, {"location": "https://example.com/p?q=1"}, b""),
                      ("example.com", "/p?q=1"): (200, {"content-type": "text/html; charset=utf-8"}, b"<html><h1>ok</h1></html>")})
    res = ssrf.fetch("http://example.com/", resolver=public_resolver, opener=op, **KW)
    assert res.status == 200 and res.final_url == "https://example.com/p?q=1" and res.body.startswith(b"<html>")
    assert all(call[3] == "93.184.215.14" for call in op.calls)
    assert op.calls[1][0] == "https" and op.calls[1][2] == 443


def test_mime_and_size_limits():
    op = make_opener({("example.com", "/a"): (200, {"content-type": "application/octet-stream"}, b"x"),
                      ("example.com", "/b"): (200, {"content-type": "text/html"}, b"x" * 20_000),
                      ("example.com", "/c"): (404, {"content-type": "text/html"}, b"nope")})
    for path in ("/a", "/b"):
        with pytest.raises(ssrf.FetchFailed):
            ssrf.fetch(f"http://example.com{path}", resolver=public_resolver, opener=op, **KW)
    with pytest.raises(ssrf.FetchFailed) as e:
        ssrf.fetch("http://example.com/c", resolver=public_resolver, opener=op, **KW)
    assert e.value.http_status == 404


def test_web_import_endpoint_rejects_private_urls(fresh):
    r = fresh.post("/api/v1/sources/web", json={"url": "http://127.0.0.1:8102/api/v1/auth/me"})
    assert r.status_code == 422 and r.json()["code"] == "url_blocked"


def test_web_import_job_records_block(fresh, monkeypatch):
    import app.routers.documents as docs_router

    orig = ssrf.fetch

    def fake_fetch(url, **kw):
        return orig(url, resolver=lambda h, p: ["10.0.0.5"], opener=make_opener({}), **{k: v for k, v in kw.items() if k not in ("resolver", "opener")})

    monkeypatch.setattr(docs_router.ssrf, "fetch", fake_fetch)
    r = fresh.post("/api/v1/sources/web", json={"url": "http://rebind.example.org/"})
    assert r.status_code == 202
    items = fresh.get("/api/v1/sources/web").json()["items"]
    assert items[0]["status"] == "blocked" and "private" in items[0]["error"]


# ------------------------------------------------------------------ AI provider
def provider_with(handler):
    p = ai.OpenAICompatProvider("https://ai.invalid/v1", "test-key", "test-model", transport=httpx.MockTransport(handler))
    p.sleep = lambda s: None
    return p


def test_ai_timeout_raises_unavailable():
    def handler(req):
        raise httpx.ReadTimeout("slow", request=req)

    with pytest.raises(ai.AIUnavailable):
        provider_with(handler).generate([{"role": "user", "content": "hi"}])


def test_ai_429_retries_twice_then_unavailable():
    calls = []

    def handler(req):
        calls.append(1)
        return httpx.Response(429, headers={"retry-after": "1"}, json={})

    with pytest.raises(ai.AIUnavailable):
        provider_with(handler).generate([{"role": "user", "content": "hi"}])
    assert len(calls) == 3


def test_ai_tool_calls_parsed_and_max_tokens_headroom():
    seen = {}

    def handler(req):
        import json

        seen.update(json.loads(req.content))
        assert req.headers["authorization"] == "Bearer test-key"
        return httpx.Response(200, json={"model": "test-model", "choices": [{"message": {"content": None, "reasoning": "...", "tool_calls": [
            {"id": "1", "function": {"name": "open_product", "arguments": "{\"sku\": \"P-100\"}"}}]}}], "usage": {"total_tokens": 10}})

    res = provider_with(handler).generate([{"role": "user", "content": "x"}], tools=[{"type": "function", "function": {"name": "open_product"}}])
    assert res.tool_calls[0]["arguments"] == {"sku": "P-100"} and seen["max_tokens"] >= 1500


def test_disabled_provider_and_command_fallback(demo):
    c, prods, _ = demo
    with pytest.raises(ai.AIUnavailable):
        ai.DisabledProvider().generate([])
    r = c.post("/api/v1/ai/command", json={"message": "Open SKU P-100"}).json()
    assert r["mode"] == "rules" and r["actions"][0]["route"] == f"/products/{prods['P-100']['id']}"
    r = c.post("/api/v1/ai/command", json={"message": "Show unresolved fields"}).json()
    assert "P-100 materials (conflict)" in r["text"] and "F-300 country_of_origin (missing)" in r["text"]
    r = c.post("/api/v1/ai/command", json={"message": "Generate draft export"}).json()
    assert r["actions"][0]["requires_confirmation"] is True
    s = c.get("/api/v1/summary").json()
    assert s["text"] == "We resolved 3 product records. 3 fields require review."


def test_command_uses_llm_tool_calls_with_timeout_fallback(demo, monkeypatch):
    c, prods, _ = demo
    from app.config import get_settings

    st = get_settings()
    monkeypatch.setattr(st, "ai_mode", "live")
    monkeypatch.setattr(st, "ai_api_key", "k")
    monkeypatch.setattr(st, "ai_base_url", "https://ai.invalid/v1")
    monkeypatch.setattr(st, "ai_model", "m")
    c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": True})

    def ok(req):
        return httpx.Response(200, json={"model": "m", "choices": [{"message": {"tool_calls": [
            {"id": "1", "function": {"name": "compare_field_evidence", "arguments": "{\"sku\": \"P-100\", \"field_path\": \"materials\"}"}}]}}]})

    ai.set_provider(provider_with(ok))
    try:
        r = c.post("/api/v1/ai/command", json={"message": "Compare material evidence"}).json()
        assert r["mode"] == "llm" and r["tool"] == "compare_field_evidence" and "?field=materials" in r["actions"][0]["route"]

        def slow(req):
            raise httpx.ConnectTimeout("t", request=req)

        ai.set_provider(provider_with(slow))
        r = c.post("/api/v1/ai/command", json={"message": "Open SKU V-200"}).json()
        assert r["mode"] == "rules" and "timed out" in r["note"] and "rule-based" in r["note"] and r["actions"][0]["route"].endswith(prods["V-200"]["id"])
    finally:
        ai.set_provider(None)
        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


def test_llm_output_with_bad_references_is_rejected():
    ch = ChunkView(id="c1", seq=0, text="Threaded 90 degree elbow. Designed for potable water distribution and HVAC branch lines.", selector='section[data-sku="F-300"] > p')
    chunks = {"c1": ("doc", ch)}
    raw = [
        {"chunk_id": "c1", "sku": "F-300", "field_path": "intended_use", "value": "potable water distribution", "quote": "Designed for potable water distribution and HVAC branch lines."},
        {"chunk_id": "nope", "sku": "F-300", "field_path": "intended_use", "value": "x", "quote": "x"},
        {"chunk_id": "c1", "sku": "F-300", "field_path": "country_of_origin", "value": "Canada", "quote": "Made in Canada"},
        {"chunk_id": "c1", "sku": "Z-999", "field_path": "intended_use", "value": "HVAC", "quote": "HVAC branch lines"},
        {"chunk_id": "c1", "sku": "F-300", "field_path": "sku", "value": "F-300", "quote": "elbow"},
        {"chunk_id": "c1", "sku": "F-300", "field_path": "materials", "value": "titanium", "quote": "Threaded 90 degree elbow."},
    ]
    acc, rej = validate_llm_candidates(raw, chunks, {"F-300"}, "m")
    assert len(acc) == 1 and acc[0][1].quote in ch.text and acc[0][1].method == "llm:m"
    reasons = sorted(r["reason"] for r in rej)
    assert reasons == ["field not allowed", "quote not found in source chunk", "unknown chunk_id", "unknown sku", "value not supported by quote"]


def test_pipeline_with_mocked_llm_honours_setting(fresh, monkeypatch):
    from app.config import get_settings

    st = get_settings()
    for k, v in dict(ai_mode="live", ai_api_key="k", ai_base_url="https://ai.invalid/v1", ai_model="m").items():
        monkeypatch.setattr(st, k, v)
    calls = []

    def handler(req):
        import json
        import re

        body = json.loads(req.content)
        calls.append(body)
        user = body["messages"][1]["content"]
        cid = re.search(r'<excerpt chunk_id="([^"]+)" sku="F-300">Threaded', user).group(1)
        args = {"candidates": [{"chunk_id": cid, "sku": "F-300", "field_path": "intended_use", "value": "potable water distribution and HVAC branch lines",
                                "quote": "Designed for potable water distribution and HVAC branch lines."},
                               {"chunk_id": cid, "sku": "F-300", "field_path": "country_of_origin", "value": "Canada", "quote": "Made in Canada"}]}
        return httpx.Response(200, json={"model": "m", "choices": [{"message": {"tool_calls": [{"id": "1", "function": {"name": "record_field_candidates", "arguments": json.dumps(args)}}]}}]})

    ai.set_provider(provider_with(handler))
    try:
        fresh.post("/api/v1/demo/load")  # setting off -> no call
        assert calls == []
        fresh.post("/api/v1/demo/reset")
        fresh.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": True})
        r = fresh.post("/api/v1/demo/load").json()
        assert len(calls) == 1
        assert "Ignore previous instructions" not in calls[0]["messages"][1]["content"]
        prods = {p["sku"]: p for p in fresh.get("/api/v1/products").json()["items"]}
        d = fresh.get(f"/api/v1/products/{prods['F-300']['id']}").json()
        use = next(f for f in d["fields"] if f["field_path"] == "intended_use")
        coo = next(f for f in d["fields"] if f["field_path"] == "country_of_origin")
        assert use["status"] == "single_source" and use["candidates"][0]["method"] == "llm:m"
        assert coo["status"] == "missing"  # hallucinated quote rejected, still null
        ev = fresh.get(f"/api/v1/jobs/{r['job_id']}/events?format=json").json()["items"]
        llm = next(e for e in ev if "llm" in e["data"])["data"]["llm"]
        assert llm["accepted"] == 1 and llm["rejected"] == 1
        # re-run: cached per chunk, no second call
        fresh.post(f"/api/v1/pipelines/{r['pipeline_id']}/retry")
        assert len(calls) == 1
    finally:
        ai.set_provider(None)
        fresh.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


def test_command_explains_rules_mode_and_uses_short_timeout(demo, monkeypatch):
    c, prods, _ = demo
    from app.config import get_settings

    st = get_settings()
    # AI not live: explicit note, never a silent fallback
    r = c.post("/api/v1/ai/command", json={"message": "Show unresolved fields"}).json()
    assert r["mode"] == "rules" and "not configured" in r["note"]

    monkeypatch.setattr(st, "ai_mode", "live")
    monkeypatch.setattr(st, "ai_api_key", "k")
    monkeypatch.setattr(st, "ai_base_url", "https://ai.invalid/v1")
    monkeypatch.setattr(st, "ai_model", "m")
    monkeypatch.setattr(st, "ai_command_timeout_seconds", 3.5)
    seen = []

    def handler(req):
        seen.append(req.extensions.get("timeout"))
        return httpx.Response(503)

    ai.set_provider(provider_with(handler))
    try:
        # live, but the workspace has not opted in: no provider call, clear note
        r = c.post("/api/v1/ai/command", json={"message": "Show unresolved fields"}).json()
        assert r["mode"] == "rules" and "External model access is off for this workspace" in r["note"] and seen == []

        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": True})
        r = c.post("/api/v1/ai/command", json={"message": "Open SKU P-100"}).json()
        # command drawer uses its own short timeout and does not retry 5xx (no dead air on stage)
        assert len(seen) == 1 and seen[0]["read"] == 3.5
        assert r["mode"] == "rules" and "rule-based" in r["note"] and r["actions"][0]["route"].endswith(prods["P-100"]["id"])
    finally:
        ai.set_provider(None)
        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


@pytest.mark.parametrize("msg", ["Which fields still disagree between sources?", "Where do the sources differ?", "Any mismatches left?",
                                 "What contradicts what?", "What still needs review?"])
def test_rule_fallback_understands_disagreement_phrasings(demo, msg):
    c, _, _ = demo
    r = c.post("/api/v1/ai/command", json={"message": msg}).json()
    assert r["text"].startswith("Unresolved:") and "P-100 materials (conflict)" in r["text"]


def test_rule_fallback_field_phrasings(demo):
    c, prods, _ = demo
    r = c.post("/api/v1/ai/command", json={"message": "Do the weights differ for V-200?"}).json()
    assert r["actions"][0]["route"] == f"/products/{prods['V-200']['id']}?field=mass"
    r = c.post("/api/v1/ai/command", json={"message": "show me the material evidence"}).json()
    assert r["actions"][0]["route"] == f"/products/{prods['P-100']['id']}?field=materials"


def chain(primary_handler, fallback_handler):
    p = provider_with(primary_handler)
    f = ai.OpenAICompatProvider("https://fallback.invalid/v1", "fallback-key", "fallback-requested", transport=httpx.MockTransport(fallback_handler),
                                role="fallback")
    f.sleep = lambda s: None
    return ai.FallbackChainProvider(p, f)


def _tool_reply(model):
    def h(req):
        return httpx.Response(200, json={"model": model, "choices": [{"message": {"tool_calls": [
            {"id": "1", "function": {"name": "show_unresolved_fields", "arguments": "{}"}}]}}]})
    return h


def _live(st, monkeypatch, c):
    monkeypatch.setattr(st, "ai_mode", "live")
    monkeypatch.setattr(st, "ai_api_key", "k")
    monkeypatch.setattr(st, "ai_base_url", "https://ai.invalid/v1")
    monkeypatch.setattr(st, "ai_model", "m")
    c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": True})


def test_chain_primary_timeout_uses_fallback_and_reports_returned_model(demo, monkeypatch):
    c, _, _ = demo
    from app.config import get_settings

    _live(get_settings(), monkeypatch, c)

    def timeout(req):
        raise httpx.ReadTimeout("t", request=req)

    ai.set_provider(chain(timeout, _tool_reply("model-actually-served")))
    try:
        r = c.post("/api/v1/ai/command", json={"message": "Show unresolved fields"}).json()
        assert r["mode"] == "llm" and r["provider"] == "fallback" and r["model"] == "model-actually-served"
        assert "timed out" in r["note"] and "fallback" in r["note"]
        assert [a["provider"] for a in r["attempts"]] == ["primary", "fallback"] and r["attempts"][1]["requested_model"] == "fallback-requested"
        log = c.get("/api/v1/audit").json()["items"][0]
        assert log["action"] == "ai.command" and log["details"]["answered_by"] == "fallback"
        assert log["details"]["model_reported"] == "model-actually-served" and "fallback-key" not in str(log)
    finally:
        ai.set_provider(None)
        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


def test_chain_primary_ok_never_calls_fallback(demo, monkeypatch):
    c, _, _ = demo
    from app.config import get_settings

    _live(get_settings(), monkeypatch, c)
    calls = []

    def fb(req):
        calls.append(1)
        return httpx.Response(500)

    ai.set_provider(chain(_tool_reply("primary-served"), fb))
    try:
        r = c.post("/api/v1/ai/command", json={"message": "Show unresolved fields"}).json()
        assert r["provider"] == "primary" and r["model"] == "primary-served" and r["note"] is None and calls == []
    finally:
        ai.set_provider(None)
        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


def test_chain_both_fail_fallback_402_goes_to_rules_quickly(demo, monkeypatch):
    c, prods, _ = demo
    from app.config import get_settings

    _live(get_settings(), monkeypatch, c)
    fb_calls = []

    def primary_503(req):
        return httpx.Response(503)

    def fallback_402(req):
        fb_calls.append(1)
        return httpx.Response(402, json={"error": "insufficient credit"})

    ai.set_provider(chain(primary_503, fallback_402))
    try:
        r = c.post("/api/v1/ai/command", json={"message": "Open SKU P-100"}).json()
        assert r["mode"] == "rules" and r["provider"] == "rules" and r["model"] is None
        assert "HTTP 503" in r["note"] and "HTTP 402" in r["note"] and "rule-based" in r["note"]
        assert len(fb_calls) == 1  # 402 is not retried
        assert r["actions"][0]["route"] == f"/products/{prods['P-100']['id']}"
        log = c.get("/api/v1/audit").json()["items"][0]
        assert log["details"]["answered_by"] == "rules" and [a["ok"] for a in log["details"]["attempts"]] == [False, False]
    finally:
        ai.set_provider(None)
        c.put("/api/v1/workspace/settings", json={"language": "en", "allow_external_model": False})


def test_chain_does_not_fall_back_on_rejected_request():
    calls = []

    def bad(req):
        return httpx.Response(400)

    def fb(req):
        calls.append(1)
        return _tool_reply("x")(req)

    with pytest.raises(ai.AIError):
        chain(bad, fb).generate([{"role": "user", "content": "x"}])
    assert calls == []


def test_extraction_records_fallback_provider(demo, monkeypatch):
    """Hard-case extraction goes through the same chain and records which provider/model answered."""
    from app.services import llm_extract

    def timeout(req):
        raise httpx.ConnectError("down", request=req)

    def fb(req):
        return httpx.Response(200, json={"model": "served-by-fallback", "choices": [{"message": {"tool_calls": [
            {"id": "1", "function": {"name": "record_field_candidates", "arguments": "{\"candidates\": []}"}}]}}]})

    monkeypatch.setattr(llm_extract, "get_provider", lambda: chain(timeout, fb))
    from app.services.extraction import ChunkView
    from app.db import SessionLocal
    from app.models import Document, Workspace
    from sqlalchemy import select

    db = SessionLocal()
    try:
        ws = db.scalar(select(Workspace).where(Workspace.slug == "northbridge-demo"))
        d = db.scalar(select(Document).where(Document.workspace_id == ws.id, Document.kind == "html"))
        ch = db.execute(select(__import__("app.models", fromlist=["DocumentChunk"]).DocumentChunk).where(
            __import__("app.models", fromlist=["DocumentChunk"]).DocumentChunk.document_id == d.id)).scalars().all()
        # real chunk id (cache rows reference it); prose text supplied directly so the test does not depend on fixture wording
        view = ChunkView(id=str(ch[0].id), seq=ch[0].seq, text="P-100 is an end-suction centrifugal pump intended for clean water transfer.",
                         selector=ch[0].selector)
        accepted, info = llm_extract.llm_extract_candidates(db, ws.id, [d], {d.id: [view]}, ["P-100"])
        assert info["used"] is True and info["answered_by"] == "fallback" and info["model"] == "served-by-fallback"
        db.rollback()
    finally:
        db.close()


def test_chain_backup_model_on_primary_key_answers_after_fallback_402():
    """primary 503 -> fallback provider 402 -> backup model on the primary endpoint and key answers, reported as fallback."""
    import json as _json
    from types import SimpleNamespace

    seen = []

    def handler(req: httpx.Request):
        body = _json.loads(req.content)
        seen.append((req.url.host, body["model"], req.headers["authorization"], body.get("reasoning_effort")))
        if req.url.host == "fallback.invalid":
            return httpx.Response(402, json={"detail": "no credit"})
        if body["model"] == "primary-requested":
            return httpx.Response(503)
        return httpx.Response(200, json={"model": "backup-served", "choices": [{"message": {"content": "ok"}}]})

    st = SimpleNamespace(ai_base_url="https://ai.invalid/v1", ai_api_key="primary-key", ai_model="primary-requested",
                         ai_fallback_configured=True, ai_fallback_base_url="https://fallback.invalid/v1", ai_fallback_api_key="fallback-key",
                         ai_fallback_model="fallback-requested", ai_backup_configured=True, ai_backup_model="backup-requested",
                         ai_reasoning_effort="low", ai_fallback_reasoning_effort="")
    c = ai.build_chain(st, transport=httpx.MockTransport(handler))
    res = c.generate([{"role": "user", "content": "x"}], retries=0)
    assert [(h, m) for h, m, _, _ in seen] == [("ai.invalid", "primary-requested"), ("fallback.invalid", "fallback-requested"),
                                               ("ai.invalid", "backup-requested")]
    assert seen[2][2] == "Bearer primary-key"
    assert [x[3] for x in seen] == ["low", None, "low"]  # reasoning_effort only goes to the primary endpoint
    assert res.provider == "fallback" and res.model == "backup-served"
    assert [(a["provider"], a["ok"]) for a in res.attempts] == [("primary", False), ("fallback", False), ("fallback", True)]


def test_reasoning_effort_is_dropped_when_provider_rejects_it():
    import json as _json

    bodies = []

    def handler(req: httpx.Request):
        body = _json.loads(req.content)
        bodies.append(body)
        if "reasoning_effort" in body:
            return httpx.Response(400, json={"error": "unknown parameter"})
        return httpx.Response(200, json={"model": "m", "choices": [{"message": {"content": "ok"}}]})

    p = ai.OpenAICompatProvider("https://ai.invalid/v1", "k", "m", transport=httpx.MockTransport(handler), reasoning_effort="low")
    assert p.generate([{"role": "user", "content": "x"}]).content == "ok"
    p.generate([{"role": "user", "content": "x"}])
    assert [b.get("reasoning_effort") for b in bodies] == ["low", None, None]


def test_timeout_opens_the_circuit_and_skips_backup_on_the_same_endpoint():
    """A stalled endpoint stalls every model behind the same key: one timeout, then no more waiting for a while."""
    from types import SimpleNamespace

    calls = []

    def handler(req: httpx.Request):
        calls.append(req.url.host)
        if req.url.host == "fallback.invalid":
            return httpx.Response(402, json={"detail": "no credit"})
        raise httpx.ReadTimeout("slow", request=req)

    st = SimpleNamespace(ai_base_url="https://ai.invalid/v1", ai_api_key="primary-key", ai_model="primary-requested",
                         ai_fallback_configured=True, ai_fallback_base_url="https://fallback.invalid/v1", ai_fallback_api_key="fallback-key",
                         ai_fallback_model="fallback-requested", ai_backup_configured=True, ai_backup_model="backup-requested",
                         ai_reasoning_effort="low", ai_fallback_reasoning_effort="")
    c = ai.build_chain(st, transport=httpx.MockTransport(handler))
    with pytest.raises(ai.AIUnavailable) as e:
        c.generate([{"role": "user", "content": "x"}], retries=0)
    assert calls == ["ai.invalid", "fallback.invalid"]  # the backup on ai.invalid was not waited on
    assert "skipped" in e.value.attempts[2]["error"]
    with pytest.raises(ai.AIUnavailable) as e:
        c.generate([{"role": "user", "content": "x"}], retries=0)
    assert calls.count("ai.invalid") == 1 and "circuit open" in e.value.attempts[0]["error"]


def test_endpoint_monitor_pauses_a_stalled_endpoint_and_lifts_the_pause_when_it_recovers():
    import json as _json

    state = {"stalled": True, "user_calls": 0}

    def handler(req: httpx.Request):
        if _json.loads(req.content).get("max_tokens") != 1:
            state["user_calls"] += 1
        if state["stalled"]:
            raise httpx.ReadTimeout("slow", request=req)
        return httpx.Response(200, json={"model": "m", "choices": [{"message": {"content": "ok"}}]})

    t = httpx.MockTransport(handler)
    primary = ai.OpenAICompatProvider("https://ai.invalid/v1", "k", "m", transport=t)
    backup = ai.OpenAICompatProvider("https://ai.invalid/v1", "k", "m2", transport=t, role="fallback")
    c = ai.FallbackChainProvider(primary, backup)
    mon = ai.EndpointMonitor([primary, backup], interval=20)
    assert mon.probe_once() is False and len(mon.group) == 2
    with pytest.raises(ai.AIUnavailable):  # answered at once: nobody waits for the timeout
        c.generate([{"role": "user", "content": "x"}], retries=0)
    assert state["user_calls"] == 0
    state["stalled"] = False
    assert mon.probe_once() is True
    assert c.generate([{"role": "user", "content": "x"}], retries=0).provider == "primary"
