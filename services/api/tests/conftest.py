"""Test harness: temporary SQLite DB (migrated with Alembic) + temp object store; AI disabled; jobs run inline.

Difference from production: SQLite instead of Postgres, inline job execution instead of the thread pool.
"""
from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

API = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(API))
_TMP = tempfile.mkdtemp(prefix="dn-test-")
os.environ.update(
    DATABASE_URL=f"sqlite:///{_TMP}/test.db",
    STORAGE_DIR=f"{_TMP}/objects",
    AI_MODE="disabled",
    AI_API_KEY="",
    AI_FALLBACK_API_KEY="",
    AI_FALLBACK_BASE_URL="",
    AI_FALLBACK_MODEL="",
    AI_BACKUP_MODEL="",
    WEB_FETCH_MIN_INTERVAL_SECONDS="0",
    LOGIN_RATE_LIMIT_PER_MINUTE="100000",
    SEED_DEMO_DATA="false",
)

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402

cfg = Config(str(API / "alembic.ini"))
cfg.set_main_option("script_location", str(API / "alembic"))
command.upgrade(cfg, "head")

from fastapi.testclient import TestClient  # noqa: E402

from app.jobs import executor  # noqa: E402
from app.main import app  # noqa: E402

executor.set_sync(True)
H = {"X-Requested-With": "DataNexus"}


class Client:
    def __init__(self, tc: TestClient):
        self.tc = tc

    def login(self, role: str):
        r = self.tc.post("/api/v1/auth/demo-login", json={"role": role}, headers=H)
        assert r.status_code == 200, r.text
        return r.json()

    def get(self, url, **kw):
        return self.tc.get(url, **kw)

    def post(self, url, headers=None, **kw):
        return self.tc.post(url, headers={**H, **(headers or {})}, **kw)

    def patch(self, url, headers=None, **kw):
        return self.tc.patch(url, headers={**H, **(headers or {})}, **kw)

    def put(self, url, headers=None, **kw):
        return self.tc.put(url, headers={**H, **(headers or {})}, **kw)

    def delete(self, url, headers=None, **kw):
        return self.tc.delete(url, headers={**H, **(headers or {})}, **kw)


@pytest.fixture(scope="session")
def tc():
    with TestClient(app) as c:
        yield c
    shutil.rmtree(_TMP, ignore_errors=True)


@pytest.fixture
def client(tc):
    tc.cookies.clear()
    return Client(tc)


@pytest.fixture
def fresh(client):
    """Reset the demo workspace and sign in as owner."""
    client.login("owner")
    r = client.post("/api/v1/demo/reset")
    assert r.status_code == 200, r.text
    return client


@pytest.fixture
def demo(fresh):
    r = fresh.post("/api/v1/demo/load")
    assert r.status_code == 202, r.text
    job = fresh.get(f"/api/v1/jobs/{r.json()['job_id']}").json()
    assert job["status"] == "succeeded", job
    prods = {p["sku"]: p for p in fresh.get("/api/v1/products").json()["items"]}
    return fresh, prods, r.json()
