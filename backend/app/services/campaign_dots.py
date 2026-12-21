"""Dot pictures for campaign emails: small illustrations drawn from round dots and a few soft
squares, in the style of the Tele.com "dot space" illustrations (a globe, a pin, a heart...).

A "dots" block is a PNG made here from its settings (`/api/v1/c/d.png?s=globe&p=mixed`), so
the same address always gives the same picture: the designer, the thumbnails and the sent
email all show it without saving anything first. Pictures are small, made once and kept on
disk. The background is transparent, so a picture sits on any colour.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import os
import random
import tempfile
from pathlib import Path
from typing import Literal

from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

MAX_CACHE_FILES = 500

# 'a' and 'b' are the two parts of a picture (sea and land, leaves and trunk, box and ribbon).
SHAPES: dict[str, tuple[str, ...]] = {
    "globe": (
        "....aaaaa....",
        "..abbaaaaaa..",
        ".abbbbaaabba.",
        ".bbbbbaabbbb.",
        "abbbbaaabbbba",
        "aabbaaaabbbaa",
        "aaabbaaaabaaa",
        "aaaabbbaaaaba",
        "aaaabbbaaabba",
        ".aaabbaaaabb.",
        ".aaabaaaaaaa.",
        "..aaaaaaaaa..",
        "....aaaaa....",
    ),
    "pin": (
        "...aaaaa...",
        "..aaaaaaa..",
        ".aaaaaaaaa.",
        "aaaa...aaaa",
        "aaa.....aaa",
        "aaa.....aaa",
        "aaa.....aaa",
        "aaaa...aaaa",
        ".aaaaaaaaa.",
        ".aaaaaaaaa.",
        "..aaaaaaa..",
        "...aaaaa...",
        "....aaa....",
        ".....a.....",
    ),
    "heart": (
        ".aaa.....aaa.",
        "aaaaa...aaaaa",
        "aaaaaa.aaaaaa",
        "aaaaaaaaaaaaa",
        "aaaaaaaaaaaaa",
        ".aaaaaaaaaaa.",
        "..aaaaaaaaa..",
        "...aaaaaaa...",
        "....aaaaa....",
        ".....aaa.....",
        "......a......",
    ),
    "palm": (
        "...aaa.aaa...",
        ".aaaaaaaaaaa.",
        "aaaa.aaa.aaaa",
        "aa...aba...aa",
        "a.....b.....a",
        "......b......",
        ".....bb......",
        ".....b.......",
        ".....b.......",
        "....bb.......",
        "....b........",
        "...bbbb......",
    ),
    "signal": (
        ".........aa",
        ".........aa",
        "......aa.aa",
        "......aa.aa",
        "...aa.aa.aa",
        "...aa.aa.aa",
        "aa.aa.aa.aa",
        "aa.aa.aa.aa",
    ),
    "sim": (
        "aaaaaa...",
        "aaaaaaa..",
        "aaaaaaaa.",
        "aaaaaaaaa",
        "aa.....aa",
        "aa.bbb.aa",
        "aa.bbb.aa",
        "aa.bbb.aa",
        "aa.....aa",
        "aaaaaaaaa",
        "aaaaaaaaa",
    ),
    "chat": (
        ".aaaaaaaaaaa.",
        "aaaaaaaaaaaaa",
        "aaaaaaaaaaaaa",
        "aaabaabaabaaa",
        "aaaaaaaaaaaaa",
        "aaaaaaaaaaaaa",
        ".aaaaaaaaaaa.",
        "..aa.........",
        ".aa..........",
    ),
    "gift": (
        "..aa...aa..",
        "...aaaaa...",
        "bbbbbabbbbb",
        "bbbbbabbbbb",
        "aaaaaaaaaaa",
        ".bbbbabbbb.",
        ".bbbbabbbb.",
        ".bbbbabbbb.",
        ".bbbbabbbb.",
        ".bbbbabbbb.",
    ),
    "sparkle": (
        ".....a.....",
        ".....a.....",
        "....aaa....",
        "....aaa....",
        "..aaaaaaa..",
        "aaaaaaaaaaa",
        "..aaaaaaa..",
        "....aaa....",
        "....aaa....",
        ".....a.....",
        ".....a.....",
    ),
    "percent": (
        ".aa......aa",
        "aaaa....aa.",
        "aaaa...aa..",
        ".aa...aa...",
        ".....aa....",
        "....aa.....",
        "...aa...aa.",
        "..aa...aaaa",
        ".aa....aaaa",
        "aa......aa.",
    ),
}

# The Tele.com colours, light / base / dark.
TONES: dict[str, tuple[str, str, str]] = {
    "green": ("#9FFC8E", "#02C473", "#02A881"),
    "pink": ("#FEBFFF", "#FF99F7", "#CD67CD"),
    "brown": ("#FFA78A", "#CE9067", "#A8724C"),
    "blue": ("#A2F2EE", "#55E0E0", "#189FCC"),
    "red": ("#FF8C96", "#FF6661", "#D95677"),
    "black": ("#32322E", "#191A17", "#000000"),
    "white": ("#FFFFFF", "#F5F5F3", "#EAEBE6"),
}
PALETTES = (*TONES, "mixed", "rainbow")
# For the mixed palette: the main part blue, the second part green (the globe of the sales deck).
_MIXED = {"a": ("blue", "green"), "b": ("green", "green")}

Shape = Literal[
    "globe", "pin", "heart", "palm", "signal", "sim", "chat", "gift", "sparkle", "percent"
]
Palette = Literal["green", "pink", "brown", "blue", "red", "black", "white", "mixed", "rainbow"]


class DotsSpec(BaseModel):
    s: Shape = "globe"
    p: Palette = "mixed"
    v: int = Field(default=1, ge=1, le=99)  # variation: another scatter of tones and squares

    def key(self) -> str:
        return hashlib.sha256(f"dots1|{self.s}|{self.p}|{self.v}".encode()).hexdigest()[:24]


def query(shape: str, palette: str, variation: int = 1) -> str:
    """The picture's address settings (the designer builds the same one)."""
    out = f"s={shape}&p={palette}"
    return out + (f"&v={variation}" if variation and variation != 1 else "")


def _colour(rng: random.Random, part: str, palette: str) -> str:
    if palette == "rainbow":
        name = rng.choice(("green", "pink", "brown", "blue", "red"))
        return rng.choice(TONES[name][:2])
    if palette == "mixed":
        main, extra = _MIXED[part]
        name = extra if rng.random() < 0.15 else main
        return rng.choice(TONES[name])
    light, base, dark = TONES[palette]
    if part == "b":  # the second part stays darker, so the two read apart
        return rng.choice((base, dark, dark))
    return rng.choice((light, base, base, dark))


CELL = 48  # px per dot in the finished picture


def render(spec: DotsSpec) -> bytes:
    grid = SHAPES[spec.s]
    rows, cols = len(grid), max(len(r) for r in grid)
    rng = random.Random(f"{spec.s}|{spec.p}|{spec.v}")  # noqa: S311 (a picture, not a secret)
    ss = 3  # drawn larger, then scaled down for smooth edges
    c = CELL * ss
    img = Image.new("RGBA", (cols * c, rows * c), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    gap = round(c * 0.09)
    for y, row in enumerate(grid):
        for x, ch in enumerate(row):
            if ch not in "ab":
                continue
            colour = _colour(rng, ch, spec.p)
            box = (x * c + gap, y * c + gap, (x + 1) * c - gap, (y + 1) * c - gap)
            if rng.random() < 0.12:
                d.rounded_rectangle(box, radius=round(c * 0.1), fill=colour)
            else:
                d.ellipse(box, fill=colour)
    img = img.resize((cols * CELL, rows * CELL), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def size(shape: str) -> tuple[int, int]:
    grid = SHAPES.get(shape) or SHAPES["globe"]
    return max(len(r) for r in grid) * CELL, len(grid) * CELL


def make(cache_dir: Path, spec: DotsSpec) -> Path:
    """Make (or reuse) the picture on disk."""
    path = cache_dir / f"{spec.key()}.png"
    if path.is_file():
        return path
    cache_dir.mkdir(parents=True, exist_ok=True)
    data = render(spec)
    fd, tmp = tempfile.mkstemp(dir=cache_dir, suffix=".part")
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)
    files = sorted(cache_dir.glob("*.png"), key=lambda p: p.stat().st_mtime)
    for old in files[: max(0, len(files) - MAX_CACHE_FILES)]:
        with contextlib.suppress(OSError):
            old.unlink()
    return path
