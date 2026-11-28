"""Local-volume object storage adapter. Keys are random UUIDs, never derived from user input."""
from __future__ import annotations

import os
import re
import shutil
import uuid
from pathlib import Path

from ..config import get_settings

KEY_RE = re.compile(r"^(docs|exports)/[0-9a-f]{2}/[0-9a-f-]{36}$")


class LocalObjectStore:
    def __init__(self, root: str | None = None):
        self.root = Path(root or get_settings().storage_dir).resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)

    def new_key(self, prefix: str) -> str:
        u = str(uuid.uuid4())
        return f"{prefix}/{u[:2]}/{u}"

    def _path(self, key: str) -> Path:
        if not KEY_RE.match(key):
            raise ValueError("invalid object key")
        p = (self.root / key).resolve()
        if self.root not in p.parents:
            raise ValueError("object key escapes storage root")
        return p

    def put_bytes(self, key: str, data: bytes) -> None:
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        with open(tmp, "wb") as f:
            f.write(data)
        os.replace(tmp, p)

    def put_file(self, key: str, src: str) -> None:
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(src, p)

    def path(self, key: str) -> Path:
        return self._path(key)

    def get_bytes(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def delete(self, key: str) -> None:
        try:
            self._path(key).unlink()
        except FileNotFoundError:
            pass


def store() -> LocalObjectStore:
    return LocalObjectStore()
