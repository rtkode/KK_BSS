"""Remove chosen partners, resellers and suppliers with all their data (Super Admin only).

Fresh start (services/fresh_start.py) clears whole kinds of data for everybody. This removes
chosen accounts and suppliers instead, whatever state they are in, and leaves the rest alone.

**A partner or reseller** goes with every account below it and everything they own: people,
customers, orders, plans, shops, catalogues, rate cards, wallets, invoices, usage, campaigns,
tickets, logs. Most of it goes through the database's own ON DELETE CASCADE; tables that keep a
plain id instead (usage, rated charges, ledger, logs) are cleared here. SIMs still free in its
stock go back to the account above, unless they are to be deleted too; SIMs its customers used
are deleted.

**A supplier** goes with its rates, coverage, connections, CDRs, SIMs and MVNO packages, and
with what partners built or sold on it: rate card lines, catalogues, orders, plans and
subscriptions. The partners and their customers stay.

Accounts that stay keep their money history: wallet lines, ledger and invoices between them
aren't rewritten. The platform's own audit log stays, and says who removed what. Files on disk
(pictures, downloaded CDR files) stay, so restoring a backup brings everything back complete.

`preview` does the very same work and undoes it, so its counts are exact.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal

from sqlalchemy import Connection, Engine, delete, func, or_, select, update
from sqlalchemy.orm import Session

from app.models import (
    ApiRequestLog,
    AuditLog,
    AuthSession,
    CatalogueBundle,
    CatalogueCountryDefault,
    Customer,
    CustomerService,
    CustomerSim,
    LedgerEntry,
    MailLog,
    MvnoSim,
    MvnoSubscription,
    PartnerCatalogue,
    PartnerInvoice,
    PartnerRate,
    PartnerRateCard,
    RatedCharge,
    ResellerCommission,
    S2PProfileCountry,
    S2PProfileSupplier,
    SimCard,
    SimIccid,
    StoreOrder,
    Supplier,
    SupplierLocationZone,
    Tenant,
    TenantSupplier,
    TenantTree,
    TenantType,
    UsageDaily,
    UsageRecord,
    User,
    Wallet,
    WalletHold,
)
from app.models.base import utcnow
from app.services import fresh_start as fs
from app.services import partners, resellers

CHUNK = 1000
SimChoice = Literal["return", "delete"]


class RemovalError(Exception):
    """detail is the API error: a code, or a list with one sentence."""

    def __init__(self, detail: str | list[str]) -> None:
        super().__init__(str(detail))
        self.detail = detail


@dataclass
class Plan:
    """What a choice comes to: the picked accounts and suppliers and all that goes with them."""

    roots: list[Tenant]  # picked accounts, without those already under another picked one
    accounts: list[Tenant]  # roots and everything below them
    suppliers: list[Supplier]  # picked ones and the profiles of a picked S2P
    names: list[str]  # what was picked, for the confirmation and the log


@dataclass
class Outcome:
    result: fs.Result
    plan_names: list[str]
    accounts: list[str]
    suppliers: list[str]
    sims_returned: int
    live_paid_orders: int


@dataclass
class _Tally:
    live_paid: int = 0
    moved: list[tuple[list[str], str]] = field(default_factory=list)  # (SIM ids, note)
    numbers: list[str] = field(default_factory=list)  # MVNO SIMs
    returned: int = 0


def _chunks[T](items: Sequence[T]) -> Iterator[Sequence[T]]:
    for i in range(0, len(items), CHUNK):
        yield items[i : i + CHUNK]


def confirm_word(plan: Plan) -> str:
    """One thing picked: its name. Several: REMOVE."""
    return plan.names[0].strip() if len(plan.names) == 1 else "REMOVE"


def resolve(db: Session, partner_ids: Iterable[uuid.UUID], supplier_ids: Iterable[str]) -> Plan:
    picked = set(partner_ids)
    wanted = set(supplier_ids)
    if not picked and not wanted:
        raise RemovalError(["Pick at least one partner or supplier."])
    chosen = list(db.scalars(select(Tenant).where(Tenant.id.in_(picked)).order_by(Tenant.name)))
    if len(chosen) != len(picked) or any(t.type is TenantType.PLATFORM for t in chosen):
        raise RemovalError("not_found")
    under = set(
        db.scalars(
            select(TenantTree.descendant_id).where(
                TenantTree.ancestor_id.in_(picked), TenantTree.depth > 0
            )
        )
    )
    accounts = list(
        db.scalars(select(Tenant).where(Tenant.id.in_(picked | under)).order_by(Tenant.name))
    )
    sup = list(db.scalars(select(Supplier).where(Supplier.id.in_(wanted)).order_by(Supplier.name)))
    if len(sup) != len(wanted):
        raise RemovalError("not_found")
    profiles = list(
        db.scalars(
            select(Supplier)
            .where(Supplier.parent_id.in_(wanted), Supplier.id.not_in(wanted))
            .order_by(Supplier.name)
        )
    )
    plan = Plan(
        roots=[t for t in chosen if t.id not in under],
        accounts=accounts,
        suppliers=[*sup, *profiles],
        names=[t.name for t in chosen] + [s.name for s in sup],
    )
    _check_s2p(db, [s.id for s in plan.suppliers])
    return plan


def _check_s2p(db: Session, sids: list[str]) -> None:
    """A supplier's ICCIDs can sit on another provider's SIMs (S2P): those SIMs can't lose one
    of their profiles, so the S2P profile has to go first (or together)."""
    if not sids:
        return
    using = set(
        db.scalars(
            select(S2PProfileSupplier.profile_id).where(
                S2PProfileSupplier.supplier_id.in_(sids),
                S2PProfileSupplier.profile_id.not_in(sids),
            )
        )
    )
    using |= set(
        db.scalars(
            select(S2PProfileCountry.profile_id).where(
                S2PProfileCountry.supplier_id.in_(sids),
                S2PProfileCountry.profile_id.not_in(sids),
            )
        )
    )
    using |= set(
        db.scalars(
            select(SimCard.supplier_id)
            .join(SimIccid, SimIccid.sim_id == SimCard.id)
            .where(SimIccid.supplier_id.in_(sids), SimCard.supplier_id.not_in(sids))
            .distinct()
        )
    )
    if using:
        names = sorted(db.scalars(select(Supplier.name).where(Supplier.id.in_(using))))
        raise RemovalError(
            [f"Still used by the S2P profile {', '.join(names)}. Remove that profile as well."]
        )


# ---------------------------------------------------------------- shared steps


def _drop_orders(db: Session, order_ids: list[str], keep_out: set[uuid.UUID]) -> None:
    """Delete orders. Money held for unpaid ones in wallets that stay is let go."""
    for part in _chunks(order_ids):
        held = db.execute(
            select(WalletHold.tenant_id, func.sum(WalletHold.amount))
            .where(WalletHold.order_id.in_(part), WalletHold.status == "held")
            .group_by(WalletHold.tenant_id)
        ).tuples()
        for tid, amount in held.all():
            if tid not in keep_out:
                db.execute(
                    update(Wallet)
                    .where(Wallet.tenant_id == tid)
                    .values(reserved=func.greatest(Wallet.reserved - amount, 0))
                )
        db.execute(delete(WalletHold).where(WalletHold.order_id.in_(part)))
        db.execute(delete(StoreOrder).where(StoreOrder.id.in_(part)))


def _count_live_paid(db: Session, order_ids: list[str]) -> int:
    n = 0
    for part in _chunks(order_ids):
        n += (
            db.scalar(
                select(func.count())
                .select_from(StoreOrder)
                .where(
                    StoreOrder.id.in_(part), StoreOrder.status == "paid", StoreOrder.mode == "live"
                )
            )
            or 0
        )
    return n


def _delete_sims(db: Session, sim_ids: list[str]) -> None:
    for part in _chunks(sim_ids):
        db.execute(delete(SimCard).where(SimCard.id.in_(part)))


def _drop_bundles(db: Session, cond: Any) -> None:
    """Delete plans and unbind them from SIMs that stay (a plain id there)."""
    ids = list(db.scalars(select(CatalogueBundle.id).where(cond)))
    for part in _chunks(ids):
        db.execute(
            update(SimCard)
            .where(SimCard.plan_bundle_id.in_(part))
            .values(plan_bundle_id=None, plan_area="", plan_bound_at=None, printed_at=None)
        )
        db.execute(delete(CatalogueBundle).where(CatalogueBundle.id.in_(part)))


# ---------------------------------------------------------------- partners


def _return_sims(db: Session, plan: Plan, tally: _Tally) -> None:
    """SIMs nobody used go back to the account above the removed one (the platform: free
    stock), as a withdrawal does."""
    platform = {t.id for t in db.scalars(select(Tenant).where(Tenant.type == TenantType.PLATFORM))}
    for root in plan.roots:
        ids = list(
            db.scalars(select(TenantTree.descendant_id).where(TenantTree.ancestor_id == root.id))
        )
        to = None if root.parent_id is None or root.parent_id in platform else root.parent_id
        free = list(
            db.scalars(
                select(SimCard.id).where(
                    or_(SimCard.partner_id.in_(ids), SimCard.tenant_id.in_(ids)),
                    SimCard.status == "available",
                    SimCard.id.not_in(select(CustomerSim.sim_id)),
                )
            )
        )
        for part in _chunks(free):
            db.execute(
                update(SimCard)
                .where(SimCard.id.in_(part))
                .values(
                    partner_id=to, tenant_id=None, assigned_to=None, order_ref=None,
                    allocated_at=utcnow() if to else None,
                    plan_bundle_id=None, plan_area="", plan_bound_at=None, printed_at=None,
                    promo_esim_id=None,
                )
            )  # fmt: skip
        numbers = list(
            db.scalars(
                select(MvnoSim.id).where(MvnoSim.partner_id.in_(ids), MvnoSim.status == "available")
            )
        )
        for part in _chunks(numbers):
            db.execute(update(MvnoSim).where(MvnoSim.id.in_(part)).values(partner_id=to))
        tally.numbers += numbers
        if free:
            tally.moved.append((free, f"Back in stock: {root.name} was removed"[:500]))


def _drop_usage(db: Session, cond: Any) -> None:
    """Delete usage records and take them out of the daily totals."""
    day = func.date(UsageRecord.started_at)
    sums = db.execute(
        select(
            UsageRecord.supplier_id, day, UsageRecord.usage_type,
            func.coalesce(UsageRecord.country_iso2, ""), func.count(),
            func.sum(func.if_(UsageRecord.match_status == "unmatched", 1, 0)),
            func.sum(UsageRecord.bytes_total), func.sum(UsageRecord.seconds),
            func.sum(UsageRecord.events),
        )
        .where(cond)
        .group_by(UsageRecord.supplier_id, day, UsageRecord.usage_type,
                  func.coalesce(UsageRecord.country_iso2, ""))
    ).all()  # fmt: skip
    for sid, d, kind, iso, *n in sums:
        cols = ("records", "unmatched", "bytes_total", "seconds", "events")
        row = (
            UsageDaily.supplier_id == sid, UsageDaily.day == d,
            UsageDaily.usage_type == kind, UsageDaily.country_iso2 == iso,
        )  # fmt: skip
        db.execute(
            update(UsageDaily)
            .where(*row)
            .values({
                c: func.greatest(getattr(UsageDaily, c) - int(v or 0), 0)
                for c, v in zip(cols, n, strict=True)
            })
        )  # fmt: skip
        db.execute(delete(UsageDaily).where(*row, UsageDaily.records == 0))
    db.execute(delete(UsageRecord).where(cond))


def _remove_accounts(db: Session, plan: Plan, sims: SimChoice, tally: _Tally) -> None:
    ids = [t.id for t in plan.accounts]
    gone = set(ids)
    if sims == "return":
        _return_sims(db, plan, tally)
    # What is left in their stock, and SIMs given to their customers.
    used = list(
        db.scalars(
            select(SimCard.id).where(
                or_(
                    SimCard.partner_id.in_(ids),
                    SimCard.tenant_id.in_(ids),
                    SimCard.id.in_(select(CustomerSim.sim_id).where(CustomerSim.tenant_id.in_(ids)))
                    & SimCard.partner_id.is_(None)
                    & SimCard.tenant_id.is_(None)
                    & (SimCard.status != "available"),
                )
            )
        )
    )
    numbers = [
        x
        for x in db.scalars(
            select(MvnoSubscription.sim_id).where(
                MvnoSubscription.tenant_id.in_(ids), MvnoSubscription.sim_id.is_not(None)
            )
        )
        if x
    ]
    orders = list(db.scalars(select(StoreOrder.id).where(StoreOrder.tenant_id.in_(ids))))
    tally.live_paid += _count_live_paid(db, orders)

    # Tables that hold plain ids: nothing cascades to them.
    usage = or_(UsageRecord.tenant_id.in_(ids), UsageRecord.partner_id.in_(ids))
    db.execute(
        delete(RatedCharge).where(
            or_(
                RatedCharge.seller_id.in_(ids),
                RatedCharge.payer_id.in_(ids),
                RatedCharge.payee_id.in_(ids),
                RatedCharge.usage_id.in_(select(UsageRecord.id).where(usage)),
            )
        )
    )
    _drop_usage(db, usage)
    db.execute(
        delete(LedgerEntry).where(
            or_(LedgerEntry.tenant_id.in_(ids), LedgerEntry.counterparty_id.in_(ids))
        )
    )
    db.execute(
        delete(MailLog).where(or_(MailLog.tenant_id.in_(ids), MailLog.sender_tenant_id.in_(ids)))
    )
    db.execute(delete(ApiRequestLog).where(ApiRequestLog.tenant_id.in_(ids)))
    db.execute(delete(AuditLog).where(AuditLog.tenant_id.in_(ids)))
    _drop_bundles(db, CatalogueBundle.reseller_id.in_(ids))  # plans made for a reseller
    _drop_bundles(
        db,
        CatalogueBundle.catalogue_id.in_(
            select(PartnerCatalogue.id).where(PartnerCatalogue.tenant_id.in_(ids))
        ),
    )
    db.execute(
        update(AuthSession)
        .where(AuthSession.view_tenant_id.in_(ids))
        .values(view_tenant_id=None, view_user_id=None, view_started_at=None, view_expires_at=None)
    )
    # Users who may only work with chosen partners: take the removed ones off their list.
    texts = {str(i) for i in ids}
    for u in db.scalars(select(User).where(User.partner_scope.is_not(None))):
        left = [x for x in u.partner_scope or [] if x not in texts]
        if u.partner_scope is not None and len(left) != len(u.partner_scope):
            u.partner_scope = left
    db.flush()

    _drop_orders(db, orders, gone)
    _delete_sims(db, used)

    people = list(db.scalars(select(User).where(User.tenant_id.in_(ids))))
    resellers.keep_other_sign_ins(db, people, gone)
    db.flush()
    db.expunge_all()
    db.execute(delete(User).where(User.tenant_id.in_(ids)))
    # Deepest first: an account can't go while it has accounts below it. The rest cascades.
    depth = dict(
        db.execute(
            select(TenantTree.descendant_id, func.max(TenantTree.depth))
            .where(TenantTree.descendant_id.in_(ids))
            .group_by(TenantTree.descendant_id)
        )
        .tuples()
        .all()
    )
    for d in sorted(set(depth.values()), reverse=True):
        db.execute(delete(Tenant).where(Tenant.id.in_([i for i, x in depth.items() if x == d])))
    # The subscriptions are gone by now: their phone numbers and the rest of the stock follow.
    for part in _chunks(numbers):
        db.execute(delete(MvnoSim).where(MvnoSim.id.in_(part)))


# ---------------------------------------------------------------- suppliers


def _remove_suppliers(db: Session, sids: list[str], tally: _Tally) -> None:
    sims = list(db.scalars(select(SimCard.id).where(SimCard.supplier_id.in_(sids))))
    services: set[str] = set(
        db.scalars(select(CustomerService.id).where(CustomerService.supplier_id.in_(sids)))
    )
    for part in _chunks(sims):
        services.update(
            db.scalars(select(CustomerService.id).where(CustomerService.sim_id.in_(part)))
        )
    orders: set[str] = set(
        db.scalars(select(StoreOrder.id).where(StoreOrder.supplier_id.in_(sids)))
    )
    # Orders from before orders kept their supplier are found by their catalogue or plan.
    orders.update(
        db.scalars(
            select(StoreOrder.id).where(
                StoreOrder.supplier_id.is_(None),
                StoreOrder.catalogue_id.in_(
                    select(PartnerCatalogue.id).where(PartnerCatalogue.supplier_id.in_(sids))
                ),
            )
        )
    )
    for part in _chunks(sorted(services)):
        sold = select(CustomerService.order_id).where(CustomerService.id.in_(part))
        orders.update(x for x in db.scalars(sold) if x)
    order_ids = sorted(orders)
    tally.live_paid += _count_live_paid(db, order_ids)
    for part in _chunks(order_ids):
        services.update(
            db.scalars(select(CustomerService.id).where(CustomerService.order_id.in_(part)))
        )

    db.execute(
        delete(RatedCharge).where(
            or_(RatedCharge.supplier_id.in_(sids), RatedCharge.payee_supplier_id.in_(sids))
        )
    )
    db.execute(delete(UsageRecord).where(UsageRecord.supplier_id.in_(sids)))
    db.execute(delete(UsageDaily).where(UsageDaily.supplier_id.in_(sids)))
    db.execute(delete(LedgerEntry).where(LedgerEntry.counterparty_supplier_id.in_(sids)))
    db.execute(delete(PartnerInvoice).where(PartnerInvoice.issuer_supplier_id.in_(sids)))
    db.execute(delete(SupplierLocationZone).where(SupplierLocationZone.supplier_id.in_(sids)))
    db.execute(delete(CatalogueCountryDefault).where(CatalogueCountryDefault.supplier_id.in_(sids)))
    for part in _chunks(sorted(services)):
        db.execute(delete(CustomerService).where(CustomerService.id.in_(part)))
    _drop_orders(db, order_ids, set())
    db.execute(delete(MvnoSubscription).where(MvnoSubscription.supplier_id.in_(sids)))
    for part in _chunks(sims):
        db.execute(delete(ResellerCommission).where(ResellerCommission.sim_id.in_(part)))
    _delete_sims(db, sims)
    db.execute(delete(MvnoSim).where(MvnoSim.supplier_id.in_(sids)))

    mine = select(PartnerCatalogue.id).where(PartnerCatalogue.supplier_id.in_(sids))
    _drop_bundles(db, CatalogueBundle.catalogue_id.in_(mine))
    db.execute(delete(PartnerCatalogue).where(PartnerCatalogue.supplier_id.in_(sids)))
    db.execute(delete(PartnerRate).where(PartnerRate.supplier_id.in_(sids)))
    out = set(sids)
    for card in db.scalars(select(PartnerRateCard)):
        if out & set(card.supplier_ids or []):
            card.supplier_ids = [x for x in card.supplier_ids if x not in out]
        if any(k.split("/")[0] in out for k in card.charges or {}):
            card.charges = {
                k: v for k, v in (card.charges or {}).items() if k.split("/")[0] not in out
            }
    db.flush()
    db.expunge_all()

    db.execute(delete(S2PProfileCountry).where(S2PProfileCountry.profile_id.in_(sids)))
    db.execute(delete(S2PProfileSupplier).where(S2PProfileSupplier.profile_id.in_(sids)))
    db.execute(update(Supplier).where(Supplier.parent_id.in_(sids)).values(parent_id=None))
    db.execute(delete(Supplier).where(Supplier.id.in_(sids)))


# ---------------------------------------------------------------- run


def _go(
    engine: Engine,
    partner_ids: list[uuid.UUID],
    supplier_ids: list[str],
    sims: SimChoice,
    actor: str,
    *,
    commit: bool,
) -> Outcome:
    tally = _Tally()
    seen: dict[str, Any] = {}

    def work(conn: Connection) -> None:
        # The outer transaction decides: the session only flushes into it.
        with Session(conn, autoflush=False) as db:
            plan = resolve(db, partner_ids, supplier_ids)
            seen["names"] = plan.names
            seen["accounts"] = [t.name for t in plan.accounts]
            seen["suppliers"] = [s.name for s in plan.suppliers]
            sids = [s.id for s in plan.suppliers]
            if plan.accounts:
                _remove_accounts(db, plan, sims, tally)
            if sids:
                _remove_suppliers(db, sids, tally)
            # Counted last: a supplier picked as well takes its SIMs along.
            tally.moved = [(_still(db, SimCard, ids), note) for ids, note in tally.moved]
            tally.returned = sum(len(ids) for ids, _ in tally.moved)
            tally.returned += len(_still(db, MvnoSim, tally.numbers))

    result = fs.run_counted(engine, work, commit=commit)
    if commit:
        _log_returned(engine, tally, actor)
    return Outcome(
        result=result,
        plan_names=seen["names"],
        accounts=seen["accounts"],
        suppliers=seen["suppliers"],
        sims_returned=tally.returned,
        live_paid_orders=tally.live_paid,
    )


def _still(db: Session, model: type[SimCard] | type[MvnoSim], ids: list[str]) -> list[str]:
    return [
        x for part in _chunks(ids) for x in db.scalars(select(model.id).where(model.id.in_(part)))
    ]


def _log_returned(engine: Engine, tally: _Tally, actor: str) -> None:
    """The SIMs' own history says why they are back. After the counting, so it stays exact."""
    if not tally.moved:
        return
    with Session(engine) as db:
        for ids, note in tally.moved:
            partners.log_sims(db, _still(db, SimCard, ids), "withdrawn", "available", note, actor)
        db.commit()


def preview(engine: Engine, partner_ids: list[uuid.UUID], supplier_ids: list[str],
            sims: SimChoice) -> Outcome:  # fmt: skip
    """Exactly what `run` would remove: the same work, undone."""
    return _go(engine, partner_ids, supplier_ids, sims, "", commit=False)


def run(engine: Engine, partner_ids: list[uuid.UUID], supplier_ids: list[str], sims: SimChoice,
        actor: str) -> Outcome:  # fmt: skip
    return _go(engine, partner_ids, supplier_ids, sims, actor, commit=True)


# ---------------------------------------------------------------- the pick list


@dataclass
class AccountRow:
    id: uuid.UUID
    name: str
    type: str
    status: str
    parent_name: str | None
    depth: int
    logo_file: str | None
    accounts_below: int
    customers: int
    sims: int
    live_paid_orders: int


@dataclass
class SupplierRow:
    id: str
    code: str
    name: str
    kind: str
    status: str
    parent_name: str | None
    partners: int
    catalogues: int
    sims: int
    live_paid_orders: int


def list_accounts(db: Session) -> list[AccountRow]:
    """Every partner and reseller, whatever its state, each right under the account above it.
    Figures count the account and everything below it: what goes with it."""
    tenants = {t.id: t for t in db.scalars(select(Tenant))}

    def rolled(model: Any, col: Any, *where: Any) -> dict[uuid.UUID, int]:
        stmt = (
            select(TenantTree.ancestor_id, func.count())
            .select_from(model)
            .join(TenantTree, TenantTree.descendant_id == col)
            .where(*where)
            .group_by(TenantTree.ancestor_id)
        )
        return dict(db.execute(stmt).tuples().all())

    below = rolled(Tenant, Tenant.id)
    customers = rolled(Customer, Customer.tenant_id)
    sims = rolled(SimCard, SimCard.partner_id)
    for tid, n in rolled(MvnoSim, MvnoSim.partner_id).items():
        sims[tid] = sims.get(tid, 0) + n
    orders = rolled(
        StoreOrder, StoreOrder.tenant_id, StoreOrder.status == "paid", StoreOrder.mode == "live"
    )
    children: dict[uuid.UUID | None, list[Tenant]] = {}
    for t in tenants.values():
        children.setdefault(t.parent_id, []).append(t)
    out: list[AccountRow] = []

    def walk(parent: Tenant, depth: int) -> None:
        for t in sorted(children.get(parent.id, []), key=lambda x: x.name.lower()):
            out.append(
                AccountRow(
                    id=t.id, name=t.name, type=t.type.value, status=t.status.value,
                    parent_name=parent.name if depth else None, depth=depth,
                    logo_file=t.logo_file, accounts_below=below.get(t.id, 1) - 1,
                    customers=customers.get(t.id, 0), sims=sims.get(t.id, 0),
                    live_paid_orders=orders.get(t.id, 0),
                )
            )  # fmt: skip
            walk(t, depth + 1)

    for root in children.get(None, []):
        walk(root, 0)
    return out


def list_suppliers(db: Session) -> list[SupplierRow]:
    rows = list(db.scalars(select(Supplier)))
    names = {s.id: s.name for s in rows}

    def per(col: Any, *where: Any) -> dict[str, int]:
        stmt = select(col, func.count()).where(col.is_not(None), *where).group_by(col)
        return dict(db.execute(stmt).tuples().all())

    given = per(TenantSupplier.supplier_id)
    catalogues = per(PartnerCatalogue.supplier_id)
    sims = per(SimCard.supplier_id)
    for sid, n in per(MvnoSim.supplier_id).items():
        sims[sid] = sims.get(sid, 0) + n
    orders = per(StoreOrder.supplier_id, StoreOrder.status == "paid", StoreOrder.mode == "live")
    # A profile right after its S2P.
    rows.sort(
        key=lambda s: (names.get(s.parent_id or "", s.name).lower(), s.parent_id is not None,
                       s.name.lower())
    )  # fmt: skip
    return [
        SupplierRow(
            id=s.id, code=s.code, name=s.name, kind=s.kind, status=s.status,
            parent_name=names.get(s.parent_id) if s.parent_id else None,
            partners=given.get(s.id, 0), catalogues=catalogues.get(s.id, 0),
            sims=sims.get(s.id, 0), live_paid_orders=orders.get(s.id, 0),
        )
        for s in rows
    ]  # fmt: skip
