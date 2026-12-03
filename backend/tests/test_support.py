"""Support tickets: complaints from the chatbot, the customer's form and the team; the
suggested fixes from the customer's data; one-click fixes; escalation; the customer's rating;
the minimal support-agent role; and who handles a sub-partner's complaints."""

from __future__ import annotations

import uuid
from datetime import timedelta
from decimal import Decimal
from typing import Any

from app.models import (
    Customer,
    CustomerService,
    ServiceAlert,
    StoreOrder,
    SupportTicket,
)
from app.models.base import utcnow
from tests.conftest import Session, sign_in_new_user
from tests.test_network import make_tenant, partner_with_admin
from tests.test_service import _bot, _enable, _last_bot, _run_monitor, _say, _start

SUP = "/api/v1/support"
PUB = "/store-api/v1/support"


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _customer(s: Session, tenant_id: str, email: str = "ana@example.com", **svc: Any) -> str:
    with _db(s) as db:
        c = Customer(
            id=str(uuid.uuid4()),
            tenant_id=uuid.UUID(tenant_id),
            email=email,
            first_name="Ana",
            extra={},
        )
        db.add(c)
        db.flush()
        s_id = str(uuid.uuid4())
        db.add(
            CustomerService(
                id=s_id,
                tenant_id=c.tenant_id,
                customer_id=c.id,
                plan_name=svc.get("plan", "Japan 5 GB"),
                status=svc.get("status", "active"),
                countries=svc.get("countries", ["JP"]),
                iccid="8988000000001234567",
                data_mb=5120,
                data_used_mb=svc.get("used", 1024),
            )
        )
        db.commit()
        return s_id


def _order(s: Session, tenant_id: str, email: str, number: str, minutes_ago: int) -> None:
    with _db(s) as db:
        o = StoreOrder(
            number=number,
            tenant_id=uuid.UUID(tenant_id),
            access_key="x" * 20,
            status="paid",
            email=email,
            bundle_id="b",
            catalogue_id="c",
            plan_name="Japan 5 GB",
            currency="USD",
            price=Decimal("12"),
            total=Decimal("12"),
            provider="stripe",
            mode="live",
            paid_at=utcnow(),
            customer_data={},
        )
        o.created_at = utcnow() - timedelta(minutes=minutes_ago)
        db.add(o)
        db.commit()


def _agent(boss: Session, tenant_id: str, email: str, role_key: str = "support_agent") -> Session:
    roles = boss.get("/api/v1/roles", params={"tenant_id": tenant_id}).json()
    role = next(r for r in roles if r["key"] == role_key)
    r = boss.post(
        "/api/v1/users",
        json={
            "tenant_id": tenant_id,
            "email": email,
            "full_name": "Sam Agent",
            "role_ids": [role["id"]],
        },
    )
    assert r.status_code == 201, r.text
    return sign_in_new_user(boss.client, email, r.json()["temporary_password"])


def test_chatbot_complaint_suggestions_fixes_escalation_and_rating(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    service_id = _customer(acme, acme_id)
    bot = _bot(acme)
    key = bot["public_key"]

    # The support agent: one menu page, the tickets, nothing else.
    sam = _agent(acme, acme_id, "sam@acme.example.com")
    menu = sam.get("/api/v1/menu").json()
    pages = [p["route_path"] for m in menu for p in m["pages"]]
    # (the user's own settings page, password and sign-in, is always there)
    assert [p for p in pages if p != "/settings"] == ["/service/tickets"], pages
    assert sam.get("/api/v1/service/bots").status_code == 403
    assert sam.get("/api/v1/customers").status_code == 403

    # A complaint in the chat: the bot asks for an email, then opens the ticket.
    conv = _start(acme, key)
    _say(acme, key, conv, "My esim has no signal in France since this morning")
    st = _say(acme, key, conv, "I want to make a complaint")
    assert "email" in _last_bot(st)["body"]
    st = _say(acme, key, conv, "ana@example.com")
    body = _last_bot(st)["body"]
    assert "T-" in body and "support/page?t=" in body, body

    rows = acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"]
    assert len(rows) == 1
    t = rows[0]
    assert t["channel"] == "chatbot" and t["kind"] == "network"
    assert t["priority"] == "high"  # the category's default
    assert t["assignee_name"] in ("Acme Boss", "Sam Agent")

    # The assistant: the plan doesn't cover France.
    full = sam.get(f"{SUP}/tickets/{t['id']}").json()
    d = full["diagnosis"]
    assert d["country"] == "FR" and d["country_source"] == "message"
    top = d["suggestions"][0]
    assert top["key"] == "not_covered", [s["key"] for s in d["suggestions"]]
    assert "France" in top["reply"]
    assert any(f["label"] == "service_status" and f["value"] == "active" for f in d["facts"])

    # Sam takes it, replies (the reply also shows in the chat), and asks the customer.
    r = sam.post(f"{SUP}/tickets/{t['id']}/take")
    assert r.status_code == 200 and r.json()["assignee_name"] == "Sam Agent"
    r = sam.post(
        f"{SUP}/tickets/{t['id']}/reply", json={"body": top["reply"], "then": "waiting_customer"}
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "waiting_customer" and r.json()["first_response_at"]
    st = _say(acme, key, conv, "ok")
    assert any("[T-" in m["body"] for m in st["messages"] if m["role"] == "agent")

    # One-click fixes: no eSIM issued -> refused, but logged; a paused plan is switched on.
    r = sam.post(
        f"{SUP}/tickets/{t['id']}/fix", json={"key": "resend_esim", "service_id": service_id}
    )
    assert r.status_code == 200 and r.json()["ok"] is False
    with _db(acme) as db:
        db.get(CustomerService, service_id).status = "suspended"
        db.commit()
    d = sam.get(f"{SUP}/tickets/{t['id']}").json()["diagnosis"]
    assert "resume_service" in [s["key"] for s in d["suggestions"]]
    r = sam.post(
        f"{SUP}/tickets/{t['id']}/fix", json={"key": "resume_service", "service_id": service_id}
    )
    assert r.json()["ok"] is True, r.text
    with _db(acme) as db:
        assert db.get(CustomerService, service_id).status == "active"

    # The customer answers on their ticket page: back to "open".
    with _db(acme) as db:
        tk = db.get(SupportTicket, t["id"])
        number, k = tk.number, tk.access_key
    assert acme.client.get(f"{PUB}/tickets/{number}", params={"k": "nope"}).status_code == 404
    r = acme.client.post(
        f"{PUB}/tickets/{number}/messages", params={"k": k}, json={"body": "I'm in Paris"}
    )
    assert r.status_code == 200 and r.json()["status"] == "in_progress"

    # Nobody solves it in time: escalated (priority up, team lead, alert).
    acme.put(
        f"{SUP}/settings",
        json={
            "auto_assign": "least_busy",
            "escalate": True,
            "team_lead_id": acme.get("/api/v1/auth/me").json()["id"],
            "escalate_up_level": 0,
            "escalation_minutes": 60,
            "auto_close_days": 3,
            "ask_rating": True,
            "email_customer": True,
            "chatbot_tickets": True,
        },
    )
    with _db(acme) as db:
        tk = db.get(SupportTicket, t["id"])
        tk.resolve_due = tk.next_escalation_at = utcnow() - timedelta(minutes=1)
        db.commit()
    _run_monitor(admin)
    t2 = acme.get(f"{SUP}/tickets/{t['id']}").json()
    assert t2["escalation_level"] == 1 and t2["breached"] and t2["priority"] == "urgent"
    assert t2["assignee_name"] == "Acme Boss"
    assert acme.get(f"{SUP}/tickets", params={"view": "mine"}).json()["counts"]["mine"] == 1
    with _db(acme) as db:
        alert = db.query(ServiceAlert).filter_by(kind="ticket").one()
        assert alert.data["number"] == number

    # Solved with the suggestion that fixed it; the customer rates it, which closes it.
    r = acme.post(
        f"{SUP}/tickets/{t['id']}/status",
        json={
            "status": "resolved",
            "resolution": "Bought a France plan.",
            "fix_key": "not_covered",
        },
    )
    assert r.status_code == 200 and r.json()["status"] == "resolved"
    r = acme.client.post(
        f"{PUB}/tickets/{number}/rate", params={"k": k}, json={"rating": 5, "comment": "Quick help"}
    )
    assert r.status_code == 200 and r.json()["rating"] == 5 and r.json()["status"] == "closed"

    # What fixed it ranks higher next time, and shows in the reports.
    rep = acme.get(f"{SUP}/reports").json()
    assert rep["resolved"] == 1 and rep["avg_rating"] == 5 and rep["csat"] == 1
    assert rep["fixes"][0]["key"] == "not_covered"

    # Another partner sees none of it.
    globex_id, globex = partner_with_admin(admin, "Globex")
    _enable(admin, globex_id)
    assert globex.get(f"{SUP}/tickets/{t['id']}").status_code == 404


def test_customer_form_billing_and_double_charge(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    _customer(acme, acme_id)
    bot = _bot(acme)
    _order(acme, acme_id, "ana@example.com", "ACME-1", 20)
    _order(acme, acme_id, "ana@example.com", "ACME-2", 15)

    page = acme.client.get(f"{PUB}/page")
    assert page.status_code == 200 and "text/html" in page.headers["content-type"]
    form = acme.client.get(f"{PUB}/form/{bot['public_key']}").json()
    assert {c["kind"] for c in form["categories"]} >= {"network", "billing", "esim"}
    r = acme.client.post(
        f"{PUB}/form/{bot['public_key']}/tickets",
        json={"email": "ana@example.com", "description": "I was charged twice for my plan!!!"},
    )
    assert r.status_code == 201, r.text
    number = r.json()["number"]

    rows = acme.get(f"{SUP}/tickets", params={"q": number}).json()["rows"]
    assert rows[0]["kind"] == "billing" and rows[0]["channel"] == "customer"
    assert rows[0]["priority"] == "high"  # shouting
    d = acme.get(f"{SUP}/tickets/{rows[0]['id']}").json()["diagnosis"]
    assert d["suggestions"][0]["key"] == "double_charge"
    assert [o["number"] for o in d["orders"]] == ["ACME-2", "ACME-1"]

    # The team opens one by hand too (a phone call), for a customer it finds by email.
    hits = acme.get(f"{SUP}/customers", params={"q": "ana@"}).json()
    assert hits[0]["email"] == "ana@example.com" and hits[0]["esims"] == 1
    r = acme.post(
        f"{SUP}/tickets",
        json={
            "customer_id": hits[0]["id"],
            "email": "ana@example.com",
            "subject": "QR code never came",
            "description": "Customer called: didn't get the QR code email.",
            "channel": "phone",
        },
    )
    assert r.status_code == 201, r.text
    assert r.json()["kind"] == "esim" and r.json()["channel"] == "phone"


def test_parent_takes_over_a_sub_partners_complaints(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    created = make_tenant(
        acme, "Acme North", admin_email="boss@north.example.com", admin_name="North Boss"
    )
    north_id = created["tenant"]["id"]
    r = acme.put(
        f"/api/v1/partners/{north_id}/access",
        json={"modules": {"support": "full", "service": "full"}},
    )
    assert r.status_code == 200, r.text
    north = sign_in_new_user(
        acme.client, "boss@north.example.com", created["admin_temporary_password"]
    )
    _customer(north, north_id, "leo@example.com")
    nbot = _bot(north)
    r = north.client.post(
        f"{PUB}/form/{nbot['public_key']}/tickets",
        json={"email": "leo@example.com", "description": "No internet at all"},
    )
    assert r.status_code == 201, r.text

    # The sub-partner handles its own by default; the parent sees them too.
    t = north.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"][0]
    assert t["handler_name"] == "Acme North" and t["can_work"]
    seen = acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"][0]
    assert seen["id"] == t["id"]

    # The parent takes North's complaints over: open tickets move, North can only watch.
    below = acme.get(f"{SUP}/settings").json()["below"]
    assert below[0]["name"] == "Acme North" and below[0]["handled_by"] == "self"
    r = acme.put(f"{SUP}/accounts/{north_id}/handling", json={"handled_by": "above"})
    assert r.status_code == 200, r.text
    assert r.json()["below"][0]["handler_name"] == "Acme"
    t = north.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"][0]
    assert t["handler_name"] == "Acme" and not t["can_work"]
    r = north.post(f"{SUP}/tickets/{t['id']}/reply", json={"body": "hi"})
    assert r.status_code == 403
    assert acme.post(f"{SUP}/tickets/{t['id']}/reply", json={"body": "On it"}).status_code == 200
    # North can't hand itself back.
    assert north.put(
        f"{SUP}/accounts/{north_id}/handling", json={"handled_by": "self"}
    ).status_code in (403, 404)

    # New complaints go to Acme too; giving them back moves open ones back.
    r = acme.put(f"{SUP}/accounts/{north_id}/handling", json={"handled_by": "self"})
    t = north.get(f"{SUP}/tickets/{t['id']}").json()
    assert t["handler_name"] == "Acme North" and t["can_work"]

    # Switching the "Support tickets" part off for North sends them up as well.
    r = acme.put(
        f"/api/v1/partners/{north_id}/access",
        json={
            "modules": {"support": "full", "service": "full"},
            "parts": {"service.tickets": False},
        },
    )
    assert r.status_code == 200, r.text
    r = north.client.post(
        f"{PUB}/form/{nbot['public_key']}/tickets",
        json={"email": "leo@example.com", "description": "Charged twice"},
    )
    assert r.status_code == 201
    rows = acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"]
    newest = next(x for x in rows if x["kind"] == "billing")
    assert newest["handler_name"] == "Acme"
    assert "tickets.view" not in north.get("/api/v1/auth/me").json()["permissions"]
