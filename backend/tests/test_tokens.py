"""Subscriber tokens: a shop's token, prices in tokens, top-ups, paying with tokens, reports."""

from __future__ import annotations

import json
from typing import Any

from sqlalchemy import select

from app.core.ratelimit import RateLimiter
from app.models import CustomerWalletEntry, StoreOrder
from app.services import customer_auth, stripe_api
from tests.conftest import Session
from tests.test_customers import CUST, SECRET, _shop
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import PARTNERS, STORE

TOK = "/api/v1/tokens"
CATS = "/api/v1/catalogues"
SETTINGS = {
    "enabled": True, "name": "Coins", "symbol": "KC", "value": "0.5", "decimals": 2,
    "pay_with_tokens": True, "show_prices": True,
    "packs": [{"tokens": 50, "bonus": 5}, {"tokens": 20, "bonus": 0}],
    "custom_amount": True, "min_top_up": "10", "max_top_up": "400", "max_balance": None,
}  # fmt: skip


def _sign_in(c: Any, slug: str, email: str, monkeypatch: Any) -> dict[str, str]:
    acc = f"{STORE}/stores/{slug}/account"
    monkeypatch.setattr(customer_auth.secrets, "randbelow", lambda n: 424242)
    assert c.post(f"{acc}/code", json={"email": email}).status_code == 200
    r = c.post(f"{acc}/verify", json={"email": email, "code": "424242"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _event(shop: dict[str, Any], kind: str, obj: dict[str, Any]) -> dict[str, Any]:
    event = {"id": f"evt_{obj.get('id')}", "type": kind, "livemode": False,
             "data": {"object": obj}}  # fmt: skip
    payload = json.dumps(event).encode()
    sig = {"stripe-signature": stripe_api.sign(payload, SECRET)}
    return {"content": payload, "headers": sig}


def _paid(admin: Session, shop: dict[str, Any], top_up_id: str) -> str:
    obj = {"id": "cs_test_1", "payment_status": "paid", "status": "complete",
           "payment_intent": f"pi_{top_up_id[:8]}",
           "metadata": {"top_up_id": top_up_id}}  # fmt: skip
    r = admin.client.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}",
                          **_event(shop, "checkout.session.completed", obj))  # fmt: skip
    assert r.status_code == 200, r.text
    return str(r.json()["result"])


def _on(admin: Session, pid: str, **over: Any) -> dict[str, Any]:
    r = admin.put(f"{TOK}/accounts/{pid}/settings", json={**SETTINGS, **over})
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_settings_prices_and_shop_info(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client

    # Off until switched on: the page shows the defaults, the shop shows no token.
    d = admin.get(f"{TOK}/accounts/{pid}").json()
    assert d["settings"]["saved"] is False and d["settings"]["enabled"] is False
    assert d["settings"]["symbol"] == "TK" and d["part_on"] is True
    assert c.get(f"{STORE}/stores/{slug}").json()["tokens"] is None
    plans = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]
    assert plans[0]["token_price"] is None

    # Checks.
    bad = admin.put(f"{TOK}/accounts/{pid}/settings",
                    json={**SETTINGS, "min_top_up": "500", "max_top_up": "100"})  # fmt: skip
    assert bad.status_code == 422 and "smallest top-up" in bad.text
    bad = admin.put(f"{TOK}/accounts/{pid}/settings",
                    json={**SETTINGS, "packs": [{"tokens": 20}, {"tokens": 20}]})  # fmt: skip
    assert bad.status_code == 422 and "two packs" in bad.text
    bad = admin.put(f"{TOK}/accounts/{pid}/settings", json={**SETTINGS, "max_balance": "30"})
    assert bad.status_code == 422

    d = _on(admin, pid)
    assert d["settings"]["currency"] == "USD" and d["problems"] == []
    assert [p["tokens"] for p in d["settings"]["packs"]] == [20, 50]  # sorted
    assert d["settings"]["packs"][1]["price"] == 25.0  # 50 x 0.50
    assert d["account"]["working"] is True and d["account"]["symbol"] == "KC"

    info = c.get(f"{STORE}/stores/{slug}").json()["tokens"]
    assert info["symbol"] == "KC" and info["value"] == 0.5 and info["pay"] is True
    assert info["custom"] == {"min": 10.0, "max": 400.0} and info["wallets"] is True
    plans = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]
    p = plans[0]
    # Price / value, rounded up.
    assert p["token_price"] is not None and p["token_price"] >= p["price"] / 0.5 - 1e-9
    q = c.post(f"{STORE}/stores/{slug}/quote", json={"plan_id": p["id"]}).json()
    assert q["final_tokens"] == p["token_price"]
    dests = c.get(f"{STORE}/stores/{slug}/destinations").json()
    assert all(x["from_tokens"] is not None for x in dests)

    # Whole tokens round up.
    _on(admin, pid, decimals=0, value="3")
    p0 = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    assert p0["token_price"] == float(int(-(-p0["price"] // 3)))

    # The catalogue editor gets the token too.
    cat_id = admin.get(CATS, params={"tenant_id": pid}).json()["catalogues"][0]["id"]
    assert admin.get(f"{CATS}/{cat_id}").json()["tokens"]["symbol"] == "KC"

    # The listing.
    rows = admin.get(f"{TOK}/accounts").json()
    assert any(r["id"] == pid and r["enabled"] for r in rows)

    # Switching the part off stops tokens in the shop.
    mods = {"catalogue": "full", "storefront": "full", "billing": "full", "support": "full"}
    r = admin.put(f"{PARTNERS}/{pid}/access",
                  json={"modules": mods, "parts": {"billing.tokens": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    assert c.get(f"{STORE}/stores/{slug}").json()["tokens"] is None
    assert admin.get(f"{TOK}/accounts/{pid}").json()["problems"]


def test_top_up_pay_with_tokens_refund_and_report(admin: Session, stripe: FakeStripe,  # noqa: F811
                                                  monkeypatch: Any) -> None:  # fmt: skip
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client
    _on(admin, pid, value="2")
    c.app.state.store_checkout_limiter = RateLimiter(1000)  # many checkouts in one test
    acc = f"{STORE}/stores/{slug}/account"
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {"plan_id": plan["id"], "email": "x@example.com", "pay_with": "tokens",
            "customer": {"first_name": "Asha", "last_name": "Verma"}}  # fmt: skip

    # Paying with tokens needs a signed-in customer.
    assert c.post(f"{STORE}/stores/{slug}/checkout", json=body).status_code == 401
    me = _sign_in(c, slug, "asha@example.com", monkeypatch)
    w = c.get(acc, headers=me).json()["wallet"]
    assert w["balance"] == 0 and w["token"]["symbol"] == "KC"

    # Not enough tokens: refused, nothing kept.
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 409 and "Not enough Coins" in r.text

    # Top up: a pack, then the payment page; tokens arrive when it is paid.
    bad = c.post(f"{acc}/wallet/top-ups", headers=me, json={"pack": 33})
    assert bad.status_code == 422
    bad = c.post(f"{acc}/wallet/top-ups", headers=me, json={"tokens": 5})
    assert bad.status_code == 422 and "between 10 and 400" in bad.text
    t = c.post(f"{acc}/wallet/top-ups", headers=me,
               json={"pack": 50, "return_url": "https://evil.example/x"}).json()  # fmt: skip
    assert t["status"] == "pending" and t["amount"] == 100.0 and t["bonus"] == 5.0
    form = stripe.last("/v1/checkout/sessions")
    assert form["metadata[top_up_id]"] == [t["id"]] and form[
        "line_items[0][price_data][unit_amount]"
    ] == ["10000"]
    assert (
        "evil.example" not in form["success_url"][0]
        and f"topup={t['id']}" in form["success_url"][0]
        and "resume=" in form["success_url"][0]
    )
    assert c.get(acc, headers=me).json()["wallet"]["balance"] == 0
    assert _paid(admin, shop, t["id"]) == "top-up paid"
    assert _paid(admin, shop, t["id"]) == "top-up paid"  # a repeated webhook adds nothing
    st = c.get(f"{acc}/wallet/top-ups/{t['id']}", headers=me).json()
    assert st["status"] == "paid" and st["balance"] == 55.0
    w = c.get(f"{acc}/wallet", headers=me).json()
    assert [e["kind"] for e in w["entries"]] == ["bonus", "top_up"] and w["balance"] == 55.0
    # A top-up isn't a plan sale.
    with c.app.state.database.session() as db:
        assert db.scalar(select(StoreOrder).where(StoreOrder.email == "asha@example.com")) is None

    # Pay for the plan with tokens: paid at once, no payment page.
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 200, r.text
    o = r.json()
    assert o["paid"] is True and o["checkout_url"] is None and o["tokens"] == plan["token_price"]
    got = c.get(f"{STORE}/stores/{slug}/orders/{o['order_id']}", params={"key": o["key"]}).json()
    assert (
        got["status"] == "paid"
        and got["paid_with"] == "tokens"
        and got["email"] == "asha@example.com"
    )
    left = 55.0 - plan["token_price"]
    assert c.get(acc, headers=me).json()["wallet"]["balance"] == round(left, 2)
    orders = c.get(acc, headers=me).json()["orders"]
    assert orders[0]["paid_with"] == "tokens"
    # The order went on to delivery like a card order (no stock yet: waits for an eSIM).
    services = admin.get(f"{CUST}/services", params={"tenant_id": pid}).json()
    assert services and services[0]["status"] == "awaiting_stock"

    # The shop's people: the customer's wallet, a correction, freezing, a refund to the wallet.
    cid = services[0]["customer_id"]
    cw = admin.get(f"{TOK}/customers/{cid}").json()
    assert cw["balance"] == round(left, 2) and cw["entries"][0]["kind"] == "purchase"
    r = admin.post(f"{TOK}/customers/{cid}/adjustments",
                   json={"tokens": "-1000", "reason": "too much"})  # fmt: skip
    assert r.status_code == 422
    cw = admin.post(f"{TOK}/customers/{cid}/adjustments",
                    json={"tokens": "10", "reason": "Sorry for the wait"}).json()  # fmt: skip
    assert cw["balance"] == round(left + 10, 2)
    assert admin.post(f"{TOK}/customers/{cid}/freeze", json={"frozen": True}).json()["frozen"]
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 409 and "on hold" in r.text
    assert c.post(f"{acc}/wallet/top-ups", headers=me, json={"pack": 20}).status_code == 422
    admin.post(f"{TOK}/customers/{cid}/freeze", json={"frozen": False})

    cw = admin.post(f"{TOK}/orders/{o['order_id']}/refund", json={"reason": "No coverage"}).json()
    assert cw["balance"] == round(left + 10 + plan["token_price"], 2)
    assert cw["entries"][0]["kind"] == "refund"
    assert admin.post(f"{TOK}/orders/{o['order_id']}/refund", json={}).status_code == 422
    services = admin.get(f"{CUST}/services", params={"tenant_id": pid}).json()
    assert services[0]["status"] == "cancelled"

    # Report: test-mode payments here, so look at all modes.
    rep = admin.get(f"{TOK}/accounts/{pid}/report", params={"mode": "all"}).json()
    p = rep["period"]
    assert p["topped_up_tokens"] == 50 and p["bonus_tokens"] == 5 and p["top_up_money"] == 100
    assert p["spent_tokens"] == plan["token_price"] and p["purchases"] == 1
    assert p["refunded_tokens"] == plan["token_price"] and p["adjusted_tokens"] == 10
    assert p["outstanding"] == 65.0 and p["outstanding_value"] == 130.0
    assert rep["months"] and rep["months"][0]["top_up_tokens"] == 50
    live = admin.get(f"{TOK}/accounts/{pid}/report").json()["period"]
    assert live["topped_up_tokens"] == 0  # test payments are left out of live figures
    csv_text = admin.get(f"{TOK}/accounts/{pid}/entries.csv").text
    assert "asha@example.com" in csv_text and "Sorry for the wait" in csv_text
    assert "Tokens bought" in admin.get(f"{TOK}/accounts/{pid}/report.csv").text
    ws = admin.get(f"{TOK}/accounts/{pid}/wallets", params={"search": "asha"}).json()
    assert ws["total"] == 1 and ws["rows"][0]["balance"] == 65.0

    # The top-up refunded at Stripe: its tokens are taken back.
    obj = {"id": "ch_1", "payment_intent": f"pi_{t['id'][:8]}", "refunded": True}
    r = c.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}",
               **_event(shop, "charge.refunded", obj))  # fmt: skip
    assert r.json()["result"] == "top-up refunded"
    assert c.get(acc, headers=me).json()["wallet"]["balance"] == 10.0
    with c.app.state.database.session() as db:
        kinds = [e.kind for e in db.scalars(select(CustomerWalletEntry)
                                            .order_by(CustomerWalletEntry.id))]  # fmt: skip
    assert kinds == ["top_up", "bonus", "purchase", "adjustment", "refund", "reversal"]

    # Paying with tokens switched off: the plan can't be bought with them.
    _on(admin, pid, value="1", pay_with_tokens=False)
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 409 and "isn't available" in r.text


def test_partner_admin_sees_only_own_branch(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop = _shop(admin)
    _on(admin, shop["pid"])
    # A random customer id or another account's id is not found.
    assert admin.get(f"{TOK}/customers/nope").status_code == 404
    assert admin.get(f"{TOK}/accounts/00000000-0000-0000-0000-000000000000").status_code == 404


def test_icon_and_name_case(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client

    # Name and symbol keep the case the partner typed.
    d = _on(admin, pid, name="miniCoins", symbol="mC", icon="gem")
    assert d["settings"]["name"] == "miniCoins" and d["settings"]["symbol"] == "mC"
    info = c.get(f"{STORE}/stores/{slug}").json()["tokens"]
    assert info["name"] == "miniCoins" and info["icon"] == "gem" and info["icon_url"] is None

    # An uploaded picture: picking "image" needs one first.
    bad = admin.put(f"{TOK}/accounts/{pid}/settings", json={**SETTINGS, "icon": "image"})
    assert bad.status_code == 422 and "picture" in bad.text
    png = b"\x89PNG\r\n\x1a\n" + b"\0" * 64
    r = admin.post(f"{TOK}/accounts/{pid}/icon", files={"file": ("t.png", png, "image/png")})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["settings"]["icon"] == "image" and d["settings"]["icon_url"]
    info = c.get(f"{STORE}/stores/{slug}").json()["tokens"]
    assert info["icon"] == "image"
    assert info["icon_url"].startswith(f"{STORE}/stores/{slug}/token-icon")
    assert c.get(info["icon_url"]).status_code == 200
    # Switching to a built-in icon keeps the picture for later; the shop stops serving it.
    d = _on(admin, pid, icon="star")
    assert d["settings"]["icon"] == "star" and d["settings"]["icon_url"]
    assert c.get(f"{STORE}/stores/{slug}/token-icon").status_code == 404
    # Removing it: back to the coin.
    _on(admin, pid, icon="image")
    d = admin.delete(f"{TOK}/accounts/{pid}/icon").json()
    assert d["settings"]["icon"] == "coin" and d["settings"]["icon_url"] is None
    assert admin.get(f"{TOK}/accounts").json()[0]["icon"] is not None
