"""The MVNO market in the admin app: packages, roaming, rate cards, SIM stock, plans, rules.

- `mvno.view`      see it all for the caller's account and those below (their own costs only)
- `mvno.packages`  suppliers' packages and roaming costs, loading SIMs (platform only)
- `mvno.rates`     rate cards of accounts below
- `mvno.stock`     SIM stock: give SIMs to accounts below
- `mvno.plans`     the account's own plans, reminders and payment rules

Subscribers and number transfers are in subscribers.py.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, tenant_in_scope
from app.models import (
    MvnoCatalogue,
    MvnoCharge,
    MvnoPackage,
    MvnoPlan,
    MvnoPortRequest,
    MvnoRateCard,
    MvnoRateLine,
    MvnoRoamingRate,
    MvnoSim,
    MvnoSubscription,
    Supplier,
    Tenant,
    TenantProfile,
    TenantType,
)
from app.models.base import utcnow
from app.models.mvno import PORT_OPEN, SUBSCRIPTION_OPEN
from app.services import mvno as svc
from app.services import mvno_import, mvno_sims, mvno_usage, partners
from app.services import sim_inventory as inv
from app.services.supplier_rates import RateFileError
from app.services.tenants import module_enabled

from .common import (
    PackagesCtx,
    PlansCtx,
    RatesCtx,
    SecretsCtx,
    StockCtx,
    ViewCtx,
    account,
    bad,
    confirm_live,
    is_platform,
    not_found,
    record,
)

router = APIRouter(prefix="/mvno", tags=["mvno"])
MAX_FILE = 10 * 1024 * 1024
PAGE = 50
Margin = Literal["percent", "amount", "price"]


class MvnoAllowance(BaseModel):
    data_mb: int | None = Field(None, ge=0)
    data_unlimited: bool = False
    voice_minutes: int | None = Field(None, ge=0)
    voice_unlimited: bool = False
    sms_count: int | None = Field(None, ge=0)
    sms_unlimited: bool = False


# ---------------------------------------------------------------- overview


class MvnoMoneyLine(BaseModel):
    currency: str
    revenue: float
    cost: float
    profit: float
    bills: int


class MvnoAttention(BaseModel):
    key: str
    count: int


class MvnoAccount(BaseModel):
    id: uuid.UUID
    name: str
    own: bool
    rate_card: str | None
    plans: str | None
    active: int
    subscribers: int
    plans_on_sale: int


class MvnoOverview(BaseModel):
    tenant_id: uuid.UUID
    name: str
    platform: bool
    counts: dict[str, int]
    active: int
    recurring: list[MvnoMoneyLine]
    month: list[MvnoMoneyLine]
    test_bills: int
    attention: list[MvnoAttention]
    renewals_7d: int
    free_sims: dict[str, int]
    packages: int
    suppliers: int
    rate_card: str | None
    plans: str | None
    plans_on_sale: int
    accounts: list[MvnoAccount]


def _share(chain: list[dict[str, Any]], tenant_id: str) -> tuple[Decimal, Decimal]:
    for x in chain or []:
        if x["tenant_id"] == tenant_id:
            return Decimal(x["gets"]), Decimal(x["cost"])
    return Decimal(0), Decimal(0)


def _money(
    rows: list[tuple[str, list[dict[str, Any]], int]], tenant_id: str
) -> list[MvnoMoneyLine]:
    out: dict[str, list[Decimal]] = {}
    n: dict[str, int] = {}
    for cur, chain, term in rows:
        got, cost = _share(chain, tenant_id)
        t = out.setdefault(cur, [Decimal(0), Decimal(0)])
        t[0] += got / term
        t[1] += cost / term
        n[cur] = n.get(cur, 0) + 1
    return [MvnoMoneyLine(currency=c, revenue=round(float(v[0]), 2), cost=round(float(v[1]), 2),
                      profit=round(float(v[0] - v[1]), 2), bills=n[c])
            for c, v in sorted(out.items())]  # fmt: skip


@router.get("/overview", response_model=MvnoOverview)
def overview(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> MvnoOverview:
    """An account's MVNO business, with everything below it: what comes in and what it costs is
    the account's own share of each sale."""
    t = account(db, ctx, tenant_id)
    ids = partners.descendants(db, t.id)
    by = svc.subscriber_counts(db, ids)
    counts: dict[str, int] = {}
    for c in by.values():
        for k, v in c.items():
            counts[k] = counts.get(k, 0) + v
    now = utcnow()
    month = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    me = str(t.id)
    live = db.execute(select(MvnoCharge.currency, MvnoCharge.chain).where(
        MvnoCharge.tenant_id.in_(ids), MvnoCharge.status == "paid", MvnoCharge.mode == "live",
        MvnoCharge.paid_at >= month)).all()  # fmt: skip
    tests = db.scalar(select(func.count()).select_from(MvnoCharge).where(
        MvnoCharge.tenant_id.in_(ids), MvnoCharge.status == "paid", MvnoCharge.mode == "test",
        MvnoCharge.paid_at >= month)) or 0  # fmt: skip
    running = db.execute(select(
        MvnoSubscription.currency, MvnoSubscription.chain, MvnoSubscription.term
    ).where(MvnoSubscription.tenant_id.in_(ids), MvnoSubscription.mode == "live",
            MvnoSubscription.status.in_(("active", "past_due")),
            MvnoSubscription.cancel_at_end.is_(False))).all()  # fmt: skip
    ports = db.scalar(select(func.count()).select_from(MvnoPortRequest).join(
        MvnoSubscription, MvnoSubscription.id == MvnoPortRequest.subscription_id
    ).where(MvnoPortRequest.tenant_id.in_(ids), MvnoPortRequest.status.in_(PORT_OPEN),
            MvnoSubscription.status != "pending_payment")) or 0  # fmt: skip
    soon = db.scalar(select(func.count()).select_from(MvnoSubscription).where(
        MvnoSubscription.tenant_id.in_(ids), MvnoSubscription.status == "active",
        MvnoSubscription.period_end <= now + timedelta(days=7))) or 0  # fmt: skip
    platform = t.type is TenantType.PLATFORM
    card = db.get(MvnoRateCard, t.id)
    cat = db.get(MvnoCatalogue, t.id)
    drift = len(svc.plan_drift(db, t))
    kids = [
        x
        for x in db.scalars(select(Tenant).where(Tenant.parent_id == t.id).order_by(Tenant.name))
        if x.id in ids and svc.is_mvno(db, x)
    ]
    stale = sum(1 for k in kids if svc.card_drift(db, k))
    attention = [MvnoAttention(key=k, count=n) for k, n in (
        ("awaiting_sim", counts.get("awaiting_sim", 0)), ("shipping", counts.get("shipping", 0)),
        ("pending_kyc", counts.get("pending_kyc", 0)), ("past_due", counts.get("past_due", 0)),
        ("suspended", counts.get("suspended", 0)), ("ports", ports), ("plan_costs", drift),
        ("card_costs", stale),
    ) if n]  # fmt: skip
    stock = select(MvnoSim.form, func.count()).where(MvnoSim.status == "available")
    if not platform:
        stock = stock.where(MvnoSim.partner_id.in_(ids))
    free = {"esim": 0, "psim": 0, **dict(db.execute(stock.group_by(MvnoSim.form)).tuples().all())}
    accounts = [_account_row(db, x, by, x.id == t.id) for x in [t, *kids]]
    usable = {s.id for s in svc.suppliers_for(db, t)}
    n_packages = db.scalar(select(func.count()).select_from(MvnoPackage).where(
        MvnoPackage.active.is_(True), MvnoPackage.supplier_id.in_(usable or {"-"})
    )) or 0  # fmt: skip
    return MvnoOverview(
        tenant_id=t.id, name=t.name, platform=platform, counts=counts,
        active=counts.get("active", 0) + counts.get("past_due", 0),
        recurring=_money([(c, ch, term) for c, ch, term in running], me),
        month=_money([(c, ch, 1) for c, ch in live], me), test_bills=tests, attention=attention,
        renewals_7d=soon, free_sims=free, packages=n_packages, suppliers=len(usable),
        rate_card=card.status if card else None, plans=cat.status if cat else None,
        plans_on_sale=len(svc.offers(db, t)), accounts=accounts,
    )  # fmt: skip


def _account_row(db: Session, t: Tenant, by: dict[uuid.UUID, dict[str, int]],
                 own: bool) -> MvnoAccount:  # fmt: skip
    card = db.get(MvnoRateCard, t.id)
    cat = db.get(MvnoCatalogue, t.id)
    c = by.get(t.id, {})
    return MvnoAccount(
        id=t.id, name=t.name, own=own, rate_card=card.status if card else None,
        plans=cat.status if cat else None, active=c.get("active", 0) + c.get("past_due", 0),
        subscribers=sum(c.get(s, 0) for s in SUBSCRIPTION_OPEN),
        plans_on_sale=len(svc.offers(db, t)) if cat and cat.status == "live" else 0,
    )  # fmt: skip


# ---------------------------------------------------------------- packages


class MvnoPackageIn(MvnoAllowance):
    supplier_id: str = Field(max_length=36)
    code: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=120)
    # The supplier's operating country; left empty, it is filled in.
    countries: list[str] = Field(default_factory=list, max_length=260)
    region_name: str | None = Field(None, max_length=80)
    currency: str = Field(min_length=3, max_length=3)
    costs: dict[Literal["1", "3", "6", "12"], str | float | None]
    active: bool = True
    confirm_live: bool = False


class MvnoPackageOut(MvnoAllowance):
    id: str
    supplier_id: str
    supplier_name: str
    code: str
    name: str
    countries: list[str]
    region_name: str | None
    currency: str
    costs: dict[str, str]
    active: bool
    allowance: str
    on_cards: int
    subscribers: int


class MvnoSupplier(BaseModel):
    id: str
    name: str
    currency: str | None
    # The country it operates in: all its packages are for it.
    country: str | None
    packages: int
    roaming: int
    roaming_currency: str | None


class MvnoPackagesOut(BaseModel):
    suppliers: list[MvnoSupplier]
    packages: list[MvnoPackageOut]


def _package(p: MvnoPackage, supplier: str, cards: int, subs: int) -> MvnoPackageOut:
    return MvnoPackageOut(
        id=p.id, supplier_id=p.supplier_id, supplier_name=supplier, code=p.code, name=p.name,
        currency=p.currency, costs=p.costs, active=p.active,
        allowance=svc.allowance_text(svc.plan_facts(p)), on_cards=cards, subscribers=subs,
        **svc.plan_facts(p),
    )  # fmt: skip


@router.get("/packages", response_model=MvnoPackagesOut)
def packages(db: DbDep, ctx: PackagesCtx) -> MvnoPackagesOut:
    sup = {s.id: s for s in db.scalars(select(Supplier).order_by(Supplier.name))
           if "local" in (s.supply_types or [])}  # fmt: skip
    rows = list(db.scalars(select(MvnoPackage).order_by(MvnoPackage.name)))
    cards = dict(db.execute(select(
        MvnoRateLine.package_id, func.count(func.distinct(MvnoRateLine.tenant_id))
    ).group_by(MvnoRateLine.package_id)).tuples().all())  # fmt: skip
    subs = dict(db.execute(select(MvnoSubscription.package_id, func.count()).where(
        MvnoSubscription.status.in_(SUBSCRIPTION_OPEN)
    ).group_by(MvnoSubscription.package_id)).tuples().all())  # fmt: skip
    roaming: dict[str, tuple[int, str]] = {
        sid: (n, cur) for sid, n, cur in db.execute(select(
            MvnoRoamingRate.supplier_id, func.count(), func.max(MvnoRoamingRate.currency)
        ).group_by(MvnoRoamingRate.supplier_id)).tuples()
    }  # fmt: skip
    return MvnoPackagesOut(
        suppliers=[MvnoSupplier(
            id=s.id, name=s.name, currency=getattr(s, "currency", None), country=s.mvno_country,
            packages=sum(1 for p in rows if p.supplier_id == s.id),
            roaming=roaming.get(s.id, (0, ""))[0], roaming_currency=roaming.get(s.id, (0, None))[1],
        ) for s in sup.values()
            if s.status in ("active", "draft") or any(p.supplier_id == s.id for p in rows)],
        packages=[_package(p, sup[p.supplier_id].name if p.supplier_id in sup else "",
                           cards.get(p.id, 0), subs.get(p.id, 0)) for p in rows],
    )  # fmt: skip


def _save_package(
    db: Session, p: MvnoPackage, body: MvnoPackageIn, ctx: SessionContext
) -> MvnoPackageOut:
    try:
        svc.save_package(db, p, body.model_dump(), ctx.user.email)
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    db.add(p)
    db.flush()
    s = db.get(Supplier, p.supplier_id)
    return _package(p, s.name if s else "", 0, 0)


@router.post("/packages", response_model=MvnoPackageOut, status_code=status.HTTP_201_CREATED)
def add_package(body: MvnoPackageIn, db: DbDep, meta: MetaDep, ctx: PackagesCtx) -> MvnoPackageOut:
    with db.no_autoflush:
        p = MvnoPackage(id=str(uuid.uuid4()), supplier_id=body.supplier_id)
        out = _save_package(db, p, body, ctx)
    record(db, meta, ctx, "mvno.package_added", "mvno_package", p.id,
           after={"name": p.name, "code": p.code, "costs": p.costs})  # fmt: skip
    return out


@router.put("/packages/{package_id}", response_model=MvnoPackageOut)
def change_package(package_id: str, body: MvnoPackageIn, db: DbDep, meta: MetaDep,
                   ctx: PackagesCtx) -> MvnoPackageOut:  # fmt: skip
    """Change a package. Partners' rate cards keep their prices and are told the cost moved."""
    p = db.get(MvnoPackage, package_id[:36])
    if p is None:
        raise not_found()
    used = db.scalar(select(MvnoRateLine.id).where(MvnoRateLine.package_id == p.id).limit(1)) or \
        db.scalar(select(MvnoPlan.id).where(MvnoPlan.package_id == p.id).limit(1))  # fmt: skip
    if used and body.supplier_id != p.supplier_id:
        raise bad("A package in use stays with its supplier. Make a new one instead.")
    before = {"name": p.name, "costs": p.costs, "active": p.active, **svc.plan_facts(p)}
    confirm_live(body.confirm_live, bool(used), "active")
    p.supplier_id = body.supplier_id
    out = _save_package(db, p, body, ctx)
    record(db, meta, ctx, "mvno.package_changed", "mvno_package", p.id, before,
           {"name": p.name, "costs": p.costs, "active": p.active, **svc.plan_facts(p)})  # fmt: skip
    return out


@router.delete("/packages/{package_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_package(package_id: str, db: DbDep, meta: MetaDep, ctx: PackagesCtx) -> None:
    p = db.get(MvnoPackage, package_id[:36])
    if p is None:
        raise not_found()
    for used in (MvnoRateLine.package_id, MvnoPlan.package_id, MvnoSubscription.package_id):
        if db.scalar(select(used).where(used == p.id).limit(1)):
            raise bad("This package is in use. Switch it off instead: nobody can buy it then.")
    record(db, meta, ctx, "mvno.package_deleted", "mvno_package", p.id, {"name": p.name})
    db.delete(p)


class MvnoRoamingRow(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    data_mb: str | float | None = None
    call_out: str | float | None = None
    call_in: str | float | None = None
    sms: str | float | None = None


class MvnoRoamingIn(BaseModel):
    currency: str = Field(min_length=3, max_length=3)
    rows: list[MvnoRoamingRow] = Field(max_length=260)
    confirm_live: bool = False


class MvnoRoamingOut(BaseModel):
    supplier_id: str
    currency: str | None
    rows: list[MvnoRoamingRow]


def _roaming(db: Session, supplier_id: str) -> MvnoRoamingOut:
    rows = list(db.scalars(select(MvnoRoamingRate).where(
        MvnoRoamingRate.supplier_id == supplier_id
    ).order_by(MvnoRoamingRate.country_iso2)))  # fmt: skip
    return MvnoRoamingOut(
        supplier_id=supplier_id, currency=rows[0].currency if rows else None,
        rows=[MvnoRoamingRow(country_iso2=r.country_iso2, **{
            k: float(getattr(r, k)) if getattr(r, k) is not None else None
            for k in svc.ROAMING_KINDS}) for r in rows],
    )  # fmt: skip


@router.get("/suppliers/{supplier_id}/roaming", response_model=MvnoRoamingOut)
def roaming(supplier_id: str, db: DbDep, ctx: PackagesCtx) -> MvnoRoamingOut:
    return _roaming(db, supplier_id[:36])


@router.put("/suppliers/{supplier_id}/roaming", response_model=MvnoRoamingOut)
def save_roaming(supplier_id: str, body: MvnoRoamingIn, db: DbDep, meta: MetaDep,
                 ctx: PackagesCtx) -> MvnoRoamingOut:  # fmt: skip
    """Replace what a supplier charges for use abroad. Partners and shops pay the new rates,
    with their margins, at once."""
    s = db.get(Supplier, supplier_id[:36])
    if s is None or "local" not in (s.supply_types or []):
        raise not_found()
    have = db.scalar(select(MvnoRoamingRate.id).where(MvnoRoamingRate.supplier_id == s.id).limit(1))
    confirm_live(body.confirm_live, have is not None, "active")
    try:
        n = svc.save_roaming(db, s.id, body.currency, [r.model_dump() for r in body.rows])
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.roaming_saved", "supplier", s.id,
           after={"countries": n, "currency": body.currency})  # fmt: skip
    # Use abroad that had no rate until now goes on the subscribers' next bills.
    mvno_usage.price_supplier(db, s.id)
    return _roaming(db, s.id)


# ---------------------------------------------------------------- a price list from a file


class MvnoListPackage(MvnoAllowance):
    line: int
    code: str
    name: str
    allowance: str
    currency: str
    costs: dict[str, str]
    action: Literal["new", "change", "same"]
    used: bool
    errors: list[str]


class MvnoListRoaming(BaseModel):
    line: int
    country_iso2: str | None
    country: str
    currency: str
    data_mb: float | None
    call_out: float | None
    call_in: float | None
    sms: float | None
    action: Literal["new", "change", "same"]
    errors: list[str]


class MvnoPriceListOut(BaseModel):
    packages: list[MvnoListPackage]
    roaming: list[MvnoListRoaming]
    good: int
    wrong: int
    changes: int  # good rows that add or change something
    live: bool  # partners already pay for something it changes
    saved: bool


@router.post("/suppliers/{supplier_id}/import", response_model=MvnoPriceListOut)
def import_price_list(supplier_id: str, db: DbDep, meta: MetaDep, ctx: PackagesCtx,
                      file: Annotated[UploadFile, File()],
                      apply: Annotated[bool, Form()] = False,
                      skip_errors: Annotated[bool, Form()] = False,
                      confirmed: Annotated[bool, Form(alias="confirm_live")] = False,
                      ) -> MvnoPriceListOut:  # fmt: skip
    """Check a file with a supplier's packages and roaming rates and, with `apply`, save it."""
    s = db.get(Supplier, supplier_id[:36])
    if s is None or "local" not in (s.supply_types or []):
        raise not_found()
    data = file.file.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise bad("The file is larger than 10 MB.")
    try:
        pl = mvno_import.read(db, s, file.filename or "", data, ctx.user.email)
    except RateFileError as e:
        raise bad(e) from None
    has_roaming = (
        db.scalar(select(MvnoRoamingRate.id).where(MvnoRoamingRate.supplier_id == s.id).limit(1))
        is not None
    )
    live = pl.live_with(has_roaming)
    out = MvnoPriceListOut(
        packages=[MvnoListPackage(
            line=r.line, code=r.raw["code"], name=r.raw["name"],
            allowance=svc.allowance_text(r.raw), currency=r.raw["currency"].upper(),
            costs=r.raw["costs"], action=r.action, used=r.used, errors=r.errors,
            **{k: r.raw[k] for k in MvnoAllowance.model_fields}) for r in pl.packages],
        roaming=[MvnoListRoaming(
            line=r.line, country_iso2=r.iso, country=r.country, currency=r.currency,
            action=r.action, errors=r.errors,
            **{k: float(v) if (v := r.rates.get(k)) is not None else None
               for k in svc.ROAMING_KINDS}) for r in pl.roaming],
        good=len(pl.packages) + len(pl.roaming) - pl.wrong, wrong=pl.wrong,
        changes=pl.changes, live=live, saved=False,
    )  # fmt: skip
    if not apply:
        return out
    if pl.wrong and not skip_errors:
        raise bad(f"{pl.wrong} rows have problems. Fix them, or import the rest without them.")
    if not pl.changes:
        raise bad("There is nothing new in this file.")
    confirm_live(confirmed, live, "active")
    try:
        packages, countries = mvno_import.save(db, s, pl, ctx.user.email)
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.price_list_imported", "supplier", s.id,
           after={"file": (file.filename or "")[:200], "packages": packages,
                  "roaming_countries": countries})  # fmt: skip
    if countries:
        mvno_usage.price_supplier(db, s.id)
    return out.model_copy(update={"saved": True})


@router.get("/price-list/template")
def price_list_template(ctx: PackagesCtx) -> Response:
    return Response(mvno_import.template(), headers={
        "content-disposition": 'attachment; filename="mvno-price-list.xlsx"'},
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")  # fmt: skip


# ---------------------------------------------------------------- partners' rate cards


class MvnoDrift(BaseModel):
    package_id: str
    name: str
    term: int
    was: str
    now: str | None
    price: str


class MvnoCardRow(BaseModel):
    tenant_id: uuid.UUID
    name: str
    status: str | None
    currency: str | None
    packages: int
    margin: float | None
    drift: int
    module_on: bool
    subscribers: int


class MvnoCardLine(BaseModel):
    package_id: str
    term: int
    cost: str
    margin_type: str
    margin_value: str
    price: str


class MvnoOfferTerm(BaseModel):
    term: int
    cost: str


class MvnoOfferPackage(MvnoAllowance):
    id: str
    name: str
    code: str
    supplier_name: str | None
    countries: list[str]
    region_name: str | None
    currency: str
    allowance: str
    terms: list[MvnoOfferTerm]


class MvnoCardOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    parent_name: str
    status: str | None
    currency: str | None
    default_currency: str | None
    roaming_margin: float
    lines: list[MvnoCardLine]
    drift: list[MvnoDrift]
    packages: list[MvnoOfferPackage]
    suppliers_assigned: int
    updated_at: datetime | None
    updated_by: str | None
    can_edit: bool


class MvnoCardLineIn(BaseModel):
    package_id: str = Field(max_length=36)
    term: Literal[1, 3, 6, 12]
    margin_type: Margin
    margin_value: str | float


class MvnoCardIn(BaseModel):
    currency: str = Field(min_length=3, max_length=3)
    status: Literal["draft", "active"]
    roaming_margin: float = Field(0, ge=0, le=1000)
    lines: list[MvnoCardLineIn] = Field(max_length=4000)
    confirm_live: bool = False


def _offer_packages(db: Session, book: svc.Book, t: Tenant, show_supplier: bool,
                    ) -> list[MvnoOfferPackage]:  # fmt: skip
    """Packages `book`'s account can sell on to `t` (or in its own shop), with what it pays."""
    mine = {s.id: s.name for s in svc.suppliers_for(db, t)}
    out = []
    for p in sorted(book.packages.values(), key=lambda p: p.name):
        if p.supplier_id not in mine:
            continue
        terms = [MvnoOfferTerm(term=term, cost=str(c)) for term in (1, 3, 6, 12)
                 if (c := book.cost(p.id, term)) is not None]  # fmt: skip
        if terms:
            out.append(MvnoOfferPackage(
                id=p.id, name=p.name, code=p.code, currency=p.currency, terms=terms,
                supplier_name=mine[p.supplier_id] if show_supplier else None,
                allowance=svc.allowance_text(svc.plan_facts(p)), **svc.plan_facts(p),
            ))  # fmt: skip
    return out


@router.get("/rate-cards", response_model=list[MvnoCardRow])
def rate_cards(db: DbDep, ctx: RatesCtx) -> list[MvnoCardRow]:
    """The MVNO partners right below the caller, and the state of their cards."""
    ids = set(partners.descendants(db, ctx.user.tenant_id, include_self=False))
    kids = [t for t in db.scalars(select(Tenant).where(
        Tenant.parent_id == ctx.user.tenant_id, Tenant.type == TenantType.PARTNER
    ).order_by(Tenant.name)) if t.id in ids and svc.is_mvno(db, t)]  # fmt: skip
    by = svc.subscriber_counts(db, [t.id for t in kids])
    out = []
    for t in kids:
        card = db.get(MvnoRateCard, t.id)
        lines = list(db.scalars(select(MvnoRateLine).where(MvnoRateLine.tenant_id == t.id)))
        cost = sum((Decimal(x.cost) for x in lines), Decimal(0))
        price = sum((Decimal(x.price) for x in lines), Decimal(0))
        out.append(MvnoCardRow(
            tenant_id=t.id, name=t.name, status=card.status if card else None,
            currency=card.currency if card else None, packages=len({x.package_id for x in lines}),
            margin=round(float((price - cost) / price * 100), 1) if price else None,
            drift=len(svc.card_drift(db, t)) if card else 0, module_on=svc.on(db, t),
            subscribers=sum(by.get(t.id, {}).get(s, 0) for s in SUBSCRIPTION_OPEN),
        ))  # fmt: skip
    return out


def _card(db: Session, ctx: SessionContext, t: Tenant) -> MvnoCardOut:
    card = db.get(MvnoRateCard, t.id)
    lines = db.scalars(select(MvnoRateLine).where(MvnoRateLine.tenant_id == t.id))
    parent = db.get(Tenant, t.parent_id) if t.parent_id else None
    profile = db.get(TenantProfile, t.id)
    # A partner looking at its own card sees what it pays, not what the account above pays.
    above = parent is not None and t.id != ctx.user.tenant_id
    return MvnoCardOut(
        tenant_id=t.id, name=t.name, parent_name=parent.name if parent else "",
        status=card.status if card else None, currency=card.currency if card else None,
        default_currency=profile.currency if profile else None,
        roaming_margin=float(card.roaming_margin) if card and above else 0,
        lines=[MvnoCardLine(
            package_id=x.package_id, term=x.term, cost=str(x.cost) if above else str(x.price),
            margin_type=x.margin_type if above else "price",
            margin_value=str(x.margin_value) if above else str(x.price), price=str(x.price),
        ) for x in lines],
        drift=[MvnoDrift(**d) for d in svc.card_drift(db, t)] if above else [],
        packages=_offer_packages(db, svc.Book(db, parent) if above and parent else svc.Book(db, t),
                                 t, is_platform(ctx, db)),
        suppliers_assigned=len(svc.suppliers_for(db, t)),
        updated_at=card.updated_at if card else None,
        updated_by=card.updated_by if card and above else None,
        can_edit=above and "mvno.rates" in ctx.permissions,
    )  # fmt: skip


@router.get("/rate-cards/{tenant_id}", response_model=MvnoCardOut)
def rate_card(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> MvnoCardOut:
    t = account(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise not_found()
    return _card(db, ctx, t)


@router.put("/rate-cards/{tenant_id}", response_model=MvnoCardOut)
def save_rate_card(tenant_id: uuid.UUID, body: MvnoCardIn, db: DbDep, meta: MetaDep,
                   ctx: RatesCtx) -> MvnoCardOut:  # fmt: skip
    t = account(db, ctx, tenant_id, below_only=True)
    old = db.get(MvnoRateCard, t.id)
    live = body.status == "active" or (old is not None and old.status == "active")
    confirm_live(body.confirm_live, live, "active")
    before = {"status": old.status, "roaming_margin": str(old.roaming_margin)} if old else None
    try:
        svc.save_rate_card(
            db, t, currency=body.currency, status=body.status, roaming_margin=body.roaming_margin,
            lines=[x.model_dump() for x in body.lines], actor=ctx.user.email,
        )  # fmt: skip
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.rate_card_saved", "tenant", str(t.id), before,
           {"status": body.status, "lines": len(body.lines),
            "roaming_margin": str(body.roaming_margin)})  # fmt: skip
    return _card(db, ctx, t)


class MvnoConfirmIn(BaseModel):
    confirm_live: bool = False


@router.post("/rate-cards/{tenant_id}/refresh", response_model=MvnoCardOut)
def refresh_rate_card(tenant_id: uuid.UUID, body: MvnoConfirmIn, db: DbDep, meta: MetaDep,
                      ctx: RatesCtx) -> MvnoCardOut:  # fmt: skip
    """Move the card to today's costs with the same margins."""
    t = account(db, ctx, tenant_id, below_only=True)
    old = db.get(MvnoRateCard, t.id)
    confirm_live(body.confirm_live, old is not None and old.status == "active", "active")
    try:
        n = svc.refresh_card(db, t, ctx.user.email)
    except svc.MvnoError as e:
        raise bad(e) from None
    record(db, meta, ctx, "mvno.rate_card_refreshed", "tenant", str(t.id), after={"lines": n})
    return _card(db, ctx, t)


# ---------------------------------------------------------------- the account's plans


class MvnoPriceIn(BaseModel):
    type: Margin
    value: str | float


class MvnoPlanIn(BaseModel):
    id: str | None = Field(None, max_length=36)
    package_id: str = Field(max_length=36)
    name: str = Field(min_length=1, max_length=120)
    tagline: str | None = Field(None, max_length=160)
    popular: bool = False
    active: bool = True
    prices: dict[Literal["1", "3", "6", "12"], MvnoPriceIn]


class MvnoPlansIn(BaseModel):
    status: Literal["draft", "live", "off"]
    currency: str | None = Field(None, max_length=3)
    title: str | None = Field(None, max_length=120)
    intro: str | None = Field(None, max_length=400)
    roaming_margin: float = Field(0, ge=0, le=1000)
    show_roaming: bool = True
    allow_esim: bool = True
    allow_psim: bool = False
    allow_port_in: bool = True
    plans: list[MvnoPlanIn] = Field(max_length=200)
    confirm_live: bool = False


class MvnoPlanPrice(BaseModel):
    cost: str
    type: str
    value: str
    price: str


class MvnoPlanOut(BaseModel):
    id: str
    package_id: str
    name: str
    tagline: str | None
    popular: bool
    active: bool
    prices: dict[str, MvnoPlanPrice]
    on_sale: bool
    subscribers: int


class MvnoRoamingPrice(BaseModel):
    country_iso2: str
    data_mb: float | None
    call_out: float | None
    call_in: float | None
    sms: float | None


class MvnoPlansOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    saved: bool
    status: str
    currency: str | None
    currency_fixed: bool
    title: str | None
    intro: str | None
    roaming_margin: float
    show_roaming: bool
    allow_esim: bool
    allow_psim: bool
    allow_port_in: bool
    plans: list[MvnoPlanOut]
    drift: list[MvnoDrift]
    packages: list[MvnoOfferPackage]
    roaming: list[MvnoRoamingPrice]
    free_sims: dict[str, int]
    needs: dict[str, bool]


def _plans(db: Session, ctx: SessionContext, t: Tenant) -> MvnoPlansOut:
    from app.models import Storefront
    from app.services import payments

    book = svc.Book(db, t)
    cat = db.get(MvnoCatalogue, t.id)
    card = book.cards.get(t.id)
    platform = t.type is TenantType.PLATFORM
    profile = db.get(TenantProfile, t.id)
    currency = card.row.currency if card else (cat.currency if cat else None)
    plans = list(db.scalars(select(MvnoPlan).where(MvnoPlan.tenant_id == t.id)
                            .order_by(MvnoPlan.sequence)))  # fmt: skip
    subs = dict(db.execute(select(MvnoSubscription.plan_id, func.count()).where(
        MvnoSubscription.tenant_id == t.id, MvnoSubscription.status.in_(SUBSCRIPTION_OPEN)
    ).group_by(MvnoSubscription.plan_id)).tuples().all())  # fmt: skip
    selling = {o.plan.id for o in svc.offers(db, t, book)}
    suppliers = sorted({book.packages[p.package_id].supplier_id for p in plans
                        if p.package_id in book.packages})  # fmt: skip
    if not suppliers:
        suppliers = [s.id for s in svc.suppliers_for(db, t)][:1]
    abroad: dict[str, MvnoRoamingPrice] = {}
    free = {"esim": 0, "psim": 0}
    for sid in suppliers:
        for k, n in mvno_sims.free(db, t.id, sid).items():
            free[k] += n
        if currency:
            for iso, r in svc.roaming_prices(db, t, sid, currency, 0, book).items():
                abroad.setdefault(iso, MvnoRoamingPrice(country_iso2=iso, **{
                    k: float(v) if v is not None else None for k, v in r.items()}))  # fmt: skip
    sf = db.get(Storefront, t.id)
    return MvnoPlansOut(
        tenant_id=t.id, name=t.name, saved=cat is not None, status=cat.status if cat else "draft",
        currency=currency or (profile.currency if profile else None), currency_fixed=not platform,
        title=cat.title if cat else None, intro=cat.intro if cat else None,
        roaming_margin=float(cat.roaming_margin) if cat else 0,
        show_roaming=cat.show_roaming if cat else True, allow_esim=cat.allow_esim if cat else True,
        allow_psim=cat.allow_psim if cat else False,
        allow_port_in=cat.allow_port_in if cat else True,
        plans=[MvnoPlanOut(
            id=p.id, package_id=p.package_id, name=p.name, tagline=p.tagline, popular=p.popular,
            active=p.active, prices={k: MvnoPlanPrice(**v) for k, v in (p.prices or {}).items()},
            on_sale=p.id in selling, subscribers=subs.get(p.id, 0),
        ) for p in plans],
        drift=[MvnoDrift(**{k: d[k] for k in MvnoDrift.model_fields})
               for d in svc.plan_drift(db, t, book)],
        packages=_offer_packages(db, book, t, is_platform(ctx, db)),
        roaming=sorted(abroad.values(), key=lambda r: r.country_iso2), free_sims=free,
        needs={
            "rate_card": platform or (card is not None and card.row.status == "active"),
            "storefront": bool(sf and sf.enabled),
            "payments": payments.active_gateway(db, t.id) is not None,
            "accounts": module_enabled(db, t.id, "support"),
            "sims": any(free.values()),
        },
    )  # fmt: skip


@router.get("/plans", response_model=MvnoPlansOut)
def plans(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> MvnoPlansOut:
    return _plans(db, ctx, account(db, ctx, tenant_id))


@router.put("/plans", response_model=MvnoPlansOut)
def save_plans(body: MvnoPlansIn, db: DbDep, meta: MetaDep, ctx: PlansCtx,
               tenant_id: uuid.UUID | None = None) -> MvnoPlansOut:  # fmt: skip
    t = account(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM and body.status != "off":
        # The platform sells to partners, on their rate cards; customers buy from a partner.
        raise bad("MVNO plans belong to a partner. Pick the partner whose shop sells them.")
    old = db.get(MvnoCatalogue, t.id)
    live = body.status == "live" or (old is not None and old.status == "live")
    confirm_live(body.confirm_live, live, "live")
    before = {"status": old.status} if old else None
    try:
        svc.save_catalogue(db, t, body.model_dump(), ctx.user.email)
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.plans_saved", "tenant", str(t.id), before,
           {"status": body.status, "plans": len(body.plans)})  # fmt: skip
    return _plans(db, ctx, t)


@router.post("/plans/refresh", response_model=MvnoPlansOut)
def refresh_plans(body: MvnoConfirmIn, db: DbDep, meta: MetaDep, ctx: PlansCtx,
                  tenant_id: uuid.UUID | None = None) -> MvnoPlansOut:  # fmt: skip
    """Move the plans to today's costs with the same margins. Customers already subscribed keep
    their price."""
    t = account(db, ctx, tenant_id)
    old = db.get(MvnoCatalogue, t.id)
    confirm_live(body.confirm_live, old is not None and old.status == "live", "live")
    try:
        n = svc.refresh_plans(db, t)
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.plans_refreshed", "tenant", str(t.id), after={"prices": n})
    return _plans(db, ctx, t)


# ---------------------------------------------------------------- reminders and payment rules


class MvnoRulesIn(BaseModel):
    remind_days: list[int] = Field(max_length=10)
    alert_days: int
    retry_days: list[int] = Field(max_length=10)
    grace_days: int


class MvnoRulesOut(MvnoRulesIn):
    own: bool
    from_account: str | None


def _rules(db: Session, r: svc.Rules) -> MvnoRulesOut:
    src = db.get(Tenant, r.from_tenant_id) if r.from_tenant_id and not r.own else None
    return MvnoRulesOut(remind_days=r.remind_days, alert_days=r.alert_days, retry_days=r.retry_days,
                    grace_days=r.grace_days, own=r.own,
                    from_account=src.name if src else None)  # fmt: skip


@router.get("/rules", response_model=MvnoRulesOut)
def rules(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None) -> MvnoRulesOut:
    return _rules(db, svc.rules_for(db, account(db, ctx, tenant_id).id))


@router.put("/rules", response_model=MvnoRulesOut)
def save_rules(body: MvnoRulesIn, db: DbDep, meta: MetaDep, ctx: PlansCtx,
               tenant_id: uuid.UUID | None = None) -> MvnoRulesOut:  # fmt: skip
    t = account(db, ctx, tenant_id)
    before = svc.rules_for(db, t.id)
    try:
        out = svc.save_rules(db, t.id, actor=ctx.user.email, **body.model_dump())
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.rules_saved", "tenant", str(t.id),
           {k: getattr(before, k) for k in body.model_dump()}, body.model_dump())  # fmt: skip
    return _rules(db, out)


# ---------------------------------------------------------------- SIM stock


class MvnoSimOut(BaseModel):
    id: str
    iccid: str
    msisdn: str | None
    form: str
    status: str
    supplier_name: str | None
    owner_id: uuid.UUID | None
    owner_name: str | None
    batch: str | None
    secrets: list[str]
    subscription_id: str | None
    customer_name: str | None
    created_at: datetime


class MvnoSimHolder(BaseModel):
    id: uuid.UUID | None
    name: str | None
    esim: int
    psim: int
    in_use: int


class MvnoSimsOut(BaseModel):
    items: list[MvnoSimOut]
    total: int
    counts: dict[str, int]
    holders: list[MvnoSimHolder]
    partners: list[dict[str, str]]
    suppliers: list[dict[str, str]]
    can_load: bool


def _sim_scope(db: Session, ctx: SessionContext) -> Any:
    """The SIMs an account sees: its own and those below; the platform sees all."""
    if is_platform(ctx, db):
        limited = partners.descendants(db, ctx.user.tenant_id)
        return or_(MvnoSim.partner_id.is_(None), MvnoSim.partner_id.in_(limited))
    return MvnoSim.partner_id.in_(partners.descendants(db, ctx.user.tenant_id))


@router.get("/sims", response_model=MvnoSimsOut)
def sims(db: DbDep, ctx: StockCtx, q: Annotated[str | None, Query(max_length=40)] = None,
         state: Annotated[str | None, Query(max_length=12)] = None,
         form: Literal["esim", "psim"] | None = None, owner: str | None = None,
         page: Annotated[int, Query(ge=1)] = 1) -> MvnoSimsOut:  # fmt: skip
    platform = is_platform(ctx, db)
    scope = _sim_scope(db, ctx)
    stmt = select(MvnoSim).where(scope)
    if q and (term := q.strip().replace(" ", "")):
        esc = term.replace("%", r"\%").replace("_", r"\_")
        stmt = stmt.where(or_(MvnoSim.iccid.like(f"%{esc}%"), MvnoSim.msisdn.like(f"%{esc}%"),
                              MvnoSim.batch.like(f"%{esc}%")))  # fmt: skip
    if state:
        stmt = stmt.where(MvnoSim.status == state)
    if form:
        stmt = stmt.where(MvnoSim.form == form)
    if owner == "main":
        stmt = stmt.where(MvnoSim.partner_id.is_(None))
    elif owner:
        try:
            stmt = stmt.where(MvnoSim.partner_id == uuid.UUID(owner))
        except ValueError:
            raise bad("Unknown account.") from None
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(MvnoSim.created_at.desc(), MvnoSim.iccid)
                           .limit(PAGE).offset((page - 1) * PAGE)))  # fmt: skip
    counts = dict(db.execute(select(MvnoSim.status, func.count()).where(scope)
                             .group_by(MvnoSim.status)).tuples().all())  # fmt: skip
    held: dict[uuid.UUID | None, dict[str, int]] = {}
    for pid, st, fm, n in db.execute(select(
        MvnoSim.partner_id, MvnoSim.status, MvnoSim.form, func.count()
    ).where(scope).group_by(MvnoSim.partner_id, MvnoSim.status, MvnoSim.form)):  # fmt: skip
        h = held.setdefault(pid, {"esim": 0, "psim": 0, "in_use": 0})
        h[fm if st == "available" else "in_use"] += n
    below = [t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_(partners.descendants(db, ctx.user.tenant_id))).order_by(Tenant.name))
        if t.type is not TenantType.RESELLER and svc.is_mvno(db, t)]  # fmt: skip
    names: dict[uuid.UUID | None, str] = {t.id: t.name for t in below}
    for pid in held:
        if pid is not None and pid not in names and (x := db.get(Tenant, pid)):
            names[pid] = x.name
    sup = {s.id: s for s in db.scalars(select(Supplier))}
    from app.models import Customer

    owners_of = {r[0]: r for r in db.execute(
        select(MvnoSubscription.sim_id, MvnoSubscription.id, Customer)
        .join(Customer, Customer.id == MvnoSubscription.customer_id)
        .where(MvnoSubscription.sim_id.in_([r.id for r in rows] or ["-"]))
        .order_by(MvnoSubscription.created_at)
    )}  # fmt: skip
    return MvnoSimsOut(
        items=[MvnoSimOut(
            id=r.id, iccid=r.iccid, msisdn=r.msisdn, form=r.form, status=r.status,
            supplier_name=sup[r.supplier_id].name if platform and r.supplier_id in sup else None,
            owner_id=r.partner_id, owner_name=names.get(r.partner_id), batch=r.batch,
            secrets=r.secret_fields or [], created_at=r.created_at,
            subscription_id=owners_of[r.id][1] if r.id in owners_of else None,
            customer_name=(owners_of[r.id][2].full_name or owners_of[r.id][2].email)
            if r.id in owners_of else None,
        ) for r in rows],
        total=total, counts=counts,
        holders=[MvnoSimHolder(id=k, name=names.get(k), **v) for k, v in sorted(
            held.items(), key=lambda x: (x[0] is not None, names.get(x[0], "")))],
        partners=[{"id": str(t.id), "name": t.name} for t in below
                  if t.type is TenantType.PARTNER],
        suppliers=[{"id": s.id, "name": s.name} for s in sup.values()
                   if s.status == "active" and "local" in (s.supply_types or [])]
        if platform else [],
        can_load=platform,
    )  # fmt: skip


class MvnoImportRow(BaseModel):
    line: int
    iccid: str | None
    msisdn: str | None
    form: str
    codes: list[str]
    errors: list[str]


class MvnoImportOut(BaseModel):
    total: int
    good: int
    wrong: int
    loaded: int
    rows: list[MvnoImportRow]


@router.post("/sims/import", response_model=MvnoImportOut)
def import_sims(db: DbDep, meta: MetaDep, settings: SettingsDep, ctx: PackagesCtx,
                file: Annotated[UploadFile, File()], supplier_id: Annotated[str, Form()],
                form: Annotated[Literal["esim", "psim"], Form()] = "esim",
                partner_id: Annotated[uuid.UUID | None, Form()] = None,
                batch: Annotated[str | None, Form(max_length=80)] = None,
                apply: Annotated[bool, Form()] = False,
                skip_errors: Annotated[bool, Form()] = False) -> MvnoImportOut:  # fmt: skip
    """Check a SIM file and, with `apply`, load it. ICCID and phone number are needed on each
    row; an eSIM also needs its activation code."""
    s = db.get(Supplier, supplier_id[:36])
    if s is None:
        raise bad("Pick the supplier.")
    data = file.file.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise bad("The file is larger than 10 MB.")
    try:
        sheet = inv.read_sheet(file.filename or "", data)
    except RateFileError as e:
        raise bad(e) from None
    rows = [mvno_sims.parse(n, rec, form) for n, rec, _ in sheet.rows]
    mvno_sims.check(db, rows)
    good = [r for r in rows if not r.errors]
    wrong = [r for r in rows if r.errors]
    loaded = 0
    if apply:
        if wrong and not skip_errors:
            raise bad(f"{len(wrong)} rows have problems. Fix them, or load the rest without them.")
        if not good:
            raise bad("There is nothing to load.")
        partner = tenant_in_scope(db, ctx, partner_id) if partner_id else None
        try:
            loaded = mvno_sims.load(db, settings, s, good, partner=partner,
                                    batch=(batch or "").strip() or None)  # fmt: skip
        except svc.MvnoError as e:
            db.rollback()
            raise bad(e) from None
        record(db, meta, ctx, "mvno.sims_loaded", "supplier", s.id,
               after={"sims": loaded, "batch": batch,
                      "partner": partner.name if partner else None})  # fmt: skip
    return MvnoImportOut(
        total=len(rows), good=len(good), wrong=len(wrong), loaded=loaded,
        rows=[MvnoImportRow(line=r.line, iccid=r.values.get("iccid"), msisdn=r.values.get("msisdn"),
                        form=r.values["form"], codes=sorted(r.secrets), errors=r.errors)
              for r in (wrong + good)[:200]],
    )  # fmt: skip


@router.get("/sims/template")
def sims_template(ctx: PackagesCtx) -> Response:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["ICCID", "MSISDN", "SIM Type", "Activation Code", "PIN1", "PUK1", "PIN2", "PUK2",
                "IMSI"])  # fmt: skip
    w.writerow(["8944500102198304826", "+447700900123", "eSIM", "LPA:1$smdp.example.com$ABC-123",
                "0000", "12345678", "1111", "87654321", "234500000000001"])  # fmt: skip
    return Response("\ufeff" + buf.getvalue(), media_type="text/csv", headers={
        "content-disposition": 'attachment; filename="mvno-sims.csv"'})  # fmt: skip


class MvnoAllocateIn(BaseModel):
    sim_ids: list[str] = Field(default_factory=list, max_length=5000)
    # Or: so many free ones of a kind, from the caller's own stock.
    count: int | None = Field(None, ge=1, le=100_000)
    supplier_id: str | None = Field(None, max_length=36)
    form: Literal["esim", "psim"] = "esim"
    # None: back to the caller's own stock.
    partner_id: uuid.UUID | None = None


@router.post("/sims/allocate")
def allocate(body: MvnoAllocateIn, db: DbDep, meta: MetaDep, ctx: StockCtx) -> dict[str, int]:
    """Give free SIMs to an account below, or take them back."""
    target = tenant_in_scope(db, ctx, body.partner_id)
    if body.sim_ids:
        rows = list(db.scalars(select(MvnoSim).where(
            MvnoSim.id.in_(body.sim_ids), _sim_scope(db, ctx)).with_for_update()))  # fmt: skip
        if len(rows) != len(set(body.sim_ids)):
            raise not_found()
    elif body.count:
        own = MvnoSim.partner_id.is_(None) if is_platform(ctx, db) else \
            MvnoSim.partner_id == ctx.user.tenant_id  # fmt: skip
        stmt = select(MvnoSim).where(own, MvnoSim.status == "available", MvnoSim.form == body.form)
        if body.supplier_id:
            stmt = stmt.where(MvnoSim.supplier_id == body.supplier_id)
        rows = list(db.scalars(stmt.order_by(MvnoSim.created_at, MvnoSim.iccid)
                               .limit(body.count).with_for_update()))  # fmt: skip
        if len(rows) < body.count:
            raise bad(f"Only {len(rows)} free SIM{'s' if len(rows) != 1 else ''} of this kind.")
    else:
        raise bad("Pick the SIMs, or how many.")
    try:
        n = mvno_sims.allocate(db, rows, target)
    except svc.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.sims_allocated", "tenant", str(target.id), after={"sims": n})
    return {"moved": n}


def _sim(db: Session, ctx: SessionContext, sim_id: str) -> MvnoSim:
    s = db.scalar(select(MvnoSim).where(MvnoSim.id == sim_id[:36], _sim_scope(db, ctx)))
    if s is None:
        raise not_found()
    return s


@router.post("/sims/{sim_id}/secrets")
def sim_secrets(sim_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
                ctx: SecretsCtx) -> dict[str, str]:  # fmt: skip
    """A SIM's PIN, PUK and activation codes. Each look is in the audit log."""
    s = _sim(db, ctx, sim_id)
    record(db, meta, ctx, "mvno.sim_codes_shown", "mvno_sim", s.id, after={"iccid": s.iccid})
    return mvno_sims.secrets_of(settings, s)


@router.delete("/sims/{sim_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_sim(sim_id: str, db: DbDep, meta: MetaDep, ctx: PackagesCtx) -> None:
    s = _sim(db, ctx, sim_id)
    if s.status != "available":
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only a free SIM can be deleted."])
    record(db, meta, ctx, "mvno.sim_deleted", "mvno_sim", s.id, {"iccid": s.iccid})
    db.delete(s)
