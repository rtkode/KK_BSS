"""promotions: promo codes and automatic discounts on a partner's catalogues and bundles

Revision ID: 0027
Revises: 0026
Create Date: 2026-11-27 12:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

RATE = sa.Numeric(precision=14, scale=6)
DT = mysql.DATETIME(fsp=6)
PAGE = ("Promotions", "/promotions", "ticket", "Promo codes and discounts on catalogues",
        "promo.view")  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "promotions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("badge", sa.String(length=40), nullable=True),
        sa.Column("color", sa.String(length=20), nullable=True),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("code_prefix", sa.String(length=20), nullable=True),
        sa.Column("offer", sa.String(length=12), nullable=False),
        sa.Column("value", RATE, nullable=False),
        sa.Column("max_discount", RATE, nullable=True),
        sa.Column("min_price", RATE, nullable=True),
        sa.Column("scope", sa.String(length=10), nullable=False),
        sa.Column("catalogue_ids", sa.JSON(), nullable=False),
        sa.Column("bundle_ids", sa.JSON(), nullable=False),
        sa.Column("service", sa.String(length=4), nullable=True),
        sa.Column("starts_at", DT, nullable=False),
        sa.Column("ends_at", DT, nullable=True),
        sa.Column("weekdays", sa.JSON(), nullable=False),
        sa.Column("usage_limit", sa.Integer(), nullable=True),
        sa.Column("per_customer", sa.Integer(), nullable=True),
        sa.Column("new_customers", sa.Boolean(), nullable=False),
        sa.Column("usage_count", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_promotions_tenant_id_tenants"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_promotions")),
    )  # fmt: skip
    op.create_index(op.f("ix_promotions_tenant_id"), "promotions", ["tenant_id"])
    op.create_index(op.f("ix_promotions_status"), "promotions", ["status"])
    op.create_table(
        "promo_codes",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("promotion_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("code", sa.String(length=40), nullable=False),
        sa.Column("max_uses", sa.Integer(), nullable=True),
        sa.Column("used", sa.Integer(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["promotion_id"], ["promotions.id"],
                                name=op.f("fk_promo_codes_promotion_id_promotions"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_promo_codes")),
        sa.UniqueConstraint("tenant_id", "code", name="uq_promo_codes_tenant_code"),
    )  # fmt: skip
    op.create_index(op.f("ix_promo_codes_promotion_id"), "promo_codes", ["promotion_id"])
    op.create_table(
        "promo_redemptions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("promotion_id", sa.String(length=36), nullable=False),
        sa.Column("code_id", sa.String(length=36), nullable=True),
        sa.Column("customer_ref", sa.String(length=120), nullable=True),
        sa.Column("order_ref", sa.String(length=120), nullable=True),
        sa.Column("bundle_id", sa.String(length=36), nullable=True),
        sa.Column("price", RATE, nullable=False),
        sa.Column("discount", RATE, nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["promotion_id"], ["promotions.id"],
                                name=op.f("fk_promo_redemptions_promotion_id_promotions"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["code_id"], ["promo_codes.id"],
                                name=op.f("fk_promo_redemptions_code_id_promo_codes"),
                                ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_promo_redemptions")),
    )  # fmt: skip
    op.create_index(op.f("ix_promo_redemptions_promotion_id"), "promo_redemptions",
                    ["promotion_id"])  # fmt: skip
    op.create_index(op.f("ix_promo_redemptions_customer_ref"), "promo_redemptions",
                    ["customer_ref"])  # fmt: skip
    _menu_up()


def _menu_up() -> None:
    """Promotions goes under Partners, right after Catalogues."""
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
    after = None
    for anchor in ("/catalogues", "/network"):  # after Catalogues, else after Partner network
        after = conn.execute(
            sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == anchor)
        ).first()
        if after is not None and after.parent_id is not None:
            break
    if after is None or after.parent_id is None:
        return  # both were moved to the top or removed by hand: leave the menu alone
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": after.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("promo_redemptions")
    op.drop_table("promo_codes")
    op.drop_table("promotions")
