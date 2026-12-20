"""wallet part payment: a plan paid partly from the customer's token wallet, the rest by card

- store_orders.wallet_amount: the money the wallet's tokens cover (the card pays the rest);
- store_orders.token_hold: held (the tokens are kept aside while the customer pays by card),
  captured (the card payment went through: the tokens left the wallet) or released (it didn't).

Revision ID: 0089
Revises: 0088
Create Date: 2026-12-20 07:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0089"
down_revision: str | None = "0088"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("store_orders")}
    if "wallet_amount" not in cols:
        op.add_column("store_orders",
                      sa.Column("wallet_amount", sa.Numeric(14, 2), nullable=True))  # fmt: skip
    if "token_hold" not in cols:
        op.add_column("store_orders", sa.Column("token_hold", sa.String(10), nullable=True))
        op.create_index("ix_store_orders_token_hold", "store_orders",
                        ["customer_id", "token_hold"])  # fmt: skip


def downgrade() -> None:
    op.drop_index("ix_store_orders_token_hold", table_name="store_orders")
    op.drop_column("store_orders", "token_hold")
    op.drop_column("store_orders", "wallet_amount")
