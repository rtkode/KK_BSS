"""partner network: partner profiles, onboarding status, module access level, suppliers per
partner, SIM stock allocated to partners

Revision ID: 0014
Revises: 0013
Create Date: 2026-11-23 12:10:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column(
        "tenants",
        "status",
        existing_type=sa.Enum("active", "suspended", name="tenant_status"),
        type_=sa.Enum("active", "suspended", "onboarding", name="tenant_status"),
        existing_nullable=False,
    )
    op.add_column(
        "tenant_modules",
        sa.Column("access", sa.String(length=10), nullable=False, server_default="full"),
    )
    op.create_table(
        "tenant_profiles",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("legal_name", sa.String(length=200), nullable=True),
        sa.Column("segment", sa.String(length=20), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("markets", sa.JSON(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("timezone", sa.String(length=64), nullable=True),
        sa.Column("language", sa.String(length=10), nullable=True),
        sa.Column("registration_number", sa.String(length=60), nullable=True),
        sa.Column("tax_id", sa.String(length=60), nullable=True),
        sa.Column("address_line1", sa.String(length=200), nullable=True),
        sa.Column("address_line2", sa.String(length=200), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("state", sa.String(length=100), nullable=True),
        sa.Column("postal_code", sa.String(length=20), nullable=True),
        sa.Column("website", sa.String(length=255), nullable=True),
        sa.Column("email", sa.String(length=254), nullable=True),
        sa.Column("phone", sa.String(length=40), nullable=True),
        sa.Column("support_email", sa.String(length=254), nullable=True),
        sa.Column("support_phone", sa.String(length=40), nullable=True),
        sa.Column("billing_model", sa.String(length=20), nullable=False),
        sa.Column("billing_email", sa.String(length=254), nullable=True),
        sa.Column("credit_limit", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("payment_terms_days", sa.Integer(), nullable=True),
        sa.Column("commission_pct", sa.Numeric(precision=5, scale=2), nullable=True),
        sa.Column("contract_start", sa.Date(), nullable=True),
        sa.Column("contract_end", sa.Date(), nullable=True),
        sa.Column("contacts", sa.JSON(), nullable=False),
        sa.Column("admin_email", sa.String(length=254), nullable=True),
        sa.Column("admin_name", sa.String(length=200), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("setup_step", sa.Integer(), nullable=False),
        sa.Column("activated_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("activated_by", sa.BINARY(length=16), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(["country_iso2"], ["geo_countries.iso2"], ondelete="RESTRICT"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.UniqueConstraint("code"),
    )
    op.create_table(
        "tenant_suppliers",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("created_by", sa.BINARY(length=16), nullable=True),
        sa.ForeignKeyConstraint(["supplier_id"], ["suppliers.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tenant_id", "supplier_id"),
    )
    op.add_column("sim_cards", sa.Column("partner_id", sa.BINARY(length=16), nullable=True))
    op.add_column("sim_cards", sa.Column("allocated_at", mysql.DATETIME(fsp=6), nullable=True))
    op.create_index("ix_sim_cards_partner_id", "sim_cards", ["partner_id"])
    op.create_foreign_key(
        "fk_sim_cards_partner_id",
        "sim_cards",
        "tenants",
        ["partner_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint("fk_sim_cards_partner_id", "sim_cards", type_="foreignkey")
    op.drop_index("ix_sim_cards_partner_id", table_name="sim_cards")
    op.drop_column("sim_cards", "allocated_at")
    op.drop_column("sim_cards", "partner_id")
    op.drop_table("tenant_suppliers")
    op.drop_table("tenant_profiles")
    op.drop_column("tenant_modules", "access")
    op.execute("UPDATE tenants SET status = 'suspended' WHERE status = 'onboarding'")
    op.alter_column(
        "tenants",
        "status",
        existing_type=sa.Enum("active", "suspended", "onboarding", name="tenant_status"),
        type_=sa.Enum("active", "suspended", name="tenant_status"),
        existing_nullable=False,
    )
