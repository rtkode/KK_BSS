"""Customer Service (module "service"): chatbots, knowledge base, automated answers, the chat
inbox, alerts and the AI connection.

- `service.view`    see everything
- `service.manage`  set up chatbots, the knowledge base, automated answers and the AI key
- `service.agent`   answer customers in live chats, take over from the bot, handle alerts

Scope follows the account tree: an account sees its own bots, chats and alerts and those of
every account below it. Lists take `tenant_id` to look at one account.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import ColumnElement, case, func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import (
    CannedAnswer,
    ChatBot,
    ChatConversation,
    ChatMessage,
    KnowledgeArticle,
    ServiceAiSettings,
    ServiceAlert,
    ServiceWaAgent,
    Tenant,
)
from app.models.base import utcnow
from app.services import audit, partners
from app.services import service_bot as sb
from app.services import service_monitor as mon
from app.services import service_whatsapp as wa_svc
from app.services.media import MediaError, save_image
from app.services.tenants import module_enabled

LANGS: tuple[Literal["en", "es"], ...] = ("en", "es")

router = APIRouter(prefix="/service", tags=["service"])

ViewCtx = Annotated[SessionContext, Depends(require("service.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("service.manage"))]
AgentCtx = Annotated[SessionContext, Depends(require("service.agent"))]
# Writes that people answering chats or setting up the chatbots may both make.
WorkCtx = Annotated[SessionContext, Depends(require_any("service.agent", "service.manage"))]
TenantQ = Annotated[uuid.UUID | None, Query()]
CHAT_API = "/store-api/v1/chat"


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _scope(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> list[uuid.UUID]:
    if tenant_id is not None:
        return [tenant_in_scope(db, ctx, tenant_id).id]
    return partners.descendants(db, ctx.user.tenant_id, include_self=True) or [uuid.uuid4()]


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
        after=after,
    )


def _bot(db: Session, ctx: SessionContext, bot_id: str) -> ChatBot:
    b = db.get(ChatBot, bot_id)
    if b is None or b.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return b


def _own_tenant(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if not module_enabled(db, t.id, sb.MODULE):
        raise _bad("Customer Service is switched off for this account.")
    return t


def _base(request: Request) -> str:
    return str(request.base_url).rstrip("/")


# ================================================================ accounts and overview


class ServiceAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    own: bool
    enabled: bool
    ai: bool
    bots: int


@router.get("/accounts", response_model=list[ServiceAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[ServiceAccount]:
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    counts = dict(
        db.execute(
            select(ChatBot.tenant_id, func.count())
            .where(ChatBot.tenant_id.in_(ids or [uuid.uuid4()]))
            .group_by(ChatBot.tenant_id)
        )
        .tuples()
        .all()
    )
    out = [
        ServiceAccount(
            id=t.id,
            name=t.name,
            type=t.type.value,
            own=t.id == ctx.user.tenant_id,
            enabled=module_enabled(db, t.id, sb.MODULE),
            ai=sb.ai_allowed(db, t.id),
            bots=counts.get(t.id, 0),
        )
        for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
    ]
    out.sort(key=lambda a: (not a.own, -a.bots, a.name.lower()))
    return out


class ServiceDayPoint(BaseModel):
    day: str
    chats: int
    by_bot: int
    handed_over: int


class IntentCount(BaseModel):
    intent: str
    count: int


class QuestionRow(BaseModel):
    conversation_id: str
    question: str
    at: datetime
    bot_name: str


class ServiceTotals(BaseModel):
    bots: int
    live_bots: int
    chats: int
    chats_today: int
    open_now: int
    waiting: int
    resolved_by_bot: int
    bot_rate: float
    handed_over: int
    rated: int
    avg_rating: float | None
    csat: float | None
    messages: int
    unanswered: int
    answer_rate: float
    open_alerts: int
    critical_alerts: int
    articles: int
    answers: int
    ai_answers: int


class ServiceOverview(BaseModel):
    totals: ServiceTotals
    days: list[ServiceDayPoint]
    sources: list[IntentCount]
    unanswered: list[QuestionRow]
    alerts: list[ServiceAlertOut]


@router.get("/overview", response_model=ServiceOverview)
def overview(
    db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None, days: int = Query(30, ge=7, le=90)
) -> ServiceOverview:
    ids = _scope(db, ctx, tenant_id)
    C, M = ChatConversation, ChatMessage
    since = utcnow() - timedelta(days=days)
    today = utcnow().replace(hour=0, minute=0, second=0, microsecond=0)
    base = [C.tenant_id.in_(ids), C.is_test.is_(False)]
    row = db.execute(
        select(
            func.count(),
            func.sum(case((C.created_at >= today, 1), else_=0)),
            func.sum(case((C.status.in_(("bot", "waiting", "agent")), 1), else_=0)),
            func.sum(case((C.status == "waiting", 1), else_=0)),
            func.sum(case((C.resolved_by_bot.is_(True), 1), else_=0)),
            func.sum(case((C.handoff_at.is_not(None), 1), else_=0)),
            func.sum(case((C.rating.is_not(None), 1), else_=0)),
            func.avg(C.rating),
            func.sum(case((C.rating >= 4, 1), else_=0)),
            func.sum(C.unanswered),
        ).where(*base, C.created_at >= since)
    ).one()
    chats, chats_today, open_now, waiting, by_bot, handed, rated, avg, happy, unans = (
        int(x or 0) if i != 7 else x for i, x in enumerate(row)
    )
    src = func.json_unquote(func.json_extract(M.meta, "$.source"))
    msg_rows = db.execute(
        select(src, func.count())
        .join(C, C.id == M.conversation_id)
        .where(*base, M.role == "bot", M.created_at >= since)
        .group_by(src)
    ).all()
    sources = [IntentCount(intent=s or "other", count=n) for s, n in msg_rows]
    sources.sort(key=lambda x: -x.count)
    bot_msgs = sum(x.count for x in sources)
    # Per day.
    day = func.date(C.created_at)
    per_day = {
        str(d): (int(a or 0), int(b or 0), int(h or 0))
        for d, a, b, h in db.execute(
            select(
                day,
                func.count(),
                func.sum(case((C.resolved_by_bot.is_(True), 1), else_=0)),
                func.sum(case((C.handoff_at.is_not(None), 1), else_=0)),
            )
            .where(*base, C.created_at >= since)
            .group_by(day)
        ).all()
    }
    pts = []
    for i in range(days - 1, -1, -1):
        d = (utcnow() - timedelta(days=i)).date().isoformat()
        a, b, h = per_day.get(d, (0, 0, 0))
        pts.append(ServiceDayPoint(day=d, chats=a, by_bot=b, handed_over=h))
    # Latest unanswered questions.
    bots = {b.id: b.name for b in db.scalars(select(ChatBot).where(ChatBot.tenant_id.in_(ids)))}
    qs = []
    misses = db.execute(
        select(M.conversation_id, M.seq, M.created_at)
        .join(C, C.id == M.conversation_id)
        .where(
            *base,
            M.role == "bot",
            M.created_at >= since,
            func.json_unquote(func.json_extract(M.meta, "$.answered")) == "false",
        )
        .order_by(M.created_at.desc())
        .limit(8)
    ).all()
    for conv_id, seq, at in misses:
        q = db.scalar(
            select(M)
            .where(M.conversation_id == conv_id, M.seq < seq, M.role == "visitor")
            .order_by(M.seq.desc())
        )
        conv = db.get(C, conv_id)
        if q is not None and conv is not None:
            qs.append(
                QuestionRow(
                    conversation_id=conv_id,
                    question=q.body[:300],
                    at=at,
                    bot_name=bots.get(conv.bot_id, ""),
                )
            )
    A = ServiceAlert
    open_alerts = list(
        db.scalars(
            select(A)
            .where(A.tenant_id.in_(ids), A.status != "resolved")
            .order_by(A.last_seen_at.desc())
            .limit(200)
        )
    )
    names = _names(db, {a.tenant_id for a in open_alerts})
    totals = ServiceTotals(
        bots=len(bots),
        live_bots=db.scalar(
            select(func.count())
            .select_from(ChatBot)
            .where(ChatBot.tenant_id.in_(ids), ChatBot.status == "live")
        )
        or 0,
        chats=chats,
        chats_today=chats_today,
        open_now=open_now,
        waiting=waiting,
        resolved_by_bot=by_bot,
        bot_rate=round(by_bot / chats, 4) if chats else 0.0,
        handed_over=handed,
        rated=rated,
        avg_rating=round(float(avg), 2) if avg else None,
        csat=round(happy / rated, 4) if rated else None,
        messages=bot_msgs,
        unanswered=unans,
        answer_rate=round(1 - unans / bot_msgs, 4) if bot_msgs else 1.0,
        open_alerts=len(open_alerts),
        critical_alerts=sum(1 for a in open_alerts if a.severity == "critical"),
        articles=db.scalar(
            select(func.count())
            .select_from(KnowledgeArticle)
            .where(KnowledgeArticle.tenant_id.in_(ids))
        )
        or 0,
        answers=db.scalar(
            select(func.count()).select_from(CannedAnswer).where(CannedAnswer.tenant_id.in_(ids))
        )
        or 0,
        ai_answers=sum(x.count for x in sources if x.intent == "ai"),
    )
    return ServiceOverview(
        totals=totals,
        days=pts,
        sources=sources,
        unanswered=qs,
        alerts=[_alert_out(a, names, bots) for a in open_alerts[:6]],
    )


# ================================================================ chatbots


class BotRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    name: str
    status: str
    public_key: str
    languages: list[str]
    ai: bool
    primary_color: str
    launcher_icon: str
    chats: int
    open_chats: int
    open_alerts: int
    avg_rating: float | None
    updated_at: datetime


class BotOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    name: str
    status: str
    public_key: str
    default_language: str
    languages: list[str]
    allowed_domains: list[str]
    texts: dict[str, dict[str, Any]]
    appearance: dict[str, Any]
    behaviour: dict[str, Any]
    monitor: dict[str, Any]
    has_identity_secret: bool
    avatar_url: str | None
    logo_url: str | None
    brand_name: str
    embed_script: str
    script_url: str
    preview_token: str
    ai_available: bool
    ai_source: str
    ai_allowed: bool
    live_chat_allowed: bool
    store_url: str | None
    models: list[str]
    updated_at: datetime
    updated_by: str | None


def _embed(request: Request, bot: ChatBot) -> tuple[str, str]:
    url = f"{_base(request)}{CHAT_API}/widget.js"
    script = f'<script src="{url}" data-bot="{bot.public_key}" async></script>'
    return script, url


def _bot_out(db: Session, request: Request, settings: Any, b: ChatBot) -> BotOut:
    from app.models import Branding

    t = db.get(Tenant, b.tenant_id)
    br = db.get(Branding, b.tenant_id)
    app = sb.merged_appearance(b.appearance)
    script, url = _embed(request, b)
    access = sb.ai_key_for(db, settings, b.tenant_id)
    logo = (br.logo_file if br else None) or (t.logo_file if t else None)
    return BotOut(
        id=b.id,
        tenant_id=b.tenant_id,
        tenant_name=t.name if t else "",
        name=b.name,
        status=b.status,
        public_key=b.public_key,
        default_language=b.default_language,
        languages=sb.bot_languages(b),
        allowed_domains=list(b.allowed_domains or []),
        texts=sb.merged_texts(b.texts, sb.bot_languages(b)),
        appearance=app,
        behaviour=sb.merged_behaviour(b.behaviour),
        monitor=mon.merged_rules(b.monitor),
        has_identity_secret=bool(b.identity_secret_enc),
        avatar_url=f"{CHAT_API}/{b.public_key}/avatar?v={app['avatar_file'][:8]}"
        if app["avatar_file"]
        else None,
        logo_url=f"{CHAT_API}/{b.public_key}/logo?v={logo[:8]}" if logo else None,
        brand_name=(br.platform_name if br else None) or (t.name if t else ""),
        embed_script=script,
        script_url=url,
        preview_token=sb.preview_token(settings, b.id),
        ai_available=bool(access.key),
        ai_source=access.source,
        ai_allowed=sb.ai_allowed(db, b.tenant_id),
        live_chat_allowed=module_enabled(db, b.tenant_id, sb.MODULE, "service.live"),
        store_url=sb.store_link(db, settings, b, _base(request)),
        models=list(sb.MODELS),
        updated_at=b.updated_at,
        updated_by=b.updated_by,
    )


@router.get("/bots", response_model=list[BotRow])
def list_bots(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> list[BotRow]:
    ids = _scope(db, ctx, tenant_id)
    bots = list(
        db.scalars(select(ChatBot).where(ChatBot.tenant_id.in_(ids)).order_by(ChatBot.name))
    )
    names = _names(db, {b.tenant_id for b in bots})
    C = ChatConversation
    stats = {
        r[0]: r[1:]
        for r in db.execute(
            select(
                C.bot_id,
                func.count(),
                func.sum(case((C.status.in_(("bot", "waiting", "agent")), 1), else_=0)),
                func.avg(C.rating),
            )
            .where(C.bot_id.in_([b.id for b in bots] or [""]), C.is_test.is_(False))
            .group_by(C.bot_id)
        ).all()
    }
    alerts = dict(
        db.execute(
            select(ServiceAlert.bot_id, func.count())
            .where(
                ServiceAlert.bot_id.in_([b.id for b in bots] or [""]),
                ServiceAlert.status != "resolved",
            )
            .group_by(ServiceAlert.bot_id)
        )
        .tuples()
        .all()
    )
    out = []
    for b in bots:
        n, o, avg = stats.get(b.id, (0, 0, None))
        app = sb.merged_appearance(b.appearance)
        out.append(
            BotRow(
                id=b.id,
                tenant_id=b.tenant_id,
                tenant_name=names.get(b.tenant_id, ""),
                name=b.name,
                status=b.status,
                public_key=b.public_key,
                languages=sb.bot_languages(b),
                ai=sb.merged_behaviour(b.behaviour)["ai_enabled"],
                primary_color=app["primary_color"],
                launcher_icon=app["launcher_icon"],
                chats=int(n or 0),
                open_chats=int(o or 0),
                open_alerts=alerts.get(b.id, 0),
                avg_rating=round(float(avg), 2) if avg else None,
                updated_at=b.updated_at,
            )
        )
    return out


class BotCreate(BaseModel):
    tenant_id: uuid.UUID | None = None
    name: str = Field(min_length=1, max_length=120)
    default_language: Literal["en", "es"] = "en"
    languages: list[Literal["en", "es"]] = Field(default_factory=lambda: list(LANGS))
    primary_color: str | None = None
    # Add a few starter help articles if the account has none yet.
    starter_articles: bool = True


@router.post("/bots", response_model=BotOut, status_code=201)
def create_bot(
    body: BotCreate,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> BotOut:
    from app.models import Branding

    t = _own_tenant(db, ctx, body.tenant_id)
    br = db.get(Branding, t.id)
    color = body.primary_color or (br.primary_color if br else None) or "#4F46E5"
    b = ChatBot(
        tenant_id=t.id,
        name=body.name.strip(),
        status="draft",
        public_key=sb.new_public_key(),
        default_language=body.default_language,
        languages=sorted(set(body.languages) | {body.default_language}),
        allowed_domains=[],
        texts={},
        appearance={"primary_color": color},
        behaviour={},
        monitor={},
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
    )
    b.appearance = sb.merged_appearance(b.appearance)
    db.add(b)
    db.flush()
    if body.starter_articles:
        # The standard eSIM help articles (accounts made before they existed may lack them).
        from app.services import knowledge_library

        knowledge_library.seed(db, t.id)
    _record(db, meta, ctx, "service.bot.create", "service_bot", b.id, {"name": b.name})
    db.flush()
    return _bot_out(db, request, settings, b)


@router.get("/bots/{bot_id}", response_model=BotOut)
def get_bot(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> BotOut:
    return _bot_out(db, request, settings, _bot(db, ctx, bot_id))


class BotUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    status: Literal["draft", "live", "paused"] | None = None
    default_language: Literal["en", "es"] | None = None
    languages: list[Literal["en", "es"]] | None = None
    allowed_domains: list[str] | None = Field(None, max_length=50)
    texts: dict[str, dict[str, Any]] | None = None
    appearance: dict[str, Any] | None = None
    behaviour: dict[str, Any] | None = None
    monitor: dict[str, Any] | None = None


def _clean_domain(d: str) -> str:
    d = d.strip().lower()
    for p in ("https://", "http://"):
        d = d.removeprefix(p)
    return d.split("/")[0].split(":")[0]


@router.put("/bots/{bot_id}", response_model=BotOut)
def update_bot(
    bot_id: str,
    body: BotUpdate,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> BotOut:
    b = _bot(db, ctx, bot_id)
    if body.name is not None:
        b.name = body.name.strip()
    if body.status is not None:
        b.status = body.status
    if body.default_language is not None:
        b.default_language = body.default_language
    if body.languages is not None:
        b.languages = sorted(set(body.languages) | {b.default_language})
    if body.allowed_domains is not None:
        doms = [_clean_domain(d) for d in body.allowed_domains if _clean_domain(d)]
        b.allowed_domains = sorted(set(doms))
    if body.texts is not None:
        b.texts = sb.merged_texts(body.texts, sb.bot_languages(b))
    if body.appearance is not None:
        keep = sb.merged_appearance(b.appearance)["avatar_file"]
        b.appearance = {**sb.merged_appearance(body.appearance), "avatar_file": keep}
    if body.behaviour is not None:
        b.behaviour = sb.merged_behaviour(body.behaviour)
    if body.monitor is not None:
        b.monitor = mon.merged_rules(body.monitor)
    b.updated_by = ctx.user.email
    _record(
        db,
        meta,
        ctx,
        "service.bot.update",
        "service_bot",
        b.id,
        body.model_dump(exclude_none=True, exclude={"texts", "appearance"}),
    )
    db.flush()
    return _bot_out(db, request, settings, b)


@router.delete("/bots/{bot_id}", status_code=204)
def delete_bot(bot_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    b = _bot(db, ctx, bot_id)
    _record(db, meta, ctx, "service.bot.delete", "service_bot", b.id, {"name": b.name})
    db.delete(b)


@router.post("/bots/{bot_id}/duplicate", response_model=BotOut, status_code=201)
def duplicate_bot(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> BotOut:
    b = _bot(db, ctx, bot_id)
    c = ChatBot(
        tenant_id=b.tenant_id,
        name=f"{b.name} (copy)"[:120],
        status="draft",
        public_key=sb.new_public_key(),
        default_language=b.default_language,
        languages=list(b.languages or []),
        allowed_domains=list(b.allowed_domains or []),
        texts=dict(b.texts or {}),
        appearance=dict(b.appearance or {}),
        behaviour=dict(b.behaviour or {}),
        monitor=dict(b.monitor or {}),
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
    )
    db.add(c)
    db.flush()
    _record(db, meta, ctx, "service.bot.create", "service_bot", c.id, {"from": b.id})
    return _bot_out(db, request, settings, c)


@router.post("/bots/{bot_id}/rotate-key", response_model=BotOut)
def rotate_key(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> BotOut:
    b = _bot(db, ctx, bot_id)
    b.public_key = sb.new_public_key()
    _record(db, meta, ctx, "service.bot.rotate_key", "service_bot", b.id)
    db.flush()
    return _bot_out(db, request, settings, b)


class SecretOut(BaseModel):
    secret: str


@router.post("/bots/{bot_id}/identity-secret", response_model=SecretOut)
def new_identity_secret(
    bot_id: str, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> SecretOut:
    b = _bot(db, ctx, bot_id)
    secret = sb.set_identity_secret(settings, b)
    _record(db, meta, ctx, "service.bot.identity_secret", "service_bot", b.id)
    return SecretOut(secret=secret)


@router.post("/bots/{bot_id}/avatar", response_model=BotOut)
def upload_avatar(
    bot_id: str,
    file: UploadFile,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> BotOut:
    b = _bot(db, ctx, bot_id)
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        name = save_image(settings, data, allow_ico=False)
    except MediaError as exc:
        raise _bad(str(exc)) from None
    b.appearance = {**sb.merged_appearance(b.appearance), "avatar_file": name}
    db.flush()
    return _bot_out(db, request, settings, b)


@router.delete("/bots/{bot_id}/avatar", response_model=BotOut)
def delete_avatar(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, ctx: ManageCtx
) -> BotOut:
    b = _bot(db, ctx, bot_id)
    b.appearance = {**sb.merged_appearance(b.appearance), "avatar_file": None}
    db.flush()
    return _bot_out(db, request, settings, b)


# ================================================================ knowledge base


class ArticleOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    bot_id: str | None
    title: str
    body: str
    category: str | None
    tags: list[str]
    url: str | None
    language: str | None
    published: bool
    source: str
    uses: int
    helpful: int
    not_helpful: int
    updated_at: datetime
    updated_by: str | None


class ArticleIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    bot_id: str | None = None
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20000)
    category: str | None = Field(None, max_length=60)
    tags: list[str] = Field(default_factory=list, max_length=20)
    url: str | None = Field(None, max_length=500)
    language: Literal["en", "es"] | None = None
    published: bool = True


def _article_out(a: KnowledgeArticle, names: dict[uuid.UUID, str]) -> ArticleOut:
    return ArticleOut(
        id=a.id,
        tenant_id=a.tenant_id,
        tenant_name=names.get(a.tenant_id, ""),
        bot_id=a.bot_id,
        title=a.title,
        body=a.body,
        category=a.category,
        tags=list(a.tags or []),
        url=a.url,
        language=a.language,
        published=a.published,
        source=a.source,
        uses=a.uses,
        helpful=a.helpful,
        not_helpful=a.not_helpful,
        updated_at=a.updated_at,
        updated_by=a.updated_by,
    )


def _article(db: Session, ctx: SessionContext, article_id: str) -> KnowledgeArticle:
    a = db.get(KnowledgeArticle, article_id)
    if a is None or a.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return a


def _check_bot_link(
    db: Session, ctx: SessionContext, tenant_id: uuid.UUID, bot_id: str | None
) -> None:
    if bot_id is None:
        return
    b = _bot(db, ctx, bot_id)
    if b.tenant_id != tenant_id:
        raise _bad("That chatbot belongs to another account.")


@router.get("/knowledge", response_model=list[ArticleOut])
def list_articles(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    bot_id: str | None = None,
    q: str | None = Query(None, max_length=100),
) -> list[ArticleOut]:
    ids = _scope(db, ctx, tenant_id)
    stmt = select(KnowledgeArticle).where(KnowledgeArticle.tenant_id.in_(ids))
    if bot_id:
        stmt = stmt.where(or_(KnowledgeArticle.bot_id.is_(None), KnowledgeArticle.bot_id == bot_id))
    rows = list(db.scalars(stmt.order_by(KnowledgeArticle.category, KnowledgeArticle.title)))
    if q:
        hits = sb.search_knowledge(rows, q, limit=50)
        rows = [h.article for h in hits] or [
            a for a in rows if q.lower() in (a.title + " " + a.body).lower()
        ]
    names = _names(db, {a.tenant_id for a in rows})
    return [_article_out(a, names) for a in rows]


@router.post("/knowledge", response_model=ArticleOut, status_code=201)
def create_article(body: ArticleIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> ArticleOut:
    t = _own_tenant(db, ctx, body.tenant_id)
    _check_bot_link(db, ctx, t.id, body.bot_id)
    a = KnowledgeArticle(
        tenant_id=t.id,
        bot_id=body.bot_id,
        title=body.title.strip(),
        body=body.body.strip(),
        category=(body.category or "").strip() or None,
        tags=[x.strip()[:40] for x in body.tags if x.strip()],
        url=body.url or None,
        language=body.language,
        published=body.published,
        updated_by=ctx.user.email,
    )
    db.add(a)
    db.flush()
    _record(db, meta, ctx, "service.article.create", "service_article", a.id, {"title": a.title})
    return _article_out(a, _names(db, {t.id}))


@router.put("/knowledge/{article_id}", response_model=ArticleOut)
def update_article(
    article_id: str, body: ArticleIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ArticleOut:
    a = _article(db, ctx, article_id)
    _check_bot_link(db, ctx, a.tenant_id, body.bot_id)
    a.bot_id, a.title, a.body = body.bot_id, body.title.strip(), body.body.strip()
    a.category = (body.category or "").strip() or None
    a.tags = [x.strip()[:40] for x in body.tags if x.strip()]
    a.url, a.language, a.published = body.url or None, body.language, body.published
    a.updated_by = ctx.user.email
    if a.source in ("catalogue", "library"):
        a.source = "manual"  # edited by hand: no longer refreshed from the catalogue or library
    _record(db, meta, ctx, "service.article.update", "service_article", a.id, {"title": a.title})
    db.flush()
    return _article_out(a, _names(db, {a.tenant_id}))


@router.delete("/knowledge/{article_id}", status_code=204)
def delete_article(article_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    a = _article(db, ctx, article_id)
    _record(db, meta, ctx, "service.article.delete", "service_article", a.id, {"title": a.title})
    db.delete(a)


class CountOut(BaseModel):
    count: int


class TenantIn(BaseModel):
    tenant_id: uuid.UUID | None = None


@router.post("/knowledge/from-catalogue", response_model=CountOut)
def articles_from_catalogue(body: TenantIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CountOut:
    """One article per destination on sale, written from the live catalogue (refreshed each
    time; articles edited by hand are left alone)."""
    t = _own_tenant(db, ctx, body.tenant_id)
    n = sb.catalogue_articles(db, t.id, ctx.user.email)
    _record(db, meta, ctx, "service.article.catalogue", "tenant", str(t.id), {"count": n})
    return CountOut(count=n)


@router.post("/knowledge/from-library", response_model=CountOut)
def articles_from_library(body: TenantIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> CountOut:
    """Put back the standard eSIM help articles the account deleted, and refresh the ones
    nobody edited with the current text (articles edited by hand are left alone)."""
    from app.services import knowledge_library

    t = _own_tenant(db, ctx, body.tenant_id)
    n = knowledge_library.restore(db, t.id, ctx.user.email)
    _record(db, meta, ctx, "service.article.library", "tenant", str(t.id), {"count": n})
    return CountOut(count=n)


class TryIn(BaseModel):
    bot_id: str
    question: str = Field(min_length=1, max_length=500)


class TryHit(BaseModel):
    id: str
    title: str
    score: float
    snippet: str


@router.post("/knowledge/try", response_model=list[TryHit])
def try_question(body: TryIn, db: DbDep, ctx: ViewCtx) -> list[TryHit]:
    """Which articles a question finds (what the bot would answer from, without AI)."""
    b = _bot(db, ctx, body.bot_id)
    hits = sb.search_knowledge(sb.articles_for(db, b), body.question, limit=5)
    return [
        TryHit(id=h.article.id, title=h.article.title, score=round(h.score, 2), snippet=h.snippet)
        for h in hits
    ]


# ================================================================ automated answers


class AnswerOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    bot_id: str | None
    name: str
    triggers: list[str]
    match: str
    answer: str
    language: str | None
    quick_replies: list[str]
    action: str
    link_url: str | None
    link_label: str | None
    priority: int
    is_active: bool
    hits: int
    updated_at: datetime


class AnswerIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    bot_id: str | None = None
    name: str = Field(min_length=1, max_length=120)
    triggers: list[str] = Field(min_length=1, max_length=30)
    match: Literal["contains", "keywords", "exact"] = "contains"
    answer: str = Field(min_length=1, max_length=4000)
    language: Literal["en", "es"] | None = None
    quick_replies: list[str] = Field(default_factory=list, max_length=6)
    action: Literal["none", "handoff", "link"] = "none"
    link_url: str | None = Field(None, max_length=500)
    link_label: str | None = Field(None, max_length=80)
    priority: int = Field(0, ge=0, le=100)
    is_active: bool = True


def _answer_out(a: CannedAnswer, names: dict[uuid.UUID, str]) -> AnswerOut:
    return AnswerOut(
        id=a.id,
        tenant_id=a.tenant_id,
        tenant_name=names.get(a.tenant_id, ""),
        bot_id=a.bot_id,
        name=a.name,
        triggers=list(a.triggers or []),
        match=a.match,
        answer=a.answer,
        language=a.language,
        quick_replies=list(a.quick_replies or []),
        action=a.action,
        link_url=a.link_url,
        link_label=a.link_label,
        priority=a.priority,
        is_active=a.is_active,
        hits=a.hits,
        updated_at=a.updated_at,
    )


def _fill_answer(a: CannedAnswer, body: AnswerIn, actor: str) -> None:
    if body.action == "link" and not (body.link_url or "").startswith(("https://", "http://")):
        raise _bad("Link: enter a full address starting with https://")
    a.bot_id, a.name = body.bot_id, body.name.strip()
    a.triggers = [x.strip()[:120] for x in body.triggers if x.strip()]
    if not a.triggers:
        raise _bad("Add at least one phrase or word.")
    a.match, a.answer, a.language = body.match, body.answer.strip(), body.language
    a.quick_replies = [x.strip()[:60] for x in body.quick_replies if x.strip()]
    a.action, a.priority, a.is_active = body.action, body.priority, body.is_active
    a.link_url = body.link_url if body.action == "link" else None
    a.link_label = body.link_label if body.action == "link" else None
    a.updated_by = actor


def _canned(db: Session, ctx: SessionContext, answer_id: str) -> CannedAnswer:
    a = db.get(CannedAnswer, answer_id)
    if a is None or a.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return a


@router.get("/answers", response_model=list[AnswerOut])
def list_answers(
    db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None, bot_id: str | None = None
) -> list[AnswerOut]:
    ids = _scope(db, ctx, tenant_id)
    stmt = select(CannedAnswer).where(CannedAnswer.tenant_id.in_(ids))
    if bot_id:
        stmt = stmt.where(or_(CannedAnswer.bot_id.is_(None), CannedAnswer.bot_id == bot_id))
    rows = list(db.scalars(stmt.order_by(CannedAnswer.priority.desc(), CannedAnswer.name)))
    names = _names(db, {a.tenant_id for a in rows})
    return [_answer_out(a, names) for a in rows]


@router.post("/answers", response_model=AnswerOut, status_code=201)
def create_answer(body: AnswerIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> AnswerOut:
    t = _own_tenant(db, ctx, body.tenant_id)
    _check_bot_link(db, ctx, t.id, body.bot_id)
    a = CannedAnswer(tenant_id=t.id)
    _fill_answer(a, body, ctx.user.email)
    db.add(a)
    db.flush()
    _record(db, meta, ctx, "service.answer.create", "service_answer", a.id, {"name": a.name})
    return _answer_out(a, _names(db, {t.id}))


@router.put("/answers/{answer_id}", response_model=AnswerOut)
def update_answer(
    answer_id: str, body: AnswerIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> AnswerOut:
    a = _canned(db, ctx, answer_id)
    _check_bot_link(db, ctx, a.tenant_id, body.bot_id)
    _fill_answer(a, body, ctx.user.email)
    _record(db, meta, ctx, "service.answer.update", "service_answer", a.id, {"name": a.name})
    db.flush()
    return _answer_out(a, _names(db, {a.tenant_id}))


@router.delete("/answers/{answer_id}", status_code=204)
def delete_answer(answer_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    a = _canned(db, ctx, answer_id)
    _record(db, meta, ctx, "service.answer.delete", "service_answer", a.id, {"name": a.name})
    db.delete(a)


# ================================================================ conversations (inbox)


class ConversationRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    bot_id: str
    bot_name: str
    status: str
    name: str | None
    email: str | None
    verified: bool
    language: str
    country_iso2: str | None
    page_url: str | None
    last_message: str | None
    last_role: str | None
    last_message_at: datetime
    created_at: datetime
    messages_count: int
    unanswered: int
    sentiment: float
    rating: int | None
    visitor_unread: int
    assigned_to: str | None
    # Handed to a WhatsApp agent: the chat's reference in their messages.
    wa_ref: str | None = None
    tags: list[str]
    is_test: bool
    open_alerts: int


class ConversationPage(BaseModel):
    items: list[ConversationRow]
    total: int
    counts: dict[str, int]


class MessageOut(BaseModel):
    id: str
    seq: int
    role: str
    body: str
    author: str | None
    at: datetime
    meta: dict[str, Any]
    sentiment: float | None
    feedback: int | None


class CustomerBrief(BaseModel):
    id: str
    name: str
    email: str
    services: list[dict[str, Any]]
    orders: list[dict[str, Any]]


class ConversationOut(ConversationRow):
    messages: list[MessageOut]
    summary: str | None
    rating_comment: str | None
    handoff_at: datetime | None
    agent_joined_at: datetime | None
    customer: CustomerBrief | None
    alerts: list[ServiceAlertOut]
    user_agent: str | None


def _row(
    db: Session,
    c: ChatConversation,
    names: dict[uuid.UUID, str],
    bots: dict[str, str],
    alerts: dict[str, int],
) -> dict[str, Any]:
    last = db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == c.id)
        .order_by(ChatMessage.seq.desc())
        .limit(1)
    )
    return dict(
        id=c.id,
        tenant_id=c.tenant_id,
        tenant_name=names.get(c.tenant_id, ""),
        bot_id=c.bot_id,
        bot_name=bots.get(c.bot_id, ""),
        status=c.status,
        name=c.name,
        email=c.email,
        verified=bool(c.verified_by),
        language=c.language,
        country_iso2=c.country_iso2,
        page_url=c.page_url,
        last_message=last.body[:200] if last else None,
        last_role=last.role if last else None,
        last_message_at=c.last_message_at,
        created_at=c.created_at,
        messages_count=c.messages_count,
        unanswered=c.unanswered,
        sentiment=c.sentiment,
        rating=c.rating,
        visitor_unread=c.visitor_unread,
        assigned_to=c.assigned_to,
        wa_ref=c.wa_ref if c.wa_agent_id else None,
        tags=list(c.tags or []),
        is_test=c.is_test,
        open_alerts=alerts.get(c.id, 0),
    )


@router.get("/conversations", response_model=ConversationPage)
def list_conversations(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    bot_id: str | None = None,
    status_: Annotated[str | None, Query(alias="status")] = None,
    q: str | None = Query(None, max_length=100),
    tests: bool = False,
    page: int = Query(1, ge=1),
    size: int = Query(30, ge=1, le=100),
) -> ConversationPage:
    ids = _scope(db, ctx, tenant_id)
    C = ChatConversation
    conds: list[ColumnElement[bool]] = [C.tenant_id.in_(ids)]
    if not tests:
        conds.append(C.is_test.is_(False))
    if bot_id:
        conds.append(C.bot_id == bot_id)
    counts = {
        s: n
        for s, n in db.execute(
            select(C.status, func.count()).where(*conds).group_by(C.status)
        ).all()
    }
    if status_ == "open":
        conds.append(C.status.in_(("bot", "waiting", "agent")))
    elif status_ == "mine":
        conds.append(C.assigned_to == ctx.user.email)
    elif status_:
        conds.append(C.status == status_)
    if q:
        like = f"%{q.strip()}%"
        sub = select(ChatMessage.conversation_id).where(ChatMessage.body.like(like))
        conds.append(or_(C.name.like(like), C.email.like(like), C.id.in_(sub)))
    total = db.scalar(select(func.count()).select_from(C).where(*conds)) or 0
    order = [
        case((C.status == "waiting", 0), (C.status == "agent", 1), else_=2),
        C.last_message_at.desc(),
    ]
    rows = list(
        db.scalars(select(C).where(*conds).order_by(*order).offset((page - 1) * size).limit(size))
    )
    names = _names(db, {c.tenant_id for c in rows})
    bots = {
        b.id: b.name
        for b in db.scalars(select(ChatBot).where(ChatBot.id.in_({c.bot_id for c in rows} or {""})))
    }
    alerts = {
        cid: int(n)
        for cid, n in db.execute(
            select(ServiceAlert.conversation_id, func.count())
            .where(
                ServiceAlert.conversation_id.in_([c.id for c in rows] or [""]),
                ServiceAlert.status != "resolved",
            )
            .group_by(ServiceAlert.conversation_id)
        ).tuples()
        if cid
    }
    return ConversationPage(
        items=[ConversationRow(**_row(db, c, names, bots, alerts)) for c in rows],
        total=total,
        counts={k: int(v) for k, v in counts.items()},
    )


def _conv(db: Session, ctx: SessionContext, conv_id: str) -> ChatConversation:
    c = db.get(ChatConversation, conv_id)
    if c is None or c.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


def _conv_out(db: Session, c: ChatConversation, *, seen: bool = False) -> ConversationOut:
    from app.models import Customer

    names = _names(db, {c.tenant_id})
    bot = db.get(ChatBot, c.bot_id)
    bots = {c.bot_id: bot.name if bot else ""}
    al = list(
        db.scalars(
            select(ServiceAlert)
            .where(ServiceAlert.conversation_id == c.id)
            .order_by(ServiceAlert.last_seen_at.desc())
        )
    )
    row = _row(db, c, names, bots, {c.id: sum(1 for a in al if a.status != "resolved")})
    msgs = list(
        db.scalars(
            select(ChatMessage).where(ChatMessage.conversation_id == c.id).order_by(ChatMessage.seq)
        )
    )
    cust = None
    if c.customer_id:
        cu = db.get(Customer, c.customer_id)
        if cu is not None:
            cust = CustomerBrief(
                id=cu.id,
                name=cu.full_name,
                email=cu.email,
                services=sb.account_summary(db, cu, "en"),
                orders=sb.recent_orders(db, cu),
            )
    if seen:
        c.visitor_unread = 0
    return ConversationOut(
        **row,
        messages=[
            MessageOut(
                id=m.id,
                seq=m.seq,
                role=m.role,
                body=m.body,
                author=m.author,
                at=m.created_at,
                meta=m.meta or {},
                sentiment=m.sentiment,
                feedback=m.feedback,
            )
            for m in msgs
        ],
        summary=c.summary,
        rating_comment=c.rating_comment,
        handoff_at=c.handoff_at,
        agent_joined_at=c.agent_joined_at,
        customer=cust,
        alerts=[_alert_out(a, names, bots) for a in al],
        user_agent=c.user_agent,
    )


@router.get("/conversations/{conv_id}", response_model=ConversationOut)
def get_conversation(conv_id: str, db: DbDep, ctx: ViewCtx) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    return _conv_out(db, c, seen="service.agent" in ctx.permissions and not ctx.view)


class ReplyIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    # A note only the team sees.
    internal: bool = False


def _agent_name(ctx: SessionContext) -> str:
    return (getattr(ctx.user, "full_name", None) or ctx.user.email.split("@")[0])[:120]


def _live_on(db: Session, c: ChatConversation) -> None:
    if not module_enabled(db, c.tenant_id, sb.MODULE, "service.live"):
        raise _bad("Live chat is switched off for this account.")


@router.post("/conversations/{conv_id}/reply", response_model=ConversationOut)
def reply(conv_id: str, body: ReplyIn, db: DbDep, ctx: AgentCtx) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    if body.internal:
        sb.add_message(
            db, c, "system", body.text.strip(), {"internal": True}, author=_agent_name(ctx)
        )
        return _conv_out(db, c, seen=True)
    _live_on(db, c)
    if c.status != "agent":
        _join(db, c, ctx)
    sb.add_message(db, c, "agent", body.text.strip(), author=_agent_name(ctx))
    return _conv_out(db, c, seen=True)


def _join(db: Session, c: ChatConversation, ctx: SessionContext) -> None:
    c.status = "agent"
    c.assigned_to = ctx.user.email
    c.agent_joined_at = utcnow()
    c.handoff_at = c.handoff_at or utcnow()
    c.resolved_by_bot = False
    lang = c.language if c.language in sb.SAY else "en"
    sb.add_message(db, c, "system", sb.SAY[lang]["agent_joined"].format(name=_agent_name(ctx)))
    for a in db.scalars(
        select(ServiceAlert).where(
            ServiceAlert.conversation_id == c.id,
            ServiceAlert.status == "open",
            ServiceAlert.kind.in_(("human_requested", "waiting_too_long")),
        )
    ):
        a.status, a.handled_by, a.handled_at = "resolved", ctx.user.email, utcnow()


@router.post("/conversations/{conv_id}/take", response_model=ConversationOut)
def take_over(conv_id: str, db: DbDep, ctx: AgentCtx, settings: SettingsDep) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    _live_on(db, c)
    wa_svc.detach(db, settings, c, f"taken over by {_agent_name(ctx)} in the inbox.")
    _join(db, c, ctx)
    return _conv_out(db, c, seen=True)


@router.post("/conversations/{conv_id}/release", response_model=ConversationOut)
def release(conv_id: str, db: DbDep, ctx: AgentCtx, settings: SettingsDep) -> ConversationOut:
    """Hand the chat back to the bot."""
    c = _conv(db, ctx, conv_id)
    wa_svc.detach(db, settings, c, f"handed back to the assistant by {_agent_name(ctx)}.")
    c.status, c.assigned_to = "bot", None
    sb.add_message(db, c, "system", "The assistant is back.", author=_agent_name(ctx))
    return _conv_out(db, c, seen=True)


@router.post("/conversations/{conv_id}/close", response_model=ConversationOut)
def close(conv_id: str, db: DbDep, ctx: AgentCtx, settings: SettingsDep) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    wa_svc.detach(db, settings, c, f"closed by {_agent_name(ctx)} in the inbox.")
    c.status, c.closed_at = "closed", utcnow()
    lang = c.language if c.language in sb.SAY else "en"
    sb.add_message(db, c, "system", sb.SAY[lang]["closed"], {"actions": ["rate"]})
    return _conv_out(db, c, seen=True)


class TagsIn(BaseModel):
    tags: list[str] = Field(max_length=20)


@router.put("/conversations/{conv_id}/tags", response_model=ConversationOut)
def set_tags(conv_id: str, body: TagsIn, db: DbDep, ctx: AgentCtx) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    c.tags = sorted({t.strip()[:30] for t in body.tags if t.strip()})
    return _conv_out(db, c)


@router.post("/conversations/{conv_id}/summarize", response_model=ConversationOut)
def summarize(conv_id: str, db: DbDep, settings: SettingsDep, ctx: WorkCtx) -> ConversationOut:
    c = _conv(db, ctx, conv_id)
    try:
        out = mon.summarize(db, settings, c)
    except Exception as e:
        raise _bad(f"The AI summary failed: {str(e)[:200]}") from None
    if out is None:
        raise _bad("AI is not set up for this account (Chat settings).")
    return _conv_out(db, c)


class Waiting(BaseModel):
    waiting: int
    open: int
    unread: int
    alerts: int


@router.get("/pulse", response_model=Waiting)
def pulse(db: DbDep, ctx: ViewCtx) -> Waiting:
    """Small counters for the menu badge and the inbox (polled)."""
    ids = _scope(db, ctx, None)
    C = ChatConversation
    w, o, u = db.execute(
        select(
            func.sum(case((C.status == "waiting", 1), else_=0)),
            func.sum(case((C.status.in_(("bot", "waiting", "agent")), 1), else_=0)),
            func.sum(C.visitor_unread),
        ).where(C.tenant_id.in_(ids), C.is_test.is_(False))
    ).one()
    a = (
        db.scalar(
            select(func.count())
            .select_from(ServiceAlert)
            .where(ServiceAlert.tenant_id.in_(ids), ServiceAlert.status == "open")
        )
        or 0
    )
    return Waiting(waiting=int(w or 0), open=int(o or 0), unread=int(u or 0), alerts=a)


# ================================================================ alerts


class ServiceAlertOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    bot_id: str | None
    bot_name: str | None
    conversation_id: str | None
    kind: str
    severity: str
    title: str
    detail: str | None
    data: dict[str, Any]
    status: str
    count: int
    first_seen_at: datetime
    last_seen_at: datetime
    handled_by: str | None
    handled_at: datetime | None
    note: str | None


def _alert_out(
    a: ServiceAlert, names: dict[uuid.UUID, str], bots: dict[str, str]
) -> ServiceAlertOut:
    return ServiceAlertOut(
        id=a.id,
        tenant_id=a.tenant_id,
        tenant_name=names.get(a.tenant_id, ""),
        bot_id=a.bot_id,
        bot_name=bots.get(a.bot_id or "") if a.bot_id else None,
        conversation_id=a.conversation_id,
        kind=a.kind,
        severity=a.severity,
        title=a.title,
        detail=a.detail,
        data=a.data or {},
        status=a.status,
        count=a.count,
        first_seen_at=a.first_seen_at,
        last_seen_at=a.last_seen_at,
        handled_by=a.handled_by,
        handled_at=a.handled_at,
        note=a.note,
    )


ServiceOverview.model_rebuild()
ConversationOut.model_rebuild()


class AlertPage(BaseModel):
    items: list[ServiceAlertOut]
    counts: dict[str, int]


@router.get("/alerts", response_model=AlertPage)
def list_alerts(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    status_: Annotated[str | None, Query(alias="status")] = None,
    kind: str | None = None,
    severity: str | None = None,
) -> AlertPage:
    ids = _scope(db, ctx, tenant_id)
    A = ServiceAlert
    conds: list[ColumnElement[bool]] = [A.tenant_id.in_(ids)]
    counts = {
        s: n
        for s, n in db.execute(
            select(A.status, func.count()).where(*conds).group_by(A.status)
        ).all()
    }
    if status_ == "active":
        conds.append(A.status != "resolved")
    elif status_:
        conds.append(A.status == status_)
    if kind:
        conds.append(A.kind == kind)
    if severity:
        conds.append(A.severity == severity)
    sev = case((A.severity == "critical", 0), (A.severity == "warning", 1), else_=2)
    rows = list(
        db.scalars(
            select(A)
            .where(*conds)
            .order_by(case((A.status == "resolved", 1), else_=0), sev, A.last_seen_at.desc())
            .limit(300)
        )
    )
    names = _names(db, {a.tenant_id for a in rows})
    bots = {
        b.id: b.name
        for b in db.scalars(
            select(ChatBot).where(ChatBot.id.in_({a.bot_id for a in rows if a.bot_id} or {""}))
        )
    }
    return AlertPage(
        items=[_alert_out(a, names, bots) for a in rows],
        counts={k: int(v) for k, v in counts.items()},
    )


class AlertAction(BaseModel):
    note: str | None = Field(None, max_length=500)


def _alert(db: Session, ctx: SessionContext, alert_id: str) -> ServiceAlert:
    a = db.get(ServiceAlert, alert_id)
    if a is None or a.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return a


@router.post("/alerts/{alert_id}/{action}", response_model=ServiceAlertOut)
def act_on_alert(
    alert_id: str,
    action: Literal["acknowledge", "resolve", "reopen"],
    body: AlertAction,
    db: DbDep,
    meta: MetaDep,
    ctx: AgentCtx,
) -> ServiceAlertOut:
    a = _alert(db, ctx, alert_id)
    a.status = {"acknowledge": "acknowledged", "resolve": "resolved", "reopen": "open"}[action]
    a.handled_by, a.handled_at = ctx.user.email, utcnow()
    if body.note:
        a.note = body.note.strip()
    _record(db, meta, ctx, f"service.alert.{action}", "service_alert", a.id, {"title": a.title})
    db.flush()
    bots = {a.bot_id: b.name} if a.bot_id and (b := db.get(ChatBot, a.bot_id)) else {}
    return _alert_out(a, _names(db, {a.tenant_id}), bots)


@router.post("/alerts-resolve-all", response_model=CountOut)
def resolve_all(body: TenantIn, db: DbDep, ctx: AgentCtx) -> CountOut:
    ids = _scope(db, ctx, body.tenant_id)
    n = 0
    for a in db.scalars(
        select(ServiceAlert).where(
            ServiceAlert.tenant_id.in_(ids), ServiceAlert.status != "resolved"
        )
    ):
        a.status, a.handled_by, a.handled_at = "resolved", ctx.user.email, utcnow()
        n += 1
    return CountOut(count=n)


@router.post("/monitor/run", response_model=CountOut)
def run_monitor(db: DbDep, settings: SettingsDep, ctx: AgentCtx) -> CountOut:
    """Run the monitoring agent now (it also runs by itself every minute)."""
    return CountOut(count=mon.run(db, settings))


# ================================================================ AI connection


class AiOut(BaseModel):
    tenant_id: uuid.UUID
    has_key: bool
    key_hint: str | None
    model: str | None
    share_below: bool
    effective_source: str
    effective_model: str
    allowed: bool
    models: list[str]
    updated_at: datetime | None
    updated_by: str | None


class AiIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    api_key: str | None = Field(None, max_length=300)
    clear_key: bool = False
    model: str | None = None
    share_below: bool = True


def _ai_out(db: Session, settings: Any, tenant_id: uuid.UUID) -> AiOut:
    row = db.get(ServiceAiSettings, tenant_id)
    eff = sb.ai_key_for(db, settings, tenant_id)
    return AiOut(
        tenant_id=tenant_id,
        has_key=bool(row and row.api_key_enc),
        key_hint=row.key_hint if row else None,
        model=row.model if row else None,
        share_below=row.share_below if row else True,
        effective_source=eff.source,
        effective_model=eff.model,
        allowed=sb.ai_allowed(db, tenant_id),
        models=list(sb.MODELS),
        updated_at=row.updated_at if row else None,
        updated_by=row.updated_by if row else None,
    )


@router.get("/ai", response_model=AiOut)
def get_ai(db: DbDep, settings: SettingsDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> AiOut:
    return _ai_out(db, settings, tenant_in_scope(db, ctx, tenant_id).id)


@router.put("/ai", response_model=AiOut)
def save_ai(body: AiIn, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx) -> AiOut:
    t = tenant_in_scope(db, ctx, body.tenant_id)
    if body.model and body.model not in sb.MODELS:
        raise _bad("Unknown model.")
    row = db.get(ServiceAiSettings, t.id)
    if row is None:
        row = ServiceAiSettings(tenant_id=t.id)
        db.add(row)
    if body.clear_key:
        row.api_key_enc, row.key_hint = None, None
    elif body.api_key and body.api_key.strip():
        key = body.api_key.strip()
        if not key.startswith("sk-ant-"):
            raise _bad("That doesn't look like an Anthropic API key (it starts with sk-ant-).")
        row.api_key_enc = sb.ai_crypto(settings).encrypt(key)
        row.key_hint = key[-4:]
    row.model = body.model or None
    row.share_below = body.share_below
    row.updated_by = ctx.user.email
    _record(
        db,
        meta,
        ctx,
        "service.ai.update",
        "tenant",
        str(t.id),
        {"model": row.model, "share_below": row.share_below, "key": bool(row.api_key_enc)},
    )
    db.flush()
    return _ai_out(db, settings, t.id)


class AiTestOut(BaseModel):
    ok: bool
    model: str
    reply: str | None
    error: str | None


@router.post("/ai/test", response_model=AiTestOut)
def test_ai(body: TenantIn, db: DbDep, settings: SettingsDep, ctx: ManageCtx) -> AiTestOut:
    t = tenant_in_scope(db, ctx, body.tenant_id)
    access = sb.ai_key_for(db, settings, t.id)
    if not access.key:
        return AiTestOut(ok=False, model=access.model, reply=None, error="No API key is set.")
    try:
        client = sb.client_factory(access.key)
        resp = client.beta.messages.create(
            model=access.model,
            max_tokens=200,
            messages=[{"role": "user", "content": "Say hello to a customer in five words."}],
            output_config={"effort": "low"},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
        text = "".join(b.text for b in resp.content if b.type == "text").strip()
        return AiTestOut(ok=True, model=access.model, reply=text, error=None)
    except Exception as e:
        return AiTestOut(ok=False, model=access.model, reply=None, error=str(e)[:300])


# ================================================================ WhatsApp agents


class WaAgentOut(BaseModel):
    id: str
    name: str
    phone: str
    enabled: bool
    online: bool
    sort_order: int
    open_chats: int
    # WhatsApp lets the number write freely to this agent until then (24 h after they last
    # wrote); outside it new chats go out as the template.
    window_until: datetime | None
    last_inbound_at: datetime | None


class WhatsAppOut(BaseModel):
    bot_id: str
    enabled: bool
    provider: Literal["meta", "twilio"]
    phone_number_id: str | None
    business_account_id: str | None
    api_version: str
    twilio_account_sid: str | None
    display_number: str | None
    has_access_token: bool
    has_app_secret: bool
    has_twilio_token: bool
    configured: bool
    webhook_url: str
    verify_token: str
    template_name: str | None
    template_language: str
    routing: Literal["least_busy", "round_robin", "first"]
    max_chats_per_agent: int
    accept_minutes: int
    history_messages: int
    last_inbound_at: datetime | None
    last_error: str | None
    last_error_at: datetime | None
    live_allowed: bool
    agents: list[WaAgentOut]
    updated_at: datetime | None
    updated_by: str | None


class WhatsAppIn(BaseModel):
    enabled: bool = False
    provider: Literal["meta", "twilio"] = "meta"
    phone_number_id: str | None = Field(None, max_length=40)
    business_account_id: str | None = Field(None, max_length=40)
    api_version: str = Field("v24.0", pattern=r"^v\d{1,3}\.\d$")
    # Secrets: None keeps the stored one, "" clears it.
    access_token: str | None = Field(None, max_length=1000)
    app_secret: str | None = Field(None, max_length=200)
    twilio_account_sid: str | None = Field(None, max_length=64)
    twilio_auth_token: str | None = Field(None, max_length=200)
    display_number: str | None = Field(None, max_length=24)
    template_name: str | None = Field(None, max_length=120)
    template_language: str = Field("en", max_length=10)
    routing: Literal["least_busy", "round_robin", "first"] = "least_busy"
    max_chats_per_agent: int = Field(3, ge=1, le=20)
    accept_minutes: int = Field(3, ge=0, le=120)
    history_messages: int = Field(6, ge=1, le=30)


class WaAgentIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    phone: str = Field(min_length=6, max_length=24)
    enabled: bool = True
    online: bool = True
    sort_order: int = 0


def _wa_out(db: Session, request: Request, settings: Settings, b: ChatBot) -> WhatsAppOut:
    wa = wa_svc.get_or_new(db, b)
    rows = wa_svc.agents(db, b.id)
    load = wa_svc._load(db, [a.id for a in rows])
    return WhatsAppOut(
        bot_id=b.id,
        enabled=wa.enabled,
        provider=wa.provider,
        phone_number_id=wa.phone_number_id,
        business_account_id=wa.business_account_id,
        api_version=wa.api_version,
        twilio_account_sid=wa.twilio_account_sid,
        display_number=wa.display_number,
        has_access_token=bool(wa.access_token_enc),
        has_app_secret=bool(wa.app_secret_enc),
        has_twilio_token=bool(wa.twilio_auth_token_enc),
        configured=wa_svc.configured(settings, wa),
        webhook_url=wa_svc.webhook_url(settings, wa, _base(request)),
        verify_token=wa.verify_token,
        template_name=wa.template_name,
        template_language=wa.template_language,
        routing=wa.routing,
        max_chats_per_agent=wa.max_chats_per_agent,
        accept_minutes=wa.accept_minutes,
        history_messages=wa.history_messages,
        last_inbound_at=wa.last_inbound_at,
        last_error=wa.last_error,
        last_error_at=wa.last_error_at,
        live_allowed=module_enabled(db, b.tenant_id, sb.MODULE, "service.live"),
        agents=[
            WaAgentOut(
                id=a.id,
                name=a.name,
                phone=a.phone,
                enabled=a.enabled,
                online=a.online,
                sort_order=a.sort_order,
                open_chats=load.get(a.id, 0),
                window_until=a.last_inbound_at + wa_svc.WINDOW if a.last_inbound_at else None,
                last_inbound_at=a.last_inbound_at,
            )
            for a in rows
        ],
        updated_at=wa.updated_at,
        updated_by=wa.updated_by,
    )


@router.get("/bots/{bot_id}/whatsapp", response_model=WhatsAppOut)
def whatsapp_get(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, ctx: ViewCtx
) -> WhatsAppOut:
    return _wa_out(db, request, settings, _bot(db, ctx, bot_id))


@router.put("/bots/{bot_id}/whatsapp", response_model=WhatsAppOut)
def whatsapp_put(
    bot_id: str,
    body: WhatsAppIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> WhatsAppOut:
    b = _bot(db, ctx, bot_id)
    wa = wa_svc.get_or_new(db, b)
    enc = wa_svc.crypto(settings)
    for field_name, attr in (
        ("access_token", "access_token_enc"),
        ("app_secret", "app_secret_enc"),
        ("twilio_auth_token", "twilio_auth_token_enc"),
    ):
        v = getattr(body, field_name)
        if v is not None:
            setattr(wa, attr, enc.encrypt(v.strip()) if v.strip() else None)
    number = wa_svc.phone(body.display_number or "") or None
    wa.provider = body.provider
    wa.phone_number_id = (body.phone_number_id or "").strip() or None
    wa.business_account_id = (body.business_account_id or "").strip() or None
    wa.api_version = body.api_version
    wa.twilio_account_sid = (body.twilio_account_sid or "").strip() or None
    wa.display_number = number
    wa.template_name = (body.template_name or "").strip() or None
    wa.template_language = body.template_language.strip() or "en"
    wa.routing = body.routing
    wa.max_chats_per_agent = body.max_chats_per_agent
    wa.accept_minutes = body.accept_minutes
    wa.history_messages = body.history_messages
    if body.enabled and not wa_svc.configured(settings, wa):
        raise _bad(
            "Fill in the Twilio account SID, auth token and WhatsApp number first."
            if body.provider == "twilio"
            else "Fill in the phone number ID and access token first."
        )
    if body.enabled and body.provider == "meta" and not wa.app_secret_enc:
        raise _bad("Fill in the Meta app secret first: it proves messages really come from Meta.")
    wa.enabled = body.enabled
    wa.updated_by = ctx.user.email
    wa.updated_at = utcnow()
    _record(
        db, meta, ctx, "service.whatsapp.update", "service_bot", b.id,
        {"enabled": wa.enabled, "provider": wa.provider, "number": wa.display_number},
    )  # fmt: skip
    db.flush()
    return _wa_out(db, request, settings, b)


@router.post("/bots/{bot_id}/whatsapp/verify-token", response_model=WhatsAppOut)
def whatsapp_new_token(
    bot_id: str, request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> WhatsAppOut:
    b = _bot(db, ctx, bot_id)
    wa = wa_svc.get_or_new(db, b)
    wa.webhook_key, wa.verify_token = wa_svc.new_webhook_key(), wa_svc.new_verify_token()
    _record(db, meta, ctx, "service.whatsapp.rotate", "service_bot", b.id)
    db.flush()
    return _wa_out(db, request, settings, b)


def _agent_row(db: Session, b: ChatBot, agent_id: str) -> ServiceWaAgent:
    a = db.get(ServiceWaAgent, agent_id)
    if a is None or a.bot_id != b.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return a


def _agent_fields(db: Session, b: ChatBot, a: ServiceWaAgent, body: WaAgentIn) -> None:
    number = wa_svc.phone(body.phone)
    if len(number) < 8:
        raise _bad("Write the WhatsApp number with its country code, e.g. +34 600 111 222.")
    clash = db.scalar(
        select(ServiceWaAgent.id).where(
            ServiceWaAgent.bot_id == b.id, ServiceWaAgent.phone == number, ServiceWaAgent.id != a.id
        )
    )
    if clash is not None:
        raise _bad("Another agent of this chatbot already has that number.")
    a.name, a.phone = body.name.strip(), number
    a.enabled, a.online, a.sort_order = body.enabled, body.online, body.sort_order


@router.post("/bots/{bot_id}/whatsapp/agents", response_model=WhatsAppOut, status_code=201)
def whatsapp_agent_add(
    bot_id: str,
    body: WaAgentIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> WhatsAppOut:
    b = _bot(db, ctx, bot_id)
    a = ServiceWaAgent(bot_id=b.id, created_at=utcnow())
    _agent_fields(db, b, a, body)
    db.add(a)
    _record(db, meta, ctx, "service.whatsapp.agent_add", "service_bot", b.id, {"name": a.name})
    db.flush()
    return _wa_out(db, request, settings, b)


@router.put("/bots/{bot_id}/whatsapp/agents/{agent_id}", response_model=WhatsAppOut)
def whatsapp_agent_update(
    bot_id: str,
    agent_id: str,
    body: WaAgentIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> WhatsAppOut:
    b = _bot(db, ctx, bot_id)
    _agent_fields(db, b, _agent_row(db, b, agent_id), body)
    db.flush()
    return _wa_out(db, request, settings, b)


@router.delete("/bots/{bot_id}/whatsapp/agents/{agent_id}", response_model=WhatsAppOut)
def whatsapp_agent_delete(
    bot_id: str,
    agent_id: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> WhatsAppOut:
    b = _bot(db, ctx, bot_id)
    a = _agent_row(db, b, agent_id)
    for c in wa_svc.open_chats(db, a.id):
        c.wa_agent_id, c.wa_state, c.assigned_to = None, None, None
        if c.status == "agent":
            c.status = "waiting"
    _record(db, meta, ctx, "service.whatsapp.agent_delete", "service_bot", b.id, {"name": a.name})
    db.delete(a)
    db.flush()
    return _wa_out(db, request, settings, b)


class WaTestOut(BaseModel):
    ok: bool
    message_id: str | None = None
    error: str | None = None
    template: bool = False


@router.post("/bots/{bot_id}/whatsapp/agents/{agent_id}/test", response_model=WaTestOut)
def whatsapp_agent_test(
    bot_id: str, agent_id: str, db: DbDep, settings: SettingsDep, ctx: ManageCtx
) -> WaTestOut:
    b = _bot(db, ctx, bot_id)
    a = _agent_row(db, b, agent_id)
    wa = wa_svc.get_or_new(db, b)
    if not wa_svc.configured(settings, wa):
        raise _bad("Save the WhatsApp number's details first.")
    template = not wa_svc._window_open(a) and bool(wa.template_name)
    try:
        sent = wa_svc.test_message(settings, wa, a)
    except wa_svc.WhatsAppError as exc:
        wa.last_error, wa.last_error_at = str(exc)[:500], utcnow()
        return WaTestOut(ok=False, error=str(exc), template=template)
    return WaTestOut(ok=True, message_id=sent.id, template=template)
