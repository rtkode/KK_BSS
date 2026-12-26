"""Partner onboarding, module access levels, suppliers per partner and SIM stock allocation.

Rules:
- A child never has more than its parent: a module it gets must be on for the parent, at the
  same or a lower level (view-only below a view-only parent). Lowering or switching off a
  module for an account does the same for every account below it.
- A child can only be given suppliers its parent has (the platform has every active supplier).
  Taking a supplier away from an account takes it away from everything below it too.
- SIM stock is allocated to a partner from its suppliers' unallocated stock, oldest first, and
  can be taken back while still in stock. Any account can withdraw part or all of the stock an
  account below it still has available: the SIMs become the withdrawing account's own stock
  (the platform's go back to unallocated stock).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, func, insert, or_, select, update
from sqlalchemy.orm import Session, aliased

from app.core import catalog
from app.models import (
    CustomerDataSettings,
    Module,
    MvnoCatalogue,
    MvnoRateCard,
    PartnerCatalogue,
    PartnerRateCard,
    SimCard,
    SimEvent,
    Storefront,
    Supplier,
    Tenant,
    TenantModule,
    TenantPaymentGateway,
    TenantProfile,
    TenantStatus,
    TenantSupplier,
    TenantTree,
    TenantType,
    User,
    Wallet,
)
from app.models.supplier import new_id
from app.services import business_types as btypes
from app.services import resellers

LEVELS = ("off", "view", "full")
RANK = {"off": 0, "view": 1, "full": 2}
STEPS = (
    "basics", "market", "company", "commercial", "contacts", "access", "suppliers", "rates",
    "review",
)  # fmt: skip
CHUNK = 1000


class PartnerRuleError(ValueError):
    pass


def descendants(db: Session, tenant_id: uuid.UUID, *, include_self: bool = True) -> list[uuid.UUID]:
    from app.services.tenancy import limited

    stmt = select(TenantTree.descendant_id).where(TenantTree.ancestor_id == tenant_id)
    if not include_self:
        stmt = stmt.where(TenantTree.depth > 0)
    return limited(db, tenant_id, db.scalars(stmt))


def levels(db: Session, tenant_id: uuid.UUID) -> dict[str, str]:
    """{module_key: off | view | full} for every module."""
    out = {m: "off" for m in db.scalars(select(Module.key))}
    for row in db.scalars(select(TenantModule).where(TenantModule.tenant_id == tenant_id)):
        out[row.module_key] = (row.access or "full") if row.enabled else "off"
    return out


def ceiling(db: Session, tenant: Tenant) -> dict[str, str]:
    """The most each module can be for this account: its parent's level (platform: full)."""
    if tenant.parent_id is None:
        return {m.key: "full" for m in catalog.MODULES}
    parent = db.get(Tenant, tenant.parent_id)
    if parent is not None and parent.type is TenantType.PLATFORM:
        return {
            m.key: resellers.capped(m.key, "full") if tenant.type is TenantType.RESELLER
            else ("full" if m.key in catalog.AVAILABLE_MODULES else "off")
            for m in catalog.MODULES
        }  # fmt: skip
    out = levels(db, tenant.parent_id)
    if tenant.type is TenantType.RESELLER:
        out = {k: resellers.capped(k, v) for k, v in out.items()}
    return out


def parts(db: Session, tenant_id: uuid.UUID) -> dict[str, bool]:
    """{sub_module_key: on} for every sub-module. Kept apart from the module's own level, so
    a part stays as it was set when its module is switched off and on again."""
    rows = {
        r.module_key: r
        for r in db.scalars(select(TenantModule).where(TenantModule.tenant_id == tenant_id))
    }
    out: dict[str, bool] = {}
    for sm in catalog.SUBMODULES:
        row = rows.get(sm.module_key)
        out[sm.key] = row is None or sm.key not in (row.parts_off or ())
    return out


def parts_ceiling(db: Session, tenant: Tenant) -> dict[str, bool]:
    """Which parts this account can have on: whatever its parent has on (platform: all)."""
    parent = db.get(Tenant, tenant.parent_id) if tenant.parent_id else None
    if parent is None or parent.type is TenantType.PLATFORM:
        return {sm.key: True for sm in catalog.SUBMODULES}
    return parts(db, parent.id)


_PARTS_OF = {
    m.key: [sm.key for sm in catalog.SUBMODULES if sm.module_key == m.key] for m in catalog.MODULES
}
_PART_MODULE = {sm.key: sm.module_key for sm in catalog.SUBMODULES}


def set_levels(
    db: Session,
    tenant: Tenant,
    wanted: dict[str, str],
    wanted_parts: dict[str, bool] | None = None,
) -> dict[str, tuple[str, str]]:
    """Apply module levels (and parts of modules switched on or off) to an account, and cap
    everything below it. Returns what changed."""
    if tenant.type is TenantType.PLATFORM:
        raise PartnerRuleError("The platform always has every module.")
    known = {m.key: m for m in catalog.MODULES}
    current = levels(db, tenant.id)
    cap = ceiling(db, tenant)
    changed: dict[str, tuple[str, str]] = {}
    for key, level in wanted.items():
        if key not in known:
            raise PartnerRuleError(f"Unknown module: {key}.")
        if level not in LEVELS:
            raise PartnerRuleError(f"Unknown access level: {level}.")
        m = known[key]
        if tenant.type is TenantType.RESELLER:
            level = resellers.capped(key, level)  # never more than a reseller can have
        if level != "off" and key not in catalog.AVAILABLE_MODULES:
            raise PartnerRuleError(f"{m.name} is not available yet.")
        if RANK[level] > RANK[cap.get(key, "off")]:
            raise PartnerRuleError(
                f"{m.name}: the account above only has {cap.get(key, 'off')} access."
            )
        if current.get(key) != level:
            changed[key] = (current.get(key, "off"), level)
    for key, (_old, level) in changed.items():
        _write(db, tenant.id, key, level)
        # Cap the whole branch below.
        below = descendants(db, tenant.id, include_self=False)
        if below:
            if level == "off":
                db.execute(
                    update(TenantModule)
                    .where(TenantModule.tenant_id.in_(below), TenantModule.module_key == key)
                    .values(enabled=False)
                )
            elif level == "view":
                db.execute(
                    update(TenantModule)
                    .where(TenantModule.tenant_id.in_(below), TenantModule.module_key == key)
                    .values(access="view")
                )
    db.flush()
    changed.update(_set_parts(db, tenant, wanted_parts or {}))
    db.flush()
    return changed


def _set_parts(db: Session, tenant: Tenant, wanted: dict[str, bool]) -> dict[str, tuple[str, str]]:
    for key in wanted:
        if key not in _PART_MODULE:
            raise PartnerRuleError(f"Unknown part of a module: {key}.")
    cap = parts_ceiling(db, tenant)
    names = {sm.key: sm.name for sm in catalog.SUBMODULES}
    changed: dict[str, tuple[str, str]] = {}
    below = descendants(db, tenant.id, include_self=False)
    for module_key, keys in _PARTS_OF.items():
        if not keys:
            continue
        row = db.get(TenantModule, (tenant.id, module_key))
        if row is None:
            continue
        before = set(row.parts_off or ())
        off = set(before)
        for k in keys:
            if k in wanted:
                if wanted[k] and not cap.get(k, False) and row.enabled:
                    raise PartnerRuleError(f"{names[k]}: the account above doesn't have it.")
                (off.discard if wanted[k] else off.add)(k)
            if not cap.get(k, False):
                off.add(k)  # never more than the account above
        if off == before:
            continue
        row.parts_off = sorted(off) or None
        if row.enabled:
            for k in keys:
                if (k in before) != (k in off):
                    changed[k] = (
                        "off" if k in before else "on",
                        "off" if k in off else "on",
                    )
        newly_off = off - before
        if below and newly_off:
            for child in db.scalars(
                select(TenantModule).where(
                    TenantModule.tenant_id.in_(below), TenantModule.module_key == module_key
                )
            ):
                child.parts_off = sorted(set(child.parts_off or ()) | newly_off)
    return changed


def _write(db: Session, tenant_id: uuid.UUID, key: str, level: str) -> None:
    row = db.get(TenantModule, (tenant_id, key))
    if row is None:
        row = TenantModule(tenant_id=tenant_id, module_key=key)
        db.add(row)
    row.enabled = level != "off"
    row.access = "view" if level == "view" else "full"


# --- suppliers -------------------------------------------------------------------------------


def available_suppliers(db: Session, parent: Tenant) -> list[Supplier]:
    """Suppliers an account under `parent` can be given.

    Only active suppliers can be picked (rajivt rule, 2026-12-10): ones still being set up,
    suspended or inactive are not listed. An S2P itself is never given out; its profiles are,
    one profile of each S2P at most, and only while the S2P itself is active too.
    Under the platform that is every such supplier; further down, those the account above has.
    """
    s2p = aliased(Supplier)
    q = (
        select(Supplier)
        .outerjoin(s2p, s2p.id == Supplier.parent_id)
        .where(
            Supplier.status == "active",
            Supplier.kind != "s2p",
            or_(Supplier.parent_id.is_(None), s2p.status == "active"),
        )
        .order_by(Supplier.name)
    )
    if parent.type is not TenantType.PLATFORM:
        q = q.join(TenantSupplier, TenantSupplier.supplier_id == Supplier.id).where(
            TenantSupplier.tenant_id == parent.id
        )
    return list(db.scalars(q))


def assigned_supplier_ids(db: Session, tenant_id: uuid.UUID) -> set[str]:
    return set(
        db.scalars(select(TenantSupplier.supplier_id).where(TenantSupplier.tenant_id == tenant_id))
    )


def set_suppliers(
    db: Session, tenant: Tenant, supplier_ids: list[str], actor: uuid.UUID | None
) -> tuple[set[str], set[str]]:
    """Replace an account's suppliers. Returns (added, removed)."""
    parent = db.get(Tenant, tenant.parent_id) if tenant.parent_id else None
    if parent is None:
        raise PartnerRuleError("The platform has every supplier.")
    have = assigned_supplier_ids(db, tenant.id)
    # Suppliers it already has may stay even if no longer active; new picks must be active.
    allowed = {s.id for s in available_suppliers(db, parent)} | have
    wanted = set(supplier_ids)
    if bad := wanted - allowed:
        raise PartnerRuleError(f"Not available to the account above: {len(bad)} supplier(s).")
    parents = [
        p
        for p in db.scalars(select(Supplier.parent_id).where(Supplier.id.in_(wanted or [""])))
        if p is not None
    ]
    if len(parents) != len(set(parents)):
        raise PartnerRuleError("Pick one profile of each SIM service provider.")
    added, removed = wanted - have, have - wanted
    for sid in added:
        db.add(TenantSupplier(tenant_id=tenant.id, supplier_id=sid, created_by=actor))
    if removed:
        below = descendants(db, tenant.id)
        db.execute(
            delete(TenantSupplier).where(
                TenantSupplier.tenant_id.in_(below), TenantSupplier.supplier_id.in_(removed)
            )
        )
    db.flush()
    return added, removed


# --- onboarding checklist --------------------------------------------------------------------


@dataclass
class CheckItem:
    key: str
    step: str
    ok: bool


def _wallet_limit(db: Session, tenant_id: uuid.UUID) -> bool:
    w = db.get(Wallet, tenant_id)
    return w is not None and w.low_balance_threshold is not None


def checklist(db: Session, tenant: Tenant, p: TenantProfile | None) -> list[CheckItem]:
    lv = levels(db, tenant.id)
    inventory_on = lv.get("inventory", "off") != "off"
    has_suppliers = bool(assigned_supplier_ids(db, tenant.id))
    if tenant.type is TenantType.RESELLER:
        # No market, terms, suppliers or rate card: a reseller sells its parent's plans.
        return [
            CheckItem("basics", "basics", bool(p and p.code and tenant.name)),
            CheckItem("admin", "contacts", bool(p and p.admin_email)),
        ]
    return [
        CheckItem("basics", "basics", bool(p and p.code and tenant.name)),
        CheckItem("country", "market", bool(p and p.country_iso2)),
        CheckItem("currency", "market", bool(p and p.currency)),
        CheckItem("legal", "company", bool(p and p.legal_name)),
        CheckItem("email", "company", bool(p and p.email)),
        CheckItem(
            "terms",
            "commercial",
            bool(
                p
                and (p.billing_model != "postpaid" or p.payment_terms_days)
                and (p.billing_model != "wallet" or _wallet_limit(db, tenant.id))
            ),
        ),
        CheckItem("admin", "contacts", bool(p and p.admin_email)),
        CheckItem("suppliers", "suppliers", has_suppliers or not inventory_on),
        # Revenue comes from the rate card: nobody goes live without one.
        CheckItem("rate_card", "rates", has_rate_card(db, tenant.id)),
    ]


def has_active_supplier(db: Session, tenant_id: uuid.UUID) -> bool:
    """At least one of the suppliers given to the account is active (not draft/suspended/ended)."""
    return (
        db.scalar(
            select(TenantSupplier.supplier_id)
            .join(Supplier, Supplier.id == TenantSupplier.supplier_id)
            .where(TenantSupplier.tenant_id == tenant_id, Supplier.status == "active")
            .limit(1)
        )
        is not None
    )


def has_rate_card(db: Session, tenant_id: uuid.UUID) -> bool:
    """A rate card in use, for travel eSIMs or for the MVNO market."""
    if db.scalar(
        select(PartnerRateCard.id).where(
            PartnerRateCard.tenant_id == tenant_id, PartnerRateCard.status == "active"
        )
    ):
        return True
    card = db.get(MvnoRateCard, tenant_id)
    return card is not None and card.status == "active"


@dataclass
class OnboardItem:
    """One thing a partner needs before its onboarding is complete.

    stage groups the items on the partner's dashboard; required items block activation (the same
    ones as checklist()); target says where it is done: "step:<wizard step>" or "tab:<page tab>".
    """

    key: str
    stage: str
    ok: bool
    required: bool
    target: str


ONBOARD_STAGES = ("profile", "commercial", "access", "live")


def _rates_current(db: Session, tenant: Tenant) -> list[OnboardItem]:
    """The alert after a supplier (or the partner above) changes its rates: the partner's card
    in use still has the old costs. Updating it, margins kept, is up to the account above."""
    from app.services import partner_rates as pr

    card = pr.active_card(db, tenant.id)
    if card is None:
        return []
    moved = pr.drift(db, tenant, card, datetime.now(UTC).date())
    return [OnboardItem("rates_current", "commercial", not moved, False, "tab:rates")]


def onboarding(db: Session, tenant: Tenant, p: TenantProfile | None) -> list[OnboardItem]:
    """Everything that makes a partner fully onboarded, done or not.

    Items for a module the partner doesn't have (catalogues, SIM stock, the partner API) are
    left out, so a partner can reach 100% with what it actually uses.
    """
    checks = {c.key: c for c in checklist(db, tenant, p)}
    lv = levels(db, tenant.id)
    on = {k for k, v in lv.items() if v != "off"}
    live = tenant.status is not TenantStatus.ONBOARDING
    access_seen = p is None or p.setup_step >= STEPS.index("access") + 2

    def req(key: str, stage: str, target: str) -> OnboardItem:
        return OnboardItem(key, stage, checks[key].ok, True, target)

    if tenant.type is TenantType.RESELLER:
        return _reseller_onboarding(db, tenant, live, req)
    items = [
        req("basics", "profile", "step:basics"),
        OnboardItem("logo", "profile", bool(tenant.logo_file), False, "step:basics"),
        req("country", "profile", "step:market"),
        req("currency", "profile", "step:market"),
        req("legal", "profile", "step:company"),
        req("email", "profile", "step:company"),
        req("admin", "profile", "step:contacts"),
        req("terms", "commercial", "step:commercial"),
        req("suppliers", "commercial", "tab:suppliers"),
        req("rate_card", "commercial", _shop_tab(p, "rates", "mvnoCard")),
        *_rates_current(db, tenant),
        OnboardItem("access", "access", access_seen, False, "tab:access"),
    ]
    if "partner_api" in on:
        items.append(
            OnboardItem(
                "live_api", "access", tenant.live_api_approved_at is not None, False, "tab:overview"
            )
        )
    items.append(OnboardItem("activated", "live", live, True, "step:review"))
    users = db.scalar(select(func.count()).where(User.tenant_id == tenant.id)) or 0
    signed_in = (
        db.scalar(
            select(User.id)
            .where(User.tenant_id == tenant.id, User.last_login_at.is_not(None))
            .limit(1)
        )
        is not None
    )
    items.append(OnboardItem("users", "live", users > 0, False, "tab:users"))
    items.append(OnboardItem("signed_in", "live", signed_in, False, "tab:users"))
    # A partner isn't onboarded until it has a catalogue on sale (rajivt 2026-12-17). It doesn't
    # hold up activation: the catalogue can be made before or after.
    items.append(
        OnboardItem(
            "catalogue",
            "live",
            has_catalogue(db, tenant.id),
            True,
            _shop_tab(p, "catalogues", "mvnoPlans"),
        )
    )
    if "storefront" in on and (p is None or "retail" in btypes.types_of(p)):
        sf = db.get(Storefront, tenant.id)
        shop_open = bool(sf and sf.enabled and (sf.version_id or sf.framework == "nextjs"))
        items.append(OnboardItem("shop", "live", shop_open, False, "tab:storefront"))
        # What its shop asks customers: its own settings (the default is the account above's).
        own = db.get(CustomerDataSettings, tenant.id) is not None
        items.append(OnboardItem("customer_data", "live", own, False, "tab:storefront"))
        # A shop takes money through a payment gateway the account has switched on.
        paying = db.scalar(
            select(TenantPaymentGateway.id)
            .where(
                TenantPaymentGateway.tenant_id == tenant.id,
                TenantPaymentGateway.status == "active",
            )
            .limit(1)
        )
        items.append(OnboardItem("payments", "live", paying is not None, False, "tab:payments"))
    if "inventory" in on and assigned_supplier_ids(db, tenant.id):
        sims = db.scalar(select(SimCard.id).where(SimCard.partner_id == tenant.id).limit(1))
        items.append(OnboardItem("stock", "live", sims is not None, False, "tab:stock"))
    return items


def _shop_tab(p: TenantProfile | None, travel: str, mobile: str) -> str:
    """Where a step is done: the MVNO page for a partner that sells mobile plans only."""
    types = btypes.types_of(p)
    return f"tab:{mobile if 'mvno' in types and 'travel' not in types else travel}"


def has_catalogue(db: Session, tenant_id: uuid.UUID) -> bool:
    """Something on sale: a travel catalogue, or the MVNO plans."""
    if db.scalar(
        select(PartnerCatalogue.id)
        .where(PartnerCatalogue.tenant_id == tenant_id, PartnerCatalogue.status == "active")
        .limit(1)
    ):
        return True
    plans = db.get(MvnoCatalogue, tenant_id)
    return plans is not None and plans.status == "live"


# --- onboarding stages -----------------------------------------------------------------------
# The partner's way to a working business, in order. "required" steps make a partner onboarded;
# "shop" ones must be done before its storefront can open; "optional" ones are extras. The
# storefront itself is optional and stays locked until every required and shop step is done.

PROFILE_KEYS = ("basics", "country", "currency", "legal", "email", "admin", "terms")


@dataclass
class StageItem:
    key: str
    ok: bool
    need: str  # required | shop | optional
    target: str  # "step:<wizard step>" or "tab:<page tab>"
    locked: bool = False


def stages(db: Session, tenant: Tenant, p: TenantProfile | None) -> list[StageItem]:
    """The onboarding path of a partner (not the platform, not resellers: they sell for others)."""
    from app.models.tokens import TokenSettings
    from app.services import payments as pay

    if tenant.type is not TenantType.PARTNER:
        return []
    missing = next(
        (c for c in checklist(db, tenant, p) if c.key in PROFILE_KEYS and not c.ok), None
    )
    tokens = db.get(TokenSettings, tenant.id)
    sf = db.get(Storefront, tenant.id)
    items = [
        StageItem(
            "details", missing is None, "required", f"step:{missing.step if missing else 'basics'}"
        ),
        StageItem("supplier", has_active_supplier(db, tenant.id), "required", "tab:suppliers"),
        StageItem(
            "rate_card", has_rate_card(db, tenant.id), "required", _shop_tab(p, "rates", "mvnoCard")
        ),
        StageItem(
            "activated", tenant.status is not TenantStatus.ONBOARDING, "required", "step:review"
        ),
        StageItem(
            "catalogue",
            has_catalogue(db, tenant.id),
            "required",
            _shop_tab(p, "catalogues", "mvnoPlans"),
        ),
        StageItem(
            "payments", pay.active_gateway(db, tenant.id) is not None, "shop", "tab:payments"
        ),
        StageItem("tokens", bool(tokens and tokens.enabled), "optional", "tab:tokens"),
    ]
    ready = all(i.ok for i in items if i.need != "optional")
    shop_open = bool(sf and sf.enabled)
    items.append(
        StageItem(
            "storefront", shop_open, "optional", "tab:storefront", not ready and not shop_open
        )
    )
    return items


# Set from Settings.shop_onboarding_enforced when the app starts (main.create_app).
SHOP_NEEDS_ENFORCED = True


def shop_needs(db: Session, tenant: Tenant) -> dict[str, bool]:
    """What the account's shop needs from onboarding before it may open, done or not: a partner
    needs an active supplier, a rate card from the account above and a payment gateway; the
    platform's own shop only the payment gateway."""
    from app.services import payments as pay

    out: dict[str, bool] = {}
    if not SHOP_NEEDS_ENFORCED:
        return out
    if tenant.type is TenantType.PARTNER:
        out["supplier"] = has_active_supplier(db, tenant.id)
        out["rate_card"] = has_rate_card(db, tenant.id)
    out["payments"] = pay.active_gateway(db, tenant.id) is not None
    return out


def _reseller_onboarding(db: Session, tenant: Tenant, live: bool, req: Any) -> list[OnboardItem]:
    users = db.scalar(select(func.count()).where(User.tenant_id == tenant.id)) or 0
    signed_in = db.scalar(
        select(User.id).where(User.tenant_id == tenant.id, User.last_login_at.is_not(None)).limit(1)
    )
    sims = db.scalar(select(SimCard.id).where(SimCard.partner_id == tenant.id).limit(1))
    return [
        req("basics", "profile", "step:basics"),
        req("admin", "profile", "step:contacts"),
        OnboardItem("activated", "live", live, True, "step:review"),
        OnboardItem("users", "live", users > 0, False, "tab:users"),
        OnboardItem("signed_in", "live", signed_in is not None, False, "tab:users"),
        OnboardItem("stock", "live", sims is not None, False, "tab:stock"),
    ]


# --- SIM stock -------------------------------------------------------------------------------


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def log_sims(db: Session, ids: list[str], action: str, status: str, note: str, actor: str) -> None:
    at = _now()
    for i in range(0, len(ids), CHUNK):
        db.execute(
            insert(SimEvent),
            [
                {
                    "id": new_id(),
                    "sim_id": sid,
                    "at": at,
                    "action": action,
                    "from_status": status,
                    "to_status": status,
                    "changes": {},
                    "note": note,
                    "actor": actor,
                }
                for sid in ids[i : i + CHUNK]
            ],
        )


def pool_query(supplier_id: str, form_factor: str, service_type: str | None):  # type: ignore[no-untyped-def]
    stmt = select(SimCard.id).where(
        SimCard.supplier_id == supplier_id,
        SimCard.form_factor == form_factor,
        SimCard.status == "available",
        SimCard.partner_id.is_(None),
        SimCard.tenant_id.is_(None),
    )
    if service_type:
        stmt = stmt.where(SimCard.service_type == service_type)
    return stmt


def allocate(
    db: Session,
    partner: Tenant,
    *,
    supplier_id: str,
    form_factor: str,
    service_type: str | None,
    quantity: int | None,
    iccids: list[str] | None,
    apply: bool,
    actor: str,
) -> tuple[int, int, list[str]]:
    """Give a partner SIMs from a supplier's free stock. Returns (matched, available, problems)."""
    if partner.status is TenantStatus.SUSPENDED:
        raise PartnerRuleError("The partner is suspended.")
    if supplier_id not in assigned_supplier_ids(db, partner.id):
        raise PartnerRuleError("Assign this supplier to the partner first.")
    pool = pool_query(supplier_id, form_factor, service_type)
    available = db.scalar(select(func.count()).select_from(pool.subquery())) or 0
    problems: list[str] = []
    if iccids:
        wanted = list(dict.fromkeys(iccids))
        found = {s.iccid: s for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(wanted)))}
        ids = []
        for ic in wanted:
            s = found.get(ic)
            if s is None:
                problems.append(f"{ic}: not in stock.")
            elif s.supplier_id != supplier_id:
                problems.append(f"{ic}: from another supplier.")
            elif s.partner_id == partner.id:
                problems.append(f"{ic}: already with this partner.")
            elif s.partner_id is not None or s.tenant_id is not None or s.status != "available":
                problems.append(f"{ic}: not free (already given out).")
            else:
                ids.append(s.id)
    else:
        if not quantity or quantity < 1:
            raise PartnerRuleError("Say how many SIMs to allocate.")
        ids = list(
            db.scalars(
                pool.order_by(
                    SimCard.expires_on.is_(None),
                    SimCard.expires_on,
                    SimCard.received_on,
                    SimCard.iccid,
                ).limit(quantity)
            )
        )
        if len(ids) < quantity:
            problems.append(f"Only {len(ids)} free SIMs match.")
    if apply and ids:
        at = _now()
        for i in range(0, len(ids), CHUNK):
            db.execute(
                update(SimCard)
                .where(SimCard.id.in_(ids[i : i + CHUNK]))
                .values(partner_id=partner.id, allocated_at=at)
            )
        log_sims(db, ids, "allocated", "available", f"Allocated to {partner.name}", actor)
        db.flush()
    return len(ids), available, problems


def release(
    db: Session,
    partner: Tenant,
    *,
    supplier_id: str | None,
    form_factor: str | None,
    quantity: int | None,
    iccids: list[str] | None,
    apply: bool,
    actor: str,
) -> tuple[int, int, list[str]]:
    """Take back SIMs a partner still has in stock. Returns (matched, held, problems)."""
    held_q = select(SimCard.id).where(
        SimCard.partner_id == partner.id, SimCard.status == "available", SimCard.tenant_id.is_(None)
    )
    if supplier_id:
        held_q = held_q.where(SimCard.supplier_id == supplier_id)
    if form_factor:
        held_q = held_q.where(SimCard.form_factor == form_factor)
    held = db.scalar(select(func.count()).select_from(held_q.subquery())) or 0
    problems: list[str] = []
    if iccids:
        wanted = list(dict.fromkeys(iccids))
        found = {s.iccid: s for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(wanted)))}
        ids = []
        for ic in wanted:
            s = found.get(ic)
            if s is None or s.partner_id != partner.id:
                problems.append(f"{ic}: not with this partner.")
            elif s.status != "available" or s.tenant_id is not None:
                problems.append(f"{ic}: in use, can't be taken back.")
            else:
                ids.append(s.id)
    else:
        if not quantity or quantity < 1:
            raise PartnerRuleError("Say how many SIMs to take back.")
        # Newest allocations go back first.
        ids = list(
            db.scalars(
                held_q.order_by(SimCard.allocated_at.desc(), SimCard.iccid.desc()).limit(quantity)
            )
        )
        if len(ids) < quantity:
            problems.append(f"The partner only has {len(ids)} matching SIMs in stock.")
    if apply and ids:
        for i in range(0, len(ids), CHUNK):
            db.execute(
                update(SimCard)
                .where(SimCard.id.in_(ids[i : i + CHUNK]))
                .values(partner_id=None, allocated_at=None)
            )
        log_sims(db, ids, "released", "available", f"Taken back from {partner.name}", actor)
        db.flush()
    return len(ids), held, problems


def withdrawable_query(  # type: ignore[no-untyped-def]
    partner_id: uuid.UUID,
    supplier_id: str | None = None,
    form_factor: str | None = None,
    service_type: str | None = None,
):
    """An account's own SIMs still free in stock: allocated to it, available, not given out."""
    stmt = select(SimCard.id).where(
        SimCard.partner_id == partner_id,
        SimCard.status == "available",
        SimCard.tenant_id.is_(None),
    )
    if supplier_id:
        stmt = stmt.where(SimCard.supplier_id == supplier_id)
    if form_factor:
        stmt = stmt.where(SimCard.form_factor == form_factor)
    if service_type:
        stmt = stmt.where(SimCard.service_type == service_type)
    return stmt


def withdraw(
    db: Session,
    taker: Tenant,
    partner: Tenant,
    *,
    supplier_id: str | None,
    form_factor: str | None,
    service_type: str | None,
    quantity: int | None,
    iccids: list[str] | None,
    apply: bool,
    actor: str,
) -> tuple[list[str], int, list[str]]:
    """Take SIMs still free in an account's stock back to an account above it that asks
    (`taker`; the platform puts them back in unallocated stock). No quantity and no ICCIDs:
    everything available that matches (a full withdrawal). Newest allocations go first.
    Returns (SIM ids, how many matching SIMs were available, problems)."""
    held_q = withdrawable_query(partner.id, supplier_id, form_factor, service_type)
    held = db.scalar(select(func.count()).select_from(held_q.subquery())) or 0
    problems: list[str] = []
    if iccids:
        wanted = list(dict.fromkeys(iccids))
        found = {s.iccid: s for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(wanted)))}
        ids: list[str] = []
        for ic in wanted:
            s = found.get(ic)
            if s is None or s.partner_id != partner.id:
                problems.append(f"{ic}: not with this partner.")
            elif s.status != "available" or s.tenant_id is not None:
                problems.append(f"{ic}: in use, can't be taken back.")
            elif supplier_id and s.supplier_id != supplier_id:
                problems.append(f"{ic}: from another supplier.")
            else:
                ids.append(s.id)
    elif quantity is None:
        ids = list(db.scalars(held_q))
    else:
        if quantity < 1:
            raise PartnerRuleError("Say how many SIMs to withdraw.")
        ids = list(
            db.scalars(
                held_q.order_by(SimCard.allocated_at.desc(), SimCard.iccid.desc()).limit(quantity)
            )
        )
        if len(ids) < quantity:
            problems.append(f"The partner only has {len(ids)} matching SIMs available.")
    if apply and ids:
        platform = taker.type is TenantType.PLATFORM
        at = _now()
        for i in range(0, len(ids), CHUNK):
            db.execute(
                update(SimCard)
                .where(SimCard.id.in_(ids[i : i + CHUNK]))
                .values(
                    partner_id=None if platform else taker.id,
                    allocated_at=None if platform else at,
                    # A plan bound for a reseller doesn't follow the SIM back (nor its voucher).
                    plan_bundle_id=None,
                    plan_area="",
                    plan_bound_at=None,
                    printed_at=None,
                )
            )
        note = f"Withdrawn from {partner.name} by {taker.name}"
        log_sims(db, ids, "withdrawn", "available", note, actor)
        db.flush()
    return ids, held, problems
