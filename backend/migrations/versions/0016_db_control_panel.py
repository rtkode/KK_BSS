"""database control panel: health samples, backups and alerts

Revision ID: 0016
Revises: 0015
Create Date: 2026-11-23 22:10:00
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0016"
down_revision: str | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TS = mysql.DATETIME(fsp=6)


def upgrade() -> None:
    op.create_table(
        "db_metric_samples",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("taken_at", TS, nullable=False),
        sa.Column("qps", sa.Float(), nullable=False),
        sa.Column("slow_per_min", sa.Float(), nullable=False),
        sa.Column("connections", sa.Integer(), nullable=False),
        sa.Column("running", sa.Integer(), nullable=False),
        sa.Column("max_connections", sa.Integer(), nullable=False),
        sa.Column("avg_latency_ms", sa.Float(), nullable=True),
        sa.Column("buffer_hit_pct", sa.Float(), nullable=True),
        sa.Column("lock_waits", sa.Float(), nullable=False),
        sa.Column("tmp_disk_pct", sa.Float(), nullable=True),
        sa.Column("rows_read_ps", sa.Float(), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("counters", sa.JSON(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_db_metric_samples_taken_at", "db_metric_samples", ["taken_at"])
    op.create_table(
        "db_backups",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("started_at", TS, nullable=False),
        sa.Column("finished_at", TS, nullable=True),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("trigger", sa.String(12), nullable=False),
        sa.Column("file_name", sa.String(200), nullable=True),
        sa.Column("size_bytes", sa.BigInteger(), nullable=True),
        sa.Column("tables", sa.Integer(), nullable=True),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("created_by", sa.String(320), nullable=True),
        sa.Column("note", sa.String(200), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_db_backups_started_at", "db_backups", ["started_at"])
    op.create_table(
        "db_alerts",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("rule", sa.String(40), nullable=False),
        sa.Column("severity", sa.String(10), nullable=False),
        sa.Column("opened_at", TS, nullable=False),
        sa.Column("resolved_at", TS, nullable=True),
        sa.Column("acknowledged_at", TS, nullable=True),
        sa.Column("acknowledged_by", sa.String(320), nullable=True),
        sa.Column("value", sa.Float(), nullable=True),
        sa.Column("peak", sa.Float(), nullable=True),
        sa.Column("threshold", sa.Float(), nullable=True),
        sa.Column("message", sa.String(300), nullable=False),
        sa.Column("notified", sa.Boolean(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_db_alerts_rule", "db_alerts", ["rule"])
    op.create_index("ix_db_alerts_opened_at", "db_alerts", ["opened_at"])


def downgrade() -> None:
    for table in ("db_alerts", "db_backups", "db_metric_samples"):
        op.drop_table(table)
