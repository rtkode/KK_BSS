"""Partner sign-in pages: each partner's page has its own address and look, and people sign in
only on their own account's page."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.main import create_app
from tests.conftest import NEW_PASSWORD, Session, make_settings
from tests.test_network import make_tenant, partner_with_admin

API = "/api/v1"


def _login(c: TestClient, email: str, portal: str | None = None, **headers: str) -> Any:
    return c.post(
        f"{API}/auth/login",
        json={"email": email, "password": NEW_PASSWORD, "portal": portal},
        headers=headers,
    )


def test_partner_page_by_path_shows_partner_branding(admin: Session) -> None:
    _, acme = partner_with_admin(admin, "Acme")
    form = {"platform_name": "Acme Mobile", "primary_color": "#112233", "accent_color": "#445566"}
    acme.put(f"{API}/branding", json=form)
    c = admin.client
    page = c.get(f"{API}/branding/public", params={"portal": "acme"}).json()
    assert page["platform_name"] == "Acme Mobile" and page["portal"] == "acme"
    assert c.get(f"{API}/branding/public").json()["portal"] is None
    r = c.get(f"{API}/branding/public", params={"portal": "nobody"})
    assert r.status_code == 404 and r.json()["detail"] == "portal_not_found"

    own = acme.get(f"{API}/branding").json()
    assert own["own_login_page"] is True
    assert own["login_url"] == "http://testserver/p/acme"
    assert own["login_addresses"] == ["http://testserver/p/acme"]
    assert acme.get(f"{API}/auth/me").json()["login_url"] == "http://testserver/p/acme"
    assert admin.get(f"{API}/auth/me").json()["login_url"] == "http://testserver/login"


def test_people_sign_in_only_on_their_own_page(admin: Session) -> None:
    partner_with_admin(admin, "Acme")
    partner_with_admin(admin, "Globex")
    boss = "boss@acme.example.com"
    c = TestClient(admin.client.app)

    # Platform page: right password, wrong door. Told where to go; no session.
    r = _login(c, boss)
    assert r.status_code == 403
    assert r.json()["detail"] == {
        "code": "wrong_login_page",
        "login_url": "http://testserver/p/acme",
        "name": "Acme",
    }
    assert c.get(f"{API}/auth/me").status_code == 401

    # Another partner's page: same.
    assert _login(c, boss, "globex").json()["detail"]["code"] == "wrong_login_page"
    # A wrong password on the wrong page gives nothing away.
    r = c.post(f"{API}/auth/login", json={"email": boss, "password": "nope", "portal": "globex"})
    assert r.status_code == 401
    # Own page works.
    assert _login(c, boss, "acme").status_code == 200

    # Platform staff can't use a partner's page either.
    c2 = TestClient(admin.client.app)
    r = c2.post(
        f"{API}/auth/login",
        json={"email": "admin@example.com", "password": NEW_PASSWORD, "portal": "acme"},
    )
    assert r.status_code == 403
    assert r.json()["detail"]["login_url"] == "http://testserver/login"


def test_accounts_below_use_their_partners_page_until_given_their_own(admin: Session) -> None:
    _, acme = partner_with_admin(admin, "Acme")
    shop = make_tenant(
        acme, "Shop", "reseller", admin_email="owner@shop.example.com", admin_name="Owner"
    )
    shop_id = shop["tenant"]["id"]
    b = acme.get(f"{API}/branding", params={"tenant_id": shop_id}).json()
    assert b["own_login_page"] is False and b["login_url"] == "http://testserver/p/acme"
    # /p/shop is the partner's page (same look, same people).
    assert (
        admin.client.get(f"{API}/branding/public", params={"portal": "shop"}).json()["portal"]
        == "acme"
    )

    form = {
        "platform_name": "Shop",
        "primary_color": "#112233",
        "accent_color": "#445566",
        "own_login_page": True,
    }
    r = acme.put(f"{API}/branding", params={"tenant_id": shop_id}, json=form)
    assert r.status_code == 200, r.text
    assert r.json()["login_url"] == "http://testserver/p/shop"
    assert (
        admin.client.get(f"{API}/branding/public", params={"portal": "shop"}).json()["portal"]
        == "shop"
    )
    # The platform can't be given a "partner page".
    r = admin.put(f"{API}/branding", json={**form, "platform_name": "KK"})
    assert r.status_code == 200 and r.json()["own_login_page"] is False


def test_custom_domain_and_sub_domain(tmp_path: Path, admin: Session) -> None:
    _, acme = partner_with_admin(admin, "Acme")
    form = {
        "platform_name": "Acme",
        "primary_color": "#112233",
        "accent_color": "#445566",
        "custom_domain": "portal.acme.example.com",
    }
    assert acme.put(f"{API}/branding", json=form).status_code == 200
    c = TestClient(admin.client.app)
    host = {"host": "portal.acme.example.com"}
    assert c.get(f"{API}/branding/public", headers=host).json()["portal"] == "acme"
    assert _login(c, "boss@acme.example.com", **host).status_code == 200
    assert acme.get(f"{API}/auth/me").json()["login_url"] == "https://portal.acme.example.com/login"

    # With PARTNER_LOGIN_DOMAIN, every partner also gets <slug>.<domain>.
    settings = make_settings(tmp_path, partner_login_domain="kkbss.example.com")
    with TestClient(create_app(settings)) as c3:
        make_tenant(admin, "Globex")
        sub = {"host": "globex.kkbss.example.com"}
        assert c3.get(f"{API}/branding/public", headers=sub).json()["portal"] == "globex"
        r = c3.get(f"{API}/branding/public", headers={"host": "nobody.kkbss.example.com"})
        assert r.status_code == 404
        # Reserved names fall through to the platform's page.
        admin_host = {"host": "admin.kkbss.example.com"}
        assert c3.get(f"{API}/branding/public", headers=admin_host).json()["portal"] is None


def test_login_code_refused_on_wrong_page(admin: Session) -> None:
    partner_with_admin(admin, "Acme")
    c = TestClient(admin.client.app)
    # Same answer either way (nothing to learn), but the wrong page never sends a code.
    r = c.post(f"{API}/auth/login/code/send", json={"email": "boss@acme.example.com"})
    assert r.status_code == 200
    r = c.post(
        f"{API}/auth/login/code",
        json={"email": "boss@acme.example.com", "code": "123456", "portal": "nobody"},
    )
    assert r.status_code == 404
