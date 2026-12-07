"""Chatbot automation: flow charts of questions, answers and actions that a chatbot follows.

An account draws a flow (`ChatFlow.nodes`) on a canvas: a **start**, then **messages** the bot
says, **questions** with buttons (yes/no or any number of options), each option leading to the
next node, **actions** (hand over to a person, open a support ticket, show a link, show the
customer's eSIMs, tag the chat, ask for a rating, jump to another flow) and **ends**.

A flow starts when the visitor's message matches one of its trigger phrases or they tap its menu
button, or (start_on "open") as soon as a chat opens. The bot then walks the chart: it says each
message, and stops at a question, showing the options as quick replies. Which question the chat
is waiting on is kept on that bot message (meta["flow"]), so nothing else is stored per chat.

The visitor's answer picks an option when it is the option's text (a tap), its number ("2"), a
yes or a no for a yes/no question, or contains the option's words. Anything else gets one "please
pick one of these"; a second miss, or a request for a person or a complaint, leaves the flow and
the bot answers as usual.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from sqlalchemy import or_, select

from app.models import ChatFlow
from app.services.service_bot import fold, words

if TYPE_CHECKING:
    from app.services.service_bot import Context, Reply

NODE_TYPES = ("start", "message", "question", "ask", "condition", "action", "end")
ACTIONS = ("handoff", "ticket", "link", "account", "tag", "rate", "flow", "plans")
# Actions after which the flow carries on to the node they point to; the others end it.
PASS_THROUGH = ("link", "tag", "plans")
# "ask" steps: what the bot collects and checks.
INPUTS = ("text", "name", "email", "phone", "number", "country")
# "condition" steps: what they check. Each has a Yes and a No way out.
CHECKS = ("has_email", "verified", "agents_online", "answer")
FIELD = re.compile(r"^[a-z][a-z0-9_]{0,23}$")
PHONE = re.compile(r"^\+?[0-9][0-9 ()./-]{5,22}$")
START_ON = ("words", "open")
MAX_NODES = 80
MAX_OPTIONS = 8
MAX_STEPS = 30
ID = re.compile(r"^[A-Za-z0-9_-]{1,24}$")

YES = {"yes", "y", "yeah", "yep", "yup", "sure", "ok", "okay", "correct", "right", "si", "claro",
       "vale", "afirmativo", "of course", "please"}  # fmt: skip
NO = {"no", "n", "nope", "nah", "not", "never", "negative", "nunca", "tampoco"}

SAY = {
    "en": {
        "pick": "Please choose one of the options below.",
        "done": "Thanks! Is there anything else I can help with?",
        "bad_email": "That doesn't look like an email address. Could you check it?",
        "bad_phone": "That doesn't look like a phone number. Please include the country code.",
        "bad_number": "Please answer with a number.",
        "bad_country": "I couldn't find that country. Could you write its name?",
        "bad_text": "Sorry, I didn't catch that. Could you write it again?",
        "yes": "Yes",
        "no": "No",
    },
    "es": {
        "pick": "Elige una de las opciones de abajo, por favor.",
        "done": "¡Gracias! ¿Te puedo ayudar en algo más?",
        "bad_email": "Eso no parece un correo electrónico. ¿Puedes revisarlo?",
        "bad_phone": "Eso no parece un número de teléfono. Incluye el código del país.",
        "bad_number": "Responde con un número, por favor.",
        "bad_country": "No encontré ese país. ¿Puedes escribir su nombre?",
        "bad_text": "Perdona, no lo entendí. ¿Puedes escribirlo otra vez?",
        "yes": "Sí",
        "no": "No",
    },
}


class FlowError(ValueError):
    pass


# ================================================================ the chart


def _s(v: Any, limit: int) -> str:
    return str(v or "").strip()[:limit]


def clean_nodes(raw: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Check a chart from the editor and keep only what the bot uses. Links to nodes that are
    not there are dropped (that path just ends)."""
    if not isinstance(raw, list) or not raw:
        raise FlowError("The flow is empty: it needs a start.")
    if len(raw) > MAX_NODES:
        raise FlowError(f"A flow can have at most {MAX_NODES} steps.")
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for n in raw:
        if not isinstance(n, dict):
            raise FlowError("A step of the flow is not valid.")
        nid = _s(n.get("id"), 24)
        if not ID.match(nid) or nid in seen:
            raise FlowError("Each step needs its own id.")
        seen.add(nid)
        kind = n.get("type")
        if kind not in NODE_TYPES:
            raise FlowError(f"Unknown step type: {kind}.")
        node: dict[str, Any] = {
            "id": nid,
            "type": kind,
            "x": max(-5000, min(20000, int(n.get("x") or 0))),
            "y": max(-5000, min(20000, int(n.get("y") or 0))),
            "text": _s(n.get("text"), 2000),
            "next": _s(n.get("next"), 24) or None,
        }
        if kind == "message" and not node["text"]:
            raise FlowError("A message step needs the text the bot says.")
        if kind == "question":
            if not node["text"]:
                raise FlowError("A question step needs the question.")
            opts = []
            oseen: set[str] = set()
            for o in n.get("options") or []:
                label = _s((o or {}).get("label"), 60)
                oid = _s((o or {}).get("id"), 24)
                if not label:
                    continue
                if not ID.match(oid) or oid in oseen:
                    raise FlowError("Each answer needs its own id.")
                oseen.add(oid)
                opts.append({"id": oid, "label": label, "next": _s(o.get("next"), 24) or None})
            if not opts:
                raise FlowError(f"The question “{node['text'][:40]}” needs at least one answer.")
            if len(opts) > MAX_OPTIONS:
                raise FlowError(f"A question can have at most {MAX_OPTIONS} answers.")
            node["options"] = opts
            node["next"] = None
        if kind == "ask":
            if not node["text"]:
                raise FlowError("A collect-info step needs the question to ask.")
            inp = str(n.get("input")) if n.get("input") in INPUTS else "text"
            node["input"] = inp
            fld = _s(n.get("field"), 24).lower() or inp
            if not FIELD.match(fld):
                raise FlowError("Collect-info step: the answer's name uses letters, digits and _.")
            node["field"] = fld
        if kind == "condition":
            check = n.get("check")
            if check not in CHECKS:
                raise FlowError("Choose what the condition step checks.")
            node["check"] = check
            if check == "answer":
                node["field"] = _s(n.get("field"), 24).lower()
                node["value"] = _s(n.get("value"), 80)
                if not node["field"] or not node["value"]:
                    raise FlowError("Condition step: choose the answer and the words to look for.")
            given = {(o or {}).get("id"): (o or {}).get("next") for o in n.get("options") or []}
            node["options"] = [
                {"id": f"{nid}y", "label": "Yes", "next": _s(given.get(f"{nid}y"), 24) or None},
                {"id": f"{nid}n", "label": "No", "next": _s(given.get(f"{nid}n"), 24) or None},
            ]
            node["next"] = None
        if kind == "action":
            act = n.get("action")
            if act not in ACTIONS:
                raise FlowError("Choose what the action step does.")
            node["action"] = act
            if act == "link":
                url = _s(n.get("url"), 500)
                if not url.startswith(("https://", "http://")):
                    raise FlowError("Link step: enter a full address starting with https://")
                node["url"] = url
                node["label"] = _s(n.get("label"), 80) or None
            if act == "tag":
                tag = _s(n.get("tag"), 40).lower()
                if not tag:
                    raise FlowError("Tag step: enter the tag to add to the chat.")
                node["tag"] = tag
            if act == "flow":
                node["flow_id"] = _s(n.get("flow_id"), 36) or None
                if not node["flow_id"]:
                    raise FlowError("Go-to-flow step: choose the flow to go to.")
            if act not in PASS_THROUGH:
                node["next"] = None
        if kind == "end":
            node["next"] = None
        out.append(node)
    starts = [n for n in out if n["type"] == "start"]
    if len(starts) != 1:
        raise FlowError("A flow needs exactly one start.")
    for n in out:
        if n["next"] not in seen or n["next"] == n["id"]:
            n["next"] = None
        for o in n.get("options", []):
            if o["next"] not in seen or o["next"] == n["id"]:
                o["next"] = None
    return out


def problems(nodes: list[dict[str, Any]]) -> list[dict[str, str]]:
    """What looks unfinished, for the editor: steps nothing leads to, answers that go nowhere."""
    by_id = {n["id"]: n for n in nodes}
    start = next((n for n in nodes if n["type"] == "start"), None)
    reach: set[str] = set()
    todo = [start["id"]] if start else []
    while todo:
        nid = todo.pop()
        if nid in reach or nid not in by_id:
            continue
        reach.add(nid)
        n = by_id[nid]
        todo += [x for x in [n.get("next"), *[o["next"] for o in n.get("options", [])]] if x]
    out = []
    for n in nodes:
        if n["id"] not in reach:
            out.append({"node": n["id"], "kind": "unreached"})
        if n["type"] == "start" and not n.get("next"):
            out.append({"node": n["id"], "kind": "no_next"})
        for o in n.get("options", []):
            if not o["next"]:
                out.append({"node": n["id"], "kind": "option_open", "option": o["id"]})
    return out


def start_node(flow: ChatFlow) -> dict[str, Any] | None:
    return next((n for n in flow.nodes or [] if n.get("type") == "start"), None)


# ================================================================ which flow


def flows_for(ctx: Context) -> list[ChatFlow]:
    if not ctx.beh.get("use_flows", True):
        return []  # chatbot automation is switched off for this chatbot
    rows = ctx.db.scalars(
        select(ChatFlow)
        .where(
            ChatFlow.tenant_id == ctx.bot.tenant_id,
            ChatFlow.is_active.is_(True),
            or_(ChatFlow.bot_id.is_(None), ChatFlow.bot_id == ctx.bot.id),
        )
        .order_by(ChatFlow.priority.desc(), ChatFlow.created_at)
    )
    return [f for f in rows if not f.language or f.language == ctx.lang]


def menu_labels(ctx: Context) -> list[str]:
    """Buttons that start a flow, shown with the greeting."""
    return [f.menu_label for f in flows_for(ctx) if f.menu_label and f.start_on == "words"]


def _triggered(f: ChatFlow, text: str) -> bool:
    t = fold(text).strip(" ?!.¿¡")
    if f.menu_label and t == fold(f.menu_label).strip(" ?!.¿¡"):
        return True
    for trig in f.triggers or []:
        ft = fold(trig).strip(" ?!.¿¡")
        if ft and re.search(rf"(^|\W){re.escape(ft)}($|\W)", t):
            return True
    return False


# ================================================================ walking the chart


@dataclass
class _Walk:
    bodies: list[str] = field(default_factory=list)
    quick: list[str] = field(default_factory=list)
    sources: list[dict[str, Any]] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)
    cards: list[dict[str, Any]] = field(default_factory=list)
    end: Reply | None = None  # a reply an action made (hand-over, ticket, account...)
    state: dict[str, Any] | None = None


def _hit_option(flow: ChatFlow, nid: str, oid: str) -> None:
    hits = dict(flow.node_hits or {})
    key = f"{nid}:{oid}"
    hits[key] = int(hits.get(key, 0)) + 1
    flow.node_hits = hits


def _hit(flow: ChatFlow, nid: str) -> None:
    hits = dict(flow.node_hits or {})
    hits[nid] = int(hits.get(nid, 0)) + 1
    flow.node_hits = hits


def fill(text: str, data: dict[str, str]) -> str:
    """Put the visitor's answers into a text: "Thanks {name}!"."""
    if not data or "{" not in text:
        return text
    return re.sub(r"\{([a-z][a-z0-9_]{0,23})\}", lambda m: data.get(m.group(1), m.group(0)), text)


def check(ctx: Context, n: dict[str, Any], data: dict[str, str]) -> bool:
    """A condition step: is it a yes?"""
    from app.services import service_bot as sb

    c = n.get("check")
    if c == "has_email":
        return bool(ctx.conv.email or data.get("email"))
    if c == "verified":
        return bool(ctx.conv.verified_by and ctx.conv.customer_id)
    if c == "agents_online":
        return sb.agents_available(ctx)
    if c == "answer":
        got = fold(data.get(n.get("field") or "", ""))
        want = [w for w in (fold(x).strip() for x in str(n.get("value") or "").split(",")) if w]
        return any(re.search(rf"(^|\W){re.escape(w)}($|\W)", got) for w in want)
    return False


def run(
    ctx: Context, flow: ChatFlow, node_id: str | None, data: dict[str, str] | None = None
) -> Reply:
    """Say what the chart says from `node_id` on, up to the next question or the end."""
    from app.services import service_bot as sb

    data = dict(data or {})
    w = _Walk()
    nodes = {n["id"]: n for n in flow.nodes or []}
    cur = node_id
    steps = 0
    finished = True
    while cur and steps < MAX_STEPS:
        steps += 1
        n = nodes.get(cur)
        if n is None:
            break
        _hit(flow, cur)
        kind = n["type"]
        cur = n.get("next")
        if kind in ("message", "end", "start"):
            if n.get("text"):
                w.bodies.append(fill(n["text"], data))
            if kind == "end":
                break
            continue
        if kind in ("question", "ask"):
            w.bodies.append(fill(n["text"], data))
            w.quick = [o["label"] for o in n.get("options", [])]
            w.state = {"id": flow.id, "node": n["id"], "miss": 0, "data": data}
            finished = False
            break
        if kind == "condition":
            yes = check(ctx, n, data)
            opt = next(
                (o for o in n.get("options", []) if o["id"].endswith("y" if yes else "n")), None
            )
            if opt is not None:
                _hit_option(flow, n["id"], opt["id"])
            cur = opt.get("next") if opt else None
            continue
        # an action
        act = n.get("action")
        if n.get("text"):
            w.bodies.append(fill(n["text"], data))
        if act == "link":
            w.sources.append({"title": n.get("label") or n["url"], "url": n["url"]})
            w.actions.append("link")
        elif act == "tag":
            ctx.conv.tags = sorted({*(ctx.conv.tags or []), n["tag"]})
        elif act == "handoff":
            flow.handoffs = (flow.handoffs or 0) + 1
            w.end = sb.handoff_reply(ctx)
        elif act == "ticket":
            if not sb.tickets_allowed(ctx):
                flow.handoffs = (flow.handoffs or 0) + 1
                w.end = sb.handoff_reply(ctx)
            elif not ctx.conv.email:
                w.end = sb.Reply(ctx.say("ticket_email"), "ticket", "ticket_email")
            else:
                w.end = sb._open_ticket(ctx, _transcript(flow, ctx, data))
        elif act == "account":
            w.end = sb.account_reply(ctx)
        elif act == "rate":
            w.actions.append("rate")
        elif act == "plans":
            cat = sb.catalogue_reply(ctx, data.get("country") or "plans")
            if cat is not None:
                w.bodies.append(cat.body)
                w.cards += cat.cards
        elif act == "flow":
            other = ctx.db.get(ChatFlow, n.get("flow_id") or "")
            if other is not None and other.tenant_id == flow.tenant_id and other.id != flow.id:
                flow.finished = (flow.finished or 0) + 1
                other.runs = (other.runs or 0) + 1
                st = start_node(other)
                r = run(ctx, other, st["id"] if st else None, data)
                r.body = "\n\n".join([*w.bodies, r.body]) if w.bodies else r.body
                return r
    if finished:
        flow.finished = (flow.finished or 0) + 1
    return _reply(ctx, flow, w)


def _reply(ctx: Context, flow: ChatFlow, w: _Walk) -> Reply:
    from app.services import service_bot as sb

    intent = f"flow:{flow.name}"[:60]
    if w.end is not None:
        r = w.end
        r.body = "\n\n".join([*w.bodies, r.body]) if w.bodies else r.body
        r.sources = [*w.sources, *r.sources]
        r.actions = [*w.actions, *r.actions]
        r.cards = [*w.cards, *r.cards]
        return r
    body = "\n\n".join(w.bodies) or SAY.get(ctx.lang, SAY["en"])["done"]
    r = sb.Reply(
        body,
        "flow",
        intent,
        quick_replies=w.quick,
        sources=w.sources,
        actions=w.actions,
        cards=w.cards if ctx.beh.get("show_plan_cards", True) else [],
    )
    r.flow = w.state
    return r


def _transcript(flow: ChatFlow, ctx: Context, data: dict[str, str] | None = None) -> str:
    """What the visitor answered in the flow, for the ticket."""
    from app.models import ChatMessage

    rows = ctx.db.scalars(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == ctx.conv.id, ChatMessage.role == "visitor")
        .order_by(ChatMessage.seq.desc())
        .limit(6)
    )
    said = [m.body for m in rows][::-1]
    text = f"{flow.name}: " + " / ".join(said) if said else flow.name
    if data:
        text += "\n\n" + "\n".join(f"{k}: {v}" for k, v in data.items())
    return text


# ================================================================ the visitor's answer


def _yes_no(text: str) -> str | None:
    ws = set(words(text)) | {fold(text).strip(" ?!.¿¡")}
    y, n = bool(ws & YES), bool(ws & NO)
    return "yes" if y and not n else "no" if n and not y else None


def pick(options: list[dict[str, Any]], text: str) -> dict[str, Any] | None:
    t = fold(text).strip(" ?!.¿¡")
    if not t:
        return None
    for o in options:
        if fold(o["label"]).strip(" ?!.¿¡") == t:
            return o
    if t.isdigit() and 1 <= int(t) <= len(options):
        return options[int(t) - 1]
    yn = _yes_no(text)
    if yn:
        for o in options:
            if _yes_no(o["label"]) == yn:
                return o
    hits = [
        o
        for o in options
        if (ft := fold(o["label"]).strip(" ?!.¿¡"))
        and re.search(rf"(^|\W){re.escape(ft)}($|\W)", t)
    ]
    if len(hits) == 1:
        return hits[0]
    if len(t) >= 3:
        hits = [o for o in options if re.search(rf"(^|\W){re.escape(t)}($|\W)", fold(o["label"]))]
        if len(hits) == 1:
            return hits[0]
    return None


def waiting_on(ctx: Context) -> dict[str, Any] | None:
    """The question the chat is waiting on, from the bot's last message."""
    from app.models import ChatMessage

    last = ctx.db.scalar(
        select(ChatMessage)
        .where(ChatMessage.conversation_id == ctx.conv.id, ChatMessage.role == "bot")
        .order_by(ChatMessage.seq.desc())
    )
    st = (last.meta or {}).get("flow") if last else None
    return st if isinstance(st, dict) and st.get("node") else None


def continue_flow(ctx: Context, text: str) -> Reply | None:
    """The visitor answered a flow's question: follow the option they picked."""
    from app.services import service_bot as sb

    st = waiting_on(ctx)
    if st is None or not ctx.beh.get("use_flows", True):
        return None
    flow = ctx.db.get(ChatFlow, st.get("id") or "")
    if flow is None or not flow.is_active or flow.tenant_id != ctx.bot.tenant_id:
        return None
    node = next((n for n in flow.nodes or [] if n["id"] == st["node"]), None)
    if node is None or node["type"] not in ("question", "ask"):
        return None
    data = {str(k): str(v) for k, v in (st.get("data") or {}).items()}
    say = SAY.get(ctx.lang, SAY["en"])
    if node["type"] == "ask":
        return _answer_ask(ctx, flow, node, st, data, text)
    opt = pick(node.get("options", []), text)
    if opt is not None:
        _hit_option(flow, node["id"], opt["id"])
        if not opt.get("next"):
            flow.finished = (flow.finished or 0) + 1
            return sb.Reply(say["done"], "flow", f"flow:{flow.name}"[:60])
        return run(ctx, flow, opt["next"], data)
    ft = fold(text)
    leave = (
        int(st.get("miss") or 0) >= 1
        or sb.HANDOFF_WORDS.search(ft) is not None
        or sb.TICKET_WORDS.search(ft) is not None
        or text.strip() in (ctx.say("talk_to_person"), ctx.say("raise_ticket"))
        or len(words(text)) > 8
    )
    if leave:
        return None
    r = sb.Reply(
        say["pick"] + "\n\n" + fill(node["text"], data),
        "flow",
        f"flow:{flow.name}"[:60],
        quick_replies=[o["label"] for o in node.get("options", [])],
    )
    r.flow = {"id": flow.id, "node": node["id"], "miss": 1, "data": data}
    return r


def read_input(ctx: Context, kind: str, text: str) -> str | None:
    """The visitor's answer to a collect-info step, cleaned, or None when it isn't one."""
    from app.services import service_bot as sb

    t = text.strip()
    if kind == "email":
        m = sb.EMAIL.search(t)
        return m.group(0).lower()[:254] if m else None
    if kind == "phone":
        return t if PHONE.match(t) and 6 <= sum(ch.isdigit() for ch in t) <= 15 else None
    if kind == "number":
        m = re.search(r"-?\d+(?:[.,]\d+)?", t)
        return m.group(0).replace(",", ".") if m else None
    if kind == "country":
        c = sb.find_country(ctx.db, t)
        return c.name if c else None
    if kind == "name":
        name = re.sub(r"^(my name is|i am|i'm|me llamo|soy)\s+", "", t, flags=re.I).strip(" .!")
        return name[:120] if name and len(name.split()) <= 5 else None
    return t[:500] or None


def _answer_ask(
    ctx: Context,
    flow: ChatFlow,
    node: dict[str, Any],
    st: dict[str, Any],
    data: dict[str, str],
    text: str,
) -> Reply | None:
    from app.services import service_bot as sb

    kind = node.get("input") or "text"
    value = read_input(ctx, kind, text)
    if value is not None:
        data[node.get("field") or kind] = value
        if kind == "email" and not ctx.conv.email:
            ctx.conv.email = value
        if kind == "name" and not ctx.conv.name:
            ctx.conv.name = value
        _hit_option(flow, node["id"], "ok")
        if not node.get("next"):
            flow.finished = (flow.finished or 0) + 1
            return sb.Reply(SAY.get(ctx.lang, SAY["en"])["done"], "flow", f"flow:{flow.name}"[:60])
        return run(ctx, flow, node["next"], data)
    ft = fold(text)
    if (
        int(st.get("miss") or 0) >= 1
        or sb.HANDOFF_WORDS.search(ft) is not None
        or text.strip() in (ctx.say("talk_to_person"), ctx.say("raise_ticket"))
    ):
        return None
    r = sb.Reply(
        SAY.get(ctx.lang, SAY["en"]).get(f"bad_{kind}") or SAY["en"]["bad_text"],
        "flow",
        f"flow:{flow.name}"[:60],
    )
    r.flow = {"id": flow.id, "node": node["id"], "miss": 1, "data": data}
    return r


def start_by_words(ctx: Context, text: str) -> Reply | None:
    """A flow whose trigger phrase (or menu button) the visitor wrote."""
    for f in flows_for(ctx):
        if f.start_on == "words" and _triggered(f, text):
            return begin(ctx, f)
    return None


def opening(ctx: Context) -> Reply | None:
    """A flow that starts as soon as a chat opens."""
    for f in flows_for(ctx):
        if f.start_on == "open":
            return begin(ctx, f)
    return None


def begin(ctx: Context, f: ChatFlow) -> Reply:
    f.runs = (f.runs or 0) + 1
    st = start_node(f)
    if st is None:
        return run(ctx, f, None)
    return run(ctx, f, st["id"])


# ================================================================ ready-made flows


def _q(nid: str, x: int, y: int, text: str, *opts: tuple[str, str | None]) -> dict[str, Any]:
    return {
        "id": nid, "type": "question", "x": x, "y": y, "text": text, "next": None,
        "options": [{"id": f"{nid}o{i}", "label": lab, "next": nxt}
                    for i, (lab, nxt) in enumerate(opts, start=1)],
    }  # fmt: skip


def _n(nid: str, kind: str, x: int, y: int, text: str = "", nxt: str | None = None,
       **kw: Any) -> dict[str, Any]:  # fmt: skip
    return {"id": nid, "type": kind, "x": x, "y": y, "text": text, "next": nxt, **kw}


def template(name: str) -> list[dict[str, Any]]:
    """The chart a new flow starts from."""
    if name == "yes_no":
        return [
            _n("start", "start", 40, 200, nxt="q1"),
            _q("q1", 320, 170, "Did that answer your question?", ("Yes", "yes"), ("No", "no")),
            _n("yes", "end", 660, 80, "Great! Happy travels. ✈️"),
            _n(
                "no",
                "action",
                660,
                300,
                "Sorry about that. Let me get someone from our team.",
                action="handoff",
            ),
        ]
    if name == "menu":
        return [
            _n("start", "start", 40, 300, nxt="menu"),
            _q("menu", 300, 260, "Hi! What can I help you with?",
               ("Buy an eSIM", "buy"), ("My eSIM isn't working", "roam"),
               ("Something else", "person")),
            _n("buy", "message", 640, 40, "We have plans for over 150 destinations, "
               "from 1 GB to unlimited.", "shop"),
            _n("shop", "action", 960, 40, "", "end1", action="link", url="https://example.com",
               label="See all plans"),
            _n("end1", "end", 1280, 60, "Anything else? Just ask!"),
            _q("roam", 640, 260, "Have you turned on data roaming for the eSIM?",
               ("Yes", "fixed"), ("No", "howto")),
            _n("howto", "message", 960, 380, "Go to Settings > Mobile data > your eSIM and turn "
               "on Data Roaming. It's safe: you won't be charged extra.", "again"),
            _q("again", 1280, 360, "Is it working now?", ("Yes", "end2"), ("No", "fixed")),
            _n("end2", "end", 1600, 300, "Great! Enjoy your trip. ✈️"),
            _n("fixed", "action", 1600, 480, "Let's get this sorted. I'll open a ticket for our "
               "team.", action="ticket"),
            _n("person", "action", 640, 560, "", action="handoff"),
        ]  # fmt: skip
    if name == "lead":
        return [
            _n("start", "start", 40, 240, nxt="name"),
            _n("name", "ask", 300, 220, "Happy to help! What's your name?", "email",
               input="name", field="name"),
            _n("email", "ask", 600, 220, "Thanks {name}! What's your email, in case we get "
               "cut off?", "need", input="email", field="email"),
            _n("need", "ask", 900, 220, "What can we help you with?", "online", input="text",
               field="need"),
            {**_n("online", "condition", 1200, 220, check="agents_online"),
             "options": [{"id": "onliney", "label": "Yes", "next": "agent"},
                         {"id": "onlinen", "label": "No", "next": "ticket"}]},
            _n("agent", "action", 1500, 120, "Connecting you with our team now…",
               action="handoff"),
            _n("ticket", "action", 1500, 340, "Our team is away right now. I'll open a ticket "
               "and we'll email you at {email}.", action="ticket"),
        ]  # fmt: skip
    return [_n("start", "start", 40, 200)]


TEMPLATES = ("blank", "yes_no", "menu", "lead")
