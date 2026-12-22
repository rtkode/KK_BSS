"""The chat widget's public API (`/store-api/v1/chat/...`) and the widget script itself.

Put a bot on any page with:

    <script src="https://<platform>/store-api/v1/chat/widget.js" data-bot="<public key>" async>
    </script>

- `GET  /chat/widget.js`                              the widget (vanilla JS, Shadow DOM)
- `GET  /chat/{key}`                                  the bot's look, texts and options
- `GET  /chat/{key}/avatar`, `/logo`                  images
- `POST /chat/{key}/conversations`                    start a chat (or carry on one)
- `GET  /chat/{key}/conversations/{id}?token&after=`  new messages (polled while open)
- `POST /chat/{key}/conversations/{id}/messages`      the visitor writes
- `POST /chat/{key}/conversations/{id}/identify`      the shop's customer session, or an email
                                                      signed by the partner's site
- `POST /chat/{key}/conversations/{id}/human`         ask for a person
- `POST /chat/{key}/conversations/{id}/rate`          1-5 stars and a comment
- `POST /chat/{key}/conversations/{id}/feedback`      thumbs up / down on one answer
- `POST /chat/{key}/conversations/{id}/contact`       leave an email when nobody is available
- `POST /chat/{key}/conversations/{id}/close`         the visitor ends the chat

Calls carry no cookies and are open to any origin (CORS *, as for the Store API). A bot only
answers on its allowed domains when any are set, and only while it is live (or with the
admin's preview token). The visitor holds a token for their chat; only its hash is stored.
"""

from __future__ import annotations

import secrets
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, Mailer, MailerDep, SettingsDep, client_ip
from app.models import (
    Branding,
    ChatBot,
    ChatConversation,
    ChatMessage,
    Customer,
    Storefront,
    Tenant,
)
from app.models.base import utcnow
from app.services import customer_auth, customers, support
from app.services import service_bot as sb
from app.services import service_flow as sf
from app.services import service_monitor as mon
from app.services import service_whatsapp as wa_svc
from app.services import storefronts as shops
from app.services.media import media_path
from app.services.tenants import module_enabled

router = APIRouter(tags=["chat"])
CHAT_API = "/store-api/v1/chat"
WIDGET = Path(__file__).resolve().parents[2] / "service_widget" / "widget.js"


def _limit(request: Request, bucket: str = "read") -> None:
    ip = request.client.host if request.client else "-"
    limiter = (
        request.app.state.chat_write_limiter
        if bucket == "write"
        else request.app.state.store_limiter
    )
    if not limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")


def _origin_ok(request: Request, db: Session, settings: Settings, bot: ChatBot) -> bool:
    allowed = bot.allowed_domains or []
    if not allowed:
        return True
    # A sandboxed shop page (/s/<name> on the platform's address) sends Origin "null".
    origin = request.headers.get("origin") or ""
    if origin in ("", "null"):
        origin = request.headers.get("referer") or ""
    host = (urlsplit(origin).hostname or "").lower()
    if not host:
        return False
    own = (urlsplit(str(request.base_url)).hostname or "").lower()
    if host == own or any(host == d or host.endswith(f".{d}") for d in allowed):
        return True
    # The account's own shop shows its chatbot when its chat is switched on.
    row = db.get(Storefront, bot.tenant_id)
    t = db.get(Tenant, bot.tenant_id)
    if row is None or t is None or shops.chat_bot(db, row) is not bot:
        return False
    hosts = {
        urlsplit(u).hostname
        for u in shops.addresses(settings, shops.Shop(row, t), str(request.base_url))
    }
    return host in hosts


def _bot(
    request: Request, db: Session, settings: Settings, key: str, preview: str | None
) -> ChatBot:
    _limit(request)
    bot = db.scalar(select(ChatBot).where(ChatBot.public_key == key))
    if bot is None or not module_enabled(db, bot.tenant_id, sb.MODULE):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if sb.check_preview(settings, bot.id, preview):
        return bot
    if bot.status != "live":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_live")
    if not _origin_ok(request, db, settings, bot):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "domain_not_allowed")
    return bot


def _conv(db: Session, bot: ChatBot, conv_id: str, token: str) -> ChatConversation:
    c = db.get(ChatConversation, conv_id)
    if (
        c is None
        or c.bot_id != bot.id
        or not secrets.compare_digest(c.token_hash, sb.token_hash(token or ""))
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


# ---------------------------------------------------------------- the script and config


@router.get(f"{CHAT_API}/widget.js", include_in_schema=False)
def widget_js() -> Response:
    return FileResponse(
        WIDGET,
        media_type="application/javascript",
        headers={
            "Cache-Control": "public, max-age=300",
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


def config_out(db: Session, settings: Settings, bot: ChatBot, request: Request) -> dict[str, Any]:
    t = db.get(Tenant, bot.tenant_id)
    br = db.get(Branding, bot.tenant_id)
    app = sb.merged_appearance(bot.appearance)
    beh = sb.merged_behaviour(bot.behaviour)
    logo = (br.logo_file if br else None) or (t.logo_file if t else None)
    base = f"{CHAT_API}/{bot.public_key}"
    online = (
        beh["handoff_enabled"]
        and sb.in_office_hours(beh)
        and module_enabled(db, bot.tenant_id, sb.MODULE, "service.live")
    )
    langs = sb.bot_languages(bot)
    return {
        "key": bot.public_key,
        "name": bot.name,
        "status": bot.status,
        "brand": (br.platform_name if br else None) or (t.name if t else ""),
        "languages": langs,
        "default_language": bot.default_language,
        "texts": sb.merged_texts(bot.texts, langs),
        "appearance": {
            **{k: v for k, v in app.items() if k != "avatar_file"},
            "avatar_url": f"{base}/avatar?v={app['avatar_file'][:8]}"
            if app["avatar_file"]
            else None,
            "logo_url": f"{base}/logo?v={logo[:8]}" if logo and app["show_logo"] else None,
        },
        "features": {
            "handoff": beh["handoff_enabled"],
            "online": online,
            "prechat": beh["prechat"],
            "csat": beh["csat"],
            "verify": beh["verify_customers"] and beh["use_customer_data"],
            "sources": beh["show_sources"],
        },
        "say": {
            lang: {k: sb.SAY[lang][k] for k in ("talk_to_person", "my_esim", "see_plans")}
            for lang in langs
        },
    }


@router.get(f"{CHAT_API}/{{key}}")
def config(
    key: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    preview: str | None = Query(None, max_length=64),
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, preview)
    return config_out(db, settings, bot, request)


@router.get(f"{CHAT_API}/{{key}}/avatar", include_in_schema=False)
@router.get(f"{CHAT_API}/{{key}}/logo", include_in_schema=False)
def image(key: str, request: Request, db: DbDep, settings: SettingsDep) -> FileResponse:
    _limit(request)
    bot = db.scalar(select(ChatBot).where(ChatBot.public_key == key))
    if bot is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if request.url.path.endswith("/avatar"):
        name = sb.merged_appearance(bot.appearance)["avatar_file"]
    else:
        br = db.get(Branding, bot.tenant_id)
        t = db.get(Tenant, bot.tenant_id)
        name = (br.logo_file if br else None) or (t.logo_file if t else None)
    path = media_path(settings, name) if name else None
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(
        path,
        headers={
            "Cache-Control": "public, max-age=300",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


# ---------------------------------------------------------------- conversations


class StartIn(BaseModel):
    visitor_id: str | None = Field(None, max_length=64)
    # Carry on an earlier chat of this visitor (its id and token from the browser).
    conversation_id: str | None = Field(None, max_length=36)
    token: str | None = Field(None, max_length=100)
    language: str | None = Field(None, max_length=5)
    page_url: str | None = Field(None, max_length=1000)
    name: str | None = Field(None, max_length=120)
    email: EmailStr | None = None
    preview: str | None = Field(None, max_length=64)

    @field_validator("page_url")
    @classmethod
    def _web_page(cls, v: str | None) -> str | None:
        # Shown to the staff as a link, and anyone can send it: only a web address is kept.
        return v if v and v.lower().startswith(("https://", "http://")) else None

    # Who the visitor is, if the page knows: the shop's customer session, or an email signed
    # by the partner's site with the bot's identity secret.
    store_token: str | None = Field(None, max_length=200)
    user_email: EmailStr | None = None
    user_signature: str | None = Field(None, max_length=128)
    user_name: str | None = Field(None, max_length=120)


def _messages(db: Session, conv: ChatConversation, after: int = 0) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conv.id, ChatMessage.seq > after)
        .order_by(ChatMessage.seq)
    )
    return [sb.message_out(m) for m in rows if not (m.meta or {}).get("internal")]


def _state(db: Session, conv: ChatConversation, after: int = 0) -> dict[str, Any]:
    conv.agent_unread = 0
    return {
        "id": conv.id,
        "status": conv.status,
        "language": conv.language,
        "verified": bool(conv.verified_by),
        "name": conv.name,
        "email": conv.email,
        "rating": conv.rating,
        "messages": _messages(db, conv, after),
    }


def _identify(
    db: Session,
    settings: Settings,
    bot: ChatBot,
    conv: ChatConversation,
    body: StartIn | IdentifyIn,
) -> None:
    if body.store_token:
        c = customer_auth.current(db, bot.tenant_id, body.store_token)
        if c is not None:
            sb.mark_verified(conv, c, "store")
            return
    if body.user_email and body.user_signature:
        email = str(body.user_email).lower()
        if sb.check_signed_email(settings, bot, email, body.user_signature):
            c = db.scalar(
                select(Customer).where(Customer.tenant_id == bot.tenant_id, Customer.email == email)
            )
            if c is not None:
                sb.mark_verified(conv, c, "signed")
            else:
                conv.email = email
            if body.user_name and not conv.name:
                conv.name = body.user_name.strip()[:120]


@router.post(f"{CHAT_API}/{{key}}/conversations")
def start(
    key: str, body: StartIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    _limit(request, "write")
    if body.conversation_id and body.token:
        c = db.get(ChatConversation, body.conversation_id)
        if (
            c is not None
            and c.bot_id == bot.id
            and secrets.compare_digest(c.token_hash, sb.token_hash(body.token))
        ):
            _identify(db, settings, bot, c, body)
            return {"token": body.token, **_state(db, c)}
    langs = sb.bot_languages(bot)
    lang = body.language if body.language in langs else bot.default_language
    token = secrets.token_urlsafe(24)
    ip = client_ip(request)
    c = ChatConversation(
        tenant_id=bot.tenant_id,
        bot_id=bot.id,
        token_hash=sb.token_hash(token),
        visitor_id=body.visitor_id,
        status="bot",
        is_test=bool(body.preview),
        language=lang,
        page_url=body.page_url,
        name=(body.name or "").strip()[:120] or None,
        email=str(body.email).lower() if body.email else None,
        ip=ip,
        user_agent=(request.headers.get("user-agent") or "")[:200] or None,
        country_iso2=customers.visitor_country(db, settings, request.headers, ip),
        last_message_at=utcnow(),
        tags=[],
    )
    db.add(c)
    db.flush()
    _identify(db, settings, bot, c, body)
    texts = sb.merged_texts(bot.texts, langs)[lang]
    ctx = sb.Context(
        db=db,
        settings=settings,
        bot=bot,
        conv=c,
        beh=sb.merged_behaviour(bot.behaviour),
        lang=lang,
        fallback_url=str(request.base_url),
    )
    # A chatbot automation that starts when the chat opens asks its first question right away;
    # otherwise the greeting offers the starters and the automations' menu buttons.
    first = sf.opening(ctx)
    qr = [] if first else [*(texts.get("starters") or []), *sf.menu_labels(ctx)][:6]
    sb.add_message(
        db,
        c,
        "bot",
        texts["greeting"],
        {"intent": "greeting", "source": "greeting", "quick_replies": qr},
        author=bot.name,
    )
    if first is not None:
        sb.bot_reply(ctx, first)
    c.agent_unread = 0
    return {"token": token, **_state(db, c)}


@router.get(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}")
def poll(
    key: str,
    conv_id: str,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    token: str = Query(max_length=100),
    after: int = Query(0, ge=0),
    preview: str | None = Query(None, max_length=64),
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, preview)
    c = _conv(db, bot, conv_id, token)
    return _state(db, c, after)


class TokenIn(BaseModel):
    token: str = Field(max_length=100)
    preview: str | None = Field(None, max_length=64)
    after: int = Field(0, ge=0)


class MessageIn(TokenIn):
    text: str = Field(min_length=1, max_length=2000)


def _code_sender(
    db: Session, bot: ChatBot, mailer: Mailer, settings: Settings, ip: str | None
) -> Any:
    def send(email: str) -> None:
        code = customer_auth.request_code(db, settings, bot.tenant_id, email, ip)
        if code is None:
            return
        t = db.get(Tenant, bot.tenant_id)
        br = db.get(Branding, bot.tenant_id)
        name = (br.platform_name if br else None) or (t.name if t else "")
        values = {
            "shop_name": name,
            "code": code,
            "minutes": str(customer_auth.CODE_MINUTES),
            "email": email,
        }
        mailer.send(bot.tenant_id, "customer_login_code", [(email, "")], values)

    return send


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/messages")
def send_message(
    key: str,
    conv_id: str,
    body: MessageIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    _limit(request, "write")
    c = _conv(db, bot, conv_id, body.token)
    ctx = sb.Context(
        db=db,
        settings=settings,
        bot=bot,
        conv=c,
        beh=sb.merged_behaviour(bot.behaviour),
        lang=c.language,
        fallback_url=str(request.base_url),
        send_code=_code_sender(db, bot, mailer, settings, client_ip(request)),
        ticket_mail=support.Mail(
            mailer.send, (settings.public_base_url or str(request.base_url)).rstrip("/")
        ),
    )
    sb.visitor_turn(ctx, body.text.strip())
    return _state(db, c, body.after)


class IdentifyIn(TokenIn):
    store_token: str | None = Field(None, max_length=200)
    user_email: EmailStr | None = None
    user_signature: str | None = Field(None, max_length=128)
    user_name: str | None = Field(None, max_length=120)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/identify")
def identify(
    key: str, conv_id: str, body: IdentifyIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    c = _conv(db, bot, conv_id, body.token)
    _identify(db, settings, bot, c, body)
    return _state(db, c, body.after)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/human")
def ask_human(
    key: str, conv_id: str, body: TokenIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    _limit(request, "write")
    c = _conv(db, bot, conv_id, body.token)
    if c.status in ("waiting", "agent"):
        return _state(db, c, body.after)
    lang = (sb.SAY.get(c.language) and c.language) or "en"
    ctx = sb.Context(
        db=db,
        settings=settings,
        bot=bot,
        conv=c,
        beh=sb.merged_behaviour(bot.behaviour),
        lang=lang,
        fallback_url=str(request.base_url),
    )
    sb.visitor_turn(ctx, sb.SAY[lang]["talk_to_person"])
    return _state(db, c, body.after)


class RateIn(TokenIn):
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(None, max_length=500)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/rate")
def rate(
    key: str, conv_id: str, body: RateIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    c = _conv(db, bot, conv_id, body.token)
    c.rating = body.rating
    c.rating_comment = (body.comment or "").strip() or None
    mon.rated(db, bot, c)
    return _state(db, c, body.after)


class FeedbackIn(TokenIn):
    message_id: str = Field(max_length=36)
    value: int = Field(ge=-1, le=1)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/feedback")
def feedback(
    key: str, conv_id: str, body: FeedbackIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, bool]:
    from sqlalchemy import update

    from app.models import KnowledgeArticle

    bot = _bot(request, db, settings, key, body.preview)
    c = _conv(db, bot, conv_id, body.token)
    m = db.get(ChatMessage, body.message_id)
    if m is None or m.conversation_id != c.id or m.role != "bot":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    before = m.feedback
    m.feedback = body.value or None
    ids = [s.get("id") for s in (m.meta or {}).get("sources") or [] if s.get("id")]
    if ids and before is None and body.value:
        col = KnowledgeArticle.helpful if body.value > 0 else KnowledgeArticle.not_helpful
        db.execute(
            update(KnowledgeArticle).where(KnowledgeArticle.id.in_(ids)).values({col: col + 1})
        )
    return {"ok": True}


class ChatContactIn(TokenIn):
    email: EmailStr
    name: str | None = Field(None, max_length=120)
    message: str | None = Field(None, max_length=2000)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/contact")
def leave_contact(
    key: str, conv_id: str, body: ChatContactIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    _limit(request, "write")
    c = _conv(db, bot, conv_id, body.token)
    c.email = str(body.email).lower()
    c.name = (body.name or "").strip()[:120] or c.name
    note = body.message.strip() if body.message else ""
    sb.add_message(db, c, "visitor", f"📧 {c.email}" + (f"\n\n{note}" if note else ""))
    c.status = "waiting"
    c.handoff_at = c.handoff_at or utcnow()
    if not c.is_test:
        mon.raise_alert(
            db,
            bot.tenant_id,
            "human_requested",
            "warning",
            f"{c.name or c.email} left a message for the team",
            note or None,
            f"contact:{c.id}",
            bot_id=bot.id,
            conversation_id=c.id,
        )
    return _state(db, c, body.after)


@router.post(f"{CHAT_API}/{{key}}/conversations/{{conv_id}}/close")
def visitor_close(
    key: str, conv_id: str, body: TokenIn, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    bot = _bot(request, db, settings, key, body.preview)
    c = _conv(db, bot, conv_id, body.token)
    c.status, c.closed_at = "closed", utcnow()
    wa_svc.detach(db, settings, c, "closed by the customer.")
    return _state(db, c, body.after)
