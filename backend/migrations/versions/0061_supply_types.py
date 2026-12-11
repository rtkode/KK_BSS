"""Supplier types: travel, local (MVNO monthly plans), IoT; tagged on stock, rate cards, catalogues

suppliers.supply_types holds one or more types. sim_cards, sim_import_batches,
supplier_rate_cards and partner_catalogues carry the one type each was loaded / made for. The
platform was built as a travel hub, so every supplier and everything already there is travel.

Revision ID: 0061
Revises: 0060
Create Date: 2026-12-11 16:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0061"
down_revision: str | None = "0060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TAGGED = ("sim_cards", "sim_import_batches", "supplier_rate_cards", "partner_catalogues")


def upgrade() -> None:
    op.add_column("suppliers", sa.Column("supply_types", sa.JSON(), nullable=True))
    op.execute("UPDATE suppliers SET supply_types = JSON_ARRAY('travel')")
    op.alter_column("suppliers", "supply_types", existing_type=sa.JSON(), nullable=False)
    for table in TAGGED:
        op.add_column(table, sa.Column("supply_type", sa.String(length=10), nullable=False,
                                       server_default="travel"))  # fmt: skip
    op.create_index("ix_sim_cards_supply_type", "sim_cards", ["supply_type"])


def downgrade() -> None:
    op.drop_index("ix_sim_cards_supply_type", table_name="sim_cards")
    for table in TAGGED:
        op.drop_column(table, "supply_type")
    op.drop_column("suppliers", "supply_types")
