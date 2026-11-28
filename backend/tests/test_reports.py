"""Financial reports: costs frozen on each shop order, and the platform's and a partner's view.

The shop partner (Nova Mobile) buys at its rate card: the supplier's rates + 25 %. Its catalogue
covers India and China, so per MB the supplier charges (0.08 + 0.16) / 2 = 0.12 and Nova pays
the platform (0.10 + 0.20) / 2 = 0.15:

    1 GB plan    supplier 122.88   Nova pays 153.60   customer pays 230.99
    500 MB plan  supplier  60.00   Nova pays  75.00   customer pays  60.00 (sold under cost)

The platform's sale is what Nova pays; what the customer paid is Nova's revenue, seen only by Nova.
"""

from __future__ import annotations

import json
from typing import Any

from app.services import stripe_api
from tests.conftest import Session, sign_in_new_user
from tests.test_payments import GOOD, PAY, FakeStripe, _gateway, stripe  # noqa: F401
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import PARTNERS, STORE, _shop_partner, make_zip, upload

REP = "/api/v1/reports"
WHSEC = "whsec_fake_signing_0001"


def _selling_shop(admin: Session) -> tuple[str, str, Session, str]:
    """Nova's shop open and taking test payments; returns (partner id, shop slug, Nova's admin
    session, the webhook path)."""
    g = _gateway(admin)
    pid, _ = _shop_partner(admin)
    t = upload(admin, make_zip()).json()
    assert admin.put(f"{SHOPS}/{pid}", json={"template_id": t["id"]}).status_code == 200
    act = admin.post(f"{PARTNERS}/{pid}/activate").json()
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"reporting": "full"}})
    assert r.status_code == 200, r.text
    assert admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True}).status_code == 200
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    tg_id = tg["gateways"][0]["id"]
    base = f"{PAY}/accounts/{pid}/gateways/{tg_id}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    nova = sign_in_new_user(admin.client, act["admin_email"], act["admin_temporary_password"])
    return pid, slug, nova, f"/store-api/v1/payments/webhooks/stripe/{tg_id}"


def _buy(admin: Session, slug: str, hook: str, plan: dict[str, Any], n: int) -> str:
    c = admin.client
    body = {"plan_id": plan["id"], "email": f"buyer{n}@example.com", "country": "IN"}
    out = c.post(f"{STORE}/stores/{slug}/checkout", json=body).json()
    event = {"id": f"evt_{n}", "type": "checkout.session.completed", "livemode": False,
             "data": {"object": {"id": "cs_test_1", "payment_status": "paid", "status": "complete",
                                 "payment_intent": f"pi_{n}",
                                 "metadata": {"order_id": out["order_id"]}}}}  # fmt: skip
    payload = json.dumps(event).encode()
    r = c.post(hook, content=payload, headers={"stripe-signature": stripe_api.sign(payload, WHSEC)})
    assert r.json()["result"] == "paid", r.text
    return str(out["number"])


def _refund(admin: Session, hook: str, n: int) -> None:
    payload = json.dumps({"type": "charge.refunded", "livemode": False, "data": {"object": {
        "payment_intent": f"pi_{n}", "refunded": True}}}).encode()  # fmt: skip
    sig = stripe_api.sign(payload, WHSEC)
    assert admin.client.post(hook, content=payload, headers={"stripe-signature": sig}
                             ).json()["result"] == "refunded"  # fmt: skip


def test_reports_platform_and_partner(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, slug, nova, hook = _selling_shop(admin)
    plans = {p["data"]: p for p in admin.client.get(f"{STORE}/stores/{slug}/destinations/IN"
                                                    ).json()["plans"]}  # fmt: skip
    big, small = plans["1 GB"], plans["500 MB"]
    assert big["price"] == 230.99 and small["price"] == 60
    _buy(admin, slug, hook, big, 1)
    _buy(admin, slug, hook, small, 2)
    _buy(admin, slug, hook, big, 3)
    _refund(admin, hook, 3)

    # Live is the default: the test payments are counted as left out.
    o = admin.get(f"{REP}/overview").json()
    assert o["totals"]["orders"] == 0 and o["head"]["hidden_test"] == 3

    # The platform: its sale is what it billed Nova, never what Nova's customers paid.
    o = admin.get(f"{REP}/overview", params={"mode": "test"}).json()
    t = o["totals"]
    assert o["head"]["is_platform"] and o["head"]["currency"] == "USD"
    assert (t["orders"], t["refunds"], t["refunded"]) == (2, 1, 153.6)
    assert (t["sales"], t["revenue"], t["cost"], t["profit"]) == (228.6, 228.6, 182.88, 45.72)
    assert t["missing"] == 0 and t["estimated"] == 0 and t["own_orders"] == 0
    # Nova selling under what it pays is Nova's business: the platform still earns 15.
    assert t["under_cost"] == 0
    assert o["top_accounts"][0]["name"] == "Nova Mobile"

    sales = admin.get(f"{REP}/sales", params={"mode": "test"})
    assert "230.99" not in sales.text and "buyer1@example.com" not in sales.text
    body = sales.json()
    assert body["total_rows"] == 3
    paid = [r for r in body["rows"] if r["status"] == "paid"]
    assert {(r["own"], r["account_name"]) for r in paid} == {(False, "Nova Mobile")}
    assert sorted((r["total"], r["revenue"], r["cost"], r["profit"]) for r in paid) == [
        (75.0, 75.0, 60.0, 15.0), (153.6, 153.6, 122.88, 30.72)]  # fmt: skip

    # Nova: its shop's takings, what it pays the platform, its profit. Never the supplier's rates.
    n = nova.get(f"{REP}/overview", params={"mode": "test"}).json()
    nt = n["totals"]
    assert not n["head"]["is_platform"] and n["head"]["buys_from"]
    assert (nt["revenue"], nt["cost"], nt["profit"]) == (290.99, 228.6, 62.39)
    assert nt["own_sales"] == 290.99 and nt["refunded"] == 230.99
    assert (nt["under_cost"], nt["under_cost_loss"]) == (1, -15.0)  # the 500 MB plan
    rows = nova.get(f"{REP}/sales", params={"mode": "test"})
    assert "122.88" not in rows.text
    assert sorted(r["shop_loss"] for r in rows.json()["rows"] if r["status"] == "paid") == [
        False, True]  # fmt: skip

    pnl = admin.get(f"{REP}/pnl", params={"mode": "test"}).json()
    lines = {ln["key"]: ln for ln in pnl["lines"]}
    assert lines["revenue"]["total"] == 228.6 and lines["cost"]["total"] == 182.88
    assert lines["resale"]["total"] == 228.6
    assert lines["margin"]["total"] == 20.0 and "own_sales" not in lines and "sales" not in lines
    npnl = {
        ln["key"]: ln["total"]
        for ln in nova.get(f"{REP}/pnl", params={"mode": "test"}).json()["lines"]
    }
    assert npnl["own_gross"] == 290.99 and npnl["profit"] == 62.39 and "resale" not in npnl

    cons = admin.get(f"{REP}/consolidated", params={"mode": "test"}).json()
    assert [(x["name"], x["revenue"], x["profit"], x["share"]) for x in cons["sources"]] == [
        ("Nova Mobile", 228.6, 45.72, 100.0)]  # fmt: skip
    assert round(sum(v or 0 for v in cons["sources"][0]["revenues"]), 2) == 228.6
    ncons = nova.get(f"{REP}/consolidated", params={"mode": "test"}).json()
    assert [(x["key"], x["revenue"], x["profit"]) for x in ncons["sources"]] == [
        ("shop", 290.99, 62.39)]  # fmt: skip

    prods = admin.get(f"{REP}/products", params={"mode": "test", "by": "plan"}).json()
    assert prods["rows"][0]["profit"] == 30.72 and prods["rows"][0]["sales"] == 153.6
    by_country = admin.get(f"{REP}/products", params={"mode": "test", "by": "country"}).json()
    assert by_country["rows"][0]["label"] == "India"

    accs = admin.get(f"{REP}/partners", params={"mode": "test"}).json()["rows"]
    assert [(a["name"], a["orders"], a["revenue"], a["profit"]) for a in accs] == [
        ("Nova Mobile", 2, 228.6, 45.72)]  # fmt: skip
    assert nova.get(f"{REP}/partners", params={"mode": "test"}).json()["rows"] == []

    # Rate changes later never rewrite history: a dearer rate card for Nova, and a new sale.
    from tests.test_partner_rates import _create

    card = _create(admin, pid, supplier_ids=[_supplier(admin)],
                   margin={"kind": "pct", "value": 50})  # fmt: skip
    r = admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate",
                   json={"confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
    again = admin.get(f"{REP}/overview", params={"mode": "test"}).json()["totals"]
    assert (again["revenue"], again["profit"]) == (228.6, 45.72)
    _buy(admin, slug, hook, big, 4)
    after = admin.get(f"{REP}/overview", params={"mode": "test"}).json()["totals"]
    assert after["revenue"] == round(228.6 + 0.18 * 1024, 2)  # Nova now pays 0.18/MB

    # CSV downloads, and filters checked.
    csv = admin.get(f"{REP}/sales", params={"mode": "test", "format": "csv"})
    assert csv.headers["content-type"].startswith("text/csv") and "Your sale" in csv.text
    assert "230.99" not in csv.text
    assert csv.text.count("\n") == 5
    assert admin.get(f"{REP}/pnl", params={"start": "2026-02-01", "end": "2026-01-01"}
                     ).status_code == 422  # fmt: skip
    assert nova.get(f"{REP}/overview", params={"account": admin.get("/api/v1/auth/me").json()[
        "tenant_id"]}).status_code == 404  # fmt: skip
    meta = admin.get(f"{REP}/meta").json()
    assert meta["is_platform"] and [a["name"] for a in meta["accounts"]] == ["Nova Mobile"]


def _supplier(admin: Session) -> str:
    rows = admin.get("/api/v1/suppliers").json()
    items = rows["items"] if isinstance(rows, dict) else rows
    return str(items[0]["id"])


def test_dashboard_commerce(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    """The dashboard's sales and payments cards: own sales only, order counts for payments."""
    _pid, slug, nova, hook = _selling_shop(admin)
    plans = {p["data"]: p for p in admin.client.get(f"{STORE}/stores/{slug}/destinations/IN"
                                                    ).json()["plans"]}  # fmt: skip
    _buy(admin, slug, hook, plans["1 GB"], 1)
    _buy(admin, slug, hook, plans["500 MB"], 2)
    d = admin.get("/api/v1/dashboard/commerce").json()
    s, p = d["sales"], d["payments"]
    assert d["days"] == 30 and s["is_platform"]
    assert s["orders"] == 0 and s["hidden_test"] == 2  # live payments only
    assert (p["shops_open"], p["shops_test"], p["shops_live"], p["shops_without"]) == (1, 1, 0, 0)
    assert p["checkouts"]["paid"] == 2 and p["conversion"] == 100.0
    assert [g["account"] for g in p["gateways"]] == ["Nova Mobile"]
    n = nova.get("/api/v1/dashboard/commerce").json()
    assert n["sales"]["buys_from"] and n["sales"]["hidden_test"] == 2
