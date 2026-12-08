"""Promotions: codes, offers, what they cover, the margin they leave over cost, going live,
checking a code at checkout, single-use code batches, and who can see them."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from app.services import promotions as svc
from tests.conftest import Session
from tests.test_catalogues import API as CATS
from tests.test_catalogues import _body as cat_body
from tests.test_catalogues import _live_partner
from tests.test_network import partner_with_admin

API = "/api/v1/promotions"


def _shop(admin: Session) -> tuple[str, dict[str, Any], dict[str, Any]]:
    """A partner with two catalogues on sale: Asia (1 GB at 230.99, cost 153.60; 500 MB at 90,
    cost 75) and India (2 GB full service at 300, cost 210.30)."""
    pid, sid = _live_partner(admin)
    asia = cat_body(sid, bundles=[
        {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
         "price_rule": {"kind": "pct", "value": 50, "charm": True}},
        {"service": "data", "data_amount": 500, "data_unit": "MB", "validity_days": 3,
         "price": 90},
    ])  # fmt: skip
    india = cat_body(sid, name="India Talk", kind="single", countries=["IN"], bundles=[
        {"service": "full", "data_amount": 2, "data_unit": "GB", "voice_minutes": 100,
         "sms_count": 50, "validity_days": 30, "price": 300},
    ])  # fmt: skip
    out = []
    for b in (asia, india):
        c = admin.post(CATS, params={"tenant_id": pid}, json=b).json()
        r = admin.post(f"{CATS}/{c['id']}/status", json={"status": "active", "confirm_live": True})
        assert r.status_code == 200, r.text
        out.append(r.json())
    return pid, out[0], out[1]


def _promo(**changes: Any) -> dict[str, Any]:
    return {"name": "Summer sale", "badge": "Summer", "color": "#e11d48", "mode": "code",
            "code": "summer20", "offer": "percent", "value": 20, **changes}  # fmt: skip


def test_percent_code_on_everything_on_sale(admin: Session) -> None:
    pid, _asia, india = _shop(admin)
    r = admin.post(API, params={"tenant_id": pid}, json=_promo(max_discount=40))
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["code"] == "SUMMER20" and p["status"] == "draft" and p["state"] == "draft"
    by = {(i["catalogue_name"], i["data_amount"]): i for i in p["items"]}
    assert len(by) == 3 and p["totals"]["catalogues"] == 2
    gb = by[("Asia Explorer", 1)]
    # 20 % of 230.99 = 46.20, capped at 40.
    assert (gb["price"], gb["discount"], gb["final"]) == (230.99, 40, 190.99)
    assert gb["cost"] == 153.6 and not gb["below_cost"]
    mb = by[("Asia Explorer", 500)]
    assert (mb["discount"], mb["final"]) == (18, 72)
    assert mb["below_cost"] and p["totals"]["below_cost"] == 1  # 72 < 75

    # Going live with a bundle under cost has to be confirmed.
    r = admin.post(f"{API}/{p['id']}/status", json={"status": "active"})
    assert r.status_code == 409 and "below_cost" in r.text
    r = admin.post(f"{API}/{p['id']}/status", json={"status": "active", "confirm_below_cost": True})
    assert r.status_code == 200 and r.json()["state"] == "live"

    # The code works at checkout, typed any way; a bundle not on sale doesn't.
    india_id = india["items"][0]["id"]
    q = admin.post(f"{API}/quote", params={"tenant_id": pid},
                   json={"code": " Summer20 ", "bundle_id": india_id}).json()  # fmt: skip
    assert q["ok"] and q["item"]["discount"] == 40 and q["item"]["final"] == 260
    q = admin.post(f"{API}/quote", params={"tenant_id": pid},
                   json={"code": "NOPE", "bundle_id": india["items"][0]["id"]}).json()  # fmt: skip
    assert not q["ok"] and q["reason"] == "unknown_code"

    # Another promotion can't take the same code.
    r = admin.post(API, params={"tenant_id": pid}, json=_promo(name="Again"))
    assert r.status_code == 422 and "already used" in r.text
    chk = admin.get(f"{API}/check-code", params={"tenant_id": pid, "code": "summer20"}).json()
    assert chk == {"code": "SUMMER20", "valid": True, "available": False}
    assert admin.delete(f"{API}/{p['id']}").status_code == 422  # live: pause first

    acc = next(a for a in admin.get(f"{API}/accounts").json() if a["id"] == pid)
    assert (acc["promotions"], acc["live"], acc["catalogues_on_sale"]) == (1, 1, 2)


def test_selected_bundles_offers_and_rules(admin: Session) -> None:
    pid, asia, india = _shop(admin)
    gb_id = asia["items"][0]["id"]

    def preview(**changes: Any) -> Any:
        return admin.post(f"{API}/preview", params={"tenant_id": pid}, json=_promo(**changes))

    # A whole catalogue plus one bundle of another.
    r = preview(scope="selected", catalogue_ids=[india["id"]], bundle_ids=[gb_id])
    assert r.status_code == 200, r.text
    assert sorted(i["data_amount"] for i in r.json()["items"]) == [1, 2]
    # Data only, and a minimum price.
    assert [i["data_amount"] for i in preview(service="data", min_price=100).json()["items"]] == [1]
    # A set price, and an amount off.
    r = preview(offer="price", value=199, scope="selected", bundle_ids=[gb_id]).json()
    assert r["items"][0]["final"] == 199 and r["items"][0]["discount"] == 31.99
    r = preview(offer="amount", value=100, scope="selected", bundle_ids=[asia["items"][1]["id"]])
    assert r.json()["items"][0]["final"] == 0  # never below zero
    # Bonus data: the price stays, the cost grows with the extra data.
    r = preview(offer="bonus_data", value=50, scope="selected", bundle_ids=[gb_id]).json()
    i = r["items"][0]
    assert (i["final"], i["extra_mb"], i["cost"]) == (230.99, 512, 230.4)  # 0.15 x 1536

    assert "at most 100" in preview(value=150).text
    assert "at least one" in preview(scope="selected").text
    assert "of this account" in preview(scope="selected", bundle_ids=["nope"]).text
    start = datetime.now(UTC)
    assert (
        "after the start"
        in preview(
            starts_at=start.isoformat(), ends_at=(start - timedelta(days=1)).isoformat()
        ).text
    )
    assert "3 to 40" in admin.post(API, params={"tenant_id": pid}, json=_promo(code="x!")).text


def test_limits_schedule_and_single_use_codes(admin: Session) -> None:
    pid, asia, _ = _shop(admin)
    gb_id = asia["items"][0]["id"]

    def quote(code: str | None, **kw: Any) -> Any:
        return admin.post(f"{API}/quote", params={"tenant_id": pid},
                          json={"code": code, "bundle_id": gb_id, **kw}).json()  # fmt: skip

    # Single-use codes: a batch with a prefix, more on demand, downloadable.
    r = admin.post(API, params={"tenant_id": pid}, json=_promo(
        mode="unique", code=None, code_prefix="vip", code_count=5, value=10))  # fmt: skip
    assert r.status_code == 201, r.text
    p = r.json()
    assert p["codes_total"] == 5 and all(c["code"].startswith("VIP-") for c in p["codes"])
    p = admin.post(f"{API}/{p['id']}/codes", json={"count": 3}).json()
    assert p["codes_total"] == 8
    csv = admin.get(f"{API}/{p['id']}/codes.csv")
    assert csv.status_code == 200 and csv.text.count("VIP-") == 8
    code = p["codes"][0]["code"]
    assert quote(code)["reason"] == "not_running"
    admin.post(f"{API}/{p['id']}/status", json={"status": "active"})
    assert quote(code)["ok"]

    # Once a code is redeemed it can't be used again (recorded by orders, simulated here).
    db = admin.client.app.state.database.session()  # type: ignore[attr-defined]
    try:
        q = svc.quote(db, uuid.UUID(pid), code, gb_id, customer_ref="cust-1")
        svc.redeem(db, q, customer_ref="cust-1", order_ref="ORD-1")
        db.commit()
    finally:
        db.close()
    assert quote(code)["reason"] == "code_used"
    one = admin.get(f"{API}/{p['id']}").json()
    assert one["usage"]["redemptions"] == 1 and one["usage"]["discount"] == 23.1
    assert one["usage_count"] == 1 and one["codes_used"] == 1
    assert admin.delete(f"{API}/{p['id']}").status_code == 422  # used: kept
    r = admin.post(f"{API}/{p['id']}/status", json={"status": "draft"})
    assert r.status_code == 422

    # Automatic, not started yet; then only on a day that isn't today.
    later = (datetime.now(UTC) + timedelta(days=2)).isoformat()
    first = _promo(name="Weekend", mode="auto", code=None, offer="amount", value=5,
                   starts_at=later)  # fmt: skip
    auto = admin.post(API, params={"tenant_id": pid}, json=first).json()
    admin.post(f"{API}/{auto['id']}/status", json={"status": "active"})
    assert admin.get(f"{API}/{auto['id']}").json()["state"] == "scheduled"
    assert quote(None)["reason"] == "no_promotion"
    other_day = (datetime.now(UTC).weekday() + 1) % 7
    body = _promo(name="Weekend", mode="auto", code=None, offer="amount", value=5,
                  starts_at=datetime.now(UTC).isoformat(), weekdays=[other_day])  # fmt: skip
    admin.post(f"{API}/{auto['id']}/status", json={"status": "paused"})
    r = admin.put(f"{API}/{auto['id']}", json=body)
    assert r.status_code == 200, r.text
    admin.post(f"{API}/{auto['id']}/status", json={"status": "active"})
    assert quote(None)["reason"] == "no_promotion"
    body["weekdays"] = []
    admin.put(f"{API}/{auto['id']}", json=body)
    q = quote(None)
    assert q["ok"] and q["promotion_name"] == "Weekend" and q["item"]["discount"] == 5

    # First purchase only.
    body |= {"new_customers": True}
    admin.put(f"{API}/{auto['id']}", json=body)
    assert quote(None)["reason"] == "no_promotion"
    assert quote(None, first_purchase=True)["ok"]

    copied = admin.post(f"{API}/{auto['id']}/copy").json()
    assert copied["status"] == "draft" and copied["usage_count"] == 0
    ended = admin.post(f"{API}/{auto['id']}/status", json={"status": "archived"}).json()
    assert ended["state"] == "archived"
    assert admin.put(f"{API}/{auto['id']}", json=body).status_code == 422


def test_account_sees_its_own_promotions_not_others(admin: Session) -> None:
    pid, _, _ = _shop(admin)
    p = admin.post(API, params={"tenant_id": pid}, json=_promo()).json()
    _, plain = partner_with_admin(admin, "Plain")  # the catalogue module is off for it
    assert plain.get(API).status_code == 403
    _, other = partner_with_admin(admin, "Zeta", modules=["catalogue"])
    assert other.get(f"{API}/{p['id']}").status_code == 404
    assert other.get(API, params={"tenant_id": pid}).status_code == 404
    assert other.get(API).json()["promotions"] == []
    assert admin.get(API).status_code == 404  # the platform has none
