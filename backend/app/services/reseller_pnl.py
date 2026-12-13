"""What an account's resellers bring in and cost it: profit, or loss when it sells below cost.

Seen from one account (the viewer) for a reseller below it and that reseller's own resellers,
per SIM installed in the period:

* revenue: the plan's price (the catalogue's price in the SIM's area);
* supplier cost: what the viewer was charged for the plan's usage (rated_charges it pays);
  until any is rated, the plan's cost in the catalogue, the estimate;
* bonus cost: the extra data of a bonus offer, priced like the plan (estimates only);
* SIM cost: what the SIM itself cost (sim_cards.unit_cost);
* commission: what the viewer owes the reseller straight below it for the SIM.

net = revenue - supplier cost - bonus cost - SIM cost - commission. A negative net means the
viewer is giving the plans away below cost (the "charity" case): it still pays the supplier.
"""

from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    CustomerService,
    RatedCharge,
    ResellerCommission,
    SimCard,
    TenantProfile,
)
from app.services import catalogues as cat
from app.services import reseller_stock as stock
from app.services.fulfilment import data_mb
from app.services.partners import descendants

ZERO = Decimal(0)


@dataclass
class Figures:
    installed: int = 0
    revenue: Decimal = ZERO
    supplier_cost: Decimal = ZERO
    bonus_cost: Decimal = ZERO
    sim_cost: Decimal = ZERO
    commission: Decimal = ZERO
    estimated: int = 0  # SIMs whose supplier cost is the catalogue's estimate (nothing rated)

    @property
    def costs(self) -> Decimal:
        return self.supplier_cost + self.bonus_cost + self.sim_cost + self.commission

    @property
    def net(self) -> Decimal:
        return self.revenue - self.costs

    def add(self, o: Figures) -> None:
        self.installed += o.installed
        self.revenue += o.revenue
        self.supplier_cost += o.supplier_cost
        self.bonus_cost += o.bonus_cost
        self.sim_cost += o.sim_cost
        self.commission += o.commission
        self.estimated += o.estimated


@dataclass
class Report:
    currency: str | None
    total: Figures = field(default_factory=Figures)
    by_plan: dict[str, tuple[str, Figures]] = field(default_factory=dict)  # key: (name, figs)
    by_month: dict[str, Figures] = field(default_factory=dict)  # YYYY-MM
    by_reseller: dict[uuid.UUID, Figures] = field(default_factory=dict)  # SIM holder


def report(
    db: Session,
    viewer_id: uuid.UUID,
    reseller_id: uuid.UUID,
    since: datetime | None = None,
    until: datetime | None = None,
) -> Report:
    tree = descendants(db, reseller_id)
    stmt = select(SimCard).where(SimCard.partner_id.in_(tree), SimCard.installed_at.is_not(None))
    if since:
        stmt = stmt.where(SimCard.installed_at >= since)
    if until:
        stmt = stmt.where(SimCard.installed_at < until)
    sims = list(db.scalars(stmt))
    prof = db.get(TenantProfile, viewer_id)
    out = Report(currency=prof.currency if prof else None)
    if not sims:
        return out
    ids = [s.id for s in sims]
    services: dict[str, CustomerService] = {}
    for row in db.scalars(
        select(CustomerService)
        .where(CustomerService.sim_id.in_(ids), CustomerService.parent_id.is_(None))
        .order_by(CustomerService.activated_at)
    ):
        services.setdefault(row.sim_id or "", row)
    rated: dict[str, Decimal] = {}
    svc_ids = [x.id for x in services.values()]
    if svc_ids:
        for sid, amount in db.execute(
            select(RatedCharge.customer_service_id, func.sum(RatedCharge.amount))
            .where(
                RatedCharge.customer_service_id.in_(svc_ids),
                RatedCharge.payer_id == viewer_id,
            )
            .group_by(RatedCharge.customer_service_id)
        ):
            if sid:
                rated[sid] = Decimal(amount or 0)
    commission: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for sim_id, amount in db.execute(
        select(ResellerCommission.sim_id, ResellerCommission.amount).where(
            ResellerCommission.sim_id.in_(ids), ResellerCommission.payer_id == viewer_id
        )
    ):
        commission[sim_id] += Decimal(amount or 0)
    bundles: dict[str, CatalogueBundle | None] = {}
    names: dict[tuple[str, str], str] = {}

    for s in sims:
        f = Figures(installed=1)
        key, label = "", "No plan"
        b = None
        if s.plan_bundle_id:
            if s.plan_bundle_id not in bundles:
                bundles[s.plan_bundle_id] = db.get(CatalogueBundle, s.plan_bundle_id)
            b = bundles[s.plan_bundle_id]
        if b is not None:
            area = s.plan_area or ""
            key = f"{b.id}.{area}"
            if (b.id, area) not in names:
                area_name = stock._named(db, stock._area_names(b.catalogue)).get(area, area)
                names[(b.id, area)] = stock.plan_name(b, area_name if area else "")
            label = names[(b.id, area)]
            f.revenue = cat.area_price(b, area or None) or ZERO
            base = cat.area_cost(b, area or None) or ZERO
            sv = services.get(s.id)
            mb, got = data_mb(b), (sv.data_mb if sv else None)
            if sv is not None and sv.id in rated:
                f.supplier_cost = rated[sv.id]
            else:
                f.supplier_cost, f.estimated = base, 1
                if mb and got and got > mb:
                    f.bonus_cost = (base * (Decimal(got) / mb - 1)).quantize(Decimal("0.0001"))
        f.sim_cost = Decimal(s.unit_cost or 0)
        f.commission = commission.get(s.id, ZERO)
        out.total.add(f)
        out.by_plan.setdefault(key, (label, Figures()))[1].add(f)
        assert s.installed_at is not None
        out.by_month.setdefault(s.installed_at.strftime("%Y-%m"), Figures()).add(f)
        if s.partner_id is not None:
            out.by_reseller.setdefault(s.partner_id, Figures()).add(f)
    return out
