"""What protects the public side of the shops (pages under /s/ and /_storefront, the Store API).

- `page_csp`: the Content-Security-Policy of every shop page, the same on the platform's address
  (sandboxed there) and on a shop's own domain. Scripts load only from the shop's own address;
  inline scripts never run, so text that slips into a page can't act as code.
- `origin_allowed`: which web pages may call a shop's Store API from a browser: the shop's own
  pages, and the origins in STORE_ALLOWED_ORIGINS. Other websites are refused.
- `ShopHosts`: a shop's domain serves the shop only; the admin and partner APIs answer 404 there.
"""

from __future__ import annotations

import contextlib
import re
import threading
import time
from urllib.parse import urlsplit

from fastapi import Request
from starlette.responses import Response

from app.core.config import Settings
from app.core.database import Database
from app.services import login_portal, storefronts
from app.services.login_portal import clean_host

SANDBOX = (
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
)
_PAGE = (
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",  # style="" attributes; a style can't run code
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src https://www.openstreetmap.org",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
)
# Answers that are data, not pages: nothing in them may ever load or run.
DATA_CSP = "default-src 'none'; frame-ancestors 'none'"
# A file or small page of the admin API opened on its own (an uploaded picture, an error page).
FILE_CSP = (
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
    "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)
PERMISSIONS = (
    "accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), "
    "magnetometer=(), microphone=(self), midi=(), payment=(), usb=()"
)
HSTS = "max-age=31536000"
SHOP_PATHS = ("/store-api/", "/s/", "/_storefront")
# Admin API addresses that stay open on a shop's domain: pictures and links in emails.
_OPEN_ON_SHOPS = ("/api/v1/media/", "/api/v1/c/", "/api/v1/e/")
_CLOSED_ON_SHOPS = ("/api/", "/partner-api/")
_HOST = re.compile(r"[a-z0-9.-]+(:\d{1,5})?")
_LOOPBACK = {"localhost", "127.0.0.1", "::1"}


def page_origin(request: Request) -> str | None:
    """The address the page is opened at, as a policy source ("https://shop.example")."""
    host = (request.headers.get("host") or "").strip().lower()
    return f"{request.url.scheme}://{host}" if _HOST.fullmatch(host) else None


def page_csp(
    *, sandboxed: bool, framed_by: list[str] | None = None, origin: str | None = None
) -> str:
    """`framed_by`: who may show the page in a frame (a preview link inside the admin).
    `origin` (sandboxed pages): the page's own address, written out next to every 'self'. A
    sandboxed page has no origin, and Safari then matches 'self' with nothing: its calls to the
    Store API and the form that keeps the customer signed in were refused."""
    page: tuple[str, ...] = _PAGE
    if sandboxed and origin:
        page = tuple(p.replace("'self'", f"'self' {origin}") for p in _PAGE)
    parts = [SANDBOX] if sandboxed else []
    ancestors = " ".join(["'self'", *framed_by]) if framed_by is not None else "'none'"
    return "; ".join([*parts, *page, f"frame-ancestors {ancestors}"])


def add_headers(request: Request, response: Response) -> None:
    """Headers every answer of the API and the shops carries (those already set are kept)."""
    h = response.headers
    h.setdefault("Permissions-Policy", PERMISSIONS)
    h.setdefault("X-Permitted-Cross-Domain-Policies", "none")
    if request.url.scheme == "https":
        h.setdefault("Strict-Transport-Security", HSTS)
    kind = h.get("content-type", "")
    if kind.startswith("application/json"):
        h.setdefault("Content-Security-Policy", DATA_CSP)
    elif not request.url.path.startswith(SHOP_PATHS):
        h.setdefault("Content-Security-Policy", FILE_CSP)  # pages, pictures and files of /api/
    elif kind.startswith("text/html") and "sandbox" not in h.get("content-security-policy", ""):
        h.setdefault("Cross-Origin-Opener-Policy", "same-origin-allow-popups")


def guards_origin(path: str) -> bool:
    """The Store API of a shop. Not the chat and support addresses (made for partners' own
    websites; a bot has its own list of allowed domains) nor the public script files."""
    return path.startswith("/store-api/v1/stores/")


def origin_allowed(settings: Settings, request: Request) -> bool:
    origin = (request.headers.get("origin") or "").strip().lower()
    # No Origin: not a cross-site browser call. "null": the platform's own sandboxed shop pages
    # (/s/<shop>/). The API takes no cookies, so neither can act as a signed-in customer.
    if origin in ("", "null"):
        return True
    host = urlsplit(origin).hostname or ""
    own = clean_host(request.headers.get("host"))
    if not host:
        return False
    if host == own or (host in _LOOPBACK and own in _LOOPBACK):
        return True
    if host == (urlsplit(settings.public_base_url or "").hostname or ""):
        return True
    return origin in {
        o.strip().lower().rstrip("/")
        for o in [*settings.cors_origins, *settings.store_allowed_origins]
    }


class ShopHosts:
    """Whether an address is a shop's own (remembered for a minute)."""

    TTL = 60.0
    MAX = 5000

    def __init__(self) -> None:
        self._seen: dict[str, tuple[float, bool]] = {}
        self._lock = threading.Lock()

    def forget(self) -> None:
        with self._lock:
            self._seen.clear()

    @staticmethod
    def closed(path: str) -> bool:
        return path.startswith(_CLOSED_ON_SHOPS) and not path.startswith(_OPEN_ON_SHOPS)

    def is_shop(self, database: Database, settings: Settings, raw: str | None) -> bool:
        host = clean_host(raw)
        if not host or host == (urlsplit(settings.public_base_url or "").hostname or ""):
            return False
        now = time.monotonic()
        with self._lock:
            hit = self._seen.get(host)
        if hit and now - hit[0] < self.TTL:
            return hit[1]
        with database.session() as db:
            found = storefronts.by_host(db, settings, host) is not None
            if found:
                # An account may use one address for its sign-in page too: that one stays open.
                with contextlib.suppress(login_portal.PortalNotFound):
                    found = login_portal.resolve(db, settings, host, None) is None
        with self._lock:
            if len(self._seen) >= self.MAX:  # made-up Host headers must not fill the memory
                self._seen.clear()
            self._seen[host] = (now, found)
        return found
