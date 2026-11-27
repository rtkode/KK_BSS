"""partner catalogues: packages a partner sells, with bundles costed from its rate card

Revision ID: 0025
Revises: 0024
Create Date: 2026-11-27 08:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

RATE = sa.Numeric(precision=14, scale=6)
PAGE = ("Catalogues", "/catalogues", "package", "Packages and bundles priced from rate cards",
        "catalogue.view")  # fmt: skip


def _stamps() -> list[sa.Column]:  # type: ignore[type-arg]
    return [
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
    ]


def upgrade() -> None:
    op.create_table(
        "partner_catalogues",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("image_url", sa.String(length=1000), nullable=True),
        sa.Column("icon", sa.String(length=40), nullable=True),
        sa.Column("is_popular", sa.Boolean(), nullable=False),
        sa.Column("is_favorite", sa.Boolean(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("region_id", sa.BINARY(length=16), nullable=True),
        sa.Column("supplier_id", sa.String(length=36), nullable=True),
        sa.Column("countries", sa.JSON(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        *_stamps(),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_partner_catalogues_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["region_id"], ["geo_regions.id"],
                                name=op.f("fk_partner_catalogues_region_id_geo_regions"),
                                ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["supplier_id"], ["suppliers.id"],
                                name=op.f("fk_partner_catalogues_supplier_id_suppliers"),
                                ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_catalogues")),
    )  # fmt: skip
    op.create_index(op.f("ix_partner_catalogues_tenant_id"), "partner_catalogues", ["tenant_id"])
    op.create_index(op.f("ix_partner_catalogues_status"), "partner_catalogues", ["status"])
    op.create_table(
        "partner_catalogue_bundles",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("catalogue_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=True),
        sa.Column("service", sa.String(length=4), nullable=False),
        sa.Column("data_amount", RATE, nullable=False),
        sa.Column("data_unit", sa.String(length=2), nullable=False),
        sa.Column("voice_minutes", sa.Integer(), nullable=True),
        sa.Column("sms_count", sa.Integer(), nullable=True),
        sa.Column("validity_days", sa.Integer(), nullable=False),
        sa.Column("cost", RATE, nullable=True),
        sa.Column("price", RATE, nullable=True),
        sa.Column("price_rule", sa.JSON(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        *_stamps(),
        sa.ForeignKeyConstraint(["catalogue_id"], ["partner_catalogues.id"],
                                name=op.f("fk_partner_catalogue_bundles_catalogue_id_partner_catalogues"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_catalogue_bundles")),
    )  # fmt: skip
    op.create_index(
        op.f("ix_partner_catalogue_bundles_catalogue_id"), "partner_catalogue_bundles",
        ["catalogue_id"],
    )  # fmt: skip
    _menu_up()


def _menu_up() -> None:
    """Catalogues goes under Partners, right after Partner network."""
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
    network = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == "/network")
    ).first()
    if network is None or network.parent_id is None:
        return  # the Partner network page was moved or removed by hand: leave the menu alone
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": network.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": network.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("partner_catalogue_bundles")
    op.drop_table("partner_catalogues")
