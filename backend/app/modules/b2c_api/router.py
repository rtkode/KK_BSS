"""The B2C API: an account's own storefront (website or app) sells its plans to customers.

Separate from the B2B API (modules/partner_api): its own keys, address and approval. It is for a
client who builds the shop's pages themselves instead of using the hosted shop:

- Only catalogues opened for B2C are on sale, and eSIMs come only from the stock allotted to the
  account, never from the accounts above it or the platform's free stock.
- The customer pays on the account's own payment page (Stripe), as in the hosted shop. A key can
  only sell and look up an order by that order's own key, so it may sit in a web page; browsers
  can use it only from the websites listed on the key.
- A Development key sees the same plans and goes through the same checks, then pays on a pretend
  payment page. Its orders stay in the sandbox database: no money, no stock, no email.

Requests carry the key in `X-Api-Key`. The path sits under /store-api/ so it is cookie-free and
answered with the CORS headers of main.store_api_cors.
"""

from __future__ import annotations

import hmac
import ipaddress
from datetime import datetime
from html import escape
from typing import Annotated, Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Form, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MailerDep, SettingsDep, client_ip
from app.models import ApiEnvironment, ApiTestOrder, CustomerService, Storefront, StoreOrder
from app.models.base import utcnow
from app.modules.partner_api.router import (
    B2BInstall,
    PartnerApiError,
    PartnerContext,
    error_response,
    sandbox_session,
)
from app.modules.storefronts.public import (
    StoreCheckoutIn,
    _quote_out,
    _store_quote,
    prepare_sale,
    sell,
)
from app.services import (
    api_keys,
    api_sandbox,
    b2b_orders,
    customers,
    fulfilment,
    payments,
    wallets,
)
from app.services import storefronts as svc

from .access import (
    B2C_API_PREFIX,
    B2CDep,
    caller,
    is_test,
    own_esim,
    signed_in,
    test_email,
)

router = APIRouter(prefix=B2C_API_PREFIX, tags=["b2c api"])

_REFUSED = {
    "checkout_closed": "This account can't take payments yet.",
    "out_of_stock": "This plan is out of stock.",
    "not_found": "This plan isn't on sale.",
}


def _shelf(db: Session, settings: Any, who: PartnerContext) -> svc.Shelf:
    return svc.Shelf.load(db, who.tenant.id, settings.wallet_charge_test_orders, b2c=True,
                          cover=not is_test(who))  # fmt: skip


class _Stock:
    """Whether the account's allotted stock has an eSIM for a plan (asked once per kind)."""

    def __init__(self, db: Session, who: PartnerContext) -> None:
        self.db, self.who = db, who
        self.seen: dict[tuple[str | None, str, str], bool] = {}

    def __call__(self, o: svc.Offer) -> bool:
        if is_test(self.who):
            return True
        k = (o.catalogue.supplier_id, o.bundle.service, o.catalogue.supply_type)
        if k not in self.seen:
            self.seen[k] = fulfilment.own_stock(self.db, self.who.tenant.id, *k) > 0
        return self.seen[k]


def _plan(o: svc.Offer, shelf: svc.Shelf, stock: _Stock) -> dict[str, Any]:
    p = svc.plan_out(o, shelf.currency)
    del p["token_price"]
    return {**p, "in_stock": stock(o)}


# ---------------------------------------------------------------- the shop's shelf


@router.get("/ping")
def b2c_ping(who: B2CDep) -> dict[str, Any]:
    """Check the key works from here."""
    return {"ok": True, "environment": who.environment.value, "key_name": who.credential.name,
            "time": utcnow().isoformat()}  # fmt: skip


@router.get("/store")
def b2c_store(who: B2CDep, db: DbDep, settings: SettingsDep) -> dict[str, Any]:
    """The name, currency, whether customers can pay, and what to ask them at checkout."""
    sf = db.get(Storefront, who.tenant.id)
    shelf = _shelf(db, settings, who)
    return {
        "name": (sf.display_name if sf else None) or who.tenant.name,
        "environment": who.environment.value, "currency": shelf.currency,
        "checkout": bool(shelf.currency) if is_test(who) else _can_pay(db, who, shelf),
        "customer_form": customers.form_out(customers.settings_for(db, who.tenant.id), db),
    }  # fmt: skip


def _can_pay(db: Session, who: PartnerContext, shelf: svc.Shelf) -> bool:
    tg = payments.active_gateway(db, who.tenant.id)
    return tg is not None and payments.can_charge(tg, shelf.currency)


@router.get("/destinations")
def b2c_destinations(who: B2CDep, db: DbDep, settings: SettingsDep) -> list[dict[str, Any]]:
    """Countries on sale, how many plans each has and the lowest price."""
    rows = svc.destinations(_shelf(db, settings, who))
    for r in rows:
        r.pop("from_tokens", None)
    return rows


@router.get("/plans")
def b2c_plans(
    who: B2CDep, db: DbDep, settings: SettingsDep,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
) -> list[dict[str, Any]]:  # fmt: skip
    """Every plan on sale, or a country's (its own first, then regional and global ones)."""
    shelf = _shelf(db, settings, who)
    offers = shelf.for_country(country.upper()) if country else shelf.offers()
    stock = _Stock(db, who)
    return [_plan(o, shelf, stock) for o in offers]


@router.get("/plans/{plan_id}")
def b2c_plan(plan_id: str, who: B2CDep, db: DbDep, settings: SettingsDep) -> dict[str, Any]:
    """One plan and the countries it covers."""
    shelf = _shelf(db, settings, who)
    o = shelf.offer(plan_id)
    if o is None:
        raise PartnerApiError("not_found")
    cover = [svc.country_out(shelf.countries.get(i), i) for i in o.countries]
    return {**_plan(o, shelf, _Stock(db, who)), "coverage": cover}


class B2CQuoteIn(BaseModel):
    plan_id: str = Field(max_length=80)
    code: str | None = Field(default=None, max_length=60)


@router.post("/quote")
def b2c_quote(body: B2CQuoteIn, request: Request, who: B2CDep, db: DbDep,
              settings: SettingsDep) -> dict[str, Any]:  # fmt: skip
    """What a plan costs with a promo code, or with the best offer running now."""
    if not request.app.state.store_quote_limiter.allow(caller(request, who)):
        raise PartnerApiError("rate_limited")
    shelf = _shelf(db, settings, who)
    o = shelf.offer(body.plan_id)
    if o is None:
        raise PartnerApiError("not_found")
    q = _store_quote(db, who.tenant.id, o.id, body.code, None, False, first_purchase=True)
    out = _quote_out(q, svc.money(o.price), shelf.currency)
    del out["final_tokens"]
    return out


# ---------------------------------------------------------------- selling


class B2CCheckoutIn(BaseModel):
    plan_id: str = Field(max_length=80)
    email: EmailStr
    # The page of the storefront to come back to, on one of the key's websites. It gets
    # ?order=<id>&key=<key> added (and &cancelled=1 when the customer gave up).
    return_url: str = Field(max_length=1000)
    code: str | None = Field(default=None, max_length=60)
    country: str | None = Field(default=None, max_length=2)
    # What GET /store -> customer_form asks for.
    customer: dict[str, str | None] | None = Field(default=None, max_length=20)
    kyc: dict[str, str | None] | None = Field(default=None, max_length=6)
    accept_terms: bool = False
    marketing: bool = False
    # Add the plan to an eSIM the signed-in customer already has, instead of a new one. Needs
    # their token; the order is then in their own email's name.
    iccid: str | None = Field(default=None, max_length=22)
    # Calls from the storefront's server: the customer's own address, for the country check.
    customer_ip: str | None = Field(default=None, max_length=45)


def _back(who: PartnerContext, raw: str) -> str:
    url = raw.split("#", 1)[0].strip()
    parts = urlsplit(url)
    origin = f"{parts.scheme}://{parts.netloc}".lower()
    if parts.scheme not in ("http", "https") or not api_keys.website_allowed(
        who.credential, origin
    ):
        raise PartnerApiError("return_url_not_allowed",
                              "return_url must be on one of the key's websites.", 422)  # fmt: skip
    return url


def _buyer_ip(request: Request, body: B2CCheckoutIn) -> str | None:
    if body.customer_ip and not request.headers.get("origin"):
        try:
            return str(ipaddress.ip_address(body.customer_ip.strip()))
        except ValueError:
            raise PartnerApiError("invalid_customer_ip", "customer_ip is not an IP address.",
                                  422) from None  # fmt: skip
    return client_ip(request)


def _refusal(e: HTTPException) -> PartnerApiError:
    """The shop's checkout answers in its own shape: say it in this API's."""
    if isinstance(e.detail, list):
        return PartnerApiError("checkout_refused", " ".join(map(str, e.detail)), e.status_code)
    code = str(e.detail)
    return PartnerApiError("plan_not_found" if code == "not_found" else code,
                           _REFUSED.get(code, "The checkout was refused."),
                           e.status_code)  # fmt: skip


@router.post("/checkout", response_model=None, status_code=201)
def b2c_checkout(body: B2CCheckoutIn, request: Request, who: B2CDep, db: DbDep,
                 settings: SettingsDep, mailer: MailerDep
                 ) -> dict[str, Any] | JSONResponse:  # fmt: skip
    """Make an order and its payment page: send the customer's browser to `checkout_url`. Keep
    `order_id` and `key` to look the order up."""
    # From a server every customer shares its address: only the key's own limit applies there.
    if request.headers.get("origin") and not request.app.state.store_checkout_limiter.allow(
        caller(request, who)
    ):
        raise PartnerApiError("rate_limited")
    back = _back(who, body.return_url)
    email = str(body.email).strip().lower()
    target: str | None = None
    if body.iccid is not None:
        if is_test(who):
            email = test_email(request, settings, who)
        else:
            me = signed_in(request, db, who)
            email, target = me.email, own_esim(db, me, body.iccid).id
    ip = _buyer_ip(request, body)
    shelf = _shelf(db, settings, who)
    cart = StoreCheckoutIn(
        plan_id=body.plan_id, email=email, code=body.code, country=body.country, esim=target,
        customer=body.customer, kyc=body.kyc, accept_terms=body.accept_terms,
        marketing=body.marketing,
    )  # fmt: skip
    try:
        if is_test(who):
            if not shelf.currency:
                raise HTTPException(409, "checkout_closed")
            ready = prepare_sale(db, settings, request, tenant=who.tenant, shelf=shelf, body=cart,
                                 email=email, buyer_ip=ip)  # fmt: skip
            s = ready.sale
            with sandbox_session(request) as box:
                onto = None
                if body.iccid is not None:
                    onto = next((x for x in api_sandbox.of_customer(box, who.tenant.id, email)
                                 if x.data.get("iccid") == body.iccid), None)  # fmt: skip
                    if onto is None:
                        raise PartnerApiError("not_found")
                mb = fulfilment.data_mb(ready.offer.bundle)
                o = api_sandbox.add(box, who.tenant.id, "b2c", "pending", {
                    "number": api_sandbox.number(), "email": ready.email, "plan_id": body.plan_id,
                    "plan_name": s.plan_name, "data": s.data_label,
                    "validity_days": s.validity_days, "country": s.country_iso2,
                    "price": svc.money(s.price), "discount": svc.money(s.discount),
                    "total": svc.money(s.total), "currency": s.currency, "return_url": back,
                    "data_mb": float(mb) if mb else None,
                    "data_unlimited": ready.offer.bundle.data_unlimited,
                    **({"onto": [onto.data["iccid"], onto.data["install"]]} if onto else {}),
                })  # fmt: skip
                base = (settings.public_base_url or str(request.base_url)).rstrip("/")
                return {"order_id": o.id, "key": o.access_key, "number": o.data["number"],
                        "checkout_url": f"{base}{B2C_API_PREFIX}/test-pay/{o.id}?key={o.access_key}"
                        }  # fmt: skip
        sf = db.get(Storefront, who.tenant.id)
        out = sell(
            db, settings, request, mailer, tenant=who.tenant, shelf=shelf, body=cart,
            name=(sf.display_name if sf else None) or who.tenant.name, back=back,
            can_pay=_can_pay(db, who, shelf), is_open=True, channel="b2c", buyer_ip=ip,
        )  # fmt: skip
    except HTTPException as e:
        raise _refusal(e) from None
    if isinstance(out, JSONResponse):  # turned away by a wallet; answered so its emails go out
        return error_response(
            request, PartnerApiError("plan_unavailable", wallets.UNAVAILABLE, 409)
        )
    return {k: out[k] for k in ("order_id", "key", "number", "checkout_url")}


# ---------------------------------------------------------------- an order


class B2COrder(BaseModel):
    id: str
    number: str
    environment: ApiEnvironment
    status: str  # pending, paid, failed, expired, refunded
    # Once paid: processing, identity_check, awaiting_stock, delivered or cancelled
    delivery: str | None
    email: str
    plan_name: str
    data: str | None
    validity_days: int | None
    country: str | None
    price: float
    discount: float
    total: float
    currency: str
    created_at: datetime
    checkout_url: str | None  # while pending
    iccid: str | None
    install: B2BInstall | None  # how to install the eSIM, once delivered
    usage: dict[str, Any] | None


def _same_key(ours: str, given: str) -> bool:
    return hmac.compare_digest(ours.encode(), given.encode())


def _test_out(o: ApiTestOrder) -> B2COrder:
    d, use = o.data, api_sandbox.usage(o)
    return B2COrder(
        id=o.id, number=d["number"], environment=ApiEnvironment.SANDBOX, status=o.status,
        delivery="delivered" if o.status == "paid" else None, email=d["email"],
        plan_name=d["plan_name"], data=d["data"], validity_days=d["validity_days"],
        country=d["country"], price=d["price"], discount=d["discount"], total=d["total"],
        currency=d["currency"], created_at=o.created_at, checkout_url=None,
        iccid=d.get("iccid"), install=d.get("install"),
        usage={**{k: use[k] for k in ("status", "data_mb", "data_used_mb", "activated_at",
                                      "expires_at")}, "last_used_at": None}
        if o.status == "paid" else None,
    )  # fmt: skip


_DELIVERY = {"waiting": "processing", "kyc_pending": "identity_check"}


@router.get("/orders/{order_id}", response_model=B2COrder)
def b2c_order(
    order_id: str, request: Request, who: B2CDep, db: DbDep, settings: SettingsDep,
    mailer: MailerDep, key: Annotated[str, Query(max_length=64)],
) -> B2COrder:  # fmt: skip
    """An order, by its id and its own key: paid or not, and once delivered the eSIM to install
    and how much of the plan is used."""
    if is_test(who):
        with sandbox_session(request) as box:
            t = api_sandbox.get(box, who.tenant.id, "b2c", order_id)
            if t is None or not _same_key(t.access_key, key):
                raise PartnerApiError("not_found")
            return _test_out(t)
    o = db.get(StoreOrder, order_id[:36])
    if (o is None or o.tenant_id != who.tenant.id or o.channel != "b2c"
            or not _same_key(o.access_key, key)):  # fmt: skip
        raise PartnerApiError("not_found")
    payments.sync_order(db, settings, o)
    wallets.send_alerts(db, mailer.send)
    if o.status == "paid" and o.fulfilment == "waiting":
        fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=o.id)
        db.refresh(o)
    s = db.scalar(select(CustomerService).where(CustomerService.order_id == o.id))
    sim = b2b_orders.sim_of(db, o) if o.status == "paid" else None
    how = b2b_orders.install(settings, sim) if sim is not None else None
    use = b2b_orders.plan_use(db, [s])[0] if s is not None and sim is not None else None
    return B2COrder(
        id=o.id, number=o.number, environment=ApiEnvironment.LIVE, status=o.status,
        delivery=_DELIVERY.get(o.fulfilment, o.fulfilment) if o.fulfilment else None,
        email=o.email, plan_name=o.plan_name, data=o.data_label, validity_days=o.validity_days,
        country=o.country_iso2, price=float(o.price), discount=float(o.discount),
        total=float(o.total), currency=o.currency, created_at=o.created_at,
        checkout_url=o.checkout_url if o.status == "pending" else None,
        iccid=sim.iccid if sim is not None else None,
        install=B2BInstall(**how) if how else None,
        usage={k: use[k] for k in ("status", "data_mb", "data_used_mb", "activated_at",
                                   "expires_at", "last_used_at")} if use else None,
    )  # fmt: skip


# ---------------------------------------------------------------- the pretend payment page

_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Test payment</title>
<style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f5f2;color:#1f1e1b}}
main{{width:min(24rem,calc(100vw - 2rem));background:#fff;border:1px solid #e4e2dc;
border-radius:1rem;padding:1.75rem;box-sizing:border-box}}
.tag{{display:inline-block;background:#fdf0cf;color:#7a5200;border-radius:.4rem;font-size:.8rem;
font-weight:600;padding:.15rem .5rem}}h1{{font-size:1.25rem;margin:.75rem 0 .25rem}}
.sum{{font-size:2rem;font-weight:700;margin:.5rem 0 1.25rem}}p{{color:#5f5d57;margin:0}}
button{{display:block;width:100%;padding:.75rem;border-radius:.6rem;font:inherit;font-weight:600;
cursor:pointer;margin-top:.6rem;border:1px solid #1f1e1b;background:#1f1e1b;color:#fff}}
button.no{{background:#fff;color:#1f1e1b;border-color:#cfccc4}}</style></head>
<body><main><span class="tag">Development</span><h1>{plan}</h1>
<p>Test order {number}. No money moves and no real eSIM is used.</p>
<div class="sum">{total}</div>
<form method="post"><input type="hidden" name="key" value="{key}">
<button name="result" value="paid">Pay (test)</button>
<button class="no" name="result" value="failed">Decline the card</button>
<button class="no" name="result" value="cancelled">Cancel and go back</button></form>
</main></body></html>"""


def _test_order(box: Session, order_id: str, key: str) -> ApiTestOrder:
    o = box.get(ApiTestOrder, order_id[:36])
    if o is None or o.api != "b2c" or not _same_key(o.access_key, key):
        raise HTTPException(404, "not_found")
    return o


def _return_to(o: ApiTestOrder, extra: str = "") -> str:
    url = str(o.data["return_url"])
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}order={o.id}&key={o.access_key}{extra}"


@router.get("/test-pay/{order_id}", include_in_schema=False)
def test_pay_page(
    order_id: str, request: Request, key: Annotated[str, Query(max_length=64)]
) -> Response:
    """Where a Development checkout sends the customer, in place of the payment provider."""
    with sandbox_session(request) as box:
        o = _test_order(box, order_id, key)
        if o.status != "pending":
            return RedirectResponse(_return_to(o), 303)
        d = o.data
        page = _PAGE.format(plan=escape(d["plan_name"]), number=escape(d["number"]),
                            total=f"{d['total']:.2f} {escape(d['currency'])}",
                            key=escape(o.access_key, quote=True))  # fmt: skip
        back = urlsplit(str(d["return_url"]))
    # form-action also covers the redirect after the form, so the storefront is named in it.
    csp = ("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; "
           f"frame-ancestors 'none'; form-action 'self' {back.scheme}://{back.netloc}")  # fmt: skip
    return HTMLResponse(page, headers={"Content-Security-Policy": csp,
                                       "Referrer-Policy": "no-referrer"})  # fmt: skip


@router.post("/test-pay/{order_id}", include_in_schema=False)
def test_pay(order_id: str, request: Request, key: Annotated[str, Form(max_length=64)],
             result: Annotated[str, Form(max_length=10)]) -> Response:  # fmt: skip
    with sandbox_session(request) as box:
        o = _test_order(box, order_id, key)
        if o.status == "pending":
            if result == "paid":
                iccid, install = o.data.get("onto") or api_sandbox.made_up_esim()
                o.data = {**o.data, "iccid": iccid, "install": install}
                o.status = "paid"
            elif result == "failed":
                o.status = "failed"
        return RedirectResponse(
            _return_to(o, "&cancelled=1" if o.status == "pending" else ""), 303
        )
