"""Usage records sized for volume, and the supplier's addon ids that link usage to a plan

usage_records gets thousands of rows a day. It is now partitioned by month of started_at (like
the old system's tele_cdr_data_YYYYMM tables, but one table): a query for a period reads only
its months, and old months can be archived by dropping a partition. MySQL partitioned tables
can't have foreign keys, so its three go (the columns stay), and the primary key and the
event key include started_at. Partitions are added ahead by the CDR worker
(cdr_import.ensure_partitions); pmax catches anything beyond.

usage_daily keeps per supplier, day, type and country the totals, updated as files are read,
so pages and checks never have to count the big table.

Linking usage to the plan it was used on (as in the old system):
  partner_catalogue_bundles.supplier_addon_id  the supplier's master id of the addon/bundle
  customer_services.supplier_addon_id          the id the supplier gave the plan when it was
                                               assigned to the SIM; ICCID + it is unique
  usage_records.active_addon_id / _name        ActiveAddonID / ActiveAddonName from the CDR
  usage_records.bytes_billable                 the supplier's billed (rounded) volume, beside
                                               bytes_total, the actual bytes
  usage_records.supplier_charge                what the supplier charges for the event

Revision ID: 0068
Revises: 0067
Create Date: 2026-12-12 15:00:00
"""

from collections.abc import Sequence
from datetime import date

import sqlalchemy as sa
from alembic import op

revision: str = "0068"
down_revision: str | None = "0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FIRST = date(2026, 1, 1)
UNTIL = date(2028, 1, 1)


def _months() -> list[str]:
    parts = [f"PARTITION p_old VALUES LESS THAN (TO_DAYS('{FIRST.isoformat()}'))"]
    d = FIRST
    while d < UNTIL:
        nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
        parts.append(f"PARTITION p{d:%Y%m} VALUES LESS THAN (TO_DAYS('{nxt.isoformat()}'))")
        d = nxt
    parts.append("PARTITION pmax VALUES LESS THAN MAXVALUE")
    return parts


def upgrade() -> None:
    op.add_column(
        "partner_catalogue_bundles", sa.Column("supplier_addon_id", sa.String(100), nullable=True)
    )
    op.add_column(
        "customer_services", sa.Column("supplier_addon_id", sa.String(100), nullable=True)
    )
    op.create_index(
        "ix_customer_services_iccid_addon", "customer_services", ["iccid", "supplier_addon_id"]
    )

    op.add_column("usage_records", sa.Column("active_addon_id", sa.String(100), nullable=True))
    op.add_column("usage_records", sa.Column("active_addon_name", sa.String(150), nullable=True))
    op.add_column("usage_records", sa.Column("bytes_billable", sa.BigInteger(), nullable=True))
    op.add_column("usage_records", sa.Column("supplier_charge", sa.Numeric(16, 6), nullable=True))
    for fk in ("fk_usage_records_supplier_id_suppliers", "fk_usage_records_file_id_supplier_cdr_files",
               "fk_usage_records_superseded_by_usage_records"):  # fmt: skip
        op.drop_constraint(fk, "usage_records", type_="foreignkey")
    # The indexes the foreign keys used stay useful: keep supplier_id + started_at, file_id.
    op.execute("ALTER TABLE usage_records DROP PRIMARY KEY, ADD PRIMARY KEY (id, started_at)")
    op.drop_constraint("uq_usage_records_supplier_event", "usage_records", type_="unique")
    op.create_unique_constraint(
        "uq_usage_records_supplier_event", "usage_records",
        ["supplier_id", "event_key", "started_at"],
    )  # fmt: skip
    op.create_index("ix_usage_records_event_key", "usage_records", ["supplier_id", "event_key"])
    op.create_index("ix_usage_records_iccid_addon", "usage_records", ["iccid", "active_addon_id"])
    op.execute(
        "ALTER TABLE usage_records PARTITION BY RANGE (TO_DAYS(started_at)) ("
        + ", ".join(_months())
        + ")"
    )

    op.create_table(
        "usage_daily",
        sa.Column("supplier_id", sa.String(36), nullable=False),
        sa.Column("day", sa.Date(), nullable=False),
        sa.Column("usage_type", sa.String(5), nullable=False),
        sa.Column("country_iso2", sa.String(2), nullable=False),  # "" when not known
        sa.Column("records", sa.Integer(), nullable=False),
        sa.Column("unmatched", sa.Integer(), nullable=False),
        sa.Column("bytes_total", sa.BigInteger(), nullable=False),
        sa.Column("seconds", sa.BigInteger(), nullable=False),
        sa.Column("events", sa.BigInteger(), nullable=False),
        sa.PrimaryKeyConstraint(
            "supplier_id", "day", "usage_type", "country_iso2", name=op.f("pk_usage_daily")
        ),
    )
    op.create_index("ix_usage_daily_day", "usage_daily", ["day"])
    # Totals for records imported before this migration.
    op.execute(
        "INSERT INTO usage_daily (supplier_id, day, usage_type, country_iso2, records, "
        "unmatched, bytes_total, seconds, events) "
        "SELECT supplier_id, DATE(started_at), usage_type, COALESCE(country_iso2, ''), COUNT(*), "
        "SUM(match_status = 'unmatched'), SUM(bytes_total), SUM(seconds), SUM(events) "
        "FROM usage_records WHERE superseded_by IS NULL "
        "GROUP BY supplier_id, DATE(started_at), usage_type, COALESCE(country_iso2, '')"
    )


def downgrade() -> None:
    op.drop_table("usage_daily")
    op.execute("ALTER TABLE usage_records REMOVE PARTITIONING")
    op.drop_index("ix_usage_records_iccid_addon", "usage_records")
    op.drop_index("ix_usage_records_event_key", "usage_records")
    op.drop_constraint("uq_usage_records_supplier_event", "usage_records", type_="unique")
    op.create_unique_constraint(
        "uq_usage_records_supplier_event", "usage_records", ["supplier_id", "event_key"]
    )
    op.execute("ALTER TABLE usage_records DROP PRIMARY KEY, ADD PRIMARY KEY (id)")
    op.create_foreign_key(
        "fk_usage_records_supplier_id_suppliers", "usage_records", "suppliers",
        ["supplier_id"], ["id"], ondelete="CASCADE",
    )  # fmt: skip
    op.create_foreign_key(
        "fk_usage_records_file_id_supplier_cdr_files", "usage_records", "supplier_cdr_files",
        ["file_id"], ["id"], ondelete="SET NULL",
    )  # fmt: skip
    op.create_foreign_key(
        "fk_usage_records_superseded_by_usage_records", "usage_records", "usage_records",
        ["superseded_by"], ["id"], ondelete="SET NULL",
    )  # fmt: skip
    for col in ("supplier_charge", "bytes_billable", "active_addon_name", "active_addon_id"):
        op.drop_column("usage_records", col)
    op.drop_index("ix_customer_services_iccid_addon", "customer_services")
    op.drop_column("customer_services", "supplier_addon_id")
    op.drop_column("partner_catalogue_bundles", "supplier_addon_id")
