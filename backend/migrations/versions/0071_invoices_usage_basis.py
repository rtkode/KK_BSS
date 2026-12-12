"""Partner invoices on usage: itemised lines, the full status life cycle, payments, tax, and
what the platform owes suppliers

partner_invoices gains basis (usage / allowance: every invoice made before is allowance),
issuer_supplier_id (supplier payables), tax, subtotal, adjustment and paid totals, the count of
charges with no rate, and generated / approved stamps. Status grows to draft, generated,
approved, issued, partially_paid, paid, overdue, cancelled ("void" becomes "cancelled").
partner_invoice_lines holds a usage invoice's lines; invoice_payments the money received.

Revision ID: 0071
Revises: 0070
Create Date: 2026-12-12 13:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision: str = "0071"
down_revision: str | None = "0070"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = DATETIME(fsp=6)
MONEY = sa.Numeric(14, 4)


def upgrade() -> None:
    op.alter_column("partner_invoices", "status", existing_type=sa.String(8),
                    type_=sa.String(16), existing_nullable=False)  # fmt: skip
    op.execute("UPDATE partner_invoices SET status = 'cancelled' WHERE status = 'void'")
    add = lambda c: op.add_column("partner_invoices", c)  # noqa: E731
    add(sa.Column("basis", sa.String(10), nullable=False, server_default="allowance"))
    add(sa.Column("issuer_supplier_id", sa.String(36), nullable=True))
    add(sa.Column("tax_pct", sa.Numeric(5, 2), nullable=False, server_default="0"))
    add(sa.Column("subtotal", MONEY, nullable=False, server_default="0"))
    add(sa.Column("tax_total", MONEY, nullable=False, server_default="0"))
    add(sa.Column("adjustment_total", MONEY, nullable=False, server_default="0"))
    add(sa.Column("paid_total", MONEY, nullable=False, server_default="0"))
    add(sa.Column("missing_rates", sa.Integer(), nullable=False, server_default="0"))
    add(sa.Column("generated_at", DT, nullable=True))
    add(sa.Column("approved_at", DT, nullable=True))
    add(sa.Column("approved_by", sa.String(254), nullable=True))
    add(sa.Column("accepted_reason", sa.String(500), nullable=True))
    op.execute("UPDATE partner_invoices SET subtotal = total")
    op.execute("UPDATE partner_invoices SET paid_total = total WHERE status = 'paid'")
    op.create_index("ix_partner_invoices_issuer_supplier_id", "partner_invoices",
                    ["issuer_supplier_id"])  # fmt: skip
    op.alter_column("partner_invoices", "basis", server_default="usage",
                    existing_type=sa.String(10), existing_nullable=False)  # fmt: skip

    op.create_table(
        "partner_invoice_lines",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("invoice_id", sa.String(36), nullable=False),
        sa.Column("sort", sa.Integer(), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("supplier_id", sa.String(36), nullable=True),
        sa.Column("country_iso2", sa.String(2), nullable=True),
        sa.Column("quantity", sa.Numeric(18, 6), nullable=False),
        sa.Column("unit", sa.String(8), nullable=False),
        sa.Column("unit_rate", sa.Numeric(16, 8), nullable=True),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("cost", MONEY, nullable=True),
        sa.Column("rate_card_id", sa.String(36), nullable=True),
        sa.Column("rate_card_version", sa.Integer(), nullable=True),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("records", sa.Integer(), nullable=False),
        sa.Column("missing", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["invoice_id"], ["partner_invoices.id"], ondelete="CASCADE",
                                name=op.f("fk_partner_invoice_lines_invoice_id_partner_invoices")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_invoice_lines")),
    )  # fmt: skip
    op.create_index("ix_partner_invoice_lines_invoice_id", "partner_invoice_lines", ["invoice_id"])
    op.create_table(
        "invoice_payments",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("invoice_id", sa.String(36), nullable=False),
        sa.Column("paid_on", sa.Date(), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("method", sa.String(30), nullable=True),
        sa.Column("reference", sa.String(120), nullable=True),
        sa.Column("note", sa.String(500), nullable=True),
        sa.Column("recorded_by", sa.String(254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["invoice_id"], ["partner_invoices.id"], ondelete="CASCADE",
                                name=op.f("fk_invoice_payments_invoice_id_partner_invoices")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invoice_payments")),
    )  # fmt: skip
    op.create_index("ix_invoice_payments_invoice_id", "invoice_payments", ["invoice_id"])


def downgrade() -> None:
    op.drop_table("invoice_payments")
    op.drop_table("partner_invoice_lines")
    op.drop_index("ix_partner_invoices_issuer_supplier_id", "partner_invoices")
    for c in ("accepted_reason", "approved_by", "approved_at", "generated_at", "missing_rates",
              "paid_total", "adjustment_total", "tax_total", "subtotal", "tax_pct",
              "issuer_supplier_id", "basis"):  # fmt: skip
        op.drop_column("partner_invoices", c)
    op.execute("UPDATE partner_invoices SET status = 'void' WHERE status = 'cancelled'")
    op.execute("UPDATE partner_invoices SET status = 'issued' "
               "WHERE status NOT IN ('draft', 'issued', 'paid', 'void')")  # fmt: skip
    op.alter_column("partner_invoices", "status", existing_type=sa.String(16),
                    type_=sa.String(8), existing_nullable=False)  # fmt: skip
