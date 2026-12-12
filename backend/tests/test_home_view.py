"""Simple home view: the account above picks the screen a partner's people land on (full menu
or big tiles), optionally locked; each person can pick their own in My appearance."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_network import partner_with_admin

ME = "/api/v1/auth/me"


def test_partner_home_view_default_lock_and_personal_choice(admin: Session) -> None:
    pid, acme = partner_with_admin(admin, "Acme")
    me = acme.get(ME).json()
    assert (me["home_view"], me["home_view_locked"]) == ("full", False)
    assert me["appearance"].get("layout") is None
    # The platform account has no partner profile: full menu, nothing locked.
    assert admin.get(ME).json()["home_view"] == "full"

    # The account above makes the simple view the partner's default.
    r = admin.put(f"/api/v1/partners/{pid}/home-view", json={"home_view": "simple"})
    assert r.status_code == 200, r.text
    assert r.json()["profile"]["home_view"] == "simple"
    assert r.json()["profile"]["home_view_locked"] is False
    me = acme.get(ME).json()
    assert (me["home_view"], me["home_view_locked"]) == ("simple", False)

    # A person can still pick the full menu for themselves, and go back to the default.
    r = acme.put(f"{ME}/appearance", json={"layout": "full"})
    assert r.status_code == 200, r.text
    assert r.json()["appearance"]["layout"] == "full"
    assert acme.put(f"{ME}/appearance", json={}).json()["appearance"].get("layout") is None
    assert acme.put(f"{ME}/appearance", json={"layout": "tiles"}).status_code == 422

    # Locked: the person's own choice no longer counts (the app reads home_view_locked).
    r = admin.put(f"/api/v1/partners/{pid}/home-view", json={"home_view": "simple", "locked": True})
    assert r.json()["profile"]["home_view_locked"] is True
    me = acme.get(ME).json()
    assert (me["home_view"], me["home_view_locked"]) == ("simple", True)

    # Only an account above sets it: not the partner itself, not for its own account.
    assert acme.put(
        f"/api/v1/partners/{pid}/home-view", json={"home_view": "full"}
    ).status_code in (403, 404)
    assert (
        admin.put(f"/api/v1/partners/{pid}/home-view", json={"home_view": "big"}).status_code == 422
    )


def test_partner_sign_in_page_follows_its_home_view(admin: Session) -> None:
    pid, _ = partner_with_admin(admin, "Acme")
    slug = admin.get(f"/api/v1/partners/{pid}").json()["slug"]
    page = f"/api/v1/branding/public?portal={slug}"
    assert admin.client.get(page).json()["home_view"] == "full"
    admin.put(f"/api/v1/partners/{pid}/home-view", json={"home_view": "simple"})
    r = admin.client.get(page).json()
    assert (r["portal"], r["home_view"]) == (slug, "simple")
    # The platform's own page stays the usual one.
    assert admin.client.get("/api/v1/branding/public").json()["home_view"] == "full"
