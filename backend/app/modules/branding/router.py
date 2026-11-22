"""White-label branding per account: name, logo, favicon, colours, sign-in text, domain.

Each partner and reseller has its own branding, copied from its parent when created. The
sign-in page picks the branding whose custom domain matches the address in the browser.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated, Any, Literal, cast, get_args

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile, status
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import func, select

from app.core import i18n
from app.core.deps import (
    CurrentDep,
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import Branding
from app.services import audit
from app.services.media import MediaError, save_image
from app.services.tenancy import platform_tenant

router = APIRouter(prefix="/branding", tags=["branding"])

HEX = r"^#[0-9A-Fa-f]{6}$"
_DOMAIN_RE = re.compile(r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
TenantQuery = Annotated[uuid.UUID | None, Query()]
# Uploadable images and the column each is kept in.
IMAGE_KINDS = {"logo": "logo_file", "favicon": "favicon_file", "login-background": "login_bg_file"}

Theme = Literal["standard", "minimal", "classic", "elegant", "classy", "modern"]
LoginLayout = Literal[
    "split", "split_reverse", "centered", "glass", "paper", "studio", "aurora", "horizon"
]
# Web fonts the app ships with (frontend/src/app/fonts.ts keeps the same list).
Font = Literal[
    "inter",
    "poppins",
    "raleway",
    "nunito",
    "montserrat",
    "manrope",
    "plus-jakarta-sans",
    "dm-sans",
    "outfit",
    "figtree",
    "urbanist",
    "lexend",
    "space-grotesk",
    "sora",
    "work-sans",
    "rubik",
    "quicksand",
    "josefin-sans",
    "lato",
    "open-sans",
    "roboto",
    "noto-sans",
    "playfair-display",
    "dm-serif-display",
    "fraunces",
    "cormorant-garamond",
    "eb-garamond",
    "libre-baskerville",
    "lora",
    "merriweather",
]


class LoginCustom(BaseModel):
    """Changes on top of the chosen sign-in style. "style" keeps what the style does."""

    frame: Literal["style", "card", "none"] = "style"
    position: Literal["style", "left", "center", "right"] = "style"
    background: Literal["style", "plain", "brand", "image"] = "style"
    headline: Literal["style", "show", "hide"] = "style"
    logo_position: Literal["style", "top_left", "top_center", "above_form", "hidden"] = "style"
    logo_size: Literal["style", "small", "medium", "large", "xlarge"] = "style"
    # Wording on the sign-in form; None keeps the default. "{name}" becomes the platform name.
    heading: str | None = Field(default=None, max_length=80)
    message: str | None = Field(default=None, max_length=160)
    button: str | None = Field(default=None, max_length=30)
    # Leave the heading or the line under it off the sign-in form altogether.
    heading_hidden: bool = False
    message_hidden: bool = False

    @field_validator("heading", "message", "button", mode="before")
    @classmethod
    def _blank_is_none(cls, v: object) -> object:
        if isinstance(v, str):
            return v.strip() or None
        return v

    def is_default(self) -> bool:
        return all(v in ("style", None, False) for v in self.model_dump().values())


class BrandingOut(BaseModel):
    platform_name: str
    logo_url: str | None
    favicon_url: str | None
    primary_color: str
    accent_color: str
    login_title: str | None
    login_subtitle: str | None
    support_email: str | None
    custom_domain: str | None
    theme: Theme
    login_layout: LoginLayout | None
    font_body: Font | None
    font_heading: Font | None
    login_custom: LoginCustom | None
    login_bg_url: str | None
    # This account's own default language (None: the account above decides) and the result.
    default_language: str | None
    language: str
    languages: dict[str, str]  # every language the server has, code -> its own name


class AppearanceUpdate(BaseModel):
    theme: Theme
    login_layout: LoginLayout | None = None
    font_body: Font | None = None
    font_heading: Font | None = None
    login_custom: LoginCustom | None = None


class BrandingUpdate(BaseModel):
    platform_name: str = Field(min_length=1, max_length=100)
    primary_color: str = Field(pattern=HEX)
    accent_color: str = Field(pattern=HEX)
    login_title: str | None = Field(default=None, max_length=150)
    login_subtitle: str | None = Field(default=None, max_length=255)
    support_email: EmailStr | None = None
    custom_domain: str | None = Field(default=None, max_length=253)
    # Left out: unchanged. None/blank: follow the account above.
    default_language: str | None = Field(default=None, max_length=10)


def _media_url(name: str | None) -> str | None:
    return f"/api/v1/media/{name}" if name else None


def _out(b: Branding, db: DbDep) -> BrandingOut:
    return BrandingOut(
        platform_name=b.platform_name,
        logo_url=_media_url(b.logo_file),
        favicon_url=_media_url(b.favicon_file),
        primary_color=b.primary_color,
        accent_color=b.accent_color,
        login_title=b.login_title,
        login_subtitle=b.login_subtitle,
        support_email=b.support_email,
        custom_domain=b.custom_domain,
        theme=cast(Theme, b.theme) if b.theme in get_args(Theme) else "standard",
        login_layout=cast(LoginLayout, b.login_layout)
        if b.login_layout in get_args(LoginLayout)
        else None,
        font_body=cast(Font, b.font_body) if b.font_body in get_args(Font) else None,
        font_heading=cast(Font, b.font_heading) if b.font_heading in get_args(Font) else None,
        login_custom=_custom(b.login_custom),
        login_bg_url=_media_url(b.login_bg_file),
        default_language=b.default_language if i18n.supported(b.default_language) else None,
        language=i18n.account_language(db, b.tenant_id),
        languages=i18n.languages(),
    )


def _custom(raw: object) -> LoginCustom | None:
    if not isinstance(raw, dict):
        return None
    try:
        return LoginCustom.model_validate(raw)
    except ValueError:
        return None


def _snapshot(b: Branding) -> dict[str, Any]:
    return {
        "platform_name": b.platform_name,
        "logo_file": b.logo_file,
        "favicon_file": b.favicon_file,
        "primary_color": b.primary_color,
        "accent_color": b.accent_color,
        "login_title": b.login_title,
        "login_subtitle": b.login_subtitle,
        "support_email": b.support_email,
        "custom_domain": b.custom_domain,
        "theme": b.theme,
        "login_layout": b.login_layout,
        "login_custom": b.login_custom,
        "login_bg_file": b.login_bg_file,
        "font_body": b.font_body,
        "font_heading": b.font_heading,
        "default_language": b.default_language,
    }


def _platform_branding(db: DbDep) -> Branding:
    platform = platform_tenant(db)
    branding = db.get(Branding, platform.id) if platform else None
    if branding is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "setup_required")
    return branding


def _branding(db: DbDep, ctx: SessionContext, tenant_id: uuid.UUID | None) -> Branding:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    branding = db.get(Branding, tenant.id)
    if branding is None:  # older rows: create from the platform's defaults
        base = _platform_branding(db)
        branding = Branding(
            tenant_id=tenant.id,
            platform_name=tenant.name,
            primary_color=base.primary_color,
            accent_color=base.accent_color,
            theme=base.theme,
            login_layout=base.login_layout,
            font_body=base.font_body,
            font_heading=base.font_heading,
            login_custom=base.login_custom,
            login_bg_file=base.login_bg_file,
        )
        db.add(branding)
        db.flush()
    return branding


def _host(request: Request) -> str:
    return request.headers.get("host", "").split(":", 1)[0].strip().lower().rstrip(".")


@router.get("/public", response_model=BrandingOut)
def public_branding(request: Request, db: DbDep) -> BrandingOut:
    """Unauthenticated: what the sign-in page needs, chosen by the domain in the browser."""
    host = _host(request)
    if host:
        match = db.scalar(select(Branding).where(Branding.custom_domain == host))
        if match is not None:
            return _out(match, db)
    return _out(_platform_branding(db), db)


@router.get("/current", response_model=BrandingOut)
def current_branding(db: DbDep, ctx: CurrentDep) -> BrandingOut:
    """The signed-in user's own account branding (any signed-in user)."""
    return _out(_branding(db, ctx, None), db)


@router.get("", response_model=BrandingOut)
def get_branding(
    db: DbDep,
    ctx: Annotated[SessionContext, Depends(require("branding.view"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    return _out(_branding(db, ctx, tenant_id), db)


@router.put("", response_model=BrandingOut)
def update_branding(
    form: BrandingUpdate,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    b = _branding(db, ctx, tenant_id)
    domain = (form.custom_domain or "").strip().lower().rstrip(".") or None
    if domain is not None:
        if not _DOMAIN_RE.match(domain):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                ["Enter a domain name such as portal.example.com, without https://."],
            )
        taken = db.scalar(
            select(func.count()).where(
                Branding.custom_domain == domain, Branding.tenant_id != b.tenant_id
            )
        )
        if taken:
            raise HTTPException(
                status.HTTP_409_CONFLICT, ["That domain is already used by another account."]
            )
    before = _snapshot(b)
    b.platform_name = form.platform_name.strip()
    b.primary_color = form.primary_color.upper()
    b.accent_color = form.accent_color.upper()
    b.login_title = (form.login_title or "").strip() or None
    b.login_subtitle = (form.login_subtitle or "").strip() or None
    b.support_email = str(form.support_email) if form.support_email else None
    b.custom_domain = domain
    if "default_language" in form.model_fields_set:
        code = (form.default_language or "").strip() or None
        if code is not None and not i18n.supported(code):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Unknown language."])
        b.default_language = code
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b, db)


@router.put("/appearance", response_model=BrandingOut)
def update_appearance(
    form: AppearanceUpdate,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    """Theme, sign-in page layout and fonts (Settings > Appearance)."""
    b = _branding(db, ctx, tenant_id)
    before = _snapshot(b)
    b.theme = form.theme
    b.login_layout = form.login_layout
    b.font_body = form.font_body
    b.font_heading = form.font_heading
    custom = form.login_custom
    b.login_custom = None if custom is None or custom.is_default() else custom.model_dump()
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b, db)


@router.post("/{kind}", response_model=BrandingOut)
def upload_image(
    kind: str,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    if kind not in IMAGE_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    # A full-page photo needs more room than a logo.
    limit = settings.max_upload_bytes * (4 if kind == "login-background" else 1)
    data = file.file.read(limit + 1)
    try:
        name = save_image(settings, data, allow_ico=(kind == "favicon"), max_bytes=limit)
    except MediaError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    b = _branding(db, ctx, tenant_id)
    before = _snapshot(b)
    setattr(b, IMAGE_KINDS[kind], name)
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b, db)


@router.delete("/{kind}", response_model=BrandingOut)
def remove_image(
    kind: str,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    if kind not in IMAGE_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    b = _branding(db, ctx, tenant_id)
    before = _snapshot(b)
    setattr(b, IMAGE_KINDS[kind], None)
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b, db)


def _audit(
    db: DbDep, meta: MetaDep, ctx: SessionContext, b: Branding, before: dict[str, Any]
) -> None:
    old, new = audit.diff(before, _snapshot(b))
    if not new:
        return
    audit.record(
        db,
        action="branding.updated",
        meta=meta,
        tenant_id=b.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="branding",
        entity_id=str(b.tenant_id),
        before=old,
        after=new,
    )
