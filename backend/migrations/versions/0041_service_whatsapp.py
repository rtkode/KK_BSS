"""customer service: WhatsApp agents

A chatbot can hand a chat to a person on WhatsApp while the customer stays in the website
widget: the bot's WhatsApp Business number (Meta Cloud API or Twilio), its agents' numbers, and
which WhatsApp message belongs to which chat (so an agent's reply finds it).

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-03 10:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0041"
down_revision: str | None = "0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)


def upgrade() -> None:
    op.create_table(
        "service_whatsapp",
        sa.Column("bot_id", sa.String(length=36), nullable=False),
        sa.Column("tenant_id", sa.BINARY(length=16), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("provider", sa.String(length=10), nullable=False),
        sa.Column("phone_number_id", sa.String(length=40), nullable=True),
        sa.Column("business_account_id", sa.String(length=40), nullable=True),
        sa.Column("access_token_enc", sa.Text(), nullable=True),
        sa.Column("app_secret_enc", sa.Text(), nullable=True),
        sa.Column("api_version", sa.String(length=10), nullable=False),
        sa.Column("twilio_account_sid", sa.String(length=64), nullable=True),
        sa.Column("twilio_auth_token_enc", sa.Text(), nullable=True),
        sa.Column("display_number", sa.String(length=20), nullable=True),
        sa.Column("webhook_key", sa.String(length=40), nullable=False),
        sa.Column("verify_token", sa.String(length=64), nullable=False),
        sa.Column("template_name", sa.String(length=120), nullable=True),
        sa.Column("template_language", sa.String(length=10), nullable=False),
        sa.Column("routing", sa.String(length=12), nullable=False),
        sa.Column("max_chats_per_agent", sa.Integer(), nullable=False),
        sa.Column("accept_minutes", sa.Integer(), nullable=False),
        sa.Column("history_messages", sa.Integer(), nullable=False),
        sa.Column("last_inbound_at", DT, nullable=True),
        sa.Column("last_error", sa.String(length=500), nullable=True),
        sa.Column("last_error_at", DT, nullable=True),
        sa.Column("updated_at", DT, nullable=False),
        sa.Column("updated_by", sa.String(length=254), nullable=True),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_whatsapp_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_service_whatsapp_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("bot_id", name=op.f("pk_service_whatsapp")),
        sa.UniqueConstraint("webhook_key", name=op.f("uq_service_whatsapp_webhook_key")),
    )
    op.create_index(
        op.f("ix_service_whatsapp_tenant_id"), "service_whatsapp", ["tenant_id"], unique=False
    )
    op.create_table(
        "service_wa_agents",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("bot_id", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=80), nullable=False),
        sa.Column("phone", sa.String(length=20), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("online", sa.Boolean(), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("last_inbound_at", DT, nullable=True),
        sa.Column("last_assigned_at", DT, nullable=True),
        sa.Column("active_conversation_id", sa.String(length=36), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["bot_id"],
            ["service_bots.id"],
            name=op.f("fk_service_wa_agents_bot_id_service_bots"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_service_wa_agents")),
    )
    op.create_index(
        "ix_service_wa_agents_bot_phone", "service_wa_agents", ["bot_id", "phone"], unique=True
    )
    op.create_table(
        "service_wa_links",
        sa.Column("wa_message_id", sa.String(length=128), nullable=False),
        sa.Column("conversation_id", sa.String(length=36), nullable=False),
        sa.Column("agent_id", sa.String(length=36), nullable=False),
        sa.Column("created_at", DT, nullable=False),
        sa.ForeignKeyConstraint(
            ["agent_id"],
            ["service_wa_agents.id"],
            name=op.f("fk_service_wa_links_agent_id_service_wa_agents"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["service_conversations.id"],
            name=op.f("fk_service_wa_links_conversation_id_service_conversations"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("wa_message_id", name=op.f("pk_service_wa_links")),
    )
    op.add_column(
        "service_conversations", sa.Column("wa_agent_id", sa.String(length=36), nullable=True)
    )
    op.add_column("service_conversations", sa.Column("wa_ref", sa.String(length=8), nullable=True))
    op.add_column(
        "service_conversations", sa.Column("wa_state", sa.String(length=10), nullable=True)
    )
    op.add_column("service_conversations", sa.Column("wa_assigned_at", DT, nullable=True))
    op.create_index(
        op.f("ix_service_conversations_wa_ref"), "service_conversations", ["wa_ref"], unique=False
    )
    op.create_foreign_key(
        op.f("fk_service_conversations_wa_agent_id_service_wa_agents"),
        "service_conversations",
        "service_wa_agents",
        ["wa_agent_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    op.drop_constraint(
        op.f("fk_service_conversations_wa_agent_id_service_wa_agents"),
        "service_conversations",
        type_="foreignkey",
    )
    op.drop_index(op.f("ix_service_conversations_wa_ref"), table_name="service_conversations")
    op.drop_column("service_conversations", "wa_assigned_at")
    op.drop_column("service_conversations", "wa_state")
    op.drop_column("service_conversations", "wa_ref")
    op.drop_column("service_conversations", "wa_agent_id")
    op.drop_table("service_wa_links")
    op.drop_index("ix_service_wa_agents_bot_phone", table_name="service_wa_agents")
    op.drop_table("service_wa_agents")
    op.drop_index(op.f("ix_service_whatsapp_tenant_id"), table_name="service_whatsapp")
    op.drop_table("service_whatsapp")
