"""Supplier fixed charges, passed down partner rate cards, and partner invoices

supplier_charge_policies keeps each supplier type's fixed charges (eSIM / pSIM activation, pSIM
delivery, plan charge, monthly recharge charge, network fees) from a day on.
partner_rate_cards.charges carries them down the network with cost, price and margin.
partner_invoices keeps what an account bills a partner below it for a month. Accounts > Invoices
(/accounts/invoices) lists the invoices sent and received.

Revision ID: 0062
Revises: 0061
Create Date: 2026-12-11 18:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

DT = mysql.DATETIME(fsp=6)

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


PAGE = ("Invoices", "/accounts/invoices", "file-text",
        "Invoices to the partners below you, from their rate cards and fixed charges, and the "
        "invoices you received", "tenants.view")  # fmt: skip


def _menu() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(sa.column(n) for n in ("id", "parent_id", "label", "route_path", "icon", "hint",
                                 "permission", "sequence", "is_active", "is_system",
                                 "created_at", "updated_at")),
    )  # fmt: skip
    label, route, icon, hint, perm = PAGE
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == route)).first() is not None:
        return
    after = conn.execute(sa.select(menu.c.parent_id, menu.c.sequence)
                         .where(menu.c.route_path == "/accounts/transactions")).first()  # fmt: skip
    if after is None or after.parent_id is None:
        return  # the Accounts group was taken apart by hand: leave the menu alone
    op.execute(menu.update().where(menu.c.parent_id == after.parent_id,
                                   menu.c.sequence > after.sequence)
               .values(sequence=menu.c.sequence + 1))  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    op.bulk_insert(menu, [{
        "id": uuid.uuid4().bytes, "parent_id": after.parent_id, "label": label,
        "route_path": route, "icon": icon, "hint": hint, "permission": perm,
        "sequence": after.sequence + 1, "is_active": True, "is_system": True,
        "created_at": now, "updated_at": now,
    }])  # fmt: skip


def _uuid() -> sa.types.TypeEngine:  # type: ignore[type-arg]
    return sa.BINARY(length=16)


def upgrade() -> None:
    op.create_table(
        "supplier_charge_policies",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("supplier_id", sa.String(length=36), nullable=False),
        sa.Column("supply_type", sa.String(length=10), nullable=False),
        sa.Column("effective_from", sa.Date(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("charges", sa.JSON(), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["supplier_id"], ["suppliers.id"],
            name=op.f("fk_supplier_charge_policies_supplier_id_suppliers"), ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_charge_policies")),
        sa.UniqueConstraint("supplier_id", "supply_type", "effective_from",
                            name=op.f("uq_supplier_charge_policies_supplier_id")),
    )  # fmt: skip
    op.create_index(op.f("ix_supplier_charge_policies_supplier_id"), "supplier_charge_policies",
                    ["supplier_id"])  # fmt: skip
    op.add_column("partner_rate_cards", sa.Column("charges", sa.JSON(), nullable=True))
    op.create_table(
        "partner_invoices",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("partner_id", _uuid(), nullable=False),
        sa.Column("number", sa.String(length=30), nullable=True),
        sa.Column("period_start", sa.Date(), nullable=False),
        sa.Column("period_end", sa.Date(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=8), nullable=False),
        sa.Column("lines", sa.JSON(), nullable=False),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("warnings", sa.JSON(), nullable=False),
        sa.Column("total", sa.Numeric(14, 4), nullable=False),
        sa.Column("cost_total", sa.Numeric(14, 4), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("due_on", sa.Date(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("issued_at", DT, nullable=True),
        sa.Column("issued_by", sa.String(length=254), nullable=True),
        sa.Column("paid_at", DT, nullable=True),
        sa.Column("voided_at", DT, nullable=True),
        sa.Column("void_reason", sa.String(length=500), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["tenants.id"], name=op.f("fk_partner_invoices_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["partner_id"], ["tenants.id"], name=op.f("fk_partner_invoices_partner_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_partner_invoices")),
    )  # fmt: skip
    op.create_index(op.f("ix_partner_invoices_tenant_id"), "partner_invoices", ["tenant_id"])
    op.create_index(op.f("ix_partner_invoices_partner_id"), "partner_invoices", ["partner_id"])
    op.create_index(op.f("ix_partner_invoices_status"), "partner_invoices", ["status"])
    _menu()


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("partner_invoices")
    op.drop_column("partner_rate_cards", "charges")
    op.drop_table("supplier_charge_policies")
