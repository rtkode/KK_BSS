"""WhatsApp agents: a person answers a website chat from their own WhatsApp.

The customer never leaves the chat widget. When they ask for a person and the bot has WhatsApp
switched on, an online agent is picked (`pick_agent`) and gets the chat on WhatsApp from the
bot's WhatsApp Business number: a short reference (#K7Q2), who the customer is, and the last
messages. What the customer writes next is passed on as "#K7Q2 Ana: ...". What the agent writes
back shows in the widget as the agent's reply, and every message stays in the conversation, so
the inbox has the whole chat.

An agent can hold several chats. Their message goes to the chat they replied to (WhatsApp's
reply/quote), else the chat named by a leading "#K7Q2", else the chat they last got or answered.
They can also send: "list", "#K7Q2" (switch to that chat), "end" / "end #K7Q2", "pass" (back to
the website inbox), "online", "offline" and "help".

WhatsApp only lets a business write freely to someone for 24 hours after that person last wrote
to it. An agent who has not written to the number for a day is sent the approved template
instead ("New chat #K7Q2 from Ana: ..."); the chat itself follows when they answer it. An agent
who does not answer within `accept_minutes` loses the chat to the next agent.

Providers: Meta's WhatsApp Cloud API (graph.facebook.com) or Twilio. Their webhooks call
modules/service/whatsapp.py, which checks each request's signature.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import re
import secrets
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.models import (
    ChatBot,
    ChatConversation,
    ChatMessage,
    ServiceAlert,
    ServiceWaAgent,
    ServiceWaLink,
    ServiceWhatsApp,
)
from app.models.base import utcnow

log = logging.getLogger(__name__)

META_API = "https://graph.facebook.com"
TWILIO_API = "https://api.twilio.com"
WEBHOOK_PATH = "/store-api/v1/whatsapp"
WINDOW = timedelta(hours=24)
REF_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
OPEN = ("waiting", "agent")

# Tests swap in an httpx.MockTransport here; None means the real network.
transport_override: httpx.BaseTransport | None = None


class WhatsAppError(Exception):
    """The provider refused or could not be reached."""


# ---------------------------------------------------------------- settings and secrets


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "service-whatsapp")


def new_webhook_key() -> str:
    return "wa_" + secrets.token_urlsafe(18)


def new_verify_token() -> str:
    return secrets.token_urlsafe(24)


def get_or_new(db: Session, bot: ChatBot) -> ServiceWhatsApp:
    row = db.get(ServiceWhatsApp, bot.id)
    if row is None:
        row = ServiceWhatsApp(
            bot_id=bot.id,
            tenant_id=bot.tenant_id,
            enabled=False,
            provider="meta",
            api_version="v24.0",
            webhook_key=new_webhook_key(),
            verify_token=new_verify_token(),
            template_language="en",
            routing="least_busy",
            max_chats_per_agent=3,
            accept_minutes=3,
            history_messages=6,
        )
        db.add(row)
        db.flush()
    return row


def secret(settings: Settings, value: str | None) -> str | None:
    if not value:
        return None
    try:
        return crypto(settings).decrypt(value)
    except Exception:  # a key rotated away: treat as not set
        log.warning("whatsapp: cannot decrypt a stored secret")
        return None


def configured(settings: Settings, wa: ServiceWhatsApp) -> bool:
    if wa.provider == "twilio":
        return bool(
            wa.twilio_account_sid
            and secret(settings, wa.twilio_auth_token_enc)
            and wa.display_number
        )
    return bool(wa.phone_number_id and secret(settings, wa.access_token_enc))


def active_for(db: Session, settings: Settings, bot: ChatBot) -> ServiceWhatsApp | None:
    wa = db.get(ServiceWhatsApp, bot.id)
    if wa is None or not wa.enabled or not configured(settings, wa):
        return None
    return wa


def webhook_url(settings: Settings, wa: ServiceWhatsApp, fallback: str) -> str:
    base = (settings.payments_webhook_base_url or settings.public_base_url or fallback).rstrip("/")
    url = f"{base}{WEBHOOK_PATH}/{wa.webhook_key}"
    return url + "/twilio" if wa.provider == "twilio" else url


def phone(value: str) -> str:
    """+34600111222 from "whatsapp:+34 600 111 222", "0034600111222" or "34600111222"."""
    digits = re.sub(r"\D", "", value.replace("whatsapp:", ""))
    if digits.startswith("00"):
        digits = digits[2:]
    return "+" + digits if digits else ""


# ---------------------------------------------------------------- sending


@dataclass
class Sent:
    id: str


def _post(url: str, **kw: Any) -> httpx.Response:
    try:
        with httpx.Client(timeout=10, transport=transport_override) as c:
            return c.post(url, **kw)
    except httpx.HTTPError as exc:
        raise WhatsAppError(f"Could not reach WhatsApp: {str(exc)[:200]}") from exc


def _meta_error(resp: httpx.Response) -> str:
    try:
        err = resp.json().get("error") or {}
        msg = err.get("message") or resp.text
        code = err.get("code")
        return f"{msg} (code {code})" if code else str(msg)
    except ValueError:
        return resp.text[:300]


def _meta(settings: Settings, wa: ServiceWhatsApp, payload: dict[str, Any]) -> Sent:
    token = secret(settings, wa.access_token_enc)
    url = f"{META_API}/{wa.api_version}/{wa.phone_number_id}/messages"
    resp = _post(
        url,
        json={"messaging_product": "whatsapp", "recipient_type": "individual", **payload},
        headers={"Authorization": f"Bearer {token}"},
    )
    if resp.status_code >= 300:
        raise WhatsAppError(_meta_error(resp)[:300])
    try:
        return Sent(str(resp.json()["messages"][0]["id"]))
    except (ValueError, KeyError, IndexError) as exc:
        raise WhatsAppError("WhatsApp answered without a message id.") from exc


def _twilio(settings: Settings, wa: ServiceWhatsApp, form: dict[str, str]) -> Sent:
    sid = wa.twilio_account_sid or ""
    token = secret(settings, wa.twilio_auth_token_enc) or ""
    resp = _post(
        f"{TWILIO_API}/2010-04-01/Accounts/{sid}/Messages.json",
        data={"From": f"whatsapp:{wa.display_number}", **form},
        auth=(sid, token),
    )
    if resp.status_code >= 300:
        try:
            body = resp.json()
            msg = f"{body.get('message')} (code {body.get('code')})"
        except ValueError:
            msg = resp.text
        raise WhatsAppError(msg[:300])
    try:
        return Sent(str(resp.json()["sid"]))
    except (ValueError, KeyError) as exc:
        raise WhatsAppError("Twilio answered without a message id.") from exc


def send_text(
    settings: Settings, wa: ServiceWhatsApp, to: str, body: str, reply_to: str | None = None
) -> Sent:
    body = body[:4000]
    if wa.provider == "twilio":
        return _twilio(settings, wa, {"To": f"whatsapp:{to}", "Body": body})
    payload: dict[str, Any] = {
        "to": to.lstrip("+"),
        "type": "text",
        "text": {"body": body, "preview_url": False},
    }
    if reply_to:
        payload["context"] = {"message_id": reply_to}
    return _meta(settings, wa, payload)


def send_template(settings: Settings, wa: ServiceWhatsApp, to: str, params: list[str]) -> Sent:
    """The approved new-chat template; its {{1}}, {{2}}, {{3}} are filled from params."""
    params = [p[:200] or "-" for p in params]
    if wa.provider == "twilio":
        import json

        variables = json.dumps({str(i): v for i, v in enumerate(params, start=1)})
        return _twilio(
            settings,
            wa,
            {
                "To": f"whatsapp:{to}",
                "ContentSid": wa.template_name or "",
                "ContentVariables": variables,
            },
        )
    return _meta(
        settings,
        wa,
        {
            "to": to.lstrip("+"),
            "type": "template",
            "template": {
                "name": wa.template_name,
                "language": {"code": wa.template_language or "en"},
                "components": [
                    {"type": "body", "parameters": [{"type": "text", "text": p} for p in params]}
                ],
            },
        },
    )


# ---------------------------------------------------------------- webhook signatures


def meta_signature_ok(app_secret: str, raw: bytes, header: str | None) -> bool:
    if not header or not header.startswith("sha256="):
        return False
    want = hmac.new(app_secret.encode(), raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want.encode(), header[7:].encode())


def twilio_signature(auth_token: str, url: str, form: dict[str, str]) -> str:
    data = url + "".join(k + form[k] for k in sorted(form))
    mac = hmac.new(auth_token.encode(), data.encode(), hashlib.sha1).digest()
    return base64.b64encode(mac).decode()


def twilio_signature_ok(
    auth_token: str, urls: list[str], form: dict[str, str], header: str | None
) -> bool:
    if not header:
        return False
    return any(
        hmac.compare_digest(twilio_signature(auth_token, u, form).encode(), header.encode())
        for u in urls
    )


# ---------------------------------------------------------------- routing


def open_chats(db: Session, agent_id: str) -> list[ChatConversation]:
    return list(
        db.scalars(
            select(ChatConversation)
            .where(ChatConversation.wa_agent_id == agent_id, ChatConversation.status.in_(OPEN))
            .order_by(ChatConversation.wa_assigned_at)
        )
    )


def _load(db: Session, agent_ids: list[str]) -> dict[str, int]:
    if not agent_ids:
        return {}
    rows = db.execute(
        select(ChatConversation.wa_agent_id, func.count())
        .where(ChatConversation.wa_agent_id.in_(agent_ids), ChatConversation.status.in_(OPEN))
        .group_by(ChatConversation.wa_agent_id)
    )
    return {str(a): int(n) for a, n in rows}


def agents(db: Session, bot_id: str) -> list[ServiceWaAgent]:
    return list(
        db.scalars(
            select(ServiceWaAgent)
            .where(ServiceWaAgent.bot_id == bot_id)
            .order_by(ServiceWaAgent.sort_order, ServiceWaAgent.created_at)
        )
    )


def pick_agent(
    db: Session, wa: ServiceWhatsApp, exclude: set[str] | None = None
) -> ServiceWaAgent | None:
    """An online agent with room for one more chat, by the bot's routing rule."""
    pool = [
        a
        for a in agents(db, wa.bot_id)
        if a.enabled and a.online and a.id not in (exclude or set())
    ]
    load = _load(db, [a.id for a in pool])
    room = [a for a in pool if load.get(a.id, 0) < max(1, wa.max_chats_per_agent)]
    if not room:
        return None
    never = utcnow() - timedelta(days=36500)
    if wa.routing == "first":
        return room[0]
    if wa.routing == "round_robin":
        return min(room, key=lambda a: a.last_assigned_at or never)
    return min(room, key=lambda a: (load.get(a.id, 0), a.last_assigned_at or never))


def any_online(db: Session, settings: Settings, bot: ChatBot) -> bool:
    wa = active_for(db, settings, bot)
    return wa is not None and pick_agent(db, wa) is not None


def _new_ref(db: Session, bot_id: str) -> str:
    for _ in range(20):
        ref = "".join(secrets.choice(REF_CHARS) for _ in range(4))
        taken = db.scalar(
            select(ChatConversation.id).where(
                ChatConversation.bot_id == bot_id,
                ChatConversation.wa_ref == ref,
                ChatConversation.status.in_(OPEN),
            )
        )
        if taken is None:
            return ref
    return "".join(secrets.choice(REF_CHARS) for _ in range(6))


def _who(conv: ChatConversation) -> str:
    return conv.name or conv.email or "Visitor"


def _link(db: Session, sent: Sent, conv: ChatConversation, agent: ServiceWaAgent) -> None:
    db.merge(ServiceWaLink(wa_message_id=sent.id, conversation_id=conv.id, agent_id=agent.id))


def _fail(db: Session, wa: ServiceWhatsApp, conv: ChatConversation | None, error: str) -> None:
    from app.services import service_monitor

    wa.last_error, wa.last_error_at = error[:500], utcnow()
    log.warning("whatsapp: %s", error)
    service_monitor.raise_alert(
        db,
        wa.tenant_id,
        "whatsapp",
        "warning",
        "WhatsApp agents could not be reached",
        error[:500],
        f"whatsapp:{wa.bot_id}",
        bot_id=wa.bot_id,
        conversation_id=conv.id if conv else None,
    )


def _intro(db: Session, wa: ServiceWhatsApp, conv: ChatConversation) -> str:
    """What the agent gets with a new chat: who, where, and the latest messages."""
    lines = [f"🔔 New chat #{conv.wa_ref} — {_who(conv)}"]
    facts = [
        conv.email if conv.email and conv.email != conv.name else None,
        "verified customer" if conv.verified_by else None,
        f"lang {conv.language.upper()}",
        conv.page_url,
    ]
    lines.append(" · ".join(f for f in facts if f))
    msgs = list(
        db.scalars(
            select(ChatMessage)
            .where(
                ChatMessage.conversation_id == conv.id,
                ChatMessage.role.in_(("visitor", "bot", "agent")),
            )
            .order_by(ChatMessage.seq.desc())
            .limit(max(1, min(30, wa.history_messages)))
        )
    )
    if msgs:
        lines.append("")
        for m in reversed(msgs):
            who = "👤" if m.role == "visitor" else "🤖" if m.role == "bot" else "🎧"
            body = m.body if len(m.body) <= 400 else m.body[:400] + "…"
            lines.append(f"{who} {body}")
    lines.append("")
    lines.append(
        f"Reply to this message (or start with #{conv.wa_ref}) to answer. "
        f'Send "end" to close it, "help" for more.'
    )
    return "\n".join(lines)


def _window_open(agent: ServiceWaAgent) -> bool:
    return agent.last_inbound_at is not None and agent.last_inbound_at > utcnow() - WINDOW


def _deliver(
    db: Session,
    settings: Settings,
    wa: ServiceWhatsApp,
    conv: ChatConversation,
    agent: ServiceWaAgent,
) -> None:
    """Tell the agent about the chat: the chat itself inside the 24-hour window, else the
    template (the chat follows when they answer). Raises WhatsAppError."""
    if _window_open(agent) or not wa.template_name:
        sent = send_text(settings, wa, agent.phone, _intro(db, wa, conv))
        conv.wa_state = "sent"
    else:
        first = db.scalar(
            select(ChatMessage.body)
            .where(ChatMessage.conversation_id == conv.id, ChatMessage.role == "visitor")
            .order_by(ChatMessage.seq.desc())
            .limit(1)
        )
        sent = send_template(
            settings, wa, agent.phone, [f"#{conv.wa_ref}", _who(conv), first or ""]
        )
        conv.wa_state = "pending"
    _link(db, sent, conv, agent)
    agent.active_conversation_id = conv.id


def hand_over(
    db: Session,
    settings: Settings,
    bot: ChatBot,
    conv: ChatConversation,
    exclude: set[str] | None = None,
) -> ServiceWaAgent | None:
    """Give a chat waiting for a person to a WhatsApp agent. None: no agent took it (it stays
    in the website inbox queue)."""
    wa = active_for(db, settings, bot)
    if wa is None:
        return None
    tried = set(exclude or set())
    while True:
        agent = pick_agent(db, wa, tried)
        if agent is None:
            return None
        conv.wa_agent_id = agent.id
        conv.wa_ref = conv.wa_ref or _new_ref(db, bot.id)
        conv.wa_assigned_at = utcnow()
        conv.assigned_to = f"WhatsApp · {agent.name}"
        agent.last_assigned_at = utcnow()
        try:
            _deliver(db, settings, wa, conv, agent)
        except WhatsAppError as exc:
            _fail(db, wa, conv, f"{agent.name} ({agent.phone}): {exc}")
            tried.add(agent.id)
            conv.wa_agent_id, conv.wa_state, conv.assigned_to = None, None, None
            continue
        wa.last_error = None
        db.flush()
        return agent


def forward_visitor(
    db: Session, settings: Settings, bot: ChatBot, conv: ChatConversation, text: str
) -> None:
    """Pass what the customer wrote to their WhatsApp agent."""
    if not conv.wa_agent_id or conv.status not in OPEN or conv.wa_state != "sent":
        return
    wa = active_for(db, settings, bot)
    agent = db.get(ServiceWaAgent, conv.wa_agent_id)
    if wa is None or agent is None:
        return
    try:
        sent = send_text(settings, wa, agent.phone, f"#{conv.wa_ref} {_who(conv)}: {text}")
    except WhatsAppError as exc:
        _fail(db, wa, conv, f"{agent.name} ({agent.phone}): {exc}")
        return
    _link(db, sent, conv, agent)


def notify_agent(db: Session, settings: Settings, conv: ChatConversation, text: str) -> None:
    """A short note to the chat's WhatsApp agent (closed, taken over ...); never raises."""
    if not conv.wa_agent_id or conv.wa_state != "sent":
        return
    bot = db.get(ChatBot, conv.bot_id)
    wa = active_for(db, settings, bot) if bot else None
    agent = db.get(ServiceWaAgent, conv.wa_agent_id)
    if wa is None or agent is None or not _window_open(agent):
        return
    try:
        send_text(settings, wa, agent.phone, f"#{conv.wa_ref} {text}")
    except WhatsAppError as exc:
        log.info("whatsapp: note to %s failed: %s", agent.phone, exc)


def detach(db: Session, settings: Settings, conv: ChatConversation, note: str | None) -> None:
    """The chat no longer goes to WhatsApp (closed, taken over in the inbox, passed back)."""
    if not conv.wa_agent_id:
        return
    if note:
        notify_agent(db, settings, conv, note)
    agent = db.get(ServiceWaAgent, conv.wa_agent_id)
    if agent is not None and agent.active_conversation_id == conv.id:
        agent.active_conversation_id = None
    conv.wa_agent_id, conv.wa_state = None, None


def reassign_stale(db: Session, settings: Settings) -> int:
    """Chats an agent didn't answer in time go to the next agent."""
    n = 0
    now = utcnow()
    rows = db.scalars(
        select(ChatConversation).where(
            ChatConversation.status == "waiting",
            ChatConversation.wa_agent_id.is_not(None),
            ChatConversation.wa_assigned_at.is_not(None),
        )
    ).all()
    for conv in rows:
        wa = db.get(ServiceWhatsApp, conv.bot_id)
        bot = db.get(ChatBot, conv.bot_id)
        if wa is None or bot is None or wa.accept_minutes <= 0 or conv.wa_assigned_at is None:
            continue
        if conv.wa_assigned_at > now - timedelta(minutes=wa.accept_minutes):
            continue
        old = conv.wa_agent_id or ""
        if pick_agent(db, wa, {old}) is None:
            continue
        detach(db, settings, conv, "moved to another agent (no answer in time).")
        if hand_over(db, settings, bot, conv, {old}) is not None:
            n += 1
    return n


# ---------------------------------------------------------------- the agent writes


HELP = (
    "Commands:\n"
    "• Reply to a chat's message, or start with #REF, to answer that customer\n"
    "• list: your open chats\n"
    "• #REF: switch to that chat\n"
    "• end (or end #REF): close the chat\n"
    "• pass (or pass #REF): give it back to the website team\n"
    "• online / offline: take new chats or not"
)


@dataclass
class Inbound:
    sender: str
    text: str
    message_id: str
    reply_to: str | None = None
    name: str | None = None


def _find_ref(db: Session, agent: ServiceWaAgent, ref: str) -> ChatConversation | None:
    return db.scalar(
        select(ChatConversation).where(
            ChatConversation.bot_id == agent.bot_id,
            ChatConversation.wa_agent_id == agent.id,
            ChatConversation.wa_ref == ref.upper(),
            ChatConversation.status.in_(OPEN),
        )
    )


def _join(db: Session, conv: ChatConversation, agent: ServiceWaAgent) -> None:
    from app.services import service_bot as sb

    conv.status = "agent"
    conv.agent_joined_at = utcnow()
    conv.handoff_at = conv.handoff_at or utcnow()
    conv.resolved_by_bot = False
    lang = conv.language if conv.language in sb.SAY else "en"
    sb.add_message(db, conv, "system", sb.SAY[lang]["agent_joined"].format(name=agent.name))
    for a in db.scalars(
        select(ServiceAlert).where(
            ServiceAlert.conversation_id == conv.id,
            ServiceAlert.status == "open",
            ServiceAlert.kind.in_(("human_requested", "waiting_too_long")),
        )
    ):
        a.status, a.handled_by, a.handled_at = "resolved", f"WhatsApp · {agent.name}", utcnow()


def _close(db: Session, settings: Settings, conv: ChatConversation) -> None:
    from app.services import service_bot as sb

    conv.status, conv.closed_at = "closed", utcnow()
    lang = conv.language if conv.language in sb.SAY else "en"
    sb.add_message(db, conv, "system", sb.SAY[lang]["closed"], {"actions": ["rate"]})
    detach(db, settings, conv, None)


def _flush_pending(
    db: Session, settings: Settings, wa: ServiceWhatsApp, agent: ServiceWaAgent
) -> None:
    """The agent wrote, so the 24-hour window is open: send the chats that waited for it."""
    for conv in open_chats(db, agent.id):
        if conv.wa_state == "pending":
            try:
                sent = send_text(settings, wa, agent.phone, _intro(db, wa, conv))
            except WhatsAppError as exc:
                _fail(db, wa, conv, f"{agent.name} ({agent.phone}): {exc}")
                continue
            conv.wa_state = "sent"
            _link(db, sent, conv, agent)


def _reply(settings: Settings, wa: ServiceWhatsApp, agent: ServiceWaAgent, text: str) -> None:
    try:
        send_text(settings, wa, agent.phone, text)
    except WhatsAppError as exc:
        log.info("whatsapp: answer to %s failed: %s", agent.phone, exc)


def _listing(chats: list[ChatConversation], active: str | None) -> str:
    if not chats:
        return "You have no open chats."
    rows = [
        f"{'▶' if c.id == active else '•'} #{c.wa_ref} {_who(c)}"
        + (" (waiting for you)" if c.status == "waiting" else "")
        for c in chats
    ]
    return "Your open chats:\n" + "\n".join(rows)


REF_RE = re.compile(r"^#([A-Za-z2-9]{4,6})\b[:,]?\s*", re.S)


def handle_inbound(db: Session, settings: Settings, wa: ServiceWhatsApp, msg: Inbound) -> str:
    """A WhatsApp message to the bot's number. Returns what happened (for logs and tests)."""
    from app.services import service_bot as sb

    number = phone(msg.sender)
    agent = db.scalar(
        select(ServiceWaAgent).where(
            ServiceWaAgent.bot_id == wa.bot_id, ServiceWaAgent.phone == number
        )
    )
    wa.last_inbound_at = utcnow()
    if agent is None or not agent.enabled:
        return "unknown_sender"
    seen = db.get(ServiceWaLink, msg.message_id) if msg.message_id else None
    if seen is not None:
        return "duplicate"
    agent.last_inbound_at = utcnow()
    _flush_pending(db, settings, wa, agent)
    text = msg.text.strip()
    word = text.lower()
    chats = open_chats(db, agent.id)

    if word in ("help", "?", "ayuda"):
        _reply(settings, wa, agent, HELP)
        return "help"
    if word in ("online", "on", "disponible"):
        agent.online = True
        _reply(settings, wa, agent, "You're online: new chats will come to you.")
        return "online"
    if word in ("offline", "off", "away", "ausente"):
        agent.online = False
        _reply(settings, wa, agent, "You're offline: no new chats. Your open chats stay with you.")
        return "offline"
    if word in ("list", "chats", "lista"):
        _reply(settings, wa, agent, _listing(chats, agent.active_conversation_id))
        return "list"

    # Which chat: the one replied to, a leading #REF, else the active one, else the only one.
    conv: ChatConversation | None = None
    if msg.reply_to:
        link = db.get(ServiceWaLink, msg.reply_to)
        if link is not None and link.agent_id == agent.id:
            c = db.get(ChatConversation, link.conversation_id)
            conv = c if c is not None and c.status in OPEN and c.wa_agent_id == agent.id else None
    cmd = re.match(r"^(end|close|pass|cerrar|pasar)\b\s*#?([A-Za-z2-9]{4,6})?\s*$", text, re.I)
    m = REF_RE.match(text) if cmd is None else None
    if cmd and cmd.group(2):
        conv = _find_ref(db, agent, cmd.group(2))
    elif m:
        found = _find_ref(db, agent, m.group(1))
        if found is None:
            _reply(
                settings,
                wa,
                agent,
                f"No open chat #{m.group(1).upper()}.\n"
                + _listing(chats, agent.active_conversation_id),
            )
            return "unknown_ref"
        conv, text = found, text[m.end() :].strip()
    if conv is None and agent.active_conversation_id:
        c = db.get(ChatConversation, agent.active_conversation_id)
        conv = c if c is not None and c.status in OPEN and c.wa_agent_id == agent.id else None
    if conv is None and len(chats) == 1:
        conv = chats[0]
    if conv is None:
        _reply(
            settings,
            wa,
            agent,
            "Which chat? Start your message with its #REF.\n" + _listing(chats, None),
        )
        return "no_chat"
    agent.active_conversation_id = conv.id

    if cmd:
        verb = cmd.group(1).lower()
        if verb in ("end", "close", "cerrar"):
            _close(db, settings, conv)
            _reply(settings, wa, agent, f"#{conv.wa_ref} closed. ✅")
            return "closed"
        lang = conv.language if conv.language in sb.SAY else "en"
        conv.status, conv.assigned_to = "waiting", None
        detach(db, settings, conv, None)
        sb.add_message(db, conv, "system", sb.SAY[lang]["waiting"])
        _reply(settings, wa, agent, f"#{conv.wa_ref} is back with the website team.")
        return "passed"
    if not text:
        _reply(settings, wa, agent, f"Now answering #{conv.wa_ref} {_who(conv)}.")
        return "switched"
    if conv.status == "waiting":
        _join(db, conv, agent)
    conv.assigned_to = f"WhatsApp · {agent.name}"
    sb.add_message(db, conv, "agent", text, {"via": "whatsapp"}, author=agent.name)
    db.add(ServiceWaLink(wa_message_id=msg.message_id, conversation_id=conv.id, agent_id=agent.id))
    db.flush()
    return "relayed"


def send_unsupported(db: Session, settings: Settings, wa: ServiceWhatsApp, sender: str) -> None:
    """An agent sent a photo, voice note ...: only text reaches the customer for now."""
    agent = db.scalar(
        select(ServiceWaAgent).where(
            ServiceWaAgent.bot_id == wa.bot_id, ServiceWaAgent.phone == phone(sender)
        )
    )
    if agent is not None and agent.enabled:
        agent.last_inbound_at = utcnow()
        _reply(settings, wa, agent, "Only text messages reach the customer. Please type it.")


def test_message(settings: Settings, wa: ServiceWhatsApp, agent: ServiceWaAgent) -> Sent:
    """A hello to one agent, to check the number and token. Raises WhatsAppError."""
    if not _window_open(agent) and wa.template_name:
        return send_template(
            settings, wa, agent.phone, ["#TEST", "Test customer", "This is a test."]
        )
    return send_text(
        settings,
        wa,
        agent.phone,
        "✅ Your WhatsApp is connected to the website chat. Customers who ask for a person will "
        'reach you here. Send "help" to see what you can do.',
    )
