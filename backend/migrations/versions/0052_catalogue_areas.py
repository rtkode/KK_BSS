"""catalogue areas: single-country catalogues with many countries, regional ones by region

A single-country catalogue can hold many countries, each sold at its own price; a regional or
global one holds regions (`partner_catalogues.areas`), each sold at its own price. Bundles keep
a price per area (`partner_catalogue_bundles.area_prices`) and an order keeps the area it sold
(`store_orders.area`). Catalogues saved before keep working as one area.

Revision ID: 0052
Revises: 0051
Create Date: 2026-12-08 11:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0052"
down_revision: str | None = "0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("partner_catalogues", sa.Column("areas", sa.JSON(), nullable=True))
    op.execute("UPDATE partner_catalogues SET areas = JSON_ARRAY()")
    op.alter_column("partner_catalogues", "areas", existing_type=sa.JSON(), nullable=False)
    op.add_column("partner_catalogue_bundles",
                  sa.Column("area_prices", sa.JSON(), nullable=True))  # fmt: skip
    op.add_column("store_orders", sa.Column("area", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("store_orders", "area")
    op.drop_column("partner_catalogue_bundles", "area_prices")
    op.drop_column("partner_catalogues", "areas")
