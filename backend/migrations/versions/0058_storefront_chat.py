"""Chatbot on the storefront

Each shop can show its account's chat widget (Storefronts > Shops switch). chat_enabled turns it
on; chat_bot_id picks which of the account's chatbots (None: its first live one).

Revision ID: 0058
Revises: 0057
Create Date: 2026-12-09 16:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0058"
down_revision: str | None = "0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "storefronts",
        sa.Column("chat_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("storefronts", sa.Column("chat_bot_id", sa.String(length=36), nullable=True))
    op.create_foreign_key(
        op.f("fk_storefronts_chat_bot_id_service_bots"),
        "storefronts", "service_bots", ["chat_bot_id"], ["id"], ondelete="SET NULL",
    )  # fmt: skip


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_storefronts_chat_bot_id_service_bots"), "storefronts", type_="foreignkey"
    )
    op.drop_column("storefronts", "chat_bot_id")
    op.drop_column("storefronts", "chat_enabled")
