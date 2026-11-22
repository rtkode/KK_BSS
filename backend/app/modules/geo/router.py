"""Country master and regions (Master data > Countries, Master data > Regions).

Shared by the whole platform: every signed-in user with masters.view can read them; changes need
masters.manage and a platform user (the Super Admin's own account), because partners all see the
same list.
"""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from app.core import i18n
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.models import GeoCountry, GeoRegion, Tenant, TenantType
from app.services import audit, geo_legacy

router = APIRouter(prefix="/geo", tags=["geo"])

ViewCtx = Annotated[SessionContext, Depends(require("masters.view"))]


def _manager(
    request: Request, ctx: Annotated[SessionContext, Depends(require("masters.manage"))], db: DbDep
) -> SessionContext:
    tenant = db.get(Tenant, ctx.user.tenant_id)
    if tenant is None or tenant.type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


ManageCtx = Annotated[SessionContext, Depends(_manager)]

CALLING = re.compile(r"^\+\d{1,4}( ?\d{1,4})?$")
CURRENCY = re.compile(r"^[A-Z]{3}$")
MCC = re.compile(r"^\d{3}$")
ICON = re.compile(r"^[a-z0-9\-]{1,40}$")
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
REGION_CODE = re.compile(r"^[A-Z0-9_]{1,40}$")
KINDS = ("global", "continent", "custom")


# ---------------------------------------------------------------- shapes


class Currency(BaseModel):
    code: str
    name: str | None = None
    symbol: str | None = None


class Language(BaseModel):
    code: str
    name: str | None = None


class Timezone(BaseModel):
    name: str
    utc_offset: str  # "+05:30", right now (follows daylight saving)
    dst: bool


class RegionRef(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    translations: dict[str, str]
    color: str | None


class CountryOut(BaseModel):
    iso2: str
    iso3: str
    numeric_code: str | None
    name: str
    continent: str
    subregion: str | None
    calling_codes: list[str]
    currencies: list[Currency]
    timezones: list[str]
    is_active: bool
    is_popular: bool
    legacy_id: str | None
    region_ids: list[uuid.UUID]
    # Where to put a dot on a world map (small countries are too small to see).
    latitude: float | None
    longitude: float | None


class CountryDetail(CountryOut):
    official_name: str | None
    capital: str | None
    bbox: list[float] | None
    area_km2: float | None
    landlocked: bool
    borders: list[str]
    languages: list[Language]
    tlds: list[str]
    mcc_codes: list[str]
    independent: bool | None
    un_member: bool
    notes: str | None
    timezone_info: list[Timezone]
    regions: list[RegionRef]
    updated_at: datetime


class CountryForm(BaseModel):
    """Everything an admin may change. ISO codes are fixed once created."""

    name: str = Field(min_length=1, max_length=150)
    official_name: str | None = Field(default=None, max_length=200)
    capital: str | None = Field(default=None, max_length=120)
    continent: str = Field(min_length=1, max_length=40)
    subregion: str | None = Field(default=None, max_length=60)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)
    calling_codes: list[str] = Field(default_factory=list, max_length=20)
    currencies: list[Currency] = Field(default_factory=list, max_length=10)
    timezones: list[str] = Field(default_factory=list, max_length=60)
    mcc_codes: list[str] = Field(default_factory=list, max_length=20)
    is_active: bool = True
    is_popular: bool = False
    notes: str | None = Field(default=None, max_length=5000)
    region_ids: list[uuid.UUID] | None = None  # None: leave memberships as they are

    @field_validator("official_name", "capital", "subregion", "notes", mode="before")
    @classmethod
    def _blank(cls, v: Any) -> Any:
        return (v.strip() or None) if isinstance(v, str) else v

    @field_validator("calling_codes")
    @classmethod
    def _calling(cls, v: list[str]) -> list[str]:
        out = []
        for c in v:
            c = c.strip()
            c = c if c.startswith("+") else f"+{c}"
            if not CALLING.match(c):
                raise ValueError("Calling codes look like +44 or +1 268.")
            out.append(c)
        return list(dict.fromkeys(out))

    @field_validator("currencies")
    @classmethod
    def _currencies(cls, v: list[Currency]) -> list[Currency]:
        for c in v:
            c.code = c.code.strip().upper()
            if not CURRENCY.match(c.code):
                raise ValueError("Currency codes are three letters, like EUR.")
        return v

    @field_validator("timezones")
    @classmethod
    def _zones(cls, v: list[str]) -> list[str]:
        zones = available_timezones()
        for z in v:
            if z not in zones:
                raise ValueError("Unknown time zone.")
        return list(dict.fromkeys(v))

    @field_validator("mcc_codes")
    @classmethod
    def _mcc(cls, v: list[str]) -> list[str]:
        v = [m.strip() for m in v]
        if any(not MCC.match(m) for m in v):
            raise ValueError("Mobile country codes (MCC) are three digits.")
        return sorted(set(v))


class NewCountryForm(CountryForm):
    iso2: str = Field(pattern=r"^[A-Za-z]{2}$")
    iso3: str = Field(pattern=r"^[A-Za-z]{3}$")
    numeric_code: str | None = Field(default=None, pattern=r"^\d{3}$")


class RegionOut(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    translations: dict[str, str]
    kind: str
    description: str | None
    icon: str | None
    color: str | None
    is_active: bool
    sort_order: int
    legacy_id: str | None
    countries: list[str]  # ISO2 codes


class RegionForm(BaseModel):
    code: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=120)
    translations: dict[str, str] = Field(default_factory=dict)
    kind: str = "custom"
    description: str | None = Field(default=None, max_length=2000)
    icon: str | None = None
    color: str | None = None
    is_active: bool = True
    sort_order: int | None = Field(default=None, ge=0, le=100000)
    countries: list[str] = Field(default_factory=list, max_length=400)

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        v = re.sub(r"[\s\-]+", "_", v.strip().upper())
        if not REGION_CODE.match(v):
            raise ValueError("Region codes use letters, digits and _.")
        return v

    @field_validator("kind")
    @classmethod
    def _kind(cls, v: str) -> str:
        if v not in KINDS:
            raise ValueError("Unknown region type.")
        return v

    @field_validator("translations")
    @classmethod
    def _tr(cls, v: dict[str, str]) -> dict[str, str]:
        out = {}
        for lang, name in v.items():
            name = (name or "").strip()
            if lang == i18n.DEFAULT_LANGUAGE or not name:
                continue
            if not i18n.supported(lang) or len(name) > 120:
                raise ValueError("Names in other languages: unknown language or too long.")
            out[lang] = name
        return out

    @field_validator("description", "icon", "color", mode="before")
    @classmethod
    def _blank(cls, v: Any) -> Any:
        return (v.strip() or None) if isinstance(v, str) else v

    @field_validator("icon")
    @classmethod
    def _icon(cls, v: str | None) -> str | None:
        if v is not None and not ICON.match(v):
            raise ValueError("Unknown icon.")
        return v

    @field_validator("color")
    @classmethod
    def _color(cls, v: str | None) -> str | None:
        if v is not None and not COLOR.match(v):
            raise ValueError("Colours look like #1D4ED8.")
        return v

    @field_validator("countries")
    @classmethod
    def _countries(cls, v: list[str]) -> list[str]:
        return sorted({c.strip().upper() for c in v})


class LegacyStatus(BaseModel):
    configured: bool
    host: str | None
    database: str | None


class LegacyResult(BaseModel):
    applied: bool
    tables: dict[str, int]
    countries_matched: int
    countries_unmatched: list[str]
    countries_switched_off: list[str]
    calling_codes_filled: int
    mcc_countries: int
    regions_created: list[str]
    regions_updated: list[str]
    region_countries_added: int
    warnings: list[str]


# ---------------------------------------------------------------- helpers


def _offset(zone: str, now: datetime) -> Timezone | None:
    try:
        local = now.astimezone(ZoneInfo(zone))
    except (ZoneInfoNotFoundError, ValueError):
        return None
    off = local.utcoffset()
    minutes = int(off.total_seconds() // 60) if off else 0
    sign = "+" if minutes >= 0 else "-"
    h, m = divmod(abs(minutes), 60)
    return Timezone(name=zone, utc_offset=f"{sign}{h:02d}:{m:02d}", dst=bool(local.dst()))


def _country_out(c: GeoCountry) -> CountryOut:
    return CountryOut(
        iso2=c.iso2, iso3=c.iso3, numeric_code=c.numeric_code, name=c.name,
        continent=c.continent, subregion=c.subregion, calling_codes=c.calling_codes or [],
        currencies=[Currency(**x) for x in c.currencies or []], timezones=c.timezones or [],
        is_active=c.is_active, is_popular=c.is_popular, legacy_id=c.legacy_id,
        region_ids=[r.id for r in c.regions], latitude=c.latitude, longitude=c.longitude,
    )  # fmt: skip


def _region_ref(r: GeoRegion) -> RegionRef:
    return RegionRef(id=r.id, code=r.code, name=r.name, translations=r.translations or {},
                     color=r.color)  # fmt: skip


def _country_detail(c: GeoCountry) -> CountryDetail:
    now = datetime.now(UTC)
    return CountryDetail(
        **_country_out(c).model_dump(),
        official_name=c.official_name, capital=c.capital, bbox=c.bbox, area_km2=c.area_km2,
        landlocked=c.landlocked,
        borders=c.borders or [], languages=[Language(**x) for x in c.languages or []],
        tlds=c.tlds or [], mcc_codes=c.mcc_codes or [], independent=c.independent,
        un_member=c.un_member, notes=c.notes,
        timezone_info=[t for z in c.timezones or [] if (t := _offset(z, now))],
        regions=[_region_ref(r) for r in c.regions], updated_at=c.updated_at,
    )  # fmt: skip


def _snapshot_country(c: GeoCountry) -> dict[str, Any]:
    d = _country_out(c).model_dump(mode="json")
    d |= {"mcc_codes": c.mcc_codes, "notes": c.notes, "capital": c.capital}
    d["region_ids"] = sorted(d["region_ids"])
    return d


def _region_out(r: GeoRegion) -> RegionOut:
    return RegionOut(
        id=r.id, code=r.code, name=r.name, translations=r.translations or {}, kind=r.kind,
        description=r.description, icon=r.icon, color=r.color, is_active=r.is_active,
        sort_order=r.sort_order, legacy_id=r.legacy_id,
        countries=sorted(c.iso2 for c in r.countries),
    )  # fmt: skip


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, entity_type: str,
            entity_id: str | None, before: dict[str, Any] | None,
            after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity_type, entity_id=entity_id,
        before=before, after=after,
    )  # fmt: skip


def _get_country(db: DbDep, iso2: str) -> GeoCountry:
    c = db.get(GeoCountry, iso2.upper())
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


def _get_region(db: DbDep, region_id: uuid.UUID) -> GeoRegion:
    r = db.get(GeoRegion, region_id)
    if r is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return r


def _regions_by_id(db: DbDep, ids: list[uuid.UUID]) -> list[GeoRegion]:
    found = list(db.scalars(select(GeoRegion).where(GeoRegion.id.in_(ids)))) if ids else []
    if len(found) != len(set(ids)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "region_not_found")
    return found


def _countries_by_iso(db: DbDep, codes: list[str]) -> list[GeoCountry]:
    found = list(db.scalars(select(GeoCountry).where(GeoCountry.iso2.in_(codes)))) if codes else []
    if len(found) != len(codes):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "country_not_found")
    return found


def _apply_country(db: DbDep, c: GeoCountry, form: CountryForm) -> None:
    c.name, c.official_name, c.capital = form.name.strip(), form.official_name, form.capital
    c.continent, c.subregion = form.continent.strip(), form.subregion
    c.latitude, c.longitude = form.latitude, form.longitude
    c.calling_codes = form.calling_codes
    c.currencies = [x.model_dump() for x in form.currencies]
    c.timezones, c.mcc_codes = form.timezones, form.mcc_codes
    c.is_active, c.is_popular, c.notes = form.is_active, form.is_popular, form.notes
    if form.region_ids is not None:
        c.regions = _regions_by_id(db, form.region_ids)


# ---------------------------------------------------------------- countries


@router.get("/countries", response_model=list[CountryOut])
def list_countries(db: DbDep, ctx: ViewCtx) -> list[CountryOut]:
    """All countries (about 250), for the table and pickers; filtering happens on screen."""
    return [_country_out(c) for c in db.scalars(select(GeoCountry).order_by(GeoCountry.name))]


@router.get("/timezones", response_model=list[str])
def list_timezones(ctx: ViewCtx) -> list[str]:
    return sorted(z for z in available_timezones() if "/" in z and not z.startswith("Etc/"))


@router.get("/countries/{iso2}", response_model=CountryDetail)
def get_country(iso2: str, db: DbDep, ctx: ViewCtx) -> CountryDetail:
    return _country_detail(_get_country(db, iso2))


@router.put("/countries/{iso2}", response_model=CountryDetail)
def update_country(
    iso2: str, form: CountryForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CountryDetail:
    c = _get_country(db, iso2)
    before = _snapshot_country(c)
    _apply_country(db, c, form)
    db.flush()
    db.refresh(c)
    _record(db, meta, ctx, "geo.country_updated", "country", c.iso2, before,
            _snapshot_country(c))  # fmt: skip
    return _country_detail(c)


@router.post("/countries", response_model=CountryDetail, status_code=status.HTTP_201_CREATED)
def create_country(form: NewCountryForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CountryDetail:
    """A country missing from the reference list (rare: e.g. a newly recognised code)."""
    iso2, iso3 = form.iso2.upper(), form.iso3.upper()
    if db.get(GeoCountry, iso2) or db.scalar(select(GeoCountry).where(GeoCountry.iso3 == iso3)):
        raise HTTPException(status.HTTP_409_CONFLICT, "country_exists")
    c = GeoCountry(iso2=iso2, iso3=iso3, numeric_code=form.numeric_code, borders=[],
                   languages=[], tlds=[], landlocked=False, un_member=False)  # fmt: skip
    db.add(c)
    _apply_country(db, c, form)
    db.flush()
    db.refresh(c)
    _record(db, meta, ctx, "geo.country_created", "country", c.iso2, None, _snapshot_country(c))
    return _country_detail(c)


# ---------------------------------------------------------------- regions


@router.get("/regions", response_model=list[RegionOut])
def list_regions(db: DbDep, ctx: ViewCtx) -> list[RegionOut]:
    rows = db.scalars(select(GeoRegion).order_by(GeoRegion.sort_order, GeoRegion.name))
    return [_region_out(r) for r in rows]


def _apply_region(db: DbDep, r: GeoRegion, form: RegionForm) -> None:
    clash = db.scalar(select(GeoRegion).where(GeoRegion.code == form.code))
    if clash is not None and clash.id != r.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "region_code_taken")
    r.code, r.name, r.translations = form.code, form.name.strip(), form.translations
    r.kind, r.description, r.icon, r.color = form.kind, form.description, form.icon, form.color
    r.is_active = form.is_active
    if form.sort_order is not None:
        r.sort_order = form.sort_order
    r.countries = _countries_by_iso(db, form.countries)


def _region_snapshot(r: GeoRegion) -> dict[str, Any]:
    d = _region_out(r).model_dump(mode="json")
    d.pop("id")
    return d


@router.post("/regions", response_model=RegionOut, status_code=status.HTTP_201_CREATED)
def create_region(form: RegionForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> RegionOut:
    r = GeoRegion(id=uuid.uuid4(), translations={})
    if form.sort_order is None:
        last = db.scalar(select(GeoRegion.sort_order).order_by(GeoRegion.sort_order.desc()))
        r.sort_order = (last or 0) + 10
    _apply_region(db, r, form)
    db.add(r)
    db.flush()
    _record(db, meta, ctx, "geo.region_created", "region", str(r.id), None, _region_snapshot(r))
    return _region_out(r)


@router.put("/regions/{region_id}", response_model=RegionOut)
def update_region(
    region_id: uuid.UUID, form: RegionForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> RegionOut:
    r = _get_region(db, region_id)
    before = _region_snapshot(r)
    _apply_region(db, r, form)
    db.flush()
    _record(db, meta, ctx, "geo.region_updated", "region", str(r.id), before,
            _region_snapshot(r))  # fmt: skip
    return _region_out(r)


@router.delete("/regions/{region_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_region(region_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    # Once packages exist, a region that packages use will be refused here.
    r = _get_region(db, region_id)
    before = _region_snapshot(r)
    db.delete(r)
    _record(db, meta, ctx, "geo.region_deleted", "region", str(region_id), before, None)


# ---------------------------------------------------------------- import from the old system


@router.get("/legacy", response_model=LegacyStatus)
def legacy_status(settings: SettingsDep, ctx: ManageCtx) -> LegacyStatus:
    cfg = geo_legacy.legacy_config(settings)
    return LegacyStatus(configured=cfg is not None, host=cfg.host if cfg else None,
                        database=cfg.database if cfg else None)  # fmt: skip


@router.post("/legacy/import", response_model=LegacyResult)
async def legacy_import(
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
    apply: Annotated[bool, Query()] = False,
) -> LegacyResult:
    """Read the old database and show what would change; with apply=true, make the changes.
    The old database is only read."""
    cfg = geo_legacy.legacy_config(settings)
    if cfg is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "legacy_not_configured")
    try:
        data = await run_in_threadpool(geo_legacy.read_legacy, cfg)
    except geo_legacy.LegacyUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "legacy_unavailable") from exc
    plan = await run_in_threadpool(geo_legacy.plan_import, db, data, apply=apply)
    result = LegacyResult(applied=apply, **plan.__dict__)
    if apply:
        summary = result.model_dump(exclude={"countries_unmatched", "tables"})
        summary["countries_unmatched"] = len(plan.countries_unmatched)
        _record(db, meta, ctx, "geo.legacy_imported", "geo", None, None, summary)
    return result
