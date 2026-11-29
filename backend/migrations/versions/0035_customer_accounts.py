"""customer accounts: shop customers sign in with an emailed code; one owner per eSIM

- customer_login_codes and customer_sessions for the shops' customer area.
- customer_sims: the eSIM is the primary key, so the database refuses a second owner for one
  ICCID. Filled from the eSIMs already issued.

Revision ID: 0035
Revises: 0034
Create Date: 2026-11-29 10:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

DT = mysql.DATETIME(fsp=6)

revision: str = "0035"
down_revision: str | None = "0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "customer_login_codes",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("ip", sa.String(length=45), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("expires_at", DT, nullable=False),
        sa.Column("used_at", DT, nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_login_codes_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_login_codes")),
    )
    op.create_index(
        "ix_customer_login_codes_lookup",
        "customer_login_codes",
        ["tenant_id", "email", "created_at"],
        unique=False,
    )
    op.create_table(
        "customer_sessions",
        sa.Column("id", sa.String(length=64), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("last_seen_at", DT, nullable=False),
        sa.Column("expires_at", DT, nullable=False),
        sa.Column("ip", sa.String(length=45), nullable=True),
        sa.Column("user_agent", sa.String(length=200), nullable=True),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_customer_sessions_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_sessions_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_sessions")),
    )
    op.create_index(
        op.f("ix_customer_sessions_customer_id"), "customer_sessions", ["customer_id"], unique=False
    )
    op.create_index(
        op.f("ix_customer_sessions_expires_at"), "customer_sessions", ["expires_at"], unique=False
    )
    op.create_index(
        op.f("ix_customer_sessions_tenant_id"), "customer_sessions", ["tenant_id"], unique=False
    )
    op.create_table(
        "customer_sims",
        sa.Column("sim_id", sa.String(length=36), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("iccid", sa.String(length=22), nullable=False),
        sa.Column("assigned_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_customer_sims_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["sim_id"],
            ["sim_cards.id"],
            name=op.f("fk_customer_sims_sim_id_sim_cards"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_sims_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("sim_id", name=op.f("pk_customer_sims")),
        sa.UniqueConstraint("iccid", name=op.f("uq_customer_sims_iccid")),
    )
    op.create_index(
        op.f("ix_customer_sims_customer_id"), "customer_sims", ["customer_id"], unique=False
    )
    op.create_index(
        op.f("ix_customer_sims_tenant_id"), "customer_sims", ["tenant_id"], unique=False
    )
    op.add_column("customers", sa.Column("last_login_at", DT, nullable=True))
    # The owners of the eSIMs already issued (the first service for each SIM).
    op.execute("""
        INSERT INTO customer_sims (sim_id, customer_id, tenant_id, iccid, assigned_at)
        SELECT s.sim_id, s.customer_id, s.tenant_id, c.iccid, COALESCE(s.issued_at, s.created_at)
        FROM customer_services s JOIN sim_cards c ON c.id = s.sim_id
        WHERE s.sim_id IS NOT NULL AND s.id = (
            SELECT s2.id FROM customer_services s2 WHERE s2.sim_id = s.sim_id
            ORDER BY s2.created_at LIMIT 1)
    """)


def downgrade() -> None:
    op.drop_column("customers", "last_login_at")
    op.drop_table("customer_sims")
    op.drop_table("customer_sessions")
    op.drop_table("customer_login_codes")
