"""Usage-basis invoices: each relationship is billed the rated charges between its two accounts,
at its own rate card, with the 8 statuses, tax, payments and supplier payables.

Network as in tests/test_usage_rating.py: Supplier -> Platform -> Alpha -> Beta, Japan data at
0.0014 / 0.0020 / 0.0025 per MB and a 0.30 eSIM activation at every level. Beta's customer used
1536 MB last month."""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import select

from app.models import (
    CustomerService,
    PartnerRateCard,
    PaymentGateway,
    RatedCharge,
    StoreOrder,
    SupplierChargePolicy,
    SupplierRateCard,
    TenantPaymentGateway,
    UsageRecord,
)
from tests.conftest import Session
from tests.test_partner_rates import API
from tests.test_usage_rating import _db, _network, _sold, _usage


def _last_month() -> tuple[str, datetime]:
    first = date.today().replace(day=1)
    lm = (first - timedelta(days=1)).replace(day=1)
    return f"{lm:%Y-%m}", datetime(lm.year, lm.month, 10, 12, tzinfo=UTC)


def _backdate(db: Any, days: int = 75) -> None:
    """Rate cards and charges in force since before last month."""
    back = timedelta(days=days)
    for card in db.scalars(
        select(PartnerRateCard).where(PartnerRateCard.activated_at.is_not(None))
    ):
        card.activated_at = card.activated_at - back
    for model in (SupplierRateCard, SupplierChargePolicy):
        for row in db.scalars(select(model)):
            row.effective_from = row.effective_from - back
    db.flush()


def _sold_last_month(db: Any, n: dict[str, Any], iccid: str, mb: int, key: str,
                     country: str = "JP") -> UsageRecord:  # fmt: skip
    _, at = _last_month()
    svc_id, sim_id = _sold(db, n["b"], n["sid"], iccid)
    s = db.get(CustomerService, svc_id)
    s.issued_at = s.activated_at = at
    s.expires_at = at + timedelta(days=7)
    u = _usage(db, n["sid"], svc_id, sim_id, n["b"], iccid, mb, key)
    u.started_at = at + timedelta(hours=1)
    if country != "JP":
        u.country_iso2, u.mccmnc = country, None
    db.flush()
    return u


def _setup(admin: Session) -> dict[str, Any]:
    n = _network(admin)
    with _db(admin) as db:
        _backdate(db)
        u = _sold_last_month(db, n, "8981000000000000100", 1536, "id:INV1")
        n["usage_id"] = u.id
        db.commit()
    return n


def _lines(inv: dict[str, Any]) -> dict[str, tuple[float, float]]:
    return {ln["kind"]: (ln["quantity"], ln["amount"]) for ln in inv["lines"]}


def test_usage_invoice_life_cycle(admin: Session) -> None:
    n = _setup(admin)
    a, b, a_s = n["a"], n["b"], n["a_s"]
    month, _ = _last_month()

    # The platform bills Alpha at Alpha's card; its cost is what it pays the supplier.
    assert admin.get(f"{API}/{a}/invoices").json()["basis"] == "usage"
    r = admin.post(f"{API}/{a}/invoices", json={"month": month})
    assert r.status_code == 201, r.text
    inv = r.json()
    assert inv["basis"] == "usage" and inv["status"] == "draft" and not inv["missing_rates"]
    assert _lines(inv) == {"data": (1536, 3.072), "esim_activation": (1, 0.3)}
    data = next(ln for ln in inv["lines"] if ln["kind"] == "data")
    assert data["unit"] == "MB" and data["unit_rate"] == 0.002 and data["country_iso2"] == "JP"
    assert data["rate_card_version"] is not None and data["records"] == 1
    assert inv["subtotal"] == 3.372 and inv["cost_total"] == 2.4504 and inv["margin"] == 0.9216
    assert inv["items_total"] == 2 and inv["items"][0]["iccid"] == "8981000000000000100"

    # Generated with 10% tax.
    r = admin.post(f"{API}/{a}/invoices/{inv['id']}/generate", json={"tax_pct": 10})
    g = r.json()
    assert g["status"] == "generated" and g["tax_total"] == 0.3372 and g["total"] == 3.7092

    # Alpha bills Beta at Beta's card; Alpha's cost is what it pays the platform.
    r = a_s.post(f"{API}/{b}/invoices", json={"month": month})
    assert r.status_code == 201, r.text
    bi = r.json()
    assert _lines(bi) == {"data": (1536, 3.84), "esim_activation": (1, 0.3)}
    assert bi["subtotal"] == 4.14 and bi["cost_total"] == 3.372

    # Issue: approved on the way (no rate missing), numbered, its charges stamped.
    r = admin.post(f"{API}/{a}/invoices/{inv['id']}/issue", json={})
    assert r.status_code == 200, r.text
    issued = r.json()
    assert issued["status"] == "issued" and issued["number"].startswith("INV-")
    assert issued["approved_at"] and issued["balance"] == 3.7092
    with _db(admin) as db:
        stamped = db.scalars(select(RatedCharge).where(RatedCharge.invoice_id == inv["id"])).all()
        assert len(stamped) == 2 and {r.level for r in stamped} == {1}
    # One invoice per relationship and month.
    assert admin.post(f"{API}/{a}/invoices", json={"month": month}).status_code == 409

    # Alpha sees what it was sent, without the platform's costs; Beta never sees it.
    rec = a_s.get("/api/v1/invoices/received").json()
    assert [i["id"] for i in rec] == [inv["id"]] and rec[0]["cost_total"] is None
    one = a_s.get(f"/api/v1/invoices/received/{inv['id']}").json()
    assert all(ln["cost"] is None for ln in one["lines"])
    rows = list(csv.DictReader(io.StringIO(
        a_s.get(f"/api/v1/invoices/received/{inv['id']}/items.csv").text)))  # fmt: skip
    assert {r["iccid"] for r in rows} == {"8981000000000000100"} and len(rows) == 2
    assert a_s.get(f"/api/v1/invoices/received/{bi['id']}").status_code == 404  # a draft

    # Payments: part, too much, the rest.
    url = f"{API}/{a}/invoices/{inv['id']}"
    p = admin.post(f"{url}/payments", json={"amount": 1, "reference": "TT-1"}).json()
    assert p["status"] == "partially_paid" and p["balance"] == 2.7092
    assert p["payments"][0]["reference"] == "TT-1"
    assert admin.post(f"{url}/payments", json={"amount": 5}).status_code == 422
    assert admin.post(f"{url}/cancel", json={"reason": "Wrong"}).status_code == 409
    paid = admin.post(f"{url}/paid").json()
    assert paid["status"] == "paid" and paid["balance"] == 0 and len(paid["payments"]) == 2

    # A correction after invoicing never changes the issued invoice: it is an adjustment now.
    with _db(admin) as db:
        old = db.scalar(select(UsageRecord).where(UsageRecord.id == n["usage_id"]))
        new = _usage(db, n["sid"], old.customer_service_id, old.sim_id, b, old.iccid, 1024,
                     "id:INV1b")  # fmt: skip
        new.started_at = old.started_at
        old.superseded_by = new.id
        db.commit()
    assert admin.post("/api/v1/billing/rate", json={"period": month}).status_code == 200
    again = admin.get(url).json()
    assert again["total"] == 3.7092 and again["status"] == "paid"
    with _db(admin) as db:
        adj = db.scalars(select(RatedCharge).where(RatedCharge.source == "adjustment",
                                                   RatedCharge.level == 1)).all()  # fmt: skip
        assert [float(r.amount) for r in adj] == [-3.072]


def test_missing_rate_needs_a_reason_and_overdue(admin: Session) -> None:
    n = _setup(admin)
    a = n["a"]
    month, _ = _last_month()
    with _db(admin) as db:
        _sold_last_month(db, n, "8981000000000000118", 10, "id:INV2", country="FR")
        db.commit()
    inv = admin.post(f"{API}/{a}/invoices", json={"month": month}).json()
    assert inv["missing_rates"] == 1 and inv["warnings"]
    fr = next(ln for ln in inv["lines"] if ln["missing"])
    assert fr["country_iso2"] == "FR" and fr["amount"] == 0
    url = f"{API}/{a}/invoices/{inv['id']}"
    r = admin.post(f"{url}/approve", json={})
    assert r.status_code == 409 and r.json()["detail"] == ["missing_rates", 1]
    assert admin.post(f"{url}/issue", json={}).status_code == 409
    r = admin.post(f"{url}/approve", json={"reason": "France is not sold: bill the rest."})
    assert r.status_code == 200 and r.json()["status"] == "approved"
    assert r.json()["accepted_reason"].startswith("France")
    assert any("approved with a reason" in w for w in r.json()["warnings"])
    # Another charge with no rate arrives after approval: it wasn't accepted, so issuing stops.
    with _db(admin) as db:
        _sold_last_month(db, n, "8981000000000000126", 5, "id:INV3", country="FR")
        db.commit()
    assert admin.post("/api/v1/billing/rate", json={"period": month}).status_code == 200
    r = admin.post(f"{url}/issue", json={})
    assert r.status_code == 409 and r.json()["detail"] == ["missing_rates", 2]
    r = admin.post(f"{url}/approve", json={"reason": "France is not sold: bill the rest."})
    assert r.status_code == 200 and r.json()["missing_rates"] == 2
    past = (date.today() - timedelta(days=1)).isoformat()
    r = admin.post(f"{url}/issue", json={"due_on": past})
    assert r.status_code == 200 and r.json()["status"] == "overdue"


def test_supplier_invoice_and_isolation(admin: Session) -> None:
    n = _setup(admin)
    sid, a_s = n["sid"], n["a_s"]
    month, _ = _last_month()
    with _db(admin) as db:
        db.scalar(select(UsageRecord).where(UsageRecord.id == n["usage_id"])).supplier_charge = 2.0
        db.commit()
    r = admin.post(f"/api/v1/suppliers/{sid}/invoices", json={"month": month})
    assert r.status_code == 201, r.text
    si = r.json()
    assert si["supplier_id"] == sid and si["cost_total"] is None
    assert _lines(si) == {"data": (1536, 2.1504), "esim_activation": (1, 0.3)}
    assert any("supplier's own CDR charges" in w for w in si["warnings"])
    url = f"/api/v1/suppliers/{sid}/invoices/{si['id']}"
    issued = admin.post(f"{url}/issue", json={}).json()
    assert issued["status"] == "issued" and issued["number"].startswith("SUP-")
    assert admin.post(f"{url}/paid", json={}).json()["status"] == "paid"
    listed = admin.get(f"/api/v1/suppliers/{sid}/invoices").json()["invoices"]
    assert [i["id"] for i in listed] == [si["id"]]
    # Supplier invoices stay off the partner invoice lists, and partners can't reach them.
    assert all(i.get("supplier_id") is None for i in admin.get("/api/v1/invoices/sent").json())
    assert admin.get("/api/v1/invoices/received").json() == []
    assert a_s.get(f"/api/v1/suppliers/{sid}/invoices").status_code == 403


def _reporting(admin: Session, tenant_id: str) -> None:
    r = admin.put(f"{API}/{tenant_id}/access", json={"modules": {"reporting": "full"}})
    assert r.status_code == 200, r.text


def test_ledger_balances_margin_and_settlement(admin: Session) -> None:
    n = _setup(admin)
    a, b, a_s = n["a"], n["b"], n["a_s"]
    _reporting(admin, a)
    month, at = _last_month()
    # Beta's customer paid 20.00 retail through Alpha's gateway (Beta is prepaid, no gateway).
    with _db(admin) as db:
        gw = PaymentGateway(code="T-LEDGER", name="Test", provider="stripe", status="active")
        db.add(gw)
        db.flush()
        tg = TenantPaymentGateway(tenant_id=uuid.UUID(a), gateway_id=gw.id, status="active")
        db.add(tg)
        db.flush()
        db.add(StoreOrder(number="BETA-L1", tenant_id=uuid.UUID(b), access_key="k",
                          status="paid", email="c@example.com", bundle_id="x", catalogue_id="y",
                          plan_name="Japan 2 GB", currency="USD", price=20, total=20,
                          gateway_id=tg.id, provider="stripe", mode="test",
                          paid_at=at))  # fmt: skip
        db.commit()

    inv = admin.post(f"{API}/{a}/invoices", json={"month": month}).json()  # rates the month
    past = (date.today() - timedelta(days=10)).isoformat()
    admin.post(f"{API}/{a}/invoices/{inv['id']}/issue", json={"due_on": past})
    admin.post(f"{API}/{a}/invoices/{inv['id']}/payments", json={"amount": 1})
    bi = a_s.post(f"{API}/{b}/invoices", json={"month": month}).json()
    a_s.post(f"{API}/{b}/invoices/{bi['id']}/issue", json={})

    # The platform: Alpha owes 2.372, 1-30 days late; its ledger shows invoice and payment.
    bal = admin.get("/api/v1/billing/balances").json()
    rec = {r["party_id"]: r for r in bal["receivables"]}
    assert rec[a]["d1_30"] == 2.372 and rec[a]["total"] == 2.372
    assert rec[a]["ledger_balance"] == 2.372
    led = admin.get("/api/v1/billing/ledger", params={"party": a}).json()
    assert [(r["kind"], r["debit"], r["credit"]) for r in led["rows"]] == [
        ("invoice_out", 3.372, 0), ("payment_in", 0, 1)]  # fmt: skip
    assert led["rows"][-1]["balance"] == 2.372

    # Alpha: owes the platform, is owed by Beta, and owes Beta the retail money it collected.
    bal = a_s.get("/api/v1/billing/balances").json()
    platform = admin_tenant(admin)
    assert [(r["party_id"], r["total"]) for r in bal["payables"]] == [(platform, 2.372)]
    assert {r["party_id"]: r["total"] for r in bal["receivables"]} == {b: 4.14}
    st = a_s.get("/api/v1/billing/settlement", params={"party": b, "period": month}).json()
    assert st["retail_collected_by_you"] == 20 and st["invoiced_to_them"] == 4.14
    assert st["net"] == -15.86  # Alpha passes on 20.00 less Beta's 4.14 invoice
    # Alpha never sees the platform's books with suppliers, nor Beta's.
    rows = a_s.get("/api/v1/billing/ledger").json()["rows"]
    assert {r["party_id"] for r in rows} == {b, platform}
    assert a_s.get("/api/v1/billing/settlement",
                   params={"party": a, "period": month}).status_code == 404  # fmt: skip

    # Margin: Alpha bills Beta 4.14 and is billed 3.372; the platform sees every level.
    m = a_s.get("/api/v1/billing/margin", params={"period": month}).json()
    assert (m["revenue"], m["cost"], m["margin"]) == (4.14, 3.372, 0.768) and not m["levels"]
    pm = admin.get("/api/v1/billing/margin", params={"period": month}).json()
    assert (pm["revenue"], pm["cost"]) == (3.372, 2.4504)
    assert [(lv["level"], lv["billed"]) for lv in pm["levels"]] == [
        (0, 2.4504), (1, 3.372), (2, 4.14)]  # fmt: skip


def admin_tenant(admin: Session) -> str:
    return admin.get("/api/v1/auth/me").json()["tenant_id"]
