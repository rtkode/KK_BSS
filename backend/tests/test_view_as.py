"""View as partner: a platform admin (or a partner, for its own branch) sees the app exactly as
an account below sees it, read-only, with nothing above that account leaking in, and start and
end in the audit log."""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import create_engine, text

from app.core.config import Settings
from app.models import Tenant
from app.services import view_as
from tests.conftest import Session, db_config, sign_in_new_user
from tests.test_catalogues import _live_partner
from tests.test_network import make_tenant, partner_with_admin
from tests.test_partner_rates import _priced_supplier

API = "/api/v1"
ME = f"{API}/auth/me"
VIEW = f"{API}/view-as"
PARTNERS = f"{API}/partners"


def _start(s: Session, tenant_id: str, user_id: str | None = None) -> Any:
    return s.post(f"{VIEW}/start", json={"tenant_id": tenant_id, "user_id": user_id})


def _audit(s: Session, action: str) -> list[dict[str, Any]]:
    r = s.get(f"{API}/audit-logs", params={"action": action, "limit": 50})
    assert r.status_code == 200, r.text
    return [e for e in r.json()["items"] if e["action"] == action]


def test_admin_sees_the_partner_as_its_admin_does_and_nothing_above(admin: Session) -> None:
    sid = _priced_supplier(admin)
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["catalogue", "inventory"])
    r = admin.put(f"{PARTNERS}/{acme_id}/commercial",
                  json={"billing_model": "prepaid", "notes": "Pays late, watch it"})  # fmt: skip
    assert r.status_code == 200, r.text
    own = acme.get(ME).json()

    r = _start(admin, acme_id)
    assert r.status_code == 200, r.text
    assert r.json()["tenant_name"] == "Acme" and r.json()["user_id"] is None

    me = admin.get(ME).json()
    assert me["view_as"]["tenant_id"] == acme_id
    assert me["view_as"]["viewer_email"] == "admin@example.com"
    assert me["tenant_id"] == acme_id and me["tenant_type"] == "partner"
    assert me["email"] == "admin@example.com"  # still the same person
    assert "super_admin" not in me["roles"]
    # Exactly the partner admin's rights (bar viewing as someone else).
    assert set(me["permissions"]) == set(own["permissions"]) - {"tenants.view_as"}
    assert not set(me["permissions"]) & {"suppliers.view", "platform.settings.view"}

    # The menu is the partner's: no platform pages.
    def routes(s: Session) -> set[str]:
        menu = s.get(f"{API}/menu").json()
        return {p["route_path"] for m in menu for p in m["pages"]} | {
            m["route_path"] for m in menu if m["route_path"]
        }

    assert routes(admin) == routes(acme)
    assert all(not r.startswith("/suppliers") for r in routes(admin))

    # The partner's own page as it sees it: the parent's notes and supplier list stay hidden.
    page = admin.get(f"{PARTNERS}/{acme_id}").json()
    assert page["profile"]["notes"] is None
    assert sid not in {s["id"] for s in page["suppliers"]}
    assert admin.get(f"{API}/suppliers").status_code == 403
    # Its network: only itself and below.
    assert {t["name"] for t in admin.get(f"{API}/tenants").json()} == {"Acme"}


def test_nothing_can_be_changed_while_viewing(admin: Session) -> None:
    acme_id, _ = partner_with_admin(admin, "Acme")
    assert _start(admin, acme_id).status_code == 200

    r = admin.put(f"{PARTNERS}/{acme_id}/commercial", json={"billing_model": "prepaid"})
    assert r.status_code == 403 and r.json()["detail"] == "view_as_read_only"
    r = admin.post(f"{API}/tenants", json={"type": "reseller", "name": "Shop", "slug": "shop"})
    assert r.status_code == 403 and r.json()["detail"] == "view_as_read_only"
    assert admin.put(f"{API}/auth/me/language", json={"language": "es"}).status_code == 403
    # No viewing from inside a view.
    assert _start(admin, acme_id).status_code == 403

    assert admin.post(f"{VIEW}/stop").status_code == 204
    me = admin.get(ME).json()
    assert me["view_as"] is None and me["tenant_type"] == "platform"
    assert "super_admin" in me["roles"]

    started = _audit(admin, "view_as.started")
    ended = _audit(admin, "view_as.ended")
    assert started[0]["entity_id"] == acme_id and started[0]["after"]["account"] == "Acme"
    assert ended[0]["after"]["reason"] == "exit"


def test_the_write_guard_refuses_any_save_in_the_request(settings: Settings,
                                                         admin: Session) -> None:  # fmt: skip
    db = admin.client.app.state.database.session()  # type: ignore[attr-defined]
    try:
        view_as.guard_session(db)
        t = db.scalars(text("SELECT 1")).first()
        assert t == 1  # reads are fine
        platform = db.query(Tenant).first()
        assert platform is not None
        platform.name = "Hijacked"
        with pytest.raises(view_as.ReadOnlyViolation):
            db.flush()
    finally:
        db.rollback()
        db.close()


def test_partner_views_only_its_own_branch(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    sub_id = make_tenant(acme, "Acme North")["tenant"]["id"]
    shop_id = make_tenant(acme, "Shop One", "reseller", parent_id=sub_id)["tenant"]["id"]
    other_id = make_tenant(admin, "Globex")["tenant"]["id"]
    platform_id = admin.get(ME).json()["tenant_id"]

    names = {t["name"] for t in acme.get(f"{VIEW}/targets").json()}
    assert names == {"Acme North", "Shop One"}
    assert _start(acme, other_id).status_code == 404
    assert _start(acme, platform_id).status_code == 404
    assert _start(acme, acme_id).status_code == 404  # not itself

    acme_perms = set(acme.get(ME).json()["permissions"])
    assert _start(acme, shop_id).status_code == 200
    me = acme.get(ME).json()
    assert me["tenant_type"] == "reseller" and me["view_as"]["tenant_name"] == "Shop One"
    assert set(me["permissions"]) <= acme_perms  # never more than the viewer holds
    assert "catalogue.manage" not in me["permissions"]  # a reseller makes no catalogues
    assert acme.post(f"{VIEW}/stop").status_code == 204

    # A partner whose people may not view as others can't start.
    r = admin.put(f"{PARTNERS}/{acme_id}/access",
                  json={"modules": {}, "parts": {"tenants.partners": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    assert _start(acme, sub_id).status_code == 403


def test_view_as_one_user_of_the_account(admin: Session) -> None:
    acme_id, _ = partner_with_admin(admin, "Acme")
    found = admin.get(f"{API}/roles", params={"tenant_id": acme_id}).json()
    roles = {r["key"]: r["id"] for r in found}
    r = admin.post(f"{API}/users", json={"tenant_id": acme_id, "email": "eve@acme.example.com",
                                         "full_name": "Eve Viewer",
                                         "role_ids": [roles["partner_viewer"]]})  # fmt: skip
    assert r.status_code == 201, r.text
    eve = sign_in_new_user(admin.client, "eve@acme.example.com", r.json()["temporary_password"])
    eve_perms = set(eve.get(ME).json()["permissions"])

    people = admin.get(f"{VIEW}/targets/{acme_id}/users").json()
    eve_id = next(p["id"] for p in people if p["email"] == "eve@acme.example.com")
    assert "Partner viewer" in next(p["roles"] for p in people if p["id"] == eve_id)

    r = _start(admin, acme_id, eve_id)
    assert r.status_code == 200, r.text
    me = admin.get(ME).json()
    assert me["view_as"]["user_name"] == "Eve Viewer"
    assert set(me["permissions"]) == eve_perms
    assert "tenants.manage" not in me["permissions"]

    # A user from another account can't be picked.
    admin.post(f"{VIEW}/stop")
    other_id, _ = partner_with_admin(admin, "Globex")
    assert _start(admin, other_id, eve_id).status_code == 404


def test_view_ends_by_itself_when_it_runs_out_or_the_right_goes(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    sub_id = make_tenant(acme, "Acme North")["tenant"]["id"]
    assert _start(admin, acme_id).status_code == 200

    engine = create_engine(db_config().url())
    with engine.begin() as conn:
        conn.execute(text("UPDATE auth_sessions SET view_expires_at = '2000-01-01' "
                          "WHERE view_tenant_id IS NOT NULL"))  # fmt: skip
    me = admin.get(ME).json()
    assert me["view_as"] is None and me["tenant_type"] == "platform"
    assert _audit(admin, "view_as.ended")[0]["after"]["reason"] == "expired"

    # The partner loses the right while viewing: the next request is its own account again.
    assert _start(acme, sub_id).status_code == 200
    r = admin.put(f"{PARTNERS}/{acme_id}/access",
                  json={"modules": {}, "parts": {"tenants.partners": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    me = acme.get(ME).json()
    assert me["view_as"] is None and me["tenant_id"] == acme_id
    engine.dispose()


def test_reports_and_audit_in_view_are_the_partners_own(admin: Session) -> None:
    pid, _ = _live_partner(admin)
    r = admin.post(f"{PARTNERS}/{pid}/activate")
    assert r.status_code == 200, r.text
    assert _start(admin, pid).status_code == 200
    # The rate card it buys at: the markup the platform put on it stays hidden, as for its own
    # people.
    r = admin.get(f"{API}/audit-logs", params={"action": "partner.rates", "limit": 200})
    assert r.status_code == 200, r.text
    entries = [e for e in r.json()["items"] if e["entity_type"] == "partner_rate_card"]
    assert entries and all("avg_markup" not in (e["after"] or {}) for e in entries)
    # The account never sees its own rate card's costs.
    assert admin.get(f"{PARTNERS}/{pid}/rate-cards").status_code in (403, 404)
