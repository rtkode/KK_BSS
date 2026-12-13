"""Acceptance: usage billing four accounts deep, with isolation and frozen history.

Supplier -> Platform -> Alpha -> Beta -> Gamma. Japan data costs 0.0014 per MB from the supplier;
each card adds an amount margin, so the rates are 0.0020 (Alpha), 0.0025 (Beta) and 0.0029
(Gamma), and every level pays a 0.30 eSIM activation. Gamma's customer used 1024 MB last month.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import select

from app.models import RatedCharge
from app.models.base import utcnow
from tests.conftest import Session, sign_in_new_user
from tests.test_invoicing import _backdate, _last_month, _sold_last_month
from tests.test_network import make_tenant
from tests.test_partner_rates import API, _create
from tests.test_usage_rating import _db, _network, _sold, _usage


def _child(parent: Session, name: str, type_: str) -> tuple[str, Session]:
    email = f"boss@{name.lower()}.example.com"
    made = make_tenant(parent, name, type_, admin_email=email, admin_name=f"{name} Boss")
    return made["tenant"]["id"], sign_in_new_user(parent.client, email,
                                                  made["admin_temporary_password"])  # fmt: skip


def _four_deep(admin: Session) -> dict[str, Any]:
    """_network gives Alpha and a reseller Beta; here Beta is a partner with its own admin and
    sells through Gamma."""
    n = _network(admin)
    a_s, sid = n["a_s"], n["sid"]
    b, b_s = _child(a_s, "Bravo", "partner")
    assert a_s.put(f"{API}/{b}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    _create(a_s, b, margin={"kind": "amount", "value": 0.0005}, activate=True)
    g, g_s = _child(b_s, "Gamma", "partner")  # resellers have no rate card or invoices
    assert b_s.put(f"{API}/{g}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    _create(b_s, g, margin={"kind": "amount", "value": 0.0004}, activate=True)
    with _db(admin) as db:
        _backdate(db)
        u = _sold_last_month(db, {**n, "b": g}, "8981000000000000200", 1024, "id:ACC1")
        n["usage_id"] = u.id
        db.commit()
    return {**n, "b": b, "b_s": b_s, "g": g, "g_s": g_s}


def _make_issue(s: Session, partner: str, month: str) -> dict[str, Any]:
    r = s.post(f"{API}/{partner}/invoices", json={"month": month})
    assert r.status_code == 201, r.text
    r = s.post(f"{API}/{partner}/invoices/{r.json()['id']}/issue", json={})
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_four_levels_isolation_and_frozen_history(admin: Session) -> None:
    n = _four_deep(admin)
    a, a_s, b, b_s, g, g_s, sid = n["a"], n["a_s"], n["b"], n["b_s"], n["g"], n["g_s"], n["sid"]
    month, _ = _last_month()

    # One rated row per relationship and event, at each relationship's own card.
    assert admin.post("/api/v1/billing/rate", json={"period": month}).status_code == 200
    with _db(admin) as db:
        rows = db.scalars(select(RatedCharge).where(RatedCharge.usage_id == n["usage_id"])).all()
        assert sorted((r.level, float(r.unit_rate), float(r.amount)) for r in rows) == [
            (0, 0.0014, 1.4336), (1, 0.002, 2.048), (2, 0.0025, 2.56),
            (3, 0.0029, 2.9696)]  # fmt: skip

    # Each account invoices the one straight below it; nobody else can.
    to_a = _make_issue(admin, a, month)
    to_b = _make_issue(a_s, b, month)
    to_g = _make_issue(b_s, g, month)
    assert (to_a["total"], to_a["cost_total"]) == (2.348, 1.7336)
    assert (to_b["total"], to_b["cost_total"]) == (2.86, 2.348)
    assert (to_g["total"], to_g["cost_total"]) == (3.2696, 2.86)
    r = admin.post(f"/api/v1/suppliers/{sid}/invoices", json={"month": month})
    assert r.status_code == 201, r.text
    sup = r.json()
    assert sup["total"] == 1.7336

    # Isolation: Alpha can't see or make the invoice Bravo sends Gamma (it would show Bravo's
    # prices), Gamma only ever sees what Bravo sent it, never what anyone pays above.
    assert a_s.get(f"{API}/{g}/invoices").status_code == 404
    assert a_s.post(f"{API}/{g}/invoices", json={"month": month}).status_code == 404
    assert admin.get(f"{API}/{g}/invoices").status_code == 200  # the platform may read
    assert admin.post(f"{API}/{g}/invoices", json={"month": month}).status_code == 404
    assert [i["id"] for i in g_s.get("/api/v1/invoices/received").json()] == [to_g["id"]]
    assert [i["id"] for i in b_s.get("/api/v1/invoices/received").json()] == [to_b["id"]]
    assert g_s.get(f"/api/v1/invoices/received/{to_b['id']}").status_code == 404
    assert g_s.get(f"{API}/{b}/invoices").status_code in (403, 404)
    for s, own in ((g_s, g), (b_s, b)):
        r = s.put(f"{API}/{own}/access", json={"modules": {"reporting": "full"}})
        assert r.status_code in (403, 404)  # can't switch on its own reporting
    for s, pid in ((admin, a), (a_s, b), (b_s, g)):  # modules flow down from the parent
        r = s.put(f"{API}/{pid}/access", json={"modules": {"reporting": "full"}})
        assert r.status_code == 200, r.text
    platform = admin.get("/api/v1/auth/me").json()["tenant_id"]
    for s, parties in ((a_s, {platform, b}), (b_s, {a, g}), (g_s, {b})):
        rows = s.get("/api/v1/billing/ledger").json()["rows"]
        assert {r["party_id"] for r in rows} == parties
        summary = s.get("/api/v1/billing/summary", params={"period": month}).json()
        assert all(c["party_kind"] == "account" for c in summary["counterparties"])

    # Alpha's card from the platform goes up today: last month's invoice and rows don't move,
    # this month's usage is rated at the new card.
    _create(admin, a, margin={"kind": "amount", "value": 0.001}, activate=True)
    assert admin.post("/api/v1/billing/rate", json={"period": month}).status_code == 200
    again = admin.get(f"{API}/{a}/invoices/{to_a['id']}").json()
    assert again["total"] == 2.348 and again["status"] == "issued"
    with _db(admin) as db:
        svc_id, sim_id = _sold(db, g, sid, "8981000000000000218")
        u = _usage(db, sid, svc_id, sim_id, g, "8981000000000000218", 1000, "id:ACC2")
        u.started_at = utcnow() + timedelta(seconds=1)
        db.commit()
        this = f"{utcnow():%Y-%m}"
    assert admin.post("/api/v1/billing/rate", json={"period": this}).status_code == 200
    with _db(admin) as db:
        lv1 = db.scalar(select(RatedCharge).where(RatedCharge.usage_id == u.id,
                                                  RatedCharge.level == 1))  # fmt: skip
        assert float(lv1.unit_rate) == 0.0024 and lv1.invoice_id is None
