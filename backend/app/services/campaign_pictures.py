"""Pictures inside sent campaign emails.

A campaign email shows its pictures (logo, template images, the brand's own files, dot pictures,
animated banners) by linking them from this app, so mail apps show them in the message and never
list them as attachments. They're linked from the first public address the app has: the site the
email was made on (the account's sign-in site) when it's public, else PUBLIC_BASE_URL. A picture
saved with another address of this app (the designer on http://localhost, the development site)
is pointed at that public address too.

Only when the app has no public address at all (running on a computer, testing) do the pictures
travel inside the message as inline parts (no file name), since mail apps couldn't load them.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass
from email.message import EmailMessage, MIMEPart
from pathlib import Path
from urllib.parse import parse_qsl

from pydantic import ValidationError

from app.core.config import Settings
from app.services import campaign_copy as copying
from app.services import campaign_dots as dots
from app.services import campaign_motion as motion
from app.services import campaign_render as cr
from app.services.media import media_path, picture_base, public_site

_PATH = (
    r"/api/v1/(?:media/[A-Za-z0-9_-]+\.(?:png|jpe?g|gif|webp)"
    r"|c/b/[a-z0-9-]+/[a-z0-9_-]+\.(?:png|gif|jpg)"
    r"|c/[dkm]\.(?:png|gif)\?[^\"'\s)<>]*)"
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
    """True when mail apps can load pictures from this address (a public site, http or https)."""
    return public_site(base)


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
        if address == "/api/v1/c/k.png":
            icon = copying.IconSpec.model_validate(params)
            return copying.make(settings.instance_dir / "copy-icon", icon)
        if address == "/api/v1/c/m.gif":
            spec = motion.MotionSpec.model_validate(params)
            cache = settings.instance_dir / "motion"
            return motion.cached(cache, spec) or motion.make(cache, spec)
    except (ValidationError, ValueError, OSError):
        return None
    return None


_ANY_HOST = r"https?://[A-Za-z0-9.\-]+(?::\d+)?"


def inline(
    settings: Settings, page: str, base: str, *also: str | None
) -> tuple[str, list[Picture]]:
    """The page with this app's pictures linked from its public address, or, when it has none,
    pointed inside the message (returned as pictures to carry)."""
    public = picture_base(base, *also, settings.public_base_url)
    pattern = re.compile(_ANY_HOST + "(" + _PATH + ")")
    if public:

        def relink(m: re.Match[str]) -> str:
            if m.group(0).startswith(public + "/") or _file(settings, m.group(1)) is None:
                return m.group(0)
            return public + m.group(1)

        return pattern.sub(relink, page), []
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

    out = pattern.sub(swap, page)
    return out, [p for p in found.values() if p is not None]


def add_html(
    msg: EmailMessage, settings: Settings, page: str, base: str, *also: str | None
) -> None:
    """Add the HTML part to a message, carrying its pictures inside when they can't be linked."""
    page, pictures = inline(settings, page, base, *also)
    msg.add_alternative(page, subtype="html")
    if not pictures:
        return
    part = msg.get_body(preferencelist=("html",))
    assert isinstance(part, MIMEPart)
    for p in pictures:
        part.add_related(p.data, maintype="image", subtype=p.subtype, cid=f"<{p.cid}>",
                         disposition="inline")  # fmt: skip
