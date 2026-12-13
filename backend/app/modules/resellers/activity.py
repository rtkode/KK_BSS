"""Partners > Resellers: installs, commissions and bonus offers.

* POST /resellers/{id}/sims/installed: someone above the reseller marks SIMs installed by hand.
* POST /resellers/{id}/sims/check: ask the suppliers which of the reseller's SIMs are installed.
* GET  /resellers/{id}/commissions: what the reseller earned (and owes resellers below it).
* POST /resellers/{id}/commissions/pay: the account above marks commissions paid.
* /reseller-offers: bonus data on resellers' SIMs (services/reseller_offers.py).
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import ResellerCommission, ResellerOffer, SimCard, Tenant
from app.models.base import utcnow
from app.services import audit, resellers
from app.services import reseller_activation as act
from app.services import reseller_offers as offers
from app.services import reseller_stock as stock
from app.services.partners import descendants

router = APIRouter(tags=["resellers"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tenants.manage"))]


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _reseller(
    db: Session, ctx: SessionContext, tenant_id: uuid.UUID, *, below_only: bool = False
) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=below_only)
    if not resellers.is_reseller(t):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _record(
    db: Session,
    meta: MetaDep,
    ctx: SessionContext,
    entity: str,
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
        entity_id=entity,
        before=None,
        after=after,
    )


# ---------------------------------------------------------------- installs


class InstalledIn(BaseModel):
    iccids: list[str] = Field(min_length=1, max_length=10_000)
    confirm: bool = False  # the plan starts and commission is owed: say so explicitly


class InstallLine(BaseModel):
    iccid: str
    service_id: str | None
    commission: Decimal


class InstalledOut(BaseModel):
    installed: list[InstallLine]
    problems: list[str]


class CheckIn(BaseModel):
    limit: int = Field(default=200, ge=1, le=1000)
    only_printed: bool = False


class CheckOut(BaseModel):
    checked: int
    installed: list[InstallLine]
    failed: int
    no_api: list[str]


def _lines(done: list[act.Activated]) -> list[InstallLine]:
    return [
        InstallLine(
            iccid=a.iccid,
            service_id=a.service_id,
            commission=sum((c.amount for c in a.commissions), Decimal(0)),
        )
        for a in done
    ]


@router.post("/resellers/{tenant_id}/sims/installed", response_model=InstalledOut)
def mark_installed(
    tenant_id: uuid.UUID, form: InstalledIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> InstalledOut:
    """Mark SIMs of this reseller (or its resellers) installed: their plans start now. Only an
    account above the reseller can, never the reseller itself (it earns the commission)."""
    t = _reseller(db, ctx, tenant_id, below_only=True)
    if not form.confirm:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_installed"])
    iccids = [d for d in (re.sub(r"\D", "", x) for x in form.iccids) if d]
    done, problems = act.activate_iccids(
        db, descendants(db, t.id), iccids, how="manual", actor=ctx.user.email
    )
    if done:
        _record(
            db,
            meta,
            ctx,
            str(t.id),
            "reseller.sims_installed",
            {"count": len(done), "iccids": [a.iccid for a in done][:50]},
        )
    db.commit()
    return InstalledOut(installed=_lines(done), problems=problems[:100])


@router.post("/resellers/{tenant_id}/sims/check", response_model=CheckOut)
def check_installed(
    tenant_id: uuid.UUID, form: CheckIn, db: DbDep, settings: SettingsDep, ctx: ManageCtx
) -> CheckOut:
    """Ask the suppliers about the reseller's SIMs that carry a plan and aren't installed yet
    (printed vouchers first)."""
    t = _reseller(db, ctx, tenant_id)
    q = select(SimCard).where(
        SimCard.partner_id == t.id,
        SimCard.installed_at.is_(None),
        SimCard.plan_bundle_id.is_not(None),
        SimCard.status == "available",
    )
    if form.only_printed:
        q = q.where(SimCard.printed_at.is_not(None))
    sims = list(db.scalars(q.order_by(SimCard.printed_at.desc(), SimCard.iccid).limit(form.limit)))
    res = act.check_installed(db, settings, sims, actor=ctx.user.email)
    db.commit()
    return CheckOut(
        checked=res.checked, installed=_lines(res.installed), failed=res.failed, no_api=res.no_api
    )


# ---------------------------------------------------------------- commissions


class CommissionRow(BaseModel):
    id: str
    reseller_id: uuid.UUID
    reseller_name: str
    iccid: str
    plan_name: str
    price: Decimal | None
    currency: str | None
    kind: str
    rate: Decimal
    amount: Decimal
    earned_at: datetime
    status: str
    paid_at: datetime | None


class CommissionTotals(BaseModel):
    earned: Decimal = Decimal(0)  # everything earned
    paid: Decimal = Decimal(0)
    due: Decimal = Decimal(0)  # earned, not paid yet
    owing: Decimal = Decimal(0)  # what this reseller owes resellers below it, not paid yet
    count: int = 0
    currency: str | None = None


class CommissionsOut(BaseModel):
    totals: CommissionTotals
    items: list[CommissionRow]
    can_pay: bool  # the caller pays this reseller


class PayIn(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=10_000)
    all_due: bool = False
    note: str | None = Field(default=None, max_length=300)


@router.get("/resellers/{tenant_id}/commissions", response_model=CommissionsOut)
def commissions(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    show: Literal["all", "due", "paid"] = "all",
    limit: int = 200,
) -> CommissionsOut:
    t = _reseller(db, ctx, tenant_id)
    mine = ResellerCommission.reseller_id == t.id
    totals = CommissionTotals()
    for st, n, amount, cur in db.execute(
        select(
            ResellerCommission.status,
            func.count(),
            func.sum(ResellerCommission.amount),
            func.max(ResellerCommission.currency),
        )
        .where(mine)
        .group_by(ResellerCommission.status)
    ):
        totals.count += n
        totals.earned += amount or 0
        totals.currency = totals.currency or cur
        if st == "paid":
            totals.paid += amount or 0
        else:
            totals.due += amount or 0
    totals.owing = db.scalar(
        select(func.sum(ResellerCommission.amount)).where(
            ResellerCommission.payer_id == t.id, ResellerCommission.status == "earned"
        )
    ) or Decimal(0)
    q = select(ResellerCommission).where(mine)
    if show == "due":
        q = q.where(ResellerCommission.status == "earned")
    elif show == "paid":
        q = q.where(ResellerCommission.status == "paid")
    rows = db.scalars(q.order_by(ResellerCommission.earned_at.desc()).limit(min(limit, 1000)))
    return CommissionsOut(
        totals=totals,
        can_pay=t.parent_id == ctx.user.tenant_id and "tenants.manage" in ctx.permissions,
        items=[
            CommissionRow(
                id=c.id,
                reseller_id=c.reseller_id,
                reseller_name=t.name,
                iccid=c.iccid,
                plan_name=c.plan_name,
                price=c.price,
                currency=c.currency,
                kind=c.kind,
                rate=c.rate,
                amount=c.amount,
                earned_at=c.earned_at,
                status=c.status,
                paid_at=c.paid_at,
            )
            for c in rows
        ],
    )


@router.post("/resellers/{tenant_id}/commissions/pay", response_model=CommissionsOut)
def pay(
    tenant_id: uuid.UUID, form: PayIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CommissionsOut:
    """The account straight above marks commissions paid (by id, or everything due)."""
    t = _reseller(db, ctx, tenant_id, below_only=True)
    if t.parent_id != ctx.user.tenant_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    q = select(ResellerCommission).where(
        ResellerCommission.reseller_id == t.id, ResellerCommission.status == "earned"
    )
    if not form.all_due:
        if not form.ids:
            raise _bad("Pick the commissions to mark paid.")
        q = q.where(ResellerCommission.id.in_(form.ids))
    rows = list(db.scalars(q))
    now = utcnow()
    for c in rows:
        c.status, c.paid_at, c.paid_by, c.note = "paid", now, ctx.user.email, form.note
    if rows:
        _record(
            db,
            meta,
            ctx,
            str(t.id),
            "reseller.commission_paid",
            {
                "count": len(rows),
                "amount": str(sum((c.amount for c in rows), Decimal(0))),
                "note": form.note,
            },
        )
    db.commit()
    return commissions(tenant_id, db, ctx)


# ---------------------------------------------------------------- bonus offers


class OfferIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    reseller_id: uuid.UUID | None = None  # None: every reseller below
    plan_id: str | None = Field(default=None, max_length=36)  # a ResellerPlan of that reseller
    bundle_id: str | None = Field(default=None, max_length=36)
    area: str = Field(default="", max_length=40)
    iccids: list[str] | None = Field(default=None, max_length=100_000)  # None: keep as is
    bonus_pct: Decimal = Field(ge=1, le=1000, max_digits=7, decimal_places=2)
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    is_active: bool = True


class OfferOut(BaseModel):
    id: str
    name: str
    reseller_id: uuid.UUID | None
    reseller_name: str | None
    bundle_id: str | None
    area: str
    plan_name: str | None
    iccids: int
    bonus_pct: Decimal
    starts_at: datetime
    ends_at: datetime | None
    is_active: bool
    live: bool


def _me(db: Session, ctx: SessionContext) -> Tenant:
    me = db.get(Tenant, ctx.user.tenant_id)
    if me is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return me


def _offer_out(db: Session, o: ResellerOffer, names: dict[tuple[str, str], str]) -> OfferOut:
    r = db.get(Tenant, o.reseller_id) if o.reseller_id else None
    now = utcnow()
    return OfferOut(
        id=o.id,
        name=o.name,
        reseller_id=o.reseller_id,
        reseller_name=r.name if r else None,
        bundle_id=o.bundle_id,
        area=o.area,
        plan_name=names.get((o.bundle_id, o.area)) if o.bundle_id else None,
        iccids=len(o.iccids or []),
        bonus_pct=o.bonus_pct,
        starts_at=o.starts_at,
        ends_at=o.ends_at,
        is_active=o.is_active,
        live=offers.matches_time(o, now),
    )


def _plan_names(db: Session, me: Tenant) -> dict[tuple[str, str], str]:
    return {(p.bundle_id, p.area): p.name for p in stock.options(db, me)}


def _apply(db: Session, ctx: SessionContext, me: Tenant, o: ResellerOffer, form: OfferIn) -> None:
    try:
        offers.check(form.bonus_pct, form.starts_at, form.ends_at)
    except offers.OfferRuleError as exc:
        raise _bad(str(exc)) from None
    if form.reseller_id is not None:
        _reseller(db, ctx, form.reseller_id, below_only=True)
    bundle, area = form.bundle_id, form.area
    if form.plan_id:
        if form.reseller_id is None:
            raise _bad("Pick the reseller whose plan it is.")
        r = db.get(Tenant, form.reseller_id)
        assert r is not None
        p = next((x for x in stock.plans_of(db, r) if x.id == form.plan_id), None)
        if p is None:
            raise _bad("That plan isn't one of the reseller's plans.")
        bundle, area = p.bundle_id, p.area
    elif bundle and (bundle, area) not in _plan_names(db, me):
        raise _bad("That plan isn't one of yours.")
    o.name, o.reseller_id, o.bundle_id, o.area = form.name.strip(), form.reseller_id, bundle, area
    if form.iccids is not None or o.iccids is None:
        raw = form.iccids or []
        o.iccids = list(dict.fromkeys(d for d in (re.sub(r"\D", "", x) for x in raw) if d))
    o.bonus_pct, o.is_active = form.bonus_pct, form.is_active
    # MySQL rounds fractions of a second (maybe up): start on the whole second, not later.
    now = utcnow().replace(microsecond=0)
    o.starts_at = offers.naive(form.starts_at) if form.starts_at else (o.starts_at or now)
    o.ends_at = offers.naive(form.ends_at) if form.ends_at else None


@router.get("/reseller-offers", response_model=list[OfferOut])
def list_offers(db: DbDep, ctx: ViewCtx, reseller_id: uuid.UUID | None = None) -> list[OfferOut]:
    """The caller's own offers; with reseller_id, also those from above that reach it."""
    me = _me(db, ctx)
    q = select(ResellerOffer).where(ResellerOffer.owner_id == me.id)
    if reseller_id is not None:
        r = _reseller(db, ctx, reseller_id)
        from app.services.tenancy import ancestor_ids

        above = [r.id, *ancestor_ids(db, r.id)]
        q = select(ResellerOffer).where(
            ResellerOffer.owner_id.in_(above),
            or_(ResellerOffer.reseller_id.is_(None), ResellerOffer.reseller_id.in_(above)),
        )
    names = _plan_names(db, me)
    return [
        _offer_out(db, o, names) for o in db.scalars(q.order_by(ResellerOffer.created_at.desc()))
    ]


@router.post("/reseller-offers", response_model=OfferOut, status_code=status.HTTP_201_CREATED)
def create_offer(form: OfferIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> OfferOut:
    me = _me(db, ctx)
    o = ResellerOffer(owner_id=me.id, created_by=ctx.user.email, iccids=[])
    _apply(db, ctx, me, o, form)
    db.add(o)
    db.flush()
    _record(
        db,
        meta,
        ctx,
        str(me.id),
        "reseller.offer_created",
        {"offer_id": o.id, "name": o.name, "bonus_pct": str(o.bonus_pct)},
    )
    db.commit()
    return _offer_out(db, o, _plan_names(db, me))


@router.put("/reseller-offers/{offer_id}", response_model=OfferOut)
def update_offer(
    offer_id: str, form: OfferIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> OfferOut:
    me = _me(db, ctx)
    o = db.get(ResellerOffer, offer_id)
    if o is None or o.owner_id != me.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    _apply(db, ctx, me, o, form)
    _record(
        db,
        meta,
        ctx,
        str(me.id),
        "reseller.offer_updated",
        {"offer_id": o.id, "bonus_pct": str(o.bonus_pct), "active": o.is_active},
    )
    db.commit()
    return _offer_out(db, o, _plan_names(db, me))


@router.delete("/reseller-offers/{offer_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_offer(offer_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    me = _me(db, ctx)
    o = db.get(ResellerOffer, offer_id)
    if o is None or o.owner_id != me.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    db.delete(o)
    _record(db, meta, ctx, str(me.id), "reseller.offer_deleted", {"offer_id": offer_id})
    db.commit()
