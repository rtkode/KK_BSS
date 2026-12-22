"""WhatsApp agents: a customer who asks for a person stays in the chat widget while an agent
answers from WhatsApp (Meta Cloud API and Twilio, with fake providers)."""

from __future__ import annotations

import hashlib
import hmac
import json
from collections.abc import Iterator
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qsl

import httpx
import pytest
from sqlalchemy import select

from app.models import ChatConversation, ServiceWaAgent, ServiceWhatsApp
from app.models.base import utcnow
from app.services import service_whatsapp as wa_svc
from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_service import API, _bot, _enable, _run_monitor, _say, _start

WA = "/store-api/v1/whatsapp"


class FakeProvider:
    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []
        self.fail_to: set[str] = set()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        n = len(self.sent) + 1
        if request.url.host == "api.twilio.com":
            form = dict(parse_qsl(request.content.decode()))
            self.sent.append({"provider": "twilio", **form})
            return httpx.Response(201, json={"sid": f"SM{n:04d}"})
        body = json.loads(request.content)
        assert request.headers["authorization"] == "Bearer meta-token"
        if body["to"] in self.fail_to:
            return httpx.Response(400, json={"error": {"message": "Re-engagement", "code": 131047}})
        self.sent.append({"provider": "meta", **body})
        return httpx.Response(200, json={"messages": [{"id": f"wamid.{n}"}]})

    def texts(self, to: str) -> list[str]:
        return [
            m["text"]["body"]
            for m in self.sent
            if m.get("type") == "text" and m["to"] == to.lstrip("+")
        ]


@pytest.fixture
def fake() -> Iterator[FakeProvider]:
    f = FakeProvider()
    wa_svc.transport_override = httpx.MockTransport(f)
    yield f
    wa_svc.transport_override = None


def _setup(s: Session, **extra: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    bot = _bot(s)
    body = {
        "enabled": True,
        "provider": "meta",
        "phone_number_id": "1055",
        "access_token": "meta-token",
        "app_secret": "app-secret",
        "display_number": "+34 600 000 000",
        "template_name": "new_chat",
        **extra,
    }
    r = s.put(f"{API}/bots/{bot['id']}/whatsapp", json=body)
    assert r.status_code == 200, r.text
    return bot, r.json()


def _agent(s: Session, bot: dict[str, Any], name: str, number: str) -> dict[str, Any]:
    r = s.post(f"{API}/bots/{bot['id']}/whatsapp/agents", json={"name": name, "phone": number})
    assert r.status_code == 201, r.text
    return dict(next(a for a in r.json()["agents"] if a["name"] == name))


def _inbound(
    s: Session, wa: dict[str, Any], sender: str, text: str, mid: str, reply_to: str | None = None
) -> httpx.Response:
    m: dict[str, Any] = {
        "from": sender.lstrip("+"),
        "id": mid,
        "timestamp": "1764756000",
        "type": "text",
        "text": {"body": text},
    }
    if reply_to:
        m["context"] = {"from": "34600000000", "id": reply_to}
    payload = {
        "object": "whatsapp_business_account",
        "entry": [{"id": "waba", "changes": [{"field": "messages", "value": {"messages": [m]}}]}],
    }
    raw = json.dumps(payload).encode()
    sig = "sha256=" + hmac.new(b"app-secret", raw, hashlib.sha256).hexdigest()
    key = wa["webhook_url"].rsplit("/", 1)[1]
    return s.client.post(
        f"{WA}/{key}",
        content=raw,
        headers={"content-type": "application/json", "x-hub-signature-256": sig},
    )


def _open_window(s: Session, agent_id: str) -> None:
    app = s.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        a = db.get(ServiceWaAgent, agent_id)
        assert a is not None
        a.last_inbound_at = utcnow()
        db.commit()


def test_whatsapp_agent_answers_in_the_widget(admin: Session, fake: FakeProvider) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot, wa = _setup(acme)
    assert wa["configured"] and wa["has_access_token"] and wa["display_number"] == "+34600000000"
    assert "/store-api/v1/whatsapp/wa_" in wa["webhook_url"]
    key = wa["webhook_url"].rsplit("/", 1)[1]

    # Meta checks the webhook address with the verify token.
    r = acme.client.get(
        f"{WA}/{key}",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": wa["verify_token"],
            "hub.challenge": "42",
        },
    )
    assert r.status_code == 200 and r.text == "42"
    bad = {"hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1"}
    assert acme.client.get(f"{WA}/{key}", params=bad).status_code == 403

    luis = _agent(acme, bot, "Luis", "+34 611 111 111")
    _open_window(acme, luis["id"])

    conv = _start(acme, bot["public_key"], name="Ana")
    _say(acme, bot["public_key"], conv, "My esim is not working")
    st = _say(acme, bot["public_key"], conv, "I want to talk to a human")
    assert st["status"] == "waiting"

    # Luis got the chat on WhatsApp, with its reference and the latest messages.
    intro = fake.texts("+34611111111")[-1]
    assert "New chat #" in intro and "Ana" in intro and "My esim is not working" in intro
    app = acme.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get(ChatConversation, conv["id"])
        assert c is not None and c.wa_state == "sent" and c.wa_ref
        ref = c.wa_ref
    intro_id = f"wamid.{len(fake.sent)}"

    # The customer writes again: it goes to Luis.
    _say(acme, bot["public_key"], conv, "Are you there?")
    assert fake.texts("+34611111111")[-1] == f"#{ref} Ana: Are you there?"

    # Luis answers by replying to the chat's message: the customer sees it in the widget.
    r = _inbound(acme, wa, "+34611111111", "Hi Ana, I'm Luis. Let me check.", "in.1", intro_id)
    assert r.status_code == 200 and r.json()["handled"] == ["relayed"]
    st = acme.client.get(
        f"/store-api/v1/chat/{bot['public_key']}/conversations/{conv['id']}",
        params={"token": conv["token"]},
    ).json()
    assert st["status"] == "agent"
    agent_msgs = [m for m in st["messages"] if m["role"] == "agent"]
    assert agent_msgs[-1]["body"] == "Hi Ana, I'm Luis. Let me check."
    assert agent_msgs[-1]["author"] == "Luis"

    # The same message delivered twice (WhatsApp retries) is kept once.
    r = _inbound(acme, wa, "+34611111111", "Hi Ana, I'm Luis. Let me check.", "in.1", intro_id)
    assert r.json()["handled"] == ["duplicate"]

    # A wrong signature is refused.
    key = wa["webhook_url"].rsplit("/", 1)[1]
    r = acme.client.post(f"{WA}/{key}", content=b"{}", headers={"x-hub-signature-256": "sha256=00"})
    assert r.status_code == 401

    # The inbox shows who has it and every message.
    full = acme.get(f"{API}/conversations/{conv['id']}").json()
    assert full["assigned_to"] == "WhatsApp · Luis" and full["wa_ref"] == ref
    assert any(m["body"] == "Are you there?" for m in full["messages"])

    # A second chat: Luis has two; a plain message goes to the one he got last, "#REF" picks.
    conv2 = _start(acme, bot["public_key"], name="Ben", visitor_id="v2")
    _say(acme, bot["public_key"], conv2, "talk to a person please")
    with app.state.database.session() as db:
        c2 = db.get(ChatConversation, conv2["id"])
        assert c2 is not None and c2.wa_agent_id == luis["id"]
        ref2 = c2.wa_ref
    assert ref2 != ref
    _inbound(acme, wa, "+34611111111", "list", "in.2")
    listing = fake.texts("+34611111111")[-1]
    assert f"#{ref}" in listing and f"#{ref2}" in listing
    _inbound(acme, wa, "+34611111111", "Hello Ben!", "in.3")
    _inbound(acme, wa, "+34611111111", f"#{ref} Found it: turn on data roaming.", "in.4")
    b_msgs = acme.get(f"{API}/conversations/{conv2['id']}").json()["messages"]
    a_msgs = acme.get(f"{API}/conversations/{conv['id']}").json()["messages"]
    assert any(m["body"] == "Hello Ben!" for m in b_msgs)
    assert a_msgs[-1]["body"] == "Found it: turn on data roaming."

    # "end" closes the chat Luis is on; the customer can rate it.
    _inbound(acme, wa, "+34611111111", f"end #{ref}", "in.5")
    st = acme.get(f"{API}/conversations/{conv['id']}").json()
    assert st["status"] == "closed"

    # Customer closes the other one: Luis is told.
    r = acme.client.post(
        f"/store-api/v1/chat/{bot['public_key']}/conversations/{conv2['id']}/close",
        json={"token": conv2["token"]},
    )
    assert r.status_code == 200
    assert fake.texts("+34611111111")[-1] == f"#{ref2} closed by the customer."

    # Unknown numbers are ignored.
    r = _inbound(acme, wa, "+44700000000", "hello?", "in.6")
    assert r.json()["handled"] == ["unknown_sender"]


def test_template_outside_the_window_and_routing(admin: Session, fake: FakeProvider) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot, _ = _setup(acme, max_chats_per_agent=1, accept_minutes=2)
    luis = _agent(acme, bot, "Luis", "+34611111111")
    marta = _agent(acme, bot, "Marta", "+34622222222")
    _open_window(acme, marta["id"])
    _open_window(acme, luis["id"])

    # Least busy: the first chat to one, the second to the other.
    c1 = _start(acme, bot["public_key"], name="Ana")
    _say(acme, bot["public_key"], c1, "talk to a human")
    c2 = _start(acme, bot["public_key"], name="Ben", visitor_id="v2")
    _say(acme, bot["public_key"], c2, "talk to a human")
    app = acme.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        a1 = db.get(ChatConversation, c1["id"])
        a2 = db.get(ChatConversation, c2["id"])
        assert a1 is not None and a2 is not None
        assert {a1.wa_agent_id, a2.wa_agent_id} == {luis["id"], marta["id"]}

    # Both full (one chat each): a third customer waits in the website inbox.
    c3 = _start(acme, bot["public_key"], name="Cleo", visitor_id="v3")
    st = _say(acme, bot["public_key"], c3, "talk to a human")
    assert st["status"] == "waiting"
    with app.state.database.session() as db:
        a3 = db.get(ChatConversation, c3["id"])
        assert a3 is not None and a3.wa_agent_id is None

    # An agent outside the 24-hour window gets the template; the chat follows his answer.
    bot2, wa2 = _setup(acme)
    pedro = _agent(acme, bot2, "Pedro", "+34633333333")
    c4 = _start(acme, bot2["public_key"], name="Dani", visitor_id="v4")
    _say(acme, bot2["public_key"], c4, "talk to a human")
    tpl = fake.sent[-1]
    assert tpl["type"] == "template" and tpl["template"]["name"] == "new_chat"
    params = [p["text"] for p in tpl["template"]["components"][0]["parameters"]]
    assert params[1] == "Dani"
    with app.state.database.session() as db:
        a4 = db.get(ChatConversation, c4["id"])
        assert a4 is not None and a4.wa_state == "pending"
    _inbound(acme, wa2, "+34633333333", "ok", "in.p1")
    assert "New chat #" in fake.texts("+34633333333")[0]
    with app.state.database.session() as db:
        a4 = db.get(ChatConversation, c4["id"])
        assert a4 is not None and a4.wa_state == "sent"
        assert a4.status == "agent"  # "ok" went to the customer
    del pedro

    # Nobody answered the first chat in time: the monitor moves it to the other agent.
    bot3, _ = _setup(acme, accept_minutes=2)
    x = _agent(acme, bot3, "Xavi", "+34644444444")
    y = _agent(acme, bot3, "Yolanda", "+34655555555")
    _open_window(acme, x["id"])
    _open_window(acme, y["id"])
    c5 = _start(acme, bot3["public_key"], name="Eva", visitor_id="v5")
    _say(acme, bot3["public_key"], c5, "talk to a human")
    with app.state.database.session() as db:
        a5 = db.get(ChatConversation, c5["id"])
        assert a5 is not None
        first = a5.wa_agent_id
        a5.wa_assigned_at = utcnow() - timedelta(minutes=5)
        db.commit()
    _run_monitor(acme)
    with app.state.database.session() as db:
        a5 = db.get(ChatConversation, c5["id"])
        assert a5 is not None and a5.wa_agent_id not in (None, first)


def test_failures_fall_back_to_the_inbox(admin: Session, fake: FakeProvider) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot, _ = _setup(acme, template_name="")
    _agent(acme, bot, "Luis", "+34611111111")
    fake.fail_to.add("34611111111")
    conv = _start(acme, bot["public_key"], name="Ana")
    st = _say(acme, bot["public_key"], conv, "talk to a human")
    assert st["status"] == "waiting"
    full = acme.get(f"{API}/conversations/{conv['id']}").json()
    assert full["wa_ref"] is None
    alerts = acme.get(f"{API}/alerts").json()["items"]
    assert any(a["kind"] == "whatsapp" for a in alerts)
    wa = acme.get(f"{API}/bots/{bot['id']}/whatsapp").json()
    assert "131047" in (wa["last_error"] or "")

    # Can't switch on without the details.
    r = acme.put(f"{API}/bots/{bot['id']}/whatsapp", json={"enabled": True, "provider": "twilio"})
    assert r.status_code == 422


def test_twilio(admin: Session, fake: FakeProvider) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme)
    r = acme.put(
        f"{API}/bots/{bot['id']}/whatsapp",
        json={
            "enabled": True,
            "provider": "twilio",
            "twilio_account_sid": "AC123",
            "twilio_auth_token": "tw-token",
            "display_number": "+14155238886",
        },
    )
    assert r.status_code == 200, r.text
    wa = r.json()
    assert wa["webhook_url"].endswith("/twilio")
    luis = _agent(acme, bot, "Luis", "+34611111111")
    _open_window(acme, luis["id"])
    conv = _start(acme, bot["public_key"], name="Ana")
    _say(acme, bot["public_key"], conv, "talk to a human")
    sent = fake.sent[-1]
    assert sent["From"] == "whatsapp:+14155238886" and sent["To"] == "whatsapp:+34611111111"
    assert "New chat #" in sent["Body"]

    url = wa["webhook_url"]
    path = "/" + url.split("/", 3)[3]
    form = {"From": "whatsapp:+34611111111", "Body": "Hello from Twilio", "MessageSid": "SMin1"}
    # The test client's address is http://testserver.
    signed = wa_svc.twilio_signature("tw-token", "http://testserver" + path, form)
    r = acme.client.post(path, data=form, headers={"x-twilio-signature": signed})
    assert r.status_code == 200, r.text
    msgs = acme.get(f"{API}/conversations/{conv['id']}").json()["messages"]
    assert msgs[-1]["body"] == "Hello from Twilio"
    r = acme.client.post(path, data=form, headers={"x-twilio-signature": "bad"})
    assert r.status_code == 401


def test_unsigned_meta_messages_are_refused(admin: Session, fake: FakeProvider) -> None:
    pid, acme = partner_with_admin(admin, "Unsigned")
    _enable(admin, pid)
    bot, wa = _setup(acme)
    key = wa["webhook_url"].rsplit("/", 1)[1]
    r = acme.client.post(f"{WA}/{key}", content=b"{}")
    assert r.status_code == 401 and r.json()["detail"] == "bad_signature"
    # WhatsApp can't be on without the secret that proves who is writing.
    body = {"enabled": True, "provider": "meta", "phone_number_id": "1055",
            "access_token": "t", "app_secret": ""}  # fmt: skip
    r = acme.put(f"{API}/bots/{bot['id']}/whatsapp", json=body)
    assert r.status_code == 422 and "app secret" in r.text
    # One switched on before this rule, with no secret saved: its messages are refused.
    app: Any = acme.client.app
    with app.state.database.session() as db:
        row = db.scalar(select(ServiceWhatsApp).where(ServiceWhatsApp.webhook_key == key))
        row.app_secret_enc = None
        db.commit()
    r = acme.client.post(f"{WA}/{key}", content=b"{}")
    assert r.status_code == 401 and r.json()["detail"] == "not_configured"
