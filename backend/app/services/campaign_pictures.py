"""Pictures inside sent campaign emails.

A campaign email links its pictures (logo, template images, the brand's own files, dot pictures,
animated banners) from this server. That only works when mail apps can reach the server: Gmail,
Outlook and Apple Mail fetch pictures from the internet, so an address like
http://localhost:8000 (the app on your own computer) or a private network shows a broken picture.

When the address the email was made with isn't a public https one, the pictures go inside the
message instead (inline parts, no file name, so mail apps show them in the message and don't
list them as attachments). Fonts can't travel that way; the email falls back to its backup font.
"""

from __future__ import annotations

import html
import ipaddress
import re
from dataclasses import dataclass
from email.message import EmailMessage, MIMEPart
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from pydantic import ValidationError

from app.core.config import Settings
from app.services import campaign_dots as dots
from app.services import campaign_motion as motion
from app.services import campaign_render as cr
from app.services.media import media_path

_PATH = (
    r"/api/v1/(?:media/[A-Za-z0-9_-]+\.(?:png|jpe?g|gif|webp)"
    r"|c/b/[a-z0-9-]+/[a-z0-9_-]+\.(?:png|gif|jpg)"
    r"|c/[dm]\.(?:png|gif)\?[^\"'\s)<>]*)"
)
_TYPES = {"png": "png", "jpg": "jpeg", "jpeg": "jpeg", "gif": "gif", "webp": "webp"}
# One email carries at most this much picture data; past it the rest stay linked.
MAX_INLINE_BYTES = 15 * 1024 * 1024


@dataclass
class Picture:
    cid: str
    data: bytes
    subtype: str


def reachable(base: str) -> bool:
    """True when mail apps can load pictures from this address (public https)."""
    parts = urlsplit(base)
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or not host or host == "localhost" or host.endswith(".local"):
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return True
    return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved)


def _file(settings: Settings, path: str) -> Path | None:
    """The file behind one of this server's picture addresses (made now if needed)."""
    address, _, query = html.unescape(path).partition("?")
    try:
        if address.startswith("/api/v1/media/"):
            return media_path(settings, address.removeprefix("/api/v1/media/"))
        if address.startswith("/api/v1/c/b/"):
            name = address.removeprefix("/api/v1/c/b/")
            f = cr.BRAND_ASSET_DIR / name
            return f if cr.ASSET_NAME.match(name) and f.is_file() else None
        params = dict(parse_qsl(query))
        if address == "/api/v1/c/d.png":
            return dots.make(settings.instance_dir / "dots", dots.DotsSpec.model_validate(params))
        if address == "/api/v1/c/m.gif":
            spec = motion.MotionSpec.model_validate(params)
            cache = settings.instance_dir / "motion"
            return motion.cached(cache, spec) or motion.make(cache, spec)
    except (ValidationError, ValueError, OSError):
        return None
    return None


def inline(settings: Settings, page: str, base: str) -> tuple[str, list[Picture]]:
    """The page with this server's pictures pointed inside the message, and those pictures.
    Unchanged when mail apps can load them from `base` themselves."""
    base = base.rstrip("/")
    if not base or reachable(base):
        return page, []
    found: dict[str, Picture | None] = {}
    total = 0

    def swap(m: re.Match[str]) -> str:
        nonlocal total
        path = m.group(1)
        if path not in found:
            f = _file(settings, path)
            data = f.read_bytes() if f is not None else b""
            if not data or total + len(data) > MAX_INLINE_BYTES:
                found[path] = None
            else:
                total += len(data)
                ext = f.suffix.lstrip(".").lower() if f else ""
                found[path] = Picture(f"pic{len(found) + 1}", data, _TYPES.get(ext, "png"))
        pic = found[path]
        return f"cid:{pic.cid}" if pic else m.group(0)

    out = re.sub(re.escape(base) + "(" + _PATH + ")", swap, page)
    return out, [p for p in found.values() if p is not None]


def add_html(msg: EmailMessage, settings: Settings, page: str, base: str) -> None:
    """Add the HTML part to a message, carrying its pictures inside when they can't be linked."""
    page, pictures = inline(settings, page, base)
    msg.add_alternative(page, subtype="html")
    if not pictures:
        return
    part = msg.get_body(preferencelist=("html",))
    assert isinstance(part, MIMEPart)
    for p in pictures:
        part.add_related(p.data, maintype="image", subtype=p.subtype, cid=f"<{p.cid}>",
                         disposition="inline")  # fmt: skip
