"""Store API: a shop's MVNO plans, subscribing, and the customer's own subscriptions.

Subscribing needs a signed-in customer (a code by email): the plan belongs to a person who can
come back to it, and the saved card and number transfers are theirs. Prices always come from the
account's plans, never from the browser.
"""

from __future__ import annotations

import hmac
from datetime import date, timedelta
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, MailerDep, SettingsDep, client_ip
from app.models import (
    Customer,
    GeoCountry,
    MvnoCatalogue,
    MvnoCharge,
    MvnoPortRequest,
    MvnoSim,
    MvnoSubscription,
)
from app.models.base import utcnow
from app.models.customer import CUSTOMER_FIELDS
from app.models.mvno import PORT_OPEN, SUBSCRIPTION_OPEN
from app.modules.storefronts.account import _accounts_on, _me
from app.modules.storefronts.public import (
    STORE_API,
    Preview,
    _limit,
    _return_url,
    _shop,
    with_resume,
)
from app.services import customer_auth as auth
from app.services import customers, mvno, mvno_ports, mvno_sims, mvno_usage, payments, wallets
from app.services import mvno_billing as billing
from app.services import storefronts as shops
from app.services.tenants import module_enabled

router = APIRouter(tags=["store"])
SHOP = f"{STORE_API}/stores/{{slug}}/mvno"
MINE = f"{STORE_API}/stores/{{slug}}/account/subscriptions"


def _bad(msg: object) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(msg)])


# ---------------------------------------------------------------- the shelf


@router.get(SHOP)
def shelf(slug: str, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """The MVNO plans on sale, with their price for each term, and what roaming costs."""
    shop = _shop(request, db, settings, slug, preview)
    tenant = shop.tenant
    book = mvno.Book(db, tenant)
    offers = mvno.shop_offers(db, tenant, book, settings.wallet_charge_test_orders)
    cat = db.get(MvnoCatalogue, tenant.id)
    if cat is None or not offers:
        return {"open": False, "plans": [], "roaming": [], "countries": {}}
    checkout = shops.checkout_info(db, shop, cat.currency)
    groups: dict[str, list[str]] = {}
    for o in offers:
        groups.setdefault(o.package.supplier_id, []).append(o.plan.id)
    roaming = []
    codes: set[str] = {c for o in offers for c in o.package.countries or []}
    if cat.show_roaming:
        for sid, ids in groups.items():
            prices = mvno.roaming_prices(db, tenant, sid, cat.currency, cat.roaming_margin, book)
            codes |= set(prices)
            if prices:
                roaming.append({"plans": ids, "rates": [
                    {"country": iso, **{k: float(v) if v is not None else None
                                        for k, v in p.items()}} for iso, p in prices.items()
                ]})  # fmt: skip
    named = select(GeoCountry.iso2, GeoCountry.name).where(GeoCountry.iso2.in_(codes))
    names = dict(db.execute(named).tuples().all())
    for g in roaming:
        g["rates"].sort(key=lambda r: names.get(r["country"], r["country"]))  # type: ignore[attr-defined]
    return {
        "open": True, "title": cat.title, "intro": cat.intro, "currency": cat.currency,
        "checkout": checkout["checkout"], "payment": checkout["payment"],
        "accounts": module_enabled(db, tenant.id, "support"),
        "forms": [f for f, on in (("esim", cat.allow_esim), ("psim", cat.allow_psim)) if on],
        "port_in": cat.allow_port_in,
        "plans": [{
            "id": o.plan.id, "name": o.plan.name, "tagline": o.plan.tagline,
            "popular": o.plan.popular, "allowance": mvno.allowance_text(facts),
            "prices": {str(t): float(p) for t, p in o.prices.items()}, **facts,
        } for o in offers for facts in (mvno.plan_facts(o.package),)],
        "roaming": roaming, "countries": names,
        "customer_form": customers.form_out(customers.settings_for(db, tenant.id), db),
    }  # fmt: skip


# ---------------------------------------------------------------- subscribing


class MvnoShopPortInFields(BaseModel):
    msisdn: str = Field(max_length=24)
    operator: str = Field(max_length=80)
    account_number: str | None = Field(None, max_length=60)
    code: str | None = Field(None, max_length=60)
    wanted_on: date | None = None


class MvnoShopAddress(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    line1: str = Field(min_length=2, max_length=160)
    line2: str | None = Field(None, max_length=160)
    city: str = Field(min_length=1, max_length=80)
    state: str | None = Field(None, max_length=80)
    postcode: str = Field(min_length=2, max_length=16)
    country: str = Field(min_length=2, max_length=2)


class MvnoShopSubscribeIn(BaseModel):
    plan_id: str = Field(max_length=36)
    term: Literal[1, 3, 6, 12]
    form: Literal["esim", "psim"] = "esim"
    auto_debit: bool = False
    port_in: MvnoShopPortInFields | None = None
    delivery: MvnoShopAddress | None = None
    customer: dict[str, Any] | None = None
    kyc: dict[str, Any] | None = None
    marketing: bool = False
    accept_terms: bool = False
    return_url: str | None = Field(None, max_length=500)


def _back(db: Session, settings: Settings, request: Request, shop: shops.Shop, c: Customer,
          raw: str | None) -> str:  # fmt: skip
    return with_resume(_return_url(settings, request, shop, raw),
                       auth.handoff(db, c, shop.tenant.id))  # fmt: skip


def _details(db: Session, settings: Settings, request: Request, shop: shops.Shop, c: Customer,
             body: MvnoShopSubscribeIn) -> None:  # fmt: skip
    """What the shop asks every customer of a full-service plan, and the identity check."""
    eff = customers.settings_for(db, shop.tenant.id)
    ip = client_ip(request)
    country = customers.visitor_country(db, settings, request.headers, ip)
    kyc = body.kyc
    done = c.kyc_status in ("approved", "submitted") and not (kyc or {}).get("document_number")
    if done and eff.kyc_for("full"):
        eff.kyc_data = eff.kyc_full = False  # their document is on file already
    known = {k: v for k in CUSTOMER_FIELDS
             if (v := getattr(c, {"country": "country_iso2"}.get(k, k), None))}  # fmt: skip
    known = {k: v.isoformat() if isinstance(v, date) else v for k, v in known.items()}
    try:
        a = customers.clean_answers(eff, "full", {**known, **(body.customer or {})}, kyc,
                                    marketing=body.marketing, terms=body.accept_terms,
                                    ip_country=country)  # fmt: skip
    except customers.CustomerError as e:
        raise _bad(e) from None
    customers.apply_answers(db, settings, c, a, ip=ip, ip_country=country)


@router.post(f"{SHOP}/subscribe", response_model=None)
def subscribe(slug: str, body: MvnoShopSubscribeIn, request: Request, db: DbDep,
              settings: SettingsDep, mailer: MailerDep,
              preview: str | None = Preview) -> dict[str, Any] | JSONResponse:  # fmt: skip
    """Make the subscription and its payment page; the browser goes to `checkout_url`. As for a
    travel plan, the cost is first held from each prepaid wallet behind the shop."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    if c.status == "blocked":
        raise HTTPException(status.HTTP_409_CONFLICT, ["This plan isn't available right now."])
    cat = db.get(MvnoCatalogue, shop.tenant.id)
    offer = next((o for o in mvno.offers(db, shop.tenant) if o.plan.id == body.plan_id), None)
    if cat is None or offer is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tg = payments.active_gateway(db, shop.tenant.id)
    if tg is None or not shops.checkout_info(db, shop, cat.currency)["checkout"]:
        raise HTTPException(status.HTTP_409_CONFLICT, "checkout_closed")
    if not (cat.allow_esim if body.form == "esim" else cat.allow_psim):
        raise _bad("This kind of SIM isn't offered. Pick the other one.")
    if body.form == "psim" and body.delivery is None:
        raise _bad("Where should we send the SIM card? Fill in the address.")
    if body.port_in is not None and not cat.allow_port_in:
        raise _bad("Bringing a number isn't offered here.")
    _details(db, settings, request, shop, c, body)
    delivery = None
    if body.form == "psim" and body.delivery is not None:
        delivery = body.delivery.model_dump()
        delivery["country"] = delivery["country"].upper()
    try:
        s, ch = billing.subscribe(db, shop.tenant, tg, c, offer, body.term, form=body.form,
                                  auto_debit=body.auto_debit, delivery=delivery)  # fmt: skip
        if body.port_in is not None:
            mvno_ports.request(db, settings, s, "in", source="portal", actor=c.email,
                               **body.port_in.model_dump())  # fmt: skip
        billing.hold(db, settings, s, ch)
        url = billing.pay_page(db, settings, s, ch,
                               _back(db, settings, request, shop, c, body.return_url))  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise _bad(e) from None
    except wallets.Refused as refused:
        db.rollback()
        wallets.note_refusal(db, refused)
        wallets.send_alerts(db, mailer.send)
        db.commit()
        # Returned, not raised, so the warning emails queued above still go out.
        return JSONResponse({"detail": [wallets.UNAVAILABLE]}, status.HTTP_409_CONFLICT)
    db.commit()  # it exists before the customer can pay
    wallets.send_alerts(db, mailer.send)
    return {"subscription_id": s.id, "key": s.access_key, "number": s.number, "checkout_url": url}


# ---------------------------------------------------------------- the customer's subscriptions


def _iso(d: Any) -> str | None:
    return d.isoformat() if d else None


def _port(p: MvnoPortRequest, settings: Settings) -> dict[str, Any]:
    live = p.status in PORT_OPEN
    return {
        "id": p.id, "kind": p.kind, "status": p.status, "msisdn": p.msisdn, "operator": p.operator,
        "scheduled_on": _iso(p.scheduled_on), "wanted_on": _iso(p.wanted_on),
        "note": p.note if p.status in ("rejected", "cancelled") else None,
        # The code to give the new operator; an incoming number's code is never shown back.
        "code": mvno_ports.code_of(settings, p) if p.kind == "out" and live else None,
        "can_cancel": p.status in ("requested", "submitted"), "created_at": _iso(p.created_at),
    }  # fmt: skip


def _out(db: Session, settings: Settings, s: MvnoSubscription) -> dict[str, Any]:
    now = utcnow()
    rules = mvno.rules_for(db, s.tenant_id)
    ch = billing.open_charge(db, s)
    end = billing.as_utc(s.period_end) if s.period_end else None
    abroad = billing.usage_waiting(db, s)
    waiting = sum((u.amount for u in abroad), 0)
    used = mvno_usage.month(db, s, now)
    due = float(ch.amount) if ch is not None else float(s.price) + float(waiting)
    ports = db.scalars(select(MvnoPortRequest).where(MvnoPortRequest.subscription_id == s.id)
                       .order_by(MvnoPortRequest.created_at.desc()).limit(5))  # fmt: skip
    bills = db.scalars(select(MvnoCharge).where(
        MvnoCharge.subscription_id == s.id, MvnoCharge.status.in_(("paid", "refunded"))
    ).order_by(MvnoCharge.paid_at.desc()).limit(24))  # fmt: skip
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    debit = billing.debits(db, s)
    left = max(0, (end - now).days + (1 if (end - now).seconds else 0)) if end and end > now else 0
    return {
        "id": s.id, "number": s.number, "status": s.status, "plan": s.plan,
        "plan_name": s.plan.get("name"), "allowance": mvno.allowance_text(s.plan), "term": s.term,
        "price": float(s.price), "currency": s.currency, "mode": s.mode, "form": s.form,
        "iccid": s.iccid, "msisdn": s.msisdn, "tracking": s.tracking,
        "started_at": _iso(s.started_at), "period_start": _iso(s.period_start),
        "period_end": _iso(s.period_end), "ended_at": _iso(s.ended_at), "days_left": left,
        "cancel_at_end": s.cancel_at_end, "auto_debit": s.auto_debit, "debits": debit,
        "card": {"brand": s.card_brand, "last4": s.card_last4, "expires": s.card_expires}
        if s.card_last4 else None,
        # The reminder shown in the account: close to the end and nobody pays by itself, or late.
        "remind": s.status in ("past_due", "suspended") or bool(
            s.status == "active" and not debit and not s.cancel_at_end and end is not None
            and left <= max(rules.remind_days)),
        "debit_on": _iso(end) if debit and s.status == "active" and end is not None
        and left <= rules.alert_days else None,
        "stops_on": _iso(end + timedelta(days=rules.grace_days))
        if end is not None and s.status == "past_due" else None,
        "due": due, "roaming_waiting": float(waiting),
        "roaming_lines": mvno_usage.roaming_lines(abroad),
        # Used of this month's allowance, from the supplier's usage files.
        "used": {
            "from": _iso(used.start), "until": _iso(used.end), "data_mb": float(used.data_mb),
            "minutes": float(used.minutes), "sms": float(used.sms),
            "last_at": _iso(used.last_used_at),
        },
        "failure": ch.failure if ch is not None and ch.attempts else None,
        "can_pay": (ch is not None and ch.kind == "final") or billing.can_renew(s),
        "can_save_card": billing.gateway_for(db, s) is not None,
        "has_codes": bool(sim and sim.secret_fields) and s.started_at is not None,
        "ports": [_port(p, settings) for p in ports],
        "bills": [{
            "number": b.number, "kind": b.kind, "status": b.status, "amount": float(b.amount),
            "roaming": float(b.roaming_amount), "currency": b.currency, "paid_at": _iso(b.paid_at),
            "period_start": _iso(b.period_start), "period_end": _iso(b.period_end),
            "method": b.method,
        } for b in bills],
    }  # fmt: skip


def _mine(db: Session, c: Customer, sub_id: str, *, lock: bool = False) -> MvnoSubscription:
    s = billing.lock(db, sub_id[:36]) if lock else db.get(MvnoSubscription, sub_id[:36])
    if s is None or s.customer_id != c.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return s


@router.get(MINE)
def mine(slug: str, request: Request, db: DbDep, settings: SettingsDep,
         preview: str | None = Preview) -> list[dict[str, Any]]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    rows = db.scalars(select(MvnoSubscription).where(
        MvnoSubscription.customer_id == c.id,
        MvnoSubscription.status.not_in(("pending_payment", "cancelled")),
    ).order_by(MvnoSubscription.created_at.desc()).limit(30))  # fmt: skip
    return [_out(db, settings, s) for s in rows]


@router.get(f"{SHOP}/return/{{sub_id}}")
def arrived(slug: str, sub_id: str, key: str, request: Request, db: DbDep, settings: SettingsDep,
            mailer: MailerDep, charge: str | None = None,
            preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """The customer is back from the payment page: look at the payment (the provider's own
    message may still be on its way) and say how it stands."""
    shop = _shop(request, db, settings, slug, preview)
    s = billing.lock(db, sub_id[:36])
    if s is None or s.tenant_id != shop.tenant.id or not hmac.compare_digest(
        s.access_key.encode(), key.encode()
    ):  # fmt: skip
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if s.setup_session:
        billing.finish_card(db, settings, s)
    ch = db.get(MvnoCharge, charge[:36]) if charge else None
    if ch is not None and ch.subscription_id == s.id:
        billing.look(db, settings, ch)
        billing.follow_up(db, settings, mailer.send, mailer.fallback_url, charge_id=ch.id)
        if (s.marks or {}).get("save_payment"):
            billing.read_paid_card(db, settings, s)
    db.commit()
    return {
        "id": s.id, "number": s.number, "status": s.status, "plan_name": s.plan.get("name"),
        "msisdn": s.msisdn, "form": s.form, "period_end": _iso(s.period_end),
        "paid": ch is not None and ch.status == "paid", "auto_debit": s.auto_debit,
        "card_saved": s.card_last4 is not None,
    }  # fmt: skip


class MvnoShopPayIn(BaseModel):
    auto_debit: bool | None = None
    return_url: str | None = Field(None, max_length=500)


@router.post(f"{MINE}/{{sub_id}}/pay")
def pay(slug: str, sub_id: str, body: MvnoShopPayIn, request: Request, db: DbDep,
        settings: SettingsDep,
        preview: str | None = Preview) -> dict[str, str]:  # fmt: skip
    """Renew now, or pay what is open."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id, lock=True)
    try:
        ch = billing.open_charge(db, s)
        if ch is None or ch.kind == "renewal":
            if not billing.can_renew(s):
                raise mvno.MvnoError("There is nothing to pay yet.")
            ch = billing.renewal(db, s)
        if body.auto_debit and not s.auto_debit and ch.kind == "renewal":
            s.auto_debit, s.auto_debit_at = True, utcnow()  # the card is saved when they pay
            billing.event(db, s, "auto_debit", "Agreed to automatic payments with the saved card.",
                          c.email)  # fmt: skip
        if s.cancel_at_end:
            billing.set_cancel(db, s, False, c.email)
        url = billing.pay_page(db, settings, s, ch,
                               _back(db, settings, request, shop, c, body.return_url))  # fmt: skip
    except mvno.MvnoError as e:
        db.commit()  # a payment found on the way stays found
        raise _bad(e) from None
    db.commit()
    return {"checkout_url": url}


class MvnoShopCardIn(BaseModel):
    return_url: str | None = Field(None, max_length=500)


@router.post(f"{MINE}/{{sub_id}}/card")
def card(slug: str, sub_id: str, body: MvnoShopCardIn, request: Request, db: DbDep,
         settings: SettingsDep,
         preview: str | None = Preview) -> dict[str, str]:  # fmt: skip
    """Save a card for automatic payments, or change it."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id, lock=True)
    try:
        url = billing.card_page(db, settings, s,
                                _back(db, settings, request, shop, c, body.return_url))  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise _bad(e) from None
    db.commit()
    return {"checkout_url": url}


class MvnoShopChangeIn(BaseModel):
    auto_debit: bool | None = None
    cancel: bool | None = None


@router.post(f"{MINE}/{{sub_id}}")
def change(slug: str, sub_id: str, body: MvnoShopChangeIn, request: Request, db: DbDep,
           settings: SettingsDep, preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Automatic payments on or off; stop at the end of the paid period, or keep going."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id, lock=True)
    try:
        if body.auto_debit is not None:
            if s.status not in SUBSCRIPTION_OPEN:
                raise mvno.MvnoError("This subscription has ended.")
            billing.set_auto_debit(db, s, body.auto_debit, c.email)
        if body.cancel is not None:
            if body.cancel and s.status in ("past_due", "suspended") and billing.just_paid(
                    db, settings, s):  # fmt: skip
                db.commit()
                raise mvno.MvnoError("Your payment just came in. Please look again.")
            billing.set_cancel(db, s, body.cancel, c.email)
    except mvno.MvnoError as e:
        db.rollback()
        raise _bad(e) from None
    db.commit()
    return _out(db, settings, s)


@router.post(f"{MINE}/{{sub_id}}/codes")
def codes(slug: str, sub_id: str, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview) -> dict[str, str]:  # fmt: skip
    """The PIN and PUK codes of the customer's own SIM (and its QR code text for an eSIM)."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id)
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is None or s.started_at is None or s.status in ("ended", "ported_out"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    billing.event(db, s, "codes", "The customer looked at the SIM's PIN and PUK codes.", c.email)
    db.commit()
    return mvno_sims.secrets_of(settings, sim)


class MvnoShopPortBody(BaseModel):
    kind: Literal["in", "out"]
    msisdn: str | None = Field(None, max_length=24)
    operator: str | None = Field(None, max_length=80)
    account_number: str | None = Field(None, max_length=60)
    code: str | None = Field(None, max_length=60)
    wanted_on: date | None = None


@router.post(f"{MINE}/{{sub_id}}/ports")
def port(slug: str, sub_id: str, body: MvnoShopPortBody, request: Request, db: DbDep,
         settings: SettingsDep, preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Bring a number in, or ask to take it to another operator."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id, lock=True)
    try:
        mvno_ports.request(db, settings, s, source="portal", actor=c.email, **body.model_dump())
    except mvno.MvnoError as e:
        db.rollback()
        raise _bad(e) from None
    db.commit()
    return _out(db, settings, s)


@router.post(f"{MINE}/{{sub_id}}/ports/{{port_id}}/cancel")
def cancel_port(slug: str, sub_id: str, port_id: str, request: Request, db: DbDep,
                settings: SettingsDep, mailer: MailerDep,
                preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    s = _mine(db, c, sub_id, lock=True)
    p = db.get(MvnoPortRequest, port_id[:36])
    if p is None or p.subscription_id != s.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    try:
        if p.status not in ("requested", "submitted"):
            raise mvno.MvnoError("It's too late to stop this here. Please contact us.")
        mvno_ports.move(db, settings, mailer.send, p, s, "cancelled", actor=c.email,
                        base_url=mailer.fallback_url)  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise _bad(e) from None
    db.commit()
    return _out(db, settings, s)
