"""Partner and supplier invoices (see app/models/partner_invoice.py, app/services/invoicing.py).

Partners > (a partner) > Invoices lists what the account above bills the partner for a month.
Usage-billed partners (the default) are invoiced on the rated charges between the two accounts:
the CDR usage at the partner's rate card version in force when it happened, plus the card's
fixed charges. Fixed-billing partners keep the allowance basis (plans x card rates).

Life cycle: draft -> generated -> approved -> issued -> partially paid / paid; overdue once the
due date passes with money owed; cancelled (only while nothing is paid). Approving with rates
missing needs a reason. Accounts > Invoices received lists what the caller's own account was
sent (no costs: a partner never sees what it costs above).

Supplier invoices (platform only): what the platform owes each supplier for a month, from the
supplier's own rate card, compared with the charges on the supplier's CDRs.

Partner invoices: viewing needs tenants.view, the rest tenants.rates. Supplier invoices:
suppliers.view and suppliers.rates.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require, require_any, tenant_in_scope
from app.models import PartnerInvoice, Supplier, Tenant, TenantType
from app.models.base import utcnow
from app.services import audit
from app.services import charges as chg
from app.services import invoicing as inv_svc
from app.services import partner_rates as pr

router = APIRouter(tags=["partner invoices"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
RatesCtx = Annotated[SessionContext, Depends(require("tenants.rates"))]
# Invoices sent to the caller's own account: its admins see them even when its partner and
# reporting modules are off (a reseller at the bottom of the network still gets billed).
OwnCtx = Annotated[SessionContext, Depends(require_any("tenants.view", "accounts.view",
                                                       "users.manage"))]  # fmt: skip
SupViewCtx = Annotated[SessionContext, Depends(require("suppliers.view"))]
SupRatesCtx = Annotated[SessionContext, Depends(require("suppliers.rates"))]
DUE_DAYS = 15  # net 15 unless another due date is given
ITEMS_SHOWN = 500
SENT = ("issued", "partially_paid", "paid", "overdue", "cancelled")


class InvoiceLineOut(BaseModel):
    kind: str
    label: str
    supplier_id: str | None
    supplier_name: str | None = None
    supply_type: str
    quantity: float
    amount: float
    cost: float | None = None  # only for the account billing
    country_iso2: str | None = None
    unit: str | None = None
    unit_rate: float | None = None
    rate_card_version: int | None = None
    records: int | None = None
    missing: int = 0
    adjustment: bool = False


class InvoiceItemOut(BaseModel):
    kind: str
    at: datetime
    account: str | None
    plan: str | None
    iccid: str | None
    quantity: float
    amount: float
    cost: float | None = None
    country_iso2: str | None = None
    status: str | None = None


class PaymentOut(BaseModel):
    id: str
    paid_on: date
    amount: float
    currency: str
    method: str | None
    reference: str | None
    note: str | None
    recorded_by: str | None
    created_at: datetime


class InvoiceSummary(BaseModel):
    id: str
    tenant_id: uuid.UUID
    issuer_name: str
    partner_id: uuid.UUID
    partner_name: str
    supplier_id: str | None = None
    number: str | None
    period_start: date
    period_end: date
    currency: str
    status: str
    basis: str
    subtotal: float
    tax_pct: float
    tax_total: float
    adjustment_total: float
    total: float
    paid_total: float
    balance: float
    missing_rates: int
    cost_total: float | None = None
    margin: float | None = None
    due_on: date | None
    generated_at: datetime | None
    approved_at: datetime | None
    issued_at: datetime | None
    paid_at: datetime | None
    voided_at: datetime | None
    created_at: datetime


class InvoiceDetail(InvoiceSummary):
    lines: list[InvoiceLineOut]
    items: list[InvoiceItemOut]
    items_total: int
    payments: list[PaymentOut]
    warnings: list[str]
    notes: str | None
    void_reason: str | None
    accepted_reason: str | None
    approved_by: str | None
    issued_by: str | None
    created_by: str | None
    editable: bool


class InvoicesOut(BaseModel):
    invoices: list[InvoiceSummary]
    months_open: list[str]  # recent months with no invoice yet (YYYY-MM)
    can_manage: bool
    basis: str = "usage"  # how this partner's new invoices are worked out


class MakeIn(BaseModel):
    month: str = Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")
    notes: str | None = Field(default=None, max_length=2000)
    tax_pct: float | None = Field(default=None, ge=0, le=100)


class GenerateIn(BaseModel):
    tax_pct: float | None = Field(default=None, ge=0, le=100)
    notes: str | None = Field(default=None, max_length=2000)


class ApproveIn(BaseModel):
    reason: str | None = Field(default=None, max_length=500)  # needed when rates are missing


class IssueIn(BaseModel):
    due_on: date | None = None
    notes: str | None = Field(default=None, max_length=2000)


class PaymentIn(BaseModel):
    amount: float = Field(gt=0)
    paid_on: date | None = None
    method: str | None = Field(default=None, max_length=30)
    reference: str | None = Field(default=None, max_length=120)
    note: str | None = Field(default=None, max_length=500)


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


def _err(e: inv_svc.InvoiceError) -> HTTPException:
    if e.message.startswith("missing_rates:"):
        n = int(e.message.split(":")[1])
        return HTTPException(status.HTTP_409_CONFLICT, ["missing_rates", n])
    return HTTPException(e.code, [e.message])


def _partner(db: Session, ctx: SessionContext, tenant_id: uuid.UUID, *,
             write: bool = False) -> Tenant:  # fmt: skip
    """The partner billed. Only the account that bills it (its parent) sees its invoices and
    works on them; the platform can also read them. Accounts further up never do: they would
    see what the parent charges below it."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    issuer = chg.billing_account(db, t)
    if issuer is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if issuer.id != ctx.user.tenant_id:
        me = db.get(Tenant, ctx.user.tenant_id)
        if write or me is None or me.type is not TenantType.PLATFORM:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _invoice(db: Session, partner: Tenant, invoice_id: str) -> PartnerInvoice:
    inv = db.get(PartnerInvoice, invoice_id)
    if inv is None or inv.partner_id != partner.id or inv.issuer_supplier_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return inv


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or {None})))}


def _summary(inv: PartnerInvoice, names: dict[uuid.UUID, str], *, costs: bool,
             supplier_name: str | None = None) -> InvoiceSummary:  # fmt: skip
    total = _f(inv.total)
    cost = _f(inv.cost_total)
    sub = _f(inv.subtotal)
    show_cost = costs and not inv.issuer_supplier_id
    return InvoiceSummary(
        id=inv.id, tenant_id=inv.tenant_id,
        issuer_name=supplier_name or names.get(inv.tenant_id, ""),
        partner_id=inv.partner_id, partner_name=names.get(inv.partner_id, ""),
        supplier_id=inv.issuer_supplier_id, number=inv.number,
        period_start=inv.period_start, period_end=inv.period_end, currency=inv.currency,
        status=inv_svc.effective_status(inv), basis=inv.basis, subtotal=sub,
        tax_pct=_f(inv.tax_pct), tax_total=_f(inv.tax_total),
        adjustment_total=_f(inv.adjustment_total), total=total, paid_total=_f(inv.paid_total),
        balance=_f(inv_svc.balance(inv)), missing_rates=inv.missing_rates or 0,
        cost_total=cost if show_cost else None,
        margin=round(sub - cost, 4) if show_cost else None, due_on=inv.due_on,
        generated_at=inv.generated_at, approved_at=inv.approved_at, issued_at=inv.issued_at,
        paid_at=inv.paid_at, voided_at=inv.voided_at, created_at=inv.created_at,
    )  # fmt: skip


def _detail(db: Session, inv: PartnerInvoice, *, costs: bool,
            made: list[Any] | None = None) -> InvoiceDetail:  # fmt: skip
    names = _names(db, {inv.tenant_id, inv.partner_id})
    sup_name = None
    if inv.issuer_supplier_id:
        sup = db.get(Supplier, inv.issuer_supplier_id)
        sup_name = sup.name if sup else inv.issuer_supplier_id
    show_cost = costs and not inv.issuer_supplier_id
    lines: list[InvoiceLineOut] = []
    items: list[InvoiceItemOut] = []
    items_total = 0
    if inv.basis == "allowance":
        sups = pr.supplier_names(db, {ln.get("supplier_id") or "" for ln in inv.lines})
        lines = [InvoiceLineOut(
            kind=ln["kind"], label=ln["label"], supplier_id=ln.get("supplier_id"),
            supplier_name=sups.get(ln.get("supplier_id") or ""),
            supply_type=ln.get("supply_type") or "travel", quantity=_f(ln["quantity"]),
            amount=_f(ln["amount"]), cost=_f(ln["cost"]) if show_cost else None,
        ) for ln in inv.lines]  # fmt: skip
        items = [InvoiceItemOut(
            kind=i["kind"], at=datetime.fromisoformat(i["at"]), account=i.get("account"),
            plan=i.get("plan"), iccid=i.get("iccid"), quantity=_f(i.get("quantity", 1)),
            amount=_f(i["amount"]), cost=_f(i["cost"]) if show_cost else None,
        ) for i in inv.items]  # fmt: skip
        items_total = len(items)
    else:
        rows = made if made is not None else inv_svc.lines(db, inv)
        sups = pr.supplier_names(db, {r.supplier_id or "" for r in rows})
        lines = [InvoiceLineOut(
            kind=r.kind, label=r.label, supplier_id=r.supplier_id,
            supplier_name=sups.get(r.supplier_id or ""), supply_type="travel",
            quantity=_f(r.quantity), amount=_f(r.amount),
            cost=_f(r.cost) if show_cost and r.cost is not None else None,
            country_iso2=r.country_iso2, unit=r.unit,
            unit_rate=_f(r.unit_rate) if r.unit_rate is not None else None,
            rate_card_version=r.rate_card_version, records=r.records, missing=r.missing,
            adjustment=r.source == "adjustment",
        ) for r in rows]  # fmt: skip
        charges = sorted(inv_svc.rows_for(db, inv), key=lambda r: (r.occurred_at, r.kind))
        items_total = len(charges)
        items = [InvoiceItemOut(
            kind=r.kind, at=r.occurred_at, account=None, plan=None, iccid=r.iccid,
            quantity=_f(r.quantity), amount=_f(r.amount), country_iso2=r.country_iso2,
            status=r.status,
        ) for r in charges[:ITEMS_SHOWN]]  # fmt: skip
    pays = [] if inv.id == "preview" else inv_svc.payments(db, inv)
    return InvoiceDetail(
        **_summary(inv, names, costs=costs, supplier_name=sup_name).model_dump(),
        lines=lines, items=items, items_total=items_total,
        payments=[PaymentOut(
            id=p.id, paid_on=p.paid_on, amount=_f(p.amount), currency=p.currency,
            method=p.method, reference=p.reference, note=p.note, recorded_by=p.recorded_by,
            created_at=p.created_at,
        ) for p in pays],
        warnings=list(inv.warnings or []), notes=inv.notes, void_reason=inv.void_reason,
        accepted_reason=inv.accepted_reason, approved_by=inv.approved_by,
        issued_by=inv.issued_by, created_by=inv.created_by,
        editable=inv.status in ("draft", "generated"),
    )  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice, action: str,
            extra: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=inv.partner_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="partner_invoice", entity_id=inv.id,
        after={"number": inv.number, "period": inv.period_start.isoformat(),
               "status": inv.status, "total": f"{inv.total:f}",
               "supplier_id": inv.issuer_supplier_id, **(extra or {})},
    )  # fmt: skip


def _next_number(db: Session, inv: PartnerInvoice) -> str:
    prefix = f"{'SUP' if inv.issuer_supplier_id else 'INV'}-{inv.period_start:%Y%m}-"
    n = db.scalar(select(func.count()).select_from(PartnerInvoice).where(
        PartnerInvoice.tenant_id == inv.tenant_id,
        PartnerInvoice.number.like(f"{prefix}%")))  # fmt: skip
    return f"{prefix}{(n or 0) + 1:04d}"


def _months_open(rows: list[PartnerInvoice]) -> list[str]:
    have = {r.period_start for r in rows if r.status != "cancelled"}
    today = _today()
    months: list[str] = []
    y, m = today.year, today.month
    for _ in range(6):
        if date(y, m, 1) not in have:
            months.append(f"{y:04d}-{m:02d}")
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return months


def _set_tax(inv: PartnerInvoice, tax_pct: float | None, notes: str | None) -> None:
    if tax_pct is not None:
        inv.tax_pct = Decimal(str(tax_pct))
    if notes is not None:
        inv.notes = notes.strip() or None


def _make(db: Session, inv: PartnerInvoice | None, form: MakeIn, *, issuer: uuid.UUID,
          partner: uuid.UUID, supplier_id: str | None, basis: str,
          by: str) -> PartnerInvoice:  # fmt: skip
    start, end = _month(form.month)
    if start > _today():
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            ["That month hasn't started yet."])  # fmt: skip
    if inv is not None and inv.status not in ("draft", "generated", "approved"):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            [f"{inv.number} is already issued for that month: cancel it first."],
        )
    if inv is None:
        inv = PartnerInvoice(tenant_id=issuer, partner_id=partner, issuer_supplier_id=supplier_id,
                             period_start=start, period_end=end, status="draft", basis=basis,
                             created_by=by, tax_pct=Decimal(0))  # fmt: skip
        db.add(inv)
        db.flush()
    elif inv.status == "approved":
        inv.status, inv.approved_at, inv.approved_by = "draft", None, None
    _set_tax(inv, form.tax_pct, form.notes)
    inv_svc.fill(db, inv)
    db.flush()
    return inv


# Shared life-cycle steps (partner and supplier invoices).


def _generate(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice,
              form: GenerateIn) -> None:  # fmt: skip
    _set_tax(inv, form.tax_pct, form.notes) if inv.status in ("draft", "generated") else None
    try:
        inv_svc.generate(db, inv)
    except inv_svc.InvoiceError as e:
        raise _err(e) from e
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.generated")


def _approve(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice,
             form: ApproveIn) -> None:  # fmt: skip
    try:
        inv_svc.approve(db, inv, ctx.user.email, form.reason)
    except inv_svc.InvoiceError as e:
        raise _err(e) from e
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.approved",
            {"missing_rates": inv.missing_rates, "reason": inv.accepted_reason})  # fmt: skip


def _issue(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice,
           form: IssueIn) -> None:  # fmt: skip
    if inv.status not in ("draft", "generated", "approved"):
        raise HTTPException(status.HTTP_409_CONFLICT, ["This invoice is already issued."])
    if inv.period_end >= _today():
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["The month isn't over yet: issue it from the 1st of next month."],
        )
    if form.notes is not None:
        inv.notes = form.notes.strip() or None
    due = form.due_on or (_today() + timedelta(days=DUE_DAYS))
    try:
        inv_svc.issue(db, inv, ctx.user.email, _next_number(db, inv), due)
    except inv_svc.InvoiceError as e:
        raise _err(e) from e
    _record(db, meta, ctx, inv, "partner.invoice.issued", {"due_on": due.isoformat()})


def _pay(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice,
         form: PaymentIn | None) -> None:  # fmt: skip
    amount = Decimal(str(form.amount)) if form else inv_svc.balance(inv)
    try:
        p = inv_svc.add_payment(
            db, inv, amount, (form.paid_on if form else None) or _today(), by=ctx.user.email,
            method=form.method if form else None, reference=form.reference if form else None,
            note=form.note if form else None,
        )  # fmt: skip
    except inv_svc.InvoiceError as e:
        raise _err(e) from e
    _record(db, meta, ctx, inv, "partner.invoice.payment",
            {"amount": f"{p.amount:f}", "paid_total": f"{inv.paid_total:f}"})  # fmt: skip


def _cancel(db: Session, meta: MetaDep, ctx: SessionContext, inv: PartnerInvoice,
            form: VoidIn) -> None:  # fmt: skip
    if (inv.paid_total or 0) > 0:
        msg = "Payments are recorded on this invoice: it can't be cancelled."
        raise HTTPException(status.HTTP_409_CONFLICT, [msg])
    try:
        inv_svc.cancel(db, inv, form.reason)
    except inv_svc.InvoiceError as e:
        raise _err(e) from e
    _record(db, meta, ctx, inv, "partner.invoice.cancelled", {"reason": inv.void_reason})


def _csv(db: Session, inv: PartnerInvoice) -> Response:
    if inv.basis != "usage":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    name = inv.number or f"draft-{inv.period_start:%Y-%m}"
    head = {"Content-Disposition": f'attachment; filename="{name}.csv"'}
    return Response(inv_svc.items_csv(db, inv), media_type="text/csv", headers=head)


# ---------------------------------------------------------------- for the account billing


@router.get("/partners/{tenant_id}/invoices", response_model=InvoicesOut)
def list_invoices(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> InvoicesOut:
    t = _partner(db, ctx, tenant_id)
    rows = list(db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.partner_id == t.id, PartnerInvoice.issuer_supplier_id.is_(None),
    ).order_by(PartnerInvoice.period_start.desc(), PartnerInvoice.created_at.desc())))  # fmt: skip
    names = _names(db, {t.id, *(r.tenant_id for r in rows)})
    return InvoicesOut(
        invoices=[_summary(r, names, costs=True) for r in rows],
        months_open=_months_open(rows),
        can_manage="tenants.rates" in ctx.permissions and t.parent_id == ctx.user.tenant_id,
        basis=inv_svc.basis_for(db, t.id),
    )


@router.post("/partners/{tenant_id}/invoices/preview", response_model=InvoiceDetail)
def preview_invoice(tenant_id: uuid.UUID, form: MakeIn, db: DbDep, ctx: ViewCtx
                    ) -> InvoiceDetail:  # fmt: skip
    """The month's invoice as it would be made now from what is rated (nothing saved)."""
    t = _partner(db, ctx, tenant_id)
    start, end = _month(form.month)
    issuer = chg.billing_account(db, t)
    assert issuer is not None
    inv = PartnerInvoice(id="preview", tenant_id=issuer.id, partner_id=t.id, period_start=start,
                         period_end=end, status="draft", created_at=utcnow(),
                         basis=inv_svc.basis_for(db, t.id),
                         tax_pct=Decimal(str(form.tax_pct or 0)),
                         paid_total=Decimal(0))  # fmt: skip
    filled = inv_svc.fill(db, inv, rate=False, save=False)
    return _detail(db, inv, costs=True, made=filled.lines)


@router.post("/partners/{tenant_id}/invoices", response_model=InvoiceDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def make_invoice(tenant_id: uuid.UUID, form: MakeIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
                 ) -> InvoiceDetail:  # fmt: skip
    """A draft invoice for a month. One invoice per partner and month: a draft is worked out
    again; an issued one has to be cancelled first."""
    t = _partner(db, ctx, tenant_id, write=True)
    issuer = chg.billing_account(db, t)
    assert issuer is not None
    start, _ = _month(form.month)
    found = inv_svc.open_for(db, [PartnerInvoice.partner_id == t.id,
                                  PartnerInvoice.issuer_supplier_id.is_(None)], start)  # fmt: skip
    inv = _make(db, found, form, issuer=issuer.id, partner=t.id, supplier_id=None,
                basis=found.basis if found else inv_svc.basis_for(db, t.id),
                by=ctx.user.email)  # fmt: skip
    _record(db, meta, ctx, inv, "partner.invoice.drafted")
    return _detail(db, inv, costs=True)


@router.get("/partners/{tenant_id}/invoices/{invoice_id}", response_model=InvoiceDetail)
def get_invoice(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, ctx: ViewCtx) -> InvoiceDetail:
    t = _partner(db, ctx, tenant_id)
    return _detail(db, _invoice(db, t, invoice_id), costs=True)


@router.get("/partners/{tenant_id}/invoices/{invoice_id}/items.csv")
def invoice_items_csv(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, ctx: ViewCtx
                      ) -> Response:  # fmt: skip
    """Every charge on the invoice, ICCID by ICCID."""
    t = _partner(db, ctx, tenant_id)
    return _csv(db, _invoice(db, t, invoice_id))


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/refresh", response_model=InvoiceDetail)
def refresh_invoice(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep,
                    ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    t = _partner(db, ctx, tenant_id, write=True)
    inv = _invoice(db, t, invoice_id)
    if inv.status not in ("draft", "generated"):
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only a draft is worked out again."])
    inv_svc.fill(db, inv)
    db.flush()
    _record(db, meta, ctx, inv, "partner.invoice.refreshed")
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/generate",
             response_model=InvoiceDetail)  # fmt: skip
def generate_invoice(tenant_id: uuid.UUID, invoice_id: str, form: GenerateIn, db: DbDep,
                     meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _generate(db, meta, ctx, inv, form)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/approve",
             response_model=InvoiceDetail)  # fmt: skip
def approve_invoice(tenant_id: uuid.UUID, invoice_id: str, form: ApproveIn, db: DbDep,
                    meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Approve the invoice. With charges that have no rate, 409 ["missing_rates", n] unless a
    reason is given for billing it as it is."""
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _approve(db, meta, ctx, inv, form)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/issue", response_model=InvoiceDetail)
def issue_invoice(tenant_id: uuid.UUID, invoice_id: str, form: IssueIn, db: DbDep,
                  meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Work the invoice out one last time, freeze it and give it its number. Only once the
    month is over. Not approved yet: approved on the way when no rate is missing."""
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _issue(db, meta, ctx, inv, form)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/payments",
             response_model=InvoiceDetail)  # fmt: skip
def add_payment(tenant_id: uuid.UUID, invoice_id: str, form: PaymentIn, db: DbDep,
                meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _pay(db, meta, ctx, inv, form)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/paid", response_model=InvoiceDetail)
def mark_paid(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
              ) -> InvoiceDetail:  # fmt: skip
    """Record the rest of what is owed as paid today."""
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _pay(db, meta, ctx, inv, None)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/cancel", response_model=InvoiceDetail)
def cancel_invoice(tenant_id: uuid.UUID, invoice_id: str, form: VoidIn, db: DbDep,
                   meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Cancel an issued invoice nothing was paid on (kept, with the reason); its charges are
    freed and a new one can be made for the month. A draft is simply deleted."""
    inv = _invoice(db, _partner(db, ctx, tenant_id, write=True), invoice_id)
    _cancel(db, meta, ctx, inv, form)
    return _detail(db, inv, costs=True)


@router.post("/partners/{tenant_id}/invoices/{invoice_id}/void", response_model=InvoiceDetail)
def void_invoice(tenant_id: uuid.UUID, invoice_id: str, form: VoidIn, db: DbDep,
                 meta: MetaDep, ctx: RatesCtx) -> InvoiceDetail:  # fmt: skip
    """Same as cancel (the older name)."""
    return cancel_invoice(tenant_id, invoice_id, form, db, meta, ctx)


@router.delete("/partners/{tenant_id}/invoices/{invoice_id}",
               status_code=status.HTTP_204_NO_CONTENT)  # fmt: skip
def delete_draft(tenant_id: uuid.UUID, invoice_id: str, db: DbDep, meta: MetaDep,
                 ctx: RatesCtx) -> None:  # fmt: skip
    t = _partner(db, ctx, tenant_id, write=True)
    inv = _invoice(db, t, invoice_id)
    if inv.status not in ("draft", "generated", "approved"):
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only a draft is deleted."])
    _record(db, meta, ctx, inv, "partner.invoice.deleted")
    db.delete(inv)


@router.get("/invoices/sent", response_model=list[InvoiceSummary])
def sent(db: DbDep, ctx: ViewCtx) -> list[InvoiceSummary]:
    """Invoices the caller's own account made for the partners straight below it."""
    rows = list(db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.tenant_id == ctx.user.tenant_id,
        PartnerInvoice.issuer_supplier_id.is_(None),
    ).order_by(PartnerInvoice.period_start.desc(), PartnerInvoice.created_at.desc())))  # fmt: skip
    names = _names(db, {ctx.user.tenant_id, *(r.partner_id for r in rows)})
    return [_summary(r, names, costs=True) for r in rows]


# ---------------------------------------------------------------- for the partner billed


def _was_sent(inv: PartnerInvoice) -> bool:
    return inv.status in SENT and inv.issued_at is not None


@router.get("/invoices/received", response_model=list[InvoiceSummary])
def received(db: DbDep, ctx: OwnCtx) -> list[InvoiceSummary]:
    """Invoices sent to the caller's own account (issued and after; never before issuing)."""
    rows = [r for r in db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.partner_id == ctx.user.tenant_id,
        PartnerInvoice.issuer_supplier_id.is_(None), PartnerInvoice.status.in_(SENT),
    ).order_by(PartnerInvoice.period_start.desc())) if _was_sent(r)]  # fmt: skip
    names = _names(db, {ctx.user.tenant_id, *(r.tenant_id for r in rows)})
    return [_summary(r, names, costs=False) for r in rows]


def _received(db: Session, ctx: SessionContext, invoice_id: str) -> PartnerInvoice:
    inv = db.get(PartnerInvoice, invoice_id)
    if inv is None or inv.partner_id != ctx.user.tenant_id or inv.issuer_supplier_id \
            or not _was_sent(inv):  # fmt: skip
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return inv


@router.get("/invoices/received/{invoice_id}", response_model=InvoiceDetail)
def received_one(invoice_id: str, db: DbDep, ctx: OwnCtx) -> InvoiceDetail:
    return _detail(db, _received(db, ctx, invoice_id), costs=False)


@router.get("/invoices/received/{invoice_id}/items.csv")
def received_items_csv(invoice_id: str, db: DbDep, ctx: OwnCtx) -> Response:
    return _csv(db, _received(db, ctx, invoice_id))


# ---------------------------------------------------------------- supplier invoices (platform)


def _platform(db: Session, ctx: SessionContext) -> Tenant:
    me = db.get(Tenant, ctx.user.tenant_id)
    if me is None or me.type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return me


def _supplier(db: Session, ctx: SessionContext, supplier_id: str) -> tuple[Tenant, Supplier]:
    me = _platform(db, ctx)
    sup = db.get(Supplier, supplier_id)
    if sup is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return me, sup


def _sup_invoice(db: Session, sup: Supplier, invoice_id: str) -> PartnerInvoice:
    inv = db.get(PartnerInvoice, invoice_id)
    if inv is None or inv.issuer_supplier_id != sup.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return inv


@router.get("/suppliers/{supplier_id}/invoices", response_model=InvoicesOut)
def supplier_invoices(supplier_id: str, db: DbDep, ctx: SupViewCtx) -> InvoicesOut:
    """What the platform owes the supplier, month by month (payables)."""
    _, sup = _supplier(db, ctx, supplier_id)
    rows = list(db.scalars(select(PartnerInvoice).where(
        PartnerInvoice.issuer_supplier_id == sup.id,
    ).order_by(PartnerInvoice.period_start.desc(), PartnerInvoice.created_at.desc())))  # fmt: skip
    names = _names(db, {r.tenant_id for r in rows})
    return InvoicesOut(
        invoices=[_summary(r, names, costs=False, supplier_name=sup.name) for r in rows],
        months_open=_months_open(rows), can_manage="suppliers.rates" in ctx.permissions,
    )  # fmt: skip


@router.post("/suppliers/{supplier_id}/invoices", response_model=InvoiceDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def make_supplier_invoice(supplier_id: str, form: MakeIn, db: DbDep, meta: MetaDep,
                          ctx: SupRatesCtx) -> InvoiceDetail:  # fmt: skip
    me, sup = _supplier(db, ctx, supplier_id)
    start, _ = _month(form.month)
    found = inv_svc.open_for(db, [PartnerInvoice.issuer_supplier_id == sup.id], start)
    inv = _make(db, found, form, issuer=me.id, partner=me.id, supplier_id=sup.id, basis="usage",
                by=ctx.user.email)  # fmt: skip
    _record(db, meta, ctx, inv, "supplier.invoice.drafted")
    return _detail(db, inv, costs=False)


@router.get("/suppliers/{supplier_id}/invoices/{invoice_id}", response_model=InvoiceDetail)
def get_supplier_invoice(supplier_id: str, invoice_id: str, db: DbDep, ctx: SupViewCtx
                         ) -> InvoiceDetail:  # fmt: skip
    _, sup = _supplier(db, ctx, supplier_id)
    return _detail(db, _sup_invoice(db, sup, invoice_id), costs=False)


@router.get("/suppliers/{supplier_id}/invoices/{invoice_id}/items.csv")
def supplier_items_csv(supplier_id: str, invoice_id: str, db: DbDep, ctx: SupViewCtx
                       ) -> Response:  # fmt: skip
    _, sup = _supplier(db, ctx, supplier_id)
    return _csv(db, _sup_invoice(db, sup, invoice_id))


@router.post("/suppliers/{supplier_id}/invoices/{invoice_id}/{action}",
             response_model=InvoiceDetail)  # fmt: skip
def supplier_invoice_action(supplier_id: str, invoice_id: str, action: str,
                            body: dict[str, Any], db: DbDep, meta: MetaDep,
                            ctx: SupRatesCtx) -> InvoiceDetail:  # fmt: skip
    """generate, approve, issue (book it as owed), payments, paid, cancel."""
    _, sup = _supplier(db, ctx, supplier_id)
    inv = _sup_invoice(db, sup, invoice_id)
    try:
        if action == "generate":
            _generate(db, meta, ctx, inv, GenerateIn(**body))
        elif action == "approve":
            _approve(db, meta, ctx, inv, ApproveIn(**body))
        elif action == "issue":
            _issue(db, meta, ctx, inv, IssueIn(**body))
        elif action == "payments":
            _pay(db, meta, ctx, inv, PaymentIn(**body))
        elif action == "paid":
            _pay(db, meta, ctx, inv, None)
        elif action == "cancel":
            _cancel(db, meta, ctx, inv, VoidIn(**body))
        else:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    except ValueError as e:  # pydantic validation of the body
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from e
    return _detail(db, inv, costs=False)
