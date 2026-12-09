"""Storefront templates: checking an uploaded zip, unpacking it as a version, and its settings.

A template is a built web site. The zip holds the files at its root (or inside one folder) and a
`storefront.json` manifest:

    {
      "key": "emosim",                 # stays the same across versions
      "name": "Emosim",
      "version": "1.0.0",              # each upload is a higher version
      "description": "Bright travel eSIM shop",
      "entry": "index.html",           # the page every shop address opens
      "preview": "preview.png",        # optional picture shown when picking a template
      "settings": [                    # what a partner can change, shown as a form
        {"key": "hero_title", "label": "Headline", "type": "text", "default": "Stay connected"},
        {"key": "faq", "label": "Questions", "type": "list",
         "fields": [{"key": "q", "label": "Question", "type": "text"},
                    {"key": "a", "label": "Answer", "type": "textarea"}]}
      ]
    }

Setting types: text, textarea, color, email, url, phone, boolean, select (with `options`) and
list (rows of `fields`, which are text, textarea or url).

Only web files are kept (pages, scripts, styles, fonts, pictures, video); anything else in the
zip, paths that climb out of the folder and links are refused. The template's pages get the
shop's data at run time (see services/storefronts.py), so one upload serves every shop.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import shutil
import stat
import zipfile
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path, PurePosixPath
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import Storefront, StorefrontTemplate, StorefrontTemplateVersion
from app.models.supplier import new_id

log = logging.getLogger(__name__)

MANIFEST = "storefront.json"
MAX_FILES = 3000
MAX_UNPACKED = 200 * 1024 * 1024
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".map": "application/json",
    ".webmanifest": "application/manifest+json",
    ".txt": "text/plain; charset=utf-8",
    ".xml": "application/xml",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
}
SKIPPED = ("__MACOSX/", ".DS_Store", "Thumbs.db", ".gitattributes", ".gitignore")
KEY = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
SETTING_KEY = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
VERSION = re.compile(r"^\d{1,4}\.\d{1,4}\.\d{1,4}$")
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
EMAIL = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,63}$")
PHONE = re.compile(r"^[+0-9 ().-]{3,30}$")
URL = re.compile(r"^(https?://|mailto:|tel:|#|/)\S*$")


_CHECKED_BUILDERS: set[str] = set()


class TemplateError(ValueError):
    pass


# ---------------------------------------------------------------- the manifest


FieldType = Literal[
    "text", "textarea", "color", "email", "url", "phone", "boolean", "select", "list"
]


class SubField(BaseModel):
    key: str
    label: str = Field(min_length=1, max_length=80)
    type: Literal["text", "textarea", "url"] = "text"
    max_length: int | None = Field(default=None, ge=1, le=5000)

    @field_validator("key")
    @classmethod
    def _key(cls, v: str) -> str:
        if not SETTING_KEY.match(v):
            raise ValueError(f"'{v}' is not a valid setting key (a-z, 0-9 and _).")
        return v


class SettingField(BaseModel):
    key: str
    label: str = Field(min_length=1, max_length=80)
    type: FieldType = "text"
    default: Any = None
    help: str | None = Field(default=None, max_length=300)
    group: str | None = Field(default=None, max_length=40)
    options: list[str] = Field(default_factory=list, max_length=50)
    max_length: int | None = Field(default=None, ge=1, le=10000)
    fields: list[SubField] = Field(default_factory=list, max_length=10)
    max_items: int = Field(default=20, ge=1, le=100)
    # A select's options can each carry a short line, shown on the option in the admin.
    option_help: dict[str, str] = Field(default_factory=dict, max_length=50)
    # A page of the template that shows this setting at work (a hash route such as
    # "#/offers-look"): the admin shows it beside the setting and sends it the unsaved values.
    preview: str | None = Field(default=None, max_length=80, pattern=r"^#/[a-z0-9][a-z0-9/-]*$")

    @field_validator("key")
    @classmethod
    def _key(cls, v: str) -> str:
        if not SETTING_KEY.match(v):
            raise ValueError(f"'{v}' is not a valid setting key (a-z, 0-9 and _).")
        return v

    @field_validator("option_help")
    @classmethod
    def _option_help(cls, v: dict[str, str]) -> dict[str, str]:
        if any(len(x) > 120 for x in v.values()):
            raise ValueError("An option's help is at most 120 characters.")
        return v

    @model_validator(mode="after")
    def _shape(self) -> SettingField:
        if set(self.option_help) - set(self.options):
            raise ValueError(f"The setting '{self.key}' has help for options it doesn't have.")
        if self.type == "select" and not self.options:
            raise ValueError(f"The setting '{self.key}' is a select with no options.")
        if self.type == "list" and not self.fields:
            raise ValueError(f"The setting '{self.key}' is a list with no fields.")
        return self

    @property
    def limit(self) -> int:
        return self.max_length or (2000 if self.type == "textarea" else 300)


class Manifest(BaseModel):
    key: str
    name: str = Field(min_length=1, max_length=80)
    version: str
    description: str | None = Field(default=None, max_length=2000)
    author: str | None = Field(default=None, max_length=120)
    entry: str = "index.html"
    preview: str | None = None
    # What the template can sell: "esim", "psim" (informational for now).
    sells: list[Literal["esim", "psim"]] = Field(default_factory=lambda: ["esim"])  # type: ignore[arg-type]
    settings: list[SettingField] = Field(default_factory=list, max_length=80)
    # The drag-and-drop builder's blocks, pages and presets (services/storefront_builder.py).
    builder: dict[str, Any] | None = None

    @field_validator("builder")
    @classmethod
    def _builder(cls, v: dict[str, Any] | None) -> dict[str, Any] | None:
        if v is not None:
            from app.services.storefront_builder import parse_spec

            # Checked once per spec: the manifest is read on every shop page.
            sig = hashlib.sha256(json.dumps(v, sort_keys=True).encode()).hexdigest()
            if sig not in _CHECKED_BUILDERS:
                parse_spec(v)
                _CHECKED_BUILDERS.add(sig)
        return v

    @field_validator("key")
    @classmethod
    def _key(cls, v: str) -> str:
        if not KEY.match(v):
            raise ValueError("The key is 2 to 40 lower-case letters, digits or -.")
        return v

    @field_validator("version")
    @classmethod
    def _version(cls, v: str) -> str:
        if not VERSION.match(v):
            raise ValueError("The version is written like 1.0.0.")
        return v

    @model_validator(mode="after")
    def _unique(self) -> Manifest:
        keys = [s.key for s in self.settings]
        if len(keys) != len(set(keys)):
            raise ValueError("Two settings have the same key.")
        return self


def manifest_of(v: StorefrontTemplateVersion) -> Manifest:
    return Manifest.model_validate(v.manifest)


def version_tuple(v: str) -> tuple[int, ...]:
    return tuple(int(p) for p in v.split("."))


# ---------------------------------------------------------------- settings values


def _text(f: SettingField | SubField, v: Any, limit: int) -> str | None:
    if v is None:
        return None
    if not isinstance(v, str):
        raise TemplateError(f"{f.label}: write text.")
    v = v.strip()
    if not v:
        return None
    if len(v) > limit:
        raise TemplateError(f"{f.label}: at most {limit} characters.")
    if f.type == "url" and not URL.match(v):
        raise TemplateError(f"{f.label}: write a full address starting with https://.")
    return str(v)


def clean_settings(m: Manifest, values: dict[str, Any], *, keep_what_fits: bool = False
                   ) -> dict[str, Any]:  # fmt: skip
    """The values a partner typed, checked against the template's settings. Unknown keys are
    dropped; empty values are left out so the template's default shows. With `keep_what_fits`
    (the shop is moving to another template, so the values were written for the old one), a
    value the new template can't take is dropped instead of refused."""
    out: dict[str, Any] = {}
    for f in m.settings:
        if f.key not in values:
            continue
        try:
            v = _clean_setting(f, values[f.key])
        except TemplateError:
            if keep_what_fits:
                continue
            raise
        if v is not None:
            out[f.key] = v
    return out


def _clean_setting(f: SettingField, v: Any) -> Any:
    """One setting's value, checked (None: left out)."""
    if f.type in ("text", "textarea", "url"):
        v = _text(f, v, f.limit)
    elif f.type == "email":
        v = _text(f, v, 254)
        if v and not EMAIL.match(v):
            raise TemplateError(f"{f.label}: write an email address.")
    elif f.type == "phone":
        v = _text(f, v, 30)
        if v and not PHONE.match(v):
            raise TemplateError(f"{f.label}: write a phone number (digits, +, spaces).")
    elif f.type == "color":
        v = _text(f, v, 7)
        if v and not COLOR.match(v):
            raise TemplateError(f"{f.label}: a colour is written #RRGGBB.")
    elif f.type == "boolean":
        if v is not None and not isinstance(v, bool):
            raise TemplateError(f"{f.label}: on or off.")
    elif f.type == "select":
        # Same choice in another case (one template's "Ticket" is another's "ticket").
        match = next((o for o in f.options if isinstance(v, str) and o.lower() == v.lower()),
                     None)  # fmt: skip
        if v in (None, ""):
            v = None
        elif match is not None:
            v = match
        else:
            raise TemplateError(f"{f.label}: pick one of {', '.join(f.options)}.")
    elif f.type == "list":
        if v is None:
            return None
        if not isinstance(v, list):
            raise TemplateError(f"{f.label}: a list of rows.")
        if len(v) > f.max_items:
            raise TemplateError(f"{f.label}: at most {f.max_items} rows.")
        rows = []
        for row in v:
            if not isinstance(row, dict):
                raise TemplateError(f"{f.label}: each row has its own fields.")
            clean = {}
            for sub in f.fields:
                limit = sub.max_length or (2000 if sub.type == "textarea" else 300)
                t = _text(sub, row.get(sub.key), limit)
                if t is not None:
                    clean[sub.key] = t
            if clean:
                rows.append(clean)
        v = rows
    return v


def effective_settings(m: Manifest, values: dict[str, Any] | None) -> dict[str, Any]:
    """Every setting with the partner's value, else the template's default."""
    values = values or {}
    return {f.key: values.get(f.key, f.default) for f in m.settings}


# ---------------------------------------------------------------- the zip


@dataclass
class Unpacked:
    manifest: Manifest
    files: dict[str, zipfile.ZipInfo]  # path in the template -> entry in the zip
    size: int


def _is_link(info: zipfile.ZipInfo) -> bool:
    return stat.S_ISLNK(info.external_attr >> 16)


def read_zip(data: bytes, max_bytes: int) -> tuple[zipfile.ZipFile, Unpacked]:
    if not data:
        raise TemplateError("The file is empty.")
    if len(data) > max_bytes:
        raise TemplateError(f"The zip is larger than {max_bytes // (1024 * 1024)} MB.")
    try:
        zf = zipfile.ZipFile(BytesIO(data))
    except zipfile.BadZipFile:
        raise TemplateError("Upload the template as a .zip file.") from None
    entries = [
        i for i in zf.infolist()
        if not i.is_dir() and not any(s in i.filename for s in SKIPPED)
        and not PurePosixPath(i.filename).name.startswith("._")
    ]  # fmt: skip
    if not entries:
        raise TemplateError("The zip is empty.")
    if len(entries) > MAX_FILES:
        raise TemplateError(f"The zip has more than {MAX_FILES} files.")
    names = [i.filename for i in entries]
    # Files inside one folder (zipping the folder rather than its contents) are taken from it.
    prefix = ""
    if MANIFEST not in names:
        tops = {n.split("/", 1)[0] for n in names}
        if len(tops) == 1 and all("/" in n for n in names):
            prefix = f"{tops.pop()}/"
    files: dict[str, zipfile.ZipInfo] = {}
    total = 0
    for i in entries:
        name = i.filename
        if "\\" in name or name.startswith("/") or _is_link(i):
            raise TemplateError(f"{name}: not allowed in a template.")
        rel = name[len(prefix) :]
        parts = PurePosixPath(rel).parts
        if not parts or any(p in ("..", ".", "") for p in parts) or ":" in rel:
            raise TemplateError(f"{name}: not allowed in a template.")
        if PurePosixPath(rel).suffix.lower() not in CONTENT_TYPES:
            raise TemplateError(
                f"{name}: only web files (pages, scripts, styles, fonts, pictures, video) "
                "can be in a template."
            )
        total += i.file_size
        files[rel] = i
    if total > MAX_UNPACKED:
        raise TemplateError(f"The template unpacks to more than {MAX_UNPACKED // 2**20} MB.")
    if MANIFEST not in files:
        raise TemplateError(
            f"The zip has no {MANIFEST} (the template's name, version and settings)."
        )
    try:
        raw = json.loads(zf.read(files[MANIFEST]).decode("utf-8-sig"))
        manifest = Manifest.model_validate(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise TemplateError(f"{MANIFEST} is not valid JSON.") from None
    except ValidationError as e:
        first = e.errors()[0]
        where = ".".join(str(p) for p in first["loc"])
        raise TemplateError(f"{MANIFEST}: {where} {first['msg']}".strip()) from None
    if manifest.entry not in files or not manifest.entry.endswith((".html", ".htm")):
        raise TemplateError(f"The entry page {manifest.entry} is not in the zip.")
    if manifest.preview and (
        manifest.preview not in files
        or PurePosixPath(manifest.preview).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp")
    ):
        raise TemplateError(f"The preview picture {manifest.preview} is not in the zip.")
    return zf, Unpacked(manifest, files, total)


def version_dir(settings: Settings, v: StorefrontTemplateVersion) -> Path:
    return settings.storefront_dir / v.template_id / v.id


def install(
    db: Session, settings: Settings, data: bytes, actor: str | None, notes: str | None = None
) -> StorefrontTemplateVersion:
    """Add a template, or a new version of one already installed (same key)."""
    zf, up = read_zip(data, settings.max_template_bytes)
    m = up.manifest
    t = db.scalar(select(StorefrontTemplate).where(StorefrontTemplate.key == m.key))
    if t is None:
        t = StorefrontTemplate(id=new_id(), key=m.key, name=m.name, description=m.description,
                               is_active=True, created_by=actor)  # fmt: skip
        db.add(t)
    else:
        latest = t.latest
        if latest is not None and version_tuple(m.version) <= version_tuple(latest.version):
            raise TemplateError(
                f"{t.name} is already at version {latest.version}: upload a higher version."
            )
        t.name, t.description = m.name, m.description
    v = StorefrontTemplateVersion(
        id=new_id(), template_id=t.id, version=m.version,
        manifest=m.model_dump(mode="json", exclude_none=True), files=len(up.files),
        size_bytes=up.size, notes=notes, created_by=actor,
    )  # fmt: skip
    _extract(settings, v, zf, up)
    t.versions.insert(0, v)
    db.add(v)
    db.flush()
    return v


def _extract(
    settings: Settings, v: StorefrontTemplateVersion, zf: zipfile.ZipFile, up: Unpacked
) -> None:
    """Unpack the template's files into the version's folder (all or nothing)."""
    target = version_dir(settings, v)
    tmp = target.with_name(f".{v.id}.tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=False)
    try:
        for rel, info in up.files.items():
            dest = tmp.joinpath(*PurePosixPath(rel).parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, dest.open("wb") as out:
                shutil.copyfileobj(src, out)
        if target.exists():  # an incomplete copy: replace it
            shutil.rmtree(target)
        tmp.rename(target)
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def has_files(settings: Settings, v: StorefrontTemplateVersion) -> bool:
    """The version's folder holds its entry page (and its preview image, when it has one)."""
    m = v.manifest or {}
    need = [m.get("entry") or "index.html", *([m["preview"]] if m.get("preview") else [])]
    return all(file_path(settings, v, rel) is not None for rel in need)


def remove_files(settings: Settings, v: StorefrontTemplateVersion) -> None:
    shutil.rmtree(version_dir(settings, v), ignore_errors=True)


def file_path(settings: Settings, v: StorefrontTemplateVersion, rel: str) -> Path | None:
    """A file of the template version, or None (never anything outside its folder)."""
    parts = PurePosixPath(rel).parts
    if not parts or any(p in ("..", ".") or p.startswith("\\") for p in parts):
        return None
    if PurePosixPath(rel).suffix.lower() not in CONTENT_TYPES:
        return None
    root = version_dir(settings, v).resolve()
    path = root.joinpath(*parts).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        return None
    return path


def content_type(path: Path) -> str:
    return CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream")


# ---------------------------------------------------------------- built-in templates

BUILTIN_DIR = Path(__file__).resolve().parent.parent / "storefront_builtin"


def install_builtin(db: Session, settings: Settings) -> list[str]:
    """Templates shipped with the platform (app/storefront_builtin/*.zip): installed on startup
    when missing, and a newer shipped version is added as a new version. Shops on an earlier
    shipped version move up to the newest one (shipped versions only bring fixes and features);
    shops on a version someone uploaded stay on theirs."""
    added = []
    for z in sorted(BUILTIN_DIR.glob("*.zip")):
        data = z.read_bytes()
        try:
            _, up = read_zip(data, max(settings.max_template_bytes, len(data)))
        except TemplateError:
            continue
        t = db.scalar(select(StorefrontTemplate).where(StorefrontTemplate.key == up.manifest.key))
        # Compare with the highest version held, not the newest row: an older version can be
        # added later (by hand or by a test), and created_at only has one-second precision.
        held = (
            list(
                db.scalars(
                    select(StorefrontTemplateVersion.version).where(
                        StorefrontTemplateVersion.template_id == t.id
                    )
                )
            )
            if t is not None
            else []
        )
        top = max((version_tuple(x) for x in held), default=None)
        if t is None or top is None or version_tuple(up.manifest.version) > top:
            v = install(db, settings, data, actor="system", notes="Shipped with the platform")
            added.append(f"{up.manifest.key} {up.manifest.version}")
            t = v.template
        elif t is not None:
            # The files of the shipped version went missing (another STOREFRONT_DIR, a cleaned
            # folder): put them back, or every shop on it shows as not open.
            same = db.scalar(
                select(StorefrontTemplateVersion).where(
                    StorefrontTemplateVersion.template_id == t.id,
                    StorefrontTemplateVersion.version == up.manifest.version,
                )
            )
            if same is not None and not has_files(settings, same):
                zf, up2 = read_zip(data, max(settings.max_template_bytes, len(data)))
                _extract(settings, same, zf, up2)
                log.warning("Restored the files of %s %s", up.manifest.key, up.manifest.version)
        if t is not None:
            _move_to_newest_shipped(db, t)
    return added


def _move_to_newest_shipped(db: Session, t: StorefrontTemplate) -> None:
    shipped = list(
        db.scalars(
            select(StorefrontTemplateVersion).where(
                StorefrontTemplateVersion.template_id == t.id,
                StorefrontTemplateVersion.created_by == "system",
            )
        )
    )
    if not shipped:
        return
    newest = max(shipped, key=lambda v: version_tuple(v.version))
    older = [v.id for v in shipped if v.id != newest.id]
    if not older:
        return
    for shop in db.scalars(select(Storefront).where(Storefront.version_id.in_(older))):
        shop.version_id = newest.id
    db.flush()


def missing_files(db: Session, settings: Settings) -> list[str]:
    """Template versions that shops use but whose files are not in STOREFRONT_DIR."""
    used = select(Storefront.version_id).where(Storefront.version_id.is_not(None))
    return [
        f"{v.template.key} {v.version}"
        for v in db.scalars(
            select(StorefrontTemplateVersion).where(StorefrontTemplateVersion.id.in_(used))
        )
        if not has_files(settings, v)
    ]
