"""Document ingestion: quarantine -> validate -> SHA-256 -> UUID object key -> DB row. Same path for uploads,
web snapshots and the bundled demo fixtures."""
from __future__ import annotations

import io
import os
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..errors import ApiError
from ..models import Document
from ..security.uploads import stream_to_quarantine, strip_image_metadata, validate_file
from .pipeline import count_documents
from .storage import store


def ingest_stream(db: Session, ws_id, user_id, fileobj, filename: str, *, source_url: str | None = None, http_status: int | None = None,
                  fetched_at: datetime | None = None, is_sample: bool = False) -> tuple[Document, bool]:
    """Returns (document, created). Duplicate content (same SHA-256 in the workspace) returns the existing row."""
    st = get_settings()
    if count_documents(db, ws_id) >= st.max_documents_per_workspace:
        raise ApiError(429, "quota_exceeded", "Workspace document quota reached.")
    path, sha, size = stream_to_quarantine(fileobj, st.max_upload_bytes)
    try:
        vf = validate_file(path, filename, sha, size)
        existing = db.scalar(select(Document).where(Document.workspace_id == ws_id, Document.sha256 == sha))
        if existing is not None:
            if existing.deleted_at is not None:
                existing.deleted_at = None
                existing.status = "stored"
                db.flush()
            return existing, False
        key = store().new_key("docs")
        if vf.kind == "image":
            store().put_bytes(key, strip_image_metadata(path, vf.mime))
        else:
            store().put_file(key, path)
        doc = Document(workspace_id=ws_id, kind=vf.kind, filename=vf.safe_name, object_key=key, sha256=sha, mime=vf.mime, size=size,
                       status="stored", source_url=source_url, http_status=http_status, fetched_at=fetched_at, uploaded_by=user_id,
                       is_sample=is_sample)
        db.add(doc)
        db.flush()
        return doc, True
    finally:
        if os.path.exists(path):
            os.unlink(path)


def ingest_bytes(db, ws_id, user_id, data: bytes, filename: str, **kw):
    return ingest_stream(db, ws_id, user_id, io.BytesIO(data), filename, **kw)


def serialize(d: Document) -> dict:
    return {
        "id": str(d.id), "kind": d.kind, "filename": d.filename, "sha256": d.sha256, "mime": d.mime, "size": d.size, "status": d.status,
        "page_count": d.page_count, "source_url": d.source_url, "http_status": d.http_status,
        "fetched_at": d.fetched_at.isoformat() if d.fetched_at else None, "error": d.error, "relevance": d.relevance,
        "is_sample": d.is_sample, "created_at": d.created_at.isoformat(),
    }
