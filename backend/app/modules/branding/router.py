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
from app.core.config import Settings
from app.core.deps import (
    CurrentDep,
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import Branding, Tenant, TenantType
from app.models.partner import TenantProfile
from app.services import audit, branding_images, login_portal, social_links
from app.services.media import MediaError, save_image
from app.services.tenancy import platform_tenant

router = APIRouter(prefix="/branding", tags=["branding"])

HEX = r"^#[0-9A-Fa-f]{6}$"
_DOMAIN_RE = re.compile(r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
TenantQuery = Annotated[uuid.UUID | None, Query()]
# Uploadable images and the column each is kept in.
IMAGE_KINDS = {
    "logo": "logo_file",
    "logo-dark": "logo_dark_file",  # the logo for dark themes
    "favicon": "favicon_file",
    "login-background": "login_bg_file",
}

Theme = Literal["standard", "minimal", "classic", "elegant", "classy", "modern", "tele", "telko"]
LoginLayout = Literal[
    "split",
    "split_reverse",
    "centered",
    "glass",
    "paper",
    "studio",
    "aurora",
    "horizon",
    "tele",
    "telko",
]
# Web fonts the app ships with (frontend/src/app/fonts.ts keeps the same list).
Font = Literal[
    "inter",
    "inter-display",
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
    "funnel-sans",
    "tele-display",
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
    # Set when the arrangement was picked for Tele login or telko.lab login. Those pages bring their
    # own, so choices made earlier for another style don't carry over to them (the wording does).
    made_for: Literal["tele", "telko"] | None = None

    @field_validator("heading", "message", "button", mode="before")
    @classmethod
    def _blank_is_none(cls, v: object) -> object:
        if isinstance(v, str):
            return v.strip() or None
        return v

    def is_default(self) -> bool:
        return all(
            v in ("style", None, False) for v in self.model_dump(exclude={"made_for"}).values()
        )


class BrandingOut(BaseModel):
    platform_name: str
    logo_url: str | None
    logo_dark_url: str | None = None  # for dark themes (None: logo_url everywhere)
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
    # Sign-in page. own_login_page: this partner/reseller has its own page (always False for
    # the platform). login_url: the page this account's people sign in on (theirs or the one
    # of the account above). login_addresses: every address that opens this account's own
    # page. portal: on the public endpoint, the partner whose page the browser is on.
    own_login_page: bool = False
    login_url: str | None = None
    login_addresses: list[str] = []
    portal: str | None = None
    # On the public endpoint: the screen the page's account lands its people on (full menu or
    # the simple view), so its sign-in page can match. Always "full" for the platform's page.
    home_view: Literal["full", "simple"] = "full"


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
    # Left out: unchanged. Partners and resellers only.
    own_login_page: bool | None = None


def _media_url(name: str | None) -> str | None:
    return f"/api/v1/media/{name}" if name else None


def _out(
    b: Branding,
    db: DbDep,
    *,
    request: Request | None = None,
    public_portal: login_portal.Portal | None = None,
) -> BrandingOut:
    extra: dict[str, Any] = {}
    tenant = db.get(Tenant, b.tenant_id)
    is_partner = tenant is not None and tenant.type is not TenantType.PLATFORM
    if request is not None:
        settings: Settings = request.app.state.settings
        fallback = str(request.base_url)
        page = login_portal.portal_for_tenant(db, b.tenant_id)
        extra["login_url"] = login_portal.login_url(settings, page, fallback)
        if is_partner and b.own_login_page and tenant is not None:
            extra["login_addresses"] = login_portal.addresses(
                settings, login_portal.Portal(tenant, b), fallback
            )
    if public_portal is not None:
        extra["portal"] = public_portal.tenant.slug
        profile = db.get(TenantProfile, public_portal.tenant.id)
        if profile is not None and profile.home_view == "simple":
            extra["home_view"] = "simple"
    return BrandingOut(
        own_login_page=is_partner and b.own_login_page,
        **extra,
        platform_name=b.platform_name,
        logo_url=_media_url(b.logo_file),
        logo_dark_url=_media_url(b.logo_dark_file),
        favicon_url=_media_url(b.favicon_file),
        primary_color=b.primary_color,
        accent_color=b.accent_color,
        login_title=b.login_title,
        login_subtitle=b.login_subtitle,
        support_email=b.support_email,
        custom_domain=b.custom_domain,
        theme=cast(Theme, b.theme) if b.theme in get_args(Theme) else "telko",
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
        "logo_dark_file": b.logo_dark_file,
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
        "own_login_page": b.own_login_page,
        "social_links": b.social_links,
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


@router.get("/public", response_model=BrandingOut)
def public_branding(
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    portal: Annotated[str | None, Query(max_length=100)] = None,
) -> BrandingOut:
    """Unauthenticated: what the sign-in page needs. The page is chosen by the address in the
    browser: an account's custom domain, a partner sub-domain, or /p/<portal> (sent as
    ?portal=). An unknown partner address is a 404, never the platform's page."""
    try:
        page = login_portal.resolve(db, settings, request.headers.get("host"), portal)
    except login_portal.PortalNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "portal_not_found") from None
    if page is None:
        return _out(_platform_branding(db), db)
    return _out(page.branding, db, public_portal=page)


class SocialLinks(BaseModel):
    """The account's own pages on social networks (None: not opened yet)."""

    facebook: str | None = Field(default=None, max_length=300)
    instagram: str | None = Field(default=None, max_length=300)
    linkedin: str | None = Field(default=None, max_length=300)
    youtube: str | None = Field(default=None, max_length=300)


@router.get("/public/social", response_model=SocialLinks)
def public_social_links(db: DbDep) -> SocialLinks:
    """Unauthenticated: the platform's own pages, for the telko.lab website."""
    return SocialLinks(**social_links.of(db, _platform_branding(db).tenant_id))


@router.get("/social", response_model=SocialLinks)
def get_social_links(
    db: DbDep, ctx: Annotated[SessionContext, Depends(require("branding.view"))]
) -> SocialLinks:
    return SocialLinks(**social_links.of(db, _branding(db, ctx, None).tenant_id))


@router.put("/social", response_model=SocialLinks)
def update_social_links(
    form: SocialLinks,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
) -> SocialLinks:
    """Settings > Social accounts. Takes a page's address or only its account name."""
    b = _branding(db, ctx, None)
    before = _snapshot(b)
    links, problems = {}, []
    for network, value in form.model_dump().items():
        try:
            if url := social_links.clean(network, value or ""):
                links[network] = url
        except social_links.SocialLinkError as e:
            problems.append(str(e))
    if problems:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problems)
    b.social_links = links or None
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return SocialLinks(**links)


@router.get("/current", response_model=BrandingOut)
def current_branding(request: Request, db: DbDep, ctx: CurrentDep) -> BrandingOut:
    """The signed-in user's own account branding (any signed-in user)."""
    return _out(_branding(db, ctx, None), db, request=request)


@router.get("", response_model=BrandingOut)
def get_branding(
    request: Request,
    db: DbDep,
    ctx: Annotated[SessionContext, Depends(require("branding.view"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    return _out(_branding(db, ctx, tenant_id), db, request=request)


@router.put("", response_model=BrandingOut)
def update_branding(
    form: BrandingUpdate,
    request: Request,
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
    if form.own_login_page is not None:
        tenant = db.get(Tenant, b.tenant_id)
        if tenant is not None and tenant.type is not TenantType.PLATFORM:
            b.own_login_page = form.own_login_page
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b, db, request=request)


@router.put("/appearance", response_model=BrandingOut)
def update_appearance(
    form: AppearanceUpdate,
    request: Request,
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
    return _out(b, db, request=request)


@router.post("/{kind}", response_model=BrandingOut)
def upload_image(
    kind: str,
    request: Request,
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
    # A full-page photo or an animated GIF logo needs more room than a still logo.
    limit = settings.max_upload_bytes * (1 if kind == "favicon" else 4)
    data = file.file.read(limit + 1)
    try:
        name = save_image(
            settings,
            data,
            allow_ico=(kind == "favicon"),
            max_bytes=limit,
            allow_gif=kind != "favicon",
            allow_svg=kind != "favicon",
        )
    except MediaError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    b = _branding(db, ctx, tenant_id)
    before = _snapshot(b)
    field = IMAGE_KINDS[kind]
    old = getattr(b, field)
    setattr(b, field, name)
    b.updated_by = ctx.user.id
    # Accounts below still showing the old image as a copy follow.
    branding_images.hand_down(db, b.tenant_id, field, old, name)
    _audit(db, meta, ctx, b, before)
    return _out(b, db, request=request)


@router.delete("/{kind}", response_model=BrandingOut)
def remove_image(
    kind: str,
    request: Request,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
    tenant_id: TenantQuery = None,
) -> BrandingOut:
    if kind not in IMAGE_KINDS:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    b = _branding(db, ctx, tenant_id)
    before = _snapshot(b)
    field = IMAGE_KINDS[kind]
    old = getattr(b, field)
    setattr(b, field, None)
    b.updated_by = ctx.user.id
    branding_images.hand_down(db, b.tenant_id, field, old, None)
    _audit(db, meta, ctx, b, before)
    return _out(b, db, request=request)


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
