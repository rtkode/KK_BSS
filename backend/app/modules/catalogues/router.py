"""Partners > Catalogues: the packages an account sells, priced on what it pays.

A catalogue belongs to a partner, sub-partner or reseller and is costed from that account's
active rate card (see app/models/catalogue.py and app/services/catalogues.py). The account
itself and every account above it can see and change its catalogues. The platform (super admin)
has catalogues of its own too, costed from its suppliers' live rate cards (svc.platform_card).

The base rates shown are the account's own prices (what it pays the account above), never the
costs behind them. Costs are never taken from the browser: every save works them out again.

Viewing needs catalogue.view; creating, changing, activating and deleting need catalogue.manage.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import (
    CatalogueBundle,
    CustomerService,
    GeoCountry,
    GeoRegion,
    PartnerCatalogue,
    PartnerRateCard,
    Promotion,
    Storefront,
    Supplier,
    Tenant,
    TenantStatus,
    TenantType,
)
from app.models.catalogue import BUNDLE_SERVICES
from app.services import (
    audit,
    partners,
    promo_esims,
    resellers,
    supplier_offline,
    supplier_reseller,
)
from app.services import catalogues as svc
from app.services import partner_rates as pr
from app.services import roamability_catalogue as roam
from app.services import storefronts as shops
from app.services import suppliers as supplier_svc
from app.services import tokens as token_svc
from app.services.media import media_url

router = APIRouter(prefix="/catalogues", tags=["catalogues"])

ViewCtx = Annotated[SessionContext, Depends(require("catalogue.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("catalogue.manage"))]
URL = re.compile(r"^https?://[^\s]+$", re.I)
ISO2 = re.compile(r"^[A-Z]{2}$")
GROUP_ID = re.compile(r"^c[0-9a-z]{6,20}$")
MAX_AMOUNT = Decimal("1000000")
Kind = Literal["global", "regional", "single", "custom"]
Service = Literal["data", "full"]


# ---------------------------------------------------------------- shapes


class BundleRule(BaseModel):
    kind: Literal["pct", "amount"]
    value: float
    round: int | None = Field(default=None, ge=0, le=6)
    charm: bool = False


class UnitRates(BaseModel):
    data_per_mb: float | None = None
    sms: float | None = None
    voice_mo: float | None = None
    voice_mt: float | None = None


class AverageOut(BaseModel):
    value: float | None
    priced: int
    lowest: float | None
    highest: float | None
    missing: list[str]


class Averages(BaseModel):
    data_per_mb: AverageOut
    sms: AverageOut
    voice_mo: AverageOut
    voice_mt: AverageOut


class AccountRow(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    status: TenantStatus
    parent_name: str | None
    own: bool
    rate_card: str | None  # "v3 · Spring" when there's an active card
    catalogues: int
    parent_type: str | None = None
    on_sale: int = 0  # catalogues on sale
    drafts: int = 0
    bundles: int = 0  # bundles on sale, in catalogues on sale
    countries: int = 0  # countries covered by catalogues on sale
    below_cost: int = 0  # bundles on sale priced under their cost
    logo_url: str | None = None
    killed: int = 0  # killed catalogues (not counted in `catalogues`)


class RateCardRef(BaseModel):
    id: str
    version: int
    name: str | None
    currency: str
    activated_at: datetime | None
    # The platform's rates: its suppliers' live rate cards, not a versioned card.
    platform: bool = False


class CatalogueSupplier(BaseModel):
    id: str  # "" for rate card lines not tied to a supplier
    name: str
    countries: int
    # The bundles it can carry: "data" (data only), "full" (full service), or both. A supplier
    # whose rates on the card have no voice and no SMS rate is data only, whatever its profile.
    plan_types: list[str] = ["data", "full"]
    # What a full service bundle on it may include: voice minutes / SMS (a rate for them).
    voice: bool = True
    sms: bool = True
    # A catalogue can be built on it: tied to a supplier, and given to the account (partners).
    can_use: bool = True
    # travel, local, iot: with more than one, a catalogue on it says which it sells.
    supply_types: list[str] = ["travel"]


class AreaPriceOut(BaseModel):
    """A bundle in one area of the catalogue (a country, or a region)."""

    key: str
    cost: float | None  # at the last save
    cost_now: float | None
    price: float | None
    fixed: bool  # a price typed for this area
    margin: float | None
    off: bool = False  # switched off in this area only
    gone: bool = False  # deleted from this area (All plans)


class AreaOut(BaseModel):
    key: str  # the country (single), the region id, a custom group id, or "" (all of it)
    name: str | None
    countries: list[str]
    region_id: str | None = None  # the region it was made from (regional, global)


class BundleOut(BaseModel):
    id: str
    name: str | None
    service: Service
    data_amount: float
    data_unit: Literal["MB", "GB"]
    # Unlimited data: data_amount/data_unit are then the usage it is priced on, not a cap.
    data_unlimited: bool = False
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int
    cost: float | None  # at the last save
    cost_now: float | None  # from the active rate card today
    cost_highest: float | None  # if every MB / minute / SMS were used in the dearest country
    price: float | None
    price_rule: BundleRule | None
    margin: float | None  # % on today's cost
    is_active: bool
    sort_order: int
    areas: list[AreaPriceOut] = []  # per country or region; empty for a one-area catalogue
    supplier_addon_id: str | None = None  # the supplier's master id of this addon/bundle


class CatalogueSummary(BaseModel):
    id: str
    tenant_id: uuid.UUID
    name: str
    description: str | None
    image_url: str | None
    icon: str | None
    is_popular: bool
    is_favorite: bool
    status: str
    kind: Kind
    region_id: uuid.UUID | None
    supplier_id: str | None
    supplier_name: str | None
    # travel, local or iot: plans sold from it get eSIMs of this type.
    supply_type: str = "travel"
    countries: list[str]
    areas: list[AreaOut]
    sort_order: int
    bundles: int
    active_bundles: int
    price_from: float | None
    below_cost: int
    cost_changes: int
    # Plans on sale: each bundle in each country or region it is on in (a one-area catalogue:
    # its bundles), and the countries or regions with at least one plan on sale.
    plans_on_sale: int = 0
    areas_on_sale: int = 0
    # Bundles with voice minutes or SMS the supplier has no rate for (say a data-only supplier):
    # they can't go on sale and the catalogue can't be saved until they are changed.
    extras_blocked: int = 0
    currency: str | None
    created_by: str | None
    updated_by: str | None
    created_at: datetime
    updated_at: datetime


class TokenRateOut(BaseModel):
    """The account's subscriber token, when it is on: prices are also shown in tokens (the
    price divided by `value`, rounded up to `decimals`)."""

    name: str
    symbol: str
    value: float
    currency: str
    decimals: int
    icon: str = "coin"
    icon_url: str | None = None


class SupplierCallOut(BaseModel):
    step: int
    kind: str
    method: str
    url: str
    headers: dict[str, str]
    body: dict[str, Any]
    country: str
    country_name: str
    label: str
    bundle_id: str | None
    existing_id: str | None
    depends_on: int | None
    problems: list[str]
    # After the calls ran (on save): made | exists | failed | skipped; preview: planned.
    status: str = "planned"
    http_status: int | None = None
    response: Any = None
    saved_id: str | None = None
    error: str | None = None
    shared_from: str | None = None


class SupplierCallsOut(BaseModel):
    """Every supplier API call the catalogue needs, in order, with its payload. Nothing is
    sent: this is for review before the calls are made for real."""

    adapter: str
    supplier_id: str | None
    supplier_name: str | None
    connection: str | None
    base_url: str
    reseller_id: str | None
    currency: str | None
    data_bytes_per_gb: int
    destination_zone_id: int
    calls: list[SupplierCallOut]
    skipped: list[str]
    problems: list[str]
    ran: bool = False


class CatalogueDetail(CatalogueSummary):
    items: list[BundleOut]
    averages: Averages | None
    can_manage: bool
    tokens: TokenRateOut | None = None
    # Saving a single-country catalogue on a supplier with a Roamability connection makes the
    # supplier calls (zones, packages) at once: what each call sent, got back and kept.
    supplier_calls: SupplierCallsOut | None = None


class CataloguesOut(BaseModel):
    account: AccountRow
    rate_card: RateCardRef | None
    suppliers: list[CatalogueSupplier]
    catalogues: list[CatalogueSummary]
    can_manage: bool
    tokens: TokenRateOut | None = None
    # Killed catalogues: shown only in the account's Killed section, view only.
    killed: list[CatalogueSummary] = Field(default_factory=list)
    # Per country two suppliers sell, the supplier the shop shows (see /catalogues/defaults).
    defaults: dict[str, str] = Field(default_factory=dict)


class CountryRateOut(BaseModel):
    iso2: str
    name: str
    continent: str
    rates: UnitRates
    networks: int


class CatalogueRegion(BaseModel):
    id: uuid.UUID
    code: str
    name: str
    kind: str
    icon: str | None
    color: str | None
    countries: list[str]  # the ones this supplier prices
    total: int


class BaseRatesOut(BaseModel):
    rate_card: RateCardRef
    supplier_id: str
    countries: list[CountryRateOut]
    regions: list[CatalogueRegion]
    # Countries on the rate card with no data rate: shown, but no catalogue or bundle sells them.
    no_data_rate: list[str] = Field(default_factory=list)


class BundleIn(BaseModel):
    id: str | None = None
    name: str | None = Field(default=None, max_length=120)
    service: Service = "data"
    data_amount: float = Field(gt=0)
    data_unit: Literal["MB", "GB"] = "GB"
    # Unlimited data. data_amount/data_unit then say what usage it is priced on (cost = the
    # per-MB rate x that amount; the editor's default is 1 GB for each day it lasts).
    data_unlimited: bool = False
    voice_minutes: int | None = Field(default=None, ge=0, le=100000)
    sms_count: int | None = Field(default=None, ge=0, le=100000)
    validity_days: int = Field(ge=1, le=3650)
    price: float | None = Field(default=None, ge=0, le=1000000)
    price_rule: BundleRule | None = None
    is_active: bool = True
    sort_order: int = 0
    # Prices typed for single areas ({country or region id: price}); the others follow the
    # bundle's rule or typed price. Left out: the prices typed before stay.
    area_prices: dict[str, float] | None = None
    # The countries or regions where this bundle is switched off (it stays on sale in the
    # others). Left out: the switches set before stay.
    area_off: list[str] | None = Field(default=None, max_length=400)
    # The supplier's master id of this addon/bundle (its CDRs name it ActiveAddonID). Left out:
    # the one saved before stays; "" clears it.
    supplier_addon_id: str | None = Field(default=None, max_length=100)


class AreaIn(BaseModel):
    """One part of a regional, global or custom catalogue, sold on its own.

    Regional and global: `region_id`, and optionally the region's countries to sell (default:
    every one the supplier prices). Custom: a `name` and its countries; a `region_id` there adds
    the region's countries. `id` keeps a custom group's prices across saves."""

    id: str | None = Field(default=None, max_length=40)
    region_id: uuid.UUID | None = None
    name: str | None = Field(default=None, max_length=80)
    countries: list[str] | None = Field(default=None, max_length=300)

    @field_validator("countries", mode="before")
    @classmethod
    def _upper(cls, v: Any) -> Any:
        if isinstance(v, list):
            return list(dict.fromkeys(str(x).strip().upper() for x in v))
        return v


class CatalogueIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    image_url: str | None = Field(default=None, max_length=1000)
    icon: str | None = Field(default=None, max_length=40)
    is_popular: bool = False
    is_favorite: bool = False
    kind: Kind = "regional"
    region_id: uuid.UUID | None = None
    supplier_id: str = ""
    # travel, local or iot. Needed when the supplier has more than one type; otherwise its
    # only type is used.
    supply_type: str | None = Field(default=None, max_length=10)
    countries: list[str] = Field(default_factory=list, max_length=300)
    # Regional and global catalogues: the regions sold, each at its own price. Left empty, the
    # countries above are sold as one area (as before regions).
    regions: list[uuid.UUID] = Field(default_factory=list, max_length=100)
    # Instead of `regions`: each region with its own country list, or custom groups.
    areas: list[AreaIn] | None = Field(default=None, max_length=100)
    sort_order: int = 0
    bundles: list[BundleIn] = Field(default_factory=list, max_length=500)
    # A catalogue on sale changes for customers the moment it's saved, so that has to be
    # confirmed on purpose: without it the save is refused with 409 ["confirm_live"].
    confirm_live: bool = False

    @field_validator("name", "description", "image_url", "icon", mode="before")
    @classmethod
    def _strip(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
            return v or None
        return v

    @field_validator("countries", mode="before")
    @classmethod
    def _upper(cls, v: Any) -> Any:
        if isinstance(v, list):
            return list(dict.fromkeys(str(x).strip().upper() for x in v))
        return v


class CatalogueStatusIn(BaseModel):
    status: Literal["draft", "active", "inactive"]
    confirm_below_cost: bool = False
    confirm_live: bool = False  # putting it on sale has to be confirmed on purpose


class ConfirmLiveIn(BaseModel):
    confirm_live: bool = False


# ---------------------------------------------------------------- helpers


def _not_killed(c: PartnerCatalogue) -> None:
    """A killed catalogue is view only: nothing about it can change any more."""
    if c.status == svc.KILLED:
        raise _bad("This catalogue was killed. It can only be viewed, or copied as a new draft.")


def _need_live_confirm(c: PartnerCatalogue, confirmed: bool) -> None:
    """Nothing reaches customers by accident: a change that goes live needs confirm_live."""
    if not confirmed:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_live", c.status])


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> Tenant:
    """The account whose catalogues are asked for, in the caller's reach. The platform's own
    catalogues are only for the platform itself."""
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM and t.id != ctx.user.tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _catalogue(db: Session, ctx: SessionContext, cid: str) -> tuple[PartnerCatalogue, Tenant]:
    c = db.get(PartnerCatalogue, cid)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c, _account(db, ctx, c.tenant_id)


def _card_ref(card: PartnerRateCard | svc.PlatformCard | None) -> RateCardRef | None:
    if card is None:
        return None
    return RateCardRef(id=card.id, version=card.version, name=card.name, currency=card.currency,
                       activated_at=card.activated_at,
                       platform=svc.is_platform_card(card))  # fmt: skip


def _key(c: PartnerCatalogue) -> str:
    return c.supplier_id or svc.NO_SUPPLIER


def _averages_out(avg: dict[str, svc.Average]) -> Averages:
    return Averages(**{
        r: AverageOut(value=_f(a.value), priced=a.priced, lowest=_f(a.lowest),
                      highest=_f(a.highest), missing=a.missing)
        for r, a in avg.items()
    })  # fmt: skip


def _rule_out(raw: dict[str, Any] | None) -> BundleRule | None:
    if not raw:
        return None
    return BundleRule(kind=raw["kind"], value=float(raw["value"]), round=raw.get("round"),
                charm=bool(raw.get("charm")))  # fmt: skip


class _Ctx:
    """Rates for one account, worked out once per request."""

    def __init__(self, db: Session, t: Tenant) -> None:
        self.db = db
        self.card = svc.active_rate_card(db, t.id)
        self.table = svc.base_rates(self.card) if self.card else {}
        self.names = pr.supplier_names(db, {s for s in self.table if s})
        sups = list(db.scalars(
            select(Supplier).where(Supplier.id.in_([s for s in self.table if s] or [""]))
        ))  # fmt: skip
        self.plans = {x.id: supplier_svc.plan_types(x) for x in sups}
        self.supply = {x.id: supplier_svc.supply_types(x) for x in sups}
        self.sups = {x.id: x for x in sups}

    def plan_types(self, sid: str | None) -> list[str]:
        """The bundle services a supplier offers; any for lines not tied to a supplier. One with
        no voice and no SMS rate on the card (a data-only supplier) offers data only."""
        offered = self.plans.get(sid or "", list(BUNDLE_SERVICES))
        if sid and not self.extras(sid):
            offered = [p for p in offered if p == "data"]
        return offered

    def extras(self, sid: str | None, countries: list[str] | None = None) -> set[str]:
        """What a full service bundle on this supplier may include, "voice" and "sms": the ones
        with a rate in at least one of the countries (all the supplier's when None). A data-only
        supplier's voice and SMS rates are null, so it has neither."""
        if self.plans.get(sid or "") == ["data"]:
            return set()
        table = self.table.get(sid or "") or {}
        rows = [table[i] for i in (table if countries is None else countries) if i in table]
        out = set()
        if any(r.rates.get("voice_mo") is not None for r in rows):
            out.add("voice")
        if any(r.rates.get("sms") is not None for r in rows):
            out.add("sms")
        return out

    def avg(self, c: PartnerCatalogue) -> dict[str, svc.Average] | None:
        table = self.table.get(_key(c))
        if self.card is None or table is None or not c.countries:
            return None
        return svc.averages(table, list(c.countries))

    def rates(self, c: PartnerCatalogue) -> dict[str, svc.CountryRate] | None:
        return self.table.get(_key(c)) if self.card is not None else None

    def area_avgs(self, c: PartnerCatalogue) -> dict[str, dict[str, svc.Average] | None]:
        """Per area, the averaged rates (None: an area the rate card doesn't price whole)."""
        table = self.rates(c)
        out: dict[str, dict[str, svc.Average] | None] = {}
        for a in svc.areas_of(c):
            ok = table is not None and a.countries and all(i in table for i in a.countries)
            out[a.key] = svc.averages(table, a.countries) if ok and table is not None else None
        return out

    def reprice(self, c: PartnerCatalogue) -> None:
        table = self.rates(c)
        areas = svc.areas_of(c)
        for b in c.bundles:
            svc.reprice(b, table, areas)

    def supplier_name(self, sid: str | None) -> str | None:
        if not sid:
            return None
        return self.names.get(sid)


def _cost_of(b: CatalogueBundle, avg: dict[str, svc.Average] | None) -> Decimal | None:
    if avg is None:
        return None
    return svc.bundle_cost(avg, b.service, b.data_amount, b.data_unit, b.voice_minutes,
                           b.sms_count)  # fmt: skip


def _area_prices(b: CatalogueBundle, avgs: dict[str, dict[str, svc.Average] | None]
                 ) -> list[AreaPriceOut]:  # fmt: skip
    out = []
    for key, avg in avgs.items():
        if key == svc.LEGACY:
            return []
        now = _cost_of(b, avg)
        sell = svc.area_price(b, key)
        m = svc.markup(now, sell)
        out.append(AreaPriceOut(
            key=key, cost=_f(svc.area_cost(b, key)), cost_now=_f(now), price=_f(sell),
            fixed=svc.area_fixed(b, key), margin=None if m is None else float(m),
            off=svc.area_off(b, key), gone=svc.area_gone(b, key),
        ))  # fmt: skip
    return out


AreaAvgs = dict[str, dict[str, svc.Average] | None]


def _bundle_out(b: CatalogueBundle, avg: dict[str, svc.Average] | None,
                avgs: AreaAvgs | None = None) -> BundleOut:  # fmt: skip
    now = high = None
    if avg is not None:
        now = svc.bundle_cost(avg, b.service, b.data_amount, b.data_unit, b.voice_minutes,
                              b.sms_count)  # fmt: skip
        high = svc.bundle_cost(avg, b.service, b.data_amount, b.data_unit, b.voice_minutes,
                               b.sms_count, which="highest")  # fmt: skip
    m = svc.markup(now, b.price)
    return BundleOut(
        id=b.id, name=b.name, service=b.service,
        data_amount=float(b.data_amount), data_unit=b.data_unit,
        data_unlimited=b.data_unlimited,
        voice_minutes=b.voice_minutes, sms_count=b.sms_count, validity_days=b.validity_days,
        cost=_f(b.cost), cost_now=_f(now), cost_highest=_f(high), price=_f(b.price),
        price_rule=_rule_out(b.price_rule), margin=None if m is None else float(m),
        is_active=b.is_active, sort_order=b.sort_order,
        areas=_area_prices(b, avgs) if avgs else [], supplier_addon_id=b.supplier_addon_id,
    )  # fmt: skip


def _extras_problem(rc: _Ctx, sid: str | None, countries: list[str], bundles: Any) -> str | None:
    """Why some bundles can't be sold: voice minutes or SMS the supplier has no rate for."""
    have = rc.extras(sid, countries)
    voice = any(b.service == "full" and b.voice_minutes for b in bundles)
    sms = any(b.service == "full" and b.sms_count for b in bundles)
    if not (voice and "voice" not in have) and not (sms and "sms" not in have):
        return None
    name = rc.supplier_name(sid) or "This supplier"
    if not rc.extras(sid):
        return (
            f"{name} supplies data only (no voice or SMS rate), so its bundles can't include "
            "voice minutes or SMS: make them data only or pick another supplier."
        )
    what = "voice" if voice and "voice" not in have else "SMS"
    return (
        f"{name} has no {what} rate in these countries, so the bundles can't include "
        f"{'voice minutes' if what == 'voice' else 'SMS'}."
    )


def _blocked(c: PartnerCatalogue, rc: _Ctx) -> int:
    have = rc.extras(c.supplier_id, list(c.countries or []))
    return sum(
        1
        for b in c.bundles
        if b.service == "full"
        and ((b.voice_minutes and "voice" not in have) or (b.sms_count and "sms" not in have))
    )


def _summary(
    c: PartnerCatalogue, rc: _Ctx, items: list[BundleOut] | None = None
) -> CatalogueSummary:
    if items is None:
        avg, avgs = rc.avg(c), rc.area_avgs(c)
        items = [_bundle_out(b, avg, avgs) for b in c.bundles]
    live = [i for i in items if i.is_active]
    # Each bundle in each area is a plan on its own (a one-area catalogue: the bundle itself).
    multi = any(i.areas for i in items)
    plans: list[Any] = ([a for i in live for a in i.areas if not (a.off or a.gone)] if multi
                        else live)  # fmt: skip
    every: list[Any] = [a for i in items for a in i.areas] if multi else items
    prices = [p.price for p in plans if p.price is not None]
    below = sum(1 for p in plans if p.price is not None and p.cost_now is not None
                and p.price < p.cost_now - 1e-9)  # fmt: skip
    changes = sum(1 for p in every if p.cost is not None and p.cost_now is not None
                  and abs(p.cost - p.cost_now) > 1e-9)  # fmt: skip
    return CatalogueSummary(
        id=c.id, tenant_id=c.tenant_id, name=c.name, description=c.description,
        image_url=c.image_url, icon=c.icon, is_popular=c.is_popular, is_favorite=c.is_favorite,
        status=c.status, kind=c.kind, region_id=c.region_id,
        supplier_id=c.supplier_id, supplier_name=rc.supplier_name(c.supplier_id),
        supply_type=c.supply_type or "travel", countries=list(c.countries or []),
        areas=[AreaOut(key=a.key, name=a.name, countries=a.countries,
                       region_id=_region_of(c, a.key)) for a in svc.areas_of(c)],
        sort_order=c.sort_order, bundles=len(items),
        active_bundles=len(live), price_from=min(prices, default=None), below_cost=below,
        plans_on_sale=len(plans),
        areas_on_sale=len({a.key for a in plans}) if multi else (1 if plans else 0),
        cost_changes=changes, extras_blocked=_blocked(c, rc),
        currency=rc.card.currency if rc.card else None,
        created_by=c.created_by, updated_by=c.updated_by, created_at=c.created_at,
        updated_at=c.updated_at,
    )  # fmt: skip


def _region_of(c: PartnerCatalogue, key: str) -> str | None:
    for a in c.areas or []:
        if str(a.get("id")) == key:
            rid = a.get("region_id", a.get("id") if c.kind in ("regional", "global") else None)
            return str(rid) if rid else None
    return None


def _detail(c: PartnerCatalogue, rc: _Ctx, ctx: SessionContext) -> CatalogueDetail:
    avg = rc.avg(c)
    avgs = rc.area_avgs(c)
    items = [_bundle_out(b, avg, avgs) for b in c.bundles]
    return CatalogueDetail(
        **_summary(c, rc, items).model_dump(), items=items,
        averages=_averages_out(avg) if avg is not None else None,
        can_manage="catalogue.manage" in ctx.permissions,
        tokens=_token_rate(rc.db, c.tenant_id, rc.card.currency if rc.card else None),
    )  # fmt: skip


def _token_rate(db: Session, tenant_id: uuid.UUID, currency: str | None) -> TokenRateOut | None:
    ts = token_svc.active(db, tenant_id, currency)
    if ts is None or not ts.show_prices:
        return None
    url = media_url(ts.icon_file) if ts.icon == "image" else None
    return TokenRateOut(name=ts.name, symbol=ts.symbol, value=float(ts.value),
                        currency=ts.currency, decimals=ts.decimals, icon=ts.icon,
                        icon_url=url)  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, c: PartnerCatalogue, action: str,
            before: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=c.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="partner_catalogue", entity_id=c.id,
        before=before, after=_snap(c),
    )  # fmt: skip


def _snap(c: PartnerCatalogue) -> dict[str, Any]:
    return {
        "name": c.name, "status": c.status, "kind": c.kind, "supplier_id": c.supplier_id,
        "supply_type": c.supply_type,
        "countries": list(c.countries or []), "bundles": len(c.bundles),
        "regions": [a.get("name") for a in c.areas or []],
        "prices": [_f(b.price) for b in c.bundles],
        "area_prices": [{k: v.get("price") for k, v in (b.area_prices or {}).items()}
                        for b in c.bundles],
        "off": [sorted(k for k, v in (b.area_prices or {}).items() if v.get("off"))
                for b in c.bundles],
        "bundles_off": [b.id for b in c.bundles if not b.is_active],
        "deleted": [sorted(k for k, v in (b.area_prices or {}).items() if v.get("gone"))
                    for b in c.bundles],
    }  # fmt: skip


def _apply(db: Session, c: PartnerCatalogue, body: CatalogueIn, rc: _Ctx) -> None:
    if body.image_url and not URL.match(body.image_url):
        raise _bad("The image address must start with http:// or https://.")
    if rc.card is None:
        raise _bad("This account has no active rate card, so there is nothing to cost bundles at.")
    # A catalogue is the supplier's rates plus margin: it needs a supplier given to the account.
    if not body.supplier_id:
        raise _bad("Pick a supplier: a catalogue is built on one of the account's suppliers.")
    t = db.get(Tenant, c.tenant_id)
    if (
        t is not None
        and t.parent_id is not None
        and body.supplier_id not in (partners.assigned_supplier_ids(db, t.id))
    ):
        raise _bad("This supplier isn't given to the account: add it on the partner's "
                   "Suppliers tab first.")  # fmt: skip
    table = rc.table.get(body.supplier_id)
    if table is None:
        raise _bad("Pick a supplier on this account's active rate card.")
    sup = rc.sups.get(body.supplier_id)
    try:
        supply = supplier_svc.supply_type_for(sup, body.supply_type) if sup is not None \
            else (body.supply_type or "travel")  # fmt: skip
    except ValueError as exc:
        # A catalogue already tagged keeps its type when the form doesn't say.
        if body.supply_type is None and c.supply_type and sup is not None and \
                c.supply_type in supplier_svc.supply_types(sup):  # fmt: skip
            supply = c.supply_type
        else:
            raise _bad(str(exc)) from None

    def priced(iso: str) -> bool:
        return table.get(iso) is not None and table[iso].rates.get("data_per_mb") is not None

    areas: list[dict[str, Any]] = []
    countries = list(body.countries)
    wanted = body.areas if body.areas is not None else [AreaIn(region_id=r) for r in body.regions]
    if body.kind == "custom" and not wanted:
        raise _bad("A custom catalogue needs at least one group of countries.")
    if body.kind != "single" and wanted:
        areas = _areas(db, c, body.kind, wanted, priced)
        countries = []
        for a in areas:
            countries += [i for i in a["countries"] if i not in countries]
    else:
        bad = [i for i in body.countries if not ISO2.match(i)]
        if bad:
            raise _bad(f"Unknown country codes: {', '.join(bad[:10])}.")
        unpriced = [i for i in body.countries if not priced(i)]
        if unpriced:
            raise _bad(
                "These countries have no data rate from this supplier on the rate card: "
                + ", ".join(unpriced[:20])
                + "."
            )
        try:
            svc.check_countries(db, body.kind, body.countries)
        except svc.CatalogueError as e:
            raise _bad(str(e)) from None
    if body.region_id is not None and db.get(GeoRegion, body.region_id) is None:
        raise _bad("That region doesn't exist.")
    # One catalogue, one supplier: its bundles carry only what that supplier's rates price.
    if problem := _extras_problem(rc, body.supplier_id, countries, body.bundles):
        raise _bad(problem)
    offered = rc.plan_types(body.supplier_id)
    if missing := sorted({x.service for x in body.bundles} - set(offered)):
        what = "full service" if "full" in missing else "data-only"
        raise _bad(
            f"This supplier doesn't offer {what} plans: change those bundles or pick "
            "another supplier."
        )
    seen: set[tuple[Any, ...]] = set()
    for x in body.bundles:
        if x.data_amount > MAX_AMOUNT:
            raise _bad("A bundle's data amount is too large.")
        size = ("unlimited",) if x.data_unlimited else (round(x.data_amount, 6), x.data_unit)
        k = (x.service, *size, x.validity_days,
             x.voice_minutes if x.service == "full" else None,
             x.sms_count if x.service == "full" else None)  # fmt: skip
        if k in seen:
            amount = svc.UNLIMITED if x.data_unlimited else f"{x.data_amount:g} {x.data_unit}"
            raise _bad(f"Two bundles are the same: {amount} for {x.validity_days} days.")
        seen.add(k)
        if x.service == "full" and not (x.voice_minutes or x.sms_count):
            raise _bad("A full service bundle includes voice minutes or SMS (or both).")

    c.name = body.name
    c.description, c.image_url, c.icon = body.description, body.image_url, body.icon
    c.is_popular, c.is_favorite, c.kind = body.is_popular, body.is_favorite, body.kind
    c.region_id, c.supplier_id = body.region_id, body.supplier_id or None
    c.supply_type = supply
    c.countries, c.areas, c.sort_order = countries, areas, body.sort_order
    sold = svc.areas_of(c)
    keys = {a.key for a in sold}

    existing = {b.id: b for b in c.bundles}
    gone = existing.keys() - {bi.id for bi in body.bundles}
    if gone and (n := promo_esims.bundles_out(db, gone)):
        raise _bad(f"A bundle you removed is on {n} promotional eSIM(s) still with a brand."
                   " Switch it off instead, or take those eSIMs back first.")  # fmt: skip
    keep: list[CatalogueBundle] = []
    for i, bi in enumerate(body.bundles):
        b = existing.get(bi.id or "") or CatalogueBundle()
        b.name = (bi.name or "").strip() or None
        b.service = bi.service
        b.data_amount = Decimal(str(bi.data_amount)).quantize(svc.SIX)
        b.data_unit = bi.data_unit
        b.data_unlimited = bi.data_unlimited
        b.voice_minutes = (bi.voice_minutes or None) if bi.service == "full" else None
        b.sms_count = (bi.sms_count or None) if bi.service == "full" else None
        b.validity_days = bi.validity_days
        if bi.supplier_addon_id is not None:
            b.supplier_addon_id = bi.supplier_addon_id.strip() or None
        b.is_active = bi.is_active
        b.sort_order = bi.sort_order if bi.sort_order else i
        try:
            b.price_rule = svc.clean_rule(bi.price_rule.model_dump() if bi.price_rule else None)
        except svc.CatalogueError as e:
            raise _bad(str(e)) from None
        b.price = None if bi.price is None else Decimal(str(bi.price)).quantize(svc.SIX)
        if bi.area_prices is not None:
            # Typed per area: those stay; every other area follows the bundle.
            flags = {k: {f: True for f in ("off", "gone") if v.get(f)}
                     for k, v in (b.area_prices or {}).items()}  # fmt: skip
            b.area_prices = {
                k: {"price": str(Decimal(str(v)).quantize(svc.SIX)), "fixed": True}
                for k, v in bi.area_prices.items() if k in keys and v is not None and v >= 0
            }  # fmt: skip
            for ak in keys:
                if flags.get(ak):
                    b.area_prices.setdefault(ak, {}).update(flags[ak])
        else:
            b.area_prices = {k: v for k, v in (b.area_prices or {}).items() if k in keys}
        if bi.area_off is not None:
            off = set(bi.area_off)
            prices = {k: dict(v) for k, v in (b.area_prices or {}).items()}
            for ak in keys:
                row = prices.get(ak)
                if ak in off:
                    prices.setdefault(ak, {})["off"] = True
                elif row is not None and row.get("off") and not row.get("gone"):
                    row["off"] = False
            b.area_prices = prices or None
        svc.reprice(b, table, sold)
        if b.price_rule and b.cost is None:
            raise _bad("A margin needs a cost: this bundle can't be costed from the rate card.")
        keep.append(b)
    c.bundles = keep
    if c.status == "active":
        _check_live(c, rc, confirm=True)


def _areas(db: Session, c: PartnerCatalogue, kind: str, wanted: list[AreaIn],
           priced: Any) -> list[dict[str, Any]]:  # fmt: skip
    """The areas a regional, global or custom catalogue sells, checked against the rate card."""
    ids = {a.region_id for a in wanted if a.region_id}
    found = {g.id: g for g in db.scalars(select(GeoRegion).where(
        GeoRegion.id.in_(ids or {uuid.uuid4()}), GeoRegion.is_active.is_(True)))}  # fmt: skip
    old = {str(a.get("id")) for a in c.areas or []}
    out: list[dict[str, Any]] = []
    for w in wanted:
        g = found.get(w.region_id) if w.region_id else None
        if w.region_id and g is None:
            raise _bad("That region doesn't exist.")
        members = sorted(x.iso2 for x in g.countries if priced(x.iso2)) if g else []
        if kind == "custom" or (kind == "global" and g is None):
            # A custom group, or a global catalogue's one area under a name of its own (say
            # "World"), made of the countries picked.
            name = (w.name or "").strip()
            if not name:
                raise _bad("Give the global catalogue the name the shop shows, such as World."
                           if kind == "global" else "Give each group a name.")  # fmt: skip
            if kind == "global" and len(wanted) > 1:
                raise _bad("A global catalogue is one list of countries under one name.")
            picked = list(w.countries or [])
            picked += [i for i in members if i not in picked]
            # An id the editor made up for a new group keeps the prices typed for it.
            ok = w.id and (w.id in old or GROUP_ID.match(w.id))
            key = w.id if ok and w.id else "c" + uuid.uuid4().hex[:12]
        else:
            if g is None:
                raise _bad("Pick a region for each part of the catalogue.")
            if (g.kind == "global") != (kind == "global"):
                use = "global" if g.kind == "global" else "regional"
                raise _bad(f"Use {g.name} in a {use} catalogue.")
            if not members:
                raise _bad(f"This supplier prices no country of {g.name} on the rate card.")
            picked = members if w.countries is None else list(w.countries)
            key, name = str(g.id), g.name
        bad = [i for i in picked if not ISO2.match(i)]
        if bad:
            raise _bad(f"Unknown country codes: {', '.join(bad[:10])}.")
        unpriced = [i for i in picked if not priced(i)]
        if unpriced:
            raise _bad("These countries have no data rate from this supplier on the rate card: "
                       + ", ".join(unpriced[:20]) + ".")  # fmt: skip
        if not picked:
            raise _bad(f"{name} needs at least one country.")
        if any(a["id"] == key for a in out):
            raise _bad(f"{name} is in the catalogue twice.")
        out.append({"id": key, "name": name, "countries": picked,
                    "region_id": str(g.id) if g else None})  # fmt: skip
    return out


def _check_live(c: PartnerCatalogue, rc: _Ctx, confirm: bool) -> None:
    """A catalogue on sale has bundles priced and costed in every country or region it sells."""
    live = [b for b in c.bundles if b.is_active]
    avgs = rc.area_avgs(c)
    if rc.rates(c) is None or not avgs:
        raise _bad("This catalogue can't be costed: the account has no active rate card for it.")
    if not live or all(b.price is None and not b.area_prices for b in live):
        raise _bad("An active catalogue needs at least one bundle on sale with a price.")
    below = 0
    for b in live:
        for key, avg in avgs.items():
            if svc.area_off(b, key):
                continue
            sell = svc.area_price(b, key)
            if sell is None and key and _cost_of(b, avg) is None:
                continue  # no rate for it here (say no voice rate): not sold in this country
            if sell is None:
                raise _bad("Every bundle on sale needs a price (or switch it off)." if not key
                           else "Every bundle on sale needs a price in every country or region "
                           "(or switch it off).")  # fmt: skip
            cost = _cost_of(b, avg)
            if cost is None:
                raise _bad("A bundle on sale can't be costed: the rate card has no voice or SMS "
                           "rate for these countries.")  # fmt: skip
            below += sell < cost
    if not confirm and below:
        raise HTTPException(status.HTTP_409_CONFLICT, ["below_cost", str(below)])


# ---------------------------------------------------------------- accounts and rates


def _card_label(card: PartnerRateCard | svc.PlatformCard | None) -> str | None:
    if card is None:
        return None
    if svc.is_platform_card(card):
        return card.name
    return f"v{card.version}" + (f" · {card.name}" if card.name else "")


@router.get("/accounts", response_model=list[AccountRow])
def accounts(db: DbDep, ctx: ViewCtx) -> list[AccountRow]:
    """The accounts whose catalogues the caller can see: its own (unless it is the platform)
    and every partner, sub-partner and reseller below it."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = list(db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()]))))
    rows = [t for t in rows if t.type is not TenantType.PLATFORM or t.id == ctx.user.tenant_id]
    by_id = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    cards: dict[uuid.UUID, Any] = dict(pr.active_cards(db, [t.id for t in rows]))
    for t in rows:
        if t.type is TenantType.PLATFORM:
            card = svc.active_rate_card(db, t.id)
            if card is not None:
                cards[t.id] = card
    ids_ = [t.id for t in rows] or [uuid.uuid4()]
    stats: dict[uuid.UUID, dict[str, Any]] = {}
    on_sale: dict[str, uuid.UUID] = {}
    cat_rows = select(
        PartnerCatalogue.id, PartnerCatalogue.tenant_id, PartnerCatalogue.status,
        PartnerCatalogue.countries,
    ).where(PartnerCatalogue.tenant_id.in_(ids_))  # fmt: skip
    for cid, tid, st, iso in db.execute(cat_rows).tuples():
        s = stats.setdefault(tid, {"n": 0, "on": 0, "draft": 0, "b": 0, "below": 0, "iso": set(),
                                   "killed": 0})  # fmt: skip
        if st == svc.KILLED:
            s["killed"] += 1
            continue
        s["n"] += 1
        if st == "active":
            s["on"] += 1
            s["iso"].update(iso or [])
            on_sale[cid] = tid
        elif st == "draft":
            s["draft"] += 1
    if on_sale:
        for cid, cost, sell in db.execute(select(
                CatalogueBundle.catalogue_id, CatalogueBundle.cost, CatalogueBundle.price).where(
                CatalogueBundle.catalogue_id.in_(list(on_sale)),
                CatalogueBundle.is_active.is_(True))).tuples():  # fmt: skip
            s = stats[on_sale[cid]]
            s["b"] += 1
            if cost is not None and sell is not None and sell < cost:
                s["below"] += 1
    out = []
    for t in rows:
        card = cards.get(t.id)
        parent = by_id.get(t.parent_id) if t.parent_id else None
        s = stats.get(t.id, {"n": 0, "on": 0, "draft": 0, "b": 0, "below": 0, "iso": set(),
                             "killed": 0})  # fmt: skip
        out.append(AccountRow(
            id=t.id, name=t.name, type=t.type.value, status=t.status,
            parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
            parent_type=parent.type.value if parent else None,
            own=t.id == ctx.user.tenant_id,
            rate_card=_card_label(card),
            catalogues=s["n"], on_sale=s["on"], drafts=s["draft"], bundles=s["b"],
            countries=len(s["iso"]), below_cost=s["below"], logo_url=media_url(t.logo_file),
            killed=s["killed"],
        ))  # fmt: skip
    out.sort(key=lambda a: (not a.own, a.name.lower()))
    return out


@router.get("", response_model=CataloguesOut)
def list_all(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> CataloguesOut:
    t = _account(db, ctx, tenant_id)
    rc = _Ctx(db, t)
    rows = svc.list_catalogues(db, t.id)
    parent = db.get(Tenant, t.parent_id) if t.parent_id else None
    given = partners.assigned_supplier_ids(db, t.id) if t.parent_id is not None else None
    sups = []
    for sid, table in rc.table.items():
        extras = rc.extras(sid)
        sups.append(CatalogueSupplier(
            id=sid, name=rc.names.get(sid, "") if sid else "", countries=len(table),
            plan_types=rc.plan_types(sid), voice="voice" in extras, sms="sms" in extras,
            can_use=bool(sid) and (given is None or sid in given),
            supply_types=rc.supply.get(sid, ["travel"]),
        ))  # fmt: skip
    sups.sort(key=lambda s: (s.id == "", s.name.lower()))
    return CataloguesOut(
        account=AccountRow(
            id=t.id, name=t.name, type=t.type.value, status=t.status,
            parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
            own=t.id == ctx.user.tenant_id,
            rate_card=_card_label(rc.card) if svc.is_platform_card(rc.card)
            else f"v{rc.card.version}" if rc.card else None, catalogues=len(rows),
            logo_url=media_url(t.logo_file),
            killed=len(svc.list_catalogues(db, t.id, killed=True)),
        ),
        rate_card=_card_ref(rc.card), suppliers=sups,
        catalogues=[_summary(c, rc) for c in rows],
        killed=[_summary(c, rc) for c in svc.list_catalogues(db, t.id, killed=True)],
        can_manage="catalogue.manage" in ctx.permissions,
        tokens=_token_rate(db, t.id, rc.card.currency if rc.card else None),
        defaults=svc.country_defaults(db, t.id),
    )  # fmt: skip


@router.get("/rates", response_model=BaseRatesOut)
def base_rates(
    db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None,
    supplier_id: Annotated[str, Query(max_length=36)] = "",
) -> BaseRatesOut:  # fmt: skip
    """What the account pays per country for one supplier: the rates its bundles cost at."""
    t = _account(db, ctx, tenant_id)
    rc = _Ctx(db, t)
    if rc.card is None:
        raise _bad("This account has no active rate card.")
    table = rc.table.get(supplier_id)
    if table is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    geo = {g.iso2: g for g in db.scalars(select(GeoCountry).where(
        GeoCountry.iso2.in_(list(table) or [""])))}  # fmt: skip
    countries = [
        CountryRateOut(
            iso2=iso, name=geo[iso].name if iso in geo else iso,
            continent=geo[iso].continent if iso in geo else "",
            rates=UnitRates(**{r: _f(v) for r, v in cr.rates.items()}), networks=cr.networks,
        )
        for iso, cr in table.items()
        if cr.rates.get("data_per_mb") is not None
    ]  # fmt: skip
    countries.sort(key=lambda x: x.name)
    priced = {x.iso2 for x in countries}
    regions = []
    for g in db.scalars(select(GeoRegion).where(GeoRegion.is_active.is_(True))
                        .order_by(GeoRegion.sort_order, GeoRegion.name)):  # fmt: skip
        members = [x.iso2 for x in g.countries]
        regions.append(CatalogueRegion(
            id=g.id, code=g.code, name=g.name, kind=g.kind, icon=g.icon, color=g.color,
            countries=sorted(i for i in members if i in priced), total=len(members),
        ))  # fmt: skip
    no_data = sorted(iso for iso, cr in table.items() if cr.rates.get("data_per_mb") is None)
    return BaseRatesOut(rate_card=_card_ref(rc.card), supplier_id=supplier_id,
                        countries=countries, regions=regions, no_data_rate=no_data)  # fmt: skip


# ---------------------------------------------------------------- all plans


class PlanItem(BaseModel):
    """One plan as the shop sells it: a bundle in one country or region of a catalogue."""

    catalogue_id: str
    catalogue_name: str
    kind: str
    status: str
    supplier_id: str
    supplier_name: str | None
    bundle_id: str
    bundle_name: str | None
    service: str
    data: str
    validity_days: int
    voice_minutes: int | None
    sms_count: int | None
    area: str  # the country (single), region or group id; "" for the whole catalogue
    area_name: str | None
    countries: list[str]
    # What the account pays per GB there: the country's own rate (single), else the average
    # over the region's or group's countries.
    rate_per_gb: float | None = None
    cost: float | None
    price: float | None
    margin: float | None
    fixed: bool
    off: bool  # switched off here (or the whole bundle is off)
    bundle_active: bool
    on_sale: bool  # in the shop now (catalogue on sale, bundle and plan on)


class SharedSupplier(BaseModel):
    id: str
    name: str | None
    plans: int


class SharedCountry(BaseModel):
    """A country two or more suppliers sell: the shop shows only the default supplier's plans."""

    iso2: str
    name: str
    suppliers: list[SharedSupplier]
    default: str | None


class PlansOut(BaseModel):
    currency: str | None
    can_manage: bool
    countries: dict[str, str]  # iso2 -> name, for every country in the plans
    items: list[PlanItem]
    shared: list[SharedCountry]


class PlanChange(BaseModel):
    catalogue_id: str = Field(max_length=36)
    bundle_id: str = Field(max_length=36)
    area: str = Field(default="", max_length=40)
    price: float | None = Field(default=None, ge=0, le=float(MAX_AMOUNT))  # None: no change
    off: bool | None = None  # None: no change
    # Delete the plan: this package in this country or region (the whole package when the
    # catalogue is sold as one, or when no country or region is left).
    delete: bool = False


class PlansIn(BaseModel):
    changes: list[PlanChange] = Field(min_length=1, max_length=500)
    confirm_live: bool = False
    confirm_below_cost: bool = False


class DefaultIn(BaseModel):
    supplier_id: str | None = Field(default=None, max_length=36)  # None clears the default


def _plans(db: Session, t: Tenant, rc: _Ctx, ctx: SessionContext) -> PlansOut:
    rows = svc.list_catalogues(db, t.id)
    items: list[PlanItem] = []
    for c in rows:
        avgs = rc.area_avgs(c)
        for b in c.bundles:
            for a in svc.areas_of(c):
                if svc.area_gone(b, a.key):
                    continue
                avg = avgs.get(a.key)
                cost = _cost_of(b, avg)
                per_mb = avg["data_per_mb"].value if avg else None
                sell = svc.area_price(b, a.key)
                m = svc.markup(cost, sell)
                off = svc.area_off(b, a.key)
                items.append(PlanItem(
                    catalogue_id=c.id, catalogue_name=c.name, kind=c.kind, status=c.status,
                    supplier_id=_key(c), supplier_name=rc.supplier_name(c.supplier_id),
                    bundle_id=b.id, bundle_name=b.name, service=b.service,
                    data=svc.size_text(b.data_amount, b.data_unit, b.data_unlimited),
                    validity_days=b.validity_days,
                    voice_minutes=b.voice_minutes if b.service == "full" else None,
                    sms_count=b.sms_count if b.service == "full" else None,
                    area=a.key, area_name=a.name, countries=a.countries,
                    rate_per_gb=None if per_mb is None else float(per_mb * svc.MB_PER_GB),
                    cost=_f(cost), price=_f(sell), margin=None if m is None else float(m),
                    fixed=svc.area_fixed(b, a.key) if a.key else b.price_rule is None,
                    off=off or not b.is_active, bundle_active=b.is_active,
                    on_sale=c.status == "active" and b.is_active and not off
                    and sell is not None and sell > 0,
                ))  # fmt: skip
    defaults = svc.country_defaults(db, t.id)
    by: dict[str, dict[str, int]] = {}
    for it in items:
        if it.on_sale:
            for iso in it.countries:
                n = by.setdefault(iso, {})
                n[it.supplier_id] = n.get(it.supplier_id, 0) + 1
    isos = {i for it in items for i in it.countries}
    geo = {g.iso2: g.name for g in db.scalars(select(GeoCountry).where(
        GeoCountry.iso2.in_(isos or {"--"})))}  # fmt: skip
    shared = [
        SharedCountry(
            iso2=iso, name=geo.get(iso, iso),
            suppliers=[SharedSupplier(id=s, name=rc.supplier_name(s), plans=n)
                       for s, n in sorted(sups.items())],
            default=defaults.get(iso) if defaults.get(iso) in sups else None,
        )
        for iso, sups in by.items() if len(sups) > 1
    ]  # fmt: skip
    shared.sort(key=lambda s: s.name.lower())
    return PlansOut(
        currency=rc.card.currency if rc.card else None,
        can_manage="catalogue.manage" in ctx.permissions,
        countries={i: geo.get(i, i) for i in sorted(isos)}, items=items, shared=shared,
    )  # fmt: skip


@router.get("/plans", response_model=PlansOut)
def plans(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> PlansOut:
    """Every plan of every catalogue of the account, one row per bundle and country or region,
    with the countries two suppliers sell and the default supplier for each."""
    t = _account(db, ctx, tenant_id)
    return _plans(db, t, _Ctx(db, t), ctx)


@router.patch("/plans", response_model=PlansOut)
def change_plans(body: PlansIn, db: DbDep, ctx: ManageCtx, meta: MetaDep,
                 tenant_id: uuid.UUID | None = None) -> PlansOut:  # fmt: skip
    """Change prices or switch plans off and on, across catalogues. A change to a catalogue on
    sale needs confirm_live."""
    t = _account(db, ctx, tenant_id)
    rc = _Ctx(db, t)
    cats: dict[str, PartnerCatalogue] = {}
    for ch in body.changes:
        c = cats.get(ch.catalogue_id) or db.get(PartnerCatalogue, ch.catalogue_id)
        if c is None or c.tenant_id != t.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        _not_killed(c)
        cats[c.id] = c
    live = [c for c in cats.values() if c.status == "active"]
    if live:
        _need_live_confirm(live[0], body.confirm_live)
    before = {cid: _snap(c) for cid, c in cats.items()}
    for ch in body.changes:
        c = cats[ch.catalogue_id]
        b = next((x for x in c.bundles if x.id == ch.bundle_id), None)
        if b is None or svc.area_of(c, ch.area) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        if ch.delete:
            if ch.area != svc.LEGACY:
                prices = {k: dict(v) for k, v in (b.area_prices or {}).items()}
                prices.setdefault(ch.area, {}).update(off=True, gone=True)
                b.area_prices = prices
            if ch.area == svc.LEGACY or all(svc.area_gone(b, a.key) for a in svc.areas_of(c)):
                c.bundles = [x for x in c.bundles if x.id != b.id]
            continue
        if ch.area == svc.LEGACY:
            # Sold as one: the bundle's own price, and switched off as a whole.
            if ch.price is not None:
                b.price, b.price_rule = Decimal(str(ch.price)).quantize(svc.SIX), None
            if ch.off is not None:
                b.is_active = not ch.off
            continue
        prices = {k: dict(v) for k, v in (b.area_prices or {}).items()}
        row = prices.setdefault(ch.area, {})
        if ch.price is not None:
            row.update(price=str(Decimal(str(ch.price)).quantize(svc.SIX)), fixed=True)
        if ch.off is not None:
            if row.get("gone"):
                raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
            row["off"] = ch.off
            if not ch.off:
                b.is_active = True  # switching a plan on puts its bundle back on sale
        b.area_prices = prices
    for c in cats.values():
        rc.reprice(c)
        if c.status == "active":
            _check_live(c, rc, confirm=body.confirm_below_cost)
        c.updated_by = ctx.user.email
    db.flush()
    for cid, c in cats.items():
        live_c = c.status == "active"
        _record(db, meta, ctx, c, "catalogue.live_updated" if live_c else "catalogue.updated",
                before[cid])  # fmt: skip
    db.commit()
    return _plans(db, t, rc, ctx)


@router.put("/defaults/{iso2}", response_model=PlansOut)
def set_default(iso2: str, body: DefaultIn, db: DbDep, ctx: ManageCtx, meta: MetaDep,
                tenant_id: uuid.UUID | None = None) -> PlansOut:  # fmt: skip
    """Pick the supplier whose plans the shop shows for a country two suppliers sell."""
    t = _account(db, ctx, tenant_id)
    iso2 = iso2.upper()
    if not ISO2.match(iso2):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    rc = _Ctx(db, t)
    _set_defaults(db, t, rc, ctx, meta, [iso2], body.supplier_id)
    db.commit()
    return _plans(db, t, rc, ctx)


class DefaultsIn(DefaultIn):
    countries: list[str] = Field(min_length=1, max_length=300)


class DefaultsOut(BaseModel):
    defaults: dict[str, str]


@router.put("/defaults", response_model=DefaultsOut)
def set_defaults(body: DefaultsIn, db: DbDep, ctx: ManageCtx, meta: MetaDep,
                 tenant_id: uuid.UUID | None = None) -> DefaultsOut:  # fmt: skip
    """Make one supplier the default for many countries at once (say every country it shares
    with another supplier)."""
    t = _account(db, ctx, tenant_id)
    isos = list(dict.fromkeys(i.strip().upper() for i in body.countries))
    if any(not ISO2.match(i) for i in isos):
        raise _bad("Unknown country code.")
    _set_defaults(db, t, _Ctx(db, t), ctx, meta, isos, body.supplier_id)
    db.commit()
    return DefaultsOut(defaults=svc.country_defaults(db, t.id))


def _set_defaults(db: Session, t: Tenant, rc: _Ctx, ctx: SessionContext, meta: MetaDep,
                  isos: list[str], supplier: str | None) -> None:  # fmt: skip
    """The supplier must sell the country: priced on the rate card or in one of its catalogues
    (so a default can be picked while the catalogue is still being made)."""
    if supplier is not None:
        cats = [c for c in svc.list_catalogues(db, t.id) if _key(c) == supplier]
        table = rc.table.get(supplier) or {}
        for iso in isos:
            if iso not in table and not any(iso in (c.countries or []) for c in cats):
                raise _bad("This supplier doesn't sell that country.")
    old = svc.country_defaults(db, t.id)
    for iso in isos:
        svc.set_country_default(db, t.id, iso, supplier)
    audit.record(
        db, action="catalogue.default_supplier", meta=meta, tenant_id=t.id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email,
        entity_type="catalogue_country_default", entity_id=",".join(isos)[:36],
        before={"supplier_id": {i: old.get(i) for i in isos}},
        after={"supplier_id": supplier, "countries": isos},
    )  # fmt: skip


# ---------------------------------------------------------------- catalogues


@router.post("", response_model=CatalogueDetail, status_code=status.HTTP_201_CREATED)
def create(
    body: CatalogueIn, db: DbDep, ctx: ManageCtx, meta: MetaDep, settings: SettingsDep,
    tenant_id: uuid.UUID | None = None,
) -> CatalogueDetail:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    try:
        resellers.refuse(t, "catalogues")
    except resellers.ResellerRuleError as exc:
        raise _bad(str(exc)) from None
    rc = _Ctx(db, t)
    c = PartnerCatalogue(tenant_id=t.id, status="draft", created_by=ctx.user.email,
                         updated_by=ctx.user.email, countries=[])  # fmt: skip
    _apply(db, c, body, rc)
    db.add(c)
    db.flush()
    _record(db, meta, ctx, c, "catalogue.created")
    db.commit()
    calls = _run_supplier_calls(db, settings, c, rc, ctx)
    return _detail(c, rc, ctx).model_copy(update={"supplier_calls": calls})


def _calls_out(plan: roam.Plan) -> SupplierCallsOut:
    return SupplierCallsOut(
        adapter=roam.ADAPTER, supplier_id=plan.supplier_id, supplier_name=plan.supplier_name,
        connection=plan.connection, base_url=plan.base_url, reseller_id=plan.reseller_id,
        currency=plan.currency, data_bytes_per_gb=roam.GB,
        destination_zone_id=roam.DESTINATION_ZONE_ID,
        calls=[SupplierCallOut(**vars(c)) for c in plan.calls],
        skipped=plan.skipped, problems=plan.problems, ran=plan.ran,
    )  # fmt: skip


def _run_supplier_calls(db: Session, settings: Settings, c: PartnerCatalogue, rc: _Ctx,
                        ctx: SessionContext) -> SupplierCallsOut | None:  # fmt: skip
    """After a save: a single-country catalogue on a supplier with a Roamability connection
    gets its zones and packages made at the supplier (rajivt 2026-12-14)."""
    if c.kind != "single" or roam.connection(db, c.supplier_id) is None:
        return None
    currency = rc.card.currency if rc.card is not None else None
    plan = roam.execute(db, settings, roam.spec_of(c, currency), actor_email=ctx.user.email)
    return _calls_out(plan)


@router.post("/supplier-calls/preview", response_model=SupplierCallsOut)
def supplier_calls_preview(
    body: CatalogueIn, db: DbDep, ctx: ManageCtx, tenant_id: uuid.UUID | None = None,
    catalogue_id: str | None = None,
) -> SupplierCallsOut:  # fmt: skip
    """The Roamability calls (zones, then package templates) for the catalogue as it stands in
    the editor, unsaved changes included. Single-country catalogues only. Nothing is sent."""
    saved: PartnerCatalogue | None = None
    if catalogue_id:
        saved, t = _catalogue(db, ctx, catalogue_id)
    else:
        t = _account(db, ctx, tenant_id)
    if body.kind != "single":
        raise _bad("Supplier calls are only worked out for single-country catalogues so far.")
    rc = _Ctx(db, t)
    sup = rc.sups.get(body.supplier_id)
    supply = body.supply_type or (saved.supply_type if saved is not None else None)
    if supply is None and sup is not None:
        types = supplier_svc.supply_types(sup)
        supply = types[0] if len(types) == 1 else None
    old = {b.id: b for b in saved.bundles} if saved is not None else {}
    bundles = []
    for b in body.bundles:
        prev = old.get(b.id) if b.id else None
        if b.area_off is not None:
            off = set(b.area_off)
        elif prev is not None:
            off = {k for k in (prev.area_prices or {}) if svc.area_off(prev, k)}
        else:
            off = set()
        bundles.append(roam.BundleSpec(
            id=prev.id if prev is not None else None, service=b.service,
            data_amount=Decimal(str(b.data_amount)), data_unit=b.data_unit,
            data_unlimited=b.data_unlimited,
            validity_days=b.validity_days, voice_minutes=b.voice_minutes,
            sms_count=b.sms_count, is_active=b.is_active, off_in=off,
        ))  # fmt: skip
    plan = roam.plan(db, roam.CatalogueSpec(
        id=saved.id if saved is not None else None, name=body.name, tenant_id=t.id,
        supplier_id=body.supplier_id or None, supply_type=supply,
        currency=rc.card.currency if rc.card is not None else None,
        countries=list(body.countries), bundles=bundles,
    ))  # fmt: skip
    return _calls_out(plan)


class SupplierZoneOut(BaseModel):
    country: str
    zone_id: str
    zone_name: str | None


@router.get("/supplier-zones", response_model=list[SupplierZoneOut])
def supplier_zones(db: DbDep, ctx: ViewCtx, supplier_id: str,
                   tenant_id: uuid.UUID | None = None) -> list[SupplierZoneOut]:  # fmt: skip
    """The supplier's location zones already made for this account's reseller id, one per
    country: a catalogue selling one of these countries reuses its zone (only package calls)."""
    t = _account(db, ctx, tenant_id)
    rid = supplier_reseller.for_tenant(db, t.id, supplier_id)
    zones = roam.shared_zones(db, supplier_id, rid)
    return [SupplierZoneOut(country=k, zone_id=z.zone_id, zone_name=z.zone_name)
            for k, z in sorted(zones.items())]  # fmt: skip


@router.get("/{catalogue_id}", response_model=CatalogueDetail)
def get_one(catalogue_id: str, db: DbDep, ctx: ViewCtx) -> CatalogueDetail:
    c, t = _catalogue(db, ctx, catalogue_id)
    return _detail(c, _Ctx(db, t), ctx)


@router.put("/{catalogue_id}", response_model=CatalogueDetail)
def save(catalogue_id: str, body: CatalogueIn, db: DbDep, ctx: ManageCtx,
         meta: MetaDep, settings: SettingsDep) -> CatalogueDetail:  # fmt: skip
    c, t = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)
    live = c.status == "active"
    if live:
        _need_live_confirm(c, body.confirm_live)
    rc = _Ctx(db, t)
    before = _snap(c)
    _apply(db, c, body, rc)
    c.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, c, "catalogue.live_updated" if live else "catalogue.updated", before)
    db.commit()
    calls = _run_supplier_calls(db, settings, c, rc, ctx)
    return _detail(c, rc, ctx).model_copy(update={"supplier_calls": calls})


@router.post("/{catalogue_id}/status", response_model=CatalogueDetail)
def set_status(catalogue_id: str, body: CatalogueStatusIn, db: DbDep, ctx: ManageCtx,
               meta: MetaDep) -> CatalogueDetail:  # fmt: skip
    """Put a catalogue on sale (active), take it off sale (inactive) or back to draft."""
    c, t = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)
    rc = _Ctx(db, t)
    before = _snap(c)
    if body.status == "active":
        if (stopped := supplier_offline.stopped_supplier(db, c)) is not None:
            raise _bad(f"{stopped.name} is not available to this account (suspended, deactivated "
                       "or removed from it), so this catalogue can't go on sale.")  # fmt: skip
        if problem := _extras_problem(
            rc, c.supplier_id, list(c.countries or []), [b for b in c.bundles if b.is_active]
        ):
            raise _bad(problem)
        if c.status != "active":
            _need_live_confirm(c, body.confirm_live)
        rc.reprice(c)
        _check_live(c, rc, confirm=body.confirm_below_cost)
    c.status = body.status
    c.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, c, f"catalogue.{body.status}", before)
    db.commit()
    return _detail(c, rc, ctx)


class Recosted(BaseModel):
    changed: int
    catalogue: CatalogueDetail


@router.post("/{catalogue_id}/recost", response_model=Recosted)
def recost(catalogue_id: str, db: DbDep, ctx: ManageCtx, meta: MetaDep,
           body: ConfirmLiveIn | None = None) -> Recosted:  # fmt: skip
    """Take every bundle's cost again from today's rate card; prices set by a margin follow."""
    c, t = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)
    if c.status == "active":  # prices set by a margin change on sale
        _need_live_confirm(c, body is not None and body.confirm_live)
    rc = _Ctx(db, t)
    before = _snap(c)
    table, areas = rc.rates(c), svc.areas_of(c)
    changed = 0
    for b in c.bundles:
        old = (b.cost, b.price, dict(b.area_prices or {}))
        svc.reprice(b, table, areas)
        changed += (b.cost, b.price, dict(b.area_prices or {})) != old
    c.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, c, "catalogue.recosted", before)
    db.commit()
    return Recosted(changed=changed, catalogue=_detail(c, rc, ctx))


@router.post("/{catalogue_id}/copy", response_model=CatalogueDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def copy(catalogue_id: str, db: DbDep, ctx: ManageCtx, meta: MetaDep) -> CatalogueDetail:
    c, t = _catalogue(db, ctx, catalogue_id)
    rc = _Ctx(db, t)
    n = PartnerCatalogue(
        tenant_id=c.tenant_id, name=f"{c.name} (copy)"[:120], description=c.description,
        image_url=c.image_url, icon=c.icon, is_popular=False, is_favorite=False, status="draft",
        kind=c.kind, region_id=c.region_id, supplier_id=c.supplier_id,
        supply_type=c.supply_type,
        countries=list(c.countries or []), areas=list(c.areas or []), sort_order=c.sort_order,
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
    )  # fmt: skip
    n.bundles = [
        CatalogueBundle(
            name=b.name, service=b.service, data_amount=b.data_amount, data_unit=b.data_unit,
            data_unlimited=b.data_unlimited,
            voice_minutes=b.voice_minutes, sms_count=b.sms_count, validity_days=b.validity_days,
            cost=b.cost, price=b.price, price_rule=b.price_rule, is_active=b.is_active,
            sort_order=b.sort_order, area_prices=dict(b.area_prices or {}) or None,
            supplier_addon_id=b.supplier_addon_id,
        )
        for b in c.bundles
    ]  # fmt: skip
    db.add(n)
    db.flush()
    _record(db, meta, ctx, n, "catalogue.created")
    db.commit()
    return _detail(n, rc, ctx)


@router.delete("/{catalogue_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(catalogue_id: str, db: DbDep, ctx: ManageCtx, meta: MetaDep) -> None:
    c, _ = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)  # kept as the record of what was sold on it
    if c.status == "active":
        raise _bad("Take the catalogue off sale before deleting it.")
    if n := promo_esims.bundles_out(db, [b.id for b in c.bundles]):
        raise _bad(f"Its plans are on {n} promotional eSIM(s) still with a brand. Take those back"
                   " first.")  # fmt: skip
    _record(db, meta, ctx, c, "catalogue.deleted", _snap(c))
    db.delete(c)
    db.commit()


# ---------------------------------------------------------------- kill


class KillShop(BaseModel):
    name: str
    open: bool  # open to customers now
    catalogues_left: int  # the account's other catalogues still on sale


class KillImpact(BaseModel):
    """What killing a catalogue does, shown before the firm confirmation."""

    name: str
    status: str
    on_sale: bool
    plans: int  # plans on sale in it (bundles switched on)
    countries: list[str]
    # Countries the account would no longer sell anywhere (only when it is on sale now).
    countries_lost: list[str]
    shop: KillShop | None
    # Plans customers already hold from it: they keep working.
    customer_plans: int
    promotions: list[str]  # promotions that name it (they stop applying to it)


class KillIn(BaseModel):
    name: str  # the catalogue's name, typed in
    authorised: bool = False


ENDED_SERVICES = ("cancelled", "expired")


def _kill_impact(db: Session, c: PartnerCatalogue) -> KillImpact:
    on = c.status == "active"
    mine = set(c.countries or [])
    others = [x for x in svc.list_catalogues(db, c.tenant_id)
              if x.status == "active" and x.id != c.id]  # fmt: skip
    still = {i for x in others for i in (x.countries or [])}
    shop = None
    sf = db.get(Storefront, c.tenant_id)
    t = db.get(Tenant, c.tenant_id)
    if sf is not None and t is not None:
        shop = KillShop(name=sf.display_name or t.name, open=shops.is_open(db, shops.Shop(sf, t)),
                        catalogues_left=len(others))  # fmt: skip
    held = db.scalar(select(func.count()).select_from(CustomerService).where(
        CustomerService.catalogue_id == c.id,
        CustomerService.status.not_in(ENDED_SERVICES))) or 0  # fmt: skip
    promos = [p.name for p in db.scalars(select(Promotion).where(
        Promotion.tenant_id == c.tenant_id, Promotion.status != "archived"))
        if c.id in (p.catalogue_ids or [])]  # fmt: skip
    return KillImpact(
        name=c.name, status=c.status, on_sale=on,
        plans=sum(1 for b in c.bundles if b.is_active) if on else 0,
        countries=sorted(mine), countries_lost=sorted(mine - still) if on else [],
        shop=shop if on else None, customer_plans=held, promotions=sorted(promos),
    )  # fmt: skip


@router.get("/{catalogue_id}/kill", response_model=KillImpact)
def kill_impact(catalogue_id: str, db: DbDep, ctx: ManageCtx) -> KillImpact:
    """What killing the catalogue would take offline, for the confirmation."""
    c, _ = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)
    return _kill_impact(db, c)


@router.post("/{catalogue_id}/kill", response_model=CatalogueDetail)
def kill(catalogue_id: str, body: KillIn, db: DbDep, ctx: ManageCtx,
         meta: MetaDep) -> CatalogueDetail:  # fmt: skip
    """Retire the catalogue for good: off sale in the shop, gone from every list but the account's
    Killed section, and view only. Needs the name typed in and the "authorised" tick. Plans
    customers already bought on it keep working."""
    c, t = _catalogue(db, ctx, catalogue_id)
    _not_killed(c)
    if body.name.strip().casefold() != c.name.strip().casefold():
        raise _bad("Type the catalogue's name to kill it.")
    if not body.authorised:
        raise _bad("Confirm you're authorised to kill this catalogue.")
    before = _snap(c)
    impact = _kill_impact(db, c)
    c.status = svc.KILLED
    c.is_popular = c.is_favorite = False
    c.updated_by = ctx.user.email
    db.flush()
    audit.record(
        db, action="catalogue.killed", meta=meta, tenant_id=c.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email,
        entity_type="partner_catalogue", entity_id=c.id,
        before=before, after={**_snap(c), "was_on_sale": impact.on_sale,
                              "customer_plans": impact.customer_plans},
    )  # fmt: skip
    db.commit()
    return _detail(c, _Ctx(db, t), ctx)
