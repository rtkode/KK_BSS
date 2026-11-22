"""supplier master: suppliers, contacts, countries served, API connections, portals

Revision ID: 0011
Revises: 0010
Create Date: 2026-11-22 15:11:23.869778
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Menu: the page goes in a "Suppliers & Inventory" module. If an admin already added that module
# (or a /suppliers page) in Settings > Menu, it is reused rather than duplicated.
MODULE_LABELS = ("suppliers & inventory", "suppliers and inventory", "suppliers")
MODULE = ("Suppliers & Inventory", "truck", "Network suppliers, SIM stock and provisioning")
PAGE = (
    "Suppliers",
    "/suppliers",
    "building-2",
    "Network providers for eSIM and pSIM",
    "suppliers.view",
)


def upgrade() -> None:
    op.create_table(
        "suppliers",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("code", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=150), nullable=False),
        sa.Column("legal_name", sa.String(length=200), nullable=True),
        sa.Column("short_name", sa.String(length=40), nullable=True),
        sa.Column("aliases", sa.JSON(), nullable=False),
        sa.Column("kind", sa.String(length=20), nullable=False),
        sa.Column("status", sa.String(length=20), nullable=False),
        sa.Column("setup_step", sa.Integer(), nullable=False),
        sa.Column("website", sa.String(length=255), nullable=True),
        sa.Column("country_iso2", sa.String(length=2), nullable=True),
        sa.Column("address_line1", sa.String(length=200), nullable=True),
        sa.Column("address_line2", sa.String(length=200), nullable=True),
        sa.Column("city", sa.String(length=100), nullable=True),
        sa.Column("state", sa.String(length=100), nullable=True),
        sa.Column("postal_code", sa.String(length=20), nullable=True),
        sa.Column("registration_number", sa.String(length=60), nullable=True),
        sa.Column("tax_id", sa.String(length=60), nullable=True),
        sa.Column("email", sa.String(length=254), nullable=True),
        sa.Column("phone", sa.String(length=40), nullable=True),
        sa.Column("support_email", sa.String(length=254), nullable=True),
        sa.Column("support_phone", sa.String(length=40), nullable=True),
        sa.Column("support_hours", sa.String(length=120), nullable=True),
        sa.Column("services", sa.JSON(), nullable=False),
        sa.Column("sim_types", sa.JSON(), nullable=False),
        sa.Column("technologies", sa.JSON(), nullable=False),
        sa.Column("smdp_address", sa.String(length=255), nullable=True),
        sa.Column("default_apn", sa.String(length=100), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("billing_model", sa.String(length=20), nullable=True),
        sa.Column("payment_terms_days", sa.Integer(), nullable=True),
        sa.Column("contract_start", sa.Date(), nullable=True),
        sa.Column("contract_end", sa.Date(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("activated_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["country_iso2"],
            ["geo_countries.iso2"],
            name=op.f("fk_suppliers_country_iso2_geo_countries"),
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_suppliers")),
        sa.UniqueConstraint("code", name=op.f("uq_suppliers_code")),
    )
    op.create_index(op.f("ix_suppliers_country_iso2"), "suppliers", ["country_iso2"], unique=False)
    op.create_index(op.f("ix_suppliers_status"), "suppliers", ["status"], unique=False)
    op.create_table(
        "supplier_connections",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("purpose", sa.String(length=20), nullable=False),
        sa.Column("environment", sa.String(length=20), nullable=False),
        sa.Column("protocol", sa.String(length=20), nullable=False),
        sa.Column("base_url", sa.String(length=500), nullable=False),
        sa.Column("api_version", sa.String(length=40), nullable=True),
        sa.Column("docs_url", sa.String(length=500), nullable=True),
        sa.Column("auth_type", sa.String(length=20), nullable=False),
        sa.Column("username", sa.String(length=200), nullable=True),
        sa.Column("header_name", sa.String(length=80), nullable=True),
        sa.Column("token_url", sa.String(length=500), nullable=True),
        sa.Column("scope", sa.String(length=255), nullable=True),
        sa.Column("secret_enc", sa.Text(), nullable=True),
        sa.Column("secret_hint", sa.String(length=8), nullable=True),
        sa.Column("callback_url", sa.String(length=500), nullable=True),
        sa.Column("callback_secret_enc", sa.Text(), nullable=True),
        sa.Column("callback_secret_hint", sa.String(length=8), nullable=True),
        sa.Column("their_ips", sa.JSON(), nullable=False),
        sa.Column("timeout_seconds", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.String(length=1000), nullable=True),
        sa.Column("last_test_at", mysql.DATETIME(fsp=6), nullable=True),
        sa.Column("last_test_ok", sa.Boolean(), nullable=True),
        sa.Column("last_test_message", sa.String(length=255), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_connections_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_connections")),
    )
    op.create_index(
        op.f("ix_supplier_connections_supplier_id"),
        "supplier_connections",
        ["supplier_id"],
        unique=False,
    )
    op.create_table(
        "supplier_contacts",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("role", sa.String(length=20), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("job_title", sa.String(length=120), nullable=True),
        sa.Column("email", sa.String(length=254), nullable=True),
        sa.Column("phone", sa.String(length=40), nullable=True),
        sa.Column("mobile", sa.String(length=40), nullable=True),
        sa.Column("notes", sa.String(length=500), nullable=True),
        sa.Column("is_primary", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_contacts_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_contacts")),
    )
    op.create_index(
        op.f("ix_supplier_contacts_supplier_id"), "supplier_contacts", ["supplier_id"], unique=False
    )
    op.create_table(
        "supplier_countries",
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("country_iso2", sa.String(length=2), nullable=False),
        sa.Column("data", sa.Boolean(), nullable=False),
        sa.Column("voice", sa.Boolean(), nullable=False),
        sa.Column("sms", sa.Boolean(), nullable=False),
        sa.Column("technologies", sa.JSON(), nullable=False),
        sa.Column("networks", sa.JSON(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("notes", sa.String(length=500), nullable=True),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["country_iso2"],
            ["geo_countries.iso2"],
            name=op.f("fk_supplier_countries_country_iso2_geo_countries"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_countries_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("supplier_id", "country_iso2", name=op.f("pk_supplier_countries")),
    )
    op.create_index(
        op.f("ix_supplier_countries_country_iso2"),
        "supplier_countries",
        ["country_iso2"],
        unique=False,
    )
    op.create_table(
        "supplier_portals",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("purpose", sa.String(length=20), nullable=False),
        sa.Column("url", sa.String(length=500), nullable=False),
        sa.Column("username", sa.String(length=200), nullable=True),
        sa.Column("password_enc", sa.Text(), nullable=True),
        sa.Column("password_hint", sa.String(length=8), nullable=True),
        sa.Column("mfa_note", sa.String(length=200), nullable=True),
        sa.Column("notes", sa.String(length=1000), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.Column("updated_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"],
            ["suppliers.id"],
            name=op.f("fk_supplier_portals_supplier_id_suppliers"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_portals")),
    )
    op.create_index(
        op.f("ix_supplier_portals_supplier_id"), "supplier_portals", ["supplier_id"], unique=False
    )

    _menu_up()


def _menu_table() -> sa.TableClause:
    return sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip


def _menu_up() -> None:
    conn = op.get_bind()
    menu = _menu_table()
    now = datetime.now(UTC).replace(tzinfo=None)
    label, route, icon, hint, perm = PAGE
    page = conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first()
    if page is not None:  # added by hand as a "coming soon" page: it is a real page now
        conn.execute(menu.update().where(menu.c.id == page.id).values(
            permission=perm, is_system=True, updated_at=now))  # fmt: skip
        return
    modules = conn.execute(
        sa.select(menu.c.id, menu.c.label).where(menu.c.parent_id.is_(None))
    ).all()
    module_id = next((m.id for m in modules if m.label.strip().lower() in MODULE_LABELS), None)
    if module_id is None:
        module_id = uuid.uuid4().bytes
        mlabel, micon, mhint = MODULE
        op.bulk_insert(menu, [{
            "id": module_id, "parent_id": None, "label": mlabel, "route_path": None,
            "icon": micon, "hint": mhint, "permission": None, "sequence": 27,
            "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
        }])  # fmt: skip
    last = conn.execute(
        sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id == module_id)
    ).scalar()
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": module_id, "label": label, "route_path": route,
        "icon": icon, "hint": hint, "permission": perm, "sequence": (last or 0) + 10,
        "is_active": True, "is_system": True, "created_at": now, "updated_at": now,
    }])  # fmt: skip


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.execute(
        f"DELETE m FROM menu_items m LEFT JOIN menu_items c ON c.parent_id = m.id "
        f"WHERE m.parent_id IS NULL AND m.label = '{MODULE[0]}' AND m.is_system = 1 "
        "AND c.id IS NULL"
    )
    op.drop_table("supplier_portals")
    op.drop_table("supplier_countries")
    op.drop_table("supplier_contacts")
    op.drop_table("supplier_connections")
    op.drop_table("suppliers")
