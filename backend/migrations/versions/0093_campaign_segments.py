"""Campaign data: tags built from rules, for campaigns to send to

- campaign_segments: per account, a tag (unique per account) with the rules that choose its
  contacts (customer stage, days since joined / last bought, country, ...), whether it is built
  again before each send (live), an optional offer code and offer written into the contacts'
  attributes, and a suggested message for campaigns planned from it.

Revision ID: 0093
Revises: 0092
Create Date: 2026-12-21 10:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0093"
down_revision: str | None = "0092"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)


def upgrade() -> None:
    conn = op.get_bind()
    if "campaign_segments" in set(sa.inspect(conn).get_table_names()):
        return
    op.create_table(
        "campaign_segments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "tenant_id",
            sa.BINARY(16),
            sa.ForeignKey(
                "tenants.id", name="fk_campaign_segments_tenant_id_tenants", ondelete="CASCADE"
            ),
            nullable=False,
        ),
        sa.Column("tag", sa.String(40), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.String(500), nullable=True),
        sa.Column("rules", sa.JSON(), nullable=False),
        sa.Column("live", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("offer_code", sa.String(40), nullable=True),
        sa.Column("offer", sa.String(60), nullable=True),
        sa.Column("plan", sa.JSON(), nullable=False),
        sa.Column("scenario", sa.String(40), nullable=True),
        sa.Column("contacts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("built_at", DT, nullable=True),
        sa.Column("created_by", sa.String(254), nullable=True),
        sa.Column("updated_by", sa.String(254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.UniqueConstraint("tenant_id", "tag", name="uq_campaign_segments_tenant_id_tag"),
    )
    op.create_index("ix_campaign_segments_tenant_id", "campaign_segments", ["tenant_id"])


def downgrade() -> None:
    op.drop_table("campaign_segments")
