"""Customers > Engagement: which automatic emails an account sends its shop's customers.

- `customers.view`    see the journeys, their figures, wording and what was sent
- `customers.manage`  switch them on and off, change timing, rules and wording, send a test

Everything is about one account (tenant_id: the caller's own or one below it). The engine is
services/engagement.py; the wording is the account's own message wording (Settings > Email >
Messages), so both screens always show the same words.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select

from app.core import i18n
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import (
    Branding,
    EngagementMessage,
    EngagementSettings,
    EngagementUsage,
    MailLog,
    MailTemplate,
    PromoCode,
    Promotion,
    Tenant,
)
from app.models.base import utcnow
from app.services import audit, customers, mail, marketing_mail, promotions
from app.services import engagement as svc
from app.services import fulfilment as ful
from app.services.mail_render import TEMPLATE_BY_KEY, sample_values, unknown_variables

router = APIRouter(prefix="/engagement", tags=["customers"])

ViewCtx = Annotated[SessionContext, Depends(require("customers.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("customers.manage"))]
TenantQuery = Annotated[uuid.UUID | None, Query()]
LanguageQuery = Annotated[str | None, Query(max_length=10)]
DAYS = 30


class EngagementJourneyOut(BaseModel):
    key: str
    stage: str
    kind: str
    on: bool
    locked: bool
    recommended: bool
    unit: str | None
    steps: list[int]
    default_steps: list[int]
    low: int
    high: int
    max_steps: int
    takes_offer: bool
    code: str | None
    # The code can't be used now (ended, deleted): the email goes without it.
    code_problem: str | None
    subject: str
    own_wording: bool
    # Switched off for this account in Settings > Email by an account above it.
    blocked: bool
    since: datetime | None
    sent: int
    failed: int
    queued: int
    opened: int
    clicked: int
    orders: int


class EngagementMoney(BaseModel):
    currency: str
    amount: Decimal


class EngagementRulesOut(BaseModel):
    enabled: bool
    hour_from: int
    hour_to: int
    timezone: str
    cap_days: int
    review_url: str | None


class EngagementOverviewOut(BaseModel):
    tenant_id: uuid.UUID
    account_name: str
    can_manage: bool
    rules: EngagementRulesOut
    journeys: list[EngagementJourneyOut]
    days: int
    customers: int
    reachable: int  # of them, who may get marketing emails
    asks_consent: bool  # the shop's checkout asks for it
    mail_ready: bool
    marketing_ready: bool
    from_email: str | None
    orders: int  # paid within two weeks of an email
    sales: list[EngagementMoney]
    last_usage_at: datetime | None  # when usage last arrived from a supplier


class EngagementJourneyIn(BaseModel):
    on: bool
    steps: list[int] | None = Field(default=None, max_length=10)
    code: str | None = Field(default=None, max_length=40)


class EngagementRulesIn(BaseModel):
    enabled: bool
    hour_from: int = Field(ge=0, le=23)
    hour_to: int = Field(ge=1, le=24)
    timezone: str = Field(max_length=64)
    cap_days: int = Field(ge=1, le=60)
    review_url: str | None = Field(default=None, max_length=500)


class EngagementMessageOut(BaseModel):
    key: str
    language: str
    languages: dict[str, str]
    subject: str
    body: str
    button_label: str | None
    has_button: bool
    own: bool
    variables: list[str]


class EngagementMessageIn(BaseModel):
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=10_000)
    button_label: str | None = Field(default=None, max_length=60)


class EngagementPreviewIn(BaseModel):
    language: str | None = Field(default=None, max_length=10)
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)
    button_label: str | None = Field(default=None, max_length=60)
    code: str | None = Field(default=None, max_length=40)


class EngagementPreviewOut(BaseModel):
    subject: str
    html: str


class EngagementTestOut(BaseModel):
    ok: bool
    to: str
    error: str | None = None


class EngagementActivityRow(BaseModel):
    id: str
    journey: str
    step: int | None
    email: str
    customer_id: str | None
    customer_name: str
    status: str
    error: str | None
    created_at: datetime
    sent_at: datetime | None
    opened_at: datetime | None
    clicked_at: datetime | None
    unsubscribed_at: datetime | None


class EngagementActivityOut(BaseModel):
    total: int
    rows: list[EngagementActivityRow]


class EngagementCodeOut(BaseModel):
    code: str
    name: str


def _bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [message])


def _journey(key: str) -> svc.Journey:
    j = svc.BY_KEY.get(key)
    if j is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return j


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, t: Tenant, action: str,
            before: dict[str, Any] | None, after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=t.id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="engagement", entity_id=str(t.id),
        before=before, after=after,
    )  # fmt: skip


def _overview(db: DbDep, ctx: SessionContext, t: Tenant) -> EngagementOverviewOut:
    st = svc.settings_of(db, t.id)
    figures = svc.stats(db, t.id, DAYS)
    language = i18n.account_language(db, t.id)
    journeys = []
    for j in svc.JOURNEYS:
        w = mail.wording_for(db, t.id, j.template, language)
        saved = (st.journeys or {}).get(j.key) or {}
        s = figures[j.key]
        code = svc.code_of(st, j)
        journeys.append(EngagementJourneyOut(
            key=j.key, stage=j.stage, kind=j.kind, on=svc.is_on(db, st, j), locked=j.locked,
            recommended=j.recommended, unit=j.unit, steps=list(svc.steps_of(st, j)),
            default_steps=list(j.steps), low=j.low, high=j.high, max_steps=j.max_steps,
            takes_offer=j.offer, code=code,
            code_problem=svc.offer_problem(db, t.id, code) if code else None,
            subject=w.subject, own_wording=w.owner == t.id, blocked=not w.enabled,
            since=datetime.fromisoformat(saved["since"]) if saved.get("since") else None,
            sent=s.sent, failed=s.failed, queued=s.queued, opened=s.opened, clicked=s.clicked,
            orders=s.orders,
        ))  # fmt: skip
    total, reachable = svc.audience(db, t.id)
    orders, sales = svc.orders_after(db, t.id, DAYS)
    sender = mail.sender_for(db, t.id)
    return EngagementOverviewOut(
        tenant_id=t.id, account_name=t.name, can_manage="customers.manage" in ctx.permissions,
        rules=EngagementRulesOut(enabled=st.enabled, hour_from=st.hour_from, hour_to=st.hour_to,
                       timezone=st.timezone, cap_days=st.cap_days, review_url=st.review_url),
        journeys=journeys, days=DAYS, customers=total, reachable=reachable,
        asks_consent=customers.settings_for(db, t.id).ask_marketing,
        mail_ready=sender is not None,
        marketing_ready=marketing_mail.sender(db, t.id) is not None,
        from_email=sender.from_email if sender else None, orders=orders,
        sales=[EngagementMoney(currency=c, amount=a) for c, a in sorted(sales.items())],
        last_usage_at=db.scalar(select(func.max(EngagementUsage.updated_at))
                                .where(EngagementUsage.tenant_id == t.id)),
    )  # fmt: skip


@router.get("", response_model=EngagementOverviewOut)
def overview(db: DbDep, ctx: ViewCtx, tenant_id: TenantQuery = None) -> EngagementOverviewOut:
    return _overview(db, ctx, tenant_in_scope(db, ctx, tenant_id))


@router.put("/rules", response_model=EngagementOverviewOut)
def put_rules(body: EngagementRulesIn, db: DbDep, meta: MetaDep, ctx: ManageCtx,
              tenant_id: TenantQuery = None) -> EngagementOverviewOut:  # fmt: skip
    """Pause or resume, the hours reminders and marketing go out, and how often marketing may."""
    t = tenant_in_scope(db, ctx, tenant_id)
    try:
        svc.save_rules(db, t.id, **body.model_dump(), actor=ctx.user.email)
    except svc.EngagementError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, t, "engagement.rules_saved", None, body.model_dump())
    return _overview(db, ctx, t)


@router.put("/journeys/{key}", response_model=EngagementOverviewOut)
def put_journey(key: str, body: EngagementJourneyIn, db: DbDep, meta: MetaDep, ctx: ManageCtx,
                tenant_id: TenantQuery = None) -> EngagementOverviewOut:  # fmt: skip
    """Switch one email on or off and set its timing. Only what happens from then on counts."""
    j = _journey(key)
    t = tenant_in_scope(db, ctx, tenant_id)
    before = dict((svc.settings_of(db, t.id).journeys or {}).get(j.key) or {})
    try:
        st = svc.save_journey(db, t.id, key, on=body.on, steps=body.steps, code=body.code,
                              actor=ctx.user.email)  # fmt: skip
    except svc.EngagementError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, t, "engagement.journey_saved", {key: before},
            {key: st.journeys[key]})  # fmt: skip
    return _overview(db, ctx, t)


@router.post("/recommended", response_model=EngagementOverviewOut)
def recommended(db: DbDep, meta: MetaDep, ctx: ManageCtx,
                tenant_id: TenantQuery = None) -> EngagementOverviewOut:  # fmt: skip
    """Switch on every recommended email that is still off."""
    t = tenant_in_scope(db, ctx, tenant_id)
    done = svc.switch_on_recommended(db, t.id, ctx.user.email)
    _record(db, meta, ctx, t, "engagement.recommended_on", None, {"journeys": done})
    return _overview(db, ctx, t)


@router.get("/codes", response_model=list[EngagementCodeOut])
def offer_codes(db: DbDep, ctx: ViewCtx, tenant_id: TenantQuery = None) -> list[EngagementCodeOut]:
    """Promo codes that can go in an email: running promotions with one shared code."""
    t = tenant_in_scope(db, ctx, tenant_id)
    rows = db.execute(
        select(PromoCode, Promotion).join(Promotion, Promotion.id == PromoCode.promotion_id)
        .where(PromoCode.tenant_id == t.id, Promotion.mode == "code",
               Promotion.status == "active")
        .order_by(Promotion.name).limit(100)
    ).tuples()  # fmt: skip
    return [
        EngagementCodeOut(code=c.code, name=p.name)
        for c, p in rows
        if promotions.state(p) == "live"
    ]


# ---------------------------------------------------------------- wording


def _language(db: DbDep, t: Tenant, code: str | None) -> str:
    if code is None:
        return i18n.account_language(db, t.id)
    if not i18n.supported(code):
        raise _bad("Unknown language.")
    return code


def _message_out(db: DbDep, t: Tenant, j: svc.Journey, language: str) -> EngagementMessageOut:
    spec = TEMPLATE_BY_KEY[j.template]
    w = mail.wording_for(db, t.id, j.template, language)
    return EngagementMessageOut(key=j.key, language=language, languages=i18n.languages(),
                      subject=w.subject, body=w.body, button_label=w.button_label,
                      has_button=spec.button_url is not None, own=w.owner == t.id,
                      variables=list(spec.variables))  # fmt: skip


@router.get("/journeys/{key}/message", response_model=EngagementMessageOut)
def get_message(key: str, db: DbDep, ctx: ViewCtx, tenant_id: TenantQuery = None,
                language: LanguageQuery = None) -> EngagementMessageOut:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    return _message_out(db, t, _journey(key), _language(db, t, language))


@router.put("/journeys/{key}/message", response_model=EngagementMessageOut)
def put_message(
    key: str,
    body: EngagementMessageIn,
    db: DbDep,
    meta: MetaDep,
    ctx: ManageCtx,
    tenant_id: TenantQuery = None,
    language: LanguageQuery = None,
) -> EngagementMessageOut:
    j = _journey(key)
    t = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(db, t, language)
    spec = TEMPLATE_BY_KEY[j.template]
    for words in (body.subject, body.body, body.button_label or ""):
        if bad := unknown_variables(words, spec.variables):
            raise _bad(f"Unknown variables: {', '.join(bad)}. Use: {', '.join(spec.variables)}.")
    enabled = mail.wording_for(db, t.id, j.template, lang).enabled
    row = db.get(MailTemplate, (t.id, j.template, lang))
    if row is None:
        row = MailTemplate(tenant_id=t.id, key=j.template, language=lang, subject="", body="")
        db.add(row)
    row.subject, row.body = body.subject.strip(), body.body.strip()
    row.button_label = (body.button_label or "").strip() or None
    row.updated_by, row.enabled = ctx.user.id, enabled
    db.flush()
    _record(db, meta, ctx, t, "engagement.wording_saved", None, {"journey": key, "language": lang})
    return _message_out(db, t, j, lang)


@router.delete("/journeys/{key}/message", response_model=EngagementMessageOut)
def reset_message(
    key: str,
    db: DbDep,
    meta: MetaDep,
    ctx: ManageCtx,
    tenant_id: TenantQuery = None,
    language: LanguageQuery = None,
) -> EngagementMessageOut:
    """Back to the standard words."""
    j = _journey(key)
    t = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(db, t, language)
    row = db.get(MailTemplate, (t.id, j.template, lang))
    if row is not None:
        db.delete(row)
        db.flush()
        _record(db, meta, ctx, t, "engagement.wording_reset", None,
                {"journey": key, "language": lang})  # fmt: skip
    return _message_out(db, t, j, lang)


def _samples(db: DbDep, settings: SettingsDep, t: Tenant, j: svc.Journey, name: str,
             language: str, code: str | None) -> dict[str, str]:  # fmt: skip
    base = svc.public_base(db, settings, t.id)
    shop_name, _ = ful._shop(db, t.id)
    values = {**sample_values(j.template), "account_name": t.name, "shop_name": shop_name,
              "name": name,
              "end_date": svc.date_text(utcnow() + timedelta(days=12), language)}  # fmt: skip
    values["link_url"] = svc.shop_url(db, settings, t.id, base) or values["link_url"]
    if j.offer:
        st = svc.settings_of(db, t.id)
        if code is not None:  # not saved yet: what the screen shows (a copy, never stored)
            st = EngagementSettings(
                tenant_id=t.id, journeys={j.key: {"code": code.strip().upper()}})  # fmt: skip
        values["offer"] = svc.offer_text(db, st, j, language)
    if j.key == "feedback":
        values["link_url"] = svc.settings_of(db, t.id).review_url or ""
    return values


@router.post("/journeys/{key}/preview", response_model=EngagementPreviewOut)
def preview(key: str, body: EngagementPreviewIn, request: Request, db: DbDep, settings: SettingsDep,
            ctx: ViewCtx, tenant_id: TenantQuery = None) -> EngagementPreviewOut:  # fmt: skip
    """The email with sample details, in the account's design (unsaved words included)."""
    j = _journey(key)
    t = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(db, t, body.language)
    saved = mail.wording_for(db, t.id, j.template, lang)
    wording = saved if body.body is None else mail.Wording(
        True, body.subject or saved.subject, body.body, body.button_label, None)  # fmt: skip
    b = db.get(Branding, t.id)
    values = {**mail.common_values(db, settings, t.id, str(request.base_url)),
              **_samples(db, settings, t, j, "Asha", lang, body.code)}  # fmt: skip
    unsubscribe = None
    if j.marketing:
        from app.services.campaigns import texts

        unsubscribe = (texts(lang)["unsubscribe"], "#", marketing_mail.brand(db, t.id).address)
    r = mail.render_for(db, settings, tenant_id=t.id, key=j.template, values=values,
                        logo_url=f"/api/v1/media/{b.logo_file}" if b and b.logo_file else "",
                        wording=wording, language=lang, unsubscribe=unsubscribe)  # fmt: skip
    return EngagementPreviewOut(subject=r.subject, html=r.html)


@router.post("/journeys/{key}/test", response_model=EngagementTestOut)
def send_test(
    key: str,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
    tenant_id: TenantQuery = None,
    language: LanguageQuery = None,
) -> EngagementTestOut:
    """Send the saved email with sample details, only ever to the person asking."""
    j = _journey(key)
    t = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(db, t, language)
    to = ctx.user.email
    values = _samples(db, settings, t, j, ctx.user.full_name.split(" ")[0], lang, None)
    p = svc.compose(db, settings, tenant_id=t.id, template=j.template, to=to, values=values,
                    token=None, language=lang)  # fmt: skip
    if p.conn is None or p.message is None:
        if p.reason == "no mail server":
            return EngagementTestOut(ok=False, to=to, error="No mail server is set up for this"
                                     " account or above it.")  # fmt: skip
        return EngagementTestOut(
            ok=False, to=to, error="This email is switched off in Settings > Email."
        )
    owner = db.get(Tenant, p.sender_tenant_id) if p.sender_tenant_id else None
    error = None
    try:
        mail.check_host(p.conn.host,
                        allow_private=mail.private_hosts_allowed(settings, owner or t))  # fmt: skip
        mail.send_message(p.conn, p.message)
    except mail.MailError as exc:
        error = str(exc)
    db.add(MailLog(tenant_id=t.id, sender_tenant_id=p.sender_tenant_id, template_key="test",
                   to_email=to, subject=p.subject[:200], status="failed" if error else "sent",
                   error=error))  # fmt: skip
    _record(db, meta, ctx, t, "engagement.test_sent", None, {"journey": key, "ok": error is None})
    return EngagementTestOut(ok=error is None, to=to, error=error)


# ---------------------------------------------------------------- what was sent


@router.get("/activity", response_model=EngagementActivityOut)
def activity(
    db: DbDep, ctx: ViewCtx, tenant_id: TenantQuery = None,
    journey: Annotated[str | None, Query(max_length=30)] = None,
    state: Annotated[Literal["queued", "sent", "failed", "skipped", "opened", "clicked"] | None,
                     Query()] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> EngagementActivityOut:  # fmt: skip
    """Emails decided on by Engagement, newest first."""
    t = tenant_in_scope(db, ctx, tenant_id)
    m = EngagementMessage
    where = [m.tenant_id == t.id]
    if journey:
        where.append(m.journey == journey)
    if state == "opened":
        where.append(m.opened_at.is_not(None))
    elif state == "clicked":
        where.append(m.clicked_at.is_not(None))
    elif state:
        where.append(m.status == state)
    if q and q.strip():
        like = "%" + q.strip().replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_") + "%"
        where.append(or_(m.email.like(like), m.name.like(like)))
    total = db.scalar(select(func.count()).select_from(m).where(*where)) or 0
    rows = db.scalars(select(m).where(*where).order_by(m.created_at.desc(), m.id)
                      .offset(offset).limit(limit))  # fmt: skip
    return EngagementActivityOut(total=total, rows=[
        EngagementActivityRow(id=r.id, journey=r.journey, step=r.step, email=r.email,
                    customer_id=r.customer_id, customer_name=r.name, status=r.status,
                    error=r.error, created_at=r.created_at, sent_at=r.sent_at,
                    opened_at=r.opened_at, clicked_at=r.clicked_at,
                    unsubscribed_at=r.unsubscribed_at)
        for r in rows
    ])  # fmt: skip
