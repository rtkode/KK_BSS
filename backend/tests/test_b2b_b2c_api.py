"""The B2B API (an account's own systems) and the B2C API (its own portal for
subscribers): separate keys, Development and Production, orders paid from the wallet, B2C limited
to open catalogues and allotted eSIMs, and to the account's own subscribers."""

from __future__ import annotations

import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pyotp
import pytest
from sqlalchemy import func, select, update

from app.core.config import Settings
from app.core.deps import Mailer
from app.core.instance import DatabaseConfig
from app.models import (
    ApiTestOrder,
    CatalogueBundle,
    CustomerService,
    RatedCharge,
    SimCard,
    StoreOrder,
    User,
)
from app.services import api_guard, rating
from tests.conftest import Session, make_settings
from tests.test_customers import CATS, _shop, _sim
from tests.test_network import partner_with_admin
from tests.test_partner_api import PROOF, setup_partner
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import PARTNERS

API = "/api/v1"
KEYS = f"{API}/api-credentials"
B2B = "/partner-api/v1"
B2C = "/store-api/b2c/v1"
W = f"{API}/wallets"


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


def _b2c(admin: Session, key: str) -> Caller:
    return Caller(admin.client, B2C, {"x-api-key": key})


def _code(r: Any) -> str:
    return str(r.json()["error"]["code"])


def _order(plan: dict[str, Any], ref: str, **extra: Any) -> dict[str, Any]:
    return {"plan_id": plan["id"], "reference": ref, "customer": {
        "email": "Asha@Example.com", "first_name": "Asha"}, **extra}  # fmt: skip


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
    """An account with one catalogue opened for B2C, and its portal."""
    shop = _shop(admin)
    _access(admin, shop["pid"], "b2c")
    cid = admin.get(f"{KEYS}/b2c", params={"tenant_id": shop["pid"]}).json()["catalogues"][0]["id"]
    r = admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": True})
    assert r.status_code == 200, r.text
    return shop, _b2c(admin, _key(admin, shop["pid"], "b2c", env)), cid


def _india(api: Caller, data: str = "500 MB") -> dict[str, Any]:
    rows = api.get("/plans", params={"country": "in"}).json()
    return dict(next(p for p in rows if p["data"] == data))


def _db(admin: Session) -> Any:
    return admin.client.app.state.database.session()  # type: ignore[attr-defined]


def _file(admin: Session, sid: str, folder: Path, name: str, lines: list[str]) -> None:
    """A usage file from the supplier, read in."""
    folder.mkdir(exist_ok=True)
    conn = {"name": "CDR", "purpose": "usage", "environment": "production", "protocol": "sftp",
            "base_url": "sftp://127.0.0.1:22/out", "auth_type": "basic", "username": "cdr",
            "secret": "sftp-Passw0rd-1", "adapter": "sftp",
            "settings": {"file_pattern": "CDR", "local_folder": str(folder)}}  # fmt: skip
    url = f"{API}/suppliers/{sid}/connections"
    have = admin.get(f"{API}/suppliers/{sid}").json()["connections"]
    if not have:
        r = admin.put(url, json={"connections": [conn]})
        assert r.status_code == 200, r.text
        have = r.json()["connections"]
    head = "Record ID;ICCID;Start Time;Bytes Down;MCCMNC;Usage Type;Active Addon ID\n"
    (folder / f"CDR_{name}.csv").write_text(head + "".join(x + "\n" for x in lines))
    r = admin.post(f"{API}/supplier-cdr/suppliers/{sid}/connections/{have[0]['id']}/sync",
                   json={"download": False})  # fmt: skip
    assert r.status_code == 200 and r.json()["last_run"]["rows_bad"] == 0, r.text
    assert r.json()["last_run"]["rows_imported"] == len(lines), r.text


def test_b2c_is_called_from_a_server_only(admin: Session) -> None:
    pid, acme = setup_partner(admin)
    _access(admin, pid, "b2c")
    key = _key(acme, pid, "b2c", "sandbox")
    assert _b2c(admin, key).get("/ping").json()["environment"] == "sandbox"
    page = Caller(admin.client, B2C, {"x-api-key": key, "origin": "https://www.nova.example"})
    r = page.get("/ping")
    assert r.status_code == 403 and _code(r) == "server_only"
    # Browsers get no permission to send the key either.
    asks = admin.client.options(B2C + "/plans", headers={
        "origin": "https://www.nova.example", "access-control-request-method": "GET",
        "access-control-request-headers": "x-api-key"})  # fmt: skip
    assert "access-control-allow-origin" not in asks.headers
    assert "no-store" in _b2c(admin, key).get("/ping").headers["cache-control"]
    assert _code(admin.client.get(B2C + "/ping")) == "missing_key"
    # Looked after like a B2B key: an address list, limits, an end date, no scopes.
    r = acme.post(KEYS, json={"name": "x", "api": "b2c", "scopes": ["orders.read"]})
    assert r.status_code == 422
    live = _key(acme, pid, "b2c", "live", ip_allowlist=["203.0.113.0/24"],
                limits={"daily_orders": 5})  # fmt: skip
    assert _code(_b2c(admin, live).get("/ping")) == "ip_not_allowed"
    row = next(k for k in acme.get(KEYS, params={"api": "b2c"}).json()
               if k["environment"] == "live")  # fmt: skip
    assert row["daily_orders"] == 5 and row["expires_at"] and row["warnings"] == []


def test_b2c_sells_open_catalogues_from_allotted_stock(
    admin: Session, stripe: FakeStripe, mails: list[str]  # noqa: F811
) -> None:
    shop, api, cid = _b2c_shop(admin, "live")
    pid = shop["pid"]
    [cat] = api.get("/catalogues").json()
    assert cat["id"] == cid and cat["plans"] and "IN" in cat["countries"]
    assert api.get("/plans", params={"catalogue_id": "nope"}).json() == []
    free = _sim(admin, shop["sid"], 1)  # the platform's stock is not the account's
    plan = _india(api)
    assert (plan["cost"], plan["catalogue_id"]) == (75, cid) and plan["price"] > 0
    assert (plan["available"], plan["unavailable_reason"]) == (False, "out_of_stock")
    _allot(admin, _sim(admin, shop["sid"], 2), pid)
    assert api.get(f"/plans/{plan['id']}").json()["available"] is True
    assert api.get("/plans/nope").status_code == 404

    # Paid on the portal, so assigned here: nothing is asked from the subscriber.
    mails.clear()
    r = api.post("/assigned-plans", _order(plan, "P-1"))
    assert r.status_code == 201, r.text
    a = r.json()
    assert a["plan"]["status"] == "ready" and a["plan"]["plan_id"] == plan["id"]
    assert a["plan"]["cost"] == 75 and a["plan"]["reference"] == "P-1"
    assert a["esim"]["install"]["matching_id"] == "MATCH-0002"  # the allotted one
    assert a["customer"]["email"] == "asha@example.com" and mails == []
    # The same reference: the same plan, never a second and never for somebody else.
    assert api.post("/assigned-plans", _order(plan, "P-1")).json() == a
    other = {**_order(plan, "P-1"), "customer": {"email": "ravi@example.com"}}
    assert _code(api.post("/assigned-plans", other)) == "reference_used"

    # No allotted eSIM left: it waits, though the platform has a free one.
    w = api.post("/assigned-plans", _order(plan, "P-2", email_customer=True)).json()
    assert w["plan"]["status"] == "awaiting_stock" and w["esim"] is None
    d = api.get("/details", params={"email": "ASHA@example.com"}).json()
    assert [x["id"] for x in d["waiting"]] == [w["plan"]["id"]] and len(d["esims"]) == 1
    assert _code(api.post(f"/assigned-plans/{a['plan']['id']}/cancel")) == "already_issued"
    assert _code(api.post(f"/assigned-plans/{w['plan']['id']}/activate")) == "cannot_activate"
    for _ in range(2):
        r = api.post(f"/assigned-plans/{w['plan']['id']}/cancel")
        assert r.json()["status"] == "cancelled", r.text
    assert [x["reference"] for x in api.get("/assigned-plans").json()] == ["P-2", "P-1"]
    [one] = api.get("/assigned-plans", params={"reference": "P-1"}).json()
    assert one == a["plan"]
    with _db(admin) as db:
        assert db.get(SimCard, free).status == "available"
        assert {(o.channel, o.provider) for o in db.scalars(select(StoreOrder))} == {
            ("b2c", "partner")}  # fmt: skip

    admin.put(f"{KEYS}/b2c/catalogues/{cid}", json={"open": False})
    assert api.get("/plans").json() == api.get("/catalogues").json() == []
    assert _code(api.post("/assigned-plans", _order(plan, "P-3"))) == "plan_not_found"
    assert api.get(f"/assigned-plans/{a['plan']['id']}").json() == a["plan"]  # sold ones stay


def test_b2c_details_and_cdrs_tell_plans_apart(
    admin: Session, stripe: FakeStripe, tmp_path: Path  # noqa: F811
) -> None:
    shop, api, _ = _b2c_shop(admin, "live")
    pid, sid = shop["pid"], shop["sid"]
    for n in (1, 2, 3):
        _allot(admin, _sim(admin, sid, n), pid)
    small, big = _india(api), _india(api, "1 GB")
    with _db(admin) as db:
        for p, addon in ((small, "ADD-S"), (big, "ADD-B")):
            db.get(CatalogueBundle, p["id"].split(".")[0]).supplier_addon_id = addon
        db.commit()
    first = api.post("/assigned-plans", _order(small, "D-1")).json()
    iccid = first["esim"]["iccid"]
    second = api.post("/assigned-plans", _order(big, "D-2", iccid=iccid)).json()
    assert second["esim"]["iccid"] == iccid
    one, two = first["plan"]["id"], second["plan"]["id"]
    wrong = {**_order(big, "D-3", iccid=iccid), "customer": {"email": "ravi@example.com"}}
    assert _code(api.post("/assigned-plans", wrong)) == "esim_not_found"

    # By email, by ICCID, and by the id of one plan.
    by_mail = api.get("/details", params={"email": "asha@example.com"}).json()
    by_sim = api.get("/details", params={"iccid": iccid}).json()
    by_id = api.get("/details", params={"id": two}).json()
    assert by_mail == by_sim and [p["id"] for p in by_sim["esims"][0]["plans"]] == [one, two]
    assert [p["id"] for p in by_id["esims"][0]["plans"]] == [two]
    assert by_id["esims"][0]["install"] == first["esim"]["install"]
    for bad in ({}, {"email": "a@example.com", "iccid": iccid}):
        assert _code(api.get("/details", params=bad)) == "one_search_needed"

    at = (datetime.now(UTC) + timedelta(minutes=1)).replace(microsecond=0)
    when = [f"{at + timedelta(minutes=i):%Y-%m-%d %H:%M:%S}" for i in range(4)]
    mb = 1024 * 1024
    folder = tmp_path / "cdr"
    # The file names the add-on. The portal never said the plan was started: its usage does.
    _file(admin, sid, folder, "1", [
        f"R1;{iccid};{when[0]};{3 * mb};40410;DATA;ADD-S",
        f"R2;{iccid};{when[1]};{2 * mb};40410;DATA;ADD-S",
    ])  # fmt: skip
    p = api.get(f"/assigned-plans/{one}").json()
    assert (p["status"], p["data_used_mb"], p["data_left_mb"]) == ("active", 5, 495)
    assert datetime.fromisoformat(p["activated_at"]) == at
    assert datetime.fromisoformat(p["expires_at"]) == at + timedelta(days=p["validity_days"])
    assert api.get(f"/assigned-plans/{two}").json()["status"] == "ready"
    # A file that names no add-on: the plan that is running, not the one still waiting.
    _file(admin, sid, folder, "2", [f"R3;{iccid};{when[2]};{mb};40410;DATA;"])
    assert api.get(f"/assigned-plans/{two}").json()["status"] == "ready"
    _file(admin, sid, folder, "3", [f"R4;{iccid};{when[3]};{7 * mb};40410;DATA;ADD-B"])
    cdrs = {i: api.get(f"/assigned-plans/{i}/cdrs").json() for i in (one, two)}
    assert [c["data_mb"] for c in cdrs[one]] == [1, 2, 3]
    assert [c["data_mb"] for c in cdrs[two]] == [7]
    assert len(api.get(f"/assigned-plans/{one}/cdrs", params={"limit": 1, "offset": 2}).json()
               ) == 1  # fmt: skip
    use = api.get(f"/assigned-plans/{one}/usage").json()
    assert (use["records"], use["data_used_mb"], use["countries"][0]["country"]) == (3, 6, "IN")
    gone = {"to": f"{at - timedelta(days=2):%Y-%m-%d}"}
    assert api.get(f"/assigned-plans/{one}/cdrs", params=gone).json() == []
    assert api.get(f"/assigned-plans/{one}/usage", params=gone).json()["records"] == 0
    # The accounts above are owed for the activation, though nobody pressed anything.
    with _db(admin) as db:
        rating.rate_usage(db)
        assert db.scalar(select(func.count()).select_from(RatedCharge).where(
            RatedCharge.customer_service_id == one))  # fmt: skip

    # Earlier eSIMs: ended ones stay visible as not active.
    third = {**_order(small, "D-4"), "customer": {"email": "ravi@example.com"}}
    old = api.post("/assigned-plans", third).json()
    act = f"/assigned-plans/{old['plan']['id']}/activate"
    assert api.post(act).json()["status"] == api.post(act).json()["status"] == "active"
    with _db(admin) as db:
        db.get(CustomerService, old["plan"]["id"]).expires_at = datetime.now(UTC) - timedelta(1)
        db.commit()
    assert api.get(f"/assigned-plans/{old['plan']['id']}").json()["status"] == "expired"
    rows = api.get("/esims", params={"active": False}).json()
    assert [(r["iccid"], r["customer_email"]) for r in rows] == [
        (old["esim"]["iccid"], "ravi@example.com")]  # fmt: skip
    assert [r["iccid"] for r in api.get("/esims", params={"active": True}).json()] == [iccid]
    seen = api.get("/details", params={"email": "ravi@example.com"}).json()["esims"][0]
    assert seen["active"] is False and seen["plans"][0]["status"] == "expired"

    stock = api.get("/inventory").json()
    assert (stock["total"], stock["available"], stock["active"]) == (3, 1, 1)
    assert stock["catalogues"][0]["available"] == 1
    page = api.get("/esims", params={"limit": 2}).json()
    rest = api.get("/esims", params={"limit": 2, "after": page[-1]["iccid"]}).json()
    assert len(page) == 2 and len(rest) == 1
    # One still in stock: its state, never its code.
    [spare] = api.get("/esims", params={"status": "available"}).json()
    e = api.get(f"/esims/{spare['iccid']}").json()
    assert e["install"] is None and e["customer"] is None and e["plans"] == []
    assert api.get("/details", params={"iccid": spare["iccid"]}).status_code == 404


def test_b2c_never_shows_another_partner(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop, mine, _ = _b2c_shop(admin, "live")
    for n in (1, 2):
        _allot(admin, _sim(admin, shop["sid"], n), shop["pid"])
    a = mine.post("/assigned-plans", _order(_india(mine), "A-1")).json()
    iccid, plan = a["esim"]["iccid"], a["plan"]["id"]
    other, _ = setup_partner(admin)
    admin.put(f"{API}/tenants/{other}/modules/catalogue", json={"enabled": True})
    _access(admin, other, "b2c")
    theirs = _b2c(admin, _key(admin, other, "b2c", "live"))
    test_key = _b2c(admin, _key(admin, shop["pid"], "b2c", "sandbox"))
    for api in (theirs, test_key):
        for path in (f"/assigned-plans/{plan}", f"/assigned-plans/{plan}/usage",
                     f"/assigned-plans/{plan}/cdrs", f"/esims/{iccid}", f"/details?id={plan}",
                     f"/details?iccid={iccid}", "/details?email=asha@example.com"):  # fmt: skip
            r = api.get(path)
            assert r.status_code == 404 and _code(r) == "not_found", path
        for do in ("activate", "cancel"):
            assert api.post(f"/assigned-plans/{plan}/{do}").status_code == 404
        assert api.get("/assigned-plans").json() == []
    assert theirs.get("/plans").json() == theirs.get("/esims").json() == []
    assert theirs.get("/inventory").json()["total"] == 0
    assert theirs.get("/wallet/transactions").json() == []
    assert _code(theirs.post("/assigned-plans", _order(_india(mine), "A-1"))) == "plan_not_found"
    assert mine.get(f"/assigned-plans/{plan}").json()["status"] == "ready"  # untouched
    # A B2B order of the same account is not this portal's.
    _access(admin, shop["pid"], "b2b")
    _wallet(admin, shop["pid"], 200)
    b2b = _b2b(admin, _key(admin, shop["pid"], "b2b", "live"))
    o = b2b.post("/orders", _order(_india(mine), "B-1"))
    assert o.status_code == 201, o.text
    assert [x["id"] for x in mine.get("/assigned-plans").json()] == [plan]
    assert b2b.get(f"/orders/{plan}").status_code == 404


def test_b2c_wallet_and_transactions(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop, api, _ = _b2c_shop(admin, "live")
    pid = shop["pid"]
    for n in (1, 2):
        _allot(admin, _sim(admin, shop["sid"], n), pid)
    _wallet(admin, pid)
    plan = _india(api)
    assert plan["unavailable_reason"] == "insufficient_balance"
    r = api.post("/assigned-plans", _order(plan, "W-1"))
    assert r.status_code == 402 and _code(r) == "insufficient_balance"
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 200})
    a = api.post("/assigned-plans", _order(plan, "W-1")).json()
    assert a["plan"]["cost"] == 75 and api.get("/wallet").json()["balance"] == 125
    rows = api.get("/wallet/transactions").json()
    assert [(x["type"], x["amount"], x["assigned_id"]) for x in rows] == [
        ("sale", -75, a["plan"]["id"]), ("top_up", 200, None)]  # fmt: skip
    today = datetime.now(UTC).date()
    day = timedelta(days=1)
    ask = "/wallet/transactions"
    for params, n in (
        ({"date": today}, 2), ({"date": today - day}, 0), ({"from": today, "to": today}, 2),
        ({"from": today + day}, 0), ({"to": today - day}, 0), ({"type": "sale"}, 1),
        ({"before": rows[0]["id"]}, 1),
    ):  # fmt: skip
        assert len(api.get(ask, params=params).json()) == n, params
    for params in ({"from": today, "to": today - day}, {"date": today, "from": today}):
        r = api.get(ask, params=params)
        assert r.status_code == 422 and _code(r) == "invalid_dates"
    # Limits hold here too.
    one = _b2c(admin, _key(admin, pid, "b2c", "live", limits={"daily_spend": 50}))
    assert _code(one.post("/assigned-plans", _order(plan, "W-2"))) == "daily_limit_reached"
    assert _balance(admin, pid) == 125


def test_b2c_development_touches_nothing_real(admin: Session, stripe: FakeStripe,  # noqa: F811
                                              mails: list[str]) -> None:  # fmt: skip
    shop, api, _ = _b2c_shop(admin, "sandbox")
    pid = shop["pid"]
    _wallet(admin, pid, 10)
    mails.clear()
    plan = _india(api)  # no stock and too little money: a test doesn't care
    assert plan["available"] is True
    r = api.post("/assigned-plans", _order(plan, "T-1", email_customer=True))
    assert r.status_code == 201, r.text
    a = r.json()
    one, iccid = a["plan"]["id"], a["esim"]["iccid"]
    assert a["environment"] == "sandbox" and ".invalid" in a["esim"]["install"]["smdp_address"]
    assert api.post("/assigned-plans", _order(plan, "T-1")).json() == a
    ravi = {"customer": {"email": "ravi@example.com"}}
    assert _code(api.post("/assigned-plans", {**_order(plan, "T-1"), **ravi})) == "reference_used"
    assert _code(api.post("/assigned-plans", {**_order(plan, "T-9", iccid=iccid), **ravi})
                 ) == "esim_not_found"  # fmt: skip
    two = api.post("/assigned-plans", _order(plan, "T-2", iccid=iccid)).json()["plan"]["id"]
    assert api.get(f"/assigned-plans/{one}/cdrs").json() == []
    assert api.post(f"/assigned-plans/{one}/activate").json()["status"] == "active"
    assert api.post(f"/assigned-plans/{one}/activate").status_code == 200
    d = api.get("/details", params={"iccid": iccid}).json()
    assert [p["status"] for p in d["esims"][0]["plans"]] == ["active", "ready"]
    assert d == api.get("/details", params={"email": "asha@example.com"}).json()
    assert [p["id"] for p in api.get("/details", params={"id": two}).json()["esims"][0]["plans"]
            ] == [two]  # fmt: skip
    cdrs = api.get(f"/assigned-plans/{one}/cdrs").json()
    use = api.get(f"/assigned-plans/{one}/usage").json()
    assert len(cdrs) == use["records"] == 3
    assert use["data_used_mb"] == sum(c["data_mb"] for c in cdrs)
    assert api.get(f"/assigned-plans/{two}/cdrs").json() == []
    assert _code(api.post("/assigned-plans", _order(plan, "T-3", simulate="insufficient_balance"))
                 ) == "insufficient_balance"  # fmt: skip
    w = api.post("/assigned-plans", _order(plan, "T-4", simulate="awaiting_stock")).json()
    assert w["esim"] is None and w["plan"]["status"] == "awaiting_stock"
    assert api.post(f"/assigned-plans/{w['plan']['id']}/cancel").json()["status"] == "cancelled"
    assert _code(api.post(f"/assigned-plans/{one}/cancel")) == "already_issued"
    stock = api.get("/inventory").json()
    assert stock["active"] == 1 and stock["available"] == 5
    assert stock["total"] == len(api.get("/esims").json()) == 6
    assert [e["iccid"] for e in api.get("/esims", params={"active": True}).json()] == [iccid]
    assert api.get(f"/esims/{iccid}").json()["customer"]["email"] == "asha@example.com"
    assert len(api.get("/assigned-plans", params={"date": datetime.now(UTC).date()}).json()) == 3

    assert api.get("/wallet").json()["balance"] == _balance(admin, pid) == 10 and mails == []
    with _db(admin) as db:
        assert db.scalar(select(StoreOrder)) is None and db.scalar(select(ApiTestOrder)) is None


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
