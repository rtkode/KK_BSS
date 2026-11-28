"""prepaid wallets: wallets, their ledger and holds, and the Wallets page

Accounts on wallet billing (partner profile) pay each sale from a wallet the account above tops
up. Accounts already set to wallet billing get an empty wallet in their rate card's currency.

Revision ID: 0032
Revises: 0031
Create Date: 2026-11-28 15:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0032"
down_revision: str | None = "0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
MONEY = sa.Numeric(precision=14, scale=2)
PAGE = ("Wallets", "/wallets", "banknote", "Prepaid wallets: balances, top-ups and transactions",
        "wallet.view", ("/payments", "/storefronts", "/promotions", "/catalogues", "/network"))  # fmt: skip


def upgrade() -> None:
    op.create_table(
        "wallets",
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("balance", MONEY, nullable=False),
        sa.Column("reserved", MONEY, nullable=False),
        sa.Column("low_balance_threshold", MONEY, nullable=True),
        sa.Column("alert_state", sa.String(length=10), nullable=False),
        sa.Column("alert_sent_at", DT, nullable=True),
        sa.Column("paused_since", DT, nullable=True),
        sa.Column("refused_sales", sa.Integer(), nullable=False),
        sa.Column("last_refused_at", DT, nullable=True),
        sa.Column("last_refusal_reason", sa.String(length=200), nullable=True),
        sa.Column("last_top_up_at", DT, nullable=True),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_wallets_tenant_id_tenants"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_wallets")),
    )  # fmt: skip
    op.create_table(
        "wallet_entries",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("balance_after", MONEY, nullable=False),
        sa.Column("order_id", sa.String(length=36), nullable=True),
        sa.Column("order_number", sa.String(length=24), nullable=True),
        sa.Column("seller_id", sa.BINARY(length=16), nullable=True),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("reference", sa.String(length=100), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_wallet_entries_tenant_id_tenants"),
                                ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_wallet_entries")),
    )  # fmt: skip
    op.create_index("ix_wallet_entries_tenant_created", "wallet_entries", ["tenant_id", "id"])
    op.create_index(op.f("ix_wallet_entries_order_id"), "wallet_entries", ["order_id"])
    op.create_table(
        "wallet_holds",
        sa.Column("order_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("amount", MONEY, nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("settled_at", DT, nullable=True),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"],
                                name=op.f("fk_wallet_holds_tenant_id_tenants"), ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("order_id", "tenant_id", name=op.f("pk_wallet_holds")),
    )  # fmt: skip
    op.create_index(op.f("ix_wallet_holds_status"), "wallet_holds", ["status"])
    _open_wallets()
    _menu_up()


def _open_wallets() -> None:
    """Accounts already set to wallet billing start with an empty wallet."""
    conn = op.get_bind()
    now = datetime.now(UTC).replace(tzinfo=None)
    rows = conn.execute(sa.text(
        "SELECT p.tenant_id, p.currency, (SELECT c.currency FROM partner_rate_cards c"
        " WHERE c.tenant_id = p.tenant_id AND c.status = 'active' LIMIT 1)"
        " FROM tenant_profiles p WHERE p.billing_model = 'wallet'"
    )).all()  # fmt: skip
    for tid, profile_cur, card_cur in rows:
        conn.execute(sa.text(
            "INSERT INTO wallets (tenant_id, currency, balance, reserved, alert_state,"
            " refused_sales, created_at, updated_at) VALUES (:t, :c, 0, 0, 'ok', 0, :n, :n)"
        ), {"t": tid, "c": card_cur or profile_cur or "USD", "n": now})  # fmt: skip


def _menu_up() -> None:
    """Wallets goes under Partners, right after Payments."""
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
    op.drop_table("wallet_holds")
    op.drop_table("wallet_entries")
    op.drop_table("wallets")
