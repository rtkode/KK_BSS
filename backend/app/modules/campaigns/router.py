"""Campaigns (module "notifications"): marketing contacts, email templates, campaigns, results.

- `campaigns.view`      see contacts, templates, campaigns and their results
- `campaigns.contacts`  add, import, change and remove contacts; subscribe and unsubscribe them
- `campaigns.manage`    design templates, send them for approval; create, schedule and run
                        campaigns
- `campaigns.approve`   approve or reject templates; share approved ones with accounts below

Scope follows the account tree: an account sees and mails its own contacts and those of every
account below it; the platform sees everyone. A campaign is sent by one account (its branding,
its mail server, its unsubscribe list) to contacts in that account's part of the tree only.
Lists take `tenant_id` to look at one account; without it, the caller's account and all below.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, timedelta
from email.message import EmailMessage
from email.utils import formataddr
from typing import Annotated, Any, Literal

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import Response
from pydantic import BaseModel, EmailStr, Field, ValidationError, field_validator
from sqlalchemy import and_, bindparam, case, delete, func, or_, select, text, update
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import (
    Campaign,
    CampaignAsset,
    CampaignContact,
    CampaignRecipient,
    CampaignTemplate,
    CampaignUnsubscribe,
    ExternalContact,
    Tenant,
)
from app.models.base import UUIDBin, utcnow
from app.models.campaign import TEMPLATE_CATEGORIES
from app.services import audit, campaign_bounces, mail, marketing_mail, partners
from app.services import campaign_limits as limits
from app.services import campaign_pictures as pictures
from app.services import campaign_render as cr
from app.services import campaigns as svc
from app.services.media import MediaError, media_path, save_image
from app.services.tenancy import ancestor_ids

router = APIRouter(prefix="/campaigns", tags=["campaigns"])

ViewCtx = Annotated[SessionContext, Depends(require("campaigns.view"))]
ContactsCtx = Annotated[SessionContext, Depends(require("campaigns.contacts"))]
ManageCtx = Annotated[SessionContext, Depends(require("campaigns.manage"))]
ApproveCtx = Annotated[SessionContext, Depends(require("campaigns.approve"))]
TenantQ = Annotated[uuid.UUID | None, Query()]
Category = Literal["newsletter", "offer", "launch", "banner", "announcement", "other"]


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _scope(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> list[uuid.UUID]:
    if tenant_id is not None:
        return [tenant_in_scope(db, ctx, tenant_id).id]
    return partners.descendants(db, ctx.user.tenant_id, include_self=True)


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}


def _record(
    db: Session,
    meta: MetaDep,
    ctx: SessionContext,
    action: str,
    entity: str,
    entity_id: str,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type=entity,
        entity_id=entity_id,
        before=before,
        after=after,
    )


def _in(ids: list[uuid.UUID]) -> list[uuid.UUID]:
    return ids or [uuid.uuid4()]


# ================================================================ accounts and overview


class CampaignAccountOut(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    parent_id: uuid.UUID | None
    own: bool
    contacts: int
    subscribed: int
    active: int
    expired: int
    campaigns: int


@router.get("/accounts", response_model=list[CampaignAccountOut])
def accounts(db: DbDep, ctx: ViewCtx) -> list[CampaignAccountOut]:
    """The caller's account and every account below it, with their contacts and campaigns."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    svc.sync_customers(db, ids)
    C = CampaignContact
    rows = {
        r[0]: r[1:]
        for r in db.execute(
            select(
                C.tenant_id,
                func.count(),
                func.sum(case((C.subscribed, 1), else_=0)),
                func.sum(case((C.customer_state == "active", 1), else_=0)),
                func.sum(case((C.customer_state == "expired", 1), else_=0)),
            )
            .where(C.tenant_id.in_(_in(ids)))
            .group_by(C.tenant_id)
        ).all()
    }
    camps = dict(
        db.execute(
            select(Campaign.tenant_id, func.count())
            .where(Campaign.tenant_id.in_(_in(ids)))
            .group_by(Campaign.tenant_id)
        )
        .tuples()
        .all()
    )
    out = []
    for t in db.scalars(select(Tenant).where(Tenant.id.in_(_in(ids)))):
        n, sub, act, exp = rows.get(t.id, (0, 0, 0, 0))
        out.append(
            CampaignAccountOut(
                id=t.id,
                name=t.name,
                type=t.type.value,
                parent_id=t.parent_id,
                own=t.id == ctx.user.tenant_id,
                contacts=int(n or 0),
                subscribed=int(sub or 0),
                active=int(act or 0),
                expired=int(exp or 0),
                campaigns=camps.get(t.id, 0),
            )
        )
    out.sort(key=lambda a: (not a.own, -a.contacts, a.name.lower()))
    return out


class CampaignTotals(BaseModel):
    contacts: int
    subscribed: int
    unsubscribed: int
    active: int
    inactive: int
    templates: int
    templates_pending: int
    campaigns: int
    scheduled: int
    sending: int
    sent_campaigns: int
    mails_sent: int
    mails_failed: int
    mails_bounced: int
    opened: int
    clicked: int
    unsubscribes: int
    open_rate: float
    click_rate: float
    delivery_rate: float


class CampaignDayPoint(BaseModel):
    day: str
    sent: int
    opened: int
    clicked: int


class CampaignRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    name: str
    subject: str
    template_id: str | None
    template_name: str | None
    status: str
    status_note: str | None
    scheduled_at: datetime | None
    timezone: str | None
    started_at: datetime | None
    finished_at: datetime | None
    total: int
    sent: int
    failed: int
    bounced: int
    skipped: int
    queued: int
    opened: int
    clicked: int
    unsubscribed: int
    open_rate: float
    click_rate: float
    created_at: datetime
    created_by: str | None


class CampaignOverview(BaseModel):
    totals: CampaignTotals
    days: list[CampaignDayPoint]
    recent: list[CampaignRow]
    upcoming: list[CampaignRow]


@router.get("/overview", response_model=CampaignOverview)
def overview(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    days: Annotated[int, Query(ge=7, le=180)] = 30,
) -> CampaignOverview:
    scope = _scope(db, ctx, tenant_id)
    svc.sync_customers(db, scope)
    C = CampaignContact
    n, sub, act = db.execute(
        select(
            func.count(),
            func.sum(case((C.subscribed, 1), else_=0)),
            func.sum(case((C.is_active, 1), else_=0)),
        ).where(C.tenant_id.in_(_in(scope)))
    ).one()
    n, sub, act = int(n or 0), int(sub or 0), int(act or 0)
    T = CampaignTemplate
    tpl = dict(
        db.execute(
            select(T.status, func.count()).where(T.tenant_id.in_(_in(scope))).group_by(T.status)
        )
        .tuples()
        .all()
    )
    camp_st = dict(
        db.execute(
            select(Campaign.status, func.count())
            .where(Campaign.tenant_id.in_(_in(scope)))
            .group_by(Campaign.status)
        )
        .tuples()
        .all()
    )
    cids = list(db.scalars(select(Campaign.id).where(Campaign.tenant_id.in_(_in(scope)))))
    st = svc.Stats()
    for s in svc.stats(db, cids).values():
        for k in ("sent", "failed", "bounced", "opened", "clicked", "unsubscribed"):
            setattr(st, k, getattr(st, k) + getattr(s, k))
    since = utcnow() - timedelta(days=days)
    R = CampaignRecipient
    day = func.date(R.sent_at)
    sent_days = dict(
        db.execute(
            select(day, func.count())
            .where(R.campaign_id.in_(cids or ["-"]), R.sent_at >= since)
            .group_by(day)
        )
        .tuples()
        .all()
    )
    oday = func.date(R.opened_at)
    open_days = dict(
        db.execute(
            select(oday, func.count())
            .where(R.campaign_id.in_(cids or ["-"]), R.opened_at >= since)
            .group_by(oday)
        )
        .tuples()
        .all()
    )
    cday = func.date(R.clicked_at)
    click_days = dict(
        db.execute(
            select(cday, func.count())
            .where(R.campaign_id.in_(cids or ["-"]), R.clicked_at >= since)
            .group_by(cday)
        )
        .tuples()
        .all()
    )
    points = []
    for i in range(days, -1, -1):
        d = (utcnow() - timedelta(days=i)).date()
        points.append(
            CampaignDayPoint(
                day=d.isoformat(),
                sent=int(sent_days.get(d, 0)),
                opened=int(open_days.get(d, 0)),
                clicked=int(click_days.get(d, 0)),
            )
        )
    totals = CampaignTotals(
        contacts=n,
        subscribed=sub,
        unsubscribed=n - sub,
        active=act,
        inactive=n - act,
        templates=sum(tpl.values()),
        templates_pending=tpl.get("pending", 0),
        campaigns=sum(camp_st.values()),
        scheduled=camp_st.get("scheduled", 0),
        sending=camp_st.get("sending", 0),
        sent_campaigns=camp_st.get("sent", 0),
        mails_sent=st.sent,
        mails_failed=st.failed,
        mails_bounced=st.bounced,
        opened=st.opened,
        clicked=st.clicked,
        unsubscribes=st.unsubscribed,
        open_rate=st.rate(st.opened),
        click_rate=st.rate(st.clicked),
        delivery_rate=st.delivery_rate,
    )
    recent = list(
        db.scalars(
            select(Campaign)
            .where(
                Campaign.tenant_id.in_(_in(scope)),
                Campaign.status.in_(("sending", "sent", "paused")),
            )
            .order_by(Campaign.started_at.desc())
            .limit(6)
        )
    )
    upcoming = list(
        db.scalars(
            select(Campaign)
            .where(
                Campaign.tenant_id.in_(_in(scope)),
                Campaign.status == "scheduled",
            )
            .order_by(Campaign.scheduled_at)
            .limit(6)
        )
    )
    return CampaignOverview(
        totals=totals,
        days=points,
        recent=_campaign_rows(db, recent),
        upcoming=_campaign_rows(db, upcoming),
    )


# ================================================================ contacts


class ContactRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    first_name: str | None
    last_name: str | None
    name: str
    phone: str | None
    country: str | None
    language: str | None
    source: str
    subscribed: bool
    unsubscribed_at: datetime | None
    # An email to this address came back for good: campaigns leave it out.
    bounced_at: datetime | None
    bounce_kind: str | None
    is_active: bool
    # "none" never bought a plan, "active" has a live plan, "expired" plans ended.
    customer_state: str
    plan_ended_at: datetime | None
    tags: list[str]
    customer_id: str | None
    emails_sent: int
    emails_opened: int
    last_sent_at: datetime | None
    last_opened_at: datetime | None
    created_at: datetime


class ContactPage(BaseModel):
    items: list[ContactRow]
    total: int
    subscribed: int
    active: int
    expired: int
    never: int


class ContactSaved(ContactRow):
    # True when the email was already a contact and its details were filled in instead.
    merged: bool = False


class ContactMail(BaseModel):
    campaign_id: str
    campaign_name: str
    status: str
    sent_at: datetime | None
    opened_at: datetime | None
    clicked_at: datetime | None
    error: str | None
    bounce_kind: str | None


class ContactDetail(ContactRow):
    consent_at: datetime | None
    unsubscribe_reason: str | None
    attributes: dict[str, Any]
    notes: str | None
    last_clicked_at: datetime | None
    unsubscribed_from: list[str]
    mails: list[ContactMail]


class ContactIn(BaseModel):
    email: EmailStr
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    country: str | None = Field(None, max_length=2)
    language: str | None = Field(None, max_length=5)
    subscribed: bool = True
    tags: list[Annotated[str, Field(max_length=40)]] = Field(default_factory=list, max_length=30)
    attributes: dict[str, str] = Field(default_factory=dict)
    notes: str | None = Field(None, max_length=5000)

    @field_validator("tags")
    @classmethod
    def _tags(cls, v: list[str]) -> list[str]:
        return sorted({t.strip().lower() for t in v if t.strip()})

    @field_validator("attributes")
    @classmethod
    def _attrs(cls, v: dict[str, str]) -> dict[str, str]:
        if len(v) > 30:
            raise ValueError("At most 30 extra fields.")
        out = {}
        for k, val in v.items():
            key = "".join(
                ch for ch in k.strip().lower().replace(" ", "_") if ch.isalnum() or ch == "_"
            )
            if key:
                out[key[:40]] = str(val)[:300]
        return out


class ContactUpdate(BaseModel):
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    country: str | None = Field(None, max_length=2)
    language: str | None = Field(None, max_length=5)
    tags: list[Annotated[str, Field(max_length=40)]] | None = Field(None, max_length=30)
    attributes: dict[str, str] | None = None
    notes: str | None = Field(None, max_length=5000)


class SubscriptionIn(BaseModel):
    subscribed: bool
    reason: str | None = Field(None, max_length=300)


class ImportRow(BaseModel):
    email: str = Field(max_length=254)
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)
    # A whole name in one column, split by ImportIn.name_split where first/last are empty.
    full_name: str | None = Field(None, max_length=200)
    phone: str | None = Field(None, max_length=20)
    country: str | None = Field(None, max_length=60)
    language: str | None = Field(None, max_length=5)
    tags: list[str] | str | None = None
    subscribed: bool | str | None = None
    attributes: dict[str, str] = Field(default_factory=dict)


class ImportIn(BaseModel):
    # The browser sends a big file in parts; a file may have up to 100,000 rows.
    rows: list[ImportRow] = Field(max_length=100_000)
    # How a full name is split: "first_rest" (Ana María García -> Ana / María García) or
    # "rest_last" (Ana María / García). A name with a comma is always "Last, First".
    name_split: Literal["first_rest", "rest_last"] = "first_rest"
    # The file row number of the first row sent (for the messages about invalid rows).
    first_row: int = Field(1, ge=1)
    # The people agreed to receive marketing email (needed to subscribe them).
    consent: bool = False
    tags: list[str] = Field(default_factory=list, max_length=10)
    update_existing: bool = True


def split_name(full: str | None, how: str) -> tuple[str | None, str | None]:
    """A full name as (first, last), cut to the column sizes."""
    name = " ".join((full or "").split())
    if not name:
        return None, None
    if "," in name:
        last, _, first = name.partition(",")
        first, last = first.strip(), last.strip()
    else:
        parts = name.split(" ")
        if len(parts) == 1:
            first, last = parts[0], ""
        elif how == "rest_last":
            first, last = " ".join(parts[:-1]), parts[-1]
        else:
            first, last = parts[0], " ".join(parts[1:])
    return (first[:80] or None), (last[:80] or None)


class ImportOut(BaseModel):
    added: int
    updated: int
    skipped: int
    invalid: list[str]


class BulkMatch(BaseModel):
    """Every contact matching the list filters (instead of picked ids)."""

    tenant_id: uuid.UUID | None = None
    q: str | None = Field(None, max_length=100)
    subscribed: Literal["yes", "no", "bounced"] | None = None
    state: Literal["none", "active", "expired", "customer", "inactive"] | None = None
    source: Literal["shop", "import", "manual", "external"] | None = None
    tag: str | None = Field(None, max_length=40)
    country: str | None = Field(None, max_length=2)


class BulkIn(BaseModel):
    ids: list[str] = Field(default_factory=list, max_length=5000)
    match: BulkMatch | None = None
    action: Literal["tag", "untag", "unsubscribe", "delete"]
    tag: str | None = Field(None, max_length=40)


class BulkOut(BaseModel):
    changed: int


class UnsubscribeRow(BaseModel):
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    via: str
    reason: str | None
    campaign_name: str | None
    created_at: datetime


def _contact_row(c: CampaignContact, names: dict[uuid.UUID, str]) -> ContactRow:
    return ContactRow(
        id=c.id,
        tenant_id=c.tenant_id,
        tenant_name=names.get(c.tenant_id, ""),
        email=c.email,
        first_name=c.first_name,
        last_name=c.last_name,
        name=c.full_name,
        phone=c.phone,
        country=c.country_iso2,
        language=c.language,
        source=c.source,
        subscribed=c.subscribed,
        unsubscribed_at=c.unsubscribed_at,
        bounced_at=c.bounced_at,
        bounce_kind=c.bounce_kind,
        is_active=c.is_active,
        customer_state=c.customer_state,
        plan_ended_at=c.plan_ended_at,
        tags=list(c.tags or []),
        customer_id=c.customer_id,
        emails_sent=c.emails_sent,
        emails_opened=c.emails_opened,
        last_sent_at=c.last_sent_at,
        last_opened_at=c.last_opened_at,
        created_at=c.created_at,
    )


def _contact(db: Session, ctx: SessionContext, contact_id: str) -> CampaignContact:
    c = db.get(CampaignContact, contact_id[:36])
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, c.tenant_id)
    return c


def _contact_filter(
    stmt: Any,
    q: str | None,
    subscribed: str | None,
    state: str | None,
    source: str | None,
    tag: str | None,
    country: str | None,
) -> Any:
    C = CampaignContact
    if q and q.strip():
        term = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                C.email.like(term),
                C.first_name.like(term),
                C.last_name.like(term),
                C.phone.like(term),
            )
        )
    if subscribed == "yes":
        stmt = stmt.where(C.subscribed.is_(True), C.bounced_at.is_(None))
    elif subscribed == "no":
        stmt = stmt.where(C.subscribed.is_(False))
    elif subscribed == "bounced":
        stmt = stmt.where(C.bounced_at.is_not(None))
    if state in ("none", "active", "expired"):
        stmt = stmt.where(C.customer_state == state)
    elif state == "customer":
        stmt = stmt.where(C.customer_state != "none")
    elif state == "inactive":
        stmt = stmt.where(C.customer_state != "active")
    if source:
        stmt = stmt.where(C.source == source)
    if tag:
        stmt = stmt.where(func.json_contains(C.tags, func.json_quote(tag.lower())))
    if country:
        stmt = stmt.where(C.country_iso2 == country.upper()[:2])
    return stmt


@router.get("/contacts", response_model=ContactPage)
def list_contacts(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    subscribed: Annotated[Literal["yes", "no", "bounced"] | None, Query()] = None,
    state: Annotated[
        Literal["none", "active", "expired", "customer", "inactive"] | None, Query()
    ] = None,
    source: Annotated[Literal["shop", "import", "manual", "external"] | None, Query()] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    country: Annotated[str | None, Query(max_length=2)] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> ContactPage:
    scope = _scope(db, ctx, tenant_id)
    svc.sync_customers(db, scope)
    C = CampaignContact
    base = _contact_filter(
        select(C).where(C.tenant_id.in_(_in(scope))), q, subscribed, state, source, tag, country
    )
    sub = base.subquery()
    total, subs, act, exp = db.execute(
        select(
            func.count(),
            func.sum(case((sub.c.subscribed, 1), else_=0)),
            func.sum(case((sub.c.customer_state == "active", 1), else_=0)),
            func.sum(case((sub.c.customer_state == "expired", 1), else_=0)),
        ).select_from(sub)
    ).one()
    rows = list(
        db.scalars(
            base.order_by(C.created_at.desc(), C.email).offset((page - 1) * size).limit(size)
        )
    )
    names = _names(db, {c.tenant_id for c in rows})
    return ContactPage(
        items=[_contact_row(c, names) for c in rows],
        total=int(total or 0),
        subscribed=int(subs or 0),
        active=int(act or 0),
        expired=int(exp or 0),
        never=int(total or 0) - int(act or 0) - int(exp or 0),
    )


@router.get("/contacts/export.csv")
def export_contacts(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    subscribed: Annotated[Literal["yes", "no", "bounced"] | None, Query()] = None,
) -> Response:
    scope = _scope(db, ctx, tenant_id)
    C = CampaignContact
    stmt = _contact_filter(
        select(C).where(C.tenant_id.in_(_in(scope))), None, subscribed, None, None, None, None
    )
    rows = list(db.scalars(stmt.order_by(C.email).limit(100000)))
    names = _names(db, {c.tenant_id for c in rows})
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(
        [
            "email",
            "first_name",
            "last_name",
            "phone",
            "country",
            "language",
            "account",
            "source",
            "subscribed",
            "bounced",
            "customer_status",
            "plan_ended",
            "tags",
            "emails_sent",
            "emails_opened",
        ]
    )
    for c in rows:
        w.writerow(
            [
                c.email,
                c.first_name or "",
                c.last_name or "",
                c.phone or "",
                c.country_iso2 or "",
                c.language or "",
                names.get(c.tenant_id, ""),
                c.source,
                "yes" if c.subscribed else "no",
                "yes" if c.bounced_at else "no",
                c.customer_state,
                c.plan_ended_at.date().isoformat() if c.plan_ended_at else "",
                ";".join(c.tags or []),
                c.emails_sent,
                c.emails_opened,
            ]
        )
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="contacts.csv"'},
    )


@router.get("/tags", response_model=list[str])
def tags(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> list[str]:
    scope = _scope(db, ctx, tenant_id)
    # Every tag in use, however many contacts there are (reading rows stopped at 20,000 and
    # left out tags of big lists such as external contacts).
    q = text(
        "SELECT DISTINCT jt.tag FROM campaign_contacts c, "
        "JSON_TABLE(c.tags, '$[*]' COLUMNS (tag VARCHAR(40) PATH '$')) AS jt "
        "WHERE c.tenant_id IN :ids AND jt.tag IS NOT NULL"
    ).bindparams(bindparam("ids", expanding=True, type_=UUIDBin))
    return sorted(str(t) for t in db.scalars(q, {"ids": _in(scope)}) if t)


@router.get("/unsubscribes", response_model=list[UnsubscribeRow])
def unsubscribes(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> list[UnsubscribeRow]:
    scope = _scope(db, ctx, tenant_id)
    rows = list(
        db.scalars(
            select(CampaignUnsubscribe)
            .where(
                CampaignUnsubscribe.tenant_id.in_(_in(scope)),
            )
            .order_by(CampaignUnsubscribe.created_at.desc())
            .limit(500)
        )
    )
    names = _names(db, {r.tenant_id for r in rows})
    camp = {
        c.id: c.name
        for c in db.scalars(
            select(Campaign).where(
                Campaign.id.in_([r.campaign_id for r in rows if r.campaign_id] or ["-"])
            )
        )
    }
    return [
        UnsubscribeRow(
            tenant_id=r.tenant_id,
            tenant_name=names.get(r.tenant_id, ""),
            email=r.email,
            via=r.via,
            reason=r.reason,
            campaign_name=camp.get(r.campaign_id or ""),
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post("/contacts", response_model=ContactSaved, status_code=201)
def create_contact(
    body: ContactIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx, tenant_id: TenantQ = None
) -> ContactSaved:
    """Add a person. If the email is already a contact of the account, that contact is filled
    in with what it lacks (and the new tags and fields) instead of adding it twice."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    email = svc.norm_email(str(body.email))
    gone = db.scalar(
        select(CampaignUnsubscribe.id).where(
            CampaignUnsubscribe.tenant_id == tenant.id, CampaignUnsubscribe.email == email
        )
    )
    now = utcnow()
    c = db.scalar(
        select(CampaignContact).where(
            CampaignContact.tenant_id == tenant.id, CampaignContact.email == email
        )
    )
    merged = c is not None
    if c is not None:
        c.first_name = c.first_name or body.first_name
        c.last_name = c.last_name or body.last_name
        c.phone = c.phone or body.phone
        c.country_iso2 = c.country_iso2 or (body.country or "").upper() or None
        c.language = c.language or body.language
        c.tags = sorted({*(c.tags or []), *body.tags})
        c.attributes = {**body.attributes, **(c.attributes or {})}
        if body.notes:
            c.notes = f"{c.notes}\n\n{body.notes}" if c.notes else body.notes
        # Never re-subscribes someone who unsubscribed.
        if body.subscribed and not c.subscribed and c.unsubscribed_at is None and not gone:
            c.subscribed, c.consent_at = True, now
    else:
        c = CampaignContact(
            tenant_id=tenant.id,
            email=email,
            first_name=body.first_name,
            last_name=body.last_name,
            phone=body.phone,
            country_iso2=(body.country or "").upper() or None,
            language=body.language,
            source="manual",
            subscribed=body.subscribed and not gone,
            consent_at=now if body.subscribed and not gone else None,
            unsubscribed_at=now if gone else None,
            is_active=False,
            customer_state="none",
            tags=body.tags,
            attributes=body.attributes,
            notes=body.notes,
        )
        db.add(c)
    db.flush()
    # Someone who already bought from the shop is linked to their customer record at once.
    svc.sync_customers(db, [tenant.id])
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact.merge" if merged else "campaigns.contact.create",
        "campaign_contact",
        c.id,
        after={"email": email, "tenant": str(tenant.id)},
    )
    row = _contact_row(c, {tenant.id: tenant.name})
    return ContactSaved(**row.model_dump(), merged=merged)


def _flag(v: bool | str | None, default: bool) -> bool:
    if v is None or v == "":
        return default
    if isinstance(v, bool):
        return v
    return v.strip().lower() in ("1", "yes", "y", "true", "si", "sí", "subscribed", "active")


@router.post("/contacts/import", response_model=ImportOut)
def import_contacts(
    body: ImportIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx, tenant_id: TenantQ = None
) -> ImportOut:
    """Add or update contacts from a spreadsheet (the browser reads the CSV file)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    from app.models import GeoCountry

    by_name = {n.lower(): iso for iso, n in db.execute(select(GeoCountry.iso2, GeoCountry.name))}
    existing = {
        c.email: c
        for c in db.scalars(select(CampaignContact).where(CampaignContact.tenant_id == tenant.id))
    }
    gone = set(
        db.scalars(
            select(CampaignUnsubscribe.email).where(CampaignUnsubscribe.tenant_id == tenant.id)
        )
    )
    extra_tags = [t.strip().lower() for t in body.tags if t.strip()]
    added = updated = skipped = 0
    invalid: list[str] = []
    now = utcnow()
    seen: set[str] = set()
    from email_validator import EmailNotValidError, validate_email

    for i, row in enumerate(body.rows, start=body.first_row):
        try:
            email = validate_email(row.email.strip(), check_deliverability=False).normalized.lower()
        except EmailNotValidError:
            if len(invalid) < 50:
                invalid.append(f"Row {i}: {row.email[:60] or '(empty)'}")
            continue
        if row.full_name and not (row.first_name or row.last_name):
            row.first_name, row.last_name = split_name(row.full_name, body.name_split)
        if email in seen:
            skipped += 1
            continue
        seen.add(email)
        country = (row.country or "").strip()
        iso = country.upper() if len(country) == 2 else by_name.get(country.lower())
        tag_list = (
            row.tags
            if isinstance(row.tags, list)
            else [t for t in (row.tags or "").replace(",", ";").split(";")]
        )
        tags_clean = sorted({t.strip().lower()[:40] for t in [*tag_list, *extra_tags] if t.strip()})
        want_sub = _flag(row.subscribed, True) and body.consent and email not in gone
        c = existing.get(email)
        if c is None:
            c = CampaignContact(
                tenant_id=tenant.id,
                email=email,
                customer_state="none",
                is_active=False,
                first_name=row.first_name,
                last_name=row.last_name,
                phone=row.phone,
                country_iso2=iso,
                language=row.language,
                source="import",
                subscribed=want_sub,
                consent_at=now if want_sub else None,
                tags=tags_clean,
                attributes={k[:40]: str(v)[:300] for k, v in row.attributes.items()},
            )
            db.add(c)
            existing[email] = c
            added += 1
        elif body.update_existing:
            c.first_name = row.first_name or c.first_name
            c.last_name = row.last_name or c.last_name
            c.phone = row.phone or c.phone
            c.country_iso2 = iso or c.country_iso2
            c.language = row.language or c.language
            c.tags = sorted(set(c.tags or []) | set(tags_clean))
            if row.attributes:
                c.attributes = {
                    **(c.attributes or {}),
                    **{k[:40]: str(v)[:300] for k, v in row.attributes.items()},
                }
            # Importing never re-subscribes someone who unsubscribed.
            if want_sub and not c.subscribed and c.unsubscribed_at is None:
                c.subscribed, c.consent_at = True, now
            updated += 1
        else:
            skipped += 1
    db.flush()
    # Emails that already bought from the shop are linked to their customer record at once.
    svc.sync_customers(db, [tenant.id])
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact.import",
        "tenant",
        str(tenant.id),
        after={"added": added, "updated": updated, "invalid": len(invalid)},
    )
    return ImportOut(added=added, updated=updated, skipped=skipped, invalid=invalid)


@router.post("/contacts/bulk", response_model=BulkOut)
def bulk(body: BulkIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx) -> BulkOut:
    C = CampaignContact
    cols = select(C.id, C.tenant_id, C.email, C.customer_id, C.subscribed, C.tags, C.source)
    if body.match is not None:
        m = body.match
        stmt = _contact_filter(
            cols.where(C.tenant_id.in_(_in(_scope(db, ctx, m.tenant_id)))),
            m.q,
            m.subscribed,
            m.state,
            m.source,
            m.tag,
            m.country,
        )
        rows = list(db.execute(stmt).all())
    elif body.ids:
        scope = set(partners.descendants(db, ctx.user.tenant_id, include_self=True))
        rows = [r for r in db.execute(cols.where(C.id.in_(body.ids))).all() if r.tenant_id in scope]
    else:
        raise _bad("Pick contacts first.")
    tag = (body.tag or "").strip().lower()
    if body.action in ("tag", "untag") and not tag:
        raise _bad("Choose a tag.")
    now = utcnow()
    n = 0
    if body.action in ("tag", "untag"):
        changes = []
        for r in rows:
            have = list(r.tags or [])
            if body.action == "tag" and tag not in have:
                changes.append({"id": r.id, "tags": sorted({*have, tag}), "updated_at": now})
            elif body.action == "untag" and tag in have:
                changes.append(
                    {"id": r.id, "tags": [t for t in have if t != tag], "updated_at": now}
                )
        for i in range(0, len(changes), 2000):
            db.execute(update(C), changes[i : i + 2000])
        n = len(changes)
    elif body.action == "unsubscribe":
        n = svc.unsubscribe_many(
            db, [(r.id, r.tenant_id, r.email, r.customer_id) for r in rows if r.subscribed]
        )
    else:
        # Shop customers come back from the shop: unsubscribe them instead.
        ids = [r.id for r in rows if r.source != "shop"]
        for i in range(0, len(ids), 2000):
            part = ids[i : i + 2000]
            db.execute(delete(ExternalContact).where(ExternalContact.contact_id.in_(part)))
            db.execute(delete(C).where(C.id.in_(part)))
        n = len(ids)
    db.flush()
    # The audit row names the first contact; the list goes in `after` (entity_id holds one id).
    _record(
        db,
        meta,
        ctx,
        f"campaigns.contact.bulk_{body.action}",
        "campaign_contact",
        rows[0].id if rows else "",
        after={
            "count": n,
            "tag": tag or None,
            "ids": [r.id for r in rows[:200]],
            "match": body.match.model_dump(mode="json") if body.match else None,
        },
    )
    # Save before answering: the page reloads the list as soon as it hears back.
    db.commit()
    return BulkOut(changed=n)


class ExtDeleteOut(BaseModel):
    count: int
    kept: int


@router.post("/contacts/delete-external", response_model=ExtDeleteOut)
def delete_external(
    db: DbDep,
    meta: MetaDep,
    ctx: ContactsCtx,
    tenant_id: TenantQ = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    subscribed: Annotated[Literal["yes", "no", "bounced"] | None, Query()] = None,
    tag: Annotated[str | None, Query(max_length=40)] = None,
    country: Annotated[str | None, Query(max_length=2)] = None,
    check: bool = False,
) -> ExtDeleteOut:
    """Delete the external system's contacts that match the list filters.

    Only contacts that came from the external system and are not linked to a shop customer
    (no subscription here) are deleted; linked ones are counted in `kept`. With check=true
    nothing changes and the counts are returned for the confirmation.
    """
    scope = _scope(db, ctx, tenant_id)
    C = CampaignContact
    base = _contact_filter(
        select(C.id, C.customer_id).where(C.tenant_id.in_(_in(scope))),
        q,
        subscribed,
        None,
        "external",
        tag,
        country,
    )
    rows = db.execute(base).all()
    ids = [r[0] for r in rows if r[1] is None]
    kept = len(rows) - len(ids)
    if check or not ids:
        return ExtDeleteOut(count=len(ids), kept=kept)
    for i in range(0, len(ids), 2000):
        part = ids[i : i + 2000]
        db.execute(delete(ExternalContact).where(ExternalContact.contact_id.in_(part)))
        db.execute(delete(C).where(C.id.in_(part)))
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact.delete_external",
        "campaign_contact",
        ids[0],
        after={"count": len(ids), "kept": kept, "q": q, "tag": tag, "subscribed": subscribed},
    )
    db.commit()
    return ExtDeleteOut(count=len(ids), kept=kept)


@router.post("/contacts/sync", response_model=BulkOut)
def sync(db: DbDep, ctx: ContactsCtx, tenant_id: TenantQ = None) -> BulkOut:
    return BulkOut(changed=svc.sync_customers(db, _scope(db, ctx, tenant_id)))


@router.get("/contacts/{contact_id}", response_model=ContactDetail)
def get_contact(contact_id: str, db: DbDep, ctx: ViewCtx) -> ContactDetail:
    c = _contact(db, ctx, contact_id)
    names = _names(db, {c.tenant_id})
    recs = db.execute(
        select(CampaignRecipient, Campaign.name)
        .join(Campaign, Campaign.id == CampaignRecipient.campaign_id)
        .where(CampaignRecipient.contact_id == c.id)
        .order_by(CampaignRecipient.id.desc())
        .limit(50)
    ).all()
    gone = list(
        db.scalars(
            select(CampaignUnsubscribe.tenant_id).where(CampaignUnsubscribe.email == c.email)
        )
    )
    gone_names = _names(db, set(gone))
    return ContactDetail(
        **_contact_row(c, names).model_dump(),
        consent_at=c.consent_at,
        unsubscribe_reason=c.unsubscribe_reason,
        attributes=dict(c.attributes or {}),
        notes=c.notes,
        last_clicked_at=c.last_clicked_at,
        unsubscribed_from=sorted(gone_names.get(t, "") for t in gone),
        mails=[
            ContactMail(
                campaign_id=r.campaign_id,
                campaign_name=n,
                status=r.status,
                sent_at=r.sent_at,
                opened_at=r.opened_at,
                clicked_at=r.clicked_at,
                error=r.error,
                bounce_kind=r.bounce_kind,
            )
            for r, n in recs
        ],
    )


@router.put("/contacts/{contact_id}", response_model=ContactDetail)
def update_contact(
    contact_id: str, body: ContactUpdate, db: DbDep, meta: MetaDep, ctx: ContactsCtx
) -> ContactDetail:
    c = _contact(db, ctx, contact_id)
    data = body.model_dump(exclude_unset=True)
    if "tags" in data and data["tags"] is not None:
        data["tags"] = ContactIn._tags(data["tags"])
    if "attributes" in data and data["attributes"] is not None:
        data["attributes"] = ContactIn._attrs(data["attributes"])
    if "country" in data:
        data["country_iso2"] = (data.pop("country") or "").upper() or None
    before = {k: getattr(c, k) for k in data}
    for k, v in data.items():
        setattr(c, k, v)
    db.flush()
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact.update",
        "campaign_contact",
        c.id,
        before={k: str(v) for k, v in before.items()},
        after={k: str(v) for k, v in data.items()},
    )
    return get_contact(c.id, db, ctx)


@router.post("/contacts/{contact_id}/subscription", response_model=ContactDetail)
def subscription(
    contact_id: str, body: SubscriptionIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx
) -> ContactDetail:
    c = _contact(db, ctx, contact_id)
    if body.subscribed:
        svc.resubscribe(db, sender=c.tenant_id, email=c.email)
    else:
        svc.unsubscribe(db, sender=c.tenant_id, email=c.email, via="admin", reason=body.reason)
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact." + ("subscribe" if body.subscribed else "unsubscribe"),
        "campaign_contact",
        c.id,
        after={"reason": body.reason},
    )
    return get_contact(c.id, db, ctx)


@router.post("/contacts/{contact_id}/clear-bounce", response_model=ContactDetail)
def clear_bounce(contact_id: str, db: DbDep, meta: MetaDep, ctx: ContactsCtx) -> ContactDetail:
    """The address works again (or never was wrong): campaigns may email it once more."""
    c = _contact(db, ctx, contact_id)
    before = {"bounced_at": str(c.bounced_at), "bounce_kind": c.bounce_kind}
    c.bounced_at = c.bounce_kind = None
    db.flush()
    _record(db, meta, ctx, "campaigns.contact.clear_bounce", "campaign_contact", c.id,
            before=before)  # fmt: skip
    return get_contact(c.id, db, ctx)


@router.delete("/contacts/{contact_id}", status_code=204)
def delete_contact(contact_id: str, db: DbDep, meta: MetaDep, ctx: ContactsCtx) -> None:
    c = _contact(db, ctx, contact_id)
    if c.source == "shop":
        raise _bad("Shop customers can't be removed here; unsubscribe them instead.")
    _record(
        db,
        meta,
        ctx,
        "campaigns.contact.delete",
        "campaign_contact",
        c.id,
        before={"email": c.email},
    )
    db.delete(c)


# ================================================================ assets (images for designs)


class AssetOut(BaseModel):
    id: str
    name: str
    url: str
    size: int
    created_at: datetime
    group: str | None = Field(None, description="Set on pictures that come with the app (brand).")


# Pictures that come with the app, listed in every account's image library under their brand.
BUILT_IN_GROUPS = {"tele": "Tele.com", "stores": "App stores"}
_BUILT_IN_AT = datetime(2026, 12, 21)


def _built_in() -> list[AssetOut]:
    out = []
    for folder, label in BUILT_IN_GROUPS.items():
        for f in sorted((cr.BRAND_ASSET_DIR / folder).glob("*")):
            name = f"{folder}/{f.name}"
            if cr.ASSET_NAME.match(name):
                out.append(
                    AssetOut(
                        id=f"b:{name}",
                        name=f.stem.replace("-", " ").capitalize(),
                        url=f"/api/v1/c/b/{name}",
                        size=f.stat().st_size,
                        created_at=_BUILT_IN_AT,
                        group=label,
                    )
                )
    return out


def _asset_out(a: CampaignAsset) -> AssetOut:
    return AssetOut(
        id=a.id, name=a.name, url=f"/api/v1/media/{a.file}", size=a.size, created_at=a.created_at
    )


@router.get("/assets", response_model=list[AssetOut])
def assets(db: DbDep, ctx: ViewCtx) -> list[AssetOut]:
    """Images of the caller's account and the accounts above it (shared brand pictures)."""
    ids = [ctx.user.tenant_id, *ancestor_ids(db, ctx.user.tenant_id)]
    rows = db.scalars(
        select(CampaignAsset)
        .where(CampaignAsset.tenant_id.in_(ids))
        .order_by(CampaignAsset.created_at.desc())
        .limit(300)
    )
    return [_asset_out(a) for a in rows] + _built_in()


@router.post("/assets", response_model=AssetOut, status_code=201)
def upload_asset(file: UploadFile, db: DbDep, settings: SettingsDep, ctx: ManageCtx) -> AssetOut:
    limit = settings.max_upload_bytes * 4
    data = file.file.read(limit + 1)
    try:
        name = save_image(
            settings, data, allow_ico=False, max_bytes=limit, allow_gif=True, allow_svg=True
        )
    except MediaError as exc:
        raise _bad(str(exc)) from None
    a = CampaignAsset(
        tenant_id=ctx.user.tenant_id,
        file=name,
        name=(file.filename or "image")[:200],
        size=len(data),
        created_by=ctx.user.email,
    )
    db.add(a)
    db.flush()
    return _asset_out(a)


@router.delete("/assets/{asset_id}", status_code=204)
def delete_asset(asset_id: str, db: DbDep, settings: SettingsDep, ctx: ManageCtx) -> None:
    a = db.get(CampaignAsset, asset_id[:36])
    if a is None or a.tenant_id != ctx.user.tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    db.delete(a)  # the file stays: sent emails may still show it
    _ = media_path(settings, a.file)


# ================================================================ templates


class TemplateRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    name: str
    category: str
    subject: str
    status: str
    version: int
    shared: bool
    blocks: int
    own: bool
    can_edit: bool
    submitted_by: str | None
    reviewed_by: str | None
    review_note: str | None
    updated_at: datetime
    updated_by: str | None
    used_by: int
    thumb: dict[str, Any] = Field(default_factory=dict, description="The design, for a thumbnail.")


class HistoryItem(BaseModel):
    at: str
    by: str | None
    action: str
    note: str | None = None


class CampaignTemplateOut(TemplateRow):
    preheader: str | None
    design: dict[str, Any]
    history: list[HistoryItem]
    problems: list[str]
    can_approve: bool
    tags_used: list[str]
    logo_url: str | None = Field(None, description="The account's logo, for light templates.")
    logo_dark_url: str | None = Field(None, description="The account's logo for dark templates.")
    store_urls: dict[str, str] = Field(
        default_factory=dict,
        description="The account's App Store / Google Play links, for badges without their own.",
    )
    social_urls: dict[str, str] = Field(
        default_factory=dict,
        description="The account's own social pages, for social buttons without their own link.",
    )


class TemplateList(BaseModel):
    items: list[TemplateRow]
    library: list[TemplateRow]


class CampaignTemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    category: Category = "newsletter"
    subject: str = Field("", max_length=200)
    preheader: str | None = Field(None, max_length=200)
    design: dict[str, Any] = Field(default_factory=dict)
    copy_from: str | None = Field(None, max_length=36)


class TemplateUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    category: Category | None = None
    subject: str | None = Field(None, max_length=200)
    preheader: str | None = Field(None, max_length=200)
    design: dict[str, Any] | None = None


class ReviewIn(BaseModel):
    decision: Literal["approve", "reject"]
    note: str | None = Field(None, max_length=500)


class ShareIn(BaseModel):
    shared: bool


class CampaignPreviewIn(BaseModel):
    design: dict[str, Any]
    subject: str = Field("", max_length=200)
    preheader: str | None = Field(None, max_length=200)
    tenant_id: uuid.UUID | None = None


class CampaignPreviewOut(BaseModel):
    html: str
    text: str
    problems: list[str]


class CampaignTestIn(BaseModel):
    emails: list[EmailStr] = Field(min_length=1, max_length=5)


class CampaignTestOut(BaseModel):
    sent: list[str]
    failed: list[str]


def _design(raw: dict[str, Any]) -> cr.Design:
    try:
        return cr.Design.model_validate(raw or {})
    except ValidationError as exc:
        first = exc.errors()[0]
        where = ".".join(str(x) for x in first.get("loc", ()))
        raise _bad(f"The design isn't valid ({where}: {first.get('msg')}).") from None


def _can_edit(db: Session, ctx: SessionContext, t: CampaignTemplate) -> bool:
    return "campaigns.manage" in ctx.permissions and partners_can(db, ctx, t.tenant_id)


def partners_can(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> bool:
    from app.services.tenancy import can_access

    return can_access(db, ctx.user.tenant_id, tenant_id)


def _used(db: Session, ids: list[str]) -> dict[str, int]:
    if not ids:
        return {}
    rows = db.execute(
        select(Campaign.template_id, func.count())
        .where(Campaign.template_id.in_(ids))
        .group_by(Campaign.template_id)
    ).tuples()
    return {k: int(n) for k, n in rows if k is not None}


def _tpl_row(
    db: Session,
    ctx: SessionContext,
    t: CampaignTemplate,
    names: dict[uuid.UUID, str],
    used: dict[str, int],
) -> TemplateRow:
    return TemplateRow(
        id=t.id,
        tenant_id=t.tenant_id,
        tenant_name=names.get(t.tenant_id, ""),
        name=t.name,
        category=t.category,
        subject=t.subject,
        status=t.status,
        version=t.version,
        shared=t.shared,
        blocks=len((t.design or {}).get("blocks") or []),
        own=t.tenant_id == ctx.user.tenant_id,
        can_edit=_can_edit(db, ctx, t),
        submitted_by=t.submitted_by,
        reviewed_by=t.reviewed_by,
        review_note=t.review_note,
        updated_at=t.updated_at,
        updated_by=t.updated_by,
        used_by=used.get(t.id, 0),
        thumb=t.design or {},
    )


def _template(
    db: Session, ctx: SessionContext, template_id: str, *, library: bool = False
) -> CampaignTemplate:
    """A template in the caller's part of the tree; with library, also an approved template
    shared by an account above."""
    t = db.get(CampaignTemplate, template_id[:36])
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if partners_can(db, ctx, t.tenant_id):
        return t
    if (
        library
        and t.shared
        and t.status == "approved"
        and t.tenant_id in ancestor_ids(db, ctx.user.tenant_id)
    ):
        return t
    raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")


def _tpl_out(db: Session, ctx: SessionContext, t: CampaignTemplate) -> CampaignTemplateOut:
    names = _names(db, {t.tenant_id})
    row = _tpl_row(db, ctx, t, names, _used(db, [t.id]))
    design = cr.Design.model_validate(t.design or {})
    logos = svc.brand_logos(db, t.tenant_id)
    return CampaignTemplateOut(
        **row.model_dump(exclude={"thumb"}),
        preheader=t.preheader,
        design=t.design or {},
        history=[HistoryItem(**h) for h in (t.history or [])][-30:],
        problems=cr.problems(design) + ([] if t.subject.strip() else ["The subject is empty."]),
        can_approve="campaigns.approve" in ctx.permissions and partners_can(db, ctx, t.tenant_id),
        tags_used=sorted(cr.used_tags(design, t.subject)),
        logo_url=logos[0],
        logo_dark_url=logos[1],
        store_urls=svc.store_urls(db, t.tenant_id),
        social_urls=svc.social_urls(db, t.tenant_id),
    )


def _hist(t: CampaignTemplate, ctx: SessionContext, action: str, note: str | None = None) -> None:
    t.history = [
        *(t.history or []),
        {
            "at": utcnow().isoformat(timespec="seconds"),
            "by": ctx.user.email,
            "action": action,
            "note": note,
        },
    ][-60:]


@router.get("/templates", response_model=TemplateList)
def list_templates(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    status_: Annotated[
        Literal["draft", "pending", "approved", "rejected", "archived"] | None,
        Query(alias="status"),
    ] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> TemplateList:
    scope = _scope(db, ctx, tenant_id)
    T = CampaignTemplate
    stmt = select(T).where(T.tenant_id.in_(_in(scope)))
    stmt = stmt.where(T.status == status_) if status_ else stmt.where(T.status != "archived")
    if q and q.strip():
        stmt = stmt.where(or_(T.name.like(f"%{q.strip()}%"), T.subject.like(f"%{q.strip()}%")))
    rows = list(db.scalars(stmt.order_by(T.updated_at.desc()).limit(500)))
    above = ancestor_ids(db, ctx.user.tenant_id)
    lib = list(
        db.scalars(
            select(T)
            .where(T.tenant_id.in_(_in(above)), T.shared.is_(True), T.status == "approved")
            .order_by(T.name)
        )
    )
    names = _names(db, {t.tenant_id for t in rows + lib})
    used = _used(db, [t.id for t in rows])
    return TemplateList(
        items=[_tpl_row(db, ctx, t, names, used) for t in rows],
        library=[_tpl_row(db, ctx, t, names, {}) for t in lib],
    )


@router.post("/templates/preview", response_model=CampaignPreviewOut)
def preview(
    body: CampaignPreviewIn, request: Request, db: DbDep, ctx: ViewCtx
) -> CampaignPreviewOut:
    """The email exactly as it will be sent, with sample values for the merge tags."""
    tenant = tenant_in_scope(db, ctx, body.tenant_id)
    design = _design(body.design)
    base = str(request.base_url).rstrip("/")
    page = svc.preview_html(
        db, tenant.id, design, body.subject or "Preview", body.preheader, base=base
    )
    name, _, support = svc.brand(db, tenant.id)
    text = cr.fill(
        cr.render(design, subject=body.subject).text, cr.sample_values(name, support), escape=False
    )
    return CampaignPreviewOut(html=page, text=text, problems=cr.problems(design))


@router.post("/templates", response_model=CampaignTemplateOut, status_code=201)
def create_template(
    body: CampaignTemplateIn, db: DbDep, meta: MetaDep, ctx: ManageCtx, tenant_id: TenantQ = None
) -> CampaignTemplateOut:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    design = body.design
    subject, preheader = body.subject, body.preheader
    category: str = body.category
    if body.copy_from:
        src = _template(db, ctx, body.copy_from, library=True)
        design, category = src.design, src.category
        subject = body.subject or src.subject
        preheader = body.preheader if body.preheader is not None else src.preheader
    checked = _design(design)
    t = CampaignTemplate(
        tenant_id=tenant.id,
        name=body.name.strip(),
        category=category,
        subject=subject,
        preheader=preheader,
        design=checked.model_dump(),
        status="draft",
        version=1,
        copied_from=body.copy_from,
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
        history=[],
    )
    _hist(t, ctx, "created" if not body.copy_from else "copied")
    db.add(t)
    db.flush()
    _record(
        db,
        meta,
        ctx,
        "campaigns.template.create",
        "campaign_template",
        t.id,
        after={"name": t.name},
    )
    return _tpl_out(db, ctx, t)


@router.get("/templates/{template_id}", response_model=CampaignTemplateOut)
def get_template(template_id: str, db: DbDep, ctx: ViewCtx) -> CampaignTemplateOut:
    return _tpl_out(db, ctx, _template(db, ctx, template_id, library=True))


@router.put("/templates/{template_id}", response_model=CampaignTemplateOut)
def update_template(
    template_id: str, body: TemplateUpdate, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CampaignTemplateOut:
    t = _template(db, ctx, template_id)
    if t.status == "archived":
        raise _bad("This template is archived. Restore it first.")
    data = body.model_dump(exclude_unset=True)
    if "design" in data and data["design"] is not None:
        data["design"] = _design(data["design"]).model_dump()
    changed = {k: v for k, v in data.items() if v is not None and getattr(t, k) != v}
    if not changed:
        return _tpl_out(db, ctx, t)
    for k, v in changed.items():
        setattr(t, k, v)
    t.updated_by = ctx.user.email
    if t.status in ("approved", "pending", "rejected"):
        # Any change needs a new approval.
        if t.status == "approved":
            t.version += 1
        t.status, t.shared = "draft", False
        _hist(t, ctx, "edited_back_to_draft")
    db.flush()
    _record(
        db,
        meta,
        ctx,
        "campaigns.template.update",
        "campaign_template",
        t.id,
        after={"fields": sorted(changed)},
    )
    return _tpl_out(db, ctx, t)


@router.post("/templates/{template_id}/submit", response_model=CampaignTemplateOut)
def submit(template_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CampaignTemplateOut:
    t = _template(db, ctx, template_id)
    if t.status not in ("draft", "rejected"):
        raise _bad("Only a draft can be sent for approval.")
    issues = cr.problems(cr.Design.model_validate(t.design or {}))
    if not t.subject.strip():
        issues.append("The subject is empty.")
    if issues:
        raise _bad(issues[0])
    t.status, t.submitted_at, t.submitted_by = "pending", utcnow(), ctx.user.email
    t.reviewed_at = t.reviewed_by = t.review_note = None
    _hist(t, ctx, "submitted")
    db.flush()
    _record(db, meta, ctx, "campaigns.template.submit", "campaign_template", t.id)
    return _tpl_out(db, ctx, t)


@router.post("/templates/{template_id}/review", response_model=CampaignTemplateOut)
def review(
    template_id: str, body: ReviewIn, db: DbDep, meta: MetaDep, ctx: ApproveCtx
) -> CampaignTemplateOut:
    t = _template(db, ctx, template_id)
    if t.status != "pending":
        raise _bad("Only a template waiting for approval can be reviewed.")
    if body.decision == "reject" and not (body.note or "").strip():
        raise _bad("Say what needs changing.")
    t.status = "approved" if body.decision == "approve" else "rejected"
    t.reviewed_at, t.reviewed_by, t.review_note = utcnow(), ctx.user.email, body.note
    _hist(t, ctx, "approved" if body.decision == "approve" else "rejected", body.note)
    db.flush()
    _record(
        db,
        meta,
        ctx,
        f"campaigns.template.{t.status}",
        "campaign_template",
        t.id,
        after={"note": body.note},
    )
    return _tpl_out(db, ctx, t)


@router.post("/templates/{template_id}/share", response_model=CampaignTemplateOut)
def share(
    template_id: str, body: ShareIn, db: DbDep, meta: MetaDep, ctx: ApproveCtx
) -> CampaignTemplateOut:
    t = _template(db, ctx, template_id)
    if body.shared and t.status != "approved":
        raise _bad("Only approved templates can be shared.")
    t.shared = body.shared
    _hist(t, ctx, "shared" if body.shared else "unshared")
    db.flush()
    _record(
        db,
        meta,
        ctx,
        "campaigns.template.share",
        "campaign_template",
        t.id,
        after={"shared": body.shared},
    )
    return _tpl_out(db, ctx, t)


@router.post("/templates/{template_id}/archive", response_model=CampaignTemplateOut)
def archive(
    template_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx, restore: bool = False
) -> CampaignTemplateOut:
    t = _template(db, ctx, template_id)
    t.status = "draft" if restore else "archived"
    t.shared = False if not restore else t.shared
    _hist(t, ctx, "restored" if restore else "archived")
    db.flush()
    _record(
        db,
        meta,
        ctx,
        "campaigns.template." + ("restore" if restore else "archive"),
        "campaign_template",
        t.id,
    )
    return _tpl_out(db, ctx, t)


@router.delete("/templates/{template_id}", status_code=204)
def delete_template(template_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    t = _template(db, ctx, template_id)
    if _used(db, [t.id]).get(t.id):
        raise _bad("Campaigns use this template. Archive it instead.")
    _record(
        db,
        meta,
        ctx,
        "campaigns.template.delete",
        "campaign_template",
        t.id,
        before={"name": t.name},
    )
    db.delete(t)


@router.post("/templates/{template_id}/test", response_model=CampaignTestOut)
def send_test(
    template_id: str,
    body: CampaignTestIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> CampaignTestOut:
    """Send the template to a few addresses (sample values for the merge tags)."""
    t = _template(db, ctx, template_id, library=True)
    sender = marketing_mail.sender(db, ctx.user.tenant_id)
    if sender is None:
        raise _bad(svc.NO_SERVER)
    base = str(request.base_url).rstrip("/")
    design = cr.Design.model_validate(t.design or {})
    page = svc.preview_html(db, ctx.user.tenant_id, design, t.subject, t.preheader, base=base)
    name, _, support = svc.brand(db, ctx.user.tenant_id)
    sample = {**cr.sample_values(name, support), **svc.brand_values(db, ctx.user.tenant_id)}
    text = cr.fill(cr.render(design, subject=t.subject).text, sample, escape=False)
    conn = sender.connection(settings)
    sent, failed = [], []
    for to in body.emails:
        msg = EmailMessage()
        msg["Subject"] = "[TEST] " + cr.fill(t.subject, sample, escape=False)
        msg["From"] = formataddr((sender.from_name or name, sender.from_email))
        msg["To"] = str(to)
        if sender.reply_to:
            msg["Reply-To"] = sender.reply_to
        msg.set_content(text)
        pictures.add_html(msg, settings, page, base)
        try:
            mail.send_message(conn, msg)
            sent.append(str(to))
        except mail.MailError as exc:
            failed.append(f"{to}: {exc}")
    return CampaignTestOut(sent=sent, failed=failed)


# ================================================================ campaigns


class AudienceEstimate(BaseModel):
    matching: int
    reachable: int
    not_subscribed: int
    unsubscribed: int
    bounced: int  # left out: an earlier email to the address came back
    by_account: list[dict[str, Any]]


class CampaignOut(CampaignRow):
    preheader: str | None
    from_name: str | None
    reply_to: str | None
    audience: dict[str, Any]
    rate_per_minute: int
    track_opens: bool
    track_clicks: bool
    template_status: str | None
    can_manage: bool
    mail_server: bool
    estimate: AudienceEstimate | None


class CampaignIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    template_id: str | None = Field(None, max_length=36)
    subject: str = Field("", max_length=200)
    preheader: str | None = Field(None, max_length=200)
    from_name: str | None = Field(None, max_length=120)
    reply_to: EmailStr | None = None
    audience: svc.Audience = Field(default_factory=svc.Audience)
    rate_per_minute: int = Field(120, ge=10, le=2000)
    track_opens: bool = True
    track_clicks: bool = True


class CampaignUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    template_id: str | None = Field(None, max_length=36)
    subject: str | None = Field(None, max_length=200)
    preheader: str | None = Field(None, max_length=200)
    from_name: str | None = Field(None, max_length=120)
    reply_to: EmailStr | None = None
    audience: svc.Audience | None = None
    rate_per_minute: int | None = Field(None, ge=10, le=2000)
    track_opens: bool | None = None
    track_clicks: bool | None = None


class ScheduleIn(BaseModel):
    # Empty: send now.
    send_at: datetime | None = None
    timezone: str | None = Field(None, max_length=64)


class EstimateIn(BaseModel):
    audience: svc.Audience
    tenant_id: uuid.UUID | None = None


class RecipientRow(BaseModel):
    id: int
    email: str
    name: str | None
    tenant_name: str
    status: str
    error: str | None
    bounced_at: datetime | None
    bounce_kind: str | None
    sent_at: datetime | None
    opened_at: datetime | None
    opens: int
    clicked_at: datetime | None
    clicks: int
    unsubscribed_at: datetime | None


class RecipientPage(BaseModel):
    items: list[RecipientRow]
    total: int


class CampaignHourPoint(BaseModel):
    at: datetime
    opens: int
    clicks: int


class CampaignLinkStat(BaseModel):
    url: str
    clicks: int
    people: int


class CampaignAccountStat(BaseModel):
    tenant_id: uuid.UUID
    tenant_name: str
    sent: int
    opened: int
    clicked: int
    failed: int
    bounced: int


class CampaignReport(BaseModel):
    campaign: CampaignRow
    delivery_rate: float
    open_rate: float
    click_rate: float
    click_to_open: float
    unsubscribe_rate: float
    opens: int
    clicks: int
    hours: list[CampaignHourPoint]
    links: list[CampaignLinkStat]
    accounts: list[CampaignAccountStat]
    errors: list[dict[str, Any]]
    bounces: dict[str, int]  # why emails came back (BOUNCE_KINDS): how many
    # Bounced emails are being looked for: its own mailbox is read, or the one of the account
    # above that sends for it. False: nobody looks, so "sent" may include bad addresses.
    bounce_reading: bool
    retryable: int  # failed emails that can be sent again


def _campaign_rows(db: Session, rows: list[Campaign]) -> list[CampaignRow]:
    names = _names(db, {c.tenant_id for c in rows})
    st = svc.stats(db, [c.id for c in rows])
    out = []
    for c in rows:
        s = st.get(c.id, svc.Stats())
        out.append(
            CampaignRow(
                id=c.id,
                tenant_id=c.tenant_id,
                tenant_name=names.get(c.tenant_id, ""),
                name=c.name,
                subject=c.subject,
                template_id=c.template_id,
                template_name=c.template_name,
                status=c.status,
                status_note=c.status_note,
                scheduled_at=c.scheduled_at,
                timezone=c.timezone,
                started_at=c.started_at,
                finished_at=c.finished_at,
                total=c.total,
                sent=s.sent,
                failed=s.failed,
                bounced=s.bounced,
                skipped=s.skipped,
                queued=s.queued,
                opened=s.opened,
                clicked=s.clicked,
                unsubscribed=s.unsubscribed,
                open_rate=s.rate(s.opened),
                click_rate=s.rate(s.clicked),
                created_at=c.created_at,
                created_by=c.created_by,
            )
        )
    return out


def _campaign(db: Session, ctx: SessionContext, campaign_id: str) -> Campaign:
    c = db.get(Campaign, campaign_id[:36])
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, c.tenant_id)
    return c


def _usable_template(
    db: Session, ctx: SessionContext, sender: uuid.UUID, template_id: str
) -> CampaignTemplate:
    t = db.get(CampaignTemplate, template_id[:36])
    ok = t is not None and (
        t.tenant_id == sender
        or (t.shared and t.status == "approved" and t.tenant_id in ancestor_ids(db, sender))
    )
    if not ok or t is None:
        raise _bad("Pick one of the sending account's templates.")
    return t


def _check_audience(db: Session, sender: uuid.UUID, aud: svc.Audience) -> None:
    allowed = set(partners.descendants(db, sender, include_self=True))
    if any(t not in allowed for t in aud.tenant_ids):
        raise _bad("A campaign can only go to the sending account and the accounts below it.")


def _estimate_out(db: Session, e: svc.Estimate) -> AudienceEstimate:
    names = _names(db, set(e.by_account))
    return AudienceEstimate(
        matching=e.matching,
        reachable=e.reachable,
        not_subscribed=e.not_subscribed,
        unsubscribed=e.unsubscribed,
        bounced=e.bounced,
        by_account=sorted(
            (
                {"tenant_id": str(k), "tenant_name": names.get(k, ""), "count": v}
                for k, v in e.by_account.items()
            ),
            key=lambda x: -int(x["count"]),
        ),
    )


def _campaign_out(db: Session, ctx: SessionContext, c: Campaign) -> CampaignOut:
    row = _campaign_rows(db, [c])[0]
    tpl = db.get(CampaignTemplate, c.template_id) if c.template_id else None
    est = None
    if c.status in ("draft", "scheduled"):
        est = _estimate_out(
            db, svc.estimate(db, c.tenant_id, svc.Audience.model_validate(c.audience or {}))
        )
    return CampaignOut(
        **row.model_dump(),
        preheader=c.preheader,
        from_name=c.from_name,
        reply_to=c.reply_to,
        audience=c.audience or {},
        rate_per_minute=c.rate_per_minute,
        track_opens=c.track_opens,
        track_clicks=c.track_clicks,
        template_status=tpl.status if tpl else None,
        can_manage="campaigns.manage" in ctx.permissions,
        mail_server=marketing_mail.sender(db, c.tenant_id) is not None,
        estimate=est,
    )


@router.get("", response_model=list[CampaignRow])
def list_campaigns(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    status_: Annotated[str | None, Query(alias="status", max_length=10)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> list[CampaignRow]:
    scope = _scope(db, ctx, tenant_id)
    stmt = select(Campaign).where(Campaign.tenant_id.in_(_in(scope)))
    if status_:
        stmt = stmt.where(Campaign.status == status_)
    if q and q.strip():
        stmt = stmt.where(
            or_(Campaign.name.like(f"%{q.strip()}%"), Campaign.subject.like(f"%{q.strip()}%"))
        )
    rows = list(db.scalars(stmt.order_by(Campaign.created_at.desc()).limit(500)))
    return _campaign_rows(db, rows)


@router.post("/estimate", response_model=AudienceEstimate)
def estimate(body: EstimateIn, db: DbDep, ctx: ViewCtx) -> AudienceEstimate:
    sender = tenant_in_scope(db, ctx, body.tenant_id).id
    _check_audience(db, sender, body.audience)
    return _estimate_out(db, svc.estimate(db, sender, body.audience))


@router.post("", response_model=CampaignOut, status_code=201)
def create_campaign(
    body: CampaignIn, db: DbDep, meta: MetaDep, ctx: ManageCtx, tenant_id: TenantQ = None
) -> CampaignOut:
    sender = tenant_in_scope(db, ctx, tenant_id)
    _check_audience(db, sender.id, body.audience)
    tpl = _usable_template(db, ctx, sender.id, body.template_id) if body.template_id else None
    c = Campaign(
        tenant_id=sender.id,
        name=body.name.strip(),
        template_id=tpl.id if tpl else None,
        template_name=tpl.name if tpl else None,
        subject=body.subject or (tpl.subject if tpl else ""),
        preheader=body.preheader
        if body.preheader is not None
        else (tpl.preheader if tpl else None),
        from_name=body.from_name,
        reply_to=str(body.reply_to) if body.reply_to else None,
        audience=body.audience.model_dump(mode="json"),
        status="draft",
        rate_per_minute=body.rate_per_minute,
        track_opens=body.track_opens,
        track_clicks=body.track_clicks,
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
        links=[],
    )
    db.add(c)
    db.flush()
    _record(db, meta, ctx, "campaigns.campaign.create", "campaign", c.id, after={"name": c.name})
    return _campaign_out(db, ctx, c)


class RunningCampaign(BaseModel):
    id: str
    name: str
    tenant_name: str
    status: str
    note: str | None
    total: int
    sent: int
    failed: int
    bounced: int
    skipped: int
    queued: int
    started_at: datetime | None
    finished_at: datetime | None
    # Standing still by itself: daily_cap, limit, busy, down, login, sender or retrying (see
    # services/campaign_limits). Goes on at `waiting_until`.
    waiting: str | None
    waiting_until: datetime | None
    waiting_error: str | None
    per_minute: int
    finish_at: datetime | None
    daily_limit: int | None
    sent_last_day: int


# How long a campaign that has ended (or was paused) stays in the header.
SHOW_ENDED = timedelta(hours=24)
SHOW_PAUSED = timedelta(days=7)


@router.get("/running", response_model=list[RunningCampaign])
def running(db: DbDep, ctx: ViewCtx) -> list[RunningCampaign]:
    """Campaigns going out now, paused part-way, or just finished: the header's progress."""
    now = utcnow()
    C = Campaign
    rows = list(
        db.scalars(
            select(C)
            .where(
                C.tenant_id.in_(_in(_scope(db, ctx, None))),
                or_(
                    C.status == "sending",
                    and_(C.status == "paused", C.updated_at > now - SHOW_PAUSED),
                    and_(C.status == "sent", C.total > 0, C.finished_at > now - SHOW_ENDED),
                ),
            )
            .order_by(case((C.status == "sending", 0), (C.status == "paused", 1), else_=2),
                      C.started_at.desc())
            .limit(20)
        )
    )  # fmt: skip
    names = _names(db, {c.tenant_id for c in rows})
    prog = svc.progress(db, rows, now)
    out = []
    for c in rows:
        p = prog[c.id]
        out.append(
            RunningCampaign(
                id=c.id,
                name=c.name,
                tenant_name=names.get(c.tenant_id, ""),
                status=c.status,
                note=c.status_note,
                total=c.total,
                sent=p.sent,
                failed=p.failed,
                bounced=p.bounced,
                skipped=p.skipped,
                queued=p.queued,
                started_at=c.started_at,
                finished_at=c.finished_at,
                waiting=p.waiting,
                waiting_until=p.until,
                waiting_error=p.error,
                per_minute=p.per_minute,
                finish_at=p.finish_at,
                daily_limit=p.daily_cap,
                sent_last_day=p.sent_last_day,
            )
        )
    return out


class SendingCapacity(BaseModel):
    """What the mailbox campaigns go out through can send."""

    kind: Literal["none", "gmail", "workspace", "other"]
    from_email: str | None
    server_limit: int | None  # what Gmail itself allows per 24 hours
    daily_limit: int | None  # where campaigns stop; None: no limit
    automatic: int | None  # the limit when none is typed in
    shared: bool  # sign-in codes and receipts use the same mailbox
    sent_last_day: int
    waiting: str | None
    waiting_until: datetime | None


@router.get("/sending-capacity", response_model=SendingCapacity)
def sending_capacity(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> SendingCapacity:
    tid = tenant_in_scope(db, ctx, tenant_id).id
    s = marketing_mail.sender(db, tid)
    if s is None:
        return SendingCapacity(
            kind="none", from_email=None, server_limit=None, daily_limit=None, automatic=None,
            shared=False, sent_last_day=0, waiting=None, waiting_until=None,
        )  # fmt: skip
    kind = limits.kind_of(s)
    r = limits.room(db, limits.key_of(s), limits.daily_cap(db, s, tid), utcnow())
    own = {"gmail": limits.GMAIL_FREE[0], "workspace": limits.GMAIL_WORKSPACE[0]}
    return SendingCapacity(
        kind=kind,
        from_email=s.from_email,
        server_limit=own.get(kind),
        daily_limit=r.cap,
        automatic=limits.automatic_cap(db, s, tid),
        shared=limits.shares_everyday_mail(db, s, tid),
        sent_last_day=r.used,
        waiting=r.reason,
        waiting_until=r.until,
    )


@router.get("/{campaign_id}", response_model=CampaignOut)
def get_campaign(campaign_id: str, db: DbDep, ctx: ViewCtx) -> CampaignOut:
    return _campaign_out(db, ctx, _campaign(db, ctx, campaign_id))


@router.put("/{campaign_id}", response_model=CampaignOut)
def update_campaign(
    campaign_id: str, body: CampaignUpdate, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status not in ("draft", "scheduled"):
        raise _bad("A campaign that has started can't be changed. Duplicate it instead.")
    data = body.model_dump(exclude_unset=True)
    if data.get("template_id"):
        tpl = _usable_template(db, ctx, c.tenant_id, data["template_id"])
        old = db.get(CampaignTemplate, c.template_id) if c.template_id else None
        # The subject and preview text follow the template unless they were typed in.
        if not data.get("subject") and (not c.subject or (old and c.subject == old.subject)):
            c.subject = tpl.subject
        if "preheader" not in data and (
            c.preheader is None or (old and c.preheader == old.preheader)
        ):
            c.preheader = tpl.preheader
        c.template_id, c.template_name = tpl.id, tpl.name
    if body.audience is not None:
        _check_audience(db, c.tenant_id, body.audience)
        c.audience = body.audience.model_dump(mode="json")
    for k in (
        "name",
        "subject",
        "preheader",
        "from_name",
        "rate_per_minute",
        "track_opens",
        "track_clicks",
    ):
        if k in data and data[k] is not None:
            setattr(c, k, data[k])
    if "reply_to" in data:
        c.reply_to = str(body.reply_to) if body.reply_to else None
    c.updated_by = ctx.user.email
    db.flush()
    _record(
        db, meta, ctx, "campaigns.campaign.update", "campaign", c.id, after={"fields": sorted(data)}
    )
    return _campaign_out(db, ctx, c)


class SpeedIn(BaseModel):
    rate_per_minute: int = Field(ge=10, le=2000)


@router.post("/{campaign_id}/speed", response_model=CampaignOut)
def set_speed(
    campaign_id: str, body: SpeedIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CampaignOut:
    """How many emails a minute at most, also while it is being sent (from the next round on)."""
    c = _campaign(db, ctx, campaign_id)
    if c.status in ("sent", "cancelled"):
        raise _bad("This campaign has ended.")
    before = c.rate_per_minute
    c.rate_per_minute = body.rate_per_minute
    c.updated_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, "campaigns.campaign.speed", "campaign", c.id,
            before={"rate_per_minute": before},
            after={"rate_per_minute": body.rate_per_minute})  # fmt: skip
    return _campaign_out(db, ctx, c)


def _send_soon(app: Any, settings: Any, campaign_id: str) -> None:
    """Start sending right after the response instead of at the scheduler's next round."""
    worker = getattr(app.state, "campaign_worker", None)
    if worker is not None:
        worker.soon()
    else:
        svc.send_first(app.state.database, settings, campaign_id)


@router.post("/{campaign_id}/schedule", response_model=CampaignOut)
def schedule(
    campaign_id: str,
    body: ScheduleIn,
    request: Request,
    background: BackgroundTasks,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status not in ("draft", "scheduled"):
        raise _bad("This campaign has already started.")
    if not c.template_id:
        raise _bad("Pick a template first.")
    tpl = db.get(CampaignTemplate, c.template_id)
    if tpl is None or tpl.status != "approved":
        raise _bad("The template must be approved before the campaign can be sent.")
    if not (c.subject or tpl.subject).strip():
        raise _bad("The subject is empty.")
    if marketing_mail.sender(db, c.tenant_id) is None:
        raise _bad(svc.NO_SERVER)
    c.base_url = str(request.base_url).rstrip("/")
    c.timezone = body.timezone
    c.status_note = None
    when = body.send_at
    if when is not None and when.tzinfo is None:
        raise _bad("Give the time with its time zone.")
    if when is not None and when > utcnow() + timedelta(minutes=1):
        if when > utcnow() + timedelta(days=366):
            raise _bad("Schedule it within a year.")
        c.status, c.scheduled_at = "scheduled", when
        _record(
            db,
            meta,
            ctx,
            "campaigns.campaign.schedule",
            "campaign",
            c.id,
            after={"at": when.isoformat()},
        )
    else:
        c.scheduled_at = utcnow()
        try:
            svc.start(db, c)
        except svc.CampaignError as exc:
            raise _bad(str(exc)) from None
        _record(
            db,
            meta,
            ctx,
            "campaigns.campaign.send",
            "campaign",
            c.id,
            after={"recipients": c.total},
        )
        if c.status == "sending":
            background.add_task(_send_soon, request.app, settings, c.id)
    db.flush()
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/unschedule", response_model=CampaignOut)
def unschedule(campaign_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status != "scheduled":
        raise _bad("Only a scheduled campaign can go back to draft.")
    c.status, c.scheduled_at = "draft", None
    _record(db, meta, ctx, "campaigns.campaign.unschedule", "campaign", c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/pause", response_model=CampaignOut)
def pause(campaign_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status != "sending":
        raise _bad("Only a campaign that is sending can be paused.")
    c.status = "paused"
    _record(db, meta, ctx, "campaigns.campaign.pause", "campaign", c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/resume", response_model=CampaignOut)
def resume(
    campaign_id: str,
    request: Request,
    background: BackgroundTasks,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status != "paused":
        raise _bad("Only a paused campaign can be resumed.")
    if c.started_at is None:  # paused by the scheduler before it could start
        c.status = "scheduled"
        c.scheduled_at = utcnow()
    else:
        c.status = "sending"
    c.status_note = None
    _record(db, meta, ctx, "campaigns.campaign.resume", "campaign", c.id)
    if getattr(request.app.state, "campaign_worker", None) is not None:
        background.add_task(_send_soon, request.app, settings, c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/try-now", response_model=CampaignOut)
def try_now(
    campaign_id: str,
    request: Request,
    background: BackgroundTasks,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> CampaignOut:
    """Don't wait any longer for a mail server that refused (after fixing its password, say).
    The mailbox's own daily limit still holds."""
    c = _campaign(db, ctx, campaign_id)
    if c.status != "sending":
        raise _bad("Only a campaign that is sending can try again.")
    sender = marketing_mail.sender(db, c.tenant_id)
    if sender is None:
        raise _bad(svc.NO_SERVER)
    limits.clear(db, limits.key_of(sender))
    db.execute(
        update(CampaignRecipient)
        .where(CampaignRecipient.campaign_id == c.id, CampaignRecipient.status == "queued")
        .values(next_try_at=None)
        .execution_options(synchronize_session=False)
    )
    _record(db, meta, ctx, "campaigns.campaign.try_now", "campaign", c.id)
    background.add_task(_send_soon, request.app, settings, c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/retry-failed", response_model=CampaignOut)
def retry_failed(
    campaign_id: str,
    request: Request,
    background: BackgroundTasks,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> CampaignOut:
    """Send again to those whose email failed, except addresses that don't exist."""
    c = _campaign(db, ctx, campaign_id)
    if c.status not in ("sending", "paused", "sent"):
        raise _bad("This campaign can't send again.")
    n = db.scalar(select(func.count()).where(svc.retryable(c.id))) or 0
    if not n:
        raise _bad("No failed email can be sent again.")
    if marketing_mail.sender(db, c.tenant_id) is None:
        raise _bad(svc.NO_SERVER)
    db.execute(
        update(CampaignRecipient)
        .where(svc.retryable(c.id))
        .values(status="queued", error=None, attempts=0, next_try_at=None)
        .execution_options(synchronize_session=False)
    )
    c.status, c.finished_at, c.status_note = "sending", None, None
    _record(db, meta, ctx, "campaigns.campaign.retry_failed", "campaign", c.id, after={"emails": n})
    background.add_task(_send_soon, request.app, settings, c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/cancel", response_model=CampaignOut)
def cancel(campaign_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CampaignOut:
    c = _campaign(db, ctx, campaign_id)
    if c.status not in ("scheduled", "sending", "paused"):
        raise _bad("This campaign can't be cancelled.")
    c.status, c.finished_at = "cancelled", utcnow()
    db.execute(
        update(CampaignRecipient)
        .where(CampaignRecipient.campaign_id == c.id, CampaignRecipient.status == "queued")
        .values(status="skipped", error="Campaign cancelled", next_try_at=None)
        .execution_options(synchronize_session=False)
    )
    _record(db, meta, ctx, "campaigns.campaign.cancel", "campaign", c.id)
    return _campaign_out(db, ctx, c)


@router.post("/{campaign_id}/duplicate", response_model=CampaignOut, status_code=201)
def duplicate(campaign_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CampaignOut:
    src = _campaign(db, ctx, campaign_id)
    c = Campaign(
        tenant_id=src.tenant_id,
        name=f"{src.name} (copy)"[:120],
        template_id=src.template_id,
        template_name=src.template_name,
        subject=src.subject,
        preheader=src.preheader,
        from_name=src.from_name,
        reply_to=src.reply_to,
        audience=src.audience,
        status="draft",
        rate_per_minute=src.rate_per_minute,
        track_opens=src.track_opens,
        track_clicks=src.track_clicks,
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
        links=[],
    )
    db.add(c)
    db.flush()
    _record(db, meta, ctx, "campaigns.campaign.duplicate", "campaign", c.id, after={"from": src.id})
    return _campaign_out(db, ctx, c)


@router.delete("/{campaign_id}", status_code=204)
def delete_campaign(campaign_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    c = _campaign(db, ctx, campaign_id)
    if c.status not in ("draft", "cancelled") or c.started_at is not None:
        raise _bad("Only drafts can be deleted. Sent campaigns stay for their results.")
    _record(db, meta, ctx, "campaigns.campaign.delete", "campaign", c.id, before={"name": c.name})
    db.delete(c)


@router.get("/{campaign_id}/preview", response_model=CampaignPreviewOut)
def campaign_preview(
    campaign_id: str, request: Request, db: DbDep, ctx: ViewCtx
) -> CampaignPreviewOut:
    c = _campaign(db, ctx, campaign_id)
    raw = (c.design or {}).get("design")
    if raw is None:
        tpl = db.get(CampaignTemplate, c.template_id) if c.template_id else None
        raw = tpl.design if tpl else {}
    design = cr.Design.model_validate(raw or {})
    base = str(request.base_url).rstrip("/")
    page = svc.preview_html(db, c.tenant_id, design, c.subject, c.preheader, base=base)
    name, _, support = svc.brand(db, c.tenant_id)
    text = cr.fill(
        cr.render(design, subject=c.subject).text, cr.sample_values(name, support), escape=False
    )
    return CampaignPreviewOut(html=page, text=text, problems=cr.problems(design))


@router.get("/{campaign_id}/report", response_model=CampaignReport)
def report(campaign_id: str, db: DbDep, ctx: ViewCtx) -> CampaignReport:
    c = _campaign(db, ctx, campaign_id)
    row = _campaign_rows(db, [c])[0]
    s = svc.stats(db, [c.id]).get(c.id, svc.Stats())
    R = CampaignRecipient
    acc = db.execute(
        select(
            R.tenant_id,
            func.sum(case((R.status == "sent", 1), else_=0)),
            func.sum(case((R.opened_at.is_not(None), 1), else_=0)),
            func.sum(case((R.clicked_at.is_not(None), 1), else_=0)),
            func.sum(case((R.status == "failed", 1), else_=0)),
            func.sum(case((R.status == "bounced", 1), else_=0)),
        )
        .where(R.campaign_id == c.id)
        .group_by(R.tenant_id)
    ).all()
    names = _names(db, {a[0] for a in acc})
    errors = db.execute(
        select(R.error, func.count())
        .where(
            R.campaign_id == c.id,
            R.status.in_(("failed", "skipped")),
            R.error.is_not(None),
        )
        .group_by(R.error)
        .order_by(func.count().desc())
        .limit(10)
    ).all()
    bounces = {
        k or "other": int(n)
        for k, n in db.execute(
            select(R.bounce_kind, func.count())
            .where(R.campaign_id == c.id, R.status == "bounced")
            .group_by(R.bounce_kind)
            .order_by(func.count().desc())
        )
    }
    return CampaignReport(
        campaign=row,
        delivery_rate=s.delivery_rate,
        open_rate=s.rate(s.opened),
        click_rate=s.rate(s.clicked),
        click_to_open=round(100 * s.clicked / s.opened, 1) if s.opened else 0.0,
        unsubscribe_rate=s.rate(s.unsubscribed),
        opens=s.opens,
        clicks=s.clicks,
        hours=[CampaignHourPoint(at=a, opens=o, clicks=k) for a, o, k in svc.timeline(db, c.id)],
        links=[CampaignLinkStat(url=u, clicks=n, people=p) for u, n, p in svc.top_links(db, c)],
        accounts=[
            CampaignAccountStat(
                tenant_id=a[0],
                tenant_name=names.get(a[0], ""),
                sent=int(a[1] or 0),
                opened=int(a[2] or 0),
                clicked=int(a[3] or 0),
                failed=int(a[4] or 0),
                bounced=int(a[5] or 0),
            )
            for a in acc
        ],
        bounces=bounces,
        bounce_reading=campaign_bounces.is_reading(db, c.tenant_id),
        errors=[{"error": e, "count": int(n)} for e, n in errors],
        retryable=db.scalar(select(func.count()).where(svc.retryable(c.id))) or 0,
    )


@router.get("/{campaign_id}/recipients", response_model=RecipientPage)
def recipients(
    campaign_id: str,
    db: DbDep,
    ctx: ViewCtx,
    status_: Annotated[
        Literal[
            "queued", "sent", "failed", "bounced", "skipped", "opened", "clicked", "unsubscribed"
        ]
        | None,
        Query(alias="status"),
    ] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> RecipientPage:
    c = _campaign(db, ctx, campaign_id)
    R = CampaignRecipient
    stmt = select(R).where(R.campaign_id == c.id)
    if status_ in ("queued", "sent", "failed", "bounced", "skipped"):
        stmt = stmt.where(R.status == status_)
    elif status_ == "opened":
        stmt = stmt.where(R.opened_at.is_not(None))
    elif status_ == "clicked":
        stmt = stmt.where(R.clicked_at.is_not(None))
    elif status_ == "unsubscribed":
        stmt = stmt.where(R.unsubscribed_at.is_not(None))
    if q and q.strip():
        stmt = stmt.where(or_(R.email.like(f"%{q.strip()}%"), R.name.like(f"%{q.strip()}%")))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(R.id).offset((page - 1) * size).limit(size)))
    names = _names(db, {r.tenant_id for r in rows})
    return RecipientPage(
        total=total,
        items=[
            RecipientRow(
                id=r.id,
                email=r.email,
                name=r.name,
                tenant_name=names.get(r.tenant_id, ""),
                status=r.status,
                error=r.error,
                bounced_at=r.bounced_at,
                bounce_kind=r.bounce_kind,
                sent_at=r.sent_at,
                opened_at=r.opened_at,
                opens=r.opens,
                clicked_at=r.clicked_at,
                clicks=r.clicks,
                unsubscribed_at=r.unsubscribed_at,
            )
            for r in rows
        ],
    )


__all__ = ["TEMPLATE_CATEGORIES", "router"]
