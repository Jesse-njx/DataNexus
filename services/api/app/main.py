from __future__ import annotations

import json
import logging
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request

from . import errors
from .config import get_settings
from .db import SessionLocal
from .routers import auth, documents, exports, insights, pipelines, products, system


class JsonFormatter(logging.Formatter):
    SAFE = ("request_id", "job_id", "latency_ms", "status", "path", "method", "provider_status", "usage", "user_id")

    def format(self, record):
        d = {"ts": self.formatTime(record), "level": record.levelname, "logger": record.name, "msg": record.getMessage()}
        for k in self.SAFE:
            if hasattr(record, k):
                d[k] = getattr(record, k)
        if record.exc_info:
            d["exc_type"] = record.exc_info[0].__name__ if record.exc_info[0] else None
        return json.dumps(d, default=str)


def _setup_logging():
    h = logging.StreamHandler()
    h.setFormatter(JsonFormatter())
    root = logging.getLogger("datanexus")
    root.handlers = [h]
    root.setLevel(logging.INFO)
    root.propagate = False


@asynccontextmanager
async def lifespan(app: FastAPI):
    _setup_logging()
    from .jobs.executor import recover_interrupted
    from .services.seed import seed

    db = SessionLocal()
    try:
        seed(db)
    finally:
        db.close()
    recover_interrupted()
    from .config import get_settings as _settings

    if _settings().seed_demo_data:
        from .routers.system import seed_demo_dataset

        db = SessionLocal()
        try:
            seed_demo_dataset(db)
        except Exception:  # noqa: BLE001 - a failed demo seed must not stop the API from starting
            logging.getLogger("datanexus").exception("demo dataset seed failed")
        finally:
            db.close()
    from .providers.ai import start_monitor, stop_monitor

    start_monitor()
    yield
    stop_monitor()


UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def create_app() -> FastAPI:
    st = get_settings()
    app = FastAPI(title="DataNexus API", version="1.0.0", lifespan=lifespan,
                  docs_url="/api/docs" if st.app_env == "dev" else None, openapi_url="/api/openapi.json" if st.app_env == "dev" else None)
    errors.install(app)
    log = logging.getLogger("datanexus.http")

    @app.middleware("http")
    async def mw(request: Request, call_next):
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex
        if len(rid) > 64 or not rid.replace("-", "").isalnum():
            rid = uuid.uuid4().hex
        request.state.request_id = rid
        t0 = time.perf_counter()
        if request.method in UNSAFE and request.url.path.startswith("/api/"):
            origin = request.headers.get("origin")
            if origin and origin not in st.origins:
                return errors.problem(request, 403, "bad_origin", "Cross-origin state-changing request rejected.")
            if request.headers.get("x-requested-with") != "DataNexus":
                return errors.problem(request, 403, "csrf", "Missing X-Requested-With: DataNexus header.")
            cl = request.headers.get("content-length")
            if cl and cl.isdigit() and int(cl) > st.max_upload_bytes * st.max_files_per_request + 1024 * 1024:
                return errors.problem(request, 413, "payload_too_large", "Request body too large.")
        response = await call_next(request)
        response.headers["X-Request-ID"] = rid
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "DENY")
        if not request.url.path.startswith("/api/docs"):
            response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        log.info("request", extra={"request_id": rid, "method": request.method, "path": request.url.path, "status": response.status_code,
                                   "latency_ms": round((time.perf_counter() - t0) * 1000, 1)})
        return response

    for r in (auth.router, documents.router, pipelines.router, products.router, exports.router, system.router, insights.router):
        app.include_router(r)
    return app


app = create_app()
