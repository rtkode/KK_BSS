"""Storefronts: which front end a shop runs on

`framework` is "static" (the shop's template: a built React site the API serves, as before) or
"nextjs" (the shared Next.js storefront server renders every page on the server, so search engines
read the plans, prices and countries; see storefront-next/). Every shop stays on "static".

Revision ID: 0084
Revises: 0083
Create Date: 2026-12-17 07:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0084"
down_revision: str | None = "0083"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("storefronts")}
    if "framework" not in cols:
        op.add_column(
            "storefronts",
            sa.Column("framework", sa.String(10), nullable=False, server_default="static"),
        )


def downgrade() -> None:
    op.drop_column("storefronts", "framework")
