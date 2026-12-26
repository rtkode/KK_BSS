"""Prepaid wallets: what each sale was for (eSIM or MVNO)

wallet_entries.service and wallet_holds.service: "esim" for a travel plan sold in a shop, "mvno"
for a mobile subscription's bill. Everything so far was an eSIM sale: MVNO bills reach wallets
from now on.

Revision ID: 0101
Revises: 0100
Create Date: 2026-12-26 04:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0101"
down_revision: str | None = "0100"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    if "service" not in _columns("wallet_entries"):
        op.add_column("wallet_entries", sa.Column("service", sa.String(8), nullable=True))
    op.execute("UPDATE wallet_entries SET service = 'esim'"
               " WHERE kind IN ('sale', 'refund') AND service IS NULL")  # fmt: skip
    if "service" not in _columns("wallet_holds"):
        op.add_column(
            "wallet_holds",
            sa.Column("service", sa.String(8), nullable=False, server_default="esim"),
        )


def downgrade() -> None:
    for table in ("wallet_holds", "wallet_entries"):
        if "service" in _columns(table):
            op.drop_column(table, "service")
