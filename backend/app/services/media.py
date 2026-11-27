"""Validated image uploads for branding. Files get random names; only raster formats allowed.

SVG is deliberately not accepted: it can carry scripts. The file type is decided from the
file's own bytes, never from the name or the browser's claimed content type.
"""

from __future__ import annotations

import os
import re
import secrets
from pathlib import Path

from app.core.config import Settings

_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpg"),
    (b"RIFF", "webp"),  # checked further below
    (b"\x00\x00\x01\x00", "ico"),
)
CONTENT_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "webp": "image/webp",
    "ico": "image/x-icon",
}
_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}\.(png|jpg|webp|ico)$")


class MediaError(ValueError):
    pass


def detect_type(data: bytes) -> str | None:
    for sig, kind in _SIGNATURES:
        if data.startswith(sig):
            if kind == "webp" and data[8:12] != b"WEBP":
                return None
            return kind
    return None


def save_image(
    settings: Settings, data: bytes, *, allow_ico: bool, max_bytes: int | None = None
) -> str:
    limit = max_bytes or settings.max_upload_bytes
    if not data:
        raise MediaError("The file is empty.")
    if len(data) > limit:
        raise MediaError(f"The file is larger than {limit // 1024} KB.")
    kind = detect_type(data)
    if kind is None or (kind == "ico" and not allow_ico):
        allowed = "PNG, JPG, WebP" + (" or ICO" if allow_ico else "")
        raise MediaError(f"Upload a {allowed} image.")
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
