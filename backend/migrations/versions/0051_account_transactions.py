"""account transactions: expenses and extra income booked against an account, with categories

`account_transactions` holds what an account books by hand outside the shop's sales: an expense
(debit) or extra income (credit, such as a corporate client paying for a customised plan).
`transaction_categories` groups them: shared categories every account gets (tenant_id NULL),
seeded here, and an account's own. The profit and loss report counts them below the gross profit.
An Accounts section is added to the menu after Reports, with the Transactions page.

Revision ID: 0051
Revises: 0050
Create Date: 2026-12-08 08:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0051"
down_revision: str | None = "0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
GROUP = ("Accounts", "calculator", "Expenses and extra income booked outside the shop's sales")
PAGES = (
    ("Transactions", "/accounts/transactions", "receipt",
     "Book expenses and extra income so the profit and loss shows the net profit",
     "accounts.view"),
)  # fmt: skip
CATEGORIES = (
    ("expense", "Promotion and advertising"),
    ("expense", "Printing and brochures"),
    ("expense", "Events and sponsorship"),
    ("expense", "Staff and commissions"),
    ("expense", "Office and rent"),
    ("expense", "Software and subscriptions"),
    ("expense", "Bank and payment fees"),
    ("expense", "Travel"),
    ("expense", "SIM cards and shipping"),
    ("expense", "Other expenses"),
    ("income", "Corporate and custom plans"),
    ("income", "Services and consulting"),
    ("income", "Commission received"),
    ("income", "Other income"),
)


def _uuid() -> sa.types.TypeEngine:  # BINARY(16), like the models' UUIDBin
    return sa.BINARY(length=16)


def upgrade() -> None:
    op.create_table(
        "transaction_categories",
        sa.Column("id", _uuid(), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=True),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_transaction_categories_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_transaction_categories")),
    )  # fmt: skip
    op.create_index(op.f("ix_transaction_categories_tenant_id"), "transaction_categories",
                    ["tenant_id"])  # fmt: skip
    op.create_table(
        "account_transactions",
        sa.Column("id", _uuid(), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("kind", sa.String(length=10), nullable=False),
        sa.Column("category_id", _uuid(), nullable=True),
        sa.Column("booked_on", sa.Date(), nullable=False),
        sa.Column("amount", sa.Numeric(precision=14, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("description", sa.String(length=200), nullable=False),
        sa.Column("counterparty", sa.String(length=120), nullable=True),
        sa.Column("reference", sa.String(length=100), nullable=True),
        sa.Column("note", sa.String(length=1000), nullable=True),
        sa.Column("entered_by_tenant_id", _uuid(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_account_transactions_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["category_id"], ["transaction_categories.id"],
                                name=op.f("fk_account_transactions_category_id_transaction_categories"),
                                ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["entered_by_tenant_id"], ["tenants.id"],
                                name=op.f("fk_account_transactions_entered_by_tenant_id_tenants"),
                                ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_account_transactions")),
    )  # fmt: skip
    op.create_index(op.f("ix_account_transactions_category_id"), "account_transactions",
                    ["category_id"])  # fmt: skip
    op.create_index("ix_account_transactions_tenant_booked", "account_transactions",
                    ["tenant_id", "booked_on"])  # fmt: skip
    now = datetime.now(UTC).replace(tzinfo=None)
    cats = sa.table(
        "transaction_categories",
        *(
            sa.column(n)
            for n in (
                "id",
                "tenant_id",
                "kind",
                "name",
                "sequence",
                "is_active",
                "created_at",
                "updated_at",
            )
        ),
    )
    op.bulk_insert(cats, [
        {"id": uuid.uuid4().bytes, "tenant_id": None, "kind": kind, "name": name,
         "sequence": (i + 1) * 10, "is_active": True, "created_at": now, "updated_at": now}
        for i, (kind, name) in enumerate(CATEGORIES)
    ])  # fmt: skip
    _menu_up()


def _menu_up() -> None:
    conn = op.get_bind()
    menu = sa.table(
        "menu_items",
        *(
            sa.column(n)
            for n in (
                "id", "parent_id", "label", "route_path", "icon", "hint", "permission",
                "sequence", "is_active", "is_system", "created_at", "updated_at",
            )
        ),
    )  # fmt: skip
    if conn.execute(sa.select(menu.c.id).where(menu.c.route_path == PAGES[0][1])).first():
        return
    if conn.execute(sa.select(menu.c.id).limit(1)).first() is None:
        return  # no menu yet (a new install builds it)
    now = datetime.now(UTC).replace(tzinfo=None)
    after = conn.execute(
        sa.select(menu.c.sequence).where(
            menu.c.parent_id.is_(None), menu.c.label == "Reports", menu.c.route_path.is_(None)
        )
    ).first()
    if after is None:
        tops = conn.execute(
            sa.select(sa.func.max(menu.c.sequence)).where(menu.c.parent_id.is_(None))
        ).scalar()
        seq = (tops or 0) + 1
    else:
        seq = after.sequence + 1
        conn.execute(
            menu.update()
            .where(menu.c.parent_id.is_(None), menu.c.sequence >= seq)
            .values(sequence=menu.c.sequence + 1)
        )
    group_id = uuid.uuid4().bytes
    base = {"is_active": True, "is_system": True, "created_at": now, "updated_at": now}
    rows = [
        {
            "id": group_id, "parent_id": None, "label": GROUP[0], "route_path": None,
            "icon": GROUP[1], "hint": GROUP[2], "permission": None, "sequence": seq, **base,
        }
    ]  # fmt: skip
    for i, (label, route, icon, hint, perm) in enumerate(PAGES, start=1):
        rows.append(
            {
                "id": uuid.uuid4().bytes, "parent_id": group_id, "label": label,
                "route_path": route, "icon": icon, "hint": hint, "permission": perm,
                "sequence": i, **base,
            }
        )  # fmt: skip
    op.bulk_insert(menu, rows)


def downgrade() -> None:
    for _, route, *_ in PAGES:
        op.execute(f"DELETE FROM menu_items WHERE route_path = '{route}'")  # noqa: S608
    op.execute(
        "DELETE FROM menu_items WHERE label = 'Accounts' AND route_path IS NULL "
        "AND parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM (SELECT parent_id FROM "
        "menu_items) x WHERE x.parent_id = menu_items.id)"
    )
    op.drop_table("account_transactions")
    op.drop_table("transaction_categories")
