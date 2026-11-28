"""payments: payment gateway master, each account's gateway settings, shop orders

Revision ID: 0030
Revises: 0029
Create Date: 2026-11-28 10:30:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
# (label, route, icon, hint, permission, anchors: the pages it goes after, first found wins)
PAGES = (
    ("Payment gateways", "/master-data/payment-gateways", "credit-card",
     "Payment providers accounts can take shop payments with", "payments.gateways",
     ("/master-data/regions", "/master-data/countries")),
    ("Payments", "/payments", "wallet", "Payment gateway settings and shop payments",
     "payments.view", ("/storefronts", "/promotions", "/catalogues", "/network")),
)  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "payment_gateways",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("setup_step", sa.Integer(), nullable=False),
        sa.Column("allow_test", sa.Boolean(), nullable=False),
        sa.Column("allow_live", sa.Boolean(), nullable=False),
        sa.Column("currencies", sa.JSON(), nullable=False),
        sa.Column("payment_methods", sa.JSON(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("activated_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_payment_gateways")),
        sa.UniqueConstraint("code", name=op.f("uq_payment_gateways_code")),
    )
    op.create_index(op.f("ix_payment_gateways_status"), "payment_gateways", ["status"])
    op.create_table(
        "tenant_payment_gateways",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("gateway_id", sa.String(length=36), nullable=False),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("public", sa.JSON(), nullable=False),
        sa.Column("secrets_enc", sa.Text(), nullable=True),
        sa.Column("secret_hints", sa.JSON(), nullable=False),
        sa.Column("verified_at", DT, nullable=True),
        sa.Column("last_check_at", DT, nullable=True),
        sa.Column("last_check_ok", sa.Boolean(), nullable=True),
        sa.Column("last_check_message", sa.String(length=500), nullable=True),
        sa.Column("activated_at", DT, nullable=True),
        sa.Column("assigned_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_tenant_payment_gateways_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["gateway_id"], ["payment_gateways.id"],
                                name=op.f("fk_tenant_payment_gateways_gateway_id_payment_gateways"),
                                ondelete="RESTRICT"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tenant_payment_gateways")),
        sa.UniqueConstraint("tenant_id", "gateway_id",
                            name=op.f("uq_tenant_payment_gateways_tenant_id")),
    )  # fmt: skip
    op.create_index(op.f("ix_tenant_payment_gateways_tenant_id"), "tenant_payment_gateways",
                    ["tenant_id"])  # fmt: skip
    op.create_index(op.f("ix_tenant_payment_gateways_gateway_id"), "tenant_payment_gateways",
                    ["gateway_id"])  # fmt: skip
    op.create_table(
        "store_orders",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.String(length=24), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("access_key", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("fulfilment", sa.String(length=20), nullable=True),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("bundle_id", sa.String(length=36), nullable=False),
        sa.Column("catalogue_id", sa.String(length=36), nullable=False),
        sa.Column("plan_name", sa.String(length=200), nullable=False),
        sa.Column("data_label", sa.String(length=40), nullable=True),
        sa.Column("validity_days", sa.Integer(), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("price", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("discount", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("total", sa.Numeric(precision=12, scale=2), nullable=False),
        sa.Column("promo_code", sa.String(length=60), nullable=True),
        sa.Column("promotion_id", sa.String(length=36), nullable=True),
        sa.Column("promo_code_id", sa.String(length=36), nullable=True),
        sa.Column("gateway_id", sa.String(length=36), nullable=True),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("mode", sa.String(length=10), nullable=False),
        sa.Column("provider_session_id", sa.String(length=255), nullable=True),
        sa.Column("provider_payment_id", sa.String(length=255), nullable=True),
        sa.Column("checkout_url", sa.Text(), nullable=True),
        sa.Column("paid_at", DT, nullable=True),
        sa.Column("failure_message", sa.String(length=500), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_store_orders_tenant_id_tenants"), ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["gateway_id"], ["tenant_payment_gateways.id"],
                                name=op.f("fk_store_orders_gateway_id_tenant_payment_gateways"),
                                ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_store_orders")),
        sa.UniqueConstraint("number", name=op.f("uq_store_orders_number")),
    )  # fmt: skip
    for col in ("tenant_id", "status", "email", "provider_session_id"):
        op.create_index(op.f(f"ix_store_orders_{col}"), "store_orders", [col])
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
    for label, route, icon, hint, perm, anchors in PAGES:
        if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first():
            continue
        after = None
        for anchor in anchors:
            after = conn.execute(
                sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == anchor)
            ).first()
            if after is not None and after.parent_id is not None:
                break
        if after is None or after.parent_id is None:
            continue  # moved to the top or removed by hand: leave the menu alone
        op.bulk_insert(menu, [{
            "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
            "route_path": route, "icon": icon, "hint": hint, "permission": perm,
            "sequence": after.sequence + 1, "is_active": True, "is_system": True,
            "created_at": now, "updated_at": now,
        }])  # fmt: skip


def downgrade() -> None:
    for _, route, *_rest in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    op.drop_table("store_orders")
    op.drop_table("tenant_payment_gateways")
    op.drop_table("payment_gateways")
