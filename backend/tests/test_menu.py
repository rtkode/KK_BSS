"""The admin menu kept in the database (Settings > Menu)."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session
from tests.test_network import partner_with_admin

API = "/api/v1"
ADMIN = f"{API}/system/menu"


def _by_label(items: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {i["label"]: i for i in items}


def test_seeded_menu_follows_permissions(admin: Session) -> None:
    menu = admin.get(f"{API}/menu").json()
    assert [m["label"] for m in menu] == [
        "Dashboard", "Partners", "Reports", "Accounts", "Marketing", "MVNO", "Customer Service",
        "Control Center", "Automation", "Master data", "Suppliers & Inventory",
        "Developers", "Settings",
    ]  # fmt: skip
    assert [p["route_path"] for p in _by_label(menu)["Reports"]["pages"]] == ["/reports"]
    assert [p["route_path"] for p in _by_label(menu)["Accounts"]["pages"]] == [
        "/accounts/current-revenue",
        "/accounts/transactions",
        "/accounts/invoices",
    ]
    settings = _by_label(menu)["Settings"]
    assert [p["route_path"] for p in settings["pages"]][:4] == [
        "/settings", "/users", "/roles", "/settings/appearance"
    ]  # fmt: skip
    partners = [p["route_path"] for p in _by_label(menu)["Partners"]["pages"]]
    assert partners == [
        "/network", "/resellers", "/catalogues", "/catalogues/plans", "/promotions", "/storefronts",
        "/customers", "/engagement", "/payments",
        "/wallets", "/tokens",
    ]  # fmt: skip
    assert "/settings/menu" in [p["route_path"] for p in settings["pages"]]
    assert [p["route_path"] for p in _by_label(menu)["Control Center"]["pages"]] == [
        "/control/qr-codes", "/control/quick-fix", "/control/reminders"
    ]  # fmt: skip
    assert [p["route_path"] for p in _by_label(menu)["Automation"]["pages"]] == [
        "/automation", "/automation/issues", "/automation/settings"
    ]  # fmt: skip

    # A partner admin has no platform settings: no Security, Database or Menu pages.
    _, acme = partner_with_admin(admin, "Acme")
    routes = [p["route_path"] for m in acme.get(f"{API}/menu").json() for p in m["pages"]]
    assert "/settings/mail" in routes
    assert not {"/settings/security", "/settings/database", "/settings/menu"} & set(routes)
    assert acme.get(ADMIN).status_code == 403


def test_add_reorder_hide_and_delete(admin: Session) -> None:
    r = admin.post(
        ADMIN, json={"label": "Catalogue", "icon": "package", "hint": "Plans and prices"}
    )
    assert r.status_code == 201, r.text
    mod = r.json()
    assert mod["sequence"] == 57 and not mod["is_system"]

    # A module with no pages yet: the Super Admin sees it, marked empty, so it can be set up
    # from the sidebar; nobody else sees it until it gets a page.
    empty = _by_label(admin.get(f"{API}/menu").json())["Catalogue"]
    assert empty["empty"] is True and empty["pages"] == []
    _, acme = partner_with_admin(admin, "Acme")
    assert "Catalogue" not in _by_label(acme.get(f"{API}/menu").json())

    page = admin.post(
        ADMIN,
        json={
            "parent_id": mod["id"],
            "label": "Bundles",
            "route_path": "/catalogue/bundles",
            "permission": "tenants.view",
        },
    ).json()
    second = admin.post(
        ADMIN,
        json={"parent_id": mod["id"], "label": "Price lists", "route_path": "/catalogue/prices"},
    ).json()
    cat = _by_label(admin.get(f"{API}/menu").json())["Catalogue"]
    assert [p["label"] for p in cat["pages"]] == ["Bundles", "Price lists"]
    assert cat["empty"] is False

    # Bad input: pages need a route, no third level, unknown permission, odd route.
    assert admin.post(ADMIN, json={"parent_id": mod["id"], "label": "X"}).status_code == 422
    assert (
        admin.post(
            ADMIN, json={"parent_id": page["id"], "label": "X", "route_path": "/x"}
        ).status_code
        == 422
    )
    assert admin.post(ADMIN, json={"label": "X", "permission": "nope"}).status_code == 422
    assert (
        admin.post(ADMIN, json={"label": "X", "route_path": "javascript:alert(1)"}).status_code
        == 422
    )

    # Move Catalogue to the top and swap its pages.
    r = admin.put(f"{ADMIN}/order", json={"items": [
        {"id": mod["id"], "parent_id": None, "sequence": 1},
        {"id": second["id"], "parent_id": mod["id"], "sequence": 1},
        {"id": page["id"], "parent_id": mod["id"], "sequence": 2},
    ]})  # fmt: skip
    assert r.status_code == 200, r.text
    menu = admin.get(f"{API}/menu").json()
    assert menu[0]["label"] == "Catalogue"
    assert [p["label"] for p in menu[0]["pages"]] == ["Price lists", "Bundles"]

    # Hide a built-in page; built-in items cannot be deleted.
    items = _by_label(admin.get(ADMIN).json())
    roles = items["Roles"]
    body = {k: roles[k] for k in ("parent_id", "label", "route_path", "icon", "hint", "permission")}
    assert admin.put(f"{ADMIN}/{roles['id']}", json={**body, "is_active": False}).status_code == 200
    partners = _by_label(admin.get(f"{API}/menu").json())["Partners"]
    assert "Roles" not in [p["label"] for p in partners["pages"]]
    assert admin.delete(f"{ADMIN}/{roles['id']}").status_code == 409

    # Deleting a module takes its pages with it.
    assert admin.delete(f"{ADMIN}/{mod['id']}").status_code == 204
    assert "Bundles" not in _by_label(admin.get(ADMIN).json())

    logs = admin.client.get(f"{API}/audit-logs", params={"action": "menu."}).json()["items"]
    assert {"menu.item_created", "menu.reordered", "menu.item_updated", "menu.item_deleted"} <= {
        e["action"] for e in logs
    }
