"""B2B and B2C API access

api_credentials.api: b2b (the account's own systems) or b2c (its own storefront); websites: the
pages a B2C key may be used from; paused_at, rate_per_minute, daily_orders, daily_spend: its
limits; alerted_at, expiry_notice: warnings already sent. api_request_log.request_id: the id the
caller got. tenants.b2c_live_*: production approval of the B2C API.
partner_catalogues.b2c_open: sold through the B2C API. store_orders.channel, api_reference and
email_customer: where an order came from, and api_credential_id the key that placed it. api_test_orders: orders of Development keys (used in
the sandbox database only).

Revision ID: 0105
Revises: 0104
Create Date: 2026-12-28 12:00:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0105"
down_revision: str | None = "0104"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _columns() -> dict[str, list[sa.Column]]:
    return {
        "tenants": [
            sa.Column("b2c_live_approved_at", mysql.DATETIME(fsp=6), nullable=True),
            sa.Column("b2c_live_approved_by", sa.BINARY(16), nullable=True),
        ],
        "api_credentials": [
            sa.Column("api", sa.String(5), nullable=False, server_default="b2b"),
            sa.Column("websites", sa.JSON(), nullable=True),
            sa.Column("paused_at", mysql.DATETIME(fsp=6), nullable=True),
            sa.Column("rotated_at", mysql.DATETIME(fsp=6), nullable=True),
            sa.Column("rate_per_minute", sa.Integer(), nullable=True),
            sa.Column("daily_orders", sa.Integer(), nullable=True),
            sa.Column("daily_spend", sa.Numeric(14, 2), nullable=True),
            sa.Column("alerted_at", mysql.DATETIME(fsp=6), nullable=True),
            sa.Column("expiry_notice", sa.Integer(), nullable=True),
        ],
        "api_request_log": [
            sa.Column("request_id", sa.String(32), nullable=True),
        ],
        "partner_catalogues": [
            sa.Column("b2c_open", sa.Boolean(), nullable=False, server_default=sa.text("0")),
        ],
        "store_orders": [
            sa.Column("channel", sa.String(5), nullable=False, server_default="shop"),
            sa.Column("api_reference", sa.String(80), nullable=True),
            sa.Column("api_credential_id", sa.BINARY(16), nullable=True),
            sa.Column("email_customer", sa.Boolean(), nullable=False, server_default=sa.text("1")),
        ],
    }


UNIQUE = "uq_store_orders_api_reference"
BY_KEY = "ix_store_orders_api_credential"


def upgrade() -> None:
    insp = sa.inspect(op.get_bind())
    for table, columns in _columns().items():
        have = {c["name"] for c in insp.get_columns(table)}
        for c in columns:
            if c.name not in have:
                op.add_column(table, c)
    if UNIQUE not in {i["name"] for i in insp.get_indexes("store_orders")}:
        op.create_unique_constraint(UNIQUE, "store_orders", ["tenant_id", "api_reference"])
    if BY_KEY not in {i["name"] for i in insp.get_indexes("store_orders")}:
        op.create_index(BY_KEY, "store_orders", ["api_credential_id", "created_at"])
    if "api_test_orders" in insp.get_table_names():
        return
    op.create_table(
        "api_test_orders",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(16), nullable=False),
        sa.Column("api", sa.String(5), nullable=False),
        sa.Column("reference", sa.String(80), nullable=True),
        sa.Column("access_key", sa.String(64), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("created_at", mysql.DATETIME(fsp=6), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_api_test_orders")),
        sa.UniqueConstraint("tenant_id", "api", "reference", name="uq_api_test_orders_reference"),
    )
    op.create_index("ix_api_test_orders_tenant_created", "api_test_orders",
                    ["tenant_id", "api", "created_at"])  # fmt: skip


def downgrade() -> None:
    insp = sa.inspect(op.get_bind())
    if "api_test_orders" in insp.get_table_names():
        op.drop_table("api_test_orders")
    if UNIQUE in {i["name"] for i in insp.get_indexes("store_orders")}:
        op.drop_constraint(UNIQUE, "store_orders", type_="unique")
    if BY_KEY in {i["name"] for i in insp.get_indexes("store_orders")}:
        op.drop_index(BY_KEY, "store_orders")
    for table, columns in _columns().items():
        have = {c["name"] for c in insp.get_columns(table)}
        for c in columns:
            if c.name in have:
                op.drop_column(table, c.name)
