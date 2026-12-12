"""Usage-based billing: the commercial chain on each plan, and rated charges

customer_services.chain keeps the selling account and every account above it (up to the
platform) as they were when the plan was sold. Plans sold before get the chain of today's tree.

rated_charges holds every billable event (usage record or fixed charge) priced once per
commercial relationship, at that relationship's rate card version in force when it happened
(see app/models/billing.py). Partitioned by month of occurred_at like usage_records, so it has
no foreign keys; idempotency_key + occurred_at is unique, so rating can run again safely.

Revision ID: 0070
Revises: 0069
Create Date: 2026-12-12 11:30:00
"""

from collections.abc import Sequence
from datetime import date

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.mysql import DATETIME

revision: str = "0070"
down_revision: str | None = "0069"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FIRST = date(2026, 1, 1)
UNTIL = date(2028, 1, 1)
DT = DATETIME(fsp=6)


def _months() -> list[str]:
    parts = [f"PARTITION p_old VALUES LESS THAN (TO_DAYS('{FIRST.isoformat()}'))"]
    d = FIRST
    while d < UNTIL:
        nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
        parts.append(f"PARTITION p{d:%Y%m} VALUES LESS THAN (TO_DAYS('{nxt.isoformat()}'))")
        d = nxt
    parts.append("PARTITION pmax VALUES LESS THAN MAXVALUE")
    return parts


def upgrade() -> None:
    op.add_column("customer_services", sa.Column("chain", sa.JSON(), nullable=True))
    op.create_table(
        "rated_charges",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("occurred_at", DT, nullable=False),
        sa.Column("period", sa.String(7), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("kind", sa.String(24), nullable=False),
        sa.Column("usage_id", sa.String(36), nullable=True),
        sa.Column("customer_service_id", sa.String(36), nullable=True),
        sa.Column("sim_id", sa.String(36), nullable=True),
        sa.Column("iccid", sa.String(22), nullable=True),
        sa.Column("supplier_id", sa.String(36), nullable=False),
        sa.Column("supply_type", sa.String(10), nullable=False, server_default="travel"),
        sa.Column("country_iso2", sa.String(2), nullable=True),
        sa.Column("seller_id", sa.BINARY(16), nullable=True),
        sa.Column("level", sa.Integer(), nullable=False),
        sa.Column("payer_id", sa.BINARY(16), nullable=False),
        sa.Column("payee_id", sa.BINARY(16), nullable=True),
        sa.Column("payee_supplier_id", sa.String(36), nullable=True),
        sa.Column("quantity", sa.Numeric(18, 6), nullable=False),
        sa.Column("unit", sa.String(8), nullable=False),
        sa.Column("unit_rate", sa.Numeric(16, 8), nullable=True),
        sa.Column("amount", sa.Numeric(16, 6), nullable=True),
        sa.Column("currency", sa.String(3), nullable=False, server_default="USD"),
        sa.Column("rate_card_id", sa.String(36), nullable=True),
        sa.Column("rate_card_version", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(12), nullable=False, server_default="rated"),
        sa.Column("invoice_id", sa.String(36), nullable=True),
        sa.Column("adjusts_id", sa.String(36), nullable=True),
        sa.Column("idempotency_key", sa.String(160), nullable=False),
        sa.Column("note", sa.String(255), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.PrimaryKeyConstraint("id", "occurred_at", name=op.f("pk_rated_charges")),
        sa.UniqueConstraint("idempotency_key", "occurred_at", name="uq_rated_charges_key"),
    )
    for name, cols in (
        ("ix_rated_charges_payer", ["payer_id", "period"]),
        ("ix_rated_charges_payee", ["payee_id", "period"]),
        ("ix_rated_charges_supplier", ["payee_supplier_id", "period"]),
        ("ix_rated_charges_usage", ["usage_id"]),
        ("ix_rated_charges_invoice", ["invoice_id"]),
        ("ix_rated_charges_service", ["customer_service_id"]),
    ):
        op.create_index(name, "rated_charges", cols)
    op.execute(
        "ALTER TABLE rated_charges PARTITION BY RANGE (TO_DAYS(occurred_at)) ("
        + ", ".join(_months())
        + ")"
    )


def downgrade() -> None:
    op.drop_table("rated_charges")
    op.drop_column("customer_services", "chain")
