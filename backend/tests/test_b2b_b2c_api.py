"""The B2B API (an account's own systems) and the B2C API (its own storefront): separate keys,
Development and Production, orders paid from the wallet, B2C limited to open catalogues and
allotted eSIMs."""

from __future__ import annotations

import json
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pyotp
import pytest
from sqlalchemy import select, update

from app.core.config import Settings
from app.core.deps import Mailer
from app.core.instance import DatabaseConfig
from app.models import ApiTestOrder, SimCard, StoreOrder, User
from app.services import api_guard
from tests.conftest import Session, make_settings
from tests.test_customers import CATS, _pay, _shop, _sim
from tests.test_network import partner_with_admin
from tests.test_partner_api import PROOF, setup_partner
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import PARTNERS, STORE

API = "/api/v1"
KEYS = f"{API}/api-credentials"
B2B = "/partner-api/v1"
B2C = "/store-api/b2c/v1"
W = f"{API}/wallets"
SITE = "https://www.nova-shop.example"


@pytest.fixture
def settings(tmp_path: Path, fresh_db: DatabaseConfig) -> Settings:
    return make_settings(tmp_path, wallet_charge_test_orders=True)


@pytest.fixture
def mails(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    sent: list[str] = []

    def send(self: Any, tenant_id: Any, key: str, to: Any, values: Any = None, *a: Any,
             **kw: Any) -> bool:  # fmt: skip
        sent.append(key)
        return True

    monkeypatch.setattr(Mailer, "send", send)
    return sent


def _access(admin: Session, pid: str, *apis: str, live: bool = True) -> None:
    for api in apis:
        module = {"b2b": "partner_api", "b2c": "b2c_api"}[api]
        r = admin.put(f"{API}/tenants/{pid}/modules/{module}", json={"enabled": True})
        assert r.status_code == 200, r.text
        if live:
            r = admin.put(f"{API}/tenants/{pid}/live-api", json={"approved": True, "api": api})
            assert r.status_code == 200, r.text


def _proof(s: Session) -> dict[str, Any]:
    """The password, and for someone with an authenticator app a code. A code works once, so the
    last one is forgotten here to let a test make several keys at once."""
    if s.totp_secret is None:
        return PROOF
    with s.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.execute(update(User).values(totp_last_step=None))
        db.commit()
    return {**PROOF, "code": pyotp.TOTP(s.totp_secret).now()}


def _key(s: Session, pid: str, api: str, env: str, **extra: Any) -> str:
    if api == "b2b":
        opts = s.get(f"{KEYS}/options", params={"tenant_id": pid, "api": api}).json()
        extra.setdefault("scopes", [x["key"] for x in opts["scopes"] if x["available"]])
    else:
        extra.setdefault("websites", [SITE])
    r = s.post(KEYS, json={"tenant_id": pid, "api": api, "environment": env, "name": "Key",
                           "proof": _proof(s), **extra})  # fmt: skip
    assert r.status_code == 201, r.text
    return str(r.json()["api_key"])


def _wallet(admin: Session, pid: str, amount: float = 0) -> None:
    r = admin.put(f"{PARTNERS}/{pid}/commercial", json={
        "billing_model": "wallet", "wallet_threshold": 5, "billing_email": "ap@nova.example.com",
    })  # fmt: skip
    assert r.status_code == 200, r.text
    if amount:
        assert admin.post(f"{W}/{pid}/top-ups", json={"amount": amount}).status_code == 201


def _allot(admin: Session, sim_id: str, pid: str | None) -> None:
    db_of = admin.client.app.state.database.session  # type: ignore[attr-defined]
    with db_of() as db:
        db.get(SimCard, sim_id).partner_id = uuid.UUID(pid) if pid else None
        db.commit()


def _balance(admin: Session, pid: str) -> float:
    return float(admin.get(f"{W}/{pid}").json()["wallet"]["balance"])


class Caller:
    def __init__(self, client: Any, base: str, headers: dict[str, str]) -> None:
        self.c, self.base, self.h = client, base, headers

    def get(self, path: str, **kw: Any) -> Any:
        return self.c.get(self.base + path, headers=self.h, **kw)

    def post(self, path: str, body: Any = None) -> Any:
        return self.c.post(self.base + path, headers=self.h, json=body)


def _b2b(admin: Session, key: str) -> Caller:
    return Caller(admin.client, B2B, {"authorization": f"Bearer {key}"})


def _b2c(admin: Session, key: str, origin: str | None = SITE) -> Caller:
    return Caller(admin.client, B2C, {"x-api-key": key, **({"origin": origin} if origin else {})})


def _code(r: Any) -> str:
    return str(r.json()["error"]["code"])


def _order(plan: dict[str, Any], ref: str, **extra: Any) -> dict[str, Any]:
    return {"plan_id": plan["id"], "reference": ref, "customer": {
        "email": "Asha@Example.com", "first_name": "Asha"}, **extra}  # fmt: skip


def _cart(plan: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {"plan_id": plan["id"], "email": "asha@example.com",
            "return_url": f"{SITE}/thanks?lang=en", **extra}  # fmt: skip


# ---------------------------------------------------------------- access


def test_the_two_apis_are_given_apart(admin: Session) -> None:
    pid, acme = setup_partner(admin)  # B2B on
    b2b = _key(acme, pid, "b2b", "sandbox", scopes=["account.read"])
    assert b2b.startswith("kk_test_")
    # B2C isn't on: its rights don't apply, and its keys can't be made.
    assert acme.get(KEYS, params={"api": "b2c"}).status_code == 403
    r = acme.post(KEYS, json={"name": "Site", "api": "b2c"})
    assert r.status_code == 403
    assert admin.post(KEYS, json={"tenant_id": pid, "name": "Site", "api": "b2c"}
                      ).status_code == 422  # fmt: skip

    _access(admin, pid, "b2c", live=False)
    b2c = _key(acme, pid, "b2c", "sandbox")
    assert b2c.startswith("kk_b2c_test_")
    # Each list shows its own keys, and a key only works on its own API.
    assert [k["api"] for k in acme.get(KEYS).json()] == ["b2b"]
    assert [k["api"] for k in acme.get(KEYS, params={"api": "b2c"}).json()] == ["b2c"]
    assert _b2b(admin, b2b).get("/ping").status_code == 200
    assert _b2c(admin, b2c).get("/ping").json()["environment"] == "sandbox"
    assert _code(_b2b(admin, b2c).get("/ping")) == "wrong_api"
    assert _code(_b2c(admin, b2b).get("/ping")) == "wrong_api"

    # Production is approved one API at a time, and never by the account itself.
    new = {"name": "Live", "environment": "live", "proof": PROOF}
    assert acme.post(KEYS, json={**new, "api": "b2c"}).status_code == 422
    me = f"{API}/tenants/{pid}/live-api"
    assert acme.put(me, json={"approved": True, "api": "b2c"}).status_code in (403, 404)
    assert admin.put(me, json={"approved": True, "api": "b2c"}).status_code == 200
    assert acme.post(KEYS, json={**new, "api": "b2b"}).status_code == 422
    live = _key(acme, pid, "b2c", "live")
    assert live.startswith("kk_b2c_live_")
    assert _b2c(admin, live).get("/ping").status_code == 200
    admin.put(me, json={"approved": False, "api": "b2c"})
    assert _code(_b2c(admin, live).get("/ping")) == "live_not_approved"
    # Switching B2C off stops its keys only.
    admin.put(f"{API}/tenants/{pid}/modules/b2c_api", json={"enabled": False})
    assert _code(_b2c(admin, b2c).get("/ping")) == "api_not_enabled"
    assert _b2b(admin, b2b).get("/ping").status_code == 200


def test_b2c_keys_work_only_from_their_websites(admin: Session) -> None:
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2c")
    for bad in ("http://shop.example", "nonsense", "https://a.b/x@y z"):
        r = acme.post(KEYS, json={"name": "Site", "api": "b2c", "websites": [bad]})
        assert r.status_code == 422 or r.json()["credential"]["websites"] == ["https://a.b"], bad
    r = acme.post(KEYS, json={"name": "Site", "api": "b2c", "environment": "live",
                              "proof": PROOF, "websites": ["http://localhost:3000"]})  # fmt: skip
    assert r.status_code == 422
    test, live = _key(acme, pid, "b2c", "sandbox"), _key(acme, pid, "b2c", "live")
    for key in (test, live):
        r = _b2c(admin, key).get("/ping")
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "*"
        assert _b2c(admin, key, None).get("/ping").status_code == 200  # a server or an app
        for o in ("https://evil.example", f"{SITE}.evil.example", "null"):
            assert _code(_b2c(admin, key, o).get("/ping")) == "website_not_allowed"
    local = "http://localhost:3000"
    assert _b2c(admin, test, local).get("/ping").status_code == 200
    assert _code(_b2c(admin, live, local).get("/ping")) == "website_not_allowed"
    # The browser asks first, without the key.
    r = admin.client.options(f"{B2C}/checkout", headers={"origin": SITE})
    assert r.status_code == 204 and "x-api-key" in r.headers["access-control-allow-headers"]


# ---------------------------------------------------------------- B2B


def test_b2b_orders_are_paid_from_the_wallet(admin: Session, stripe: FakeStripe,  # noqa: F811
                                             mails: list[str]) -> None:  # fmt: skip
    shop = _shop(admin)
    pid = shop["pid"]
    _access(admin, pid, "b2b")
    api = _b2b(admin, _key(admin, pid, "b2b", "live"))
    plans = {p["data"]: p for p in api.get("/plans", params={"country": "in"}).json()}
    plan = plans["500 MB"]
    assert plan["price"] == 75 and plan["retail_price"] >= 0 and "IN" in plan["countries"]

    # Only accounts with a prepaid wallet can order.
    assert _code(api.post("/orders", _order(plan, "A-1"))) == "wallet_needed"
    _wallet(admin, pid)
    r = api.post("/orders", _order(plan, "A-1"))
    assert r.status_code == 402 and _code(r) == "insufficient_balance"
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 200})
    _sim(admin, shop["sid"], 1)
    mails.clear()

    r = api.post("/orders", _order(plan, "A-1", country="IN"))
    assert r.status_code == 201, r.text
    o = r.json()
    assert o["status"] == "delivered" and o["environment"] == "live" and o["price"] == 75
    assert o["install"]["matching_id"] == "MATCH-0001" and o["customer_email"] == "asha@example.com"
    assert _balance(admin, pid) == 125
    assert not [m for m in mails if m.startswith("customer_")]  # the caller tells its customer
    # The same reference never buys twice, and never another plan.
    assert api.post("/orders", _order(plan, "A-1")).json()["id"] == o["id"]
    assert _code(api.post("/orders", _order(plans["1 GB"], "A-1"))) == "reference_used"
    assert _balance(admin, pid) == 125

    e = api.get(f"/esims/{o['iccid']}").json()
    assert e["plans"][0]["order_number"] == o["number"] and e["install"] == o["install"]

    # No eSIM left: paid and waiting, and it can be cancelled for the money back.
    w = api.post("/orders", _order(plan, "A-2", email_customer=True)).json()
    assert w["status"] == "awaiting_stock" and _balance(admin, pid) == 50
    assert "customer_order" in mails
    assert _code(api.post(f"/orders/{o['id']}/cancel")) == "already_issued"
    for _ in range(2):
        assert api.post(f"/orders/{w['id']}/cancel").json()["status"] == "cancelled"
    assert _balance(admin, pid) == 125
    assert [x["reference"] for x in api.get("/orders").json()] == ["A-2", "A-1"]
    assert api.get("/orders", params={"reference": "A-1"}).json()[0]["id"] == o["id"]

    # Scopes: without esim.read the activation code stays out.
    low = _b2b(admin, _key(admin, pid, "b2b", "live", scopes=["orders.read"]))
    assert low.get(f"/orders/{o['id']}").json()["install"] is None
    assert _code(low.get(f"/esims/{o['iccid']}")) == "scope_missing"
    assert _code(low.post("/orders", _order(plan, "A-3"))) == "scope_missing"


def test_b2b_development_touches_nothing_real(admin: Session, stripe: FakeStripe,  # noqa: F811
                                              mails: list[str]) -> None:  # fmt: skip
    shop = _shop(admin)
    pid = shop["pid"]
    _access(admin, pid, "b2b")
    _wallet(admin, pid, 10)  # less than a plan costs: a test order doesn't care
    sim = _sim(admin, shop["sid"], 1)
    api = _b2b(admin, _key(admin, pid, "b2b", "sandbox"))
    plan = api.get("/plans").json()[0]
    mails.clear()
    r = api.post("/orders", _order(plan, "T-1", email_customer=True))
    assert r.status_code == 201, r.text
    o = r.json()
    assert o["status"] == "delivered" and o["environment"] == "sandbox"
    assert o["number"].startswith("TEST-") and ".invalid" in o["install"]["smdp_address"]
    assert api.post("/orders", _order(plan, "T-1")).json()["id"] == o["id"]
    assert api.get(f"/orders/{o['id']}").json() == o
    assert api.get(f"/esims/{o['iccid']}").json()["iccid"] == o["iccid"]
    assert _code(api.post("/orders", _order(plan, "T-2", simulate="insufficient_balance"))
                 ) == "insufficient_balance"  # fmt: skip
    w = api.post("/orders", _order(plan, "T-3", simulate="awaiting_stock")).json()
    assert w["status"] == "awaiting_stock" and w["iccid"] is None
    assert api.post(f"/orders/{w['id']}/cancel").json()["status"] == "cancelled"

    assert _balance(admin, pid) == 10 and mails == []
    app = admin.client.app
    with app.state.database.session() as db:  # type: ignore[attr-defined]
        assert db.scalar(select(StoreOrder)) is None and db.scalar(select(ApiTestOrder)) is None
        assert db.get(SimCard, sim).status == "available"
    # Test orders can't be reached with a Production key.
    live = _b2b(admin, _key(admin, pid, "b2b", "live"))
    assert live.get(f"/orders/{o['id']}").status_code == 404 and live.get("/orders").json() == []


def test_orders_stay_inside_their_account(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop = _shop(admin)
    _access(admin, shop["pid"], "b2b")
    _wallet(admin, shop["pid"], 200)
    _sim(admin, shop["sid"], 1)
    mine = _b2b(admin, _key(admin, shop["pid"], "b2b", "live"))
    plan = next(p for p in mine.get("/plans").json() if p["price"] == 75)
    o = mine.post("/orders", _order(plan, "A-1")).json()
    other, _ = setup_partner(admin)
    admin.put(f"{API}/tenants/{other}/modules/catalogue", json={"enabled": True})
    _access(admin, other, "b2b")
    theirs = _b2b(admin, _key(admin, other, "b2b", "live"))
    assert theirs.get("/plans").json() == [] and theirs.get("/orders").json() == []
    assert theirs.get(f"/orders/{o['id']}").status_code == 404
    assert theirs.get(f"/esims/{o['iccid']}").status_code == 404
    assert _code(theirs.post("/orders", _order(plan, "A-1"))) == "plan_not_found"


# ---------------------------------------------------------------- B2C


def _b2c_shop(admin: Session, env: str) -> tuple[dict[str, Any], Caller, str]:
    shop = _shop(admin)
    _access(admin, shop["pid"], "b2c")
    cid = admin.get(f"{KEYS}/b2c", params={"tenant_id": shop["pid"]}).json()["catalogues"][0]["id"]
    return shop, _b2c(admin, _key(admin, shop["pid"], "b2c", env)), cid


def test_b2c_sells_open_catalogues_from_allotted_stock(
    admin: Session, stripe: FakeStripe, mails: list[str]  # noqa: F811
) -> None:
    shop, api, cid = _b2c_shop(admin, "live")
    pid = shop["pid"]
    # Nothing is on sale until a catalogue is opened; the hosted shop isn't affected.
    assert api.get("/destinations").json() == [] and api.get("/plans").json() == []
    hosted = admin.client.get(f"{STORE}/stores/{shop['slug']}/destinations").json()
    assert hosted
    r = admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    assert r.status_code == 200, r.text
    setup = r.json()
    assert setup["catalogues"][0]["open"] and setup["allotted"] == 0 and setup["payments_ready"]
    assert [d["code"] for d in api.get("/destinations").json()] == [d["code"] for d in hosted]

    # The platform's free stock is not the account's: sold out, and nobody is asked to pay.
    free = _sim(admin, shop["sid"], 1)
    plan = api.get("/plans", params={"country": "IN"}).json()[0]
    assert plan["in_stock"] is False
    r = api.post("/checkout", _cart(plan))
    assert r.status_code == 409 and _code(r) == "out_of_stock"

    mine = _sim(admin, shop["sid"], 2)
    _allot(admin, mine, pid)
    assert api.get(f"/plans/{plan['id']}").json()["in_stock"] is True
    assert _code(api.post("/checkout", _cart(plan, return_url="https://evil.example/x"))
                 ) == "return_url_not_allowed"  # fmt: skip
    assert _code(api.post("/checkout", _cart(plan, code="NOPE"))) == "checkout_refused"
    first = api.post("/checkout", _cart(plan))
    second = api.post("/checkout", _cart(plan, email="ravi@example.com"))
    assert first.status_code == second.status_code == 201, first.text
    paid_to = stripe.last("/v1/checkout/sessions")["success_url"][0]
    assert paid_to.startswith(f"{SITE}/thanks?lang=en&order=")
    o = first.json()
    path = f"/orders/{o['order_id']}"
    assert api.get(path, params={"key": "wrong"}).status_code == 404
    d = api.get(path, params={"key": o["key"]}).json()
    assert d["status"] == "pending" and d["install"] is None and d["checkout_url"]

    _pay(admin, shop, o["order_id"])
    d = api.get(path, params={"key": o["key"]}).json()
    assert (d["status"], d["delivery"]) == ("paid", "delivered"), d
    assert d["install"]["matching_id"] == "MATCH-0002"  # the allotted eSIM, not the free one
    assert d["usage"]["data_mb"] and "customer_esim" in mails

    # Both paid but one eSIM was allotted: the second waits, though the platform has a free one.
    _pay(admin, shop, second.json()["order_id"])
    s = second.json()
    path = f"/orders/{s['order_id']}"
    assert api.get(path, params={"key": s["key"]}).json()["delivery"] == "awaiting_stock"

    [row] = admin.get(f"{API}/esim-alarms").json()["open"]
    why = admin.get(f"{API}/esim-alarms/{row['id']}/diagnosis").json()
    assert why["blocked_at"] == "owner", why
    admin.post(f"{API}/esim-alarms/{row['id']}/issue", json={})
    assert api.get(path, params={"key": s["key"]}).json()["delivery"] == "awaiting_stock"
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        assert db.get(SimCard, free).status == "available"
        assert {x.channel for x in db.scalars(select(StoreOrder))} == {"b2c"}

    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": False})
    assert api.get("/plans").json() == []


def test_b2c_development_pays_on_a_test_page(admin: Session, stripe: FakeStripe,  # noqa: F811
                                             mails: list[str]) -> None:  # fmt: skip
    _, api, cid = _b2c_shop(admin, "sandbox")
    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    calls = len(stripe.calls)
    mails.clear()
    plan = api.get("/plans").json()[0]
    assert plan["in_stock"] is True  # no stock needed to build against it
    assert api.get("/store").json()["checkout"] is True
    assert api.post("/quote", {"plan_id": plan["id"]}).json()["final"] == plan["price"]
    assert _code(api.post("/checkout", _cart(plan, code="NOPE"))) == "checkout_refused"
    for result, status, back in (("paid", "paid", ""), ("failed", "failed", ""),
                                 ("cancelled", "pending", "&cancelled=1")):  # fmt: skip
        o = api.post("/checkout", _cart(plan)).json()
        url = o["checkout_url"].split("example.com", 1)[1]
        page = admin.client.get(url)
        assert page.status_code == 200 and "No money moves" in page.text
        assert SITE in page.headers["content-security-policy"]
        path = url.split("?")[0]
        assert admin.client.post(path, data={"key": "x", "result": "paid"}).status_code == 404
        r = admin.client.post(path, data={"key": o["key"], "result": result},
                              follow_redirects=False)  # fmt: skip
        assert r.status_code == 303
        assert r.headers["location"] == (
            f"{SITE}/thanks?lang=en&order={o['order_id']}&key={o['key']}{back}")  # fmt: skip
        d = api.get(f"/orders/{o['order_id']}", params={"key": o["key"]}).json()
        assert d["status"] == status and bool(d["install"]) is (status == "paid")
    assert len(stripe.calls) == calls and mails == []
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        assert db.scalar(select(StoreOrder)) is None


def _signed(admin: Session, api: Caller, email: str, code: str) -> Caller:
    r = api.post("/customer/verify", {"email": email, "code": code})
    assert r.status_code == 200, r.text
    return Caller(admin.client, B2C, {**api.h, "authorization": f"Bearer {r.json()['token']}"})


def test_b2c_customers_see_only_their_own(
    admin: Session, stripe: FakeStripe, monkeypatch: pytest.MonkeyPatch  # noqa: F811
) -> None:
    codes: dict[str, str] = {}

    def send(self: Any, tenant_id: Any, key: str, to: Any, values: Any = None, *a: Any,
             **kw: Any) -> bool:  # fmt: skip
        if key == "customer_login_code":
            codes[to[0][0]] = values["code"]
        return True

    monkeypatch.setattr(Mailer, "send", send)
    shop, api, cid = _b2c_shop(admin, "live")
    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    _allot(admin, _sim(admin, shop["sid"], 1), shop["pid"])
    plan = api.get("/plans", params={"country": "IN"}).json()[0]
    o = api.post("/checkout", _cart(plan)).json()
    _pay(admin, shop, o["order_id"])

    for path in ("/customer", "/customer/orders", "/esims", "/esims/123"):
        assert _code(api.get(path)) == "signed_out", path
    for email in ("asha@example.com", "ravi@example.com"):
        r = api.post("/customer/code", {"email": email})
        assert r.json() == {"sent": True}  # never the code, never whether the email is known
    bad = api.post("/customer/verify", {"email": "asha@example.com", "code": "0000"})
    assert bad.status_code == 422 and _code(bad) == "wrong_code"
    asha = _signed(admin, api, "asha@example.com", codes["asha@example.com"])
    ravi = _signed(admin, api, "ravi@example.com", codes["ravi@example.com"])

    [row] = asha.get("/customer/orders").json()
    assert (row["id"], row["key"], row["status"]) == (o["order_id"], o["key"], "paid")
    [sim] = asha.get("/esims").json()
    path = f"/esims/{sim['iccid']}"
    assert asha.get(path).json() == sim and sim["install"]["matching_id"] == "MATCH-0001"
    assert sim["customer"]["email"] == "asha@example.com"
    p = sim["plans"][0]
    assert p["status"] == "ready" and p["data_mb"] and p["expires_at"] is None
    start = f"{path}/plans/{p['id']}/activate"
    # Knowing the ICCID opens nothing for anyone else.
    assert ravi.get("/esims").json() == ravi.get("/customer/orders").json() == []
    for r in (ravi.get(path), ravi.post(start), ravi.post(f"{path}/resend"),
              ravi.post("/checkout", _cart(plan, iccid=sim["iccid"]))):  # fmt: skip
        assert r.status_code == 404, r.text

    now = asha.post(start).json()["plans"][0]
    assert now["status"] == "active" and now["activated_at"] and now["expires_at"]
    assert asha.post(start).json()["plans"][0] == now  # again changes nothing
    assert asha.post(f"{path}/resend").json() == {"sent": True}

    put = asha.c.put(B2C + "/customer", headers=asha.h, json={"phone": "+44 7700 900123"})
    assert put.json()["phone"] == "+44 7700 900123"
    put = asha.c.put(B2C + "/customer", headers=asha.h, json={"phone": "call me"})
    assert _code(put) == "invalid_phone"

    # A second plan on the same eSIM: no stock is needed, and nobody can do it signed out.
    assert _code(api.post("/checkout", _cart(plan))) == "out_of_stock"
    assert _code(api.post("/checkout", _cart(plan, iccid=sim["iccid"]))) == "signed_out"
    top = asha.post("/checkout", _cart(plan, iccid=sim["iccid"], email="ravi@example.com"))
    assert top.status_code == 201, top.text
    back = stripe.last("/v1/checkout/sessions")["success_url"][0]
    assert "resume=" not in back
    _pay(admin, shop, top.json()["order_id"])
    after = asha.get(path).json()
    assert [x["status"] for x in after["plans"]] == ["active", "ready"]

    # What the account paid for a B2B order is never shown to its customer.
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.execute(update(StoreOrder).where(StoreOrder.id == o["order_id"]).values(channel="b2b"))
        db.commit()
    assert len(asha.get("/customer/orders").json()) == 1
    hosted = admin.client.get(f"{STORE}/stores/{shop['slug']}/account",
                              headers={"authorization": asha.h["authorization"]})  # fmt: skip
    assert [x["id"] for x in hosted.json()["orders"]] == [top.json()["order_id"]]

    assert asha.post("/customer/sign-out").json() == {"ok": True}
    assert _code(asha.get("/customer")) == "signed_out"


def test_b2c_development_customers(admin: Session, stripe: FakeStripe,  # noqa: F811
                                   mails: list[str]) -> None:  # fmt: skip
    shop, api, cid = _b2c_shop(admin, "sandbox")
    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    mails.clear()
    plan = api.get("/plans").json()[0]

    def buy(who: Caller, **extra: Any) -> dict[str, Any]:
        r = who.post("/checkout", _cart(plan, **extra))
        assert r.status_code == 201, r.text
        o: dict[str, Any] = r.json()
        path = o["checkout_url"].split("example.com", 1)[1].split("?")[0]
        admin.client.post(path, data={"key": o["key"], "result": "paid"}, follow_redirects=False)
        return o

    buy(api)
    sent = api.post("/customer/code", {"email": "Asha@example.com"}).json()
    assert _code(api.post("/customer/verify", {"email": "a@example.com", "code": "999999"})
                 ) == "wrong_code"  # fmt: skip
    asha = _signed(admin, api, "Asha@example.com", sent["test_code"])
    ravi = _signed(admin, api, "ravi@example.com", sent["test_code"])
    [sim] = asha.get("/esims").json()
    path = f"/esims/{sim['iccid']}"
    start = f"{path}/plans/{sim['plans'][0]['id']}/activate"
    assert ravi.get(path).status_code == ravi.post(start).status_code == 404
    assert asha.post(start).json()["status"] == "active"
    assert asha.post(f"{path}/resend").json() == {"sent": True}
    buy(asha, iccid=sim["iccid"])
    assert [p["status"] for p in asha.get(path).json()["plans"]] == ["active", "ready"]
    assert len(asha.get("/customer/orders").json()) == 2
    put = asha.c.put(B2C + "/customer", headers=asha.h, json={"first_name": "Asha"})
    assert put.json()["first_name"] == asha.get(path).json()["customer"]["first_name"] == "Asha"
    # A made-up token, or one from Development used in Production, opens nothing.
    forged = {**asha.h, "authorization": asha.h["authorization"][:-4] + "0000"}
    assert _code(Caller(admin.client, B2C, forged).get("/customer")) == "signed_out"
    assert mails == []
    live = _key(admin, shop["pid"], "b2c", "live")
    assert _code(Caller(admin.client, B2C, {**asha.h, "x-api-key": live}).get("/esims")
                 ) == "signed_out"  # fmt: skip


def test_b2c_needs_retail_and_respects_the_wallet(admin: Session, stripe: FakeStripe  # noqa: F811
                                                  ) -> None:  # fmt: skip
    shop, api, cid = _b2c_shop(admin, "live")
    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    _allot(admin, _sim(admin, shop["sid"], 1), shop["pid"])
    plan = api.get("/plans").json()[0]
    _wallet(admin, shop["pid"])  # empty: nothing on sale, and an open page is turned away
    assert api.get("/plans").json() == []
    r = api.post("/checkout", _cart(plan))
    assert r.status_code == 409 and _code(r) == "plan_unavailable"
    assert "wallet" not in json.dumps(r.json()).lower()


def test_other_accounts_cannot_open_catalogues(admin: Session, stripe: FakeStripe  # noqa: F811
                                               ) -> None:  # fmt: skip
    _, _, cid = _b2c_shop(admin, "live")
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2c")
    url = f"{KEYS}/b2c/catalogues/{cid}"
    assert acme.put(url, json={"open": True}).status_code == 404
    r = admin.get(f"{CATS}/{cid}")
    assert r.status_code == 200


def test_guides_describe_one_api_each(admin: Session) -> None:
    b2b = admin.get(f"{KEYS}/guide", params={"api": "b2b"}).json()
    b2c = admin.get(f"{KEYS}/guide", params={"api": "b2c"}).json()
    assert B2B in b2b["html"] and B2C not in b2b["html"]
    assert B2C in b2c["html"] and B2B not in b2c["html"]
    # Every address named in a guide exists.
    paths = set(admin.client.get("/openapi.json").json()["paths"])
    for g, base in ((b2b, B2B), (b2c, B2C)):
        for p in re.findall(r'class="m">\w+</span> <code>([^<?]+)', g["html"]):
            shape = re.sub(r"\{\w+\}", "{}", base + p)
            assert shape in {re.sub(r"\{\w+\}", "{}", x) for x in paths}, p


# ---------------------------------------------------------------- keys kept safe


def test_production_keys_need_the_password_again(admin: Session, mails: list[str]) -> None:
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2b")
    new = {"name": "Prod", "environment": "live"}
    assert acme.post(KEYS, json=new).json()["detail"] == "confirm_with_password"
    wrong = {**PROOF, "password": "not my password"}
    assert acme.post(KEYS, json={**new, "proof": wrong}).status_code == 403
    assert acme.get(KEYS).json() == []
    # A Development key can't do harm: no password.
    assert acme.post(KEYS, json={"name": "Dev"}).status_code == 201
    mails.clear()
    r = acme.post(KEYS, json={**new, "proof": PROOF}).json()
    assert "api_key_created" in mails
    c = r["credential"]
    # Production keys end within a year, whatever was asked.
    days = (datetime.fromisoformat(c["expires_at"]) - datetime.now(UTC)).days
    assert 363 <= days <= 366
    late = (datetime.now(UTC) + timedelta(days=500)).isoformat()
    assert acme.post(KEYS, json={**new, "expires_at": late, "proof": PROOF}).status_code == 422
    assert {"no_ip_list"} <= set(c["warnings"])

    url = f"{KEYS}/{c['id']}"
    for path, body in (("/rotate", {"grace_hours": 0}), ("/resume", {})):
        assert acme.post(url + path, json=body).status_code == 403
    assert acme.patch(url, json={"ip_allowlist": []}).status_code == 403
    assert acme.patch(url, json={"name": "Renamed"}).status_code == 200
    # Stopping never waits for a password; switching on again does.
    api = _b2b(admin, r["api_key"])
    assert api.get("/ping").status_code == 200
    mails.clear()
    assert acme.post(f"{url}/pause").json()["paused"] is True
    assert _code(api.get("/ping")) == "key_paused" and "api_key_changed" in mails
    assert acme.post(f"{url}/resume", json={"proof": PROOF}).json()["paused"] is False
    assert api.get("/ping").status_code == 200
    # Everything is on the record, with who did it.
    done = [(e["action"], e["by"]) for e in acme.get(f"{KEYS}/history").json()]
    assert [a for a, _ in done] == ["resumed", "paused", "updated", "created", "created"]
    assert all(by for _, by in done)


def test_two_factor_code_is_asked_too(admin: Session) -> None:
    pid, _ = setup_partner(admin)
    _access(admin, pid, "b2b")
    new = {"tenant_id": pid, "name": "Prod", "environment": "live"}
    for code in ({}, {"code": "000000"}):
        r = admin.post(KEYS, json={**new, "proof": {**PROOF, **code}})
        assert r.status_code == 403 and r.json()["detail"] == "invalid_code"
    proof = _proof(admin)
    assert admin.post(KEYS, json={**new, "proof": proof}).status_code == 201
    # The same code can't be used a second time.
    assert admin.post(KEYS, json={**new, "proof": proof}).status_code == 403


def test_emergency_stop_covers_one_api(admin: Session) -> None:
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2b", "b2c")
    keys = [_key(acme, pid, "b2b", e) for e in ("sandbox", "live")]
    site = _key(acme, pid, "b2c", "live")
    assert acme.post(f"{KEYS}/stop", json={"api": "b2b"}).json() == {"stopped": 2}
    assert [_code(_b2b(admin, k).get("/ping")) for k in keys] == ["key_paused"] * 2
    assert _b2c(admin, site).get("/ping").status_code == 200
    other, globex = partner_with_admin(admin, "Globex")
    _access(admin, other, "b2b")
    r = globex.post(f"{KEYS}/stop", json={"api": "b2c", "tenant_id": pid})
    assert r.status_code in (403, 404)
    assert _b2c(admin, site).get("/ping").status_code == 200


def test_daily_limits_protect_the_wallet(admin: Session, stripe: FakeStripe  # noqa: F811
                                         ) -> None:  # fmt: skip
    shop = _shop(admin)
    pid = shop["pid"]
    _access(admin, pid, "b2b")
    _wallet(admin, pid, 1000)
    for i in range(1, 5):
        _sim(admin, shop["sid"], i)
    money = _b2b(admin, _key(admin, pid, "b2b", "live", limits={"daily_spend": 160}))
    plan = next(p for p in money.get("/plans").json() if p["price"] == 75)
    assert money.post("/orders", _order(plan, "M-1")).status_code == 201
    assert money.post("/orders", _order(plan, "M-2")).status_code == 201
    r = money.post("/orders", _order(plan, "M-3"))
    assert r.status_code == 429 and _code(r) == "daily_limit_reached"
    # An order already placed is still answered, and another key has its own limits.
    assert money.post("/orders", _order(plan, "M-2")).status_code == 201
    one = _b2b(admin, _key(admin, pid, "b2b", "live", limits={"daily_orders": 1}))
    assert one.post("/orders", _order(plan, "O-1")).status_code == 201
    assert _code(one.post("/orders", _order(plan, "O-2"))) == "daily_limit_reached"
    assert _balance(admin, pid) == 1000 - 3 * 75
    rows = {k["daily_orders"]: k for k in
            admin.get(KEYS, params={"tenant_id": pid}).json()}  # fmt: skip
    assert (rows[None]["orders_today"], rows[None]["spent_today"]) == (2, 150)
    assert rows[1]["orders_today"] == 1 and rows[1]["errors_24h"] == 1
    r = admin.post(KEYS, json={"tenant_id": pid, "api": "b2c", "name": "x",
                               "limits": {"daily_orders": 1}})  # fmt: skip
    assert r.status_code == 422


def test_orders_sent_together_stay_within_the_limit(admin: Session,
                                                    stripe: FakeStripe) -> None:  # noqa: F811
    shop = _shop(admin)
    pid = shop["pid"]
    _access(admin, pid, "b2b")
    _wallet(admin, pid, 1000)
    api = _b2b(admin, _key(admin, pid, "b2b", "live", limits={"daily_orders": 2}))
    plan = next(p for p in api.get("/plans").json() if p["price"] == 75)
    with ThreadPoolExecutor(6) as pool:
        codes = list(pool.map(
            lambda i: api.post("/orders", _order(plan, f"P-{i}")).status_code, range(6)))
    assert sorted(codes) == [201, 201, 429, 429, 429, 429]
    # One reference sent several times at once buys once.
    twin = _b2b(admin, _key(admin, pid, "b2b", "live"))
    with ThreadPoolExecutor(4) as pool:
        ids = {r.json().get("id") for r in pool.map(
            lambda _: twin.post("/orders", _order(plan, "TWIN")), range(4))}  # fmt: skip
    assert len(ids) == 1 and _balance(admin, pid) == 1000 - 3 * 75


def test_call_limits_and_guessing(admin: Session) -> None:
    pid, acme = setup_partner(admin)
    key = _key(acme, pid, "b2b", "sandbox", limits={"rate_per_minute": 3})
    api = _b2b(admin, key)
    answers = [api.get("/ping") for _ in range(4)]
    assert [r.status_code for r in answers] == [200, 200, 200, 429]
    assert [r.headers["x-ratelimit-remaining"] for r in answers] == ["2", "1", "0", "0"]
    assert answers[3].headers["retry-after"] == "60"
    # The id the caller got finds the call in the log.
    cid = acme.get(KEYS).json()[0]["id"]
    log = acme.get(f"{KEYS}/{cid}/requests").json()
    assert log[0]["request_id"] == answers[3].headers["x-request-id"]
    guess = _b2b(admin, key[:-4] + "AAAA")
    codes = [guess.get("/ping").status_code for _ in range(32)]
    assert codes[0] == 401 and codes[-1] == 429


def test_warnings_go_out_once(admin: Session, settings: Settings) -> None:
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2b")
    soon = (datetime.now(UTC) + timedelta(days=10)).isoformat()
    key = _key(acme, pid, "b2b", "live", ip_allowlist=["203.0.113.0/24"], expires_at=soon)
    assert _code(_b2b(admin, key).get("/ping")) == "ip_not_allowed"
    sent: list[tuple[str, dict[str, str]]] = []

    def send(tenant_id: Any, template: str, to: Any, values: dict[str, str]) -> None:
        assert to and str(tenant_id) == pid
        sent.append((template, values))

    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        for _ in range(2):
            api_guard.run(db, settings, send)
            db.commit()
        assert sorted(t for t, _ in sent) == ["api_key_blocked", "api_key_expiring"]
        now = datetime.now(UTC)
        assert api_guard.warn_expiring(db, send, now + timedelta(days=8)) == 1
        assert api_guard.clear_log(db, 180, now) == 0
        assert api_guard.clear_log(db, 180, now + timedelta(days=181)) >= 1
