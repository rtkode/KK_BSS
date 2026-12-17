"""Storefronts: the result of checking a shop's own domain

A partner who bought a domain elsewhere connects it in a window on the Storefront page: it lists
the DNS records to add at the registrar and a Check button looks the domain up. The last result
is kept (domain_status: waiting / pointing / connected, with when it was checked and when it
first connected) so the page shows it.

Revision ID: 0085
Revises: 0084
Create Date: 2026-12-17 10:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0085"
down_revision: str | None = "0084"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("storefronts")}
    if "domain_status" not in cols:
        op.add_column("storefronts", sa.Column("domain_status", sa.String(20), nullable=True))
    if "domain_checked_at" not in cols:
        op.add_column("storefronts", sa.Column("domain_checked_at", sa.DateTime(), nullable=True))
    if "domain_connected_at" not in cols:
        op.add_column("storefronts", sa.Column("domain_connected_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column("storefronts", "domain_connected_at")
    op.drop_column("storefronts", "domain_checked_at")
    op.drop_column("storefronts", "domain_status")
