"""Partner invoices: what an account bills a partner below it for a month, from the partner's
rate card and its fixed charges (see app/models/partner_invoice.py, app/services/charges.py).

Partners > (a partner) > Invoices lists the partner's invoices for the account above it: a draft
is worked out for a month and can be worked out again; issuing freezes it and gives it a number;
an issued invoice can be marked paid or voided. Accounts > Invoices received lists the invoices
the caller's own account was sent (no costs: a partner never sees what it costs above).

Viewing needs tenants.view; making, issuing, marking paid and voiding need tenants.rates.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import PartnerInvoice, Tenant
from app.models.base import utcnow
from app.services import audit
from app.services import charges as chg
from app.services import partner_rates as pr

router = APIRouter(tags=["partner invoices"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
RatesCtx = Annotated[SessionContext, Depends(require("tenants.rates"))]
DUE_DAYS = 15  # net 15 unless another due date is given


class InvoiceLineOut(BaseModel):
    kind: str
    label: str
    supplier_id: str | None
    supplier_name: str | None = None
    supply_type: str
    quantity: float
    amount: float
    cost: float | None = None  # only for the account billing


class InvoiceItemOut(BaseModel):
    kind: str
    at: datetime
    account: str | None
    plan: str | None
    iccid: str | None
    quantity: float
    amount: float
    cost: float | None = None


class InvoiceSummary(BaseModel):
    id: str
    tenant_id: uuid.UUID
    issuer_name: str
    partner_id: uuid.UUID
    partner_name: str
    number: str | None
    period_start: date
    period_end: date
    currency: str
    status: str
    total: float
    cost_total: float | None = None
    margin: float | None = None
    due_on: date | None
    issued_at: datetime | None
    paid_at: datetime | None
    voided_at: datetime | None
    created_at: datetime


class InvoiceDetail(InvoiceSummary):
    lines: list[InvoiceLineOut]
    items: list[InvoiceItemOut]
    warnings: list[str]
    notes: str | None
    void_reason: str | None
    issued_by: str | None
    created_by: str | None
    editable: bool


class InvoicesOut(BaseModel):
    invoices: list[InvoiceSummary]
    months_open: list[str]  # recent months with no invoice yet (YYYY-MM)
    can_manage: bool


class MakeIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    notes: str | None = Field(default=None, max_length=2000)


class IssueIn(BaseModel):
    due_on: date | None = None
    notes: str | None = Field(default=None, max_length=2000)


class VoidIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


# ---------------------------------------------------------------- helpers


def _today() -> date:
    return datetime.now(UTC).date()


def _month(m: str) -> tuple[date, date]:
    y, mo = int(m[:4]), int(m[5:7])
    start = date(y, mo, 1)
    nxt = date(y + mo // 12, mo % 12 + 1, 1)
    return start, nxt - timedelta(days=1)


def _f(v: Any) -> float:
    return float(Decimal(str(v or 0)))


def _partner(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if chg.billing_account(db, t) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _invoice(db: Session, partner: Tenant, invoice_id: str) -> PartnerInvoice:
    inv = db.get(PartnerInvoice, invoice_id)
    if inv is None or inv.partner_id != partner.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return inv


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or {None})))}


def _summary(inv: PartnerInvoice, names: dict[uuid.UUID, str], *, costs: bool) -> InvoiceSummary:
    total = _f(inv.total)
    cost = _f(inv.cost_total)
    return InvoiceSummary(
        id=inv.id, tenant_id=inv.tenant_id, issuer_name=names.get(inv.tenant_id, ""),
        partner_id=inv.partner_id, partner_name=names.get(inv.partner_id, ""), number=inv.number,
        period_start=inv.period_start, period_end=inv.period_end, currency=inv.currency,
        status=inv.status, total=total, cost_total=cost if costs else None,
        margin=round(total - cost, 4) if costs else None, due_on=inv.due_on,
        issued_at=inv.issued_at, paid_at=inv.paid_at, voided_at=inv.voided_at,
        created_at=inv.created_at,
    )  # fmt: skip


def _detail(db: Session, inv: PartnerInvoice, *, costs: bool) -> InvoiceDetail:
    names = _names(db, {inv.tenant_id, inv.partner_id})
    sups = pr.supplier_names(db, {ln.get("supplier_id") or "" for ln in inv.lines})
    return InvoiceDetail(
        **_summary(inv, names, costs=costs).model_dump(),
        lines=[InvoiceLineOut(
            kind=ln["kind"], label=ln["label"], supplier_id=ln.get("supplier_id"),
            supplier_name=sups.get(ln.get("supplier_id") or ""),
            supply_type=ln.get("supply_type") or "travel", quantity=_f(ln["quantity"]),
            amount=_f(ln["amount"]), cost=_f(ln["cost"]) if costs else None,
        ) for ln in inv.lines],
        items=[InvoiceItemOut(
            kind=i["kind"], at=datetime.fromisoformat(i["at"]), account=i.get("account"),
            plan=i.get("plan"), iccid=i.get("iccid"), quantity=_f(i.get("quantity", 1)),
            amount=_f(i["amount"]), cost=_f(i["cost"]) if costs else None,
        ) for i in inv.items],
        warnings=list(inv.warnings or []), notes=inv.notes, void_reason=inv.void_reason,
        issued_by=inv.issued_by, created_by=inv.created_by, editable=inv.status == "draft",
    )  # fmt: skip


def _fill(db: Session, inv: PartnerInvoice, partner: Tenant) -> None:
    """Work the invoice out again from the partner's cards and what was sold."""
    b = chg.bill(db, partner, inv.period_start, inv.period_end)
    inv.currency = b.currency
    inv.lines = b.lines()
    inv.items = [{
        "kind": i.kind, "at": i.at.isoformat(), "account": i.account, "plan": i.plan,
        "iccid": i.iccid, "service_id": i.service_id, "supplier_id": i.supplier_id,
        "supply_type": i.supply_type, "quantity": f"{i.quantity:f}",
        "amount": f"{i.amount:f}", "cost": f"{i.cost:f}",
    } for i in b.items]  # fmt: skip
    inv.warnings = b.warnings
    inv.total = b.total.quantize(chg.FOUR)
    inv.cost_total = b.cost_total.quantize(chg.FOUR)


def _record(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice, action: str,
            extra: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=inv.partner_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="partner_invoice", entity_id=inv.id,
        after={"number": inv.number, "period": inv.period_start.isoformat(),
               "status": inv.status, "total": f"{inv.total:f}", **(extra or {})},
    )  # fmt: skip


def _next_number(db: Session, issuer_id: uuid.UUID, start: date) -> str:
    prefix = f"INV-{start:%Y%m}-"
    n = db.scalar(select(func.count()).select_from(PartnerInvoice).where(
        PartnerInvoice.tenant_id == issuer_id,
        PartnerInvoice.number.like(f"{prefix}%")))  # fmt: skip
    return f"{prefix}{(n or 0) + 1:04d}"


def _open(db: Session, partner_id: uuid.UUID, start: date) -> PartnerInvoice | None:
    """The month's invoice that still counts (not voided)."""
    return db.scalar(select(PartnerInvoice).where(
        PartnerInvoice.partner_id == partner_id, PartnerInvoice.period_start == start,
        PartnerInvoice.status != "void"))  # fmt: skip


# ---------------------------------------------------------------- for the account billing


@router.get("/partners/{tenant_id}/invoices", response_model=InvoicesOut)
def list_invoices(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> InvoicesOut:
    t = _partner(db, ctx, tenant_id)
    rows = list(db.scalars(select(PartnerInvoice).where(PartnerInvoice.partner_id == t.id)
                           .order_by(PartnerInvoice.period_start.desc(),
                                     PartnerInvoice.created_at.desc())))  # fmt: skip
    names = _names(db, {t.id, *(r.tenant_id for r in rows)})
    have = {r.period_start for r in rows if r.status != "void"}
    today = _today()
    months: list[str] = []
    y, m = today.year, today.month
    for _ in range(6):
        if date(y, m, 1) not in have:
            months.append(f"{y:04d}-{m:02d}")
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return InvoicesOut(
        invoices=[_summary(r, names, costs=True) for r in rows],
        months_open=months,
        can_manage="tenants.rates" in ctx.permissions,
    )


@router.post("/partners/{tenant_id}/invoices/preview", response_model=InvoiceDetail)
def preview_invoice(tenant_id: uuid.UUID, form: MakeIn, db: DbDep, ctx: ViewCtx
                    ) -> InvoiceDetail:  # fmt: skip
    """The month's invoice as it would be made now (nothing saved)."""
    t = _partner(db, ctx, tenant_id)
    start, end = _month(form.month)
    issuer = chg.billing_account(db, t)
    assert issuer is not None
    inv = PartnerInvoice(id="preview", tenant_id=issuer.id, partner_id=t.id, period_start=start,
                         period_end=end, status="draft", created_at=utcnow())  # fmt: skip
    _fill(db, inv, t)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices", response_model=InvoiceDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def make_invoice(tenant_id: uuid.UUID, form: MakeIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
                 ) -> InvoiceDetail:  # fmt: skip
    """A draft invoice for a month. One invoice per partner and month: a draft is worked out
    again; an issued one has to be voided first."""
    t = _partner(db, ctx, tenant_id)
    start, end = _month(form.month)
    if start > _today():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            ["That month hasn't started yet."])  # fmt: skip
    issuer = chg.billing_account(db, t)
    assert issuer is not None
    inv = _open(db, t.id, start)
    if inv is not None and inv.status != "draft":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            [f"{inv.number} is already issued for that month: void it first."],
        )
    if inv is None:
        inv = PartnerInvoice(
            tenant_id=issuer.id,
            partner_id=t.id,
            period_start=start,
            period_end=end,
            status="draft",
            created_by=ctx.user.email,
        )
        db.add(inv)
    if form.notes is not None:
        inv.notes = form.notes.strip() or None
    _fill(db, inv, t)
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.drafted")
    return _detail(db, inv, costs=True)


@router.get("/partners/{tenant_id}/invoices/{invoice_id}", response_model=InvoiceDetail)
def get_invoice(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, ctx: ViewCtx) -> InvoiceDetail:
    t = _partner(db, ctx, tenant_id)
    return _detail(db, _invoice(db, t, invoice_id), costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/refresh", response_model=InvoiceDetail)
def refresh_invoice(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep,
                    ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    t = _partner(db, ctx, tenant_id)
    inv = _invoice(db, t, invoice_id)
    if inv.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only a draft is worked out again."])
    _fill(db, inv, t)
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.refreshed")
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/issue", response_model=InvoiceDetail)
def issue_invoice(tenant_id: uuid.UUID, invoice_id: str, form: IssueIn, db: DbDep,
                  meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Work the draft out one last time, freeze it and give it its number. Only once the month
    is over, so nothing sold later in the month is missed."""
    t = _partner(db, ctx, tenant_id)
    inv = _invoice(db, t, invoice_id)
    if inv.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, ["This invoice is already issued."])
    if inv.period_end >= _today():
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["The month isn't over yet: issue it from the 1st of next month."],
        )
    _fill(db, inv, t)
    now = utcnow()
    inv.status, inv.issued_at, inv.issued_by = "issued", now, ctx.user.email
    inv.number = _next_number(db, inv.tenant_id, inv.period_start)
    inv.due_on = form.due_on or (now.date() + timedelta(days=DUE_DAYS))
    if form.notes is not None:
        inv.notes = form.notes.strip() or None
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.issued", {"due_on": inv.due_on.isoformat()})
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/paid", response_model=InvoiceDetail)
def mark_paid(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
              ) -> InvoiceDetail:  # fmt: skip
    t = _partner(db, ctx, tenant_id)
    inv = _invoice(db, t, invoice_id)
    if inv.status != "issued":
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only an issued invoice is marked paid."])
    inv.status, inv.paid_at = "paid", utcnow()
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.paid")
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/void", response_model=InvoiceDetail)
def void_invoice(tenant_id: uuid.UUID, invoice_id: str, form: VoidIn, db: DbDep,
                 meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Cancel an issued invoice (kept, with the reason); a new one can then be made for the
    month. A draft is simply deleted."""
    t = _partner(db, ctx, tenant_id)
    inv = _invoice(db, t, invoice_id)
    if inv.status not in ("issued", "paid"):
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only an issued invoice is voided."])
    inv.status, inv.voided_at, inv.void_reason = "void", utcnow(), form.reason.strip()
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.voided", {"reason": inv.void_reason})
    return _detail(db, inv, costs=True)


@router.delete("/partners/{tenant_id}/invoices/{invoice_id}",
               status_code=status.HTTP_204_NO_CONTENT)  # fmt: skip
def delete_draft(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep,
                 ctx: RatesCtx) -> None:  # fmt: skip
    t = _partner(db, ctx, tenant_id)
    inv = _invoice(db, t, invoice_id)
    if inv.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only a draft is deleted."])
    _record(db, meta, ctx, inv, "partner.invoice.deleted")
    db.delete(inv)


@router.get("/invoices/sent", response_model=list[InvoiceSummary])
def sent(db: DbDep, ctx: ViewCtx) -> list[InvoiceSummary]:
    """Invoices the caller's own account made for the partners straight below it."""
    rows = list(db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.tenant_id == ctx.user.tenant_id,
    ).order_by(PartnerInvoice.period_start.desc(), PartnerInvoice.created_at.desc())))  # fmt: skip
    names = _names(db, {ctx.user.tenant_id, *(r.partner_id for r in rows)})
    return [_summary(r, names, costs=True) for r in rows]


# ---------------------------------------------------------------- for the partner billed


@router.get("/invoices/received", response_model=list[InvoiceSummary])
def received(db: DbDep, ctx: ViewCtx) -> list[InvoiceSummary]:
    """Invoices sent to the caller's own account (issued, paid or voided; no drafts)."""
    rows = list(db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.partner_id == ctx.user.tenant_id, PartnerInvoice.status != "draft",
    ).order_by(PartnerInvoice.period_start.desc())))  # fmt: skip
    names = _names(db, {ctx.user.tenant_id, *(r.tenant_id for r in rows)})
    return [_summary(r, names, costs=False) for r in rows]


@router.get("/invoices/received/{invoice_id}", response_model=InvoiceDetail)
def received_one(invoice_id: str, db: DbDep, ctx: ViewCtx) -> InvoiceDetail:
    inv = db.get(PartnerInvoice, invoice_id)
    if inv is None or inv.partner_id != ctx.user.tenant_id or inv.status == "draft":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return _detail(db, inv, costs=False)
