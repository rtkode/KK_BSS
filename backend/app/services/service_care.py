"""The chatbot solves a verified customer's eSIM problem, or raises a complaint for them.

Once the bot knows who the visitor is (they typed the code it emailed, or the shop signed them
in), it can walk them through their problem:

1. **Pick the eSIM.** The bot shows the customer's active eSIMs (in use, or ready to install) as
   cards, with a button for each.
2. **Pick the problem.** The account's support categories that customers can pick (Network,
   Data, eSIM and QR code, Billing, ...) and then the category's finer choices ("No signal",
   "Slow data", ...).
3. **Try to fix it.** The ticket assistant (`support_assist.diagnose`) looks at that eSIM, where
   the customer is, their orders and the help articles, exactly as it does for an agent working a
   ticket. The bot shows the best fix the customer can do themselves (or that is safe to do for
   them, such as emailing the QR code again) and asks whether it worked. Up to three fixes are
   tried.
4. **Raise a complaint.** If nothing worked, the bot offers to raise a complaint, asks the
   category's questions (`SupportCategory.questions`, else the defaults below for its kind),
   shows the complaint it wrote and asks for permission. Only on "Submit" is the ticket created,
   and the bot shows its number. "Add more detail" adds a line and shows the complaint again;
   "Cancel" sends nothing.

The step the chat is on is kept on the bot's last message (meta["care"]), like chatbot
automations keep theirs, so nothing else is stored per chat.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from app.models import CustomerService, SupportCategory, SupportTicket
from app.models.base import utcnow
from app.services.service_bot import fold, words

if TYPE_CHECKING:
    from app.models import Customer
    from app.services.service_bot import Context, Reply
    from app.services.support_assist import Suggestion

ACTIVE = ("active", "ready")
MAX_TRIES = 3
# Fixes the bot may run for the customer by itself: they only email the customer.
SAFE_ACTIONS = ("resend_esim", "send_how_to")
# Fixes only a person should do (they change a plan, issue stock or promise money back), and
# suggestions that need an agent to ask something: they go into the complaint instead.
AGENT_ONLY = (
    "issue_esim",
    "resume_service",
    "double_charge",
    "refund_check",
    "supplier_gap",
    "no_orders",
    "ask_location",
    "kyc_pending",
    "esim_deleted",
)

SAY: dict[str, dict[str, str]] = {
    "en": {
        "pick_esim": "Here are your active eSIMs. Which one do you need help with?",
        "pick_esim_one": "Here's your active eSIM. Is this the one you need help with?",
        "no_active": "You have no active eSIMs right now. Here's what's on your account:",
        "something_else": "Something else",
        "what_else": "No problem. What can I help you with?",
        "pick_issue": "What's the problem with **{plan}**?",
        "pick_detail": "Which of these fits best?",
        "pick": "Please choose one of the options below.",
        "checking": "Let me check {plan}…",
        "fix": "Here's what I found: **{title}**\n\n{reply}",
        "sent_qr": "I've emailed the QR code to {email} again.",
        "sent_how_to": "I've emailed the step-by-step guide to {email}.",
        "did_it_work": "Did that fix it?",
        "yes_fixed": "Yes, it's fixed",
        "not_fixed": "No, still a problem",
        "glad": "Great, glad that's sorted! Is there anything else I can help with?",
        "no_fix": "I couldn't find a fix you can do yourself for this.",
        "still": "Sorry that didn't fix it.",
        "offer": "I can raise a complaint so our support team looks into it. Shall I?",
        "raise": "Raise a complaint",
        "no_thanks": "No, thanks",
        "ok_nothing": "OK, I haven't sent anything. Is there anything else I can help with?",
        "ask_intro": "I'll ask {n} quick questions so our team has everything they need.",
        "draft": "Here's the complaint I'll send to our support team:",
        "confirm": "Shall I submit it?",
        "submit": "Submit",
        "more": "Add more detail",
        "cancel": "Cancel",
        "more_q": "What else should our team know?",
        "submitted": "Done! Your complaint is ticket **{number}**. Our team will reply by email"
        " to {email}, usually within {hours}. [View your ticket]({url})",
        "existing": "You already have an open ticket, **{number}**, so I've added this to it."
        " [View your ticket]({url})",
        "problem": "Problem",
        "esim": "eSIM",
        "tried": "Tried in the chat",
        "not_helped": "didn't fix it",
        "details": "More detail",
    },
    "es": {
        "pick_esim": "Estas son tus eSIM activas. ¿Con cuál necesitas ayuda?",
        "pick_esim_one": "Esta es tu eSIM activa. ¿Es con la que necesitas ayuda?",
        "no_active": "Ahora mismo no tienes eSIM activas. Esto es lo que veo en tu cuenta:",
        "something_else": "Otra cosa",
        "what_else": "Sin problema. ¿En qué te puedo ayudar?",
        "pick_issue": "¿Qué problema tienes con **{plan}**?",
        "pick_detail": "¿Cuál se parece más?",
        "pick": "Elige una de las opciones de abajo, por favor.",
        "checking": "Voy a revisar {plan}…",
        "fix": "Esto es lo que he encontrado: **{title}**\n\n{reply}",
        "sent_qr": "Te he vuelto a enviar el código QR a {email}.",
        "sent_how_to": "Te he enviado la guía paso a paso a {email}.",
        "did_it_work": "¿Se ha solucionado?",
        "yes_fixed": "Sí, ya funciona",
        "not_fixed": "No, sigue igual",
        "glad": "¡Genial, me alegro! ¿Te puedo ayudar en algo más?",
        "no_fix": "No he encontrado una solución que puedas hacer tú para esto.",
        "still": "Siento que no se haya solucionado.",
        "offer": "Puedo poner una reclamación para que nuestro equipo de soporte lo revise."
        " ¿Lo hago?",
        "raise": "Poner una reclamación",
        "no_thanks": "No, gracias",
        "ok_nothing": "De acuerdo, no he enviado nada. ¿Te puedo ayudar en algo más?",
        "ask_intro": "Te haré {n} preguntas rápidas para que el equipo tenga todo lo necesario.",
        "draft": "Esta es la reclamación que enviaré a nuestro equipo de soporte:",
        "confirm": "¿La envío?",
        "submit": "Enviar",
        "more": "Añadir más detalles",
        "cancel": "Cancelar",
        "more_q": "¿Qué más debería saber el equipo?",
        "submitted": "¡Hecho! Tu reclamación es el ticket **{number}**. Nuestro equipo te"
        " responderá por correo a {email}, normalmente en {hours}. [Ver tu ticket]({url})",
        "existing": "Ya tienes un ticket abierto, **{number}**, así que lo he añadido ahí."
        " [Ver tu ticket]({url})",
        "problem": "Problema",
        "esim": "eSIM",
        "tried": "Probado en el chat",
        "not_helped": "no lo solucionó",
        "details": "Más detalles",
    },
}

# What the bot asks before raising a complaint, by the category's kind, when the category has no
# questions of its own.
QUESTIONS: dict[str, dict[str, tuple[str, ...]]] = {
    "en": {
        "network": (
            "Which country are you in right now?",
            "Which phone do you use (make and model)?",
            "Is data roaming switched on for this eSIM?",
            "When did the problem start?",
        ),
        "data": (
            "Which country are you in right now?",
            "Which phone do you use (make and model)?",
            "When did it start, and is the data slow or not working at all?",
        ),
        "esim": (
            "Which phone do you use (make and model)?",
            "What happens when you scan the QR code or install the eSIM?",
        ),
        "activation": (
            "When did you install the eSIM?",
            "What does your phone show for this eSIM?",
        ),
        "billing": (
            "What's the order number, or the date you paid?",
            "What amount were you charged, and what did you expect?",
        ),
        "refund": (
            "Why would you like a refund?",
            "Have you installed or used the eSIM?",
        ),
        "plan": ("What would you like to change (more data, more days, another country)?",),
        "account": ("What happens when you try to sign in?",),
        "other": ("Please tell us what's wrong in a few words.",),
    },
    "es": {
        "network": (
            "¿En qué país estás ahora?",
            "¿Qué teléfono usas (marca y modelo)?",
            "¿Tienes activada la itinerancia de datos para esta eSIM?",
            "¿Cuándo empezó el problema?",
        ),
        "data": (
            "¿En qué país estás ahora?",
            "¿Qué teléfono usas (marca y modelo)?",
            "¿Cuándo empezó, y los datos van lentos o no funcionan nada?",
        ),
        "esim": (
            "¿Qué teléfono usas (marca y modelo)?",
            "¿Qué pasa al escanear el código QR o instalar la eSIM?",
        ),
        "activation": (
            "¿Cuándo instalaste la eSIM?",
            "¿Qué muestra tu teléfono para esta eSIM?",
        ),
        "billing": (
            "¿Cuál es el número de pedido o la fecha del pago?",
            "¿Cuánto te cobraron y cuánto esperabas?",
        ),
        "refund": (
            "¿Por qué quieres un reembolso?",
            "¿Has instalado o usado la eSIM?",
        ),
        "plan": ("¿Qué quieres cambiar (más datos, más días, otro país)?",),
        "account": ("¿Qué pasa cuando intentas iniciar sesión?",),
        "other": ("Cuéntanos en pocas palabras qué pasa.",),
    },
}
ORDER_NO = re.compile(r"\b[A-Z0-9]{2,4}-[A-Z0-9]{4,10}\b")


def _say(ctx: Context, key: str, **kw: Any) -> str:
    return SAY.get(ctx.lang, SAY["en"])[key].format(**kw)


def enabled(ctx: Context) -> bool:
    return bool(
        ctx.beh.get("solve_esim_issues", True)
        and ctx.beh["use_customer_data"]
        and ctx.customer() is not None
    )


def questions_for(cat: SupportCategory | None, lang: str, kind: str | None = None) -> list[str]:
    own = [q for q in (cat.questions or []) if q.strip()] if cat is not None else []
    if own:
        return own[:8]
    table = QUESTIONS.get(lang, QUESTIONS["en"])
    return list(table.get(kind or (cat.kind if cat else "other")) or table["other"])


# ================================================================ the customer's eSIMs


def active_services(c: Customer) -> list[CustomerService]:
    now = utcnow()
    rows = [
        s for s in c.services if s.status in ACTIVE and (s.expires_at is None or s.expires_at > now)
    ]
    return sorted(rows, key=lambda s: (s.status != "active", -s.created_at.timestamp()))[:6]


def label(s: CustomerService) -> str:
    tail = f" · …{s.iccid[-4:]}" if s.iccid else ""
    return f"{s.plan_name[: 56 - len(tail)]}{tail}"


def _pick(labels: list[str], text: str) -> int | None:
    """Which option the visitor chose: its text, its number, or words only one option has."""
    t = fold(text).strip(" ?!.¿¡")
    if not t:
        return None
    folded = [fold(x).strip(" ?!.¿¡") for x in labels]
    if t in folded:
        return folded.index(t)
    if t.isdigit() and 1 <= int(t) <= len(labels):
        return int(t) - 1
    hits = [i for i, f in enumerate(folded) if f and re.search(rf"(^|\W){re.escape(f)}($|\W)", t)]
    if len(hits) == 1:
        return hits[0]
    if len(t) >= 3:
        hits = [i for i, f in enumerate(folded) if re.search(rf"(^|\W){re.escape(t)}($|\W)", f)]
        if len(hits) == 1:
            return hits[0]
    return None


def _reply(
    ctx: Context, body: str, step: str, quick: list[str], state: dict[str, Any] | None = None
) -> Reply:
    from app.services import service_bot as sb

    r = sb.Reply(body, "care", f"care:{step}", quick_replies=quick)
    keep = {k: v for k, v in (state or {}).items() if k not in ("step", "miss")}
    r.care = {**keep, "step": step}
    return r


def start(ctx: Context, *, complaint: bool = False, greeting: str = "") -> Reply | None:
    """Show the customer's active eSIMs and ask which one the problem is with."""
    from app.services import service_bot as sb

    c = ctx.customer()
    if c is None:
        return None
    lead = f"{greeting}\n\n" if greeting else ""
    rows = active_services(c)
    if not rows:
        summary = sb.account_summary(ctx.db, c, ctx.lang)
        if not summary:
            return None
        qr = [ctx.say("see_plans")]
        if sb.tickets_allowed(ctx):
            qr.append(_say(ctx, "raise"))
        r = sb.Reply(lead + _say(ctx, "no_active"), "account", "account", quick_replies=qr)
        r.cards = summary
        return r
    by_id = {x["id"]: x for x in sb.account_summary(ctx.db, c, ctx.lang)}
    cards = [by_id[s.id] for s in rows if s.id in by_id]
    labels = [label(s) for s in rows]
    body = _say(ctx, "pick_esim_one" if len(rows) == 1 else "pick_esim")
    r = _reply(
        ctx,
        lead + body,
        "esim",
        [*labels, _say(ctx, "something_else")],
        {"ids": [s.id for s in rows], "complaint": complaint},
    )
    r.cards = cards
    return r


def _categories(ctx: Context) -> list[SupportCategory]:
    from app.services import support

    return [c for c in support.categories(ctx.db, ctx.bot.tenant_id) if c.active and c.visible][:9]


def _service(ctx: Context, sid: str | None) -> CustomerService | None:
    c = ctx.customer()
    s = ctx.db.get(CustomerService, sid) if sid else None
    return s if s is not None and c is not None and s.customer_id == c.id else None


def ask_issue(ctx: Context, s: CustomerService, complaint: bool) -> Reply:
    cats = _categories(ctx)
    return _reply(
        ctx,
        _say(ctx, "pick_issue", plan=s.plan_name),
        "issue",
        [c.name for c in cats],
        {"svc": s.id, "cats": [c.id for c in cats], "complaint": complaint},
    )


def after_issue(ctx: Context, s: CustomerService, cat: SupportCategory, complaint: bool) -> Reply:
    subs = [x for x in cat.subcategories or [] if x.strip()][:8]
    if subs:
        return _reply(
            ctx,
            _say(ctx, "pick_detail"),
            "detail",
            [*subs, _say(ctx, "something_else")],
            {"svc": s.id, "cat": cat.id, "complaint": complaint},
        )
    return solve(ctx, s, cat, None, None, complaint)


# ================================================================ fixing it


def _ticket_like(ctx: Context, s: CustomerService, cat: SupportCategory, sub: str | None) -> Any:
    """A ticket that is never saved, so the ticket assistant can look at this problem."""
    from app.services import support

    c = ctx.customer()
    t = SupportTicket(
        tenant_id=ctx.bot.tenant_id,
        handler_tenant_id=support.handler_for(ctx.db, ctx.bot.tenant_id),
        customer_id=c.id if c else None,
        customer_email=(c.email if c else ctx.conv.email) or "",
        service_id=s.id,
        category_id=cat.id,
        kind=cat.kind,
        subcategory=sub,
        subject=sub or cat.name,
        description=f"{cat.name}: {sub or ''}".strip(" :"),
        country_iso2=ctx.conv.country_iso2 or (c.last_ip_country if c else None),
    )
    return t


def fixes(ctx: Context, s: CustomerService, cat: SupportCategory, sub: str | None) -> list[Any]:
    """The fixes the customer can do themselves (or the bot can safely do), best first."""
    from app.services import support_assist as assist

    t = _ticket_like(ctx, s, cat, sub)
    try:
        d = assist.diagnose(ctx.db, ctx.settings, t)
    finally:
        if t in ctx.db:
            ctx.db.expunge(t)
    out: list[Suggestion] = []
    articles: list[Suggestion] = []
    for g in d.suggestions:
        base = g.key.split(":")[0]
        if base in AGENT_ONLY or g.asks or not (g.reply or g.plans):
            continue
        (articles if base == "kb" else out).append(g)
    # A help article only matches the problem's few words loosely: offer one, and only when
    # the customer's data gave no fix.
    return out or articles[:1]


def _run_safe(ctx: Context, s: CustomerService, g: Any) -> str:
    """Do what the fix says the bot did (email the QR code again) and say so."""
    from app.services import support_assist as assist

    if ctx.ticket_mail is None:
        return ""
    keys = [a.key for a in g.actions if a.key in SAFE_ACTIONS]
    if g.key.split(":")[0] != "resend_esim" or "resend_esim" not in keys:
        return ""
    try:
        assist.run_action(ctx.db, ctx.settings, ctx.ticket_mail.send, s, "resend_esim", "chatbot")
    except assist.ActionError:
        return ""
    return "\n\n" + _say(ctx, "sent_qr", email=s.customer.email)


def solve(
    ctx: Context,
    s: CustomerService,
    cat: SupportCategory,
    sub: str | None,
    prev: dict[str, Any] | None,
    complaint: bool,
) -> Reply:
    prev = prev or {}
    tried = [str(x) for x in prev.get("tried") or []]
    titles = _titles(prev)
    state: dict[str, Any] = {
        "svc": s.id,
        "cat": cat.id,
        "sub": sub,
        "tried": tried,
        "titles": titles,
    }
    if complaint:
        return begin_complaint(ctx, state)
    todo = []
    if len(tried) < MAX_TRIES:
        todo = [g for g in fixes(ctx, s, cat, sub) if g.key not in tried]
    if not todo:
        return offer(ctx, state, _say(ctx, "still" if tried else "no_fix"))
    g = todo[0]
    body = _say(ctx, "fix", title=g.title, reply=(g.reply or g.detail).strip())
    body += _run_safe(ctx, s, g)
    body += "\n\n" + _say(ctx, "did_it_work")
    r = _reply(
        ctx,
        body,
        "fixed",
        [_say(ctx, "yes_fixed"), _say(ctx, "not_fixed")],
        {**state, "tried": [*tried, g.key], "titles": [*titles, g.title]},
    )
    if g.plans and ctx.beh["show_plan_cards"]:
        r.cards = g.plans
    if g.url:
        r.sources = [{"title": g.title, "url": g.url}]
    return r


def _titles(st: dict[str, Any]) -> list[str]:
    return [str(x) for x in st.get("titles") or []][:MAX_TRIES]


def offer(ctx: Context, st: dict[str, Any], lead: str) -> Reply:
    from app.services import service_bot as sb

    if not sb.tickets_allowed(ctx):
        h = sb.handoff_reply(ctx)
        h.body = f"{lead}\n\n{h.body}"
        return h
    qr = [_say(ctx, "raise")]
    if ctx.beh["handoff_enabled"]:
        qr.append(ctx.say("talk_to_person"))
    qr.append(_say(ctx, "no_thanks"))
    return _reply(ctx, f"{lead} {_say(ctx, 'offer')}", "offer", qr, st)


# ================================================================ the complaint


def begin_complaint(ctx: Context, st: dict[str, Any]) -> Reply:
    from app.services import service_bot as sb

    if not sb.tickets_allowed(ctx):
        return sb.handoff_reply(ctx)
    cat = ctx.db.get(SupportCategory, st.get("cat") or "")
    qs = questions_for(cat, ctx.lang)
    intro = _say(ctx, "ask_intro", n=len(qs)) if len(qs) > 1 else ""
    body = "\n\n".join(x for x in (intro, qs[0]) if x)
    return _reply(ctx, body, "ask", [], {**st, "q": 0, "answers": []})


def _pairs(ctx: Context, st: dict[str, Any]) -> list[tuple[str, str]]:
    cat = ctx.db.get(SupportCategory, st.get("cat") or "")
    s = _service(ctx, st.get("svc"))
    out: list[tuple[str, str]] = []
    problem = cat.name if cat else ""
    if st.get("sub"):
        problem = f"{problem} > {st['sub']}" if problem else st["sub"]
    if problem:
        out.append((_say(ctx, "problem"), problem))
    if s is not None:
        iccid = f" (ICCID …{s.iccid[-6:]})" if s.iccid else ""
        out.append((_say(ctx, "esim"), f"{s.plan_name}{iccid}"))
    titles = _titles(st)
    if titles:
        out.append(
            (_say(ctx, "tried"), "; ".join(f"{t} ({_say(ctx, 'not_helped')})" for t in titles))
        )
    for q, a in st.get("answers") or []:
        out.append((str(q).rstrip("?"), str(a)))
    for extra in st.get("more") or []:
        out.append((_say(ctx, "details"), str(extra)))
    return out


def draft_text(ctx: Context, st: dict[str, Any]) -> str:
    return "\n".join(f"{k}: {v}" for k, v in _pairs(ctx, st))


def show_draft(ctx: Context, st: dict[str, Any]) -> Reply:
    lines = "\n".join(f"- **{k}:** {v}" for k, v in _pairs(ctx, st))
    body = f"{_say(ctx, 'draft')}\n\n{lines}\n\n{_say(ctx, 'confirm')}"
    r = _reply(
        ctx,
        body,
        "confirm",
        [_say(ctx, "submit"), _say(ctx, "more"), _say(ctx, "cancel")],
        st,
    )
    return r


def submit(ctx: Context, st: dict[str, Any]) -> Reply:
    from app.models.support import OPEN_STATUSES
    from app.services import service_bot as sb
    from app.services import support

    if not sb.tickets_allowed(ctx):
        return sb.handoff_reply(ctx)
    c = ctx.customer()
    s = _service(ctx, st.get("svc"))
    cat = ctx.db.get(SupportCategory, st.get("cat") or "")
    text = draft_text(ctx, st)
    base = ctx.ticket_mail.base_url if ctx.ticket_mail else ctx.fallback_url
    existing = ctx.db.scalar(
        select(SupportTicket)
        .where(
            SupportTicket.conversation_id == ctx.conv.id,
            SupportTicket.status.in_(OPEN_STATUSES),
        )
        .order_by(SupportTicket.created_at.desc())
    )
    if existing is not None:
        support.customer_message(ctx.db, existing, text)
        return sb.Reply(
            _say(ctx, "existing", number=existing.number, url=support.ticket_url(existing, base)),
            "ticket",
            "ticket_existing",
        )
    answers = " ".join(str(a) for _, a in st.get("answers") or [])
    found = sb.find_country(ctx.db, answers) if answers else None
    order = ORDER_NO.search(answers.upper()) if answers else None
    sub = st.get("sub")
    subject = f"{sub or (cat.name if cat else 'Complaint')}: {s.plan_name}" if s else (sub or "")
    t = support.create(
        ctx.db,
        tenant_id=ctx.bot.tenant_id,
        email=(c.email if c else ctx.conv.email) or "",
        subject=subject,
        description=text,
        channel="chatbot",
        name=ctx.conv.name,
        category_id=cat.id if cat else None,
        subcategory=sub,
        customer_id=c.id if c else None,
        service_id=s.id if s else None,
        order_number=order.group(0) if order else None,
        conversation_id=ctx.conv.id,
        country=found.iso2 if found else ctx.conv.country_iso2,
        mail=ctx.ticket_mail,
    )
    ctx.conv.tags = sorted({*(ctx.conv.tags or []), "ticket"})
    mins = cat.resolve_minutes if cat else 1440
    hours = f"{max(1, round(mins / 60))} h" if mins < 2880 else f"{round(mins / 1440)} days"
    r = sb.Reply(
        _say(
            ctx,
            "submitted",
            number=t.number,
            email=t.customer_email,
            hours=hours,
            url=support.ticket_url(t, base),
        ),
        "ticket",
        "ticket_opened",
    )
    r.cards = [
        {
            "type": "ticket",
            "id": t.id,
            "number": t.number,
            "title": t.subject,
            "status": t.status,
            "url": support.ticket_url(t, base),
        }
    ]
    return r


# ================================================================ the visitor's answer


def waiting_on(ctx: Context) -> dict[str, Any] | None:
    from app.models import ChatMessage

    last = ctx.db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == ctx.conv.id, ChatMessage.role == "bot")
        .order_by(ChatMessage.seq.desc())
    )
    st = (last.meta or {}).get("care") if last else None
    return dict(st) if isinstance(st, dict) and st.get("step") else None


def _leave(ctx: Context, text: str, st: dict[str, Any]) -> bool:
    """The visitor wrote something else: one "please pick" and then the bot answers as usual."""
    from app.services import service_bot as sb

    ft = fold(text)
    return (
        int(st.get("miss") or 0) >= 1
        or sb.HANDOFF_WORDS.search(ft) is not None
        or text.strip() == ctx.say("talk_to_person")
        or len(words(text)) > 8
    )


def _again(ctx: Context, st: dict[str, Any], body: str, quick: list[str]) -> Reply:
    r = _reply(ctx, f"{_say(ctx, 'pick')}\n\n{body}", st["step"], quick, st)
    r.care = {**(r.care or {}), "miss": 1}
    return r


def continue_care(ctx: Context, text: str) -> Reply | None:
    from app.services import service_bot as sb
    from app.services.service_flow import _yes_no

    st = waiting_on(ctx)
    if st is None or ctx.customer() is None:
        return None
    step = st["step"]
    complaint = bool(st.get("complaint"))
    if step == "esim":
        ids = [str(x) for x in st.get("ids") or []]
        rows = [s for s in (_service(ctx, i) for i in ids) if s is not None]
        labels = [label(s) for s in rows]
        i = _pick([*labels, _say(ctx, "something_else")], text)
        if i is None and len(rows) == 1 and _yes_no(text) == "yes":
            i = 0
        if i is None:
            digits = re.findall(r"\d{4,}", text)
            hit = [
                k
                for k, s in enumerate(rows)
                if s.iccid and any(s.iccid.endswith(d) for d in digits)
            ]
            i = hit[0] if len(hit) == 1 else None
        if i is not None and i < len(rows):
            return ask_issue(ctx, rows[i], complaint)
        if i == len(rows) or (len(rows) == 1 and _yes_no(text) == "no"):
            return sb.Reply(_say(ctx, "what_else"), "care", "care:other")
        if _leave(ctx, text, st):
            return None
        return _again(ctx, st, _say(ctx, "pick_esim"), [*labels, _say(ctx, "something_else")])
    s = _service(ctx, st.get("svc"))
    if s is None:
        return None
    if step == "issue":
        cats = [c for c in (ctx.db.get(SupportCategory, x) for x in st.get("cats") or []) if c]
        i = _pick([c.name for c in cats], text)
        if i is not None:
            return after_issue(ctx, s, cats[i], complaint)
        if _leave(ctx, text, st):
            return None
        return _again(ctx, st, _say(ctx, "pick_issue", plan=s.plan_name), [c.name for c in cats])
    cat = ctx.db.get(SupportCategory, st.get("cat") or "")
    if cat is None:
        return None
    if step == "detail":
        subs = [x for x in cat.subcategories or [] if x.strip()][:8]
        opts = [*subs, _say(ctx, "something_else")]
        i = _pick(opts, text)
        if i is not None:
            return solve(ctx, s, cat, subs[i] if i < len(subs) else None, None, complaint)
        if _leave(ctx, text, st):
            # Their own words describe it better than the list: use them.
            return solve(ctx, s, cat, text.strip()[:80], None, complaint)
        return _again(ctx, st, _say(ctx, "pick_detail"), opts)
    if step == "fixed":
        yes, no = _say(ctx, "yes_fixed"), _say(ctx, "not_fixed")
        i = _pick([yes, no], text)
        yn = "yes" if i == 0 else "no" if i == 1 else _yes_no(text)
        if yn == "yes":
            ctx.conv.resolved_by_bot = True
            return sb.Reply(_say(ctx, "glad"), "care", "care:fixed")
        if yn == "no":
            return solve(ctx, s, cat, st.get("sub"), st, False)
        if sb.TICKET_WORDS.search(fold(text)) or text.strip() == _say(ctx, "raise"):
            return begin_complaint(ctx, st)
        if _leave(ctx, text, st):
            return None
        return _again(ctx, st, _say(ctx, "did_it_work"), [yes, no])
    if step == "offer":
        opts = [_say(ctx, "raise"), ctx.say("talk_to_person"), _say(ctx, "no_thanks")]
        i = _pick(opts, text)
        yn = _yes_no(text)
        if i == 0 or (i is None and (yn == "yes" or sb.TICKET_WORDS.search(fold(text)))):
            return begin_complaint(ctx, st)
        if i == 1:
            return sb.handoff_reply(ctx)
        if i == 2 or yn == "no":
            return sb.Reply(_say(ctx, "ok_nothing"), "care", "care:declined")
        if _leave(ctx, text, st):
            return None
        return _again(ctx, st, _say(ctx, "offer"), opts)
    if step == "ask":
        qs = questions_for(cat, ctx.lang)
        q = int(st.get("q") or 0)
        if text.strip() == ctx.say("talk_to_person"):
            return None
        answers = [*(st.get("answers") or []), [qs[q] if q < len(qs) else "", text.strip()[:500]]]
        st = {**st, "answers": answers, "q": q + 1}
        if q + 1 < len(qs):
            return _reply(ctx, qs[q + 1], "ask", [], st)
        return show_draft(ctx, st)
    if step == "more":
        st = {**st, "more": [*(st.get("more") or []), text.strip()[:500]]}
        return show_draft(ctx, st)
    if step == "confirm":
        opts = [_say(ctx, "submit"), _say(ctx, "more"), _say(ctx, "cancel")]
        i = _pick(opts, text)
        yn = _yes_no(text)
        rest = {k: v for k, v in st.items() if k not in ("step", "miss")}
        if i == 0 or (i is None and yn == "yes"):
            return submit(ctx, rest)
        if i == 1:
            return _reply(ctx, _say(ctx, "more_q"), "more", [], rest)
        if i == 2 or yn == "no":
            return sb.Reply(_say(ctx, "ok_nothing"), "care", "care:cancelled")
        if _leave(ctx, text, st):
            return None
        return _again(ctx, st, _say(ctx, "confirm"), opts)
    return None
