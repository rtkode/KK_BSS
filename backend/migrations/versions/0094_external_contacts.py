"""External contacts: people from another system, loaded for campaigns

- external_contacts: one per email per account, with the activity category the other system
  gave (registered, not installed, installed, used, recharged + how long ago), subscriber id,
  ICCID, last activity, and the duplicate rows that were not kept (`seen`). Each is linked to
  its campaign contact (source "external", tags "external" + "ext.<category>").
- external_contact_imports: each load and what it did.

Revision ID: 0094
Revises: 0093
Create Date: 2026-12-21 11:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0094"
down_revision: str | None = "0093"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)


def _tenant_fk(table: str) -> sa.Column:
    return sa.Column(
        "tenant_id",
        sa.BINARY(16),
        sa.ForeignKey("tenants.id", name=f"fk_{table}_tenant_id_tenants", ondelete="CASCADE"),
        nullable=False,
    )


def upgrade() -> None:
    have = set(sa.inspect(op.get_bind()).get_table_names())
    if "external_contacts" not in have:
        op.create_table(
            "external_contacts",
            sa.Column("id", sa.String(36), primary_key=True),
            _tenant_fk("external_contacts"),
            sa.Column("email", sa.String(254), nullable=False),
            sa.Column(
                "contact_id",
                sa.String(36),
                sa.ForeignKey(
                    "campaign_contacts.id",
                    name="fk_external_contacts_contact_id_campaign_contacts",
                    ondelete="SET NULL",
                ),
                nullable=True,
            ),
            sa.Column("category", sa.String(48), nullable=False),
            sa.Column("subscriber_id", sa.String(64), nullable=True),
            sa.Column("user_id", sa.String(64), nullable=True),
            sa.Column("iccid", sa.String(32), nullable=True),
            sa.Column("last_activity_at", DT, nullable=True),
            sa.Column("records", sa.Integer(), nullable=False, server_default="1"),
            sa.Column("seen", sa.JSON(), nullable=False),
            sa.Column("import_id", sa.String(36), nullable=True),
            sa.Column("created_at", DT, nullable=False),
            sa.Column("updated_at", DT, nullable=False),
            sa.UniqueConstraint("tenant_id", "email", name="uq_external_contacts_tenant_id_email"),
        )
        op.create_index("ix_external_contacts_tenant_id", "external_contacts", ["tenant_id"])
        op.create_index(
            "ix_external_contacts_tenant_category", "external_contacts", ["tenant_id", "category"]
        )
    if "external_contact_imports" not in have:
        op.create_table(
            "external_contact_imports",
            sa.Column("id", sa.String(36), primary_key=True),
            _tenant_fk("external_contact_imports"),
            sa.Column("file_name", sa.String(200), nullable=True),
            sa.Column("mode", sa.String(10), nullable=False, server_default="replace"),
            sa.Column("rows", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("people", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("duplicates", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("invalid", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("added", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("updated", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("removed", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("counts", sa.JSON(), nullable=False),
            sa.Column("created_by", sa.String(254), nullable=True),
            sa.Column("created_at", DT, nullable=False),
        )
        op.create_index(
            "ix_external_contact_imports_tenant_id", "external_contact_imports", ["tenant_id"]
        )


def downgrade() -> None:
    op.drop_table("external_contact_imports")
    op.drop_table("external_contacts")
