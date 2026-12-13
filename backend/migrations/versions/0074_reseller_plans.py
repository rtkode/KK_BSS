"""Reseller plans and plan-bound SIMs

* reseller_plans: the plans (bundle + area of the giving account's catalogue) a reseller sells.
* sim_cards.plan_bundle_id / plan_area / plan_bound_at: the plan bound to a SIM, started when
  the SIM is installed; installed_at and printed_at (voucher) for the steps that follow.

Revision ID: 0074
Revises: 0073
Create Date: 2026-12-13 09:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0074"
down_revision: str | None = "0073"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ID = sa.String(36)


def upgrade() -> None:
    op.create_table(
        "reseller_plans",
        sa.Column("id", ID, primary_key=True),
        sa.Column("tenant_id", sa.BINARY(16), sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("owner_id", sa.BINARY(16), sa.ForeignKey("tenants.id", ondelete="CASCADE"),
                  nullable=False, index=True),
        sa.Column("bundle_id", ID, sa.ForeignKey("partner_catalogue_bundles.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("area", sa.String(40), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("created_by", sa.String(254), nullable=True),
        sa.UniqueConstraint("tenant_id", "bundle_id", "area", name="uq_reseller_plan"),
    )  # fmt: skip
    op.add_column("sim_cards", sa.Column("plan_bundle_id", ID, nullable=True))
    op.add_column("sim_cards", sa.Column("plan_area", sa.String(40), nullable=False,
                                         server_default=""))  # fmt: skip
    op.add_column("sim_cards", sa.Column("plan_bound_at", sa.DateTime(), nullable=True))
    op.add_column("sim_cards", sa.Column("installed_at", sa.DateTime(), nullable=True))
    op.add_column("sim_cards", sa.Column("printed_at", sa.DateTime(), nullable=True))
    op.create_index("ix_sim_cards_plan_bundle_id", "sim_cards", ["plan_bundle_id"])


def downgrade() -> None:
    op.drop_index("ix_sim_cards_plan_bundle_id", table_name="sim_cards")
    for c in ("printed_at", "installed_at", "plan_bound_at", "plan_area", "plan_bundle_id"):
        op.drop_column("sim_cards", c)
    op.drop_table("reseller_plans")
