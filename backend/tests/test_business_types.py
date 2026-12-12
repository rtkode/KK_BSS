"""Partner business types in three layers, Retail enabling the storefront, and billing models:
only wallet billing uses a wallet, only postpaid has a credit limit."""

from __future__ import annotations

from typing import Any

import pytest

from app.services import business_types as bt
from tests.conftest import Session
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_reports import _selling_shop
from tests.test_storefronts import PARTNERS, STORE

API = "/api/v1/partners"


def _start(s: Session, types: list[str], code: str = "NOVA", **extra: Any) -> Any:
    return s.post(API, json={"business_types": types, "name": f"{code} Ltd", "code": code, **extra})


def _basics(s: Session, pid: str, types: list[str], **extra: Any) -> Any:
    d = s.get(f"{API}/{pid}").json()
    body = {"business_types": types, "name": d["name"], "code": d["profile"]["code"], **extra}
    return s.put(f"{API}/{pid}/basics", json=body)


def test_rules() -> None:
    assert bt.clean(["retail", "travel", "mvno"]) == ["mvno", "travel", "retail"]
    assert bt.clean(["travel", "distributor"]) == ["travel", "distributor"]
    for bad in (["retail"], ["mvne"], ["travel", "mvne", "wholesale"], ["travel", "affiliate"],
                ["travel", "nope"]):  # fmt: skip
        with pytest.raises(bt.BusinessTypeError):
            bt.clean(bad)
    with pytest.raises(bt.BusinessTypeError):
        bt.clean(["travel", "wholesale"], reseller=True)
    assert bt.clean(["travel", "enterprise", "retail"], reseller=True)
    assert bt.segment_of(["mvno", "travel", "wholesale", "retail"]) == "wholesale"
    assert bt.from_segment("retail") == ["travel", "retail"]
    assert bt.from_segment("mvno", has_shop=True) == ["mvno", "retail"]
    assert bt.from_segment("distributor", reseller=True) == ["travel"]


def test_partner_creation_takes_layers(admin: Session) -> None:
    opts = admin.get(f"{API}/options").json()
    assert [layer["key"] for layer in opts["business_layers"]] == ["top", "second", "third"]
    assert opts["business_soon"] == ["affiliate"]

    assert _start(admin, ["retail"]).status_code == 422  # needs MVNO or Travel
    assert _start(admin, ["travel", "mvne", "distributor"]).status_code == 422
    assert _start(admin, ["travel", "affiliate"]).status_code == 422
    r = _start(admin, ["travel", "mvno", "wholesale", "retail"])
    assert r.status_code == 201, r.text
    prof = r.json()["profile"]
    assert prof["business_types"] == ["mvno", "travel", "wholesale", "retail"]
    assert prof["segment"] == "wholesale"
    row = next(i for i in admin.get(API).json()["items"] if i["code"] == "NOVA")
    assert row["business_types"] == prof["business_types"]

    # Resellers can't hand on inventory, so MVNE / Wholesale / Distributor are closed to them.
    assert _start(admin, ["travel", "distributor"], "RS1", type="reseller").status_code == 422
    assert _start(admin, ["travel", "enterprise"], "RS2", type="reseller").status_code == 201

    # Older clients still sending one segment get the matching types.
    r = admin.post(API, json={"segment": "retail", "name": "Old Shop", "code": "OLD"})
    assert r.json()["profile"]["business_types"] == ["travel", "retail"]


def test_storefront_needs_retail(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, slug, _, _ = _selling_shop(admin)
    shops = admin.get("/api/v1/storefronts/accounts").json()
    assert next(a for a in shops if a["id"] == pid)["retail"] is True
    assert admin.client.get(f"{STORE}/stores/{slug}").status_code == 200

    # Taking Retail away closes the shop, only once confirmed.
    r = _basics(admin, pid, ["travel"])
    assert r.status_code == 409 and "confirm_storefront_off" in r.text
    r = _basics(admin, pid, ["travel"], confirm_storefront_off=True)
    assert r.status_code == 200, r.text
    sf = admin.get(f"/api/v1/storefronts/{pid}").json()
    assert sf["enabled"] is False and sf["account"]["retail"] is False
    assert next(c for c in sf["checks"] if c["key"] == "retail")["done"] is False
    assert admin.client.get(f"{STORE}/stores/{slug}").status_code != 200
    # It can't be opened again without Retail.
    r = admin.post(f"/api/v1/storefronts/{pid}/status", json={"enabled": True})
    assert r.status_code == 422 and "Retail" in r.text
    assert not any(i["key"] == "shop" for i in admin.get(f"{API}/{pid}").json()["onboarding"])

    assert _basics(admin, pid, ["travel", "retail"]).status_code == 200
    r = admin.post(f"/api/v1/storefronts/{pid}/status", json={"enabled": True})
    assert r.status_code == 200, r.text


def test_wallet_only_for_wallet_billing(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, _, _, _ = _selling_shop(admin)
    put = lambda body: admin.put(f"{PARTNERS}/{pid}/commercial", json=body)  # noqa: E731

    r = put({"billing_model": "wallet", "credit_limit": "500"})
    assert r.status_code == 200 and r.json()["profile"]["credit_limit"] is None
    assert admin.post(f"/api/v1/wallets/{pid}/top-ups", json={"amount": 50}).status_code == 201

    # Postpaid: invoices and a credit limit; the old wallet is kept but can't be used.
    r = put({"billing_model": "postpaid", "payment_terms_days": 30, "credit_limit": "500"})
    assert r.status_code == 200 and r.json()["profile"]["credit_limit"] == 500
    w = admin.get(f"/api/v1/wallets/{pid}").json()["wallet"]
    assert w["on_wallet"] is False and w["can_manage"] is False
    r = admin.post(f"/api/v1/wallets/{pid}/top-ups", json={"amount": 50})
    assert r.status_code == 409 and "not_on_wallet" in r.text
    assert admin.post(f"/api/v1/wallets/{pid}/adjustments",
                      json={"amount": 5, "reason": "Late fix"}).status_code == 409  # fmt: skip

    # Prepaid: the platform's gateway takes the money; no wallet, no credit limit.
    r = put({"billing_model": "prepaid", "credit_limit": "500"})
    assert r.status_code == 200 and r.json()["profile"]["credit_limit"] is None
    assert admin.post(f"/api/v1/wallets/{pid}/top-ups", json={"amount": 50}).status_code == 409


def test_billing_type_usage_by_default(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, _, _, _ = _selling_shop(admin)
    assert admin.get(f"{PARTNERS}/{pid}").json()["profile"]["billing_type"] == "usage"
    assert "fixed" in admin.get(f"{PARTNERS}/options").json()["billing_types"]
    put = lambda body: admin.put(f"{PARTNERS}/{pid}/commercial", json=body)  # noqa: E731
    r = put({"billing_model": "prepaid", "billing_type": "fixed"})
    assert r.status_code == 200 and r.json()["profile"]["billing_type"] == "fixed"
    # Left out = usage based again; anything else is refused.
    assert put({"billing_model": "prepaid"}).json()["profile"]["billing_type"] == "usage"
    assert put({"billing_model": "prepaid", "billing_type": "monthly"}).status_code == 422
