"""Bounced campaign emails

campaign_bounce_boxes: the mailbox an account's bounced campaign emails come back to, and how far
it was read. campaign_recipients and campaign_contacts get when and why an email came back; a
contact with bounced_at set is left out of campaigns.

Revision ID: 0107
Revises: 0106
Create Date: 2026-12-30 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from app.models.base import UTCDateTime, UUIDBin

revision: str = "0107"
down_revision: str | None = "0106"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLES = ("campaign_recipients", "campaign_contacts")


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    for table in TABLES:
        have = _columns(table)
        if "bounced_at" not in have:
            op.add_column(table, sa.Column("bounced_at", UTCDateTime(), nullable=True))
        if "bounce_kind" not in have:
            op.add_column(table, sa.Column("bounce_kind", sa.String(12), nullable=True))
    if "campaign_bounce_boxes" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "campaign_bounce_boxes",
        sa.Column("tenant_id", UUIDBin(), nullable=False),
        sa.Column("reading", sa.Boolean(), nullable=False),
        sa.Column("same_login", sa.Boolean(), nullable=False),
        sa.Column("host", sa.String(253), nullable=True),
        sa.Column("port", sa.Integer(), nullable=True),
        sa.Column("username", sa.String(254), nullable=True),
        sa.Column("password_enc", sa.Text(), nullable=True),
        sa.Column("cursor_box", sa.String(40), nullable=True),
        sa.Column("uid_validity", sa.BigInteger(), nullable=True),
        sa.Column("last_uid", sa.BigInteger(), nullable=True),
        sa.Column("last_check_at", UTCDateTime(), nullable=True),
        sa.Column("last_ok", sa.Boolean(), nullable=True),
        sa.Column("last_error", sa.String(300), nullable=True),
        sa.Column("found", sa.Integer(), nullable=False),
        sa.Column("updated_by", UUIDBin(), nullable=True),
        sa.Column("created_at", UTCDateTime(), nullable=False),
        sa.Column("updated_at", UTCDateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_campaign_bounce_boxes_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_campaign_bounce_boxes")),
    )


def downgrade() -> None:
    op.drop_table("campaign_bounce_boxes")
    for table in TABLES:
        op.drop_column(table, "bounce_kind")
        op.drop_column(table, "bounced_at")
