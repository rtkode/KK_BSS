"""SIM inventory: the eSIMs and physical SIMs (pSIMs) bought from suppliers, one row per ICCID.

A SIM is loaded from a supplier's file (see app/services/sim_inventory.py), added by hand, or
brought over from the previous system. It then moves through a simple life:

  available  in stock, can be given out
  reserved   held for an order or a partner, not given out yet
  assigned   given to a partner or customer, not in use yet
  active     in use on a customer's device
  suspended  service paused
  faulty     can't be used (damaged card, profile won't download); can go back to stock
  terminated retired for good; the ICCID is never used again

Every change after loading is written to sim_events, so the history of each SIM and the rate at
which stock goes out can be shown. The activation code (the LPA string behind the eSIM QR code),
the confirmation code, PIN and PUK are encrypted at rest and only shown to users allowed to see
them; showing them is written to the audit log.

Columns the supplier's file has that we don't know are kept per SIM in `extra`, so nothing in a
supplier's file is lost (the previous system added such columns to its staging table instead).

The previous system had two tables: esim_inventory(iccid, msisdn, subscription_id,
service_type, status, assigned_to, ...) and simcardinventory(ICCID, MSISDN, MSISDN2, MSISDN3,
SubscriptionId, ServiceType, ActivationCode, IsAllocated, IsInUse, IMSI, SIMID_Provider,
subscriber_id, PUK, pin, isTerminate, ...). Both import here; a subscriber id from there is kept
in subscriber_id, ready for the customer profile to be linked once customers are built.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    Date,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin
from app.models.supplier import Supplier, SupplierId, new_id

STATUSES = ("available", "reserved", "assigned", "active", "suspended", "faulty", "terminated")
IN_STOCK = ("available", "reserved")
FORM_FACTORS = ("esim", "psim")
# F: full service (data, voice and SMS). D: data only. Same codes as the previous system.
SERVICE_TYPES = ("F", "D")


class SimImportBatch(TimestampMixin, Base):
    """One loaded file (or one manual / old-system load): what came in, from whom, by whom."""

    __tablename__ = "sim_import_batches"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # upload, manual, legacy
    source: Mapped[str] = mapped_column(String(10), nullable=False, default="upload")
    filename: Mapped[str | None] = mapped_column(String(255), nullable=True)
    form_factor: Mapped[str] = mapped_column(String(5), nullable=False)
    service_type: Mapped[str | None] = mapped_column(String(1), nullable=True)
    # travel, local or iot (SUPPLY_TYPES): what every SIM of the file was loaded as.
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel")
    # The supplier's order / delivery reference, so a batch can be matched to their invoice.
    reference: Mapped[str | None] = mapped_column(String(100), nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    loaded: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    skipped: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # loaded, undone (every SIM taken back out), partly_undone
    status: Mapped[str] = mapped_column(String(15), nullable=False, default="loaded")
    undone_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    undone_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    supplier: Mapped[Supplier] = relationship()


class SimCard(TimestampMixin, Base):
    __tablename__ = "sim_cards"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # 18 to 22 digits (19 or 20 usually), the last one a check digit. Unique across all stock.
    iccid: Mapped[str] = mapped_column(String(22), nullable=False, unique=True)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    batch_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("sim_import_batches.id", ondelete="SET NULL"), nullable=True,
        index=True,
    )  # fmt: skip
    form_factor: Mapped[str] = mapped_column(String(5), nullable=False, index=True)
    service_type: Mapped[str] = mapped_column(String(1), nullable=False, default="D")
    # travel, local or iot (SUPPLY_TYPES): a plan sold from a catalogue of one type is only
    # given a SIM of that type.
    supply_type: Mapped[str] = mapped_column(String(10), nullable=False, default="travel",
                                             index=True)  # fmt: skip
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="available",
                                        index=True)  # fmt: skip

    # Numbers. MSISDN in international form (+ and digits), up to three lines per SIM.
    msisdn: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)
    msisdn2: Mapped[str | None] = mapped_column(String(16), nullable=True)
    msisdn3: Mapped[str | None] = mapped_column(String(16), nullable=True)
    imsi: Mapped[str | None] = mapped_column(String(15), nullable=True, index=True)
    imsi2: Mapped[str | None] = mapped_column(String(15), nullable=True)
    imsi3: Mapped[str | None] = mapped_column(String(15), nullable=True)
    # The supplier's own id for this SIM / subscription (used in their API and usage files).
    subscription_id: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)

    # eSIM: SM-DP+ address (also inside the activation code) and, once installed, the device EID.
    smdp_address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    eid: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Encrypted JSON: activation_code, confirmation_code, pin1, puk1, pin2, puk2.
    secrets_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    secret_fields: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)

    lot: Mapped[str | None] = mapped_column(String(100), nullable=True)  # supplier's lot / order
    unit_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 4), nullable=True)
    currency: Mapped[str | None] = mapped_column(String(3), nullable=True)
    received_on: Mapped[date] = mapped_column(Date, nullable=False)
    # Some stock must be used by a date (profile validity on the supplier's side).
    expires_on: Mapped[date | None] = mapped_column(Date, nullable=True, index=True)

    # Who has it. A partner (tenant) and/or free text (customer name, order number, ...).
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="SET NULL"), nullable=True, index=True
    )
    assigned_to: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # The customer (subscriber) using it. Customers aren't built yet: this keeps the id so the
    # profile can be shown here once they are.
    subscriber_id: Mapped[str | None] = mapped_column(String(50), nullable=True, index=True)
    order_ref: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Partner whose stock this SIM is allocated to (it stays theirs while back in stock).
    partner_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="SET NULL"), nullable=True, index=True
    )
    allocated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    assigned_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    terminated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    status_changed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)

    # Resellers (services/reseller_stock.py): the plan bound to this SIM, started when the SIM is
    # installed. plan_bundle_id is a CatalogueBundle of the account that gave the plan, plan_area
    # its area ("" for a plan with one price). Kept on the SIM, not on an order, because a
    # voucher SIM is sold by hand before anyone in the system knows the customer.
    plan_bundle_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)
    plan_area: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    plan_bound_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # When the eSIM was installed on a device (the SIM then counts as active), and when its
    # voucher was first printed.
    installed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    printed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The promo_esims row of the brand promotion this eSIM is out on, or was activated from
    # (services/promo_esims.py). None again once it is taken back.
    promo_esim_id: Mapped[str | None] = mapped_column(SupplierId, nullable=True, index=True)

    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    extra: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Id of the row in the previous system, when it came from there.
    legacy_id: Mapped[str | None] = mapped_column(String(50), nullable=True)

    supplier: Mapped[Supplier] = relationship()
    batch: Mapped[SimImportBatch | None] = relationship()


class SimEvent(Base):
    """One thing that happened to a SIM after it was loaded."""

    __tablename__ = "sim_events"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    sim_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("sim_cards.id", ondelete="CASCADE"), nullable=False, index=True
    )
    at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    # status, edited, assigned, released, secrets_viewed, added
    action: Mapped[str] = mapped_column(String(20), nullable=False)
    from_status: Mapped[str | None] = mapped_column(String(12), nullable=True)
    to_status: Mapped[str | None] = mapped_column(String(12), nullable=True)
    changes: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    actor: Mapped[str | None] = mapped_column(String(254), nullable=True)


class SimStockLevel(TimestampMixin, Base):
    """The least stock to keep of one kind of SIM from a supplier; below it the stock is low."""

    __tablename__ = "sim_stock_levels"
    __table_args__ = (UniqueConstraint("supplier_id", "form_factor", "service_type"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), nullable=False, index=True
    )
    form_factor: Mapped[str] = mapped_column(String(5), nullable=False)
    service_type: Mapped[str] = mapped_column(String(1), nullable=False, default="")  # "" = any
    min_available: Mapped[int] = mapped_column(Integer, nullable=False)


class StockWithdrawal(TimestampMixin, Base):
    """An account taking SIMs that are still in stock back from an account below it.

    The SIMs move to the account that took them (for the platform: back to unallocated stock).
    Every withdrawal keeps the reason given, who did it and whether the partner was emailed.
    """

    __tablename__ = "stock_withdrawals"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The account that took the stock back (and now holds it).
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The account the stock was taken from.
    partner_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # What was asked for: None = any supplier / kind.
    supplier_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="SET NULL"), nullable=True
    )
    form_factor: Mapped[str | None] = mapped_column(String(5), nullable=True)
    service_type: Mapped[str | None] = mapped_column(String(1), nullable=True)
    # full: everything available that matched; partial: a number of SIMs or listed ICCIDs.
    mode: Mapped[str] = mapped_column(String(10), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)  # SIMs actually moved
    held_before: Mapped[int] = mapped_column(Integer, nullable=False)  # available that matched
    # Per supplier / kind: [{supplier_id, supplier_name, form_factor, service_type, count}].
    lines: Mapped[list[dict[str, Any]]] = mapped_column(JSON, nullable=False, default=list)
    remarks: Mapped[str] = mapped_column(Text, nullable=False)
    notify: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    notified: Mapped[int] = mapped_column(Integer, nullable=False, default=0)  # emails queued
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
