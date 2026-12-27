"""The MVNO market's price chain: supplier packages, partner rate cards, a shop's own plans.

  package cost (supplier) --+margin--> partner's price (its rate card, built by the account above)
     --+margin--> sub-partner's price ... --+margin--> the plan's price in the shop

Every step keeps the cost it was priced on. When something above moves, the step is flagged
(`drift`) until someone updates it with the same margin; a price never changes by itself. Roaming
has its own costs and one margin per step, worked out when it is read (`roaming_prices`).

This is a market of its own: it needs the MVNO module and the MVNO business type (`on`), uses only
suppliers of the MVNO ("local") type, and shares no tables with the travel catalogues.
"""

from __future__ import annotations

import re
import uuid
from collections import defaultdict
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    GeoCountry,
    MvnoCatalogue,
    MvnoPackage,
    MvnoPlan,
    MvnoRateCard,
    MvnoRateLine,
    MvnoRoamingRate,
    MvnoSettings,
    MvnoSubscription,
    PartnerCatalogue,
    Supplier,
    Tenant,
    TenantProfile,
    TenantType,
)
from app.models.mvno import MARGIN_TYPES, MVNO_TERMS, SUBSCRIPTION_OPEN
from app.services import business_types as btypes
from app.services import partners, wallets
from app.services.tenancy import ancestor_ids
from app.services.tenants import module_enabled, set_module

MODULE = "mvno"
CENT = Decimal("0.01")
UNIT = Decimal("0.0001")
ROAMING_KINDS = ("data_mb", "call_out", "call_in", "sms")
CURRENCY = re.compile(r"^[A-Z]{3}$")
MAX_MONEY = Decimal("1000000")


class MvnoError(ValueError):
    """Something the person can put right; the text says what."""


def money(v: Any, what: str = "Amount", *, unit: Decimal = CENT) -> Decimal:
    try:
        d = Decimal(str(v))
    except (InvalidOperation, ValueError):
        raise MvnoError(f"{what}: enter a number.") from None
    if not d.is_finite() or d < 0 or d > MAX_MONEY:
        raise MvnoError(f"{what}: enter an amount from 0 up.")
    return d.quantize(unit, ROUND_HALF_UP)


def clean_currency(v: str) -> str:
    c = (v or "").strip().upper()
    if not CURRENCY.match(c):
        raise MvnoError("Pick a currency.")
    return c


# ---------------------------------------------------------------- who is in the MVNO market


def is_mvno(db: Session, tenant: Tenant) -> bool:
    """MVNO is one of the account's business types (the platform always takes part)."""
    if tenant.type is TenantType.PLATFORM:
        return True
    if tenant.type is TenantType.RESELLER:
        return False
    return "mvno" in btypes.types_of(db.get(TenantProfile, tenant.id))


def on(db: Session, tenant: Tenant) -> bool:
    return is_mvno(db, tenant) and module_enabled(db, tenant.id, MODULE)


def open_below(db: Session, tenant_id: uuid.UUID) -> int:
    """Subscriptions still running in the account and those below it."""
    ids = partners.descendants(db, tenant_id)
    return db.scalar(select(func.count()).select_from(MvnoSubscription).where(
        MvnoSubscription.tenant_id.in_(ids), MvnoSubscription.status.in_(SUBSCRIPTION_OPEN)
    )) or 0  # fmt: skip


def sync_module(db: Session, tenant: Tenant, was: list[str], now: list[str]) -> None:
    """MVNO picked or dropped as a business type switches the module with it. It can't be dropped
    while customers still have a subscription."""
    if "mvno" in now and "mvno" not in was:
        if tenant.parent_id is not None and module_enabled(db, tenant.parent_id, MODULE):
            set_module(db, tenant, MODULE, True)
    elif "mvno" in was and "mvno" not in now:
        if n := open_below(db, tenant.id):
            raise MvnoError(
                f"MVNO can't be removed: {n} subscription{'s are' if n != 1 else ' is'} still"
                " running in this account or below it."
            )
        set_module(db, tenant, MODULE, False)


def suppliers_for(db: Session, tenant: Tenant) -> list[Supplier]:
    """MVNO suppliers the account can sell from: active, of the MVNO type, and given to it."""
    stmt = select(Supplier).where(Supplier.status == "active").order_by(Supplier.name)
    rows = [s for s in db.scalars(stmt) if "local" in (s.supply_types or [])]
    if tenant.type is TenantType.PLATFORM:
        return rows
    mine = partners.assigned_supplier_ids(db, tenant.id)
    return [s for s in rows if s.id in mine]


# ---------------------------------------------------------------- packages


def _allowance(raw: dict[str, Any], key: str, flag: str, what: str) -> tuple[int | None, bool]:
    if raw.get(flag):
        return None, True
    v = raw.get(key)
    if v is None:
        return None, False
    n = int(v)
    if not 0 <= n <= 100_000_000:
        raise MvnoError(f"{what}: check the amount.")
    return n or None, False


def clean_countries(db: Session, raw: list[str]) -> list[str]:
    codes = list(dict.fromkeys(str(c).strip().upper() for c in raw if str(c).strip()))
    known = set(db.scalars(select(GeoCountry.iso2).where(GeoCountry.iso2.in_(codes or ["--"]))))
    if bad := [c for c in codes if c not in known]:
        raise MvnoError(f"Unknown country: {', '.join(bad)}.")
    return codes


def set_operating_country(db: Session, s: Supplier, raw: str) -> list[MvnoPackage]:
    """Give an MVNO supplier the one country it operates in, and move the packages on sale there
    (returned; nothing is written to them when there are none). A package customers still
    subscribe to is never moved to another country."""
    if "local" not in (s.supply_types or []):
        raise MvnoError(f"{s.name} isn't an MVNO supplier (set on the first step).")
    codes = clean_countries(db, [raw])
    if len(codes) != 1:
        raise MvnoError("Pick the country the supplier operates in.")
    moved = [p for p in db.scalars(select(MvnoPackage).where(
        MvnoPackage.supplier_id == s.id, MvnoPackage.active.is_(True)
    ).order_by(MvnoPackage.name)) if list(p.countries or []) != codes]  # fmt: skip
    held = set(db.scalars(select(MvnoSubscription.package_id).where(
        MvnoSubscription.package_id.in_([p.id for p in moved] or ["-"]),
        MvnoSubscription.status.in_(SUBSCRIPTION_OPEN))))  # fmt: skip
    if names := [p.name for p in moved if p.id in held]:
        raise MvnoError(
            f"Customers are subscribed to {', '.join(names)}, for another country. Switch"
            " it off first: they keep it, and nobody new can buy it."
        )
    for p in moved:
        p.countries, p.region_name = codes, None
    s.mvno_country = codes[0]
    return moved


def clean_costs(raw: dict[str, Any]) -> dict[str, str]:
    """{term: cost}, only the terms with a cost."""
    out: dict[str, str] = {}
    for term in MVNO_TERMS:
        v = raw.get(str(term))
        if v in (None, ""):
            continue
        d = money(v, f"Cost for {term} month{'s' if term > 1 else ''}")
        if d <= 0:
            raise MvnoError("A cost must be more than 0. Leave a term empty to not offer it.")
        out[str(term)] = str(d)
    if not out:
        raise MvnoError("Enter the cost of at least one term.")
    return out


def save_package(db: Session, p: MvnoPackage, raw: dict[str, Any], actor: str) -> MvnoPackage:
    s = db.get(Supplier, p.supplier_id)
    if s is None or "local" not in (s.supply_types or []):
        raise MvnoError("Pick a supplier of the MVNO type (set on the supplier's page).")
    code = str(raw.get("code") or "").strip()
    name = str(raw.get("name") or "").strip()
    if not code or not name:
        raise MvnoError("A package needs a code and a name.")
    twin = db.scalar(select(MvnoPackage.id).where(
        MvnoPackage.supplier_id == p.supplier_id, MvnoPackage.code == code))  # fmt: skip
    if twin is not None and twin != p.id:
        raise MvnoError(f"{s.name} already has a package with the code {code}.")
    # Every package is for the one country the supplier operates in; the first package says
    # which, when the supplier's setup hasn't.
    home = [s.mvno_country] if s.mvno_country else []
    countries = clean_countries(db, raw.get("countries") or []) or home
    if not countries:
        raise MvnoError(f"Pick the country {s.name} operates in.")
    if home and countries != home:
        raise MvnoError(f"{s.name} operates in {home[0]}: its packages are for that country.")
    if len(countries) > 1:
        raise MvnoError("An MVNO package is for one country: the one its supplier operates in.")
    s.mvno_country = countries[0]
    p.code, p.name = code[:40], name[:120]
    p.countries, p.region_name = countries, None
    p.data_mb, p.data_unlimited = _allowance(raw, "data_mb", "data_unlimited", "Data")
    p.voice_minutes, p.voice_unlimited = _allowance(raw, "voice_minutes", "voice_unlimited",
                                                    "Minutes")  # fmt: skip
    p.sms_count, p.sms_unlimited = _allowance(raw, "sms_count", "sms_unlimited", "SMS")
    if not any((p.data_mb, p.data_unlimited, p.voice_minutes, p.voice_unlimited, p.sms_count,
                p.sms_unlimited)):  # fmt: skip
        raise MvnoError("A package needs data, minutes or SMS.")
    p.currency = clean_currency(raw.get("currency") or "")
    p.costs = clean_costs(raw.get("costs") or {})
    p.active = bool(raw.get("active", True))
    p.updated_by = actor
    return p


def plan_facts(p: MvnoPackage) -> dict[str, Any]:
    """What a plan gives each month, as shown to people and kept on a subscription."""
    return {
        "countries": list(p.countries or []), "region_name": p.region_name,
        "data_mb": p.data_mb, "data_unlimited": p.data_unlimited,
        "voice_minutes": p.voice_minutes, "voice_unlimited": p.voice_unlimited,
        "sms_count": p.sms_count, "sms_unlimited": p.sms_unlimited,
    }  # fmt: skip


def _data(mb: int) -> str:
    return f"{mb / 1024:.10g} GB" if mb >= 1024 and mb % 512 == 0 else f"{mb:g} MB"


def allowance_text(f: dict[str, Any]) -> str:
    """ "2 GB data, 100 minutes, 200 SMS"."""
    parts = []
    if f.get("data_unlimited"):
        parts.append("Unlimited data")
    elif f.get("data_mb"):
        parts.append(f"{_data(f['data_mb'])} data")
    if f.get("voice_unlimited"):
        parts.append("unlimited minutes")
    elif f.get("voice_minutes"):
        parts.append(f"{f['voice_minutes']:,} minutes")
    if f.get("sms_unlimited"):
        parts.append("unlimited SMS")
    elif f.get("sms_count"):
        parts.append(f"{f['sms_count']:,} SMS")
    return ", ".join(parts)


def term_text(term: int) -> str:
    return {1: "1 month", 12: "1 year"}.get(term, f"{term} months")


# ---------------------------------------------------------------- pricing a step


def price_with(cost: Decimal, kind: str, value: Any) -> tuple[Decimal, Decimal]:
    """(clean margin value, price) for a cost. Selling below cost is refused."""
    if kind not in MARGIN_TYPES:
        raise MvnoError("Pick how the margin is set.")
    v = money(value, "Price" if kind == "price" else "Margin")
    if kind == "percent":
        price = cost * (1 + v / 100)
    elif kind == "amount":
        price = cost + v
    else:
        price = v
    price = price.quantize(CENT, ROUND_HALF_UP)
    if price < cost:
        raise MvnoError(f"The price {price} is below the cost {cost}.")
    if price <= 0:
        raise MvnoError("The price must be more than 0.")
    return v, price


@dataclass
class Card:
    """A rate card with its lines by (package, term)."""

    row: MvnoRateCard
    lines: dict[tuple[str, int], MvnoRateLine]


class Book:
    """The prices of one account and those above it, read once."""

    def __init__(self, db: Session, tenant: Tenant) -> None:
        self.db, self.tenant = db, tenant
        # Seller first, up to the platform.
        ids = [tenant.id, *ancestor_ids(db, tenant.id)]
        rows = {t.id: t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}
        self.path: list[Tenant] = [rows[i] for i in ids if i in rows]
        self.cards: dict[uuid.UUID, Card] = {}
        for c in db.scalars(select(MvnoRateCard).where(MvnoRateCard.tenant_id.in_(ids))):
            self.cards[c.tenant_id] = Card(c, {})
        for ln in db.scalars(select(MvnoRateLine).where(MvnoRateLine.tenant_id.in_(ids))):
            if ln.tenant_id in self.cards:
                self.cards[ln.tenant_id].lines[(ln.package_id, ln.term)] = ln
        self.packages = {p.id: p for p in db.scalars(select(MvnoPackage))}
        self.usable = {t.id: {s.id for s in suppliers_for(db, t)} for t in self.path}

    def cost(self, package_id: str, term: int, at: int = 0) -> Decimal | None:
        """What the account `at` steps up the path (0: the seller) pays for one term, or None
        when it can't sell the package now: switched off, no supplier, or a gap in the chain."""
        p = self.packages.get(package_id)
        if p is None or not p.active:
            return None
        t = self.path[at]
        if p.supplier_id not in self.usable[t.id]:
            return None
        if t.type is TenantType.PLATFORM:
            c = (p.costs or {}).get(str(term))
            return Decimal(c) if c else None
        card = self.cards.get(t.id)
        if card is None or card.row.status != "active" or card.row.currency != p.currency:
            return None
        line = card.lines.get((package_id, term))
        if line is None or at + 1 >= len(self.path):
            return None
        return Decimal(line.price) if self.cost(package_id, term, at + 1) is not None else None

    def chain(self, package_id: str, term: int, price: Decimal) -> list[dict[str, Any]] | None:
        """Each account's cost and what it gets for one term, seller first."""
        out: list[dict[str, Any]] = []
        gets = price
        for i, t in enumerate(self.path):
            c = self.cost(package_id, term, i)
            if c is None:
                return None
            out.append({"tenant_id": str(t.id), "name": t.name, "cost": str(c), "gets": str(gets)})
            gets = c
        return out

    def roaming_factor(self, at: int = 0) -> Decimal | None:
        """What the account pays for roaming, as a multiple of the supplier's cost."""
        f = Decimal(1)
        for t in self.path[at:]:
            if t.type is TenantType.PLATFORM:
                return f
            card = self.cards.get(t.id)
            if card is None or card.row.status != "active":
                return None
            f *= 1 + Decimal(card.row.roaming_margin) / 100
        return f

    def roaming_chain(self, base: Decimal, price: Decimal) -> list[dict[str, Any]]:
        """Like chain(), for an amount of roaming that cost `base` at the supplier."""
        out: list[dict[str, Any]] = []
        gets = price
        for i, t in enumerate(self.path):
            c = (base * (self.roaming_factor(i) or Decimal(1))).quantize(CENT, ROUND_HALF_UP)
            out.append({"tenant_id": str(t.id), "name": t.name, "cost": str(c), "gets": str(gets)})
            gets = c
        return out


def add_chains(a: list[dict[str, Any]], b: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Two chains of the same accounts added up (a term and the roaming billed with it)."""
    more = {x["tenant_id"]: x for x in b}
    out = []
    for x in a:
        y = more.get(x["tenant_id"], {"cost": "0", "gets": "0"})
        out.append({**x, "cost": str(Decimal(x["cost"]) + Decimal(y["cost"])),
                    "gets": str(Decimal(x["gets"]) + Decimal(y["gets"]))})  # fmt: skip
    return out


# ---------------------------------------------------------------- rate cards


def parent_book(db: Session, tenant: Tenant) -> Book:
    parent = db.get(Tenant, tenant.parent_id) if tenant.parent_id else None
    if parent is None:
        raise MvnoError("The platform has no rate card: it buys from the suppliers.")
    return Book(db, parent)


def save_rate_card(db: Session, tenant: Tenant, *, currency: str, status: str,
                   roaming_margin: Any, lines: list[dict[str, Any]], actor: str,
                   ) -> MvnoRateCard:  # fmt: skip
    """Replace a partner's MVNO rate card. Costs come from the account above, now."""
    if not is_mvno(db, tenant):
        raise MvnoError("MVNO isn't one of this partner's business types. Add it on its page.")
    if status not in ("draft", "active"):
        raise MvnoError("Pick draft or active.")
    book = parent_book(db, tenant)
    currency = clean_currency(currency)
    margin = money(roaming_margin, "Roaming margin")
    mine = {s.id for s in suppliers_for(db, tenant)}
    fresh: dict[tuple[str, int], MvnoRateLine] = {}
    for ln in lines:
        p = book.packages.get(ln["package_id"])
        term = int(ln["term"])
        if p is None:
            raise MvnoError("A package on the card no longer exists. Open the page again.")
        if p.supplier_id not in mine:
            raise MvnoError(f"{p.name}: its supplier isn't assigned to {tenant.name}.")
        if p.currency != currency:
            raise MvnoError(f"{p.name} is priced in {p.currency}, the card in {currency}.")
        cost = book.cost(p.id, term)
        if cost is None:
            raise MvnoError(f"{p.name}, {term_text(term)}: there is no cost for it above.")
        try:
            value, price = price_with(cost, ln["margin_type"], ln["margin_value"])
        except MvnoError as e:
            raise MvnoError(f"{p.name}, {term_text(term)}: {e}") from None
        if (p.id, term) in fresh:
            raise MvnoError(f"{p.name}, {term_text(term)} is on the card twice.")
        fresh[(p.id, term)] = MvnoRateLine(
            tenant_id=tenant.id, package_id=p.id, term=term, cost=cost,
            margin_type=ln["margin_type"], margin_value=value, price=price,
        )  # fmt: skip
    if status == "active" and not fresh:
        raise MvnoError("Add at least one package before the card goes into use.")
    row = db.get(MvnoRateCard, tenant.id)
    if row is None:
        row = MvnoRateCard(tenant_id=tenant.id)
        db.add(row)
    row.currency, row.status, row.roaming_margin = currency, status, margin
    row.updated_by = actor
    old = {(x.package_id, x.term): x for x in db.scalars(
        select(MvnoRateLine).where(MvnoRateLine.tenant_id == tenant.id))}  # fmt: skip
    for key, x in old.items():
        if key not in fresh:
            db.delete(x)
    for key, x in fresh.items():
        if (cur := old.get(key)) is None:
            db.add(x)
        else:
            cur.cost, cur.price = x.cost, x.price
            cur.margin_type, cur.margin_value = x.margin_type, x.margin_value
    db.flush()
    return row


def reprice(cost: Decimal, kind: str, value: Any, price: Decimal) -> Decimal:
    """The price on a new cost with the margin kept. A fixed price stays, unless the cost has
    passed it: then it follows the cost."""
    if kind == "price":
        return max(price, cost)
    return price_with(cost, kind, value)[1]


def card_facts(db: Session, tenant: Tenant) -> dict[str, Any]:
    """A partner's MVNO rate card at a glance (status None: it has none yet)."""
    card = db.get(MvnoRateCard, tenant.id)
    lines = list(db.scalars(select(MvnoRateLine).where(MvnoRateLine.tenant_id == tenant.id)))
    cost = sum((Decimal(x.cost) for x in lines), Decimal(0))
    price = sum((Decimal(x.price) for x in lines), Decimal(0))
    return {
        "status": card.status if card else None, "currency": card.currency if card else None,
        "packages": len({x.package_id for x in lines}),
        "margin": round(float((price - cost) / price * 100), 1) if price else None,
        "drift": len(card_drift(db, tenant)) if card else 0,
    }  # fmt: skip


def card_drift(db: Session, tenant: Tenant) -> list[dict[str, Any]]:
    """Lines of a partner's card whose cost above has moved since they were priced (new None: the
    account above no longer has it)."""
    card = Book(db, tenant).cards.get(tenant.id)
    if card is None:
        return []
    book = parent_book(db, tenant)
    out = []
    for (pid, term), ln in card.lines.items():
        now = book.cost(pid, term)
        if now != Decimal(ln.cost):
            p = book.packages.get(pid)
            out.append({"package_id": pid, "name": p.name if p else "", "term": term,
                        "was": str(ln.cost), "now": str(now) if now is not None else None,
                        "price": str(ln.price)})  # fmt: skip
    return out


def refresh_card(db: Session, tenant: Tenant, actor: str) -> int:
    """Bring the card to today's costs, margins kept. Lines with no cost any more stay as they
    are: the shop can't sell them anyway, and they work again when the package returns."""
    row = db.get(MvnoRateCard, tenant.id)
    if row is None:
        raise MvnoError("This partner has no MVNO rate card yet.")
    book, n = parent_book(db, tenant), 0
    for ln in db.scalars(select(MvnoRateLine).where(MvnoRateLine.tenant_id == tenant.id)):
        now = book.cost(ln.package_id, ln.term)
        if now is None or now == Decimal(ln.cost):
            continue
        ln.price = reprice(now, ln.margin_type, ln.margin_value, Decimal(ln.price))
        ln.cost = now
        n += 1
    row.updated_by = actor
    db.flush()
    return n


# ---------------------------------------------------------------- the account's own plans


def clean_prices(book: Book, package_id: str, name: str,
                 raw: dict[str, dict[str, Any]]) -> dict[str, dict[str, str]]:  # fmt: skip
    out: dict[str, dict[str, str]] = {}
    for term in MVNO_TERMS:
        r = raw.get(str(term))
        if not r:
            continue
        cost = book.cost(package_id, term)
        if cost is None:
            raise MvnoError(f"{name}, {term_text(term)}: your rate card has no price for it.")
        try:
            value, price = price_with(cost, str(r.get("type")), r.get("value"))
        except MvnoError as e:
            raise MvnoError(f"{name}, {term_text(term)}: {e}") from None
        out[str(term)] = {"cost": str(cost), "type": str(r["type"]), "value": str(value),
                          "price": str(price)}  # fmt: skip
    if not out:
        raise MvnoError(f"{name}: set a price for at least one term.")
    return out


def save_catalogue(db: Session, tenant: Tenant, raw: dict[str, Any], actor: str) -> MvnoCatalogue:
    """Save the account's plans and how they are sold. `plans` is the whole list, in order."""
    if not is_mvno(db, tenant):
        raise MvnoError("MVNO isn't one of this account's business types.")
    if raw["status"] not in ("draft", "live", "off"):
        raise MvnoError("Pick draft, live or off.")
    book = Book(db, tenant)
    card = book.cards.get(tenant.id)
    if tenant.type is TenantType.PLATFORM:
        currency = clean_currency(raw.get("currency") or "")
    elif card is None or card.row.status != "active":
        raise MvnoError("There is no MVNO rate card in use yet. The account above sets it up.")
    else:
        currency = card.row.currency
    if not (raw.get("allow_esim") or raw.get("allow_psim")):
        raise MvnoError("Offer eSIM, physical SIM or both.")
    row = db.get(MvnoCatalogue, tenant.id)
    if row is None:
        row = MvnoCatalogue(tenant_id=tenant.id)
        db.add(row)
    row.status, row.currency = raw["status"], currency
    row.title = (raw.get("title") or "").strip()[:120] or None
    row.intro = (raw.get("intro") or "").strip()[:400] or None
    row.roaming_margin = money(raw.get("roaming_margin") or 0, "Roaming margin")
    row.show_roaming = bool(raw.get("show_roaming"))
    row.allow_esim, row.allow_psim = bool(raw.get("allow_esim")), bool(raw.get("allow_psim"))
    row.allow_port_in = bool(raw.get("allow_port_in"))
    row.updated_by = actor
    old = {p.id: p for p in db.scalars(select(MvnoPlan).where(MvnoPlan.tenant_id == tenant.id))}
    kept: set[str] = set()
    for i, r in enumerate(raw.get("plans") or []):
        name = str(r.get("name") or "").strip()[:120]
        if not name:
            raise MvnoError("Every plan needs a name.")
        pkg = book.packages.get(r["package_id"])
        if pkg is None:
            raise MvnoError(f"{name}: its package no longer exists.")
        if pkg.currency != currency:
            raise MvnoError(f"{name}: its package is priced in {pkg.currency}, not {currency}.")
        plan = old.get(r.get("id") or "")
        active = bool(r.get("active", True))
        # A plan that is off may keep prices its rate card no longer covers.
        same = plan is not None and plan.package_id == pkg.id and not active
        prices = plan.prices if same and plan else clean_prices(book, pkg.id, name, r["prices"])
        if plan is None:
            plan = MvnoPlan(tenant_id=tenant.id, package_id=pkg.id)
            db.add(plan)
        plan.package_id, plan.name, plan.prices = pkg.id, name, prices
        plan.tagline = (r.get("tagline") or "").strip()[:160] or None
        plan.popular, plan.active, plan.sequence = bool(r.get("popular")), active, i
        db.flush()
        kept.add(plan.id)
    for pid, plan in old.items():
        if pid not in kept:
            db.delete(plan)
    db.flush()
    if row.status == "live" and not offers(db, tenant):
        raise MvnoError("Switch on at least one plan before going live.")
    return row


def plan_drift(db: Session, tenant: Tenant, book: Book | None = None) -> list[dict[str, Any]]:
    book = book or Book(db, tenant)
    out = []
    for plan in db.scalars(select(MvnoPlan).where(MvnoPlan.tenant_id == tenant.id,
                                                  MvnoPlan.active.is_(True))):  # fmt: skip
        for term, r in (plan.prices or {}).items():
            now = book.cost(plan.package_id, int(term))
            if now != Decimal(r["cost"]):
                out.append({"plan_id": plan.id, "package_id": plan.package_id, "name": plan.name,
                            "term": int(term), "was": r["cost"],
                            "now": str(now) if now is not None else None,
                            "price": r["price"]})  # fmt: skip
    return out


def refresh_plans(db: Session, tenant: Tenant) -> int:
    book, n = Book(db, tenant), 0
    for plan in db.scalars(select(MvnoPlan).where(MvnoPlan.tenant_id == tenant.id)):
        prices, changed = {k: dict(v) for k, v in (plan.prices or {}).items()}, False
        for term, r in prices.items():
            now = book.cost(plan.package_id, int(term))
            if now is None or now == Decimal(r["cost"]):
                continue
            r["price"] = str(reprice(now, r["type"], r["value"], Decimal(r["price"])))
            r["cost"] = str(now)
            changed, n = True, n + 1
        if changed:
            plan.prices = prices
    db.flush()
    return n


# ---------------------------------------------------------------- what the shop can sell


@dataclass
class Offer:
    plan: MvnoPlan
    package: MvnoPackage
    prices: dict[int, Decimal]


def offers(db: Session, tenant: Tenant, book: Book | None = None) -> list[Offer]:
    """The plans on sale now: switched on, with a price and an unbroken chain up to a supplier."""
    cat = db.get(MvnoCatalogue, tenant.id)
    if cat is None or cat.status != "live" or not on(db, tenant):
        return []
    book = book or Book(db, tenant)
    out = []
    for plan in db.scalars(select(MvnoPlan).where(
        MvnoPlan.tenant_id == tenant.id, MvnoPlan.active.is_(True)).order_by(MvnoPlan.sequence)
    ):  # fmt: skip
        pkg = book.packages.get(plan.package_id)
        if pkg is None or pkg.currency != cat.currency:
            continue
        prices = {int(t): Decimal(r["price"]) for t, r in (plan.prices or {}).items()
                  if book.cost(plan.package_id, int(t)) is not None}  # fmt: skip
        if prices:
            out.append(Offer(plan, pkg, dict(sorted(prices.items()))))
    return out


def shop_offers(db: Session, tenant: Tenant, book: Book | None = None,
                test_orders: bool = False) -> list[Offer]:  # fmt: skip
    """The plans the shop shows: those on sale that the prepaid wallets behind it (if any) can
    still pay for, term by term (see wallets.Cover)."""
    book = book or Book(db, tenant)
    rows = offers(db, tenant, book)
    cover = wallets.cover_for(db, tenant.id, test_orders) if rows else None
    if cover is None:
        return rows
    if cover.empty:
        return []
    out = []
    for o in rows:
        prices = {t: p for t, p in o.prices.items() if cover.pays(_costs(book, o.package.id, t))}
        if prices:
            out.append(Offer(o.plan, o.package, prices))
    return out


def _costs(book: Book, package_id: str, term: int) -> dict[uuid.UUID, Decimal]:
    """What each account from the seller up pays for one term."""
    return {t.id: c for i, t in enumerate(book.path)
            if (c := book.cost(package_id, term, i)) is not None}  # fmt: skip


def shop_info(db: Session, tenant: Tenant) -> dict[str, Any] | None:
    """What a shop's front page needs to know: null when there are no MVNO plans to sell. `travel`
    is false for a shop that only sells MVNO, so it opens with these plans. A partner whose
    travel catalogues have been on sale keeps its travel home page whatever its business types
    say: MVNO plans are added to a shop, they never take its place. Plans hidden for want of wallet
    balance still count here, so subscribers keep their account page."""
    if not offers(db, tenant):
        return None
    cat = db.get(MvnoCatalogue, tenant.id)
    kinds = btypes.types_of(db.get(TenantProfile, tenant.id))
    travel = "travel" in kinds or db.scalar(
        select(PartnerCatalogue.id).where(
            PartnerCatalogue.tenant_id == tenant.id, PartnerCatalogue.status != "draft").limit(1)
    ) is not None  # fmt: skip
    return {"title": cat.title if cat else None, "travel": travel}


def roaming_prices(db: Session, tenant: Tenant, supplier_id: str, currency: str,
                   margin: Any = 0, book: Book | None = None,
                   ) -> dict[str, dict[str, Decimal | None]]:  # fmt: skip
    """{country: {kind: price}} with every margin above, and the account's own `margin`."""
    factor = (book or Book(db, tenant)).roaming_factor()
    if factor is None:
        return {}
    factor *= 1 + Decimal(margin) / 100
    out: dict[str, dict[str, Decimal | None]] = {}
    for r in db.scalars(select(MvnoRoamingRate).where(
        MvnoRoamingRate.supplier_id == supplier_id, MvnoRoamingRate.currency == currency)
    ):  # fmt: skip
        out[r.country_iso2] = {
            k: (Decimal(v) * factor).quantize(UNIT, ROUND_HALF_UP)
            if (v := getattr(r, k)) is not None else None
            for k in ROAMING_KINDS
        }  # fmt: skip
    return out


def save_roaming(db: Session, supplier_id: str, currency: str,
                 rows: list[dict[str, Any]]) -> int:  # fmt: skip
    """Replace a supplier's roaming rates with the list."""
    currency = clean_currency(currency)
    clean: dict[str, dict[str, Decimal | None]] = {}
    clean_countries(db, [r["country_iso2"] for r in rows])
    for r in rows:
        iso = str(r["country_iso2"]).strip().upper()
        if iso in clean:
            raise MvnoError(f"{iso} is in the list twice.")
        vals = {k: money(r[k], f"{iso}", unit=UNIT) if r.get(k) not in (None, "") else None
                for k in ROAMING_KINDS}  # fmt: skip
        if all(v is None for v in vals.values()):
            raise MvnoError(f"{iso} has no rate. Fill in at least one, or remove the row.")
        clean[iso] = vals
    old = {r.country_iso2: r for r in db.scalars(
        select(MvnoRoamingRate).where(MvnoRoamingRate.supplier_id == supplier_id))}  # fmt: skip
    for iso, row in old.items():
        if iso not in clean:
            db.delete(row)
    for iso, vals in clean.items():
        row = old.get(iso) or MvnoRoamingRate(supplier_id=supplier_id, country_iso2=iso)
        row.currency = currency
        for k, v in vals.items():
            setattr(row, k, v)
        if iso not in old:
            db.add(row)
    db.flush()
    return len(clean)


# ---------------------------------------------------------------- reminders and payment rules


@dataclass
class Rules:
    remind_days: list[int]
    alert_days: int
    retry_days: list[int]
    grace_days: int
    own: bool = False
    from_tenant_id: uuid.UUID | None = None


DEFAULTS = Rules([7, 3, 1], 3, [1, 3, 5], 7)


def rules_for(db: Session, tenant_id: uuid.UUID) -> Rules:
    for i, tid in enumerate([tenant_id, *ancestor_ids(db, tenant_id)]):
        r = db.get(MvnoSettings, tid)
        if r is not None:
            return Rules(list(r.remind_days), r.alert_days, list(r.retry_days), r.grace_days,
                         i == 0, tid)  # fmt: skip
    return DEFAULTS


def save_rules(db: Session, tenant_id: uuid.UUID, *, remind_days: list[int], alert_days: int,
               retry_days: list[int], grace_days: int, actor: str) -> Rules:  # fmt: skip
    remind = sorted({int(d) for d in remind_days}, reverse=True)
    retry = sorted({int(d) for d in retry_days})
    if not remind or not all(1 <= d <= 60 for d in remind) or len(remind) > 5:
        raise MvnoError("Reminders: 1 to 5 of them, 1 to 60 days before the plan ends.")
    if not 1 <= alert_days <= 14:
        raise MvnoError("The alert before a payment goes out 1 to 14 days before it.")
    if not 0 <= grace_days <= 30:
        raise MvnoError("Days of grace: 0 to 30.")
    if len(retry) > 6 or not all(1 <= d <= 30 for d in retry):
        raise MvnoError("Tries after a failed payment: up to 6, 1 to 30 days after it.")
    if any(d > grace_days for d in retry):
        raise MvnoError("A failed payment can't be tried again after the days of grace are over.")
    row = db.get(MvnoSettings, tenant_id)
    if row is None:
        row = MvnoSettings(tenant_id=tenant_id)
        db.add(row)
    row.remind_days, row.alert_days, row.retry_days = remind, alert_days, retry
    row.grace_days, row.updated_by = grace_days, actor
    db.flush()
    return rules_for(db, tenant_id)


# ---------------------------------------------------------------- figures


def subscriber_counts(db: Session, tenant_ids: list[uuid.UUID]) -> dict[uuid.UUID, dict[str, int]]:
    out: dict[uuid.UUID, dict[str, int]] = defaultdict(dict)
    for tid, st, n in db.execute(
        select(MvnoSubscription.tenant_id, MvnoSubscription.status, func.count())
        .where(MvnoSubscription.tenant_id.in_(tenant_ids or [uuid.uuid4()]))
        .group_by(MvnoSubscription.tenant_id, MvnoSubscription.status)
    ):  # fmt: skip
        out[tid][st] = n
    return out
