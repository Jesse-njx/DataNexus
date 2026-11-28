"""Unified AI provider interface with an OpenAI-compatible adapter.

* All calls are server-side; the key never reaches the browser or logs.
* Timeout per request, max 2 retries on 429/5xx with exponential backoff + jitter, Retry-After honoured.
* Concurrency semaphore and a small circuit breaker.
* AI_MODE=disabled -> AIUnavailable; callers fall back to deterministic rules.
"""
from __future__ import annotations

import json
import logging
import random
import threading
import time
from dataclasses import dataclass, field
from typing import Any

import httpx

from ..config import get_settings

log = logging.getLogger("datanexus.ai")
PROMPT_VERSION = "dn-prompts@1.0"


class AIUnavailable(Exception):
    pass


class AIError(Exception):
    pass


@dataclass
class AIResult:
    content: str | None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=dict)
    model: str = ""


class Provider:
    name = "base"

    def generate(self, messages: list[dict], tools: list[dict] | None = None, schema: dict | None = None, timeout: float | None = None,
                 max_tokens: int | None = None, retries: int = 2) -> AIResult:
        raise NotImplementedError

    def stream(self, *a, **kw):  # streaming is not used by the UI; implemented as a single chunk
        yield self.generate(*a, **kw)


class DisabledProvider(Provider):
    name = "disabled"

    def generate(self, *a, **kw) -> AIResult:
        raise AIUnavailable("AI provider is disabled (AI_MODE=disabled or no key configured).")


class OpenAICompatProvider(Provider):
    name = "openai-compatible"

    def __init__(self, base_url: str, api_key: str, model: str, transport: httpx.BaseTransport | None = None):
        self.base_url = base_url.rstrip("/")
        self._key = api_key
        self.model = model
        self._transport = transport
        st = get_settings()
        self._sem = threading.BoundedSemaphore(st.ai_max_concurrent)
        self._fail_count = 0
        self._open_until = 0.0
        self._lock = threading.Lock()
        self.sleep = time.sleep

    def _breaker_check(self):
        if time.monotonic() < self._open_until:
            raise AIUnavailable("AI provider temporarily unavailable (circuit open).")

    def _record(self, ok: bool):
        with self._lock:
            if ok:
                self._fail_count = 0
            else:
                self._fail_count += 1
                if self._fail_count >= 3:
                    self._open_until = time.monotonic() + 60
                    self._fail_count = 0

    def generate(self, messages, tools=None, schema=None, timeout=None, max_tokens=None, retries: int = 2) -> AIResult:
        st = get_settings()
        self._breaker_check()
        body: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.1,
            "max_tokens": max(1500, max_tokens or st.ai_max_tokens),
        }
        if tools:
            body["tools"] = tools
            body["tool_choice"] = "auto"
        if schema:
            body["response_format"] = {"type": "json_object"}
        timeout = timeout or st.ai_timeout_seconds
        headers = {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json"}
        if not self._sem.acquire(timeout=timeout):
            raise AIUnavailable("AI concurrency limit reached.")
        try:
            attempt = 0
            while True:
                try:
                    with httpx.Client(timeout=timeout, transport=self._transport) as client:
                        r = client.post(f"{self.base_url}/chat/completions", json=body, headers=headers)
                except httpx.TimeoutException:
                    self._record(False)
                    raise AIUnavailable("AI provider timed out.")
                except httpx.HTTPError as e:
                    self._record(False)
                    raise AIUnavailable(f"AI provider unreachable ({type(e).__name__}).")
                if r.status_code == 429 or r.status_code >= 500:
                    if attempt >= retries:
                        self._record(False)
                        raise AIUnavailable(f"AI provider returned HTTP {r.status_code} after retries.")
                    ra = r.headers.get("retry-after")
                    try:
                        delay = min(float(ra), 20.0) if ra else (2**attempt) * 0.8
                    except ValueError:
                        delay = (2**attempt) * 0.8
                    self.sleep(delay + random.uniform(0, 0.4))
                    attempt += 1
                    continue
                if r.status_code >= 400:
                    self._record(False)
                    raise AIError(f"AI provider rejected the request (HTTP {r.status_code}).")
                break
            data = r.json()
            self._record(True)
            msg = (data.get("choices") or [{}])[0].get("message") or {}
            calls = []
            for tc in msg.get("tool_calls") or []:
                fn = tc.get("function") or {}
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {"_invalid": True}
                calls.append({"id": tc.get("id"), "name": fn.get("name"), "arguments": args})
            usage = data.get("usage") or {}
            log.info("ai call ok", extra={"provider_status": r.status_code, "usage": usage})
            return AIResult(content=msg.get("content"), tool_calls=calls, usage=usage, model=data.get("model") or self.model)
        finally:
            self._sem.release()


_provider: Provider | None = None


def get_provider() -> Provider:
    global _provider
    if _provider is None:
        st = get_settings()
        _provider = OpenAICompatProvider(st.ai_base_url, st.ai_api_key, st.ai_model) if st.ai_live else DisabledProvider()
    return _provider


def set_provider(p: Provider | None) -> None:
    """Test hook."""
    global _provider
    _provider = p
