"""partner sign-in pages: an account can have its own sign-in page (on by default)

Revision ID: 0023
Revises: 0022
Create Date: 2026-11-25 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "branding",
        sa.Column("own_login_page", sa.Boolean(), nullable=False, server_default=sa.text("1")),
    )
    # Accounts under a partner use their partner's page until they are given their own.
    op.execute(
        "UPDATE branding b JOIN tenants t ON t.id = b.tenant_id "
        "JOIN tenants p ON p.id = t.parent_id "
        "SET b.own_login_page = 0 WHERE p.type <> 'platform'"
    )


def downgrade() -> None:
    op.drop_column("branding", "own_login_page")
