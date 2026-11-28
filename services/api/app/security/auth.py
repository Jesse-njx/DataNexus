"""Server-side sessions: high-entropy random token in an HttpOnly cookie, only its SHA-256 is stored."""
from __future__ import annotations

import hashlib
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..errors import ApiError
from ..models import AuthSession, Membership, User, Workspace

COOKIE_NAME = "dn_session"
ROLES = ("owner", "analyst", "reviewer", "viewer")

# Permission matrix enforced on the backend. Hiding buttons in the UI is cosmetic only.
PERMISSIONS: dict[str, set[str]] = {
    "read": {"owner", "analyst", "reviewer", "viewer"},
    "upload": {"owner", "analyst"},
    "run_pipeline": {"owner", "analyst"},
    "web_import": {"owner", "analyst"},
    "delete_document": {"owner", "analyst"},
    "review": {"owner", "reviewer"},
    "validate": {"owner", "analyst", "reviewer"},
    "classify": {"owner", "analyst", "reviewer"},
    "export": {"owner", "analyst", "reviewer"},
    "mark_ready": {"owner", "reviewer"},
    "settings": {"owner"},
    "reset_demo": {"owner"},
    "ai_command": {"owner", "analyst", "reviewer", "viewer"},
}


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass
class Ctx:
    user: User
    workspace: Workspace
    role: str
    session: AuthSession

    @property
    def user_id(self) -> uuid.UUID:
        return self.user.id

    @property
    def workspace_id(self) -> uuid.UUID:
        return self.workspace.id

    def can(self, perm: str) -> bool:
        return self.role in PERMISSIONS.get(perm, set())

    def require(self, perm: str) -> None:
        if not self.can(perm):
            raise ApiError(403, "forbidden", f"Role '{self.role}' is not allowed to perform '{perm}'.")


def create_session(db: Session, user: User, workspace: Workspace) -> tuple[str, AuthSession]:
    token = secrets.token_urlsafe(32)
    s = AuthSession(
        user_id=user.id,
        workspace_id=workspace.id,
        token_hash=hash_token(token),
        expires_at=datetime.now(timezone.utc) + timedelta(hours=get_settings().session_ttl_hours),
    )
    db.add(s)
    db.flush()
    return token, s


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def load_ctx(db: Session, token: str | None) -> Ctx | None:
    if not token or len(token) > 200:
        return None
    s = db.scalar(select(AuthSession).where(AuthSession.token_hash == hash_token(token)))
    if s is None or s.revoked_at is not None or _aware(s.expires_at) < datetime.now(timezone.utc):
        return None
    m = db.scalar(select(Membership).where(Membership.user_id == s.user_id, Membership.workspace_id == s.workspace_id))
    if m is None:
        return None
    user = db.get(User, s.user_id)
    ws = db.get(Workspace, s.workspace_id)
    if user is None or ws is None:
        return None
    return Ctx(user=user, workspace=ws, role=m.role, session=s)


def current(request: Request, db: Session = Depends(get_db)) -> Ctx:
    ctx = load_ctx(db, request.cookies.get(COOKIE_NAME))
    if ctx is None:
        raise ApiError(401, "unauthenticated", "Sign in to continue.")
    request.state.user_id = str(ctx.user_id)
    return ctx


def set_cookie(response, token: str) -> None:
    st = get_settings()
    response.set_cookie(
        COOKIE_NAME,
        token,
        httponly=True,
        samesite="lax",
        secure=st.cookie_secure,
        max_age=st.session_ttl_hours * 3600,
        path="/",
    )
