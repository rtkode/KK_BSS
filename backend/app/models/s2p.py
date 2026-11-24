"""S2P: SIM service providers.

An S2P sells its own SIMs that work on several suppliers' networks at once: each SIM carries
one ICCID (profile) per supplier, and the device uses whichever fits where it is. The S2P sets
this up as profiles; a profile picks suppliers and gives each its countries (a country belongs
to one supplier only within a profile). Partners are given one profile of an S2P, prices are a
rate card per profile (per country and network, like any supplier), and stock is per profile.

Both the S2P and each profile are rows of `suppliers` (kind "s2p" / "s2p_profile", the profile
pointing at its S2P with parent_id), so rate cards, stock, partner assignment and the rate
comparison work for them as for any supplier.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, utcnow
from app.models.supplier import SupplierId, new_id

S2P = "s2p"
PROFILE = "s2p_profile"
S2P_KINDS = (S2P, PROFILE)
MAX_SUPPLIERS = 8  # ICCIDs on one SIM


class S2PProfileSupplier(Base):
    """A supplier used by a profile; slot is its ICCID's position on the SIM (1, 2, ...)."""

    __tablename__ = "s2p_profile_suppliers"
    __table_args__ = (UniqueConstraint("profile_id", "slot"),)

    profile_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), primary_key=True
    )
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), primary_key=True,
        index=True,
    )  # fmt: skip
    slot: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)


class S2PProfileCountry(Base):
    """Which supplier serves a country in a profile (one supplier per country)."""

    __tablename__ = "s2p_profile_countries"

    profile_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="CASCADE"), primary_key=True
    )
    country_iso2: Mapped[str] = mapped_column(
        String(2), ForeignKey("geo_countries.iso2", ondelete="CASCADE"), primary_key=True
    )
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False, index=True
    )


class SimIccid(Base):
    """One of the ICCIDs on an S2P SIM: the profile from one supplier.

    The SIM's own `iccid` is the one in slot 1; every slot (1 included) has a row here, so any
    of them finds the SIM.
    """

    __tablename__ = "sim_iccids"
    __table_args__ = (UniqueConstraint("sim_id", "slot"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    sim_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("sim_cards.id", ondelete="CASCADE"), nullable=False, index=True
    )
    slot: Mapped[int] = mapped_column(Integer, nullable=False)
    supplier_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("suppliers.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    iccid: Mapped[str] = mapped_column(String(22), nullable=False, unique=True)
    imsi: Mapped[str | None] = mapped_column(String(15), nullable=True)
    # Every IMSI of this supplier's profile (a supplier file can list several); `imsi` is the
    # first.
    imsis: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    msisdn: Mapped[str | None] = mapped_column(String(16), nullable=True)
