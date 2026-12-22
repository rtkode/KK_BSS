"""Campaign sending limits: big campaigns wait for the mail server instead of failing

- marketing_mail_settings.daily_limit: campaign emails per 24 hours (empty: worked out from
  the mail server, see services/campaign_limits).
- campaign_recipients.mailbox / attempts / next_try_at: which mailbox sent it (to count the
  last 24 hours), and trying one address again later.
- campaign_mailboxes: mailboxes that must rest, why and until when.

Revision ID: 0095
Revises: 0094
Create Date: 2026-12-22 09:30:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0095"
down_revision: str | None = "0094"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
INDEX = "ix_campaign_recipients_mailbox_sent"


def _columns(table: str) -> set[str]:
    return {c["name"] for c in sa.inspect(op.get_bind()).get_columns(table)}


def upgrade() -> None:
    if "daily_limit" not in _columns("marketing_mail_settings"):
        op.add_column(
            "marketing_mail_settings", sa.Column("daily_limit", sa.Integer(), nullable=True)
        )
    have = _columns("campaign_recipients")
    if "mailbox" not in have:
        op.add_column("campaign_recipients", sa.Column("mailbox", sa.String(40), nullable=True))
    if "attempts" not in have:
        op.add_column(
            "campaign_recipients",
            sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        )
    if "next_try_at" not in have:
        op.add_column("campaign_recipients", sa.Column("next_try_at", DT, nullable=True))
    insp = sa.inspect(op.get_bind())
    if INDEX not in {i["name"] for i in insp.get_indexes("campaign_recipients")}:
        op.create_index(INDEX, "campaign_recipients", ["mailbox", "sent_at"])
    if "campaign_mailboxes" not in insp.get_table_names():
        op.create_table(
            "campaign_mailboxes",
            sa.Column("id", sa.String(40), primary_key=True),
            sa.Column("blocked_until", DT, nullable=True),
            sa.Column("reason", sa.String(12), nullable=True),
            sa.Column("error", sa.String(300), nullable=True),
            sa.Column("strikes", sa.Integer(), nullable=False, server_default="0"),
        )


def downgrade() -> None:
    op.drop_table("campaign_mailboxes")
    op.drop_index(INDEX, table_name="campaign_recipients")
    for col in ("next_try_at", "attempts", "mailbox"):
        op.drop_column("campaign_recipients", col)
    op.drop_column("marketing_mail_settings", "daily_limit")
