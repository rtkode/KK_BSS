"""Bonus offers on resellers' SIMs (models.reseller.ResellerOffer).

An account above a reseller gives extra data on the plans its resellers' SIMs carry: for every
reseller below it or one of them, every plan or one, every SIM or a list of ICCIDs, between
two dates. The bonus is added when the SIM is installed (reseller_activation.activate); the
biggest offer that matches wins, offers don't add up.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.models import ResellerOffer, SimCard, Tenant
from app.services.tenancy import ancestor_ids

MAX_BONUS = Decimal(1000)


class OfferRuleError(ValueError):
    pass


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def naive(d: datetime) -> datetime:
    """MySQL hands back naive UTC times; compare everything that way."""
    return d.astimezone(UTC).replace(tzinfo=None) if d.tzinfo else d


def matches_time(o: ResellerOffer, at: datetime) -> bool:
    at = naive(at)
    if not o.is_active or naive(o.starts_at) > at:
        return False
    return o.ends_at is None or naive(o.ends_at) > at


def matches(
    o: ResellerOffer, holder: Tenant, chain: set[uuid.UUID], sim: SimCard, at: datetime
) -> bool:
    if not matches_time(o, at):
        return False
    if o.reseller_id is not None and o.reseller_id not in chain:
        return False
    if o.bundle_id and (o.bundle_id != sim.plan_bundle_id or (o.area or "") != sim.plan_area):
        return False
    return not o.iccids or sim.iccid in o.iccids


def bonus_for(
    db: Session, holder: Tenant, sim: SimCard, at: datetime | None = None
) -> Decimal | None:
    """The bonus (percent more data) for a SIM installed now, if any offer matches."""
    at = at or _now()
    above = [holder.id, *ancestor_ids(db, holder.id)]
    chain = set(above)
    best: Decimal | None = None
    for o in db.scalars(
        select(ResellerOffer).where(
            ResellerOffer.owner_id.in_(above),
            ResellerOffer.is_active.is_(True),
            or_(ResellerOffer.reseller_id.is_(None), ResellerOffer.reseller_id.in_(above)),
        )
    ):
        if matches(o, holder, chain, sim, at) and (best is None or o.bonus_pct > best):
            best = o.bonus_pct
    return best


def check(bonus: Decimal, starts_at: datetime | None, ends_at: datetime | None) -> None:
    if not Decimal(1) <= bonus <= MAX_BONUS:
        raise OfferRuleError("Bonus data is 1 % to 1000 % more data.")
    if starts_at and ends_at and naive(ends_at) <= naive(starts_at):
        raise OfferRuleError("The offer must end after it starts.")
