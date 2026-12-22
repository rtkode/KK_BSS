"""Animated banners for campaign emails: a moving picture (GIF) with the words drawn in.

Mail apps don't run scripts and most (Gmail, Outlook.com) drop CSS animation, but every one of
them plays an animated GIF, so a "motion" block is a GIF made here from its settings: a
background effect (confetti, snow, fireworks...) and words that pop, rise or slide in.

The picture is addressed by its settings (`/api/v1/c/m.gif?fx=confetti&t=...`), so the same
address always gives the same picture and the designer, the thumbnails and the sent email all
show it without saving anything first. Pictures are made once and kept on disk; a countdown is
remade at most once a minute, because it shows the time left when the email is opened.

Outlook on Windows shows only the first frame, so the first frame is always the finished
picture (all words in place); the moving part starts from the second frame.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import math
import os
import random
import re
import tempfile
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Literal

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
from pydantic import BaseModel, Field, field_validator

FONT_DIR = Path(__file__).resolve().parent.parent / "data" / "fonts"
# Lettering: (font file, weight for variable fonts). The last four are the premium ones: their
# second line and badge switch to small spaced capitals.
FONT_FILES: dict[str, tuple[str, int | None]] = {
    "bold": ("Poppins-Black.ttf", None),
    "condensed": ("Anton-Regular.ttf", None),
    "script": ("Pacifico-Regular.ttf", None),
    "serif": ("DMSerifDisplay-Regular.ttf", None),
    "luxe": ("PlayfairDisplay.ttf", 700),
    "italic": ("PlayfairDisplay-Italic.ttf", 600),
    "elegant": ("CormorantGaramond.ttf", 600),
    "modern": ("Montserrat.ttf", 800),
    "clean": ("Inter.ttf", 650),
    "warm": ("Lora.ttf", 500),
    "tele": ("TeleDisplay-600.ttf", None),  # Tele.com brand lettering
}
PREMIUM = ("luxe", "italic", "elegant", "modern", "serif")
# Modern product lettering: no shadow, a plain second line in sentence case, a soft pill badge.
MODERN = ("clean", "warm", "tele")
TEXT_FONT = ("Inter.ttf", 400)
SUB_FONT = ("Poppins-SemiBold.ttf", None)
CAPS_FONT = ("Montserrat.ttf", 600)
BADGE_FONT = ("Poppins-Bold.ttf", None)

EFFECTS = (
    "none",
    "confetti",
    "sparkle",
    "snow",
    "fireworks",
    "hearts",
    "bubbles",
    "rays",
    "neon",
    "shine",
    "bokeh",
    "gold",
    "frame",
)
TEXT_ANIMS = ("none", "pop", "rise", "slide", "fade", "type")
WIDTH = 600
HEX = re.compile(r"^#?[0-9A-Fa-f]{6}$")
MAX_CACHE_FILES = 3000
# Raise when the drawing changes, so pictures kept on disk are made again.
DRAWING_VERSION = 2


def _hex(v: str) -> str:
    v = v.strip()
    if not HEX.match(v):
        raise ValueError("Use a colour like #1A2B3C.")
    return "#" + v.lstrip("#").upper()


class MotionSpec(BaseModel):
    """What a motion banner shows. Short names, because they travel in the picture's address."""

    fx: Literal[
        "none",
        "confetti",
        "sparkle",
        "snow",
        "fireworks",
        "hearts",
        "bubbles",
        "rays",
        "neon",
        "shine",
        "bokeh",
        "gold",
        "frame",
    ] = "confetti"
    ta: Literal["none", "pop", "rise", "slide", "fade", "type"] = "pop"
    t: str = Field(default="", max_length=60)  # title (a line break starts a second line)
    s: str = Field(default="", max_length=90)  # line under the title
    b: str = Field(default="", max_length=30)  # small badge above the title
    f: Literal[
        "bold",
        "condensed",
        "script",
        "serif",
        "luxe",
        "italic",
        "elegant",
        "modern",
        "clean",
        "warm",
        "tele",
    ] = "bold"
    c1: str = "#1E1B4B"  # background, top left
    c2: str = "#7C3AED"  # background, bottom right (same as c1 = plain colour)
    tc: str = "#FFFFFF"  # words
    ac: str = "#FACC15"  # accent: badge, glow, effect colour
    h: int = Field(default=240, ge=140, le=360)
    g: Literal["linear", "mesh"] = "linear"  # background: diagonal gradient or soft colour mesh
    u: str = Field(default="", max_length=16)  # countdown to this UTC time, YYYY-MM-DDTHH:MM

    @field_validator("c1", "c2", "tc", "ac", mode="before")
    @classmethod
    def _colour(cls, v: object) -> str:
        return _hex(str(v))

    @field_validator("t", "s", "b", mode="before")
    @classmethod
    def _text(cls, v: object) -> str:
        return re.sub(r"[\x00-\x09\x0b-\x1f]", "", str(v or "")).strip()

    @field_validator("u", mode="before")
    @classmethod
    def _until(cls, v: object) -> str:
        v = str(v or "").strip()
        if v and not re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$", v):
            raise ValueError("Use a time like 2026-11-27T23:59.")
        return v

    def key(self, now: datetime | None = None) -> str:
        """A file name for this picture. A countdown's name changes every minute."""
        raw = f"v{DRAWING_VERSION}:" + self.model_dump_json()
        if self.u:
            raw += (now or datetime.now(UTC)).strftime("%Y%m%d%H%M")
        return hashlib.sha256(raw.encode()).hexdigest()[:40]


# ---------------------------------------------------------------- drawing helpers


def _rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def _mix(a: tuple[int, int, int], b: tuple[int, int, int], k: float) -> tuple[int, int, int]:
    return (
        round(a[0] + (b[0] - a[0]) * k),
        round(a[1] + (b[1] - a[1]) * k),
        round(a[2] + (b[2] - a[2]) * k),
    )


def _lum(c: tuple[int, int, int]) -> float:
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]


@lru_cache(maxsize=96)
def _font(face: tuple[str, int | None], size: int) -> ImageFont.FreeTypeFont:
    f = ImageFont.truetype(str(FONT_DIR / face[0]), size)
    if face[1] is not None:
        # Set the weight axis; other axes (optical size...) keep or take their best value.
        vals: list[float] = []
        for ax in f.get_variation_axes():
            raw = ax["name"]
            name = (raw.decode() if isinstance(raw, bytes) else str(raw)).lower()
            lo, hi = float(ax["minimum"] or 0), float(ax["maximum"] or 0)
            if name.startswith("weight"):
                vals.append(float(face[1]))
            elif name.startswith("optical"):
                vals.append(min(hi, max(lo, float(size))))
            else:
                vals.append(float(ax["default"] or lo))
        f.set_variation_by_axes(vals)
    return f


def _width(font: ImageFont.FreeTypeFont, text: str, track: float = 0) -> float:
    return font.getlength(text) + track * max(0, len(text) - 1)


def _mesh(spec: MotionSpec, w: int, h: int) -> Image.Image:
    """Soft pools of colour melting into each other, as modern product pages use."""
    a, b, c = _rgb(spec.c1), _rgb(spec.c2), _rgb(spec.ac)
    sw, sh = 120, max(30, round(120 * h / w))
    img = Image.new("RGB", (sw, sh), a)
    d = ImageDraw.Draw(img)
    for cx, cy, r, col in (
        (0.95, 0.05, 0.75, b),
        (0.10, 1.00, 0.65, _mix(b, c, 0.3)),
        (0.55, 0.55, 0.35, _mix(a, c, 0.2)),
        (0.05, 0.00, 0.40, _mix(a, (255, 255, 255), 0.18)),
    ):
        rr = r * sw
        d.ellipse((cx * sw - rr, cy * sh - rr, cx * sw + rr, cy * sh + rr), fill=col)
    img = img.filter(ImageFilter.GaussianBlur(sw / 7))
    return img.resize((w, h), Image.Resampling.BICUBIC).convert("RGBA")


def _background(spec: MotionSpec, w: int, h: int) -> Image.Image:
    if spec.g == "mesh":
        return _mesh(spec, w, h)
    a, b = _rgb(spec.c1), _rgb(spec.c2)
    # Diagonal gradient: a small one stretched up is smooth and fast.
    small = Image.new("RGB", (64, 64))
    small.putdata([_mix(a, b, (x + y) / 126) for y in range(64) for x in range(64)])
    bg = small.resize((w, h), Image.Resampling.BICUBIC).convert("RGBA")
    # A soft light in the middle gives depth.
    glow = Image.new("L", (w, h), 0)
    ImageDraw.Draw(glow).ellipse((w * 0.15, -h * 0.4, w * 0.85, h * 1.1), fill=70)
    glow = glow.filter(ImageFilter.GaussianBlur(h / 3))
    light = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    light.putalpha(glow.point(lambda v: v * 0.45))
    return Image.alpha_composite(bg, light)


def _fit(
    text: str, face: tuple[str, int | None], want: int, max_w: int, lo: int = 14, track: float = 0
) -> ImageFont.FreeTypeFont:
    size = want
    while size > lo:
        f = _font(face, size)
        if max((_width(f, line, track) for line in text.split("\n")), default=0) <= max_w:
            return f
        size -= 2
    return _font(face, lo)


class Layer:
    """Words drawn once on their own transparent picture, then moved frame by frame."""

    def __init__(self, img: Image.Image, x: int, y: int) -> None:
        self.img, self.x, self.y = img, x, y

    def put(
        self,
        frame: Image.Image,
        *,
        scale: float = 1,
        dx: float = 0,
        dy: float = 0,
        alpha: float = 1,
    ) -> None:
        if alpha <= 0.01:
            return
        img = self.img
        x, y = self.x + dx, self.y + dy
        if abs(scale - 1) > 0.005:
            w, h = max(1, round(img.width * scale)), max(1, round(img.height * scale))
            x += (img.width - w) / 2
            y += (img.height - h) / 2
            img = img.resize((w, h), Image.Resampling.BICUBIC)
        if alpha < 0.99:
            img = img.copy()
            img.putalpha(img.getchannel("A").point(lambda v: round(v * alpha)))
        _paste(frame, img, round(x), round(y))


def _paste(frame: Image.Image, img: Image.Image, x: int, y: int) -> None:
    left, top = max(0, -x), max(0, -y)
    right, bottom = min(img.width, frame.width - x), min(img.height, frame.height - y)
    if right <= left or bottom <= top:
        return
    frame.alpha_composite(img, (x + left, y + top), (left, top, right, bottom))


def _text_layer(
    lines: list[str],
    font: ImageFont.FreeTypeFont,
    color: tuple[int, int, int],
    *,
    shadow: bool,
    glow: tuple[int, int, int] | None = None,
    spacing: int = 4,
    track: float = 0,
) -> Image.Image:
    asc, desc = font.getmetrics()
    line_h = asc + desc
    width = max(round(_width(font, line, track)) for line in lines) + 40
    height = line_h * len(lines) + spacing * (len(lines) - 1) + 40
    img = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    mask = Image.new("L", (width, height), 0)
    d = ImageDraw.Draw(mask)
    for i, line in enumerate(lines):
        x = (width - _width(font, line, track)) / 2
        y = 20 + i * (line_h + spacing)
        if not track:
            d.text((x, y), line, font=font, fill=255)
            continue
        for ch in line:  # spaced capitals, letter by letter
            d.text((x, y), ch, font=font, fill=255)
            x += font.getlength(ch) + track
    if glow:
        g = Image.new("RGBA", (width, height), (*glow, 0))
        g.putalpha(mask.filter(ImageFilter.GaussianBlur(9)).point(lambda v: min(255, v * 2)))
        img = Image.alpha_composite(img, g)
    elif shadow:
        sh = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        sh.putalpha(mask.filter(ImageFilter.GaussianBlur(5)).point(lambda v: round(v * 0.45)))
        img = Image.alpha_composite(
            img, sh.transform(sh.size, Image.Transform.AFFINE, (1, 0, 0, 0, 1, -3))
        )
    solid = Image.new("RGBA", (width, height), (*color, 0))
    solid.putalpha(mask)
    return Image.alpha_composite(img, solid)


def _badge(
    text: str, accent: tuple[int, int, int], premium: bool = False, modern: bool = False
) -> Image.Image:
    if modern:
        font = _font(("Inter.ttf", 600), 13)
        w, h = round(font.getlength(text) + 28), 28
        img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        d.rounded_rectangle((0, 0, w - 1, h - 1), radius=h // 2, fill=(*accent, 255))
        ink = (17, 17, 17) if _lum(accent) > 150 else (255, 255, 255)
        d.text((14, 6), text, font=font, fill=(*ink, 255))
        return img
    label = text.upper()
    if premium:
        # A thin outlined tag in small spaced capitals.
        font = _font(CAPS_FONT, 12)
        spacing = 3.6
    else:
        font = _font(BADGE_FONT, 15)
        spacing = 2.4
    tw = sum(font.getlength(ch) + spacing for ch in label) - spacing
    w, h = round(tw + (40 if premium else 34)), 30
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if premium:
        d.rounded_rectangle((0, 0, w - 1, h - 1), radius=3, outline=(*accent, 255), width=1)
        ink = accent
        x, top = 20.0, 7
    else:
        d.rounded_rectangle((0, 0, w - 1, h - 1), radius=h // 2, fill=(*accent, 255))
        ink = (15, 23, 42) if _lum(accent) > 150 else (255, 255, 255)
        x, top = 17.0, 4
    for ch in label:
        d.text((x, top), ch, font=font, fill=(*ink, 255))
        x += font.getlength(ch) + spacing
    return img


# ---------------------------------------------------------------- effects (behind the words)


class Effect:
    """Moving shapes. `draw(t)` with t in [0, 1) loops without a jump."""

    def __init__(self, spec: MotionSpec, w: int, h: int) -> None:
        self.spec, self.w, self.h = spec, w, h
        self.rnd = random.Random(spec.key())  # noqa: S311 - only places shapes
        self.accent = _rgb(spec.ac)
        self.text = _rgb(spec.tc)

    def palette(self) -> list[tuple[int, int, int]]:
        return [
            self.accent,
            self.text,
            _mix(self.accent, (255, 255, 255), 0.5),
            (244, 63, 94),
            (56, 189, 248),
            (52, 211, 153),
        ]

    def draw(self, layer: Image.Image, t: float) -> None:  # pragma: no cover - overridden
        pass


class Confetti(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        cols = self.palette()
        self.bits = [
            (
                self.rnd.uniform(0, self.w),
                self.rnd.uniform(0, 1),
                self.rnd.choice((1, 1, 2)),
                self.rnd.uniform(8, 14),
                self.rnd.uniform(0, 1),
                self.rnd.choice(cols),
                self.rnd.uniform(8, 22),
                self.rnd.choice((1, 2)),
            )
            for _ in range(80)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        span = self.h + 30
        for x0, y0, speed, size, ph, col, sway, spin in self.bits:
            y = ((y0 + t * speed) % 1) * span - 15
            x = x0 + math.sin(2 * math.pi * (t * speed + ph)) * sway
            turn = math.cos(2 * math.pi * (t * spin + ph))
            w = max(1.5, size * abs(turn))
            hh = size * 0.55
            shade = col if turn > 0 else _mix(col, (0, 0, 0), 0.25)
            d.rectangle((x - w / 2, y - hh / 2, x + w / 2, y + hh / 2), fill=(*shade, 255))


class Snow(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        self.flakes = [
            (
                self.rnd.uniform(0, self.w),
                self.rnd.uniform(0, 1),
                self.rnd.choice((1, 1, 2)),
                self.rnd.uniform(1.5, 4.2),
                self.rnd.uniform(0, 1),
                self.rnd.uniform(6, 16),
            )
            for _ in range(90)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        for x0, y0, speed, r, ph, sway in self.flakes:
            y = ((y0 + t * speed) % 1) * (self.h + 10) - 5
            x = x0 + math.sin(2 * math.pi * (t + ph)) * sway
            a = round(150 + 100 * (r - 1.5) / 2.7)
            d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 255, 255, a))


def _star(d: ImageDraw.ImageDraw, x: float, y: float, r: float, col: tuple[int, ...]) -> None:
    if r < 0.6:
        return
    k = r * 0.28
    d.polygon(
        [
            (x, y - r),
            (x + k, y - k),
            (x + r, y),
            (x + k, y + k),
            (x, y + r),
            (x - k, y + k),
            (x - r, y),
            (x - k, y - k),
        ],
        fill=col,
    )


class Sparkle(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        self.stars = [
            (
                self.rnd.uniform(10, self.w - 10),
                self.rnd.uniform(8, self.h - 8),
                self.rnd.uniform(4, 11),
                self.rnd.uniform(0, 1),
                self.rnd.choice((1, 2)),
            )
            for _ in range(34)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        warm = _mix(self.accent, (255, 255, 255), 0.55)
        for x, y, r, ph, speed in self.stars:
            k = max(0.0, math.sin(2 * math.pi * (t * speed + ph)))
            _star(d, x, y, r * k, (*warm, round(255 * k)))
            if k > 0.6:
                d.ellipse((x - 1.5, y - 1.5, x + 1.5, y + 1.5), fill=(255, 255, 255, 255))


class Fireworks(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        cols = self.palette()
        self.bursts = [
            (
                self.rnd.uniform(60, self.w - 60),
                self.rnd.uniform(35, self.h * 0.55),
                i / 6 + self.rnd.uniform(0, 0.05),
                self.rnd.choice(cols),
                self.rnd.uniform(45, 85),
            )
            for i in range(6)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        for x, y, start, col, radius in self.bursts:
            age = (t - start) % 1
            life = 0.55
            if age > life:
                continue
            k = age / life
            fade = 1 - k
            r = radius * (1 - (1 - k) ** 3)
            drop = 18 * k * k
            for i in range(18):
                ang = 2 * math.pi * i / 18
                px, py = x + math.cos(ang) * r, y + math.sin(ang) * r + drop
                tail = r * 0.75
                qx, qy = x + math.cos(ang) * tail, y + math.sin(ang) * tail + drop * 0.7
                d.line((qx, qy, px, py), fill=(*col, round(200 * fade)), width=2)
                d.ellipse((px - 2, py - 2, px + 2, py + 2), fill=(255, 255, 255, round(255 * fade)))


def _heart(d: ImageDraw.ImageDraw, x: float, y: float, s: float, col: tuple[int, ...]) -> None:
    pts = []
    for i in range(24):
        a = 2 * math.pi * i / 24
        hx = 16 * math.sin(a) ** 3
        hy = 13 * math.cos(a) - 5 * math.cos(2 * a) - 2 * math.cos(3 * a) - math.cos(4 * a)
        pts.append((x + hx * s / 16, y - hy * s / 16))
    d.polygon(pts, fill=col)


class Hearts(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        cols = [self.accent, (244, 63, 94), (251, 113, 133), (255, 255, 255)]
        self.items = [
            (
                self.rnd.uniform(0, self.w),
                self.rnd.uniform(0, 1),
                self.rnd.uniform(6, 15),
                self.rnd.uniform(0, 1),
                self.rnd.choice(cols),
                self.rnd.choice((1, 1, 2)),
            )
            for _ in range(26)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        for x0, y0, s, ph, col, speed in self.items:
            y = self.h + 20 - ((y0 + t * speed) % 1) * (self.h + 40)
            x = x0 + math.sin(2 * math.pi * (t * speed + ph)) * 12
            _heart(d, x, y, s, (*col, 200))


class Bubbles(Effect):
    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        self.items = [
            (
                self.rnd.uniform(0, self.w),
                self.rnd.uniform(0, 1),
                self.rnd.uniform(5, 20),
                self.rnd.uniform(0, 1),
                self.rnd.choice((1, 1, 2)),
            )
            for _ in range(30)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        col = _mix(self.accent, (255, 255, 255), 0.4)
        for x0, y0, r, ph, speed in self.items:
            y = self.h + 25 - ((y0 + t * speed) % 1) * (self.h + 50)
            x = x0 + math.sin(2 * math.pi * (t * 2 + ph)) * 6
            d.ellipse((x - r, y - r, x + r, y + r), fill=(*col, 40), outline=(*col, 170), width=2)
            d.ellipse(
                (x - r * 0.45, y - r * 0.55, x - r * 0.1, y - r * 0.2), fill=(255, 255, 255, 150)
            )


class Rays(Effect):
    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        cx, cy = self.w / 2, self.h / 2
        r = self.w
        n = 16
        for i in range(n):
            a0 = 2 * math.pi * (i / n + t / n)
            a1 = a0 + math.pi / n
            d.polygon(
                [
                    (cx, cy),
                    (cx + math.cos(a0) * r, cy + math.sin(a0) * r),
                    (cx + math.cos(a1) * r, cy + math.sin(a1) * r),
                ],
                fill=(*self.accent, 34),
            )


class Bokeh(Effect):
    """Soft out-of-focus lights drifting slowly: a rich, calm background."""

    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        warm = _mix(self.accent, (255, 255, 255), 0.35)
        cols = [self.accent, warm, _mix(self.accent, _rgb(self.spec.c2), 0.4)]
        self.items = [
            (
                self.rnd.uniform(-20, self.w + 20),
                self.rnd.uniform(0, self.h),
                self.rnd.choice((10, 14, 20, 28, 38)),
                self.rnd.uniform(0, 1),
                self.rnd.choice(cols),
                self.rnd.uniform(60, 150),
                self.rnd.choice((-1, 1)),
            )
            for _ in range(15)
        ]
        self.sprites: dict[tuple[int, tuple[int, int, int]], Image.Image] = {}

    def _sprite(self, r: int, col: tuple[int, int, int]) -> Image.Image:
        key = (r, col)
        if key not in self.sprites:
            pad = 8
            m = Image.new("L", (2 * (r + pad), 2 * (r + pad)), 0)
            md = ImageDraw.Draw(m)
            md.ellipse((pad, pad, pad + 2 * r, pad + 2 * r), fill=120)
            md.ellipse((pad + 2, pad + 2, pad + 2 * r - 2, pad + 2 * r - 2), fill=70)
            m = m.filter(ImageFilter.GaussianBlur(max(1.5, r / 7)))
            img = Image.new("RGBA", m.size, (*col, 0))
            img.putalpha(m)
            self.sprites[key] = img
        return self.sprites[key]

    def draw(self, layer: Image.Image, t: float) -> None:
        for x0, y0, r, ph, col, drift, way in self.items:
            x = x0 + way * math.sin(2 * math.pi * (t + ph)) * drift * 0.25
            y = y0 + math.cos(2 * math.pi * (t + ph)) * 10
            k = 0.55 + 0.45 * math.sin(2 * math.pi * (t + ph)) ** 2
            sp = self._sprite(r, col)
            if k < 0.98:
                sp = sp.copy()
                sp.putalpha(sp.getchannel("A").point(lambda v, k=k: round(v * k)))
            _paste(layer, sp, round(x - sp.width / 2), round(y - sp.height / 2))


class Gold(Effect):
    """Fine gold dust drifting down, with a few glints catching the light."""

    def __init__(self, *a: object) -> None:
        super().__init__(*a)  # type: ignore[arg-type]
        gold = self.accent
        self.cols = [gold, _mix(gold, (255, 255, 255), 0.5), _mix(gold, (120, 80, 20), 0.3)]
        self.dust = [
            (
                self.rnd.uniform(0, self.w),
                self.rnd.uniform(0, 1),
                self.rnd.uniform(0.7, 2.0),
                self.rnd.uniform(0, 1),
                self.rnd.choice(self.cols),
                self.rnd.choice((1, 1, 2)),
            )
            for _ in range(110)
        ]
        self.glints = [
            (
                self.rnd.uniform(20, self.w - 20),
                self.rnd.uniform(14, self.h - 14),
                self.rnd.uniform(5, 9),
                self.rnd.uniform(0, 1),
            )
            for _ in range(9)
        ]

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        for x0, y0, r, ph, col, speed in self.dust:
            y = ((y0 + t * speed) % 1) * (self.h + 10) - 5
            x = x0 + math.sin(2 * math.pi * (t * speed + ph)) * 8
            a = round(140 + 115 * abs(math.sin(2 * math.pi * (t * 2 + ph))))
            d.ellipse((x - r, y - r, x + r, y + r), fill=(*col, a))
        light = _mix(self.accent, (255, 255, 255), 0.7)
        for x, y, r, ph in self.glints:
            k = max(0.0, math.sin(2 * math.pi * (t + ph))) ** 3
            _star(d, x, y, r * k, (*light, round(255 * k)))


class Frame(Effect):
    """A fine double rule inset from the edge, with a light running round it."""

    def draw(self, layer: Image.Image, t: float) -> None:
        d = ImageDraw.Draw(layer)
        a = self.accent
        for inset, alpha in ((12, 200), (17, 110)):
            d.rectangle((inset, inset, self.w - 1 - inset, self.h - 1 - inset), outline=(*a, alpha))
        # Corner diamonds.
        for cx, cy in ((12, 12), (self.w - 13, 12), (12, self.h - 13), (self.w - 13, self.h - 13)):
            d.polygon([(cx, cy - 4), (cx + 4, cy), (cx, cy + 4), (cx - 4, cy)], fill=(*a, 255))
        # A short bright run along the outer rule, going round once per loop.
        x0, y0, x1, y1 = 12, 12, self.w - 13, self.h - 13
        per = 2 * ((x1 - x0) + (y1 - y0))
        light = _mix(a, (255, 255, 255), 0.65)
        for j in range(60):
            px: float
            py: float
            p = (t * per - j * 1.2) % per
            k = 1 - j / 60
            if p < x1 - x0:
                px, py = x0 + p, y0
            elif p < (x1 - x0) + (y1 - y0):
                px, py = x1, y0 + p - (x1 - x0)
            elif p < 2 * (x1 - x0) + (y1 - y0):
                px, py = x1 - (p - (x1 - x0) - (y1 - y0)), y1
            else:
                px, py = x0, y1 - (p - 2 * (x1 - x0) - (y1 - y0))
            rr = 0.8 + 1.4 * k
            d.ellipse((px - rr, py - rr, px + rr, py + rr), fill=(*light, round(255 * k)))


EFFECT_CLASSES: dict[str, type[Effect]] = {
    "confetti": Confetti,
    "snow": Snow,
    "sparkle": Sparkle,
    "fireworks": Fireworks,
    "hearts": Hearts,
    "bubbles": Bubbles,
    "rays": Rays,
    "bokeh": Bokeh,
    "gold": Gold,
    "frame": Frame,
}


# ---------------------------------------------------------------- the picture


def _ease_out_back(k: float) -> float:
    c1 = 1.70158
    c3 = c1 + 1
    return 1 + c3 * (k - 1) ** 3 + c1 * (k - 1) ** 2


def _ease_out(k: float) -> float:
    return 1 - (1 - k) ** 3


def _countdown_text(until: str, now: datetime) -> list[tuple[str, str]]:
    end = datetime.strptime(until, "%Y-%m-%dT%H:%M").replace(tzinfo=UTC)
    left = max(0, int((end - now).total_seconds()))
    d, rest = divmod(left, 86400)
    h, rest = divmod(rest, 3600)
    m, s = divmod(rest, 60)
    return [(f"{d:02d}", "DAYS"), (f"{h:02d}", "HOURS"), (f"{m:02d}", "MINS"), (f"{s:02d}", "SECS")]


def _clock(spec: MotionSpec, parts: list[tuple[str, str]]) -> Image.Image:
    if spec.f in MODERN:
        return _soft_clock(spec, parts)
    premium = spec.f in PREMIUM
    if premium:
        num = _font(FONT_FILES[spec.f] if spec.f != "italic" else FONT_FILES["luxe"], 36)
        lab = _font(CAPS_FONT, 10)
    else:
        num = _font(FONT_FILES["condensed"] if spec.f != "script" else FONT_FILES["bold"], 40)
        lab = _font(BADGE_FONT, 11)
    box_w, box_h, gap = 78, 70, 12
    w = 4 * box_w + 3 * gap
    img = Image.new("RGBA", (w, box_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    text = _rgb(spec.tc)
    tile = (*_mix(_rgb(spec.c1), (0, 0, 0), 0.35), 200)
    for i, (n, label) in enumerate(parts):
        x = i * (box_w + gap)
        if premium:
            d.rectangle(
                (x, 0, x + box_w - 1, box_h - 1),
                fill=(*tile[:3], 120),
                outline=(*_rgb(spec.ac), 200),
            )
        else:
            d.rounded_rectangle(
                (x, 0, x + box_w - 1, box_h - 1),
                radius=12,
                fill=tile,
                outline=(*_rgb(spec.ac), 255),
                width=2,
            )
        nw = num.getlength(n)
        d.text((x + (box_w - nw) / 2, 4 if premium else 2), n, font=num, fill=(*text, 255))
        track = 2.0 if premium else 0.0
        lw = _width(lab, label, track)
        lx = x + (box_w - lw) / 2
        for ch in label:
            d.text((lx, box_h - 19), ch, font=lab, fill=(*_rgb(spec.ac), 255))
            lx += lab.getlength(ch) + track
    return img


def _soft_clock(spec: MotionSpec, parts: list[tuple[str, str]]) -> Image.Image:
    """Soft rounded tiles, light numbers, small quiet labels."""
    num = _font(("Inter.ttf", 600), 34)
    lab = _font(("Inter.ttf", 500), 11)
    box_w, box_h, gap = 78, 72, 10
    img = Image.new("RGBA", (4 * box_w + 3 * gap, box_h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    text, bg = _rgb(spec.tc), _rgb(spec.c1)
    light = _lum(bg) > 150
    tile = (255, 255, 255, 210) if light else (255, 255, 255, 26)
    quiet = _mix(text, bg, 0.45)
    for i, (n, label) in enumerate(parts):
        x = i * (box_w + gap)
        d.rounded_rectangle((x, 0, x + box_w - 1, box_h - 1), radius=14, fill=tile)
        d.text((x + (box_w - num.getlength(n)) / 2, 8), n, font=num, fill=(*text, 255))
        word = label.lower()
        d.text(
            (x + (box_w - lab.getlength(word)) / 2, box_h - 20), word, font=lab, fill=(*quiet, 255)
        )
    return img


def render(spec: MotionSpec, now: datetime | None = None) -> bytes:
    """The GIF's bytes."""
    w, h = WIDTH, spec.h
    now = now or datetime.now(UTC)
    bg = _background(spec, w, h)
    text = _rgb(spec.tc)
    accent = _rgb(spec.ac)

    # Words, each on its own layer so they can move separately.
    title_lines = [x for x in spec.t.split("\n") if x.strip()][:2] or [""]
    has_title = bool(spec.t.strip())
    countdown = bool(spec.u)
    sub_h = 0
    sub_font = None
    premium = spec.f in PREMIUM
    modern = spec.f in MODERN
    sub_text = spec.s.upper() if premium else spec.s
    sub_track = 3.2 if premium else 0
    if spec.s and not countdown:
        if premium:
            sub_font = _fit(
                sub_text, CAPS_FONT, max(12, min(15, round(h * 0.06))), w - 70, 10, sub_track
            )
        elif modern:
            sub_font = _fit(spec.s, TEXT_FONT, max(15, min(21, round(h * 0.075))), w - 70)
        else:
            sub_font = _fit(spec.s, SUB_FONT, max(15, min(22, round(h * 0.085))), w - 60)
        sub_h = sum(sub_font.getmetrics()) + (14 if premium else 8)
    clock_h = (88 if modern else 74) if countdown else 0
    badge_h = 38 if spec.b else 0
    room = h - 30 - sub_h - badge_h - clock_h
    want = room / (len(title_lines) * 1.25) if has_title else 0
    if spec.f == "condensed":
        want *= 1.15
    if modern:
        want = min(want * 0.75, 54)  # quieter headline, more space around it
    if countdown:
        want = min(want, h * 0.2)
    # tight, like product headlines
    title_track = -0.025 * want if spec.f in ("clean", "tele") else 0
    title_font = _fit(
        spec.t,
        FONT_FILES[spec.f],
        max(18, min(84, round(want))),
        w - (140 if modern else 60),
        16,
        title_track,
    )
    title_track = -0.025 * title_font.size if spec.f in ("clean", "tele") else 0
    glow = accent if spec.fx == "neon" else None
    title_img = (
        _text_layer(
            title_lines,
            title_font,
            text,
            shadow=not modern,
            glow=glow,
            spacing=-6 if spec.f == "condensed" else 0,
            track=title_track,
        )
        if has_title
        else None
    )
    content_h = badge_h + (title_img.height - 40 if title_img else 0) + sub_h + clock_h
    y = (h - content_h) / 2
    layers: dict[str, Layer] = {}
    if spec.b:
        bimg = _badge(spec.b, accent, premium, modern)
        layers["badge"] = Layer(bimg, round((w - bimg.width) / 2), round(y))
        y += badge_h
    if title_img:
        layers["title"] = Layer(title_img, round((w - title_img.width) / 2), round(y - 20))
        y += title_img.height - 40
    if sub_font:
        if premium:
            sub_col = _mix(text, accent, 0.55)
        elif modern:
            sub_col = _mix(text, _rgb(spec.c1), 0.3)
        else:
            sub_col = _mix(text, _rgb(spec.c2), 0.12)
        simg = _text_layer(
            [sub_text], sub_font, sub_col, shadow=not (premium or modern), track=sub_track
        )
        layers["sub"] = Layer(
            simg, round((w - simg.width) / 2), round(y - 16 + (6 if premium else 0))
        )
        y += sub_h

    effect_cls = EFFECT_CLASSES.get(spec.fx)
    effect = effect_cls(spec, w, h) if effect_cls else None
    shine_band = None
    if spec.fx == "shine" and title_img:
        shine_band = title_img.getchannel("A")

    frames: list[Image.Image] = []
    durations: list[int] = []
    pal: Image.Image | None = None

    def frame(
        t: float, intro: float, clock_parts: list[tuple[str, str]] | None = None
    ) -> Image.Image:
        img = base.copy()
        if effect:
            fx = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            effect.draw(fx, t)
            img.alpha_composite(fx)
        k = min(1.0, max(0.0, intro))
        neon = spec.fx == "neon" and "title" in layers
        _words(img, layers, spec.ta, k, skip=("title",) if neon else ())
        if neon:
            # A neon sign: steady glow with a quick flicker now and then.
            flick = 0.35 if (t * 7) % 1 < 0.08 else 0.75 + 0.25 * math.sin(2 * math.pi * t * 3)
            layers["title"].put(img, alpha=min(1.0, flick if k >= 1 else k))
        if shine_band is not None and k >= 1:
            _shine(img, layers["title"], shine_band, t)
        if clock_parts is not None:
            c = _clock(spec, clock_parts)
            _paste(img, c, round((w - c.width) / 2), round(y + (14 if modern else 2)))
        return img.convert("RGB")

    # One palette for every frame keeps colours steady. The background is dithered once into
    # it, so its smooth gradient stays smooth and the same in every frame (and compresses well).
    base = bg
    first_clock = _countdown_text(spec.u, now.replace(microsecond=0)) if countdown else None
    sample = frame(0.37, 1, first_clock)
    pal = sample.quantize(colors=255, method=Image.Quantize.MEDIANCUT)
    base = (
        bg.convert("RGB").quantize(palette=pal, dither=Image.Dither.FLOYDSTEINBERG).convert("RGBA")
    )

    if countdown:
        for i in range(60):
            parts = _countdown_text(spec.u, now.replace(microsecond=0) + timedelta(seconds=i))
            frames.append(frame(i / 60, 1, parts))
            durations.append(1000)
        loop: int | None = None  # play once and stop on the last second shown
    else:
        moving = bool(effect) or spec.fx in ("neon", "shine")
        # Modern lettering keeps still over a moving background: the words come in only on a
        # banner that plays once, so they never keep disappearing and coming back.
        intro_n = 0 if spec.ta == "none" or (modern and moving) else 12
        slow = spec.fx == "bokeh"  # soft lights change every pixel: fewer, longer frames
        hold_n = 16 if slow else 30 if moving else 1
        total = intro_n + hold_n
        frames.append(frame(0.5, 1))  # the finished picture first
        durations.append(20 if total > 1 else 1000)
        for i in range(total):
            t = i / total
            if slow:  # lights stand still while the words come in, then drift
                t = 0 if i < intro_n else (i - intro_n) / hold_n
            frames.append(frame(t, (i + 1) / intro_n if intro_n and i < intro_n else 1))
            durations.append(55 if i < intro_n else 150 if slow else 80)
        # Words coming in over a still background play once and stay; moving ones loop.
        loop = 0 if moving else None
    return _encode(frames, durations, loop, pal)


def _words(
    img: Image.Image, layers: dict[str, Layer], anim: str, k: float, skip: tuple[str, ...] = ()
) -> None:
    order = [("badge", 0.0), ("title", 0.12), ("sub", 0.35)]
    for name, delay in order:
        layer = layers.get(name)
        if not layer or name in skip:
            continue
        if anim == "none" or k >= 1:
            layer.put(img)
            continue
        p = min(1.0, max(0.0, (k - delay) / (1 - delay)))
        if anim == "pop":
            layer.put(
                img, scale=0.4 + 0.6 * _ease_out_back(p) if p > 0 else 0.4, alpha=min(1, p * 2.5)
            )
        elif anim == "rise":
            layer.put(img, dy=(1 - _ease_out(p)) * 30, alpha=p)
        elif anim == "slide":
            side = -1 if name != "sub" else 1
            layer.put(img, dx=side * (1 - _ease_out(p)) * 420, alpha=min(1, p * 2))
        elif anim == "fade":
            layer.put(img, alpha=p)
        elif anim == "type":
            if name == "title":
                cut = round(layer.img.width * p)
                if cut > 0:
                    _paste(img, layer.img.crop((0, 0, cut, layer.img.height)), layer.x, layer.y)
            else:
                layer.put(img, alpha=p)


def _shine(img: Image.Image, layer: Layer, alpha: Image.Image, t: float) -> None:
    """A band of light passing over the title."""
    w, h = alpha.size
    pos = (t * 1.6 - 0.3) * (w + h)
    band = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(band)
    d.polygon([(pos, 0), (pos + 46, 0), (pos + 46 - h, h), (pos - h, h)], fill=200)
    band = band.filter(ImageFilter.GaussianBlur(8))
    light = Image.new("RGBA", (w, h), (255, 255, 255, 0))
    light.putalpha(ImageChops.multiply(band, alpha))
    _paste(img, light, layer.x, layer.y)


def _encode(
    frames: list[Image.Image], durations: list[int], loop: int | None, pal: Image.Image
) -> bytes:
    out = [f.quantize(palette=pal, dither=Image.Dither.NONE) for f in frames]
    buf = io.BytesIO()
    kw: dict[str, object] = {
        "save_all": True,
        "append_images": out[1:],
        "duration": durations,
        "optimize": True,
        "disposal": 1,
    }
    if loop is not None:
        kw["loop"] = loop
    out[0].save(buf, format="GIF", **kw)
    return buf.getvalue()


# ---------------------------------------------------------------- cache


def cached(cache_dir: Path, spec: MotionSpec, *, now: datetime | None = None) -> Path | None:
    path = cache_dir / f"{spec.key(now)}.gif"
    return path if path.is_file() else None


def make(cache_dir: Path, spec: MotionSpec, *, now: datetime | None = None) -> Path:
    """Make (or reuse) the picture on disk."""
    path = cache_dir / f"{spec.key(now)}.gif"
    if path.is_file():
        return path
    cache_dir.mkdir(parents=True, exist_ok=True)
    data = render(spec, now)
    fd, tmp = tempfile.mkstemp(dir=cache_dir, suffix=".part")
    with os.fdopen(fd, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)
    _prune(cache_dir)
    return path


def _prune(cache_dir: Path) -> None:
    files = sorted(cache_dir.glob("*.gif"), key=lambda p: p.stat().st_mtime)
    for old in files[: max(0, len(files) - MAX_CACHE_FILES)]:
        with contextlib.suppress(OSError):
            old.unlink()


def spec_json(spec: MotionSpec) -> str:
    return json.dumps(spec.model_dump(), sort_keys=True)
