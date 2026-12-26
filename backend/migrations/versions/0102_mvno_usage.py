"""MVNO usage from supplier CDR files

mvno_usage: one row per usage record of a permanent SIM, tied to the subscription that used it:
what it is (data, a call made, a call received, SMS), how much, and whether it was abroad. Use
abroad points at the line of the bill it was priced on (usage_charge_id); empty means it still
waits. usage_records.match_status "mvno" marks the records this is for.

mvno_usage_charges.from_cdr: the line was made from CDRs, so more use can be added to it.

Revision ID: 0102
Revises: 0101
Create Date: 2026-12-26 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0102"
down_revision: str | None = "0101"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "from_cdr" not in {c["name"] for c in insp.get_columns("mvno_usage_charges")}:
        op.add_column(
            "mvno_usage_charges",
            sa.Column("from_cdr", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        )
    if "mvno_usage" in insp.get_table_names():
        return
    op.create_table(
        "mvno_usage",
        sa.Column("usage_id", sa.String(36), nullable=False),
        sa.Column("subscription_id", sa.String(36), nullable=False),
        sa.Column("supplier_id", sa.String(36), nullable=False),
        sa.Column("used_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("country_iso2", sa.String(2), nullable=True),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("quantity", sa.Numeric(16, 6), nullable=False),
        sa.Column("roaming", sa.Boolean(), nullable=False),
        sa.Column("usage_charge_id", sa.String(36), nullable=True),
        sa.PrimaryKeyConstraint("usage_id", name=op.f("pk_mvno_usage")),
        sa.ForeignKeyConstraint(
            ["subscription_id"], ["mvno_subscriptions.id"], ondelete="CASCADE",
            name=op.f("fk_mvno_usage_subscription_id_mvno_subscriptions"),
        ),
    )  # fmt: skip
    op.create_index("ix_mvno_usage_subscription", "mvno_usage", ["subscription_id", "used_at"])
    op.create_index("ix_mvno_usage_waiting", "mvno_usage",
                    ["supplier_id", "roaming", "usage_charge_id"])  # fmt: skip


def downgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "mvno_usage" in insp.get_table_names():
        op.drop_table("mvno_usage")
    if "from_cdr" in {c["name"] for c in insp.get_columns("mvno_usage_charges")}:
        op.drop_column("mvno_usage_charges", "from_cdr")
