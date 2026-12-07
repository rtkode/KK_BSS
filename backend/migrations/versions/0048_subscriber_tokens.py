"""subscriber tokens: token settings per shop, customer token wallets, their ledger and top-ups

`token_settings` holds each account's token (on/off, name, symbol, value of one token in the
shop's currency, rounding, top-up packs, limits). `customer_wallets` and
`customer_wallet_entries` are each customer's token balance and its ledger, `token_top_ups` the
purchases of tokens at the payment page. `store_orders.tokens` records the tokens a plan paid
with tokens took. The Tokens page goes under Partners, after Wallets.

Revision ID: 0048
Revises: 0047
Create Date: 2026-12-07 14:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0048"
down_revision: str | None = "0047"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
TOKENS = sa.Numeric(precision=14, scale=2)
PAGE = ("Tokens", "/tokens", "coins",
        "Subscriber tokens: the token's value, top-up packs, customer wallets and reports",
        "tokens.view", ("/wallets", "/payments", "/customers", "/storefronts"))  # fmt: skip


def _uuid() -> sa.types.TypeEngine:  # BINARY(16), like the models' UUIDBin
    return sa.BINARY(length=16)


def upgrade() -> None:
    op.create_table(
        "token_settings",
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("name", sa.String(length=30), nullable=False),
        sa.Column("symbol", sa.String(length=6), nullable=False),
        sa.Column("value", sa.Numeric(precision=12, scale=4), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("decimals", sa.Integer(), nullable=False),
        sa.Column("pay_with_tokens", sa.Boolean(), nullable=False),
        sa.Column("show_prices", sa.Boolean(), nullable=False),
        sa.Column("packs", sa.JSON(), nullable=False),
        sa.Column("custom_amount", sa.Boolean(), nullable=False),
        sa.Column("min_top_up", TOKENS, nullable=False),
        sa.Column("max_top_up", TOKENS, nullable=False),
        sa.Column("max_balance", TOKENS, nullable=True),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_token_settings_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("tenant_id", name=op.f("pk_token_settings")),
    )
    op.create_table(
        "customer_wallets",
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("balance", TOKENS, nullable=False),
        sa.Column("topped_up", TOKENS, nullable=False),
        sa.Column("spent", TOKENS, nullable=False),
        sa.Column("frozen", sa.Boolean(), nullable=False),
        sa.Column("last_activity_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_customer_wallets_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_wallets_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("customer_id", name=op.f("pk_customer_wallets")),
    )
    op.create_index(op.f("ix_customer_wallets_tenant_id"), "customer_wallets", ["tenant_id"])
    op.create_table(
        "customer_wallet_entries",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("kind", sa.String(length=12), nullable=False),
        sa.Column("tokens", TOKENS, nullable=False),
        sa.Column("balance_after", TOKENS, nullable=False),
        sa.Column("amount", sa.Numeric(precision=14, scale=2), nullable=True),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("token_value", sa.Numeric(precision=12, scale=4), nullable=True),
        sa.Column("mode", sa.String(length=4), nullable=False),
        sa.Column("order_id", sa.String(length=36), nullable=True),
        sa.Column("top_up_id", sa.String(length=36), nullable=True),
        sa.Column("reference", sa.String(length=24), nullable=True),
        sa.Column("description", sa.String(length=200), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_customer_wallet_entries_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_customer_wallet_entries_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_wallet_entries")),
    )
    op.create_index("ix_customer_wallet_entries_customer", "customer_wallet_entries",
                    ["customer_id", "id"])  # fmt: skip
    op.create_index("ix_customer_wallet_entries_tenant_created", "customer_wallet_entries",
                    ["tenant_id", "created_at"])  # fmt: skip
    op.create_index(op.f("ix_customer_wallet_entries_order_id"), "customer_wallet_entries",
                    ["order_id"])  # fmt: skip
    op.create_index(op.f("ix_customer_wallet_entries_top_up_id"), "customer_wallet_entries",
                    ["top_up_id"])  # fmt: skip
    op.create_table(
        "token_top_ups",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("number", sa.String(length=24), nullable=False),
        sa.Column("tenant_id", _uuid(), nullable=False),
        sa.Column("customer_id", sa.String(length=36), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("tokens", TOKENS, nullable=False),
        sa.Column("bonus", TOKENS, nullable=False),
        sa.Column("amount", sa.Numeric(precision=14, scale=2), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("token_value", sa.Numeric(precision=12, scale=4), nullable=False),
        sa.Column("gateway_id", sa.String(length=36), nullable=True),
        sa.Column("provider", sa.String(length=20), nullable=False),
        sa.Column("mode", sa.String(length=4), nullable=False),
        sa.Column("provider_session_id", sa.String(length=255), nullable=True),
        sa.Column("provider_payment_id", sa.String(length=255), nullable=True),
        sa.Column("checkout_url", sa.Text(), nullable=True),
        sa.Column("paid_at", DT, nullable=True),
        sa.Column("failure_message", sa.String(length=500), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_token_top_ups_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["gateway_id"],
            ["tenant_payment_gateways.id"],
            name=op.f("fk_token_top_ups_gateway_id_tenant_payment_gateways"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_token_top_ups_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_token_top_ups")),
        sa.UniqueConstraint("number", name=op.f("uq_token_top_ups_number")),
    )
    for col in ("tenant_id", "customer_id", "status", "provider_session_id",
                "provider_payment_id", "paid_at"):  # fmt: skip
        op.create_index(op.f(f"ix_token_top_ups_{col}"), "token_top_ups", [col])
    op.add_column("store_orders", sa.Column("tokens", TOKENS, nullable=True))
    _menu_up()


def _menu_up() -> None:
    """Tokens goes under Partners, right after Wallets."""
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
    op.drop_column("store_orders", "tokens")
    op.drop_table("token_top_ups")
    op.drop_table("customer_wallet_entries")
    op.drop_table("customer_wallets")
    op.drop_table("token_settings")
