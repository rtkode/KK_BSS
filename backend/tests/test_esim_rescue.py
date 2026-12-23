"""eSIM rescue: a paid order for a new eSIM that got none raises an alarm, emails the customer,
and the timer issues the eSIM by itself (automatic) or waits for a person (manual).

The rule (rajivt, 2026-12-20): a customer who pays for a new eSIM and doesn't get one is first
emailed that we're working on it; the system raises an alarm on the dashboard with a timer to
issue the eSIM by itself; the automatic process can be switched to manual. A plan added to an
eSIM the customer already holds never takes one, so it never raises an alarm.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import select, update

from app.core.config import Settings
from app.models import EsimAlarm, MailLog
from app.models.base import utcnow
from app.services import esim_rescue
from tests.conftest import Session
from tests.test_customers import _pay, _shop, _sim
from tests.test_inventory import iccid
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import STORE

ALARMS = "/api/v1/esim-alarms"
CUST = "/api/v1/customers"


def _buy(admin: Session, shop: dict[str, Any], email: str = "noor@example.com",
         esim: str | None = None) -> dict[str, Any]:  # fmt: skip
    c, slug = admin.client, shop["slug"]
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body: dict[str, Any] = {"plan_id": plan["id"], "email": email, "country": "IN",
                            "customer": {"first_name": "Noor", "last_name": "Rao"}}  # fmt: skip
    if esim:
        body["esim"] = esim
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code == 200, r.text
    o = r.json()
    _pay(admin, shop, o["order_id"])
    return dict(o)


def _round(admin: Session, settings: Settings) -> dict[str, int]:
    database = admin.client.app.state.database  # type: ignore[attr-defined]
    with database.session() as db:
        out = esim_rescue.run(db, settings, esim_rescue.worker_send(db, settings, database))
        db.commit()
    return out


def _expire(admin: Session) -> None:
    """Every open timer runs out."""
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.execute(update(EsimAlarm).where(EsimAlarm.status == "open")
                   .values(due_at=utcnow() - timedelta(seconds=1)))  # fmt: skip
        db.commit()


def _mails(admin: Session, key: str) -> list[str]:
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        return list(db.scalars(select(MailLog.to_email).where(MailLog.template_key == key)))


def test_paid_order_without_stock_raises_alarm_and_timer_issues_it(
    admin: Session, stripe: FakeStripe, settings: Settings,  # noqa: F811
) -> None:  # fmt: skip
    shop = _shop(admin)
    # Defaults: automatic, 15 minutes, the customer is emailed.
    s = admin.get(f"{ALARMS}/settings").json()
    assert s == {"mode": "auto", "minutes": 15, "mail_customer": True, "own": False,
                 "from_account": None}  # fmt: skip

    # No eSIM in stock: the order is paid, the customer is told we're on it, an alarm opens.
    order = _buy(admin, shop)
    d = admin.get(ALARMS).json()
    assert len(d["open"]) == 1 and d["can_manage"] is True
    a = d["open"][0]
    assert a["order_number"] == order["number"] and a["mode"] == "auto"
    assert a["reason"] == "no_stock" and a["attempts"] == 0
    assert 14 * 60 <= (_dt(a["due_at"]) - _dt(d["now"])).total_seconds() <= 15 * 60 + 1
    assert _mails(admin, "customer_esim_delayed") == ["noor@example.com"]

    # The timer hasn't run out: nothing is tried.
    assert _round(admin, settings)["tried"] == 0
    # It runs out with still no stock: tried, timer starts again, the alarm stays open.
    _expire(admin)
    out = _round(admin, settings)
    assert out["tried"] == 1 and out["issued"] == 0
    a = admin.get(ALARMS).json()["open"][0]
    assert a["attempts"] == 1 and "No matching eSIM" in (a["last_result"] or "")
    assert _dt(a["due_at"]) > _dt(a["last_try_at"]) + timedelta(minutes=14)

    # Stock arrives; the next time the timer runs out the eSIM is issued and emailed.
    _sim(admin, shop["sid"], 1)
    _expire(admin)
    out = _round(admin, settings)
    assert out["issued"] == 1
    d = admin.get(ALARMS).json()
    assert d["open"] == [] and d["resolved_7d"] == 1 and d["auto_resolved_7d"] == 1
    done = d["recent"][0]
    assert done["status"] == "resolved" and done["resolved_how"] == "auto"
    assert done["iccid"] == iccid(1)
    assert _mails(admin, "customer_esim") == ["noor@example.com"]
    # The delayed email went once only.
    assert _mails(admin, "customer_esim_delayed") == ["noor@example.com"]


def test_manual_mode_waits_for_a_person(admin: Session, stripe: FakeStripe,  # noqa: F811
                                        settings: Settings) -> None:  # fmt: skip
    shop = _shop(admin)
    r = admin.put(f"{ALARMS}/settings", json={"mode": "manual", "minutes": 5,
                                              "mail_customer": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["own"] is True
    assert admin.put(f"{ALARMS}/settings", json={"mode": "manual", "minutes": 0}).status_code \
        == 422  # fmt: skip
    # The partner below has no settings of its own: it follows the platform.
    _buy(admin, shop)
    a = admin.get(ALARMS).json()["open"][0]
    assert a["mode"] == "manual"
    _sim(admin, shop["sid"], 1)
    _expire(admin)
    assert _round(admin, settings)["tried"] == 0  # manual: the timer never issues
    assert admin.get(ALARMS).json()["open"][0]["status"] == "open"

    # A person issues it now.
    r = admin.post(f"{ALARMS}/{a['id']}/issue").json()
    assert r["ok"] is True and r["alarm"]["resolved_how"] == "manual"
    assert r["alarm"]["resolved_by"] == "admin@example.com" and iccid(1) in r["message"]
    assert admin.post(f"{ALARMS}/{a['id']}/issue").status_code == 422  # closed already


def test_switch_one_alarm_and_close_when_issued_elsewhere(
    admin: Session, stripe: FakeStripe, settings: Settings,  # noqa: F811
) -> None:  # fmt: skip
    shop = _shop(admin)
    admin.put(f"{ALARMS}/settings", json={"mode": "manual", "minutes": 10, "mail_customer": False})
    _buy(admin, shop, "a@example.com")
    _buy(admin, shop, "b@example.com")
    assert _mails(admin, "customer_esim_delayed") == []  # switched off
    first, second = admin.get(ALARMS).json()["open"]
    # One alarm switched to automatic: only it is issued when the timer runs out.
    r = admin.put(f"{ALARMS}/{first['id']}/mode", json={"mode": "auto"})
    assert r.status_code == 200 and r.json()["mode"] == "auto"
    _sim(admin, shop["sid"], 1)
    _sim(admin, shop["sid"], 2)
    _expire(admin)
    assert _round(admin, settings)["issued"] == 1
    left = admin.get(ALARMS).json()["open"]
    assert [x["id"] for x in left] == [second["id"]]
    # Issued from the customer's services instead: the alarm closes by itself.
    svc = admin.get(f"{CUST}/services", params={"status": "awaiting_stock"}).json()[0]
    assert admin.post(f"{CUST}/services/{svc['id']}/issue").json()["ok"] is True
    d = admin.get(ALARMS).json()
    assert d["open"] == []
    assert {x["resolved_how"] for x in d["recent"]} == {"auto", "manual"}


def test_delivered_order_raises_no_alarm(admin: Session, stripe: FakeStripe,  # noqa: F811
                                         settings: Settings) -> None:  # fmt: skip
    shop = _shop(admin)
    _sim(admin, shop["sid"], 1)
    _buy(admin, shop)
    assert _round(admin, settings)["raised"] == 0
    d = admin.get(ALARMS).json()
    assert d["open"] == [] and d["recent"] == []
    assert _mails(admin, "customer_esim_delayed") == []


def _dt(v: str) -> Any:
    from datetime import datetime

    return datetime.fromisoformat(v.replace("Z", "+00:00")).replace(tzinfo=None)


def test_why_no_esim_was_issued(admin: Session, stripe: FakeStripe,  # noqa: F811
                                settings: Settings) -> None:  # fmt: skip
    from app.models import SimCard

    shop = _shop(admin)
    _buy(admin, shop)
    a = admin.get(ALARMS).json()["open"][0]
    d = admin.get(f"{ALARMS}/{a['id']}/diagnosis").json()
    assert d["supplier_id"] == shop["sid"] and d["service"] == "data"
    assert d["steps"][0] == {"key": "supplier", "kept": 0, "lost": 0, "details": []}
    assert d["blocked_at"] == "supplier" and d["issuable"] == 0

    # One eSIM without an activation code, one expired: both are the supplier's, neither can go.
    r = admin.post("/api/v1/inventory/sims", json={
        "iccid": iccid(7), "supplier_id": shop["sid"], "form_factor": "esim",
        "service_type": "D"})  # fmt: skip
    assert r.status_code == 201, r.text
    old = _sim(admin, shop["sid"], 8)
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.execute(update(SimCard).where(SimCard.id == old)
                   .values(expires_on=utcnow().date() - timedelta(days=1)))  # fmt: skip
        db.commit()
    d = admin.get(f"{ALARMS}/{a['id']}/diagnosis").json()
    steps = {s["key"]: s for s in d["steps"]}
    assert steps["supplier"]["kept"] == 2 and steps["free"]["kept"] == 2
    assert steps["expiry"]["lost"] == 1 and steps["code"]["lost"] == 1
    assert d["blocked_at"] == "code" and d["issuable"] == 0

    # A good one: the check says it can go, and Issue now gives it.
    _sim(admin, shop["sid"], 9)
    d = admin.get(f"{ALARMS}/{a['id']}/diagnosis").json()
    assert d["issuable"] == 1 and d["blocked_at"] is None
    assert admin.post(f"{ALARMS}/{a['id']}/issue").json()["ok"] is True


def test_esim_from_another_order_is_not_this_orders(admin: Session, stripe: FakeStripe,  # noqa: F811
                                                    settings: Settings) -> None:  # fmt: skip
    """A customer who already got an eSIM (an earlier order) buys again with no stock left: the
    alarm is for the new order only, and shows the eSIM they hold so it isn't taken for this
    order's. The new plan wasn't put on it because the customer didn't choose it at checkout."""
    shop = _shop(admin)
    first_iccid = iccid(31)
    _sim(admin, shop["sid"], 31)
    first = _buy(admin, shop)
    assert admin.get(ALARMS).json()["open"] == []
    second = _buy(admin, shop)
    a = admin.get(ALARMS).json()["open"][0]
    assert a["order_number"] == second["number"] != first["number"]
    assert a["held_iccid"] == first_iccid and a["held_order"] == first["number"]
    assert a["held_why"] == "not_chosen"
    d = admin.get(f"{ALARMS}/{a['id']}/diagnosis").json()
    assert [(e["iccid"], e["order_number"], e["why"], e["chosen"]) for e in d["customer_esims"]] \
        == [(first_iccid, first["number"], "not_chosen", False)]  # fmt: skip


def test_alarm_closes_when_its_order_has_its_esim(admin: Session, stripe: FakeStripe,  # noqa: F811
                                                 settings: Settings) -> None:  # fmt: skip
    """Belt and braces: if the order's own service holds an eSIM, the alarm closes as issued,
    whatever the order's status says."""
    from app.models import CustomerService, StoreOrder

    shop = _shop(admin)
    _buy(admin, shop)
    a = admin.get(ALARMS).json()["open"][0]
    sim = _sim(admin, shop["sid"], 41)
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        s = db.scalar(select(CustomerService).where(CustomerService.order_id == a["order_id"]))
        assert s is not None
        s.sim_id, s.iccid = sim, iccid(41)
        db.commit()
    d = admin.get(ALARMS).json()
    assert d["open"] == []
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        assert db.get(StoreOrder, a["order_id"]).fulfilment == "delivered"  # type: ignore[union-attr]
