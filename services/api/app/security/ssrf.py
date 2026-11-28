"""SSRF-hardened single-page HTTP(S) fetcher.

* http/https only, ports 80/443 only, URL length <= 2048, no userinfo, no fragments sent.
* DNS is resolved by us; every resolved address must be public (no loopback/private/link-local/multicast/
  reserved/unspecified/CGNAT/metadata, IPv4 and IPv6 incl. v4-mapped). The connection is pinned to the
  validated IP (no second DNS lookup => no rebinding) while Host header and TLS SNI/cert use the hostname.
* Redirects are not followed automatically; each hop (max 3) is re-validated from scratch.
* Response limited by bytes, MIME (text/html, application/xhtml+xml) and a total deadline.
* No caller-supplied headers/cookies. robots.txt is honoured (same protections).
"""
from __future__ import annotations

import http.client
import ipaddress
import socket
import ssl
import time
import urllib.robotparser
from dataclasses import dataclass
from typing import Callable
from urllib.parse import urljoin, urlsplit

ALLOWED_PORTS = {80, 443}
ALLOWED_MIME = ("text/html", "application/xhtml+xml")
METADATA_HOSTS = {"metadata.google.internal", "metadata", "instance-data", "169.254.169.254"}
USER_AGENT = "DataNexus-Importer/1.0 (+single-page product data import; respects robots.txt)"
CGNAT = ipaddress.ip_network("100.64.0.0/10")


class FetchBlocked(Exception):
    """The URL or a redirect target is not allowed."""


class FetchFailed(Exception):
    """The fetch was allowed but did not succeed."""

    def __init__(self, msg: str, http_status: int | None = None):
        super().__init__(msg)
        self.http_status = http_status


@dataclass
class FetchResult:
    url: str
    final_url: str
    status: int
    content_type: str
    body: bytes
    redirects: list[str]


Resolver = Callable[[str, int], list[str]]


def default_resolver(host: str, port: int) -> list[str]:
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return sorted({i[4][0] for i in infos})


def ip_is_public(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip.split("%")[0])
    except ValueError:
        return False
    if isinstance(addr, ipaddress.IPv6Address):
        if addr.ipv4_mapped:
            addr = addr.ipv4_mapped
        elif addr.sixtofour or addr.teredo:
            return False
    if (addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast or addr.is_reserved
            or addr.is_unspecified or not addr.is_global):
        return False
    if isinstance(addr, ipaddress.IPv4Address) and addr in CGNAT:
        return False
    return True


def validate_url(url: str) -> tuple[str, str, int, str]:
    """Returns (scheme, host, port, path_with_query). Raises FetchBlocked."""
    if not isinstance(url, str) or len(url) > 2048:
        raise FetchBlocked("URL is missing or longer than 2048 characters.")
    if any(c in url for c in "\r\n\t\x00 "):
        raise FetchBlocked("URL contains whitespace or control characters.")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise FetchBlocked("URL could not be parsed.")
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https"):
        raise FetchBlocked("Only http and https URLs are allowed.")
    if parts.username is not None or parts.password is not None or "@" in parts.netloc:
        raise FetchBlocked("URLs with credentials are not allowed.")
    host = (parts.hostname or "").rstrip(".").lower()
    if not host:
        raise FetchBlocked("URL has no host.")
    if host in METADATA_HOSTS or host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".home.arpa")):
        raise FetchBlocked("Host is not allowed (local or metadata endpoint).")
    port = port or (443 if scheme == "https" else 80)
    if port not in ALLOWED_PORTS:
        raise FetchBlocked("Only ports 80 and 443 are allowed.")
    try:  # IP literal
        ipaddress.ip_address(host.strip("[]"))
        if not ip_is_public(host.strip("[]")):
            raise FetchBlocked("IP address is private, loopback, link-local or reserved.")
    except ValueError:
        pass
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query
    return scheme, host, port, path


def resolve_public(host: str, port: int, resolver: Resolver) -> str:
    try:
        ips = resolver(host, port)
    except (socket.gaierror, OSError):
        raise FetchFailed("DNS resolution failed.")
    if not ips:
        raise FetchFailed("DNS returned no addresses.")
    bad = [ip for ip in ips if not ip_is_public(ip)]
    if bad:
        raise FetchBlocked("Host resolves to a private, loopback, link-local or reserved address.")
    return ips[0]


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, port, pinned_ip, timeout):
        super().__init__(host, port, timeout=timeout)
        self._pinned = pinned_ip

    def connect(self):
        self.sock = socket.create_connection((self._pinned, self.port), self.timeout)


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, port, pinned_ip, timeout):
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._pinned = pinned_ip

    def connect(self):
        sock = socket.create_connection((self._pinned, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)  # SNI + cert check on hostname


Opener = Callable[[str, str, int, str, str, float], tuple[int, dict, "http.client.HTTPResponse | object"]]


def default_opener(scheme, host, port, pinned_ip, path, timeout):
    cls = _PinnedHTTPS if scheme == "https" else _PinnedHTTP
    conn = cls(host, port, pinned_ip, timeout)
    conn.request("GET", path, headers={"User-Agent": USER_AGENT, "Accept": "text/html,application/xhtml+xml", "Accept-Encoding": "identity", "Connection": "close"})
    resp = conn.getresponse()
    headers = {k.lower(): v for k, v in resp.getheaders()}
    return resp.status, headers, resp


def _read_limited(resp, max_bytes: int, deadline: float) -> bytes:
    chunks, total = [], 0
    while True:
        if time.monotonic() > deadline:
            raise FetchFailed("Fetch exceeded the time limit.")
        b = resp.read(65536)
        if not b:
            break
        total += len(b)
        if total > max_bytes:
            raise FetchFailed(f"Response exceeds the {max_bytes} byte limit.")
        chunks.append(b)
    return b"".join(chunks)


def fetch(url: str, *, max_bytes: int, timeout: float, max_redirects: int, resolver: Resolver = default_resolver,
          opener: Opener = default_opener, accept_mime: tuple[str, ...] = ALLOWED_MIME) -> FetchResult:
    deadline = time.monotonic() + timeout
    current = url
    redirects: list[str] = []
    for _hop in range(max_redirects + 1):
        scheme, host, port, path = validate_url(current)
        ip = resolve_public(host, port, resolver)
        remaining = max(0.5, deadline - time.monotonic())
        try:
            status, headers, resp = opener(scheme, host, port, ip, path, remaining)
        except (FetchBlocked, FetchFailed):
            raise
        except ssl.SSLError:
            raise FetchFailed("TLS verification failed.")
        except (OSError, http.client.HTTPException) as e:
            raise FetchFailed(f"Connection failed ({type(e).__name__}).")
        if status in (301, 302, 303, 307, 308):
            loc = headers.get("location")
            if not loc:
                raise FetchFailed("Redirect without Location header.", status)
            current = urljoin(current, loc)
            redirects.append(current)
            continue
        if status != 200:
            raise FetchFailed(f"Server responded with HTTP {status}.", status)
        ctype = (headers.get("content-type") or "").split(";")[0].strip().lower()
        if ctype not in accept_mime:
            raise FetchFailed(f"Content type '{ctype or 'unknown'}' is not allowed.", status)
        cl = headers.get("content-length")
        if cl and cl.isdigit() and int(cl) > max_bytes:
            raise FetchFailed(f"Response exceeds the {max_bytes} byte limit.", status)
        body = _read_limited(resp, max_bytes, deadline)
        return FetchResult(url=url, final_url=current, status=status, content_type=ctype, body=body, redirects=redirects)
    raise FetchBlocked(f"Too many redirects (max {max_redirects}).")


def robots_allows(url: str, **kw) -> bool:
    scheme, host, port, _ = validate_url(url)
    robots_url = f"{scheme}://{host}{'' if port in (80, 443) else ':' + str(port)}/robots.txt"
    try:
        res = fetch(robots_url, accept_mime=("text/plain", "text/html"), **{**kw, "max_bytes": 256 * 1024})
    except FetchFailed:
        return True  # no robots.txt (404 etc.) => allowed
    rp = urllib.robotparser.RobotFileParser()
    rp.parse(res.body.decode("utf-8", "replace").splitlines())
    return rp.can_fetch(USER_AGENT, url)
