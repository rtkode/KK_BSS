"""The storefront builder: a shop's pages made of blocks, laid out by drag and drop.

A template opts in with a `builder` section in its storefront.json. It says what the builder
offers, and the admin's builder screen is drawn from it, so any template can carry its own blocks:

    "builder": {
      "pages":   [{"key": "home", "label": "Home", "route": "#/"},
                  {"key": "country", "label": "A country's plans", "route": "#/d/{country}",
                   "core": "country_plans"}],
      "custom_pages": 12,                       # pages the partner adds (#/p/<slug>)
      "theme":   [fields],                      # colours, fonts, corners ... for the whole shop
      "style":   [fields],                      # every block's own look (background, spacing ...)
      "blocks":  [{"type": "hero", "label": "Hero", "group": "Basics", "icon": "sparkles",
                   "description": "...", "places": ["page"], "max": 1, "fields": [fields]}],
      "presets": [{"key": "travel", "name": "Travel", "description": "...", "layout": {...}}]
    }

Fields are written like the template's settings (see services/storefront_templates.py) with more
types: number (min, max, step, unit), image (a picture uploaded in the builder, or https://),
country (ISO code), catalogue (a catalogue's id) and icon (a name from `options`).

A shop's layout (its draft, and what customers see once published):

    {"v": 1, "theme": {...},
     "top": [blocks shown above every page], "bottom": [blocks shown below every page],
     "pages": [{"key": "home", "blocks": [...]},
               {"key": "custom", "slug": "about", "title": "About us", "nav": true,
                "description": "...", "blocks": [...]}]}

    a block: {"id": "b7x2k", "type": "hero", "props": {...}, "style": {...}, "hidden": false}

A page with a `core` block (a country's plan list, say) always holds exactly one of it, so the
shop keeps working whatever the partner moves. Everything is checked here, so a layout never
carries a value the template didn't ask for; text is shown as text, never as HTML.
"""

from __future__ import annotations

import json
import re
import secrets
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.models import Storefront
from app.services.storefront_templates import COLOR, EMAIL, PHONE, SETTING_KEY, URL

MAX_BYTES = 400_000
MAX_BLOCKS = 60
MAX_AREA_BLOCKS = 10
BLOCK_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")
PAGE_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
TYPE_KEY = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
ASSET = re.compile(r"^asset:([A-Za-z0-9_-]{8,64}\.(?:png|jpg|jpeg|webp|gif))$")
IMAGE_URL = re.compile(r"^https://\S{4,1990}$")
ISO2 = re.compile(r"^[A-Z]{2}$")
AREAS = ("top", "page", "bottom")
RESERVED_SLUGS = {"d", "checkout", "order", "account", "destinations", "offers-look", "p"}


class BuilderError(ValueError):
    pass


# ---------------------------------------------------------------- the template's builder spec

FieldKind = Literal[
    "text", "textarea", "color", "email", "url", "phone", "boolean", "select", "list",
    "number", "image", "country", "catalogue", "icon",
]  # fmt: skip
SubKind = Literal[
    "text", "textarea", "url", "image", "select", "number", "boolean", "icon", "color", "country"
]


class _Base(BaseModel):
    key: str
    label: str = Field(min_length=1, max_length=80)
    default: Any = None
    help: str | None = Field(default=None, max_length=300)
    options: list[str] = Field(default_factory=list, max_length=80)
    max_length: int | None = Field(default=None, ge=1, le=10000)
    min: float | None = None
    max: float | None = None
    step: float | None = None
    unit: str | None = Field(default=None, max_length=10)

    @field_validator("key")
    @classmethod
    def _key(cls, v: str) -> str:
        if not SETTING_KEY.match(v):
            raise ValueError(f"'{v}' is not a valid field key (a-z, 0-9 and _).")
        return v

    @property
    def limit(self) -> int:
        kind = getattr(self, "type", "text")
        return self.max_length or (5000 if kind == "textarea" else 300)


class SubField(_Base):
    type: SubKind = "text"


class BlockField(_Base):
    type: FieldKind = "text"
    group: str | None = Field(default=None, max_length=40)
    fields: list[SubField] = Field(default_factory=list, max_length=12)
    max_items: int = Field(default=20, ge=1, le=60)

    @model_validator(mode="after")
    def _shape(self) -> BlockField:
        if self.type in ("select", "icon") and not self.options:
            raise ValueError(f"The field '{self.key}' needs options.")
        if self.type == "list" and not self.fields:
            raise ValueError(f"The list '{self.key}' has no fields.")
        return self


class BlockSpec(BaseModel):
    type: str
    label: str = Field(min_length=1, max_length=60)
    group: str = Field(default="Basics", max_length=40)
    icon: str | None = Field(default=None, max_length=40)
    description: str | None = Field(default=None, max_length=300)
    # Where it may go: "top" and "bottom" (on every page) and "page".
    places: list[Literal["top", "page", "bottom"]] = Field(
        default_factory=lambda: ["top", "page", "bottom"]  # type: ignore[arg-type]
    )
    # Pages it may go on (page keys, "custom" for the partner's own); empty: any.
    pages: list[str] = Field(default_factory=list, max_length=20)
    max: int | None = Field(default=None, ge=1, le=20)
    # A page's main part (a country's plans ...): exactly one on that page, never elsewhere.
    core: bool = False
    fields: list[BlockField] = Field(default_factory=list, max_length=40)

    @field_validator("type")
    @classmethod
    def _type(cls, v: str) -> str:
        if not TYPE_KEY.match(v):
            raise ValueError(f"'{v}' is not a valid block type.")
        return v

    @model_validator(mode="after")
    def _unique(self) -> BlockSpec:
        keys = [f.key for f in self.fields]
        if len(keys) != len(set(keys)):
            raise ValueError(f"The block '{self.type}' has two fields with the same key.")
        return self


class PageSpec(BaseModel):
    key: str = Field(pattern=r"^[a-z][a-z0-9_]{0,29}$")
    label: str = Field(min_length=1, max_length=60)
    route: str = Field(pattern=r"^#/[a-zA-Z0-9/{}_-]*$", max_length=80)
    core: str | None = None


class Preset(BaseModel):
    key: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,29}$")
    name: str = Field(min_length=1, max_length=60)
    description: str | None = Field(default=None, max_length=300)
    layout: dict[str, Any]


class BuilderSpec(BaseModel):
    pages: list[PageSpec] = Field(min_length=1, max_length=10)
    custom_pages: int = Field(default=10, ge=0, le=30)
    theme: list[BlockField] = Field(default_factory=list, max_length=60)
    style: list[BlockField] = Field(default_factory=list, max_length=30)
    blocks: list[BlockSpec] = Field(min_length=1, max_length=80)
    presets: list[Preset] = Field(default_factory=list, max_length=12)

    @model_validator(mode="after")
    def _check(self) -> BuilderSpec:
        types = [b.type for b in self.blocks]
        if len(types) != len(set(types)):
            raise ValueError("Two builder blocks have the same type.")
        keys = [p.key for p in self.pages]
        if len(keys) != len(set(keys)) or "custom" in keys:
            raise ValueError("Builder pages need different keys, and 'custom' is taken.")
        by = {b.type: b for b in self.blocks}
        for p in self.pages:
            if p.core and (p.core not in by or not by[p.core].core):
                raise ValueError(f"The page '{p.key}' names a core block the builder lacks.")
        return self

    def block(self, kind: str) -> BlockSpec | None:
        return next((b for b in self.blocks if b.type == kind), None)

    def page(self, key: str) -> PageSpec | None:
        return next((p for p in self.pages if p.key == key), None)


def parse_spec(raw: Any) -> BuilderSpec:
    spec = BuilderSpec.model_validate(raw)
    for p in spec.presets:  # a preset must be a layout the builder accepts
        try:
            clean_layout(spec, p.layout, assets=set(), fill=True)
        except BuilderError as e:
            raise ValueError(f"The preset '{p.key}': {e}") from None
    return spec


def spec_of(manifest: dict[str, Any] | None) -> BuilderSpec | None:
    raw = (manifest or {}).get("builder")
    return BuilderSpec.model_validate(raw) if raw else None


# ---------------------------------------------------------------- values


def _where(block: str | None, f: _Base) -> str:
    return f"{block} · {f.label}" if block else f.label


def clean_value(f: _Base, v: Any, assets: set[str], block: str | None = None) -> Any:
    """One field's value, checked; None leaves it out (the template's default shows)."""
    kind = getattr(f, "type", "text")
    if v is None or (v == "" and kind != "boolean"):
        return None
    if kind == "boolean":
        if not isinstance(v, bool):
            raise BuilderError(f"{_where(block, f)}: on or off.")
        return v
    if kind == "number":
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise BuilderError(f"{_where(block, f)}: a number.")
        x = float(v)
        if f.min is not None:
            x = max(x, f.min)
        if f.max is not None:
            x = min(x, f.max)
        return int(x) if x.is_integer() else round(x, 3)
    if kind == "list":
        return _clean_rows(f, v, assets, block)  # type: ignore[arg-type]
    if not isinstance(v, str):
        raise BuilderError(f"{_where(block, f)}: write text.")
    v = v.strip()
    if not v:
        return None
    if len(v) > f.limit:
        raise BuilderError(f"{_where(block, f)}: at most {f.limit} characters.")
    if kind in ("select", "icon") and v not in f.options:
        raise BuilderError(f"{_where(block, f)}: pick one of the choices.")
    if kind == "url" and not URL.match(v):
        raise BuilderError(f"{_where(block, f)}: a link starts with https://, mailto:, tel: or #.")
    if kind == "color" and not COLOR.match(v):
        raise BuilderError(f"{_where(block, f)}: a colour is written #RRGGBB.")
    if kind == "email" and not EMAIL.match(v):
        raise BuilderError(f"{_where(block, f)}: write an email address.")
    if kind == "phone" and not PHONE.match(v):
        raise BuilderError(f"{_where(block, f)}: write a phone number.")
    if kind == "country":
        v = v.upper()
        if not ISO2.match(v):
            raise BuilderError(f"{_where(block, f)}: pick a country.")
    if kind == "catalogue" and not re.fullmatch(r"[A-Za-z0-9-]{1,36}", v):
        raise BuilderError(f"{_where(block, f)}: pick a catalogue.")
    if kind == "image":
        m = ASSET.match(v)
        if m:
            if m.group(1) not in assets:
                raise BuilderError(f"{_where(block, f)}: upload the picture again.")
        elif not IMAGE_URL.match(v):
            raise BuilderError(f"{_where(block, f)}: upload a picture or give an https:// link.")
    return v


def _clean_rows(f: BlockField, v: Any, assets: set[str], block: str | None
                ) -> list[dict[str, Any]] | None:  # fmt: skip
    if not isinstance(v, list):
        raise BuilderError(f"{_where(block, f)}: a list of rows.")
    if len(v) > f.max_items:
        raise BuilderError(f"{_where(block, f)}: at most {f.max_items} rows.")
    rows = []
    for row in v:
        if not isinstance(row, dict):
            raise BuilderError(f"{_where(block, f)}: each row has its own fields.")
        clean = {}
        for sub in f.fields:
            x = clean_value(sub, row.get(sub.key), assets, block)
            if x is not None:
                clean[sub.key] = x
        if clean:
            rows.append(clean)
    return rows


def clean_fields(fields: list[BlockField], values: Any, assets: set[str],
                 block: str | None = None) -> dict[str, Any]:  # fmt: skip
    if values is None:
        return {}
    if not isinstance(values, dict):
        raise BuilderError(f"{block or 'Theme'}: expected fields.")
    out = {}
    for f in fields:
        x = clean_value(f, values.get(f.key), assets, block)
        if x is not None:
            out[f.key] = x
    return out


# ---------------------------------------------------------------- the layout


def new_id() -> str:
    return "b" + secrets.token_hex(4)


def _blocks(spec: BuilderSpec, raw: Any, place: str, page: str | None, assets: set[str],
            seen: set[str], limit: int) -> list[dict[str, Any]]:  # fmt: skip
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise BuilderError("A page holds a list of blocks.")
    if len(raw) > limit:
        raise BuilderError(f"At most {limit} blocks in one place.")
    out: list[dict[str, Any]] = []
    count: dict[str, int] = {}
    for b in raw:
        if not isinstance(b, dict):
            raise BuilderError("Each block has a type and its fields.")
        bs = spec.block(str(b.get("type") or ""))
        if bs is None:
            raise BuilderError(f"The template has no '{b.get('type')}' block.")
        if place not in bs.places or (bs.core and place != "page"):
            raise BuilderError(f"{bs.label} can't go there.")
        if page is not None and bs.pages and page not in bs.pages:
            raise BuilderError(f"{bs.label} can't go on that page.")
        if bs.core and (page is None or (p := spec.page(page)) is None or p.core != bs.type):
            raise BuilderError(f"{bs.label} belongs on its own page.")
        count[bs.type] = count.get(bs.type, 0) + 1
        most = 1 if bs.core else bs.max
        if most and count[bs.type] > most:
            raise BuilderError(f"{bs.label}: at most {most} here.")
        bid = str(b.get("id") or "")
        if not BLOCK_ID.match(bid) or bid in seen:
            bid = new_id()
        seen.add(bid)
        block: dict[str, Any] = {
            "id": bid, "type": bs.type,
            "props": clean_fields(bs.fields, b.get("props"), assets, bs.label),
            "style": clean_fields(spec.style, b.get("style"), assets, bs.label),
        }  # fmt: skip
        if b.get("hidden") is True:
            block["hidden"] = True
        out.append(block)
    return out


def _text(v: Any, limit: int, what: str) -> str | None:
    if v is None:
        return None
    if not isinstance(v, str):
        raise BuilderError(f"{what}: write text.")
    v = v.strip()
    if len(v) > limit:
        raise BuilderError(f"{what}: at most {limit} characters.")
    return v or None


def clean_layout(spec: BuilderSpec, raw: Any, *, assets: set[str], fill: bool = True
                 ) -> dict[str, Any]:  # fmt: skip
    """A layout from the builder, checked against the template's spec. Unknown fields are
    dropped. With `fill`, every page the template has is there and holds its core block."""
    if not isinstance(raw, dict):
        raise BuilderError("The layout is not readable.")
    seen: set[str] = set()
    out: dict[str, Any] = {"v": 1, "theme": clean_fields(spec.theme, raw.get("theme"), assets)}
    for area in ("top", "bottom"):
        out[area] = _blocks(spec, raw.get(area), area, None, assets, seen, MAX_AREA_BLOCKS)
    pages_in = raw.get("pages") or []
    if not isinstance(pages_in, list):
        raise BuilderError("The layout's pages are not readable.")
    pages: list[dict[str, Any]] = []
    done: set[str] = set()
    slugs: set[str] = set()
    for p in pages_in:
        if not isinstance(p, dict):
            raise BuilderError("A page is not readable.")
        key = str(p.get("key") or "")
        if key == "custom":
            if sum(1 for x in pages if x["key"] == "custom") >= spec.custom_pages:
                raise BuilderError(f"At most {spec.custom_pages} pages of your own.")
            slug = str(p.get("slug") or "").strip().lower()
            if not PAGE_SLUG.match(slug) or slug in RESERVED_SLUGS:
                raise BuilderError("A page's address is lower-case letters, digits and -.")
            if slug in slugs:
                raise BuilderError(f"Two pages have the address '{slug}'.")
            slugs.add(slug)
            title = _text(p.get("title"), 80, "Page name")
            if not title:
                raise BuilderError("Give every page of your own a name.")
            page: dict[str, Any] = {"key": "custom", "slug": slug, "title": title,
                                    "nav": p.get("nav") is True}  # fmt: skip
        else:
            ps = spec.page(key)
            if ps is None or key in done:
                continue  # a page the template dropped, or a repeat
            done.add(key)
            page = {"key": key}
            if t := _text(p.get("title"), 80, "Page title"):
                page["title"] = t
        if d := _text(p.get("description"), 300, "Page description"):
            page["description"] = d
        page["blocks"] = _blocks(spec, p.get("blocks"), "page", key, assets, seen, MAX_BLOCKS)
        pages.append(page)
    if fill:
        for ps in spec.pages:
            if ps.key not in done:
                pages.append({"key": ps.key, "blocks": []})
        for page in pages:
            ps = spec.page(page["key"]) if page["key"] != "custom" else None
            if ps and ps.core and not any(b["type"] == ps.core for b in page["blocks"]):
                page["blocks"].append({"id": new_id(), "type": ps.core, "props": {}, "style": {}})
            for b in page["blocks"]:
                if ps and ps.core == b["type"]:
                    b.pop("hidden", None)  # the page's main part is never hidden
    out["pages"] = pages
    if len(json.dumps(out, separators=(",", ":"))) > MAX_BYTES:
        raise BuilderError("The layout is too large: take some blocks or rows out.")
    return out


def starter(spec: BuilderSpec) -> dict[str, Any]:
    """A shop's first layout: the template's first preset, else empty pages."""
    raw = spec.presets[0].layout if spec.presets else {}
    return clean_layout(spec, raw, assets=set(), fill=True)


def assets_in(layout: dict[str, Any] | None) -> set[str]:
    """The uploaded pictures a layout uses (asset:<name> values)."""
    found: set[str] = set()

    def walk(x: Any) -> None:
        if isinstance(x, str):
            m = ASSET.match(x)
            if m:
                found.add(m.group(1))
        elif isinstance(x, dict):
            for y in x.values():
                walk(y)
        elif isinstance(x, list):
            for y in x:
                walk(y)

    walk(layout)
    return found


# ---------------------------------------------------------------- a shop's layouts


def layout_assets(sf: Storefront) -> set[str]:
    return set(sf.layout_assets or [])


def published_of(sf: Storefront, spec: BuilderSpec) -> dict[str, Any] | None:
    """What customers see, brought up to the template's current spec (a newer version may have
    dropped a block or added a page); None when nothing was published yet."""
    if sf.layout is None:
        return None
    try:
        return clean_layout(spec, sf.layout, assets=layout_assets(sf), fill=True)
    except BuilderError:
        return starter(spec)


def draft_of(sf: Storefront, spec: BuilderSpec) -> dict[str, Any]:
    raw = sf.layout_draft if sf.layout_draft is not None else sf.layout
    if raw is None:
        return starter(spec)
    try:
        return clean_layout(spec, raw, assets=layout_assets(sf), fill=True)
    except BuilderError:
        return published_of(sf, spec) or starter(spec)


def shop_layout(sf: Storefront, draft: bool = False) -> dict[str, Any] | None:
    """The layout a shop's pages get (store info): published, or the draft for a preview link
    that asks for it. A shop on a builder template that never published shows the starter."""
    spec = spec_of(sf.version.manifest) if sf.version else None
    if spec is None:
        return None
    if draft:
        return draft_of(sf, spec)
    return published_of(sf, spec) or starter(spec)
