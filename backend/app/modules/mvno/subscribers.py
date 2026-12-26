"""MVNO subscribers and number transfers, for the MVNO pages, the customer's profile and
customer care.

- `mvno.view`         see subscriptions, bills and transfers of the account and those below
- `mvno.subscribers`  work on them
- on a customer's profile also `customers.view` / `customers.manage`, and on a support ticket
  `tickets.view` / `tickets.work`: the subscriptions of that customer, and moving their number
"""

from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require_any,
    tenant_in_scope,
)
from app.models import (
    Customer,
    MvnoCharge,
    MvnoEvent,
    MvnoPortRequest,
    MvnoSim,
    MvnoSubscription,
    MvnoUsageCharge,
    SupportTicket,
    Tenant,
)
from app.models.mvno import PORT_OPEN
from app.services import mvno, mvno_ports, mvno_sims, mvno_usage, partners
from app.services import mvno_billing as svc
from app.services.tenants import module_enabled

from .common import SecretsCtx, ViewCtx, WorkCtx, account, bad, not_found, record

router = APIRouter(prefix="/mvno", tags=["mvno"])
PAGE = 50
CustomerViewCtx = Annotated[
    SessionContext, Depends(require_any("mvno.view", "customers.view", "tickets.view"))
]
CustomerWorkCtx = Annotated[
    SessionContext, Depends(require_any("mvno.subscribers", "customers.manage", "tickets.work"))
]


class MvnoSubscriptionRow(BaseModel):
    id: str
    number: str
    account_id: uuid.UUID
    account_name: str
    customer_id: str
    customer_name: str
    customer_email: str
    plan_name: str
    allowance: str
    term: int
    price: float
    currency: str
    mode: str
    status: str
    form: str
    iccid: str | None
    msisdn: str | None
    period_end: datetime | None
    auto_debit: bool
    card: str | None
    cancel_at_end: bool
    port: str | None
    needs: str | None
    created_at: datetime


class MvnoSubscribersOut(BaseModel):
    items: list[MvnoSubscriptionRow]
    total: int
    counts: dict[str, int]
    accounts: list[dict[str, str]]


class MvnoBillOut(BaseModel):
    id: str
    number: str
    kind: str
    status: str
    plan_amount: float
    roaming_amount: float
    amount: float
    currency: str
    method: str | None
    failure: str | None
    attempts: int
    next_try_at: datetime | None
    created_at: datetime
    paid_at: datetime | None
    period_start: datetime | None
    period_end: datetime | None
    recorded_by: str | None
    note: str | None
    my_cost: float
    my_profit: float


class MvnoEventOut(BaseModel):
    at: datetime
    kind: str
    text: str
    actor: str


class MvnoUsageOut(BaseModel):
    id: str
    country_iso2: str
    kind: str
    quantity: float
    unit_price: float
    amount: float
    currency: str
    used_on: date
    billed: bool


class MvnoMonthOut(BaseModel):
    """What was used of the running month's allowance, from the supplier's usage files."""

    start: datetime | None
    end: datetime | None
    data_mb: float
    minutes: float
    sms: float
    last_used_at: datetime | None
    # Countries used that have no roaming rate, so that use can't be billed yet.
    unpriced: list[str]


class MvnoPlanAllowance(BaseModel):
    data_mb: int | None = None
    data_unlimited: bool = False
    voice_minutes: int | None = None
    voice_unlimited: bool = False
    sms_count: int | None = None
    sms_unlimited: bool = False


class MvnoPortOut(BaseModel):
    id: str
    subscription_id: str
    subscription_number: str
    account_name: str
    customer_id: str
    customer_name: str
    kind: str
    status: str
    msisdn: str
    operator: str | None
    account_number: str | None
    has_code: bool
    source: str
    ticket_id: str | None
    wanted_on: date | None
    scheduled_on: date | None
    note: str | None
    created_at: datetime
    created_by: str | None
    closed_at: datetime | None
    next: list[str]


class MvnoSubscriptionOut(MvnoSubscriptionRow):
    countries: list[str]
    region_name: str | None
    started_at: datetime | None
    period_start: datetime | None
    ended_at: datetime | None
    end_reason: str | None
    card_expires: str | None
    alert_sent: bool
    delivery: dict[str, Any] | None
    tracking: str | None
    kyc_status: str | None
    sim_status: str | None
    sim_codes: list[str]
    roaming_waiting: float
    plan: MvnoPlanAllowance
    month: MvnoMonthOut
    bills: list[MvnoBillOut]
    events: list[MvnoEventOut]
    usage: list[MvnoUsageOut]
    ports: list[MvnoPortOut]
    can_work: bool
    can_see_codes: bool


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))} \
        if ids else {}  # fmt: skip


def needs_of(s: MvnoSubscription, port: str | None) -> str | None:
    """What a person has to do for the subscription, if anything."""
    if s.status in ("pending_kyc", "awaiting_sim", "shipping", "past_due", "suspended"):
        return s.status
    return "port" if port else None


def _row(s: MvnoSubscription, c: Customer, account_name: str, port: str | None) -> dict[str, Any]:
    return {
        "id": s.id, "number": s.number, "account_id": s.tenant_id, "account_name": account_name,
        "customer_id": c.id, "customer_name": c.full_name or c.email, "customer_email": c.email,
        "plan_name": s.plan.get("name") or "", "allowance": mvno.allowance_text(s.plan),
        "term": s.term, "price": float(s.price), "currency": s.currency, "mode": s.mode,
        "status": s.status, "form": s.form, "iccid": s.iccid, "msisdn": s.msisdn,
        "period_end": s.period_end, "auto_debit": s.auto_debit,
        "card": f"{(s.card_brand or 'card').title()} ···· {s.card_last4}" if s.card_last4 else None,
        "cancel_at_end": s.cancel_at_end, "port": port, "needs": needs_of(s, port),
        "created_at": s.created_at,
    }  # fmt: skip


def _open_ports(db: Session, ids: list[str]) -> dict[str, str]:
    return dict(db.execute(select(MvnoPortRequest.subscription_id, MvnoPortRequest.kind).where(
        MvnoPortRequest.subscription_id.in_(ids or ["-"]), MvnoPortRequest.status.in_(PORT_OPEN)
    )).tuples().all())  # fmt: skip


def _like(q: str) -> str:
    return "%" + q.strip().replace("%", r"\%").replace("_", r"\_") + "%"


@router.get("/subscribers", response_model=MvnoSubscribersOut)
def subscribers(db: DbDep, ctx: ViewCtx, tenant_id: uuid.UUID | None = None,
                q: Annotated[str | None, Query(max_length=80)] = None,
                state: Annotated[str | None, Query(max_length=16)] = None,
                page: Annotated[int, Query(ge=1)] = 1) -> MvnoSubscribersOut:  # fmt: skip
    if tenant_id is not None:
        ids = [account(db, ctx, tenant_id).id]
    else:
        ids = partners.descendants(db, ctx.user.tenant_id)
    base = (select(MvnoSubscription, Customer)
            .join(Customer, Customer.id == MvnoSubscription.customer_id)
            .where(MvnoSubscription.tenant_id.in_(ids or [uuid.uuid4()])))  # fmt: skip
    if q and q.strip():
        x = _like(q)
        base = base.where(or_(
            MvnoSubscription.number.like(x), MvnoSubscription.iccid.like(x.replace(" ", "")),
            MvnoSubscription.msisdn.like(x.replace(" ", "")), Customer.email.like(x),
            func.concat_ws(" ", Customer.first_name, Customer.last_name).like(x),
        ))  # fmt: skip
    counts = dict(db.execute(select(MvnoSubscription.status, func.count()).where(
        MvnoSubscription.tenant_id.in_(ids or [uuid.uuid4()])
    ).group_by(MvnoSubscription.status)).tuples().all())  # fmt: skip
    if state:
        base = base.where(MvnoSubscription.status == state)
    else:  # payment pages nobody finished aren't subscribers
        base = base.where(MvnoSubscription.status.not_in(("pending_payment", "cancelled")))
    total = db.scalar(select(func.count()).select_from(base.with_only_columns(
        MvnoSubscription.id).subquery())) or 0  # fmt: skip
    rows = db.execute(base.order_by(MvnoSubscription.created_at.desc())
                      .limit(PAGE).offset((page - 1) * PAGE)).tuples().all()  # fmt: skip
    names = _names(db, set(ids))
    ports = _open_ports(db, [s.id for s, _ in rows])
    used = set(db.scalars(select(MvnoSubscription.tenant_id).where(
        MvnoSubscription.tenant_id.in_(ids or [uuid.uuid4()])).distinct()))  # fmt: skip
    return MvnoSubscribersOut(
        items=[MvnoSubscriptionRow(**_row(s, c, names.get(s.tenant_id, ""), ports.get(s.id)))
               for s, c in rows],
        total=total, counts=counts,
        accounts=[{"id": str(i), "name": n} for i, n in sorted(names.items(), key=lambda x: x[1])
                  if i in used],
    )  # fmt: skip


def _sub(db: Session, ctx: SessionContext, sub_id: str, *, lock: bool = False,
         ) -> MvnoSubscription:  # fmt: skip
    s = db.get(MvnoSubscription, sub_id[:36])
    if s is None:
        raise not_found()
    tenant_in_scope(db, ctx, s.tenant_id)
    return (svc.lock(db, s.id) or s) if lock else s


def _port_out(
    p: MvnoPortRequest, s: MvnoSubscription, c: Customer, account_name: str
) -> MvnoPortOut:
    return MvnoPortOut(
        id=p.id, subscription_id=s.id, subscription_number=s.number, account_name=account_name,
        customer_id=c.id, customer_name=c.full_name or c.email, kind=p.kind, status=p.status,
        msisdn=p.msisdn, operator=p.operator, account_number=p.account_number,
        has_code=p.code_enc is not None, source=p.source, ticket_id=p.ticket_id,
        wanted_on=p.wanted_on, scheduled_on=p.scheduled_on, note=p.note, created_at=p.created_at,
        created_by=p.created_by, closed_at=p.closed_at,
        next=list(mvno_ports.NEXT.get(p.status, ())),
    )  # fmt: skip


def _bill(ch: MvnoCharge, me: str) -> MvnoBillOut:
    mine = next((x for x in ch.chain or [] if x["tenant_id"] == me), None)
    cost = Decimal(mine["cost"]) if mine else Decimal(0)
    gets = Decimal(mine["gets"]) if mine else Decimal(0)
    return MvnoBillOut(
        id=ch.id, number=ch.number, kind=ch.kind, status=ch.status,
        plan_amount=float(ch.plan_amount), roaming_amount=float(ch.roaming_amount),
        amount=float(ch.amount), currency=ch.currency, method=ch.method, failure=ch.failure,
        attempts=ch.attempts, next_try_at=ch.next_try_at, created_at=ch.created_at,
        paid_at=ch.paid_at, period_start=ch.period_start, period_end=ch.period_end,
        recorded_by=ch.recorded_by, note=ch.note, my_cost=float(cost),
        my_profit=float(gets - cost),
    )  # fmt: skip


def _detail(db: Session, ctx: SessionContext, s: MvnoSubscription) -> MvnoSubscriptionOut:
    db.flush()
    c = db.get(Customer, s.customer_id)
    assert c is not None
    name = _names(db, {s.tenant_id}).get(s.tenant_id, "")
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    ports = list(db.scalars(select(MvnoPortRequest).where(MvnoPortRequest.subscription_id == s.id)
                            .order_by(MvnoPortRequest.created_at.desc())))  # fmt: skip
    usage = list(db.scalars(select(MvnoUsageCharge).where(MvnoUsageCharge.subscription_id == s.id)
                            .order_by(MvnoUsageCharge.created_at.desc()).limit(100)))  # fmt: skip
    bills = db.scalars(select(MvnoCharge).where(MvnoCharge.subscription_id == s.id)
                       .order_by(MvnoCharge.created_at.desc()).limit(60))  # fmt: skip
    events = db.scalars(select(MvnoEvent).where(MvnoEvent.subscription_id == s.id)
                        .order_by(MvnoEvent.id.desc()).limit(100))  # fmt: skip
    used = mvno_usage.month(db, s)
    open_port = next((p.kind for p in ports if p.status in PORT_OPEN), None)
    return MvnoSubscriptionOut(
        **_row(s, c, name, open_port),
        countries=s.plan.get("countries") or [], region_name=s.plan.get("region_name"),
        started_at=s.started_at, period_start=s.period_start, ended_at=s.ended_at,
        end_reason=s.end_reason, card_expires=s.card_expires,
        alert_sent="alert" in (s.marks or {}), delivery=s.delivery, tracking=s.tracking,
        kyc_status=c.kyc_status, sim_status=sim.status if sim else None,
        sim_codes=(sim.secret_fields or []) if sim else [],
        roaming_waiting=float(sum((Decimal(u.amount) for u in usage if u.charge_id is None),
                                  Decimal(0))),
        plan=MvnoPlanAllowance(**{k: s.plan.get(k) for k in MvnoPlanAllowance.model_fields
                                  if s.plan.get(k) is not None}),
        month=MvnoMonthOut(
            start=used.start, end=used.end, data_mb=float(used.data_mb),
            minutes=float(used.minutes), sms=float(used.sms), last_used_at=used.last_used_at,
            unpriced=used.unpriced),
        bills=[_bill(b, str(ctx.user.tenant_id)) for b in bills],
        events=[MvnoEventOut(at=e.at, kind=e.kind, text=e.text, actor=e.actor) for e in events],
        usage=[MvnoUsageOut(
            id=u.id, country_iso2=u.country_iso2, kind=u.kind, quantity=float(u.quantity),
            unit_price=float(u.unit_price), amount=float(u.amount), currency=u.currency,
            used_on=u.used_on, billed=u.charge_id is not None) for u in usage],
        ports=[_port_out(p, s, c, name) for p in ports],
        can_work="mvno.subscribers" in ctx.permissions,
        can_see_codes="mvno.secrets" in ctx.permissions,
    )  # fmt: skip


@router.get("/subscribers/{sub_id}", response_model=MvnoSubscriptionOut)
def subscriber(sub_id: str, db: DbDep, ctx: ViewCtx) -> MvnoSubscriptionOut:
    return _detail(db, ctx, _sub(db, ctx, sub_id))


class MvnoActionIn(BaseModel):
    action: Literal["issue", "activate", "resend", "cancel", "keep", "end", "auto_debit_off",
                    "tracking"]  # fmt: skip
    note: str | None = Field(None, max_length=200)
    # Ending a subscription now can't be undone: the person types its number.
    confirm: str | None = Field(None, max_length=24)


@router.post("/subscribers/{sub_id}/action", response_model=MvnoSubscriptionOut)
def action(sub_id: str, body: MvnoActionIn, db: DbDep, meta: MetaDep, settings: SettingsDep,
           mailer: MailerDep, ctx: WorkCtx) -> MvnoSubscriptionOut:  # fmt: skip
    """The things a person does to a subscription by hand."""
    s = _sub(db, ctx, sub_id, lock=True)
    before = {"status": s.status, "cancel_at_end": s.cancel_at_end}
    who, base = ctx.user.email, mailer.fallback_url
    note = (body.note or "").strip()
    try:
        if body.action == "issue":
            if s.status not in ("awaiting_sim", "pending_kyc"):
                raise mvno.MvnoError("This subscription isn't waiting for a SIM.")
            if not svc.start(db, settings, mailer.send, s, base):
                raise mvno.MvnoError(
                    "The identity check isn't approved yet." if s.status == "pending_kyc"
                    else "No matching SIM is in stock. Load or allocate one first.")  # fmt: skip
        elif body.action == "activate":
            if s.status != "shipping":
                raise mvno.MvnoError("Only a SIM card on its way can be switched on.")
            svc.activate(db, settings, mailer.send, s, actor=who, base_url=base)
        elif body.action == "tracking":
            if s.status != "shipping":
                raise mvno.MvnoError("This subscription has no SIM card on its way.")
            s.tracking = note[:120] or None
            svc.event(db, s, "sim", f"SIM card sent. Tracking: {note or 'none'}.", who)
        elif body.action == "resend":
            if s.started_at is None or s.status in ("ended", "ported_out"):
                raise mvno.MvnoError("There is nothing to send again.")
            if not svc.send_welcome(db, settings, mailer.send, s, base):
                raise mvno.MvnoError("The email couldn't be sent. Check the email settings.")
            svc.event(db, s, "mail", "Welcome email sent again.", who)
        elif body.action in ("cancel", "keep"):
            svc.set_cancel(db, s, body.action == "cancel", who)
        elif body.action == "auto_debit_off":
            svc.set_auto_debit(db, s, False, who)
        else:
            if (body.confirm or "").strip().upper() != s.number:
                raise mvno.MvnoError("Type the subscription's number to end it.")
            if svc.just_paid(db, settings, s):
                raise mvno.MvnoError("A payment for this just came in. Open it again first.")
            svc.end(db, s, "ended", note or "Ended by staff.", who)
    except mvno.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    after = {"status": s.status, "cancel_at_end": s.cancel_at_end, "note": note or None}
    record(db, meta, ctx, f"mvno.subscription_{body.action}", "mvno_subscription", s.id, before,
           after)  # fmt: skip
    return _detail(db, ctx, s)


class MvnoManualPaymentIn(BaseModel):
    note: str = Field(min_length=2, max_length=300)


@router.post("/subscribers/{sub_id}/payment", response_model=MvnoSubscriptionOut)
def record_payment(sub_id: str, body: MvnoManualPaymentIn, db: DbDep, meta: MetaDep,
                   settings: SettingsDep, mailer: MailerDep,
                   ctx: WorkCtx) -> MvnoSubscriptionOut:  # fmt: skip
    """Money that came another way (bank transfer, cash): the open bill, or the next renewal."""
    s = _sub(db, ctx, sub_id, lock=True)
    try:
        ch = svc.open_charge(db, s)
        if ch is None:
            if not svc.can_renew(s):
                raise mvno.MvnoError("Nothing is due yet for this subscription.")
            ch = svc.renewal(db, s)
        if ch.kind == "renewal" and s.status not in ("active", "past_due", "suspended"):
            raise mvno.MvnoError("This subscription has ended.")
        tg = svc.gateway_for(db, s)
        if ch.payment_id and tg is not None:
            state = svc.charge_state(settings, tg, ch)
            if state in ("succeeded", "processing", "unknown"):
                raise mvno.MvnoError("The saved card is being charged for this. Look again soon.")
        if svc.close_page(db, settings, ch):
            db.commit()
            raise mvno.MvnoError("This was just paid by card.")
        svc.mark_paid(db, ch, "manual", None, by=ctx.user.email, note=body.note.strip())
        svc.follow_up(db, settings, mailer.send, mailer.fallback_url, charge_id=ch.id)
    except mvno.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.payment_recorded", "mvno_subscription", s.id,
           after={"bill": ch.number, "amount": str(ch.amount), "note": body.note})  # fmt: skip
    return _detail(db, ctx, s)


class MvnoUsageIn(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    kind: Literal["data_mb", "call_out", "call_in", "sms"]
    quantity: str | float
    used_on: date


@router.post("/subscribers/{sub_id}/usage", response_model=MvnoSubscriptionOut)
def add_usage(sub_id: str, body: MvnoUsageIn, db: DbDep, meta: MetaDep,
              ctx: WorkCtx) -> MvnoSubscriptionOut:  # fmt: skip
    """Roaming used, billed with the next renewal at the roaming prices of today."""
    s = _sub(db, ctx, sub_id, lock=True)
    if body.used_on > date.today():
        raise bad("The day can't be in the future.")
    try:
        u = svc.add_usage(db, s, country=body.country_iso2, kind=body.kind, used_on=body.used_on,
                          quantity=body.quantity, actor=ctx.user.email)  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.roaming_added", "mvno_subscription", s.id,
           after={"country": u.country_iso2, "amount": str(u.amount)})  # fmt: skip
    return _detail(db, ctx, s)


@router.delete("/subscribers/{sub_id}/usage/{usage_id}", response_model=MvnoSubscriptionOut)
def drop_usage(sub_id: str, usage_id: str, db: DbDep, meta: MetaDep,
               ctx: WorkCtx) -> MvnoSubscriptionOut:  # fmt: skip
    s = _sub(db, ctx, sub_id, lock=True)
    u = db.get(MvnoUsageCharge, usage_id[:36])
    if u is None or u.subscription_id != s.id:
        raise not_found()
    if u.charge_id is not None:
        raise bad("This is on a bill already.")
    svc.event(db, s, "roaming", f"Roaming in {u.country_iso2} of {u.amount} {u.currency} removed.",
              ctx.user.email)  # fmt: skip
    record(db, meta, ctx, "mvno.roaming_removed", "mvno_subscription", s.id,
           {"country": u.country_iso2, "amount": str(u.amount)})  # fmt: skip
    db.delete(u)
    return _detail(db, ctx, s)


@router.post("/subscribers/{sub_id}/codes")
def codes(sub_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
          ctx: SecretsCtx) -> dict[str, str]:  # fmt: skip
    """The PIN and PUK of the customer's SIM, to read out to them. In the audit log."""
    s = _sub(db, ctx, sub_id)
    record(db, meta, ctx, "mvno.sim_codes_shown", "mvno_subscription", s.id,
           after={"iccid": s.iccid})  # fmt: skip
    return mvno_sims.secrets_of(settings, db.get(MvnoSim, s.sim_id) if s.sim_id else None)


# ---------------------------------------------------------------- number transfers


class MvnoPortsOut(BaseModel):
    items: list[MvnoPortOut]
    counts: dict[str, int]


@router.get("/ports", response_model=MvnoPortsOut)
def ports(db: DbDep, ctx: ViewCtx, state: Annotated[str | None, Query(max_length=10)] = None,
          kind: Literal["in", "out"] | None = None) -> MvnoPortsOut:  # fmt: skip
    ids = partners.descendants(db, ctx.user.tenant_id)
    base = (select(MvnoPortRequest, MvnoSubscription, Customer)
            .join(MvnoSubscription, MvnoSubscription.id == MvnoPortRequest.subscription_id)
            .join(Customer, Customer.id == MvnoSubscription.customer_id)
            .where(MvnoPortRequest.tenant_id.in_(ids or [uuid.uuid4()]),
                   MvnoSubscription.status != "pending_payment"))  # fmt: skip
    counts: dict[str, int] = {}
    for st, n in db.execute(base.with_only_columns(MvnoPortRequest.status, func.count())
                            .group_by(MvnoPortRequest.status)):  # fmt: skip
        counts[st] = n
    stmt = base
    if state == "open":
        stmt = stmt.where(MvnoPortRequest.status.in_(PORT_OPEN))
    elif state:
        stmt = stmt.where(MvnoPortRequest.status == state)
    if kind:
        stmt = stmt.where(MvnoPortRequest.kind == kind)
    rows = db.execute(stmt.order_by(MvnoPortRequest.created_at.desc()).limit(200)).tuples().all()
    names = _names(db, set(ids))
    return MvnoPortsOut(items=[_port_out(p, s, c, names.get(p.tenant_id, "")) for p, s, c in rows],
                    counts=counts)  # fmt: skip


class MvnoPortIn(BaseModel):
    kind: Literal["in", "out"]
    msisdn: str | None = Field(None, max_length=24)
    operator: str | None = Field(None, max_length=80)
    account_number: str | None = Field(None, max_length=60)
    code: str | None = Field(None, max_length=60)
    wanted_on: date | None = None
    note: str | None = Field(None, max_length=500)


class MvnoPortMoveIn(BaseModel):
    status: Literal["requested", "submitted", "scheduled", "completed", "rejected", "cancelled"]
    scheduled_on: date | None = None
    code: str | None = Field(None, max_length=60)
    note: str | None = Field(None, max_length=500)
    # Completing a port-out ends the subscription for good.
    confirm: bool = False


def _port(db: Session, ctx: SessionContext, port_id: str) -> MvnoPortRequest:
    p = db.get(MvnoPortRequest, port_id[:36])
    if p is None:
        raise not_found()
    tenant_in_scope(db, ctx, p.tenant_id)
    return p


@router.post("/ports/{port_id}", response_model=MvnoPortOut)
def move_port(port_id: str, body: MvnoPortMoveIn, db: DbDep, meta: MetaDep, settings: SettingsDep,
              mailer: MailerDep, ctx: WorkCtx) -> MvnoPortOut:  # fmt: skip
    p = _port(db, ctx, port_id)
    s = _sub(db, ctx, p.subscription_id, lock=True)
    db.refresh(p, with_for_update=True)
    if p.kind == "out" and body.status == "completed" and not body.confirm:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_port_out"])
    before = {"status": p.status}
    try:
        mvno_ports.move(db, settings, mailer.send, p, s, body.status, actor=ctx.user.email,
                        scheduled_on=body.scheduled_on, code=body.code, note=body.note,
                        base_url=mailer.fallback_url)  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.port_moved", "mvno_port", p.id, before,
           {"status": p.status, "kind": p.kind, "msisdn": p.msisdn})  # fmt: skip
    c = db.get(Customer, s.customer_id)
    assert c is not None
    return _port_out(p, s, c, _names(db, {s.tenant_id}).get(s.tenant_id, ""))


@router.post("/ports/{port_id}/code")
def port_code(port_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
              ctx: WorkCtx) -> dict[str, str | None]:  # fmt: skip
    p = _port(db, ctx, port_id)
    record(db, meta, ctx, "mvno.port_code_shown", "mvno_port", p.id)
    return {"code": mvno_ports.code_of(settings, p)}


# ---------------------------------------------------------------- one customer: profile and care


class MvnoCustomerSubscriptions(BaseModel):
    # False: the shop doesn't sell MVNO plans (nothing to show).
    mvno: bool
    items: list[MvnoSubscriptionOut]
    can_port: bool


def _customer(db: Session, ctx: SessionContext, customer_id: str, ticket_id: str | None,
              rights: tuple[str, ...], ticket_right: str) -> Customer:  # fmt: skip
    """The customer, for someone who may see customers; or, for someone who only works tickets,
    the customer of a ticket they can open."""
    c = db.get(Customer, customer_id[:36])
    if c is None:
        raise not_found()
    if any(r in ctx.permissions for r in rights):
        tenant_in_scope(db, ctx, c.tenant_id)
        return c
    ids = set(partners.descendants(db, ctx.user.tenant_id))
    t = db.get(SupportTicket, ticket_id[:36]) if ticket_id else None
    own = t is not None and t.customer_id == c.id and (
        t.handler_tenant_id in ids or (ticket_right == "tickets.view" and t.tenant_id in ids)
    )  # fmt: skip
    if ticket_right not in ctx.permissions or not own:
        raise not_found()
    return c


@router.get("/customers/{customer_id}", response_model=MvnoCustomerSubscriptions)
def customer_subscriptions(customer_id: str, db: DbDep, ctx: CustomerViewCtx,
                           ticket_id: str | None = None) -> MvnoCustomerSubscriptions:  # fmt: skip
    """A customer's MVNO subscriptions, on their profile or on their support ticket."""
    c = _customer(db, ctx, customer_id, ticket_id, ("mvno.view", "customers.view"), "tickets.view")
    rows = list(db.scalars(select(MvnoSubscription).where(
        MvnoSubscription.customer_id == c.id, MvnoSubscription.status != "pending_payment"
    ).order_by(MvnoSubscription.created_at.desc()).limit(30)))  # fmt: skip
    return MvnoCustomerSubscriptions(
        mvno=bool(rows) or module_enabled(db, c.tenant_id, mvno.MODULE),
        items=[_detail(db, ctx, s) for s in rows],
        can_port=any(r in ctx.permissions
                     for r in ("mvno.subscribers", "customers.manage", "tickets.work")),
    )  # fmt: skip


@router.post("/customers/{customer_id}/subscriptions/{sub_id}/ports", response_model=MvnoPortOut,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def start_port(customer_id: str, sub_id: str, body: MvnoPortIn, db: DbDep, meta: MetaDep,
               settings: SettingsDep, ctx: CustomerWorkCtx,
               ticket_id: str | None = None) -> MvnoPortOut:  # fmt: skip
    """Bring a number in or take it out for a customer, from their profile or their ticket."""
    c = _customer(db, ctx, customer_id, ticket_id, ("mvno.subscribers", "customers.manage"),
                  "tickets.work")  # fmt: skip
    s = svc.lock(db, sub_id[:36])
    if s is None or s.customer_id != c.id:
        raise not_found()
    try:
        p = mvno_ports.request(
            db, settings, s, body.kind, actor=ctx.user.email,
            source="customer_care" if ticket_id else "customer_profile", ticket_id=ticket_id,
            msisdn=body.msisdn, operator=body.operator, account_number=body.account_number,
            code=body.code, wanted_on=body.wanted_on, note=body.note,
        )  # fmt: skip
    except mvno.MvnoError as e:
        db.rollback()
        raise bad(e) from None
    record(db, meta, ctx, "mvno.port_requested", "mvno_port", p.id,
           after={"kind": p.kind, "msisdn": p.msisdn, "source": p.source})  # fmt: skip
    return _port_out(p, s, c, _names(db, {s.tenant_id}).get(s.tenant_id, ""))
