"""The role editor's access grid: every permission sits in exactly one sub-module of its own
module, and the grid tells the caller which rights they may put into a role."""

from __future__ import annotations

from collections import Counter

from app.core import catalog
from tests.conftest import Session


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
