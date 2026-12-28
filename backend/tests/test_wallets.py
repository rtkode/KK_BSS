"""Prepaid wallets: a partner on wallet billing pays each shop sale from its wallet.

Nova Mobile (see test_reports) pays the platform 153.60 for the 1 GB plan and 75.00 for the
500 MB plan at its rate card. Nova's shop takes test payments; these tests switch on
WALLET_CHARGE_TEST_ORDERS so the wallet sees them (by default only live sales do).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text

from app.core.config import Settings
from app.core.deps import Mailer
from app.core.instance import DatabaseConfig
from app.services import stripe_api
from tests.conftest import Session, make_settings
from tests.test_network import partner_with_admin
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_reports import WHSEC, _buy, _refund, _selling_shop
from tests.test_storefronts import PARTNERS, STORE

W = "/api/v1/wallets"
UNAVAILABLE = "This plan is temporarily unavailable. Please try again later."


@pytest.fixture
def settings(tmp_path: Path, fresh_db: DatabaseConfig) -> Settings:
    return make_settings(tmp_path, wallet_charge_test_orders=True)


def _on_wallet(admin: Session, pid: str) -> None:
    r = admin.put(
        f"{PARTNERS}/{pid}/commercial",
        json={
            "billing_model": "wallet",
            "wallet_threshold": 5,
            "billing_email": "ap@nova.example.com",
        },
    )
    assert r.status_code == 200, r.text


def _plans(admin: Session, slug: str) -> dict[str, dict[str, Any]]:
    return {p["data"]: p for p in admin.client.get(f"{STORE}/stores/{slug}/destinations/IN"
                                                   ).json()["plans"]}  # fmt: skip


def _checkout(admin: Session, slug: str, plan: dict[str, Any], n: int) -> Any:
    body = {"plan_id": plan["id"], "email": f"buyer{n}@example.com", "country": "IN"}
    return admin.client.post(f"{STORE}/stores/{slug}/checkout", json=body)


def _event(admin: Session, hook: str, kind: str, order_id: str, **obj: Any) -> str:
    payload = json.dumps({"id": f"evt_{order_id}_{kind}", "type": kind, "livemode": False,
                          "data": {"object": {"id": "cs_test_1", "metadata": {
                              "order_id": order_id}, **obj}}}).encode()  # fmt: skip
    r = admin.client.post(
        hook, content=payload, headers={"stripe-signature": stripe_api.sign(payload, WHSEC)}
    )
    return str(r.json()["result"])


def test_wallet_pays_sales_and_stops_them_when_empty(admin: Session, stripe: FakeStripe  # noqa: F811
                                                     ) -> None:  # fmt: skip
    pid, slug, nova, hook = _selling_shop(admin)
    shown = _plans(admin, slug)
    big, small = shown["1 GB"], shown["500 MB"]
    _on_wallet(admin, pid)

    # A new wallet is empty: nothing is on sale, and a page left open is turned away with a
    # neutral message, nothing else.
    assert admin.client.get(f"{STORE}/stores/{slug}/destinations").json() == []
    w = admin.get(f"{W}/{pid}").json()["wallet"]
    assert (w["balance"], w["currency"], w["state"], w["can_manage"]) == (0, "USD", "paused", True)
    r = _checkout(admin, slug, big, 1)
    assert r.status_code == 409 and r.json() == {"detail": [UNAVAILABLE]}
    assert not any(x in r.text.lower() for x in ("wallet", "balance", "fund", "credit"))
    w = admin.get(f"{W}/{pid}").json()["wallet"]
    assert w["refused_sales"] == 1 and "balance" in w["last_refusal_reason"]

    # The platform tops it up and sets the alert level; sales start again by themselves.
    r = admin.post(
        f"{W}/{pid}/top-ups", json={"amount": 200, "reference": "TT-1001", "note": "Wire received"}
    )
    assert r.status_code == 201, r.text
    assert admin.put(f"{W}/{pid}/settings", json={"threshold": 100}).status_code == 200
    w = admin.get(f"{W}/{pid}").json()["wallet"]
    assert (w["balance"], w["available"], w["state"], w["refused_sales"]) == (200, 200, "ok", 0)

    # While the customer pays, the cost (Nova's rate card price, not the shop price) is held.
    r = _checkout(admin, slug, big, 2)
    assert r.status_code == 200, r.text
    d = admin.get(f"{W}/{pid}").json()
    assert (d["wallet"]["balance"], d["wallet"]["reserved"], d["wallet"]["available"]) == (
        200, 153.6, 46.4)  # fmt: skip
    assert d["wallet"]["state"] == "low" and len(d["holds"]) == 1
    # ... so a second sale can't spend the same money.
    assert _checkout(admin, slug, small, 3).status_code == 409

    # Paid: the hold becomes a sale on the ledger.
    order_id = r.json()["order_id"]
    assert _event(admin, hook, "checkout.session.completed", order_id, payment_status="paid",
                  status="complete", payment_intent="pi_2") == "paid"  # fmt: skip
    d = admin.get(f"{W}/{pid}").json()
    assert (d["wallet"]["balance"], d["wallet"]["reserved"]) == (46.4, 0)
    assert [(e["kind"], e["amount"], e["balance_after"]) for e in d["entries"]] == [
        ("sale", -153.6, 46.4), ("top_up", 200, 200)]  # fmt: skip
    assert d["entries"][0]["seller_name"] == "Nova Mobile" and d["period"]["sale_count"] == 1

    # A refund to the customer pays the cost back.
    _refund(admin, hook, 2)
    d = admin.get(f"{W}/{pid}").json()
    assert d["wallet"]["balance"] == 200 and d["entries"][0]["kind"] == "refund"

    # Nova sees its own wallet and the notice, but not the platform's note or who entered it.
    me = nova.get(f"{W}/me").json()
    assert me["on_wallet"] and me["available"] == 200 and me["currency"] == "USD"
    mine = nova.get(f"{W}/{pid}").json()
    top = mine["entries"][-1]
    assert top["reference"] == "TT-1001" and top["note"] is None
    assert top["created_by"] != "admin@example.com" and not mine["wallet"]["can_manage"]
    # Nobody tops up their own wallet.
    assert nova.post(f"{W}/{pid}/top-ups", json={"amount": 10}).status_code == 403
    assert nova.get(W).json()["wallets"][0]["own"] is True

    csv = admin.get(f"{W}/{pid}/entries.csv")
    assert csv.status_code == 200 and "TT-1001" in csv.text and "Wire received" in csv.text

    log = admin.get("/api/v1/audit-logs", params={"action": "wallet."}).json()["items"]
    assert {"wallet.topped_up", "wallet.settings_changed", "wallet.billing_on"} <= {
        x["action"] for x in log}  # fmt: skip


def test_failed_payment_lets_the_hold_go(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, slug, _, hook = _selling_shop(admin)
    _on_wallet(admin, pid)
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 100})
    r = _checkout(admin, slug, _plans(admin, slug)["500 MB"], 1)
    assert admin.get(f"{W}/{pid}").json()["wallet"]["reserved"] == 75
    assert _event(admin, hook, "checkout.session.expired", r.json()["order_id"],
                  status="expired", payment_status="unpaid") == "expired"  # fmt: skip
    w = admin.get(f"{W}/{pid}").json()["wallet"]
    assert (w["balance"], w["reserved"], w["available"]) == (100, 0, 100)


def test_corrections_and_access(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, _, nova, _ = _selling_shop(admin)
    _on_wallet(admin, pid)
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 50})
    assert admin.post(f"{W}/{pid}/adjustments", json={"amount": -20, "reason": ""}
                      ).status_code == 422  # fmt: skip
    r = admin.post(f"{W}/{pid}/adjustments", json={"amount": -20, "reason": "Entered twice"})
    assert r.status_code == 201 and r.json()["wallet"]["balance"] == 30
    # Nova sees why its wallet was corrected.
    assert nova.get(f"{W}/{pid}").json()["entries"][0]["note"] == "Entered twice"
    # The currency is fixed once the wallet has been used.
    assert admin.put(f"{W}/{pid}/settings", json={"currency": "EUR", "threshold": 5}
                     ).status_code == 409  # fmt: skip

    # Another partner never sees Nova's wallet; a partner not on wallet billing has none.
    other_id, other = partner_with_admin(admin, "Globex")
    assert other.get(f"{W}/{pid}").status_code in (403, 404)
    assert other.get(f"{W}/me").json() == {"on_wallet": False, "state": None, "available": None,
                                           "currency": None, "threshold": None,
                                           "refused_sales": 0}  # fmt: skip
    assert admin.get(f"{W}/{other_id}").status_code == 404
    names = [x["name"] for x in admin.get(W).json()["wallets"]]
    assert names == ["Nova Mobile"]


def test_test_payments_leave_wallets_alone_by_default(admin: Session, stripe: FakeStripe  # noqa: F811
                                                      ) -> None:  # fmt: skip
    admin.client.app.state.settings.wallet_charge_test_orders = False  # the default
    pid, slug, _, hook = _selling_shop(admin)
    _on_wallet(admin, pid)
    _buy(admin, slug, hook, _plans(admin, slug)["1 GB"], 1)  # empty wallet, test mode: sells
    d = admin.get(f"{W}/{pid}").json()
    assert d["entries"] == [] and d["wallet"]["refused_sales"] == 0


def test_warning_emails(admin: Session, stripe: FakeStripe, monkeypatch: pytest.MonkeyPatch  # noqa: F811
                        ) -> None:  # fmt: skip
    sent: list[tuple[str, list[str]]] = []

    def fake_send(self: Mailer, tenant_id: Any, key: str, recipients: list[tuple[str, str]],
                  values: dict[str, str] | None = None) -> bool:  # fmt: skip
        sent.append((key, [e for e, _ in recipients]))
        return True

    monkeypatch.setattr(Mailer, "send", fake_send)
    pid, slug, _, _ = _selling_shop(admin)
    big = _plans(admin, slug)["1 GB"]
    _on_wallet(admin, pid)
    sent.clear()
    assert _checkout(admin, slug, big, 1).status_code == 409
    keys = [k for k, _ in sent]
    assert keys == ["wallet_paused", "wallet_paused_below"]
    assert "ap@nova.example.com" in sent[0][1] and "admin@example.com" in sent[1][1]
    # Turned away again: no second warning until a top-up clears it.
    assert _checkout(admin, slug, big, 2).status_code == 409
    assert len(sent) == 2
    admin.put(f"{W}/{pid}/settings", json={"threshold": 100})
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 200, "reference": "TT-7"})
    assert sent[-1][0] == "wallet_topped_up"
    r = _checkout(admin, slug, big, 3)  # leaves 46.40 available: below 100
    assert r.status_code == 200
    # Both the partner and the account that refills the wallet hear about it.
    assert [k for k, _ in sent[-2:]] == ["wallet_low", "wallet_low_below"]
    assert "ap@nova.example.com" in sent[-2][1] and "admin@example.com" in sent[-1][1]


def test_wallet_billing_needs_a_warning_limit(admin: Session, stripe: FakeStripe  # noqa: F811
                                              ) -> None:  # fmt: skip
    pid, _, _, _ = _selling_shop(admin)
    url = f"{PARTNERS}/{pid}/commercial"
    r = admin.put(url, json={"billing_model": "wallet"})
    assert r.status_code == 422 and "warning limit" in r.text
    assert admin.put(url, json={"billing_model": "wallet", "wallet_threshold": 0}
                     ).status_code == 422  # fmt: skip
    assert admin.put(url, json={"billing_model": "wallet", "wallet_threshold": 40}
                     ).status_code == 200  # fmt: skip
    assert admin.get(f"{W}/{pid}").json()["wallet"]["threshold"] == 40
    # Once set it can be changed but never taken away; saving other details keeps it.
    assert admin.put(url, json={"billing_model": "wallet"}).status_code == 200
    assert admin.get(f"{W}/{pid}").json()["wallet"]["threshold"] == 40
    for bad in ({}, {"threshold": None}, {"threshold": 0}):
        assert admin.put(f"{W}/{pid}/settings", json=bad).status_code == 422
    # Other ways of billing have no wallet and no limit.
    assert admin.put(url, json={"billing_model": "prepaid"}).status_code == 200


def test_plans_the_wallet_cant_pay_for_are_hidden(admin: Session, stripe: FakeStripe  # noqa: F811
                                                  ) -> None:  # fmt: skip
    pid, slug, nova, hook = _selling_shop(admin)
    assert set(_plans(admin, slug)) >= {"1 GB", "500 MB"}
    total = len(_plans(admin, slug))
    _on_wallet(admin, pid)
    hidden = admin.get(f"{W}/{pid}").json()["plans"]
    assert hidden["hidden"] == hidden["total"] >= total

    # 100 covers the 500 MB plan (75.00) but not the 1 GB one (153.60).
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 100})
    shown = _plans(admin, slug)
    assert "500 MB" in shown and "1 GB" not in shown
    # Somebody at the payment page doesn't empty the shelf for everybody else.
    r = _checkout(admin, slug, shown["500 MB"], 1)
    assert r.status_code == 200 and "500 MB" in _plans(admin, slug)
    assert _event(admin, hook, "checkout.session.completed", r.json()["order_id"],
                  payment_status="paid", status="complete", payment_intent="pi_1"
                  ) == "paid"  # fmt: skip
    assert admin.client.get(f"{STORE}/stores/{slug}/destinations").json() == []

    # A refill brings everything back at once, and the partner sees the same figures.
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 500})
    assert len(_plans(admin, slug)) == total
    d = nova.get(f"{W}/{pid}").json()
    assert d["plans"]["hidden"] == 0
    assert (d["period"]["esim"], d["period"]["mvno"]) == (
        {"amount": 75, "count": 1}, {"amount": 0, "count": 0})  # fmt: skip
    entries = f"{W}/{pid}/entries"
    assert [e["service"] for e in nova.get(entries, params={"service": "esim"}).json()
            ] == ["esim"]  # fmt: skip
    assert nova.get(entries, params={"service": "mvno"}).json() == []
    # Money in belongs to neither.
    assert {e["service"] for e in d["entries"] if e["kind"] == "top_up"} == {None}


def test_unused_wallet_follows_the_rate_card(admin: Session, stripe: FakeStripe  # noqa: F811
                                             ) -> None:  # fmt: skip
    """Billing details come before the rate card in the set-up: the wallet opened then takes the
    card's currency, or no sale could ever be paid from it. Once used it never changes."""
    pid, _, _, _ = _selling_shop(admin)
    _on_wallet(admin, pid)
    db_of = admin.client.app.state.database.session  # type: ignore[attr-defined]
    with db_of() as db:
        db.execute(text("UPDATE wallets SET currency = 'INR'"))
        db.commit()
    assert admin.get(W).json()["wallets"][0]["currency"] == "USD"
    admin.post(f"{W}/{pid}/top-ups", json={"amount": 100})
    with db_of() as db:
        db.execute(text("UPDATE wallets SET currency = 'INR'"))
        db.commit()
    assert admin.get(W).json()["wallets"][0]["currency"] == "INR"
