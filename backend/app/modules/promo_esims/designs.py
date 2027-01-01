"""Voucher designs: how the QR vouchers of promo eSIMs look on paper.

A design holds the finished (trimmed) size, the bleed around it, a background and the elements on
top, every one at its place in millimetres from the top left corner of the trimmed voucher. The
app draws the preview and the PDF from it (frontend/src/modules/promo-esims/studio). Designs
belong to one partner; viewing needs promo.view, changing them promo.manage.
"""

from __future__ import annotations

import io
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import Branding, PromoEsimBatch, PromoVoucherDesign
from app.services import audit
from app.services.audit import RequestMeta
from app.services.media import MediaError, media_path, media_url, save_image

router = APIRouter(prefix="/promo-esims", tags=["promo eSIMs"])

ViewCtx = Annotated[SessionContext, Depends(require("promo.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("promo.manage"))]
MAX_DESIGNS = 100
MAX_PICTURE = 20 * 1024 * 1024  # artwork for print is large
MAX_PIXELS = 60_000_000  # A3 with bleed at 400 dpi is about 32 million

Colour = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]
Picture = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{16,64}\.(png|jpg|webp)$")]
Place = Annotated[float, Field(ge=-1000, le=1000, allow_inf_nan=False)]
Length = Annotated[float, Field(ge=0.1, le=1000, allow_inf_nan=False)]


# ---------------------------------------------------------------- the layout


class _Part(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Element(_Part):
    id: str = Field(min_length=1, max_length=24, pattern=r"^[A-Za-z0-9_-]+$")
    x: Place
    y: Place
    w: Length
    h: Length
    rotate: float = Field(default=0, ge=-360, le=360)  # degrees, clockwise, around the middle
    opacity: float = Field(default=1, ge=0, le=1)
    hidden: bool = False
    locked: bool = False


class VoucherText(_Element):
    type: Literal["text"]
    # Words, with {plan}, {data}, {days}, {until}, {brand}, {partner}, {no}, {iccid}... filled in.
    text: str = Field(max_length=2000)
    font: str = Field(max_length=40, pattern=r"^[a-z0-9-]+$")
    weight: Literal[400, 500, 600, 700] = 400
    size: float = Field(ge=2, le=400)  # points
    color: Colour = "#0F172A"
    align: Literal["left", "center", "right"] = "left"
    valign: Literal["top", "middle", "bottom"] = "top"
    line: float = Field(default=1.25, ge=0.7, le=3)
    spacing: float = Field(default=0, ge=-0.2, le=1)  # em
    upper: bool = False
    fit: bool = True  # smaller letters when the words don't fit the box


class VoucherPicture(_Element):
    type: Literal["image"]
    source: Literal["logo", "logo-dark", "icon", "file"]
    file: Picture | None = None
    fit: Literal["contain", "cover"] = "contain"
    tint: Colour | None = None  # one colour for the whole picture (a white logo on a dark card)
    align: Literal["left", "center", "right"] = "center"
    radius: float = Field(default=0, ge=0, le=500)


class VoucherQr(_Element):
    type: Literal["qr"]
    color: Colour = "#000000"
    eyes: Colour | None = None  # the three corners, when another colour
    back: Colour | None = "#FFFFFF"  # None: see-through
    shape: Literal["square", "rounded", "dots"] = "square"
    icon: bool = False  # the partner's icon in the middle
    quiet: int = Field(default=3, ge=0, le=8)  # empty modules around the code
    radius: float = Field(default=0, ge=0, le=100)


class VoucherShape(_Element):
    type: Literal["shape"]
    kind: Literal["rect", "ellipse", "line"]
    fill: Colour | None = None
    fill2: Colour | None = None  # fades from fill to this one
    angle: float = Field(default=0, ge=0, le=360)
    stroke: Colour | None = None
    stroke_w: float = Field(default=0, ge=0, le=20)
    dash: float = Field(default=0, ge=0, le=50)
    radius: float = Field(default=0, ge=0, le=500)


VoucherElement = Annotated[
    VoucherText | VoucherPicture | VoucherQr | VoucherShape, Field(discriminator="type")
]


class VoucherBackground(_Part):
    color: Colour = "#FFFFFF"
    color2: Colour | None = None
    angle: float = Field(default=0, ge=0, le=360)
    file: Picture | None = None
    # bleed: the picture runs to the edge of the bleed; trim: it ends at the cut line.
    area: Literal["bleed", "trim"] = "bleed"
    fit: Literal["cover", "contain", "stretch"] = "cover"


class VoucherPrint(_Part):
    mode: Literal["single", "sheet"] = "sheet"
    paper: Literal["A4", "A3", "SRA3", "Letter", "Tabloid", "custom"] = "A4"
    paper_w: float = Field(default=210, ge=50, le=1500)
    paper_h: float = Field(default=297, ge=50, le=1500)
    turn: Literal["auto", "portrait", "landscape"] = "auto"
    margin: float = Field(default=8, ge=0, le=100)
    gap: float = Field(default=0, ge=0, le=100)
    marks: bool = True  # crop marks


class VoucherLayout(_Part):
    width: float = Field(ge=15, le=450, allow_inf_nan=False)
    height: float = Field(ge=15, le=450, allow_inf_nan=False)
    bleed: float = Field(default=3, ge=0, le=20)
    safe: float = Field(default=3, ge=0, le=30)
    corner: float = Field(default=0, ge=0, le=50)  # a rounded cut, shown in the preview
    template: str | None = Field(default=None, max_length=30)
    background: VoucherBackground = VoucherBackground()
    elements: list[VoucherElement] = Field(max_length=80)
    print: VoucherPrint = VoucherPrint()

    @field_validator("elements")
    @classmethod
    def _ids(cls, v: list[Any]) -> list[Any]:
        if len({e.id for e in v}) != len(v):
            raise ValueError("Two elements have the same id.")
        return v


# ---------------------------------------------------------------- shapes


class VoucherBranding(BaseModel):
    """The partner's own look, which the ready-made designs start from."""

    name: str
    logo_url: str | None
    logo_dark_url: str | None
    icon_url: str | None
    primary: str
    accent: str


class VoucherDesignOut(BaseModel):
    id: str
    name: str
    layout: VoucherLayout
    updated_at: datetime
    updated_by: str | None


class VoucherDesigns(BaseModel):
    branding: VoucherBranding
    sample_url: str  # a link as long as a real one, for the preview
    items: list[VoucherDesignOut]


class VoucherDesignIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    layout: VoucherLayout

    @field_validator("name", mode="before")
    @classmethod
    def _trim(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v


class VoucherPictureOut(BaseModel):
    file: str
    url: str
    width: int
    height: int


# ---------------------------------------------------------------- helpers


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _out(d: PromoVoucherDesign) -> VoucherDesignOut:
    return VoucherDesignOut(
        id=d.id, name=d.name, layout=VoucherLayout.model_validate(d.layout),
        updated_at=d.updated_at, updated_by=d.updated_by,
    )  # fmt: skip


def _design(db: Session, tenant_id: uuid.UUID, design_id: str) -> PromoVoucherDesign:
    d = db.get(PromoVoucherDesign, design_id)
    if d is None or d.tenant_id != tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return d


def _check(settings: SettingsDep, layout: VoucherLayout) -> None:
    files = {layout.background.file}
    for e in layout.elements:
        if isinstance(e, VoucherPicture) and e.source == "file":
            if e.file is None:
                raise _bad("Upload a picture, or remove the empty one.")
            files.add(e.file)
    if any(f and media_path(settings, f) is None for f in files):
        raise _bad("A picture of this design is missing. Upload it again.")


def _name_free(db: Session, tenant_id: uuid.UUID, name: str, but: str | None = None) -> None:
    same = select(PromoVoucherDesign.id).where(
        PromoVoucherDesign.tenant_id == tenant_id, PromoVoucherDesign.name == name)  # fmt: skip
    if any(i != but for i in db.scalars(same)):
        raise _bad("There is a design with this name already.")


def _log(db: Session, ctx: SessionContext, meta: RequestMeta, d: PromoVoucherDesign,
         action: str) -> None:  # fmt: skip
    audit.record(
        db, action=f"promo_esims.design_{action}", meta=meta, tenant_id=d.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email,
        entity_type="promo_voucher_design", entity_id=d.id, after={"name": d.name},
    )  # fmt: skip


# ---------------------------------------------------------------- the designs


@router.get("/{tenant_id}/designs", response_model=VoucherDesigns)
def designs(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx, settings: SettingsDep
            ) -> VoucherDesigns:  # fmt: skip
    """The partner's voucher designs, the last changed first, and its branding."""
    t = tenant_in_scope(db, ctx, tenant_id)
    b = db.get(Branding, t.id)
    rows = db.scalars(select(PromoVoucherDesign).where(PromoVoucherDesign.tenant_id == t.id)
                      .order_by(PromoVoucherDesign.updated_at.desc()))  # fmt: skip
    base = (settings.public_base_url or "https://example.com").rstrip("/")
    return VoucherDesigns(
        branding=VoucherBranding(
            name=(b.platform_name if b else None) or t.name,
            logo_url=media_url(b.logo_file if b and b.logo_file else t.logo_file),
            logo_dark_url=media_url(b.logo_dark_file) if b else None,
            icon_url=media_url(b.favicon_file) if b else None,
            primary=b.primary_color if b else "#2563EB",
            accent=b.accent_color if b else "#0F172A",
        ),
        sample_url=f"{base}/store-api/v1/claim/SAMPLE-this-is-not-a-real-eSIM",
        items=[_out(d) for d in rows],
    )  # fmt: skip


@router.post("/{tenant_id}/designs", response_model=VoucherDesignOut, status_code=201)
def create_design(tenant_id: uuid.UUID, form: VoucherDesignIn, db: DbDep, ctx: ManageCtx,
                  meta: MetaDep, settings: SettingsDep) -> VoucherDesignOut:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    count = select(func.count()).where(PromoVoucherDesign.tenant_id == t.id)
    if (db.scalar(count) or 0) >= MAX_DESIGNS:
        raise _bad(f"A partner keeps at most {MAX_DESIGNS} designs: remove some first.")
    _name_free(db, t.id, form.name)
    _check(settings, form.layout)
    d = PromoVoucherDesign(tenant_id=t.id, name=form.name, updated_by=ctx.user.email,
                           layout=form.layout.model_dump(mode="json"))  # fmt: skip
    db.add(d)
    db.flush()
    _log(db, ctx, meta, d, "create")
    db.commit()
    return _out(d)


@router.put("/{tenant_id}/designs/{design_id}", response_model=VoucherDesignOut)
def save_design(tenant_id: uuid.UUID, design_id: str, form: VoucherDesignIn, db: DbDep,
                ctx: ManageCtx, meta: MetaDep, settings: SettingsDep
                ) -> VoucherDesignOut:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    d = _design(db, t.id, design_id)
    _name_free(db, t.id, form.name, but=d.id)
    _check(settings, form.layout)
    d.name, d.layout = form.name, form.layout.model_dump(mode="json")
    d.updated_by = ctx.user.email
    _log(db, ctx, meta, d, "update")
    db.commit()
    return _out(d)


@router.delete("/{tenant_id}/designs/{design_id}", status_code=204)
def remove_design(tenant_id: uuid.UUID, design_id: str, db: DbDep, ctx: ManageCtx,
                  meta: MetaDep) -> None:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    d = _design(db, t.id, design_id)
    _log(db, ctx, meta, d, "remove")
    db.execute(update(PromoEsimBatch).where(PromoEsimBatch.design_id == d.id)
               .values(design_id=None))  # fmt: skip
    db.delete(d)
    db.commit()


@router.post("/{tenant_id}/designs/pictures", response_model=VoucherPictureOut, status_code=201)
def upload_picture(tenant_id: uuid.UUID, file: UploadFile, db: DbDep, ctx: ManageCtx,
                   settings: SettingsDep) -> VoucherPictureOut:  # fmt: skip
    """Artwork for a design: a background or a picture, kept at its full quality."""
    tenant_in_scope(db, ctx, tenant_id)
    data = file.file.read(MAX_PICTURE + 1)
    try:
        # Reads only the header here: the size is checked before anything is unpacked.
        with Image.open(io.BytesIO(data)) as im:
            width, height = im.size
    except Exception:
        raise _bad("Upload a PNG, JPG or WebP picture of up to 20 MB.") from None
    if width * height > MAX_PIXELS:
        raise _bad("This picture has too many pixels. 300 dpi at the printed size is enough.")
    try:
        name = save_image(settings, data, allow_ico=False, max_bytes=MAX_PICTURE)
    except MediaError as exc:
        raise _bad(str(exc)) from None
    return VoucherPictureOut(file=name, url=media_url(name) or "", width=width, height=height)
