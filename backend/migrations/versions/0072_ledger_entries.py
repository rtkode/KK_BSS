"""Ledger: each account's books with the accounts and suppliers it deals with

ledger_entries holds invoices issued and received, payments both ways, cancellations and retail
money one account collected for another's sale (services/ledger.py). Invoices already issued,
and the ones already marked paid, are posted here so balances start complete.

Revision ID: 0072
Revises: 0071
Create Date: 2026-12-12 15:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision: str = "0072"
down_revision: str | None = "0071"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

MONEY = sa.Numeric(14, 4)


def upgrade() -> None:
    op.create_table(
        "ledger_entries",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("entry_on", sa.Date, nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("counterparty_id", sa.BINARY(16), nullable=True),
        sa.Column("counterparty_supplier_id", sa.String(36), nullable=True),
        sa.Column("invoice_id", sa.String(36), nullable=True),
        sa.Column("payment_id", sa.String(36), nullable=True),
        sa.Column("order_id", sa.String(36), nullable=True),
        sa.Column("debit", MONEY, nullable=False, server_default="0"),
        sa.Column("credit", MONEY, nullable=False, server_default="0"),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("memo", sa.String(200), nullable=True),
        sa.Column("idempotency_key", sa.String(120), nullable=False),
        sa.Column("created_at", DATETIME(fsp=6), nullable=False),
        sa.UniqueConstraint("tenant_id", "idempotency_key", name="uq_ledger_key"),
    )
    op.create_index("ix_ledger_books", "ledger_entries", ["tenant_id", "entry_on"])
    op.create_index("ix_ledger_party", "ledger_entries", ["tenant_id", "counterparty_id"])
    op.create_index("ix_ledger_entries_invoice_id", "ledger_entries", ["invoice_id"])

    # Post what was issued before (no payments were itemised then: a paid one is paid in full).
    bind = op.get_bind()
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = bind.execute(sa.text(
        "SELECT id, tenant_id, partner_id, number, currency, total, status, issued_at, paid_at "
        "FROM partner_invoices WHERE issued_at IS NOT NULL AND status <> 'cancelled' "
        "AND issuer_supplier_id IS NULL"
    )).all()  # fmt: skip
    entries = []
    for r in rows:
        on = r.issued_at.date()
        memo = f"Invoice {r.number}"
        base = {"invoice_id": r.id, "currency": r.currency, "created_at": now, "memo": memo,
                "counterparty_supplier_id": None, "payment_id": None, "order_id": None}  # fmt: skip
        entries.append({**base, "tenant_id": r.tenant_id, "counterparty_id": r.partner_id,
                        "kind": "invoice_out", "debit": r.total, "credit": 0, "entry_on": on,
                        "idempotency_key": f"inv:{r.id}"})  # fmt: skip
        entries.append({**base, "tenant_id": r.partner_id, "counterparty_id": r.tenant_id,
                        "kind": "invoice_in", "debit": 0, "credit": r.total, "entry_on": on,
                        "idempotency_key": f"inv:{r.id}"})  # fmt: skip
        if r.status == "paid":
            paid_on = (r.paid_at or r.issued_at).date()
            entries.append({**base, "tenant_id": r.tenant_id, "counterparty_id": r.partner_id,
                            "kind": "payment_in", "debit": 0, "credit": r.total,
                            "entry_on": paid_on, "idempotency_key": f"paid:{r.id}"})  # fmt: skip
            entries.append({**base, "tenant_id": r.partner_id, "counterparty_id": r.tenant_id,
                            "kind": "payment_out", "debit": r.total, "credit": 0,
                            "entry_on": paid_on, "idempotency_key": f"paid:{r.id}"})  # fmt: skip
    if entries:
        table = sa.table("ledger_entries", *[sa.column(k) for k in entries[0]], sa.column("id"))
        op.bulk_insert(table, [{**e, "id": str(uuid.uuid4())} for e in entries])


def downgrade() -> None:
    op.drop_table("ledger_entries")
