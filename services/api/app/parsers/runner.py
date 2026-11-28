"""Runs the parser worker in a separate, resource-limited process."""
from __future__ import annotations

import json
import os
import subprocess
import sys

from ..config import API_ROOT, get_settings


class ParseError(Exception):
    pass


def _limits():  # pragma: no cover - executed in the child
    try:
        import resource

        cpu = get_settings().parser_timeout_seconds
        resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))  # parser may not write files
    except Exception:
        pass
    os.setsid() if hasattr(os, "setsid") else None


def parse_file(kind: str, path: str, filename: str = "") -> dict:
    timeout = get_settings().parser_timeout_seconds
    env = {"PATH": "/usr/bin:/bin", "PYTHONPATH": str(API_ROOT), "PYTHONDONTWRITEBYTECODE": "1", "HOME": "/tmp"}
    try:
        proc = subprocess.run(
            [sys.executable, "-s", "-m", "app.parsers.worker", kind, path, filename],
            capture_output=True,
            timeout=timeout,
            cwd=str(API_ROOT),
            env=env,
            preexec_fn=_limits if os.name == "posix" else None,
        )
    except subprocess.TimeoutExpired:
        raise ParseError(f"Parser exceeded the {timeout}s time limit.")
    try:
        out = json.loads(proc.stdout.decode("utf-8") or "{}")
    except json.JSONDecodeError:
        raise ParseError("Parser produced no readable output.")
    if proc.returncode != 0 or "error" in out:
        raise ParseError(out.get("error", f"Parser exited with code {proc.returncode}."))
    return out
