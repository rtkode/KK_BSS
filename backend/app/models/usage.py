"""Supplier usage (CDRs): files fetched from a supplier's sFTP server and the records in them.

An sFTP connection (supplier_connections, protocol "sftp") names a local folder. A sync
downloads new files from the server into that folder (supplier_cdr_files, one row per file,
the file itself is kept there as the raw copy), then reads each file into usage_records, one row
per usage event. supplier_cdr_runs keeps every sync: when, what it found and what went wrong.

usage_records is the one usage table of the platform: billing rates it (in its own tables, keyed
by usage_records.id). Data is kept in raw bytes and times in UTC. A record is never changed once
imported: a corrected re-send marks the old row superseded (superseded_by) instead.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

# A downloaded file: downloaded (waiting to be read), imported, failed (could not be read; the
# error says why, it is tried again on "Import again"), duplicate (the same content as a file
# already imported).
CDR_FILE_STATUSES = ("downloaded", "imported", "failed", "duplicate")
USAGE_TYPES = ("data", "voice", "sms")


class SupplierCdrFile(TimestampMixin, Base):
    __tablename__ = "supplier_cdr_files"
    __table_args__ = (
        UniqueConstraint("connection_id", "name", name="uq_supplier_cdr_files_connection_name"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # Kept when the connection is removed later, so the history stays readable.
    connection_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    # Where it came from: "sftp" (downloaded by a sync) or "local" (found in the local folder).
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="sftp")
    remote_path: Mapped[str | None] = mapped_column(String(500), nullable=True)
    remote_modified: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    local_path: Mapped[str] = mapped_column(String(500), nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    sha256: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="downloaded",
                                        index=True)  # fmt: skip
    rows_total: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_imported: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_duplicate: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_bad: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_unmatched: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # The first bad lines: [{"line": 12, "error": "No ICCID, IMSI or MSISDN"}]
    bad_lines: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    downloaded_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    imported_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class SupplierCdrRun(Base):
    """One sync of a connection: download new files, then read them into the database."""

    __tablename__ = "supplier_cdr_runs"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    connection_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    trigger: Mapped[str] = mapped_column(String(10), nullable=False, default="manual")  # schedule
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow,
                                                 index=True)  # fmt: skip
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    files_found: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    files_downloaded: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    files_imported: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    files_failed: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_imported: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_duplicate: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    rows_bad: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    actor_email: Mapped[str | None] = mapped_column(String(254), nullable=True)


class UsageRecord(Base):
    """One usage event from a supplier (a data session, a call, an SMS)."""

    __tablename__ = "usage_records"
    __table_args__ = (
        UniqueConstraint("supplier_id", "event_key", name="uq_usage_records_supplier_event"),
        Index("ix_usage_records_sim_started", "sim_id", "started_at"),
        Index("ix_usage_records_supplier_started", "supplier_id", "started_at"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False
    )
    connection_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    file_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("supplier_cdr_files.id", ondelete="SET NULL"), nullable=True,
        index=True,
    )  # fmt: skip
    line_no: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # What makes the record unique for the supplier: "id:<their record id>" when the file has
    # one, else "h:<sha256 of the normalised row>". A second import of it is skipped.
    event_key: Mapped[str] = mapped_column(String(80), nullable=False)
    supplier_event_id: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    usage_type: Mapped[str] = mapped_column(String(5), nullable=False, default="data")
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)  # UTC
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    iccid: Mapped[str | None] = mapped_column(String(22), nullable=True, index=True)
    imsi: Mapped[str | None] = mapped_column(String(15), nullable=True, index=True)
    msisdn: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # The SIM it was matched to, and who held it and what it was sold under at import.
    sim_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True, index=True)
    partner_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True, index=True)
    customer_service_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True)
    order_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    mccmnc: Mapped[str | None] = mapped_column(String(6), nullable=True)
    network: Mapped[str | None] = mapped_column(String(100), nullable=True)
    bytes_up: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    bytes_down: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    bytes_total: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    seconds: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    events: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # SMS count
    # matched (to a SIM) or unmatched (no SIM with that ICCID / IMSI / MSISDN)
    match_status: Mapped[str] = mapped_column(String(10), nullable=False, default="unmatched",
                                              index=True)  # fmt: skip
    # A corrected re-send replaces this record: the new one's id (the old row stays as it was).
    superseded_by: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("usage_records.id", ondelete="SET NULL"), nullable=True
    )
    raw: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
