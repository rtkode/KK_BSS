"""suppliers.plan_types: a supplier can offer data-only plans, full-service plans or both

Until now a supplier was either data only or full service, read from `services` (data, voice,
SMS). `plan_types` holds the plan types it offers, any of "data" and "full". Existing suppliers
keep what they had (one not set up yet stays empty): those with voice or SMS become ["full"], the rest ["data"]. What is already
in use is kept working too: a supplier that has data-only SIMs (D) or data-only catalogue
bundles also gets "data", and one with full-service SIMs (F) or bundles also gets "full", so no
stock is refused and no plan leaves a shop because of this change.

Revision ID: 0038
Revises: 0037
Create Date: 2026-11-30 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0038"
down_revision: str | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("suppliers", sa.Column("plan_types", sa.JSON(), nullable=True))
    full = "(JSON_CONTAINS(services, '\"voice\"') OR JSON_CONTAINS(services, '\"sms\"'))"
    uses = (
        "(EXISTS (SELECT 1 FROM sim_cards x WHERE x.supplier_id = suppliers.id"
        " AND x.service_type = '{sim}') OR EXISTS (SELECT 1 FROM partner_catalogue_bundles b"
        " JOIN partner_catalogues c ON c.id = b.catalogue_id"
        " WHERE c.supplier_id = suppliers.id AND b.service = '{plan}'))"
    )
    data = f"(NOT {full} OR {uses.format(sim='D', plan='data')})"
    full_used = f"({full} OR {uses.format(sim='F', plan='full')})"
    op.execute(
        "UPDATE suppliers SET plan_types = CASE"  # noqa: S608 (fixed SQL, no user input)
        " WHEN JSON_LENGTH(services) = 0 THEN JSON_ARRAY()"  # not set up yet
        f" WHEN {data} AND {full_used} THEN JSON_ARRAY('data', 'full')"
        f" WHEN {full_used} THEN JSON_ARRAY('full') ELSE JSON_ARRAY('data') END"
    )
    op.alter_column("suppliers", "plan_types", existing_type=sa.JSON(), nullable=False)


def downgrade() -> None:
    op.drop_column("suppliers", "plan_types")
