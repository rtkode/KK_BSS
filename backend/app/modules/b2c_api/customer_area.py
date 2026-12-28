"""The B2C API's signed-in part: a customer of the storefront, their orders and their eSIMs.

The B2C key can sit in a web page, so it never opens a customer's data by itself: knowing an
ICCID or an email isn't enough. The customer proves the email is theirs with an emailed code,
as in the hosted shop (services/customer_auth), and the token that gives is sent as
`Authorization: Bearer` beside the key. It opens that customer's own data only.

Development: no email is sent, the code is always TEST_CODE, and the customers are the ones
who placed test orders.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, MailerDep, SettingsDep, client_ip
from app.models import (
    ApiTestOrder,
    Customer,
    CustomerService,
    SimCard,
    Storefront,
    StoreOrder,
)
from app.models.base import utcnow
from app.modules.partner_api.router import (
    B2BInstall,
    PartnerApiError,
    PartnerContext,
    sandbox_session,
)
from app.services import api_sandbox, b2b_orders, customers, fulfilment
from app.services import customer_auth as auth
from app.services.tenants import module_enabled

from .access import (
    B2C_API_PREFIX,
    B2CDep,
    bearer,
    caller,
    is_test,
    own_esim,
    own_esims,
    signed_in,
    test_email,
    test_token,
)

router = APIRouter(prefix=B2C_API_PREFIX, tags=["b2c api"])

TEST_CODE = "123456"


class CodeIn(BaseModel):
    email: EmailStr


class CodeSent(BaseModel):
    sent: bool
    test_code: str | None = None  # Development only: nothing is emailed


class VerifyIn(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=12)
    first_name: str | None = Field(default=None, max_length=80)
    last_name: str | None = Field(default=None, max_length=80)


class CustomerIn(BaseModel):
    first_name: str | None = Field(default=None, max_length=80)
    last_name: str | None = Field(default=None, max_length=80)
    phone: str | None = Field(default=None, max_length=20)
    marketing_opt_in: bool | None = None


class B2CCustomer(BaseModel):
    email: str
    first_name: str | None
    last_name: str | None
    phone: str | None
    marketing_opt_in: bool
    identity_check: str  # none, pending, approved or rejected


class B2CSignedIn(BaseModel):
    token: str
    created: bool  # a new customer
    customer: B2CCustomer


class B2COrderRow(BaseModel):
    id: str
    key: str | None  # opens GET /orders/{id}; null for an order made in the hosted shop
    number: str
    status: str
    plan_name: str
    data: str | None
    validity_days: int | None
    total: float
    currency: str
    created_at: datetime


class B2CPlanUse(BaseModel):
    id: str
    order_number: str | None
    plan_name: str
    status: str  # ready (not started), active, suspended, expired
    data_mb: float | None  # null for unlimited data
    data_unlimited: bool
    data_used_mb: float | None  # null until the network has reported any use
    validity_days: int | None
    activated_at: datetime | None
    expires_at: datetime | None
    last_used_at: datetime | None


class B2CEsim(BaseModel):
    iccid: str
    status: str
    install: B2BInstall | None
    plans: list[B2CPlanUse]
    customer: B2CCustomer


# ---------------------------------------------------------------- who is signed in


def _accounts_on(db: Session, who: PartnerContext) -> None:
    if not module_enabled(db, who.tenant.id, "support"):
        raise PartnerApiError(
            "customers_off", "Customer accounts aren't switched on for this account.", 403
        )


def _customer(c: Customer) -> B2CCustomer:
    return B2CCustomer(
        email=c.email, first_name=c.first_name, last_name=c.last_name, phone=c.phone,
        marketing_opt_in=c.marketing_opt_in, identity_check=c.kyc_status,
    )  # fmt: skip


def _test_customer(box: Session, who: PartnerContext, email: str) -> B2CCustomer:
    return B2CCustomer(
        email=email, marketing_opt_in=False, identity_check="none",
        **{"first_name": None, "last_name": None, "phone": None,
           **api_sandbox.profile(box, who.tenant.id, email)},
    )  # fmt: skip


def _phone_ok(phone: str | None) -> None:
    if phone and phone.strip() and not customers._PHONE.match(phone.strip()):
        raise PartnerApiError("invalid_phone", "Phone: use digits, with the country code"
                              " (+44 7700 900123).", 422)  # fmt: skip


# ---------------------------------------------------------------- signing in


@router.post("/customer/code", response_model=CodeSent, response_model_exclude_none=True)
def b2c_code(body: CodeIn, request: Request, who: B2CDep, db: DbDep, settings: SettingsDep,
             mailer: MailerDep) -> CodeSent:  # fmt: skip
    """Email the customer a sign-in code. Always answers "sent", so it can't be used to find out
    who buys here."""
    _accounts_on(db, who)
    _slow_down(request, who)
    if is_test(who):
        return CodeSent(sent=True, test_code=TEST_CODE)
    code = auth.request_code(db, settings, who.tenant.id, str(body.email), client_ip(request))
    if code is not None:
        sf = db.get(Storefront, who.tenant.id)
        to = auth.normal_email(str(body.email))
        mailer.send(who.tenant.id, "customer_login_code", [(to, "")], {
            "shop_name": (sf.display_name if sf else None) or who.tenant.name,
            "code": code, "minutes": str(auth.CODE_MINUTES), "email": to,
        })  # fmt: skip
    db.commit()
    return CodeSent(sent=True)


def _slow_down(request: Request, who: PartnerContext) -> None:
    """A visitor in a browser gets a few tries a minute. The storefront's own server shares one
    address between its customers, so it gets more; each email has its own limit either way."""
    lim = request.app.state.store_checkout_limiter
    ok, _ = lim.take(
        f"signin:{caller(request, who)}", None if request.headers.get("origin") else 60
    )
    if not ok:
        raise PartnerApiError("rate_limited")


@router.post("/customer/verify", response_model=B2CSignedIn)
def b2c_verify(body: VerifyIn, request: Request, who: B2CDep, db: DbDep,
               settings: SettingsDep) -> B2CSignedIn:  # fmt: skip
    """Sign the customer in with the code. The first time also creates the customer."""
    _accounts_on(db, who)
    _slow_down(request, who)
    if is_test(who):
        if body.code.strip() != TEST_CODE:
            raise PartnerApiError("wrong_code", f"In Development the code is {TEST_CODE}.", 422)
        email = auth.normal_email(str(body.email))
        with sandbox_session(request) as box:
            new = {"first_name": body.first_name, "last_name": body.last_name}
            created = api_sandbox.save_profile(
                box, who.tenant.id, email, {k: v.strip() for k, v in new.items() if v}
            )
            return B2CSignedIn(token=test_token(settings, who, email), created=created,
                               customer=_test_customer(box, who, email))  # fmt: skip
    try:
        r = auth.verify(
            db, settings, who.tenant.id, str(body.email), body.code,
            first_name=body.first_name, last_name=body.last_name, ip=client_ip(request),
            user_agent=request.headers.get("user-agent"),
        )  # fmt: skip
    except auth.AuthError as e:
        db.commit()  # keep the counted wrong try
        raise PartnerApiError("wrong_code", str(e), 422) from None
    db.commit()
    return B2CSignedIn(token=r.token, created=r.created, customer=_customer(r.customer))


@router.post("/customer/sign-out")
def b2c_sign_out(request: Request, who: B2CDep, db: DbDep) -> dict[str, bool]:
    """End the customer's session. (A Development token has none to end: forget it.)"""
    if not is_test(who) and auth.current(db, who.tenant.id, bearer(request)) is not None:
        auth.sign_out(db, bearer(request))
        db.commit()
    return {"ok": True}


@router.get("/customer", response_model=B2CCustomer)
def b2c_customer(request: Request, who: B2CDep, db: DbDep, settings: SettingsDep) -> B2CCustomer:
    """The signed-in customer's details."""
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            return _test_customer(box, who, email)
    return _customer(signed_in(request, db, who))


@router.put("/customer", response_model=B2CCustomer)
def b2c_customer_update(body: CustomerIn, request: Request, who: B2CDep, db: DbDep,
                        settings: SettingsDep) -> B2CCustomer:  # fmt: skip
    """Change the customer's details. Only the fields sent change; the email stays."""
    sent = body.model_dump(exclude_unset=True)
    if sent.get("marketing_opt_in", False) is None:
        del sent["marketing_opt_in"]
    new = {k: (v.strip() or None) if isinstance(v, str) else v for k, v in sent.items()}
    if is_test(who):
        email = test_email(request, settings, who)
        _phone_ok(body.phone)
        with sandbox_session(request) as box:
            api_sandbox.save_profile(box, who.tenant.id, email, new)
            return _test_customer(box, who, email)
    c = signed_in(request, db, who)
    _phone_ok(body.phone)
    for k, v in new.items():
        setattr(c, k, v)
    db.commit()
    return _customer(c)


# ---------------------------------------------------------------- orders and eSIMs


@router.get("/customer/orders", response_model=list[B2COrderRow])
def b2c_customer_orders(request: Request, who: B2CDep, db: DbDep,
                        settings: SettingsDep) -> list[B2COrderRow]:  # fmt: skip
    """The customer's orders, newest first (the last 100)."""
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            return [B2COrderRow(
                id=o.id, key=o.access_key, status=o.status, created_at=o.created_at,
                **{k: o.data[k] for k in ("number", "plan_name", "data", "validity_days",
                                          "total", "currency")},
            ) for o in api_sandbox.of_customer(box, who.tenant.id, email)][:100]  # fmt: skip
    c = signed_in(request, db, who)
    rows = db.scalars(
        select(StoreOrder).where(
            StoreOrder.tenant_id == who.tenant.id,
            or_(StoreOrder.customer_id == c.id, StoreOrder.email == c.email),
            StoreOrder.channel != "b2b",  # its price is what the account pays, not the customer
        ).order_by(StoreOrder.created_at.desc()).limit(100)
    )  # fmt: skip
    return [B2COrderRow(
        id=o.id, key=o.access_key if o.channel == "b2c" else None, number=o.number,
        status=o.status, plan_name=o.plan_name, data=o.data_label,
        validity_days=o.validity_days, total=float(o.total), currency=o.currency,
        created_at=o.created_at,
    ) for o in rows]  # fmt: skip


def _esim(db: Session, settings: Settings, c: Customer, sim: SimCard) -> B2CEsim:
    plans = fulfilment.plans_on(db, sim.id)
    return B2CEsim(
        iccid=sim.iccid, status=sim.status, customer=_customer(c),
        install=(B2BInstall(**how) if (how := b2b_orders.install(settings, sim)) else None),
        plans=[B2CPlanUse(id=s.id, data_unlimited=s.data_unlimited, **use)
               for s, use in zip(plans, b2b_orders.plan_use(db, plans), strict=True)],
    )  # fmt: skip


def _test_plan(o: ApiTestOrder) -> B2CPlanUse:
    return B2CPlanUse(id=o.id, order_number=o.data["number"], plan_name=o.data["plan_name"],
                      validity_days=o.data["validity_days"], last_used_at=None,
                      **api_sandbox.usage(o))  # fmt: skip


def _test_esims(box: Session, who: PartnerContext, email: str,
                iccid: str | None = None) -> list[B2CEsim]:  # fmt: skip
    me = _test_customer(box, who, email)
    out: dict[str, B2CEsim] = {}
    for o in reversed(api_sandbox.of_customer(box, who.tenant.id, email)):
        n = o.data.get("iccid")
        if o.status != "paid" or not n or (iccid is not None and n != iccid):
            continue
        if n not in out:
            out[n] = B2CEsim(iccid=n, status="assigned", install=o.data["install"], plans=[],
                             customer=me)  # fmt: skip
        out[n].plans.append(_test_plan(o))
        if out[n].plans[-1].status == "active":
            out[n].status = "active"
    return list(out.values())[::-1]


@router.get("/esims", response_model=list[B2CEsim])
def b2c_esims(request: Request, who: B2CDep, db: DbDep, settings: SettingsDep) -> list[B2CEsim]:
    """The customer's eSIMs, each with its plans and their usage."""
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            return _test_esims(box, who, email)
    c = signed_in(request, db, who)
    fulfilment.refresh_expired(db, [who.tenant.id])
    db.commit()
    return [_esim(db, settings, c, sim) for sim in own_esims(db, c)]


@router.get("/esims/{iccid}", response_model=B2CEsim)
def b2c_esim(iccid: str, request: Request, who: B2CDep, db: DbDep,
             settings: SettingsDep) -> B2CEsim:  # fmt: skip
    """One of the customer's eSIMs by ICCID: status, how to install it, each plan's usage and
    dates, and the customer's details."""
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            return _one(_test_esims(box, who, email, iccid))
    c = signed_in(request, db, who)
    fulfilment.refresh_expired(db, [who.tenant.id])
    db.commit()
    return _esim(db, settings, c, own_esim(db, c, iccid))


def _one(found: list[B2CEsim]) -> B2CEsim:
    if not found:
        raise PartnerApiError("not_found")
    return found[0]


@router.post("/esims/{iccid}/plans/{plan_id}/activate", response_model=B2CEsim)
def b2c_activate(iccid: str, plan_id: str, request: Request, who: B2CDep, db: DbDep,
                 settings: SettingsDep) -> B2CEsim:  # fmt: skip
    """Start a plan that is ready: its days count from now. Starting it again changes nothing."""
    refused = PartnerApiError("cannot_activate", "Only a plan that is ready can be started.", 409)
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            o = box.get(ApiTestOrder, plan_id[:36], with_for_update=True)
            if (o is None or o.tenant_id != who.tenant.id or o.api != "b2c"
                    or o.data.get("email") != email or o.data.get("iccid") != iccid):  # fmt: skip
                raise PartnerApiError("not_found")
            now = api_sandbox.usage(o)["status"]
            if now == "expired":
                raise refused
            if now == "ready":
                o.data = {**o.data, "activated_at": utcnow().isoformat()}
                box.flush()
            return _one(_test_esims(box, who, email, iccid))
    c = signed_in(request, db, who)
    sim = own_esim(db, c, iccid)
    s = db.get(CustomerService, plan_id[:36], with_for_update=True)
    if s is None or s.customer_id != c.id or s.sim_id != sim.id:
        raise PartnerApiError("not_found")
    if s.status == "ready":
        fulfilment.set_status(db, s, "active", None, "customer (B2C API)")
    elif s.status != "active":
        raise refused
    db.commit()
    return _esim(db, settings, c, sim)


@router.post("/esims/{iccid}/resend")
def b2c_resend(iccid: str, request: Request, who: B2CDep, db: DbDep, settings: SettingsDep,
               mailer: MailerDep) -> dict[str, bool]:  # fmt: skip
    """Email the eSIM's QR code again, to the customer's own address only."""
    if is_test(who):
        email = test_email(request, settings, who)
        with sandbox_session(request) as box:
            _one(_test_esims(box, who, email, iccid))
        return {"sent": True}
    c = signed_in(request, db, who)
    _slow_down(request, who)
    sim = own_esim(db, c, iccid)
    s = next((x for x in reversed(fulfilment.plans_on(db, sim.id))
              if x.status in fulfilment.RUNNING and x.customer_id == c.id), None)  # fmt: skip
    if s is None:
        raise PartnerApiError("no_running_plan", "This eSIM has no plan in use.", 409)
    try:
        fulfilment.send_esim(db, settings, mailer.send, s, c, fulfilment._order_of(db, s),
                             how_to=False)  # fmt: skip
    except fulfilment.FulfilmentError as e:
        raise PartnerApiError("cannot_send", str(e), 409) from None
    db.commit()
    return {"sent": True}
