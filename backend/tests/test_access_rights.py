"""Access rights across modules: what an account above switches off stops working for the
account below (shop, catalogue, payments), platform-only rights never reach a partner's users,
and an account doesn't see what its parent keeps about it (internal notes, the markup on the
rate card it buys at, the parent's other suppliers)."""

from __future__ import annotations

from typing import Any

from app.core.config import Settings
from tests.conftest import Session, sign_in_new_user
from tests.test_catalogues import _live_partner
from tests.test_network import make_tenant, partner_with_admin
from tests.test_partner_rates import _priced_supplier
from tests.test_payments import GOOD, PAY, FakeStripe, _gateway, _open_shop, stripe  # noqa: F401
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import STORE

PARTNERS = "/api/v1/partners"
ROLES = "/api/v1/roles"
USERS = "/api/v1/users"


def _set_module(admin: Session, pid: str, key: str, level: str) -> None:
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {key: level}})
    assert r.status_code == 200, r.text


def test_switching_modules_off_closes_the_shop_and_empties_it(admin: Session) -> None:
    pid, slug = _open_shop(admin)
    c = admin.client
    assert c.get(f"{STORE}/stores/{slug}").status_code == 200
    assert c.get(f"{STORE}/stores/{slug}/destinations").json() != []

    # Catalogue off: the shop stays up but has nothing on sale.
    _set_module(admin, pid, "catalogue", "off")
    assert c.get(f"{STORE}/stores/{slug}/destinations").json() == []
    assert c.get(f"{STORE}/stores/{slug}/destinations/IN").status_code == 404
    # The shop's checks say why it is empty.
    checks = {x["key"]: x["done"] for x in admin.get(f"{SHOPS}/{pid}").json()["checks"]}
    assert checks["catalogue_module"] is False and checks["catalogues"] is True
    _set_module(admin, pid, "catalogue", "full")
    checks = {x["key"]: x["done"] for x in admin.get(f"{SHOPS}/{pid}").json()["checks"]}
    assert checks["catalogue_module"] is True
    assert c.get(f"{STORE}/stores/{slug}/destinations").json() != []

    # Storefronts off: the shop closes, even though it is still switched on in its settings.
    _set_module(admin, pid, "storefront", "off")
    assert c.get(f"{STORE}/stores/{slug}").status_code == 404
    assert c.get(f"/s/{slug}/").status_code == 404
    shop = admin.get(f"{SHOPS}/{pid}").json()
    assert {x["key"]: x["done"] for x in shop["checks"]}["module"] is False
    r = admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True})
    assert r.status_code == 422 and "Storefronts module" in r.text
    # View only still lets the shop run (the partner just can't change it).
    _set_module(admin, pid, "storefront", "view")
    assert c.get(f"{STORE}/stores/{slug}").status_code == 200


def test_switching_payments_off_stops_checkout(admin: Session, stripe: FakeStripe,  # noqa: F811
                                               settings: Settings) -> None:  # fmt: skip
    g = _gateway(admin)
    pid, slug = _open_shop(admin)
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    base = f"{PAY}/accounts/{pid}/gateways/{tg['gateways'][0]['id']}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    assert admin.client.get(f"{STORE}/stores/{slug}").json()["checkout"] is True

    _set_module(admin, pid, "billing", "off")
    c = admin.client
    assert c.get(f"{STORE}/stores/{slug}").json()["checkout"] is False
    plan = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    body = {"plan_id": plan["id"], "email": "ana@example.com", "country": "IN"}
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code >= 400, r.text

    # And it can't be switched on again until the module is back.
    assert admin.post(f"{base}/status", json={"active": False}).status_code == 200
    r = admin.post(f"{base}/status", json={"active": True})
    assert r.status_code == 422 and "Payments module" in r.text
    _set_module(admin, pid, "billing", "full")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    assert c.get(f"{STORE}/stores/{slug}").json()["checkout"] is True


def test_platform_only_rights_never_reach_a_partners_users(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["inventory", "catalogue"])
    platform_id = admin.get("/api/v1/auth/me").json()["tenant_id"]

    # Not in a role owned by a partner, even when the Super Admin builds it.
    r = admin.post(ROLES, json={"tenant_id": acme_id, "name": "Stock keeper",
                                "permissions": ["catalogue.view", "suppliers.view"]})  # fmt: skip
    assert r.status_code == 422 and "suppliers.view" in r.text
    r = admin.post(ROLES, json={"tenant_id": acme_id, "name": "Viewer",
                                "permissions": ["catalogue.view", "inventory.view"]})  # fmt: skip
    assert r.status_code == 201, r.text
    role_id = r.json()["id"]
    r = admin.put(f"{ROLES}/{role_id}", json={"name": "Viewer",
                                              "permissions": ["inventory.manage"]})  # fmt: skip
    assert r.status_code == 422 and "inventory.manage" in r.text

    # A platform role that carries them is the platform's own: not offered to, nor given to,
    # a partner's user.
    r = admin.post(ROLES, json={"tenant_id": platform_id, "name": "Ops",
                                "permissions": ["catalogue.view", "suppliers.manage"]})  # fmt: skip
    assert r.status_code == 201, r.text
    ops = r.json()["id"]
    assert ops in {x["id"] for x in admin.get(ROLES, params={"tenant_id": platform_id}).json()}
    assert ops not in {x["id"] for x in admin.get(ROLES, params={"tenant_id": acme_id}).json()}
    r = admin.post(USERS, json={"tenant_id": acme_id, "email": "ops@acme.example.com",
                                "full_name": "Ops", "role_ids": [ops]})  # fmt: skip
    assert r.status_code == 422, r.text

    # The partner admin can't offer them either, and never holds them.
    perms = set(acme.get("/api/v1/auth/me").json()["permissions"])
    assert not perms & {
        "suppliers.view",
        "suppliers.manage",
        "inventory.manage",
        "payments.gateways",
        "storefront.templates",
        "masters.manage",
    }
    offered = {p["key"] for p in acme.get("/api/v1/permissions").json()}
    assert "suppliers.view" not in offered and "inventory.view" in offered
    assert acme.get("/api/v1/suppliers").status_code == 403


def test_rate_cards_have_their_own_switch(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    sub_id = make_tenant(acme, "Acme North")["tenant"]["id"]
    assert "tenants.rates" in acme.get("/api/v1/auth/me").json()["permissions"]

    r = admin.put(f"{PARTNERS}/{acme_id}/access",
                  json={"modules": {}, "parts": {"tenants.rates": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    parts = {x["key"]: x["on"] for m in r.json()["modules"] for x in m["parts"]}
    assert parts["tenants.rates"] is False and parts["tenants.partners"] is True

    perms = set(acme.get("/api/v1/auth/me").json()["permissions"])
    assert "tenants.rates" not in perms and "tenants.manage" in perms
    r = acme.post(f"{PARTNERS}/{sub_id}/rate-cards", json={})
    assert r.status_code == 403, r.text


def _commercial(notes: str) -> dict[str, Any]:
    return {"billing_model": "prepaid", "notes": notes}


def test_own_account_page_hides_the_parents_notes_and_choices(admin: Session) -> None:
    sid = _priced_supplier(admin)
    acme_id, acme = partner_with_admin(admin, "Acme")
    r = admin.put(f"{PARTNERS}/{acme_id}/commercial", json=_commercial("Pays late, watch it"))
    assert r.status_code == 200, r.text

    seen_above = admin.get(f"{PARTNERS}/{acme_id}").json()
    assert seen_above["profile"]["notes"] == "Pays late, watch it"
    assert sid in {s["id"] for s in seen_above["suppliers"]}

    own = acme.get(f"{PARTNERS}/{acme_id}").json()
    assert own["profile"]["notes"] is None
    assert own["suppliers"] == []  # none given to it yet; the platform's list stays hidden
    assert own["profile"]["billing_model"] == "prepaid"  # its own terms are still shown


def test_audit_log_hides_the_markup_on_the_card_you_buy_at(admin: Session) -> None:
    pid, _ = _live_partner(admin)
    r = admin.post(f"{PARTNERS}/{pid}/activate")
    assert r.status_code == 200, r.text
    partner = sign_in_new_user(admin.client, r.json()["admin_email"],
                               r.json()["admin_temporary_password"])  # fmt: skip

    def card_entries(s: Session) -> list[dict[str, Any]]:
        r = s.get("/api/v1/audit-logs", params={"action": "partner.rates", "limit": 200})
        assert r.status_code == 200, r.text
        return [e for e in r.json()["items"] if e["entity_type"] == "partner_rate_card"]

    above = card_entries(admin)
    assert above and any("avg_markup" in (e["after"] or {}) for e in above)
    own = card_entries(partner)
    assert own and all("avg_markup" not in (e["after"] or {}) for e in own)
    assert all("below_cost" not in (e["before"] or {}) for e in own)
