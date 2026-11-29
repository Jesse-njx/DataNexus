"""A demo visitor of any role lands on real data: the start-up seed and reset?reload=true fill the demo workspace."""
from app.db import SessionLocal
from app.routers.system import seed_demo_dataset


def _dashboard(c):
    r = c.get("/api/v1/dashboard")
    assert r.status_code == 200, r.text
    return r.json()


def test_startup_seed_fills_an_empty_demo_workspace_for_every_role(fresh, client):
    with SessionLocal() as db:
        assert seed_demo_dataset(db) is True
    with SessionLocal() as db:
        assert seed_demo_dataset(db) is False  # never twice: the workspace is no longer empty
    for role in ("viewer", "reviewer", "analyst", "owner"):
        client.tc.cookies.clear()
        client.login(role)
        d = _dashboard(client)
        assert d["kpis"]["products"]["value"] >= 3, d["kpis"]
        assert d["latest_pipeline"] is not None
        assert client.get("/api/v1/documents").json()["items"], role


def test_reset_with_reload_puts_the_demo_data_back(fresh):
    r = fresh.post("/api/v1/demo/reset?reload=true")
    assert r.status_code == 200, r.text
    assert len(r.json()["reloaded"]["documents"]) == 7
    d = _dashboard(fresh)
    assert d["latest_pipeline"] is not None
    assert len(fresh.get("/api/v1/documents").json()["items"]) == 7
