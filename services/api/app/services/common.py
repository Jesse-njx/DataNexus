from __future__ import annotations

import hashlib
import json
import uuid

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..errors import ApiError
from ..models import AuditLog, IdempotencyKey, Job


def audit(db: Session, request: Request | None, ctx, action: str, resource_type: str, resource_id, result: str = "ok", details: dict | None = None) -> None:
    db.add(AuditLog(workspace_id=ctx.workspace_id if ctx else None, actor_id=ctx.user_id if ctx else None, action=action, resource_type=resource_type,
                    resource_id=str(resource_id) if resource_id else None, result=result,
                    request_id=getattr(request.state, "request_id", None) if request else None, details_json=details or {}))


def body_hash(body: dict) -> str:
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()


def idempotent_job(db: Session, ctx, route: str, key: str | None, body: dict) -> Job | None:
    """Return the original job for a replayed Idempotency-Key, 409 if the same key is reused with a different body."""
    if not key:
        return None
    if len(key) > 200:
        raise ApiError(400, "invalid_idempotency_key", "Idempotency-Key is too long.")
    row = db.scalar(select(IdempotencyKey).where(IdempotencyKey.workspace_id == ctx.workspace_id, IdempotencyKey.user_id == ctx.user_id,
                                                 IdempotencyKey.route == route, IdempotencyKey.key == key))
    if row is None:
        return None
    if row.body_hash != body_hash(body):
        raise ApiError(409, "idempotency_mismatch", "Idempotency-Key was already used with a different request body.")
    return db.get(Job, row.job_id)


def remember_key(db: Session, ctx, route: str, key: str | None, body: dict, job_id: uuid.UUID) -> None:
    if key:
        db.add(IdempotencyKey(workspace_id=ctx.workspace_id, user_id=ctx.user_id, route=route, key=key, body_hash=body_hash(body), job_id=job_id))


def job_accepted(job: Job) -> dict:
    return {"job_id": str(job.id), "status": job.status, "events_url": f"/api/v1/jobs/{job.id}/events"}


def parse_uuid(v: str, what: str = "resource") -> uuid.UUID:
    try:
        return uuid.UUID(str(v))
    except ValueError:
        raise ApiError(404, "not_found", f"{what.capitalize()} not found.")
