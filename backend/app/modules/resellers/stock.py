"""Partners > Resellers > a reseller's plans and SIM stock (app/services/reseller_stock.py).

Reading (tenants.view): the reseller itself and every account above it. Giving plans and SIMs
and binding plans to SIMs (tenants.manage): only the account straight above the reseller.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import (
    CatalogueBundle,
    PartnerCatalogue,
    ResellerPlan,
    SimCard,
    Supplier,
    Tenant,
)
from app.services import audit, resellers
from app.services import reseller_stock as svc

router = APIRouter(prefix="/resellers", tags=["resellers"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tenants.manage"))]


class ResellerPlanOut(BaseModel):
    id: str | None
    bundle_id: str
    area: str
    area_name: str
    name: str
    catalogue_id: str
    catalogue_name: str
    supplier_id: str | None
    supplier_name: str | None = None
    supply_type: str
    service: str
    data_amount: Decimal
    data_unit: str
    data_unlimited: bool = False
    validity_days: int
    voice_minutes: int | None
    sms_count: int | None
    custom: bool = False
    price: Decimal | None
    currency: str | None
    sims_free: int = 0  # bound, still in stock
    sims_used: int = 0  # bound, installed / in use


class ResellerPlansOut(BaseModel):
    plans: list[ResellerPlanOut]
    can_manage: bool  # the caller is the account straight above


class ResellerPlanKey(BaseModel):
    bundle_id: str = Field(max_length=36)
    area: str = Field(default="", max_length=40)


class ResellerPlansIn(BaseModel):
    items: list[ResellerPlanKey] = Field(min_length=1, max_length=500)


class ResellerStockLineOut(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    total: int
    free: int
    ready: int
    printed: int
    active: int
    other: int


class ResellerPoolLine(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    supply_type: str
    free: int


class ResellerStockOut(BaseModel):
    lines: list[ResellerStockLineOut]
    pool: list[ResellerPoolLine]  # the caller's free stock it can give (only for the account above)
    can_manage: bool


class ResellerSimRow(BaseModel):
    id: str
    iccid: str
    supplier_name: str
    form_factor: str
    status: str
    plan_bundle_id: str | None
    plan_area: str
    plan_name: str | None
    printed_at: datetime | None
    installed_at: datetime | None
    activated_at: datetime | None
    allocated_at: datetime | None


class ResellerSimPage(BaseModel):
    items: list[ResellerSimRow]
    total: int


class ResellerAssignIn(BaseModel):
    supplier_id: str | None = Field(default=None, max_length=36)
    form_factor: Literal["esim", "psim"] | None = None
    quantity: int | None = Field(default=None, ge=1, le=100_000)
    iccids: list[str] = Field(default_factory=list, max_length=100_000)
    plan_id: str | None = Field(default=None, max_length=36)  # bind this plan to them too
    apply: bool = False


class ResellerBindIn(BaseModel):
    plan_id: str = Field(max_length=36)
    quantity: int | None = Field(default=None, ge=1, le=100_000)
    iccids: list[str] = Field(default_factory=list, max_length=100_000)
    rebind: bool = False  # also SIMs that already carry another plan
    apply: bool = False


class ResellerMoveResult(BaseModel):
    applied: bool
    matched: int
    held: int
    problems: list[str]


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _reseller(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if not resellers.is_reseller(t):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _acts_above(ctx: SessionContext, t: Tenant) -> bool:
    """The caller may give this reseller plans and SIMs: it manages its network and sits above
    it (the account straight above, or one further up acting for that account)."""
    return "tenants.manage" in ctx.permissions and t.id != ctx.user.tenant_id


def _giver(db: Session, ctx: SessionContext, t: Tenant) -> Tenant:
    """The account that gives: always the one straight above the reseller. An account further up
    (the super admin, a partner over a sub-partner) acts for it."""
    if not _acts_above(ctx, t) or t.parent_id is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    parent = db.get(Tenant, t.parent_id)
    assert parent is not None
    return parent


def _suppliers(db: Session) -> dict[str, str]:
    return {s.id: s.name for s in db.scalars(select(Supplier))}


def _out(
    p: svc.PlanView, names: dict[str, str], counts: dict[tuple[str, str], dict[str, int]]
) -> ResellerPlanOut:
    c = counts.get((p.bundle_id, p.area), {})
    return ResellerPlanOut(
        **p.__dict__,
        supplier_name=names.get(p.supplier_id or ""),
        sims_free=c.get("free", 0),
        sims_used=c.get("active", 0),
    )


def _record(
    db: Session,
    meta: MetaDep,
    ctx: SessionContext,
    t: Tenant,
    action: str,
    after: dict[str, object],
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="tenant",
        entity_id=str(t.id),
        before=None,
        after=after,
    )


def _plan(db: Session, t: Tenant, plan_id: str) -> svc.PlanView:
    found = next((p for p in svc.plans_of(db, t) if p.id == plan_id), None)
    if found is None:
        raise _bad("That plan isn't one of the reseller's plans.")
    return found


def _iccids(raw: list[str]) -> list[str]:
    return [d for d in (re.sub(r"\D", "", x) for x in raw) if d]


# ---------------------------------------------------------------- plans


@router.get("/{tenant_id}/plans", response_model=ResellerPlansOut)
def list_plans(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> ResellerPlansOut:
    t = _reseller(db, ctx, tenant_id)
    names, counts = _suppliers(db), svc.plan_counts(db, t.id)
    return ResellerPlansOut(
        plans=[_out(p, names, counts) for p in svc.plans_of(db, t)],
        can_manage=_acts_above(ctx, t),
    )


@router.get("/{tenant_id}/plans/options", response_model=list[ResellerPlanOut])
def plan_options(tenant_id: uuid.UUID, db: DbDep, ctx: ManageCtx) -> list[ResellerPlanOut]:
    """The plans the caller can give this reseller: its catalogues' bundles in every area (a
    reseller: the plans it was given)."""
    t = _reseller(db, ctx, tenant_id)
    giver = _giver(db, ctx, t)
    names = _suppliers(db)
    return [_out(p, names, {}) for p in svc.options(db, giver)]


@router.post("/{tenant_id}/plans", response_model=ResellerPlansOut)
def add_plans(
    tenant_id: uuid.UUID, form: ResellerPlansIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerPlansOut:
    t = _reseller(db, ctx, tenant_id)
    giver = _giver(db, ctx, t)
    try:
        added = svc.add_plans(
            db, giver, t, [(i.bundle_id, i.area) for i in form.items], ctx.user.email
        )
    except svc.StockRuleError as exc:
        raise _bad(str(exc)) from None
    if added:
        _record(
            db,
            meta,
            ctx,
            t,
            "reseller.plans_given",
            {"plans": [{"bundle_id": a.bundle_id, "area": a.area} for a in added]},
        )
    db.commit()
    return list_plans(tenant_id, db, ctx)


class CustomArea(BaseModel):
    key: str
    name: str


class CustomCatalogue(BaseModel):
    id: str
    name: str
    status: str
    currency: str | None
    areas: list[CustomArea]


@router.get("/{tenant_id}/plans/catalogues", response_model=list[CustomCatalogue])
def custom_plan_catalogues(
    tenant_id: uuid.UUID, db: DbDep, ctx: ManageCtx
) -> list[CustomCatalogue]:
    """The giver's catalogues and their countries/regions, to make a custom plan in."""
    from app.services import catalogues as cat

    t = _reseller(db, ctx, tenant_id)
    giver = _giver(db, ctx, t)
    if resellers.is_reseller(giver):
        return []
    cur = svc._currency(db, giver.id)
    out = []
    for c in db.scalars(
        select(PartnerCatalogue)
        .where(PartnerCatalogue.tenant_id == giver.id, PartnerCatalogue.status != cat.KILLED)
        .order_by(PartnerCatalogue.name)
    ):
        names = svc._named(db, svc._area_names(c))
        areas = [CustomArea(key=a.key, name=names.get(a.key, a.key) or c.name)
                 for a in cat.areas_of(c)]  # fmt: skip
        if areas:
            out.append(CustomCatalogue(id=c.id, name=c.name, status=c.status, currency=cur,
                                       areas=areas))  # fmt: skip
    return out


class CustomPlanIn(BaseModel):
    catalogue_id: str = Field(max_length=36)
    area: str = Field(default="", max_length=40)  # a country or region of that catalogue
    name: str | None = Field(default=None, max_length=120)  # None: "Japan 5 GB 4 days"
    service: Literal["data", "full"] = "data"
    data_amount: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    data_unit: Literal["MB", "GB"] = "GB"
    # Unlimited data: data_amount/data_unit are then the usage it is costed on.
    data_unlimited: bool = False
    validity_days: int = Field(ge=1, le=3650)
    voice_minutes: int | None = Field(default=None, ge=0, le=100_000)
    sms_count: int | None = Field(default=None, ge=0, le=100_000)
    price: Decimal = Field(ge=0, max_digits=12, decimal_places=2)


@router.post("/{tenant_id}/plans/custom", response_model=ResellerPlansOut)
def add_custom_plan(
    tenant_id: uuid.UUID, form: CustomPlanIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerPlansOut:
    """A plan made for this reseller only (say Japan 5 GB, 4 days), in one of the giver's
    catalogues: costed from the catalogue's supplier rates, sold at the price typed, given at
    once. It stays out of the catalogue's bundle list, the shop and promotions."""
    from app.modules.catalogues.router import _Ctx
    from app.services import catalogues as cat

    t = _reseller(db, ctx, tenant_id)
    giver = _giver(db, ctx, t)
    if resellers.is_reseller(giver):
        raise _bad("A reseller passes on the plans it was given; it can't make new ones.")
    c = db.get(PartnerCatalogue, form.catalogue_id)
    if c is None or c.tenant_id != giver.id or c.status == cat.KILLED:
        raise _bad("Pick one of your catalogues.")
    areas = cat.areas_of(c)
    area = next((a for a in areas if a.key == form.area), None)
    if area is None:
        raise _bad("Pick a country or region of that catalogue.")
    full = form.service == "full"
    b = CatalogueBundle(
        catalogue_id=c.id,
        reseller_id=t.id,
        name=(form.name or "").strip() or None,
        service=form.service,
        data_amount=form.data_amount,
        data_unit=form.data_unit,
        data_unlimited=form.data_unlimited,
        validity_days=form.validity_days,
        voice_minutes=form.voice_minutes if full else None,
        sms_count=form.sms_count if full else None,
        price=form.price,
        is_active=True,
    )
    cat.reprice(b, _Ctx(db, giver).rates(c), [area])
    if area.key != cat.LEGACY:
        b.area_prices = {
            area.key: {**(b.area_prices or {}).get(area.key, {}), "price": str(form.price),
                       "fixed": True, "off": False}
        }  # fmt: skip
    b.price = form.price
    db.add(b)
    db.flush()
    try:
        svc.add_plans(db, giver, t, [(b.id, area.key)], ctx.user.email, custom=True)
    except svc.StockRuleError as exc:
        raise _bad(str(exc)) from None
    _record(
        db,
        meta,
        ctx,
        t,
        "reseller.custom_plan",
        {"bundle_id": b.id, "area": area.key, "price": str(form.price), "catalogue": c.name},
    )
    db.commit()
    return list_plans(tenant_id, db, ctx)


@router.delete("/{tenant_id}/plans/{plan_id}", response_model=ResellerPlansOut)
def remove_plan(
    tenant_id: uuid.UUID, plan_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerPlansOut:
    t = _reseller(db, ctx, tenant_id)
    _giver(db, ctx, t)
    rp = db.get(ResellerPlan, plan_id)
    if rp is None or rp.tenant_id != t.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    n = svc.remove_plan(db, t, rp, ctx.user.email)
    _record(
        db,
        meta,
        ctx,
        t,
        "reseller.plan_removed",
        {"bundle_id": rp.bundle_id, "area": rp.area, "sims_unbound": n},
    )
    db.commit()
    return list_plans(tenant_id, db, ctx)


# ---------------------------------------------------------------- stock


@router.get("/{tenant_id}/stock", response_model=ResellerStockOut)
def stock(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> ResellerStockOut:
    t = _reseller(db, ctx, tenant_id)
    names = _suppliers(db)
    can = _acts_above(ctx, t)
    pool: list[ResellerPoolLine] = []
    if can:
        me = _giver(db, ctx, t)  # the parent's free SIMs, whoever acts for it
        pool = [
            ResellerPoolLine(
                supplier_id=s, supplier_name=names.get(s, s), form_factor=f, supply_type=st, free=n
            )
            for s, f, st, n in svc.pool_lines(db, me)
        ]
    return ResellerStockOut(
        lines=[
            ResellerStockLineOut(
                **x.__dict__, supplier_name=names.get(x.supplier_id, x.supplier_id)
            )
            for x in svc.stock_lines(db, t.id)
        ],
        pool=pool,
        can_manage=can,
    )


@router.get("/{tenant_id}/sims", response_model=ResellerSimPage)
def sims(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    q: str | None = None,
    show: Literal["all", "free", "ready", "printed", "active"] = "all",
    plan: str | None = Query(default=None, max_length=80),  # "<bundle_id>.<area>"
    page: int = Query(default=1, ge=1),
    size: int = Query(default=50, ge=1, le=500),
) -> ResellerSimPage:
    t = _reseller(db, ctx, tenant_id)
    stmt = select(SimCard).where(SimCard.partner_id == t.id)
    if q and (digits := re.sub(r"\D", "", q)):
        stmt = stmt.where(SimCard.iccid.contains(digits))
    avail = SimCard.status == "available"
    if show == "free":
        stmt = stmt.where(avail, SimCard.plan_bundle_id.is_(None), SimCard.printed_at.is_(None))
    elif show == "ready":
        stmt = stmt.where(avail, SimCard.plan_bundle_id.is_not(None), SimCard.printed_at.is_(None))
    elif show == "printed":
        stmt = stmt.where(avail, SimCard.printed_at.is_not(None))
    elif show == "active":
        stmt = stmt.where(
            or_(
                SimCard.status.in_(("reserved", "assigned", "active")),
                SimCard.installed_at.is_not(None),
            )
        )
    if plan:
        b, _, area = plan.partition(".")
        stmt = stmt.where(SimCard.plan_bundle_id == b, SimCard.plan_area == area)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.order_by(SimCard.iccid).offset((page - 1) * size).limit(size)).all()
    names = _suppliers(db)
    plans = {(p.bundle_id, p.area): p.name for p in svc.plans_of(db, t)}
    return ResellerSimPage(
        total=total,
        items=[
            ResellerSimRow(
                id=s.id,
                iccid=s.iccid,
                supplier_name=names.get(s.supplier_id, s.supplier_id),
                form_factor=s.form_factor,
                status=s.status,
                plan_bundle_id=s.plan_bundle_id,
                plan_area=s.plan_area,
                plan_name=plans.get((s.plan_bundle_id or "", s.plan_area))
                if s.plan_bundle_id
                else None,
                printed_at=s.printed_at,
                installed_at=s.installed_at,
                activated_at=s.activated_at,
                allocated_at=s.allocated_at,
            )
            for s in rows
        ],
    )


@router.post("/{tenant_id}/stock/assign", response_model=ResellerMoveResult)
def assign(
    tenant_id: uuid.UUID, form: ResellerAssignIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerMoveResult:
    """Give the reseller free SIMs from the caller's stock (apply=false only counts)."""
    t = _reseller(db, ctx, tenant_id)
    giver = _giver(db, ctx, t)
    plan = _plan(db, t, form.plan_id) if form.plan_id else None
    try:
        ids, held, problems = svc.assign(
            db,
            giver,
            t,
            supplier_id=form.supplier_id,
            form_factor=form.form_factor,
            quantity=form.quantity,
            iccids=_iccids(form.iccids) or None,
            plan=plan,
            apply=form.apply,
            actor=ctx.user.email,
        )
    except svc.StockRuleError as exc:
        raise _bad(str(exc)) from None
    if form.apply and ids:
        _record(
            db,
            meta,
            ctx,
            t,
            "reseller.stock_given",
            {
                "count": len(ids),
                "supplier_id": form.supplier_id,
                "plan": plan.name if plan else None,
            },
        )
        db.commit()
    return ResellerMoveResult(
        applied=form.apply and bool(ids), matched=len(ids), held=held, problems=problems[:50]
    )


@router.post("/{tenant_id}/stock/bind", response_model=ResellerMoveResult)
def bind(
    tenant_id: uuid.UUID, form: ResellerBindIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerMoveResult:
    """Put one of the reseller's plans on SIMs it holds (apply=false only counts)."""
    t = _reseller(db, ctx, tenant_id)
    _giver(db, ctx, t)
    plan = _plan(db, t, form.plan_id)
    try:
        ids, held, problems = svc.bind(
            db,
            t,
            plan,
            quantity=form.quantity,
            iccids=_iccids(form.iccids) or None,
            rebind=form.rebind,
            apply=form.apply,
            actor=ctx.user.email,
        )
    except svc.StockRuleError as exc:
        raise _bad(str(exc)) from None
    if form.apply and ids:
        _record(db, meta, ctx, t, "reseller.plan_bound", {"count": len(ids), "plan": plan.name})
        db.commit()
    return ResellerMoveResult(
        applied=form.apply and bool(ids), matched=len(ids), held=held, problems=problems[:50]
    )
