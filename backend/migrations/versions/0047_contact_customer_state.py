"""campaign contacts: customer status (never bought, live plan, plan expired)

Every contact gets `customer_state`: "none" for people who never bought a plan (imported or
added by hand), "active" while they have a live plan and "expired" once their plans ended,
with `plan_ended_at`. It is worked out from the shop each time the contacts are synced, and
`is_active` now always equals state "active" (so contacts who never bought are not active).

Revision ID: 0047
Revises: 0046
Create Date: 2026-12-07 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0047"
down_revision: str | None = "0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "campaign_contacts",
        sa.Column("customer_state", sa.String(length=8), nullable=False, server_default="none"),
    )
    op.add_column(
        "campaign_contacts", sa.Column("plan_ended_at", mysql.DATETIME(fsp=6), nullable=True)
    )
    op.create_index(
        "ix_campaign_contacts_tenant_state", "campaign_contacts", ["tenant_id", "customer_state"]
    )
    op.execute(
        """
        UPDATE campaign_contacts c SET c.customer_state = CASE
            WHEN EXISTS (SELECT 1 FROM customer_services s JOIN customers u ON u.id = s.customer_id
                         WHERE s.customer_id = c.customer_id AND s.status IN ('pending_kyc', 'awaiting_stock', 'ready', 'active')
                         AND u.status = 'active') THEN 'active'
            WHEN EXISTS (SELECT 1 FROM customer_services s WHERE s.customer_id = c.customer_id)
                THEN 'expired'
            ELSE 'none' END
        WHERE c.customer_id IS NOT NULL
        """
    )
    op.execute("UPDATE campaign_contacts SET is_active = (customer_state = 'active')")


def downgrade() -> None:
    op.drop_index("ix_campaign_contacts_tenant_state", table_name="campaign_contacts")
    op.drop_column("campaign_contacts", "plan_ended_at")
    op.drop_column("campaign_contacts", "customer_state")
