"""The ledger: each account's books with every account and supplier it deals with.

Entries are posted when an invoice is issued (receivable in the issuer's books, payable in the
payer's), when a payment is recorded, when an issued invoice is cancelled (reversed), and when
one account's payment gateway collects retail money for another account's sale (prepaid
partners whose customers pay the account above: the collector owes it on to the seller). Each
entry carries an idempotency key, so posting the same thing twice adds nothing.

In an owner's books, debit means more is owed to the owner (or less by it) and credit the other
way round: sum(debit - credit) per counterparty > 0 means the counterparty owes the owner.
Nobody sees another account's books, and supplier entries exist only in the platform's.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import InvoicePayment, LedgerEntry, PartnerInvoice, StoreOrder
from app.models import TenantPaymentGateway as TPG
from app.models.partner_invoice import OPEN_STATUSES

ZERO = Decimal(0)
BUCKETS = ("current", "d1_30", "d31_60", "d61_90", "d90_plus")


def _exists(db: Session, tenant_id: uuid.UUID, key: str) -> bool:
    q = select(LedgerEntry.id).where(LedgerEntry.tenant_id == tenant_id,
                                     LedgerEntry.idempotency_key == key)  # fmt: skip
    return db.scalar(q) is not None


def _post(db: Session, tenant_id: uuid.UUID, key: str, **kw: Any) -> None:
    if not _exists(db, tenant_id, key):
        db.add(LedgerEntry(tenant_id=tenant_id, idempotency_key=key, **kw))


def _sides(inv: PartnerInvoice) -> list[tuple[uuid.UUID, dict[str, Any], bool]]:
    """(books, counterparty, is the issuer's side) for an invoice."""
    if inv.issuer_supplier_id:  # the platform owes a supplier: only the platform's books
        return [(inv.tenant_id, {"counterparty_supplier_id": inv.issuer_supplier_id}, False)]
    return [(inv.tenant_id, {"counterparty_id": inv.partner_id}, True),
            (inv.partner_id, {"counterparty_id": inv.tenant_id}, False)]  # fmt: skip


def post_invoice(db: Session, inv: PartnerInvoice) -> None:
    on = (inv.issued_at or datetime.now()).date()
    for books, party, issuer in _sides(inv):
        _post(db, books, f"inv:{inv.id}", entry_on=on, invoice_id=inv.id, currency=inv.currency,
              kind="invoice_out" if issuer else "invoice_in",
              debit=inv.total if issuer else ZERO, credit=ZERO if issuer else inv.total,
              memo=f"Invoice {inv.number}", **party)  # fmt: skip


def post_payment(db: Session, inv: PartnerInvoice, p: InvoicePayment) -> None:
    for books, party, issuer in _sides(inv):
        _post(db, books, f"pay:{p.id}", entry_on=p.paid_on, invoice_id=inv.id, payment_id=p.id,
              currency=p.currency, kind="payment_in" if issuer else "payment_out",
              debit=ZERO if issuer else p.amount, credit=p.amount if issuer else ZERO,
              memo=f"Payment on {inv.number}" + (f" ({p.reference})" if p.reference else ""),
              **party)  # fmt: skip


def post_cancel(db: Session, inv: PartnerInvoice) -> None:
    on = (inv.voided_at or datetime.now()).date()
    for books, party, issuer in _sides(inv):
        if not _exists(db, books, f"inv:{inv.id}"):
            continue
        _post(db, books, f"cancel:{inv.id}", entry_on=on, invoice_id=inv.id,
              currency=inv.currency, kind="invoice_cancelled",
              debit=ZERO if issuer else inv.total, credit=inv.total if issuer else ZERO,
              memo=f"Invoice {inv.number} cancelled", **party)  # fmt: skip


def sync_retail(db: Session, lo: datetime, hi: datetime) -> int:
    """Retail money a gateway of one account took for another account's sale."""
    rows = db.execute(
        select(StoreOrder, TPG.tenant_id).join(TPG, TPG.id == StoreOrder.gateway_id)
        .where(StoreOrder.status == "paid", StoreOrder.paid_at >= lo, StoreOrder.paid_at < hi,
               TPG.tenant_id != StoreOrder.tenant_id)
    ).all()  # fmt: skip
    n = 0
    for o, collector in rows:
        on = o.paid_at.date() if o.paid_at else date.today()
        key = f"retail:{o.id}"
        if _exists(db, collector, key):
            continue
        memo = f"Order {o.number}: {o.plan_name}"[:200]
        _post(db, collector, key, entry_on=on, kind="retail_collected", order_id=o.id,
              counterparty_id=o.tenant_id, currency=o.currency, debit=ZERO, credit=o.total,
              memo=memo)  # fmt: skip
        _post(db, o.tenant_id, key, entry_on=on, kind="retail_collected", order_id=o.id,
              counterparty_id=collector, currency=o.currency, debit=o.total, credit=ZERO,
              memo=memo)  # fmt: skip
        n += 1
    db.flush()
    return n


# ---------------------------------------------------------------- reading the books


def entries(db: Session, tenant_id: uuid.UUID, *, start: date | None = None,
            end: date | None = None,
            counterparty: str | None = None) -> list[LedgerEntry]:  # fmt: skip
    q = select(LedgerEntry).where(LedgerEntry.tenant_id == tenant_id)
    if start:
        q = q.where(LedgerEntry.entry_on >= start)
    if end:
        q = q.where(LedgerEntry.entry_on <= end)
    if counterparty:
        try:
            q = q.where(LedgerEntry.counterparty_id == uuid.UUID(counterparty))
        except ValueError:
            q = q.where(LedgerEntry.counterparty_supplier_id == counterparty)
    return list(db.scalars(q.order_by(LedgerEntry.entry_on, LedgerEntry.created_at)))


def opening(db: Session, tenant_id: uuid.UUID, before: date, counterparty: str | None) -> Decimal:
    q = select(func.sum(LedgerEntry.debit - LedgerEntry.credit)).where(
        LedgerEntry.tenant_id == tenant_id, LedgerEntry.entry_on < before
    )
    if counterparty:
        try:
            q = q.where(LedgerEntry.counterparty_id == uuid.UUID(counterparty))
        except ValueError:
            q = q.where(LedgerEntry.counterparty_supplier_id == counterparty)
    return Decimal(db.scalar(q) or 0)


def party_balances(db: Session, tenant_id: uuid.UUID) -> dict[tuple[str, str], Decimal]:
    """{(counterparty, currency): debit - credit} over the whole ledger."""
    out: dict[tuple[str, str], Decimal] = {}
    for cp, sup, cur, bal in db.execute(
        select(LedgerEntry.counterparty_id, LedgerEntry.counterparty_supplier_id,
               LedgerEntry.currency, func.sum(LedgerEntry.debit - LedgerEntry.credit))
        .where(LedgerEntry.tenant_id == tenant_id)
        .group_by(LedgerEntry.counterparty_id, LedgerEntry.counterparty_supplier_id,
                  LedgerEntry.currency)
    ).all():  # fmt: skip
        out[(str(cp) if cp else sup or "", cur)] = Decimal(bal or 0)
    return out


@dataclass
class Ageing:
    party: str
    party_kind: str  # account / supplier
    currency: str
    invoices: int = 0
    buckets: dict[str, Decimal] = field(default_factory=lambda: dict.fromkeys(BUCKETS, ZERO))

    @property
    def total(self) -> Decimal:
        return sum(self.buckets.values(), ZERO)


def bucket(due: date | None, today: date) -> str:
    days = (today - due).days if due else 0
    if days <= 0:
        return "current"
    if days <= 30:
        return "d1_30"
    if days <= 60:
        return "d31_60"
    if days <= 90:
        return "d61_90"
    return "d90_plus"


def ageing(invoices: Iterable[PartnerInvoice], party_of: Any, today: date) -> list[Ageing]:
    """Open balances per counterparty, by how long past the due date."""
    out: dict[tuple[str, str], Ageing] = {}
    for inv in invoices:
        if inv.status not in OPEN_STATUSES:
            continue
        owed = Decimal(inv.total or 0) - Decimal(inv.paid_total or 0)
        if owed <= 0:
            continue
        party, kind = party_of(inv)
        a = out.setdefault((party, inv.currency), Ageing(party, kind, inv.currency))
        a.invoices += 1
        a.buckets[bucket(inv.due_on, today)] += owed
    return sorted(out.values(), key=lambda a: -a.total)
