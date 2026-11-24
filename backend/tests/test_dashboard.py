"""The platform dashboard: one call with partners, suppliers, stock, database and API health."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_suppliers import API, COMPANY


def test_dashboard_overview(admin: Session) -> None:
    r = admin.post(API, json=COMPANY)
    assert r.status_code == 201, r.text
    r = admin.get("/api/v1/dashboard")
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["suppliers"]["total"] == 1
    assert d["suppliers"]["s2p"] == 0
    assert d["partners"]["total"] == 0
    assert d["users"]["total"] >= 1
    assert d["users"]["logins_24h"] >= 1
    assert d["inventory"]["total"] == 0
    assert len(d["inventory"]["trend"]) == 14
    assert len(d["api"]["hourly"]) == 24
    assert d["database"]["ok"] is True
    assert d["database"]["version"]
    assert any(a["action"] == "supplier.created" for a in d["activity"])
    assert all(not a["action"].startswith("auth.login") for a in d["activity"])
    assert any(e["kind"] == "supplier_created" for e in d["events"])


def test_dashboard_is_for_the_platform_only(admin: Session) -> None:
    _, partner = partner_with_admin(admin)
    assert partner.get("/api/v1/dashboard").status_code == 403
