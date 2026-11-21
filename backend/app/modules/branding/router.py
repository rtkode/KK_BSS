"""System branding: name, logo, favicon, colours and sign-in page text.

In Milestone 1 only the platform tenant's branding is editable. The table is already
per tenant, so partners get their own branding (inherited from their parent) in Milestone 2.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from pydantic import BaseModel, EmailStr, Field

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.models import Branding
from app.services import audit
from app.services.media import MediaError, save_image
from app.services.tenancy import platform_tenant

router = APIRouter(prefix="/branding", tags=["branding"])

HEX = r"^#[0-9A-Fa-f]{6}$"


class BrandingOut(BaseModel):
    platform_name: str
    logo_url: str | None
    favicon_url: str | None
    primary_color: str
    accent_color: str
    login_title: str | None
    login_subtitle: str | None
    support_email: str | None


class BrandingUpdate(BaseModel):
    platform_name: str = Field(min_length=1, max_length=100)
    primary_color: str = Field(pattern=HEX)
    accent_color: str = Field(pattern=HEX)
    login_title: str | None = Field(default=None, max_length=150)
    login_subtitle: str | None = Field(default=None, max_length=255)
    support_email: EmailStr | None = None


def _media_url(name: str | None) -> str | None:
    return f"/api/v1/media/{name}" if name else None


def _out(b: Branding) -> BrandingOut:
    return BrandingOut(
        platform_name=b.platform_name,
        logo_url=_media_url(b.logo_file),
        favicon_url=_media_url(b.favicon_file),
        primary_color=b.primary_color,
        accent_color=b.accent_color,
        login_title=b.login_title,
        login_subtitle=b.login_subtitle,
        support_email=b.support_email,
    )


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
    }


def _platform_branding(db: DbDep) -> Branding:
    platform = platform_tenant(db)
    branding = db.get(Branding, platform.id) if platform else None
    if branding is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "setup_required")
    return branding


@router.get("/public", response_model=BrandingOut)
def public_branding(db: DbDep) -> BrandingOut:
    """Unauthenticated: what the sign-in page needs. Later resolves by domain per tenant."""
    return _out(_platform_branding(db))


@router.get("", response_model=BrandingOut)
def get_branding(
    db: DbDep, ctx: Annotated[SessionContext, Depends(require("branding.view"))]
) -> BrandingOut:
    return _out(_platform_branding(db))


@router.put("", response_model=BrandingOut)
def update_branding(
    form: BrandingUpdate,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
) -> BrandingOut:
    b = _platform_branding(db)
    before = _snapshot(b)
    b.platform_name = form.platform_name.strip()
    b.primary_color = form.primary_color.upper()
    b.accent_color = form.accent_color.upper()
    b.login_title = (form.login_title or "").strip() or None
    b.login_subtitle = (form.login_subtitle or "").strip() or None
    b.support_email = str(form.support_email) if form.support_email else None
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b)


@router.post("/{kind}", response_model=BrandingOut)
def upload_image(
    kind: str,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
) -> BrandingOut:
    if kind not in ("logo", "favicon"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        name = save_image(settings, data, allow_ico=(kind == "favicon"))
    except MediaError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    b = _platform_branding(db)
    before = _snapshot(b)
    if kind == "logo":
        b.logo_file = name
    else:
        b.favicon_file = name
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b)


@router.delete("/{kind}", response_model=BrandingOut)
def remove_image(
    kind: str,
    db: DbDep,
    meta: MetaDep,
    ctx: Annotated[SessionContext, Depends(require("branding.manage"))],
) -> BrandingOut:
    if kind not in ("logo", "favicon"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    b = _platform_branding(db)
    before = _snapshot(b)
    if kind == "logo":
        b.logo_file = None
    else:
        b.favicon_file = None
    b.updated_by = ctx.user.id
    _audit(db, meta, ctx, b, before)
    return _out(b)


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
