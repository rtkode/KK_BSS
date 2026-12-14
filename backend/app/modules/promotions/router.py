"""Partners > Promotions: promo codes and automatic discounts on an account's own catalogues.

A promotion belongs to a partner, sub-partner or reseller and covers its catalogues on sale, or
the catalogues and single bundles picked (see app/models/promotion.py). The account itself and
every account above it can see and change its promotions; the platform has none.

Every view of a promotion shows what it does to each bundle it covers: price, discount, price
after, today's cost from the account's rate card and the margin left. Going live with bundles
sold under cost has to be confirmed.

Viewing needs promo.view; creating, changing, running and deleting need promo.manage.
"""

from __future__ import annotations

import csv
import io
import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import (
    PartnerCatalogue,
    PromoCode,
    PromoRedemption,
    Promotion,
    Tenant,
    TenantStatus,
    TenantType,
)
from app.models.base import utcnow
from app.models.promotion import MAX_SHOP_OFFERS
from app.services import audit, partners
from app.services import catalogues as cat
from app.services import partner_rates as pr
from app.services import promotions as svc
from app.services.media import media_url

router = APIRouter(prefix="/promotions", tags=["promotions"])

ViewCtx = Annotated[SessionContext, Depends(require("promo.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("promo.manage"))]
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
Mode = Literal["code", "unique", "auto"]
Offer = Literal["percent", "amount", "price", "bonus_data"]
State = Literal["draft", "paused", "archived", "scheduled", "expired", "used_up", "live"]


# ---------------------------------------------------------------- shapes


class PromoAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    status: TenantStatus
    parent_name: str | None
    parent_type: str | None = None
    own: bool
    logo_url: str | None = None
    currency: str | None = None
    promotions: int = 0
    live: int = 0
    scheduled: int = 0
    drafts: int = 0
    redemptions: int = 0
    catalogues_on_sale: int = 0


class ShelfBundle(BaseModel):
    id: str
    name: str | None
    service: Literal["data", "full"]
    data_amount: float
    data_unit: Literal["MB", "GB"]
    data_unlimited: bool = False
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int
    price: float | None
    cost: float | None
    is_active: bool


class ShelfCatalogue(BaseModel):
    id: str
    name: str
    status: str
    kind: str
    icon: str | None
    image_url: str | None
    countries: list[str]
    bundles: list[ShelfBundle]


class ItemOut(BaseModel):
    catalogue_id: str
    catalogue_name: str
    bundle_id: str
    bundle_name: str | None
    service: Literal["data", "full"]
    data_amount: float
    data_unit: Literal["MB", "GB"]
    data_unlimited: bool = False
    validity_days: int
    price: float
    discount: float
    final: float
    cost: float | None
    margin: float | None  # % on cost after the promotion
    margin_before: float | None
    extra_mb: float  # bonus data
    below_cost: bool


class Totals(BaseModel):
    bundles: int
    catalogues: int
    below_cost: int
    avg_discount_pct: float | None
    avg_margin: float | None
    avg_margin_before: float | None
    lowest_final: float | None


class PromotionSummary(BaseModel):
    id: str
    tenant_id: uuid.UUID
    name: str
    description: str | None
    badge: str | None
    color: str | None
    mode: Mode
    code: str | None  # the shared code ("code" mode)
    code_prefix: str | None
    codes_total: int
    codes_used: int
    offer: Offer
    value: float
    max_discount: float | None
    min_price: float | None
    scope: Literal["all", "selected"]
    catalogue_ids: list[str]
    bundle_ids: list[str]
    service: Literal["data", "full"] | None
    starts_at: datetime
    ends_at: datetime | None
    weekdays: list[int]
    usage_limit: int | None
    per_customer: int | None
    new_customers: bool
    in_shop: bool  # listed as an offer in the account's shop
    terms: str | None
    usage_count: int
    status: Literal["draft", "active", "paused", "archived"]
    state: State
    totals: Totals
    currency: str | None
    created_by: str | None
    updated_by: str | None
    created_at: datetime
    updated_at: datetime


class Usage(BaseModel):
    redemptions: int
    customers: int
    discount: float
    revenue: float


class CodeOut(BaseModel):
    code: str
    used: int
    max_uses: int | None


class PromotionDetail(PromotionSummary):
    items: list[ItemOut]
    usage: Usage
    codes: list[CodeOut]  # the first 50
    can_manage: bool


class PromotionsOut(BaseModel):
    account: PromoAccount
    currency: str | None
    catalogues: list[ShelfCatalogue]
    promotions: list[PromotionSummary]
    can_manage: bool
    shop_offers_max: int = MAX_SHOP_OFFERS


class PreviewOut(BaseModel):
    items: list[ItemOut]
    totals: Totals
    currency: str | None


class PromotionIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=4000)
    badge: str | None = Field(default=None, max_length=40)
    color: str | None = Field(default=None, max_length=20)
    mode: Mode = "code"
    code: str | None = Field(default=None, max_length=40)
    code_prefix: str | None = Field(default=None, max_length=20)
    code_count: int | None = Field(default=None, ge=1, le=svc.MAX_BATCH)
    offer: Offer = "percent"
    value: float = Field(ge=0, le=1000000)
    max_discount: float | None = Field(default=None, gt=0, le=1000000)
    min_price: float | None = Field(default=None, ge=0, le=1000000)
    scope: Literal["all", "selected"] = "all"
    catalogue_ids: list[str] = Field(default_factory=list, max_length=500)
    bundle_ids: list[str] = Field(default_factory=list, max_length=5000)
    service: Literal["data", "full"] | None = None
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    weekdays: list[int] = Field(default_factory=list, max_length=7)
    usage_limit: int | None = Field(default=None, ge=1, le=100000000)
    per_customer: int | None = Field(default=None, ge=1, le=1000)
    new_customers: bool = False
    in_shop: bool = False
    terms: str | None = Field(default=None, max_length=4000)

    @field_validator("name", "description", "badge", "color", "code_prefix", "terms", mode="before")
    @classmethod
    def _strip(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
            return v or None
        return v

    @field_validator("weekdays")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 0 or d > 6 for d in v):
            raise ValueError("Days are 0 (Monday) to 6 (Sunday).")
        return sorted(set(v))


class StatusIn(BaseModel):
    status: Literal["draft", "active", "paused", "archived"]
    confirm_below_cost: bool = False


class CodesIn(BaseModel):
    count: int = Field(ge=1, le=svc.MAX_BATCH)


class QuoteIn(BaseModel):
    code: str | None = Field(default=None, max_length=60)
    bundle_id: str = Field(max_length=36)
    customer_ref: str | None = Field(default=None, max_length=120)
    first_purchase: bool = False


class QuoteOut(BaseModel):
    ok: bool
    reason: str | None
    message: str | None
    promotion_id: str | None
    promotion_name: str | None
    item: ItemOut | None
    currency: str | None


class CodeCheck(BaseModel):
    code: str
    valid: bool
    available: bool


# ---------------------------------------------------------------- helpers


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _promo(db: Session, ctx: SessionContext, pid: str) -> tuple[Promotion, Tenant]:
    p = db.get(Promotion, pid)
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return p, _account(db, ctx, p.tenant_id)


def _item_out(i: svc.Item) -> ItemOut:
    before = cat.markup(i.cost_base, i.price)
    return ItemOut(
        catalogue_id=i.catalogue.id, catalogue_name=i.catalogue.name, bundle_id=i.bundle.id,
        bundle_name=i.bundle.name, service=i.bundle.service,
        data_amount=float(i.bundle.data_amount), data_unit=i.bundle.data_unit,
        data_unlimited=i.bundle.data_unlimited,
        validity_days=i.bundle.validity_days, price=float(i.price), discount=float(i.discount),
        final=float(i.final), cost=_f(i.cost),
        margin=None if i.margin is None else float(i.margin),
        margin_before=None if before is None else float(before),
        extra_mb=float(i.extra_mb), below_cost=i.below_cost,
    )  # fmt: skip


def _totals(rows: list[ItemOut]) -> Totals:
    pct = [r.discount / r.price * 100 for r in rows if r.price > 0]
    m = [r.margin for r in rows if r.margin is not None]
    mb = [r.margin_before for r in rows if r.margin_before is not None]
    return Totals(
        bundles=len(rows), catalogues=len({r.catalogue_id for r in rows}),
        below_cost=sum(1 for r in rows if r.below_cost),
        avg_discount_pct=sum(pct) / len(pct) if pct else None,
        avg_margin=sum(m) / len(m) if m else None,
        avg_margin_before=sum(mb) / len(mb) if mb else None,
        lowest_final=min((r.final for r in rows), default=None),
    )  # fmt: skip


def _summary(p: Promotion, shelf: svc.Shelf, rows: list[ItemOut] | None = None) -> PromotionSummary:
    rows = rows if rows is not None else [_item_out(i) for i in svc.items(p, shelf)]
    shared = p.codes[0].code if p.mode == "code" and p.codes else None
    return PromotionSummary(
        id=p.id, tenant_id=p.tenant_id, name=p.name, description=p.description, badge=p.badge,
        color=p.color, mode=p.mode, code=shared, code_prefix=p.code_prefix,
        codes_total=len(p.codes), codes_used=sum(1 for c in p.codes if c.used > 0),
        offer=p.offer, value=float(p.value), max_discount=_f(p.max_discount),
        min_price=_f(p.min_price), scope=p.scope,
        catalogue_ids=list(p.catalogue_ids or []), bundle_ids=list(p.bundle_ids or []),
        service=p.service, starts_at=p.starts_at, ends_at=p.ends_at,
        weekdays=list(p.weekdays or []), usage_limit=p.usage_limit, per_customer=p.per_customer,
        new_customers=p.new_customers, in_shop=p.in_shop, terms=p.terms,
        usage_count=p.usage_count,
        status=p.status, state=svc.state(p), totals=_totals(rows),
        currency=shelf.currency, created_by=p.created_by, updated_by=p.updated_by,
        created_at=p.created_at, updated_at=p.updated_at,
    )  # fmt: skip


def _usage(db: Session, p: Promotion) -> Usage:
    n, people, disc, paid = db.execute(select(
        func.count(), func.count(func.distinct(PromoRedemption.customer_ref)),
        func.coalesce(func.sum(PromoRedemption.discount), 0),
        func.coalesce(func.sum(PromoRedemption.price - PromoRedemption.discount), 0),
    ).where(PromoRedemption.promotion_id == p.id)).one()  # fmt: skip
    return Usage(redemptions=n, customers=people, discount=float(disc), revenue=float(paid))


def _detail(db: Session, p: Promotion, shelf: svc.Shelf, ctx: SessionContext) -> PromotionDetail:
    rows = [_item_out(i) for i in svc.items(p, shelf)]
    return PromotionDetail(
        **_summary(p, shelf, rows).model_dump(), items=rows, usage=_usage(db, p),
        codes=[CodeOut(code=c.code, used=c.used, max_uses=c.max_uses) for c in p.codes[:50]],
        can_manage="promo.manage" in ctx.permissions,
    )  # fmt: skip


def _snap(p: Promotion) -> dict[str, Any]:
    return {
        "name": p.name, "status": p.status, "mode": p.mode, "offer": p.offer,
        "value": _f(p.value), "max_discount": _f(p.max_discount), "scope": p.scope,
        "catalogues": len(p.catalogue_ids or []), "bundles": len(p.bundle_ids or []),
        "starts_at": p.starts_at.isoformat() if p.starts_at else None,
        "ends_at": p.ends_at.isoformat() if p.ends_at else None,
        "usage_limit": p.usage_limit, "codes": len(p.codes), "in_shop": p.in_shop,
    }  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, p: Promotion, action: str,
            before: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=p.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="promotion", entity_id=p.id,
        before=before, after=_snap(p),
    )  # fmt: skip


def _d(v: float | None) -> Decimal | None:
    return None if v is None else Decimal(str(v)).quantize(cat.SIX)


def _fill(p: Promotion, body: PromotionIn, shelf: svc.Shelf) -> None:
    """Copy the offer, scope and schedule onto a promotion (codes are handled apart)."""
    v = Decimal(str(body.value))
    if body.offer == "percent" and not 0 < v <= 100:
        raise _bad("A percentage off is more than 0 and at most 100.")
    if body.offer == "amount" and v <= 0:
        raise _bad("An amount off is more than 0.")
    if body.offer == "bonus_data" and not 1 <= v <= 1000:
        raise _bad("Bonus data is 1 % to 1000 % more data.")
    if body.color and not COLOR.match(body.color):
        raise _bad("A colour is written #RRGGBB.")
    if body.scope == "selected":
        bundles = shelf.bundles()
        cats = {c.id for c in shelf.catalogues}
        if not body.catalogue_ids and not body.bundle_ids:
            raise _bad("Pick at least one catalogue or bundle.")
        if any(i not in cats for i in body.catalogue_ids) or any(
            i not in bundles for i in body.bundle_ids
        ):
            raise _bad("Pick catalogues and bundles of this account.")
    starts = body.starts_at or p.starts_at or utcnow()
    if body.ends_at is not None and body.ends_at <= starts:
        raise _bad("The end comes after the start.")
    if body.per_customer and body.usage_limit and body.per_customer > body.usage_limit:
        raise _bad("Uses per customer can't be more than uses in all.")
    if body.in_shop and body.mode == "unique":
        raise _bad(
            "Single-use codes are handed out one each, so they can't be offered in the shop: "
            "use one shared code or an automatic discount."
        )

    p.name, p.description, p.badge = body.name, body.description, body.badge
    p.color = body.color
    p.offer, p.value = body.offer, v.quantize(cat.SIX)
    p.max_discount = _d(body.max_discount) if body.offer == "percent" else None
    p.min_price = _d(body.min_price)
    p.scope = body.scope
    sel = body.scope == "selected"
    p.catalogue_ids = list(dict.fromkeys(body.catalogue_ids)) if sel else []
    p.bundle_ids = list(dict.fromkeys(body.bundle_ids)) if sel else []
    p.service = body.service
    p.starts_at, p.ends_at = starts, body.ends_at
    p.weekdays = body.weekdays
    p.usage_limit = body.usage_limit
    p.per_customer = body.per_customer if body.mode != "unique" else None
    p.new_customers = body.new_customers
    p.in_shop = body.in_shop
    p.terms = body.terms


def _codes(db: Session, p: Promotion, body: PromotionIn) -> None:
    if p.usage_count and body.mode != p.mode:
        raise _bad("This promotion has been used: its kind of code can't change.")
    prefix = svc.clean_code(body.code_prefix) or None
    if body.mode == "code":
        code = svc.clean_code(body.code)
        if not svc.CODE.match(code):
            raise _bad("A code is 3 to 40 letters, digits, - or _.")
        if svc.code_taken(db, p.tenant_id, code, p.id if p.id else None):
            raise _bad(f"The code {code} is already used by another promotion of this account.")
        if p.mode == "code" and p.codes:
            p.codes[0].code = code
            del p.codes[1:]
        else:
            p.codes = [PromoCode(tenant_id=p.tenant_id, code=code, max_uses=None, used=0)]
        p.code_prefix = None
    elif body.mode == "unique":
        if prefix and not svc.PREFIX.match(prefix):
            raise _bad("A code prefix is up to 12 letters, digits, - or _.")
        if p.mode != "unique":
            p.codes = []
        p.code_prefix = prefix
        if not p.codes:
            try:
                svc.add_codes(db, p, body.code_count or 100)
            except svc.PromoError as e:
                raise _bad(str(e)) from None
    else:
        p.codes = []
        p.code_prefix = None
    p.mode = body.mode


def _check_shop_slots(db: Session, p: Promotion) -> None:
    """At most MAX_SHOP_OFFERS promotions are offered in the shop at once."""
    if not p.in_shop or p.status != "active":
        return
    if svc.state(p) not in ("live", "scheduled"):
        return
    if svc.shop_offer_slots(db, p.tenant_id, p.id) >= MAX_SHOP_OFFERS:
        raise _bad(
            f"The shop shows at most {MAX_SHOP_OFFERS} offers at once. End, pause or take "
            "another one out of the shop first, or keep this one as a code only."
        )


def _check_live(rows: list[ItemOut], confirm: bool) -> None:
    if not rows:
        raise _bad("This promotion covers no bundle on sale: pick catalogues that are on sale.")
    below = sum(1 for r in rows if r.below_cost)
    if below and not confirm:
        raise HTTPException(status.HTTP_409_CONFLICT, ["below_cost", str(below)])


# ---------------------------------------------------------------- accounts


@router.get("/accounts", response_model=list[PromoAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[PromoAccount]:
    """The accounts whose promotions the caller can see: its own (unless it is the platform)
    and every partner, sub-partner and reseller below it."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = [t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
            if t.type is not TenantType.PLATFORM]  # fmt: skip
    parents = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    tids = [t.id for t in rows] or [uuid.uuid4()]
    stats: dict[uuid.UUID, dict[str, int]] = {}
    for p in db.scalars(select(Promotion).where(Promotion.tenant_id.in_(tids))):
        s = stats.setdefault(p.tenant_id, {"n": 0, "live": 0, "sched": 0, "draft": 0, "used": 0})
        st = svc.state(p)
        s["n"] += 1
        s["live"] += st == "live"
        s["sched"] += st == "scheduled"
        s["draft"] += st == "draft"
        s["used"] += p.usage_count
    on_sale = dict(db.execute(select(PartnerCatalogue.tenant_id, func.count()).where(
        PartnerCatalogue.tenant_id.in_(tids), PartnerCatalogue.status == "active")
        .group_by(PartnerCatalogue.tenant_id)).tuples().all())  # fmt: skip
    cards = pr.active_cards(db, [t.id for t in rows])
    out = []
    for t in rows:
        parent = parents.get(t.parent_id) if t.parent_id else None
        s = stats.get(t.id, {"n": 0, "live": 0, "sched": 0, "draft": 0, "used": 0})
        card = cards.get(t.id)
        out.append(PromoAccount(
            id=t.id, name=t.name, type=t.type.value, status=t.status,
            parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
            parent_type=parent.type.value if parent else None, own=t.id == ctx.user.tenant_id,
            logo_url=media_url(t.logo_file), currency=card.currency if card else None,
            promotions=s["n"], live=s["live"], scheduled=s["sched"], drafts=s["draft"],
            redemptions=s["used"], catalogues_on_sale=on_sale.get(t.id, 0),
        ))  # fmt: skip
    out.sort(key=lambda a: (not a.own, a.name.lower()))
    return out


def _shelf_out(shelf: svc.Shelf) -> list[ShelfCatalogue]:
    return [
        ShelfCatalogue(
            id=c.id, name=c.name, status=c.status, kind=c.kind, icon=c.icon,
            image_url=c.image_url, countries=list(c.countries or []),
            bundles=[ShelfBundle(
                id=b.id, name=b.name, service=b.service,
                data_amount=float(b.data_amount), data_unit=b.data_unit,
                data_unlimited=b.data_unlimited,
                voice_minutes=b.voice_minutes, sms_count=b.sms_count,
                validity_days=b.validity_days, price=_f(b.price), cost=_f(shelf.cost(c, b)),
                is_active=b.is_active,
            ) for b in c.bundles],
        )
        for c in shelf.catalogues
    ]  # fmt: skip


@router.get("", response_model=PromotionsOut)
def list_all(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> PromotionsOut:
    t = _account(db, ctx, tenant_id)
    shelf = svc.Shelf.load(db, t.id)
    rows = list(db.scalars(select(Promotion).where(Promotion.tenant_id == t.id)
                           .order_by(Promotion.created_at.desc())))  # fmt: skip
    parent = db.get(Tenant, t.parent_id) if t.parent_id else None
    return PromotionsOut(
        account=PromoAccount(
            id=t.id, name=t.name, type=t.type.value, status=t.status,
            parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
            parent_type=parent.type.value if parent else None, own=t.id == ctx.user.tenant_id,
            logo_url=media_url(t.logo_file), currency=shelf.currency, promotions=len(rows),
        ),
        currency=shelf.currency, catalogues=_shelf_out(shelf),
        promotions=[_summary(p, shelf) for p in rows],
        can_manage="promo.manage" in ctx.permissions,
    )  # fmt: skip


@router.get("/check-code", response_model=CodeCheck)
def check_code(
    db: DbDep, ctx: ViewCtx, code: Annotated[str, Query(max_length=60)],
    tenant_id: uuid.UUID | None = None, promotion_id: str | None = None,
) -> CodeCheck:  # fmt: skip
    """Is this code well formed and free in the account (for the editor, as you type)?"""
    t = _account(db, ctx, tenant_id)
    c = svc.clean_code(code)
    ok = bool(svc.CODE.match(c))
    return CodeCheck(
        code=c, valid=ok, available=ok and not svc.code_taken(db, t.id, c, promotion_id)
    )


@router.get("/suggest-code", response_model=CodeCheck)
def suggest_code(
    db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None,
    prefix: Annotated[str, Query(max_length=12)] = "",
) -> CodeCheck:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    p = svc.clean_code(prefix) or None
    if p and not svc.PREFIX.match(p):
        p = None
    for _ in range(20):
        c = svc.short_code(p)
        if not svc.code_taken(db, t.id, c):
            return CodeCheck(code=c, valid=True, available=True)
    raise _bad("Couldn't find a free code; type one.")


@router.post("/preview", response_model=PreviewOut)
def preview(body: PromotionIn, db: DbDep, ctx: ViewCtx,
            tenant_id: uuid.UUID | None = None) -> PreviewOut:  # fmt: skip
    """What a promotion being edited would do to each bundle it covers (nothing is saved)."""
    t = _account(db, ctx, tenant_id)
    shelf = svc.Shelf.load(db, t.id)
    p = Promotion(tenant_id=t.id, mode=body.mode, starts_at=utcnow())
    _fill(p, body, shelf)
    rows = [_item_out(i) for i in svc.items(p, shelf)]
    return PreviewOut(items=rows, totals=_totals(rows), currency=shelf.currency)


@router.post("/quote", response_model=QuoteOut)
def quote(body: QuoteIn, db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> QuoteOut:
    """Try a code on a bundle as a customer would at checkout, now (nothing is recorded)."""
    t = _account(db, ctx, tenant_id)
    q = svc.quote(db, t.id, body.code, body.bundle_id, body.customer_ref, body.first_purchase)
    shelf_currency = svc.Shelf.load(db, t.id).currency
    return QuoteOut(
        ok=q.ok, reason=q.reason, message=svc.REASONS.get(q.reason or ""),
        promotion_id=q.promotion.id if q.promotion else None,
        promotion_name=q.promotion.name if q.promotion else None,
        item=_item_out(q.item) if q.item else None, currency=shelf_currency,
    )  # fmt: skip


# ---------------------------------------------------------------- promotions


@router.post("", response_model=PromotionDetail, status_code=status.HTTP_201_CREATED)
def create(body: PromotionIn, db: DbDep, ctx: ManageCtx, meta: MetaDep,
           tenant_id: uuid.UUID | None = None) -> PromotionDetail:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    shelf = svc.Shelf.load(db, t.id)
    p = Promotion(tenant_id=t.id, status="draft", mode=body.mode, usage_count=0,
                  created_by=ctx.user.email, updated_by=ctx.user.email)  # fmt: skip
    _fill(p, body, shelf)
    p.mode = ""  # so _codes sets the codes up from scratch
    _codes(db, p, body)
    db.add(p)
    db.flush()
    _record(db, meta, ctx, p, "promotion.created")
    db.commit()
    return _detail(db, p, shelf, ctx)


@router.get("/{promotion_id}", response_model=PromotionDetail)
def get_one(promotion_id: str, db: DbDep, ctx: ViewCtx) -> PromotionDetail:
    p, t = _promo(db, ctx, promotion_id)
    return _detail(db, p, svc.Shelf.load(db, t.id), ctx)


@router.put("/{promotion_id}", response_model=PromotionDetail)
def save(promotion_id: str, body: PromotionIn, db: DbDep, ctx: ManageCtx,
         meta: MetaDep) -> PromotionDetail:  # fmt: skip
    p, t = _promo(db, ctx, promotion_id)
    if p.status == "archived":
        raise _bad("An ended promotion can't change; copy it to run it again.")
    shelf = svc.Shelf.load(db, t.id)
    before = _snap(p)
    _fill(p, body, shelf)
    _codes(db, p, body)
    p.updated_by = ctx.user.email
    if p.status == "active":
        _check_live([_item_out(i) for i in svc.items(p, shelf)], confirm=True)
        _check_shop_slots(db, p)
    db.flush()
    _record(db, meta, ctx, p, "promotion.updated", before)
    db.commit()
    return _detail(db, p, shelf, ctx)


@router.post("/{promotion_id}/status", response_model=PromotionDetail)
def set_status(promotion_id: str, body: StatusIn, db: DbDep, ctx: ManageCtx,
               meta: MetaDep) -> PromotionDetail:  # fmt: skip
    """Go live (active), pause, back to draft, or end it for good (archived)."""
    p, t = _promo(db, ctx, promotion_id)
    shelf = svc.Shelf.load(db, t.id)
    before = _snap(p)
    if p.status == "archived":
        raise _bad("An ended promotion can't be started again; copy it instead.")
    if body.status == "active":
        if p.ends_at is not None and p.ends_at <= utcnow():
            raise _bad("This promotion's end date has passed: move it first.")
        _check_live([_item_out(i) for i in svc.items(p, shelf)], body.confirm_below_cost)
    if body.status == "draft" and p.usage_count:
        raise _bad("This promotion has been used: pause or end it instead.")
    p.status = body.status
    p.updated_by = ctx.user.email
    if body.status == "active":
        _check_shop_slots(db, p)
    db.flush()
    _record(db, meta, ctx, p, f"promotion.{body.status}", before)
    db.commit()
    return _detail(db, p, shelf, ctx)


@router.post("/{promotion_id}/codes", response_model=PromotionDetail)
def more_codes(promotion_id: str, body: CodesIn, db: DbDep, ctx: ManageCtx,
               meta: MetaDep) -> PromotionDetail:  # fmt: skip
    """Add a batch of single-use codes to a "unique" promotion."""
    p, t = _promo(db, ctx, promotion_id)
    if p.mode != "unique":
        raise _bad("Only a promotion with single-use codes takes a batch of codes.")
    if p.status == "archived":
        raise _bad("An ended promotion can't change.")
    before = _snap(p)
    try:
        svc.add_codes(db, p, body.count)
    except svc.PromoError as e:
        raise _bad(str(e)) from None
    db.flush()
    _record(db, meta, ctx, p, "promotion.codes_added", before)
    db.commit()
    return _detail(db, p, svc.Shelf.load(db, t.id), ctx)


@router.get("/{promotion_id}/codes.csv")
def download_codes(promotion_id: str, db: DbDep, ctx: ViewCtx, meta: MetaDep) -> Response:
    p, _ = _promo(db, ctx, promotion_id)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["code", "used", "max_uses", "promotion"])
    for c in p.codes:
        w.writerow([c.code, c.used, "" if c.max_uses is None else c.max_uses, p.name])
    audit.record(db, action="promotion.codes_downloaded", meta=meta, tenant_id=p.tenant_id,
                 actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="promotion",
                 entity_id=p.id, before=None, after={"codes": len(p.codes)})  # fmt: skip
    db.commit()
    name = re.sub(r"[^A-Za-z0-9_-]+", "-", p.name).strip("-")[:40] or "promotion"
    disposition = f'attachment; filename="{name}-codes.csv"'
    return Response(buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": disposition})  # fmt: skip


@router.post("/{promotion_id}/copy", response_model=PromotionDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def copy(promotion_id: str, db: DbDep, ctx: ManageCtx, meta: MetaDep) -> PromotionDetail:
    p, t = _promo(db, ctx, promotion_id)
    shelf = svc.Shelf.load(db, t.id)
    n = Promotion(
        tenant_id=p.tenant_id, name=f"{p.name} (copy)"[:120], description=p.description,
        badge=p.badge, color=p.color, mode=p.mode, code_prefix=p.code_prefix, offer=p.offer,
        value=p.value, max_discount=p.max_discount, min_price=p.min_price, scope=p.scope,
        catalogue_ids=list(p.catalogue_ids or []), bundle_ids=list(p.bundle_ids or []),
        service=p.service, starts_at=max(p.starts_at, utcnow()), ends_at=None,
        weekdays=list(p.weekdays or []), usage_limit=p.usage_limit, per_customer=p.per_customer,
        new_customers=p.new_customers, in_shop=p.in_shop, terms=p.terms, usage_count=0,
        status="draft",
        created_by=ctx.user.email, updated_by=ctx.user.email,
    )  # fmt: skip
    if p.mode == "code" and p.codes:
        base = p.codes[0].code[:34]
        for i in range(2, 100):
            c = f"{base}-{i}"
            if not svc.code_taken(db, p.tenant_id, c):
                n.codes = [PromoCode(tenant_id=p.tenant_id, code=c, max_uses=None, used=0)]
                break
    elif p.mode == "unique":
        svc.add_codes(db, n, max(1, min(len(p.codes), 1000)))
    db.add(n)
    db.flush()
    _record(db, meta, ctx, n, "promotion.created")
    db.commit()
    return _detail(db, n, shelf, ctx)


@router.delete("/{promotion_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(promotion_id: str, db: DbDep, ctx: ManageCtx, meta: MetaDep) -> None:
    p, _ = _promo(db, ctx, promotion_id)
    if p.usage_count:
        raise _bad("This promotion has been used, so it is kept: end it instead.")
    if p.status == "active":
        raise _bad("Pause the promotion before deleting it.")
    _record(db, meta, ctx, p, "promotion.deleted", _snap(p))
    db.delete(p)
    db.commit()
