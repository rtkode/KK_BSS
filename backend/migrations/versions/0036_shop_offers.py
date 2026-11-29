"""shop offers: promotions a shop shows its customers at checkout

- promotions.in_shop: the promotion is listed as an offer in the account's shop, where a
  customer sees how many there are, reads the details and applies one (or removes it).
- promotions.terms: the small print shown with the offer.

Revision ID: 0036
Revises: 0035
Create Date: 2026-11-29 15:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0036"
down_revision: str | None = "0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "promotions",
        sa.Column("in_shop", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("promotions", sa.Column("terms", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("promotions", "terms")
    op.drop_column("promotions", "in_shop")
