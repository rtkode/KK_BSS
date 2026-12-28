"""Customer shops: finding a shop from the address in the browser, what it shows, preview links.

A shop is found, in this order, from:
1. the host being a shop's own domain (shop.acme.com),
2. the host being <short name>.<STORE_DOMAIN> (acme.shops.example.com),
3. the path /s/<short name> on the platform's own address.

A shop shows only what its account has on sale: catalogues with status "active", their active
bundles with a price, in the account's rate-card currency. Costs and rate cards never leave the
server. A closed shop (or one whose account, or an account above it, is suspended) answers only
with a valid preview link, so admins can check it before opening it.
"""

from __future__ import annotations

import base64
import json
import uuid
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import _derive_key
from app.models import (
    Branding,
    CatalogueBundle,
    ChatBot,
    GeoCountry,
    PartnerCatalogue,
    Storefront,
    Supplier,
    Tenant,
    TenantType,
    TokenSettings,
)
from app.services import business_types as btypes
from app.services import catalogues as cat
from app.services import customers, mvno, wallets
from app.services import storefront_builder as builder
from app.services import storefront_templates as tpl
from app.services import suppliers as supplier_svc
from app.services import tokens as token_svc
from app.services.login_portal import RESERVED_LABELS, clean_host
from app.services.tenancy import is_active_chain
from app.services.tenants import module_enabled

PREVIEW_TTL = 4 * 3600
CENT = Decimal("0.01")


@dataclass(frozen=True)
class Shop:
    storefront: Storefront
    tenant: Tenant


# ---------------------------------------------------------------- finding a shop


def by_slug(db: Session, slug: str | None) -> Shop | None:
    slug = (slug or "").strip().lower()
    if not slug:
        return None
    tenant = db.scalar(select(Tenant).where(Tenant.slug == slug))
    if tenant is None or tenant.type is TenantType.PLATFORM:
        return None
    sf = db.get(Storefront, tenant.id)
    return Shop(sf, tenant) if sf is not None else None


def by_host(db: Session, settings: Settings, host: str | None) -> Shop | None:
    host = clean_host(host)
    if not host:
        return None
    sf = db.scalar(select(Storefront).where(Storefront.domain == host))
    if sf is not None:
        tenant = db.get(Tenant, sf.tenant_id)
        return Shop(sf, tenant) if tenant is not None else None
    base = clean_host(settings.store_domain)
    if base and host.endswith(f".{base}"):
        label = host[: -len(base) - 1]
        if "." not in label and label not in RESERVED_LABELS:
            return by_slug(db, label)
    return None


def own_domains(db: Session) -> list[str]:
    """The own domains of the shops that have something to show, for their certificates. Closed
    ones too: their "closed" page is on the same address."""
    rows = db.scalars(select(Storefront).where(Storefront.domain.is_not(None)))
    return sorted(sf.domain for sf in rows if sf.domain and has_front(sf))


def has_front(sf: Storefront | None) -> bool:
    """The shop has something to show: a template, or the Next.js front end (which needs none)."""
    return bool(sf and (sf.version_id or sf.framework == "nextjs"))


def is_open(db: Session, shop: Shop) -> bool:
    """Open to customers: switched on, has a template, the account and those above it are active,
    and the Storefronts module is still on for the account (taking it away closes the shop), and
    Retail is one of the account's business types."""
    sf = shop.storefront
    return bool(
        sf.enabled
        and has_front(sf)
        and is_active_chain(db, shop.tenant.id)
        and module_enabled(db, shop.tenant.id, "storefront")
        and btypes.storefront_allowed(db, shop.tenant.id)
    )


# ---------------------------------------------------------------- addresses


def path_url(settings: Settings, tenant: Tenant, fallback: str) -> str:
    base = (settings.public_base_url or fallback).rstrip("/")
    return f"{base}/s/{tenant.slug}/"


def subdomain_url(settings: Settings, tenant: Tenant, fallback: str) -> str | None:
    domain = clean_host(settings.store_domain)
    if not domain:
        return None
    parts = urlsplit(settings.public_base_url or fallback)
    scheme = parts.scheme or "https"
    port = f":{parts.port}" if parts.port and domain == "localhost" else ""
    return f"{scheme}://{tenant.slug}.{domain}{port}/"


def addresses(settings: Settings, shop: Shop, fallback: str) -> list[str]:
    """Every address that opens the shop, the main one first."""
    out = []
    if shop.storefront.domain:
        out.append(f"https://{shop.storefront.domain}/")
    sub = subdomain_url(settings, shop.tenant, fallback)
    if sub:
        out.append(sub)
    out.append(path_url(settings, shop.tenant, fallback))
    return out


# ---------------------------------------------------------------- preview links


def _fernet(settings: Settings) -> Fernet:
    return Fernet(_derive_key(settings.app_secret_key.get_secret_value(), "storefront-preview"))


def preview_token(settings: Settings, tenant_id: uuid.UUID) -> str:
    raw = _fernet(settings).encrypt(tenant_id.bytes)
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def check_preview(settings: Settings, token: str | None, tenant_id: uuid.UUID) -> bool:
    if not token or len(token) > 400:
        return False
    try:
        raw = base64.urlsafe_b64decode(token + "=" * (-len(token) % 4))
        return _fernet(settings).decrypt(raw, ttl=PREVIEW_TTL) == tenant_id.bytes
    except (InvalidToken, ValueError):
        return False


def visible(db: Session, settings: Settings, shop: Shop | None, preview: str | None) -> bool:
    if shop is None:
        return False
    if is_open(db, shop):
        return True
    return has_front(shop.storefront) and check_preview(settings, preview, shop.tenant.id)


# ---------------------------------------------------------------- what the shop shows


def money(v: Decimal | None) -> float | None:
    return None if v is None else float(Decimal(v).quantize(CENT, rounding=ROUND_HALF_UP))


def data_label(b: CatalogueBundle) -> str:
    return cat.size_text(b.data_amount, b.data_unit, b.data_unlimited)


@dataclass
class Offer:
    """A plan in the shop: a bundle, sold for one country or region of its catalogue (or for
    the whole catalogue when it is sold as one)."""

    catalogue: PartnerCatalogue
    bundle: CatalogueBundle
    area: str = cat.LEGACY
    area_name: str | None = None
    countries: list[str] = field(default_factory=list)
    price: Decimal | None = None

    @property
    def id(self) -> str:
        return f"{self.bundle.id}.{self.area}" if self.area else self.bundle.id


@dataclass
class Shelf:
    """What a shop has on sale, loaded once per request."""

    currency: str | None
    catalogues: list[PartnerCatalogue]
    countries: dict[str, GeoCountry]
    # Per supplier, the plan types it offers: a bundle its supplier no longer offers (say full
    # service, after the supplier went data only) is not sold.
    plans: dict[str, list[str]] = field(default_factory=dict)
    # The shop's token, when tokens work in it (prices are also given in tokens).
    tokens: TokenSettings | None = None
    # Per country, the supplier shown when two or more suppliers sell it (see `shown`).
    defaults: dict[str, str] = field(default_factory=dict)
    # Plans a prepaid wallet behind the shop can't pay for now (see wallets.Cover): not shown,
    # and turned away at the checkout if somebody still has the page open.
    hidden: dict[str, Offer] = field(default_factory=dict)

    @classmethod
    def load(cls, db: Session, tenant_id: uuid.UUID, test_orders: bool = False, *,
             b2c: bool = False, cover: bool = True) -> Shelf:  # fmt: skip
        """`test_orders`: the WALLET_CHARGE_TEST_ORDERS setting (see wallets.cover_for).
        `b2c`: only the catalogues open for the B2C API. `cover` off: also the plans the
        prepaid wallets can't pay for now."""
        card = cat.active_rate_card(db, tenant_id)
        # With the Catalogue module switched off for the account, nothing is on sale.
        on = module_enabled(db, tenant_id, "catalogue")
        rows = cat.list_catalogues(db, tenant_id) if on else []
        live = [c for c in rows if c.status == "active" and (c.b2c_open or not b2c)]
        ids = {c.supplier_id for c in live if c.supplier_id}
        sups = list(db.scalars(select(Supplier).where(Supplier.id.in_(ids or {""}))))
        plans = {x.id: supplier_svc.plan_types(x) for x in sups}
        # Nothing sells on a supplier that stopped (suspended or deactivated), even if a
        # catalogue on it was somehow left on sale.
        stopped = {x.id for x in sups if x.status in ("suspended", "inactive")}
        live = [c for c in live if c.supplier_id not in stopped]
        rows = [c for c in live if _offers(c, plans)]
        isos = {i for c in rows for i in (c.countries or [])}
        found = db.scalars(select(GeoCountry).where(GeoCountry.iso2.in_(isos or {"--"})))
        countries = {g.iso2: g for g in found}
        currency = card.currency if card else None
        shelf = cls(currency, rows, countries, plans, token_svc.active(db, tenant_id, currency),
                    cat.country_defaults(db, tenant_id))  # fmt: skip
        if cover:
            shelf._hide_unpaid(wallets.cover_for(db, tenant_id, test_orders, own_front=b2c))
        return shelf

    def _hide_unpaid(self, cover: wallets.Cover | None) -> None:
        if cover is None:
            return
        self.hidden = {o.id: o for o in self.offers()
                       if cover.empty or not cover.plan(o.catalogue, o.bundle, o.countries)
                       }  # fmt: skip
        self.catalogues = [c for c in self.catalogues if self.catalogue_offers(c)]

    def sells(self, c: PartnerCatalogue, b: CatalogueBundle) -> bool:
        return _sellable(c, b, self.plans)

    def offers(self) -> list[Offer]:
        return [o for c in self.catalogues for o in self.catalogue_offers(c)]

    def catalogue_offers(self, c: PartnerCatalogue) -> list[Offer]:
        return [o for o in _offers(c, self.plans) if o.id not in self.hidden]

    def offer(self, plan_id: str) -> Offer | None:
        return next((o for o in self.offers() if o.id == plan_id), None)

    def shown(self, iso2: str, offers: list[Offer]) -> list[Offer]:
        """The plans for a country: when two or more suppliers sell it, only its default
        supplier's (all of them while no default is set)."""
        rows = [o for o in offers if iso2 in o.countries]
        keys = {cat.supplier_key(o.catalogue) for o in rows}
        pick = self.defaults.get(iso2)
        if len(keys) > 1 and pick in keys:
            rows = [o for o in rows if cat.supplier_key(o.catalogue) == pick]
        return rows

    def for_country(self, iso2: str) -> list[Offer]:
        """Country plans first, then regions, global and custom groups that hold the country."""
        rows = self.shown(iso2, self.offers())
        rows.sort(key=lambda o: (KIND_ORDER.get(o.catalogue.kind, 4), Decimal(o.price or 0)))
        return rows


KIND_ORDER = {"single": 0, "regional": 1, "global": 2, "custom": 3}


def _sellable(c: PartnerCatalogue, b: CatalogueBundle, plans: dict[str, list[str]]) -> bool:
    if c.supplier_id in plans and b.service not in plans[c.supplier_id]:
        return False
    return b.is_active


def _offers(c: PartnerCatalogue, plans: dict[str, list[str]]) -> list[Offer]:
    """Every plan of a catalogue: each bundle on sale, in each country or region it's priced."""
    out = []
    for b in c.bundles:
        if not _sellable(c, b, plans):
            continue
        for a in cat.areas_of(c):
            if cat.area_off(b, a.key):
                continue
            price = cat.area_price(b, a.key)
            if price is not None and price > 0:
                out.append(Offer(c, b, a.key, a.name, a.countries, price))
    return out


def token_price(ts: TokenSettings | None, price: Decimal | float | None) -> float | None:
    if ts is None:
        return None
    v = token_svc.to_tokens(ts, price)
    return float(v) if v is not None else None


def plan_out(o: Offer, currency: str | None, ts: TokenSettings | None = None) -> dict[str, Any]:
    c, b = o.catalogue, o.bundle
    return {
        "id": o.id, "name": b.name or data_label(b), "catalogue_id": c.id,
        "bundle_id": b.id, "area": o.area or None, "region": o.area_name,
        "catalogue_name": c.name, "kind": c.kind, "service": b.service,
        # Unlimited data: no amount or unit (the amount is only what it is priced on), so
        # shops comparing price per GB leave it out; "data" reads "Unlimited".
        "data_amount": 0.0 if b.data_unlimited else float(b.data_amount),
        "data_unit": "" if b.data_unlimited else b.data_unit, "data": data_label(b),
        "data_unlimited": b.data_unlimited,
        "validity_days": b.validity_days,
        "voice_minutes": b.voice_minutes if b.service == "full" else None,
        "sms_count": b.sms_count if b.service == "full" else None,
        "price": money(o.price), "currency": currency,
        "token_price": token_price(ts, o.price),
        "countries": len(o.countries), "popular": c.is_popular,
    }  # fmt: skip


def country_out(g: GeoCountry | None, iso2: str) -> dict[str, Any]:
    return {
        "code": iso2, "name": g.name if g else iso2, "continent": g.continent if g else None,
        "popular": bool(g.is_popular) if g else False,
    }  # fmt: skip


def destinations(shelf: Shelf) -> list[dict[str, Any]]:
    offers = shelf.offers()
    by: dict[str, list[Decimal]] = {}
    for iso in {i for o in offers for i in o.countries}:
        by[iso] = [Decimal(o.price or 0) for o in shelf.shown(iso, offers)]
    out = []
    for iso, prices in by.items():
        row = country_out(shelf.countries.get(iso), iso)
        row.update(
            plans=len(prices),
            from_price=money(min(prices)),
            currency=shelf.currency,
            from_tokens=token_price(shelf.tokens, min(prices)),
        )
        out.append(row)
    out.sort(key=lambda r: r["name"].lower())
    return out


def catalogues_out(shelf: Shelf) -> list[dict[str, Any]]:
    """The shop's catalogues. A single-country catalogue of many countries is one entry per
    country (named after it, with that country's plans), never one label for all of them."""
    out: list[dict[str, Any]] = []
    for c in shelf.catalogues:
        if c.kind != "single" or len(c.countries or []) <= 1:
            out.append(catalogue_out(c, shelf))
            continue
        offers = shelf.catalogue_offers(c)
        base = catalogue_out(c, shelf) | {"plans": []}
        for iso in c.countries or []:
            mine = [o for o in offers if o.area == iso]
            if not mine:
                continue
            g = shelf.countries.get(iso)
            row = dict(base)
            row.update(
                id=f"{c.id}.{iso}",
                name=g.name if g else iso,
                countries=[country_out(g, iso)],
                plans=[plan_out(o, shelf.currency, shelf.tokens) for o in mine],
            )
            out.append(row)
    return out


def catalogue_out(c: PartnerCatalogue, shelf: Shelf) -> dict[str, Any]:
    return {
        "id": c.id, "name": c.name, "description": c.description, "kind": c.kind,
        "image_url": c.image_url, "icon": c.icon, "popular": c.is_popular,
        "favourite": c.is_favorite,
        "countries": [country_out(shelf.countries.get(i), i) for i in c.countries or []],
        "plans": [plan_out(o, shelf.currency, shelf.tokens) for o in shelf.catalogue_offers(c)],
    }  # fmt: skip


def shop_logo(sf: Storefront, t: Tenant, b: Branding | None) -> str | None:
    """The shop's own logo, else the account's sign-in page logo, else its partner logo."""
    return sf.logo_file or (b.logo_file if b else None) or t.logo_file


def shop_favicon(sf: Storefront, b: Branding | None) -> str | None:
    return sf.favicon_file or (b.favicon_file if b else None)


def store_info(db: Session, settings: Settings, shop: Shop, api_base: str, *,
               draft: bool = False) -> dict[str, Any]:  # fmt: skip
    """The shop's name, look and texts, as the template gets them. `draft` (a preview link that
    asks for it) gives the builder's unpublished draft as the layout."""
    sf, t = shop.storefront, shop.tenant
    b = db.get(Branding, t.id)
    v = sf.version
    m = tpl.manifest_of(v) if v else None
    logo = shop_logo(sf, t, b)
    favicon = shop_favicon(sf, b)
    card = cat.active_rate_card(db, t.id)
    return {
        "slug": t.slug,
        "name": sf.display_name or t.name,
        # The file name changes with each upload, so a new logo is never served from cache.
        "logo_url": f"{api_base}/logo?v={logo[:8]}" if logo else None,
        "favicon_url": f"{api_base}/favicon?v={favicon[:8]}" if favicon else None,
        "primary_color": b.primary_color if b else None,
        "accent_color": b.accent_color if b else None,
        "support_email": b.support_email if b else None,
        "currency": card.currency if card else None,
        "language": (b.default_language if b else None) or "en",
        "template": {"key": v.template.key, "version": v.version} if v else None,
        # "static" (the template) or "nextjs" (pages rendered by the Next.js storefront server).
        "framework": sf.framework or "static",
        "settings": tpl.effective_settings(m, sf.settings) if m else {},
        "open": is_open(db, shop),
        **checkout_info(db, shop, card.currency if card else None),
        # What checkout asks the customer, per kind of plan (data / full service).
        "customer_form": customers.form_out(customers.settings_for(db, t.id), db),
        # Customers can sign in to see their eSIMs and orders (the Customers module is on).
        "accounts": module_enabled(db, t.id, "support"),
        # The shop's own token (see services/tokens.py), or null when tokens are off. Paying
        # with tokens and topping up need a signed-in customer, so customer accounts too.
        "tokens": tokens_info(db, t.id, card.currency if card else None, api_base),
        # MVNO plans on sale (their own section, GET {api}/mvno), or null.
        "mvno": mvno.shop_info(db, t),
        # The builder's pages and blocks (templates with a builder), else null. Uploaded
        # pictures are "asset:<name>", served at {api}/media/<name>.
        "layout": builder.shop_layout(sf, draft) if v else None,
    }


def tokens_info(db: Session, tenant_id: uuid.UUID, currency: str | None,
                api_base: str | None = None) -> dict[str, Any] | None:  # fmt: skip
    ts = token_svc.active(db, tenant_id, currency)
    if ts is None:
        return None
    out = token_svc.shop_info(ts, api_base)
    out["wallets"] = module_enabled(db, tenant_id, "support")
    if not out["wallets"]:
        out["pay"] = False
    return out


def checkout_info(db: Session, shop: Shop, currency: str | None) -> dict[str, Any]:
    """Whether the shop takes payments: a gateway switched on that charges in its currency. A
    shop that isn't open yet (seen through a preview link) only pays in test mode."""
    from app.services import payments

    tg = payments.active_gateway(db, shop.tenant.id)
    ok = tg is not None and payments.can_charge(tg, currency)
    if ok and tg is not None and tg.mode == "live" and not is_open(db, shop):
        ok = False
    return {
        "checkout": ok,
        "payment": {"provider": tg.gateway.provider, "mode": tg.mode} if ok and tg else None,
    }


def config_script(info: dict[str, Any], api_base: str, preview: str | None) -> str:
    """The data the template's pages read at start-up, as an inert JSON script tag."""
    data = {"api": api_base, "preview": preview, "store": info}
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    text = text.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return f'<script id="kk-store" type="application/json">{text}</script>'


def inject(html: str, script: str) -> str:
    """Put the shop's data into the template's entry page (before </head>)."""
    low = html.lower()
    at = low.find("</head>")
    if at < 0:
        at = low.find("<body")
        at = 0 if at < 0 else at
    return html[:at] + script + html[at:]


# ---------------------------------------------------------------- the chatbot on the shop

CHAT_MODULE = "service"  # services/service_bot.MODULE (it imports this module)


def chat_bots(db: Session, tenant_id: uuid.UUID) -> list[ChatBot]:
    """The account's chatbots, live ones first."""
    rows = db.scalars(select(ChatBot).where(ChatBot.tenant_id == tenant_id)
                      .order_by(ChatBot.created_at, ChatBot.id))  # fmt: skip
    return sorted(rows, key=lambda b: b.status != "live")


def chat_bot(db: Session, sf: Storefront | None) -> ChatBot | None:
    """The chatbot the shop's pages show: only when the shop's chat is on, the account has
    customer service, and the bot (the one picked, else the account's first live one) is live.
    The bot is the account's own, so it answers from that account's customers, eSIMs, tickets
    and knowledge base."""
    if sf is None or not sf.chat_enabled or not module_enabled(db, sf.tenant_id, CHAT_MODULE):
        return None
    if sf.chat_bot_id:
        bot = db.get(ChatBot, sf.chat_bot_id)
        ok = bot is not None and bot.tenant_id == sf.tenant_id and bot.status == "live"
        return bot if ok else None
    return next((b for b in chat_bots(db, sf.tenant_id) if b.status == "live"), None)


def chat_script(slug: str, bot: ChatBot) -> str:
    """The widget's embed code for a shop page. The shop's signed-in customer (the template kit
    keeps the session in localStorage under kk-account:<slug>) is passed to the chat, so the bot
    knows them without asking for a code; signing in later tells the open chat too. The widget
    does this itself (data-account): shop pages allow no inline scripts."""
    return (
        '<script id="kk-chat" src="/store-api/v1/chat/widget.js" '
        f'data-bot="{bot.public_key}" data-account="kk-account:{slug}" async></script>'
    )
