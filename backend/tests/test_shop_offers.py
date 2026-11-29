"""Shop offers: promotions a partner shows in its shop (Black Friday, New Year...). Customers
see how many there are, read them, apply one, take it off or switch to another; at most a few
run at once, and an offer that has ended is gone."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from app.models import Promotion
from tests.conftest import Session
from tests.test_payments import GOOD, PAY, FakeStripe, _gateway, _open_shop, stripe  # noqa: F401
from tests.test_storefronts import STORE

API = "/api/v1/promotions"


def _offer(**changes: Any) -> dict[str, Any]:
    return {"name": "Black Friday", "badge": "Black Friday", "mode": "code", "code": "BF25",
            "offer": "percent", "value": 25, "in_shop": True,
            "description": "A quarter off every plan.", "terms": "One offer per order.",
            "ends_at": (datetime.now(UTC) + timedelta(days=3)).isoformat(), **changes}  # fmt: skip


def _live(admin: Session, pid: str, body: dict[str, Any]) -> dict[str, Any]:
    p = admin.post(API, params={"tenant_id": pid}, json=body)
    assert p.status_code == 201, p.text
    r = admin.post(f"{API}/{p.json()['id']}/status",
                   json={"status": "active", "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
    return r.json()


def test_offers_in_the_shop(admin: Session) -> None:
    pid, slug = _open_shop(admin)
    c = admin.client
    plans = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]
    big, small = sorted(plans, key=lambda p: -p["price"])[:2]

    # Single-use codes are personal, so they can't be a shop offer.
    r = admin.post(API, params={"tenant_id": pid},
                   json=_offer(mode="unique", code=None, code_count=5))  # fmt: skip
    assert r.status_code == 422 and "can't be offered in the shop" in r.text

    bf = _live(admin, pid, _offer())
    assert bf["in_shop"] and bf["terms"] == "One offer per order."
    ny = _live(admin, pid, _offer(
        name="New Year", badge="New Year", mode="auto", code=None, offer="amount", value=2,
        ends_at=(datetime.now(UTC) + timedelta(days=10)).isoformat()))  # fmt: skip
    # Only on plans of at least the big plan's price.
    vip = _live(admin, pid, _offer(name="Big plans", code="BIG10", value=10, ends_at=None,
                                   min_price=big["price"]))  # fmt: skip
    # Not in the shop: a code only, not listed.
    _live(admin, pid, _offer(name="Staff", code="STAFF", in_shop=False))

    # At most three run in the shop at once; a scheduled one keeps its place too.
    fourth = _offer(name="Cyber Monday", code="CYBER",
                    starts_at=(datetime.now(UTC) + timedelta(days=1)).isoformat())  # fmt: skip
    p4 = admin.post(API, params={"tenant_id": pid}, json=fourth).json()
    r = admin.post(f"{API}/{p4['id']}/status", json={"status": "active",
                                                     "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 422 and "at most 3 offers" in r.text
    assert admin.post(f"{API}/{vip['id']}/status", json={"status": "paused"}).status_code == 200
    r = admin.post(f"{API}/{p4['id']}/status", json={"status": "active",
                                                     "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["state"] == "scheduled", r.text
    r = admin.post(f"{API}/{vip['id']}/status", json={"status": "active",
                                                      "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 422
    assert admin.post(f"{API}/{p4['id']}/status", json={"status": "paused"}).status_code == 200
    vip = admin.post(f"{API}/{vip['id']}/status",
                     json={"status": "active", "confirm_below_cost": True}).json()  # fmt: skip
    assert admin.get(API, params={"tenant_id": pid}).json()["shop_offers_max"] == 3

    # The shop lists the running ones, ending soonest first, with the small print.
    out = c.get(f"{STORE}/stores/{slug}/offers").json()
    assert [o["name"] for o in out["offers"]] == ["Black Friday", "New Year", "Big plans"]
    first = out["offers"][0]
    assert first["code"] == "BF25" and first["terms"] == "One offer per order."
    assert first["offer"] == "percent" and first["value"] == 25 and "plan" not in first
    assert out["offers"][1]["automatic"] and out["offers"][1]["code"] is None
    assert "usage_count" not in first  # no counts or costs for customers

    # For a plan: what each does to it, and which don't cover it.
    on_small = c.get(f"{STORE}/stores/{slug}/offers", params={"plan_id": small["id"]}).json()
    by = {o["name"]: o["plan"] for o in on_small["offers"]}
    assert by["Black Friday"]["ok"] and by["Black Friday"]["discount"] == round(
        small["price"] * 0.25, 2
    )
    assert by["New Year"]["ok"] and by["New Year"]["discount"] == 2
    assert not by["Big plans"]["ok"] and by["Big plans"]["reason"] == "not_this_bundle"
    assert c.get(f"{STORE}/stores/{slug}/offers", params={"plan_id": "nope"}).status_code == 404

    def quote(**kw: Any) -> Any:
        return c.post(f"{STORE}/stores/{slug}/quote", json={"plan_id": small["id"], **kw}).json()

    # Arriving at checkout: the automatic offer is on. Switch to another, take it off.
    q = quote()
    assert q["ok"] and q["promotion"]["id"] == ny["id"] and q["discount"] == 2
    q = quote(offer_id=bf["id"])
    assert q["ok"] and q["promotion"]["name"] == "Black Friday" and q["promotion"]["in_shop"]
    assert q["final"] == round(small["price"] - round(small["price"] * 0.25, 2), 2)
    q = quote(no_offer=True)
    assert not q["ok"] and q["discount"] == 0 and q["final"] == small["price"]
    assert quote(offer_id=vip["id"])["reason"] == "not_this_bundle"
    # A typed code still works, and wins over a picked offer.
    assert quote(code="staff", offer_id=bf["id"])["promotion"]["name"] == "Staff"
    # Only shop offers can be picked by id.
    staff_id = next(p["id"] for p in admin.get(API, params={"tenant_id": pid}).json()[
        "promotions"] if p["name"] == "Staff")  # fmt: skip
    assert quote(offer_id=staff_id)["reason"] == "unknown_offer"

    # An offer that has ended leaves the shop by itself.
    db = admin.client.app.state.database.session()  # type: ignore[attr-defined]
    try:
        row = db.get(Promotion, bf["id"])
        assert row is not None
        row.ends_at = datetime.now(UTC) - timedelta(minutes=1)
        db.commit()
    finally:
        db.close()
    names = [o["name"] for o in c.get(f"{STORE}/stores/{slug}/offers").json()["offers"]]
    assert names == ["New Year", "Big plans"]
    assert quote(offer_id=bf["id"])["reason"] == "expired"


def test_checkout_with_a_picked_offer(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    g = _gateway(admin)
    pid, slug = _open_shop(admin)
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    base = f"{PAY}/accounts/{pid}/gateways/{tg['gateways'][0]['id']}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    bf = _live(admin, pid, _offer())
    auto = _live(admin, pid, _offer(name="New Year", mode="auto", code=None, offer="amount",
                                    value=2))  # fmt: skip

    c = admin.client
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {"plan_id": plan["id"], "email": "ana@example.com", "country": "IN"}
    url = f"{STORE}/stores/{slug}/checkout"

    def order(out: dict[str, Any]) -> Any:
        return c.get(f"{STORE}/stores/{slug}/orders/{out['order_id']}",
                     params={"key": out["key"]}).json()  # fmt: skip

    # The picked offer is charged (and its code noted on the order).
    o = order(c.post(url, json={**body, "offer_id": bf["id"]}).json())
    assert o["discount"] == round(plan["price"] * 0.25, 2) and o["promo_code"] == "BF25"
    # Taken off: full price, even with an automatic offer running.
    o = order(c.post(url, json={**body, "no_offer": True}).json())
    assert o["discount"] == 0 and o["total"] == plan["price"]
    # Nothing said: the automatic offer, as before.
    o = order(c.post(url, json=body).json())
    assert o["discount"] == 2
    # A picked offer that has gone is refused rather than charging another price.
    assert admin.post(f"{API}/{bf['id']}/status", json={"status": "paused"}).status_code == 200
    r = c.post(url, json={**body, "offer_id": bf["id"]})
    assert r.status_code == 422 and "isn't running" in r.text
    assert auto["in_shop"]
