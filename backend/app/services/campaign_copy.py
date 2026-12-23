"""The small copy icon beside a promo or coupon code in campaign emails.

Mail apps never run scripts, so an email can't copy anything by itself. The icon is a link to a
small public page (`/api/v1/c/k?c=SUMMER20`) that copies the code and shows it with a Copy
button. The icon is a PNG in the code's own colour (`/api/v1/c/k.png?c=EA580C`), since Gmail and
Outlook don't show SVG.
"""

from __future__ import annotations

import contextlib
import io
import os
import re
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw
from pydantic import BaseModel, Field

# What a shop's promo code can be made of. The page shows nothing else, so the address can't be
# used to put somebody's own words on this site.
CODE = re.compile(r"[A-Za-z0-9_-]{1,40}")
COLOR = re.compile(r"[0-9A-Fa-f]{6}")
MAX_CACHE_FILES = 500
SIZE = 72  # px; shown at 18, so it stays sharp on every screen


class IconSpec(BaseModel):
    c: str = Field(default="0F172A", pattern=r"^[0-9A-Fa-f]{6}$")


def render(spec: IconSpec) -> bytes:
    """Two overlapping sheets, drawn as outlines on a transparent background."""
    ss = 4  # drawn larger, then scaled down for smooth edges
    u = SIZE * ss / 24  # the icon is laid out on a 24 x 24 grid
    line, r = round(2 * u), round(3 * u)
    mask = Image.new("L", (SIZE * ss, SIZE * ss), 0)
    d = ImageDraw.Draw(mask)

    def box(x0: float, y0: float, x1: float, y1: float) -> tuple[int, int, int, int]:
        return round(x0 * u), round(y0 * u), round(x1 * u) - 1, round(y1 * u) - 1

    d.rounded_rectangle(box(1, 1, 17, 17), radius=r, outline=255, width=line)
    d.rounded_rectangle(box(5, 5, 24, 24), radius=r, fill=0)  # a gap where the front sheet lies
    d.rounded_rectangle(box(7, 7, 23, 23), radius=r, outline=255, width=line)
    mask = mask.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    img = Image.new("RGBA", (SIZE, SIZE), f"#{spec.c}")
    img.putalpha(mask)
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def cached(cache_dir: Path, spec: IconSpec) -> Path | None:
    path = cache_dir / f"{spec.c.upper()}.png"
    return path if path.is_file() else None


def make(cache_dir: Path, spec: IconSpec) -> Path:
    """Make (or reuse) the icon on disk."""
    path = cached(cache_dir, spec)
    if path is not None:
        return path
    path = cache_dir / f"{spec.c.upper()}.png"
    cache_dir.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=cache_dir, suffix=".part")
    with os.fdopen(fd, "wb") as fh:
        fh.write(render(spec))
    os.replace(tmp, path)
    files = sorted(cache_dir.glob("*.png"), key=lambda p: p.stat().st_mtime)
    for old in files[: max(0, len(files) - MAX_CACHE_FILES)]:
        with contextlib.suppress(OSError):
            old.unlink()
    return path


# What the emailed one-time codes are made of (sign-in, new device, confirming a clean-up).
ONE_TIME = re.compile(r"[0-9]{4,10}")


def one_time_link(site: str, code: str, language: str) -> str | None:
    """The copy icon's link beside a one-time code. The code is secret, so it goes after the #:
    browsers never send that part, so it can't reach a server, an access log, a referrer or
    click tracking. None when there is no site to link to or it isn't a one-time code."""
    if not site or not ONE_TIME.fullmatch(code):
        return None
    return f"{site.rstrip('/')}/api/v1/c/otp?l={language}#{code}"


# Served as their own files: the site's security rules allow only scripts from the site itself.
_COPY = """
  var said = document.getElementById("said");
  function done() { b.textContent = b.dataset.done; said.hidden = false; }
  function old() {
    var t = document.createElement("textarea");
    t.value = code; t.setAttribute("readonly", "");
    t.style.position = "fixed"; t.style.opacity = "0";
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, code.length);
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    t.remove();
    if (ok) done();
  }
  function copy(tapped) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(done, function () { if (tapped) old(); });
    } else if (tapped) old();
  }
  b.addEventListener("click", function () { copy(true); });
  copy(false); // browsers that allow it copy at once; the others wait for the button
})();
"""
SCRIPT = (
    """(function () {
  var b = document.getElementById("copy"), code = b.dataset.code;"""
    + _COPY
)
# Reads the one-time code from after the # and takes it out of the address bar at once.
ONE_TIME_SCRIPT = (
    """(function () {
  var b = document.getElementById("copy"), code = location.hash.slice(1);
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  if (!/^[0-9]{4,10}$/.test(code)) return;
  document.getElementById("code").textContent = code;
  document.querySelector(".card p").textContent = b.dataset.help;
  document.getElementById("box").hidden = false;"""
    + _COPY
)
