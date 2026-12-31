"""An account's SIM stock seen whole: the SIMs it holds and the SIMs its resellers hold.

Giving SIMs to a reseller moves them to the reseller (sim_cards.partner_id), but they are still
the account's inventory sold on commission, so the account's SIM stock page lists them too,
tagged with the reseller that holds them, with a card per holder.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import ColumnElement, false, func, or_, select

from app.core.deps import DbDep, SessionContext, require, tenant_in_scope
from app.models import SimCard, Supplier, Tenant, TenantType
from app.services import promo_esims
from app.services import reseller_stock as svc

router = APIRouter(tags=["partners"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]

Show = Literal["all", "free", "ready", "printed", "promo", "active", "other"]


class HolderOut(BaseModel):
    id: uuid.UUID
    name: str
    own: bool  # the account itself; else a reseller below it
    parent_name: str | None  # for a reseller further down: the reseller above it
    total: int = 0
    free: int = 0  # in stock, no plan
    ready: int = 0  # in stock, plan bound
    printed: int = 0  # voucher printed, not installed yet
    promo: int = 0  # with a brand as a promotion, not used yet
    active: int = 0  # installed / in use
    other: int = 0  # suspended, faulty, terminated


class HeldSimRow(BaseModel):
    id: str
    iccid: str
    supplier_name: str
    form_factor: str
    status: str
    state: str  # free | ready | printed | promo | active | <status>
    holder_id: uuid.UUID | None
    holder_name: str
    own: bool
    plan_name: str | None
    since: datetime | None
    # Out on (or activated from) a brand promotion: the brand and the issue, for the QR icon.
    promo: str | None = None
    promo_batch_id: str | None = None


class HeldStock(BaseModel):
    holders: list[HolderOut]
    items: list[HeldSimRow]
    total: int


def resellers_of(db: Any, t: Tenant) -> list[Tenant]:
    """Resellers selling t's stock: those below t through a chain of resellers only."""
    out: list[Tenant] = []
    level = [t.id]
    while level:
        rows = list(
            db.scalars(
                select(Tenant)
                .where(Tenant.parent_id.in_(level), Tenant.type == TenantType.RESELLER)
                .order_by(Tenant.name)
            )
        )
        out.extend(rows)
        level = [r.id for r in rows]
    return out


def _with_brand() -> ColumnElement[bool]:
    return (
        SimCard.promo_esim_id.is_not(None)
        & (SimCard.status == "reserved")
        & SimCard.installed_at.is_(None)
    )


def _state(s: SimCard) -> str:
    if s.promo_esim_id and s.status == "reserved" and s.installed_at is None:
        return "promo"
    if s.installed_at is not None or s.status in ("reserved", "assigned", "active"):
        return "active"
    if s.status != "available":
        return s.status
    if s.printed_at is not None:
        return "printed"
    return "ready" if s.plan_bundle_id else "free"


def _show(show: Show) -> ColumnElement[bool] | None:
    avail = SimCard.status == "available"
    used = or_(
        SimCard.status.in_(("reserved", "assigned", "active")), SimCard.installed_at.is_not(None)
    )
    match show:
        case "free":
            return (
                avail
                & SimCard.plan_bundle_id.is_(None)
                & SimCard.printed_at.is_(None)
                & SimCard.installed_at.is_(None)
            )
        case "ready":
            return (
                avail
                & SimCard.plan_bundle_id.is_not(None)
                & SimCard.printed_at.is_(None)
                & SimCard.installed_at.is_(None)
            )
        case "printed":
            return avail & SimCard.printed_at.is_not(None) & SimCard.installed_at.is_(None)
        case "promo":
            return _with_brand()
        case "active":
            return used & ~_with_brand()
        case "other":
            return ~avail & ~used
    return None


@router.get("/partners/{tenant_id}/sim-stock", response_model=HeldStock)
def held_stock(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    holder: str | None = Query(default=None, max_length=40),  # "own" or a reseller id
    show: Show = "all",
    q: str | None = Query(default=None, max_length=40),
    page: int = Query(default=1, ge=1),
    size: int = Query(default=50, ge=1, le=500),
) -> HeldStock:
    t = tenant_in_scope(db, ctx, tenant_id)
    resellers = resellers_of(db, t)
    names = {r.id: r.name for r in resellers}
    own_cond = (
        SimCard.partner_id.is_(None)
        if t.type is TenantType.PLATFORM
        else SimCard.partner_id == t.id
    )
    ids = [r.id for r in resellers]
    every = or_(own_cond, SimCard.partner_id.in_(ids)) if ids else own_cond

    # One card per holder: the account first, then its resellers.
    holders: dict[uuid.UUID | None, HolderOut] = {
        None: HolderOut(id=t.id, name=t.name, own=True, parent_name=None)
    }
    for r in resellers:
        holders[r.id] = HolderOut(
            id=r.id, name=r.name, own=False,
            parent_name=names.get(r.parent_id) if r.parent_id != t.id and r.parent_id else None,
        )  # fmt: skip
    for pid, st, has_plan, printed, installed, promo, n in db.execute(
        select(
            SimCard.partner_id,
            SimCard.status,
            SimCard.plan_bundle_id.is_not(None),
            SimCard.printed_at.is_not(None),
            SimCard.installed_at.is_not(None),
            _with_brand(),
            func.count(),
        )
        .where(every)
        .group_by(
            SimCard.partner_id,
            SimCard.status,
            SimCard.plan_bundle_id.is_not(None),
            SimCard.printed_at.is_not(None),
            SimCard.installed_at.is_not(None),
            _with_brand(),
        )
    ):
        h = holders[pid if pid in names else None]
        h.total += n
        if promo:
            h.promo += n
        elif installed or st in ("reserved", "assigned", "active"):
            h.active += n
        elif st != "available":
            h.other += n
        elif printed:
            h.printed += n
        elif has_plan:
            h.ready += n
        else:
            h.free += n

    stmt = select(SimCard).where(every)
    if holder == "own":
        stmt = stmt.where(own_cond)
    elif holder:
        try:
            hid = uuid.UUID(holder)
        except ValueError:
            hid = None
        stmt = stmt.where(SimCard.partner_id == hid) if hid in names else stmt.where(false())
    if q and (digits := re.sub(r"\D", "", q)):
        stmt = stmt.where(SimCard.iccid.contains(digits))
    if (cond := _show(show)) is not None:
        stmt = stmt.where(cond)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.order_by(SimCard.iccid).offset((page - 1) * size).limit(size)).all()

    suppliers = {s.id: s.name for s in db.scalars(select(Supplier))}
    plans: dict[tuple[str, str], str] = {}
    for rid in {s.partner_id for s in rows if s.partner_id in names and s.plan_bundle_id}:
        r = next(x for x in resellers if x.id == rid)
        plans.update({(p.bundle_id, p.area): p.name for p in svc.plans_of(db, r)})
    marks = promo_esims.marks(db, rows)
    return HeldStock(
        holders=list(holders.values()),
        total=total,
        items=[
            HeldSimRow(
                id=s.id,
                iccid=s.iccid,
                supplier_name=suppliers.get(s.supplier_id, s.supplier_id),
                form_factor=s.form_factor,
                status=s.status,
                state=_state(s),
                holder_id=s.partner_id if s.partner_id in names else t.id,
                holder_name=names.get(s.partner_id, t.name) if s.partner_id else t.name,
                own=s.partner_id not in names,
                plan_name=plans.get((s.plan_bundle_id, s.plan_area)) if s.plan_bundle_id else None,
                promo=f"{m.brand_name} · {m.number}" if (m := marks.get(s.id)) else None,
                promo_batch_id=m.batch_id if m else None,
                since=s.installed_at or s.activated_at or s.printed_at or s.allocated_at,
            )
            for s in rows
        ],
    )
