"""Plans an account gives a reseller below it (app/services/reseller_stock.py)."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import ForeignKey, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id


class ResellerPlan(Base):
    """One plan (a bundle of the giving account's catalogue, in one area) a reseller may sell.

    Its SIMs carry the plan (sim_cards.plan_bundle_id) once bound; the plan starts when the SIM
    is installed. The price is the catalogue's, read when the SIM is activated.
    """

    __tablename__ = "reseller_plans"
    __table_args__ = (UniqueConstraint("tenant_id", "bundle_id", "area", name="uq_reseller_plan"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # The account whose catalogue the plan is from (the reseller's parent when given).
    owner_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    bundle_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("partner_catalogue_bundles.id", ondelete="CASCADE"), nullable=False
    )
    area: Mapped[str] = mapped_column(String(40), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
