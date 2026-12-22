"""Next.js storefronts: shops whose pages the shared Next.js server renders (storefront-next/).

A shop's front end is either its template ("static": a built React site the API serves, the
page filled in by the browser) or "nextjs": the Next.js server renders every page on the server,
so search engines and link previews read the shop's countries, plans and prices straight from the
HTML. One Next.js server serves every Next.js shop.

Every shop address stays the same (/s/<shop>/, <shop>.<STORE_DOMAIN>, the shop's own domain): the
API still finds the shop and checks it may be shown, then asks the Next.js server for the page,
telling it which shop (X-KK-Shop), where its links start (X-KK-Base) and its main address
(X-KK-Canonical). The Next.js server reads the shop through the Store API like any template,
sending X-KK-Secret (NEXTJS_STORE_SECRET) so its calls are not rate-limited as one visitor.
Its scripts and styles are served under /store-api/v1/next/_next/..., a path every shop address
already passes to the API, so no web server change is needed.

When NEXTJS_STORE_URL is unset or the server does not answer, a Next.js shop shows its template
when it has one, else a "starting" page.
"""

from __future__ import annotations

import hmac
import logging
import time
from urllib.parse import quote, unquote

import httpx
from fastapi import Request

from app.core.config import Settings

log = logging.getLogger(__name__)

STATIC = "static"
NEXTJS = "nextjs"
FRAMEWORKS = (STATIC, NEXTJS)
# Where the Next.js server's own files are served (its assetPrefix, see storefront-next).
ASSET_PATH = "/store-api/v1/next"
# Response headers passed on from the Next.js server.
PASSED = ("content-type", "cache-control", "etag", "last-modified", "location", "vary")
# Tests put a fake server here (an httpx transport).
TRANSPORT: httpx.BaseTransport | None = None
TIMEOUT = httpx.Timeout(15.0, connect=2.0)
_HEALTH: dict[str, tuple[float, bool]] = {}
HEALTH_TTL = 30.0


def configured(settings: Settings) -> bool:
    return bool((settings.nextjs_store_url or "").strip())


def _base(settings: Settings) -> str:
    return (settings.nextjs_store_url or "").strip().rstrip("/")


def secret(settings: Settings) -> str:
    s = settings.nextjs_store_secret
    return s.get_secret_value() if s else ""


def from_next(settings: Settings, request: Request) -> bool:
    """The call comes from the Next.js server (rendering a page), not a visitor."""
    want = secret(settings)
    got = request.headers.get("x-kk-secret") or ""
    return bool(want) and hmac.compare_digest(want.encode(), got.encode())


def is_page(path: str) -> bool:
    """A shop page. The Next.js server's own addresses (page data, picture resizer, health check)
    are never reachable through a shop's address."""
    parts = [p for p in unquote(path).replace("\\", "/").split("/") if p]
    first = parts[0] if parts else ""
    return ".." not in parts and first != "api" and not first.startswith(("_next", "__"))


def _client() -> httpx.Client:
    return httpx.Client(transport=TRANSPORT, timeout=TIMEOUT, follow_redirects=False)


def ready(settings: Settings) -> bool:
    """The Next.js server is set up and answers (checked at most every 30 seconds)."""
    if not configured(settings):
        return False
    url = _base(settings)
    now = time.monotonic()
    hit = _HEALTH.get(url)
    if hit and now - hit[0] < HEALTH_TTL:
        return hit[1]
    try:
        with _client() as c:
            ok = c.get(f"{url}/api/health", timeout=2.0).status_code == 200
    except httpx.HTTPError:
        ok = False
    _HEALTH[url] = (now, ok)
    return ok


def forget_health() -> None:
    _HEALTH.clear()


def fetch(settings: Settings, request: Request, path: str,
          headers: dict[str, str]) -> httpx.Response | None:  # fmt: skip
    """GET a page (or file) from the Next.js server; None when it can't be reached."""
    if not configured(settings):
        return None
    url = f"{_base(settings)}/{quote(path.lstrip('/'), safe='/')}"
    sent = {
        "x-kk-secret": secret(settings),
        "accept": request.headers.get("accept") or "*/*",
        "accept-language": request.headers.get("accept-language") or "",
        "user-agent": request.headers.get("user-agent") or "",
        **headers,
    }
    try:
        with _client() as c:
            r = c.get(url, params=list(request.query_params.multi_items()), headers=sent)
            r.read()
            _HEALTH[_base(settings)] = (time.monotonic(), True)
            return r
    except httpx.HTTPError as e:
        log.warning("Next.js storefront server not reachable at %s: %s", url, e)
        _HEALTH[_base(settings)] = (time.monotonic(), False)
        return None


def passed_headers(r: httpx.Response) -> dict[str, str]:
    return {k: v for k, v in r.headers.items() if k.lower() in PASSED}


STARTING = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Back soon</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;
margin:0;background:#f8fafc;color:#0f172a}main{text-align:center;padding:24px}
h1{font-size:22px;margin:0 0 8px}p{color:#475569;margin:0}</style></head>
<body><main><h1>This shop is starting up</h1><p>Please try again in a minute.</p></main>
</body></html>"""
