"""A user can be limited to some partners below their account (users.partner_scope): they then
see and work with only those partners (and everything below each), plus their own account."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session, sign_in_new_user
from tests.test_network import make_tenant, partner_with_admin

API = "/api/v1"


def _role(s: Session, key: str) -> str:
    return next(r["id"] for r in s.get(f"{API}/roles").json() if r["key"] == key)


def _user(boss: Session, email: str, scope: dict[str, Any] | None, **extra: Any) -> Any:
    body: dict[str, Any] = {
        "email": email,
        "full_name": email.split("@")[0].title(),
        "role_ids": [_role(boss, "partner_admin")],
        **extra,
    }
    if scope is not None:
        body["partner_scope"] = scope
    return boss.post(f"{API}/users", json=body)


def _names(s: Session) -> set[str]:
    return {t["name"] for t in s.get(f"{API}/tenants").json()}


def test_user_limited_to_chosen_partners(admin: Session) -> None:
    acme_id, boss = partner_with_admin(admin, "Acme")
    north = make_tenant(boss, "North")["tenant"]
    south = make_tenant(boss, "South")["tenant"]
    ne = make_tenant(boss, "North East", parent_id=north["id"])["tenant"]
    make_tenant(boss, "South Shop", "reseller", parent_id=south["id"])

    # The picker offers every account below Acme.
    choices = {c["name"]: c["depth"] for c in boss.get(f"{API}/partner-access/choices").json()}
    assert choices == {"North": 1, "South": 1, "North East": 2, "South Shop": 2}

    r = _user(boss, "ops@acme.example.com", {"all": False, "partner_ids": [north["id"]]})
    assert r.status_code == 201, r.text
    created = r.json()
    assert created["user"]["partner_ids"] == [north["id"]]
    assert created["user"]["partner_names"] == ["North"]
    ops = sign_in_new_user(boss.client, "ops@acme.example.com", created["temporary_password"])

    # Own account + North and everything below it; South is out of reach everywhere.
    assert _names(ops) == {"Acme", "North", "North East"}
    assert {p["name"] for p in ops.get(f"{API}/partners").json()["items"]} == _names(ops)
    assert ops.get(f"{API}/tenants/{south['id']}").status_code == 404
    assert ops.get(f"{API}/partners/{south['id']}").status_code == 404
    assert ops.get(f"{API}/users", params={"tenant_id": south["id"]}).status_code == 404
    assert ops.get(f"{API}/partners/{ne['id']}").status_code == 200
    kids = {c["name"] for c in ops.get(f"{API}/partners/{acme_id}").json()["children"]}
    assert kids == {"North"}
    choices = {c["name"] for c in ops.get(f"{API}/partner-access/choices").json()}
    assert choices == {"North", "North East"}

    # They can only hand out what they reach themselves.
    assert _user(ops, "a@acme.example.com", None).status_code == 422  # all partners
    r = _user(ops, "b@acme.example.com", {"all": False, "partner_ids": [south["id"]]})
    assert r.status_code == 422
    r = _user(ops, "c@acme.example.com", {"all": False, "partner_ids": [ne["id"]]})
    assert r.status_code == 201, r.text
    # A user of a partner they reach may see everything below that partner.
    r = _user(ops, "d@north.example.com", None, tenant_id=north["id"])
    assert r.status_code == 201, r.text

    # Nor manage someone who reaches more than they do.
    me = boss.get(f"{API}/auth/me").json()
    assert ops.patch(f"{API}/users/{me['id']}", json={"full_name": "X"}).status_code == 403
    # And they can't widen their own access.
    mine = ops.get(f"{API}/auth/me").json()["id"]
    r = ops.patch(f"{API}/users/{mine}", json={"partner_scope": {"all": True}})
    assert r.status_code == 403

    # A partner they add under their own account stays theirs.
    west = make_tenant(ops, "West")["tenant"]
    assert west["parent_id"] == acme_id
    assert "West" in _names(ops)
    assert set(ops.get(f"{API}/users/{mine}").json()["partner_names"]) == {"North", "West"}

    # The boss opens everything up again.
    r = boss.patch(f"{API}/users/{mine}", json={"partner_scope": {"all": True}})
    assert r.status_code == 200, r.text
    assert r.json()["partner_ids"] is None
    assert _names(ops) == {"Acme", "North", "South", "North East", "South Shop", "West"}


def test_picking_a_partner_below_another_keeps_the_top_one(admin: Session) -> None:
    _acme, boss = partner_with_admin(admin, "Acme")
    north = make_tenant(boss, "North")["tenant"]
    ne = make_tenant(boss, "North East", parent_id=north["id"])["tenant"]
    r = _user(boss, "x@acme.example.com", {"all": False, "partner_ids": [ne["id"], north["id"]]})
    assert r.status_code == 201, r.text
    assert r.json()["user"]["partner_ids"] == [north["id"]]
    # Nobody else's partner can be picked.
    other = make_tenant(admin, "Globex")["tenant"]
    r = _user(boss, "y@acme.example.com", {"all": False, "partner_ids": [other["id"]]})
    assert r.status_code == 422


def test_limited_user_with_no_partners_sees_only_their_account(admin: Session) -> None:
    _acme, boss = partner_with_admin(admin, "Acme")
    make_tenant(boss, "North")
    r = _user(boss, "solo@acme.example.com", {"all": False, "partner_ids": []})
    assert r.status_code == 201, r.text
    solo = sign_in_new_user(boss.client, "solo@acme.example.com", r.json()["temporary_password"])
    assert _names(solo) == {"Acme"}
    assert [p["name"] for p in solo.get(f"{API}/partners").json()["items"]] == ["Acme"]
    assert solo.get(f"{API}/partner-access/choices").json() == []
