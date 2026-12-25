"""The platform dashboard: one call with partners, suppliers, stock, database and API health."""

from __future__ import annotations

from datetime import date
from typing import Any

from tests.conftest import Session, sign_in_new_user
from tests.test_network import make_tenant, partner_with_admin
from tests.test_suppliers import API, COMPANY

V1 = "/api/v1"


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


def test_key_dashboard_choice_and_month_window(admin: Session) -> None:
    """The key dashboard: view and hidden cards are kept per person; money for this month."""
    me = "/api/v1/auth/me/appearance"
    r = admin.put(me, json={"dashboard_view": "full", "dashboard_hidden": ["log", "tickets"]})
    assert r.status_code == 200, r.text
    a = r.json()["appearance"]
    assert (a["dashboard_view"], a["dashboard_hidden"]) == ("full", ["log", "tickets"])
    assert admin.put(me, json={"dashboard_view": "tiny"}).status_code == 422
    assert admin.put(me, json={"dashboard_hidden": ["weather"]}).status_code == 422
    assert admin.put(me, json={}).json()["appearance"].get("dashboard_view") is None

    d = admin.get("/api/v1/dashboard").json()
    assert "available_by_form" in d["inventory"] and len(d["activity"]) <= 10
    m = admin.get("/api/v1/dashboard/commerce", params={"window": "month"}).json()
    start = date.fromisoformat(m["start"])
    assert start.day == 1 and m["days"] == (date.fromisoformat(m["end"]) - start).days + 1
    assert admin.get("/api/v1/dashboard/commerce", params={"window": "year"}).status_code == 422


def _colleague(admin: Session, email: str, permissions: list[str], **extra: Any) -> Session:
    """A platform user holding a custom role with exactly these permissions."""
    r = admin.post(f"{V1}/roles", json={"name": email, "permissions": permissions})
    assert r.status_code == 201, r.text
    body = {"email": email, "full_name": "Col League", "role_ids": [r.json()["id"]], **extra}
    r = admin.post(f"{V1}/users", json=body)
    assert r.status_code == 201, r.text
    return sign_in_new_user(admin.client, email, r.json()["temporary_password"])


def test_dashboard_follows_the_persons_rights(admin: Session) -> None:
    """Someone given every right a role can hold opens the same dashboard as the super admin,
    less the database (platform settings stay with the super admin)."""
    assert admin.post(API, json=COMPANY).status_code == 201
    acme = make_tenant(admin, "Acme")["tenant"]["id"]
    make_tenant(admin, "Globex")
    mine = admin.get(f"{V1}/auth/me").json()["permissions"]
    everything = [p for p in mine if not p.startswith("platform.settings.")]

    full = _colleague(admin, "ops@example.com", everything)
    d = full.get("/api/v1/dashboard").json()
    assert d["database"] is None
    for part in ("partners", "suppliers", "inventory", "users", "api", "mail", "activity"):
        assert d[part] is not None, part
    assert d["partners"]["total"] == 2 and d["suppliers"]["total"] == 1
    # Their banner choice is theirs.
    url = f"{V1}/auth/me/appearance"
    r = full.put(url, json={"dashboard_style": "sage", "dashboard_size": "full"})
    assert r.status_code == 200, r.text
    assert full.get(f"{V1}/auth/me").json()["appearance"]["dashboard_style"] == "sage"
    assert admin.get(f"{V1}/auth/me").json()["appearance"]["dashboard_style"] is None

    stock = _colleague(admin, "stock@example.com", ["inventory.view"])
    d = stock.get("/api/v1/dashboard").json()
    assert d["inventory"] is not None
    assert not [k for k in ("partners", "suppliers", "users", "api", "mail", "database",
                            "activity") if d[k] is not None]  # fmt: skip
    assert all(e["kind"].startswith(("stock_", "sims_")) for e in d["events"])

    nobody = _colleague(admin, "mkt@example.com", ["campaigns.view"])
    assert nobody.get("/api/v1/dashboard").status_code == 403

    limited = _colleague(admin, "acme-only@example.com", everything,
                         partner_scope={"all": False, "partner_ids": [acme]})  # fmt: skip
    d = limited.get("/api/v1/dashboard").json()
    assert d["partners"]["total"] == 1
    assert d["users"] is None and d["api"] is None
