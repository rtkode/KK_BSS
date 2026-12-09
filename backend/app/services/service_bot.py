"""The chatbot: settings with their defaults, the answer engine and the AI (Claude) connection.

How a visitor's message is answered, in order:

1. A request for a person ("talk to an agent") hands the chat over (when the bot allows it).
2. Chatbot automations (services/service_flow): a flow the chat is in follows the visitor's
   answer; a flow whose trigger phrase or menu button the visitor used starts.
   Automated answers: the account's fixed replies to set phrases or words.
3. Small talk: hello, thanks, goodbye.
4. AI, when it is on for the bot and an API key is set (see ai_key_for): Claude answers with the
   bot's persona and instructions, and looks things up with tools that only reach this account's
   data: the knowledge base, the live catalogue, and the verified customer's eSIMs and orders.
5. Without AI (or if the AI call fails): the customer's own eSIMs and orders when they ask (and
   have proved who they are), plans for a country named in the message, the knowledge base.
6. Otherwise the fallback message, offering a person; the question counts as unanswered and the
   monitoring agent watches for those.
"""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import json
import logging
import math
import re
import secrets
import unicodedata
import uuid
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.models import (
    Branding,
    CannedAnswer,
    ChatBot,
    ChatConversation,
    ChatMessage,
    Customer,
    GeoCountry,
    KnowledgeArticle,
    ServiceAiSettings,
    Storefront,
    StoreOrder,
    Tenant,
)
from app.models.base import utcnow
from app.services import storefronts
from app.services.tenancy import ancestor_ids
from app.services.tenants import module_enabled

log = logging.getLogger("app.service")

MODULE = "service"
DEFAULT_MODEL = "claude-opus-5-5"
MODELS = ("claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2")
LANGUAGES = ("en", "es")
EFFORTS = ("low", "medium", "high")

APPEARANCE: dict[str, Any] = {
    "primary_color": "#4F46E5",
    "text_on_primary": "#FFFFFF",
    "background": "#FFFFFF",
    "bot_bubble": "#F1F5F9",
    "theme": "light",  # light | dark | auto (follows the visitor's device)
    "position": "right",  # right | left
    "offset_x": 20,
    "offset_y": 20,
    "launcher_icon": "chat",  # chat | bot | help | sparkle | headset
    "launcher_style": "circle",  # circle | pill
    "launcher_label": "",
    "header_style": "gradient",  # gradient | solid | minimal
    "bubble_style": "rounded",  # rounded | square
    "font": "system",  # system | inherit (the page's font)
    "radius": 18,
    "width": 380,
    "height": 620,
    "avatar_file": None,
    "show_logo": True,
    "show_branding": True,
    "sound": True,
    "open_on_load": False,
    # Seconds on a page before the greeting pops up next to the launcher (0: never).
    "proactive_delay": 0,
    "mobile_fullscreen": True,
}
COLOR_KEYS = ("primary_color", "text_on_primary", "background", "bot_bubble")
CHOICES = {
    "theme": ("light", "dark", "auto"),
    "position": ("right", "left"),
    "launcher_icon": ("chat", "bot", "help", "sparkle", "headset"),
    "launcher_style": ("circle", "pill"),
    "header_style": ("gradient", "solid", "minimal"),
    "bubble_style": ("rounded", "square"),
    "font": ("system", "inherit"),
}
RANGES = {
    "offset_x": (0, 200),
    "offset_y": (0, 200),
    "radius": (0, 32),
    "width": (300, 520),
    "height": (420, 820),
    "proactive_delay": (0, 600),
}

BEHAVIOUR: dict[str, Any] = {
    "ai_enabled": True,
    "model": "",  # empty: the account's default model, else claude-opus-5-5
    "effort": "low",
    "persona": "friendly",  # friendly | professional | concise | playful
    "instructions": "",
    "use_answers": True,
    "use_flows": True,  # follow the account's chatbot automations (services/service_flow)
    "use_knowledge": True,
    "use_catalogue": True,
    "use_customer_data": True,
    "handoff_enabled": True,
    "handoff_words": [],
    "office_hours": {
        "enabled": False,
        "timezone": "UTC",
        "days": [0, 1, 2, 3, 4],
        "start": "09:00",
        "end": "18:00",
    },
    "prechat": "off",  # off | optional | required: ask for name and email first
    "verify_customers": True,
    # A verified customer picks an eSIM and a problem; the bot tries the fixes and, if none
    # works, raises a complaint with their permission (services/service_care).
    "solve_esim_issues": True,
    "max_words": 120,
    "show_sources": True,
    "show_plan_cards": True,
    "csat": True,
    "store_url": "",
    "auto_close_minutes": 30,
}
PERSONAS = ("friendly", "professional", "concise", "playful")
PRECHAT = ("off", "optional", "required")

TEXTS: dict[str, dict[str, Any]] = {
    "en": {
        "title": "Customer support",
        "subtitle": "We usually reply in a few minutes",
        "greeting": "Hi there! 👋 How can I help you today?",
        "proactive": "Need help choosing an eSIM? Ask me!",
        "placeholder": "Type your message…",
        "fallback": "I'm not sure about that one. Could you put it another way, or shall I "
        "get a person to help?",
        "handoff": "I'm getting a person from our team to help you. They'll be with you shortly.",
        "offline": "Our team is offline right now. Leave your email and question, and we'll "
        "reply as soon as we're back.",
        "starters": ["Which eSIM do I need?", "How do I install my eSIM?", "Where is my order?"],
    },
    "es": {
        "title": "Atención al cliente",
        "subtitle": "Solemos responder en pocos minutos",
        "greeting": "¡Hola! 👋 ¿En qué te puedo ayudar hoy?",
        "proactive": "¿Necesitas ayuda para elegir tu eSIM? ¡Pregúntame!",
        "placeholder": "Escribe tu mensaje…",
        "fallback": "No estoy seguro de eso. ¿Puedes decirlo de otra forma, o prefieres que te "
        "atienda una persona?",
        "handoff": "Estoy avisando a una persona de nuestro equipo. Te atenderá en breve.",
        "offline": "Nuestro equipo no está disponible ahora. Déjanos tu correo y tu pregunta y "
        "te responderemos en cuanto volvamos.",
        "starters": ["¿Qué eSIM necesito?", "¿Cómo instalo mi eSIM?", "¿Dónde está mi pedido?"],
    },
}
TEXT_KEYS = tuple(TEXTS["en"].keys())

# What the bot says by itself (not set per bot).
SAY: dict[str, dict[str, str]] = {
    "en": {
        "hello": "Hello! How can I help you today?",
        "thanks": "You're welcome! Is there anything else I can help with?",
        "bye": "Thanks for chatting with us. Have a great day!",
        "plans_for": "Here are our plans for {country}:",
        "plans_from": "We have plans for {count} destinations. Popular ones:",
        "no_plans": "Sorry, we don't have a plan for {country} at the moment.",
        "verify": "To look at your eSIMs and orders I first need to check it's you. What's the "
        "email address you used to buy?",
        "code_sent": "I've sent a 6-digit code to {email}. Please type it here.",
        "code_ok": "Thanks, {name}, you're verified.",
        "code_bad": "That code isn't right. Please try again, or ask for a new one.",
        "no_services": "I can't find any eSIMs on your account yet.",
        "services": "Here's what I can see on your account:",
        "talk_to_person": "Talk to a person",
        "see_plans": "See plans",
        "my_esim": "My eSIM",
        "knowledge_more": "Read more",
        "waiting": "You're in the queue. A person will reply here shortly.",
        "agent_joined": "{name} joined the chat.",
        "closed": "This chat was closed. Write again any time to start a new one.",
        "ai_off_handoff": "No one from our team is available right now.",
        "raise_ticket": "Raise a complaint",
        "ticket_email": "I'll open a support ticket so our team can look into it. What email"
        " address should we use to keep you updated?",
        "ticket_opened": "I've opened ticket **{number}** ({category}). Our team will reply by"
        " email to {email}, usually within {hours}. You can follow it or add details here:"
        " [view your ticket]({url})",
        "ticket_existing": "You already have an open ticket, **{number}**. I've added your"
        " message to it. [View your ticket]({url})",
    },
    "es": {
        "hello": "¡Hola! ¿En qué te puedo ayudar hoy?",
        "thanks": "¡De nada! ¿Te puedo ayudar en algo más?",
        "bye": "Gracias por escribirnos. ¡Que tengas un buen día!",
        "plans_for": "Estos son nuestros planes para {country}:",
        "plans_from": "Tenemos planes para {count} destinos. Los más populares:",
        "no_plans": "Lo siento, ahora mismo no tenemos un plan para {country}.",
        "verify": "Para ver tus eSIM y pedidos primero tengo que comprobar que eres tú. ¿Con qué "
        "correo hiciste la compra?",
        "code_sent": "Te he enviado un código de 6 cifras a {email}. Escríbelo aquí.",
        "code_ok": "Gracias, {name}, ya estás verificado.",
        "code_bad": "Ese código no es correcto. Inténtalo de nuevo o pide uno nuevo.",
        "no_services": "Todavía no veo ninguna eSIM en tu cuenta.",
        "services": "Esto es lo que veo en tu cuenta:",
        "talk_to_person": "Hablar con una persona",
        "see_plans": "Ver planes",
        "my_esim": "Mi eSIM",
        "knowledge_more": "Leer más",
        "waiting": "Estás en la cola. Una persona te responderá aquí en breve.",
        "agent_joined": "{name} se ha unido al chat.",
        "closed": "Este chat se ha cerrado. Escribe cuando quieras para empezar otro.",
        "ai_off_handoff": "Ahora mismo no hay nadie de nuestro equipo disponible.",
        "raise_ticket": "Poner una reclamación",
        "ticket_email": "Voy a abrir un ticket de soporte para que nuestro equipo lo revise. ¿A"
        " qué correo te escribimos con las novedades?",
        "ticket_opened": "He abierto el ticket **{number}** ({category}). Nuestro equipo te"
        " responderá por correo a {email}, normalmente en {hours}. Puedes seguirlo o añadir"
        " detalles aquí: [ver tu ticket]({url})",
        "ticket_existing": "Ya tienes un ticket abierto, **{number}**. He añadido tu mensaje."
        " [Ver tu ticket]({url})",
    },
}

STATUS_WORDS = {
    "en": {
        "pending_kyc": "waiting for the ID check",
        "awaiting_stock": "being prepared",
        "ready": "ready to install",
        "active": "active",
        "expired": "expired",
        "suspended": "suspended",
        "failed": "failed",
        "cancelled": "cancelled",
    },
    "es": {
        "pending_kyc": "pendiente de verificación",
        "awaiting_stock": "en preparación",
        "ready": "lista para instalar",
        "active": "activa",
        "expired": "caducada",
        "suspended": "suspendida",
        "failed": "fallida",
        "cancelled": "cancelada",
    },
}


# ================================================================ settings


def _clean_color(v: Any, default: str) -> str:
    return v.upper() if isinstance(v, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", v) else default


def merged_appearance(raw: dict[str, Any] | None) -> dict[str, Any]:
    out = dict(APPEARANCE)
    for k, v in (raw or {}).items():
        if k not in APPEARANCE:
            continue
        if k in COLOR_KEYS:
            out[k] = _clean_color(v, APPEARANCE[k])
        elif k in CHOICES:
            out[k] = v if v in CHOICES[k] else APPEARANCE[k]
        elif k in RANGES:
            lo, hi = RANGES[k]
            try:
                out[k] = max(lo, min(hi, int(v)))
            except (TypeError, ValueError):
                out[k] = APPEARANCE[k]
        elif isinstance(APPEARANCE[k], bool):
            out[k] = bool(v)
        elif k == "launcher_label":
            out[k] = str(v or "")[:30]
        elif k == "avatar_file":
            out[k] = v if isinstance(v, str) and len(v) < 100 else None
    return out


def merged_behaviour(raw: dict[str, Any] | None) -> dict[str, Any]:
    out: dict[str, Any] = json.loads(json.dumps(BEHAVIOUR))
    raw = raw or {}
    for k in (
        "ai_enabled",
        "use_answers",
        "use_flows",
        "use_knowledge",
        "use_catalogue",
        "use_customer_data",
        "handoff_enabled",
        "verify_customers",
        "solve_esim_issues",
        "show_sources",
        "show_plan_cards",
        "csat",
    ):
        if k in raw:
            out[k] = bool(raw[k])
    if raw.get("model") in MODELS or raw.get("model") == "":
        out["model"] = raw["model"]
    if raw.get("effort") in EFFORTS:
        out["effort"] = raw["effort"]
    if raw.get("persona") in PERSONAS:
        out["persona"] = raw["persona"]
    if raw.get("prechat") in PRECHAT:
        out["prechat"] = raw["prechat"]
    if isinstance(raw.get("instructions"), str):
        out["instructions"] = raw["instructions"][:4000]
    if isinstance(raw.get("store_url"), str):
        url = raw["store_url"].strip()[:500]
        out["store_url"] = url if not url or url.startswith(("https://", "http://")) else ""
    if isinstance(raw.get("handoff_words"), list):
        out["handoff_words"] = [
            str(w).strip()[:60] for w in raw["handoff_words"] if str(w).strip()
        ][:30]
    for k, lo, hi in (("max_words", 30, 400), ("auto_close_minutes", 5, 1440)):
        if k in raw:
            with contextlib.suppress(TypeError, ValueError):
                out[k] = max(lo, min(hi, int(raw[k])))
    oh = raw.get("office_hours")
    if isinstance(oh, dict):
        o = out["office_hours"]
        o["enabled"] = bool(oh.get("enabled", o["enabled"]))
        tz = str(oh.get("timezone") or "UTC")
        try:
            ZoneInfo(tz)
            o["timezone"] = tz
        except Exception:
            o["timezone"] = "UTC"
        days = oh.get("days")
        if isinstance(days, list):
            o["days"] = sorted({int(d) for d in days if str(d).isdigit() and 0 <= int(d) <= 6})
        for k in ("start", "end"):
            v = oh.get(k)
            if isinstance(v, str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", v):
                o[k] = v
    return out


def merged_texts(raw: dict[str, Any] | None, languages: list[str]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for lang in languages or ["en"]:
        base = dict(TEXTS.get(lang, TEXTS["en"]))
        mine = (raw or {}).get(lang) or {}
        for k in TEXT_KEYS:
            v = mine.get(k)
            if k == "starters":
                if isinstance(v, list):
                    base[k] = [str(s).strip()[:80] for s in v if str(s).strip()][:6]
            elif isinstance(v, str) and v.strip():
                base[k] = v.strip()[:600]
        out[lang] = base
    return out


def bot_languages(bot: ChatBot) -> list[str]:
    langs = [x for x in (bot.languages or []) if x in LANGUAGES]
    if bot.default_language not in langs:
        langs.insert(0, bot.default_language if bot.default_language in LANGUAGES else "en")
    return langs


def new_public_key() -> str:
    return "kkc_" + secrets.token_urlsafe(18)


def _crypto(settings: Settings, purpose: str) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), purpose)


def set_identity_secret(settings: Settings, bot: ChatBot) -> str:
    secret = secrets.token_hex(24)
    bot.identity_secret_enc = _crypto(settings, "service-identity").encrypt(secret)
    return secret


def identity_secret(settings: Settings, bot: ChatBot) -> str | None:
    if not bot.identity_secret_enc:
        return None
    return _crypto(settings, "service-identity").decrypt(bot.identity_secret_enc)


def check_signed_email(settings: Settings, bot: ChatBot, email: str, signature: str) -> bool:
    secret = identity_secret(settings, bot)
    if not secret or not signature:
        return False
    want = hmac.new(secret.encode(), email.strip().lower().encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, signature.strip().lower())


def preview_token(settings: Settings, bot_id: str) -> str:
    """Lets the admin's preview chat with a bot that isn't live yet."""
    key = settings.app_secret_key.get_secret_value().encode()
    return hmac.new(key, f"service-preview:{bot_id}".encode(), hashlib.sha256).hexdigest()[:32]


def check_preview(settings: Settings, bot_id: str, token: str | None) -> bool:
    return bool(token) and hmac.compare_digest(preview_token(settings, bot_id), token or "")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def in_office_hours(beh: dict[str, Any], now: datetime | None = None) -> bool:
    oh = beh["office_hours"]
    if not oh["enabled"]:
        return True
    local = (now or utcnow()).astimezone(ZoneInfo(oh["timezone"]))
    if local.weekday() not in oh["days"]:
        return False
    return bool(oh["start"] <= local.strftime("%H:%M") < oh["end"])


# ================================================================ AI key


def ai_crypto(settings: Settings) -> Encryptor:
    return _crypto(settings, "service-ai")


@dataclass
class AiAccess:
    key: str | None
    model: str
    source: str  # own | above | server | none


def ai_key_for(db: Session, settings: Settings, tenant_id: uuid.UUID) -> AiAccess:
    """The account's own key, else the nearest account above that shares one, else the
    server's ANTHROPIC_API_KEY."""
    chain = [tenant_id, *ancestor_ids(db, tenant_id)]
    model = ""
    for i, tid in enumerate(chain):
        row = db.get(ServiceAiSettings, tid)
        if row is None:
            continue
        model = model or (row.model or "")
        if row.api_key_enc and (i == 0 or row.share_below):
            try:
                key = ai_crypto(settings).decrypt(row.api_key_enc)
            except Exception:  # a key saved under an old secret: skip it
                log.warning("service: cannot decrypt the AI key of account %s", tid)
                continue
            return AiAccess(key, model or DEFAULT_MODEL, "own" if i == 0 else "above")
    server = settings.anthropic_api_key.get_secret_value() if settings.anthropic_api_key else None
    return AiAccess(server, model or DEFAULT_MODEL, "server" if server else "none")


def ai_allowed(db: Session, tenant_id: uuid.UUID) -> bool:
    return module_enabled(db, tenant_id, MODULE, "service.ai")


# Tests swap this for a fake client: (api_key) -> object with .beta.messages.create(**kw)
def _anthropic_client(api_key: str) -> Any:
    import anthropic

    return anthropic.Anthropic(api_key=api_key, timeout=45.0, max_retries=1)


client_factory: Callable[[str], Any] = _anthropic_client


# ================================================================ text helpers

STOP = set(
    [
        "a",
        "an",
        "the",
        "and",
        "or",
        "but",
        "if",
        "of",
        "to",
        "in",
        "on",
        "at",
        "for",
        "with",
        "by",
        "from",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "am",
        "do",
        "does",
        "did",
        "i",
        "you",
        "we",
        "they",
        "he",
        "she",
        "it",
        "my",
        "your",
        "our",
        "their",
        "me",
        "us",
        "them",
        "this",
        "that",
        "these",
        "those",
        "what",
        "which",
        "who",
        "how",
        "when",
        "where",
        "why",
        "can",
        "could",
        "would",
        "should",
        "will",
        "shall",
        "may",
        "might",
        "must",
        "have",
        "has",
        "had",
        "not",
        "no",
        "yes",
        "please",
        "hi",
        "hello",
        "thanks",
        "thank",
        "there",
        "here",
        "about",
        "as",
        "so",
        "than",
        "too",
        "very",
        "just",
        "also",
        "any",
        "some",
        "get",
        "got",
        "el",
        "la",
        "los",
        "las",
        "un",
        "una",
        "unos",
        "unas",
        "y",
        "o",
        "pero",
        "si",
        "de",
        "del",
        "al",
        "en",
        "con",
        "por",
        "para",
        "es",
        "son",
        "era",
        "fue",
        "ser",
        "estar",
        "esta",
        "este",
        "estos",
        "estas",
        "ese",
        "esa",
        "eso",
        "que",
        "como",
        "cuando",
        "donde",
        "por",
        "que",
        "porque",
        "mi",
        "mis",
        "tu",
        "tus",
        "su",
        "sus",
        "me",
        "te",
        "se",
        "nos",
        "le",
        "les",
        "lo",
        "hay",
        "hola",
        "gracias",
        "favor",
        "muy",
        "mas",
        "más",
        "ya",
        "tambien",
        "también",
    ]
)


def fold(text: str) -> str:
    """Lower case, no accents."""
    text = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in text if not unicodedata.combining(ch)).lower()


def words(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]+", fold(text)) if len(w) > 1 and w not in STOP]


def stem(w: str) -> str:
    for suf in ("ing", "es", "s"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            return w[: -len(suf)]
    return w


def terms(text: str) -> list[str]:
    return [stem(w) for w in words(text)]


SPANISH = set(
    [
        "hola",
        "gracias",
        "quiero",
        "necesito",
        "como",
        "donde",
        "cuando",
        "cuanto",
        "cuesta",
        "precio",
        "pedido",
        "tengo",
        "mi",
        "esta",
        "puedo",
        "para",
        "por",
        "favor",
        "que",
        "viaje",
        "datos",
        "ayuda",
        "tarjeta",
        "llegar",
        "comprar",
        "instalar",
    ]
)
ENGLISH = set(
    [
        "hello",
        "thanks",
        "want",
        "need",
        "how",
        "where",
        "when",
        "much",
        "cost",
        "price",
        "order",
        "have",
        "my",
        "is",
        "can",
        "for",
        "please",
        "what",
        "trip",
        "data",
        "help",
        "card",
        "arrive",
        "buy",
        "install",
        "the",
    ]
)


def detect_language(text: str, allowed: list[str], current: str) -> str:
    ws = set(re.findall(r"[a-z]+", fold(text)))
    es, en = len(ws & SPANISH), len(ws & ENGLISH)
    if "¿" in text or "¡" in text or "ñ" in text:
        es += 2
    if es > en and es >= 2 and "es" in allowed:
        return "es"
    if en > es and en >= 2 and "en" in allowed:
        return "en"
    return current


POS = set(
    [
        "thanks",
        "thank",
        "great",
        "good",
        "perfect",
        "excellent",
        "awesome",
        "love",
        "helpful",
        "amazing",
        "happy",
        "nice",
        "works",
        "solved",
        "fantastic",
        "gracias",
        "genial",
        "perfecto",
        "excelente",
        "bien",
        "bueno",
        "util",
        "encanta",
        "feliz",
    ]
)
NEG = set(
    [
        "bad",
        "terrible",
        "awful",
        "useless",
        "angry",
        "worst",
        "hate",
        "broken",
        "scam",
        "fraud",
        "refund",
        "wrong",
        "never",
        "cancel",
        "complaint",
        "ridiculous",
        "disappointed",
        "annoyed",
        "frustrated",
        "waste",
        "slow",
        "problem",
        "issue",
        "fail",
        "failed",
        "stolen",
        "lawyer",
        "unacceptable",
        "horrible",
        "malo",
        "terrible",
        "inutil",
        "enfadado",
        "peor",
        "odio",
        "estafa",
        "fraude",
        "reembolso",
        "nunca",
        "cancelar",
        "queja",
        "ridiculo",
        "decepcionado",
        "molesto",
        "problema",
        "fallo",
        "robado",
        "abogado",
        "inaceptable",
        "horrible",
    ]
)
INTENSIFIERS = ("!!", "???", "wtf", "asap")


def sentiment(text: str) -> float:
    """A rough mood score of one message, -1 (angry) .. 1 (happy)."""
    ws = re.findall(r"[a-z]+", fold(text))
    if not ws:
        return 0.0
    pos = sum(1 for w in ws if w in POS)
    neg: float = sum(1 for w in ws if w in NEG)
    neg += sum(
        1
        for w in ("not working", "doesn't work", "does not work", "no funciona")
        if w in fold(text)
    )
    caps = sum(1 for w in re.findall(r"[A-Z]{4,}", text or ""))
    neg += min(2, caps) * 0.5 + sum(0.5 for i in INTENSIFIERS if i in (text or "").lower())
    if pos == neg == 0:
        return 0.0
    return max(-1.0, min(1.0, (pos - neg) / max(2.0, pos + neg)))


# ================================================================ knowledge search


@dataclass
class Hit:
    article: KnowledgeArticle
    score: float
    snippet: str


def articles_for(db: Session, bot: ChatBot, language: str | None = None) -> list[KnowledgeArticle]:
    q = select(KnowledgeArticle).where(
        KnowledgeArticle.tenant_id == bot.tenant_id,
        KnowledgeArticle.published.is_(True),
        or_(KnowledgeArticle.bot_id.is_(None), KnowledgeArticle.bot_id == bot.id),
    )
    rows = list(db.scalars(q))
    if language:
        same = [a for a in rows if a.language in (None, "", language)]
        rows = same or rows
    return rows


def _best_paragraph(body: str, qt: set[str]) -> str:
    paras = [p.strip() for p in re.split(r"\n\s*\n", body or "") if p.strip()] or [body or ""]
    best = max(paras, key=lambda p: len(qt & set(terms(p))))
    return best if len(best) <= 700 else best[:700].rsplit(" ", 1)[0] + "…"


def search_knowledge(rows: list[KnowledgeArticle], query: str, limit: int = 3) -> list[Hit]:
    """BM25-like scoring over title (x3), tags (x2), category and body."""
    qt = terms(query)
    if not qt or not rows:
        return []
    docs = []
    for a in rows:
        tf: Counter[str] = Counter()
        for w in terms(a.title):
            tf[w] += 3
        for tag in a.tags or []:
            for w in terms(tag):
                tf[w] += 2
        for w in terms(a.category or ""):
            tf[w] += 1
        body = terms(a.body)
        tf.update(body)
        docs.append((a, tf, len(body) + 1))
    n = len(docs)
    avg = sum(d[2] for d in docs) / n
    df = Counter(w for _, tf, _ in docs for w in set(tf))
    out = []
    for a, tf, length in docs:
        s = 0.0
        for w in set(qt):
            if w not in tf:
                continue
            idf = math.log(1 + (n - df[w] + 0.5) / (df[w] + 0.5))
            f = tf[w]
            s += idf * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * length / avg))
        coverage = len({w for w in qt if w in tf}) / len(set(qt))
        s *= 0.5 + coverage
        if s > 0:
            out.append(Hit(a, s, _best_paragraph(a.body, set(qt))))
    out.sort(key=lambda h: -h.score)
    return out[:limit]


# ================================================================ catalogue and account


def store_link(db: Session, settings: Settings, bot: ChatBot, fallback: str) -> str | None:
    beh = merged_behaviour(bot.behaviour)
    if beh["store_url"]:
        return str(beh["store_url"])
    sf = db.get(Storefront, bot.tenant_id)
    tenant = db.get(Tenant, bot.tenant_id)
    if sf is None or tenant is None:
        return None
    return storefronts.addresses(settings, storefronts.Shop(sf, tenant), fallback)[0]


def country_names(db: Session) -> dict[str, GeoCountry]:
    """Folded country names (English, plus common Spanish forms) -> country."""
    out: dict[str, GeoCountry] = {}
    for g in db.scalars(select(GeoCountry)):
        out[fold(g.name)] = g
        for alt in ES_NAMES.get(g.iso2, ()):
            out[alt] = g
    return out


ES_NAMES = {
    "ES": ("espana",),
    "US": ("estados unidos", "usa", "eeuu"),
    "GB": ("reino unido", "uk", "inglaterra"),
    "FR": ("francia",),
    "DE": ("alemania",),
    "IT": ("italia",),
    "JP": ("japon",),
    "MX": ("mexico",),
    "BR": ("brasil",),
    "TH": ("tailandia",),
    "TR": ("turquia",),
    "CN": ("china",),
    "PT": ("portugal",),
    "NL": ("paises bajos", "holanda"),
    "CA": ("canada",),
    "MA": ("marruecos",),
    "GR": ("grecia",),
    "CH": ("suiza",),
    "AE": ("emiratos", "dubai"),
}


def find_country(db: Session, text: str) -> GeoCountry | None:
    t = f" {fold(text)} "
    t = re.sub(r"[^a-z0-9 ]", " ", t)
    names = country_names(db)
    for name in sorted(names, key=len, reverse=True):
        if len(name) >= 4 and f" {name} " in t:
            return names[name]
        if len(name) in (2, 3) and name in ("usa", "uk", "eeuu") and f" {name} " in t:
            return names[name]
    return None


def plan_card(o: storefronts.Offer, currency: str | None, link: str | None) -> dict[str, Any]:
    p = storefronts.plan_out(o, currency)
    return {
        "type": "plan",
        "id": p["id"],
        "title": p["name"],
        "subtitle": p["catalogue_name"],
        "data": p["data"],
        "days": p["validity_days"],
        "price": p["price"],
        "currency": currency,
        "voice": p["voice_minutes"],
        "sms": p["sms_count"],
        "countries": p["countries"],
        "url": link,
    }


def plans_for(
    db: Session, tenant_id: uuid.UUID, iso2: str, link: str | None, limit: int = 6
) -> list[dict[str, Any]]:
    shelf = storefronts.Shelf.load(db, tenant_id)
    return [plan_card(o, shelf.currency, link) for o in shelf.for_country(iso2)[:limit]]


def top_destinations(
    db: Session, tenant_id: uuid.UUID, limit: int = 8
) -> tuple[int, list[dict[str, Any]]]:
    shelf = storefronts.Shelf.load(db, tenant_id)
    rows = storefronts.destinations(shelf)
    rows.sort(key=lambda r: (not r["popular"], r["from_price"] or 0))
    return len(rows), rows[:limit]


def account_summary(db: Session, customer: Customer, lang: str) -> list[dict[str, Any]]:
    out = []
    for s in sorted(customer.services, key=lambda s: s.created_at, reverse=True)[:6]:
        used = float(s.data_used_mb) if s.data_used_mb is not None else None
        total = float(s.data_mb) if s.data_mb is not None else None
        days = max(0, (s.expires_at - utcnow()).days) if s.expires_at else None
        out.append(
            {
                "type": "service",
                "id": s.id,
                "title": s.plan_name,
                "status": s.status,
                "status_text": STATUS_WORDS[lang].get(s.status, s.status),
                "iccid": f"…{s.iccid[-6:]}" if s.iccid else None,
                "data_mb": total,
                "data_used_mb": used,
                "days_left": days,
                "expires_at": s.expires_at.isoformat() if s.expires_at else None,
            }
        )
    return out


def recent_orders(db: Session, customer: Customer, limit: int = 5) -> list[dict[str, Any]]:
    rows = db.scalars(
        select(StoreOrder)
        .where(
            StoreOrder.tenant_id == customer.tenant_id,
            or_(StoreOrder.customer_id == customer.id, StoreOrder.email == customer.email),
        )
        .order_by(StoreOrder.created_at.desc())
        .limit(limit)
    )
    return [
        {
            "number": o.number,
            "status": o.status,
            "plan": o.plan_name,
            "total": float(o.total) if o.total is not None else None,
            "currency": o.currency,
            "date": o.created_at.date().isoformat() if o.created_at else None,
        }
        for o in rows
    ]


ACCOUNT_WORDS = re.compile(
    r"\b(my (e-?sim|order|plan|data|account|purchase|balance|usage)|order status|where is my|"
    r"data (left|remaining|used)|how much data|mi (e-?sim|pedido|plan|cuenta|compra)|"
    r"mis datos|cuantos datos|donde esta mi|estado de mi)\b"
)
TROUBLE = re.compile(
    r"\b(not working|doesn'?t work|does not work|isn'?t working|no (signal|data|internet|service)|"
    r"problem|issue|error|can'?t connect|no funciona|problema|sin (senal|datos|internet))\b"
)
PLAN_WORDS = re.compile(
    r"\b(plans?|e-?sims?|price|prices|cost|costs|bundle|packages?|destinations?|countries|"
    r"planes|precios?|cuesta|paquetes?|destinos?|paises)\b"
)
HANDOFF_WORDS = re.compile(
    r"\b(human|real person|a person|agent|representative|operator|someone|talk to (a|an|some)|"
    r"speak to|live chat|customer service|persona|agente|humano|operador|hablar con)\b"
)
TICKET_WORDS = re.compile(
    r"\b(complain|complaint|complaints|raise a ticket|open a ticket|create a ticket|lodge|"
    r"file a complaint|report a problem|support ticket|make a complaint|queja|quejarme|reclamo|"
    r"reclamacion|reclamar|abrir un ticket|incidencia|poner una reclamacion)\b"
)
HELLO = re.compile(
    r"^\s*(hi|hello|hey|hola|buenas|good (morning|afternoon|evening)|"
    r"buenos dias|buenas tardes)\b[\s!.,]*$"
)
THANKS = re.compile(
    r"^\s*(thanks?|thank you|thx|cheers|gracias|muchas gracias|perfect|ok"
    r"( thanks?)?|great|perfecto|genial)[\s!.,]*$"
)
BYE = re.compile(r"^\s*(bye|goodbye|see you|adios|adiós|hasta luego|chao)[\s!.,]*$")
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
CODE = re.compile(r"^\s*(\d[\s-]?){6}\s*$")


# ================================================================ conversation helpers


def add_message(
    db: Session,
    conv: ChatConversation,
    role: str,
    body: str,
    meta: dict[str, Any] | None = None,
    author: str | None = None,
    mood: float | None = None,
) -> ChatMessage:
    seq = (
        db.scalar(select(func.max(ChatMessage.seq)).where(ChatMessage.conversation_id == conv.id))
        or 0
    ) + 1
    m = ChatMessage(
        conversation_id=conv.id,
        seq=seq,
        role=role,
        body=body[:8000],
        meta=meta or {},
        author=author,
        sentiment=mood,
        created_at=utcnow(),
    )
    db.add(m)
    now = utcnow()
    conv.last_message_at = now
    conv.messages_count = (conv.messages_count or 0) + 1
    if role == "visitor":
        conv.last_visitor_at = now
        if conv.status in ("waiting", "agent"):
            conv.visitor_unread = (conv.visitor_unread or 0) + 1
    if role == "agent":
        conv.agent_unread = (conv.agent_unread or 0) + 1
    db.flush()
    return m


def message_out(m: ChatMessage) -> dict[str, Any]:
    meta = m.meta or {}
    return {
        "id": m.id,
        "seq": m.seq,
        "role": m.role,
        "body": m.body,
        "author": m.author,
        "at": m.created_at.isoformat(),
        "feedback": m.feedback,
        "quick_replies": meta.get("quick_replies") or [],
        "cards": meta.get("cards") or [],
        "sources": meta.get("sources") or [],
        "actions": meta.get("actions") or [],
    }


@dataclass
class Reply:
    body: str
    source: str
    intent: str | None = None
    confidence: float = 1.0
    quick_replies: list[str] = field(default_factory=list)
    cards: list[dict[str, Any]] = field(default_factory=list)
    sources: list[dict[str, Any]] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)
    handoff: bool = False
    answered: bool = True
    model: str | None = None
    answer_id: str | None = None
    article_ids: list[str] = field(default_factory=list)
    # A chatbot automation waiting on the visitor's answer: {"id", "node", "miss"}.
    flow: dict[str, Any] | None = None
    # The eSIM help the chat is in (services/service_care): {"step", ...}.
    care: dict[str, Any] | None = None


@dataclass
class Context:
    db: Session
    settings: Settings
    bot: ChatBot
    conv: ChatConversation
    beh: dict[str, Any]
    lang: str
    fallback_url: str
    # Set by the caller: emails a sign-in code to the visitor.
    send_code: Callable[[str], None] | None = None
    # Set by the caller: sends the ticket emails (services/support.Mail).
    ticket_mail: Any = None

    def say(self, key: str, **kw: Any) -> str:
        return SAY[self.lang][key].format(**kw)

    @property
    def texts(self) -> dict[str, Any]:
        return merged_texts(self.bot.texts, bot_languages(self.bot)).get(self.lang) or TEXTS["en"]

    def customer(self) -> Customer | None:
        if not self.conv.customer_id or not self.conv.verified_by:
            return None
        return self.db.get(Customer, self.conv.customer_id)

    def link(self) -> str | None:
        return store_link(self.db, self.settings, self.bot, self.fallback_url)


def agents_available(ctx: Context) -> bool:
    if not ctx.beh["handoff_enabled"]:
        return False
    if not module_enabled(ctx.db, ctx.bot.tenant_id, MODULE, "service.live"):
        return False
    if in_office_hours(ctx.beh):
        return True
    # Outside office hours a WhatsApp agent who says they're online still takes chats.
    from app.services import service_whatsapp

    return service_whatsapp.any_online(ctx.db, ctx.settings, ctx.bot)


def handoff_reply(ctx: Context) -> Reply:
    if not agents_available(ctx):
        qr = [ctx.say("raise_ticket")] if tickets_allowed(ctx) else []
        return Reply(
            ctx.texts["offline"],
            "handoff",
            "handoff",
            actions=["email"],
            answered=True,
            quick_replies=qr,
        )
    return Reply(ctx.texts["handoff"], "handoff", "handoff", handoff=True)


def match_answer(ctx: Context, text: str) -> CannedAnswer | None:
    rows = ctx.db.scalars(
        select(CannedAnswer)
        .where(
            CannedAnswer.tenant_id == ctx.bot.tenant_id,
            CannedAnswer.is_active.is_(True),
            or_(CannedAnswer.bot_id.is_(None), CannedAnswer.bot_id == ctx.bot.id),
        )
        .order_by(CannedAnswer.priority.desc(), CannedAnswer.created_at)
    )
    t = fold(text).strip(" ?!.¿¡")
    tw = set(words(text))
    for a in rows:
        if a.language and a.language != ctx.lang:
            continue
        for trig in a.triggers or []:
            ft = fold(trig).strip(" ?!.¿¡")
            if not ft:
                continue
            if a.match == "exact" and t == ft:
                return a
            if a.match == "contains" and re.search(rf"(^|\W){re.escape(ft)}($|\W)", t):
                return a
            if a.match == "keywords" and set(words(trig)) and set(words(trig)) <= tw:
                return a
    return None


def answer_reply(a: CannedAnswer) -> Reply:
    actions = []
    if a.action == "link" and a.link_url:
        actions.append("link")
    r = Reply(
        a.answer,
        "answer",
        f"answer:{a.name}",
        quick_replies=list(a.quick_replies or []),
        answer_id=a.id,
        actions=actions,
    )
    if a.action == "link" and a.link_url:
        r.sources = [{"title": a.link_label or a.link_url, "url": a.link_url}]
    if a.action == "handoff":
        r.handoff = True
    return r


def account_reply(ctx: Context) -> Reply:
    c = ctx.customer()
    if c is None:
        if not ctx.beh["verify_customers"]:
            return Reply(ctx.texts["fallback"], "fallback", "account", answered=False)
        ctx.conv.pending_email = None
        return Reply(ctx.say("verify"), "account", "verify", actions=["verify"])
    from app.services import service_care

    if service_care.enabled(ctx):
        r = service_care.start(ctx)
        if r is not None:
            return r
    rows = account_summary(ctx.db, c, ctx.lang)
    if not rows:
        return Reply(
            ctx.say("no_services"), "account", "account", quick_replies=[ctx.say("see_plans")]
        )
    return Reply(ctx.say("services"), "account", "account", cards=rows)


def catalogue_reply(ctx: Context, text: str) -> Reply | None:
    country = find_country(ctx.db, text)
    link = ctx.link()
    if country is not None:
        cards = plans_for(ctx.db, ctx.bot.tenant_id, country.iso2, link)
        if not cards:
            return Reply(
                ctx.say("no_plans", country=country.name),
                "catalogue",
                "plans",
                answered=True,
                quick_replies=[ctx.say("talk_to_person")],
            )
        return Reply(
            ctx.say("plans_for", country=country.name),
            "catalogue",
            "plans",
            cards=cards if ctx.beh["show_plan_cards"] else [],
        )
    if PLAN_WORDS.search(fold(text)):
        count, rows = top_destinations(ctx.db, ctx.bot.tenant_id)
        if not count:
            return None
        lines = [
            f"- **{r['name']}**"
            + (
                f" · from {r['from_price']:.2f} {r['currency'] or ''}".rstrip()
                if r["from_price"]
                else ""
            )
            for r in rows
        ]
        return Reply(
            ctx.say("plans_from", count=count) + "\n" + "\n".join(lines),
            "catalogue",
            "destinations",
            confidence=0.7,
        )
    return None


def knowledge_reply(ctx: Context, text: str) -> Reply | None:
    hits = search_knowledge(articles_for(ctx.db, ctx.bot, ctx.lang), text)
    if not hits or hits[0].score < 1.2:
        return None
    h = hits[0]
    sources = [
        {"title": x.article.title, "url": x.article.url, "id": x.article.id}
        for x in hits[:2]
        if x.score >= h.score * 0.6
    ]
    body = h.snippet
    if not body.lower().startswith(h.article.title.lower()[:20]):
        body = f"**{h.article.title}**\n\n{body}"
    return Reply(
        body,
        "knowledge",
        "knowledge",
        confidence=min(1.0, h.score / 5),
        sources=sources if ctx.beh["show_sources"] else [],
        article_ids=[str(x["id"]) for x in sources],
    )


def fallback_reply(ctx: Context) -> Reply:
    qr = [ctx.say("talk_to_person")] if ctx.beh["handoff_enabled"] else []
    if tickets_allowed(ctx):
        qr.append(ctx.say("raise_ticket"))
    return Reply(
        ctx.texts["fallback"], "fallback", "unknown", confidence=0, quick_replies=qr, answered=False
    )


def tickets_allowed(ctx: Context) -> bool:
    """The bot may open support tickets for its account."""
    from app.services import support

    if not ctx.beh.get("tickets", True):
        return False
    handler = support.handler_for(ctx.db, ctx.bot.tenant_id)
    return (
        support.tickets_on(ctx.db, handler)
        and support.settings_for(ctx.db, ctx.bot.tenant_id).chatbot_tickets
    )


def _open_ticket(ctx: Context, text: str) -> Reply:
    from app.models import SupportCategory, SupportTicket
    from app.models.support import OPEN_STATUSES
    from app.services import support

    conv = ctx.conv
    base = ctx.ticket_mail.base_url if ctx.ticket_mail else ctx.fallback_url
    existing = ctx.db.scalar(
        select(SupportTicket)
        .where(SupportTicket.conversation_id == conv.id, SupportTicket.status.in_(OPEN_STATUSES))
        .order_by(SupportTicket.created_at.desc())
    )
    if existing is not None:
        if not TICKET_WORDS.search(fold(text)) and text.strip() != ctx.say("raise_ticket"):
            support.customer_message(ctx.db, existing, text)
        url = support.ticket_url(existing, base)
        return Reply(
            ctx.say("ticket_existing", number=existing.number, url=url), "ticket", "ticket_existing"
        )
    t = support.from_chat(ctx.db, conv, text, mail=ctx.ticket_mail)
    c = ctx.db.get(SupportCategory, t.category_id) if t.category_id else None
    mins = c.resolve_minutes if c else 1440
    hours = f"{max(1, round(mins / 60))} h" if mins < 2880 else f"{round(mins / 1440)} days"
    conv.tags = sorted({*(conv.tags or []), "ticket"})
    r = Reply(
        ctx.say(
            "ticket_opened",
            number=t.number,
            category=c.name if c else t.kind,
            email=t.customer_email,
            hours=hours,
            url=support.ticket_url(t, base),
        ),
        "ticket",
        "ticket_opened",
    )
    r.sources = [{"type": "ticket", "id": t.id, "title": t.number}]
    return r


def ticket_step(ctx: Context, text: str) -> Reply | None:
    """The visitor wants to complain: open a ticket (asking for an email first if needed)."""
    ft = fold(text)
    asked = text.strip() == ctx.say("raise_ticket") or TICKET_WORDS.search(ft) is not None
    last_bot = ctx.db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == ctx.conv.id, ChatMessage.role == "bot")
        .order_by(ChatMessage.seq.desc())
    )
    intent = (last_bot.meta or {}).get("intent") if last_bot else None
    if intent == "ticket_email":
        m = EMAIL.search(text)
        if m is None:
            return None if not asked else Reply(ctx.say("ticket_email"), "ticket", "ticket_email")
        ctx.conv.email = ctx.conv.email or m.group(0).lower()
        return _open_ticket(ctx, text)
    if not asked or not tickets_allowed(ctx):
        return None
    from app.services import service_care

    if service_care.enabled(ctx):
        # A verified customer says which eSIM and what's wrong, then sees the complaint first.
        r = service_care.start(ctx, complaint=True)
        if r is not None and r.care:
            return r
    if not ctx.conv.email:
        return Reply(ctx.say("ticket_email"), "ticket", "ticket_email")
    return _open_ticket(ctx, text)


def verification_step(ctx: Context, text: str) -> Reply | None:
    """The visitor is answering "what's your email" or typing the code."""
    conv = ctx.conv
    if conv.verified_by or not ctx.send_code:
        return None
    last_bot = ctx.db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == conv.id, ChatMessage.role == "bot")
        .order_by(ChatMessage.seq.desc())
    )
    intent = (last_bot.meta or {}).get("intent") if last_bot else None
    if intent in ("verify", "code_bad") and (m := EMAIL.search(text)):
        email = m.group(0).lower()
        conv.pending_email = email
        conv.email = conv.email or email
        ctx.send_code(email)
        return Reply(ctx.say("code_sent", email=email), "account", "code_sent")
    if intent in ("code_sent", "code_bad") and conv.pending_email and CODE.match(text):
        from app.services import customer_auth

        try:
            signed = customer_auth.verify(
                ctx.db, ctx.settings, ctx.bot.tenant_id, conv.pending_email, text
            )
        except customer_auth.AuthError:
            return Reply(ctx.say("code_bad"), "account", "code_bad", answered=True)
        customer_auth.sign_out(ctx.db, signed.token)  # the chat keeps its own link
        mark_verified(conv, signed.customer, "code")
        # Straight on to their active eSIMs: pick one to get help with it.
        r = account_reply(ctx)
        r.body = (
            ctx.say("code_ok", name=signed.customer.first_name or signed.customer.email)
            + "\n\n"
            + r.body
        )
        return r
    return None


def mark_verified(conv: ChatConversation, c: Customer, how: str) -> None:
    conv.customer_id = c.id
    conv.verified_by = how
    conv.email = c.email
    conv.pending_email = None
    if not conv.name and (c.first_name or c.last_name):
        conv.name = " ".join(x for x in (c.first_name, c.last_name) if x)


def rules_reply(ctx: Context, text: str) -> Reply:
    """Answer without AI."""
    ft = fold(text)
    if ctx.beh["use_customer_data"] and ACCOUNT_WORDS.search(ft):
        # "My data isn't working": a how-to answers it now; checking the account can follow.
        if TROUBLE.search(ft) and ctx.customer() is None and ctx.beh["use_knowledge"]:
            k = knowledge_reply(ctx, text)
            if k is not None:
                k.quick_replies = [*k.quick_replies, ctx.say("my_esim")][:4]
                if tickets_allowed(ctx):
                    k.quick_replies = [*k.quick_replies[:3], ctx.say("raise_ticket")]
                return k
        return account_reply(ctx)
    if ctx.beh["use_catalogue"]:
        r = catalogue_reply(ctx, text)
        if r is not None and r.intent == "plans":
            return r
    else:
        r = None
    if ctx.beh["use_knowledge"]:
        k = knowledge_reply(ctx, text)
        if k is not None:
            return k
    if r is not None:
        return r
    return fallback_reply(ctx)


def answer(ctx: Context, text: str) -> Reply:
    """What the bot says to the visitor's message."""
    beh = ctx.beh
    ft = fold(text)
    v = verification_step(ctx, text)
    if v is not None:
        return v
    from app.services import service_care

    care = service_care.continue_care(ctx, text)
    if care is not None:
        return care
    tk = ticket_step(ctx, text)
    if tk is not None:
        return tk
    from app.services import service_flow

    fl = service_flow.continue_flow(ctx, text)
    if fl is not None:
        return fl
    if text.strip() == ctx.say("talk_to_person") or (
        beh["handoff_enabled"]
        and (HANDOFF_WORDS.search(ft) or any(fold(w) in ft for w in beh["handoff_words"]))
    ):
        return handoff_reply(ctx)
    fl = service_flow.start_by_words(ctx, text)
    if fl is not None:
        return fl
    if service_care.enabled(ctx) and TROUBLE.search(ft):
        # "My eSIM isn't working" from a customer we know: find out which one and fix it.
        r = service_care.start(ctx)
        if r is not None and r.care:
            return r
    if beh["use_answers"]:
        a = match_answer(ctx, text)
        if a is not None:
            r = answer_reply(a)
            if r.handoff:
                h = handoff_reply(ctx)
                r.handoff, r.actions = h.handoff, r.actions + h.actions
            return r
    if HELLO.match(ft):
        return Reply(
            ctx.say("hello"), "smalltalk", "hello", quick_replies=ctx.texts["starters"][:3]
        )
    if THANKS.match(ft):
        return Reply(ctx.say("thanks"), "smalltalk", "thanks")
    if BYE.match(ft):
        r = Reply(ctx.say("bye"), "smalltalk", "bye")
        if beh["csat"]:
            r.actions.append("rate")
        return r
    if text.strip() == ctx.say("my_esim"):
        return account_reply(ctx)
    if beh["ai_enabled"] and ai_allowed(ctx.db, ctx.bot.tenant_id):
        access = ai_key_for(ctx.db, ctx.settings, ctx.bot.tenant_id)
        if access.key:
            try:
                return ai_answer(ctx, access)
            except Exception as e:
                log.warning("AI answer failed for bot %s: %s", ctx.bot.id, e)
                from app.services import service_monitor

                service_monitor.raise_alert(
                    ctx.db,
                    ctx.bot.tenant_id,
                    "ai_error",
                    "warning",
                    f"AI answers failed for {ctx.bot.name}",
                    str(e)[:500],
                    f"ai_error:{ctx.bot.id}",
                    bot_id=ctx.bot.id,
                    conversation_id=ctx.conv.id,
                )
    return rules_reply(ctx, text)


# ================================================================ AI (Claude)

PERSONA_TEXT = {
    "friendly": "Warm, friendly and upbeat, like a helpful shop assistant. Light emoji are fine.",
    "professional": "Polite, clear and professional. No emoji.",
    "concise": "Very brief and to the point. One or two sentences when possible. No emoji.",
    "playful": "Cheerful and playful, with personality and the odd emoji, but always helpful.",
}

TOOLS: list[dict[str, Any]] = [
    {
        "name": "search_knowledge",
        "description": "Search this business's help articles (FAQs, how-to guides, policies). "
        "Use for any question about how things work, installing an eSIM, refunds, "
        "compatibility, delivery, policies.",
        "input_schema": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "What to look for"}},
            "required": ["query"],
            "additionalProperties": False,
        },
    },
    {
        "name": "find_plans",
        "description": "The plans (eSIM data bundles) on sale for one destination country, "
        "cheapest first, with data, validity in days and price. Shown to the visitor as cards.",
        "input_schema": {
            "type": "object",
            "properties": {
                "country": {"type": "string", "description": "Country name or ISO2 code"}
            },
            "required": ["country"],
            "additionalProperties": False,
        },
    },
    {
        "name": "list_destinations",
        "description": "Every destination country on sale and its lowest price.",
        "input_schema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "get_my_account",
        "description": "The visitor's own eSIMs (status, data used, days left) and recent "
        "orders. Only works once the visitor has proved who they are; otherwise it says so "
        "and the visitor is asked for their email.",
        "input_schema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "request_human",
        "description": "Hand the chat to a person from the team: when the visitor asks for "
        "one, is upset, or needs something you can't do (refunds, changes to an order).",
        "input_schema": {
            "type": "object",
            "properties": {"reason": {"type": "string"}},
            "required": ["reason"],
            "additionalProperties": False,
        },
    },
]


def system_prompt(ctx: Context) -> str:
    bot, beh = ctx.bot, ctx.beh
    tenant = ctx.db.get(Tenant, bot.tenant_id)
    br = ctx.db.get(Branding, bot.tenant_id)
    brand = (br.platform_name if br else None) or (tenant.name if tenant else "the shop")
    lang_name = {"en": "English", "es": "Spanish"}.get(ctx.lang, "English")
    parts = [
        f"You are {bot.name}, the customer-service assistant on the website of {brand}, "
        "which sells travel eSIMs (mobile data plans for destinations around the world).",
        f"Style: {PERSONA_TEXT[beh['persona']]}",
        f"Reply in {lang_name} unless the visitor writes in another language, then use theirs. "
        f"Keep replies under {beh['max_words']} words. Use short paragraphs and simple "
        "markdown (**bold**, bullet lists, links). Never show raw JSON.",
        "Only help with this business: its plans, eSIMs, orders and the topics in its help "
        "articles. Politely decline anything else.",
        "Never make up plans, prices, policies or account details: look them up with the "
        "tools. If the tools don't have the answer, say so and offer a person.",
        "Prices: say them exactly as the tools give them, with the currency.",
    ]
    if not beh["use_catalogue"]:
        parts.append("Do not quote plans or prices; send the visitor to the shop instead.")
    if not beh["use_customer_data"]:
        parts.append("You can't look at customers' accounts; offer a person for order questions.")
    if beh["handoff_enabled"] and agents_available(ctx):
        parts.append("A person from the team can take over: use request_human when needed.")
    else:
        parts.append(
            "No person is available right now; if needed, ask the visitor to leave "
            "their email and question."
        )
    if beh["instructions"]:
        parts.append("Instructions from the business (follow them):\n" + beh["instructions"])
    return "\n\n".join(parts)


def _history(ctx: Context, limit: int = 20) -> list[dict[str, Any]]:
    rows = list(
        ctx.db.scalars(
            select(ChatMessage)
            .where(
                ChatMessage.conversation_id == ctx.conv.id,
                ChatMessage.role.in_(("visitor", "bot", "agent")),
            )
            .order_by(ChatMessage.seq.desc())
            .limit(limit)
        )
    )[::-1]
    msgs: list[dict[str, Any]] = []
    for m in rows:
        role = "user" if m.role == "visitor" else "assistant"
        text = m.body if m.role != "agent" else f"[{m.author or 'Team member'}]: {m.body}"
        if msgs and msgs[-1]["role"] == role:
            msgs[-1]["content"] += "\n\n" + text
        else:
            msgs.append({"role": role, "content": text})
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    return msgs


def run_tool(ctx: Context, name: str, args: dict[str, Any], reply: Reply) -> str:
    db, bot = ctx.db, ctx.bot
    if name == "search_knowledge":
        if not ctx.beh["use_knowledge"]:
            return "The knowledge base is switched off for this assistant."
        hits = search_knowledge(articles_for(db, bot, ctx.lang), str(args.get("query", "")), 4)
        if not hits:
            return "No article matches."
        for h in hits[:2]:
            if h.article.id not in reply.article_ids:
                reply.article_ids.append(h.article.id)
                reply.sources.append(
                    {"title": h.article.title, "url": h.article.url, "id": h.article.id}
                )
        return "\n\n---\n\n".join(f"# {h.article.title}\n{h.article.body[:3000]}" for h in hits)
    if name == "find_plans":
        if not ctx.beh["use_catalogue"]:
            return "Plans and prices are not available here."
        q = str(args.get("country", "")).strip()
        g = db.get(GeoCountry, q.upper()) if len(q) == 2 else None
        g = g or find_country(db, q) or find_country(db, f" {q} ")
        if g is None:
            return f"Unknown country: {q}."
        cards = plans_for(db, bot.tenant_id, g.iso2, ctx.link(), limit=8)
        if not cards:
            return f"No plan on sale for {g.name}."
        if ctx.beh["show_plan_cards"]:
            reply.cards = cards[:6]
        return json.dumps(
            {
                "country": g.name,
                "plans": [
                    {
                        k: c[k]
                        for k in (
                            "title",
                            "subtitle",
                            "data",
                            "days",
                            "price",
                            "currency",
                            "voice",
                            "sms",
                            "countries",
                        )
                    }
                    for c in cards
                ],
            }
        )
    if name == "list_destinations":
        if not ctx.beh["use_catalogue"]:
            return "Plans and prices are not available here."
        shelf = storefronts.Shelf.load(db, bot.tenant_id)
        rows = storefronts.destinations(shelf)
        return json.dumps(
            [
                {"country": r["name"], "from": r["from_price"], "currency": r["currency"]}
                for r in rows
            ]
        )
    if name == "get_my_account":
        if not ctx.beh["use_customer_data"]:
            return "Account details are not available here."
        c = ctx.customer()
        if c is None:
            if "verify" not in reply.actions:
                reply.actions.append("verify")
            reply.intent = "verify"
            return (
                "The visitor has not proved who they are. Ask for the email address they "
                "bought with: a 6-digit code will be emailed to them to type in the chat."
            )
        services = account_summary(db, c, ctx.lang)
        reply.cards = services
        return json.dumps(
            {"name": c.full_name, "esims": services, "orders": recent_orders(db, c)}, default=str
        )
    if name == "request_human":
        ho = handoff_reply(ctx)
        reply.handoff = ho.handoff
        reply.actions += [a for a in ho.actions if a not in reply.actions]
        return (
            "A person has been asked to join."
            if ho.handoff
            else "Nobody is available now: ask the visitor to leave their email and question."
        )
    return f"Unknown tool {name}."


def ai_answer(ctx: Context, access: AiAccess) -> Reply:
    model = ctx.beh["model"] or access.model or DEFAULT_MODEL
    reply = Reply("", "ai", "ai", model=model)
    client = client_factory(access.key or "")
    tools = [
        t for t in TOOLS if not (t["name"] == "request_human" and not ctx.beh["handoff_enabled"])
    ]
    messages = _history(ctx)
    for _ in range(5):
        resp = client.beta.messages.create(
            model=model,
            max_tokens=4000,
            system=system_prompt(ctx),
            messages=messages,
            tools=tools,
            output_config={"effort": ctx.beh["effort"]},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        )
        if resp.stop_reason == "refusal":
            return fallback_reply(ctx)
        if resp.stop_reason == "tool_use":
            messages.append({"role": "assistant", "content": resp.content})
            results = []
            for b in resp.content:
                if b.type == "tool_use":
                    try:
                        out = run_tool(ctx, b.name, dict(b.input or {}), reply)
                        results.append({"type": "tool_result", "tool_use_id": b.id, "content": out})
                    except Exception as e:
                        results.append(
                            {
                                "type": "tool_result",
                                "tool_use_id": b.id,
                                "content": f"Error: {e}",
                                "is_error": True,
                            }
                        )
            messages.append({"role": "user", "content": results})
            continue
        text = "".join(b.text for b in resp.content if b.type == "text").strip()
        reply.body = text or ctx.texts["fallback"]
        if not ctx.beh["show_sources"]:
            reply.sources = []
        if reply.intent == "verify":
            ctx.conv.pending_email = None
        return reply
    raise RuntimeError("The AI kept calling tools without answering.")


# ================================================================ the turn


def visitor_turn(ctx: Context, text: str) -> list[ChatMessage]:
    """Store the visitor's message and the bot's answer (none while a person handles it)."""
    conv, bot = ctx.conv, ctx.bot
    mood = sentiment(text)
    conv.language = detect_language(text, bot_languages(bot), conv.language)
    ctx.lang = conv.language
    if conv.status == "closed":
        conv.status = "bot"
        conv.closed_at = None
    msg = add_message(ctx.db, conv, "visitor", text, mood=mood)
    n = (
        ctx.db.scalar(
            select(func.count())
            .select_from(ChatMessage)
            .where(ChatMessage.conversation_id == conv.id, ChatMessage.role == "visitor")
        )
        or 1
    )
    conv.sentiment = round((conv.sentiment * (n - 1) + mood * 1.5) / n, 3) if n > 1 else mood
    conv.sentiment = max(-1.0, min(1.0, conv.sentiment))
    out = [msg]
    if conv.status in ("waiting", "agent"):
        from app.services import service_monitor, service_whatsapp

        service_whatsapp.forward_visitor(ctx.db, ctx.settings, bot, conv, text)
        service_monitor.check_message(ctx.db, bot, conv, msg)
        return out
    r = answer(ctx, text)
    out += bot_reply(ctx, r)
    from app.services import service_monitor

    service_monitor.check_message(ctx.db, bot, conv, msg, out[1])
    return out


def bot_reply(ctx: Context, r: Reply) -> list[ChatMessage]:
    """Store the bot's reply (and the queue notice when it hands the chat over)."""
    conv, bot = ctx.conv, ctx.bot
    out: list[ChatMessage] = []
    meta: dict[str, Any] = {
        "intent": r.intent,
        "source": r.source,
        "confidence": round(r.confidence, 2),
        "quick_replies": r.quick_replies,
        "cards": r.cards,
        "sources": r.sources,
        "actions": r.actions,
        "answered": r.answered,
        "model": r.model,
    }
    if r.flow:
        meta["flow"] = r.flow
    if r.care:
        meta["care"] = r.care
    bot_msg = add_message(ctx.db, conv, "bot", r.body, meta, author=bot.name)
    out.append(bot_msg)
    if not r.answered:
        conv.unanswered = (conv.unanswered or 0) + 1
    else:
        conv.resolved_by_bot = r.source not in ("handoff", "fallback")
    if r.answer_id:
        ctx.db.execute(
            update(CannedAnswer)
            .where(CannedAnswer.id == r.answer_id)
            .values(hits=CannedAnswer.hits + 1)
        )
    if r.article_ids:
        ctx.db.execute(
            update(KnowledgeArticle)
            .where(KnowledgeArticle.id.in_(r.article_ids))
            .values(uses=KnowledgeArticle.uses + 1)
        )
    if r.handoff:
        conv.status = "waiting"
        conv.handoff_at = utcnow()
        conv.resolved_by_bot = False
        out.append(add_message(ctx.db, conv, "system", ctx.say("waiting")))
        from app.services import service_whatsapp

        service_whatsapp.hand_over(ctx.db, ctx.settings, bot, conv)
    return out


def close_idle(db: Session) -> int:
    """Chats with nobody writing for the bot's auto-close time are closed."""
    n = 0
    now = utcnow()
    for conv in db.scalars(
        select(ChatConversation)
        .where(
            ChatConversation.status.in_(("bot", "agent")),
            ChatConversation.last_message_at < now - timedelta(minutes=5),
        )
        .limit(500)
    ):
        bot = db.get(ChatBot, conv.bot_id)
        minutes = merged_behaviour(bot.behaviour if bot else None)["auto_close_minutes"]
        if conv.last_message_at < now - timedelta(minutes=minutes):
            conv.status = "closed"
            conv.closed_at = now
            if conv.wa_agent_id:
                conv.wa_agent_id, conv.wa_state = None, None
            n += 1
    return n


def money(v: Decimal | None) -> float | None:
    return float(v) if v is not None else None


# ================================================================ knowledge from the catalogue


def catalogue_articles(db: Session, tenant_id: uuid.UUID, actor: str) -> int:
    """Write (or refresh) one article per destination from the live catalogue, so the bot and
    the knowledge search can answer "how much is an eSIM for Japan" without AI."""
    shelf = storefronts.Shelf.load(db, tenant_id)
    existing = {
        a.title: a
        for a in db.scalars(
            select(KnowledgeArticle).where(
                KnowledgeArticle.tenant_id == tenant_id, KnowledgeArticle.source == "catalogue"
            )
        )
    }
    seen = set()
    for d in storefronts.destinations(shelf):
        offers = shelf.for_country(d["code"])
        if not offers:
            continue
        title = f"eSIM plans for {d['name']}"
        lines = [f"We sell {len(offers)} eSIM plans that work in {d['name']}:", ""]
        for o in offers[:12]:
            p = storefronts.plan_out(o, shelf.currency)
            extra = ""
            if p["voice_minutes"] or p["sms_count"]:
                extra = f", {p['voice_minutes'] or 0} minutes and {p['sms_count'] or 0} SMS"
            lines.append(
                f"- {p['name']} ({p['catalogue_name']}): {p['data']} for "
                f"{p['validity_days']} days{extra}, {p['price']:.2f} {shelf.currency or ''}"
            )
        body = "\n".join(lines).strip()
        a = existing.get(title)
        if a is None:
            a = KnowledgeArticle(
                tenant_id=tenant_id,
                title=title,
                body=body,
                source="catalogue",
                category="Plans",
                tags=[d["name"], d["code"], "esim", "plans", "price"],
                language="en",
            )
            db.add(a)
        a.body, a.updated_by, a.published = body, actor, True
        seen.add(title)
    for title, a in existing.items():
        if title not in seen:
            db.delete(a)
    db.flush()
    return len(seen)


STARTER_ARTICLES = [
    (
        "How do I install my eSIM?",
        "Getting started",
        "Open the email with your eSIM and scan the QR code with your phone's camera: on iPhone go "
        "to Settings > Mobile data > Add eSIM, on Android to Settings > Network > SIMs > Add eSIM."
        "\n\nInstall the eSIM before you travel, while you have Wi-Fi. Switch it on and turn on "
        "data roaming for it when you arrive.",
        ["install", "qr", "setup", "activate"],
    ),
    (
        "Is my phone compatible with eSIM?",
        "Getting started",
        "Most phones from 2019 onwards support eSIM: iPhone XS and later, Google Pixel 3 and later,"
        " Samsung Galaxy S20 and later. The phone must be unlocked (not tied to one carrier).\n\n"
        "To check, dial *#06#: if you see an EID number, your phone supports eSIM.",
        ["compatible", "phone", "device", "unlocked", "eid"],
    ),
    (
        "When does my plan start?",
        "Plans",
        "Your plan starts when the eSIM first connects to a network at your destination, not when "
        "you buy or install it. The validity (for example 7 or 30 days) counts from then.",
        ["start", "validity", "days", "activation"],
    ),
    (
        "Can I get a refund?",
        "Orders and payments",
        "If you haven't installed the eSIM yet, ask us for a refund within 30 days of buying. "
        "Once the eSIM is installed or has used data we can't refund it, but we'll help fix "
        "any problem.",
        ["refund", "money back", "cancel"],
    ),
]
