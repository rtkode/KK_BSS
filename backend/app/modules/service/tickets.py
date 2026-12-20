"""Support tickets (Customer Service, part "service.tickets").

- `tickets.view`    see tickets, the customer's details on them and the suggested fixes
- `tickets.work`    reply, change status and owner, run the one-click fixes
- `tickets.manage`  categories and time limits, escalation, who handles the tickets of the
                    accounts below, reports

A user sees the tickets their account (or an account below) handles, and the tickets of
customers of their account and those below (also while an account above handles them). They
work only the tickets their account or one below handles.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import ColumnElement, and_, case, func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import (
    ChatConversation,
    Customer,
    SupportCategory,
    SupportSettings,
    SupportTicket,
    Tenant,
    User,
)
from app.models.base import utcnow
from app.models.support import (
    CATEGORY_KINDS,
    OPEN_STATUSES,
    TICKET_CHANNELS,
    TICKET_PRIORITIES,
    TICKET_STATUSES,
)
from app.services import audit, partners, service_care
from app.services import support as svc
from app.services import support_assist as assist

router = APIRouter(prefix="/support", tags=["support"])

ViewCtx = Annotated[SessionContext, Depends(require("tickets.view"))]
WorkCtx = Annotated[SessionContext, Depends(require("tickets.work"))]
ManageCtx = Annotated[SessionContext, Depends(require("tickets.manage"))]
TenantQ = Annotated[uuid.UUID | None, Query()]
Status = Literal["new", "open", "waiting_customer", "resolved", "closed"]
Priority = Literal["low", "normal", "high", "urgent"]
Kind = Literal[
    "network", "data", "esim", "activation", "billing", "refund", "plan", "account", "other"
]
View = Literal["mine", "unassigned", "open", "waiting", "overdue", "resolved", "all"]


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _scope(db: Session, ctx: SessionContext) -> list[uuid.UUID]:
    return partners.descendants(db, ctx.user.tenant_id, include_self=True) or [uuid.uuid4()]


def _visible(ids: list[uuid.UUID]) -> ColumnElement[bool]:
    return or_(SupportTicket.handler_tenant_id.in_(ids), SupportTicket.tenant_id.in_(ids))


def _mail(mailer: MailerDep, settings: SettingsDep, request: Request) -> svc.Mail:
    return svc.Mail(mailer.send, (settings.public_base_url or str(request.base_url)).rstrip("/"))


def _record(
    db: Session,
    meta: MetaDep,
    ctx: SessionContext,
    action: str,
    entity_id: str,
    after: dict[str, Any] | None = None,
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="support_ticket",
        entity_id=entity_id,
        after=after,
    )


def _ticket(db: Session, ctx: SessionContext, ticket_id: str) -> SupportTicket:
    t = db.get(SupportTicket, ticket_id)
    ids = set(_scope(db, ctx))
    if t is None or (t.handler_tenant_id not in ids and t.tenant_id not in ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _workable(db: Session, ctx: SessionContext, ticket_id: str) -> SupportTicket:
    t = _ticket(db, ctx, ticket_id)
    if t.handler_tenant_id not in set(_scope(db, ctx)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "handled_above")
    return t


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}


# ================================================================ rows


class TicketRow(BaseModel):
    id: str
    number: str
    subject: str
    customer_name: str | None
    customer_email: str
    kind: str
    category_id: str | None
    category_name: str | None
    subcategory: str | None
    priority: str
    status: str
    channel: str
    assignee_id: uuid.UUID | None
    assignee_name: str | None
    tenant_id: uuid.UUID
    tenant_name: str
    handler_tenant_id: uuid.UUID
    handler_name: str
    country_iso2: str | None
    created_at: datetime
    updated_at: datetime
    due_at: datetime | None
    due_kind: str | None
    overdue: bool
    breached: bool
    escalation_level: int
    unread: int
    rating: int | None
    can_work: bool


def _due(t: SupportTicket) -> tuple[datetime | None, str | None]:
    if t.status in ("resolved", "closed", "waiting_customer"):
        return None, None
    if t.first_response_at is None:
        return t.first_response_due, "first_response"
    return t.resolve_due, "resolve"


def _rows(db: Session, ctx: SessionContext, rows: list[SupportTicket]) -> list[TicketRow]:
    names = _names(db, {t.tenant_id for t in rows} | {t.handler_tenant_id for t in rows})
    cats = {
        c.id: c.name
        for c in db.scalars(
            select(SupportCategory).where(
                SupportCategory.id.in_({t.category_id for t in rows if t.category_id} or {"-"})
            )
        )
    }
    mine = set(_scope(db, ctx))
    work = "tickets.work" in ctx.permissions
    now = utcnow()
    out = []
    for t in rows:
        due, dk = _due(t)
        out.append(
            TicketRow(
                id=t.id,
                number=t.number,
                subject=t.subject,
                customer_name=t.customer_name,
                customer_email=t.customer_email,
                kind=t.kind,
                category_id=t.category_id,
                category_name=cats.get(t.category_id or ""),
                subcategory=t.subcategory,
                priority=t.priority,
                status=t.status,
                channel=t.channel,
                assignee_id=t.assignee_id,
                assignee_name=t.assignee_name,
                tenant_id=t.tenant_id,
                tenant_name=names.get(t.tenant_id, ""),
                handler_tenant_id=t.handler_tenant_id,
                handler_name=names.get(t.handler_tenant_id, ""),
                country_iso2=t.country_iso2,
                created_at=t.created_at,
                updated_at=t.updated_at,
                due_at=due,
                due_kind=dk,
                overdue=bool(due and due < now),
                breached=t.breached,
                escalation_level=t.escalation_level,
                unread=t.unread,
                rating=t.rating,
                can_work=work and t.handler_tenant_id in mine,
            )
        )
    return out


class Counts(BaseModel):
    mine: int
    unassigned: int
    open: int
    waiting: int
    overdue: int
    resolved: int
    all: int


class TicketPage(BaseModel):
    rows: list[TicketRow]
    total: int
    counts: Counts


def _view_filter(view: View, ctx: SessionContext, now: datetime) -> list[ColumnElement[bool]]:
    open_ = SupportTicket.status.in_(("new", "open"))
    due = case(
        (SupportTicket.first_response_at.is_(None), SupportTicket.first_response_due),
        else_=SupportTicket.resolve_due,
    )
    filters: dict[str, list[ColumnElement[bool]]] = {
        "mine": [SupportTicket.assignee_id == ctx.user.id, SupportTicket.status.in_(OPEN_STATUSES)],
        "unassigned": [SupportTicket.assignee_id.is_(None), open_],
        "open": [SupportTicket.status.in_(OPEN_STATUSES)],
        "waiting": [SupportTicket.status == "waiting_customer"],
        "overdue": [open_, due < now],
        "resolved": [SupportTicket.status.in_(("resolved", "closed"))],
        "all": [],
    }
    return filters[view]


@router.get("/tickets", response_model=TicketPage)
def list_tickets(
    db: DbDep,
    ctx: ViewCtx,
    view: View = "open",
    q: str | None = Query(None, max_length=100),
    kind: Kind | None = None,
    priority: Priority | None = None,
    status_: Annotated[Status | None, Query(alias="status")] = None,
    tenant_id: TenantQ = None,
    assignee_id: uuid.UUID | None = None,
    offset: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
) -> TicketPage:
    ids = _scope(db, ctx)
    base: list[ColumnElement[bool]] = [_visible(ids)]
    if tenant_id is not None:
        tid = tenant_in_scope(db, ctx, tenant_id).id
        base.append(or_(SupportTicket.tenant_id == tid, SupportTicket.handler_tenant_id == tid))
    now = utcnow()
    counts = {}
    for v in ("mine", "unassigned", "open", "waiting", "overdue", "resolved", "all"):
        counts[v] = (
            db.scalar(
                select(func.count())
                .select_from(SupportTicket)
                .where(*base, *_view_filter(v, ctx, now))
            )
            or 0
        )
    where = [*base, *_view_filter(view, ctx, now)]
    if q:
        like = f"%{q.strip()}%"
        where.append(
            or_(
                SupportTicket.number.ilike(like),
                SupportTicket.subject.ilike(like),
                SupportTicket.customer_email.ilike(like),
                SupportTicket.customer_name.ilike(like),
                SupportTicket.description.ilike(like),
            )
        )
    if kind:
        where.append(SupportTicket.kind == kind)
    if priority:
        where.append(SupportTicket.priority == priority)
    if status_:
        where.append(SupportTicket.status == status_)
    if assignee_id:
        where.append(SupportTicket.assignee_id == assignee_id)
    total = db.scalar(select(func.count()).select_from(SupportTicket).where(*where)) or 0
    prio = case(
        (SupportTicket.priority == "urgent", 0),
        (SupportTicket.priority == "high", 1),
        (SupportTicket.priority == "normal", 2),
        else_=3,
    )
    done = SupportTicket.status.in_(("resolved", "closed"))
    order = (
        [SupportTicket.updated_at.desc()]
        if view in ("resolved", "all")
        else [
            prio,
            SupportTicket.next_escalation_at.is_(None),
            SupportTicket.next_escalation_at,
            SupportTicket.created_at,
        ]
    )
    rows = list(
        db.scalars(
            select(SupportTicket).where(*where).order_by(done, *order).offset(offset).limit(limit)
        )
    )
    return TicketPage(rows=_rows(db, ctx, rows), total=total, counts=Counts(**counts))


# ================================================================ one ticket


class TicketEventOut(BaseModel):
    id: str
    kind: str
    body: str | None
    author: str | None
    public: bool
    data: dict[str, Any]
    created_at: datetime


class FixActionOut(BaseModel):
    key: str
    label: str
    service_id: str | None


class PlanOut(BaseModel):
    id: str
    title: str
    subtitle: str | None = None
    data: str | None = None
    days: int | None = None
    price: float | None = None
    currency: str | None = None


class SuggestionOut(BaseModel):
    key: str
    title: str
    detail: str
    tone: str
    score: float
    actions: list[FixActionOut]
    reply: str | None
    asks: bool
    plans: list[PlanOut]
    url: str | None
    fixed: int
    fixed_rating: float | None


class FactOut(BaseModel):
    label: str
    value: str
    tone: str


class SimilarOut(BaseModel):
    id: str
    number: str
    subject: str
    resolution: str | None
    rating: int | None


class DiagnosisOut(BaseModel):
    kind: str
    country: str | None
    country_name: str
    country_source: str | None
    facts: list[FactOut]
    suggestions: list[SuggestionOut]
    orders: list[dict[str, Any]]
    services: list[dict[str, Any]]
    similar: list[SimilarOut]
    outage: int


class TicketOut(TicketRow):
    description: str
    customer_phone: str | None
    customer_id: str | None
    service_id: str | None
    order_id: str | None
    conversation_id: str | None
    device: str | None
    first_response_due: datetime | None
    first_response_at: datetime | None
    resolve_due: datetime | None
    resolved_at: datetime | None
    closed_at: datetime | None
    resolution: str | None
    fix_key: str | None
    rating_comment: str | None
    tags: list[str]
    reopened: int
    customer_url: str
    events: list[TicketEventOut]
    diagnosis: DiagnosisOut


def _plan(p: dict[str, Any]) -> PlanOut:
    return PlanOut(
        id=str(p.get("id")),
        title=str(p.get("title")),
        subtitle=p.get("subtitle"),
        data=p.get("data"),
        days=p.get("days"),
        price=p.get("price"),
        currency=p.get("currency"),
    )


def _out(
    db: Session, ctx: SessionContext, settings: SettingsDep, request: Request, t: SupportTicket
) -> TicketOut:
    row = _rows(db, ctx, [t])[0]
    d = assist.diagnose(db, settings, t)
    base = (settings.public_base_url or str(request.base_url)).rstrip("/")
    return TicketOut(
        **row.model_dump(),
        description=t.description,
        customer_phone=t.customer_phone,
        customer_id=t.customer_id,
        service_id=t.service_id,
        order_id=t.order_id,
        conversation_id=t.conversation_id,
        device=t.device,
        first_response_due=t.first_response_due,
        first_response_at=t.first_response_at,
        resolve_due=t.resolve_due,
        resolved_at=t.resolved_at,
        closed_at=t.closed_at,
        resolution=t.resolution,
        fix_key=t.fix_key,
        rating_comment=t.rating_comment,
        tags=t.tags or [],
        reopened=t.reopened,
        customer_url=svc.ticket_url(t, base),
        events=[
            TicketEventOut(
                id=e.id,
                kind=e.kind,
                body=e.body,
                author=e.author,
                public=e.public,
                data=e.data or {},
                created_at=e.created_at,
            )
            for e in svc.events(db, t)
        ],
        diagnosis=DiagnosisOut(
            kind=d.kind,
            country=d.country,
            country_name=d.country_name,
            country_source=d.country_source,
            facts=[FactOut(label=f.label, value=f.value, tone=f.tone) for f in d.facts],
            suggestions=[
                SuggestionOut(
                    key=s.key,
                    title=s.title,
                    detail=s.detail,
                    tone=s.tone,
                    score=round(s.score, 1),
                    actions=[
                        FixActionOut(key=a.key, label=a.label, service_id=a.service_id)
                        for a in s.actions
                    ],
                    reply=s.reply,
                    asks=s.asks,
                    plans=[_plan(p) for p in s.plans],
                    url=s.url,
                    fixed=s.fixed,
                    fixed_rating=s.fixed_rating,
                )
                for s in d.suggestions
            ],
            orders=d.orders,
            services=d.services,
            similar=[
                SimilarOut(
                    id=x.id,
                    number=x.number,
                    subject=x.subject,
                    resolution=x.resolution,
                    rating=x.rating,
                )
                for x in d.similar
            ],
            outage=d.outage,
        ),
    )


@router.get("/tickets/{ticket_id}", response_model=TicketOut)
def get_ticket(
    ticket_id: str, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> TicketOut:
    t = _ticket(db, ctx, ticket_id)
    if (
        t.unread
        and t.handler_tenant_id in set(_scope(db, ctx))
        and t.assignee_id
        in (
            None,
            ctx.user.id,
        )
    ):
        t.unread = 0
    return _out(db, ctx, settings, request, t)


class TicketIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    email: EmailStr
    name: str | None = Field(None, max_length=120)
    phone: str | None = Field(None, max_length=30)
    subject: str = Field(min_length=3, max_length=200)
    description: str = Field(min_length=3, max_length=10000)
    category_id: str | None = None
    priority: Priority | None = None
    order_number: str | None = Field(None, max_length=24)
    customer_id: str | None = None
    service_id: str | None = None
    country: str | None = Field(None, min_length=2, max_length=2)
    channel: Literal["agent", "phone", "email", "whatsapp"] = "agent"
    assign_to_me: bool = False


@router.post("/tickets", response_model=TicketOut, status_code=201)
def create_ticket(
    body: TicketIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    mailer: MailerDep,
    ctx: WorkCtx,
) -> TicketOut:
    tenant = body.tenant_id
    if tenant is None and body.customer_id:
        c = db.get(Customer, body.customer_id)
        tenant = c.tenant_id if c else None
    tid = tenant_in_scope(db, ctx, tenant).id
    t = svc.create(
        db,
        tenant_id=tid,
        email=str(body.email),
        subject=body.subject,
        description=body.description,
        channel=body.channel,
        name=body.name,
        phone=body.phone,
        category_id=body.category_id,
        priority=body.priority,
        customer_id=body.customer_id,
        service_id=body.service_id,
        order_number=body.order_number,
        country=body.country,
        actor=ctx.user.full_name,
        mail=_mail(mailer, settings, request),
    )
    if body.assign_to_me and t.handler_tenant_id in set(_scope(db, ctx)):
        svc.assign(db, t, ctx.user, ctx.user.full_name)
    _record(db, meta, ctx, "support.ticket_created", t.id, {"number": t.number})
    return _out(db, ctx, settings, request, t)


class TicketReplyIn(BaseModel):
    body: str = Field(min_length=1, max_length=10000)
    internal: bool = False
    then: Status | None = None
    resolution: str | None = Field(None, max_length=5000)
    fix_key: str | None = Field(None, max_length=40)


@router.post("/tickets/{ticket_id}/reply", response_model=TicketOut)
def reply(
    ticket_id: str,
    body: TicketReplyIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
    ctx: WorkCtx,
) -> TicketOut:
    t = _workable(db, ctx, ticket_id)
    mail = _mail(mailer, settings, request)
    try:
        if body.then == "resolved":
            svc.reply(db, t, body.body, ctx.user, internal=body.internal, mail=None)
            svc.set_status(
                db,
                t,
                "resolved",
                ctx.user.full_name,
                resolution=body.resolution or body.body,
                fix_key=body.fix_key,
                mail=mail,
            )
        else:
            svc.reply(db, t, body.body, ctx.user, internal=body.internal, then=body.then, mail=mail)
    except svc.TicketError as e:
        raise _bad(str(e)) from None
    return _out(db, ctx, settings, request, t)


class TicketStatusIn(BaseModel):
    status: Status
    resolution: str | None = Field(None, max_length=5000)
    fix_key: str | None = Field(None, max_length=40)


@router.post("/tickets/{ticket_id}/status", response_model=TicketOut)
def change_status(
    ticket_id: str,
    body: TicketStatusIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    mailer: MailerDep,
    ctx: WorkCtx,
) -> TicketOut:
    t = _workable(db, ctx, ticket_id)
    try:
        svc.set_status(
            db,
            t,
            body.status,
            ctx.user.full_name,
            resolution=body.resolution,
            fix_key=body.fix_key,
            mail=_mail(mailer, settings, request),
        )
    except svc.TicketError as e:
        raise _bad(str(e)) from None
    if t.assignee_id is None:
        svc.assign(db, t, ctx.user, ctx.user.full_name)
    _record(db, meta, ctx, "support.ticket_status", t.id, {"status": t.status})
    return _out(db, ctx, settings, request, t)


class TicketUpdate(BaseModel):
    priority: Priority | None = None
    category_id: str | None = None
    subcategory: str | None = Field(None, max_length=80)
    assignee_id: uuid.UUID | None = None
    unassign: bool = False
    country: str | None = Field(None, max_length=2)
    service_id: str | None = None
    tags: list[Annotated[str, Field(max_length=30)]] | None = Field(None, max_length=10)


@router.put("/tickets/{ticket_id}", response_model=TicketOut)
def update_ticket(
    ticket_id: str,
    body: TicketUpdate,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    ctx: WorkCtx,
) -> TicketOut:
    t = _workable(db, ctx, ticket_id)
    who = ctx.user.full_name
    if body.priority and body.priority != t.priority:
        svc.event(db, t, "priority", None, who, data={"from": t.priority, "to": body.priority})
        t.priority = body.priority
    if body.category_id and body.category_id != t.category_id:
        c = db.get(SupportCategory, body.category_id)
        if c is None or c.tenant_id != t.tenant_id:
            raise _bad("Unknown category.")
        svc.event(db, t, "category", None, who, data={"to": c.name})
        t.category_id, t.kind = c.id, c.kind
        t.subcategory = None
    if body.subcategory is not None:
        t.subcategory = body.subcategory.strip() or None
    if body.unassign:
        svc.assign(db, t, None, who)
    elif body.assignee_id and body.assignee_id != t.assignee_id:
        u = db.get(User, body.assignee_id)
        if u is None or u.id not in {x.id for x in svc.agents(db, t.handler_tenant_id)}:
            raise _bad("That person can't work this ticket.")
        svc.assign(db, t, u, who)
    if body.country is not None:
        t.country_iso2 = body.country.upper()[:2] or None
    if body.service_id is not None:
        c2 = db.get(Customer, t.customer_id) if t.customer_id else None
        if c2 is None or body.service_id not in {s.id for s in c2.services}:
            raise _bad("That eSIM isn't this customer's.")
        t.service_id = body.service_id
    if body.tags is not None:
        t.tags = sorted({x.strip().lower() for x in body.tags if x.strip()})
    return _out(db, ctx, settings, request, t)


@router.post("/tickets/{ticket_id}/take", response_model=TicketOut)
def take(
    ticket_id: str, request: Request, db: DbDep, settings: SettingsDep, ctx: WorkCtx
) -> TicketOut:
    t = _workable(db, ctx, ticket_id)
    if t.assignee_id != ctx.user.id:
        svc.assign(db, t, ctx.user, ctx.user.full_name)
    if t.status == "new":
        svc.set_status(db, t, "open", ctx.user.full_name)
    return _out(db, ctx, settings, request, t)


class FixIn(BaseModel):
    key: Literal["resend_esim", "issue_esim", "send_how_to", "resume_service"]
    service_id: str


class FixOut(BaseModel):
    ok: bool
    message: str
    ticket: TicketOut


@router.post("/tickets/{ticket_id}/fix", response_model=FixOut)
def run_fix(
    ticket_id: str,
    body: FixIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    mailer: MailerDep,
    ctx: WorkCtx,
) -> FixOut:
    t = _workable(db, ctx, ticket_id)
    try:
        msg = svc.run_fix(db, settings, mailer.send, t, body.key, body.service_id, ctx.user)
        ok = True
    except svc.TicketError as e:
        msg, ok = str(e), False
    _record(db, meta, ctx, "support.ticket_fix", t.id, {"fix": body.key, "ok": ok})
    return FixOut(ok=ok, message=msg, ticket=_out(db, ctx, settings, request, t))


class EscalateIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


@router.post("/tickets/{ticket_id}/escalate", response_model=TicketOut)
def escalate(
    ticket_id: str,
    body: EscalateIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    ctx: WorkCtx,
) -> TicketOut:
    t = _workable(db, ctx, ticket_id)
    svc.escalate(db, t, f"{ctx.user.full_name}: {body.reason}")
    return _out(db, ctx, settings, request, t)


@router.post("/from-chat/{conv_id}", response_model=TicketOut, status_code=201)
def from_chat(
    conv_id: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
    ctx: WorkCtx,
) -> TicketOut:
    c = db.get(ChatConversation, conv_id)
    if c is None or c.tenant_id not in set(_scope(db, ctx)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if not c.email:
        raise _bad("This chat has no email address: ask the customer for one first.")
    t = svc.from_chat(db, c, "", mail=_mail(mailer, settings, request))
    t.channel = "chatbot"
    if t.handler_tenant_id in set(_scope(db, ctx)):
        svc.assign(db, t, ctx.user, ctx.user.full_name)
    return _out(db, ctx, settings, request, t)


# ================================================================ helpers for the workspace


class AgentOut(BaseModel):
    id: uuid.UUID
    name: str
    email: str
    open: int


class CategoryOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    name: str
    kind: str
    description: str | None
    subcategories: list[str]
    keywords: list[str]
    questions: list[str]
    # What the chatbot asks when `questions` is empty.
    default_questions: list[str]
    priority: str
    first_response_minutes: int
    resolve_minutes: int
    visible: bool
    active: bool
    sort_order: int


def _cat_out(c: SupportCategory) -> CategoryOut:
    return CategoryOut(
        id=c.id,
        tenant_id=c.tenant_id,
        name=c.name,
        kind=c.kind,
        description=c.description,
        subcategories=c.subcategories or [],
        keywords=c.keywords or [],
        questions=c.questions or [],
        default_questions=service_care.questions_for(None, "en", c.kind),
        priority=c.priority,
        first_response_minutes=c.first_response_minutes,
        resolve_minutes=c.resolve_minutes,
        visible=c.visible,
        active=c.active,
        sort_order=c.sort_order,
    )


class Workspace(BaseModel):
    can_work: bool
    can_manage: bool
    tickets_on: bool
    handled_by_name: str
    me: uuid.UUID
    agents: list[AgentOut]
    categories: list[CategoryOut]
    statuses: list[str]
    priorities: list[str]
    kinds: list[str]
    channels: list[str]


def _agents(db: Session, tenant_id: uuid.UUID) -> list[AgentOut]:
    people = svc.agents(db, tenant_id)
    load = svc.open_load(db, [u.id for u in people])
    return [
        AgentOut(id=u.id, name=u.full_name, email=u.email, open=load.get(u.id, 0)) for u in people
    ]


@router.get("/workspace", response_model=Workspace)
def workspace(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> Workspace:
    tid = tenant_in_scope(db, ctx, tenant_id).id
    handler = svc.handler_for(db, tid)
    h = db.get(Tenant, handler)
    return Workspace(
        can_work="tickets.work" in ctx.permissions,
        can_manage="tickets.manage" in ctx.permissions,
        tickets_on=svc.tickets_on(db, tid),
        handled_by_name=h.name if h else "",
        me=ctx.user.id,
        agents=_agents(db, ctx.user.tenant_id),
        categories=[_cat_out(c) for c in svc.categories(db, tid)],
        statuses=list(TICKET_STATUSES),
        priorities=list(TICKET_PRIORITIES),
        kinds=list(CATEGORY_KINDS),
        channels=list(TICKET_CHANNELS),
    )


class CustomerHit(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    name: str
    phone: str | None
    esims: int


@router.get("/customers", response_model=list[CustomerHit])
def find_customers(
    db: DbDep, ctx: WorkCtx, q: str = Query(min_length=2, max_length=100)
) -> list[CustomerHit]:
    """Customers to open a ticket for (email, name or phone)."""
    like = f"%{q.strip()}%"
    rows = list(
        db.scalars(
            select(Customer)
            .where(
                Customer.tenant_id.in_(_scope(db, ctx)),
                or_(
                    Customer.email.ilike(like),
                    Customer.first_name.ilike(like),
                    Customer.last_name.ilike(like),
                    Customer.phone.ilike(like),
                ),
            )
            .order_by(Customer.updated_at.desc())
            .limit(8)
        )
    )
    names = _names(db, {c.tenant_id for c in rows})
    return [
        CustomerHit(
            id=c.id,
            tenant_id=c.tenant_id,
            tenant_name=names.get(c.tenant_id, ""),
            email=c.email,
            name=" ".join(x for x in (c.first_name, c.last_name) if x),
            phone=c.phone,
            esims=len(c.services),
        )
        for c in rows
    ]


# ================================================================ settings


class AccountHandling(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    depth: int
    tickets_on: bool
    handled_by: str
    handler_name: str
    open: int


class SupportSettingsOut(BaseModel):
    tenant_id: uuid.UUID
    handled_by: str
    handler_name: str
    auto_assign: str
    escalate: bool
    team_lead_id: uuid.UUID | None
    escalate_up_level: int
    escalation_minutes: int
    auto_close_days: int
    ask_rating: bool
    email_customer: bool
    chatbot_tickets: bool
    categories: list[CategoryOut]
    agents: list[AgentOut]
    below: list[AccountHandling]
    customer_form_url: str | None


def _settings_out(
    db: Session, settings: SettingsDep, request: Request, ctx: SessionContext, tid: uuid.UUID
) -> SupportSettingsOut:
    s = svc.settings_for(db, tid)
    handler = db.get(Tenant, svc.handler_for(db, tid))
    from app.models import ChatBot, TenantTree
    from app.services.tenancy import limit_clause

    below: list[AccountHandling] = []
    rows = db.execute(
        select(Tenant, TenantTree.depth)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(TenantTree.ancestor_id == tid, TenantTree.depth > 0)
        .where(limit_clause(db, tid, Tenant.id))
        .order_by(TenantTree.depth, Tenant.name)
    ).all()
    opens = dict(
        db.execute(
            select(SupportTicket.tenant_id, func.count())
            .where(SupportTicket.status.in_(OPEN_STATUSES))
            .group_by(SupportTicket.tenant_id)
        )
        .tuples()
        .all()
    )
    for t, depth in rows:
        row = db.get(SupportSettings, t.id)
        h = db.get(Tenant, svc.handler_for(db, t.id))
        below.append(
            AccountHandling(
                id=t.id,
                name=t.name,
                type=t.type.value,
                depth=depth,
                tickets_on=svc.tickets_on(db, t.id),
                handled_by=row.handled_by if row else "self",
                handler_name=h.name if h else "",
                open=opens.get(t.id, 0),
            )
        )
    bot = db.scalar(select(ChatBot).where(ChatBot.tenant_id == tid, ChatBot.status == "live"))
    base = (settings.public_base_url or str(request.base_url)).rstrip("/")
    return SupportSettingsOut(
        tenant_id=tid,
        handled_by=s.handled_by,
        handler_name=handler.name if handler else "",
        auto_assign=s.auto_assign,
        escalate=s.escalate,
        team_lead_id=s.team_lead_id,
        escalate_up_level=s.escalate_up_level,
        escalation_minutes=s.escalation_minutes,
        auto_close_days=s.auto_close_days,
        ask_rating=s.ask_rating,
        email_customer=s.email_customer,
        chatbot_tickets=s.chatbot_tickets,
        categories=[_cat_out(c) for c in svc.categories(db, tid)],
        agents=_agents(db, tid),
        below=below,
        customer_form_url=f"{base}{svc.PAGE_PATH}?bot={bot.public_key}" if bot else None,
    )


@router.get("/settings", response_model=SupportSettingsOut)
def get_settings(
    request: Request, db: DbDep, settings: SettingsDep, ctx: ManageCtx, tenant_id: TenantQ = None
) -> SupportSettingsOut:
    tid = tenant_in_scope(db, ctx, tenant_id).id
    return _settings_out(db, settings, request, ctx, tid)


class SupportSettingsIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    auto_assign: Literal["least_busy", "round_robin", "off"]
    escalate: bool
    team_lead_id: uuid.UUID | None = None
    escalate_up_level: int = Field(ge=0, le=5)
    escalation_minutes: int = Field(ge=15, le=10080)
    auto_close_days: int = Field(ge=0, le=60)
    ask_rating: bool
    email_customer: bool
    chatbot_tickets: bool


@router.put("/settings", response_model=SupportSettingsOut)
def save_settings(
    body: SupportSettingsIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> SupportSettingsOut:
    tid = tenant_in_scope(db, ctx, body.tenant_id).id
    s = svc.settings_for(db, tid)
    if body.team_lead_id and body.team_lead_id not in {u.id for u in svc.agents(db, tid)}:
        raise _bad("The team lead must be someone in this account who can work tickets.")
    for k in (
        "auto_assign",
        "escalate",
        "team_lead_id",
        "escalate_up_level",
        "escalation_minutes",
        "auto_close_days",
        "ask_rating",
        "email_customer",
        "chatbot_tickets",
    ):
        setattr(s, k, getattr(body, k))
    s.updated_by = ctx.user.email
    audit.record(
        db,
        action="support.settings_updated",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="support_settings",
        entity_id=str(tid),
        after=body.model_dump(mode="json"),
    )
    return _settings_out(db, settings, request, ctx, tid)


class HandlingIn(BaseModel):
    handled_by: Literal["self", "above"]
    move_open: bool = True


@router.put("/accounts/{tenant_id}/handling", response_model=SupportSettingsOut)
def set_handling(
    tenant_id: uuid.UUID,
    body: HandlingIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> SupportSettingsOut:
    """An account above decides who handles an account's complaints: the account itself, or
    the account above (which takes them over). Open tickets move to the new handler."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    s = svc.settings_for(db, t.id)
    s.handled_by = body.handled_by
    s.updated_by = ctx.user.email
    db.flush()
    moved = 0
    if body.move_open:
        # Every account whose tickets this decides (the account, and those below it that send
        # theirs up to it).
        for tk in db.scalars(
            select(SupportTicket).where(
                SupportTicket.tenant_id.in_(partners.descendants(db, t.id, include_self=True)),
                SupportTicket.status.in_(OPEN_STATUSES),
            )
        ):
            new = svc.handler_for(db, tk.tenant_id)
            if new != tk.handler_tenant_id:
                names = _names(db, {tk.handler_tenant_id, new})
                svc.event(
                    db,
                    tk,
                    "handler",
                    None,
                    ctx.user.full_name,
                    data={"from": names.get(tk.handler_tenant_id), "to": names.get(new)},
                )
                tk.handler_tenant_id = new
                tk.assignee_id = tk.assignee_name = None
                svc.auto_assign(db, tk)
                moved += 1
    audit.record(
        db,
        action="support.handling_changed",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="tenant",
        entity_id=str(t.id),
        after={"handled_by": body.handled_by, "moved": moved},
    )
    parent = t.parent_id or ctx.user.tenant_id
    owner = parent if parent in set(_scope(db, ctx)) else ctx.user.tenant_id
    return _settings_out(db, settings, request, ctx, owner)


class CategoryIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    name: str = Field(min_length=2, max_length=80)
    kind: Kind
    description: str | None = Field(None, max_length=300)
    subcategories: list[Annotated[str, Field(max_length=80)]] = Field(max_length=20)
    keywords: list[Annotated[str, Field(max_length=40)]] = Field(max_length=40)
    # What the chatbot asks before raising a complaint (empty: the defaults for the kind).
    questions: list[Annotated[str, Field(max_length=200)]] = Field(
        default_factory=list, max_length=8
    )
    priority: Priority
    first_response_minutes: int = Field(ge=5, le=20160)
    resolve_minutes: int = Field(ge=15, le=43200)
    visible: bool
    active: bool
    sort_order: int = Field(ge=0, le=999)


def _fill(c: SupportCategory, body: CategoryIn) -> None:
    c.name = body.name.strip()
    c.kind = body.kind
    c.description = (body.description or "").strip() or None
    c.subcategories = [x.strip() for x in body.subcategories if x.strip()]
    c.keywords = [x.strip().lower() for x in body.keywords if x.strip()]
    c.questions = [x.strip() for x in body.questions if x.strip()]
    c.priority = body.priority
    c.first_response_minutes = body.first_response_minutes
    c.resolve_minutes = max(body.resolve_minutes, body.first_response_minutes)
    c.visible, c.active, c.sort_order = body.visible, body.active, body.sort_order


@router.post("/categories", response_model=CategoryOut, status_code=201)
def create_category(body: CategoryIn, db: DbDep, ctx: ManageCtx) -> CategoryOut:
    tid = tenant_in_scope(db, ctx, body.tenant_id).id
    svc.categories(db, tid)
    c = SupportCategory(tenant_id=tid)
    _fill(c, body)
    db.add(c)
    db.flush()
    return _cat_out(c)


def _category(db: Session, ctx: SessionContext, cat_id: str) -> SupportCategory:
    c = db.get(SupportCategory, cat_id)
    if c is None or c.tenant_id not in set(_scope(db, ctx)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


@router.put("/categories/{cat_id}", response_model=CategoryOut)
def update_category(cat_id: str, body: CategoryIn, db: DbDep, ctx: ManageCtx) -> CategoryOut:
    c = _category(db, ctx, cat_id)
    _fill(c, body)
    return _cat_out(c)


@router.delete("/categories/{cat_id}", status_code=204)
def delete_category(cat_id: str, db: DbDep, ctx: ManageCtx) -> None:
    c = _category(db, ctx, cat_id)
    used = db.scalar(select(func.count()).where(SupportTicket.category_id == c.id)) or 0
    if used:
        c.active = False  # keep it for the tickets that have it
    else:
        db.delete(c)


# ================================================================ reports


class Bucket(BaseModel):
    key: str
    count: int


class AgentStat(BaseModel):
    id: uuid.UUID | None
    name: str
    open: int
    resolved: int
    avg_rating: float | None
    avg_resolve_hours: float | None


class DayStat(BaseModel):
    day: str
    created: int
    resolved: int


class FixStat(BaseModel):
    key: str
    count: int
    avg_rating: float | None


class SupportReport(BaseModel):
    open: int
    new: int
    waiting: int
    overdue: int
    created: int
    resolved: int
    reopened: int
    escalated: int
    avg_first_response_minutes: float | None
    avg_resolve_hours: float | None
    on_time_rate: float | None
    rated: int
    avg_rating: float | None
    csat: float | None
    by_kind: list[Bucket]
    by_status: list[Bucket]
    by_channel: list[Bucket]
    by_priority: list[Bucket]
    agents: list[AgentStat]
    days: list[DayStat]
    fixes: list[FixStat]
    low_ratings: list[TicketRow]


@router.get("/reports", response_model=SupportReport)
def reports(
    db: DbDep, ctx: ManageCtx, tenant_id: TenantQ = None, days: int = Query(30, ge=1, le=365)
) -> SupportReport:
    if tenant_id is not None:
        tid = tenant_in_scope(db, ctx, tenant_id).id
        scope: ColumnElement[bool] = or_(
            SupportTicket.tenant_id == tid, SupportTicket.handler_tenant_id == tid
        )
    else:
        scope = _visible(_scope(db, ctx))
    now = utcnow()
    since = now - timedelta(days=days)
    T = SupportTicket

    def count(*w: ColumnElement[bool]) -> int:
        return db.scalar(select(func.count()).select_from(T).where(scope, *w)) or 0

    due = case((T.first_response_at.is_(None), T.first_response_due), else_=T.resolve_due)
    period = T.created_at >= since
    done = and_(T.resolved_at.is_not(None), T.resolved_at >= since)
    frt = db.scalar(
        select(func.avg(func.timestampdiff(_sec(), T.created_at, T.first_response_at))).where(
            scope, period, T.first_response_at.is_not(None)
        )
    )
    rt = db.scalar(
        select(func.avg(func.timestampdiff(_sec(), T.created_at, T.resolved_at))).where(scope, done)
    )
    resolved = count(done)
    on_time = count(done, T.breached.is_(False))
    rated = count(done, T.rating.is_not(None))
    avg_rating = db.scalar(select(func.avg(T.rating)).where(scope, done, T.rating.is_not(None)))
    happy = count(done, T.rating >= 4)

    def buckets(col: Any) -> list[Bucket]:
        rows = db.execute(select(col, func.count()).where(scope, period).group_by(col)).all()
        return sorted((Bucket(key=str(k), count=int(n)) for k, n in rows), key=lambda b: -b.count)

    agent_rows = db.execute(
        select(
            T.assignee_id,
            func.max(T.assignee_name),
            func.sum(case((T.status.in_(OPEN_STATUSES), 1), else_=0)),
            func.sum(case((done, 1), else_=0)),
            func.avg(case((done, T.rating))),
            func.avg(case((done, func.timestampdiff(_sec(), T.created_at, T.resolved_at)))),
        )
        .where(scope, or_(T.status.in_(OPEN_STATUSES), done))
        .group_by(T.assignee_id)
    ).all()
    day_rows: dict[str, list[int]] = {}
    for i in range(min(days, 60) - 1, -1, -1):
        day_rows[(now - timedelta(days=i)).date().isoformat()] = [0, 0]
    for (d,) in db.execute(select(T.created_at).where(scope, period)).all():
        k = d.date().isoformat()
        if k in day_rows:
            day_rows[k][0] += 1
    for (d,) in db.execute(select(T.resolved_at).where(scope, done)).all():
        k = d.date().isoformat()
        if k in day_rows:
            day_rows[k][1] += 1
    fixes = db.execute(
        select(T.fix_key, func.count(), func.avg(T.rating))
        .where(scope, done, T.fix_key.is_not(None))
        .group_by(T.fix_key)
        .order_by(func.count().desc())
        .limit(10)
    ).all()
    low = list(
        db.scalars(
            select(T).where(scope, done, T.rating <= 2).order_by(T.rated_at.desc()).limit(10)
        )
    )
    return SupportReport(
        open=count(T.status.in_(OPEN_STATUSES)),
        new=count(T.status == "new"),
        waiting=count(T.status == "waiting_customer"),
        overdue=count(T.status.in_(("new", "open")), due < now),
        created=count(period),
        resolved=resolved,
        reopened=count(period, T.reopened > 0),
        escalated=count(period, T.escalation_level > 0),
        avg_first_response_minutes=round(float(frt) / 60, 1) if frt is not None else None,
        avg_resolve_hours=round(float(rt) / 3600, 1) if rt is not None else None,
        on_time_rate=round(on_time / resolved, 3) if resolved else None,
        rated=rated,
        avg_rating=round(float(avg_rating), 2) if avg_rating is not None else None,
        csat=round(happy / rated, 3) if rated else None,
        by_kind=buckets(T.kind),
        by_status=buckets(T.status),
        by_channel=buckets(T.channel),
        by_priority=buckets(T.priority),
        agents=sorted(
            (
                AgentStat(
                    id=a,
                    name=n or "—",
                    open=int(o or 0),
                    resolved=int(r or 0),
                    avg_rating=round(float(ar), 2) if ar is not None else None,
                    avg_resolve_hours=round(float(h) / 3600, 1) if h is not None else None,
                )
                for a, n, o, r, ar, h in agent_rows
            ),
            key=lambda x: (-x.resolved, -x.open),
        ),
        days=[DayStat(day=k, created=v[0], resolved=v[1]) for k, v in day_rows.items()],
        fixes=[
            FixStat(key=k, count=int(n), avg_rating=round(float(r), 2) if r is not None else None)
            for k, n, r in fixes
        ],
        low_ratings=_rows(db, ctx, low),
    )


def _sec() -> Any:
    from sqlalchemy import literal_column

    return literal_column("SECOND")
