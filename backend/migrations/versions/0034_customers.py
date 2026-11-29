"""customers: customer data settings, customers and their services, fulfilment of shop orders

Each account can set what its shop asks customers (per data-only and full-service plans), where
they may buy from and when an identity check is needed. Paid orders now make a customer and a
service, issue an eSIM from stock and email the customer. The Customers module (key "support")
becomes available; accounts that run a shop get it switched on, and a Customers page is added to
the menu next to Storefronts.

Revision ID: 0034
Revises: 0033
Create Date: 2026-11-29 06:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0034"
down_revision: str | None = "0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
PAGE = (
    "Customers",
    "/customers",
    "users",
    "Your shop's customers, their eSIMs and services, and what the shop asks them",
    "customers.view",
    ("/storefronts", "/payments", "/catalogues"),
)


def upgrade() -> None:
    op.create_table(
        "customer_data_settings",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("fields", sa.JSON(), nullable=False),
        sa.Column("titles", sa.JSON(), nullable=False),
        sa.Column("allowed_countries", sa.JSON(), nullable=False),
        sa.Column("check_location", sa.Boolean(), nullable=False),
        sa.Column("check_address", sa.Boolean(), nullable=False),
        sa.Column("unknown_location", sa.String(length=5), nullable=False),
        sa.Column("blocked_message", sa.String(length=300), nullable=True),
        sa.Column("kyc_data", sa.Boolean(), nullable=False),
        sa.Column("kyc_full", sa.Boolean(), nullable=False),
        sa.Column("kyc_documents", sa.JSON(), nullable=False),
        sa.Column("kyc_hold", sa.Boolean(), nullable=False),
        sa.Column("require_terms", sa.Boolean(), nullable=False),
        sa.Column("terms_url", sa.String(length=500), nullable=True),
        sa.Column("ask_marketing", sa.Boolean(), nullable=False),
        sa.Column("send_how_to", sa.Boolean(), nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_data_settings_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_customer_data_settings")),
    )
    op.create_table(
        "customers",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("email", sa.String(length=254), nullable=False),
        sa.Column("title", sa.String(length=20), nullable=True),
        sa.Column("first_name", sa.String(length=80), nullable=True),
        sa.Column("last_name", sa.String(length=80), nullable=True),
        sa.Column("phone", sa.String(length=20), nullable=True),
        sa.Column("date_of_birth", sa.Date(), nullable=True),
        sa.Column("nationality", sa.String(length=2), nullable=True),
        sa.Column("address_line1", sa.String(length=200), nullable=True),
        sa.Column("address_line2", sa.String(length=200), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("state", sa.String(length=100), nullable=True),
        sa.Column("postcode", sa.String(length=20), nullable=True),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("kyc_status", sa.String(length=10), nullable=False),
        sa.Column("kyc_document_type", sa.String(length=20), nullable=True),
        sa.Column("kyc_document_country", sa.String(length=2), nullable=True),
        sa.Column("kyc_document_expiry", sa.Date(), nullable=True),
        sa.Column("kyc_document_enc", sa.Text(), nullable=True),
        sa.Column("kyc_document_hint", sa.String(length=8), nullable=True),
        sa.Column("kyc_submitted_at", DT, nullable=True),
        sa.Column("kyc_reviewed_at", DT, nullable=True),
        sa.Column("kyc_reviewed_by", sa.String(length=254), nullable=True),
        sa.Column("kyc_note", sa.String(length=500), nullable=True),
        sa.Column("marketing_opt_in", sa.Boolean(), nullable=False),
        sa.Column("terms_accepted_at", DT, nullable=True),
        sa.Column("last_ip", sa.String(length=45), nullable=True),
        sa.Column("last_ip_country", sa.String(length=2), nullable=True),
        sa.Column("first_order_at", DT, nullable=True),
        sa.Column("last_order_at", DT, nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("extra", sa.JSON(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customers_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customers")),
        sa.UniqueConstraint("tenant_id", "email", name=op.f("uq_customers_tenant_id")),
    )
    op.create_index(op.f("ix_customers_country_iso2"), "customers", ["country_iso2"], unique=False)
    op.create_index(op.f("ix_customers_email"), "customers", ["email"], unique=False)
    op.create_index(op.f("ix_customers_kyc_status"), "customers", ["kyc_status"], unique=False)
    op.create_index(op.f("ix_customers_tenant_id"), "customers", ["tenant_id"], unique=False)
    op.create_table(
        "customer_services",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("order_id", sa.String(length=36), nullable=True),
        sa.Column("sim_id", sa.String(length=36), nullable=True),
        sa.Column("iccid", sa.String(length=22), nullable=True),
        sa.Column("msisdn", sa.String(length=16), nullable=True),
        sa.Column("catalogue_id", sa.String(length=36), nullable=True),
        sa.Column("bundle_id", sa.String(length=36), nullable=True),
        sa.Column("supplier_id", sa.String(length=36), nullable=True),
        sa.Column("plan_name", sa.String(length=200), nullable=False),
        sa.Column("service", sa.String(length=4), nullable=False),
        sa.Column("data_mb", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("voice_minutes", sa.Integer(), nullable=True),
        sa.Column("sms_count", sa.Integer(), nullable=True),
        sa.Column("validity_days", sa.Integer(), nullable=True),
        sa.Column("countries", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(length=15), nullable=False),
        sa.Column("status_note", sa.String(length=300), nullable=True),
        sa.Column("billing_type", sa.String(length=10), nullable=False),
        sa.Column("billing_period", sa.String(length=10), nullable=True),
        sa.Column("auto_renew", sa.Boolean(), nullable=False),
        sa.Column("renews_at", DT, nullable=True),
        sa.Column("cycle", sa.Integer(), nullable=False),
        sa.Column("parent_id", sa.String(length=36), nullable=True),
        sa.Column("issued_at", DT, nullable=True),
        sa.Column("activated_at", DT, nullable=True),
        sa.Column("expires_at", DT, nullable=True),
        sa.Column("ended_at", DT, nullable=True),
        sa.Column("data_used_mb", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("voice_used_minutes", sa.Integer(), nullable=True),
        sa.Column("sms_used", sa.Integer(), nullable=True),
        sa.Column("usage_updated_at", DT, nullable=True),
        sa.Column("esim_sent_at", DT, nullable=True),
        sa.Column("how_to_sent_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_customer_services_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["order_id"],
            ["store_orders.id"],
            name=op.f("fk_customer_services_order_id_store_orders"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["parent_id"],
            ["customer_services.id"],
            name=op.f("fk_customer_services_parent_id_customer_services"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["sim_id"],
            ["sim_cards.id"],
            name=op.f("fk_customer_services_sim_id_sim_cards"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_services_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_services")),
        sa.UniqueConstraint("order_id", name=op.f("uq_customer_services_order_id")),
    )
    op.create_index(
        op.f("ix_customer_services_customer_id"), "customer_services", ["customer_id"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_expires_at"), "customer_services", ["expires_at"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_iccid"), "customer_services", ["iccid"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_renews_at"), "customer_services", ["renews_at"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_sim_id"), "customer_services", ["sim_id"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_status"), "customer_services", ["status"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_supplier_id"), "customer_services", ["supplier_id"], unique=False
    )
    op.create_index(
        op.f("ix_customer_services_tenant_id"), "customer_services", ["tenant_id"], unique=False
    )
    op.add_column(
        "partner_catalogue_bundles",
        sa.Column("billing_type", sa.String(length=10), nullable=False, server_default="one_time"),
    )
    op.alter_column(
        "partner_catalogue_bundles",
        "billing_type",
        existing_type=sa.String(length=10),
        existing_nullable=False,
        server_default=None,
    )
    op.add_column(
        "partner_catalogue_bundles",
        sa.Column("billing_period", sa.String(length=10), nullable=True),
    )
    op.add_column(
        "store_orders", sa.Column("fulfilment_note", sa.String(length=300), nullable=True)
    )
    op.add_column("store_orders", sa.Column("customer_id", sa.String(length=36), nullable=True))
    op.add_column("store_orders", sa.Column("customer_data", sa.JSON(), nullable=True))
    op.execute("UPDATE store_orders SET customer_data = JSON_OBJECT()")
    op.alter_column("store_orders", "customer_data", existing_type=sa.JSON(), nullable=False)
    op.add_column("store_orders", sa.Column("kyc_enc", sa.Text(), nullable=True))
    op.add_column("store_orders", sa.Column("buyer_ip", sa.String(length=45), nullable=True))
    op.add_column("store_orders", sa.Column("buyer_country", sa.String(length=2), nullable=True))
    op.add_column("store_orders", sa.Column("confirmation_sent_at", DT, nullable=True))
    op.create_index(
        op.f("ix_store_orders_customer_id"), "store_orders", ["customer_id"], unique=False
    )
    op.create_index(
        op.f("ix_store_orders_fulfilment"), "store_orders", ["fulfilment"], unique=False
    )
    op.create_foreign_key(
        op.f("fk_store_orders_customer_id_customers"),
        "store_orders",
        "customers",
        ["customer_id"],
        ["id"],
        ondelete="SET NULL",
    )
    _modules_up()
    _menu_up()


def _modules_up() -> None:
    """Accounts with a shop get the Customers module, with the same access as their shop."""
    conn = op.get_bind()
    if conn.execute(sa.text("SELECT 1 FROM modules WHERE `key` = 'support'")).first() is None:
        return  # the catalogue sync adds the module at start-up; nothing to switch on yet
    conn.execute(sa.text(
        "INSERT INTO tenant_modules (tenant_id, module_key, enabled, access)"
        " SELECT m.tenant_id, 'support', 1, m.access FROM tenant_modules m"
        " WHERE m.module_key = 'storefront' AND m.enabled = 1 AND NOT EXISTS ("
        "  SELECT 1 FROM tenant_modules x WHERE x.tenant_id = m.tenant_id"
        "  AND x.module_key = 'support')"
    ))  # fmt: skip
    conn.execute(sa.text(
        "UPDATE tenant_modules t JOIN tenant_modules s ON s.tenant_id = t.tenant_id"
        " AND s.module_key = 'storefront' AND s.enabled = 1"
        " SET t.enabled = 1 WHERE t.module_key = 'support'"
    ))  # fmt: skip


def _menu_up() -> None:
    """Customers goes right after Storefronts."""
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    label, route, icon, hint, perm, anchors = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    after = None
    for anchor in anchors:
        after = conn.execute(
            sa.select(menu.c.parent_id, menu.c.sequence).where(menu.c.route_path == anchor)
        ).first()
        if after is not None and after.parent_id is not None:
            break
    if after is None or after.parent_id is None:
        return  # moved to the top or removed by hand: leave the menu alone
    conn.execute(menu.update().where(menu.c.parent_id == after.parent_id,
                                     menu.c.sequence > after.sequence)
                 .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": after.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_constraint(
        op.f("fk_store_orders_customer_id_customers"), "store_orders", type_="foreignkey"
    )
    op.drop_index(op.f("ix_store_orders_fulfilment"), table_name="store_orders")
    op.drop_index(op.f("ix_store_orders_customer_id"), table_name="store_orders")
    op.drop_column("store_orders", "confirmation_sent_at")
    op.drop_column("store_orders", "buyer_country")
    op.drop_column("store_orders", "buyer_ip")
    op.drop_column("store_orders", "kyc_enc")
    op.drop_column("store_orders", "customer_data")
    op.drop_column("store_orders", "customer_id")
    op.drop_column("store_orders", "fulfilment_note")
    op.drop_column("partner_catalogue_bundles", "billing_period")
    op.drop_column("partner_catalogue_bundles", "billing_type")
    op.drop_table("customer_services")
    op.drop_table("customers")
    op.drop_table("customer_data_settings")
