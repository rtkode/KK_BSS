"""Customers: the data a shop asks for, checkout, issuing an eSIM from stock after payment, the
identity check, the customer's emails, and watching services."""

from __future__ import annotations

import json
from typing import Any

from app.core.config import Settings
from app.services import stripe_api
from tests.conftest import Session
from tests.test_catalogues import _body as cat_body
from tests.test_catalogues import _live_partner
from tests.test_inventory import iccid
from tests.test_network import partner_with_admin
from tests.test_payments import GOOD, PAY, FakeStripe, _gateway, stripe  # noqa: F401
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import PARTNERS, STORE, make_zip, upload

CUST = "/api/v1/customers"
CATS = "/api/v1/catalogues"
INV = "/api/v1/inventory"
SECRET = "whsec_fake_signing_0001"


def _shop(admin: Session) -> dict[str, Any]:
    """A partner with an open shop taking test payments through Stripe, and its catalogue."""
    pid, sid = _live_partner(admin)
    mods = {"catalogue": "full", "storefront": "full", "billing": "full", "support": "full"}
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": mods})
    assert r.status_code == 200, r.text
    c = admin.post(CATS, params={"tenant_id": pid}, json=cat_body(sid)).json()
    r = admin.post(f"{CATS}/{c['id']}/status", json={"status": "active",
                                                     "confirm_below_cost": True,
                                                     "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    t = upload(admin, make_zip()).json()
    assert admin.put(f"{SHOPS}/{pid}", json={"template_id": t["id"]}).status_code == 200
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    assert admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True}).status_code == 200
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    g = _gateway(admin)
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    tg_id = tg["gateways"][0]["id"]
    base = f"{PAY}/accounts/{pid}/gateways/{tg_id}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    return {"pid": pid, "sid": sid, "slug": slug, "tg": tg_id}


def _sim(admin: Session, sid: str, n: int, kind: str = "D") -> str:
    code = f"LPA:1$smdp.example.com$MATCH-{n:04d}"
    r = admin.post(f"{INV}/sims", json={
        "iccid": iccid(n), "supplier_id": sid, "form_factor": "esim", "service_type": kind,
        "secrets": {"activation_code": code},
    })  # fmt: skip
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _pay(admin: Session, shop: dict[str, Any], order_id: str) -> None:
    event = {"id": f"evt_{order_id}", "type": "checkout.session.completed", "livemode": False,
             "data": {"object": {"id": "cs_test_1", "payment_status": "paid",
                                 "status": "complete", "payment_intent": f"pi_{order_id[:8]}",
                                 "metadata": {"order_id": order_id}}}}  # fmt: skip
    payload = json.dumps(event).encode()
    sig = {"stripe-signature": stripe_api.sign(payload, SECRET)}
    r = admin.client.post(f"/store-api/v1/payments/webhooks/stripe/{shop['tg']}",
                          content=payload, headers=sig)  # fmt: skip
    assert r.status_code == 200 and r.json()["result"] == "paid", r.text


SETTINGS = {
    "fields": {
        "title": {"data": "optional", "full": "required"},
        "first_name": {"data": "required", "full": "required"},
        "last_name": {"data": "required", "full": "required"},
        "country": {"data": "required", "full": "required"},
        "postcode": {"data": "hidden", "full": "required"},
    },
    "allowed_countries": ["IN", "GB"],
    "check_address": True,
    "kyc_data": True,
    "kyc_documents": ["passport"],
    "kyc_hold": True,
    "require_terms": True,
    "terms_url": "https://shop.example.com/terms",
    "send_how_to": True,
}
GOOD_CUSTOMER = {"first_name": "Asha", "last_name": "Verma", "country": "in", "title": "Ms"}
GOOD_KYC = {"document_type": "passport", "document_number": "z 1234567", "document_country": "IN"}


def test_capture_settings_checkout_kyc_and_esim(admin: Session, stripe: FakeStripe,  # noqa: F811
                                                settings: Settings) -> None:  # fmt: skip
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client

    # Defaults: names asked but optional, no checks; inherited by nobody yet.
    s = admin.get(f"{CUST}/settings", params={"tenant_id": pid}).json()
    assert s["source"] == "default" and s["fields"]["first_name"]["data"] == "optional"
    # Settings are checked.
    bad = admin.put(f"{CUST}/settings", params={"tenant_id": pid},
                    json={**SETTINGS, "allowed_countries": ["QQ"]})  # fmt: skip
    assert bad.status_code == 422 and "QQ" in bad.text
    bad = admin.put(f"{CUST}/settings", params={"tenant_id": pid},
                    json={**SETTINGS, "terms_url": None})  # fmt: skip
    assert bad.status_code == 422 and "terms" in bad.text
    r = admin.put(f"{CUST}/settings", params={"tenant_id": pid}, json=SETTINGS)
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "own" and r.json()["fields"]["postcode"]["full"] == "required"

    # The shop tells the template what to ask, per kind of plan.
    form = c.get(f"{STORE}/stores/{slug}").json()["customer_form"]
    assert [f["key"] for f in form["fields"]["data"]] == ["title", "first_name", "last_name",
                                                          "country"]  # fmt: skip
    assert form["fields"]["data"][0]["required"] is False
    assert "postcode" in [f["key"] for f in form["fields"]["full"]]
    assert form["kyc"]["data"] is True and form["kyc"]["documents"][0]["key"] == "passport"
    assert form["allowed_countries"] == ["GB", "IN"] and form["terms"]["required"] is True

    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body: dict[str, Any] = {"plan_id": plan["id"], "email": "asha@example.com", "country": "IN"}
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code == 422
    msg = r.json()["detail"][0]
    assert "First name is needed" in msg and "Identity check" in msg and "terms" in msg
    r = c.post(f"{STORE}/stores/{slug}/checkout", json={
        **body, "customer": {**GOOD_CUSTOMER, "country": "US"}, "kyc": GOOD_KYC,
        "accept_terms": True})  # fmt: skip
    assert r.status_code == 422 and "doesn't sell to your location" in r.text
    r = c.post(f"{STORE}/stores/{slug}/checkout", json={
        **body, "customer": GOOD_CUSTOMER, "kyc": GOOD_KYC, "accept_terms": True})  # fmt: skip
    assert r.status_code == 200, r.text
    first = r.json()

    # Paid: the customer and the service exist; the eSIM waits for the identity check.
    sim1 = _sim(admin, shop["sid"], 1)
    _pay(admin, shop, first["order_id"])
    o = c.get(f"{STORE}/stores/{slug}/orders/{first['order_id']}",
              params={"key": first["key"]}).json()  # fmt: skip
    assert o["fulfilment"] == "kyc_pending"
    accounts = admin.get(f"{CUST}/accounts").json()
    acc = next(a for a in accounts if a["id"] == pid)
    assert acc["customers"] == 1 and acc["kyc_waiting"] == 1
    rows = admin.get(CUST, params={"tenant_id": pid}).json()
    assert rows["total"] == 1 and rows["items"][0]["name"] == "Asha Verma"
    cid = rows["items"][0]["id"]
    d = admin.get(f"{CUST}/{cid}").json()
    assert d["country"] == "IN" and d["kyc_status"] == "submitted"
    assert d["kyc_document_hint"] == "4567" and d["terms_accepted_at"]
    assert "1234567" not in json.dumps(d)  # the document number is never sent back in clear
    assert d["services"][0]["status"] == "pending_kyc" and d["services"][0]["iccid"] is None
    assert [m["template_key"] for m in d["emails"]] == ["customer_order"]
    doc = admin.post(f"{CUST}/{cid}/kyc/document").json()
    assert doc["document_number"] == "Z1234567"

    # Rejecting needs a reason; approving issues the eSIM and emails it.
    r = admin.post(f"{CUST}/{cid}/kyc", json={"decision": "reject"})
    assert r.status_code == 422
    d = admin.post(f"{CUST}/{cid}/kyc", json={"decision": "approve"}).json()
    svc = d["services"][0]
    assert d["kyc_status"] == "approved" and svc["status"] == "ready"
    assert svc["iccid"] == iccid(1) and svc["sim_id"] == sim1 and svc["esim_sent_at"]
    assert svc["data_mb"] == 500.0 and svc["billing_type"] == "one_time"
    d = admin.get(f"{CUST}/{cid}").json()  # emails are logged once sent, after the response
    assert {m["template_key"] for m in d["emails"]} == {"customer_order", "customer_esim",
                                                        "customer_how_to"}  # fmt: skip
    sim = admin.get(f"{INV}/sims/{sim1}").json()
    assert sim["status"] == "assigned" and sim["subscriber_id"] == cid
    assert sim["order_ref"] == o["number"] and sim["tenant_id"] == pid
    o = c.get(f"{STORE}/stores/{slug}/orders/{first['order_id']}",
              params={"key": first["key"]}).json()  # fmt: skip
    assert o["fulfilment"] == "delivered"

    # A second order: the check is already approved; no stock left, so it waits.
    r = c.post(f"{STORE}/stores/{slug}/checkout", json={
        **body, "customer": GOOD_CUSTOMER, "kyc": GOOD_KYC, "accept_terms": True})  # fmt: skip
    second = r.json()
    _pay(admin, shop, second["order_id"])
    waiting = admin.get(f"{CUST}/services", params={"status": "awaiting_stock"}).json()
    assert len(waiting) == 1 and waiting[0]["order_number"] == second["number"]
    r = admin.post(f"{CUST}/services/{waiting[0]['id']}/issue").json()
    assert r["ok"] is False and "no matching eSIM" in r["message"]
    # A full-service SIM can carry a data plan.
    _sim(admin, shop["sid"], 2, kind="F")
    r = admin.post(f"{CUST}/services/{waiting[0]['id']}/issue").json()
    assert r["ok"] and r["service"]["status"] == "ready" and r["service"]["iccid"] == iccid(2)

    # Switching a service on starts its validity; its SIM follows.
    s = r["service"]
    r = admin.post(f"{CUST}/services/{s['id']}/status", json={"status": "active"}).json()
    assert r["service"]["status"] == "active" and r["service"]["expires_at"]
    assert r["service"]["days_left"] in (2, 3)
    assert admin.get(f"{INV}/sims/{s['sim_id']}").json()["status"] == "active"
    bad = admin.post(f"{CUST}/services/{s['id']}/status", json={"status": "active"})
    assert bad.status_code == 422
    assert admin.post(f"{CUST}/services/{s['id']}/resend").json()["service"]["esim_sent_at"]

    # Monitoring: services by status, expiring soon.
    soon = admin.get(f"{CUST}/services", params={"expiring_days": 30}).json()
    assert [x["id"] for x in soon] == [s["id"]]

    # Blocking a customer stops them buying again.
    admin.put(f"{CUST}/{cid}", json={"status": "blocked", "phone": "+91 98100 00000"})
    r = c.post(f"{STORE}/stores/{slug}/checkout", json={
        **body, "customer": GOOD_CUSTOMER, "kyc": GOOD_KYC, "accept_terms": True})  # fmt: skip
    assert r.status_code == 409

    # The audit log has the review and the document view, never the number.
    logs = admin.get("/api/v1/audit-logs", params={"limit": 200}).text
    assert "customers.kyc_approved" in logs and "customers.kyc_document_viewed" in logs
    assert "Z1234567" not in logs


def test_location_check_and_inheritance(admin: Session, stripe: FakeStripe,  # noqa: F811
                                        settings: Settings) -> None:  # fmt: skip
    shop = _shop(admin)
    pid, slug, c = shop["pid"], shop["slug"], admin.client
    # The platform's settings are the default for every account below.
    r = admin.put(f"{CUST}/settings", json={
        "fields": {}, "allowed_countries": ["IN"], "check_location": True,
        "unknown_location": "allow", "blocked_message": "Only for India."})  # fmt: skip
    assert r.status_code == 200, r.text
    s = admin.get(f"{CUST}/settings", params={"tenant_id": pid}).json()
    assert s["source"] == "inherited" and s["check_location"] is True

    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {"plan_id": plan["id"], "email": "lee@example.com"}
    us = {"cf-ipcountry": "US"}
    v = c.get(f"{STORE}/stores/{slug}/visitor", headers=us).json()
    assert v == {"country": "US", "allowed": False, "message": "Only for India."}
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers=us)
    assert r.status_code == 422 and "Only for India." in r.text
    assert c.get(f"{STORE}/stores/{slug}/visitor").json()["allowed"] is True  # unknown: allow
    # What the admin sees about their own location (no header here: unknown).
    loc = admin.get(f"{CUST}/settings/location").json()
    assert loc["country"] is None and "cf-ipcountry" in loc["headers"] and loc["mode"] == "auto"
    assert loc["can_edit"] is True and loc["database_ready"] is False
    loc = admin.get(f"{CUST}/settings/location", headers={"cf-ipcountry": "IN"}).json()
    assert (loc["country"], loc["source"]) == ("IN", "cf-ipcountry")
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body, headers={"cf-ipcountry": "IN"})
    assert r.status_code == 200, r.text
    _sim(admin, shop["sid"], 3)
    _pay(admin, shop, r.json()["order_id"])
    svc = admin.get(f"{CUST}/services", params={"tenant_id": pid}).json()
    assert svc[0]["status"] == "ready"  # no KYC: issued straight away
    d = admin.get(f"{CUST}/{svc[0]['customer_id']}").json()
    assert d["orders"][0]["buyer_country"] == "IN" and d["last_ip_country"] == "IN"

    # Unknown location set to block: a clear message, not "doesn't sell to your location".
    s_block = {"fields": {}, "allowed_countries": ["IN"], "check_location": True,
               "unknown_location": "block", "blocked_message": "Only for India."}  # fmt: skip
    assert admin.put(f"{CUST}/settings", json=s_block).status_code == 200
    v = c.get(f"{STORE}/stores/{slug}/visitor").json()
    assert v["allowed"] is False and "couldn't confirm where you are" in v["message"]
    assert c.get(f"{STORE}/stores/{slug}/visitor", headers={"cf-ipcountry": "IN"}).json()["allowed"]

    # The partner's own settings win; resetting goes back to the platform's.
    admin.put(f"{CUST}/settings", params={"tenant_id": pid}, json={"fields": {}})
    assert c.get(f"{STORE}/stores/{slug}/visitor", headers=us).json()["allowed"] is True
    s = admin.delete(f"{CUST}/settings", params={"tenant_id": pid}).json()
    assert s["source"] == "inherited"


def test_access_rules(admin: Session) -> None:
    # Without the Customers module a partner can't open the screens.
    _, acme = partner_with_admin(admin, "Acme", modules=["catalogue"])
    assert acme.get(f"{CUST}/accounts").status_code == 403
    gid, globex = partner_with_admin(admin, "Globex", modules=["support"])
    accs = globex.get(f"{CUST}/accounts").json()
    assert [a["id"] for a in accs] == [gid]
    assert globex.get(f"{CUST}/settings").json()["can_edit"] is True
    # Another account's settings are out of reach.
    acme_id = admin.get("/api/v1/tenants").json()
    other = next(t["id"] for t in acme_id if t["name"] == "Acme")
    assert globex.get(f"{CUST}/settings", params={"tenant_id": other}).status_code == 404


def test_data_settings_per_shop(admin: Session) -> None:
    """Customer data settings are set per partner from its shop in Storefronts: a partner with
    the Storefronts module (and not Customers) can still see and change its own, and the shop
    list says whose settings each shop uses."""
    aid, acme = partner_with_admin(admin, "Acme", modules=["catalogue", "storefront"])
    bid, _ = partner_with_admin(admin, "Bolt", modules=["catalogue", "storefront"])
    assert acme.get(f"{CUST}/accounts").status_code == 403  # no Customers module
    s = acme.get(f"{CUST}/settings").json()
    assert s["source"] == "default" and s["can_edit"] is True
    phone = {"data": "optional", "full": "required"}
    r = acme.put(f"{CUST}/settings", json={"fields": {"phone": phone}})
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "own" and r.json()["fields"]["phone"] == phone
    # Acme's choice is Acme's alone: Bolt still asks what the platform (defaults) asks.
    b = admin.get(f"{CUST}/settings", params={"tenant_id": bid}).json()
    assert b["source"] == "default" and b["fields"]["phone"]["full"] == "hidden"
    shops = {a["id"]: a for a in admin.get(f"{SHOPS}/accounts").json()}
    assert (shops[aid]["customer_data"], shops[bid]["customer_data"]) == ("own", "default")
    # The platform's own settings become the default for every shop without its own.
    r = admin.put(f"{CUST}/settings", json={"fields": {}, "ask_marketing": True})
    assert r.status_code == 200, r.text
    shops = {a["id"]: a for a in admin.get(f"{SHOPS}/accounts").json()}
    assert (shops[aid]["customer_data"], shops[bid]["customer_data"]) == ("own", "inherited")
    assert acme.get(f"{CUST}/settings", params={"tenant_id": bid}).status_code == 404
    # Location source stays a platform setting.
    assert acme.get(f"{CUST}/settings/location").json()["can_edit"] is False

    # The partner's onboarding lists its shop and its own customer data settings.
    items = {i["key"]: i for i in admin.get(f"/api/v1/partners/{aid}").json()["onboarding"]}
    assert items["customer_data"]["ok"] is True and items["shop"]["ok"] is False
    assert items["customer_data"]["target"] == "tab:storefront"
    # ...and whether its shop can take payments yet.
    assert items["payments"]["ok"] is False and items["payments"]["target"] == "tab:payments"
    items = {i["key"]: i for i in admin.get(f"/api/v1/partners/{bid}").json()["onboarding"]}
    assert items["customer_data"]["ok"] is False

    # Switching off the "Customer data settings" part: Acme sees them read-only and the
    # account above sets them; Customers' own permission is closed too.
    r = admin.put(f"/api/v1/partners/{aid}/access",
                  json={"modules": {}, "parts": {"storefront.customer_data": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    me = acme.get("/api/v1/auth/me").json()["permissions"]
    assert "storefront.customer_data" not in me and "storefront.manage" in me
    s = acme.get(f"{CUST}/settings").json()
    assert s["can_edit"] is False and s["source"] == "own"
    assert acme.put(f"{CUST}/settings", json={"fields": {}}).status_code == 403
    r = admin.put(f"{CUST}/settings", params={"tenant_id": aid}, json={"fields": {}})
    assert r.status_code == 200, r.text


def test_esim_email_has_a_qr_code(admin: Session) -> None:
    r = admin.post("/api/v1/mail/preview", json={"key": "customer_esim"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert 'src="data:image/png;base64,' in out["html"] and "K2-4F7H2-1QWERT" in out["html"]
    assert "LPA:1$smdp.example.com$K2-4F7H2-1QWERT" in out["text"]
    keys = [t["key"] for t in admin.get("/api/v1/mail/templates").json()]
    assert {"customer_order", "customer_esim", "customer_how_to",
            "customer_kyc_rejected"} <= set(keys)  # fmt: skip


def test_location_source_ip_or_cdn(admin: Session, stripe: FakeStripe,  # noqa: F811
                                   monkeypatch: Any) -> None:  # fmt: skip
    """The platform picks where the country comes from: IP lookup, CDN header, or both."""
    from app.services import geoip

    shop = _shop(admin)
    slug, c = shop["slug"], admin.client
    r = admin.put(f"{CUST}/settings", json={
        "fields": {}, "allowed_countries": ["IN"], "check_location": True,
        "unknown_location": "block"})  # fmt: skip
    assert r.status_code == 200, r.text
    # Every visitor's address is in India for this test (the real lookup needs the database).
    monkeypatch.setattr(geoip, "country", lambda settings, ip: "IN")
    us = {"cf-ipcountry": "US"}

    # auto (default): the visitor's address wins, since anyone can send the header themselves.
    v = c.get(f"{STORE}/stores/{slug}/visitor", headers=us).json()
    assert v["country"] == "IN" and v["allowed"] is True
    assert c.get(f"{STORE}/stores/{slug}/visitor").json()["country"] == "IN"

    # ip: the header is ignored.
    r = admin.put(f"{CUST}/settings/location", json={"mode": "ip"})
    assert r.status_code == 200 and r.json()["mode"] == "ip", r.text
    v = c.get(f"{STORE}/stores/{slug}/visitor", headers=us).json()
    assert v["country"] == "IN" and v["allowed"] is True
    assert admin.get(f"{CUST}/settings/location").json()["source"] == "ip"

    # cdn: only the header, and only the ones named.
    r = admin.put(f"{CUST}/settings/location", json={"mode": "cdn", "headers": ["X-My-Country"]})
    assert r.status_code == 200 and r.json()["headers"] == ["x-my-country"], r.text
    assert c.get(f"{STORE}/stores/{slug}/visitor").json()["country"] is None
    assert c.get(f"{STORE}/stores/{slug}/visitor", headers=us).json()["country"] is None
    v = c.get(f"{STORE}/stores/{slug}/visitor", headers={"x-my-country": "in"}).json()
    assert v["country"] == "IN" and v["allowed"] is True
    bad = admin.put(f"{CUST}/settings/location", json={"mode": "cdn", "headers": []})
    assert bad.status_code == 422

    # Only the platform sets it; partners see it.
    gid, acme = partner_with_admin(admin, "Geoco")
    admin.put(f"{PARTNERS}/{gid}/access", json={"modules": {"support": "full"}})
    assert acme.get(f"{CUST}/settings/location").json()["can_edit"] is False
    assert acme.put(f"{CUST}/settings/location", json={"mode": "ip"}).status_code == 403


def test_geoip_lookup_without_database(settings: Settings) -> None:
    from app.services import geoip

    assert geoip.country(settings, None) is None
    assert geoip.country(settings, "10.0.0.1") is None  # private
    assert geoip.country(settings, "not-an-ip") is None
    assert (
        geoip.country(settings, "8.8.8.8") is None
        or len(geoip.country(settings, "8.8.8.8") or "") == 2
    )
