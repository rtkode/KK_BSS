"""Per-user login options: a password, a one-time code by email, or both; and a required
second step after a password."""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from app.services import email_code
from tests.conftest import Session, login
from tests.test_mail import Inbox, setup_platform_mail, text_part
from tests.test_mail import smtp as mail_server  # noqa: F401  (fixture)

API = "/api/v1"
CODE_USER = "kim@example.com"


@pytest.fixture(autouse=True)
def no_resend_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_code, "RESEND_SECONDS", 0)


def login_code(inbox: Inbox, address: str) -> str:
    msg = [m for m in inbox.to(address) if "login code" in m["Subject"]][-1]
    match = re.search(r"\b(\d{6})\b", text_part(msg))
    assert match, text_part(msg)
    return match.group(1)


def new_user(admin: Session, email: str, **login_opts: bool) -> dict:
    r = admin.post(
        f"{API}/users",
        json={"email": email, "full_name": "Kim Code", "role_ids": [], **login_opts},
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_code_only_user_signs_in_with_an_emailed_code(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)

    bad = {"password_login": False, "email_login": False}
    r = admin.post(
        f"{API}/users",
        json={"email": "x@example.com", "full_name": "X", "role_ids": [], **bad},
    )
    assert r.status_code == 422

    created = new_user(admin, CODE_USER, password_login=False, email_login=True)
    assert created["temporary_password"] is None and created["emailed"]
    assert created["user"]["email_login"] and not created["user"]["password_login"]
    welcome = inbox.to(CODE_USER)[-1]
    assert "Email me a code" in text_part(welcome)
    assert not created["user"]["must_change_password"]

    c = TestClient(admin.client.app)
    send = c.post(f"{API}/auth/login/code/send", json={"email": CODE_USER})
    assert send.status_code == 200 and send.json()["sent_to"] == "k**@example.com"
    code = login_code(inbox, CODE_USER)

    # Unknown addresses get the same answer, and no email.
    before = len(inbox.messages)
    r = c.post(f"{API}/auth/login/code/send", json={"email": "nobody@example.com"})
    assert r.status_code == 200 and len(inbox.messages) == before

    wrong = "000000" if code != "000000" else "111111"
    r = c.post(f"{API}/auth/login/code", json={"email": CODE_USER, "code": wrong})
    assert r.status_code == 401 and r.json()["detail"] == "invalid_code"
    r = c.post(f"{API}/auth/login/code", json={"email": CODE_USER, "code": code})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ok"
    me = c.get(f"{API}/auth/me").json()
    assert me["email"] == CODE_USER and me["password_login"] is False

    # A code works once.
    c2 = TestClient(admin.client.app)
    r = c2.post(f"{API}/auth/login/code", json={"email": CODE_USER, "code": code})
    assert r.status_code == 401

    # No password sign-in, no password reset for this user.
    assert login(c2, CODE_USER, "anything-at-all").status_code == 401
    uid = created["user"]["id"]
    assert admin.post(f"{API}/users/{uid}/reset-password").status_code == 409


def test_password_users_cannot_use_codes_until_allowed(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    created = new_user(admin, "pat@example.com")
    assert created["temporary_password"] and not created["user"]["email_login"]
    c = TestClient(admin.client.app)
    c.post(f"{API}/auth/login/code/send", json={"email": "pat@example.com"})
    assert not [m for m in inbox.to("pat@example.com") if "login code" in m["Subject"]]

    # Turn codes on and passwords off; then back on, which issues a new temporary password.
    uid = created["user"]["id"]
    r = admin.patch(f"{API}/users/{uid}", json={"email_login": True, "password_login": False})
    assert r.status_code == 200, r.text
    assert r.json()["temporary_password"] is None
    # The old password is wiped, so it no longer works.
    assert login(c, "pat@example.com", created["temporary_password"]).status_code == 401
    c.post(f"{API}/auth/login/code/send", json={"email": "pat@example.com"})
    assert login_code(inbox, "pat@example.com")

    r = admin.patch(f"{API}/users/{uid}", json={"password_login": True})
    assert r.status_code == 200 and r.json()["temporary_password"] and r.json()["emailed"]
    r = login(c, "pat@example.com", r.json()["temporary_password"])
    assert r.status_code == 200 and r.json()["status"] == "password_change_required"

    # At least one way to sign in must stay on.
    off = {"email_login": False, "password_login": False}
    assert admin.patch(f"{API}/users/{uid}", json=off).status_code == 422


def test_code_sign_in_skips_the_temporary_password(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    """Someone with both ways on who comes in with an emailed code didn't use the temporary
    password, so isn't asked to replace it; a password sign-in still is."""
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    created = new_user(admin, "both@example.com", email_login=True)
    assert created["user"]["must_change_password"]
    c = TestClient(admin.client.app)
    c.post(f"{API}/auth/login/code/send", json={"email": "both@example.com"})
    r = c.post(
        f"{API}/auth/login/code",
        json={"email": "both@example.com", "code": login_code(inbox, "both@example.com")},
    )
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text
    assert c.get(f"{API}/auth/me").json()["status"] == "ok"

    c2 = TestClient(admin.client.app)
    r = login(c2, "both@example.com", created["temporary_password"])
    assert r.json()["status"] == "password_change_required"


def test_login_methods_show_only_this_persons_ways(admin: Session) -> None:
    c = TestClient(admin.client.app)

    def ways(email: str) -> dict:
        r = c.post(f"{API}/auth/login/methods", json={"email": email})
        assert r.status_code == 200, r.text
        return r.json()

    new_user(admin, "pw@example.com")
    new_user(admin, "code@example.com", password_login=False, email_login=True)
    new_user(admin, "two@example.com", email_login=True)
    assert ways("pw@example.com") == {"password": True, "code": False, "captcha": False}
    assert ways("CODE@example.com ") == {"password": False, "code": True, "captcha": False}
    assert ways("two@example.com") == {"password": True, "code": True, "captcha": False}
    # An unknown address looks like someone with both.
    assert ways("nobody@example.com") == {"password": True, "code": True, "captcha": False}


def test_browser_on_the_api_address_gets_a_page(admin: Session) -> None:
    c = TestClient(admin.client.app)
    r = c.get("/payments", headers={"accept": "text/html", "sec-fetch-dest": "document"})
    assert r.status_code == 404 and "text/html" in r.headers["content-type"]
    assert "Go to sign in" in r.text and r.headers["cache-control"] == "no-store"
    # Programs still get the API's JSON answer.
    assert c.get("/payments").json() == {"detail": "Not Found"}
    r = c.get(f"{API}/nothing-here", headers={"accept": "text/html"})
    assert r.json() == {"detail": "Not Found"}


def test_required_second_step(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, _inbox = mail_server
    setup_platform_mail(admin, port)
    created = new_user(admin, "sam@example.com", require_two_step=True)
    assert created["user"]["require_two_step"]
    c = TestClient(admin.client.app)
    r = login(c, "sam@example.com", created["temporary_password"])
    csrf = r.json()["csrf_token"]
    r = c.post(
        f"{API}/auth/password",
        json={
            "current_password": created["temporary_password"],
            "new_password": "Another-Passw0rd-2026!",
        },
        headers={"x-csrf-token": csrf},
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "mfa_enrollment_required"


def test_appearance_is_personal(admin: Session) -> None:
    me = admin.get(f"{API}/auth/me").json()
    assert me["appearance"] == {
        "theme": None,
        "font_body": None,
        "font_heading": None,
        "font_color": None,
        "menu_color": None,
        "menu_weight": None,
        "dashboard_style": None,
        "dashboard_size": None,
        "layout": None,
        "tile_size": None,
        "dashboard_view": None,
        "dashboard_hidden": None,
    }
    look = {"theme": "elegant", "font_body": None, "font_heading": None}
    r = admin.put(f"{API}/auth/me/appearance", json=look)
    assert r.status_code == 200 and r.json()["appearance"]["theme"] == "elegant"
    assert admin.put(f"{API}/auth/me/appearance", json={"theme": "nope"}).status_code == 422
    # The account's own appearance is untouched.
    assert admin.get(f"{API}/branding").json()["theme"] != "elegant"
    r = admin.put(f"{API}/auth/me/appearance", json={"dashboard_style": "sage"})
    assert r.json()["appearance"]["dashboard_style"] == "sage"
    r = admin.put(f"{API}/auth/me/appearance", json={"dashboard_size": "compact"})
    assert r.json()["appearance"]["dashboard_size"] == "compact"
    tiny = {"dashboard_size": "tiny"}
    assert admin.put(f"{API}/auth/me/appearance", json=tiny).status_code == 422
    bad = {"dashboard_style": "neon"}
    assert admin.put(f"{API}/auth/me/appearance", json=bad).status_code == 422
    r = admin.put(f"{API}/auth/me/appearance", json={})
    assert r.json()["appearance"]["theme"] is None


def test_dark_themes_and_text_colour(admin: Session) -> None:
    url = f"{API}/auth/me/appearance"
    r = admin.put(url, json={"theme": "navy", "font_color": "ice", "font_body": "inter"})
    assert r.status_code == 200
    mine = r.json()["appearance"]
    assert (mine["theme"], mine["font_color"], mine["font_body"]) == ("navy", "ice", "inter")
    # Text colours have to suit the theme: light on dark, dark on light.
    assert admin.put(url, json={"theme": "navy", "font_color": "navy"}).status_code == 422
    assert admin.put(url, json={"theme": "classic", "font_color": "snow"}).status_code == 422
    assert admin.put(url, json={"font_color": "snow"}).status_code == 422  # account theme: light
    assert admin.put(url, json={"font_color": "navy"}).status_code == 200
    assert admin.put(url, json={"theme": "classic", "font_color": "neon"}).status_code == 422
    # A dark theme is personal: an account can't pick one for everybody.
    assert admin.put(f"{API}/branding/appearance", json={"theme": "navy"}).status_code == 422
    admin.put(url, json={})


def test_menu_colour_and_weight(admin: Session) -> None:
    url = f"{API}/auth/me/appearance"
    r = admin.put(url, json={"theme": "classic", "menu_color": "forest", "menu_weight": "semibold"})
    assert r.status_code == 200, r.text
    mine = r.json()["appearance"]
    assert (mine["menu_color"], mine["menu_weight"]) == ("forest", "semibold")
    # The menu colour is set apart from the text colour.
    r = admin.put(url, json={"theme": "navy", "font_color": "snow", "menu_color": "mint"})
    assert r.status_code == 200 and r.json()["appearance"]["menu_color"] == "mint"
    # It has to suit the menu: light on a dark menu, dark on a light one.
    assert admin.put(url, json={"theme": "navy", "menu_color": "navy"}).status_code == 422
    assert admin.put(url, json={"theme": "classic", "menu_color": "snow"}).status_code == 422
    # Classy is a light theme with a dark menu panel, so it takes the light inks.
    assert admin.put(url, json={"theme": "classy", "menu_color": "sand"}).status_code == 200
    assert admin.put(url, json={"theme": "classy", "menu_color": "jet"}).status_code == 422
    # Following the account: the account's theme decides.
    assert admin.put(url, json={"menu_color": "navy"}).status_code == 200
    assert admin.put(url, json={"menu_color": "snow"}).status_code == 422
    assert admin.put(url, json={"menu_weight": "heavy"}).status_code == 422
    assert (
        admin.put(url, json={"menu_weight": "bold"}).json()["appearance"]["menu_weight"] == "bold"
    )
    admin.put(url, json={})


@pytest.mark.parametrize(
    ("brand", "body", "heading"),
    [("tele", "funnel-sans", "tele-display"), ("telko", "inter", "inter-display")],
)
def test_brand_themes_and_sign_in_page(admin: Session, brand: str, body: str, heading: str) -> None:
    mine = f"{API}/auth/me/appearance"
    # Each has a light and a dark side for a person; an account's own look is the light one.
    for theme, ink in ((brand, "jet"), (f"{brand}_dark", "snow")):
        r = admin.put(mine, json={"theme": theme, "font_color": ink, "menu_color": ink})
        assert r.status_code == 200, r.text
        assert r.json()["appearance"]["theme"] == theme
    look = {
        "theme": brand,
        "login_layout": brand,
        "font_body": body,
        "font_heading": heading,
    }
    r = admin.put(f"{API}/branding/appearance", json=look)
    assert r.status_code == 200, r.text
    public = admin.client.get(f"{API}/branding/public").json()
    assert {k: public[k] for k in look} == look
    # Changes picked for its sign-in page say so; the mark alone is not a change.
    for custom, kept in (
        ({"position": "right", "made_for": brand}, True),
        ({"made_for": brand}, False),
    ):
        r = admin.put(f"{API}/branding/appearance", json={**look, "login_custom": custom})
        assert r.status_code == 200, r.text
        saved = admin.client.get(f"{API}/branding/public").json()["login_custom"]
        assert (saved or {}).get("made_for") == (brand if kept else None)
    r = admin.put(f"{API}/branding/appearance", json={"theme": f"{brand}_dark"})
    assert r.status_code == 422
