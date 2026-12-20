"""Wallet + card: a plan paid partly from the customer's token wallet, the rest by card, and
token purchases in the reports."""

from __future__ import annotations

import json
import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from app.core.ratelimit import RateLimiter
from app.models import CustomerWalletEntry, StoreOrder, Tenant
from app.services import current_revenue as cr
from app.services import stripe_api
from tests.conftest import Session
from tests.test_customers import SECRET, _shop
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import STORE
from tests.test_tokens import _event, _on, _paid, _sign_in

PAY = "/api/v1/payments"


def _order_event(shop: dict[str, Any], kind: str, order_id: str, **obj: Any) -> str:
    o = {"id": f"cs_{order_id[:8]}", "payment_intent": f"pi_{order_id[:8]}",
         "metadata": {"order_id": order_id}, **obj}  # fmt: skip
    event = {"id": f"evt_{kind}_{order_id}", "type": kind, "livemode": False,
             "data": {"object": o}}  # fmt: skip
    payload = json.dumps(event).encode()
    sig = {"stripe-signature": stripe_api.sign(payload, SECRET)}
    r = shop["client"].post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}",
                            content=payload, headers=sig)  # fmt: skip
    assert r.status_code == 200, r.text
    return str(r.json()["result"])


def _top_up(c: Any, admin: Session, shop: dict[str, Any], acc: str, me: dict[str, str],
            tokens: int) -> None:  # fmt: skip
    t = c.post(f"{acc}/wallet/top-ups", headers=me, json={"tokens": tokens}).json()
    assert _paid(admin, shop, t["id"]) == "top-up paid"


def test_wallet_and_card(admin: Session, stripe: FakeStripe, monkeypatch: Any) -> None:  # noqa: F811
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client
    shop["client"] = c
    _on(admin, pid, value="0.5", decimals=0)  # 1 token = 0.50, whole tokens
    c.app.state.store_checkout_limiter = RateLimiter(1000)
    acc = f"{STORE}/stores/{slug}/account"
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    price = Decimal(str(plan["price"]))
    needed = int(plan["token_price"])
    assert needed >= 24, plan  # the test needs a plan worth more than 12.00
    body = {"plan_id": plan["id"], "email": "x@example.com", "pay_with": "split",
            "customer": {"first_name": "Asha", "last_name": "Verma"}}  # fmt: skip

    # Wallet + card needs a signed-in customer with tokens to use.
    assert c.post(f"{STORE}/stores/{slug}/checkout", json=body).status_code == 401
    me = _sign_in(c, slug, "asha@example.com", monkeypatch)
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 409 and "no Coins to use" in r.text

    # 20 tokens (10.00) in the wallet: they pay 10.00, the card the rest.
    _top_up(c, admin, shop, acc, me, 20)
    # Each paid top-up has a receipt to print (opened by its link, no sign-in).
    top = c.get(f"{acc}/wallet", headers=me).json()["entries"][0]
    assert top["kind"] == "top_up" and top["receipt_url"]
    page = c.get(top["receipt_url"])
    assert page.status_code == 200 and "Receipt" in page.text and "Total paid" in page.text
    assert top["reference"] in page.text and "asha@example.com" in page.text
    assert c.get(top["receipt_url"][:-4] + "0000").status_code == 404
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 200, r.text
    o = r.json()
    card = price - Decimal("10.00")
    assert o["tokens"] == 20 and Decimal(str(o["card"])) == card and o["checkout_url"]
    form = stripe.last("/v1/checkout/sessions")
    assert form["line_items[0][price_data][unit_amount]"] == [str(int(card * 100))]
    assert (
        "20 KC from your wallet" in form["line_items[0][price_data][product_data][description]"][0]
    )
    # The way back carries a one-time key that signs the customer in again.
    back = form["success_url"][0]
    key = back.split("resume=", 1)[1].split("&", 1)[0]
    assert c.post(f"{acc}/resume", json={"key": "x" * 20}).status_code == 401
    r = c.post(f"{acc}/resume", json={"key": key})
    assert r.status_code == 200 and r.json()["customer"]["email"] == "asha@example.com"
    assert c.get(acc, headers={"authorization": f"Bearer {r.json()['token']}"}).status_code == 200
    assert c.post(f"{acc}/resume", json={"key": key}).status_code == 401  # once only
    assert c.get(acc, headers={"authorization": f"Bearer {key}"}).status_code == 401

    # While the card is paid, the tokens are held: still in the wallet, not free to spend.
    w = c.get(f"{acc}/wallet", headers=me).json()
    assert w["balance"] == 20 and w["held"] == 20 and w["available"] == 0
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me)
    assert r.status_code == 409 and "no Coins to use" in r.text
    got = c.get(f"{STORE}/stores/{slug}/orders/{o['order_id']}", params={"key": o["key"]}).json()
    assert got["paid_with"] == "split" and got["status"] == "pending"

    # The card payment goes through: the tokens leave the wallet.
    assert _order_event(shop, "checkout.session.completed", o["order_id"],
                        payment_status="paid", status="complete") == "paid"  # fmt: skip
    w = c.get(f"{acc}/wallet", headers=me).json()
    assert w["balance"] == 0 and w["held"] == 0 and w["spent"] == 20
    assert w["entries"][0]["kind"] == "purchase" and w["entries"][0]["tokens"] == -20
    assert w["entries"][0]["amount"] == 10.0
    mine = c.get(acc, headers=me).json()["orders"][0]
    assert mine["paid_with"] == "split" and Decimal(str(mine["card_amount"])) == card
    pays = admin.get(f"{PAY}/accounts/{pid}").json()["orders"]
    row = next(x for x in pays if x["id"] == o["order_id"])
    assert row["paid_with"] == "split" and float(row["wallet_amount"]) == 10.0

    # A second one whose card payment page expires: the held tokens are free again.
    _top_up(c, admin, shop, acc, me, 30)
    o2 = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=me).json()
    assert o2["tokens"] == 30
    assert c.get(f"{acc}/wallet", headers=me).json()["available"] == 0
    assert _order_event(shop, "checkout.session.expired", o2["order_id"],
                        status="expired", payment_status="unpaid") == "expired"  # fmt: skip
    w = c.get(f"{acc}/wallet", headers=me).json()
    assert w["balance"] == 30 and w["held"] == 0 and w["available"] == 30

    # The first order's card payment refunded at Stripe: the wallet's part comes back too.
    obj = {"id": "ch_1", "payment_intent": f"pi_{o['order_id'][:8]}", "refunded": True}
    r = c.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}",
               **_event(shop, "charge.refunded", obj))  # fmt: skip
    assert r.json()["result"] == "refunded"
    assert c.get(f"{acc}/wallet", headers=me).json()["balance"] == 50
    with c.app.state.database.session() as db:
        kinds = [e.kind for e in db.scalars(select(CustomerWalletEntry)
                                            .order_by(CustomerWalletEntry.id))]  # fmt: skip
        assert kinds == ["top_up", "purchase", "top_up", "refund"]
        first = db.get(StoreOrder, o["order_id"])
        assert first is not None and first.token_hold == "captured"
        assert db.get(StoreOrder, o2["order_id"]).token_hold == "released"  # type: ignore[union-attr]

    # Reports: token purchases (test payments here) in Reports > Financial reports.
    rep = admin.get("/api/v1/reports/wallet", params={"mode": "test", "account": pid}).json()
    assert rep["wallet"]["top_ups"] == 2 and rep["wallet"]["top_up_money"] == 25.0
    assert rep["wallet"]["purchases"] == 1 and rep["wallet"]["spent_money"] == 10.0
    assert rep["wallet"]["outstanding_tokens"] == 50 and rep["wallet"]["outstanding_money"] == 25.0
    assert [r["tokens"] for r in rep["rows"]] == [30, 20] and rep["rows"][0][
        "email"
    ] == "asha@example.com"
    assert sum(p["top_up_money"] for p in rep["series"]) == 25.0
    assert sum(p["spent_money"] for p in rep["series"]) == 10.0
    csv_text = admin.get("/api/v1/reports/wallet",
                         params={"mode": "test", "account": pid, "format": "csv"}).text  # fmt: skip
    assert "asha@example.com" in csv_text and "Bonus tokens" in csv_text
    live = admin.get("/api/v1/reports/wallet", params={"account": pid}).json()
    assert live["wallet"]["top_ups"] == 0 and live["rows"] == []
    ov = admin.get("/api/v1/reports/overview", params={"mode": "test", "account": pid}).json()
    assert ov["wallet"]["top_ups"] == 2
    assert admin.get("/api/v1/reports/overview").json()["wallet"] is None  # platform: no tokens

    # Current revenue: the card part only, and the wallet figures beside it.
    with c.app.state.database.session() as db:
        t = db.get(Tenant, uuid.UUID(pid))
        assert t is not None
        out = cr.summary(db, t, cr.this_month(), mode="test")
    assert out["wallet"]["top_ups"] == 2 and out["wallet"]["spent_money"] == 10.0
    assert out["own"]["orders"] == 0  # the paid order was refunded since (not paid any more)
