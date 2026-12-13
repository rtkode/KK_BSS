"""Usage-basis invoices: add up the rated charges between two immediate parties.

A partner invoice (account above -> partner) holds the rated charges where the partner is the
payer and the account above the payee; a supplier invoice (supplier -> platform) those where the
platform pays that supplier (level 0). Charges from the period (by when they happened) and any
adjustments booked in it are taken, as long as no other invoice holds them. Lines group them by
kind, place, rate and rate card version; the ICCID detail stays in rated_charges (CSV export).

Issuing stamps the charges with the invoice, so they are never billed twice; cancelling frees
them. An issued invoice never changes: corrections arrive as adjustments on a later one.
"""

from __future__ import annotations

import csv
import io
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    InvoicePayment,
    PartnerInvoice,
    PartnerInvoiceLine,
    RatedCharge,
    Tenant,
    TenantProfile,
    UsageRecord,
)
from app.models.base import utcnow
from app.models.partner_invoice import OPEN_STATUSES
from app.services import charges as chg
from app.services import ledger, rating

FOUR = Decimal("0.0001")
KIND_ORDER = ["data", "voice", "sms", "esim_activation", "psim_activation", "psim_delivery",
              "network_fee_esim", "plan_charge", "network_fee_recharge",
              "monthly_recharge"]  # fmt: skip
LABELS = {"data": "Data", "voice": "Voice", "sms": "SMS", **chg.LABELS}


class InvoiceError(Exception):
    def __init__(self, message: str, code: int = 409) -> None:
        super().__init__(message)
        self.message, self.code = message, code


def q4(v: Decimal) -> Decimal:
    return v.quantize(FOUR, ROUND_HALF_UP)


def bounds(inv: PartnerInvoice) -> tuple[datetime, datetime]:
    s, e = inv.period_start, inv.period_end
    return (datetime(s.year, s.month, s.day, tzinfo=UTC),
            datetime(e.year, e.month, e.day, tzinfo=UTC) + timedelta(days=1))  # fmt: skip


def _parties(inv: PartnerInvoice) -> list[Any]:
    if inv.issuer_supplier_id:
        return [RatedCharge.payer_id == inv.tenant_id, RatedCharge.level == 0,
                RatedCharge.payee_supplier_id == inv.issuer_supplier_id]  # fmt: skip
    return [RatedCharge.payer_id == inv.partner_id, RatedCharge.payee_id == inv.tenant_id]


def rows_for(db: Session, inv: PartnerInvoice) -> list[RatedCharge]:
    """The charges this invoice holds (issued) or would hold (not issued yet)."""
    lo, hi = bounds(inv)
    if inv.status in ("issued", "partially_paid", "paid", "overdue"):
        return list(db.scalars(select(RatedCharge).where(RatedCharge.invoice_id == inv.id)))
    return list(db.scalars(select(RatedCharge).where(
        *_parties(inv), RatedCharge.status != "void",
        RatedCharge.occurred_at >= lo, RatedCharge.occurred_at < hi,
        or_(RatedCharge.invoice_id.is_(None), RatedCharge.invoice_id == inv.id),
    )))  # fmt: skip


def _base(key: str) -> str | None:
    return None if key.startswith("adj:") else key.rsplit(":", 1)[0]


def _issuer_costs(db: Session, inv: PartnerInvoice, rows: list[RatedCharge]) -> dict[str, Decimal]:
    """What the issuer itself pays above for the same events (its margin on the invoice)."""
    if inv.issuer_supplier_id or not rows:
        return {}
    lo, hi = bounds(inv)
    wanted = {b for r in rows if (b := _base(r.idempotency_key))}
    out: dict[str, Decimal] = {}
    for key, amount in db.execute(
        select(RatedCharge.idempotency_key, RatedCharge.amount).where(
            RatedCharge.payer_id == inv.tenant_id, RatedCharge.status != "void",
            RatedCharge.occurred_at >= lo, RatedCharge.occurred_at < hi)
    ).all():  # fmt: skip
        b = _base(key)
        if b in wanted and amount is not None:
            out[b] = out.get(b, Decimal(0)) + amount
    return out


@dataclass
class Filled:
    rows: int
    missing: int
    lines: list[PartnerInvoiceLine]


def basis_for(db: Session, partner_id: Any) -> str:
    """Fixed-billing partners keep the allowance basis (plans x card rates); the rest usage."""
    prof = db.get(TenantProfile, partner_id)
    return "allowance" if prof is not None and prof.billing_type == "fixed" else "usage"


def _fill_allowance(db: Session, inv: PartnerInvoice) -> Filled:
    partner = db.get(Tenant, inv.partner_id)
    assert partner is not None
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
    inv.subtotal = q4(b.total)
    inv.adjustment_total = Decimal(0)
    inv.tax_total = q4(inv.subtotal * (inv.tax_pct or 0) / 100)
    inv.total = q4(inv.subtotal + inv.tax_total)
    inv.cost_total = q4(b.cost_total)
    inv.missing_rates = 0
    return Filled(rows=len(b.items), missing=0, lines=[])


def fill(db: Session, inv: PartnerInvoice, *, rate: bool = True, save: bool = True) -> Filled:
    """Rate what is due for the period, then work the invoice's lines and totals out again.
    save=False (a preview) keeps the lines out of the database."""
    if inv.basis == "allowance":
        return _fill_allowance(db, inv)
    if rate:
        rating.rate_period(db, inv.period_start, inv.period_end)
    rows = rows_for(db, inv)
    costs = _issuer_costs(db, inv, rows)
    groups: dict[tuple[Any, ...], dict[str, Any]] = {}
    currencies: Counter[str] = Counter()
    for r in rows:
        adj = r.source == "adjustment"
        k = (adj, r.kind, r.country_iso2 or "", r.unit, r.unit_rate, r.rate_card_id,
             r.rate_card_version, r.supplier_id)  # fmt: skip
        g = groups.setdefault(k, {"q": Decimal(0), "a": Decimal(0), "c": Decimal(0), "n": 0,
                                  "m": 0, "src": r.source})  # fmt: skip
        g["q"] += r.quantity
        g["a"] += r.amount or 0
        g["c"] += costs.get(_base(r.idempotency_key) or "", Decimal(0))
        g["n"] += 1
        g["m"] += r.status == "missing_rate"
        currencies[r.currency] += 1
    if save:
        for old in list(db.scalars(select(PartnerInvoiceLine).where(
                PartnerInvoiceLine.invoice_id == inv.id))):  # fmt: skip
            db.delete(old)
        db.flush()
    made: list[PartnerInvoiceLine] = []

    def order(k: tuple[Any, ...]) -> tuple[Any, ...]:
        kind = k[1]
        return (k[0], KIND_ORDER.index(kind) if kind in KIND_ORDER else 99, k[2], k[4] or 0)

    subtotal = adj_total = cost_total = Decimal(0)
    missing = 0
    for i, k in enumerate(sorted(groups, key=order)):
        g = groups[k]
        adj, kind, iso, unit, unit_rate, card_id, version, sid = k
        label = LABELS.get(kind, kind) + (" (adjustment)" if adj else "")
        amount = q4(g["a"])
        ln = PartnerInvoiceLine(
            invoice_id=inv.id, sort=i, kind=kind, label=label, source=g["src"], supplier_id=sid,
            country_iso2=iso or None, quantity=g["q"], unit=unit, unit_rate=unit_rate,
            amount=amount, cost=None if inv.issuer_supplier_id else q4(g["c"]),
            rate_card_id=card_id, rate_card_version=version, period_start=inv.period_start,
            period_end=inv.period_end, records=g["n"], missing=g["m"],
        )  # fmt: skip
        made.append(ln)
        if save:
            db.add(ln)
        subtotal += amount
        adj_total += amount if adj else 0
        cost_total += g["c"]
        missing += g["m"]
    warnings: list[str] = []
    if missing:
        warnings.append(f"{missing} charge(s) have no rate on the card: fix the rate card (or "
                        "accept them with a reason) before approving.")  # fmt: skip
    if len(currencies) > 1:
        warnings.append("Charges are in more than one currency (" + ", ".join(sorted(currencies))
                        + "): totals add them as they are.")  # fmt: skip
    if inv.issuer_supplier_id:
        warnings += _reconcile(db, rows)
    inv.currency = currencies.most_common(1)[0][0] if currencies else (inv.currency or "USD")
    inv.lines, inv.items = [], []
    inv.subtotal = q4(subtotal)
    inv.adjustment_total = q4(adj_total)
    inv.tax_total = q4(subtotal * (inv.tax_pct or 0) / 100)
    inv.total = q4(inv.subtotal + inv.tax_total)
    inv.cost_total = q4(cost_total)
    inv.missing_rates = missing
    inv.warnings = warnings
    if save:
        db.flush()
    return Filled(rows=len(rows), missing=missing, lines=made)


def _reconcile(db: Session, rows: list[RatedCharge]) -> list[str]:
    """Compare what we rated at the supplier's card with the charge on its own CDRs."""
    ids = [r.usage_id for r in rows if r.usage_id]
    if not ids:
        return []
    ours = sum((r.amount or Decimal(0) for r in rows if r.usage_id), Decimal(0))
    theirs = Decimal(0)
    priced = 0
    for i in range(0, len(ids), 500):
        got = db.execute(select(func.count(UsageRecord.supplier_charge),
                                func.sum(UsageRecord.supplier_charge))
                         .where(UsageRecord.id.in_(ids[i:i + 500]))).one()  # fmt: skip
        priced += got[0] or 0
        theirs += got[1] or 0
    if not priced:
        return []
    diff = q4(ours - theirs)
    if diff == 0:
        return []
    return [
        f"The supplier's own CDR charges add up to {q4(theirs):f}, our rating to "
        f"{q4(ours):f} ({diff:+f}) for {priced} record(s) that carry a charge."
    ]


# ---------------------------------------------------------------- life cycle


def effective_status(inv: PartnerInvoice, today: date | None = None) -> str:
    today = today or utcnow().date()
    if inv.status in ("issued", "partially_paid") and inv.due_on and inv.due_on < today \
            and (inv.paid_total or 0) < (inv.total or 0):  # fmt: skip
        return "overdue"
    return inv.status


def balance(inv: PartnerInvoice) -> Decimal:
    return q4(Decimal(inv.total or 0) - Decimal(inv.paid_total or 0))


def generate(db: Session, inv: PartnerInvoice) -> None:
    if inv.status not in ("draft", "generated"):
        raise InvoiceError("Only a draft is generated.")
    fill(db, inv)
    inv.status, inv.generated_at = "generated", utcnow()


def _mark_accepted(inv: PartnerInvoice) -> None:
    """Once approved with a reason, the missing-rate warning says so instead of asking."""
    inv.warnings = [
        f"{inv.missing_rates} charge(s) have no rate on the card and are billed at 0 "
        "(approved with a reason)."
        if "no rate on the card" in w
        else w
        for w in inv.warnings or []
    ]


def approve(db: Session, inv: PartnerInvoice, by: str, reason: str | None = None) -> None:
    if inv.status not in ("draft", "generated", "approved"):
        raise InvoiceError("Only an invoice not issued yet is approved.")
    fill(db, inv)
    if inv.missing_rates and not (reason and reason.strip()):
        raise InvoiceError(f"missing_rates:{inv.missing_rates}")
    now = utcnow()
    inv.generated_at = inv.generated_at or now
    inv.status, inv.approved_at, inv.approved_by = "approved", now, by
    inv.accepted_reason = reason.strip()[:500] if inv.missing_rates and reason else None
    if inv.accepted_reason:
        _mark_accepted(inv)


def issue(db: Session, inv: PartnerInvoice, by: str, number: str, due_on: date) -> None:
    """Freeze the invoice: approve it on the way when it has nothing missing, stamp its
    charges, give it its number and due date."""
    if inv.status not in ("draft", "generated", "approved"):
        raise InvoiceError("This invoice is already issued.")
    if inv.status != "approved":
        approve(db, inv, by)
    else:
        # Usage may have arrived since approval: bill exactly what is stamped. New charges with
        # no rate were not part of what was accepted, so they need approving again.
        accepted, reason = inv.missing_rates, inv.accepted_reason
        fill(db, inv)
        if inv.missing_rates > accepted:  # approve it again (with a reason) first
            raise InvoiceError(f"missing_rates:{inv.missing_rates}")
        if reason:
            inv.accepted_reason = reason
            _mark_accepted(inv)
    ids = [r.id for r in rows_for(db, inv)] if inv.basis == "usage" else []
    for i in range(0, len(ids), 500):
        db.execute(update(RatedCharge).where(RatedCharge.id.in_(ids[i:i + 500]))
                   .values(invoice_id=inv.id))  # fmt: skip
    now = utcnow()
    inv.status, inv.issued_at, inv.issued_by = "issued", now, by
    inv.number, inv.due_on = number, due_on
    db.flush()
    ledger.post_invoice(db, inv)
    db.flush()


def cancel(db: Session, inv: PartnerInvoice, reason: str) -> None:
    if inv.status in ("draft", "generated", "approved", "cancelled"):
        raise InvoiceError("Only an issued invoice is cancelled.")
    db.execute(update(RatedCharge).where(RatedCharge.invoice_id == inv.id).values(invoice_id=None))
    inv.status, inv.voided_at, inv.void_reason = "cancelled", utcnow(), reason.strip()[:500]
    db.flush()
    ledger.post_cancel(db, inv)
    db.flush()


def add_payment(db: Session, inv: PartnerInvoice, amount: Decimal, paid_on: date, *, by: str,
                method: str | None = None, reference: str | None = None,
                note: str | None = None) -> InvoicePayment:  # fmt: skip
    if effective_status(inv) not in OPEN_STATUSES:
        raise InvoiceError("Payments are recorded on issued invoices that are not paid yet.")
    amount = q4(amount)
    if amount <= 0:
        raise InvoiceError("The amount must be more than zero.", 422)
    if amount > balance(inv):
        raise InvoiceError(f"That is more than the {balance(inv):f} still owed.", 422)
    p = InvoicePayment(invoice_id=inv.id, paid_on=paid_on, amount=amount, currency=inv.currency,
                       method=method, reference=reference, note=note, recorded_by=by)  # fmt: skip
    db.add(p)
    inv.paid_total = q4(Decimal(inv.paid_total or 0) + amount)
    if balance(inv) <= 0:
        inv.status, inv.paid_at = "paid", utcnow()
    else:
        inv.status = "partially_paid"
    db.flush()
    ledger.post_payment(db, inv, p)
    db.flush()
    return p


def payments(db: Session, inv: PartnerInvoice) -> list[InvoicePayment]:
    q = select(InvoicePayment).where(InvoicePayment.invoice_id == inv.id)
    return list(db.scalars(q.order_by(InvoicePayment.paid_on, InvoicePayment.created_at)))


def lines(db: Session, inv: PartnerInvoice) -> list[PartnerInvoiceLine]:
    return list(db.scalars(select(PartnerInvoiceLine).where(
        PartnerInvoiceLine.invoice_id == inv.id).order_by(PartnerInvoiceLine.sort)))  # fmt: skip


def items_csv(db: Session, inv: PartnerInvoice) -> bytes:
    """Every charge on the invoice: when, ICCID, kind, quantity, rate, card version, amount."""
    rows = sorted(rows_for(db, inv), key=lambda r: (r.occurred_at, r.kind))
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["occurred_at", "iccid", "kind", "country", "quantity", "unit", "unit_rate",
                "amount", "currency", "rate_card_version", "status", "source"])  # fmt: skip
    for r in rows:
        w.writerow([r.occurred_at.isoformat(), r.iccid or "", r.kind, r.country_iso2 or "",
                    f"{r.quantity:f}", r.unit, f"{r.unit_rate:f}" if r.unit_rate is not None
                    else "", f"{r.amount:f}" if r.amount is not None else "", r.currency,
                    r.rate_card_version or "", r.status, r.source])  # fmt: skip
    return buf.getvalue().encode()


def open_for(db: Session, conds: Iterable[Any], start: date) -> PartnerInvoice | None:
    """The period's invoice that still counts (not cancelled)."""
    return db.scalar(select(PartnerInvoice).where(
        *conds, PartnerInvoice.period_start == start,
        PartnerInvoice.status != "cancelled"))  # fmt: skip


def refresh_overdue(db: Session, invoices: Iterable[PartnerInvoice]) -> None:
    today = utcnow().date()
    for inv in invoices:
        st = effective_status(inv, today)
        if st != inv.status:
            inv.status = st
