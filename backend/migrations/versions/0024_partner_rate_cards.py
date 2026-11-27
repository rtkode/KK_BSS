"""partner rate cards: selling prices per partner with the cost and margin of each line

Revision ID: 0024
Revises: 0023
Create Date: 2026-11-27 06:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

RATE = sa.Numeric(precision=14, scale=6)


def upgrade() -> None:
    op.create_table(
        "partner_rate_cards",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=True),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("supplier_ids", sa.JSON(), nullable=False),
        sa.Column("source_file", sa.String(length=255), nullable=True),
        sa.Column("copied_from", sa.String(length=36), nullable=True),
        sa.Column("costs_on", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("activated_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("activated_by", sa.String(length=254), nullable=True),
        sa.Column("retired_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_partner_rate_cards_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_rate_cards")),
        sa.UniqueConstraint("tenant_id", "version", name=op.f("uq_partner_rate_cards_tenant_id")),
    )
    op.create_index(
        op.f("ix_partner_rate_cards_tenant_id"), "partner_rate_cards", ["tenant_id"], unique=False
    )
    op.create_index(
        op.f("ix_partner_rate_cards_status"), "partner_rate_cards", ["status"], unique=False
    )
    op.create_table(
        "partner_rates",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("card_id", sa.String(length=36), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=False),
        sa.Column("network", sa.String(length=80), nullable=False),
        sa.Column("mccmnc", sa.String(length=6), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=True),
        sa.Column("cost_data_per_mb", RATE, nullable=True),
        sa.Column("cost_sms", RATE, nullable=True),
        sa.Column("cost_voice_mo", RATE, nullable=True),
        sa.Column("cost_voice_mt", RATE, nullable=True),
        sa.Column("data_per_mb", RATE, nullable=True),
        sa.Column("sms", RATE, nullable=True),
        sa.Column("voice_mo", RATE, nullable=True),
        sa.Column("voice_mt", RATE, nullable=True),
        sa.Column("rules", sa.JSON(), nullable=True),
        sa.Column("notes", sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(
            ["card_id"],
            ["partner_rate_cards.id"],
            name=op.f("fk_partner_rates_card_id_partner_rate_cards"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["country_iso2"],
            ["geo_countries.iso2"],
            name=op.f("fk_partner_rates_country_iso2_geo_countries"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_partner_rates_supplier_id_suppliers"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_rates")),
        sa.UniqueConstraint(
            "card_id", "country_iso2", "mccmnc", "network", name=op.f("uq_partner_rates_card_id")
        ),
    )
    op.create_index(op.f("ix_partner_rates_card_id"), "partner_rates", ["card_id"], unique=False)
    # Onboarding gained a "rate card" step before the review: partners already live count as
    # having every step done (the step count went from 8 to 9).
    op.execute(
        "UPDATE tenant_profiles tp JOIN tenants t ON t.id = tp.tenant_id "
        "SET tp.setup_step = 9 WHERE t.status <> 'onboarding'"
    )


def downgrade() -> None:
    op.execute("UPDATE tenant_profiles SET setup_step = LEAST(setup_step, 8)")
    op.drop_table("partner_rates")
    op.drop_table("partner_rate_cards")
