"""Partners > Resellers > profit and loss: what resellers' installed SIMs bring in and cost the
caller's account (services/reseller_pnl.py). Only accounts above a reseller see it."""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import select

from app.core.deps import DbDep, SessionContext, require, tenant_in_scope
from app.models import Tenant, TenantProfile, TenantType
from app.services import reseller_pnl as pnl
from app.services import reseller_stock as stock
from app.services.partners import descendants

router = APIRouter(tags=["resellers"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]


class PnlFigures(BaseModel):
    installed: int
    revenue: Decimal
    supplier_cost: Decimal
    bonus_cost: Decimal
    sim_cost: Decimal
    commission: Decimal
    costs: Decimal
    net: Decimal
    estimated: int


class PnlLine(PnlFigures):
    key: str
    label: str


class ResellerPnl(BaseModel):
    currency: str | None
    total: PnlFigures
    by_plan: list[PnlLine]
    by_month: list[PnlLine]
    by_reseller: list[PnlLine]


class ResellersPnlRow(PnlFigures):
    reseller_id: uuid.UUID


class ResellersPnl(BaseModel):
    currency: str | None
    total: PnlFigures  # the resellers straight below only (their own resellers are inside)
    items: list[ResellersPnlRow]  # every reseller below, its whole tree


def _figs(f: pnl.Figures) -> dict[str, object]:
    return {
        "installed": f.installed,
        "revenue": f.revenue,
        "supplier_cost": f.supplier_cost,
        "bonus_cost": f.bonus_cost,
        "sim_cost": f.sim_cost,
        "commission": f.commission,
        "costs": f.costs,
        "net": f.net,
        "estimated": f.estimated,
    }


def _when(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v).replace(tzinfo=None) if v else None


@router.get("/resellers/{tenant_id}/pnl", response_model=ResellerPnl)
def reseller_pnl(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    since: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}-\d{2}$")] = None,
    until: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}-\d{2}$")] = None,
) -> ResellerPnl:
    """Profit or loss on one reseller (and the resellers below it) for the account whose
    catalogue it sells; for anyone else (a reseller above it, an account further up) 404."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if t.type is not TenantType.RESELLER or stock.owner_of(db, t) != ctx.user.tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    r = pnl.report(db, ctx.user.tenant_id, t.id, _when(since), _when(until))
    names = {
        x.id: x.name
        for x in db.scalars(select(Tenant).where(Tenant.id.in_(list(r.by_reseller) or [t.id])))
    }
    return ResellerPnl(
        currency=r.currency,
        total=PnlFigures(**_figs(r.total)),
        by_plan=[
            PnlLine(key=k, label=label, **_figs(f))
            for k, (label, f) in sorted(r.by_plan.items(), key=lambda x: -x[1][1].revenue)
        ],
        by_month=[
            PnlLine(key=k, label=k, **_figs(f)) for k, f in sorted(r.by_month.items(), reverse=True)
        ],
        by_reseller=[
            PnlLine(key=str(k), label=names.get(k, "?"), **_figs(f))
            for k, f in r.by_reseller.items()
        ],
    )


@router.get("/resellers-pnl", response_model=ResellersPnl)
def resellers_pnl(
    db: DbDep,
    ctx: ViewCtx,
    since: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}-\d{2}$")] = None,
    until: Annotated[str | None, Query(pattern=r"^\d{4}-\d{2}-\d{2}$")] = None,
) -> ResellersPnl:
    """Profit or loss on every reseller selling the caller's catalogues."""
    me = ctx.user.tenant_id
    below = descendants(db, me, include_self=False)
    rows = list(
        db.scalars(
            select(Tenant).where(Tenant.id.in_(below or [me]), Tenant.type == TenantType.RESELLER)
        )
    )
    total = pnl.Figures()
    items: list[ResellersPnlRow] = []
    prof = db.get(TenantProfile, me)
    currency = prof.currency if prof else None
    for t in rows:
        if stock.owner_of(db, t) != me:
            continue
        r = pnl.report(db, me, t.id, _when(since), _when(until))
        items.append(ResellersPnlRow(reseller_id=t.id, **_figs(r.total)))
        parent = db.get(Tenant, t.parent_id) if t.parent_id else None
        if parent is None or parent.type is not TenantType.RESELLER:
            total.add(r.total)
    return ResellersPnl(
        currency=currency,
        total=PnlFigures(**_figs(total)),
        items=items,
    )
