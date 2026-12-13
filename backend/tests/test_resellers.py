"""Resellers: created on the Resellers page, their own rules (no catalogues, rate card or shop,
only resellers below them) and their default access."""

from __future__ import annotations

from tests.conftest import Session, sign_in_new_user
from tests.test_network import partner_with_admin

API = "/api/v1"


def _acme(admin: Session) -> tuple[str, Session]:
    acme_id, acme = partner_with_admin(admin, "Acme")
    for key in ("inventory", "catalogue", "reporting"):
        r = admin.put(f"{API}/tenants/{acme_id}/modules/{key}", json={"enabled": True})
        assert r.status_code == 200, r.text
    return acme_id, acme


def _reseller(s: Session, name: str, email: str, **extra: object) -> dict:  # type: ignore[type-arg]
    r = s.post(f"{API}/resellers", json={"name": name, "email": email, **extra})
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_partner_creates_a_reseller_who_signs_in_with_reseller_access(admin: Session) -> None:
    acme_id, acme = _acme(admin)
    made = _reseller(acme, "VFS Global", "desk@vfs.example.com", contact_name="Desk",
                     commission_type="percent", commission_value="7.5")  # fmt: skip
    row = made["reseller"]
    assert row["status"] == "active" and row["parent_id"] == acme_id and row["depth"] == 1
    assert row["commission_type"] == "percent" and float(row["commission_value"]) == 7.5
    assert made["admin_temporary_password"]

    vfs = sign_in_new_user(admin.client, "desk@vfs.example.com", made["admin_temporary_password"])
    me = vfs.get(f"{API}/auth/me").json()
    assert "reseller_admin" in me["roles"]
    perms = set(me["permissions"])
    assert {"tenants.manage", "inventory.view", "catalogue.view", "users.manage"} <= perms
    assert not perms & {"catalogue.manage", "storefront.view", "payments.view", "tenants.rates",
                        "branding.manage", "wallet.view", "campaigns.view"}  # fmt: skip

    # Menu: Resellers, never Partners or My rate card.
    menu = vfs.get(f"{API}/menu").json()
    routes = {p["route_path"] for m in menu for p in m["pages"]} | {m["route_path"] for m in menu}
    assert "/resellers" in routes and "/network" not in routes and "/my-rate-card" not in routes
    routes = {p["route_path"] for m in acme.get(f"{API}/menu").json() for p in m["pages"]}
    assert {"/network", "/resellers"} <= routes

    # A reseller makes resellers under it, never partners.
    sub = _reseller(vfs, "VFS Airport", "airport@vfs.example.com")["reseller"]
    assert sub["parent_id"] == row["id"]
    r = vfs.post(f"{API}/tenants", json={"type": "partner", "name": "No", "slug": "no"})
    assert r.status_code in (403, 422)
    # The partner sees both, with depth.
    items = {i["name"]: i["depth"] for i in acme.get(f"{API}/resellers").json()["items"]}
    assert items == {"VFS Global": 1, "VFS Airport": 2}
    # The partner can put a reseller under one of its resellers too.
    listed = acme.get(f"{API}/resellers").json()
    assert {p["name"] for p in listed["parents"]} == {"Acme", "VFS Global", "VFS Airport"}


def test_reseller_has_no_catalogue_rate_card_or_shop(admin: Session) -> None:
    _acme_id, acme = _acme(admin)
    rid = _reseller(acme, "Kiosk", "k@kiosk.example.com")["reseller"]["id"]
    # Catalogue made for it by the account above: refused.
    r = acme.post(f"{API}/catalogues?tenant_id={rid}", json={"name": "Asia"})
    assert r.status_code == 422, r.text
    # Rate card: refused (or not offered at all).
    r = acme.post(f"{API}/partners/{rid}/rate-cards", json={"margin": {"kind": "percent",
                                                                     "value": 10}})  # fmt: skip
    assert r.status_code in (404, 422)
    # Its modules: only the reseller set, at most view for catalogue.
    mods = {m["key"]: m for m in acme.get(f"{API}/partners/{rid}").json()["modules"]}
    assert mods["storefront"]["available"] is False and mods["billing"]["available"] is False
    assert mods["catalogue"]["level"] in ("off", "view")
    # Asking for more is capped.
    r = acme.put(f"{API}/partners/{rid}/access", json={"modules": {"catalogue": "full"}})
    assert r.status_code == 200
    lv = {m["key"]: m["level"] for m in r.json()["modules"]}
    assert lv["catalogue"] != "full"


def test_commission_rules_and_update(admin: Session) -> None:
    _acme_id, acme = partner_with_admin(admin, "Acme")
    r = acme.post(f"{API}/resellers", json={"name": "Bad", "email": "b@bad.example.com",
                                           "commission_type": "percent",
                                           "commission_value": "150"})  # fmt: skip
    assert r.status_code == 422
    rid = _reseller(acme, "Good", "g@good.example.com")["reseller"]["id"]
    r = acme.put(f"{API}/resellers/{rid}", json={"name": "Good Co", "commission_type": "fixed",
                                                "commission_value": "2.5"})  # fmt: skip
    assert r.status_code == 200
    assert r.json()["name"] == "Good Co" and float(r.json()["commission_value"]) == 2.5
    # Same email again: the same person runs both, under one sign-in.
    r = acme.post(f"{API}/resellers", json={"name": "Dup", "email": "g@good.example.com"})
    assert r.status_code == 201 and r.json()["linked_login"]


def test_a_partner_can_also_be_a_reseller_with_the_same_sign_in(admin: Session) -> None:
    _, acme = _acme(admin)
    globex_id, globex = partner_with_admin(admin, "Globex")
    made = _reseller(acme, "Globex Desk", "boss@globex.example.com")
    assert made["linked_login"] and made["admin_temporary_password"] is None
    rid = made["reseller"]["id"]

    me = globex.get(f"{API}/auth/me").json()
    assert me["tenant_id"] == globex_id
    accounts = {a["tenant_id"]: a for a in me["accounts"]}
    assert set(accounts) == {globex_id, rid} and accounts[globex_id]["current"]
    r = globex.post(f"{API}/auth/switch-account", json={"user_id": accounts[rid]["user_id"]})
    assert r.status_code == 200, r.text
    me = globex.get(f"{API}/auth/me").json()
    assert (me["tenant_id"], me["tenant_type"]) == (rid, "reseller")
    assert "reseller_admin" in me["roles"]
    # Password and 2FA belong to the main sign-in.
    pw = {"current_password": "x", "new_password": "y" * 12}
    r = globex.post(f"{API}/auth/password", json=pw)
    assert r.status_code == 409
    switch = f"{API}/auth/switch-account"
    back = globex.post(switch, json={"user_id": accounts[globex_id]["user_id"]})
    assert back.status_code == 200 and globex.get(f"{API}/auth/me").json()["tenant_id"] == globex_id
    # Someone else's account can't be switched to.
    assert acme.post(switch, json={"user_id": accounts[rid]["user_id"]}).status_code == 404

    # Partners still can't share an admin email.
    r = admin.post(f"{API}/tenants", json={"name": "Initech", "type": "partner", "slug": "initech",
                                          "admin_email": "boss@globex.example.com",
                                          "admin_name": "X"})  # fmt: skip
    assert r.status_code in (409, 422), r.text


def test_super_admin_creates_a_reseller_under_a_partner(admin: Session) -> None:
    acme_id, _ = _acme(admin)
    parents = admin.get(f"{API}/resellers").json()["parents"]
    assert acme_id in {p["id"] for p in parents}
    assert all(p["type"] in ("partner", "reseller") for p in parents)
    r = admin.post(f"{API}/resellers", json={"name": "Loose", "email": "l@loose.example.com"})
    assert r.status_code == 422
    made = _reseller(admin, "Kiosk", "k@kiosk.example.com", parent_id=acme_id)
    assert made["reseller"]["parent_id"] == acme_id


def test_reseller_with_no_inventory_can_be_deleted(admin: Session) -> None:
    from tests.test_reseller_stock import _setup

    n = _setup(admin)
    acme, vfs, rid = n["acme"], n["vfs"], n["rid"]
    acme.post(f"{API}/resellers/{rid}/stock/assign", json={"quantity": 2, "apply": True})
    assert vfs.delete(f"{API}/resellers/{rid}").status_code in (403, 404)
    r = acme.delete(f"{API}/resellers/{rid}")
    assert r.status_code == 409 and "no inventory" in r.json()["detail"][0]
    full = {"partner_id": rid, "mode": "full", "remarks": "Closing", "confirm": True,
            "apply": True}  # fmt: skip
    back = acme.post(f"{API}/inventory/withdrawals", json=full)
    assert back.status_code == 200 and back.json()["matched"] == 2, back.text
    assert acme.delete(f"{API}/resellers/{rid}").status_code == 204
    assert acme.get(f"{API}/resellers/{rid}").status_code == 404
    assert vfs.get(f"{API}/auth/me").status_code == 401  # its people can't sign in any more
