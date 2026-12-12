"""Supplier CDRs over sFTP: files, syncs and usage records

An sFTP connection names a local folder (in its settings, no column): a sync downloads new CDR
files from the supplier's server into it and reads them into the database.

supplier_cdr_files   one row per file (local copy kept), with its import result
supplier_cdr_runs    one row per sync (manual or scheduled)
usage_records        one row per usage event, raw bytes, UTC; unique per supplier + event_key

Menu: "CDR files" (/suppliers/cdr) after the API console, with suppliers.view.

Revision ID: 0067
Revises: 0066
Create Date: 2026-12-12 09:00:00
"""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import mysql

revision: str = "0067"
down_revision: str | None = "0066"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

DT = mysql.DATETIME(fsp=6)
ID = sa.String(length=36)
PAGE = ("CDR files", "/suppliers/cdr", "file-text",
        "Usage files fetched from suppliers' sFTP servers", "suppliers.view")  # fmt: skip


def _fk(table: str, col: str, ref: str, ondelete: str) -> sa.ForeignKeyConstraint:
    rt = ref.split(".")[0]
    return sa.ForeignKeyConstraint(
        [col], [ref], name=op.f(f"fk_{table}_{col}_{rt}"), ondelete=ondelete
    )


def upgrade() -> None:
    op.create_table(
        "supplier_cdr_files",
        sa.Column("id", ID, nullable=False),
        sa.Column("supplier_id", ID, nullable=False),
        sa.Column("connection_id", ID, nullable=True),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("source", sa.String(10), nullable=False),
        sa.Column("remote_path", sa.String(500), nullable=True),
        sa.Column("remote_modified", DT, nullable=True),
        sa.Column("local_path", sa.String(500), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=True),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("rows_total", sa.Integer(), nullable=False),
        sa.Column("rows_imported", sa.Integer(), nullable=False),
        sa.Column("rows_duplicate", sa.Integer(), nullable=False),
        sa.Column("rows_bad", sa.Integer(), nullable=False),
        sa.Column("rows_unmatched", sa.Integer(), nullable=False),
        sa.Column("bad_lines", sa.JSON(), nullable=False),
        sa.Column("error", sa.String(500), nullable=True),
        sa.Column("downloaded_at", DT, nullable=True),
        sa.Column("imported_at", DT, nullable=True),
        sa.Column("created_at", DT, nullable=False),
        sa.Column("updated_at", DT, nullable=False),
        _fk("supplier_cdr_files", "supplier_id", "suppliers.id", "CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_cdr_files")),
        sa.UniqueConstraint("connection_id", "name", name="uq_supplier_cdr_files_connection_name"),
    )
    for col in ("supplier_id", "connection_id", "sha256", "status"):
        op.create_index(op.f(f"ix_supplier_cdr_files_{col}"), "supplier_cdr_files", [col])

    op.create_table(
        "supplier_cdr_runs",
        sa.Column("id", ID, nullable=False),
        sa.Column("supplier_id", ID, nullable=False),
        sa.Column("connection_id", ID, nullable=True),
        sa.Column("trigger", sa.String(10), nullable=False),
        sa.Column("started_at", DT, nullable=False),
        sa.Column("finished_at", DT, nullable=True),
        sa.Column("ok", sa.Boolean(), nullable=False),
        *(sa.Column(n, sa.Integer(), nullable=False) for n in (
            "files_found", "files_downloaded", "files_imported", "files_failed",
            "rows_imported", "rows_duplicate", "rows_bad")),
        sa.Column("message", sa.String(500), nullable=True),
        sa.Column("actor_email", sa.String(254), nullable=True),
        _fk("supplier_cdr_runs", "supplier_id", "suppliers.id", "CASCADE"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_supplier_cdr_runs")),
    )  # fmt: skip
    for col in ("supplier_id", "connection_id", "started_at"):
        op.create_index(op.f(f"ix_supplier_cdr_runs_{col}"), "supplier_cdr_runs", [col])

    op.create_table(
        "usage_records",
        sa.Column("id", ID, nullable=False),
        sa.Column("supplier_id", ID, nullable=False),
        sa.Column("connection_id", ID, nullable=True),
        sa.Column("file_id", ID, nullable=True),
        sa.Column("line_no", sa.Integer(), nullable=True),
        sa.Column("event_key", sa.String(80), nullable=False),
        sa.Column("supplier_event_id", sa.String(100), nullable=True),
        sa.Column("usage_type", sa.String(5), nullable=False),
        sa.Column("started_at", DT, nullable=False),
        sa.Column("ended_at", DT, nullable=True),
        sa.Column("iccid", sa.String(22), nullable=True),
        sa.Column("imsi", sa.String(15), nullable=True),
        sa.Column("msisdn", sa.String(16), nullable=True),
        sa.Column("sim_id", ID, nullable=True),
        sa.Column("tenant_id", sa.BINARY(16), nullable=True),
        sa.Column("partner_id", sa.BINARY(16), nullable=True),
        sa.Column("customer_service_id", ID, nullable=True),
        sa.Column("order_id", sa.String(36), nullable=True),
        sa.Column("country_iso2", sa.String(2), nullable=True),
        sa.Column("mccmnc", sa.String(6), nullable=True),
        sa.Column("network", sa.String(100), nullable=True),
        sa.Column("bytes_up", sa.BigInteger(), nullable=True),
        sa.Column("bytes_down", sa.BigInteger(), nullable=True),
        sa.Column("bytes_total", sa.BigInteger(), nullable=False),
        sa.Column("seconds", sa.Integer(), nullable=False),
        sa.Column("events", sa.Integer(), nullable=False),
        sa.Column("match_status", sa.String(10), nullable=False),
        sa.Column("superseded_by", ID, nullable=True),
        sa.Column("raw", sa.JSON(), nullable=False),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("created_at", DT, nullable=False),
        _fk("usage_records", "supplier_id", "suppliers.id", "CASCADE"),
        _fk("usage_records", "file_id", "supplier_cdr_files.id", "SET NULL"),
        _fk("usage_records", "superseded_by", "usage_records.id", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_usage_records")),
        sa.UniqueConstraint("supplier_id", "event_key", name="uq_usage_records_supplier_event"),
    )
    for col in ("file_id", "supplier_event_id", "iccid", "imsi", "tenant_id", "partner_id",
                "match_status"):  # fmt: skip
        op.create_index(op.f(f"ix_usage_records_{col}"), "usage_records", [col])
    op.create_index("ix_usage_records_sim_started", "usage_records", ["sim_id", "started_at"])
    op.create_index(
        "ix_usage_records_supplier_started", "usage_records", ["supplier_id", "started_at"]
    )
    _menu_up()


def _menu_up() -> None:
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
    after = conn.execute(
        sa.select(menu.c.parent_id, menu.c.sequence).where(
            menu.c.route_path == "/suppliers/api-console"
        )
    ).first()
    if after is None or after.parent_id is None:
        return  # the API console was moved or removed by hand: leave the menu alone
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


def downgrade() -> None:
    op.execute(f"DELETE FROM menu_items WHERE route_path = '{PAGE[1]}'")  # noqa: S608
    op.drop_table("usage_records")
    op.drop_table("supplier_cdr_runs")
    op.drop_table("supplier_cdr_files")
