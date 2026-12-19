"""The role editor's access grid: every permission sits in exactly one sub-module of its own
module, and the grid tells the caller which rights they may put into a role."""

from __future__ import annotations

from collections import Counter

from app.core import catalog
from tests.conftest import Session, sign_in_new_user
from tests.test_network import make_tenant, partner_with_admin

ROLES = "/api/v1/roles"


def test_every_permission_is_in_exactly_one_section_of_its_module() -> None:
    modules = {p.key: p.module_key for p in catalog.PERMISSIONS}
    seen = Counter(k for s in catalog.ACCESS_SECTIONS for k in s.permissions)
    assert set(seen) == set(modules), set(modules) ^ set(seen)
    assert [k for k, n in seen.items() if n > 1] == []
    for s in catalog.ACCESS_SECTIONS:
        for k in s.permissions:
            assert modules[k] == s.module_key, (s.key, k)
    assert len({s.key for s in catalog.ACCESS_SECTIONS}) == len(catalog.ACCESS_SECTIONS)


def test_access_map_groups_rights_by_module_and_section(admin: Session) -> None:
    r = admin.get("/api/v1/access-map")
    assert r.status_code == 200, r.text
    modules = {m["key"]: m for m in r.json()}
    cat = modules["catalogue"]
    assert cat["name"] == "Catalogue and pricing"
    sections = {s["key"]: s for s in cat["sections"]}
    rights = {x["key"]: x for x in sections["catalogue.promos"]["rights"]}
    assert rights["promo.view"]["view"] is True
    assert rights["promo.manage"]["view"] is False
    # The super admin holds every right, so every right can go into a role.
    assert all(x["grantable"] for m in r.json() for s in m["sections"] for x in s["rights"])


def _menu_routes(s: Session) -> set[str]:
    return {p["route_path"] for m in s.get("/api/v1/menu").json() for p in m["pages"]}


def _role(s: Session, name: str, perms: list[str], hidden: list[str], **extra: object) -> str:
    r = s.post(ROLES, json={"name": name, "permissions": perms, "hidden_screens": hidden, **extra})
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _user(admin: Session, email: str, role_ids: list[str], **extra: object) -> Session:
    r = admin.post(
        "/api/v1/users",
        json={"email": email, "full_name": "Pat", "role_ids": role_ids, **extra},
    )
    assert r.status_code == 201, r.text
    return sign_in_new_user(admin.client, email, r.json()["temporary_password"])


def test_access_map_lists_screens_under_their_sub_module(admin: Session) -> None:
    modules = {m["key"]: m for m in admin.get("/api/v1/access-map").json()}
    places = {s["key"]: s for s in modules["master_data"]["sections"]}["master_data.places"]
    assert {"/master-data/countries", "/master-data/regions"} <= {
        x["route"] for x in places["screens"]
    }
    general = modules["general"]["sections"][0]
    assert {"/me/appearance", "/me/language"} <= {x["route"] for x in general["screens"]}


def test_a_role_can_switch_single_screens_off(admin: Session) -> None:
    hidden = ["/master-data/regions", "/me/appearance", "/nowhere"]
    rid = _role(admin, "Places", ["masters.view"], hidden)
    role = next(r for r in admin.get(ROLES).json() if r["id"] == rid)
    assert role["hidden_screens"] == ["/master-data/regions", "/me/appearance"]  # unknown dropped

    pat = _user(admin, "pat@example.com", [rid])
    routes = _menu_routes(pat)
    assert "/master-data/countries" in routes and "/master-data/regions" not in routes
    me = pat.get("/api/v1/auth/me").json()
    assert set(me["hidden_screens"]) == {"/master-data/regions", "/me/appearance"}
    assert pat.put("/api/v1/auth/me/appearance", json={"theme": "graphite"}).status_code == 403
    # The home page's own choices still save.
    r = pat.put("/api/v1/auth/me/appearance", json={"tile_size": "large"})
    assert r.status_code == 200, r.text
    assert pat.put("/api/v1/auth/me/language", json={"language": None}).status_code == 200

    # A screen another of their roles shows stays open.
    other = _role(admin, "Places 2", ["masters.view"], ["/me/appearance"])
    uid = me["id"]
    r = admin.patch(f"/api/v1/users/{uid}", json={"role_ids": [rid, other]})
    assert r.status_code == 200, r.text
    assert pat.get("/api/v1/auth/me").json()["hidden_screens"] == ["/me/appearance"]
    assert "/master-data/regions" in _menu_routes(pat)


def test_screens_switched_off_for_a_partner_reach_everyone_below(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["catalogue"])
    assert "/catalogues/plans" in _menu_routes(acme)
    r = admin.put(
        f"/api/v1/partners/{acme_id}/access",
        json={"modules": {}, "hidden_screens": ["/catalogues/plans", "/me/language"]},
    )
    assert r.status_code == 200, r.text
    assert r.json()["hidden_screens"] == ["/catalogues/plans", "/me/language"]
    assert "/catalogues/plans" not in _menu_routes(acme)
    assert acme.put("/api/v1/auth/me/language", json={"language": None}).status_code == 403

    # The partner's own sub-partner inherits it, and sees it as set above.
    sub = make_tenant(acme, "Acme North")["tenant"]["id"]
    detail = acme.get(f"/api/v1/partners/{sub}").json()
    assert detail["hidden_above"] == ["/catalogues/plans", "/me/language"]
    screens_offered = {
        x["route"]: x["available"]
        for m in acme.get("/api/v1/access-map").json()
        for s in m["sections"]
        for x in s["screens"]
    }
    assert screens_offered["/catalogues/plans"] is False
    assert screens_offered["/catalogues"] is True
