"""What the B2C API reads: the account's catalogue, eSIMs, subscribers, plans and usage.

The caller is the account's own portal. It took its subscriber's payment and keeps their login;
everything else about them it asks here, by email, by ICCID or by the id it got when a plan was
assigned (that id is the plan's own, services/fulfilment, so two plans on one eSIM are told
apart). Everything is limited to one account: what belongs to another isn't there.

Dicts, in the shape of the answers (modules/b2c_api/router), which services/b2c_sandbox makes up
for Development.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import (
    Customer,
    CustomerService,
    CustomerSim,
    SimCard,
    StoreOrder,
    Tenant,
    UsageRecord,
    WalletEntry,
)
from app.services import b2b_orders, fulfilment, wallets
from app.services import storefronts as shops
from app.services.rating import MB

log = logging.getLogger("app.b2c_portal")
ACTOR = "B2C API"
SIM_STATES = ("available", "reserved", "assigned", "active", "suspended", "faulty", "terminated")


def span(start: date | None, end: date | None) -> tuple[datetime | None, datetime | None]:
    """The moments from the start of the first day to the end of the last one (UTC)."""
    lo = datetime(start.year, start.month, start.day, tzinfo=UTC) if start else None
    hi = datetime(end.year, end.month, end.day, tzinfo=UTC) + timedelta(days=1) if end else None
    return lo, hi


# ---------------------------------------------------------------- the catalogue


class _Can:
    """Why a plan can't be assigned right now, so the portal knows before it takes a payment."""

    def __init__(self, db: Session, tenant: Tenant, test: bool) -> None:
        self.db, self.tenant, self.test = db, tenant, test
        self.cover = None if test else wallets.Cover(db, tenant)
        self.own = self.cover.accounts.get(tenant.id) if self.cover is not None else None
        self.stock: dict[tuple[str | None, str, str], bool] = {}
        self.identity = {s: b2b_orders.needs_identity(db, tenant.id, s) for s in ("data", "full")}

    def problem(self, o: shops.Offer, cost: Decimal | None) -> str | None:
        if self.identity[o.bundle.service]:
            return "identity_check_needed"
        if self.cover is None:
            return None
        if self.own is not None and (cost is None or self.own < cost or self.own <= 0):
            return "plan_unavailable" if cost is None else "insufficient_balance"
        if self.cover.accounts and (
            self.cover.empty or not self.cover.plan(o.catalogue, o.bundle, o.countries)
        ):
            return "plan_unavailable"
        k = (o.catalogue.supplier_id, o.bundle.service, o.catalogue.supply_type)
        if k not in self.stock:
            self.stock[k] = fulfilment.own_stock(self.db, self.tenant.id, *k) > 0
        return None if self.stock[k] else "out_of_stock"


def plans(db: Session, tenant: Tenant, *, test: bool, country: str | None = None,
          catalogue_id: str | None = None, plan_id: str | None = None
          ) -> list[dict[str, Any]]:  # fmt: skip
    """The plans of the catalogues open for B2C, as the account priced them."""
    shelf = b2b_orders.shelf(db, tenant, "b2c")
    if not shelf.currency:
        return []
    can = _Can(db, tenant, test)
    out = []
    for o in shelf.for_country(country.upper()) if country else shelf.offers():
        if (catalogue_id and o.catalogue.id != catalogue_id) or (plan_id and o.id != plan_id):
            continue
        b, full = o.bundle, o.bundle.service == "full"
        cost = b2b_orders.own_price(db, tenant, o, shelf.currency)
        why = can.problem(o, cost)
        mb = fulfilment.data_mb(b)
        out.append({
            "id": o.id, "name": b.name or shops.data_label(b), "catalogue_id": o.catalogue.id,
            "catalogue": o.catalogue.name, "region": o.area_name, "service": b.service,
            "data": shops.data_label(b), "data_mb": float(mb) if mb is not None else None,
            "data_unlimited": b.data_unlimited, "voice_minutes": b.voice_minutes if full else None,
            "sms_count": b.sms_count if full else None, "validity_days": b.validity_days,
            "countries": list(o.countries), "currency": shelf.currency,
            "price": shops.money(o.price), "cost": float(cost) if cost is not None else None,
            "available": why is None, "unavailable_reason": why,
        })  # fmt: skip
    return out


def catalogues(db: Session, tenant: Tenant) -> list[dict[str, Any]]:
    shelf = b2b_orders.shelf(db, tenant, "b2c")
    out = []
    for c in shelf.catalogues:
        offers = shelf.catalogue_offers(c)
        if offers and shelf.currency:
            out.append({
                "id": c.id, "name": c.name, "kind": c.kind, "plans": len(offers),
                "countries": sorted({i for o in offers for i in o.countries}),
                "from_price": min(shops.money(o.price) or 0 for o in offers),
                "currency": shelf.currency,
            })  # fmt: skip
    return out


# ---------------------------------------------------------------- assigned plans


def _use(db: Session, services: list[CustomerService]) -> dict[str, tuple[Decimal, datetime]]:
    """Data used (MB) and the last use of each plan, from the network's usage records."""
    sims = {s.sim_id for s in services if s.sim_id}
    if not sims:
        return {}
    size = func.coalesce(UsageRecord.bytes_billable, UsageRecord.bytes_total)
    rows = db.execute(
        select(UsageRecord.customer_service_id, func.sum(size), func.max(UsageRecord.started_at))
        .where(UsageRecord.sim_id.in_(sims), UsageRecord.superseded_by.is_(None),
               UsageRecord.customer_service_id.in_([s.id for s in services]))
        .group_by(UsageRecord.customer_service_id)
    ).tuples()  # fmt: skip
    return {k: (Decimal(n or 0) / MB, at) for k, n, at in rows if k is not None}


def _rows(db: Session, services: list[CustomerService]) -> list[dict[str, Any]]:
    use = _use(db, services)
    ids = [s.order_id for s in services if s.order_id]
    orders = {o.id: o for o in db.scalars(select(StoreOrder).where(StoreOrder.id.in_(ids)))}
    return [_row(s, orders.get(s.order_id or ""), use.get(s.id)) for s in services]


def _row(s: CustomerService, o: StoreOrder | None,
         use: tuple[Decimal, datetime] | None) -> dict[str, Any]:  # fmt: skip
    ours = o is not None and o.channel != "shop"  # a shop order's total is what the customer paid
    used = use[0] if use else s.data_used_mb
    left = max(Decimal(0), s.data_mb - (used or 0)) if s.data_mb is not None else None
    return {
        "id": s.id, "reference": o.api_reference if o else None,
        "status": "identity_check" if s.status == "pending_kyc" else s.status,
        "plan_id": b2b_orders.plan_id_of(o) if o else None, "plan_name": s.plan_name,
        "data": fulfilment.data_text(s.data_mb, s.data_unlimited),
        "data_mb": float(s.data_mb) if s.data_mb is not None else None,
        "data_unlimited": s.data_unlimited,
        "data_used_mb": round(float(used), 3) if used is not None else None,
        "data_left_mb": round(float(left), 3) if left is not None else None,
        "validity_days": s.validity_days, "countries": list(s.countries or []),
        "iccid": s.iccid, "assigned_at": s.created_at, "activated_at": s.activated_at,
        "expires_at": s.expires_at, "last_used_at": use[1] if use else None,
        "cost": float(o.total) if o is not None and ours else None,
        "currency": o.currency if o is not None and ours else None,
    }  # fmt: skip


def _waiting(o: StoreOrder) -> dict[str, Any]:
    """An order nobody has handled yet (a moment, or until the worker comes round)."""
    s = CustomerService(id=o.id, plan_name=o.plan_name, data_unlimited=False,
                        status="processing", validity_days=o.validity_days, countries=[],
                        created_at=o.created_at)  # fmt: skip
    return {**_row(s, o, None), "data": o.data_label}


def fresh(db: Session, tenant_id: uuid.UUID) -> None:
    """End the plans whose days are over, so no answer calls them active."""
    if fulfilment.refresh_expired(db, [tenant_id]):
        db.commit()


def service(db: Session, tenant_id: uuid.UUID, plan: str, *,
            lock: bool = False) -> CustomerService | None:  # fmt: skip
    s = db.get(CustomerService, plan[:36], with_for_update=lock)
    return s if s is not None and s.tenant_id == tenant_id else None


def assigned(db: Session, tenant_id: uuid.UUID, plan: str) -> dict[str, Any] | None:
    """One assigned plan by its id."""
    if s := service(db, tenant_id, plan):
        return _rows(db, [s])[0]
    o = b2b_orders.get(db, tenant_id, plan, "b2c")
    return _waiting(o) if o is not None else None


def listed(db: Session, tenant_id: uuid.UUID, *, reference: str | None, start: date | None,
           end: date | None, limit: int, offset: int) -> list[dict[str, Any]]:  # fmt: skip
    """The plans assigned through this API, newest first."""
    lo, hi = span(start, end)
    q = select(StoreOrder).where(StoreOrder.tenant_id == tenant_id, StoreOrder.channel == "b2c")
    if reference:
        q = q.where(StoreOrder.api_reference == reference)
    if lo:
        q = q.where(StoreOrder.created_at >= lo)
    if hi:
        q = q.where(StoreOrder.created_at < hi)
    orders = list(db.scalars(q.order_by(StoreOrder.created_at.desc(), StoreOrder.id)
                             .limit(limit).offset(offset)))  # fmt: skip
    found = list(db.scalars(select(CustomerService).where(
        CustomerService.id.in_([o.id for o in orders]))))  # fmt: skip
    rows = {r["id"]: r for r in _rows(db, found)}
    return [rows.get(o.id) or _waiting(o) for o in orders]


def start(db: Session, tenant_id: uuid.UUID, plan: str) -> dict[str, Any] | None:
    """The subscriber starts using a plan: its days count from now. Again changes nothing."""
    s = service(db, tenant_id, plan, lock=True)
    if s is None:
        return None
    if s.status == "ready":
        fulfilment.set_status(db, s, "active", None, ACTOR)
    elif s.status != "active":
        raise CANNOT_START
    return _rows(db, [s])[0]


CANNOT_START = b2b_orders.OrderError(
    "cannot_activate", "Only a plan that is ready can be started."
)


def after_import(db: Session, file_id: str) -> int:
    """A plan of this API seen in use in a usage file has started, whether or not the portal said
    so: the accounts above bill its activation. Never raises."""
    n = 0
    try:
        with db.begin_nested():
            seen = db.execute(
                select(CustomerService, func.min(UsageRecord.started_at))
                .join(UsageRecord, UsageRecord.customer_service_id == CustomerService.id)
                .join(StoreOrder, StoreOrder.id == CustomerService.order_id)
                .where(UsageRecord.file_id == file_id, CustomerService.status == "ready",
                       StoreOrder.channel == "b2c")
                .group_by(CustomerService.id)
            ).tuples().all()  # fmt: skip
            for s, first in seen:
                fulfilment.set_status(db, s, "active", "Started by its first usage.", ACTOR)
                at = first if first.tzinfo else first.replace(tzinfo=UTC)
                s.activated_at = at
                if s.validity_days:
                    s.expires_at = at + timedelta(days=s.validity_days)
                n += 1
            db.flush()
    except Exception:
        log.exception("Starting plans after CDR import failed for file %s", file_id)
        return 0
    return n


# ---------------------------------------------------------------- usage


def _records(s: CustomerService, start: date | None, end: date | None) -> list[Any]:
    lo, hi = span(start, end)
    return [
        UsageRecord.sim_id == s.sim_id, UsageRecord.customer_service_id == s.id,
        UsageRecord.superseded_by.is_(None),
        *([UsageRecord.started_at >= lo] if lo else []),
        *([UsageRecord.started_at < hi] if hi else []),
    ]  # fmt: skip


def usage(db: Session, s: CustomerService, start: date | None,
          end: date | None) -> dict[str, Any]:  # fmt: skip
    """What was used on one assigned plan, in total and per country."""
    size = func.coalesce(UsageRecord.bytes_billable, UsageRecord.bytes_total)
    rows = db.execute(
        select(UsageRecord.country_iso2, func.count(), func.sum(size),
               func.sum(UsageRecord.seconds), func.sum(UsageRecord.events),
               func.min(UsageRecord.started_at), func.max(UsageRecord.started_at))
        .where(*_records(s, start, end)).group_by(UsageRecord.country_iso2)
        .order_by(func.sum(size).desc())
    ).tuples().all()  # fmt: skip
    return {
        "id": s.id, "iccid": s.iccid, "plan_name": s.plan_name,
        "data_mb": float(s.data_mb) if s.data_mb is not None else None,
        **_sum(rows),
        "first_used_at": min((r[5] for r in rows), default=None),
        "last_used_at": max((r[6] for r in rows), default=None),
        "countries": [{"country": r[0], **_sum([r])} for r in rows],
    }  # fmt: skip


def _sum(rows: Iterable[Any]) -> dict[str, Any]:
    rows = list(rows)
    return {
        "records": sum(r[1] for r in rows),
        "data_used_mb": round(float(sum(Decimal(r[2] or 0) for r in rows) / MB), 3),
        "voice_seconds": int(sum(r[3] or 0 for r in rows)),
        "sms": int(sum(r[4] or 0 for r in rows)),
    }


def cdrs(db: Session, s: CustomerService, start: date | None, end: date | None, limit: int,
         offset: int) -> list[dict[str, Any]]:  # fmt: skip
    """The network's usage records of one assigned plan, newest first."""
    rows = db.scalars(
        select(UsageRecord).where(*_records(s, start, end))
        .order_by(UsageRecord.started_at.desc(), UsageRecord.id).limit(limit).offset(offset)
    )  # fmt: skip
    return [{
        "id": u.id, "type": u.usage_type, "started_at": u.started_at, "ended_at": u.ended_at,
        "country": u.country_iso2, "network": u.network,
        "data_mb": round((u.bytes_total if u.bytes_billable is None else u.bytes_billable) / MB, 3),
        "voice_seconds": u.seconds, "sms": u.events,
    } for u in rows]  # fmt: skip


# ---------------------------------------------------------------- eSIMs


def _mine(tenant_id: uuid.UUID) -> Any:
    """An eSIM given to one of the account's customers, or allotted to it and still in stock. One
    of its stock that an account below sold is that account's."""
    return and_(SimCard.form_factor == "esim", or_(
        SimCard.tenant_id == tenant_id,
        and_(SimCard.partner_id == tenant_id, SimCard.tenant_id.is_(None)),
    ))  # fmt: skip


def inventory(db: Session, tenant: Tenant) -> dict[str, Any]:
    """How many eSIMs the account has in each state, and how many fit each open catalogue."""
    found = dict(db.execute(
        select(SimCard.status, func.count()).where(_mine(tenant.id)).group_by(SimCard.status)
    ).tuples().all())  # fmt: skip
    counts = {k: found.get(k, 0) for k in SIM_STATES}
    return {
        "total": sum(counts.values()), **counts,
        "catalogues": [{
            "id": c.id, "name": c.name,
            "available": fulfilment.own_stock(db, tenant.id, c.supplier_id, "data", c.supply_type),
        } for c in b2b_orders.shelf(db, tenant, "b2c").catalogues],
    }  # fmt: skip


def esims(db: Session, tenant_id: uuid.UUID, *, status: str | None, active: bool | None,
          email: str | None, after: str | None, limit: int) -> list[dict[str, Any]]:  # fmt: skip
    """The account's eSIMs by ICCID. `active`: only those given to a subscriber, in use now or
    not (earlier ones too)."""
    q = (
        select(SimCard, CustomerSim, Customer.email)
        .outerjoin(CustomerSim, and_(CustomerSim.sim_id == SimCard.id,
                                     CustomerSim.tenant_id == tenant_id))
        .outerjoin(Customer, Customer.id == CustomerSim.customer_id)
        .where(_mine(tenant_id))
    )  # fmt: skip
    if status:
        q = q.where(SimCard.status == status)
    if active is not None:
        on = SimCard.status == "active"
        q = q.where(CustomerSim.sim_id.is_not(None), on if active else ~on)
    if email:
        q = q.where(Customer.email == email.strip().lower())
    if after:
        q = q.where(SimCard.iccid > after)
    rows = db.execute(q.order_by(SimCard.iccid).limit(limit)).tuples()
    return [{
        **_sim(sim), "assigned_at": held.assigned_at if held else None, "customer_email": mail,
    } for sim, held, mail in rows]  # fmt: skip


def _sim(sim: SimCard) -> dict[str, Any]:
    return {"iccid": sim.iccid, "status": sim.status, "active": sim.status == "active",
            "service": "full" if sim.service_type == "F" else "data",
            "use_by": sim.expires_on}  # fmt: skip


def esim(db: Session, settings: Settings, tenant_id: uuid.UUID,
         iccid: str) -> dict[str, Any] | None:  # fmt: skip
    """One eSIM of the account: its state, who has it, how to install it and its plans."""
    sim = db.scalar(select(SimCard).where(SimCard.iccid == iccid, _mine(tenant_id)))
    if sim is None:
        return None
    held = db.get(CustomerSim, sim.id)
    c = db.get(Customer, held.customer_id) if held and held.tenant_id == tenant_id else None
    return {"customer": customer_out(c) if c else None, **_esims(db, settings, c, [sim])[0]}


def _esims(db: Session, settings: Settings, c: Customer | None, sims: list[SimCard],
           only: str | None = None) -> list[dict[str, Any]]:  # fmt: skip
    """eSIMs with their plans, the ended and cancelled ones too. The codes of one still in stock
    stay out. `only`: just this plan."""
    services = [] if c is None else list(db.scalars(
        select(CustomerService).where(CustomerService.customer_id == c.id,
                                      CustomerService.sim_id.in_([x.id for x in sims]))
        .order_by(CustomerService.created_at, CustomerService.id)))  # fmt: skip
    if only is not None:
        services = [s for s in services if s.id == only]
    rows = _rows(db, services)
    held = {x.sim_id: x.assigned_at for x in db.scalars(
        select(CustomerSim).where(CustomerSim.sim_id.in_([x.id for x in sims])))}  # fmt: skip
    return [{
        **_sim(sim), "assigned_at": held.get(sim.id) if c else None,
        "install": b2b_orders.install(settings, sim) if c else None,
        "plans": [r for r, s in zip(rows, services, strict=True) if s.sim_id == sim.id],
    } for sim in sims]  # fmt: skip


# ---------------------------------------------------------------- subscribers


def customer_out(c: Customer) -> dict[str, Any]:
    return {"email": c.email, "first_name": c.first_name, "last_name": c.last_name,
            "phone": c.phone}  # fmt: skip


def details(db: Session, settings: Settings, tenant_id: uuid.UUID, *, email: str | None = None,
            iccid: str | None = None,
            plan: str | None = None) -> dict[str, Any] | None:  # fmt: skip
    """A subscriber and what they were given: everything by email, one eSIM by ICCID, or one plan
    and its eSIM by the plan's id."""
    s = service(db, tenant_id, plan) if plan else None
    if plan and s is None:
        o = b2b_orders.get(db, tenant_id, plan, "b2c")
        if o is None:
            return None
        said = (o.customer_data or {}).get("details") or {}
        who = {"email": o.email, **{k: said.get(k) for k in ("first_name", "last_name", "phone")}}
        return {"customer": who, "esims": [], "waiting": [_waiting(o)]}
    held = [CustomerSim.tenant_id == tenant_id, SimCard.form_factor == "esim"]
    if s is not None:
        c = db.get(Customer, s.customer_id)
        held.append(SimCard.id == (s.sim_id or ""))
    elif iccid:
        c = db.scalar(
            select(Customer).join(CustomerSim, CustomerSim.customer_id == Customer.id)
            .where(CustomerSim.iccid == iccid, CustomerSim.tenant_id == tenant_id)
        )  # fmt: skip
        held.append(SimCard.iccid == iccid)
    else:
        email = (email or "").strip().lower()
        c = db.scalar(select(Customer).where(Customer.tenant_id == tenant_id,
                                             Customer.email == email))  # fmt: skip
    if c is None or c.tenant_id != tenant_id:
        return None
    sims = list(db.scalars(
        select(SimCard).join(CustomerSim, CustomerSim.sim_id == SimCard.id)
        .where(CustomerSim.customer_id == c.id, *held)
        .order_by(CustomerSim.assigned_at.desc(), SimCard.iccid).limit(200)
    ))  # fmt: skip
    waiting: list[CustomerService] = []
    if s is not None:
        waiting = [] if s.sim_id else [s]
    elif not iccid:
        waiting = list(db.scalars(select(CustomerService).where(
            CustomerService.customer_id == c.id, CustomerService.sim_id.is_(None))
            .order_by(CustomerService.created_at.desc()).limit(200)))  # fmt: skip
    return {"customer": customer_out(c), "waiting": _rows(db, waiting),
            "esims": _esims(db, settings, c, sims, s.id if s is not None else None)}  # fmt: skip


# ---------------------------------------------------------------- the wallet


def transactions(db: Session, tenant_id: uuid.UUID, *, start: date | None, end: date | None,
                 kind: str | None, before: int | None,
                 limit: int) -> list[dict[str, Any]]:  # fmt: skip
    lo, hi = span(start, end)
    rows: list[WalletEntry] = wallets.entries(db, tenant_id, kind=kind, before=before, start=lo,
                                              end=hi, limit=limit)  # fmt: skip
    ours = set(db.scalars(select(StoreOrder.id).where(
        StoreOrder.id.in_([e.order_id for e in rows if e.order_id]),
        StoreOrder.tenant_id == tenant_id, StoreOrder.channel == "b2c")))  # fmt: skip
    return [{
        "id": e.id, "created_at": e.created_at, "type": e.kind, "amount": float(e.amount),
        "balance_after": float(e.balance_after), "currency": e.currency,
        "assigned_id": e.order_id if e.order_id in ours else None,
        "description": e.description, "reference": e.reference,
    } for e in rows]  # fmt: skip
