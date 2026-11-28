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


TIMEOUT_COOLDOWN_S = 45.0


class AIUnavailable(Exception):
    timed_out = False


class AIError(Exception):
    pass


@dataclass
class AIResult:
    content: str | None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=dict)
    model: str = ""  # the model id the provider *returned*, not the one requested
    provider: str = "primary"  # "primary" | "fallback"
    attempts: list[dict[str, Any]] = field(default_factory=list)  # [{"provider", "requested_model", "ok", "error"}]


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

    def __init__(self, base_url: str, api_key: str, model: str, transport: httpx.BaseTransport | None = None, role: str = "primary",
                 reasoning_effort: str = ""):
        self.role = role
        self.reasoning_effort = reasoning_effort or ""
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
        if self.reasoning_effort:
            body["reasoning_effort"] = self.reasoning_effort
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
                    # a stalled endpoint stays stalled for a while: let callers use the next tier at once instead of
                    # making every request wait out the full timeout
                    with self._lock:
                        self._open_until = time.monotonic() + TIMEOUT_COOLDOWN_S
                    err = AIUnavailable("AI provider timed out.")
                    err.timed_out = True
                    raise err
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
                if r.status_code == 402:  # no credit on this key: fail fast and quietly (no retry), let the caller fall back
                    self._record(False)
                    raise AIUnavailable("AI provider requires payment (HTTP 402).")
                if r.status_code in (400, 422) and "reasoning_effort" in body:
                    # this provider does not accept the parameter: drop it for good and retry at once
                    body.pop("reasoning_effort")
                    self.reasoning_effort = ""
                    continue
                if r.status_code == 404:  # unknown or retired model id: let the next provider in the chain answer
                    self._record(False)
                    raise AIUnavailable("AI provider does not know this model (HTTP 404).")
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
            return AIResult(content=msg.get("content"), tool_calls=calls, usage=usage, model=data.get("model") or self.model, provider=self.role,
                            attempts=[{"provider": self.role, "requested_model": self.model, "ok": True}])
        finally:
            self._sem.release()


class FallbackChainProvider(Provider):
    """Primary first; on AIUnavailable (timeout, connection error, 5xx/429 after retries, 402, open circuit) each fallback is
    tried exactly once, in order: the separate fallback provider, then the backup model on the primary key. AIError from the
    primary (a request the provider rejected, e.g. 400) is not retried elsewhere. If every provider fails the caller receives
    AIUnavailable and uses its deterministic/rule path. Each AIResult says which provider and model answered."""

    name = "fallback-chain"

    def __init__(self, primary: Provider, fallback: Provider, *more: Provider):
        self.primary, self.fallback = primary, fallback
        self.fallbacks = [fallback, *more]

    def _pause_endpoint(self, stalled_provider) -> None:
        """Pause every model behind the endpoint and key that just timed out, not only the one that was called."""
        ep = (getattr(stalled_provider, "base_url", None), getattr(stalled_provider, "_key", None))
        for q in [self.primary, *self.fallbacks]:
            if hasattr(q, "_open_until") and (getattr(q, "base_url", None), getattr(q, "_key", None)) == ep:
                q._open_until = max(q._open_until, time.monotonic() + TIMEOUT_COOLDOWN_S)

    def generate(self, messages, tools=None, schema=None, timeout=None, max_tokens=None, retries: int = 2) -> AIResult:
        try:
            return self.primary.generate(messages, tools=tools, schema=schema, timeout=timeout, max_tokens=max_tokens, retries=retries)
        except AIUnavailable as e1:
            failed = [{"provider": "primary", "requested_model": getattr(self.primary, "model", None), "ok": False, "error": str(e1)}]
            errors = [f"primary: {e1}"]
            stalled = {(getattr(self.primary, "base_url", None), getattr(self.primary, "_key", None))} if e1.timed_out else set()
            if e1.timed_out:
                self._pause_endpoint(self.primary)
            for fb in self.fallbacks:
                if (getattr(fb, "base_url", None), getattr(fb, "_key", None)) in stalled:
                    # same endpoint and key as a provider that just timed out: it stalls with it, so do not wait again
                    failed.append({"provider": "fallback", "requested_model": getattr(fb, "model", None), "ok": False,
                                   "error": "skipped (same endpoint as the provider that timed out)"})
                    continue
                log.info("AI provider failed; trying next in chain", extra={"reason": failed[-1]["error"]})
                try:
                    res = fb.generate(messages, tools=tools, schema=schema, timeout=timeout, max_tokens=max_tokens, retries=retries)
                except (AIUnavailable, AIError) as e2:
                    failed.append({"provider": "fallback", "requested_model": getattr(fb, "model", None), "ok": False, "error": str(e2)})
                    if getattr(e2, "timed_out", False):
                        stalled.add((getattr(fb, "base_url", None), getattr(fb, "_key", None)))
                        self._pause_endpoint(fb)
                    errors.append(f"fallback: {e2}")
                    continue
                res.provider = "fallback"
                res.attempts = failed + [{**a, "provider": "fallback"} for a in res.attempts]
                return res
            err = AIUnavailable(" ".join(errors))
            err.attempts = failed
            raise err


class EndpointMonitor(threading.Thread):
    """Background health probe for the primary endpoint.

    The upstream sometimes stalls for a minute or two for every model behind one key. Without this, the first user
    request during a stall waits out the whole timeout before the rule fallback answers. The probe sends a tiny request
    every `interval` seconds; if it does not answer within `probe_timeout`, every provider on that endpoint is paused,
    so user requests are answered by the next tier at once. A probe that answers lifts the pause."""

    def __init__(self, providers: list, interval: float, probe_timeout: float = 5.0):
        super().__init__(daemon=True, name="ai-endpoint-monitor")
        self.target = providers[0]
        self.group = [q for q in providers if (q.base_url, q._key) == (self.target.base_url, self.target._key)]
        self.interval, self.probe_timeout = interval, probe_timeout
        self.stop_event = threading.Event()
        self.paused_by_probe = False
        self.last: dict[str, Any] = {"ok": None, "latency_ms": None, "checked_at": None}

    def probe_once(self) -> bool:
        p = self.target
        body = {"model": p.model, "messages": [{"role": "user", "content": "ok"}], "max_tokens": 1, "temperature": 0}
        if p.reasoning_effort:
            body["reasoning_effort"] = p.reasoning_effort
        t0 = time.monotonic()
        try:
            with httpx.Client(timeout=self.probe_timeout, transport=p._transport) as client:
                r = client.post(f"{p.base_url}/chat/completions", json=body, headers={"Authorization": f"Bearer {p._key}"})
            ok = r.status_code < 500 and r.status_code != 429
        except httpx.HTTPError:
            ok = False
        with p._lock:
            if ok and self.paused_by_probe:
                for q in self.group:
                    q._open_until = 0.0
            elif not ok:
                until = time.monotonic() + self.interval + self.probe_timeout + 5
                for q in self.group:
                    q._open_until = max(q._open_until, until)
            self.paused_by_probe = not ok
        self.last = {"ok": ok, "latency_ms": int((time.monotonic() - t0) * 1000), "checked_at": time.time()}
        if not ok:
            log.info("ai endpoint probe failed; endpoint paused until the next good probe")
        return ok

    def run(self) -> None:
        while not self.stop_event.is_set():
            try:
                self.probe_once()
            except Exception:  # noqa: BLE001 - the monitor must never take the app down
                log.exception("ai endpoint probe crashed")
            self.stop_event.wait(self.interval)


_monitor: EndpointMonitor | None = None


def start_monitor() -> EndpointMonitor | None:
    """Start the probe if a live primary provider is configured. Safe to call more than once."""
    global _monitor
    st = get_settings()
    if _monitor is None and st.ai_live and st.ai_health_probe_seconds > 0:
        p = get_provider()
        providers = [p.primary, *p.fallbacks] if isinstance(p, FallbackChainProvider) else [p]
        if isinstance(providers[0], OpenAICompatProvider):
            _monitor = EndpointMonitor([q for q in providers if isinstance(q, OpenAICompatProvider)], st.ai_health_probe_seconds)
            _monitor.start()
    return _monitor


def stop_monitor() -> None:
    global _monitor
    if _monitor is not None:
        _monitor.stop_event.set()
        _monitor = None


def monitor_status() -> dict | None:
    return dict(_monitor.last) if _monitor is not None else None


_provider: Provider | None = None


def build_chain(st, transport: httpx.BaseTransport | None = None) -> Provider:
    primary = OpenAICompatProvider(st.ai_base_url, st.ai_api_key, st.ai_model, transport, reasoning_effort=st.ai_reasoning_effort)
    rest: list[Provider] = []
    if st.ai_fallback_configured:
        rest.append(OpenAICompatProvider(st.ai_fallback_base_url, st.ai_fallback_api_key, st.ai_fallback_model, transport, role="fallback",
                                         reasoning_effort=st.ai_fallback_reasoning_effort))
    if st.ai_backup_configured:
        rest.append(OpenAICompatProvider(st.ai_base_url, st.ai_api_key, st.ai_backup_model, transport, role="fallback",
                                         reasoning_effort=st.ai_reasoning_effort))
    return FallbackChainProvider(primary, *rest) if rest else primary


def get_provider() -> Provider:
    global _provider
    if _provider is None:
        st = get_settings()
        if not st.ai_live:
            _provider = DisabledProvider()
        else:
            _provider = build_chain(st)
    return _provider


def set_provider(p: Provider | None) -> None:
    """Test hook."""
    global _provider
    _provider = p
