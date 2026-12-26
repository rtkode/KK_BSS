"""MVNO subscriptions from the first payment on: the SIM, reminders, automatic payments with the
alert before and the receipt after, refused cards, roaming on the next bill, cancelling, and
numbers moving in and out. Payments go to a stand-in provider; emails are caught."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest

from app.core.config import Settings
from app.core.deps import Mailer
from app.services import mvno_billing
from tests.conftest import Session
from tests.mvno_helpers import (
    ADDRESS,
    API,
    Clock,
    Post,
    Provider,
    Shopper,
    load_sims,
    market,
    partner_user,
)
from tests.test_tokens import _event

CUST = "/api/v1/customers"


@pytest.fixture
def stripe(settings: Settings) -> Iterator[Provider]:
    fake = Provider()
    settings.stripe_api_base = fake.url
    settings.public_base_url = "https://admin.example.com"
    yield fake
    fake.server.shutdown()


@pytest.fixture
def post(monkeypatch: Any) -> Post:
    p = Post()
    monkeypatch.setattr(Mailer, "send", lambda self, *a, **k: p(*a, **k))
    return p


def _detail(admin: Session, sub: str) -> dict[str, Any]:
    r = admin.get(f"{API}/subscribers/{sub}")
    assert r.status_code == 200, r.text
    return dict(r.json())


def _act(admin: Session, sub: str, action: str, **more: Any) -> Any:
    return admin.post(f"{API}/subscribers/{sub}/action", json={"action": action, **more})


def test_subscribe_and_renew_by_hand(admin: Session, stripe: Provider, post: Post,
                                     monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    # Not without signing in, nor for a term or plan that isn't sold.
    head, ann.head = ann.head, {}
    assert ann.subscribe().status_code == 401
    ann.head = head
    assert ann.subscribe(term=3).status_code == 422
    assert ann.subscribe(plan_id="nope").status_code == 404

    r = ann.subscribe().json()
    form = stripe.calls[-1][2]
    assert form["line_items[0][price_data][unit_amount]"] == ["2000"]
    assert "setup_future_usage" not in str(form)
    assert ann.mine() == []  # not paid yet
    ann.finish(r["checkout_url"])
    sub = r["subscription_id"]
    s = ann.mine()[0]
    assert s["status"] == "active" and s["msisdn"] == "+447700900001" and s["days_left"] >= 28
    assert not s["auto_debit"] and not s["remind"] and not s["can_pay"]
    assert post.keys()[0] == "paid" and post.last("esim")["activation_code"].startswith("LPA:1$")
    assert post.last("esim")["phone_number"] == "+447700900001"
    sim = clock.sim(sub)
    assert sim is not None and sim.status == "active"
    # The page after paying, with the key it was given (and not without).
    back = f"{ann.base}/mvno/return/{sub}"
    bill = clock.bills(sub)[0]
    got = ann.c.get(back, params={"key": r["key"], "charge": bill.id})
    assert got.status_code == 200 and got.json()["paid"], got.text
    assert ann.c.get(back, params={"key": "x"}).status_code == 404
    # Their own PIN and PUK, on request.
    codes = ann.do(sub, "codes").json()
    assert codes["pin1"] == "1234" and len(codes["puk1"]) == 8

    # Reminders 7, 3 and 1 days before, one email each.
    first_end = clock.end(sub)
    post.sent.clear()
    clock.days_to_end(sub, 8)
    assert post.keys() == []
    for days in (7, 6.9, 3, 1, 0.9):
        clock.days_to_end(sub, days)
    assert post.keys() == ["expiring"] * 3
    assert post.last("expiring")["days_left"] == "1 day" and stripe.confirms() == 0

    # Renewed early: the new month starts when the old one ends.
    r = ann.do(sub, "pay")
    assert r.status_code == 200, r.text
    ann.finish(r.json()["checkout_url"])
    assert clock.end(sub) == mvno_billing.add_months(first_end, 1, clock.sub(sub).anchor_day)
    assert [b.kind for b in clock.bills(sub)] == ["first", "renewal"]

    # Not renewed: late, reminded, then paused; the number stays, and paying brings it back.
    post.sent.clear()
    clock.days_to_end(sub, -0.1)
    assert clock.sub(sub).status == "past_due" and post.keys()[-1] == "overdue"
    clock.days_to_end(sub, -1.1)
    clock.days_to_end(sub, -3.1)
    assert post.keys().count("overdue") == 3
    clock.days_to_end(sub, -7.1)
    s2 = clock.sub(sub)
    sim = clock.sim(sub)
    assert s2.status == "suspended" and sim is not None and sim.status == "suspended"
    assert post.keys()[-1] == "suspended"
    ann.finish(ann.do(sub, "pay").json()["checkout_url"])
    sim = clock.sim(sub)
    assert clock.sub(sub).status == "active" and sim is not None and sim.status == "active"
    # A full month from the day it was paid, not from the old end.
    assert abs(clock.end(sub) - mvno_billing.add_months(clock.now, 1)) < timedelta(minutes=5)


def test_auto_debit_alert_charge_receipt(admin: Session, stripe: Provider, post: Post,
                                         monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy(auto_debit=True)
    form = next(f for _, p, f in reversed(stripe.calls) if p == "/v1/checkout/sessions")
    assert form["payment_intent_data[setup_future_usage]"] == ["off_session"]
    s = ann.mine()[0]
    assert s["auto_debit"] and s["debits"] and s["card"]["last4"] == "4242"

    # Alert 3 days before with amount, date and card. No "renew" reminders, no charge yet.
    post.sent.clear()
    clock.days_to_end(sub, 7)
    assert post.keys() == []
    clock.days_to_end(sub, 3)
    assert post.keys() == ["debit_soon"] and stripe.confirms() == 0
    m = post.last("debit_soon")
    assert "20.00" in m["amount"] and m["card"].endswith("4242")
    assert ann.mine()[0]["debit_on"]
    clock.days_to_end(sub, 1)
    assert stripe.confirms() == 0

    # On the day: charged once, receipt sent, next month.
    old = clock.end(sub)
    clock.to(old + timedelta(minutes=1))
    assert stripe.confirms() == 1 and post.keys() == ["debit_soon", "paid"]
    assert clock.end(sub) > old + timedelta(days=27)
    clock.to(clock.now + timedelta(minutes=2))
    assert stripe.confirms() == 1
    d = _detail(admin, sub)
    assert d["bills"][0]["method"] == "auto" and d["bills"][0]["status"] == "paid"

    # Switched off by the customer: no more charges, reminders instead.
    assert ann.do(sub, auto_debit=False).json()["auto_debit"] is False
    post.sent.clear()
    clock.days_to_end(sub, 3)
    clock.days_to_end(sub, -0.1)
    assert stripe.confirms() == 1 and not post.keys().count("debit_soon")
    assert clock.sub(sub).status == "past_due"


def test_refused_card_is_retried_then_paused(admin: Session, stripe: Provider, post: Post,
                                             monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy(auto_debit=True)
    stripe.refuse = "Your card has insufficient funds."
    clock.days_to_end(sub, 3)
    end = clock.end(sub)
    post.sent.clear()
    clock.to(end + timedelta(minutes=1))
    assert clock.sub(sub).status == "past_due" and post.keys() == ["payment_failed"]
    m = post.last("payment_failed")
    assert "insufficient funds" in m["reason"] and "try again on" in m["next_try"]
    s = ann.mine()[0]
    assert s["remind"] and s["can_pay"] and "insufficient" in s["failure"]
    # Tried again 1, 3 and 5 days after; not in between.
    for days, tries in ((0.5, 1), (1.01, 2), (2, 2), (3.01, 3), (5.01, 4), (6, 4)):
        clock.to(end + timedelta(days=days))
        assert stripe.confirms() == tries, days
    assert post.keys() == ["payment_failed"] * 4
    assert "won't try" in post.last("payment_failed")["next_try"]
    # One payment at the provider, however often it was tried.
    assert sum(1 for m, p, _ in stripe.calls if (m, p) == ("POST", "/v1/payment_intents")) == 1
    clock.to(end + timedelta(days=7, minutes=1))
    assert clock.sub(sub).status == "suspended" and post.keys()[-1] == "suspended"

    # A new card, then paid by hand.
    stripe.refuse = None
    r = ann.do(sub, "card")
    assert r.status_code == 200, r.text
    ann.finish(r.json()["checkout_url"])
    s = ann.mine()[0]
    assert s["card"]["last4"] == "1881" and s["auto_debit"]
    ann.finish(ann.do(sub, "pay").json()["checkout_url"])
    assert clock.sub(sub).status == "active"


def test_a_new_card_is_tried_at_once(admin: Session, stripe: Provider, post: Post,
                                     monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy(auto_debit=True)
    stripe.refuse = "Expired card."
    clock.days_to_end(sub, 3)
    clock.days_to_end(sub, -0.01)
    assert clock.sub(sub).status == "past_due"
    stripe.refuse = None
    ann.finish(ann.do(sub, "card").json()["checkout_url"])
    clock.to(clock.now + timedelta(minutes=1))
    assert clock.sub(sub).status == "active" and post.keys()[-1] == "paid"

    # The provider doesn't answer: nothing is refused, nobody is told off, it's tried later.
    clock.days_to_end(sub, 3)
    end = clock.end(sub)
    post.sent.clear()
    stripe.down = True
    clock.to(end + timedelta(minutes=1))
    assert clock.sub(sub).status == "active" and post.keys() == []
    stripe.down = False
    clock.to(end + timedelta(minutes=20))
    assert clock.end(sub) > end and post.keys() == ["paid"]


def test_yearly_and_end_of_month(admin: Session, stripe: Provider, post: Post,
                                 monkeypatch: Any) -> None:  # fmt: skip
    from datetime import UTC, datetime

    d = datetime(2027, 1, 31, 10, tzinfo=UTC)
    feb = mvno_billing.add_months(d, 1, 31)
    assert (feb.month, feb.day) == (2, 28)
    assert mvno_billing.add_months(feb, 1, 31).day == 31
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy(term=12)
    assert 364 <= (clock.end(sub) - clock.now).days + 1 <= 367
    assert float(clock.bills(sub)[0].amount) == 180


def test_physical_sim_and_no_stock(admin: Session, stripe: Provider, post: Post,
                                   monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin, sims=0)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    assert ann.subscribe(form="psim").status_code == 422  # no address
    sub = ann.buy(form="psim", delivery=ADDRESS)
    d = _detail(admin, sub)
    assert d["status"] == "awaiting_sim" and d["needs"] == "awaiting_sim"
    assert d["delivery"]["postcode"] == "LS1 1AA"
    o = admin.get(f"{API}/overview").json()
    assert {"key": "awaiting_sim", "count": 1} in o["attention"]
    # Stock arrives, given to the partner: it goes out by itself.
    load_sims(admin, shop["sid"], 40, 1, "pSIM", partner_id=shop["pid"])
    clock.to(clock.now + timedelta(minutes=1))
    d = _detail(admin, sub)
    assert d["status"] == "shipping" and post.keys()[-1] == "shipping" and d["period_end"] is None
    assert _act(admin, sub, "tracking", note="RM123").json()["tracking"] == "RM123"
    # The month starts when the card works, not when it was paid.
    clock.to(clock.now + timedelta(days=4))
    d = _act(admin, sub, "activate").json()
    assert d["status"] == "active" and post.keys()[-1] == "active"
    assert clock.end(sub) > clock.now + timedelta(days=27)
    assert _act(admin, sub, "activate").status_code == 422


def test_identity_check_first(admin: Session, stripe: Provider, post: Post,
                              monkeypatch: Any) -> None:  # fmt: skip
    from tests.test_customers import SETTINGS

    shop = market(admin)
    r = admin.put(f"{CUST}/settings", params={"tenant_id": shop["pid"]},
                  json={**SETTINGS, "kyc_full": True, "kyc_hold": True})  # fmt: skip
    assert r.status_code == 200, r.text
    ann = Shopper(admin, shop, stripe, monkeypatch)
    who = {"title": "Ms", "first_name": "Ann", "last_name": "Lee", "phone": "+447700900999",
           "nationality": "GB", "date_of_birth": "1990-01-01", "address_line1": "1 Main St",
           "city": "Leeds", "postcode": "LS1 1AA", "country": "GB"}  # fmt: skip
    r = ann.subscribe(customer=who)
    assert r.status_code == 422, r.text  # the document is missing
    kyc = {"document_type": "passport", "document_number": "AB123456", "document_country": "GB",
           "document_expiry": "2035-01-01"}  # fmt: skip
    sub = ann.buy(customer=who, kyc=kyc)
    d = _detail(admin, sub)
    assert d["status"] == "pending_kyc" and d["iccid"] is None
    r = admin.post(f"{CUST}/{d['customer_id']}/kyc", json={"decision": "approve"})
    if r.status_code == 422:
        r = admin.post(f"{CUST}/{d['customer_id']}/kyc", json={"approve": True})
    assert r.status_code == 200, r.text
    assert _detail(admin, sub)["status"] == "active"


def test_roaming_goes_on_the_next_bill(admin: Session, stripe: Provider, post: Post,
                                       monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy()
    url = f"{API}/subscribers/{sub}/usage"
    day = clock.now.date().isoformat()
    use = {"country_iso2": "FR", "kind": "call_out", "quantity": 10, "used_on": day}
    # 10 minutes at 0.20, +20%, +50%: 3.60.
    r = admin.post(url, json=use)
    assert r.status_code == 200 and r.json()["roaming_waiting"] == pytest.approx(3.6), r.text
    assert admin.post(url, json={**use, "country_iso2": "JP"}).status_code == 422
    assert admin.post(url, json={**use, "country_iso2": "TR", "kind": "sms"}).status_code == 422
    r = admin.post(url, json={**use, "kind": "data_mb", "quantity": 100})
    extra = next(u for u in r.json()["usage"] if u["kind"] == "data_mb")
    r = admin.delete(f"{url}/{extra['id']}")
    assert r.json()["roaming_waiting"] == pytest.approx(3.6)
    assert ann.mine()[0]["roaming_waiting"] == pytest.approx(3.6)

    clock.days_to_end(sub, 2)
    ann.finish(ann.do(sub, "pay").json()["checkout_url"])
    b = _detail(admin, sub)["bills"][0]
    assert (b["plan_amount"], b["roaming_amount"], b["amount"]) == (20, 3.6, 23.6)
    # What the partner earns: 20 - 12 on the plan, 3.60 - 2.40 on roaming.
    boss = partner_user(admin, shop["pid"], "partner_admin")
    b = _detail(boss, sub)["bills"][0]
    assert (b["my_cost"], b["my_profit"]) == (pytest.approx(14.4), pytest.approx(9.2))
    assert _detail(admin, sub)["bills"][0]["my_cost"] == pytest.approx(12)
    # Roaming after the last bill, then the end: a last bill for it alone.
    admin.post(url, json=use)
    d = _act(admin, sub, "end", confirm=clock.sub(sub).number).json()
    assert d["status"] == "ended" and d["bills"][0]["kind"] == "final"
    r = ann.do(sub, "pay")
    assert r.status_code == 200, r.text
    ann.finish(r.json()["checkout_url"])
    assert _detail(admin, sub)["bills"][0]["status"] == "paid"


def test_cancel_keep_end_and_manual_payment(admin: Session, stripe: Provider, post: Post,
                                            monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy(auto_debit=True)
    assert ann.do(sub, cancel=True).json()["cancel_at_end"]
    assert not ann.do(sub, cancel=False).json()["cancel_at_end"]
    ann.do(sub, cancel=True)
    # While anything runs, MVNO can't be taken off the partner.
    d = admin.get(f"/api/v1/partners/{shop['pid']}").json()
    r = admin.put(f"/api/v1/partners/{shop['pid']}/basics", json={
        "business_types": ["travel", "retail"], "name": d["name"],
        "code": d["profile"]["code"]})  # fmt: skip
    assert r.status_code in (409, 422), r.text
    post.sent.clear()
    clock.days_to_end(sub, 3)
    clock.days_to_end(sub, -0.01)
    s = clock.sub(sub)
    assert s.status == "ended" and stripe.confirms() == 0 and post.keys() == []
    # The number is never given to somebody else.
    listed = admin.get(f"{API}/sims", params={"q": "+447700900001"}).json()["items"]
    assert listed[0]["status"] == "terminated"

    two = ann.buy()
    pay = f"{API}/subscribers/{two}/payment"
    assert admin.post(pay, json={"note": "Bank transfer"}).status_code == 422  # nothing due yet
    clock.days_to_end(two, -0.1)
    r = admin.post(pay, json={"note": "Bank transfer 881"})
    assert r.status_code == 200 and r.json()["status"] == "active", r.text
    assert r.json()["bills"][0]["method"] == "manual"
    assert _act(admin, two, "end").status_code == 422  # its number has to be typed

    # Refunded before it had a SIM: cancelled.
    three = ann.buy(form="psim", delivery=ADDRESS)
    assert clock.sub(three).status == "awaiting_sim"
    pi = clock.bills(three)[0].payment_id
    r = ann.c.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}", **_event(
        shop, "charge.refunded", {"id": "ch_1", "payment_intent": pi, "refunded": True}
    ))  # fmt: skip
    assert r.status_code == 200 and clock.sub(three).status == "cancelled"

    # Never paid: dropped after a day.
    r = ann.subscribe().json()
    clock.to(clock.now + timedelta(hours=27))
    assert clock.sub(r["subscription_id"]).status == "cancelled"


def test_numbers_in_and_out(admin: Session, stripe: Provider, post: Post,
                            monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    # Brought in while subscribing.
    port = {"msisdn": "+44 7911 123456", "operator": "Old Tel", "code": "PAC123"}
    assert ann.subscribe(port_in={**port, "code": None}).status_code == 422
    sub = ann.buy(port_in=port)
    listed = admin.get(f"{API}/ports", params={"state": "open"}).json()
    p = listed["items"][0]
    assert p["kind"] == "in" and p["source"] == "portal" and p["has_code"]
    assert "PAC123" not in str(listed) and "PAC123" not in str(ann.mine())
    url = f"{API}/ports/{p['id']}"
    assert admin.post(f"{url}/code").json() == {"code": "PAC123"}
    assert admin.post(url, json={"status": "scheduled"}).status_code == 422  # no date
    day = (clock.now + timedelta(days=2)).date().isoformat()
    assert admin.post(url, json={"status": "scheduled", "scheduled_on": day}).status_code == 200
    assert post.keys()[-1] == "port" and "Date" in post.last("port")["details"]
    assert admin.post(url, json={"status": "completed"}).status_code == 200
    assert ann.mine()[0]["msisdn"] == "+447911123456"
    assert admin.post(url, json={"status": "submitted"}).status_code == 422  # it's done

    # Out: asked for on the portal, called off, then by customer care on a ticket.
    s = ann.do(sub, "ports", kind="out", operator="New Tel").json()
    assert s["ports"][0]["kind"] == "out" and s["ports"][0]["can_cancel"]
    assert ann.do(sub, "ports", kind="out").status_code == 422  # one at a time
    s = ann.do(sub, f"ports/{s['ports'][0]['id']}/cancel").json()
    assert s["ports"][0]["status"] == "cancelled"
    cid = _detail(admin, sub)["customer_id"]
    care = f"{API}/customers/{cid}"
    got = admin.get(care).json()
    assert got["mvno"] and got["can_port"] and got["items"][0]["id"] == sub
    ask = {"kind": "out", "operator": "New Tel"}
    r = admin.post(f"{care}/subscriptions/{sub}/ports", json=ask)
    assert r.status_code == 201 and r.json()["source"] == "customer_profile", r.text
    url = f"{API}/ports/{r.json()['id']}"
    admin.post(url, json={"status": "submitted", "code": "OUT-777"})
    assert ann.mine()[0]["ports"][0]["code"] == "OUT-777"
    r = admin.post(url, json={"status": "completed"})
    assert r.status_code == 409  # it ends the subscription, so it asks
    r = admin.post(url, json={"status": "completed", "confirm": True})
    assert r.status_code == 200, r.text
    d = _detail(admin, sub)
    assert d["status"] == "ported_out" and d["sim_status"] == "ported_out"
    assert ann.mine()[0]["ports"][0]["code"] is None
    # And back again later: the same number on another SIM.
    two = ann.buy(port_in=port)
    p = admin.get(f"{API}/ports", params={"state": "open"}).json()["items"][0]
    assert admin.post(f"{API}/ports/{p['id']}", json={"status": "completed"}).status_code == 200
    assert clock.sub(two).msisdn == "+447911123456"


def test_care_agents_reach_it_through_their_ticket(admin: Session, stripe: Provider, post: Post,
                                                   monkeypatch: Any) -> None:  # fmt: skip
    shop = market(admin)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    bob = Shopper(admin, shop, stripe, monkeypatch, "bob@example.com")
    sub, other = ann.buy(), bob.buy()
    # Nobody else's subscription.
    assert bob.do(sub, "pay").status_code == 404
    assert bob.do(sub, "codes").status_code == 404
    assert bob.do(sub, "ports", kind="out").status_code == 404
    cid, cid2 = _detail(admin, sub)["customer_id"], _detail(admin, other)["customer_id"]
    viewer = partner_user(admin, shop["pid"], "partner_viewer")
    assert viewer.get(f"{API}/customers/{cid}").status_code == 200
    r = viewer.post(f"{API}/customers/{cid}/subscriptions/{sub}/ports", json={"kind": "out"})
    assert r.status_code == 403
    assert viewer.post(f"{API}/subscribers/{sub}/codes").status_code == 403
    # A subscription can't be reached through another customer.
    r = admin.post(f"{API}/customers/{cid2}/subscriptions/{sub}/ports", json={"kind": "out"})
    assert r.status_code == 404


def test_wallet_pays_the_partners_price(admin: Session, stripe: Provider, post: Post,
                                        monkeypatch: Any) -> None:  # fmt: skip
    """A partner on wallet billing pays its MVNO rate card's price for each bill: 12 a month."""
    shop = market(admin)
    admin.client.app.state.settings.wallet_charge_test_orders = True  # type: ignore[attr-defined]
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    wallet = f"/api/v1/wallets/{shop['pid']}"
    r = admin.put(f"/api/v1/partners/{shop['pid']}/commercial",
                  json={"billing_model": "wallet", "wallet_threshold": 5})  # fmt: skip
    assert r.status_code == 200, r.text

    def terms() -> list[int]:
        plans = ann.c.get(f"{ann.base}/mvno").json()["plans"]
        return [int(x) for p in plans for x in p["prices"]]

    def book() -> tuple[float, float, list[tuple[str, float, str]]]:
        d = admin.get(wallet).json()
        return (d["wallet"]["balance"], d["wallet"]["reserved"],
                [(e["kind"], e["amount"], e["service"]) for e in d["entries"]
                 if e["kind"] != "top_up"])  # fmt: skip

    # Empty: no plans, and a page left open is turned away without saying why.
    assert terms() == []
    r = ann.subscribe()
    assert r.status_code == 409 and "wallet" not in r.text.lower(), r.text
    assert admin.get(wallet).json()["wallet"]["refused_sales"] == 1
    # 15 pays for a month (12) but not for a year (120).
    admin.post(f"{wallet}/top-ups", json={"amount": 15})
    assert terms() == [1]
    assert ann.subscribe(term=12).status_code == 409

    # Held while the customer pays, let go when they never do, taken when they do.
    r = ann.subscribe().json()
    assert book() == (15, 12, [])
    clock.to(clock.now + timedelta(hours=27))
    assert clock.sub(r["subscription_id"]).status == "cancelled" and book() == (15, 0, [])
    sub = ann.buy()
    assert book() == (3, 0, [("sale", -12, "mvno")])
    assert terms() == []  # 3 left: no new customers

    # The customer already has a number: the renewal goes through and is still paid from the
    # wallet, below zero if need be.
    clock.days_to_end(sub, 2)
    ann.finish(ann.do(sub, "pay").json()["checkout_url"])
    assert book()[:2] == (-9, 0)
    d = admin.get(wallet).json()
    assert d["period"]["mvno"] == {"amount": 24, "count": 2}
    assert d["period"]["esim"] == {"amount": 0, "count": 0}
    bill = clock.bills(sub)[-1]
    assert d["entries"][0]["order_number"] == bill.number

    # Refunded to the customer: its cost comes back.
    r = ann.c.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}", **_event(
        shop, "charge.refunded", {"id": "ch_9", "payment_intent": bill.payment_id,
                                  "refunded": True}))  # fmt: skip
    assert r.status_code == 200 and book()[0] == 3
    assert book()[2][0] == ("refund", 12, "mvno")
