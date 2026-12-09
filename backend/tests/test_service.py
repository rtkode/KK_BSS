"""Customer Service: chatbots, the public chat API (widget), automated answers, the knowledge
base, hand-over to a person, verified customers, AI answers (with a fake Claude), the
monitoring agent's alerts and the account tree."""

from __future__ import annotations

import hashlib
import hmac
import uuid
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from app.models import ChatConversation, Customer, CustomerService
from app.models.base import utcnow
from app.services import knowledge_library
from app.services import service_bot as sb
from app.services import service_monitor as mon
from tests.conftest import Session
from tests.test_network import partner_with_admin

API = "/api/v1/service"
CHAT = "/store-api/v1/chat"
MODS = {"support": "full", "service": "full"}


def _enable(admin: Session, pid: str) -> None:
    r = admin.put(f"/api/v1/partners/{pid}/access", json={"modules": MODS})
    assert r.status_code == 200, r.text


def _bot(s: Session, live: bool = True, **upd: Any) -> dict[str, Any]:
    r = s.post(f"{API}/bots", json={"name": "Acme Help"})
    assert r.status_code == 201, r.text
    bot = r.json()
    if live or upd:
        r = s.put(f"{API}/bots/{bot['id']}", json={"status": "live" if live else "draft", **upd})
        assert r.status_code == 200, r.text
        bot = r.json()
    return dict(bot)


def _start(s: Session, key: str, **body: Any) -> dict[str, Any]:
    r = s.client.post(f"{CHAT}/{key}/conversations", json={"visitor_id": "v1", **body})
    assert r.status_code == 200, r.text
    return dict(r.json())


def _say(s: Session, key: str, conv: dict[str, Any], text: str) -> dict[str, Any]:
    r = s.client.post(
        f"{CHAT}/{key}/conversations/{conv['id']}/messages",
        json={"token": conv["token"], "text": text},
    )
    assert r.status_code == 200, r.text
    return dict(r.json())


def _last_bot(state: dict[str, Any]) -> dict[str, Any]:
    return next(m for m in reversed(state["messages"]) if m["role"] == "bot")


def _run_monitor(admin: Session) -> int:
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        n = mon.run(db, app.state.settings)
        db.commit()
        return n


def test_bot_setup_widget_and_automated_answers(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)

    menu = acme.get("/api/v1/menu").json()
    group = next(m for m in menu if m["label"] == "Customer Service")
    assert [p["route_path"] for p in group["pages"]][:4] == [
        "/service",
        "/service/tickets",
        "/service/inbox",
        "/service/bots",
    ]

    bot = _bot(acme, live=False)
    key = bot["public_key"]
    assert key in bot["embed_script"] and "widget.js" in bot["embed_script"]
    assert bot["behaviour"]["ai_enabled"] and bot["appearance"]["position"] == "right"
    # Every account starts with the standard eSIM help articles.
    kb = acme.get(f"{API}/knowledge").json()
    assert len(kb) == len(knowledge_library.ARTICLES)
    assert {a["source"] for a in kb} == {"library"}

    # Not live: only the admin's preview opens it.
    assert acme.client.get(f"{CHAT}/{key}").status_code == 404
    r = acme.client.get(f"{CHAT}/{key}", params={"preview": bot["preview_token"]})
    assert r.status_code == 200 and r.json()["texts"]["en"]["greeting"]
    assert acme.client.get(f"{CHAT}/widget.js").status_code == 200

    # Look and texts are kept within bounds.
    r = acme.put(
        f"{API}/bots/{bot['id']}",
        json={
            "status": "live",
            "appearance": {
                "primary_color": "#e11d48",
                "position": "left",
                "width": 9999,
                "launcher_icon": "nope",
            },
            "texts": {"en": {"greeting": "Hey! Need an eSIM?", "starters": ["Plans for Japan"]}},
        },
    )
    assert r.status_code == 200, r.text
    app = r.json()["appearance"]
    assert app["primary_color"] == "#E11D48" and app["position"] == "left"
    assert app["width"] == 520 and app["launcher_icon"] == "chat"

    r = acme.post(
        f"{API}/answers",
        json={
            "name": "Opening hours",
            "triggers": ["opening hours", "when are you open"],
            "answer": "We're here 9:00-18:00, Monday to Friday.",
            "quick_replies": ["Thanks"],
        },
    )
    assert r.status_code == 201, r.text
    answer_id = r.json()["id"]

    conv = _start(acme, key, page_url="https://shop.acme.test/")
    assert conv["messages"][0]["body"] == "Hey! Need an eSIM?"
    assert conv["messages"][0]["quick_replies"] == ["Plans for Japan"]

    st = _say(acme, key, conv, "hello")
    assert _last_bot(st)["body"].startswith("Hello")
    st = _say(acme, key, conv, "What are your opening hours?")
    assert _last_bot(st)["body"].startswith("We're here") and _last_bot(st)["quick_replies"] == [
        "Thanks"
    ]
    assert acme.get(f"{API}/answers").json()[0]["hits"] == 1 and answer_id

    # From the knowledge base (no AI key anywhere): the install article.
    st = _say(acme, key, conv, "how can I install the esim on my iphone")
    m = _last_bot(st)
    assert "Settings" in m["body"] and m["sources"][0]["title"] == "Install your eSIM on iPhone"

    # Feedback on the answer counts for the article.
    r = acme.client.post(
        f"{CHAT}/{key}/conversations/{conv['id']}/feedback",
        json={"token": conv["token"], "message_id": m["id"], "value": 1},
    )
    assert r.status_code == 200
    arts = {a["title"]: a for a in acme.get(f"{API}/knowledge").json()}
    assert arts["Install your eSIM on iPhone"]["helpful"] == 1

    # Unknown: fallback offering a person; counts as unanswered.
    st = _say(acme, key, conv, "qwerty zzz blorb")
    assert _last_bot(st)["quick_replies"] == ["Talk to a person", "Raise a complaint"]

    # Spanish is picked up.
    st = _say(acme, key, conv, "hola, ¿cómo puedo instalar mi esim?")
    assert st["language"] == "es"

    # The inbox shows the chat; the transcript has everything.
    page = acme.get(f"{API}/conversations").json()
    assert page["total"] == 1 and page["items"][0]["unanswered"] == 1
    full = acme.get(f"{API}/conversations/{conv['id']}").json()
    assert [x["role"] for x in full["messages"]][:3] == ["bot", "visitor", "bot"]

    ov = acme.get(f"{API}/overview").json()
    assert ov["totals"]["chats"] == 1 and ov["unanswered"][0]["question"] == "qwerty zzz blorb"


def test_handoff_agent_reply_and_alerts(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme)
    key = bot["public_key"]
    conv = _start(acme, key, name="Ana")

    st = _say(acme, key, conv, "This is RIDICULOUS, my esim is not working and I want a refund!!")
    assert st["status"] == "bot"
    alerts = acme.get(f"{API}/alerts").json()["items"]
    kinds = {a["kind"] for a in alerts}
    assert {"negative_sentiment", "keyword"} <= kinds
    assert any(a["severity"] == "critical" for a in alerts if a["kind"] == "negative_sentiment")

    st = _say(acme, key, conv, "I want to talk to a human")
    assert st["status"] == "waiting"
    assert any(a["kind"] == "human_requested" for a in acme.get(f"{API}/alerts").json()["items"])
    assert acme.get(f"{API}/pulse").json()["waiting"] == 1

    # Nobody picked it up for a while: the monitor raises "waiting too long".
    app = acme.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get(ChatConversation, conv["id"])
        assert c is not None
        c.handoff_at = utcnow() - timedelta(minutes=20)
        db.commit()
    assert _run_monitor(acme) >= 1
    waits = [
        a for a in acme.get(f"{API}/alerts").json()["items"] if a["kind"] == "waiting_too_long"
    ]
    assert waits and waits[0]["severity"] == "critical"
    # Running again counts the same alert, not a new one.
    _run_monitor(acme)
    waits = [
        a for a in acme.get(f"{API}/alerts").json()["items"] if a["kind"] == "waiting_too_long"
    ]
    assert len(waits) == 1 and waits[0]["count"] == 2

    # A person answers: the hand-over alerts are resolved, the visitor sees the reply.
    r = acme.post(f"{API}/conversations/{conv['id']}/reply", json={"text": "Hi Ana, I'm on it."})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "agent" and r.json()["assigned_to"].startswith("boss@")
    r = acme.client.get(
        f"{CHAT}/{key}/conversations/{conv['id']}", params={"token": conv["token"], "after": 0}
    )
    roles = [m["role"] for m in r.json()["messages"]]
    assert roles[-2:] == ["system", "agent"]
    open_kinds = {
        a["kind"] for a in acme.get(f"{API}/alerts", params={"status": "open"}).json()["items"]
    }
    assert "human_requested" not in open_kinds and "waiting_too_long" not in open_kinds

    # While a person handles the chat the bot keeps quiet.
    st = _say(acme, key, conv, "thanks")
    assert st["messages"][-1]["role"] == "visitor"

    # An internal note isn't shown to the visitor.
    acme.post(
        f"{API}/conversations/{conv['id']}/reply", json={"text": "check order", "internal": True}
    )
    r = acme.client.get(f"{CHAT}/{key}/conversations/{conv['id']}", params={"token": conv["token"]})
    assert "check order" not in [m["body"] for m in r.json()["messages"]]

    # Closed and rated badly: a low-rating alert.
    acme.post(f"{API}/conversations/{conv['id']}/close")
    r = acme.client.post(
        f"{CHAT}/{key}/conversations/{conv['id']}/rate",
        json={"token": conv["token"], "rating": 1, "comment": "slow"},
    )
    assert r.status_code == 200
    low = [a for a in acme.get(f"{API}/alerts").json()["items"] if a["kind"] == "low_rating"]
    assert low and low[0]["detail"] == "slow"

    a = low[0]
    r = acme.post(f"{API}/alerts/{a['id']}/resolve", json={"note": "Called the customer"})
    assert r.status_code == 200 and r.json()["status"] == "resolved"


def test_verified_customer_sees_their_esims(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme)
    key = bot["public_key"]
    secret = acme.post(f"{API}/bots/{bot['id']}/identity-secret").json()["secret"]
    app = acme.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = Customer(
            id=str(uuid.uuid4()),
            tenant_id=uuid.UUID(acme_id),
            email="ana@example.com",
            first_name="Ana",
            extra={},
        )
        db.add(c)
        db.flush()
        db.add(
            CustomerService(
                id=str(uuid.uuid4()),
                tenant_id=c.tenant_id,
                customer_id=c.id,
                plan_name="Japan 5 GB",
                status="active",
                countries=["JP"],
                iccid="8988000000001234567",
                data_mb=5120,
                data_used_mb=1024,
            )
        )
        db.commit()

    # Not verified: asked for the email first.
    conv = _start(acme, key)
    st = _say(acme, key, conv, "how much data is left on my esim?")
    assert "email" in _last_bot(st)["body"] and "verify" in _last_bot(st)["actions"]

    # Wrong signature: not verified.
    conv = _start(acme, key, user_email="ana@example.com", user_signature="00" * 32)
    assert not conv["verified"]
    sig = hmac.new(secret.encode(), b"ana@example.com", hashlib.sha256).hexdigest()
    conv = _start(acme, key, user_email="ana@example.com", user_signature=sig)
    assert conv["verified"] and conv["name"] == "Ana"
    st = _say(acme, key, conv, "how much data is left on my esim?")
    cards = _last_bot(st)["cards"]
    assert cards[0]["title"] == "Japan 5 GB" and cards[0]["data_used_mb"] == 1024
    assert cards[0]["iccid"] == "…234567"

    # Another partner's chat can't see Acme's.
    globex_id, globex = partner_with_admin(admin, "Globex")
    _enable(admin, globex_id)
    assert globex.get(f"{API}/conversations/{conv['id']}").status_code == 404
    assert globex.get(f"{API}/bots/{bot['id']}").status_code == 404
    assert admin.get(f"{API}/bots/{bot['id']}").status_code == 200


def test_allowed_domains(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme, allowed_domains=["https://shop.acme.test/", "acme.test"])
    assert bot["allowed_domains"] == ["acme.test", "shop.acme.test"]
    key = bot["public_key"]
    r = acme.client.get(f"{CHAT}/{key}", headers={"origin": "https://evil.test"})
    assert r.status_code == 403
    r = acme.client.get(f"{CHAT}/{key}", headers={"origin": "https://www.acme.test"})
    assert r.status_code == 200


class FakeClient:
    """Answers like Claude would: first looks up the knowledge base, then replies."""

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self.create))

    def create(self, **kw: Any) -> Any:
        self.calls.append(kw)
        last = kw["messages"][-1]
        if isinstance(last["content"], list) and last["content"][0].get("type") == "tool_result":
            text = SimpleNamespace(type="text", text="Scan the QR code in Settings. 📱")
            return SimpleNamespace(stop_reason="end_turn", content=[text])
        use = SimpleNamespace(
            type="tool_use", id="t1", name="search_knowledge", input={"query": "install esim"}
        )
        return SimpleNamespace(stop_reason="tool_use", content=[use])


def test_ai_answers_with_tools(admin: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    fake = FakeClient()
    monkeypatch.setattr(sb, "client_factory", lambda key: fake)
    r = acme.put(f"{API}/ai", json={"api_key": "sk-ant-test-1234", "model": "claude-opus-5-5"})
    assert r.status_code == 200 and r.json()["has_key"] and r.json()["key_hint"] == "1234"
    bot = _bot(acme, behaviour={"instructions": "Always sign off with 'Acme team'."})
    assert bot["ai_available"] and bot["ai_source"] == "own"
    key = bot["public_key"]
    conv = _start(acme, key)
    st = _say(acme, key, conv, "I just got a new phone, what do I do with the eSIM?")
    m = _last_bot(st)
    assert m["body"].startswith("Scan the QR") and "install" in m["sources"][0]["title"].lower()
    call = fake.calls[0]
    assert call["model"] == "claude-opus-5-5" and call["fallbacks"] == "default"
    assert "Acme team" in call["system"] and call["output_config"] == {"effort": "low"}
    assert {t["name"] for t in call["tools"]} >= {
        "search_knowledge",
        "find_plans",
        "get_my_account",
    }

    # The AI failing falls back to the rules, and raises an alert.
    def boom(**kw: Any) -> Any:
        raise RuntimeError("overloaded")

    fake.beta.messages.create = boom
    st = _say(acme, key, conv, "how do I install the esim")
    assert _last_bot(st)["sources"]
    assert any(a["kind"] == "ai_error" for a in acme.get(f"{API}/alerts").json()["items"])

    # Switched off for the account by the platform: no AI.
    r = admin.put(
        f"/api/v1/partners/{acme_id}/access", json={"modules": MODS, "parts": {"service.ai": False}}
    )
    assert r.status_code == 200, r.text
    assert not acme.get(f"{API}/bots/{bot['id']}").json()["ai_allowed"]
