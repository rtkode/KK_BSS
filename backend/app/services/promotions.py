"""Promotions: which bundles a promotion covers, what it takes off, what that leaves over cost,
and whether a code can be used right now (see app/models/promotion.py for the fields).

Costs come from the account's active rate card exactly as for its catalogues
(app/services/catalogues.py): what the account pays, never the costs above it. A promotion is
"below cost" on a bundle when the discounted price is under that cost; for bonus data the price
stays and the cost grows with the extra data.

Days of the week and dates are checked in UTC.
"""

from __future__ import annotations

import re
import secrets
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueBundle,
    PartnerCatalogue,
    PartnerRateCard,
    PromoCode,
    PromoRedemption,
    Promotion,
)
from app.models.base import utcnow
from app.services import catalogues as cat
from app.services.tenants import module_enabled

CENT = Decimal("0.01")
CODE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{2,39}$")
PREFIX = re.compile(r"^[A-Z0-9][A-Z0-9_-]{0,11}$")
# No 0/O, 1/I/L: generated codes are read out and typed by hand.
ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
MAX_BATCH = 10000


class PromoError(ValueError):
    pass


def clean_code(raw: str | None) -> str:
    return re.sub(r"\s+", "", (raw or "")).upper()


def make_code(prefix: str | None) -> str:
    body = "".join(secrets.choice(ALPHABET) for _ in range(8))
    body = f"{body[:4]}-{body[4:]}"
    return f"{prefix}-{body}" if prefix else body


def short_code(prefix: str | None) -> str:
    """A code to suggest in the editor: the prefix and 4 characters, or 6 characters."""
    n = 4 if prefix else 6
    return (prefix or "") + "".join(secrets.choice(ALPHABET) for _ in range(n))


def code_taken(db: Session, tenant_id: uuid.UUID, code: str, promo_id: str | None = None) -> bool:
    q = select(PromoCode.id).where(PromoCode.tenant_id == tenant_id, PromoCode.code == code)
    if promo_id:
        q = q.where(PromoCode.promotion_id != promo_id)
    return db.scalar(q.limit(1)) is not None


def add_codes(db: Session, p: Promotion, count: int) -> list[PromoCode]:
    """A batch of new single-use codes for a "unique" promotion, none clashing with the
    account's other codes."""
    if not 1 <= count <= MAX_BATCH:
        raise PromoError(f"Make between 1 and {MAX_BATCH} codes at a time.")
    if len(p.codes) + count > 100000:
        raise PromoError("A promotion holds at most 100,000 codes.")
    taken = set(db.scalars(select(PromoCode.code).where(PromoCode.tenant_id == p.tenant_id)))
    out: list[PromoCode] = []
    while len(out) < count:
        c = make_code(p.code_prefix)
        if c in taken:
            continue
        taken.add(c)
        out.append(PromoCode(tenant_id=p.tenant_id, code=c, max_uses=1, used=0))
    p.codes.extend(out)
    return out


# ---------------------------------------------------------------- state


def state(p: Promotion, now: datetime | None = None) -> str:
    """draft, paused, archived, scheduled, expired, used_up or live."""
    now = now or utcnow()
    if p.status != "active":
        return p.status
    if p.ends_at is not None and p.ends_at <= now:
        return "expired"
    if p.usage_limit is not None and p.usage_count >= p.usage_limit:
        return "used_up"
    if (
        p.mode == "unique"
        and p.codes
        and all(c.max_uses is not None and c.used >= c.max_uses for c in p.codes)
    ):
        return "used_up"
    if p.starts_at > now:
        return "scheduled"
    return "live"


# ---------------------------------------------------------------- the offer


def q2(v: Decimal) -> Decimal:
    return v.quantize(CENT, rounding=ROUND_HALF_UP)


def discount(p: Promotion, price: Decimal) -> Decimal:
    """What the promotion takes off a bundle sold at `price` (0 for bonus data)."""
    value = Decimal(p.value)
    if p.offer == "percent":
        d = price * value / 100
        if p.max_discount is not None:
            d = min(d, Decimal(p.max_discount))
    elif p.offer == "amount":
        d = value
    elif p.offer == "price":
        d = price - value
    else:
        return Decimal(0)
    return q2(max(Decimal(0), min(d, price)))


@dataclass
class Item:
    """One bundle a promotion covers, with what it does to the price and margin."""

    catalogue: PartnerCatalogue
    bundle: CatalogueBundle
    price: Decimal
    discount: Decimal
    final: Decimal
    cost: Decimal | None  # today's cost, with the bonus data when there is some
    cost_base: Decimal | None = None  # today's cost without it
    extra_mb: Decimal = Decimal(0)

    @property
    def below_cost(self) -> bool:
        return self.cost is not None and self.final < self.cost

    @property
    def margin(self) -> Decimal | None:
        return cat.markup(self.cost, self.final)


@dataclass
class Shelf:
    """An account's catalogues and the averaged rates to cost their bundles, loaded once."""

    card: PartnerRateCard | cat.PlatformCard | None
    catalogues: list[PartnerCatalogue]
    avg: dict[str, dict[str, cat.Average] | None] = field(default_factory=dict)
    # Per catalogue, its supplier's rates (to cost one country or region of it).
    tables: dict[str, dict[str, cat.CountryRate] | None] = field(default_factory=dict)

    @classmethod
    def load(cls, db: Session, tenant_id: uuid.UUID) -> Shelf:
        card = cat.active_rate_card(db, tenant_id)
        table = cat.base_rates(card) if card else {}
        rows = cat.list_catalogues(db, tenant_id)
        avg: dict[str, dict[str, cat.Average] | None] = {}
        tables: dict[str, dict[str, cat.CountryRate] | None] = {}
        for c in rows:
            t = table.get(c.supplier_id or cat.NO_SUPPLIER)
            avg[c.id] = cat.averages(t, list(c.countries)) if t and c.countries else None
            tables[c.id] = t
        return cls(card, rows, avg, tables)

    @property
    def currency(self) -> str | None:
        return self.card.currency if self.card else None

    def bundles(self) -> dict[str, tuple[PartnerCatalogue, CatalogueBundle]]:
        return {b.id: (c, b) for c in self.catalogues for b in c.bundles}

    def cost(
        self, c: PartnerCatalogue, b: CatalogueBundle, bonus: Decimal = Decimal(0),
        area: str | None = None,
    ) -> Decimal | None:  # fmt: skip
        """Today's cost of the bundle, in one country or region of the catalogue (`area`) or,
        for a catalogue sold whole, over all its countries."""
        avg = self.avg.get(c.id)
        if area:
            t = self.tables.get(c.id)
            countries = cat.area_countries(c, area)
            avg = (cat.averages(t, countries)
                   if t and countries and all(i in t for i in countries) else None)  # fmt: skip
        if avg is None:
            return None
        amount = b.data_amount * (1 + bonus / 100)
        return cat.bundle_cost(avg, b.service, amount, b.data_unit, b.voice_minutes, b.sms_count)


def covers(p: Promotion, c: PartnerCatalogue, b: CatalogueBundle,
           price: Decimal | None = None) -> bool:  # fmt: skip
    """Whether the promotion applies to this bundle (on sale, in a catalogue on sale), sold at
    `price` (default: the bundle's own)."""
    price = b.price if price is None else price
    if c.status != "active" or not b.is_active or price is None:
        return False
    if (
        p.scope == "selected"
        and c.id not in (p.catalogue_ids or [])
        and b.id not in (p.bundle_ids or [])
    ):
        return False
    if p.service in ("data", "full") and b.service != p.service:
        return False
    return not (p.min_price is not None and price < p.min_price)


def item(p: Promotion, shelf: Shelf, c: PartnerCatalogue, b: CatalogueBundle,
         area: str | None = None) -> Item:  # fmt: skip
    """The promotion on a bundle, in one country or region of its catalogue (`area`)."""
    price = Decimal(cat.area_price(b, area) or 0)
    d = discount(p, price)
    # Extra data means nothing on unlimited data: those bundles get the plan as it is.
    bonus = Decimal(p.value) if p.offer == "bonus_data" and not b.data_unlimited else Decimal(0)
    extra = cat.megabytes(b.data_amount, b.data_unit) * bonus / 100 if bonus else Decimal(0)
    base = shelf.cost(c, b, area=area)
    cost = shelf.cost(c, b, bonus, area) if bonus else base
    return Item(c, b, price, d, price - d, cost, base, extra)


def items(p: Promotion, shelf: Shelf) -> list[Item]:
    return [item(p, shelf, c, b) for c in shelf.catalogues for b in c.bundles if covers(p, c, b)]


# ---------------------------------------------------------------- checking a code


@dataclass
class Quote:
    ok: bool
    reason: str | None  # why not, as a code: see REASONS
    promotion: Promotion | None = None
    code: PromoCode | None = None
    item: Item | None = None


REASONS = {
    "unknown_code": "There is no such code.",
    "not_running": "This promotion isn't running.",
    "scheduled": "This promotion hasn't started yet.",
    "expired": "This promotion has ended.",
    "used_up": "This promotion has been used up.",
    "code_used": "This code has already been used.",
    "wrong_day": "This promotion doesn't run today.",
    "not_this_bundle": "This promotion doesn't cover that bundle.",
    "unknown_bundle": "That bundle isn't on sale.",
    "customer_limit": "This customer has used this promotion as many times as allowed.",
    "new_customers": "This promotion is for a customer's first purchase only.",
    "no_promotion": "No promotion applies to this bundle.",
    "unknown_offer": "This offer isn't available any more.",
}


def in_shop_running(p: Promotion, now: datetime | None = None) -> bool:
    """Listed in the shop right now: an offer that is live today."""
    now = now or utcnow()
    return (
        p.in_shop
        and p.mode in ("code", "auto")
        and state(p, now) == "live"
        and (not p.weekdays or now.weekday() in p.weekdays)
    )


def shop_offers(db: Session, tenant_id: uuid.UUID, now: datetime | None = None) -> list[Promotion]:
    """The offers a shop shows its customers now, ending soonest first (then newest)."""
    now = now or utcnow()
    if not module_enabled(db, tenant_id, "catalogue", "catalogue.promos"):
        return []
    rows = db.scalars(
        select(Promotion).where(
            Promotion.tenant_id == tenant_id,
            Promotion.in_shop.is_(True),
            Promotion.status == "active",
        )
    )
    live = [p for p in rows if in_shop_running(p, now)]
    far = datetime.max.replace(tzinfo=now.tzinfo)
    live.sort(key=lambda p: (p.ends_at or far, -p.created_at.timestamp()))
    return live


def shop_offer_slots(db: Session, tenant_id: uuid.UUID, promo_id: str | None = None) -> int:
    """How many other promotions hold a place in the shop: switched on (live, or scheduled
    to start) and not ended. At most MAX_SHOP_OFFERS can."""
    now = utcnow()
    q = select(Promotion).where(
        Promotion.tenant_id == tenant_id, Promotion.in_shop.is_(True), Promotion.status == "active"
    )
    if promo_id:
        q = q.where(Promotion.id != promo_id)
    return sum(1 for p in db.scalars(q) if state(p, now) in ("live", "scheduled"))


def check_offer(
    db: Session, p: Promotion, shelf: Shelf, bundle_id: str, customer_ref: str | None = None,
    first_purchase: bool = False, now: datetime | None = None,
) -> Quote:  # fmt: skip
    """A shop offer on one plan, as the customer would get it."""
    code = p.codes[0] if p.mode == "code" and p.codes else None
    return _check(db, p, code, shelf, bundle_id, customer_ref, first_purchase, now or utcnow())


def _check(
    db: Session, p: Promotion, code: PromoCode | None, shelf: Shelf, bundle_id: str,
    customer_ref: str | None, first_purchase: bool, now: datetime,
) -> Quote:  # fmt: skip
    st = state(p, now)
    if st in ("draft", "paused", "archived"):
        return Quote(False, "not_running", p, code)
    if st != "live":
        return Quote(False, st, p, code)
    if code is not None and code.max_uses is not None and code.used >= code.max_uses:
        return Quote(False, "code_used", p, code)
    if p.weekdays and now.weekday() not in p.weekdays:
        return Quote(False, "wrong_day", p, code)
    # A shop plan id: the bundle, then "." and the country or region it's sold for.
    bundle_id, _, area = bundle_id.partition(".")
    found = shelf.bundles().get(bundle_id)
    if found is None or found[0].status != "active" or not found[1].is_active:
        return Quote(False, "unknown_bundle", p, code)
    c, b = found
    if area and cat.area_price(b, area) is None:
        return Quote(False, "unknown_bundle", p, code)
    if not covers(p, c, b, cat.area_price(b, area or None)):
        return Quote(False, "not_this_bundle", p, code)
    if p.new_customers and not first_purchase:
        return Quote(False, "new_customers", p, code)
    if p.per_customer and customer_ref:
        used = db.scalar(
            select(func.count())
            .select_from(PromoRedemption)
            .where(
                PromoRedemption.promotion_id == p.id, PromoRedemption.customer_ref == customer_ref
            )
        )
        if (used or 0) >= p.per_customer:
            return Quote(False, "customer_limit", p, code)
    return Quote(True, None, p, code, item(p, shelf, c, b, area or None))


def quote(
    db: Session, tenant_id: uuid.UUID, code: str | None, bundle_id: str,
    customer_ref: str | None = None, first_purchase: bool = False, now: datetime | None = None,
    offer_id: str | None = None,
) -> Quote:  # fmt: skip
    """Can this code be used on this bundle now, and what does it take off? With `offer_id`,
    one of the shop's offers picked by the customer. With neither, the best automatic
    promotion running for the bundle."""
    now = now or utcnow()
    code = clean_code(code)
    if not module_enabled(db, tenant_id, "catalogue", "catalogue.promos"):
        # Promotions switched off for the account: its codes and offers stop working.
        return Quote(False, "unknown_code" if code else "no_promotion")
    shelf = Shelf.load(db, tenant_id)
    if offer_id and not code:
        p = db.get(Promotion, offer_id)
        if p is None or p.tenant_id != tenant_id or not p.in_shop or p.mode not in ("code", "auto"):
            return Quote(False, "unknown_offer")
        return check_offer(db, p, shelf, bundle_id, customer_ref, first_purchase, now)
    if code:
        row = db.scalar(select(PromoCode).where(PromoCode.tenant_id == tenant_id,
                                                PromoCode.code == code))  # fmt: skip
        if row is None:
            return Quote(False, "unknown_code")
        return _check(db, row.promotion, row, shelf, bundle_id, customer_ref, first_purchase, now)
    autos = db.scalars(
        select(Promotion).where(
            Promotion.tenant_id == tenant_id, Promotion.mode == "auto", Promotion.status == "active"
        )
    )
    best: Quote | None = None
    for p in autos:
        q = _check(db, p, None, shelf, bundle_id, customer_ref, first_purchase, now)
        if q.ok and q.item and (best is None or q.item.discount > best.item.discount):  # type: ignore[union-attr]
            best = q
    return best or Quote(False, "no_promotion")


def redeem(
    db: Session, q: Quote, customer_ref: str | None = None, order_ref: str | None = None
) -> PromoRedemption:
    """Record a use (for the orders module, once an order is paid)."""
    if not q.ok or q.promotion is None or q.item is None:
        raise PromoError("Only a valid quote can be redeemed.")
    return record_use(
        db,
        q.promotion,
        q.code,
        customer_ref=customer_ref,
        order_ref=order_ref,
        bundle_id=q.item.bundle.id,
        price=q.item.price,
        discount=q.item.discount,
    )


def record_use(
    db: Session, p: Promotion, code: PromoCode | None, *, customer_ref: str | None,
    order_ref: str | None, bundle_id: str, price: Decimal, discount: Decimal,
) -> PromoRedemption:  # fmt: skip
    """Count one use of a promotion (and its code) for a paid order."""
    p.usage_count += 1
    if code is not None:
        code.used += 1
    r = PromoRedemption(promotion_id=p.id, code_id=code.id if code else None,
                        customer_ref=customer_ref, order_ref=order_ref, bundle_id=bundle_id,
                        price=price, discount=discount)  # fmt: skip
    db.add(r)
    db.flush()
    return r
