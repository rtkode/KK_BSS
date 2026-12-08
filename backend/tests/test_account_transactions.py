"""Accounts > Transactions: expenses and extra income booked by hand, and the net profit they make
in the account's own profit and loss.

Nova's test sales (see test_reports) make it a gross profit of 62.39. It then books 100 of
corporate income and 30 + 20 of expenses, so its net profit is 62.39 + 100 - 50 = 112.39.
"""

from __future__ import annotations

from typing import Any

from app.models.base import utcnow
from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_reports import REP, _buy, _selling_shop
from tests.test_storefronts import PARTNERS, STORE

ACC = "/api/v1/accounts"


def _cat(meta: dict[str, Any], name: str) -> str:
    return str(next(c["id"] for c in meta["categories"] if c["name"] == name))


def _book(s: Session, **body: Any) -> dict[str, Any]:
    body.setdefault("booked_on", utcnow().date().isoformat())
    body.setdefault("currency", "USD")
    r = s.post(f"{ACC}/transactions", json=body)
    assert r.status_code == 201, r.text
    out: dict[str, Any] = r.json()
    return out


def test_transactions_make_the_net_profit(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    pid, slug, nova, hook = _selling_shop(admin)
    plans = {p["data"]: p for p in admin.client.get(f"{STORE}/stores/{slug}/destinations/IN"
                                                    ).json()["plans"]}  # fmt: skip
    _buy(admin, slug, hook, plans["1 GB"], 1)
    _buy(admin, slug, hook, plans["500 MB"], 2)

    meta = nova.get(f"{ACC}/meta").json()
    assert meta["can_manage"] and not meta["is_platform"]
    assert [a["name"] for a in meta["accounts"]] == ["Nova Mobile"]
    assert meta["accounts"][0]["currency"] == "USD"  # the currency it sells in
    corporate = _cat(meta, "Corporate and custom plans")
    printing = _cat(meta, "Printing and brochures")
    promo = _cat(meta, "Promotion and advertising")

    inc = _book(nova, kind="income", category_id=corporate, amount="100.00",
                description="Custom plan for Acme Corp staff", counterparty="Acme Corp",
                reference="INV-0042")  # fmt: skip
    assert inc["own"] and not inc["entered_above"] and inc["created_by"]
    _book(nova, kind="expense", category_id=printing, amount=30, description="Brochures")
    # The platform books one for Nova: it lands in Nova's books, not the platform's.
    by_platform = _book(admin, tenant_id=pid, kind="expense", category_id=promo, amount=20,
                        description="Share of the airport stand")  # fmt: skip
    assert not by_platform["own"] and by_platform["account_name"] == "Nova Mobile"

    # Wrong kind of category, a category of another account, a zero amount.
    bad = nova.post(f"{ACC}/transactions", json={
        "kind": "expense", "category_id": corporate, "amount": 5, "currency": "USD",
        "booked_on": utcnow().date().isoformat(), "description": "x"})  # fmt: skip
    assert bad.status_code == 422
    assert nova.post(f"{ACC}/transactions", json={
        "kind": "expense", "amount": 0, "currency": "USD",
        "booked_on": utcnow().date().isoformat(), "description": "x"}).status_code == 422  # fmt: skip

    # Nova's list: who booked the platform's line shows only as the account above.
    lst = nova.get(f"{ACC}/transactions").json()
    assert lst["total_rows"] == 3
    assert lst["totals"] == [{"currency": "USD", "income": 100.0, "expenses": 50.0,
                              "net": 50.0, "count": 3}]  # fmt: skip
    mine = {r["description"]: r for r in lst["rows"]}
    above = mine["Share of the airport stand"]
    assert above["entered_above"] and above["created_by"] is None
    assert nova.get(f"{ACC}/transactions", params={"kind": "income"}).json()["total_rows"] == 1
    assert nova.get(f"{ACC}/transactions", params={"q": "acme"}).json()["total_rows"] == 1
    csv = nova.get(f"{ACC}/transactions", params={"format": "csv"})
    assert csv.headers["content-type"].startswith("text/csv") and "INV-0042" in csv.text

    # The platform sees Nova's transactions, and who booked them.
    plat = admin.get(f"{ACC}/transactions").json()
    assert plat["total_rows"] == 3
    assert all(r["created_by"] for r in plat["rows"])

    # Nova's P&L (live and test together): below the gross profit, other income, expenses by
    # category and the net profit.
    pnl = nova.get(f"{REP}/pnl", params={"mode": "all"}).json()
    lines = {ln["key"]: ln for ln in pnl["lines"]}
    assert lines["profit"]["total"] == 62.39
    assert lines["other_income"]["total"] == 100.0 and lines["expenses"]["total"] == 50.0
    assert lines["expense:Printing and brochures"]["total"] == 30.0
    assert lines["expense:Printing and brochures"]["sub"]
    assert lines["net_profit"]["total"] == 112.39
    assert lines["net_margin"]["total"] == round(112.39 / (290.99 + 100) * 100, 1)
    keys = [ln["key"] for ln in pnl["lines"]]
    assert keys.index("margin") < keys.index("other_income") < keys.index("net_profit")
    o = nova.get(f"{REP}/overview", params={"mode": "all"}).json()["booked"]
    assert (o["count"], o["other_income"], o["expenses"], o["net_profit"]) == (3, 100.0, 50.0,
                                                                              112.39)  # fmt: skip
    pcsv = nova.get(f"{REP}/pnl", params={"mode": "all", "format": "csv"}).text
    assert "Net profit" in pcsv and "  Printing and brochures" in pcsv

    # Test payments only: a rehearsal of the shop, the real money stays out.
    test = {ln["key"] for ln in nova.get(f"{REP}/pnl", params={"mode": "test"}).json()["lines"]}
    assert "net_profit" not in test
    assert nova.get(f"{REP}/overview", params={"mode": "test"}).json()["booked"] is None

    # The platform's own P&L is untouched by Nova's books.
    plines = {ln["key"]: ln for ln in admin.get(f"{REP}/pnl", params={"mode": "all"}
                                                ).json()["lines"]}  # fmt: skip
    assert plines["other_income"]["total"] == 0 and plines["expenses"]["total"] == 0
    assert plines["net_profit"]["total"] == plines["profit"]["total"]

    # Change and delete, both in the audit log.
    edit = nova.put(f"{ACC}/transactions/{inc['id']}", json={
        "kind": "income", "category_id": corporate, "amount": "120", "currency": "USD",
        "booked_on": inc["booked_on"], "description": inc["description"]})  # fmt: skip
    assert edit.status_code == 200 and edit.json()["amount"] == 120.0
    assert nova.delete(f"{ACC}/transactions/{by_platform['id']}").status_code == 204
    after = {ln["key"]: ln["total"] for ln in nova.get(f"{REP}/pnl", params={"mode": "all"}
                                                       ).json()["lines"]}  # fmt: skip
    assert after["net_profit"] == round(62.39 + 120 - 30, 2)
    log = admin.get("/api/v1/audit-logs", params={"limit": 50}).text
    assert "account_transaction.update" in log and "account_transaction.delete" in log


def test_categories_and_who_sees_what(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    globex_id, globex = partner_with_admin(admin, "Globex")
    for pid in (acme_id, globex_id):
        r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"reporting": "full"}})
        assert r.status_code == 200, r.text

    # An account's own category: only it sees it. A shared name can't be taken again.
    r = acme.post(f"{ACC}/categories", json={"kind": "expense", "name": "Trade shows"})
    assert r.status_code == 201, r.text
    mine = r.json()
    assert not mine["shared"] and mine["can_edit"]
    assert acme.post(f"{ACC}/categories", json={"kind": "expense", "name": "travel"}
                     ).status_code == 422  # fmt: skip
    names = [c["name"] for c in globex.get(f"{ACC}/meta").json()["categories"]]
    assert "Trade shows" not in names and "Travel" in names
    shared = next(c for c in acme.get(f"{ACC}/meta").json()["categories"] if c["shared"])
    assert not shared["can_edit"]
    assert acme.put(f"{ACC}/categories/{shared['id']}", json={"name": "X"}).status_code == 404

    # Globex can't book under Acme's category, nor see Acme's transactions.
    today = utcnow().date().isoformat()
    tx = {"kind": "expense", "category_id": mine["id"], "amount": 10, "currency": "EUR",
          "booked_on": today, "description": "Stand"}  # fmt: skip
    assert globex.post(f"{ACC}/transactions", json=tx).status_code == 422
    booked = _book(acme, **tx)
    assert globex.get(f"{ACC}/transactions").json()["total_rows"] == 0
    assert globex.delete(f"{ACC}/transactions/{booked['id']}").status_code == 404
    assert globex.post(f"{ACC}/transactions", json={**tx, "category_id": None,
                                                    "tenant_id": acme_id}).status_code == 404

    # A used category can't be deleted, only hidden; a hidden one can't be picked.
    assert acme.delete(f"{ACC}/categories/{mine['id']}").status_code == 409
    hide = acme.put(f"{ACC}/categories/{mine['id']}", json={"is_active": False})
    assert hide.status_code == 200 and hide.json()["used"] == 1
    assert acme.post(f"{ACC}/transactions", json=tx).status_code == 422
    spare = acme.post(f"{ACC}/categories", json={"kind": "income", "name": "Grants"}).json()
    assert acme.delete(f"{ACC}/categories/{spare['id']}").status_code == 204

    # With no sales at all, the P&L takes the transactions' currency.
    pnl = acme.get(f"{REP}/pnl").json()
    assert pnl["head"]["currency"] == "EUR"
    lines = {ln["key"]: ln["total"] for ln in pnl["lines"]}
    assert lines["expenses"] == 10.0 and lines["net_profit"] == -10.0

    # The platform's categories are shared with everyone.
    r = admin.post(f"{ACC}/categories", json={"kind": "income", "name": "Roaming rebates"})
    assert r.status_code == 201 and r.json()["shared"]
    assert "Roaming rebates" in [c["name"] for c in globex.get(f"{ACC}/meta").json()["categories"]]
