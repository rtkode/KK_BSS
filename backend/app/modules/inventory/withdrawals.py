"""Inventory > Withdraw stock: an account takes SIMs back from an account below it.

Only SIMs still free in the partner's stock (allocated to it, available, not given to anyone)
can be withdrawn, all of them or a number of them, by supplier and kind. They become the
withdrawing account's own stock; the platform's go back to unallocated stock.

A withdrawal needs remarks and an explicit confirmation, and is kept in stock_withdrawals with
who did it. The partner's admins can be emailed about it (opt-in, per withdrawal).

Who can withdraw: the platform with inventory.manage; a partner or reseller with tenants.manage
and its inventory module switched on (inventory.view), from accounts below it only.
"""

from __future__ import annotations

import re
import uuid
from collections import defaultdict
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import SimCard, StockWithdrawal, Supplier, Tenant, TenantType
from app.services import audit, mail
from app.services import partners as partner_svc
from app.services.partners import descendants

router = APIRouter(prefix="/inventory/withdrawals", tags=["inventory"])

Form_ = Literal["esim", "psim"]
Service = Literal["F", "D"]
SERVICE_NAMES = {"F": "full service", "D": "data only"}


def _me(db: Session, ctx: SessionContext) -> Tenant:
    t = db.get(Tenant, ctx.user.tenant_id)
    if t is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return t


def _can_withdraw(tenant: Tenant, perms: set[str]) -> bool:
    if tenant.type is TenantType.PLATFORM:
        return "inventory.manage" in perms
    return "tenants.manage" in perms and "inventory.view" in perms


def _viewer(
    ctx: Annotated[SessionContext, Depends(require("inventory.view"))], db: DbDep
) -> SessionContext:
    return ctx


def _withdrawer(
    ctx: Annotated[SessionContext, Depends(require_any("inventory.manage", "tenants.manage"))],
    db: DbDep,
) -> SessionContext:
    if not _can_withdraw(_me(db, ctx), set(ctx.permissions)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


ViewCtx = Annotated[SessionContext, Depends(_viewer)]
WithdrawCtx = Annotated[SessionContext, Depends(_withdrawer)]


# ---------------------------------------------------------------- schemas


class StockLine(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    service_type: str
    available: int  # free in stock, can be withdrawn
    in_use: int = 0  # reserved, assigned, active, suspended: stays with the partner


class PartnerStock(BaseModel):
    id: uuid.UUID
    name: str
    parent_name: str | None  # the account directly above, when that isn't the caller
    type: TenantType
    status: str
    available: int
    in_use: int
    lines: list[StockLine]


class WithdrawOptions(BaseModel):
    can_withdraw: bool
    # Where withdrawn SIMs go: "unallocated" for the platform, else the caller's own stock.
    destination: Literal["unallocated", "own"]
    account_name: str
    partners: list[PartnerStock]


class WithdrawIn(BaseModel):
    partner_id: uuid.UUID
    supplier_id: str | None = None
    form_factor: Form_ | None = None
    service_type: Service | None = None
    # full: every SIM available that matches; partial: `quantity` SIMs or the listed ICCIDs.
    mode: Literal["full", "partial"] = "partial"
    quantity: int | None = Field(default=None, ge=1, le=1_000_000)
    iccids: list[str] = Field(default_factory=list, max_length=20_000)
    remarks: str = Field(default="", max_length=2000)
    notify: bool = False
    confirm: bool = False
    apply: bool = False

    @field_validator("remarks")
    @classmethod
    def _trim(cls, v: str) -> str:
        return v.strip()


class WithdrawLine(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    service_type: str
    count: int


class WithdrawResult(BaseModel):
    applied: bool
    matched: int  # SIMs that would move / moved
    held: int  # SIMs available that matched the filters
    lines: list[WithdrawLine]
    problems: list[str]
    recipients: list[str]  # who the email goes to if `notify` is ticked
    withdrawal_id: str | None = None
    notified: int = 0


class WithdrawalOut(BaseModel):
    id: str
    at: datetime
    by_account: str
    by_account_id: uuid.UUID
    partner_id: uuid.UUID
    partner_name: str
    mode: str
    quantity: int
    held_before: int
    lines: list[WithdrawLine]
    remarks: str
    notify: bool
    notified: int
    created_by: str | None


# ---------------------------------------------------------------- helpers


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, Tenant]:
    if not ids:
        return {}
    return {t.id: t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}


def _supplier_names(db: Session, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    return dict(db.execute(select(Supplier.id, Supplier.name).where(Supplier.id.in_(ids))).all())  # type: ignore[arg-type]


def _lines(db: Session, sim_ids: list[str]) -> list[WithdrawLine]:
    counts: dict[tuple[str, str, str], int] = defaultdict(int)
    for i in range(0, len(sim_ids), 1000):
        for sup, ff, st, n in db.execute(
            select(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type, func.count())
            .where(SimCard.id.in_(sim_ids[i : i + 1000]))
            .group_by(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type)
        ):
            counts[(sup, ff, st)] += n
    names = _supplier_names(db, {k[0] for k in counts})
    return [
        WithdrawLine(supplier_id=s, supplier_name=names.get(s, s), form_factor=f,
                     service_type=t, count=n)
        for (s, f, t), n in sorted(counts.items(), key=lambda kv: (names.get(kv[0][0], ""), kv[0]))
    ]  # fmt: skip


def _recipients(db: Session, partner: Tenant) -> list[tuple[str, str]]:
    """The partner's people who look after its stock; any active user if none holds the right."""
    return mail.tenant_recipients(db, partner.id, "inventory.view") or mail.tenant_recipients(
        db, partner.id
    )


def _out(w: StockWithdrawal, tenants: dict[uuid.UUID, Tenant]) -> WithdrawalOut:
    by = tenants.get(w.tenant_id)
    to = tenants.get(w.partner_id)
    return WithdrawalOut(
        id=w.id, at=w.created_at, by_account=by.name if by else "", by_account_id=w.tenant_id,
        partner_id=w.partner_id, partner_name=to.name if to else "", mode=w.mode,
        quantity=w.quantity, held_before=w.held_before,
        lines=[WithdrawLine(**x) for x in w.lines], remarks=w.remarks, notify=w.notify,
        notified=w.notified, created_by=w.created_by,
    )  # fmt: skip


def _details(lines: list[WithdrawLine]) -> str:
    kind = {"esim": "eSIM", "psim": "pSIM"}
    return "\n".join(
        f"- {x.count} x {kind.get(x.form_factor, x.form_factor)}, "
        f"{SERVICE_NAMES.get(x.service_type, x.service_type)}, from {x.supplier_name}"
        for x in lines
    )


# ---------------------------------------------------------------- endpoints


@router.get("/options", response_model=WithdrawOptions)
def options(db: DbDep, ctx: ViewCtx) -> WithdrawOptions:
    """Accounts below the caller that hold SIM stock, with what can still be withdrawn."""
    me = _me(db, ctx)
    below = descendants(db, me.id, include_self=False)
    held: dict[uuid.UUID, dict[tuple[str, str, str], list[int]]] = defaultdict(
        lambda: defaultdict(lambda: [0, 0])
    )
    for i in range(0, len(below), 1000):
        for pid, sup, ff, st, state, n in db.execute(
            select(SimCard.partner_id, SimCard.supplier_id, SimCard.form_factor,
                   SimCard.service_type, SimCard.status, func.count())
            .where(SimCard.partner_id.in_(below[i : i + 1000]),
                   SimCard.status.in_(("available", "reserved", "assigned", "active",
                                       "suspended")))
            .group_by(SimCard.partner_id, SimCard.supplier_id, SimCard.form_factor,
                      SimCard.service_type, SimCard.status)
        ):  # fmt: skip
            held[pid][(sup, ff, st)][0 if state == "available" else 1] += n
    if held:
        # A SIM marked available yet given to an account (tenant_id) can't be taken back.
        for pid, sup, ff, st, n in db.execute(
            select(SimCard.partner_id, SimCard.supplier_id, SimCard.form_factor,
                   SimCard.service_type, func.count())
            .where(SimCard.partner_id.in_(list(held)), SimCard.status == "available",
                   SimCard.tenant_id.is_not(None))
            .group_by(SimCard.partner_id, SimCard.supplier_id, SimCard.form_factor,
                      SimCard.service_type)
        ):  # fmt: skip
            c = held[pid][(sup, ff, st)]
            c[0] -= n
            c[1] += n
    tenants = _names(db, set(held))
    parents = _names(db, {t.parent_id for t in tenants.values() if t.parent_id})
    sup_names = _supplier_names(db, {k[0] for v in held.values() for k in v})
    out = []
    for pid, by in held.items():
        t = tenants.get(pid)
        if t is None:
            continue
        lines = sorted(
            (StockLine(supplier_id=s, supplier_name=sup_names.get(s, s), form_factor=f,
                       service_type=st, available=c[0], in_use=c[1])
             for (s, f, st), c in by.items()),
            key=lambda x: (x.supplier_name, x.form_factor, x.service_type),
        )  # fmt: skip
        parent = parents.get(t.parent_id) if t.parent_id and t.parent_id != me.id else None
        out.append(
            PartnerStock(
                id=t.id,
                name=t.name,
                parent_name=parent.name if parent else None,
                type=t.type,
                status=t.status.value,
                available=sum(x.available for x in lines),
                in_use=sum(x.in_use for x in lines),
                lines=lines,
            )
        )
    out.sort(key=lambda p: (p.parent_name is not None, p.parent_name or "", p.name.lower()))
    return WithdrawOptions(
        can_withdraw=_can_withdraw(me, set(ctx.permissions)),
        destination="unallocated" if me.type is TenantType.PLATFORM else "own",
        account_name=me.name,
        partners=out,
    )


@router.post("", response_model=WithdrawResult)
def withdraw(
    form: WithdrawIn, db: DbDep, meta: MetaDep, ctx: WithdrawCtx, mailer: MailerDep
) -> WithdrawResult:
    """Withdraw SIMs still available from an account below. apply=false only says what would
    move; apply=true needs remarks and confirm=true."""
    me = _me(db, ctx)
    partner = tenant_in_scope(db, ctx, form.partner_id, below_only=True)
    iccids = [d for d in (re.sub(r"\D", "", x) for x in form.iccids) if d]
    if form.mode == "partial" and not iccids and not form.quantity:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, ["Say how many SIMs to withdraw."]
        )
    if form.apply:
        if len(form.remarks) < 3:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, ["Add remarks: why the stock is withdrawn."]
            )
        if not form.confirm:
            raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_withdraw"])
    try:
        ids, held, problems = partner_svc.withdraw(
            db, me, partner,
            supplier_id=form.supplier_id, form_factor=form.form_factor,
            service_type=form.service_type,
            quantity=None if form.mode == "full" else form.quantity,
            iccids=iccids if form.mode == "partial" else None,
            apply=form.apply, actor=ctx.user.email,
        )  # fmt: skip
    except partner_svc.PartnerRuleError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    lines = _lines(db, ids)
    recipients = _recipients(db, partner)
    result = WithdrawResult(
        applied=False, matched=len(ids), held=held, lines=lines, problems=problems[:50],
        recipients=[e for e, _ in recipients][:20],
    )  # fmt: skip
    if not form.apply:
        return result
    if not ids:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, ["Nothing available to withdraw."]
        )
    row = StockWithdrawal(
        tenant_id=me.id, partner_id=partner.id, supplier_id=form.supplier_id,
        form_factor=form.form_factor, service_type=form.service_type, mode=form.mode,
        quantity=len(ids), held_before=held, lines=[x.model_dump() for x in lines],
        remarks=form.remarks, notify=form.notify, notified=0, created_by=ctx.user.email,
    )  # fmt: skip
    db.add(row)
    db.flush()
    if form.notify and recipients:
        sent = mailer.send(
            partner.id,
            "partner_stock_withdrawn",
            recipients,
            {
                "withdrawn_by": me.name,
                "partner_name": partner.name,
                "quantity": str(len(ids)),
                "details": _details(lines),
                "remarks": form.remarks,
                "date": datetime.now(UTC).strftime("%d %b %Y"),
            },
        )
        row.notified = len(recipients) if sent else 0
    audit.record(
        db, action="partner.stock_withdrawn", meta=meta, tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="tenant",
        entity_id=str(partner.id), before=None,
        after={"withdrawal_id": row.id, "count": len(ids), "mode": form.mode,
               "supplier_id": form.supplier_id, "remarks": form.remarks,
               "notify": form.notify},
    )  # fmt: skip
    db.commit()
    return result.model_copy(
        update={"applied": True, "withdrawal_id": row.id, "notified": row.notified}
    )


@router.get("", response_model=list[WithdrawalOut])
def history(db: DbDep, ctx: ViewCtx, partner_id: uuid.UUID | None = None,
            limit: int = 200) -> list[WithdrawalOut]:  # fmt: skip
    """Withdrawals made by the caller's account or from accounts below it, newest first; and,
    for a partner, the ones taken from its own stock by the account above."""
    me = _me(db, ctx)
    stmt = select(StockWithdrawal)
    if me.type is not TenantType.PLATFORM:
        mine = descendants(db, me.id)
        stmt = stmt.where(
            or_(StockWithdrawal.tenant_id.in_(mine), StockWithdrawal.partner_id.in_(mine))
        )
    if partner_id:
        stmt = stmt.where(StockWithdrawal.partner_id == partner_id)
    rows = list(
        db.scalars(stmt.order_by(StockWithdrawal.created_at.desc()).limit(min(max(limit, 1), 500)))
    )
    tenants = _names(db, {x for w in rows for x in (w.tenant_id, w.partner_id)})
    return [_out(w, tenants) for w in rows]
