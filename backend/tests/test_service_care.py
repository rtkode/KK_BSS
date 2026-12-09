"""The chatbot helps a verified customer with one of their active eSIMs: pick the eSIM, pick the
problem, try the ticket assistant's fixes, and only raise a complaint after showing it and
getting a yes."""

from __future__ import annotations

import hashlib
import hmac
import uuid
from datetime import timedelta
from typing import Any

from app.models import Customer, CustomerService, SupportTicket
from app.models.base import utcnow
from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_service import API, _bot, _enable, _last_bot, _say, _start

SUP = "/api/v1/support"


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _setup(admin: Session) -> tuple[Session, str, str, dict[str, str]]:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme)
    secret = acme.post(f"{API}/bots/{bot['id']}/identity-secret").json()["secret"]
    ids: dict[str, str] = {}
    with _db(acme) as db:
        c = Customer(
            id=str(uuid.uuid4()),
            tenant_id=uuid.UUID(acme_id),
            email="ana@example.com",
            first_name="Ana",
            extra={},
        )
        db.add(c)
        db.flush()
        for key, plan, status, countries, ends in (
            ("japan", "Japan 5 GB", "active", ["JP"], 10),
            ("europe", "Europe 10 GB", "active", ["FR", "ES", "IT"], 20),
            ("old", "USA 3 GB", "expired", ["US"], -5),
        ):
            sid = str(uuid.uuid4())
            ids[key] = sid
            db.add(
                CustomerService(
                    id=sid,
                    tenant_id=c.tenant_id,
                    customer_id=c.id,
                    plan_name=plan,
                    status=status,
                    countries=countries,
                    iccid=f"89880000000{len(ids)}1234567",
                    data_mb=5120,
                    data_used_mb=1024,
                    expires_at=utcnow() + timedelta(days=ends),
                )
            )
        db.commit()
    sig = hmac.new(secret.encode(), b"ana@example.com", hashlib.sha256).hexdigest()
    return acme, bot["public_key"], sig, ids


def test_pick_esim_and_problem_fix_works(admin: Session) -> None:
    acme, key, sig, _ids = _setup(admin)
    conv = _start(acme, key, user_email="ana@example.com", user_signature=sig)
    assert conv["verified"]

    # "My eSIM isn't working": only the active eSIMs, one button each.
    st = _say(acme, key, conv, "my esim is not working")
    b = _last_bot(st)
    assert "Which one" in b["body"], b["body"]
    assert sorted(c["title"] for c in b["cards"]) == ["Europe 10 GB", "Japan 5 GB"]
    assert b["quick_replies"][:2] == [f"{c['title']} · …4567" for c in b["cards"]]
    assert b["quick_replies"][2] == "Something else"
    assert "USA 3 GB" not in str(b["quick_replies"])

    # Pick Europe, then the problem and its finer choice.
    st = _say(acme, key, conv, "Europe 10 GB · …4567")
    b = _last_bot(st)
    assert "Europe 10 GB" in b["body"]
    assert "Network and coverage" in b["quick_replies"]
    st = _say(acme, key, conv, "Network and coverage")
    b = _last_bot(st)
    assert "No signal" in b["quick_replies"], b
    st = _say(acme, key, conv, "No signal")
    b = _last_bot(st)
    # The customer is in no known country: the assistant's roaming steps are the best fix.
    assert "Here's what I found" in b["body"] and "Did that fix it?" in b["body"], b["body"]
    assert b["quick_replies"] == ["Yes, it's fixed", "No, still a problem"]

    st = _say(acme, key, conv, "Yes, it's fixed")
    assert "glad" in _last_bot(st)["body"]
    assert acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"] == []


def test_not_fixed_complaint_shown_then_submitted(admin: Session) -> None:
    acme, key, sig, ids = _setup(admin)
    conv = _start(acme, key, user_email="ana@example.com", user_signature=sig)
    st = _say(acme, key, conv, "My eSIM")
    n = [c["title"] for c in _last_bot(st)["cards"]].index("Japan 5 GB") + 1
    _say(acme, key, conv, str(n))  # Japan, by its number
    _say(acme, key, conv, "Network and coverage")
    st = _say(acme, key, conv, "No signal")
    tried = 0
    while "Did that fix it?" in _last_bot(st)["body"]:
        tried += 1
        st = _say(acme, key, conv, "No, still a problem")
    assert 1 <= tried <= 3
    b = _last_bot(st)
    assert "raise a complaint" in b["body"], b["body"]
    assert b["quick_replies"][0] == "Raise a complaint"

    # The category's questions, one at a time.
    st = _say(acme, key, conv, "Raise a complaint")
    b = _last_bot(st)
    assert "Which country are you in right now?" in b["body"]
    _say(acme, key, conv, "Japan, Tokyo")
    _say(acme, key, conv, "iPhone 15")
    _say(acme, key, conv, "yes")
    st = _say(acme, key, conv, "since this morning")
    b = _last_bot(st)
    # The complaint, then the question: nothing raised yet.
    assert "Here's the complaint" in b["body"], b["body"]
    assert "**Problem:** Network and coverage > No signal" in b["body"]
    assert "Japan 5 GB (ICCID" in b["body"]
    assert "didn't fix it" in b["body"]
    assert "**Which phone do you use (make and model):** iPhone 15" in b["body"]
    assert b["quick_replies"] == ["Submit", "Add more detail", "Cancel"]
    assert acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"] == []

    # More detail goes into the complaint shown again.
    st = _say(acme, key, conv, "Add more detail")
    assert "What else" in _last_bot(st)["body"]
    st = _say(acme, key, conv, "I restarted the phone twice")
    assert "**More detail:** I restarted the phone twice" in _last_bot(st)["body"]

    st = _say(acme, key, conv, "Submit")
    b = _last_bot(st)
    assert "Your complaint is ticket **T-" in b["body"], b["body"]
    card = b["cards"][0]
    assert card["type"] == "ticket" and card["number"].startswith("T-")

    rows = acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"]
    assert len(rows) == 1
    with _db(acme) as db:
        t = db.get(SupportTicket, rows[0]["id"])
        assert t.number == card["number"]
        assert t.channel == "chatbot" and t.kind == "network" and t.subcategory == "No signal"
        assert t.service_id == ids["japan"]
        assert t.country_iso2 == "JP"
        assert "iPhone 15" in t.description and "restarted" in t.description


def test_complaint_cancelled_and_own_questions(admin: Session) -> None:
    acme, key, sig, _ids = _setup(admin)
    cats = acme.get(f"{SUP}/workspace").json()["categories"]
    bill = next(c for c in cats if c["kind"] == "billing")
    assert bill["default_questions"] and bill["questions"] == []
    body = {
        k: bill[k]
        for k in (
            "name",
            "kind",
            "description",
            "subcategories",
            "keywords",
            "priority",
            "first_response_minutes",
            "resolve_minutes",
            "visible",
            "active",
            "sort_order",
        )
    }
    r = acme.put(
        f"{SUP}/categories/{bill['id']}", json={**body, "questions": ["Which card did you use?"]}
    )
    assert r.status_code == 200 and r.json()["questions"] == ["Which card did you use?"], r.text

    # Asking to complain straight away: pick the eSIM and problem, then the questions (no fixes).
    conv = _start(acme, key, user_email="ana@example.com", user_signature=sig)
    st = _say(acme, key, conv, "I want to make a complaint")
    assert sorted(c["title"] for c in _last_bot(st)["cards"]) == ["Europe 10 GB", "Japan 5 GB"]
    _say(acme, key, conv, "Japan 5 GB · …4567")
    st = _say(acme, key, conv, bill["name"])
    st = _say(acme, key, conv, "Charged twice")
    assert _last_bot(st)["body"] == "Which card did you use?"
    st = _say(acme, key, conv, "Visa ending 4242")
    assert "Shall I submit it?" in _last_bot(st)["body"]
    st = _say(acme, key, conv, "Cancel")
    assert "haven't sent anything" in _last_bot(st)["body"]
    assert acme.get(f"{SUP}/tickets", params={"view": "all"}).json()["rows"] == []


def test_switched_off_keeps_old_behaviour(admin: Session) -> None:
    acme, key, sig, _ = _setup(admin)
    bots = acme.get(f"{API}/bots").json()
    bot = bots[0] if isinstance(bots, list) else bots["rows"][0]
    full = acme.get(f"{API}/bots/{bot['id']}").json()
    r = acme.put(
        f"{API}/bots/{bot['id']}",
        json={"behaviour": {**full["behaviour"], "solve_esim_issues": False}},
    )
    assert r.status_code == 200, r.text
    conv = _start(acme, key, user_email="ana@example.com", user_signature=sig)
    st = _say(acme, key, conv, "My eSIM")
    b = _last_bot(st)
    assert "Here's what I can see" in b["body"]
    assert len(b["cards"]) == 3  # every eSIM, as before
