"""The monitoring agent: watches every chat for customer-facing problems and raises alerts.

Checked on each visitor message (check_message):

- negative_sentiment  the visitor is upset (mood under the bot's threshold)
- keyword             a watched word ("refund", "fraud", "not working" ...)
- unanswered          the bot couldn't answer N questions in one chat
- human_requested     the chat was handed to a person

Checked once a minute by the worker (run):

- waiting_too_long    a handed-over chat nobody picked up within N minutes
- volume_spike        chats in the last hour well above the usual for the account
- service_failed      a customer's eSIM failed or was suspended in the last day
- knowledge_gap       the same unanswered question asked by several visitors today

And when a visitor rates a chat: low_rating.

The same problem (same dedupe key) is one alert, counted, until someone resolves it. With AI on,
the agent also writes a short summary of each alerted chat and what to do about it.
"""

from __future__ import annotations

import contextlib
import logging
import re
import threading
import uuid
from collections import Counter
from datetime import timedelta
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    ChatBot,
    ChatConversation,
    ChatMessage,
    CustomerService,
    ServiceAlert,
)
from app.models.base import utcnow
from app.services import service_bot as sb
from app.services.tenants import module_enabled

log = logging.getLogger("app.service.monitor")
LOCK = "kkbss_service_monitor"
TICK_S = 60

RULES: dict[str, Any] = {
    "negative_sentiment": True,
    "sentiment_threshold": -0.4,
    "keywords_on": True,
    "keywords": [
        "refund",
        "fraud",
        "scam",
        "not working",
        "no signal",
        "stolen",
        "lawyer",
        "complaint",
        "chargeback",
        "reembolso",
        "estafa",
        "no funciona",
    ],
    "human_requested": True,
    "waiting_minutes": 5,
    "unanswered_threshold": 2,
    "low_rating": 2,
    "volume_spike": True,
    "service_failures": True,
    "knowledge_gaps": True,
    "ai_summaries": True,
}


def merged_rules(raw: dict[str, Any] | None) -> dict[str, Any]:
    out = dict(RULES)
    raw = raw or {}
    for k in (
        "negative_sentiment",
        "keywords_on",
        "human_requested",
        "volume_spike",
        "service_failures",
        "knowledge_gaps",
        "ai_summaries",
    ):
        if k in raw:
            out[k] = bool(raw[k])
    for k, lo, hi in (
        ("waiting_minutes", 1, 240),
        ("unanswered_threshold", 1, 10),
        ("low_rating", 1, 4),
    ):
        if k in raw:
            with contextlib.suppress(TypeError, ValueError):
                out[k] = max(lo, min(hi, int(raw[k])))
    if "sentiment_threshold" in raw:
        with contextlib.suppress(TypeError, ValueError):
            out["sentiment_threshold"] = max(-1.0, min(0.0, float(raw["sentiment_threshold"])))
    if isinstance(raw.get("keywords"), list):
        out["keywords"] = [str(w).strip()[:60] for w in raw["keywords"] if str(w).strip()][:50]
    return out


def raise_alert(
    db: Session,
    tenant_id: uuid.UUID,
    kind: str,
    severity: str,
    title: str,
    detail: str | None,
    dedupe_key: str,
    *,
    bot_id: str | None = None,
    conversation_id: str | None = None,
    data: dict[str, Any] | None = None,
) -> ServiceAlert:
    """A new alert, or one more of the same while it is still open."""
    now = utcnow()
    row = db.scalar(
        select(ServiceAlert).where(
            ServiceAlert.tenant_id == tenant_id,
            ServiceAlert.dedupe_key == dedupe_key,
            ServiceAlert.status.in_(("open", "acknowledged")),
        )
    )
    if row is not None:
        row.count += 1
        row.last_seen_at = now
        row.detail = detail or row.detail
        if _rank(severity) > _rank(row.severity):
            row.severity = severity
        db.flush()
        return row
    row = ServiceAlert(
        tenant_id=tenant_id,
        bot_id=bot_id,
        conversation_id=conversation_id,
        kind=kind,
        severity=severity,
        title=title[:200],
        detail=detail,
        data=data or {},
        dedupe_key=dedupe_key[:120],
        first_seen_at=now,
        last_seen_at=now,
    )
    db.add(row)
    db.flush()
    return row


def _rank(severity: str) -> int:
    return {"info": 0, "warning": 1, "critical": 2}.get(severity, 1)


def _who(conv: ChatConversation) -> str:
    return conv.name or conv.email or "A visitor"


def check_message(
    db: Session,
    bot: ChatBot,
    conv: ChatConversation,
    msg: ChatMessage,
    bot_msg: ChatMessage | None = None,
) -> None:
    if conv.is_test:
        return
    rules = merged_rules(bot.monitor)
    t = bot.tenant_id
    if rules["negative_sentiment"] and (msg.sentiment or 0) <= rules["sentiment_threshold"]:
        sev = "critical" if (msg.sentiment or 0) <= -0.8 or conv.sentiment <= -0.6 else "warning"
        raise_alert(
            db,
            t,
            "negative_sentiment",
            sev,
            f"{_who(conv)} is unhappy",
            f'"{msg.body[:300]}"',
            f"mood:{conv.id}",
            bot_id=bot.id,
            conversation_id=conv.id,
            data={"sentiment": msg.sentiment},
        )
    if rules["keywords_on"]:
        low = sb.fold(msg.body)
        found = [w for w in rules["keywords"] if re.search(rf"\b{re.escape(sb.fold(w))}\b", low)]
        if found:
            raise_alert(
                db,
                t,
                "keyword",
                "warning",
                f"Watched words: {', '.join(found)}",
                f'{_who(conv)}: "{msg.body[:300]}"',
                f"kw:{conv.id}",
                bot_id=bot.id,
                conversation_id=conv.id,
                data={"words": found},
            )
    if bot_msg is not None:
        meta = bot_msg.meta or {}
        if not meta.get("answered", True) and conv.unanswered >= rules["unanswered_threshold"]:
            raise_alert(
                db,
                t,
                "unanswered",
                "warning",
                f"The bot couldn't answer {_who(conv)} {conv.unanswered} times",
                f'Last question: "{msg.body[:300]}"',
                f"unanswered:{conv.id}",
                bot_id=bot.id,
                conversation_id=conv.id,
            )
        if conv.status == "waiting" and rules["human_requested"]:
            raise_alert(
                db,
                t,
                "human_requested",
                "info",
                f"{_who(conv)} asked for a person",
                f'"{msg.body[:300]}"',
                f"handoff:{conv.id}",
                bot_id=bot.id,
                conversation_id=conv.id,
            )


def rated(db: Session, bot: ChatBot, conv: ChatConversation) -> None:
    rules = merged_rules(bot.monitor)
    if conv.is_test or conv.rating is None or conv.rating > rules["low_rating"]:
        return
    raise_alert(
        db,
        bot.tenant_id,
        "low_rating",
        "warning",
        f"{_who(conv)} rated the chat {conv.rating}/5",
        conv.rating_comment,
        f"rating:{conv.id}",
        bot_id=bot.id,
        conversation_id=conv.id,
        data={"rating": conv.rating},
    )


def run(db: Session, settings: Settings) -> int:
    """The periodic checks, for every account's bots. Returns how many alerts were raised or
    counted."""
    n = 0
    now = utcnow()
    sb.close_idle(db)
    from app.services import service_whatsapp

    service_whatsapp.reassign_stale(db, settings)
    from app.services import support

    n += support.tick(db)
    bots = list(db.scalars(select(ChatBot).where(ChatBot.status == "live")))
    by_tenant: dict[uuid.UUID, list[ChatBot]] = {}
    for b in bots:
        by_tenant.setdefault(b.tenant_id, []).append(b)
    for tenant_id, tbots in by_tenant.items():
        if not module_enabled(db, tenant_id, sb.MODULE):
            continue
        rules = {b.id: merged_rules(b.monitor) for b in tbots}
        names = {b.id: b.name for b in tbots}
        # Handed over, nobody picked it up.
        for conv in db.scalars(
            select(ChatConversation).where(
                ChatConversation.bot_id.in_(list(rules)),
                ChatConversation.status == "waiting",
                ChatConversation.is_test.is_(False),
            )
        ):
            mins = rules[conv.bot_id]["waiting_minutes"]
            if conv.handoff_at and conv.handoff_at < now - timedelta(minutes=mins):
                waited = int((now - conv.handoff_at).total_seconds() // 60)
                raise_alert(
                    db,
                    tenant_id,
                    "waiting_too_long",
                    "critical" if waited >= mins * 3 else "warning",
                    f"{_who(conv)} has waited {waited} min for a person",
                    f"Chat with {names[conv.bot_id]}",
                    f"wait:{conv.id}",
                    bot_id=conv.bot_id,
                    conversation_id=conv.id,
                    data={"minutes": waited},
                )
                n += 1
        any_rules = list(rules.values())
        if any(r["volume_spike"] for r in any_rules):
            n += _volume(db, tenant_id, now)
        if any(r["service_failures"] for r in any_rules):
            n += _failures(db, tenant_id, now)
        if any(r["knowledge_gaps"] for r in any_rules):
            n += _gaps(db, tenant_id, list(rules), now)
    if n:
        db.flush()
    _summaries(db, settings)
    return n


def _volume(db: Session, tenant_id: uuid.UUID, now: Any) -> int:
    C = ChatConversation
    last_hour = db.scalar(
        select(func.count())
        .select_from(C)
        .where(
            C.tenant_id == tenant_id, C.is_test.is_(False), C.created_at >= now - timedelta(hours=1)
        )
    )
    week = db.scalar(
        select(func.count())
        .select_from(C)
        .where(
            C.tenant_id == tenant_id,
            C.is_test.is_(False),
            C.created_at >= now - timedelta(days=7),
            C.created_at < now - timedelta(hours=1),
        )
    )
    usual = (week or 0) / (7 * 24 - 1)
    if (last_hour or 0) >= 10 and (last_hour or 0) >= 3 * max(usual, 1):
        raise_alert(
            db,
            tenant_id,
            "volume_spike",
            "warning",
            f"{last_hour} chats in the last hour (usually about {usual:.0f})",
            "Something may be wrong for many customers at once: check recent chats.",
            f"spike:{now:%Y%m%d%H}",
            data={"last_hour": last_hour, "usual": usual},
        )
        return 1
    return 0


def _failures(db: Session, tenant_id: uuid.UUID, now: Any) -> int:
    S = CustomerService
    rows = list(
        db.scalars(
            select(S).where(
                S.tenant_id == tenant_id,
                S.status.in_(("failed", "suspended")),
                S.updated_at >= now - timedelta(days=1),
            )
        )
    )
    for s in rows:
        raise_alert(
            db,
            tenant_id,
            "service_failed",
            "critical",
            f"An eSIM is {s.status}: {s.plan_name}",
            s.status_note or "The customer may contact support.",
            f"svc:{s.id}:{s.status}",
            data={"service_id": s.id, "customer_id": s.customer_id},
        )
    return len(rows)


def _gaps(db: Session, tenant_id: uuid.UUID, bot_ids: list[str], now: Any) -> int:
    """The same unanswered question (by its words) from 3+ chats today."""
    M, C = ChatMessage, ChatConversation
    bot_rows = db.execute(
        select(M.conversation_id, M.seq)
        .join(C, C.id == M.conversation_id)
        .where(
            C.bot_id.in_(bot_ids),
            C.is_test.is_(False),
            M.role == "bot",
            M.created_at >= now - timedelta(days=1),
        )
    ).all()
    if not bot_rows:
        return 0
    asked: Counter[str] = Counter()
    examples: dict[str, str] = {}
    for conv_id, seq in bot_rows:
        bm = db.scalar(select(M).where(M.conversation_id == conv_id, M.seq == seq))
        if bm is None or (bm.meta or {}).get("answered", True):
            continue
        q = db.scalar(
            select(M)
            .where(M.conversation_id == conv_id, M.seq < seq, M.role == "visitor")
            .order_by(M.seq.desc())
        )
        if q is None:
            continue
        key = " ".join(sorted(set(sb.terms(q.body)))[:6])
        if key:
            asked[key] += 1
            examples.setdefault(key, q.body[:200])
    n = 0
    for key, count in asked.items():
        if count >= 3:
            raise_alert(
                db,
                tenant_id,
                "knowledge_gap",
                "info",
                f"{count} visitors asked something the bot can't answer",
                f'For example: "{examples[key]}". Add an article or an automated answer.',
                f"gap:{key}"[:120],
                data={"question": examples[key], "count": count},
            )
            n += 1
    return n


def summarize(db: Session, settings: Settings, conv: ChatConversation) -> str | None:
    """Two or three sentences on what the visitor wanted, how it went and what to do (AI)."""
    bot = db.get(ChatBot, conv.bot_id)
    if bot is None or not sb.ai_allowed(db, bot.tenant_id):
        return None
    access = sb.ai_key_for(db, settings, bot.tenant_id)
    if not access.key:
        return None
    rows = list(
        db.scalars(
            select(ChatMessage)
            .where(ChatMessage.conversation_id == conv.id)
            .order_by(ChatMessage.seq)
            .limit(60)
        )
    )
    transcript = "\n".join(f"{m.role.upper()}: {m.body[:600]}" for m in rows)
    client = sb.client_factory(access.key)
    resp = client.beta.messages.create(
        model=sb.merged_behaviour(bot.behaviour)["model"] or access.model,
        max_tokens=1000,
        system="You review customer-service chats for a travel eSIM shop. In at most three "
        "short sentences, in English: what the customer needed, whether it was solved, and the "
        "one thing the team should do next. No preamble.",
        messages=[{"role": "user", "content": transcript or "(empty chat)"}],
        output_config={"effort": "low"},
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",
    )
    if resp.stop_reason == "refusal":
        return None
    out = "".join(b.text for b in resp.content if b.type == "text").strip()
    conv.summary = out or None
    return conv.summary


def _summaries(db: Session, settings: Settings, limit: int = 5) -> None:
    """Summaries for chats behind open alerts (a few per round)."""
    q = (
        select(ChatConversation)
        .join(ServiceAlert, ServiceAlert.conversation_id == ChatConversation.id)
        .where(ServiceAlert.status == "open", ChatConversation.summary.is_(None))
        .distinct()
        .limit(limit)
    )
    for conv in db.scalars(q):
        bot = db.get(ChatBot, conv.bot_id)
        if bot is None or not merged_rules(bot.monitor)["ai_summaries"]:
            continue
        try:
            summarize(db, settings, conv)
        except Exception as e:
            log.warning("Chat summary failed: %s", e)
            return


class Worker:
    """Runs the monitor every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="service-monitor", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.tick()
            except Exception:
                log.exception("Service monitor round failed")

    def tick(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                run(db, self.settings)
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})
