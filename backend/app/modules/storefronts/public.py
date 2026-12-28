"""The customer side of the shops: the Store API and the template's pages.

Store API (`/store-api/v1/stores/<short name>/...`), public:

- `GET  /stores/{slug}`                      the shop's name, look, currency and texts
- `GET  /stores/{slug}/destinations`         countries on sale, plans and lowest price each
- `GET  /stores/{slug}/destinations/{iso2}`  a country's plans (its own first, then regional
                                             and global ones that cover it), cheapest first
- `GET  /stores/{slug}/catalogues`           every catalogue on sale with its plans
- `GET  /stores/{slug}/plans/{plan_id}`      one plan and the countries it covers
- `GET  /stores/{slug}/offers?plan_id=`      the shop's offers running now (Black Friday, New
                                             Year...), with what each does to the plan
- `POST /stores/{slug}/quote`                a promo code, a picked offer (or the best automatic
                                             offer) on a plan
- `POST /stores/{slug}/esim-choice`           before paying: the eSIMs the customer already has
                                             from the plan's supplier (ask "add to it or a new
                                             eSIM?" when there are any)
- `POST /stores/{slug}/checkout`              an order and its payment page at the provider
                                             (Stripe Checkout); the browser goes there
  `pay_with: "tokens"` (signed in) pays from the customer's token wallet at once instead;
  `pay_with: "split"` (signed in) uses the wallet's free tokens and the card pays the rest
- `GET  /stores/{slug}/orders/{id}?key=`     an order's state when the customer is back, and
                                             once issued the eSIM (ICCID) with its plans
- `GET  /domain-check?domain=`               200 when the domain is a shop's (for automatic
                                             certificates, e.g. Caddy's on-demand TLS "ask")

A closed shop answers only with `?preview=<token>` from a preview link. Calls carry no cookies.
In a browser only the shop's own pages may call it, and the websites in STORE_ALLOWED_ORIGINS
(services/store_security).

The template's pages are served at `/s/<short name>/` on the platform's address, and on the
storefront server for shop domains (`/_storefront/...`, picked by Host; see frontend/nginx.conf).
On the platform's address the page runs sandboxed (CSP `sandbox`), so a template can never act
with an admin's session there. Such a page has no storage: a signed-in customer is kept in an
HttpOnly cookie for that shop's pages only (`keep_signed_in`), never sent to the Store API.
"""

from __future__ import annotations

import hmac
import logging
from dataclasses import dataclass
from decimal import Decimal
from html import escape
from pathlib import PurePosixPath
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Form, HTTPException, Query, Request, status
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
    Response,
)
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, Mailer, MailerDep, SettingsDep, client_ip
from app.models import (
    Branding,
    Customer,
    CustomerService,
    Promotion,
    SimCard,
    StoreOrder,
    Tenant,
    TokenSettings,
)
from app.services import (
    customer_auth,
    customers,
    fulfilment,
    payments,
    store_security,
    tokens,
    wallets,
)
from app.services import promotions as promos
from app.services import storefront_next as nxt
from app.services import storefront_templates as tpl
from app.services import storefronts as svc
from app.services.media import media_path
from app.services.tenants import module_enabled

log = logging.getLogger("app.store")
STORE_API = "/store-api/v1"
router = APIRouter(tags=["store"])

FILE_SANDBOX = "sandbox"
# Keeps a customer signed in on a sandboxed shop page (see keep_signed_in).
SIGNED_IN_COOKIE = "kk_shop_session"
Preview = Query(default=None, max_length=400)


class StoreQuoteIn(BaseModel):
    plan_id: str = Field(max_length=80)
    code: str | None = Field(default=None, max_length=60)
    # One of the shop's offers (GET offers), picked by the customer. A code wins over it.
    offer_id: str | None = Field(default=None, max_length=36)
    # The customer took the offer off: no automatic discount either.
    no_offer: bool = False


PAYMENT_DOWN = "The payment page couldn't be opened. Please try again in a few minutes."
NO_TOKENS = "Paying with tokens isn't available in this shop."


class StoreCheckoutIn(BaseModel):
    plan_id: str = Field(max_length=80)
    email: EmailStr
    code: str | None = Field(default=None, max_length=60)
    offer_id: str | None = Field(default=None, max_length=36)
    no_offer: bool = False
    country: str | None = Field(default=None, max_length=2)
    # The shop page to come back to (checked against the shop's own addresses).
    return_url: str | None = Field(default=None, max_length=2000)
    # What the shop asks the customer (see GET {api} -> customer_form): field key -> answer.
    customer: dict[str, str | None] | None = Field(default=None, max_length=20)
    # Identity check, when the plan needs one: document_type, document_number,
    # document_country, document_expiry.
    kyc: dict[str, str | None] | None = Field(default=None, max_length=6)
    accept_terms: bool = False
    marketing: bool = False
    # "tokens": pay from the signed-in customer's token wallet (Bearer session), no payment page.
    # card, tokens (all from the wallet, signed in) or split (the wallet's free tokens first,
    # the rest by card, signed in).
    pay_with: Literal["card", "tokens", "split"] = "card"
    # Which eSIM the plan goes on: "new" (one from stock) or the id of an eSIM the customer
    # already has from the plan's supplier (POST esim-choice lists them). Left out: a new one.
    esim: str | None = Field(default=None, max_length=36)


class EsimChoiceIn(BaseModel):
    plan_id: str = Field(max_length=80)
    email: EmailStr


def _limit(request: Request, bucket: str = "store") -> None:
    # The Next.js storefront server renders pages for every visitor of its shops from one
    # address; its calls carry the shared secret and are not counted as one visitor.
    if nxt.from_next(request.app.state.settings, request):
        return
    ip = request.client.host if request.client else "-"
    limiter = {
        "quote": request.app.state.store_quote_limiter,
        "checkout": request.app.state.store_checkout_limiter,
        "esim": request.app.state.store_esim_limiter,
    }.get(bucket, request.app.state.store_limiter)
    if not limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")


def _bearer(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    return (h[7:].strip() or None) if h.lower().startswith("bearer ") else None


def _api_base(slug: str) -> str:
    return f"{STORE_API}/stores/{slug}"


def _shop(
    request: Request, db: Session, settings: Settings, slug: str, preview: str | None
) -> svc.Shop:
    _limit(request)
    shop = svc.by_slug(db, slug)
    if shop is None or not svc.visible(db, settings, shop, preview):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return shop


# ---------------------------------------------------------------- Store API


@router.get(f"{STORE_API}/domain-check")
def domain_check(request: Request, db: DbDep, settings: SettingsDep,
                 domain: str = Query(max_length=253)) -> dict[str, bool]:  # fmt: skip
    _limit(request)
    shop = svc.by_host(db, settings, domain)
    if shop is None or not svc.has_front(shop.storefront):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return {"ok": True}


@router.get(f"{STORE_API}/stores/{{slug}}")
def store(slug: str, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview, draft: bool = False) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    return svc.store_info(db, settings, shop, _api_base(shop.tenant.slug),
                          draft=_draft(settings, shop, preview, draft))  # fmt: skip


def _draft(settings: Settings, shop: svc.Shop, preview: str | None, asked: bool) -> bool:
    """The builder's draft instead of the published layout: only with a valid preview link."""
    return asked and svc.check_preview(settings, preview, shop.tenant.id)


@router.get(f"{STORE_API}/stores/{{slug}}/destinations")
def destinations(slug: str, request: Request, db: DbDep, settings: SettingsDep,
                 preview: str | None = Preview) -> list[dict[str, Any]]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    return svc.destinations(svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders))


@router.get(f"{STORE_API}/stores/{{slug}}/destinations/{{iso2}}")
def country(slug: str, iso2: str, request: Request, db: DbDep, settings: SettingsDep,
            preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    code = iso2.strip().upper()[:2]
    offers = shelf.for_country(code)
    if not offers:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return {
        "country": svc.country_out(shelf.countries.get(code), code),
        "currency": shelf.currency,
        "plans": [svc.plan_out(o, shelf.currency, shelf.tokens) for o in offers],
    }


@router.get(f"{STORE_API}/stores/{{slug}}/catalogues")
def catalogues(slug: str, request: Request, db: DbDep, settings: SettingsDep,
               preview: str | None = Preview) -> list[dict[str, Any]]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    return svc.catalogues_out(shelf)


@router.get(f"{STORE_API}/stores/{{slug}}/plans/{{plan_id}}")
def plan(slug: str, plan_id: str, request: Request, db: DbDep, settings: SettingsDep,
         preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    o = shelf.offer(plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    out = svc.plan_out(o, shelf.currency, shelf.tokens)
    out["coverage"] = [svc.country_out(shelf.countries.get(i), i) for i in o.countries]
    return out


@router.get(f"{STORE_API}/stores/{{slug}}/visitor")
def visitor(slug: str, request: Request, db: DbDep, settings: SettingsDep,
            preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Whether this visitor may buy here, by where they are (shops that sell to some countries
    only). The checkout checks again; this lets the page say so before the form is filled."""
    shop = _shop(request, db, settings, slug, preview)
    eff = customers.settings_for(db, shop.tenant.id)
    country = customers.visitor_country(db, settings, request.headers, client_ip(request))
    problem = customers.location_problem(eff, country)
    return {"country": country, "allowed": problem is None, "message": problem}


def _promo_out(p: Promotion) -> dict[str, Any]:
    """A promotion as the shop shows it: never its limits' counts or the account's costs."""
    return {
        "id": p.id, "name": p.name, "badge": p.badge, "color": p.color,
        "description": p.description, "terms": p.terms, "offer": p.offer,
        "value": float(p.value),
        "max_discount": svc.money(p.max_discount) if p.max_discount is not None else None,
        "min_price": svc.money(p.min_price) if p.min_price is not None else None,
        "code": p.codes[0].code if p.mode == "code" and p.codes else None,
        "automatic": p.mode == "auto", "starts_at": p.starts_at.isoformat(),
        "ends_at": p.ends_at.isoformat() if p.ends_at else None,
        "new_customers": p.new_customers, "per_customer": p.per_customer,
        "in_shop": p.in_shop,
    }  # fmt: skip


def _quote_out(q: promos.Quote, price: float | None, currency: str | None,
               ts: TokenSettings | None = None) -> dict[str, Any]:  # fmt: skip
    """`final_tokens`: the price to pay in tokens (null when the shop has no tokens)."""
    if not q.ok or q.item is None:
        return {
            "ok": False, "reason": q.reason, "message": promos.REASONS.get(q.reason or "", None),
            "price": price, "discount": 0.0, "final": price, "extra_data_mb": 0.0,
            "currency": currency, "promotion": None,
            "final_tokens": svc.token_price(ts, price),
        }  # fmt: skip
    return {
        "ok": True, "reason": None, "message": None, "price": price,
        "discount": svc.money(q.item.discount), "final": svc.money(q.item.final),
        "extra_data_mb": float(q.item.extra_mb), "currency": currency,
        "promotion": _promo_out(q.promotion) if q.promotion else None,
        "final_tokens": svc.token_price(ts, svc.money(q.item.final)),
    }  # fmt: skip


def _store_quote(db: Session, tenant_id: Any, bundle_id: str, code: str | None,
                 offer_id: str | None, no_offer: bool, **kw: Any) -> promos.Quote:  # fmt: skip
    """A code, else the offer the customer picked, else (unless they took it off) the best
    automatic discount."""
    if no_offer and not promos.clean_code(code):
        return promos.Quote(False, "no_promotion")
    return promos.quote(db, tenant_id, code, bundle_id, offer_id=offer_id, **kw)


@router.get(f"{STORE_API}/stores/{{slug}}/offers")
def offers(slug: str, request: Request, db: DbDep, settings: SettingsDep,
           plan_id: str | None = Query(default=None, max_length=80),
           preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """The shop's offers running now (at most a few, ending soonest first). With `plan_id`,
    each says whether it covers that plan and what the plan costs with it; the customer's own
    limits (first purchase only, uses per customer) are checked at checkout."""
    shop = _shop(request, db, settings, slug, preview)
    rows = promos.shop_offers(db, shop.tenant.id)
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    o = shelf.offer(plan_id) if plan_id else None
    if plan_id and o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    out = [_promo_out(p) for p in rows]
    if rows and o is not None:
        pshelf = promos.Shelf.load(db, shop.tenant.id)
        price = svc.money(o.price)
        for item, p in zip(out, rows, strict=True):
            # Who is buying isn't known yet: first-purchase offers are shown as usable and
            # checked against the customer's email at checkout.
            q = promos.check_offer(db, p, pshelf, o.id, first_purchase=True)
            item["plan"] = _quote_out(q, price, shelf.currency, shelf.tokens)
    return {"currency": shelf.currency, "offers": out}


@router.post(f"{STORE_API}/stores/{{slug}}/quote")
def quote(slug: str, body: StoreQuoteIn, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """What a plan costs with a promo code, or with the offer the customer picked, or with the
    best automatic offer when neither (and the customer didn't take it off)."""
    shop = _shop(request, db, settings, slug, preview)
    _limit(request, "quote")
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    o = shelf.offer(body.plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    # The buyer isn't known before checkout, which checks first-purchase offers by email.
    q = _store_quote(db, shop.tenant.id, o.id, body.code, body.offer_id, body.no_offer,
                     first_purchase=True)  # fmt: skip
    return _quote_out(q, svc.money(o.price), shelf.currency, shelf.tokens)


def with_resume(url: str, key: str) -> str:
    return f"{url}{'&' if '?' in url else '?'}resume={key}"


def _return_url(settings: Settings, request: Request, shop: svc.Shop, raw: str | None) -> str:
    """Where the payment page sends the customer back: the page they came from, when it is one
    of the shop's own addresses, else the shop's main address."""
    known = svc.addresses(settings, shop, str(request.base_url))
    url = (raw or "").split("#", 1)[0].strip()
    if url:
        base, _, query = url.partition("?")
        keep = [kv for kv in query.split("&") if kv and kv.split("=", 1)[0] == "preview"]
        url = base + (f"?{'&'.join(keep)}" if keep else "")
        if any(url == k or url.startswith(k) for k in known):
            return url
    return known[0]


def _signed_in_as(request: Request, db: Session, shop: svc.Shop, o: StoreOrder) -> bool:
    """The caller is signed in as the customer the order is for."""
    token = _bearer(request)
    me = customer_auth.current(db, shop.tenant.id, token) if token else None
    return me is not None and me.email == o.email


def _order_esim(db: Session, o: StoreOrder, owner: bool) -> dict[str, Any] | None:
    """The eSIM the order's plan is on, once issued: its ICCID and every plan it carries.

    A plan can be bought for an eSIM someone already has knowing only their email, so for an
    added plan only that customer, signed in, sees the full ICCID and the other plans."""
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == o.id))
    sim = db.get(SimCard, s.sim_id) if s is not None and s.sim_id else None
    if s is None or sim is None:
        return None
    added = bool(o.target_sim_id) and o.target_sim_id == sim.id
    out = {**fulfilment.esim_out(db, sim), "this_plan": s.id, "added": added}
    if added and not owner:
        out["iccid"] = _mask(out["iccid"])
        out["plans"] = [p for p in out["plans"] if p["id"] == s.id]
    return out


def _order_out(o: StoreOrder, db: Session, owner: bool) -> dict[str, Any]:
    return {
        "esim": _order_esim(db, o, owner) if o.status == "paid" else None,
        "id": o.id, "number": o.number, "status": o.status, "fulfilment": o.fulfilment,
        "email": o.email, "plan_name": o.plan_name, "data": o.data_label,
        "validity_days": o.validity_days, "country": o.country_iso2,
        "price": svc.money(o.price), "discount": svc.money(o.discount),
        "total": svc.money(o.total), "currency": o.currency, "promo_code": o.promo_code,
        "mode": o.mode, "paid_at": o.paid_at.isoformat() if o.paid_at else None,
        "paid_with": tokens.paid_with(o),
        "tokens": float(o.tokens) if o.tokens is not None else None,
        "wallet_amount": svc.money(o.wallet_amount) if o.wallet_amount is not None else None,
        "card_amount": svc.money(tokens.card_part(o)),
        "created_at": o.created_at.isoformat(), "checkout_url": o.checkout_url
        if o.status == "pending" else None,
    }  # fmt: skip


def _mask(iccid: str) -> str:
    return "•••• " + iccid[-6:]


@router.post(f"{STORE_API}/stores/{{slug}}/esim-choice")
def esim_choice(slug: str, body: EsimChoiceIn, request: Request, db: DbDep, settings: SettingsDep,
                preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Before paying: the eSIMs this customer already holds from the supplier of the plan's
    catalogue. With any, the shop asks "add the plan to an eSIM you have, or get a new one?";
    with none (a new customer, or eSIMs from other suppliers only), it doesn't ask and a new
    eSIM comes from stock.

    Signed in as that email (Bearer), the full ICCIDs and the plans on each come back. Otherwise
    only the ICCIDs' last digits and how many plans each has, so an email alone tells little."""
    shop = _shop(request, db, settings, slug, preview)
    _limit(request, "esim")
    o = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders).offer(body.plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    email = str(body.email).strip().lower()
    sims = fulfilment.reusable(db, shop.tenant.id, email, o.catalogue.supplier_id,
                               o.bundle.service, o.catalogue.supply_type)  # fmt: skip
    me = customer_auth.current(db, shop.tenant.id, _bearer(request)) if _bearer(request) else None
    full = me is not None and me.email == email
    out = []
    for sim in sims:
        e = fulfilment.esim_out(db, sim)
        if not full:
            e = {"id": e["id"], "iccid": _mask(e["iccid"]), "plans": len(e["plans"])}
        out.append(e)
    return {"ask": bool(out), "esims": out, "detail": full}


@router.post(f"{STORE_API}/stores/{{slug}}/checkout", response_model=None)
def checkout(slug: str, body: StoreCheckoutIn, request: Request, db: DbDep,
             settings: SettingsDep, mailer: MailerDep,
             preview: str | None = Preview) -> dict[str, Any] | JSONResponse:  # fmt: skip
    """Make the order and its payment page at the provider; the browser goes to `checkout_url`.

    The price is worked out here from the catalogue and the promo code, never taken from the
    browser. A shop seen through a preview link pays in test mode only.

    When the shop or an account above it pays by prepaid wallet, the sale's cost is held from
    each wallet before the payment page opens. A wallet that can't cover it turns the sale away
    with a neutral "temporarily unavailable": the customer never learns why."""
    shop = _shop(request, db, settings, slug, preview)
    _limit(request, "checkout")
    shelf = svc.Shelf.load(db, shop.tenant.id, settings.wallet_charge_test_orders)
    info = svc.checkout_info(db, shop, shelf.currency)
    return sell(
        db, settings, request, mailer, tenant=shop.tenant, shelf=shelf, body=body,
        name=shop.storefront.display_name or shop.tenant.name,
        back=_return_url(settings, request, shop, body.return_url),
        can_pay=bool(info["checkout"]), is_open=svc.is_open(db, shop),
    )  # fmt: skip


@dataclass
class ReadySale:
    """A checkout that passed every check: what is sold and what the customer answered."""

    offer: svc.Offer
    sale: payments.Sale
    email: str
    answers: customers.Answers
    buyer_country: str | None


def prepare_sale(
    db: Session, settings: Settings, request: Request, *, tenant: Tenant, shelf: svc.Shelf,
    body: StoreCheckoutIn, email: str, buyer_ip: str | None,
) -> ReadySale:  # fmt: skip
    """Check a checkout and work out its price. Raises HTTPException with what is wrong.
    Changes nothing, so a B2C Development key goes through the same checks."""
    # A plan hidden for want of wallet balance goes on to `reserve`, which turns it away.
    o = shelf.offer(body.plan_id) or shelf.hidden.get(body.plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    q = _store_quote(db, tenant.id, o.id, body.code, body.offer_id, body.no_offer,
                     customer_ref=email,
                     first_purchase=payments.first_purchase(db, tenant.id, email))  # fmt: skip
    chosen = promos.clean_code(body.code) or (body.offer_id and not body.no_offer)
    if chosen and not q.ok:
        # A code or an offer the customer chose that can't be had: say so rather than charge
        # a price they didn't expect.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            [promos.REASONS.get(q.reason or "", "That offer doesn't apply.")],
        )
    price = Decimal(o.price or 0).quantize(svc.CENT)
    use = q if q.ok and q.item is not None else None
    discount = Decimal(use.item.discount).quantize(svc.CENT) if use and use.item else Decimal(0)
    total = price - discount
    if total <= 0:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, ["Free orders can't be paid online yet."]
        )
    country = (body.country or "").strip().upper()[:2] or None
    if country and country not in o.countries:
        country = None
    if country is None and len(o.countries) == 1:
        country = o.countries[0]
    # What the shop asks the customer, checked against the account's customer data settings for
    # this kind of plan, and where the buyer is (shops that sell to some countries only).
    eff = customers.settings_for(db, tenant.id)
    buyer_country = customers.visitor_country(db, settings, request.headers, buyer_ip)
    try:
        answers = customers.clean_answers(
            eff, o.bundle.service, body.customer, body.kyc, marketing=body.marketing,
            terms=body.accept_terms, ip_country=buyer_country,
        )  # fmt: skip
    except customers.CustomerError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from None
    known = db.scalar(select(Customer).where(Customer.tenant_id == tenant.id,
                                             Customer.email == email))  # fmt: skip
    if known is not None and known.status == "blocked":
        raise HTTPException(status.HTTP_409_CONFLICT, [wallets.UNAVAILABLE])
    assert shelf.currency is not None
    sale = payments.Sale(
        bundle_id=o.bundle.id, catalogue_id=o.catalogue.id,
        plan_name=o.bundle.name or svc.data_label(o.bundle), data_label=svc.data_label(o.bundle),
        validity_days=o.bundle.validity_days, currency=shelf.currency, price=price,
        discount=discount, total=total, promo=use, country_iso2=country, area=o.area or None,
    )  # fmt: skip
    return ReadySale(o, sale, email, answers, buyer_country)


def sell(
    db: Session, settings: Settings, request: Request, mailer: Mailer, *, tenant: Tenant,
    shelf: svc.Shelf, body: StoreCheckoutIn, name: str, back: str, can_pay: bool, is_open: bool,
    channel: str = "shop", buyer_ip: str | None = None,
) -> dict[str, Any] | JSONResponse:  # fmt: skip
    """Make the order and its payment page, for the hosted shop and for the B2C API (`channel`
    "b2c": the account's own storefront, whose eSIMs come from its allotted stock only)."""
    buyer_ip = buyer_ip or client_ip(request)
    tg = payments.active_gateway(db, tenant.id)
    me: Customer | None = None
    ts = shelf.tokens
    if body.pay_with == "tokens":
        # Paid at once from the customer's token wallet: needs the shop's tokens with paying
        # switched on, customer accounts, and the customer signed in.
        if (ts is None or not ts.pay_with_tokens or not shelf.currency
                or not module_enabled(db, tenant.id, "support")):  # fmt: skip
            raise HTTPException(status.HTTP_409_CONFLICT,
                                [NO_TOKENS])  # fmt: skip
        me = customer_auth.current(db, tenant.id, _bearer(request))
        if me is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "signed_out")
        # Test when the shop isn't open yet (a preview link) or its payments are in test mode.
        mode = (
            "test"
            if not is_open or (tg is not None and tg.mode == "test")
            else "live"
        )
    elif not can_pay or tg is None or not shelf.currency:
        raise HTTPException(status.HTTP_409_CONFLICT, "checkout_closed")
    else:
        mode = tg.mode
        if body.pay_with == "split":
            # Wallet + card: the same needs as paying with tokens, and the card page open.
            accounts = module_enabled(db, tenant.id, "support")
            if ts is None or not ts.pay_with_tokens or not accounts:
                raise HTTPException(status.HTTP_409_CONFLICT, [NO_TOKENS])
            me = customer_auth.current(db, tenant.id, _bearer(request))
            if me is None:
                raise HTTPException(status.HTTP_401_UNAUTHORIZED, "signed_out")
    email = me.email if me is not None else str(body.email).strip().lower()
    ready = prepare_sale(db, settings, request, tenant=tenant, shelf=shelf, body=body,
                         email=email, buyer_ip=buyer_ip)  # fmt: skip
    o, sale, answers = ready.offer, ready.sale, ready.answers
    buyer_country = ready.buyer_country
    new_esim = not body.esim or body.esim == "new"
    if channel == "b2c" and new_esim and not fulfilment.own_stock(
        db, tenant.id, o.catalogue.supplier_id, o.bundle.service, o.catalogue.supply_type
    ):  # fmt: skip
        # Said before anybody pays: a B2C sale only takes eSIMs allotted to the account.
        raise HTTPException(status.HTTP_409_CONFLICT, "out_of_stock")
    kyc_enc = (customers.crypto(settings).encrypt(answers.document_number)
               if answers.document_number else None)  # fmt: skip
    # An eSIM the customer already has from this plan's supplier, when they chose one.
    target: str | None = None
    if body.esim and body.esim != "new":
        ok = fulfilment.reusable(db, tenant.id, email, o.catalogue.supplier_id,
                                 o.bundle.service, o.catalogue.supply_type)  # fmt: skip
        if body.esim not in {x.id for x in ok}:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                                ["That eSIM can't take this plan. Choose a new eSIM."])  # fmt: skip
        target = body.esim

    def before_payment(order: StoreOrder) -> None:
        order.customer_data = {"details": answers.details, "kyc": answers.kyc,
                               "marketing": answers.marketing, "terms": answers.terms}  # fmt: skip
        order.kyc_enc = kyc_enc
        order.buyer_ip = buyer_ip
        order.buyer_country = buyer_country
        order.target_sim_id = target
        order.channel = channel
        if channel == "b2c":  # for the links in the customer's emails
            order.customer_data = {**order.customer_data, "return_url": back}
        wallets.hold(db, locked, charges, order)

    # Signed in: a one-time key in the way back signs the customer in again (no storage
    # survives leaving a sandboxed page).
    signed = me or (customer_auth.current(db, tenant.id, _bearer(request))
                    if _bearer(request) else None)  # fmt: skip
    if signed is not None and channel != "b2c":  # an account's own storefront keeps its token
        back = with_resume(back, customer_auth.handoff(db, signed, tenant.id))
    charges: list[wallets.Charge] = []
    locked: dict[Any, Any] = {}
    if wallets.charged(settings.wallet_charge_test_orders, mode):
        tenant_id = tenant.id
        try:
            charges = wallets.charges_for(db, tenant, o.catalogue, o.bundle, shelf.currency,
                                          o.countries)  # fmt: skip
            locked = wallets.reserve(db, charges)
        except wallets.Refused as refused:
            db.rollback()
            wallets.note_refusal(db, refused)
            wallets.send_alerts(db, mailer.send)
            db.commit()
            log.info("Sale in shop %s turned away by a wallet: %s", tenant_id, refused.reason)
            # Returned, not raised, so the warning emails queued above still go out.
            return JSONResponse({"detail": [wallets.UNAVAILABLE]}, status.HTTP_409_CONFLICT)
    if body.pay_with == "tokens" and me is not None and ts is not None:
        try:
            order = payments.pay_with_tokens(db, tenant, sale, me, ts, mode,
                                             before_payment=before_payment)  # fmt: skip
        except tokens.TokenError as e:
            db.rollback()
            raise HTTPException(status.HTTP_409_CONFLICT, [str(e)]) from None
        db.commit()
        wallets.send_alerts(db, mailer.send)
        # The customer, an eSIM from stock and the emails, as for a card payment.
        fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=order.id)
        db.commit()
        return {"order_id": order.id, "key": order.access_key, "number": order.number,
                "checkout_url": None, "paid": True, "tokens": float(order.tokens or 0)}  # fmt: skip
    assert tg is not None
    split = (me, ts) if body.pay_with == "split" and me is not None and ts is not None else None
    try:
        order = payments.start_checkout(
            db, settings, tenant, tg, sale, email, name, back,
            before_payment=before_payment, wallet=split,
        )  # fmt: skip
    except tokens.TokenError as e:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, [str(e)]) from None
    except payments.PaymentError as e:
        # The provider's own words are for the shop's owner (the log), not the customer.
        log.warning("Shop %s: the payment page couldn't be opened: %s", tenant.slug, e)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, [PAYMENT_DOWN]) from None
    db.commit()  # the order (and what it holds) exists before the customer can pay
    wallets.send_alerts(db, mailer.send)  # this sale took a wallet below its alert level
    return {"order_id": order.id, "key": order.access_key, "number": order.number,
            "checkout_url": order.checkout_url,
            "tokens": float(order.tokens) if split and order.tokens else None,
            "card": float(tokens.card_part(order))}  # fmt: skip


@router.get(f"{STORE_API}/stores/{{slug}}/orders/{{order_id}}")
def order_status(slug: str, order_id: str, request: Request, db: DbDep, settings: SettingsDep,
                 mailer: MailerDep, key: str = Query(max_length=64)) -> dict[str, Any]:  # fmt: skip
    """An order, for the customer coming back from the payment page (with the order's key)."""
    _limit(request)
    shop = svc.by_slug(db, slug)
    o = db.get(StoreOrder, order_id[:36])
    if (shop is None or o is None or o.tenant_id != shop.tenant.id
            or not hmac.compare_digest(o.access_key.encode(), key.encode())):  # fmt: skip
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    payments.sync_order(db, settings, o)
    wallets.send_alerts(db, mailer.send)
    if o.status == "paid" and o.fulfilment == "waiting":
        fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=o.id)
    return _order_out(o, db, _signed_in_as(request, db, shop, o))


@router.get(f"{STORE_API}/stores/{{slug}}/media/{{name}}", include_in_schema=False)
def builder_media(slug: str, name: str, request: Request, db: DbDep,
                  settings: SettingsDep) -> FileResponse:  # fmt: skip
    """A picture uploaded in the shop's builder (only the shop's own)."""
    _limit(request)
    shop = svc.by_slug(db, slug)
    if shop is None or name not in (shop.storefront.layout_assets or []):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    path = media_path(settings, name)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    # The name changes with each upload, so it can be kept a long time.
    return FileResponse(path, headers={"Cache-Control": "public, max-age=86400",
                                       "Access-Control-Allow-Origin": "*"})  # fmt: skip


@router.get(f"{STORE_API}/stores/{{slug}}/token-icon", include_in_schema=False)
def token_icon(slug: str, request: Request, db: DbDep, settings: SettingsDep) -> FileResponse:
    """The shop's token picture, when the partner uploaded one."""
    _limit(request)
    shop = svc.by_slug(db, slug)
    ts = tokens.settings_of(db, shop.tenant.id) if shop is not None else None
    name = ts.icon_file if ts is not None and ts.enabled and ts.icon == "image" else None
    path = media_path(settings, name) if name else None
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=300"})


@router.get(f"{STORE_API}/stores/{{slug}}/logo", include_in_schema=False)
@router.get(f"{STORE_API}/stores/{{slug}}/favicon", include_in_schema=False)
def logo(slug: str, request: Request, db: DbDep, settings: SettingsDep) -> FileResponse:
    _limit(request)
    shop = svc.by_slug(db, slug)
    if shop is None or not svc.has_front(shop.storefront):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    b = db.get(Branding, shop.tenant.id)
    if request.url.path.endswith("/favicon"):
        name = svc.shop_favicon(shop.storefront, b)
    else:
        name = svc.shop_logo(shop.storefront, shop.tenant, b)
    path = media_path(settings, name) if name else None
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=300"})


# ---------------------------------------------------------------- the template's pages


NOT_OPEN = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop not found</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;
margin:0;background:#f8fafc;color:#0f172a}main{text-align:center;padding:24px}
h1{font-size:22px;margin:0 0 8px}p{color:#475569;margin:0}</style></head>
<body><main><h1>This shop isn't open</h1><p>Check the address, or come back soon.</p></main>
</body></html>"""


def _keep_cookie(slug: str) -> dict[str, Any]:
    """HttpOnly, and only for this shop's pages: the Store API never sees it."""
    return {"key": SIGNED_IN_COOKIE, "path": f"/s/{slug}/", "httponly": True, "samesite": "lax"}


def _signed_in(request: Request, db: Session, shop: svc.Shop) -> str:
    """The signed-in customer for a sandboxed shop page, as an inert tag the shop kit reads
    (_kit/account.tsx): the page has no storage of its own to remember them after a refresh."""
    token = request.cookies.get(SIGNED_IN_COOKIE)
    me = customer_auth.current(db, shop.tenant.id, token)
    if token is None or me is None:
        return ""
    return f'<meta name="kk-signed-in" content="{escape(token)}" data-email="{escape(me.email)}">'


def _protect(headers: dict[str, str], request: Request, settings: Settings, shop: svc.Shop,
             preview: str | None, sandboxed: bool) -> None:  # fmt: skip
    """The page's security policy. The admin shows a preview link inside its own page (a
    setting's live preview): only a valid preview link may be framed, and only by the
    platform's own pages."""
    embed = request.query_params.get("embed") == "1"
    framed = embed and svc.check_preview(settings, preview, shop.tenant.id)
    if framed:
        headers["X-Frame-Options"] = "SAMEORIGIN"
    headers["Content-Security-Policy"] = store_security.page_csp(
        sandboxed=sandboxed,
        framed_by=settings.cors_origins if framed else None,
        origin=store_security.page_origin(request),
    )


def _serve_next(request: Request, db: Session, settings: Settings, shop: svc.Shop, path: str,
                *, sandboxed: bool) -> Response | None:  # fmt: skip
    """A Next.js shop's page, rendered by the Next.js storefront server; None when that server
    isn't set up or doesn't answer (the shop then shows its template, if it has one)."""
    headers = {"Referrer-Policy": "strict-origin-when-cross-origin"}
    preview = request.query_params.get("preview")
    if not svc.visible(db, settings, shop, preview):
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    slug = shop.tenant.slug
    if not nxt.is_page(path):
        return Response("Not found", status_code=404, media_type="text/plain", headers=headers)
    sent = {
        "x-kk-shop": slug,
        # Where the shop's links start on this address.
        "x-kk-base": f"/s/{slug}/" if sandboxed else "/",
        "x-kk-canonical": svc.addresses(settings, shop, str(request.base_url))[0],
        "x-kk-preview": preview if preview and not svc.is_open(db, shop) else "",
    }
    r = nxt.fetch(settings, request, path, sent)
    if r is None:
        return None
    headers.update(nxt.passed_headers(r))
    loc = headers.get("location")
    if loc and loc.startswith("/") and sandboxed and not loc.startswith(f"/s/{slug}/"):
        headers["location"] = f"/s/{slug}{loc}"
    if (r.headers.get("content-type") or "").startswith("text/html"):
        headers["Cache-Control"] = "no-store"
        _protect(headers, request, settings, shop, preview, sandboxed)
        if r.status_code == 200:
            bot = svc.chat_bot(db, shop.storefront)
            head = _signed_in(request, db, shop) if sandboxed else ""
            if bot is not None:
                head += svc.chat_script(slug, bot)
            if head:
                return HTMLResponse(svc.inject(r.text, head), headers=headers)
    return Response(r.content, status_code=r.status_code, headers=headers)


def _serve(request: Request, db: Session, settings: Settings, shop: svc.Shop | None, path: str,
           *, sandboxed: bool) -> Response:  # fmt: skip
    headers = {"Referrer-Policy": "strict-origin-when-cross-origin"}
    if shop is not None and shop.storefront.framework == nxt.NEXTJS:
        page = _serve_next(request, db, settings, shop, path, sandboxed=sandboxed)
        if page is not None:
            return page
        if shop.storefront.version is None:
            return HTMLResponse(nxt.STARTING, status_code=503,
                                headers={**headers, "Retry-After": "60"})  # fmt: skip
    v = shop.storefront.version if shop else None
    if shop is None or v is None:
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    rel = path.strip("/")
    m = tpl.manifest_of(v)
    if rel and rel != m.entry:
        f = tpl.file_path(settings, v, rel)
        if f is not None:
            if sandboxed:
                headers["Content-Security-Policy"] = FILE_SANDBOX
                # The sandboxed page has an opaque origin ("null"), and module scripts,
                # stylesheets and fonts are fetched with CORS. The template's files hold no
                # shop data, so anyone may read them.
                headers["Access-Control-Allow-Origin"] = "*"
            headers["Cache-Control"] = "public, max-age=3600"
            return FileResponse(f, media_type=tpl.content_type(f), headers=headers)
        if PurePosixPath(rel).suffix:  # a missing file, not a page of the shop
            return Response("Not found", status_code=404, media_type="text/plain", headers=headers)
    preview = request.query_params.get("preview")
    if not svc.visible(db, settings, shop, preview):
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    entry = tpl.file_path(settings, v, m.entry)
    if entry is None:
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    base = _api_base(shop.tenant.slug)
    asked = request.query_params.get("draft") == "1"
    info = svc.store_info(db, settings, shop, base, draft=_draft(settings, shop, preview, asked))
    ok_preview = preview if preview and not svc.is_open(db, shop) else None
    head = svc.config_script(info, base, ok_preview)
    if sandboxed:
        head += _signed_in(request, db, shop)
    bot = svc.chat_bot(db, shop.storefront)
    if bot is not None:
        head += svc.chat_script(shop.tenant.slug, bot)
    html = svc.inject(entry.read_text("utf-8"), head)
    headers["Cache-Control"] = "no-store"
    _protect(headers, request, settings, shop, preview, sandboxed)
    return HTMLResponse(html, headers=headers)


@router.get(f"{nxt.ASSET_PATH}/{{path:path}}", include_in_schema=False)
def next_files(path: str, request: Request, settings: SettingsDep) -> Response:
    """The Next.js storefront server's scripts, styles and fonts (its assetPrefix), and each
    design's own files (theme/<name>/: CSS, pictures, flags). They hold no shop data, so any page
    may load them, sandboxed shop pages included."""
    if not path.startswith(("_next/static/", "theme/")) or ".." in path.split("/"):
        return Response("Not found", status_code=404, media_type="text/plain")
    r = nxt.fetch(settings, request, path, {})
    if r is None:
        return Response("Not available", status_code=503, media_type="text/plain")
    headers = {**nxt.passed_headers(r), "Access-Control-Allow-Origin": "*",
               "Content-Security-Policy": FILE_SANDBOX}  # fmt: skip
    return Response(r.content, status_code=r.status_code, headers=headers)


@router.get("/s/{slug}", include_in_schema=False)
def shop_root(slug: str, request: Request) -> RedirectResponse:
    q = request.url.query
    return RedirectResponse(f"/s/{slug}/" + (f"?{q}" if q else ""), status_code=307)


@router.post("/s/{slug}/signed-in", include_in_schema=False)
def keep_signed_in(slug: str, request: Request, db: DbDep, settings: SettingsDep,
                   token: Annotated[str, Form(max_length=200)] = "") -> Response:  # fmt: skip
    """A sandboxed shop page can't store anything, so a refresh would sign its customer out. The
    page posts the session here as a form (a page load, the only way it may set a cookie); the
    204 leaves the page as it is, and the next page load signs the customer in again. An empty
    token forgets them."""
    _limit(request)
    # Not another website's form signing someone in to an account of its own.
    if not store_security.origin_allowed(settings, request):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "origin_not_allowed")
    shop = svc.by_slug(db, slug)
    if shop is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    r = Response(status_code=204, headers={"Cache-Control": "no-store"})
    cookie = _keep_cookie(slug)
    secure = request.url.scheme == "https"
    if token and customer_auth.current(db, shop.tenant.id, token) is not None:
        r.set_cookie(**cookie, value=token, secure=secure,
                     max_age=customer_auth.SESSION_DAYS * 86400)  # fmt: skip
    else:
        r.delete_cookie(**cookie, secure=secure)
    return r


@router.get("/s/{slug}/{path:path}", include_in_schema=False)
def shop_by_path(
    slug: str, path: str, request: Request, db: DbDep, settings: SettingsDep
) -> Response:
    _limit(request)
    return _serve(request, db, settings, svc.by_slug(db, slug), path, sandboxed=True)


@router.get("/_storefront/{path:path}", include_in_schema=False)
def shop_by_host(path: str, request: Request, db: DbDep, settings: SettingsDep) -> Response:
    """Shops on their own domain or a STORE_DOMAIN sub-domain (the storefront server sends every
    request here, keeping the Host)."""
    _limit(request)
    shop = svc.by_host(db, settings, request.headers.get("host"))
    if shop is None:
        # Not a shop's address (the admin site's own, say): 421 tells the web server in front
        # (frontend/nginx.conf, port 80) to serve the admin app instead. Shops' own errors
        # (closed, page not found) are never 421, so they always reach the customer.
        return Response(status_code=status.HTTP_421_MISDIRECTED_REQUEST)
    return _serve(request, db, settings, shop, path, sandboxed=False)
