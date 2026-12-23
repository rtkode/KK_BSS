"""eSIM alarms: paid orders for a new eSIM still waiting for one (see services/esim_rescue.py).

- `customers.view`    see the alarms of the caller's account and the accounts below it
- `customers.manage`  issue now, switch an alarm (or the account) between automatic and manual,
                      set the timer
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select

from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import EsimAlarm, StoreOrder, Supplier, Tenant
from app.models.base import utcnow
from app.services import audit, partners
from app.services import esim_rescue as svc

router = APIRouter(prefix="/esim-alarms", tags=["customers"])

ViewCtx = Annotated[SessionContext, Depends(require("customers.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("customers.manage"))]
Mode = Literal["auto", "manual"]
RECENT = timedelta(days=7)


class RescueSettingsOut(BaseModel):
    mode: Mode
    minutes: int
    mail_customer: bool
    own: bool
    from_account: str | None = None


class RescueSettingsIn(BaseModel):
    mode: Mode
    minutes: int = Field(ge=svc.MIN_MINUTES, le=svc.MAX_MINUTES)
    mail_customer: bool = True


class AlarmOut(BaseModel):
    id: str
    status: str
    reason: str
    mode: Mode
    tenant_id: uuid.UUID
    account_name: str
    own_account: bool
    order_id: str
    order_number: str
    order_mode: str
    customer_id: str | None
    customer_email: str
    plan_name: str
    supplier_name: str | None
    total: str
    paid_at: datetime | None
    raised_at: datetime
    due_at: datetime
    attempts: int
    last_try_at: datetime | None
    last_result: str | None
    customer_mailed_at: datetime | None
    resolved_at: datetime | None
    resolved_how: str | None
    resolved_by: str | None
    iccid: str | None
    # An eSIM the customer already holds from another order (open alarms only), so nobody
    # mistakes it for this order's eSIM.
    held_iccid: str | None = None
    held_order: str | None = None
    held_why: str | None = None


class AlarmsOut(BaseModel):
    now: datetime
    settings: RescueSettingsOut
    can_manage: bool
    open: list[AlarmOut]
    recent: list[AlarmOut]
    resolved_7d: int
    auto_resolved_7d: int


class ModeIn(BaseModel):
    mode: Mode


class IssueOut(BaseModel):
    ok: bool
    message: str
    alarm: AlarmOut


class EsimDiagnosisDetail(BaseModel):
    key: str
    count: int
    account_id: str | None = None
    account_name: str | None = None


class EsimDiagnosisStep(BaseModel):
    key: str
    kept: int
    lost: int
    details: list[EsimDiagnosisDetail]


class EsimHeld(BaseModel):
    iccid: str
    msisdn: str | None
    plan_name: str
    order_number: str | None
    supplier_name: str | None
    chosen: bool
    why: str


class EsimDiagnosisOut(BaseModel):
    alarm: AlarmOut
    order_number: str
    plan_name: str
    seller_id: str
    seller_name: str
    own_account: bool
    supplier_id: str | None
    supplier_name: str | None
    service: str
    supply_type: str | None
    chain: list[str]
    steps: list[EsimDiagnosisStep]
    issuable: int
    blocked_at: str | None
    other_suppliers_available: int
    customer_esims: list[EsimHeld]


def _settings_out(db: DbDep, tenant_id: uuid.UUID) -> RescueSettingsOut:
    eff = svc.settings_for(db, tenant_id)
    src = db.get(Tenant, eff.from_tenant_id) if eff.from_tenant_id and not eff.own else None
    return RescueSettingsOut(mode=eff.mode, minutes=eff.minutes,
                             mail_customer=eff.mail_customer, own=eff.own,
                             from_account=src.name if src else None)  # fmt: skip


def _out(db: DbDep, ctx: SessionContext, rows: list[EsimAlarm]) -> list[AlarmOut]:
    if not rows:
        return []
    orders = {o.id: o for o in db.scalars(
        select(StoreOrder).where(StoreOrder.id.in_([a.order_id for a in rows])))}  # fmt: skip
    names = {t.id: t.name for t in db.scalars(
        select(Tenant).where(Tenant.id.in_({a.tenant_id for a in rows})))}  # fmt: skip
    sids = {o.supplier_id for o in orders.values() if o.supplier_id}
    suppliers = {s.id: s.name for s in db.scalars(select(Supplier).where(Supplier.id.in_(sids)))} \
        if sids else {}  # fmt: skip
    out = []
    for a in rows:
        o = orders.get(a.order_id)
        if o is None:
            continue
        held = svc.customer_esims(db, o)[:1] if a.status == "open" else []
        out.append(AlarmOut(
            id=a.id, status=a.status, reason=a.reason, mode=a.mode,
            tenant_id=a.tenant_id, account_name=names.get(a.tenant_id, ""),
            own_account=a.tenant_id == ctx.user.tenant_id, order_id=o.id,
            order_number=o.number, order_mode=o.mode, customer_id=o.customer_id,
            customer_email=o.email, plan_name=o.plan_name,
            supplier_name=suppliers.get(o.supplier_id) if o.supplier_id else None,
            total=f"{o.total:.2f} {o.currency}", paid_at=o.paid_at, raised_at=a.raised_at,
            due_at=a.due_at, attempts=a.attempts, last_try_at=a.last_try_at,
            last_result=a.last_result, customer_mailed_at=a.customer_mailed_at,
            resolved_at=a.resolved_at, resolved_how=a.resolved_how, resolved_by=a.resolved_by,
            iccid=a.iccid,
            held_iccid=held[0]["iccid"] if held else None,
            held_order=held[0]["order_number"] if held else None,
            held_why=held[0]["why"] if held else None,
        ))  # fmt: skip
    return out


def _alarm(db: DbDep, ctx: SessionContext, alarm_id: str) -> EsimAlarm:
    a = db.get(EsimAlarm, alarm_id[:36])
    if a is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, a.tenant_id)
    return a


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, entity_id: str,
            before: dict[str, object] | None, after: dict[str, object] | None,
            entity: str = "esim_alarm") -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity, entity_id=entity_id, before=before,
        after=after,
    )  # fmt: skip


@router.get("", response_model=AlarmsOut)
def list_alarms(db: DbDep, settings: SettingsDep, mailer: MailerDep, ctx: ViewCtx) -> AlarmsOut:
    """Open alarms (oldest first) and the ones closed in the last 7 days, for the dashboard.
    Reading also closes alarms whose order was dealt with in the meantime."""
    scope = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    now = utcnow()
    open_rows = list(db.scalars(
        select(EsimAlarm).where(EsimAlarm.tenant_id.in_(scope), EsimAlarm.status == "open")
        .order_by(EsimAlarm.raised_at).limit(200)
    ))  # fmt: skip
    closed = False
    for a in open_rows:
        o = db.get(StoreOrder, a.order_id)
        if o is not None and svc._settle(db, a, o, "manual", None):
            closed = True
    if closed:
        db.flush()
        open_rows = [a for a in open_rows if a.status == "open"]
    since = now - RECENT
    recent = list(db.scalars(
        select(EsimAlarm).where(EsimAlarm.tenant_id.in_(scope), EsimAlarm.status != "open",
                                or_(EsimAlarm.resolved_at >= since, EsimAlarm.raised_at >= since))
        .order_by(EsimAlarm.resolved_at.desc()).limit(50)
    ))  # fmt: skip
    resolved = [a for a in recent if a.status == "resolved"]
    return AlarmsOut(
        now=now, settings=_settings_out(db, ctx.user.tenant_id),
        can_manage="customers.manage" in ctx.permissions,
        open=_out(db, ctx, open_rows), recent=_out(db, ctx, recent[:10]),
        resolved_7d=len(resolved),
        auto_resolved_7d=sum(1 for a in resolved if a.resolved_how == "auto"),
    )  # fmt: skip


@router.get("/settings", response_model=RescueSettingsOut)
def get_settings(db: DbDep, ctx: ViewCtx) -> RescueSettingsOut:
    return _settings_out(db, ctx.user.tenant_id)


@router.put("/settings", response_model=RescueSettingsOut)
def put_settings(body: RescueSettingsIn, db: DbDep, meta: MetaDep,
                 ctx: ManageCtx) -> RescueSettingsOut:  # fmt: skip
    """The caller's account: automatic or manual, the timer, the customer email. Accounts below
    without their own settings follow it."""
    before = _settings_out(db, ctx.user.tenant_id)
    try:
        svc.save_settings(db, ctx.user.tenant_id, mode=body.mode, minutes=body.minutes,
                          mail_customer=body.mail_customer, actor=ctx.user.email)  # fmt: skip
    except svc.RescueError as e:
        raise _bad(str(e)) from None
    after = _settings_out(db, ctx.user.tenant_id)
    _record(db, meta, ctx, "esim_rescue.settings_updated", str(ctx.user.tenant_id),
            before.model_dump(), after.model_dump(), "tenant")  # fmt: skip
    return after


@router.put("/{alarm_id}/mode", response_model=AlarmOut)
def put_mode(alarm_id: str, body: ModeIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> AlarmOut:
    """Switch one alarm between automatic (the timer issues the eSIM) and manual."""
    a = _alarm(db, ctx, alarm_id)
    before = a.mode
    try:
        svc.set_mode(db, a, body.mode)
    except svc.RescueError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "esim_rescue.mode_changed", a.id, {"mode": before}, {"mode": a.mode})
    return _out(db, ctx, [a])[0]


@router.post("/{alarm_id}/issue", response_model=IssueOut)
def issue_now(alarm_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
              mailer: MailerDep, ctx: ManageCtx) -> IssueOut:  # fmt: skip
    """Try to issue the order's eSIM now, whatever the timer says."""
    a = _alarm(db, ctx, alarm_id)
    try:
        ok = svc.try_issue(db, settings, mailer.send, a, fallback_url=mailer.fallback_url,
                           actor=ctx.user.email)  # fmt: skip
    except svc.RescueError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "esim_rescue.issue_now", a.id, None,
            {"ok": ok, "iccid": a.iccid, "result": a.last_result})  # fmt: skip
    if ok:
        msg = f"eSIM {a.iccid} issued and emailed to the customer."
    elif a.status != "open":
        msg = a.last_result or "This order no longer needs an eSIM."
    else:
        msg = a.last_result or "Still no matching eSIM in stock. Load stock and try again."
    return IssueOut(ok=ok, message=msg, alarm=_out(db, ctx, [a])[0])


@router.get("/{alarm_id}/diagnosis", response_model=EsimDiagnosisOut)
def diagnosis(alarm_id: str, db: DbDep, ctx: ViewCtx) -> EsimDiagnosisOut:
    """Why the eSIM wasn't issued: the eSIM the plan needs and the supplier's eSIMs checked one
    rule at a time, so the step that leaves none is the reason."""
    a = _alarm(db, ctx, alarm_id)
    d = svc.diagnose(db, a)
    return EsimDiagnosisOut(alarm=_out(db, ctx, [a])[0],
                        own_account=a.tenant_id == ctx.user.tenant_id, **d)  # fmt: skip
