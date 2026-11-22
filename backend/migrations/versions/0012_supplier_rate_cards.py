"""supplier rate cards: versions with an effective date, and rates per country / network

Revision ID: 0012
Revises: 0011
Create Date: 2026-11-22 16:11:17.841064
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Menu: "Rate comparison" goes next to "Suppliers", in the same module.
PAGE = (
    "Rate comparison",
    "/suppliers/rates",
    "coins",
    "Supplier rates side by side, per country",
    "suppliers.view",
)


def upgrade() -> None:
    op.create_table(
        "supplier_rate_cards",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=True),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=12), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("source_file", sa.String(length=255), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("published_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("published_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_rate_cards_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_rate_cards")),
        sa.UniqueConstraint(
            "supplier_id", "version", name=op.f("uq_supplier_rate_cards_supplier_id")
        ),
    )
    op.create_index(
        op.f("ix_supplier_rate_cards_effective_from"),
        "supplier_rate_cards",
        ["effective_from"],
        unique=False,
    )
    op.create_index(
        op.f("ix_supplier_rate_cards_status"), "supplier_rate_cards", ["status"], unique=False
    )
    op.create_index(
        op.f("ix_supplier_rate_cards_supplier_id"),
        "supplier_rate_cards",
        ["supplier_id"],
        unique=False,
    )
    op.create_table(
        "supplier_rates",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("card_id", sa.String(length=36), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=False),
        sa.Column("network", sa.String(length=80), nullable=False),
        sa.Column("mccmnc", sa.String(length=6), nullable=False),
        sa.Column("data_per_mb", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("sms", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("voice_mo", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("voice_mt", sa.Numeric(precision=14, scale=6), nullable=True),
        sa.Column("notes", sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(
            ["card_id"],
            ["supplier_rate_cards.id"],
            name=op.f("fk_supplier_rates_card_id_supplier_rate_cards"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["country_iso2"],
            ["geo_countries.iso2"],
            name=op.f("fk_supplier_rates_country_iso2_geo_countries"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_rates")),
        sa.UniqueConstraint(
            "card_id", "country_iso2", "mccmnc", "network", name=op.f("uq_supplier_rates_card_id")
        ),
    )
    op.create_index(op.f("ix_supplier_rates_card_id"), "supplier_rates", ["card_id"], unique=False)
    op.create_index(
        op.f("ix_supplier_rates_country_iso2"), "supplier_rates", ["country_iso2"], unique=False
    )
    _menu_up()


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    suppliers = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == "/suppliers")
    ).first()
    if suppliers is None or suppliers.parent_id is None:
        return  # the Suppliers page was moved or removed by hand: leave the menu alone
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": suppliers.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": suppliers.sequence + 5, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("supplier_rates")
    op.drop_table("supplier_rate_cards")
