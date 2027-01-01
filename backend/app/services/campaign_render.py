"""Email designs for campaigns: a list of blocks turned into email-safe HTML and plain text.

A design is `{"settings": {...}, "blocks": [{"id", "type", "props"}, ...]}`. The designer in
the web app edits the same structure, so a block's props here and there must match.

Text can use **bold**, *italic*, [a link](https://...) and line breaks, and merge tags:
`{{first_name}}`, or with a fallback, `{{first_name|there}}`. Every link goes through
`link()` so a campaign can swap it for a click-tracking address; links may only be http(s),
mailto: or tel: (or a merge tag such as {{unsubscribe_url}}).

Rendering happens in two steps: `render()` builds the page with merge tags still in it (once
per campaign), then `fill()` puts each recipient's values in.
"""

from __future__ import annotations

import html
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote, urlencode

from pydantic import BaseModel, Field, field_validator

from app.services import campaign_dark as dark
from app.services import campaign_dots as dots
from app.services.campaign_copy import CODE
from app.services.mail_render import FONTS

HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
BLOCK_TYPES = (
    "header",
    "hero",
    "heading",
    "text",
    "image",
    "button",
    "columns",
    "offer",
    "divider",
    "spacer",
    "social",
    "video",
    "html",
    "footer",
    "motion",
)
MAX_BLOCKS = 80
# Merge tags anyone can use; contact attributes come in as attr_<key>.
MERGE_TAGS = (
    "first_name",
    "last_name",
    "name",
    "email",
    "country",
    "account_name",
    "platform_name",
    "support_email",
    "company_address",
    "website",
    "year",
    "unsubscribe_url",
    "view_url",
)
SOCIAL_NETWORKS = (
    "facebook",
    "instagram",
    "x",
    "linkedin",
    "youtube",
    "tiktok",
    "whatsapp",
    "telegram",
    "website",
)
_VAR = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:\|([^}]*))?\}\}")
_SAFE_URL = re.compile(
    r"^(https?://[^\s<>\"]+|mailto:[^\s<>\"]+|tel:[+0-9 ()-]+|\{\{\s*[a-z_]+\s*\}\})$"
)


# The fonts of My appearance, for emails. Mail apps that load web fonts (Apple Mail, iOS,
# Outlook on Mac, Samsung, Thunderbird) show them; the others (Gmail, Outlook on Windows) use
# the fallback at the end of the stack, chosen to look alike.
_SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif"
_SERIF = "Georgia,'Times New Roman',serif"
WEB_FONTS: dict[str, tuple[str, str, str]] = {  # id -> (name, Google Fonts weights, fallback)
    "inter": ("Inter", "400;600;700;800", _SANS),
    "poppins": ("Poppins", "400;600;700;800", _SANS),
    "raleway": ("Raleway", "400;600;700;800", _SANS),
    "nunito": ("Nunito", "400;600;700;800", _SANS),
    "montserrat": ("Montserrat", "400;600;700;800", _SANS),
    "manrope": ("Manrope", "400;600;700;800", _SANS),
    "plus-jakarta-sans": ("Plus Jakarta Sans", "400;600;700;800", _SANS),
    "dm-sans": ("DM Sans", "400;600;700;800", _SANS),
    "outfit": ("Outfit", "400;600;700;800", _SANS),
    "figtree": ("Figtree", "400;600;700;800", _SANS),
    "urbanist": ("Urbanist", "400;600;700;800", _SANS),
    "lexend": ("Lexend", "400;600;700;800", _SANS),
    "space-grotesk": ("Space Grotesk", "400;600;700", _SANS),
    "sora": ("Sora", "400;600;700;800", _SANS),
    "work-sans": ("Work Sans", "400;600;700;800", _SANS),
    "rubik": ("Rubik", "400;600;700;800", _SANS),
    "quicksand": ("Quicksand", "400;600;700", _SANS),
    "josefin-sans": ("Josefin Sans", "400;600;700", _SANS),
    "lato": ("Lato", "400;700;900", _SANS),
    "open-sans": ("Open Sans", "400;600;700;800", _SANS),
    "roboto": ("Roboto", "400;500;700;900", _SANS),
    "noto-sans": ("Noto Sans", "400;600;700;800", _SANS),
    "playfair-display": ("Playfair Display", "400;500;600;700;800", _SERIF),
    "dm-serif-display": ("DM Serif Display", "400", _SERIF),
    "fraunces": ("Fraunces", "400;500;600;700;800", _SERIF),
    "cormorant-garamond": ("Cormorant Garamond", "400;500;600;700", _SERIF),
    "eb-garamond": ("EB Garamond", "400;500;600;700;800", _SERIF),
    "libre-baskerville": ("Libre Baskerville", "400;700", _SERIF),
    "lora": ("Lora", "400;500;600;700", _SERIF),
    "merriweather": ("Merriweather", "400;700;900", _SERIF),
    "funnel-sans": ("Funnel Sans", "400;500;600;700", _SANS),
}

# Brand fonts that aren't on Google Fonts: the files ship with the app (app/data/fonts) and are
# served from /api/v1/c/f/<file>, so emails load them from the sending server.
# id -> (name, ((weight, file name without extension), ...), fallback)
BRAND_FONTS: dict[str, tuple[str, tuple[tuple[int, str], ...], str]] = {
    "tele-display": (
        "Tele Display",
        ((500, "TeleDisplay-500"), (600, "TeleDisplay-600")),
        "'Funnel Sans'," + _SANS,
    ),
}
BRAND_FONT_FILES = {f for _, files, _ in BRAND_FONTS.values() for _, f in files}


def font_stack(key: str | None) -> str | None:
    if key in BRAND_FONTS:
        name, _, fallback = BRAND_FONTS[key]
        return f"'{name}',{fallback}"
    if key in WEB_FONTS:
        name, _, fallback = WEB_FONTS[key]
        return f"'{name}',{fallback}"
    if key in FONTS:
        return FONTS[key][1]
    return None


def font_links(*keys: str | None, asset_base: str = "") -> str:
    """<link> tags for the web fonts a design uses (one per font, so one failing can't hide the
    others), and @font-face rules for brand fonts served by this app. A brand font's fallback
    Google font (Funnel Sans for Tele Display) is linked too."""
    out = []
    base = asset_base.rstrip("/")
    faces = []
    for key in dict.fromkeys(k for k in keys if k in BRAND_FONTS):
        name, files, _ = BRAND_FONTS[key]
        for weight, f in files:
            faces.append(
                f"@font-face{{font-family:'{name}';font-style:normal;font-weight:{weight};"
                f"font-display:swap;src:url('{base}/api/v1/c/f/{f}.woff2') format('woff2'),"
                f"url('{base}/api/v1/c/f/{f}.ttf') format('truetype')}}"
            )
        if "funnel-sans" not in keys:
            keys = (*keys, "funnel-sans")
    for key in dict.fromkeys(k for k in keys if k in WEB_FONTS):
        name, weights, _ = WEB_FONTS[key]
        fam = name.replace(" ", "+")
        out.append(
            f'<link href="https://fonts.googleapis.com/css2?family={fam}:wght@{weights}'
            '&amp;display=swap" rel="stylesheet">'
        )
    if faces:
        out.append(f"<style>{''.join(faces)}</style>")
    return "".join(out)


class DesignSettings(BaseModel):
    background: str = "#EEF2F7"
    content_background: str = "#FFFFFF"
    content_width: int = Field(default=600, ge=480, le=760)
    font: str = "system"
    heading_font: str | None = None
    text_color: str = "#1E293B"
    heading_color: str = "#0F172A"
    link_color: str = "#2563EB"
    button_color: str = "#2563EB"
    button_text_color: str = "#FFFFFF"
    radius: int = Field(default=12, ge=0, le=32)
    font_size: int = Field(default=15, ge=12, le=20)
    line_height: float = Field(default=1.6, ge=1.2, le=2.0)
    padding: int = Field(default=28, ge=0, le=60)
    heading_weight: int = Field(default=800, ge=300, le=900)
    heading_spacing: float = Field(default=0, ge=-2, le=8)  # letter spacing of headings, px
    button_caps: bool = False  # buttons in spaced capitals
    # Keep the designed colours when Gmail is in dark mode (campaign_dark). Not set: on for
    # designs with colour boxes, whose pictures are drawn for the box's own colour.
    keep_colors: bool | None = None

    @field_validator(
        "background",
        "content_background",
        "text_color",
        "heading_color",
        "link_color",
        "button_color",
        "button_text_color",
    )
    @classmethod
    def _hex(cls, v: str) -> str:
        if not HEX.match(v):
            raise ValueError("Use a colour like #1A2B3C.")
        return v

    @field_validator("font", "heading_font")
    @classmethod
    def _font(cls, v: str | None) -> str | None:
        if v is not None and v not in FONTS and v not in WEB_FONTS and v not in BRAND_FONTS:
            raise ValueError("Unknown font.")
        return v


class Block(BaseModel):
    id: str = Field(max_length=40)
    type: Literal[
        "header",
        "hero",
        "heading",
        "text",
        "image",
        "button",
        "columns",
        "offer",
        "divider",
        "spacer",
        "social",
        "video",
        "html",
        "footer",
        "motion",
        "summary",
        "dots",
        "chat",
        "apps",
        "stats",
        "tags",
    ]
    props: dict[str, Any] = Field(default_factory=dict)


class Design(BaseModel):
    settings: DesignSettings = Field(default_factory=DesignSettings)
    blocks: list[Block] = Field(default_factory=list, max_length=MAX_BLOCKS)


def problems(design: Design) -> list[str]:
    """What stops a design from being sent (shown before approval)."""
    out: list[str] = []
    if not design.blocks:
        out.append("The design has no blocks yet.")
    for b in design.blocks:
        for key in ("url", "button_url", "link", "app_store_url", "play_store_url", "note_link"):
            v = b.props.get(key)
            if isinstance(v, str) and v.strip() and not _SAFE_URL.match(v.strip()):
                out.append("A link isn't a full web address yet (like https://example.com).")
        for item in b.props.get("items") or []:
            v = item.get("button_url") if isinstance(item, dict) else None
            if isinstance(v, str) and v.strip() and not _SAFE_URL.match(v.strip()):
                out.append("A link isn't a full web address yet (like https://example.com).")
        if b.type in ("image", "video") and not (b.props.get("image_url") or b.props.get("asset")):
            out.append("A picture block has no picture yet.")
    return list(dict.fromkeys(out))


# ---------------------------------------------------------------- helpers


def _s(props: dict[str, Any], key: str, default: str = "", limit: int = 5000) -> str:
    v = props.get(key, default)
    return str(v)[:limit] if v is not None else default


def _n(props: dict[str, Any], key: str, default: int, lo: int, hi: int) -> int:
    try:
        return max(lo, min(hi, int(props.get(key, default))))
    except (TypeError, ValueError):
        return default


def _c(props: dict[str, Any], key: str, default: str | None) -> str | None:
    v = props.get(key)
    return v if isinstance(v, str) and HEX.match(v) else default


def _align(props: dict[str, Any], default: str = "left") -> str:
    v = props.get("align", default)
    return v if v in ("left", "center", "right") else default


def safe_url(url: str) -> str | None:
    url = (url or "").strip()
    return url if url and _SAFE_URL.match(url) else None


def _muted(background: str) -> str:
    r, g, b = (int(background[i : i + 2], 16) for i in (1, 3, 5))
    return "#64748B" if (0.299 * r + 0.587 * g + 0.114 * b) > 140 else "#CBD5E1"


def _is_dark(color: str) -> bool:
    r, g, b = (int(color[i : i + 2], 16) for i in (1, 3, 5))
    return (0.299 * r + 0.587 * g + 0.114 * b) < 128


def _on(color: str) -> str:
    """Readable text colour on a background."""
    r, g, b = (int(color[i : i + 2], 16) for i in (1, 3, 5))
    return "#0F172A" if (0.299 * r + 0.587 * g + 0.114 * b) > 160 else "#FFFFFF"


@dataclass
class Ctx:
    st: DesignSettings
    font: str
    heading_font: str
    link: Callable[[str], str]
    brand_name: str
    logo_url: str | None
    asset_base: str = ""
    links: list[str] = field(default_factory=list)
    logo_dark_url: str | None = None  # the account's logo for dark themes
    copy_text: str = "Copy code"
    lang: str = "en"
    # The account's own store links (Marketing > Mail settings), for badges without a link.
    store_urls: dict[str, str] = field(default_factory=dict)
    social_urls: dict[str, str] = field(default_factory=dict)


LOGO_THEMES = ("auto", "light", "dark")


def header_logo(p: dict[str, Any], ctx: Ctx) -> str:
    """The account's logo for a header: the dark-theme logo on a dark background, the
    light-theme one on a light background (logo_theme auto), or the one picked."""
    light, dark = ctx.logo_url or "", ctx.logo_dark_url or ""
    want = p.get("logo_theme") if p.get("logo_theme") in LOGO_THEMES else "auto"
    if want == "auto":
        bg = _c(p, "background", None) or ctx.st.content_background
        want = "dark" if _is_dark(bg) else "light"
    return (dark or light) if want == "dark" else (light or dark)


def _href(ctx: Ctx, url: str) -> str | None:
    clean = safe_url(url)
    if clean is None:
        return None
    return html.escape(ctx.link(clean), quote=True)


def inline(text: str, ctx: Ctx, color: str | None = None) -> str:
    """Light formatting on escaped text: **bold**, *italic*, [label](url), line breaks."""
    out = html.escape(text)
    out = re.sub(r"\*\*([^*\n]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<![*\w])\*([^*\n]+)\*(?!\w)", r"<em>\1</em>", out)
    link_color = color or ctx.st.link_color

    def repl(m: re.Match[str]) -> str:
        href = _href(ctx, html.unescape(m.group(2)))
        if href is None:
            return m.group(0)
        return (
            f'<a href="{href}" style="color:{link_color};text-decoration:underline">'
            f"{m.group(1)}</a>"
        )

    out = re.sub(r"\[([^\]\n]+)\]\(([^)\s]+)\)", repl, out)
    return out.replace("\n", "<br>")


def _button(
    ctx: Ctx,
    label: str,
    url: str,
    *,
    color: str,
    text: str,
    radius: int,
    align: str,
    full: bool = False,
    size: str = "md",
    anim: str = "",
    style: str = "solid",
) -> str:
    href = _href(ctx, url) or "#"
    caps = ctx.st.button_caps
    if style == "link":
        # A quiet text link with an arrow, as product emails use for secondary actions.
        fs = {"sm": 14, "md": 16, "lg": 18}.get(size, 16)
        return (
            f'<div{anim} style="text-align:{align}"><a href="{href}" style="font-family:{ctx.font};'
            f'font-size:{fs}px;font-weight:600;color:{color};text-decoration:none">'
            f"{html.escape(label)}&nbsp;&rsaquo;</a></div>"
        )
    pad = {"sm": "9px 18px", "md": "13px 28px", "lg": "16px 38px"}.get(size, "13px 28px")
    fs = {"sm": 13, "md": 15, "lg": 17}.get(size, 15)
    width = ' width="100%"' if full else ""
    if style == "outline":
        fill, ink = f"border:1px solid {color};background:transparent", color
    else:
        fill, ink = f"background:{color}", text
    return (
        f'<table role="presentation" cellpadding="0" cellspacing="0"{width} align="{align}"{anim}'
        f' style="margin:{"0 auto" if align == "center" else "0"}"><tr>'
        f'<td align="center" style="border-radius:{radius}px;{fill}">'
        f'<a href="{href}" style="display:{"block" if full else "inline-block"};padding:{pad};'
        f"font-family:{ctx.font};font-size:{fs - (1 if caps else 0)}px;font-weight:{600 if style == 'outline' else 700};"
        f"{'letter-spacing:2px;text-transform:uppercase;' if caps else 'letter-spacing:.2px;'}"
        f'color:{ink};text-decoration:none;border-radius:{radius}px">{html.escape(label)}</a>'
        "</td></tr></table>"
    )


def _wrap(
    inner: str,
    props: dict[str, Any],
    ctx: Ctx,
    *,
    pad: tuple[int, int] = (12, 12),
    side: int | None = None,
) -> str:
    """A row of the email: background, padding and show-on-device settings."""
    bg = _c(props, "background", None)
    top = _n(props, "padding_top", pad[0], 0, 120)
    bottom = _n(props, "padding_bottom", pad[1], 0, 120)
    side = ctx.st.padding if side is None else side
    classes = []
    hide_style = ""
    if props.get("hide_mobile"):
        classes.append("kk-hide-m")
    if props.get("hide_desktop"):
        classes.append("kk-hide-d")
        hide_style = "display:none;max-height:0;overflow:hidden;mso-hide:all;"
    cls = f' class="{" ".join(classes)}"' if classes else ""
    bg_style = f"background:{bg};" if bg else ""
    box = _c(props, "box_color", None)
    if box:
        # A rounded colour box around the block; blocks in a row with the same box (rounded at the
        # top of the first, the bottom of the last) read as one panel.
        r = _n(props, "box_radius", 28, 0, 48)
        round_ = str(props.get("box_round"))
        if round_ not in BOX_ROUNDS:
            round_ = "all"
        corners = {"all": f"{r}px", "top": f"{r}px {r}px 0 0", "bottom": f"0 0 {r}px {r}px"}.get(
            round_, "0"
        )
        inset = _n(props, "box_inset", side, 0, 60)
        inside = _n(props, "box_padding", 24, 0, 120)
        return (
            f'<tr{cls}><td class="kk-pad" style="{hide_style}{bg_style}padding:0 {inset}px">'
            f'<div class="kk-box" style="background:{box};border-radius:{corners};overflow:hidden;'
            f'padding:{top}px {inside}px {bottom}px {inside}px">{inner}</div></td></tr>'
        )
    return (
        f'<tr{cls}><td class="kk-pad" style="{hide_style}{bg_style}padding:{top}px {side}px '
        f'{bottom}px {side}px">{inner}</td></tr>'
    )


# Which corners of a block's colour box are round: one box alone, or the top/middle/bottom of a panel.
BOX_ROUNDS = ("all", "top", "none", "bottom")


# ---------------------------------------------------------------- blocks


BRAND_ASSET_DIR = Path(__file__).resolve().parent.parent / "data" / "brand"
ASSET_NAME = re.compile(r"^[a-z0-9-]+/[a-z0-9_-]+\.(png|gif|jpg)$")


def asset_url(p: dict[str, Any], ctx: Ctx) -> str:
    """A ready-made template's own picture (app/data/brand/<brand>/<file>), served by this app
    at /api/v1/c/b/... A picture picked by hand (image_url) always wins over it."""
    name = _s(p, "asset", "", 120)
    if not ASSET_NAME.match(name):
        return ""
    return f"{ctx.asset_base.rstrip('/')}/api/v1/c/b/{name}"


def _header(p: dict[str, Any], ctx: Ctx) -> str:
    align = _align(p, "center")
    img = (
        _s(p, "image_url")
        or asset_url(p, ctx)
        or (header_logo(p, ctx) if p.get("use_logo", True) else "")
    )
    width = _n(p, "width", 150, 40, 400)
    title = _s(p, "text", "", 150)
    color = _c(p, "color", None) or ctx.st.heading_color
    parts = []
    if img and safe_url(img):
        parts.append(
            f'<img src="{html.escape(img, quote=True)}" width="{width}" alt="'
            f'{html.escape(ctx.brand_name, quote=True)}" style="display:inline-block;'
            f'max-width:100%;height:auto;border:0">'
        )
    if title or not parts:
        parts.append(
            f'<div style="font-family:{ctx.heading_font};font-size:20px;font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;'
            f'color:{color};margin-top:{6 if parts else 0}px">'
            f"{html.escape(title or ctx.brand_name)}</div>"
        )
    return _wrap(f'<div style="text-align:{align}">{"".join(parts)}</div>', p, ctx, pad=(22, 14))


def _note(p: dict[str, Any], ctx: Ctx, color: str, space: int) -> str:
    """An extra line of words inside a box (code box, colour panel): its own font, size,
    weight, colour and space above, and a link for the whole line (render.ts note)."""
    text = _s(p, "note", "", 400)
    if not text:
        return ""
    nc = _c(p, "note_color", None) or color
    font = ctx.heading_font if p.get("note_font") == "heading" else ctx.font
    href = _href(ctx, _s(p, "note_link")) if p.get("note_link") else None
    words = inline(text, ctx, nc)
    if href:
        line = "none" if p.get("note_underline") is False else "underline"
        words = f'<a href="{href}" style="color:{nc};text-decoration:{line}">{words}</a>'
    return (
        f'<div style="margin-top:{_n(p, "note_space", space, 0, 60)}px;font-family:{font};'
        f"font-size:{_n(p, 'note_size', 14, 10, 28)}px;"
        f"font-weight:{700 if p.get('note_weight') == 'bold' else 400};line-height:1.5;"
        f'color:{nc}">{words}</div>'
    )


def _hero(p: dict[str, Any], ctx: Ctx) -> str:
    bg = _c(p, "background", None) or ctx.st.button_color
    color = _c(p, "text_color", None) or _on(bg)
    img = safe_url(_s(p, "image_url"))
    align = _align(p, "center")
    height = _n(p, "min_height", 280, 120, 600)
    layout = p.get("layout", "overlay")  # overlay | image_top
    title = _s(p, "title", "", 200)
    subtitle = _s(p, "subtitle", "", 600)
    eyebrow = _s(p, "eyebrow", "", 80)
    inner = ""
    if eyebrow:
        inner += (
            f'<div style="font-family:{ctx.font};font-size:12px;font-weight:700;'
            f"letter-spacing:2px;text-transform:uppercase;color:{color};opacity:.85;"
            f'margin-bottom:10px">{html.escape(eyebrow)}</div>'
        )
    if title:
        inner += (
            f'<h1{anim_class(p)} style="margin:0 0 12px 0;font-family:{ctx.heading_font};'
            f"font-size:{_n(p, 'title_size', 34, 18, 64)}px;line-height:1.15;"
            f'font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;color:{color}">{inline(title, ctx, color)}</h1>'
        )
    if subtitle:
        inner += (
            f'<p{anim_class(p, second=True)} style="margin:0 0 22px 0;font-family:{ctx.font};font-size:17px;'
            f'line-height:1.5;color:{color}">{inline(subtitle, ctx, color)}</p>'
        )
    label, url = _s(p, "button_label", "", 60), _s(p, "button_url")
    if label and url:
        bcol = _c(p, "button_color", None) or (
            "#FFFFFF" if color == "#FFFFFF" else ctx.st.button_color
        )
        inner += _button(
            ctx,
            label,
            url,
            color=bcol,
            text=_c(p, "button_text_color", None) or _on(bcol),
            radius=_n(p, "button_radius", 999, 0, 999),
            align=align,
            anim=anim_class({"animate": p.get("button_animate")}),
            style=_style(p.get("button_style")),
        )
    inner += _note(p, ctx, color, 16)
    side = ctx.st.padding + 8
    radius = _n(p, "radius", 0, 0, 40)
    if img and layout == "image_top":
        pic = (
            f'<img src="{html.escape(img, quote=True)}" width="100%" alt="'
            f'{html.escape(_s(p, "alt", title, 200), quote=True)}" style="display:block;'
            f'width:100%;height:auto;border:0;border-radius:{radius}px {radius}px 0 0">'
        )
        body = (
            f'<div style="background:{bg};padding:32px {side}px;text-align:{align};'
            f'border-radius:0 0 {radius}px {radius}px">{inner}</div>'
        )
        return _wrap(pic + body, {**p, "background": None}, ctx, pad=(0, 0), side=0)
    grad = _c(p, "gradient", None)
    bg_img = (
        f"background-image:url('{html.escape(img, quote=True)}');background-size:cover;"
        f"background-position:center;"
        if img
        else (f"background-image:linear-gradient(135deg,{bg},{grad});" if grad else "")
    )
    shade = ""
    if img and p.get("overlay", True):
        shade = "background-image:linear-gradient(rgba(15,23,42,.15),rgba(15,23,42,.55));"
    return _wrap(
        f'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="'
        f'background:{bg};{bg_img}border-radius:{radius}px"><tr><td height="{height}" valign="middle"'
        f' style="{shade}padding:44px {side}px;text-align:{align};border-radius:{radius}px">'
        f"{inner}</td></tr></table>",
        {**p, "background": None},
        ctx,
        pad=(_n(p, "padding_top", 0, 0, 60), _n(p, "padding_bottom", 0, 0, 60)),
        side=_n(p, "inset", 0, 0, 40),
    )


def _heading(p: dict[str, Any], ctx: Ctx) -> str:
    level = _n(p, "level", 2, 1, 3)
    size = _n(p, "size", {1: 30, 2: 24, 3: 19}[level], 14, 60)
    color = _c(p, "color", None) or ctx.st.heading_color
    eyebrow = _s(p, "eyebrow", "", 80)
    top = (
        f'<div style="font-family:{ctx.font};font-size:11px;font-weight:600;letter-spacing:3px;'
        f"text-transform:uppercase;color:{_c(p, 'eyebrow_color', None) or ctx.st.link_color};"
        f'text-align:{_align(p)};margin:0 0 10px 0">{html.escape(eyebrow)}</div>'
        if eyebrow
        else ""
    )
    return _wrap(
        top + f'<h{level} style="margin:0;font-family:{ctx.heading_font};font-size:{size}px;'
        f'line-height:1.25;font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;color:{color};text-align:{_align(p)}">'
        f"{inline(_s(p, 'text', '', 300), ctx)}</h{level}>",
        p,
        ctx,
        pad=(16, 6),
    )


def _text(p: dict[str, Any], ctx: Ctx) -> str:
    color = _c(p, "color", None) or ctx.st.text_color
    size = _n(p, "size", ctx.st.font_size, 11, 24)
    paras = [x for x in re.split(r"\n\s*\n", _s(p, "text").strip()) if x.strip()]
    out = []
    for para in paras:
        lines = para.split("\n")
        if all(line.lstrip().startswith(("- ", "• ")) for line in lines):
            items = "".join(
                f'<li style="margin:0 0 6px 0">{inline(li.lstrip()[2:], ctx)}</li>' for li in lines
            )
            out.append(f'<ul style="margin:0 0 14px 0;padding-left:22px">{items}</ul>')
        else:
            out.append(f'<p style="margin:0 0 14px 0">{inline(para, ctx)}</p>')
    return _wrap(
        f'<div style="font-family:{ctx.font};font-size:{size}px;line-height:{ctx.st.line_height};'
        f'color:{color};text-align:{_align(p)}">{"".join(out)}</div>',
        p,
        ctx,
        pad=(6, 6),
    )


def _image(p: dict[str, Any], ctx: Ctx) -> str:
    src = safe_url(_s(p, "image_url") or _s(p, "url") or asset_url(p, ctx))
    if not src or src.startswith("{{"):
        return ""
    width = _n(p, "width", 100, 10, 100)
    radius = _n(p, "radius", 0, 0, 40)
    alt = html.escape(_s(p, "alt", "", 200), quote=True)
    full = width == 100 and p.get("full_bleed")
    img = (
        f'<img src="{html.escape(src, quote=True)}" alt="{alt}" width="{width}%" style="'
        f"display:inline-block;width:{width}%;max-width:100%;height:auto;border:0;"
        f'border-radius:{radius}px">'
    )
    href = _href(ctx, _s(p, "link")) if p.get("link") else None
    if href:
        img = f'<a href="{href}" style="text-decoration:none">{img}</a>'
    caption = _s(p, "caption", "", 300)
    cap = (
        f'<div style="font-family:{ctx.font};font-size:13px;color:{_muted(ctx.st.content_background)};'
        f'margin-top:8px">{inline(caption, ctx)}</div>'
        if caption
        else ""
    )
    return _wrap(
        f'<div style="text-align:{_align(p, "center")};line-height:0">{img}</div>{cap}',
        p,
        ctx,
        pad=(8, 8),
        side=0 if full else None,
    )


def _style(v: object) -> str:
    return str(v) if v in ("solid", "outline", "link") else "solid"


def _button_block(p: dict[str, Any], ctx: Ctx) -> str:
    color = _c(p, "color", None) or ctx.st.button_color
    return _wrap(
        _button(
            ctx,
            _s(p, "label", "Shop now", 60),
            _s(p, "url"),
            color=color,
            text=_c(p, "text_color", None) or ctx.st.button_text_color,
            radius=_n(p, "radius", 10, 0, 999),
            align=_align(p, "center"),
            full=bool(p.get("full_width")),
            size=_s(p, "size", "md"),
            anim=anim_class(p),
            style=_style(p.get("style")),
        ),
        p,
        ctx,
        pad=(12, 14),
    )


def _gutter(i: int, n: int, gap: int) -> tuple[str, str]:
    """Class and side padding of column i of n: the gap sits only between columns, each giving up
    the same share, so the row's edges line up with the other blocks. (Negative margins would do
    it too, but Gmail drops them and keeps the wider row, which then runs over its right side.)"""
    share = round(gap * (n - 1) / n)
    left = round(share * i / (n - 1)) if n > 1 else 0
    return "kk-col kk-end" if i == n - 1 else "kk-col", f"0 {share - left}px 0 {left}px"


def _columns(p: dict[str, Any], ctx: Ctx) -> str:
    items = [c for c in (p.get("items") or []) if isinstance(c, dict)][:3]
    if not items:
        return ""
    n = len(items)
    gap = 14
    width = int(100 / n)
    card_bg = _c(p, "card_background", None)
    radius = _n(p, "radius", 12, 0, 40)
    border = _c(p, "card_border", None)
    btn_radius = _n(p, "button_radius", 8, 0, 999)
    # Own colours for words and buttons (cards on a dark box), text size, room around the picture.
    title_c = _c(p, "title_color", None) or ctx.st.heading_color
    text_c = _c(p, "text_color", None) or ctx.st.text_color
    btn_c = _c(p, "button_color", None) or ctx.st.button_color
    btn_ink = _c(p, "button_text_color", None) or (
        _on(btn_c) if _c(p, "button_color", None) else ctx.st.button_text_color
    )
    text_size = _n(p, "text_size", 14, 11, 22)
    img_pad = _n(p, "image_pad", 0, 0, 40)
    valign = p.get("valign") if p.get("valign") in ("top", "middle", "bottom") else "top"
    cells = []
    for i, it in enumerate(items):
        parts = []
        item_bg = _c(it, "background", None) or card_bg
        src = safe_url(_s(it, "image_url") or asset_url(it, ctx))
        if src and not src.startswith("{{"):
            r = 0 if img_pad else radius
            low = 0 if item_bg or border else r
            alt = _s(it, "alt", "", 200) or _s(it, "title", "", 120)
            img = (
                f'<img src="{html.escape(src, quote=True)}" width="100%" alt="'
                f'{html.escape(alt, quote=True)}" style="display:block;'
                f'width:100%;height:auto;border:0;border-radius:{r}px {r}px {low}px {low}px">'
            )
            parts.append(
                f'<div style="padding:{img_pad}px {img_pad}px 0 {img_pad}px">{img}</div>'
                if img_pad
                else img
            )
        inner = ""
        badge_bg = _c(it, "badge_color", None) or ctx.st.button_color
        badge_ink = _on(badge_bg) if it.get("badge_color") else ctx.st.button_text_color
        if it.get("badge"):
            inner += (
                f'<div style="display:inline-block;font-family:{ctx.font};font-size:11px;'
                f"font-weight:700;letter-spacing:1px;text-transform:uppercase;padding:3px 8px;"
                f"border-radius:{99 if radius else 2}px;background:{badge_bg};"
                f"color:{badge_ink};"
                f'margin-bottom:8px">{html.escape(_s(it, "badge", "", 30))}</div>'
            )
        if it.get("title"):
            inner += (
                f'<div style="font-family:{ctx.heading_font};font-size:17px;font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;'
                f'color:{title_c};margin:0 0 6px 0">'
                f"{inline(_s(it, 'title', '', 120), ctx, title_c)}</div>"
            )
        if it.get("price"):
            inner += (
                f'<div style="font-family:{ctx.font};font-size:20px;font-weight:800;'
                f'color:{ctx.st.button_color};margin:0 0 6px 0">{html.escape(_s(it, "price", "", 40))}'
                + (
                    f' <span style="font-size:13px;color:{_muted(ctx.st.content_background)};'
                    f'text-decoration:line-through;font-weight:400">'
                    f"{html.escape(_s(it, 'old_price', '', 40))}</span>"
                    if it.get("old_price")
                    else ""
                )
                + "</div>"
            )
        if it.get("text"):
            inner += (
                f'<div style="font-family:{ctx.font};font-size:{text_size}px;line-height:1.5;'
                f'color:{text_c};margin:0 0 12px 0">{inline(_s(it, "text", "", 600), ctx, text_c)}</div>'
            )
        if it.get("button_label") and it.get("button_url"):
            inner += _button(
                ctx,
                _s(it, "button_label", "", 40),
                _s(it, "button_url"),
                color=btn_c,
                text=btn_ink,
                radius=btn_radius,
                align="left",
                size="sm",
            )
        if inner:
            side = img_pad or 14
            pad = (
                f"{4 if img_pad else 14}px {side}px {side if img_pad else 16}px {side}px"
                if item_bg or border
                else "12px 0 0 0"
            )
            parts.append(f'<div style="padding:{pad}">{inner}</div>')
        bg = f"background:{item_bg};border-radius:{radius}px;" if item_bg else ""
        if border:
            bg += f"border:1px solid {border};border-radius:{radius}px;"
        cls, gutter = _gutter(i, n, gap)
        cells.append(
            f'<td class="{cls}" width="{width}%" valign="{valign}" '
            f'style="padding:{gutter};vertical-align:{valign}">'
            f'<div style="{bg}overflow:hidden">{"".join(parts)}</div></td>'
        )
    table = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="width:100%"><tr>{"".join(cells)}</tr></table>'
    )
    return _wrap(table, p, ctx, pad=(10, 10))


def code_param(code: str) -> str | None:
    """A code as it goes in a web address, its merge tags kept for fill() (as {{__q_tag}}, which
    puts the value in address-safe). None when it has characters no promo code has."""
    out, at = "", 0
    for m in _VAR.finditer(code):
        fallback = quote((m.group(2) or "").strip(), safe="")
        out += code[at : m.start()] + f"{{{{__q_{m.group(1)}|{fallback}}}}}"
        at = m.end()
    out += code[at:]
    return out if CODE.fullmatch(_VAR.sub("x", code)) else None


def _copy_icon(code: str, color: str, ctx: Ctx) -> str:
    """A small copy icon after a code. Mail apps run no scripts, so it opens the page that copies
    the code (campaign_copy). Its link isn't click-tracked: link numbers are fixed when a campaign
    starts, and one more would shift them for campaigns already being sent."""
    param = code_param(code.strip())
    if param is None:
        return ""
    base, tint = ctx.asset_base.rstrip("/"), color.lstrip("#")
    label = html.escape(ctx.copy_text, quote=True)
    href = html.escape(f"{base}/api/v1/c/k?c={param}&a={tint}&l={ctx.lang}", quote=True)
    return (
        f'<a href="{href}" target="_blank" title="{label}" style="display:inline-block;'
        f"padding:4px 0 4px 10px;vertical-align:middle;line-height:0;letter-spacing:0;"
        f'color:{color};text-decoration:none"><img src="{base}/api/v1/c/k.png?c={tint}" '
        f'width="18" height="18" alt="{label}" style="display:inline-block;width:18px;'
        f'height:18px;border:0;font-size:11px;line-height:18px"></a>'
    )


def _offer(p: dict[str, Any], ctx: Ctx) -> str:
    bg = _c(p, "background", None) or "#FFF7ED"
    accent = _c(p, "accent", None) or "#EA580C"
    color = _on(bg)
    code = _s(p, "code", "", 40)
    parts = []
    if p.get("eyebrow"):
        parts.append(
            f'<div style="font-size:12px;font-weight:800;letter-spacing:2px;text-transform:'
            f'uppercase;color:{accent}">{html.escape(_s(p, "eyebrow", "", 60))}</div>'
        )
    if p.get("title"):
        parts.append(
            f'<div style="font-family:{ctx.heading_font};font-size:{_n(p, "title_size", 30, 16, 60)}px;'
            f'font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;color:{color};margin:6px 0">{inline(_s(p, "title", "", 120), ctx)}</div>'
        )
    if p.get("text"):
        parts.append(
            f'<div style="font-size:15px;line-height:1.5;color:{color};opacity:.85;'
            f'margin-bottom:14px">{inline(_s(p, "text", "", 400), ctx)}</div>'
        )
    code_space = _n(p, "code_space", 0, 0, 60)
    if code and code_space:
        parts.append(f'<div style="height:{code_space}px"></div>')
    if code:
        parts.append(
            (
                f'<div{anim_class(p)} style="display:inline-block;border:1px solid {accent};'
                f"border-radius:2px;padding:13px 30px;font-family:{ctx.font};font-size:19px;"
                f'font-weight:600;letter-spacing:6px;color:{accent};background:transparent">'
                if p.get("code_style") == "line"
                else f'<div{anim_class(p)} style="display:inline-block;border-radius:8px;'
                f"padding:12px 24px;font-family:{ctx.font};font-size:18px;font-weight:600;"
                f'letter-spacing:3px;color:{accent};background:{accent}14">'
                if p.get("code_style") == "soft"
                else f'<div{anim_class(p)} style="display:inline-block;border:2px dashed {accent};'
                f"border-radius:10px;padding:12px 26px;font-family:{ctx.font};font-size:21px;"
                f"font-weight:700;letter-spacing:4px;color:{accent};"
                f'background:{"#FFFFFF" if color != "#FFFFFF" else "transparent"}">'
            )
            + '<span class="kk-code" style="user-select:all;-webkit-user-select:all">'
            + f"{html.escape(code)}</span>"
            # copy_icon off: the code alone; a long-press or double-click selects it whole.
            + ("" if p.get("copy_icon") is False else _copy_icon(code, accent, ctx))
            + "</div>"
        )
    if p.get("expires"):
        # The "Valid until" line: its own font (body or heading), size, weight and colour.
        x_color = _c(p, "expires_color", None)
        x_font = f"font-family:{ctx.heading_font};" if p.get("expires_font") == "heading" else ""
        x_weight = "font-weight:700;" if p.get("expires_weight") == "bold" else ""
        parts.append(
            f'<div style="{x_font}{x_weight}font-size:{_n(p, "expires_size", 12, 10, 24)}px;'
            f"color:{x_color or color};{'' if x_color else 'opacity:.7;'}"
            f'margin-top:{_n(p, "expires_space", 10, 0, 60)}px">'
            f"{html.escape(_s(p, 'expires', '', 120))}</div>"
        )
    parts.append(_note(p, ctx, color, 14))
    if p.get("button_label") and p.get("button_url"):
        parts.append(
            f'<div style="height:{_n(p, "button_space", 14, 0, 60)}px"></div>'
            + _button(
                ctx,
                _s(p, "button_label", "", 60),
                _s(p, "button_url"),
                color=accent,
                text=_on(accent),
                radius=_n(p, "button_radius", 999, 0, 999),
                align="center",
            )
        )
    radius = _n(p, "radius", 16, 0, 40)
    border = _c(p, "border", None)
    edge = f"border:1px solid {border};" if border else ""
    box = (
        f'<div style="background:{bg};{edge}border-radius:{radius}px;padding:28px 24px;'
        f'text-align:center;font-family:{ctx.font}">{"".join(parts)}</div>'
    )
    return _wrap(box, {**p, "background": None}, ctx, pad=(12, 12))


def summary_rows(value: object, limit: int = 20) -> list[tuple[str, str]]:
    """Lines "Label | Value" as pairs (a line without a bar is a label alone)."""
    out = []
    for line in str(value or "").split("\n")[:limit]:
        if not line.strip():
            continue
        label, _, val = line.partition("|")
        out.append((label.strip()[:120], val.strip()[:60]))
    return out


def _summary(p: dict[str, Any], ctx: Ctx) -> str:
    """A receipt-like list: label on the left, value on the right, a total underneath."""
    rows = summary_rows(p.get("rows"))
    total = summary_rows(p.get("total"), 1)
    line = _c(p, "line_color", None) or "#E6E8EB"
    bg = _c(p, "box_background", None)
    muted = _muted(bg or ctx.st.content_background)
    title = _s(p, "title", "", 120)
    cell = f"font-family:{ctx.font};font-size:14px;line-height:1.5;padding:11px 0;"
    trs = "".join(
        f'<tr><td style="{cell}color:{muted};border-top:1px solid {line}">'
        f"{inline(label, ctx)}</td>"
        f'<td align="right" style="{cell}color:{ctx.st.text_color};border-top:1px solid {line};'
        f'text-align:right;white-space:nowrap">{inline(val, ctx)}</td></tr>'
        for label, val in rows
    )
    if total:
        label, val = total[0]
        trs += (
            f'<tr><td style="{cell}font-weight:700;color:{ctx.st.heading_color};'
            f'border-top:1px solid {ctx.st.heading_color}">{inline(label, ctx)}</td>'
            f'<td align="right" style="{cell}font-weight:700;color:{ctx.st.heading_color};'
            f'border-top:1px solid {ctx.st.heading_color};text-align:right;white-space:nowrap">'
            f"{inline(val, ctx)}</td></tr>"
        )
    head = (
        f'<div style="font-family:{ctx.font};font-size:12px;font-weight:600;letter-spacing:1px;'
        f'text-transform:uppercase;color:{muted};margin:0 0 6px 0">{html.escape(title)}</div>'
        if title
        else ""
    )
    box = (
        f"background:{bg};border-radius:{_n(p, 'radius', 8, 0, 40)}px;padding:18px 22px;"
        if bg
        else ""
    )
    return _wrap(
        f'<div style="{box}">{head}<table role="presentation" width="100%" cellpadding="0" '
        f'cellspacing="0">{trs}</table></div>',
        p,
        ctx,
        pad=(10, 10),
    )


def _divider(p: dict[str, Any], ctx: Ctx) -> str:
    color = _c(p, "color", None) or "#E2E8F0"
    style = p.get("style") if p.get("style") in ("solid", "dashed", "dotted") else "solid"
    width = _n(p, "width", 100, 10, 100)
    thick = _n(p, "thickness", 1, 1, 8)
    return _wrap(
        f'<div style="border-top:{thick}px {style} {color};width:{width}%;margin:0 auto;'
        f'font-size:0;line-height:0">&nbsp;</div>',
        p,
        ctx,
        pad=(12, 12),
    )


def _spacer(p: dict[str, Any], ctx: Ctx) -> str:
    h = _n(p, "height", 24, 4, 160)
    return _wrap(
        f'<div style="height:{h}px;line-height:{h}px;font-size:0">&nbsp;</div>', p, ctx, pad=(0, 0)
    )


SOCIAL_COLORS = {
    "facebook": "#1877F2",
    "instagram": "#E1306C",
    "x": "#0F172A",
    "linkedin": "#0A66C2",
    "youtube": "#FF0000",
    "tiktok": "#111111",
    "whatsapp": "#25D366",
    "telegram": "#229ED9",
    "website": "#475569",
}
SOCIAL_LABELS = {
    "facebook": "Facebook",
    "instagram": "Instagram",
    "x": "X",
    "linkedin": "LinkedIn",
    "youtube": "YouTube",
    "tiktok": "TikTok",
    "whatsapp": "WhatsApp",
    "telegram": "Telegram",
    "website": "Website",
}


def _social(p: dict[str, Any], ctx: Ctx) -> str:
    links = [x for x in (p.get("links") or []) if isinstance(x, dict)][:9]
    chips = []
    mono = p.get("style") == "mono"
    for x in links:
        net = str(x.get("network")) if x.get("network") in SOCIAL_NETWORKS else "website"
        href = _href(ctx, _s(x, "url"))
        if not href:
            # The account's own page (Settings > Social accounts), not counted as a click link,
            # like the store badges below.
            own = safe_url(ctx.social_urls.get(net, ""))
            href = html.escape(own, quote=True) if own else None
        if not href:
            continue
        bg = ctx.st.heading_color if mono else SOCIAL_COLORS[net]
        chips.append(
            f'<a href="{href}" style="display:inline-block;margin:3px;padding:7px 14px;'
            f"border-radius:99px;background:{bg};color:#FFFFFF;font-family:{ctx.font};"
            f'font-size:12px;font-weight:700;text-decoration:none">{SOCIAL_LABELS[net]}</a>'
        )
    if not chips:
        return ""
    return _wrap(
        f'<div style="text-align:{_align(p, "center")}">{"".join(chips)}</div>',
        p,
        ctx,
        pad=(10, 10),
    )


def _video(p: dict[str, Any], ctx: Ctx) -> str:
    thumb = safe_url(_s(p, "image_url"))
    url = _s(p, "url")
    if not thumb:
        return ""
    href = _href(ctx, url) or "#"
    radius = _n(p, "radius", 12, 0, 40)
    play = (
        '<div style="display:inline-block;width:64px;height:64px;line-height:64px;'
        "border-radius:50%;background:rgba(15,23,42,.72);color:#FFFFFF;font-size:26px;"
        'text-align:center">&#9654;</div>'
    )
    cell = (
        f'<a href="{href}" style="text-decoration:none"><table role="presentation" width="100%" '
        f'cellpadding="0" cellspacing="0" style="background-image:url(\'{html.escape(thumb, quote=True)}\');'
        f'background-size:cover;background-position:center;border-radius:{radius}px"><tr>'
        f'<td height="{_n(p, "height", 300, 120, 500)}" align="center" valign="middle">{play}</td>'
        f"</tr></table></a>"
    )
    caption = _s(p, "caption", "", 200)
    if caption:
        cell += (
            f'<div style="font-family:{ctx.font};font-size:13px;margin-top:8px;'
            f'color:{_muted(ctx.st.content_background)};text-align:center">{inline(caption, ctx)}</div>'
        )
    return _wrap(cell, p, ctx, pad=(10, 10))


_SCRIPT = re.compile(r"<\s*(script|iframe|object|embed|form)\b.*?(</\s*\1\s*>|$)", re.I | re.S)
_ON_ATTR = re.compile(r"\son\w+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", re.I)
_JS_URL = re.compile(r"(href|src)\s*=\s*([\"'])\s*javascript:[^\"']*\2", re.I)


def clean_html(markup: str) -> str:
    """Custom HTML blocks: drop scripts, frames, forms, event handlers and javascript: links.
    Mail apps strip these anyway; this keeps previews in the app safe too."""
    out = _SCRIPT.sub("", markup)
    out = _ON_ATTR.sub("", out)
    return _JS_URL.sub(r'\1="#"', out)


def _html(p: dict[str, Any], ctx: Ctx) -> str:
    return _wrap(clean_html(_s(p, "html", "", 20000)), p, ctx, pad=(8, 8))


def _footer(p: dict[str, Any], ctx: Ctx) -> str:
    color = _c(p, "color", None) or _muted(ctx.st.content_background)
    text = _s(p, "text", "", 1000)
    return _wrap(
        f'<div style="font-family:{ctx.font};font-size:12px;line-height:1.6;color:{color};'
        f'text-align:{_align(p, "center")}">{inline(text, ctx, color)}</div>',
        p,
        ctx,
        pad=(18, 18),
    )


# ---------------------------------------------------------------- motion (animated banners)

# Moving words in the email itself. Apple Mail, iOS Mail and some others play CSS animation;
# Gmail and Outlook drop it and show the words standing still, so nothing is ever hidden.
ANIMATIONS = ("none", "rise", "pop", "glow", "pulse", "wiggle")
ANIM_CSS = (
    "@keyframes kk-rise{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}"
    "@keyframes kk-pop{0%{opacity:0;transform:scale(.8)}60%{opacity:1;transform:scale(1.05)}"
    "100%{transform:scale(1)}}"
    "@keyframes kk-glow{0%,100%{text-shadow:0 0 0 rgba(255,255,255,0)}"
    "50%{text-shadow:0 0 18px rgba(255,255,255,.75)}}"
    "@keyframes kk-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}"
    "@keyframes kk-wiggle{0%,80%,100%{transform:rotate(0)}85%{transform:rotate(-3deg)}"
    "90%{transform:rotate(3deg)}95%{transform:rotate(-2deg)}}"
    ".kk-a-rise{animation:kk-rise .9s ease-out both}"
    ".kk-a-rise2{animation:kk-rise .9s .25s ease-out both}"
    ".kk-a-pop{animation:kk-pop .8s cubic-bezier(.2,.9,.3,1.3) both}"
    ".kk-a-glow{animation:kk-glow 2.4s ease-in-out infinite}"
    ".kk-a-pulse{animation:kk-pulse 1.6s ease-in-out infinite}"
    ".kk-a-wiggle{animation:kk-wiggle 2.8s ease-in-out infinite}"
    "@media (prefers-reduced-motion:reduce){[class*=kk-a-]{animation:none!important}}"
)


def anim_class(p: dict[str, Any], *, second: bool = False) -> str:
    """The class for a block's `animate` setting ('' when it doesn't move)."""
    a = p.get("animate")
    if a not in ANIMATIONS or a == "none":
        return ""
    if second:  # the line under a title follows it in
        return ' class="kk-a-rise2"' if a in ("rise", "pop") else ""
    return f' class="kk-a-{a}"'


MOTION_FIELDS = {  # block prop -> picture address field
    "effect": "fx",
    "text_animation": "ta",
    "title": "t",
    "subtitle": "s",
    "badge": "b",
    "font": "f",
    "color1": "c1",
    "color2": "c2",
    "text_color": "tc",
    "accent": "ac",
    "height": "h",
    "until": "u",
    "background_style": "g",
}


def motion_query(p: dict[str, Any]) -> str:
    """The picture's address settings, in a fixed order (the designer builds the same one)."""
    out: list[tuple[str, str]] = []
    for prop, key in MOTION_FIELDS.items():
        v = p.get(prop)
        if v is None or v == "":
            continue
        v = str(v)
        if key in ("c1", "c2", "tc", "ac"):
            v = v.lstrip("#").upper()
        out.append((key, v[:120]))
    return urlencode(out)


def _motion(p: dict[str, Any], ctx: Ctx) -> str:
    src = f"{ctx.asset_base.rstrip('/')}/api/v1/c/m.gif?{motion_query(p)}"
    radius = _n(p, "radius", 0, 0, 40)
    alt = _s(p, "alt", "", 200) or " - ".join(
        x for x in (_s(p, "title", "", 60).replace("\n", " "), _s(p, "subtitle", "", 90)) if x
    )
    img = (
        f'<img src="{html.escape(src, quote=True)}" width="600" alt="{html.escape(alt, quote=True)}"'
        f' style="display:block;width:100%;max-width:100%;height:auto;border:0;'
        f'border-radius:{radius}px">'
    )
    href = _href(ctx, _s(p, "link")) if p.get("link") else None
    if href:
        img = f'<a href="{href}" style="text-decoration:none;display:block">{img}</a>'
    inset = _n(p, "inset", 0, 0, 40)
    return _wrap(f'<div style="line-height:0">{img}</div>', p, ctx, pad=(0, 0), side=inset)


def dots_query(p: dict[str, Any]) -> str:
    shape, palette = str(p.get("shape")), str(p.get("palette"))
    shape = shape if shape in dots.SHAPES else "globe"
    palette = palette if palette in dots.PALETTES else "mixed"
    return dots.query(shape, palette, _n(p, "variation", 1, 1, 99))


def _dots(p: dict[str, Any], ctx: Ctx) -> str:
    """A dot illustration (campaign_dots), a transparent PNG made by this app."""
    src = f"{ctx.asset_base.rstrip('/')}/api/v1/c/d.png?{dots_query(p)}"
    width = _n(p, "width", 160, 40, 560)
    alt = html.escape(_s(p, "alt", "", 200), quote=True)
    img = (
        f'<img src="{html.escape(src, quote=True)}" width="{width}" alt="{alt}" '
        f'style="display:inline-block;width:{width}px;max-width:100%;height:auto;border:0">'
    )
    href = _href(ctx, _s(p, "link")) if p.get("link") else None
    if href:
        img = f'<a href="{href}" style="text-decoration:none">{img}</a>'
    return _wrap(
        f'<div style="text-align:{_align(p, "center")};line-height:0">{img}</div>',
        p,
        ctx,
        pad=(16, 16),
    )


def _stats(p: dict[str, Any], ctx: Ctx) -> str:
    """Big numbers side by side ("200+ | destinations" per line), in boxes when a box colour
    is set."""
    rows = summary_rows(p.get("stats"), 4)
    if not rows:
        return ""
    width = int(100 / len(rows))
    gap = 12
    size = _n(p, "size", 44, 20, 80)
    box = _c(p, "box_background", None)
    radius = _n(p, "radius", 20, 0, 40)
    number = _c(p, "number_color", None) or ctx.st.heading_color
    label = _c(p, "label_color", None) or ctx.st.text_color
    align = _align(p, "left")
    cells = []
    for i, (value, words) in enumerate(rows):
        inner = (
            f'<div style="font-family:{ctx.heading_font};font-size:{size}px;line-height:1.05;'
            f"font-weight:{ctx.st.heading_weight};letter-spacing:{ctx.st.heading_spacing:g}px;"
            f'color:{number}">{html.escape(value)}</div>'
        )
        if words:
            inner += (
                f'<div style="font-family:{ctx.font};font-size:14px;line-height:1.4;'
                f'color:{label};margin-top:6px">{html.escape(words)}</div>'
            )
        style = f"background:{box};border-radius:{radius}px;padding:18px 16px;" if box else ""
        cls, gutter = _gutter(i, len(rows), gap)
        cells.append(
            f'<td class="{cls}" width="{width}%" valign="top" style="padding:{gutter}">'
            f'<div style="{style}text-align:{align}">{inner}</div></td>'
        )
    table = (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="width:100%"><tr>{"".join(cells)}</tr></table>'
    )
    return _wrap(table, p, ctx, pad=(12, 12))


def tag_list(value: object, limit: int = 24) -> list[str]:
    """Tags, one per line or separated by commas."""
    parts = re.split(r"[\n,]", str(value or ""))
    return [x.strip()[:40] for x in parts if x.strip()][:limit]


def _tags(p: dict[str, Any], ctx: Ctx) -> str:
    """Pill tags in a row (countries, plan perks...)."""
    tags = tag_list(p.get("tags"))
    if not tags:
        return ""
    bg = _c(p, "pill_color", None) or ctx.st.button_color
    ink = _c(p, "pill_text_color", None) or _on(bg)
    border = _c(p, "pill_border", None)
    size = _n(p, "size", 14, 11, 22)
    edge = f"border:1px solid {border};" if border else ""
    pills = "".join(
        f'<span style="display:inline-block;margin:0 6px 8px 0;padding:{size // 2}px {size}px;'
        f"border-radius:999px;background:{bg};{edge}color:{ink};font-family:{ctx.font};"
        f'font-size:{size}px;font-weight:600;line-height:1.2">{html.escape(t)}</span>'
        for t in tags
    )
    return _wrap(f'<div style="text-align:{_align(p, "left")}">{pills}</div>', p, ctx, pad=(10, 6))


STORE_BADGES = (
    ("app_store", "app-store", 124, "Download on the App Store"),
    ("play_store", "google-play", 138, "Get it on Google Play"),
)
BADGE_THEMES = ("auto", "black", "white")


def _apps(p: dict[str, Any], ctx: Ctx) -> str:
    """App Store and Google Play badges, each linking to the app's page."""
    theme = p.get("theme") if p.get("theme") in BADGE_THEMES else "auto"
    if theme == "auto":
        bg = _c(p, "background", None) or ctx.st.content_background
        theme = "white" if _is_dark(bg) else "black"
    height = _n(p, "height", 40, 28, 64)
    base = ctx.asset_base.rstrip("/")
    badges = []
    for key, file, w, alt in STORE_BADGES:
        if p.get(f"show_{key}", True) is False:
            continue
        width = round(w * height / 40)
        img = (
            f'<img src="{base}/api/v1/c/b/stores/{file}-{theme}.png" width="{width}" '
            f'height="{height}" alt="{alt}" style="display:inline-block;width:{width}px;'
            f'height:{height}px;border:0">'
        )
        link = _href(ctx, _s(p, f"{key}_url"))
        if link is None:
            # The account's own link, not counted as a click link: it may be set or changed
            # while a campaign is sending, which must not shift the campaign's link numbers.
            own = safe_url(ctx.store_urls.get(key, ""))
            link = html.escape(own, quote=True) if own else None
        if link:
            img = f'<a href="{link}" style="text-decoration:none">{img}</a>'
        badges.append(f'<span style="display:inline-block;margin:4px 5px">{img}</span>')
    if not badges:
        return ""
    return _wrap(
        f'<div style="text-align:{_align(p, "center")};line-height:0">{"".join(badges)}</div>',
        p,
        ctx,
        pad=(12, 12),
    )


def chat_lines(value: object, limit: int = 12) -> list[tuple[bool, str]]:
    """Chat bubbles, one per line: (sent by the reader, words). A line starting with ">" is the
    reader's own (right side); "..." alone is someone typing."""
    out: list[tuple[bool, str]] = []
    for line in str(value or "").splitlines():
        line = line.strip()
        if not line:
            continue
        mine = line.startswith(">")
        out.append((mine, line[1:].strip() if mine else line))
    return out[:limit]


def _chat(p: dict[str, Any], ctx: Ctx) -> str:
    """Message bubbles, like a phone chat (the Tele.com message interface)."""
    left = _c(p, "left_color", None) or "#FF6661"
    right = _c(p, "right_color", None) or "#FF99F7"
    left_ink = _c(p, "left_text_color", None) or "#000000"
    right_ink = _c(p, "right_text_color", None) or "#000000"
    size = _n(p, "size", 22, 14, 36)
    r = _n(p, "radius", 22, 0, 40)
    rows = []
    for mine, words in chat_lines(p.get("messages")):
        bg, ink = (right, right_ink) if mine else (left, left_ink)
        corners = f"{r}px {r}px {min(r, 6)}px {r}px" if mine else f"{r}px {r}px {r}px {min(r, 6)}px"
        if words == "...":
            dot = f'<span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:{ink};margin:0 3px"></span>'
            body = dot * 3
            pad = "16px 18px"
        else:
            body = inline(words[:300], ctx, ink)
            pad = f"{round(size * 0.55)}px {round(size * 0.85)}px"
        rows.append(
            f'<div style="text-align:{"right" if mine else "left"};margin:0 0 10px 0">'
            f'<div style="display:inline-block;max-width:82%;text-align:left;background:{bg};'
            f"color:{ink};border-radius:{corners};padding:{pad};font-family:{ctx.heading_font};"
            f'font-size:{size}px;line-height:1.2;font-weight:{ctx.st.heading_weight}">{body}</div></div>'
        )
    if not rows:
        return ""
    return _wrap("".join(rows), p, ctx, pad=(16, 12))


RENDERERS: dict[str, Callable[[dict[str, Any], Ctx], str]] = {
    "header": _header,
    "hero": _hero,
    "heading": _heading,
    "text": _text,
    "image": _image,
    "button": _button_block,
    "columns": _columns,
    "offer": _offer,
    "divider": _divider,
    "spacer": _spacer,
    "social": _social,
    "video": _video,
    "html": _html,
    "footer": _footer,
    "motion": _motion,
    "summary": _summary,
    "dots": _dots,
    "chat": _chat,
    "apps": _apps,
    "stats": _stats,
    "tags": _tags,
}


# ---------------------------------------------------------------- page


@dataclass
class Rendered:
    html: str
    text: str
    links: list[str]


def keeps_colors(design: Design) -> bool:
    if design.settings.keep_colors is not None:
        return design.settings.keep_colors
    return any(_c(b.props, "box_color", None) for b in design.blocks)


def render(
    design: Design,
    *,
    subject: str,
    preheader: str | None = None,
    brand_name: str = "",
    logo_url: str | None = None,
    logo_dark_url: str | None = None,
    track_links: bool = False,
    open_pixel: bool = False,
    unsubscribe_text: str = "Unsubscribe",
    reason_text: str = "",
    view_text: str = "View in your browser",
    lang: str = "en",
    asset_base: str = "",
    copy_text: str = "Copy code",
    store_urls: dict[str, str] | None = None,
    social_urls: dict[str, str] | None = None,
) -> Rendered:
    """The page with merge tags left in. With track_links, every link becomes {{__link_N}} and
    the original addresses are returned in order, for fill() to point at the click tracker."""
    st = design.settings
    links: list[str] = []

    def link(url: str) -> str:
        if not track_links or url.startswith("{{") or url.startswith(("mailto:", "tel:")):
            return url
        links.append(url)
        return f"{{{{__link_{len(links) - 1}}}}}"

    font = font_stack(st.font) or FONTS["system"][1]
    ctx = Ctx(
        st=st,
        font=font,
        heading_font=font_stack(st.heading_font or st.font) or font,
        link=link,
        brand_name=brand_name,
        logo_url=logo_url,
        asset_base=asset_base,
        logo_dark_url=logo_dark_url,
        copy_text=copy_text,
        lang=lang,
        store_urls=store_urls or {},
        social_urls=social_urls or {},
    )
    rows = "".join(RENDERERS[b.type](b.props, ctx) for b in design.blocks)
    muted = _muted(st.background)
    pre = ""
    if preheader:
        pre = (
            f'<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;'
            f'line-height:1px;color:{st.background};opacity:0">{html.escape(preheader)}'
            + "&#847;&zwnj;&nbsp;" * 40
            + "</div>"
        )
    reason = f"{html.escape(reason_text)}<br>" if reason_text else ""
    legal = (
        f'<tr><td style="padding:18px 24px 6px 24px;font-family:{font};font-size:12px;'
        f'line-height:1.6;color:{muted};text-align:center">{reason}'
        + (
            f'<a href="{{{{view_url}}}}" style="color:{muted};text-decoration:underline">'
            f"{html.escape(view_text)}</a> &nbsp;·&nbsp; "
            if view_text  # empty: the account hid the "View in your browser" link
            else ""
        )
        + f'<a href="{{{{unsubscribe_url}}}}" style="color:{muted};text-decoration:underline">'
        f"{html.escape(unsubscribe_text)}</a></td></tr>"
    )
    pixel = (
        '<img src="{{__open}}" width="1" height="1" alt="" style="display:block;border:0;'
        'width:1px;height:1px">'
        if open_pixel
        else ""
    )
    page = f"""<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light">
<title>{html.escape(subject)}</title>
{font_links(st.font, st.heading_font, asset_base=asset_base)}
<style>
body{{margin:0;padding:0;-webkit-text-size-adjust:100%}} img{{-ms-interpolation-mode:bicubic}}
a{{color:{st.link_color}}}
{ANIM_CSS}
@media only screen and (max-width:{st.content_width + 20}px){{
 .kk-wrap{{width:100%!important}} .kk-col{{display:block!important;width:100%!important;padding:0 0 16px 0!important}} .kk-col.kk-end{{padding-bottom:0!important}}
 .kk-pad{{padding-left:18px!important;padding-right:18px!important}}
 .kk-box{{padding-left:16px!important;padding-right:16px!important}} .kk-hide-m{{display:none!important}}
 .kk-code{{letter-spacing:1px!important}}
 .kk-hide-d,.kk-hide-d td{{display:table-cell!important;max-height:none!important;overflow:visible!important}}
}}
</style></head>
<body class="body" style="margin:0;padding:0;background:{st.background}">{pre}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:{st.background}">
<tr><td align="center" style="padding:24px 10px">
<table role="presentation" class="kk-wrap" width="{st.content_width}" cellpadding="0" cellspacing="0"
 style="width:{st.content_width}px;max-width:100%;background:{st.content_background};border-radius:{st.radius}px;overflow:hidden">
{rows}
</table>
<table role="presentation" class="kk-wrap" width="{st.content_width}" cellpadding="0" cellspacing="0" style="width:{st.content_width}px;max-width:100%">
{legal}
</table>{pixel}
</td></tr></table></body></html>"""
    if keeps_colors(design):
        page = dark.keep_colors(page)
    return Rendered(page, plain_text(design, unsubscribe_text, view_text), links)


def plain_text(design: Design, unsubscribe_text: str, view_text: str) -> str:
    out: list[str] = []

    def strip(t: str) -> str:
        t = re.sub(r"\*\*([^*\n]+)\*\*", r"\1", t)
        t = re.sub(r"(?<![*\w])\*([^*\n]+)\*(?!\w)", r"\1", t)
        return re.sub(r"\[([^\]\n]+)\]\(([^)\s]+)\)", r"\1 (\2)", t)

    for b in design.blocks:
        p = b.props
        if b.type == "hero":
            out += [strip(_s(p, k)) for k in ("eyebrow", "title", "subtitle") if p.get(k)]
            if p.get("button_label") and p.get("button_url"):
                out.append(f"{p['button_label']}: {p['button_url']}")
            if p.get("note"):
                out.append(
                    strip(_s(p, "note")) + (f" ({p['note_link']})" if p.get("note_link") else "")
                )
        elif b.type in ("heading", "text", "footer"):
            if p.get("text"):
                out.append(strip(_s(p, "text")))
        elif b.type == "button" and p.get("url"):
            out.append(f"{_s(p, 'label', 'Open')}: {p['url']}")
        elif b.type == "columns":
            for it in p.get("items") or []:
                if isinstance(it, dict):
                    line = " - ".join(
                        strip(_s(it, k)) for k in ("title", "price", "text") if it.get(k)
                    )
                    if it.get("button_url"):
                        line += f" ({it['button_url']})"
                    if line:
                        out.append(line)
        elif b.type == "offer":
            out += [strip(_s(p, k)) for k in ("eyebrow", "title", "text") if p.get(k)]
            if p.get("code"):
                out.append(f"Code: {p['code']}")
            if p.get("expires"):
                out.append(_s(p, "expires"))
            if p.get("note"):
                out.append(
                    strip(_s(p, "note")) + (f" ({p['note_link']})" if p.get("note_link") else "")
                )
        elif b.type == "motion":
            out += [
                strip(_s(p, k)).replace("\n", " ")
                for k in ("badge", "title", "subtitle")
                if p.get(k)
            ]
            if p.get("link"):
                out.append(_s(p, "link"))
        elif b.type == "summary":
            if p.get("title"):
                out.append(_s(p, "title"))
            for label, val in summary_rows(p.get("rows")) + summary_rows(p.get("total"), 1):
                out.append(f"{strip(label)}: {strip(val)}" if val else strip(label))
        elif b.type == "chat":
            out += [("> " if mine else "") + strip(w) for mine, w in chat_lines(p.get("messages"))]
        elif b.type == "stats":
            out += [f"{v} {w}".strip() for v, w in summary_rows(p.get("stats"), 4)]
        elif b.type == "tags":
            out.append(" · ".join(tag_list(p.get("tags"))))
        elif b.type == "apps":
            for key, _, _, alt in STORE_BADGES:
                if p.get(f"show_{key}", True) is not False and p.get(f"{key}_url"):
                    out.append(f"{alt}: {_s(p, f'{key}_url')}")
        elif b.type == "video" and p.get("url"):
            out.append(f"Video: {p['url']}")
        elif b.type == "image" and p.get("link"):
            out.append(f"{_s(p, 'alt', 'Link')}: {p['link']}")
    view = f"{view_text}: {{{{view_url}}}}\n" if view_text else ""
    out.append(f"--\n{view}{unsubscribe_text}: {{{{unsubscribe_url}}}}")
    return "\n\n".join(x for x in out if x)


def fill(markup: str, values: dict[str, str], *, escape: bool = True) -> str:
    """Put merge values in. {{tag|fallback}} uses the fallback when the value is empty.
    {{__q_tag|fallback}} is the same value made safe for a web address (see code_param)."""

    def repl(m: re.Match[str]) -> str:
        if m.group(1).startswith("__q_"):
            v = values.get(m.group(1).removeprefix("__q_"), "").strip()
            return quote(v, safe="") if v else (m.group(2) or "").strip()
        v = values.get(m.group(1), "") or (m.group(2) or "").strip()
        return html.escape(v, quote=True) if escape else v

    return _VAR.sub(repl, markup)


def used_tags(design: Design, subject: str) -> set[str]:
    blob = subject + " " + design.model_dump_json()
    return {m.group(1) for m in _VAR.finditer(blob)}


def sample_values(brand_name: str, support_email: str = "") -> dict[str, str]:
    return {
        "first_name": "Alex",
        "last_name": "Morgan",
        "name": "Alex Morgan",
        "email": "alex@example.com",
        "country": "ES",
        "account_name": brand_name,
        "platform_name": brand_name,
        "support_email": support_email,
        "year": "2026",
        "unsubscribe_url": "#unsubscribe",
        "view_url": "#view",
    }
