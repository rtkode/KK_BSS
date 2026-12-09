"""knowledge base: the standard eSIM and SIM help articles every account starts with

Adds `service_knowledge.library_key` (the standard article a copy came from) and gives every
existing account (platform, partners, accounts) its own copy of the help library
(services/knowledge_library.ARTICLES), published, in English, with source "library". Accounts
that already have library articles are skipped, so running it again adds nothing. New
accounts get the library when they are created (tenancy.create_tenant).

Revision ID: 0057
Revises: 0056
Create Date: 2026-12-09 16:00:00
"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

from app.services import knowledge_library as lib

revision: str = "0057"
down_revision: str | None = "0056"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = sa.DateTime().with_variant(mysql.DATETIME(fsp=6), "mysql")


def upgrade() -> None:
    have = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("service_knowledge")}
    if "library_key" not in have:
        op.add_column("service_knowledge", sa.Column("library_key", sa.String(60), nullable=True))
        op.create_index(
            "ix_service_knowledge_library", "service_knowledge", ["tenant_id", "library_key"]
        )

    knowledge = sa.table(
        "service_knowledge",
        sa.column("id", sa.String(36)),
        sa.column("tenant_id", sa.BINARY(16)),
        sa.column("bot_id", sa.String(36)),
        sa.column("title", sa.String(200)),
        sa.column("body", sa.Text()),
        sa.column("category", sa.String(60)),
        sa.column("tags", sa.JSON()),
        sa.column("url", sa.String(500)),
        sa.column("language", sa.String(5)),
        sa.column("published", sa.Boolean()),
        sa.column("source", sa.String(10)),
        sa.column("library_key", sa.String(60)),
        sa.column("uses", sa.Integer()),
        sa.column("helpful", sa.Integer()),
        sa.column("not_helpful", sa.Integer()),
        sa.column("updated_by", sa.String(254)),
        sa.column("created_at", DT),
        sa.column("updated_at", DT),
    )
    bind = op.get_bind()
    tenants = [r[0] for r in bind.execute(sa.text("SELECT id FROM tenants"))]
    seeded = {
        r[0]
        for r in bind.execute(
            sa.text(
                "SELECT DISTINCT tenant_id FROM service_knowledge WHERE library_key IS NOT NULL"
            )
        )
    }
    now = datetime.now(UTC).replace(tzinfo=None)
    for tid in tenants:
        if tid in seeded:
            continue
        rows = lib.rows_for(tid)  # type: ignore[arg-type]  # raw 16-byte id
        for r in rows:
            r["created_at"] = r["updated_at"] = now
        op.bulk_insert(knowledge, rows)


def downgrade() -> None:
    op.execute("DELETE FROM service_knowledge WHERE source = 'library'")
    op.drop_index("ix_service_knowledge_library", table_name="service_knowledge")
    op.drop_column("service_knowledge", "library_key")
