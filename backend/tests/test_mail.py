"""System mail: SMTP / Gmail settings, design, wording, preview, test send and automated emails.
A local aiosmtpd server stands in for the real mail server."""

from __future__ import annotations

import email
import socket
from collections.abc import Iterator
from email.message import Message
from typing import Any

import pytest
from aiosmtpd.controller import Controller
from aiosmtpd.smtp import AuthResult, LoginPassword
from sqlalchemy import create_engine, text

from tests.conftest import NEW_PASSWORD, Session, db_config, sign_in_new_user
from tests.test_network import make_tenant, partner_with_admin

API = "/api/v1"
SMTP_USER, SMTP_PASSWORD = "mailer", "smtp-pass-123"


class Inbox:
    def __init__(self) -> None:
        self.messages: list[Message] = []

    async def handle_DATA(self, server: Any, session: Any, envelope: Any) -> str:
        self.messages.append(email.message_from_bytes(envelope.original_content))
        return "250 OK"

    def to(self, address: str) -> list[Message]:
        return [m for m in self.messages if address in str(m["To"])]


def _auth(server: Any, session: Any, envelope: Any, mechanism: str, data: Any) -> AuthResult:
    ok = isinstance(data, LoginPassword) and (data.login, data.password) == (
        SMTP_USER.encode(),
        SMTP_PASSWORD.encode(),
    )
    return AuthResult(success=ok, handled=False)


@pytest.fixture
def smtp() -> Iterator[tuple[int, Inbox]]:
    inbox = Inbox()
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    ctl = Controller(
        inbox, hostname="127.0.0.1", port=port, authenticator=_auth, auth_require_tls=False
    )
    ctl.start()
    try:
        yield port, inbox
    finally:
        ctl.stop()


def server_form(port: int, **extra: Any) -> dict[str, Any]:
    return {
        "provider": "smtp",
        "host": "127.0.0.1",
        "port": port,
        "security": "none",
        "username": SMTP_USER,
        "password": SMTP_PASSWORD,
        "from_email": "noreply@kkbss.example.com",
        "from_name": "KK BSS",
        **extra,
    }


def setup_platform_mail(admin: Session, port: int) -> None:
    r = admin.put(f"{API}/mail/settings", json=server_form(port))
    assert r.status_code == 200, r.text


def html_part(msg: Message) -> str:
    for part in msg.walk():
        if part.get_content_type() == "text/html":
            payload = part.get_payload(decode=True)
            assert isinstance(payload, bytes)
            return payload.decode()
    raise AssertionError("no html part")


def text_part(msg: Message) -> str:
    for part in msg.walk():
        if part.get_content_type() == "text/plain":
            payload = part.get_payload(decode=True)
            assert isinstance(payload, bytes)
            return payload.decode()
    raise AssertionError("no text part")


def test_smtp_settings_test_and_send(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, inbox = smtp
    r = admin.post(f"{API}/mail/settings/test", json=server_form(port, password="wrong"))
    assert r.json() == {
        "ok": False,
        "error": "The server refused the user name or password.",
    }
    assert admin.post(f"{API}/mail/settings/test", json=server_form(port)).json()["ok"] is True

    setup_platform_mail(admin, port)
    saved = admin.get(f"{API}/mail/settings").json()
    assert saved["own"] and saved["password_set"] and saved["host"] == "127.0.0.1"
    assert "password" not in saved

    # The password is encrypted at rest.
    engine = create_engine(db_config().url())
    with engine.connect() as conn:
        stored = conn.execute(text("SELECT password_enc FROM mail_settings")).scalar_one()
    engine.dispose()
    assert SMTP_PASSWORD not in stored

    # Testing again without re-entering the password uses the saved one.
    r = admin.post(f"{API}/mail/settings/test", json=server_form(port, password=None))
    assert r.json()["ok"] is True
    assert admin.get(f"{API}/mail/settings").json()["last_test_ok"] is True

    r = admin.post(f"{API}/mail/test-send", json={"to": "someone@example.com"})
    assert r.json() == {"ok": True, "error": None}
    [msg] = inbox.to("someone@example.com")
    assert msg["Subject"].startswith("Test email from")
    assert "KK BSS" in msg["From"] and "noreply@kkbss.example.com" in msg["From"]
    assert "this is a test email" in html_part(msg)
    assert "this is a test email" in text_part(msg)

    log = admin.get(f"{API}/mail/log").json()
    assert log[0]["template_key"] == "test" and log[0]["status"] == "sent"


def test_gmail_preset_and_private_hosts(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, _ = smtp
    r = admin.put(
        f"{API}/mail/settings",
        json={
            "provider": "gmail",
            "password": "abcd efgh ijkl mnop",
            "from_email": "ops@workspace.example.com",
        },
    )
    assert r.status_code == 200, r.text
    s = r.json()
    assert (s["host"], s["port"], s["security"]) == ("smtp.gmail.com", 587, "starttls")
    assert s["username"] == "ops@workspace.example.com"

    # Partners can't point their mail at private or local addresses.
    _, acme = partner_with_admin(admin)
    r = acme.put(f"{API}/mail/settings", json=server_form(port))
    assert r.status_code == 422
    assert "private or local" in r.text


def test_new_users_get_branded_welcome_email(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)

    # Acme has no server of its own, so the platform's is used, with Acme's design.
    acme_id, acme = partner_with_admin(admin)
    [welcome] = inbox.to("boss@acme.example.com")
    assert "account is ready" in welcome["Subject"]

    layout = acme.get(f"{API}/mail/layout").json()
    assert layout["own"] is False and layout["fonts"]
    new = {
        **layout["layout"],
        "button_color": "#ff5500",
        "footer_text": "Acme Mobile, 1 High St",
        "below_footer_text": "You get this because you have an account with {{account_name}}.",
    }
    r = acme.put(f"{API}/mail/layout", json=new)
    assert r.status_code == 200, r.text
    assert r.json()["own"] is True

    r = acme.put(f"{API}/mail/layout", json={**new, "footer_text": "Hi {{nope}}"})
    assert r.status_code == 422

    r = acme.post(
        f"{API}/users", json={"email": "agent@acme.example.com", "full_name": "Agent Smith"}
    )
    assert r.status_code == 201, r.text
    assert r.json()["emailed"] is True
    password = r.json()["temporary_password"]
    [msg] = inbox.to("agent@acme.example.com")
    body = html_part(msg)
    assert password in body and "Agent Smith" in body
    assert "#ff5500" in body and "Acme Mobile, 1 High St" in body
    assert "account with Acme" in body
    assert password in text_part(msg)
    # The log keeps who and what, never the body (it holds the password).
    log = acme.get(f"{API}/mail/log").json()
    assert log[0]["to_email"] == "agent@acme.example.com" and log[0]["status"] == "sent"
    assert password not in str(log)

    # The welcome email sign-in works.
    sign_in_new_user(admin.client, "agent@acme.example.com", password)
    assert acme_id


def test_custom_wording_and_switching_messages_off(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    _, acme = partner_with_admin(admin)

    templates = {t["key"]: t for t in acme.get(f"{API}/mail/templates").json()}
    assert {"welcome_user", "password_reset", "account_suspended", "test"} <= set(templates)

    r = acme.put(
        f"{API}/mail/templates/welcome_user",
        json={"subject": "Hi {{name}}", "body": "Use {{bogus}}", "enabled": True},
    )
    assert r.status_code == 422 and "bogus" in r.text

    r = acme.put(
        f"{API}/mail/templates/welcome_user",
        json={
            "subject": "Welcome aboard, {{name}}",
            "body": "Password: {{temporary_password}} <script>alert(1)</script>\n\n{{button}}",
            "button_label": "Let's go",
            "enabled": True,
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["customized"] is True

    acme.post(f"{API}/users", json={"email": "a1@acme.example.com", "full_name": "Ann"})
    [msg] = inbox.to("a1@acme.example.com")
    assert msg["Subject"] == "Welcome aboard, Ann"
    body = html_part(msg)
    assert "Let&#x27;s go" in body or "Let's go" in body
    assert "<script>" not in body and "&lt;script&gt;" in body

    # "Send me this message" uses sample values.
    r = acme.post(
        f"{API}/mail/test-send", json={"to": "me@acme.example.com", "key": "welcome_user"}
    )
    assert r.json()["ok"] is True
    [sample] = inbox.to("me@acme.example.com")
    assert "Xk7pQ2m" in html_part(sample)

    # Switched off: nothing is sent, and the log says why.
    r = acme.put(
        f"{API}/mail/templates/welcome_user",
        json={**{k: templates["welcome_user"][k] for k in ("subject", "body")}, "enabled": False},
    )
    assert r.status_code == 200
    r = acme.post(f"{API}/users", json={"email": "a2@acme.example.com", "full_name": "Bob"})
    assert r.json()["emailed"] is False
    assert inbox.to("a2@acme.example.com") == []
    assert acme.get(f"{API}/mail/log").json()[0]["status"] == "skipped"

    # Reset to the default wording.
    r = acme.delete(f"{API}/mail/templates/welcome_user")
    assert r.json()["customized"] is False and r.json()["enabled"] is True


def test_preview_uses_unsaved_design_and_wording(admin: Session) -> None:
    r = admin.post(
        f"{API}/mail/preview",
        json={
            "key": "password_reset",
            "layout": {"header_background": "#123456", "font_family": "georgia"},
            "subject": "Reset for {{name}}",
            "body": "# Hello\n\n**Bold** and {{temporary_password}}",
        },
    )
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["subject"].startswith("Reset for ")
    assert "#123456" in p["html"] and "Georgia" in p["html"]
    assert "<strong>Bold</strong>" in p["html"]
    assert "Xk7pQ2m" in p["html"]  # sample temporary password
    assert "Hello" in p["text"]


def test_account_and_api_notices(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    acme_id, acme = partner_with_admin(admin)

    admin.patch(f"{API}/tenants/{acme_id}", json={"status": "suspended"})
    assert any("suspended" in m["Subject"] for m in inbox.to("boss@acme.example.com"))
    admin.patch(f"{API}/tenants/{acme_id}", json={"status": "active"})
    assert any("active again" in m["Subject"] for m in inbox.to("boss@acme.example.com"))

    admin.put(f"{API}/tenants/{acme_id}/modules/partner_api", json={"enabled": True})
    r = admin.put(f"{API}/tenants/{acme_id}/live-api", json={"approved": True})
    assert r.status_code == 200, r.text
    assert any("Live API access approved" in m["Subject"] for m in inbox.to("boss@acme"))

    r = acme.post(f"{API}/api-credentials", json={
        "name": "Prod backend", "environment": "live",
        "proof": {"password": NEW_PASSWORD, "confirm": True}})  # fmt: skip
    assert r.status_code == 201, r.text
    [notice] = [m for m in inbox.to("boss@acme") if "live API key was created" in m["Subject"]]
    assert "Prod backend" in html_part(notice)
    assert r.json()["api_key"] not in html_part(notice)


def test_password_reset_email(admin: Session, smtp: tuple[int, Inbox]) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    acme_id, _ = partner_with_admin(admin)
    users = admin.get(f"{API}/users", params={"tenant_id": acme_id}).json()
    boss = next(u for u in users if u["email"] == "boss@acme.example.com")
    r = admin.post(f"{API}/users/{boss['id']}/reset-password")
    assert r.json()["emailed"] is True
    reset = [m for m in inbox.to("boss@acme.example.com") if "password was reset" in m["Subject"]]
    assert r.json()["temporary_password"] in html_part(reset[0])

    admin.post(f"{API}/users/{boss['id']}/reset-mfa")
    assert any("Two-factor" in m["Subject"] for m in inbox.to("boss@acme.example.com"))


def test_without_a_server_nothing_breaks(admin: Session) -> None:
    created = make_tenant(admin, "Quiet", admin_email="q@quiet.example.com")
    assert created["admin_emailed"] is False
    r = admin.post(f"{API}/mail/test-send", json={})
    assert r.json()["ok"] is False
    assert admin.get(f"{API}/mail/log").json() == []


def test_logo_is_linked_when_the_site_has_a_public_address() -> None:
    from app.core.config import Settings
    from app.services.mail import hosted_media_url

    def s(url: str | None) -> Settings:
        return Settings.model_construct(public_base_url=url)

    # Linked (shown in the message, never listed as an attachment) from a public site.
    url = hosted_media_url(s("https://admin.example.com/"), "abc.png")
    assert url == "https://admin.example.com/api/v1/media/abc.png"
    url = hosted_media_url(s("http://admin.example.com"), "abc.png")
    assert url == "http://admin.example.com/api/v1/media/abc.png"
    # The account's own https site wins over an http PUBLIC_BASE_URL.
    url = hosted_media_url(s("http://32.236.117.243"), "abc.png", "https://telkolab.orexplay.com")
    assert url == "https://telkolab.orexplay.com/api/v1/media/abc.png"
    # Only the app on a computer (no public address) carries the logo inside the message.
    for base in (None, "https://localhost:8080", "http://127.0.0.1:8000"):
        assert hosted_media_url(s(base), "abc.png") is None
