"""Validated image uploads for branding. Files get random names; only raster formats are stored.

SVG is never stored or served as it is: it can carry scripts, and most mail apps (Gmail,
Outlook) don't show it. Where an upload may be an SVG (allow_svg), it is drawn into a PNG
(resvg: no scripts, no outside files) and the PNG is kept. Animated GIFs are kept as they are
where allowed (allow_gif). The file type is decided from the file's own bytes, never from the
name or the browser's claimed content type.
"""

from __future__ import annotations

import io
import ipaddress
import os
import re
import secrets
from pathlib import Path
from urllib.parse import urlsplit

from app.core.config import Settings

_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpg"),
    (b"RIFF", "webp"),  # checked further below
    (b"\x00\x00\x01\x00", "ico"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
)
CONTENT_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "ico": "image/x-icon",
    "gif": "image/gif",
}
_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}\.(png|jpg|webp|ico|gif)$")
SVG_MAX_WIDTH = 2000  # px of the PNG an SVG becomes
_SVG_START = re.compile(
    rb"^\s*(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>\s*)?(?:<!--.*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]",
    re.S | re.I,
)
_SVG_OUTSIDE = re.compile(rb"""(?:href|src)\s*=\s*["']\s*(?!#|data:image/)""", re.I)


class MediaError(ValueError):
    pass


def detect_type(data: bytes) -> str | None:
    for sig, kind in _SIGNATURES:
        if data.startswith(sig):
            if kind == "webp" and data[8:12] != b"WEBP":
                return None
            return kind
    return None


def is_svg(data: bytes) -> bool:
    return bool(_SVG_START.match(data[:4096]))


def svg_to_png(data: bytes) -> bytes:
    """Draws an SVG into a PNG about three times its own size (sharp on phones), at most
    SVG_MAX_WIDTH wide. Scripts never run; links to outside files are refused."""
    import resvg_py
    from PIL import Image

    if _SVG_OUTSIDE.search(data):
        raise MediaError("The SVG links to outside files. Save it with everything inside.")
    try:
        text = data.decode("utf-8-sig")
        first = bytes(resvg_py.svg_to_bytes(svg_string=text, skip_system_fonts=True))
        w = Image.open(io.BytesIO(first)).width
        width = max(1, min(SVG_MAX_WIDTH, w * 3))
        return bytes(resvg_py.svg_to_bytes(svg_string=text, width=width, skip_system_fonts=True))
    except MediaError:
        raise
    except Exception:
        raise MediaError("This SVG couldn't be read.") from None


def save_image(
    settings: Settings,
    data: bytes,
    *,
    allow_ico: bool,
    max_bytes: int | None = None,
    allow_gif: bool = False,
    allow_svg: bool = False,
) -> str:
    limit = max_bytes or settings.max_upload_bytes
    if not data:
        raise MediaError("The file is empty.")
    if len(data) > limit:
        raise MediaError(f"The file is larger than {limit // 1024} KB.")
    if allow_svg and is_svg(data):
        data = svg_to_png(data)
    kind = detect_type(data)
    if kind is None or (kind == "ico" and not allow_ico) or (kind == "gif" and not allow_gif):
        allowed = (
            ["PNG", "JPG", "WebP"] + (["GIF"] if allow_gif else []) + (["SVG"] if allow_svg else [])
        )
        allowed += ["ICO"] if allow_ico else []
        raise MediaError(f"Upload a {', '.join(allowed[:-1])} or {allowed[-1]} image.")
    settings.media_dir.mkdir(parents=True, exist_ok=True)
    name = f"{secrets.token_urlsafe(18)}.{kind}"
    path = settings.media_dir / name
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    return name


def media_path(settings: Settings, name: str) -> Path | None:
    if not _NAME_RE.match(name):
        return None
    path = settings.media_dir / name
    return path if path.is_file() else None


def media_url(name: str | None) -> str | None:
    """Where the browser loads a saved image from (None when there is none)."""
    return f"/api/v1/media/{name}" if name else None


def public_site(url: str | None) -> bool:
    """True when mail apps on the internet can load pictures from this address: http(s) on a
    public host name or address, not this computer (localhost) or a private network."""
    parts = urlsplit((url or "").strip())
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https") or not host or host == "localhost":
        return False
    if host.endswith((".local", ".localhost", ".internal")) or "." not in host:
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return True
    return not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved)


def picture_base(*candidates: str | None) -> str | None:
    """The first public https address among the candidates, else the first public http one:
    where emails link their pictures from. None when none is public (the app on a computer)."""
    for https in (True, False):
        for c in candidates:
            if public_site(c) and (not https or (c or "").strip().startswith("https://")):
                return (c or "").strip().rstrip("/")
    return None
