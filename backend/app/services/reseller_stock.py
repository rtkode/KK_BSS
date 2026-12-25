"""A reseller's stock and plans.

The account straight above a reseller gives it
  * plans: bundles of its own catalogues, each in one area (a country for single-country
    catalogues, a region otherwise; "" for a plan with one price). A reseller passes on to its
    own resellers only the plans it was given. A custom plan for one reseller ("Japan 5 GB,
    4 days") is just a bundle the partner adds to one of its catalogues.
  * SIMs: free SIMs of its own stock (the platform: unallocated stock) move to the reseller.
  * the binding: a plan is put on free SIMs of the reseller (sim_cards.plan_bundle_id). When such
    a SIM is installed, its plan starts (step "activation", services/reseller_activation.py).

A plan's SIMs must come from the plan's catalogue supplier and supply type. Withdrawing free
SIMs (Inventory > Withdraw stock) takes them back without their plan.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import Select, func, select, update
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    GeoCountry,
    PartnerCatalogue,
    ResellerPlan,
    SimCard,
    Tenant,
    TenantProfile,
    TenantStatus,
    TenantType,
)
from app.services import catalogues as cat
from app.services.partners import log_sims

CHUNK = 1000


class StockRuleError(ValueError):
    pass


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


# ---------------------------------------------------------------- plans


@dataclass
class PlanView:
    id: str | None  # ResellerPlan id (None for an option not given yet)
    bundle_id: str
    area: str
    area_name: str
    name: str
    catalogue_id: str
    catalogue_name: str
    supplier_id: str | None
    supply_type: str
    service: str
    data_amount: Decimal
    data_unit: str
    validity_days: int
    voice_minutes: int | None
    sms_count: int | None
    price: Decimal | None
    currency: str | None
    custom: bool = False  # made for one reseller only (CatalogueBundle.reseller_id)
    data_unlimited: bool = False


def _area_names(c: PartnerCatalogue) -> dict[str, str]:
    """{area key: name}: a country's name for single-country catalogues, the region's else."""
    out: dict[str, str] = {}
    for a in cat.areas_of(c):
        out[a.key] = a.name or a.key
    return out


def _named(db: Session, names: dict[str, str]) -> dict[str, str]:
    isos = [k for k, v in names.items() if v == k and len(k) == 2]
    if isos:
        for iso, name in db.execute(
            select(GeoCountry.iso2, GeoCountry.name).where(GeoCountry.iso2.in_(isos))
        ):
            names[iso] = name
    return names


def _amount(v: Decimal) -> str:
    return f"{v.normalize():f}" if v == v.to_integral() else f"{v:f}".rstrip("0").rstrip(".")


def plan_name(b: CatalogueBundle, area_name: str) -> str:
    if b.name:
        return f"{area_name} · {b.name}" if area_name else b.name
    size = "Unlimited" if b.data_unlimited else f"{_amount(b.data_amount)} {b.data_unit}"
    days = f"{b.validity_days} day" + ("" if b.validity_days == 1 else "s")
    return " ".join(x for x in (area_name, size, days) if x)


def _view(
    b: CatalogueBundle,
    area: str,
    names: dict[str, str],
    currency: str | None,
    plan_id: str | None = None,
) -> PlanView:
    c = b.catalogue
    area_name = names.get(area, area) if area else ""
    return PlanView(
        id=plan_id,
        bundle_id=b.id,
        area=area,
        area_name=area_name,
        name=plan_name(b, area_name),
        catalogue_id=c.id,
        catalogue_name=c.name,
        supplier_id=c.supplier_id,
        supply_type=c.supply_type,
        service=b.service,
        data_amount=b.data_amount,
        data_unit=b.data_unit,
        data_unlimited=b.data_unlimited,
        validity_days=b.validity_days,
        voice_minutes=b.voice_minutes,
        sms_count=b.sms_count,
        price=cat.area_price(b, area or None),
        currency=currency,
        custom=b.reseller_id is not None,
    )


def _currency(db: Session, tenant_id: uuid.UUID) -> str | None:
    p = db.get(TenantProfile, tenant_id)
    return p.currency if p else None


def options(db: Session, giver: Tenant) -> list[PlanView]:
    """Every plan the giver can hand to a reseller below it."""
    if giver.type is TenantType.RESELLER:
        return plans_of(db, giver)
    cur = _currency(db, giver.id)
    out: list[PlanView] = []
    for c in db.scalars(
        select(PartnerCatalogue)
        .where(PartnerCatalogue.tenant_id == giver.id, PartnerCatalogue.status != cat.KILLED)
        .order_by(PartnerCatalogue.sort_order, PartnerCatalogue.name)
    ):
        names = _named(db, _area_names(c))
        areas = [a.key for a in cat.areas_of(c)] or [""]
        for b in sorted(c.bundles, key=lambda x: (x.sort_order, x.validity_days)):
            if not b.is_active:
                continue
            for area in areas:
                out.append(_view(b, area, names, cur))
    return out


def plans_of(db: Session, reseller: Tenant) -> list[PlanView]:
    out: list[PlanView] = []
    rows = db.scalars(
        select(ResellerPlan)
        .where(ResellerPlan.tenant_id == reseller.id)
        .order_by(ResellerPlan.created_at)
    ).all()
    for rp in rows:
        b = db.get(CatalogueBundle, rp.bundle_id)
        if b is None:
            continue
        out.append(
            _view(
                b, rp.area, _named(db, _area_names(b.catalogue)), _currency(db, rp.owner_id), rp.id
            )
        )
    return out


def owner_of(db: Session, reseller: Tenant) -> uuid.UUID:
    """The account whose catalogues a reseller's plans come from: the first account above that
    isn't a reseller."""
    t = reseller
    while t.type is TenantType.RESELLER and t.parent_id is not None:
        parent = db.get(Tenant, t.parent_id)
        if parent is None:
            break
        t = parent
    return t.id


def add_plans(
    db: Session,
    giver: Tenant,
    reseller: Tenant,
    items: list[tuple[str, str]],
    actor: str,
    *,
    custom: bool = False,  # a plan just made for this reseller (not among the options)
) -> list[ResellerPlan]:
    if reseller.parent_id != giver.id:
        raise StockRuleError("Only the account straight above a reseller gives it plans.")
    allowed = set(items) if custom else {(o.bundle_id, o.area) for o in options(db, giver)}
    have = {
        (p.bundle_id, p.area)
        for p in db.scalars(select(ResellerPlan).where(ResellerPlan.tenant_id == reseller.id))
    }
    added = []
    owner = owner_of(db, reseller)
    for bundle_id, area in dict.fromkeys(items):
        if (bundle_id, area) not in allowed:
            raise StockRuleError("That plan isn't one of yours to give.")
        if (bundle_id, area) in have:
            continue
        rp = ResellerPlan(
            tenant_id=reseller.id, owner_id=owner, bundle_id=bundle_id, area=area, created_by=actor
        )
        db.add(rp)
        added.append(rp)
    db.flush()
    return added


def remove_plan(db: Session, reseller: Tenant, plan: ResellerPlan, actor: str) -> int:
    """Take a plan away: free SIMs carrying it lose it (installed ones keep theirs), and so do the
    resellers below that got it from this one. Returns how many SIMs were unbound."""
    below = [reseller.id, *_resellers_below(db, reseller.id)]
    sims = list(
        db.scalars(
            select(SimCard.id).where(
                SimCard.partner_id.in_(below),
                SimCard.plan_bundle_id == plan.bundle_id,
                SimCard.plan_area == plan.area,
                SimCard.status == "available",
                SimCard.installed_at.is_(None),
            )
        )
    )
    _unbind(db, sims, actor, f"Plan taken away from {reseller.name}")
    for rp in db.scalars(
        select(ResellerPlan).where(
            ResellerPlan.tenant_id.in_(below),
            ResellerPlan.bundle_id == plan.bundle_id,
            ResellerPlan.area == plan.area,
        )
    ):
        db.delete(rp)
    db.flush()
    return len(sims)


def _resellers_below(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    from app.services.partners import descendants

    return descendants(db, tenant_id, include_self=False)


def _unbind(db: Session, ids: list[str], actor: str, note: str) -> None:
    for i in range(0, len(ids), CHUNK):
        db.execute(
            update(SimCard)
            .where(SimCard.id.in_(ids[i : i + CHUNK]))
            .values(plan_bundle_id=None, plan_area="", plan_bound_at=None)
        )
    log_sims(db, ids, "plan_unbound", "available", note, actor)


# ---------------------------------------------------------------- stock


def giver_pool(giver: Tenant) -> Select[tuple[str]]:
    """Free SIMs the giver can hand to a reseller below it."""
    held = (
        SimCard.partner_id.is_(None)
        if giver.type is TenantType.PLATFORM
        else SimCard.partner_id == giver.id
    )
    return select(SimCard.id).where(
        held, SimCard.status == "available", SimCard.tenant_id.is_(None)
    )


def free_bound_ok(sim: SimCard, plan: PlanView | None) -> str | None:
    """Why a SIM can't carry plan (None: it can)."""
    if plan is None:
        return None
    if plan.supplier_id and sim.supplier_id != plan.supplier_id:
        return "from another supplier than the plan"
    if sim.supply_type != plan.supply_type:
        return f"a {sim.supply_type} SIM, the plan is {plan.supply_type}"
    return None


def _pick(
    db: Session,
    pool: Select[tuple[str]],
    *,
    supplier_id: str | None,
    form_factor: str | None,
    quantity: int | None,
    iccids: list[str] | None,
    plan: PlanView | None,
    what: str,
) -> tuple[list[str], int, list[str]]:
    """(ids picked, how many the pool holds for this filter, problems)."""
    if plan is not None:
        if plan.supplier_id:
            pool = pool.where(SimCard.supplier_id == plan.supplier_id)
        pool = pool.where(SimCard.supply_type == plan.supply_type)
    if supplier_id:
        pool = pool.where(SimCard.supplier_id == supplier_id)
    if form_factor:
        pool = pool.where(SimCard.form_factor == form_factor)
    held = db.scalar(select(func.count()).select_from(pool.subquery())) or 0
    problems: list[str] = []
    if iccids:
        wanted = list(dict.fromkeys(iccids))
        free = set()
        for i in range(0, len(wanted), CHUNK):
            free |= set(
                db.scalars(
                    pool.with_only_columns(SimCard.iccid).where(
                        SimCard.iccid.in_(wanted[i : i + CHUNK])
                    )
                )
            )
        ids = []
        found: dict[str, SimCard] = {}
        for i in range(0, len(wanted), CHUNK):
            for row in db.scalars(select(SimCard).where(SimCard.iccid.in_(wanted[i : i + CHUNK]))):
                found[row.iccid] = row
        for ic in wanted:
            s = found.get(ic)
            if s is None:
                problems.append(f"{ic}: not found.")
            elif ic not in free:
                why = free_bound_ok(s, plan)
                problems.append(f"{ic}: {why or what}.")
            else:
                ids.append(s.id)
        return ids, held, problems
    if not quantity or quantity < 1:
        raise StockRuleError("Say how many SIMs.")
    ids = list(db.scalars(pool.order_by(SimCard.received_on, SimCard.iccid).limit(quantity)))
    if len(ids) < quantity:
        problems.append(f"Only {len(ids)} free SIMs match.")
    return ids, held, problems


def assign(
    db: Session,
    giver: Tenant,
    reseller: Tenant,
    *,
    supplier_id: str | None,
    form_factor: str | None,
    quantity: int | None,
    iccids: list[str] | None,
    plan: PlanView | None,
    apply: bool,
    actor: str,
) -> tuple[list[str], int, list[str]]:
    """Give a reseller SIMs from the giver's free stock, the plan bound to them if given."""
    if reseller.parent_id != giver.id:
        raise StockRuleError("Only the account straight above a reseller gives it stock.")
    if reseller.status is not TenantStatus.ACTIVE:
        raise StockRuleError("The reseller isn't active.")
    ids, held, problems = _pick(
        db,
        giver_pool(giver),
        supplier_id=supplier_id,
        form_factor=form_factor,
        quantity=quantity,
        iccids=iccids,
        plan=plan,
        what="not in your free stock",
    )
    if apply and ids:
        at = _now()
        values: dict[str, Any] = {"partner_id": reseller.id, "allocated_at": at}
        if plan is not None:
            values.update(plan_bundle_id=plan.bundle_id, plan_area=plan.area, plan_bound_at=at)
        for i in range(0, len(ids), CHUNK):
            db.execute(update(SimCard).where(SimCard.id.in_(ids[i : i + CHUNK])).values(**values))
        note = f"Given to reseller {reseller.name} by {giver.name}"
        if plan is not None:
            note += f" with plan {plan.name}"
        log_sims(db, ids, "allocated", "available", note, actor)
        db.flush()
    return ids, held, problems


def bind(
    db: Session,
    reseller: Tenant,
    plan: PlanView,
    *,
    quantity: int | None,
    iccids: list[str] | None,
    rebind: bool,
    apply: bool,
    actor: str,
) -> tuple[list[str], int, list[str]]:
    """Put a plan on free SIMs the reseller holds (those with no plan yet, unless rebind)."""
    pool = select(SimCard.id).where(
        SimCard.partner_id == reseller.id,
        SimCard.status == "available",
        SimCard.tenant_id.is_(None),
        SimCard.installed_at.is_(None),
    )
    if not rebind:
        pool = pool.where(SimCard.plan_bundle_id.is_(None))
    ids, held, problems = _pick(
        db,
        pool,
        supplier_id=None,
        form_factor=None,
        quantity=quantity,
        iccids=iccids,
        plan=plan,
        what="not a free SIM of this reseller" + ("" if rebind else " without a plan"),
    )
    if apply and ids:
        at = _now()
        for i in range(0, len(ids), CHUNK):
            db.execute(
                update(SimCard)
                .where(SimCard.id.in_(ids[i : i + CHUNK]))
                .values(plan_bundle_id=plan.bundle_id, plan_area=plan.area, plan_bound_at=at)
            )
        log_sims(db, ids, "plan_bound", "available", f"Plan {plan.name} bound", actor)
        db.flush()
    return ids, held, problems


# ---------------------------------------------------------------- what a reseller holds


@dataclass
class StockLine:
    supplier_id: str
    form_factor: str
    total: int = 0
    free: int = 0  # available, no plan yet
    ready: int = 0  # available with a plan bound
    printed: int = 0  # voucher printed, not installed yet
    active: int = 0  # installed / in use
    other: int = 0  # suspended, faulty, terminated


def stock_lines(db: Session, tenant_id: uuid.UUID) -> list[StockLine]:
    out: dict[tuple[str, str], StockLine] = {}
    for sup, ff, st, has_plan, printed, n in db.execute(
        select(
            SimCard.supplier_id,
            SimCard.form_factor,
            SimCard.status,
            SimCard.plan_bundle_id.is_not(None),
            SimCard.printed_at.is_not(None),
            func.count(),
        )
        .where(SimCard.partner_id == tenant_id)
        .group_by(
            SimCard.supplier_id,
            SimCard.form_factor,
            SimCard.status,
            SimCard.plan_bundle_id.is_not(None),
            SimCard.printed_at.is_not(None),
        )
    ):
        line = out.setdefault((sup, ff), StockLine(sup, ff))
        line.total += n
        if st == "available":
            if printed:
                line.printed += n
            elif has_plan:
                line.ready += n
            else:
                line.free += n
        elif st in ("reserved", "assigned", "active"):
            line.active += n
        else:
            line.other += n
    return sorted(out.values(), key=lambda x: (x.supplier_id, x.form_factor))


def plan_counts(db: Session, tenant_id: uuid.UUID) -> dict[tuple[str, str], dict[str, int]]:
    """{(bundle_id, area): {"free": n, "active": n}} for the SIMs a reseller holds."""
    out: dict[tuple[str, str], dict[str, int]] = {}
    for b, area, st, n in db.execute(
        select(SimCard.plan_bundle_id, SimCard.plan_area, SimCard.status, func.count())
        .where(SimCard.partner_id == tenant_id, SimCard.plan_bundle_id.is_not(None))
        .group_by(SimCard.plan_bundle_id, SimCard.plan_area, SimCard.status)
    ):
        c = out.setdefault((b, area), {"free": 0, "active": 0})
        c["free" if st == "available" else "active"] += n
    return out


def pool_lines(db: Session, giver: Tenant) -> list[tuple[str, str, str, int]]:
    """(supplier_id, form_factor, supply_type, free count) the giver can hand out."""
    held = (
        SimCard.partner_id.is_(None)
        if giver.type is TenantType.PLATFORM
        else SimCard.partner_id == giver.id
    )
    rows = db.execute(
        select(SimCard.supplier_id, SimCard.form_factor, SimCard.supply_type, func.count())
        .where(held, SimCard.status == "available", SimCard.tenant_id.is_(None))
        .group_by(SimCard.supplier_id, SimCard.form_factor, SimCard.supply_type)
    ).all()
    return [(a, b, c, n) for a, b, c, n in rows]
