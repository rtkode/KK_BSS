"""The B2C API: an account's own portal gives its subscribers eSIMs and plans.

Separate from the B2B API (modules/partner_api): its own keys, address and approval. It is for a
partner that manages its inventory and catalogues here but has its own storefront:

- The portal takes the subscriber's payment and keeps their login. We never see that money: after
  a payment the portal asks for the plan to be assigned, and gets the eSIM and the plan's id.
- Only catalogues opened for B2C are on sale, and eSIMs come only from the stock allotted to the
  account, never from the accounts above it or the platform's free stock.
- Everything about a subscriber is read back by email, by ICCID or by the plan's id.
- A Development key sees the real plans and prices; what it assigns is made up and stays in the
  sandbox database: no money, no stock, no email.

Requests carry the key in `X-Api-Key`, from the portal's server only (see access.py).
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field

from app.core.deps import DbDep, MailerDep, SettingsDep
from app.models import ApiEnvironment
from app.models.base import utcnow
from app.modules.partner_api.router import (
    B2BInstall,
    PartnerApiError,
    Ping,
    WalletState,
    error_response,
    sandbox_session,
    wallet_state,
)
from app.services import api_sandbox, b2b_orders, b2c_portal, b2c_sandbox, customers, fulfilment
from app.services import wallets as wallet_svc

from .access import B2C_API_PREFIX, B2CDep, is_test

router = APIRouter(prefix=B2C_API_PREFIX, tags=["b2c api"])
SimStatus = Literal[
    "available", "reserved", "assigned", "active", "suspended", "faulty", "terminated"
]


class B2CAccount(BaseModel):
    id: uuid.UUID
    name: str
    environment: ApiEnvironment
    currency: str | None
    rate_limit_per_minute: int


class B2CCatalogueOut(BaseModel):
    id: str
    name: str
    kind: str  # single, regional, global, custom
    plans: int
    countries: list[str]
    from_price: float
    currency: str


class B2CPlan(BaseModel):
    id: str
    name: str
    catalogue_id: str
    catalogue: str
    region: str | None
    service: str  # data, or full (data, calls and texts)
    data: str
    data_mb: float | None  # null: unlimited
    data_unlimited: bool
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int | None
    countries: list[str]
    currency: str
    price: float  # the subscriber's price, as set in the catalogue
    cost: float | None  # what the account pays for it
    # Whether it can be assigned on a new eSIM right now, and if not why: out_of_stock,
    # insufficient_balance, identity_check_needed, plan_unavailable.
    available: bool
    unavailable_reason: str | None


class AssignedPlan(BaseModel):
    id: str  # tells apart several plans on one eSIM
    reference: str | None
    # processing, awaiting_stock, ready (not started), active, suspended, expired, cancelled,
    # identity_check (sold in the hosted shop)
    status: str
    plan_id: str | None
    plan_name: str
    data: str | None
    data_mb: float | None
    data_unlimited: bool
    data_used_mb: float | None  # null: no usage received from the network yet
    data_left_mb: float | None
    validity_days: int | None
    countries: list[str]
    iccid: str | None
    assigned_at: datetime
    activated_at: datetime | None
    expires_at: datetime | None
    last_used_at: datetime | None
    cost: float | None
    currency: str | None


class Subscriber(BaseModel):
    email: str
    first_name: str | None = None
    last_name: str | None = None
    phone: str | None = None


class EsimState(BaseModel):
    iccid: str
    status: str
    active: bool
    service: str  # data, or full (it can carry calls and texts too)
    use_by: date | None  # stock that must be used by a date
    assigned_at: datetime | None


class EsimRow(EsimState):
    customer_email: str | None


class EsimWithPlans(EsimState):
    install: B2BInstall | None
    plans: list[AssignedPlan]


class EsimOut(EsimWithPlans):
    customer: Subscriber | None


class Details(BaseModel):
    customer: Subscriber
    esims: list[EsimWithPlans]
    waiting: list[AssignedPlan]  # plans that have no eSIM yet


class Assigned(BaseModel):
    environment: ApiEnvironment
    plan: AssignedPlan
    customer: Subscriber
    esim: EsimWithPlans | None  # null while the plan waits for an eSIM


class StockByCatalogue(BaseModel):
    id: str
    name: str
    available: int


class Inventory(BaseModel):
    total: int
    available: int
    reserved: int
    assigned: int
    active: int
    suspended: int
    faulty: int
    terminated: int
    catalogues: list[StockByCatalogue]


class UsageTotals(BaseModel):
    records: int
    data_used_mb: float
    voice_seconds: int
    sms: int


class UsageByCountry(UsageTotals):
    country: str | None


class PlanUsageOut(UsageTotals):
    id: str
    iccid: str | None
    plan_name: str
    data_mb: float | None
    first_used_at: datetime | None
    last_used_at: datetime | None
    countries: list[UsageByCountry]


class Cdr(BaseModel):
    id: str
    type: str  # data, voice, sms
    started_at: datetime
    ended_at: datetime | None
    country: str | None
    network: str | None
    data_mb: float
    voice_seconds: int
    sms: int


class B2CTransaction(BaseModel):
    id: int
    created_at: datetime
    type: str  # top_up, sale, refund, adjustment
    amount: float
    balance_after: float
    currency: str
    assigned_id: str | None  # the assigned plan it paid for
    description: str | None
    reference: str | None


def _refusal(e: b2b_orders.OrderError) -> PartnerApiError:
    return PartnerApiError(e.code, str(e), e.status)


def _found[T](x: T | None) -> T:
    if x is None:  # the same answer for another account's as for one that doesn't exist
        raise PartnerApiError("not_found")
    return x


class Days:
    """`date` for one day, or `from` and `to` (both included). Days are UTC."""

    def __init__(
        self,
        day: Annotated[date | None, Query(alias="date")] = None,
        start: Annotated[date | None, Query(alias="from")] = None,
        end: Annotated[date | None, Query(alias="to")] = None,
    ) -> None:
        if day is not None and (start or end):
            raise PartnerApiError("invalid_dates", "Send date, or from and to, not both.", 422)
        if start and end and start > end:
            raise PartnerApiError("invalid_dates", "from is later than to.", 422)
        self.start, self.end = day or start, day or end
        if self.end == date.max:
            self.end = None


DaysDep = Annotated[Days, Depends()]


# ---------------------------------------------------------------- the account and its catalogue


@router.get("/ping", response_model=Ping)
def b2c_ping(who: B2CDep) -> Ping:
    """Check the key works from here."""
    return Ping(ok=True, environment=who.environment, key_name=who.credential.name, time=utcnow())


@router.get("/account", response_model=B2CAccount)
def b2c_account(request: Request, who: B2CDep, db: DbDep) -> B2CAccount:
    return B2CAccount(
        id=who.tenant.id, name=who.tenant.name, environment=who.environment,
        currency=b2b_orders.shelf(db, who.tenant, "b2c").currency,
        rate_limit_per_minute=who.credential.rate_per_minute
        or request.app.state.partner_limiter.limit,
    )  # fmt: skip


@router.get("/catalogues", response_model=list[B2CCatalogueOut])
def b2c_catalogues(who: B2CDep, db: DbDep) -> list[dict[str, Any]]:
    """The account's catalogues that are open for B2C and have plans on sale."""
    return b2c_portal.catalogues(db, who.tenant)


@router.get("/plans", response_model=list[B2CPlan])
def b2c_plans(
    who: B2CDep, db: DbDep,
    country: Annotated[str | None, Query(min_length=2, max_length=2)] = None,
    catalogue_id: Annotated[str | None, Query(max_length=36)] = None,
) -> list[dict[str, Any]]:  # fmt: skip
    """Every plan on sale, or a country's (its own first, then regional and global ones)."""
    return b2c_portal.plans(db, who.tenant, test=is_test(who), country=country,
                            catalogue_id=catalogue_id)  # fmt: skip


@router.get("/plans/{plan_id}", response_model=B2CPlan)
def b2c_plan(plan_id: str, who: B2CDep, db: DbDep) -> dict[str, Any]:
    """One plan, and whether it can be assigned now: ask just before taking a payment."""
    found = b2c_portal.plans(db, who.tenant, test=is_test(who), plan_id=plan_id)
    return _found(found[0] if found else None)


# ---------------------------------------------------------------- assigning


class SubscriberIn(BaseModel):
    email: EmailStr
    first_name: str | None = Field(default=None, max_length=80)
    last_name: str | None = Field(default=None, max_length=80)
    phone: str | None = Field(default=None, max_length=20)


class AssignIn(BaseModel):
    plan_id: str = Field(max_length=80)
    # The portal's own order number. Sending it again gives the same plan back, never a second.
    reference: str = Field(min_length=1, max_length=80)
    customer: SubscriberIn
    country: str | None = Field(default=None, min_length=2, max_length=2)
    # Add the plan to an eSIM this subscriber already has, instead of a new one.
    iccid: str | None = Field(default=None, max_length=22)
    # Email the eSIM to the subscriber in the account's branding. Off: the portal shows it.
    email_customer: bool = False
    # Development only: which answer to play.
    simulate: Literal["delivered", "awaiting_stock", "insufficient_balance"] = "delivered"


def _assigned(who: B2CDep, found: dict[str, Any] | None) -> dict[str, Any]:
    d = _found(found)
    sim = d["esims"][0] if d["esims"] else None
    plan = sim["plans"][0] if sim else d["waiting"][0]
    return {"environment": who.environment, "plan": plan, "customer": d["customer"], "esim": sim}


@router.post("/assigned-plans", response_model=Assigned, status_code=201)
def b2c_assign(
    body: AssignIn, request: Request, who: B2CDep, db: DbDep, settings: SettingsDep,
    mailer: MailerDep,
) -> dict[str, Any] | JSONResponse:  # fmt: skip
    """After the subscriber paid on the portal: give them the plan, on an eSIM from the account's
    allotted stock. The answer has the eSIM and the plan's `id`, for every later question. An
    account on wallet billing pays the plan's `cost` from its wallet."""
    t, c = who.tenant, body.customer
    email = str(c.email).strip().lower()
    if c.phone and c.phone.strip() and not customers._PHONE.match(c.phone.strip()):
        raise PartnerApiError("invalid_phone", "Phone: use digits, with the country code"
                              " (+44 7700 900123).", 422)  # fmt: skip
    if is_test(who):
        with sandbox_session(request) as box:
            old = api_sandbox.by_reference(box, t.id, b2c_sandbox.API, body.reference)
            try:
                if old is None:
                    b2b_orders.check(db, t, body.plan_id, "b2c")
                    if body.simulate == "insufficient_balance":
                        raise b2b_orders.NO_BALANCE
                    [plan] = b2c_portal.plans(db, t, test=True, plan_id=body.plan_id)
                    old = b2c_sandbox.assign(
                        box, t.id, plan, reference=body.reference, iccid=body.iccid,
                        customer={**c.model_dump(), "email": email}, status=body.simulate,
                    )  # fmt: skip
                elif (old.data["plan_id"], old.data["email"]) != (body.plan_id, email):
                    raise b2b_orders.REUSED
            except b2b_orders.OrderError as e:
                raise _refusal(e) from None
            return _assigned(who, b2c_sandbox.details(box, t.id, plan=old.id))
    try:
        order = b2b_orders.place(
            db, t, who.credential, plan_id=body.plan_id, reference=body.reference, email=email,
            first_name=c.first_name, last_name=c.last_name, phone=c.phone, country=body.country,
            iccid=body.iccid, email_customer=body.email_customer, channel="b2c",
        )  # fmt: skip
    except b2b_orders.OrderError as e:
        # Answered, not raised, so the wallet's warning emails still go out.
        wallet_svc.send_alerts(db, mailer.send)
        return error_response(request, _refusal(e))
    db.commit()  # from here the order stands, whatever happens next
    wallet_svc.send_alerts(db, mailer.send)
    fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=order.id)
    db.commit()
    return _assigned(who, b2c_portal.details(db, settings, t.id, plan=order.id))


@router.get("/assigned-plans", response_model=list[AssignedPlan])
def b2c_assigned_plans(
    request: Request, who: B2CDep, db: DbDep, days: DaysDep,
    reference: Annotated[str | None, Query(max_length=80)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=100_000)] = 0,
) -> list[dict[str, Any]]:  # fmt: skip
    """The plans assigned through this API, newest first."""
    find: dict[str, Any] = {"reference": reference, "start": days.start, "end": days.end,
                            "limit": limit, "offset": offset}  # fmt: skip
    if is_test(who):
        with sandbox_session(request) as box:
            return b2c_sandbox.listed(box, who.tenant.id, **find)
    b2c_portal.fresh(db, who.tenant.id)
    return b2c_portal.listed(db, who.tenant.id, **find)


@router.get("/assigned-plans/{id}", response_model=AssignedPlan)
def b2c_assigned_plan(id: str, request: Request, who: B2CDep, db: DbDep) -> dict[str, Any]:
    """The status of one assigned plan."""
    if is_test(who):
        with sandbox_session(request) as box:
            return b2c_sandbox.row(_found(b2c_sandbox.get(box, who.tenant.id, id)))
    b2c_portal.fresh(db, who.tenant.id)
    return _found(b2c_portal.assigned(db, who.tenant.id, id))


@router.post("/assigned-plans/{id}/activate", response_model=AssignedPlan)
def b2c_activate(id: str, request: Request, who: B2CDep, db: DbDep) -> dict[str, Any]:
    """Start a plan that is ready: its days count from now. Starting it again changes nothing.
    A plan nobody started here starts by itself with its first usage."""
    try:
        if is_test(who):
            with sandbox_session(request) as box:
                return _found(b2c_sandbox.start(box, who.tenant.id, id))
        out = _found(b2c_portal.start(db, who.tenant.id, id))
    except b2b_orders.OrderError as e:
        raise _refusal(e) from None
    db.commit()
    return out


@router.post("/assigned-plans/{id}/cancel", response_model=AssignedPlan)
def b2c_cancel(id: str, request: Request, who: B2CDep, db: DbDep) -> dict[str, Any]:
    """Cancel a plan still waiting for an eSIM. What it took from the wallet goes back."""
    try:
        if is_test(who):
            with sandbox_session(request) as box:
                o = _found(b2c_sandbox.get(box, who.tenant.id, id, lock=True))
                if o.status == "delivered":
                    raise b2b_orders.ISSUED
                o.status = "cancelled"
                box.flush()
                return b2c_sandbox.row(o)
        _found(b2b_orders.cancel(db, who.tenant.id, id, "b2c"))
    except b2b_orders.OrderError as e:
        raise _refusal(e) from None
    db.commit()
    return _found(b2c_portal.assigned(db, who.tenant.id, id))


# ---------------------------------------------------------------- usage


@router.get("/assigned-plans/{id}/usage", response_model=PlanUsageOut)
def b2c_usage(id: str, request: Request, who: B2CDep, db: DbDep,
              days: DaysDep) -> dict[str, Any]:  # fmt: skip
    """What was used on one assigned plan, in total and per country."""
    if is_test(who):
        with sandbox_session(request) as box:
            test = _found(b2c_sandbox.get(box, who.tenant.id, id))
            return b2c_sandbox.usage(test, days.start, days.end)
    s = _found(b2c_portal.service(db, who.tenant.id, id))
    return b2c_portal.usage(db, s, days.start, days.end)


@router.get("/assigned-plans/{id}/cdrs", response_model=list[Cdr])
def b2c_cdrs(
    id: str, request: Request, who: B2CDep, db: DbDep, days: DaysDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> list[dict[str, Any]]:  # fmt: skip
    """The network's usage records (CDRs) of one assigned plan, newest first. Another plan on the
    same eSIM has its own."""
    if is_test(who):
        with sandbox_session(request) as box:
            test = _found(b2c_sandbox.get(box, who.tenant.id, id))
            return b2c_sandbox.cdrs(test, days.start, days.end)[offset : offset + limit]
    s = _found(b2c_portal.service(db, who.tenant.id, id))
    return b2c_portal.cdrs(db, s, days.start, days.end, limit, offset)


# ---------------------------------------------------------------- subscribers and eSIMs


@router.get("/details", response_model=Details)
def b2c_details(
    request: Request, who: B2CDep, db: DbDep, settings: SettingsDep,
    email: Annotated[str | None, Query(max_length=254)] = None,
    iccid: Annotated[str | None, Query(max_length=22)] = None,
    id: Annotated[str | None, Query(max_length=36)] = None,
) -> dict[str, Any]:  # fmt: skip
    """A subscriber and what they were given. By `email`: all their eSIMs, earlier ones too, with
    every plan. By `iccid`: that eSIM. By `id`: that assigned plan and its eSIM."""
    if len([x for x in (email, iccid, id) if x and x.strip()]) != 1:
        raise PartnerApiError("one_search_needed", "Send one of email, iccid or id.", 422)
    if is_test(who):
        with sandbox_session(request) as box:
            return _found(b2c_sandbox.details(box, who.tenant.id, email=email, iccid=iccid,
                                              plan=id))  # fmt: skip
    b2c_portal.fresh(db, who.tenant.id)
    return _found(b2c_portal.details(db, settings, who.tenant.id, email=email, iccid=iccid,
                                     plan=id))  # fmt: skip


@router.get("/inventory", response_model=Inventory)
def b2c_inventory(request: Request, who: B2CDep, db: DbDep) -> dict[str, Any]:
    """How many eSIMs the account has in each state, and how many fit each catalogue."""
    if is_test(who):
        with sandbox_session(request) as box:
            return b2c_sandbox.inventory(box, who.tenant.id, b2c_portal.catalogues(db, who.tenant))
    b2c_portal.fresh(db, who.tenant.id)
    return b2c_portal.inventory(db, who.tenant)


@router.get("/esims", response_model=list[EsimRow])
def b2c_esims(
    request: Request, who: B2CDep, db: DbDep,
    status: SimStatus | None = None,
    active: bool | None = None,
    email: Annotated[str | None, Query(max_length=254)] = None,
    after: Annotated[str | None, Query(max_length=22, description="Next page")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[dict[str, Any]]:  # fmt: skip
    """The account's eSIMs by ICCID. `active` true or false: those given to a subscriber that are
    in use now, or not (the earlier ones). Page with `after` = the last ICCID you got."""
    find: dict[str, Any] = {"status": status, "active": active, "email": email, "after": after,
                            "limit": limit}  # fmt: skip
    if is_test(who):
        with sandbox_session(request) as box:
            return b2c_sandbox.esims(box, who.tenant.id, **find)
    b2c_portal.fresh(db, who.tenant.id)
    return b2c_portal.esims(db, who.tenant.id, **find)


@router.get("/esims/{iccid}", response_model=EsimOut)
def b2c_esim(iccid: str, request: Request, who: B2CDep, db: DbDep,
             settings: SettingsDep) -> dict[str, Any]:  # fmt: skip
    """The status of one eSIM, who has it, how to install it, and its plans."""
    if is_test(who):
        with sandbox_session(request) as box:
            return _found(b2c_sandbox.esim(box, who.tenant.id, iccid))
    b2c_portal.fresh(db, who.tenant.id)
    return _found(b2c_portal.esim(db, settings, who.tenant.id, iccid))


# ---------------------------------------------------------------- the wallet


@router.get("/wallet", response_model=WalletState)
def b2c_wallet(who: B2CDep, db: DbDep) -> WalletState:
    """The account's prepaid wallet. Always the real one, for Development keys too."""
    return wallet_state(db, who.tenant.id)


@router.get("/wallet/transactions", response_model=list[B2CTransaction])
def b2c_transactions(
    who: B2CDep, db: DbDep, days: DaysDep,
    type: Literal["top_up", "sale", "refund", "adjustment"] | None = None,
    before: Annotated[int | None, Query(ge=1, description="Ids below this (next page)")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[dict[str, Any]]:  # fmt: skip
    """The wallet's movements of one day, of a range of days, or all, newest first. Page with
    `before` = the last id you got."""
    return b2c_portal.transactions(db, who.tenant.id, start=days.start, end=days.end, kind=type,
                                   before=before, limit=limit)  # fmt: skip
