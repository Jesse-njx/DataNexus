from __future__ import annotations

import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..errors import ApiError
from ..models import Membership, User, Workspace
from ..security.auth import COOKIE_NAME, PERMISSIONS, Ctx, create_session, current, set_cookie
from ..services.common import audit
from ..services.seed import DEMO_SLUG, DEMO_USERS, OTHER_SLUG

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])
_attempts: dict[str, deque] = defaultdict(deque)


class DemoLogin(BaseModel):
    role: str = Field(pattern="^(owner|analyst|reviewer|viewer|other_tenant_owner)$")


def _rate_limit(ip: str):
    q = _attempts[ip]
    now = time.monotonic()
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= get_settings().login_rate_limit_per_minute:
        raise ApiError(429, "rate_limited", "Too many sign-in attempts. Try again in a minute.", headers={"Retry-After": "60"})
    q.append(now)


def me_payload(ctx: Ctx) -> dict:
    return {
        "user": {"id": str(ctx.user.id), "email": ctx.user.email, "display_name": ctx.user.display_name},
        "workspace": {"id": str(ctx.workspace.id), "name": ctx.workspace.name, "is_demo": ctx.workspace.is_demo, "settings": ctx.workspace.settings_json},
        "role": ctx.role,
        "permissions": sorted(p for p, roles in PERMISSIONS.items() if ctx.role in roles),
    }


@router.post("/demo-login")
def demo_login(body: DemoLogin, request: Request, response: Response, db: Session = Depends(get_db)):
    """One-click sign-in as a seeded SAMPLE user (demo workspace only; no passwords exist)."""
    if not get_settings().demo_login_enabled:
        raise ApiError(403, "demo_login_disabled", "Demo sign-in is disabled on this deployment.")
    _rate_limit(request.client.host if request.client else "?")
    if body.role == "other_tenant_owner":
        slug, email = OTHER_SLUG, "owen.owner@other-tenant.local"
    else:
        slug, email = DEMO_SLUG, next(e for r, e, _ in DEMO_USERS if r == body.role)
    ws = db.scalar(select(Workspace).where(Workspace.slug == slug))
    user = db.scalar(select(User).where(User.email == email))
    if ws is None or user is None or db.scalar(select(Membership).where(Membership.workspace_id == ws.id, Membership.user_id == user.id)) is None:
        raise ApiError(503, "not_seeded", "Demo accounts are not seeded. Run the seed command.")
    old = request.cookies.get(COOKIE_NAME)
    if old:
        from ..security.auth import load_ctx

        prev = load_ctx(db, old)
        if prev:
            prev.session.revoked_at = datetime.now(timezone.utc)
    token, sess = create_session(db, user, ws)
    from ..security.auth import load_ctx

    db.flush()
    ctx = load_ctx(db, token)
    audit(db, request, ctx, "auth.demo_login", "session", sess.id)
    db.commit()
    set_cookie(response, token)
    return me_payload(ctx)


@router.get("/session")
def session_state(request: Request, db: Session = Depends(get_db)):
    """200 for both states so a signed-out landing page does not log a 401 in the console."""
    from ..security.auth import load_ctx

    ctx = load_ctx(db, request.cookies.get(COOKIE_NAME))
    return {"authenticated": False} if ctx is None else {"authenticated": True, **me_payload(ctx)}


@router.get("/me")
def me(ctx: Ctx = Depends(current)):
    return me_payload(ctx)


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, ctx: Ctx = Depends(current), db: Session = Depends(get_db)):
    s = db.merge(ctx.session)
    s.revoked_at = datetime.now(timezone.utc)
    audit(db, request, ctx, "auth.logout", "session", s.id)
    db.commit()
    response.delete_cookie(COOKIE_NAME, path="/")
    response.status_code = 204
    return response
