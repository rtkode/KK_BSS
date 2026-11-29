"""Customers signing in to the shop with an emailed code, and one owner per eSIM."""

from __future__ import annotations

import threading
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.models import CustomerService, CustomerSim, MailLog
from app.services import customer_auth
from app.services import fulfilment as ful
from tests.conftest import Session
from tests.test_customers import CUST, _pay, _shop, _sim
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_storefronts import PARTNERS, STORE


def _order(c: Any, slug: str, email: str) -> str:
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {
        "plan_id": plan["id"],
        "email": email,
        "customer": {"first_name": "A", "last_name": "B"},
    }
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code == 200, r.text
    return str(r.json()["order_id"])


def test_one_esim_never_goes_to_two_customers(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    """Two paid orders wait for stock; one eSIM arrives; both are issued at the same moment."""
    shop = _shop(admin)
    c = admin.client
    for email in ("one@example.com", "two@example.com"):
        _pay(admin, shop, _order(c, shop["slug"], email))
    waiting = admin.get(f"{CUST}/services", params={"tenant_id": shop["pid"]}).json()
    assert [s["status"] for s in waiting] == ["awaiting_stock", "awaiting_stock"]
    sim_id = _sim(admin, shop["sid"], 77)

    database = c.app.state.database
    settings = c.app.state.settings
    results: list[bool] = []
    barrier = threading.Barrier(2)

    def issue(service_id: str) -> None:
        with database.session() as db:
            s = db.get(CustomerService, service_id)
            assert s is not None
            barrier.wait()
            ok = ful.retry(db, settings, lambda *a: True, s)
            db.commit()
            results.append(ok)

    threads = [threading.Thread(target=issue, args=(s["id"],)) for s in waiting]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert sorted(results) == [False, True]

    with database.session() as db:
        owners = db.scalars(select(CustomerSim).where(CustomerSim.sim_id == sim_id)).all()
        assert len(owners) == 1
        holders = db.scalars(select(CustomerService).where(CustomerService.sim_id == sim_id)).all()
        assert len(holders) == 1 and holders[0].customer_id == owners[0].customer_id
        # The database itself refuses a second owner for the same eSIM.
        other = next(s for s in waiting if s["id"] != holders[0].id)
        db.add(CustomerSim(sim_id=sim_id, customer_id=other["customer_id"],
                           tenant_id=owners[0].tenant_id, iccid=owners[0].iccid))  # fmt: skip
        with pytest.raises(IntegrityError):
            db.flush()


def test_sign_in_with_code_and_customer_area(admin: Session, stripe: FakeStripe,  # noqa: F811
                                             monkeypatch: Any) -> None:  # fmt: skip
    shop = _shop(admin)
    slug, c = shop["slug"], admin.client
    acc = f"{STORE}/stores/{slug}/account"
    assert c.get(f"{STORE}/stores/{slug}").json()["accounts"] is True

    # A customer who bought before.
    _sim(admin, shop["sid"], 5)
    _pay(admin, shop, _order(c, slug, "Asha@Example.com"))

    codes = iter(["111111", "222222", "333333"])
    monkeypatch.setattr(customer_auth.secrets, "randbelow", lambda n: int(next(codes)))
    assert c.post(f"{acc}/code", json={"email": "asha@example.com"}).json() == {"sent": True}
    # A newer code replaces the first one.
    assert c.post(f"{acc}/code", json={"email": "asha@example.com"}).status_code == 200
    r = c.post(f"{acc}/verify", json={"email": "asha@example.com", "code": "111111"})
    assert r.status_code == 422
    r = c.post(f"{acc}/verify", json={"email": "asha@example.com", "code": "999999"})
    assert r.status_code == 422 and "tries left" in r.text
    r = c.post(f"{acc}/verify", json={"email": "ASHA@example.com", "code": "222 222"})
    assert r.status_code == 200, r.text
    me = r.json()
    assert me["created"] is False and me["customer"]["email"] == "asha@example.com"
    assert len(me["services"]) == 1 and me["services"][0]["status"] == "ready"
    assert me["services"][0]["iccid"] and me["services"][0]["can_resend"] is True
    assert len(me["orders"]) == 1 and me["orders"][0]["status"] == "paid"
    # The code works once.
    r = c.post(f"{acc}/verify", json={"email": "asha@example.com", "code": "222222"})
    assert r.status_code == 422

    auth = {"Authorization": f"Bearer {me['token']}"}
    assert c.get(acc).status_code == 401
    got = c.get(acc, headers=auth).json()
    assert got["help"]["shop_name"] and got["services"][0]["id"] == me["services"][0]["id"]
    r = c.put(acc, headers=auth, json={"first_name": "Asha", "phone": "+91 98765 43210"})
    assert r.status_code == 200 and r.json()["customer"]["phone"] == "+91 98765 43210"
    sid = me["services"][0]["id"]
    r = c.post(f"{acc}/services/{sid}/resend", headers=auth)
    assert r.status_code == 200, r.text
    with c.app.state.database.session() as db:
        keys = [m.template_key for m in db.scalars(select(MailLog).where(
            MailLog.to_email == "asha@example.com"))]  # fmt: skip
    assert "customer_login_code" in keys and keys.count("customer_esim") == 2

    # Sign up: a new email makes a new customer.
    assert c.post(f"{acc}/code", json={"email": "new@example.com"}).status_code == 200
    r = c.post(f"{acc}/verify", json={"email": "new@example.com", "code": "333333",
                                      "first_name": "Ravi"})  # fmt: skip
    assert r.status_code == 200 and r.json()["created"] is True
    assert r.json()["services"] == [] and r.json()["customer"]["first_name"] == "Ravi"

    # Signing out ends the session; blocking ends every session.
    assert c.post(f"{acc}/sign-out", headers=auth).status_code == 200
    assert c.get(acc, headers=auth).status_code == 401
    new_auth = {"Authorization": f"Bearer {r.json()['token']}"}
    cid = admin.get(CUST, params={"tenant_id": shop["pid"], "q": "new@"}).json()["items"][0]["id"]
    assert admin.put(f"{CUST}/{cid}", json={"status": "blocked"}).status_code == 200
    assert c.get(acc, headers=new_auth).status_code == 401

    # The customer area needs the Customers module.
    mods = {"catalogue": "full", "storefront": "full", "billing": "full", "support": "off"}
    assert admin.put(f"{PARTNERS}/{shop['pid']}/access", json={"modules": mods}).status_code == 200
    assert c.get(f"{STORE}/stores/{slug}").json()["accounts"] is False
    assert c.post(f"{acc}/code", json={"email": "asha@example.com"}).status_code == 404
