"""Expenses and extra income booked by hand (Accounts > Transactions), and what the profit and
loss report takes from them. See app/models/accounts.py for the idea.

In the reports a transaction counts only in the books of the account it belongs to, on the day it
is booked, and only with live payments (or all): test payments are a rehearsal of the shop, these
are real money. It counts in the report's currency only, like orders.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models import AccountTransaction, StoreOrder, TransactionCategory
from app.services import partner_rates as pr

ZERO = Decimal(0)
UNCATEGORISED = "Uncategorised"


def categories_for(db: Session, tenant_ids: list[uuid.UUID]) -> list[TransactionCategory]:
    """The shared categories, then the own categories of these accounts, in order."""
    return list(db.scalars(
        select(TransactionCategory)
        .where(or_(TransactionCategory.tenant_id.is_(None),
                   TransactionCategory.tenant_id.in_(tenant_ids or [uuid.uuid4()])))
        .order_by(TransactionCategory.kind, TransactionCategory.tenant_id.is_not(None),
                  TransactionCategory.sequence, TransactionCategory.name)
    ))  # fmt: skip


def default_currency(db: Session, tenant_id: uuid.UUID) -> str:
    """The currency a new transaction starts in: the account's last one, else the currency it
    sells in most, else its rate card's, else USD."""
    last = db.scalar(select(AccountTransaction.currency)
                     .where(AccountTransaction.tenant_id == tenant_id)
                     .order_by(AccountTransaction.created_at.desc()).limit(1))  # fmt: skip
    if last:
        return last
    sold = db.scalar(select(StoreOrder.currency).where(StoreOrder.tenant_id == tenant_id)
                     .order_by(StoreOrder.created_at.desc()).limit(1))  # fmt: skip
    if sold:
        return sold
    card = pr.active_card(db, tenant_id)
    return card.currency if card is not None else "USD"


def in_period(db: Session, tenant_id: uuid.UUID, start: date, end: date
              ) -> list[AccountTransaction]:  # fmt: skip
    return list(db.scalars(
        select(AccountTransaction)
        .where(AccountTransaction.tenant_id == tenant_id,
               AccountTransaction.booked_on >= start, AccountTransaction.booked_on <= end)
        .order_by(AccountTransaction.booked_on, AccountTransaction.created_at)
    ).unique())  # fmt: skip


def label(t: AccountTransaction) -> str:
    return t.category.name if t.category is not None else UNCATEGORISED


@dataclass
class Booked:
    """Transactions of one account in one currency, added up."""

    income: Decimal = ZERO
    expenses: Decimal = ZERO
    count: int = 0
    income_by: dict[str, Decimal] = field(default_factory=lambda: defaultdict(lambda: ZERO))
    expenses_by: dict[str, Decimal] = field(default_factory=lambda: defaultdict(lambda: ZERO))

    def add(self, t: AccountTransaction) -> None:
        self.count += 1
        amount = Decimal(t.amount)
        if t.kind == "income":
            self.income += amount
            self.income_by[label(t)] += amount
        else:
            self.expenses += amount
            self.expenses_by[label(t)] += amount

    @property
    def net(self) -> Decimal:
        return self.income - self.expenses


def booked(rows: list[AccountTransaction]) -> Booked:
    b = Booked()
    for t in rows:
        b.add(t)
    return b
