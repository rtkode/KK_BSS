"""Payment gateways: the master set-up, assigning one to an account, its keys (verify with Stripe,
webhook, activate), and paying for a shop order through Stripe Checkout.

Stripe is played by a small local HTTP server (FakeStripe) that answers the same few calls.
"""

from __future__ import annotations

import json
import threading
import urllib.parse
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from app.core.config import Settings
from app.services import stripe_api
from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import PARTNERS, STORE, _shop_partner, make_zip, upload

PAY = "/api/v1/payments"
GOOD = "sk_test_51Good000000000000000000"
LIVE = "sk_live_51Live000000000000000000"


class FakeStripe:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, list[str]]]] = []
        self.session_state: dict[str, Any] = {"status": "open", "payment_status": "unpaid"}
        self.charges_enabled = True
        fake = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_: Any) -> None:
                pass

            def _send(self, code: int, body: dict[str, Any]) -> None:
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def _handle(self, method: str) -> None:
                n = int(self.headers.get("Content-Length") or 0)
                form = urllib.parse.parse_qs(self.rfile.read(n).decode()) if n else {}
                path = self.path.split("?")[0]
                fake.calls.append((method, path, form))
                key = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
                if key not in (GOOD, LIVE):
                    return self._send(401, {"error": {"message": "Invalid API Key provided"}})
                if path == "/v1/account":
                    return self._send(200, {
                        "id": "acct_1Wander", "country": "NL", "default_currency": "usd",
                        "charges_enabled": fake.charges_enabled, "details_submitted": True,
                        "business_profile": {"name": "Wanderly Travel BV"},
                    })  # fmt: skip
                if path == "/v1/webhook_endpoints" and method == "POST":
                    return self._send(200, {"id": "we_123", "secret": "whsec_fake_signing_0001"})
                if path.startswith("/v1/webhook_endpoints/") and method == "DELETE":
                    return self._send(200, {"deleted": True})
                if path == "/v1/checkout/sessions" and method == "POST":
                    return self._send(200, {
                        "id": "cs_test_1", "url": "https://checkout.stripe.test/c/pay/cs_test_1",
                        "status": "open", "payment_status": "unpaid",
                    })  # fmt: skip
                if path.startswith("/v1/checkout/sessions/"):
                    return self._send(200, {"id": path.rsplit("/", 1)[1], **fake.session_state})
                return self._send(404, {"error": {"message": "Unrecognized request URL"}})

            def do_GET(self) -> None:
                self._handle("GET")

            def do_POST(self) -> None:
                self._handle("POST")

            def do_DELETE(self) -> None:
                self._handle("DELETE")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def last(self, path: str) -> dict[str, list[str]]:
        return next(form for _, p, form in reversed(self.calls) if p == path)


@pytest.fixture
def stripe(settings: Settings) -> Iterator[FakeStripe]:
    fake = FakeStripe()
    settings.stripe_api_base = fake.url
    settings.public_base_url = "https://admin.example.com"
    yield fake
    fake.server.shutdown()


def _gateway(admin: Session) -> dict[str, Any]:
    """Stripe set up in Master data, step by step, and activated."""
    r = admin.post(f"{PAY}/gateways", json={"provider": "stripe", "name": "Stripe",
                                            "code": "stripe", "description": "Cards"})  # fmt: skip
    assert r.status_code == 201, r.text
    g = r.json()
    assert g["status"] == "draft" and g["code"] == "STRIPE" and g["setup_step"] == 2
    # Can't be activated half-way.
    r = admin.post(f"{PAY}/gateways/{g['id']}/status", json={"status": "active"})
    assert r.status_code == 422 and "set-up steps" in r.text
    r = admin.put(f"{PAY}/gateways/{g['id']}", json={"step": 2, "allow_test": True,
                                                     "allow_live": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["setup_step"] == 3
    bad = admin.put(f"{PAY}/gateways/{g['id']}", json={"step": 3, "currencies": ["dollars"]})
    assert bad.status_code == 422
    bad = admin.put(f"{PAY}/gateways/{g['id']}", json={"step": 3, "payment_methods": ["upi"]})
    assert bad.status_code == 422 and "upi" in bad.text
    r = admin.put(f"{PAY}/gateways/{g['id']}", json={"step": 3, "currencies": ["usd", "EUR"],
                                                     "payment_methods": ["card"]})  # fmt: skip
    assert r.json()["currencies"] == ["USD", "EUR"] and r.json()["setup_step"] == 4
    r = admin.post(f"{PAY}/gateways/{g['id']}/status", json={"status": "active"})
    assert r.status_code == 200 and r.json()["status"] == "active", r.text
    return dict(r.json())


def test_providers_and_gateway_master(admin: Session, stripe: FakeStripe) -> None:
    provs = {p["key"]: p for p in admin.get(f"{PAY}/providers").json()}
    assert provs["stripe"]["available"] and not provs["razorpay"]["available"]
    keys = [f["key"] for f in provs["stripe"]["credentials"]]
    assert keys == ["secret_key", "publishable_key", "webhook_secret"]
    assert provs["paypal"]["credentials"][2]["key"] == "webhook_id"

    g = _gateway(admin)
    r = admin.post(f"{PAY}/gateways", json={"provider": "stripe", "name": "Again",
                                            "code": "STRIPE"})  # fmt: skip
    assert r.status_code == 422 and "code" in r.text
    # A provider without an integration can be drafted, not activated.
    rz = admin.post(f"{PAY}/gateways", json={"provider": "razorpay", "name": "Razorpay",
                                             "code": "RZP"}).json()  # fmt: skip
    for step in (2, 3):
        admin.put(f"{PAY}/gateways/{rz['id']}", json={"step": step})
    r = admin.put(f"{PAY}/gateways/{rz['id']}", json={"step": 3, "currencies": ["EUR"]})
    assert r.status_code == 422 and "INR" not in r.text and "EUR" in r.text
    r = admin.post(f"{PAY}/gateways/{rz['id']}/status", json={"status": "active"})
    assert r.status_code == 422 and "coming later" in r.text
    assert admin.delete(f"{PAY}/gateways/{rz['id']}").status_code == 204
    assert [x["code"] for x in admin.get(f"{PAY}/gateways").json()] == [g["code"]]

    # Partners can't see or change the master list.
    _, acme = partner_with_admin(admin, "Acme", modules=["billing"])
    assert acme.get(f"{PAY}/gateways").status_code == 403
    assert acme.post(f"{PAY}/gateways", json={"provider": "stripe", "name": "Mine",
                                              "code": "MINE"}).status_code == 403  # fmt: skip


def _open_shop(admin: Session) -> tuple[str, str]:
    pid, _ = _shop_partner(admin)
    t = upload(admin, make_zip()).json()
    assert admin.put(f"{SHOPS}/{pid}", json={"template_id": t["id"]}).status_code == 200
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    r = admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True})
    assert r.status_code == 200, r.text
    return pid, admin.get(f"/api/v1/tenants/{pid}").json()["slug"]


def test_account_keys_verify_webhook_and_activate(admin: Session, stripe: FakeStripe) -> None:
    g = _gateway(admin)
    pid, slug = _open_shop(admin)
    acc = admin.get(f"{PAY}/accounts/{pid}").json()
    assert acc["gateways"] == [] and [x["id"] for x in acc["can_assign"]] == [g["id"]]
    assert admin.get(f"{STORE}/stores/{slug}").json()["checkout"] is False

    r = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]})
    assert r.status_code == 201, r.text
    tg = r.json()["gateways"][0]
    assert tg["status"] == "setup" and tg["mode"] == "test" and r.json()["can_assign"] == []
    base = f"{PAY}/accounts/{pid}/gateways/{tg['id']}"
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 422

    # Keys are checked against the mode before anything is sent to Stripe.
    r = admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": LIVE}})
    assert r.status_code == 422 and "live mode" in r.text
    r = admin.put(
        f"{base}/credentials",
        json={"mode": "test", "values": {"secret_key": "sk_test_wrong00000000000"}},
    )
    assert r.status_code == 200
    v = admin.post(f"{base}/verify").json()
    assert not v["ok"] and "did not accept" in v["message"]

    r = admin.put(f"{base}/credentials", json={"mode": "test", "values": {
        "secret_key": GOOD, "publishable_key": "pk_test_51Good"}})  # fmt: skip
    out = r.json()
    fields = {f["key"]: f for f in out["fields"]}
    assert fields["secret_key"]["is_set"] and fields["secret_key"]["hint"] == GOOD[-4:]
    assert GOOD not in r.text  # never sent back
    assert fields["publishable_key"]["value"] == "pk_test_51Good"
    v = admin.post(f"{base}/verify").json()
    assert v["ok"] and "Wanderly Travel BV" in v["message"], v
    assert v["gateway"]["status"] == "verified" and v["gateway"]["account_id"] == "acct_1Wander"

    w = admin.post(f"{base}/webhook").json()
    assert w["ok"] and w["gateway"]["webhook_connected"], w
    hook = stripe.last("/v1/webhook_endpoints")
    assert hook["url"] == [f"https://admin.example.com/store-api/v1/payments/webhooks/stripe/"
                           f"{tg['id']}"]  # fmt: skip
    assert "checkout.session.completed" in hook["enabled_events[0]"] + hook["enabled_events[1]"]

    r = admin.post(f"{base}/status", json={"active": True})
    assert r.status_code == 200 and r.json()["account"]["active_gateway"] == "Stripe", r.text
    info = admin.get(f"{STORE}/stores/{slug}").json()
    assert info["checkout"] is True and info["payment"] == {"provider": "stripe", "mode": "test"}

    # New keys must be verified again: the shop stops taking payments until then.
    r = admin.put(f"{base}/credentials", json={"mode": "live", "values": {"secret_key": LIVE}})
    assert r.status_code == 200 and r.json()["status"] == "setup"
    assert admin.get(f"{STORE}/stores/{slug}").json()["checkout"] is False
    stripe.charges_enabled = False
    v = admin.post(f"{base}/verify").json()
    assert not v["ok"] and "live payments" in v["message"]

    # The audit log never holds a key.
    r = admin.get("/api/v1/audit-logs", params={"limit": 200})
    assert r.status_code == 200 and "payment.credentials_changed" in r.text
    logs = r.text
    assert GOOD not in logs and LIVE not in logs and "whsec_fake" not in logs

    # A partner admin manages its own payments but can't assign gateways.
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["billing"])
    assert acme.get(f"{PAY}/accounts/{acme_id}").json()["can_set_up_gateways"] is False
    assert acme.get(f"{PAY}/accounts/{pid}").status_code == 404
    r = acme.post(f"{PAY}/accounts/{acme_id}/gateways", json={"gateway_id": g["id"]})
    assert r.status_code == 403


def test_shop_checkout_with_stripe(admin: Session, stripe: FakeStripe,
                                   settings: Settings) -> None:  # fmt: skip
    g = _gateway(admin)
    pid, slug = _open_shop(admin)
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    base = f"{PAY}/accounts/{pid}/gateways/{tg['gateways'][0]['id']}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200

    c = admin.client
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {"plan_id": plan["id"], "email": "Ana@Example.com", "country": "IN",
            "return_url": "https://evil.example/?x=1"}  # fmt: skip
    assert c.post(f"{STORE}/stores/{slug}/checkout", json={**body, "email": "nope"}
                  ).status_code == 422  # fmt: skip
    r = c.post(f"{STORE}/stores/{slug}/checkout", json={**body, "code": "NOSUCH"})
    assert r.status_code == 422 and "no such code" in r.text
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["checkout_url"].startswith("https://checkout.stripe.test/")
    sent = stripe.last("/v1/checkout/sessions")
    assert sent["line_items[0][price_data][unit_amount]"] == [str(round(plan["price"] * 100))]
    assert sent["line_items[0][price_data][currency]"] == ["usd"]
    assert sent["customer_email"] == ["ana@example.com"]
    assert sent["payment_method_types[0]"] == ["card"]
    # A return address outside the shop is replaced by the shop's own.
    assert sent["success_url"][0].startswith(f"https://admin.example.com/s/{slug}/?order=")

    order_url = f"{STORE}/stores/{slug}/orders/{out['order_id']}"
    assert c.get(order_url, params={"key": "wrong"}).status_code == 404
    o = c.get(order_url, params={"key": out["key"]}).json()
    assert o["status"] == "pending" and o["total"] == plan["price"] and o["mode"] == "test"

    # The webhook: a forged one is refused, Stripe's is applied once.
    hook = f"/store-api/v1/payments/webhooks/stripe/{tg['gateways'][0]['id']}"
    event = {"id": "evt_1", "type": "checkout.session.completed", "livemode": False,
             "data": {"object": {"id": "cs_test_1", "payment_status": "paid", "status": "complete",
                                 "payment_intent": "pi_123",
                                 "metadata": {"order_id": out["order_id"]}}}}  # fmt: skip
    payload = json.dumps(event).encode()
    r = c.post(hook, content=payload, headers={"stripe-signature": stripe_api.sign(payload, "x")})
    assert r.status_code == 400
    live = json.dumps({**event, "livemode": True}).encode()
    sig = stripe_api.sign(live, "whsec_fake_signing_0001")
    assert "other mode" in c.post(hook, content=live, headers={"stripe-signature": sig}).text
    sig = stripe_api.sign(payload, "whsec_fake_signing_0001")
    r = c.post(hook, content=payload, headers={"stripe-signature": sig})
    assert r.status_code == 200 and r.json()["result"] == "paid", r.text
    assert c.post(hook, content=payload, headers={"stripe-signature": sig}).status_code == 200
    o = c.get(order_url, params={"key": out["key"]}).json()
    assert o["status"] == "paid" and o["checkout_url"] is None
    # No eSIM in stock for the plan: the order waits for stock (see test_customers.py).
    assert o["fulfilment"] == "awaiting_stock"

    orders = admin.get(f"{PAY}/accounts/{pid}/orders").json()
    assert [(x["number"], x["status"]) for x in orders] == [(o["number"], "paid")]
    assert admin.get(f"{PAY}/accounts").json()[0]["paid_orders"] == 1

    # Without the webhook, coming back asks Stripe.
    out2 = c.post(f"{STORE}/stores/{slug}/checkout", json=body).json()
    stripe.session_state = {"status": "complete", "payment_status": "paid",
                            "payment_intent": "pi_456"}  # fmt: skip
    o2 = c.get(f"{STORE}/stores/{slug}/orders/{out2['order_id']}",
               params={"key": out2["key"]}).json()  # fmt: skip
    assert o2["status"] == "paid"
    # A refund in Stripe shows on the order.
    refund = json.dumps({"type": "charge.refunded", "livemode": False, "data": {"object": {
        "payment_intent": "pi_456", "refunded": True}}}).encode()  # fmt: skip
    sig = stripe_api.sign(refund, "whsec_fake_signing_0001")
    assert c.post(hook, content=refund, headers={"stripe-signature": sig}).json()["result"] \
        == "refunded"  # fmt: skip

    # A closed shop seen through a preview link pays only in test mode.
    assert admin.post(f"{SHOPS}/{pid}/status", json={"enabled": False}).status_code == 200
    assert c.post(f"{STORE}/stores/{slug}/checkout", json=body).status_code == 404
    link = admin.post(f"{SHOPS}/{pid}/preview").json()["url"]
    token = link.split("preview=")[1].split("#")[0]
    r = c.post(f"{STORE}/stores/{slug}/checkout", params={"preview": token}, json=body)
    assert r.status_code == 200, r.text
