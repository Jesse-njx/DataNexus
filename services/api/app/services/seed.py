"""Idempotent seed: demo workspace + 4 role users, a second tenant for isolation, the synthetic manufacturer and ruleset."""
from __future__ import annotations

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..models import (
    AuditLog, ClassificationCandidate, Document, Export, IdempotencyKey, Job, Membership, PipelineRun, Product, User, ValidationIssue,
    WebSource, Workspace,
)
from .pipeline import get_or_create_manufacturer
from .storage import store
from .validation import get_ruleset

DEMO_SLUG = "northbridge-demo"
OTHER_SLUG = "other-tenant"
DEMO_MANUFACTURER = "Northbridge Fluid Systems"
DEMO_USERS = [
    ("owner", "olivia.owner@demo.datanexus.local", "Olivia (Owner)"),
    ("analyst", "arjun.analyst@demo.datanexus.local", "Arjun (Analyst)"),
    ("reviewer", "rosa.reviewer@demo.datanexus.local", "Rosa (Reviewer)"),
    ("viewer", "victor.viewer@demo.datanexus.local", "Victor (Viewer)"),
]
DEFAULT_SETTINGS = {"language": "en", "schema_version": "dn-product-schema@1.0", "jurisdiction": "CA-demo", "allow_external_model": False}


def _user(db, email, name):
    u = db.scalar(select(User).where(User.email == email))
    if u is None:
        u = User(email=email, display_name=name)
        db.add(u)
        db.flush()
    return u


def _member(db, ws, u, role):
    m = db.scalar(select(Membership).where(Membership.workspace_id == ws.id, Membership.user_id == u.id))
    if m is None:
        db.add(Membership(workspace_id=ws.id, user_id=u.id, role=role))
    elif m.role != role:
        m.role = role


def seed(db: Session) -> None:
    ws = db.scalar(select(Workspace).where(Workspace.slug == DEMO_SLUG))
    if ws is None:
        ws = Workspace(name="Northbridge Demo Workspace", slug=DEMO_SLUG, is_demo=True, settings_json=dict(DEFAULT_SETTINGS))
        db.add(ws)
        db.flush()
    for role, email, name in DEMO_USERS:
        _member(db, ws, _user(db, email, name), role)
    other = db.scalar(select(Workspace).where(Workspace.slug == OTHER_SLUG))
    if other is None:
        other = Workspace(name="Other Tenant Co (isolation test)", slug=OTHER_SLUG, is_demo=True, settings_json=dict(DEFAULT_SETTINGS))
        db.add(other)
        db.flush()
    _member(db, other, _user(db, "owen.owner@other-tenant.local", "Owen (Other tenant owner)"), "owner")
    get_or_create_manufacturer(db, ws.id, DEMO_MANUFACTURER, synthetic=True)
    get_or_create_manufacturer(db, other.id, "Other Tenant Manufacturing", synthetic=True)
    get_ruleset(db)
    db.commit()


def reset_workspace(db: Session, ws: Workspace) -> dict:
    """Delete all documents, products, jobs and exports of ONE demo workspace (objects included). Users/manufacturers stay."""
    if not ws.is_demo:
        raise ValueError("only demo workspaces can be reset")
    keys = [d.object_key for d in db.scalars(select(Document).where(Document.workspace_id == ws.id)).all()]
    keys += [e.object_key for e in db.scalars(select(Export).where(Export.workspace_id == ws.id)).all() if e.object_key]
    counts = {}
    for model in (Export, ClassificationCandidate, ValidationIssue, Product, PipelineRun, IdempotencyKey, WebSource, Job, Document):
        res = db.execute(delete(model).where(model.workspace_id == ws.id))
        counts[model.__tablename__] = res.rowcount
    ws.settings_json = dict(DEFAULT_SETTINGS)
    db.add(AuditLog(workspace_id=ws.id, action="demo.reset", resource_type="workspace", resource_id=str(ws.id), result="ok", details_json=counts))
    db.commit()
    for k in keys:
        store().delete(k)
    return counts
