"""Partner network, users and roles: scoping, suspension, modules and no privilege escalation."""

from __future__ import annotations

from typing import Any

from tests.conftest import NEW_PASSWORD, Session, login, sign_in_new_user

API = "/api/v1"


def make_tenant(s: Session, name: str, type_: str = "partner", **extra: Any) -> dict[str, Any]:
    body = {"type": type_, "name": name, "slug": name.lower().replace(" ", "-"), **extra}
    r = s.post(f"{API}/tenants", json=body)
    assert r.status_code == 201, r.text
    return dict(r.json())


def partner_with_admin(admin: Session, name: str = "Acme", **extra: Any) -> tuple[str, Session]:
    email = f"boss@{name.lower()}.example.com"
    created = make_tenant(admin, name, admin_email=email, admin_name=f"{name} Boss", **extra)
    assert created["admin_temporary_password"]
    return created["tenant"]["id"], sign_in_new_user(
        admin.client, email, created["admin_temporary_password"]
    )


def test_partner_admin_sees_only_their_own_network(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    other = make_tenant(admin, "Globex")

    me = acme.get(f"{API}/auth/me").json()
    assert me["tenant_id"] == acme_id
    assert "partner_admin" in me["roles"]

    sub = make_tenant(acme, "Acme North")
    assert sub["tenant"]["parent_id"] == acme_id
    reseller = make_tenant(acme, "Shop One", "reseller", parent_id=sub["tenant"]["id"])

    names = {t["name"]: t["depth"] for t in acme.get(f"{API}/tenants").json()}
    assert names == {"Acme": 0, "Acme North": 1, "Shop One": 2}
    assert acme.get(f"{API}/tenants/{other['tenant']['id']}").status_code == 404
    assert admin.get(f"{API}/tenants/{reseller['tenant']['id']}").status_code == 200

    # A reseller can only have resellers below it, never partners.
    r = acme.post(
        f"{API}/tenants",
        json={"type": "partner", "name": "Nope", "slug": "nope",
              "parent_id": reseller["tenant"]["id"]},
    )  # fmt: skip
    assert r.status_code == 422
    r = acme.post(
        f"{API}/tenants",
        json={"type": "reseller", "name": "Sub Shop", "slug": "sub-shop",
              "parent_id": reseller["tenant"]["id"]},
    )  # fmt: skip
    assert r.status_code == 201


def test_cannot_suspend_or_rewire_own_account(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin)
    r = acme.patch(f"{API}/tenants/{acme_id}", json={"status": "suspended"})
    assert r.status_code == 403
    r = acme.put(f"{API}/tenants/{acme_id}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 403
    r = acme.put(f"{API}/tenants/{acme_id}/live-api", json={"approved": True})
    assert r.status_code == 403


def test_suspension_blocks_the_whole_branch(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin)
    shop = make_tenant(
        acme, "Shop", "reseller", admin_email="owner@shop.example.com", admin_name="Owner"
    )
    shop_user = sign_in_new_user(
        admin.client, "owner@shop.example.com", shop["admin_temporary_password"]
    )
    assert shop_user.get(f"{API}/auth/me").status_code == 200

    r = admin.patch(f"{API}/tenants/{acme_id}", json={"status": "suspended"})
    assert r.status_code == 200 and r.json()["status"] == "suspended"

    # Existing sessions stop working, below the suspended partner too.
    assert acme.get(f"{API}/auth/me").status_code == 401
    assert shop_user.get(f"{API}/auth/me").status_code == 401
    r = login(shop_user.client, "owner@shop.example.com", NEW_PASSWORD)
    assert r.status_code == 403 and r.json()["detail"] == "account_suspended"

    admin.patch(f"{API}/tenants/{acme_id}", json={"status": "active"})
    assert login(shop_user.client, "owner@shop.example.com", NEW_PASSWORD).status_code == 200

    actions = [e["action"] for e in admin.get(f"{API}/audit-logs").json()["items"]]
    assert "tenant.suspended" in actions and "tenant.reactivated" in actions


def test_modules_flow_down_and_switch_off_in_cascade(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin)
    shop = make_tenant(acme, "Shop", "reseller")["tenant"]

    sub = make_tenant(acme, "Acme Sub")["tenant"]

    # Partner API is not on by default; the child cannot get it before the parent has it.
    r = acme.put(f"{API}/tenants/{sub['id']}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 422
    r = admin.put(f"{API}/tenants/{acme_id}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 200
    r = acme.put(f"{API}/tenants/{sub['id']}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 200

    # A reseller never gets modules outside its set (no Partner API); unbuilt ones never.
    r = acme.put(f"{API}/tenants/{shop['id']}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 422
    r = admin.put(f"{API}/tenants/{acme_id}/modules/orders", json={"enabled": True})
    assert r.status_code == 422

    # Switching off at the partner switches it off below too.
    admin.put(f"{API}/tenants/{acme_id}/modules/partner_api", json={"enabled": False})
    mods = {m["key"]: m for m in admin.get(f"{API}/tenants/{sub['id']}").json()["modules"]}
    assert mods["partner_api"]["enabled"] is False
    mods = {m["key"]: m for m in admin.get(f"{API}/tenants/{shop['id']}").json()["modules"]}
    assert mods["partner_api"]["available"] is False and mods["tenants"]["available"] is True


def test_roles_cannot_exceed_what_the_granter_holds(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin)

    # Platform-only permissions can't go into a partner's custom role.
    r = acme.post(
        f"{API}/roles", json={"name": "Sneaky", "permissions": ["platform.settings.view"]}
    )
    assert r.status_code == 422

    r = acme.post(
        f"{API}/roles",
        json={"name": "Support desk", "permissions": ["users.view", "audit.view"]},
    )
    assert r.status_code == 201, r.text
    support_role = r.json()

    roles = {r["key"]: r for r in acme.get(f"{API}/roles").json()}
    assert "super_admin" not in roles  # system roles are tied to tenant types
    assert support_role["key"] in roles

    # A user with the custom role can view users but not create them.
    r = acme.post(
        f"{API}/users",
        json={
            "email": "desk@acme.example.com",
            "full_name": "Desk",
            "role_ids": [support_role["id"]],
        },
    )
    assert r.status_code == 201, r.text
    desk = sign_in_new_user(admin.client, "desk@acme.example.com", r.json()["temporary_password"])
    assert desk.get(f"{API}/users").status_code == 200
    r = desk.post(f"{API}/users", json={"email": "x@acme.example.com", "full_name": "X"})
    assert r.status_code == 403

    # The super admin role can't be given to a partner user, even by the Super Admin.
    sa_role = next(r for r in admin.get(f"{API}/roles").json() if r["key"] == "super_admin")
    r = admin.post(
        f"{API}/users",
        json={
            "tenant_id": acme_id,
            "email": "evil@acme.example.com",
            "full_name": "Evil",
            "role_ids": [sa_role["id"]],
        },
    )
    assert r.status_code == 422

    # Nobody can change their own roles or status; a role in use can't be deleted.
    me = acme.get(f"{API}/auth/me").json()
    r = acme.patch(f"{API}/users/{me['id']}", json={"role_ids": []})
    assert r.status_code == 403
    assert acme.delete(f"{API}/roles/{support_role['id']}").status_code == 409


def test_lower_user_cannot_manage_a_higher_one(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    r = acme.post(
        f"{API}/roles", json={"name": "User admin", "permissions": ["users.view", "users.manage"]}
    )
    role = r.json()
    r = acme.post(
        f"{API}/users",
        json={"email": "ua@acme.example.com", "full_name": "UA", "role_ids": [role["id"]]},
    )
    ua = sign_in_new_user(admin.client, "ua@acme.example.com", r.json()["temporary_password"])
    boss = acme.get(f"{API}/auth/me").json()
    r = ua.post(f"{API}/users/{boss['id']}/reset-password")
    assert r.status_code == 403 and r.json()["detail"] == "user_outranks_you"
    r = ua.patch(f"{API}/users/{boss['id']}", json={"status": "disabled"})
    assert r.status_code == 403


def test_admin_can_reset_a_users_password(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    boss = acme.get(f"{API}/auth/me").json()
    r = admin.post(f"{API}/users/{boss['id']}/reset-password")
    assert r.status_code == 200
    temp = r.json()["temporary_password"]
    assert acme.get(f"{API}/auth/me").status_code == 401  # signed out everywhere
    r = login(acme.client, boss["email"], temp)
    assert r.json()["status"] == "password_change_required"


def test_branding_per_partner_and_custom_domain(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    current = acme.get(f"{API}/branding/current").json()
    assert current["platform_name"] == "Acme"

    form = {
        "platform_name": "Acme Mobile",
        "primary_color": "#112233",
        "accent_color": "#445566",
        "custom_domain": "Portal.Acme.example.com",
    }
    r = acme.put(f"{API}/branding", json=form)
    assert r.status_code == 200, r.text
    assert r.json()["custom_domain"] == "portal.acme.example.com"

    public = acme.client.get(
        f"{API}/branding/public", headers={"host": "portal.acme.example.com"}
    ).json()
    assert public["platform_name"] == "Acme Mobile"
    default = acme.client.get(f"{API}/branding/public").json()
    assert default["platform_name"] != "Acme Mobile"

    # Same domain on another account is refused; bad domains are refused.
    globex = make_tenant(admin, "Globex")["tenant"]
    r = admin.put(f"{API}/branding?tenant_id={globex['id']}", json=form)
    assert r.status_code == 409
    r = acme.put(f"{API}/branding", json={**form, "custom_domain": "https://x"})
    assert r.status_code == 422

    # A partner cannot edit the platform's branding.
    platform_id = admin.get(f"{API}/auth/me").json()["tenant_id"]
    assert acme.get(f"{API}/branding?tenant_id={platform_id}").status_code == 404
