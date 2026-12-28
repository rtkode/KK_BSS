"""Store API: the customer area of a shop (sign in with email and a code, see your eSIMs, plans
and orders, get your eSIM emailed again, help, and the token wallet when the shop has tokens:
balance, history, buying tokens). Needs the account's Customers module.

The session token is sent as `Authorization: Bearer <token>`; see services/customer_auth.
"""

from __future__ import annotations

import hashlib
import hmac
import html
import secrets
from datetime import datetime
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import or_, select

from app.core.config import Settings
from app.core.deps import DbDep, MailerDep, SettingsDep, client_ip
from app.models import (
    Branding,
    Customer,
    CustomerService,
    CustomerWalletEntry,
    StoreOrder,
    TokenSettings,
    TokenTopUp,
)
from app.models.base import utcnow
from app.services import catalogues as cat
from app.services import customer_auth as auth
from app.services import customers, fulfilment, payments, rating, tokens
from app.services import storefronts as svc
from app.services.tenants import module_enabled

from .public import STORE_API, Preview, _limit, _return_url, _shop, with_resume

router = APIRouter(tags=["store"])
BASE = f"{STORE_API}/stores/{{slug}}/account"


class CodeIn(BaseModel):
    email: EmailStr


class VerifyIn(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=12)
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)


class ProfileIn(BaseModel):
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    marketing_opt_in: bool | None = None


def _accounts_on(db: Any, shop: svc.Shop) -> None:
    if not module_enabled(db, shop.tenant.id, "support"):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "accounts_off")


def _token(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    return h[7:].strip() or None if h.lower().startswith("bearer ") else None


def _me(request: Request, db: Any, shop: svc.Shop) -> Customer:
    c = auth.current(db, shop.tenant.id, _token(request))
    if c is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "signed_out")
    return c


def _num(v: Decimal | None) -> float | None:
    return float(v) if v is not None else None


def _profile(c: Customer) -> dict[str, Any]:
    return {
        "email": c.email, "first_name": c.first_name, "last_name": c.last_name, "phone": c.phone,
        "name": c.full_name, "marketing_opt_in": c.marketing_opt_in,
        "kyc_status": c.kyc_status, "since": c.created_at.isoformat() if c.created_at else None,
    }  # fmt: skip


def _days_left(s: CustomerService) -> int | None:
    if s.expires_at is None:
        return None
    return max(0, (s.expires_at - utcnow()).days)


def _service(s: CustomerService, numbers: dict[str, str],
             used: rating.PlanUsage | None = None) -> dict[str, Any]:  # fmt: skip
    """`used`: from the supplier's usage files; none read yet leaves the figures empty."""
    seen = used if used is not None and used.records else None
    return {
        "id": s.id, "plan_name": s.plan_name, "service": s.service, "status": s.status,
        "status_note": s.status_note if s.status in ("pending_kyc", "awaiting_stock") else None,
        "iccid": s.iccid, "data_mb": _num(s.data_mb),
        "data_unlimited": s.data_unlimited,
        "data_used_mb": float(seen.mb) if seen else _num(s.data_used_mb),
        "voice_used_minutes": float(seen.minutes) if seen else None,
        "sms_used": float(seen.sms) if seen else None,
        "last_used_at": _iso(seen.last_used_at) if seen else None,
        "voice_minutes": s.voice_minutes, "sms_count": s.sms_count,
        "validity_days": s.validity_days, "countries": len(s.countries or []),
        "issued_at": _iso(s.issued_at), "activated_at": _iso(s.activated_at),
        "expires_at": _iso(s.expires_at), "days_left": _days_left(s),
        "order_number": numbers.get(s.order_id or ""),
        "billing_type": s.billing_type, "renews_at": _iso(s.renews_at),
        "can_resend": bool(s.sim_id) and s.status in ("ready", "active", "suspended"),
    }  # fmt: skip


def _iso(d: datetime | None) -> str | None:
    return d.isoformat() if d else None


def _order(o: StoreOrder) -> dict[str, Any]:
    return {
        "id": o.id, "key": o.access_key, "number": o.number, "status": o.status,
        "fulfilment": o.fulfilment, "plan_name": o.plan_name, "data": o.data_label,
        "validity_days": o.validity_days, "total": _num(o.total), "currency": o.currency,
        "promo_code": o.promo_code, "mode": o.mode, "created_at": _iso(o.created_at),
        "paid_at": _iso(o.paid_at),
        "paid_with": tokens.paid_with(o), "tokens": _num(o.tokens),
        "card_amount": float(tokens.card_part(o)),
    }  # fmt: skip


def _account(db: Any, shop: svc.Shop, c: Customer, settings: Settings) -> dict[str, Any]:
    orders = list(db.scalars(
        select(StoreOrder).where(
            StoreOrder.tenant_id == shop.tenant.id,
            or_(StoreOrder.customer_id == c.id, StoreOrder.email == c.email),
            StoreOrder.status.in_(("paid", "refunded", "pending")),
            StoreOrder.channel != "b2b",  # its price is what the account pays, not the customer
        ).order_by(StoreOrder.created_at.desc()).limit(100)
    ))  # fmt: skip
    numbers = {o.id: o.number for o in orders}
    services = sorted(c.services, key=lambda s: s.created_at, reverse=True)
    used = {u.service_id: u for u in rating.customer_usage(db, c.id)}
    br = db.get(Branding, shop.tenant.id)
    return {
        "customer": _profile(c),
        "services": [_service(s, numbers, used.get(s.id)) for s in services],
        "orders": [_order(o) for o in orders if o.status != "pending" or o.customer_id == c.id],
        "help": {
            "shop_name": shop.storefront.display_name or shop.tenant.name,
            "support_email": br.support_email if br else None,
        },
        # The customer's token wallet, when the shop has tokens (else null).
        "wallet": _wallet(db, shop, c, settings, entries=5),
    }


def _tokens(db: Any, shop: svc.Shop) -> TokenSettings | None:
    card = cat.active_rate_card(db, shop.tenant.id)
    return tokens.active(db, shop.tenant.id, card.currency if card else None)


def _receipt_key(settings: Settings, top_up_id: str) -> str:
    """Opens a top-up's receipt without a sign-in (a link the customer can print or keep)."""
    secret = settings.app_secret_key.get_secret_value().encode()
    msg = f"top-up-receipt:{top_up_id}".encode()
    return hmac.new(secret, msg, hashlib.sha256).hexdigest()[:32]


def _receipt_url(shop: svc.Shop, settings: Settings, top_up_id: str) -> str:
    slug = shop.tenant.slug
    key = _receipt_key(settings, top_up_id)
    return f"{STORE_API}/stores/{slug}/account/wallet/top-ups/{top_up_id}/receipt?key={key}"


def _entry(e: CustomerWalletEntry, shop: svc.Shop, settings: Settings) -> dict[str, Any]:
    receipt = (_receipt_url(shop, settings, e.top_up_id)
               if e.kind == "top_up" and e.top_up_id else None)  # fmt: skip
    return {
        "id": e.id, "kind": e.kind, "tokens": float(e.tokens),
        "balance_after": float(e.balance_after), "amount": _num(e.amount),
        "currency": e.currency, "reference": e.reference, "description": e.description,
        "mode": e.mode, "created_at": _iso(e.created_at), "receipt_url": receipt,
    }  # fmt: skip


def _wallet(db: Any, shop: svc.Shop, c: Customer, settings: Settings, *, entries: int = 25,
            before: int | None = None) -> dict[str, Any] | None:  # fmt: skip
    ts = _tokens(db, shop)
    if ts is None:
        return None
    w = tokens.wallet_of(db, c.id)
    q = select(CustomerWalletEntry).where(CustomerWalletEntry.customer_id == c.id)
    if before:
        q = q.where(CustomerWalletEntry.id < before)
    rows = list(db.scalars(q.order_by(CustomerWalletEntry.id.desc()).limit(entries + 1)))
    balance = tokens.q2(w.balance) if w else tokens.ZERO
    free = tokens.available(db, w)
    return {
        "balance": float(balance), "value": float(tokens.to_money(ts, balance)),
        # Held for a card payment the customer is making now (wallet + card), and what is
        # free to spend.
        "held": float(balance - free), "available": float(free),
        "currency": ts.currency, "topped_up": float(w.topped_up) if w else 0.0,
        "spent": float(w.spent) if w else 0.0, "frozen": bool(w and w.frozen),
        "entries": [_entry(e, shop, settings) for e in rows[:entries]], "more": len(rows) > entries,
        "token": tokens.shop_info(ts, f"{STORE_API}/stores/{shop.tenant.slug}"),
    }  # fmt: skip


@router.post(f"{BASE}/code")
def send_code(slug: str, body: CodeIn, request: Request, db: DbDep, settings: SettingsDep,
              mailer: MailerDep, preview: str | None = Preview) -> dict[str, bool]:  # fmt: skip
    """Email a sign-in code. Always answers "sent", so it can't be used to find out who buys."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    code = auth.request_code(db, settings, shop.tenant.id, str(body.email), client_ip(request))
    if code is not None:
        name = shop.storefront.display_name or shop.tenant.name
        to = auth.normal_email(str(body.email))
        values = {"shop_name": name, "code": code, "minutes": str(auth.CODE_MINUTES), "email": to}
        mailer.send(shop.tenant.id, "customer_login_code", [(to, "")], values)
    db.commit()
    return {"sent": True}


@router.post(f"{BASE}/verify")
def verify(slug: str, body: VerifyIn, request: Request, db: DbDep, settings: SettingsDep,
           preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Sign in with the code (the first time also creates the customer)."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    try:
        r = auth.verify(
            db, settings, shop.tenant.id, str(body.email), body.code,
            first_name=body.first_name, last_name=body.last_name, ip=client_ip(request),
            user_agent=request.headers.get("user-agent"),
        )  # fmt: skip
    except auth.AuthError as e:
        db.commit()  # keep the counted wrong try
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(e)) from None
    db.commit()
    return {"token": r.token, "created": r.created, **_account(db, shop, r.customer, settings)}


class ResumeIn(BaseModel):
    key: str = Field(min_length=10, max_length=100)


@router.post(f"{BASE}/resume")
def resume(slug: str, body: ResumeIn, request: Request, db: DbDep, settings: SettingsDep,
           preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Back from the payment page: the one-time key in the address signs the customer in."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    r = auth.resume(db, shop.tenant.id, body.key, ip=client_ip(request),
                    user_agent=request.headers.get("user-agent"))  # fmt: skip
    db.commit()
    if r is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "signed_out")
    return {"token": r.token, "created": False, **_account(db, shop, r.customer, settings)}


@router.get(BASE)
def account(slug: str, request: Request, db: DbDep, settings: SettingsDep,
            preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """The signed-in customer's details, eSIMs and plans, orders, and where to get help."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    fulfilment.refresh_expired(db, [shop.tenant.id])
    out = _account(db, shop, c, settings)
    db.commit()
    return out


@router.put(BASE)
def update_profile(slug: str, body: ProfileIn, request: Request, db: DbDep, settings: SettingsDep,
                   preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    data = body.model_dump(exclude_unset=True)
    if data.get("phone") and not customers._PHONE.match(data["phone"].strip()):
        msg = "Phone: use digits, with the country code (+44 7700 900123)."
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, msg)
    for k, v in data.items():
        setattr(c, k, (v.strip() or None) if isinstance(v, str) else v)
    db.commit()
    return _account(db, shop, c, settings)


@router.post(f"{BASE}/services/{{service_id}}/resend")
def resend(slug: str, service_id: str, request: Request, db: DbDep, settings: SettingsDep,
           mailer: MailerDep, preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Email this eSIM's QR code again, to the customer's own address only."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    s = db.get(CustomerService, service_id)
    if s is None or s.customer_id != c.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if not (s.sim_id and s.status in ("ready", "active", "suspended")):
        raise HTTPException(status.HTTP_409_CONFLICT, "This plan has no eSIM to send yet.")
    try:
        fulfilment.send_esim(db, settings, mailer.send, s, c, fulfilment._order_of(db, s),
                             how_to=False)  # fmt: skip
    except fulfilment.FulfilmentError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from None
    db.commit()
    return {"ok": True, "message": f"We've emailed your eSIM to {c.email}."}


@router.post(f"{BASE}/sign-out")
def sign_out(slug: str, request: Request, db: DbDep, settings: SettingsDep,
             preview: str | None = Preview) -> dict[str, bool]:  # fmt: skip
    _shop(request, db, settings, slug, preview)
    auth.sign_out(db, _token(request))
    db.commit()
    return {"ok": True}


# ---------------------------------------------------------------- the token wallet


class WalletTopUpIn(BaseModel):
    # One of the shop's packs (its token count), or a number of tokens of the customer's own.
    pack: float | None = Field(default=None, gt=0, le=1_000_000)
    tokens: float | None = Field(default=None, gt=0, le=1_000_000)
    return_url: str | None = Field(default=None, max_length=2000)


def _top_up(t: TokenTopUp) -> dict[str, Any]:
    return {
        "id": t.id, "number": t.number, "status": t.status, "tokens": float(t.tokens),
        "bonus": float(t.bonus), "amount": float(t.amount), "currency": t.currency,
        "mode": t.mode, "created_at": _iso(t.created_at), "paid_at": _iso(t.paid_at),
        "checkout_url": t.checkout_url if t.status == "pending" else None,
    }  # fmt: skip


def _tokens_or_404(db: Any, shop: svc.Shop) -> TokenSettings:
    ts = _tokens(db, shop)
    if ts is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "tokens_off")
    return ts


@router.get(f"{BASE}/wallet")
def wallet(slug: str, request: Request, db: DbDep, settings: SettingsDep,
           before: int | None = None, preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """The customer's token wallet and its history, newest first (`before`: the next page)."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    _tokens_or_404(db, shop)
    out = _wallet(db, shop, c, settings, entries=25, before=before)
    db.commit()
    assert out is not None
    return out


@router.post(f"{BASE}/wallet/top-ups")
def top_up(slug: str, body: WalletTopUpIn, request: Request, db: DbDep, settings: SettingsDep,
           preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """Buy tokens: the top-up and its payment page (the browser goes to `checkout_url`, then
    comes back to `return_url?topup=<id>`). The tokens arrive once the payment succeeds."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    _limit(request, "checkout")
    c = _me(request, db, shop)
    ts = _tokens_or_404(db, shop)
    info = svc.checkout_info(db, shop, ts.currency)
    tg = payments.active_gateway(db, shop.tenant.id)
    if not info["checkout"] or tg is None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["Online payment isn't open right now."])
    try:
        choice = tokens.choose(ts, tokens.wallet_of(db, c.id), pack=body.pack, tokens=body.tokens)
        t = tokens.start_top_up(
            db, settings, shop.tenant, tg, c, ts, choice,
            shop.storefront.display_name or shop.tenant.name,
            with_resume(_return_url(settings, request, shop, body.return_url),
                        auth.handoff(db, c, shop.tenant.id)),
            lambda g: payments.read_secrets(settings, g).get("secret_key", ""),
        )  # fmt: skip
    except tokens.TokenError as e:
        db.commit()  # keep a top-up that failed at the provider, for the record
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from None
    db.commit()
    return _top_up(t)


RECEIPT_CSP = ("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; "
               "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")  # fmt: skip


@router.get(f"{BASE}/wallet/top-ups/{{top_up_id}}/receipt", response_class=HTMLResponse)
def top_up_receipt(
    slug: str,
    top_up_id: str,
    key: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    preview: str | None = Preview,
) -> HTMLResponse:
    """A paid top-up's receipt: a page to print or save as PDF. Opened with the key from the
    wallet history (no sign-in: the link is the customer's own)."""
    shop = _shop(request, db, settings, slug, preview)
    t = db.get(TokenTopUp, top_up_id[:36])
    good = hmac.compare_digest(key.encode(), _receipt_key(settings, top_up_id[:36]).encode())
    if (t is None or not good or t.tenant_id != shop.tenant.id
            or t.status not in ("paid", "refunded")):  # fmt: skip
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    c = db.get(Customer, t.customer_id)
    ts = _tokens(db, shop)
    name, symbol = (ts.name, ts.symbol) if ts else ("Tokens", "")
    shop_name = shop.storefront.display_name or shop.tenant.name
    e = html.escape

    def amt(v: Decimal | float) -> str:
        return f"{t.currency} {Decimal(str(v)):,.2f}"

    paid = t.paid_at or t.created_at
    when = paid.strftime("%d %b %Y, %H:%M UTC") if paid else ""
    who = (c.full_name or "") if c else ""
    rows = [(f"{tokens.num(t.tokens)} {symbol} {name}", amt(t.amount))]
    if t.bonus > 0:
        rows.append((f"Bonus: {tokens.num(t.bonus)} {symbol} free", amt(0)))
    lines = "".join(f"<tr><td>{e(a)}</td><td class=r>{e(b)}</td></tr>" for a, b in rows)
    status_note = ("<p class=note>This top-up was refunded.</p>" if t.status == "refunded"
                   else "")  # fmt: skip
    test = "<span class=tag>Test payment</span>" if t.mode == "test" else ""
    nonce = secrets.token_urlsafe(16)
    page = f"""<!doctype html><html lang=en><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>Receipt {e(t.number)} · {e(shop_name)}</title><style>
body{{margin:0;background:#f4f5f7;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,
Roboto,sans-serif;color:#1d1d1f}}
.w{{max-width:560px;margin:40px auto;background:#fff;border-radius:16px;padding:36px 40px;
box-shadow:0 10px 30px rgba(0,0,0,.06)}}
h1{{font-size:26px;margin:0 0 2px}} .m{{color:#6e6e73;margin:0}}
.top{{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;
border-bottom:1px solid #e5e5ea;padding-bottom:20px;margin-bottom:20px}}
.shop{{font-weight:700;font-size:17px}} .ok{{display:inline-block;background:#e7f6ec;color:#1b7f3b;
border-radius:99px;padding:3px 12px;font-weight:600;font-size:13px;margin-top:6px}}
.tag{{display:inline-block;background:#fff4d6;color:#8a5a00;border-radius:99px;padding:3px 10px;
font-size:12px;margin-left:6px}}
dl{{display:grid;grid-template-columns:auto 1fr;gap:6px 18px;margin:0 0 22px}}
dt{{color:#6e6e73}} dd{{margin:0}}
table{{width:100%;border-collapse:collapse}} td{{padding:10px 0;border-bottom:1px solid #f0f0f3}}
.r{{text-align:right}} .tot td{{border:0;font-weight:700;font-size:18px;padding-top:16px}}
.note{{background:#fff3e0;color:#8a4b00;border-radius:10px;padding:10px 14px}}
.f{{color:#6e6e73;font-size:13px;margin-top:26px}}
button{{margin-top:22px;background:#1d1d1f;color:#fff;border:0;border-radius:10px;
padding:11px 20px;font:inherit;font-weight:600;cursor:pointer}}
@media print{{body{{background:#fff}} .w{{box-shadow:none;margin:0 auto}} button{{display:none}}}}
</style></head><body><div class=w>
<div class=top><div><h1>Receipt</h1><p class=m>Top-up {e(t.number)}</p>
<span class=ok>{"Refunded" if t.status == "refunded" else "Paid"}</span>{test}</div>
<div class=r><div class=shop>{e(shop_name)}</div><p class=m>{e(when)}</p></div></div>
<dl><dt>Billed to</dt><dd>{e(who)}{"<br>" if who else ""}{e(c.email if c else "")}</dd>
<dt>Paid with</dt><dd>Card</dd>
<dt>Added to wallet</dt><dd>{e(tokens.num(t.tokens + t.bonus))} {e(symbol)}</dd></dl>
<table>{lines}<tr class=tot><td>Total paid</td><td class=r>{e(amt(t.amount))}</td></tr></table>
{status_note}
<p class=f>{e(name)} are kept in your {e(shop_name)} wallet and can be used to pay for plans.
Keep this receipt for your records.</p>
<button type=button id=print>Print or save as PDF</button>
</div><script nonce="{nonce}">
document.getElementById("print").onclick=()=>window.print()</script></body></html>"""
    return HTMLResponse(page, headers={
        "Content-Security-Policy": RECEIPT_CSP.format(nonce=nonce),
        "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    })  # fmt: skip


@router.get(f"{BASE}/wallet/top-ups/{{top_up_id}}")
def top_up_status(
    slug: str,
    top_up_id: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    preview: str | None = Preview,
) -> dict[str, Any]:
    """A top-up, for the customer coming back from the payment page."""
    shop = _shop(request, db, settings, slug, preview)
    _accounts_on(db, shop)
    c = _me(request, db, shop)
    t = db.get(TokenTopUp, top_up_id[:36])
    if t is None or t.customer_id != c.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tokens.sync(db, settings, t, lambda g: payments.read_secrets(settings, g).get("secret_key"))
    db.commit()
    out = _top_up(t)
    w = tokens.wallet_of(db, c.id)
    out["balance"] = float(w.balance) if w else 0.0
    out["receipt_url"] = (_receipt_url(shop, settings, t.id)
                          if t.status in ("paid", "refunded") else None)  # fmt: skip
    return out
