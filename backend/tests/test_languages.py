"""Languages: a user's own language, an account's default, and emails in the reader's language."""

from __future__ import annotations

from email.header import decode_header, make_header
from email.message import Message

from tests.conftest import Session
from tests.test_mail import Inbox, html_part, setup_platform_mail
from tests.test_mail import smtp as mail_server  # noqa: F401  (fixture)
from tests.test_network import partner_with_admin

API = "/api/v1"


def subject(msg: Message) -> str:
    return str(make_header(decode_header(str(msg["Subject"]))))


def test_language_choice_and_account_default(admin: Session) -> None:
    me = admin.get(f"{API}/auth/me").json()
    assert me["language"] == "en" and me["language_choice"] is None
    public = admin.client.get(f"{API}/branding/public").json()
    assert public["language"] == "en" and public["languages"]["es"] == "Español"

    r = admin.put(f"{API}/auth/me/language", json={"language": "xx"})
    assert r.status_code == 422
    r = admin.put(f"{API}/auth/me/language", json={"language": "es"})
    assert r.status_code == 200, r.text
    assert r.json()["language"] == "es" and r.json()["language_choice"] == "es"
    r = admin.put(f"{API}/auth/me/language", json={"language": None})
    assert r.json()["language"] == "en" and r.json()["language_choice"] is None

    # The account default: saving branding without the field leaves it alone.
    b = admin.get(f"{API}/branding").json()
    form = {k: b[k] for k in ("platform_name", "primary_color", "accent_color")}
    r = admin.put(f"{API}/branding", json={**form, "default_language": "es"})
    assert r.status_code == 200, r.text
    assert r.json()["default_language"] == "es"
    r = admin.put(f"{API}/branding", json=form)
    assert r.json()["default_language"] == "es"
    assert admin.client.get(f"{API}/branding/public").json()["language"] == "es"
    assert admin.get(f"{API}/auth/me").json()["language"] == "es"
    r = admin.put(f"{API}/branding", json={**form, "default_language": "zz"})
    assert r.status_code == 422


def test_emails_follow_the_readers_language(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    b = admin.get(f"{API}/branding").json()
    form = {k: b[k] for k in ("platform_name", "primary_color", "accent_color")}
    admin.put(f"{API}/branding", json={**form, "default_language": "es"})

    # A partner below a Spanish-speaking platform follows it, so its welcome is in Spanish.
    _, acme = partner_with_admin(admin)
    [welcome] = inbox.to("boss@acme.example.com")
    assert "está lista" in subject(welcome)
    assert "Contraseña temporal" in html_part(welcome)
    assert "Recibió este correo" in html_part(welcome)

    # Wording per language; English custom text doesn't leak into Spanish.
    es = {t["key"]: t for t in acme.get(f"{API}/mail/templates?language=es").json()}
    assert es["welcome_user"]["language"] == "es"
    assert "Bienvenido" in es["welcome_user"]["default_body"]
    r = acme.put(
        f"{API}/mail/templates/welcome_user?language=en",
        json={"subject": "Hello {{name}}", "body": "Welcome aboard", "enabled": True},
    )
    assert r.status_code == 200, r.text
    es = {t["key"]: t for t in acme.get(f"{API}/mail/templates?language=es").json()}
    assert es["welcome_user"]["customized"] is False
    assert acme.get(f"{API}/mail/templates?language=xx").status_code == 422

    r = acme.put(
        f"{API}/mail/templates/welcome_user?language=es",
        json={"subject": "Hola {{name}}", "body": "Bienvenida a bordo", "enabled": True},
    )
    assert r.json()["customized"] is True
    r = acme.post(f"{API}/users", json={"email": "ana@acme.example.com", "full_name": "Ana"})
    assert r.status_code == 201, r.text
    [msg] = inbox.to("ana@acme.example.com")
    assert subject(msg) == "Hola Ana"

    # Switching a message off in one language switches it off in all of them.
    r = acme.put(
        f"{API}/mail/templates/welcome_user?language=en",
        json={"subject": "Hello {{name}}", "body": "Welcome aboard", "enabled": False},
    )
    es = {t["key"]: t for t in acme.get(f"{API}/mail/templates?language=es").json()}
    assert es["welcome_user"]["enabled"] is False

    # The preview renders the chosen language.
    r = acme.post(f"{API}/mail/preview", json={"key": "password_reset", "language": "es"})
    assert "Contraseña restablecida" in r.json()["html"]

    # A user who picks English gets English, whatever the account default.
    me = acme.put(f"{API}/auth/me/language", json={"language": "en"}).json()
    assert me["language"] == "en" and me["account_language"] == "es"
    r = acme.post(f"{API}/mail/test-send", json={})
    assert r.json()["ok"] is True
    [test] = inbox.to("boss@acme.example.com")[-1:]
    assert subject(test).startswith("Test email from")
