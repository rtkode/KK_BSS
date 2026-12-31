"""Customers > Engagement: the automatic emails along a customer's life.

Asked by rajivt (2026-12-31): a partner decides which emails go to its subscribers (sign-up,
order, how-to, activation, arrival, usage, used up, not used yet, not signed in, not bought).
Every address here is made up and every email goes to a mail server inside the test."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select, update

from app.core.config import Settings
from app.models import (
    CampaignContact,
    Customer,
    CustomerService,
    EngagementMessage,
    EngagementSettings,
    MailLog,
    StoreOrder,
    UsageRecord,
)
from app.models.base import utcnow
from app.services import campaigns
from app.services import engagement as svc
from app.services import fulfilment as ful
from app.services.mail_render import TEMPLATE_BY_KEY, TEMPLATES, sample_values, without_empty
from tests.conftest import Session
from tests.test_customers import _shop, _sim
from tests.test_esim_rescue import _buy
from tests.test_mail import Inbox, html_part, setup_platform_mail, smtp, text_part  # noqa: F401
from tests.test_network import make_tenant, partner_with_admin
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import STORE
from tests.test_usage_rating import _usage

ENG = "/api/v1/engagement"
# Filled from the account or drawn, so not among the sample details.
GIVEN = ("button", "usage_bar", "platform_name", "support_email")
DAY = timedelta(days=1)


def _partner(admin: Session, name: str = "Acme") -> tuple[str, Session]:
    """A partner whose people may use the customers area."""
    pid, s = partner_with_admin(admin, name)
    r = admin.put(f"/api/v1/partners/{pid}/access",
                  json={"modules": {"catalogue": "full", "storefront": "full", "billing": "full",
                                    "support": "full"}})  # fmt: skip
    assert r.status_code == 200, r.text
    return pid, s


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _on(admin: Session, pid: str, *keys: str, **kw: Any) -> dict[str, Any]:
    d: dict[str, Any] = {}
    for key in keys:
        r = admin.put(f"{ENG}/journeys/{key}", params={"tenant_id": pid}, json={"on": True, **kw})
        assert r.status_code == 200, r.text
        d = r.json()
    return d


def _rules(admin: Session, pid: str, **kw: Any) -> Any:
    body = {"enabled": True, "hour_from": 0, "hour_to": 24, "timezone": "UTC", "cap_days": 7, **kw}
    return admin.put(f"{ENG}/rules", params={"tenant_id": pid}, json=body)


def _round(admin: Session, settings: Settings, at: datetime | None = None) -> dict[str, int]:
    return svc.run(admin.client.app.state.database, settings, at)  # type: ignore[attr-defined]


def _long_on(admin: Session, pid: str, days: int = 400) -> None:
    """As if everything had been switched on long ago."""
    with _db(admin) as db:
        st = db.get(EngagementSettings, uuid.UUID(pid))
        then = utcnow() - timedelta(days=days)
        st.active_since = then
        st.journeys = {
            k: {**v, **({"since": then.isoformat()} if v.get("on") else {})}
            for k, v in st.journeys.items()
        }
        db.commit()


def _customer(db: Any, pid: str, email: str, **kw: Any) -> Customer:
    c = Customer(id=str(uuid.uuid4()), tenant_id=uuid.UUID(pid), email=email, first_name="Ana",
                 extra={}, **kw)  # fmt: skip
    db.add(c)
    db.flush()
    return c


def _plan(db: Any, c: Customer, **kw: Any) -> CustomerService:
    base = {"plan_name": "Japan 2 GB", "status": "ready", "countries": ["JP"], "data_mb": 2048,
            "validity_days": 7, "issued_at": utcnow()}  # fmt: skip
    s = CustomerService(id=str(uuid.uuid4()), tenant_id=c.tenant_id, customer_id=c.id,
                        **{**base, **kw})  # fmt: skip
    db.add(s)
    db.flush()
    return s


def _said(admin: Session, status: str = "sent") -> list[tuple[str, str, int | None]]:
    with _db(admin) as db:
        return sorted(
            (m.journey, m.email, m.step)
            for m in db.scalars(select(EngagementMessage))
            if m.status == status
        )


def test_defaults_switching_on_and_who_may(admin: Session) -> None:
    pid, partner = _partner(admin)
    d = partner.get(ENG).json()
    on = {j["key"] for j in d["journeys"] if j["on"]}
    assert on == {"order", "esim", "how_to"}  # nothing new starts by itself
    assert d["can_manage"] and d["rules"]["enabled"] and d["customers"] == 0

    r = partner.put(f"{ENG}/journeys/usage", json={"on": True, "steps": [90, 50, 90]})
    j = next(x for x in r.json()["journeys"] if x["key"] == "usage")
    assert j["on"] and j["steps"] == [50, 90] and j["since"]
    for bad in ([5], [100], [], [20, 30, 40, 50]):
        r = partner.put(f"{ENG}/journeys/usage", json={"on": True, "steps": bad})
        assert r.status_code == 422, bad
    # The eSIM itself can't be held back; the order email can.
    assert partner.put(f"{ENG}/journeys/esim", json={"on": False}).status_code == 422
    assert partner.put(f"{ENG}/journeys/order", json={"on": False}).status_code == 200
    assert partner.put(f"{ENG}/journeys/nope", json={"on": True}).status_code == 404

    # A code nobody can use is refused before it reaches a customer.
    r = partner.put(f"{ENG}/journeys/no_purchase", json={"on": True, "code": "NOPE"})
    assert r.status_code == 422 and "NOPE" in r.text

    d = partner.post(f"{ENG}/recommended").json()
    off = {j["key"] for j in d["journeys"] if not j["on"]}
    assert off == {"never_bought", "expired", "feedback", "birthday"}

    assert _rules(partner, pid, hour_from=9, hour_to=9).status_code == 422
    assert _rules(partner, pid, timezone="Mars/Base").status_code == 422
    assert _rules(partner, pid, review_url="http://x.example.com").status_code == 422

    # Nobody else's, and accounts below decide for themselves.
    other, _ = _partner(admin, "Beta")
    assert partner.get(ENG, params={"tenant_id": other}).status_code == 404
    below = make_tenant(partner, "Gamma")["tenant"]["id"]
    b = partner.get(ENG, params={"tenant_id": below}).json()
    assert {j["key"] for j in b["journeys"] if j["on"]} == {"order", "esim", "how_to"}


def test_order_and_how_to_switches(admin: Session, stripe: FakeStripe,  # noqa: F811
                                   smtp: tuple[int, Inbox]) -> None:  # noqa: F811  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    shop = _shop(admin)
    _sim(admin, shop["sid"], 1)
    _sim(admin, shop["sid"], 2)
    _buy(admin, shop, "one@example.com")
    subjects = [str(m["Subject"]) for m in inbox.to("one@example.com")]
    assert len(subjects) == 3
    # What was paid is in the order email (it was blank).
    order = next(m for m in inbox.to("one@example.com") if "order" in str(m["Subject"]).lower())
    assert re.search(r"Paid: \d+\.\d\d [A-Z]{3}", text_part(order)), text_part(order)

    for key in ("order", "how_to"):
        r = admin.put(f"{ENG}/journeys/{key}", params={"tenant_id": shop["pid"]},
                      json={"on": False})  # fmt: skip
        assert r.status_code == 200
    _buy(admin, shop, "two@example.com")
    got = inbox.to("two@example.com")
    assert len(got) == 1 and "eSIM" in str(got[0]["Subject"])


def test_a_trip_from_sign_up_to_the_end(
    admin: Session, settings: Settings, smtp: tuple[int, Inbox],  # noqa: F811
) -> None:  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    pid, _ = _partner(admin)
    assert _rules(admin, pid).status_code == 200
    _on(admin, pid, "welcome", "arrived", "activated", "used_up", "expired")
    _on(admin, pid, "usage", steps=[50, 80])
    _on(admin, pid, "expiring", steps=[2])
    _on(admin, pid, "unused", steps=[3, 14])
    _long_on(admin, pid)
    now = utcnow()
    with _db(admin) as db:
        c = _customer(db, pid, "ana@example.com", last_login_at=now)
        # Made by a checkout, not a sign-up: the order email is their welcome.
        _customer(db, pid, "buyer@example.com", first_order_at=now, last_login_at=now)
        s = _plan(db, c, sim_id=None, issued_at=now - 4 * DAY)
        sid, cid = s.id, c.id
        db.commit()
    _round(admin, settings)
    # The plan has no eSIM row here, so it can't count as "not used": only the welcome goes.
    assert _said(admin) == [("welcome", "ana@example.com", None)]
    assert _round(admin, settings) == {"queued": 0, "sent": 0, "failed": 0, "skipped": 0}

    # First use in Japan: one email for arriving and starting, not two.
    file_id, sim_id = str(uuid.uuid4()), str(uuid.uuid4())
    supplier = str(uuid.uuid4())
    with _db(admin) as db:
        _usage(db, supplier, sid, sim_id, pid, "8981000000000000011", 200, "id:1", file_id=file_id)
        assert svc.after_import(db, file_id) == 1
        db.commit()
    _round(admin, settings)
    assert [x[0] for x in _said(admin)] == ["arrived", "welcome"]
    m = next(x for x in inbox.messages if "Japan" in str(x["Subject"]))
    assert "- Valid until:" in text_part(m) and "2 GB" in text_part(m)

    # 90% used in one go: only the highest step passed is said, then nothing more for it.
    with _db(admin) as db:
        _usage(db, supplier, sid, sim_id, pid, "8981000000000000011", 1650, "id:2", file_id="f2")
        svc.after_import(db, "f2")
        db.commit()
    _round(admin, settings)
    _round(admin, settings)
    assert ("usage", "ana@example.com", 80) in _said(admin)
    assert len(_said(admin)) == 3
    m = next(x for x in inbox.messages if "90%" in str(x["Subject"]))
    assert 'width="90%"' in html_part(m) and "Left: 198 MB" in text_part(m)

    # A corrected record replaces the first one instead of adding to it.
    with _db(admin) as db:
        first = db.scalar(select(UsageRecord).where(UsageRecord.event_key == "id:1"))
        new = _usage(db, supplier, sid, sim_id, pid, "8981000000000000011", 398, "id:1b",
                     file_id="f3")  # fmt: skip
        first.superseded_by = new.id
        svc.after_import(db, "f3")
        u = db.get(svc.EngagementUsage, sid)
        assert u.data_bytes == 2048 * svc.MB
        db.commit()
    _round(admin, settings)
    assert ("used_up", "ana@example.com", None) in _said(admin)
    # Used up: "ends soon" and "has ended" would only repeat it.
    with _db(admin) as db:
        db.execute(update(CustomerService).where(CustomerService.id == sid)
                   .values(expires_at=now + DAY))  # fmt: skip
        other = _plan(db, db.get(Customer, cid), status="active", plan_name="India 5 GB",
                      activated_at=now - 6 * DAY, expires_at=now + DAY, data_mb=5120)  # fmt: skip
        oid = other.id
        db.commit()
    _round(admin, settings)
    with _db(admin) as db:
        rows = db.scalars(select(EngagementMessage).where(EngagementMessage.journey == "expiring"))
        assert [r.service_id for r in rows] == [oid]
        db.execute(update(CustomerService).where(CustomerService.id.in_((sid, oid)))
                   .values(expires_at=now - timedelta(hours=1)))  # fmt: skip
        db.commit()
    _round(admin, settings)
    with _db(admin) as db:
        rows = db.scalars(select(EngagementMessage).where(EngagementMessage.journey == "expired"))
        assert [r.service_id for r in rows] == [oid]
        # Everything sent is in the mail log too.
        logged = set(db.scalars(select(MailLog.template_key)))
        assert {"customer_welcome", "customer_arrived", "customer_usage", "customer_used_up",
                "customer_expiring", "customer_expired"} <= logged  # fmt: skip


def test_unused_plan_reminder_and_quiet_hours(
    admin: Session, settings: Settings, stripe: FakeStripe,  # noqa: F811
    smtp: tuple[int, Inbox],  # noqa: F811
) -> None:  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    shop = _shop(admin)
    pid = shop["pid"]
    for n, who in enumerate(("used", "unused", "api"), 1):
        _sim(admin, shop["sid"], n)
        _buy(admin, shop, f"{who}@example.com")
    inbox.messages.clear()
    _rules(admin, pid, hour_from=9, hour_to=20, timezone="Asia/Kolkata")
    _on(admin, pid, "unused", steps=[3])
    _long_on(admin, pid)
    with _db(admin) as db:
        # Used before this existed: only in the usage records.
        db.execute(update(CustomerService).values(issued_at=utcnow() - 3 * DAY - DAY / 24))
        s = db.scalar(select(CustomerService).join(Customer)
                      .where(Customer.email == "used@example.com"))  # fmt: skip
        _usage(db, shop["sid"], s.id, s.sim_id, pid, s.iccid, 5, "id:9")
        db.execute(update(StoreOrder).where(StoreOrder.email == "api@example.com")
                   .values(email_customer=False))  # fmt: skip
        db.commit()
    day = utcnow().replace(minute=5, second=0, microsecond=0)
    night, noon = day.replace(hour=20), day.replace(hour=6)  # 01:35 and 11:35 in India
    with _db(admin) as db:
        st = db.get(EngagementSettings, uuid.UUID(pid))
        assert svc.detect(db, st) == 1
        db.commit()
        assert svc.send_due(db, settings, st, night)["sent"] == 0
        assert svc.send_due(db, settings, st, noon)["sent"] == 1
    assert _said(admin) == [("unused", "unused@example.com", 3)]
    # Its button opens the customer's own order, through the counted link.
    link = re.search(r"http\S+/api/v1/e/c/[\w-]+", text_part(inbox.messages[0]))
    assert link
    r = admin.client.get(link[0][link[0].index("/api/") :], follow_redirects=False)
    assert r.status_code == 302 and "?order=" in r.headers["location"]
    d = admin.get(ENG, params={"tenant_id": pid}).json()
    j = next(x for x in d["journeys"] if x["key"] == "unused")
    assert (j["sent"], j["opened"], j["clicked"]) == (1, 1, 1)


def test_reminder_is_dropped_when_used_meanwhile(
    admin: Session, settings: Settings, stripe: FakeStripe,  # noqa: F811
) -> None:  # fmt: skip
    shop = _shop(admin)
    pid = shop["pid"]
    _sim(admin, shop["sid"], 1)
    _buy(admin, shop, "a@example.com")
    _rules(admin, pid)
    _on(admin, pid, "unused", steps=[3])
    _long_on(admin, pid)
    with _db(admin) as db:
        db.execute(update(CustomerService).values(issued_at=utcnow() - 3 * DAY - DAY / 24))
        db.commit()
        st = db.get(EngagementSettings, uuid.UUID(pid))
        assert svc.detect(db, st) == 1
        s = db.scalar(select(CustomerService))
        ful.set_status(db, s, "active", None, "test")
        db.commit()
        assert svc.send_due(db, settings, st) == {"sent": 0, "failed": 0, "skipped": 1}


def test_win_back_needs_consent_once_a_week_and_unsubscribes(
    admin: Session, settings: Settings, smtp: tuple[int, Inbox],  # noqa: F811
) -> None:  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    pid, _ = _partner(admin)
    _rules(admin, pid)
    _on(admin, pid, "no_purchase", "inactive_login", "never_bought", "birthday")
    _long_on(admin, pid)
    now = utcnow()
    old = now - 60 * DAY - timedelta(hours=2)
    yes: dict[str, Any] = {"marketing_opt_in": True}
    with _db(admin) as db:
        gone = {"last_order_at": old, "first_order_at": old, "last_login_at": old}
        _customer(db, pid, "yes@example.com", **gone, **yes)  # due twice: gets one
        _customer(db, pid, "no@example.com", **gone)
        _customer(db, pid, "blocked@example.com", status="blocked", **gone, **yes)
        out = _customer(db, pid, "out@example.com", **gone, **yes)
        campaigns.unsubscribe(db, sender=out.tenant_id, email=out.email, via="link", reason=None)
        db.add(
            CampaignContact(
                tenant_id=uuid.UUID(pid),
                email="bounce@example.com",
                subscribed=True,
                bounced_at=now,
                tags=[],
                attributes={},
            )
        )
        _customer(db, pid, "bounce@example.com", **gone, **yes)
        db.add(CampaignContact(tenant_id=uuid.UUID(pid), email="contact@example.com",
                               subscribed=True, tags=[], attributes={}))  # fmt: skip
        _customer(db, pid, "contact@example.com", **gone)  # said yes as a marketing contact
        busy = _customer(db, pid, "busy@example.com", **gone, **yes)
        _plan(db, busy, status="active", expires_at=now + 5 * DAY)
        # A plan the shop never marked as over, used and finished long ago, doesn't count.
        done = _customer(db, pid, "done@example.com", **gone, **yes)
        _plan(db, done, issued_at=old)
        # Passed 60 days before the grace period: not flooded with old news.
        long_ago = now - 80 * DAY
        _customer(
            db, pid, "late@example.com", last_order_at=long_ago, last_login_at=long_ago, **yes
        )
        new = _customer(db, pid, "new@example.com", last_login_at=now, **yes)
        new.created_at = now - 3 * DAY - timedelta(hours=1)
        _customer(db, pid, "kid@example.com", date_of_birth=now.date().replace(year=now.year - 10,
                  day=min(now.day, 28)), **yes)  # fmt: skip
        db.commit()
    _round(admin, settings)
    _round(admin, settings)
    assert _said(admin) == [
        ("never_bought", "new@example.com", 3),
        ("no_purchase", "contact@example.com", 60),
        ("no_purchase", "done@example.com", 60),
        ("no_purchase", "yes@example.com", 60),
    ]
    msg = inbox.to("yes@example.com")[0]
    assert msg["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    page, plain = html_part(msg), text_part(msg)
    assert "Unsubscribe" in page and "/api/v1/e/o/" in page
    # No offer set: its paragraph is gone, not empty.
    assert "<strong></strong>" not in page and "{{" not in page

    c = admin.client
    url = re.search(r"/api/v1/e/u/[\w-]+", plain)
    assert url
    assert "Stop receiving" in c.get(url[0]).text  # opening the page changes nothing
    d = admin.get(ENG, params={"tenant_id": pid}).json()
    before = d["reachable"]
    assert c.post(url[0], data={"List-Unsubscribe": "One-Click"}).status_code == 200
    d = admin.get(ENG, params={"tenant_id": pid}).json()
    assert d["reachable"] == before - 1
    with _db(admin) as db:
        assert not svc.reachable(db, uuid.UUID(pid), "yes@example.com")
    assert c.post(url[0] + "/again").status_code == 200
    with _db(admin) as db:
        assert svc.reachable(db, uuid.UUID(pid), "yes@example.com")
    # The open picture counts once; an unknown key tells nothing.
    pixel = re.search(r"/api/v1/e/o/[\w-]+\.gif", page)
    assert pixel and c.get(pixel[0]).status_code == 200
    assert c.get("/api/v1/e/o/" + "x" * 32 + ".gif").status_code == 200
    assert c.get("/api/v1/e/c/" + "x" * 32, follow_redirects=False).status_code == 404

    act = admin.get(f"{ENG}/activity", params={"tenant_id": pid, "state": "opened"}).json()
    assert [r["email"] for r in act["rows"]] == ["yes@example.com"]
    act = admin.get(f"{ENG}/activity", params={"tenant_id": pid, "q": "100%"}).json()
    assert act["total"] == 0


def test_checkout_left(admin: Session, settings: Settings, stripe: FakeStripe,  # noqa: F811
                       smtp: tuple[int, Inbox]) -> None:  # noqa: F811  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client
    _sim(admin, shop["sid"], 1)
    _rules(admin, pid)
    _on(admin, pid, "checkout_left", steps=[3])
    _long_on(admin, pid)
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    ids = {}
    for who in ("wants", "silent", "back"):
        r = c.post(f"{STORE}/stores/{slug}/checkout", json={
            "plan_id": plan["id"], "email": f"{who}@example.com",
            "customer": {"first_name": "Noor", "last_name": "Rao"}})  # fmt: skip
        ids[who] = r.json()["order_id"]
    with _db(admin) as db:
        for who in ("wants", "back"):
            o = db.get(StoreOrder, ids[who])
            o.customer_data = {**(o.customer_data or {}), "marketing": True}
        db.execute(update(StoreOrder).values(created_at=utcnow() - timedelta(hours=3, minutes=5)))
        db.commit()
    _buy(admin, shop, "back@example.com")
    inbox.messages.clear()
    _round(admin, settings)
    assert _said(admin) == [("checkout_left", "wants@example.com", 3)]
    assert "Noor" in text_part(inbox.messages[0])


def test_paused_and_failing_server(
    admin: Session, settings: Settings, smtp: tuple[int, Inbox],  # noqa: F811
) -> None:  # fmt: skip
    port, inbox = smtp
    pid, _ = _partner(admin)
    _rules(admin, pid)
    _on(admin, pid, "welcome")
    now = utcnow()
    with _db(admin) as db:
        _customer(db, pid, "a@example.com", last_login_at=now)
        db.commit()
    # No mail server yet: it waits.
    assert _round(admin, settings)["sent"] == 0
    assert _said(admin, "queued") == [("welcome", "a@example.com", None)]
    setup_platform_mail(admin, port)
    with _db(admin) as db:
        from app.models import MailSettings

        db.execute(update(MailSettings).values(port=1))
        db.commit()
    for i in range(3):
        _round(admin, settings, now + timedelta(hours=i + 1))
    assert _said(admin, "failed") == [("welcome", "a@example.com", None)]
    # What happens while paused is never said, not even afterwards.
    setup_platform_mail(admin, port)
    _rules(admin, pid, enabled=False)
    with _db(admin) as db:
        _customer(db, pid, "b@example.com", last_login_at=utcnow())
        db.commit()
    assert _round(admin, settings)["queued"] == 0
    _rules(admin, pid, enabled=True)
    assert _round(admin, settings)["queued"] == 0
    with _db(admin) as db:
        _customer(db, pid, "c@example.com", last_login_at=utcnow())
        db.commit()
    assert _round(admin, settings)["sent"] == 1
    assert [str(m["To"]) for m in inbox.messages] == ["c@example.com"]


def test_wording_preview_and_test_to_oneself(admin: Session,
                                             smtp: tuple[int, Inbox]) -> None:  # noqa: F811  # fmt: skip
    port, inbox = smtp
    setup_platform_mail(admin, port)
    _, partner = _partner(admin)
    url = f"{ENG}/journeys/usage"
    m = partner.get(f"{url}/message").json()
    assert not m["own"] and "usage_bar" in m["variables"]
    r = partner.put(f"{url}/message", json={"subject": "Hi", "body": "{{temporary_password}}"})
    assert r.status_code == 422
    r = partner.put(f"{url}/message", json={"subject": "Low: {{left}}", "body": "# Hi {{name}}",
                                            "button_label": "More"})  # fmt: skip
    assert r.json()["own"] is True
    p = partner.post(f"{url}/preview", json={}).json()
    assert p["subject"] == "Low: 1 GB"
    p = partner.post(f"{url}/preview", json={"subject": "S", "body": "{{usage_bar}}"}).json()
    assert 'width="80%"' in p["html"]
    es = partner.post(f"{url}/preview", json={"language": "es"}).json()
    assert es["subject"].startswith("Ha usado")
    inbox.messages.clear()
    r = partner.post(f"{url}/test").json()
    assert r["ok"], r
    assert [str(x["To"]) for x in inbox.messages] == [r["to"]]
    assert partner.delete(f"{url}/message").json()["own"] is False


@pytest.mark.parametrize("spec", [t for t in TEMPLATES if "link_url" in t.variables],
                         ids=lambda t: t.key)  # fmt: skip
def test_every_message_reads_well(spec: Any) -> None:
    from app.core.i18n import section
    from app.services.mail_render import fill_plain, unknown_variables

    es = section("es", "mail", "templates", spec.key)
    values = sample_values(spec.key)
    for subject, body, label in (
        (spec.subject, spec.body, spec.button_label),
        (es["subject"], es["body"], es["button_label"]),
    ):
        assert not unknown_variables(subject + body, spec.variables)
        assert "{{button}}" in body and label
        missing = [v for v in re.findall(r"\{\{(\w+)\}\}", subject + body)
                   if not values.get(v) and v not in GIVEN]  # fmt: skip
        assert not missing
        assert "—" not in fill_plain(subject + body, values)
    assert any(j.template == spec.key for j in svc.JOURNEYS)


def test_empty_lines_are_left_out() -> None:
    body = "# Hi\n\n**{{offer}}**\n\n- Data: {{data}}\n- Until: **{{end_date}}**\n\n{{button}}"
    out = without_empty(body, {"data": "2 GB"})
    assert out == "# Hi\n\n- Data: {{data}}\n\n{{button}}"
    assert {j.template for j in svc.JOURNEYS} <= set(TEMPLATE_BY_KEY)
    assert svc.date_text(datetime(2027, 1, 4, 20, tzinfo=UTC), "es", svc.zone("Asia/Kolkata")) == (
        "5 ene 2027"
    )
