"""Partner sign-in help on the partner page: what blocks a partner's people from getting in,
the sign-in emails they were sent, and resending the welcome email / license key, or letting a
user sign in with an emailed code."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.services import licensing, mail
from tests.conftest import Session, login, sign_in_new_user
from tests.test_login_options import login_code
from tests.test_mail import Inbox, setup_platform_mail, text_part
from tests.test_mail import smtp as mail_server  # noqa: F401
from tests.test_partners import _onboard, _start

API = "/api/v1"
P = f"{API}/partners"
BOSS = "boss@retaii.example.com"


@pytest.fixture
def enforced(admin: Session) -> Iterator[Session]:
    licensing.CONFIG_ENFORCED = True
    try:
        yield admin
    finally:
        licensing.CONFIG_ENFORCED = False


def _status(s: Session, pid: str) -> dict[str, Any]:
    r = s.get(f"{P}/{pid}/sign-in")
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_partner_with_key_but_not_activated_then_resend_everything(
    enforced: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    admin = enforced
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    pid = _start(admin, "Test Retaii", "TRETAII")["id"]
    _onboard(admin, pid, BOSS)

    # The key goes out (License Management) while the partner is still onboarding.
    body = {"plan": "growth", "email_to": BOSS, "app_url": "https://a.example.com"}
    r = admin.post(f"{API}/licenses/partners/{pid}/issue", json=body)
    assert r.status_code == 200, r.text
    key = r.json()["key"]
    st = _status(admin, pid)
    assert st["problems"][0] == "not_activated" and st["users"] == []
    assert st["license"]["key_open"] and st["license"]["can_resend"]
    assert [(m["template_key"], m["status"]) for m in st["emails"]] == [
        ("partner_license_key", "sent")
    ]

    # No welcome before activation: the admin user doesn't exist yet.
    r = admin.post(f"{P}/{pid}/sign-in/welcome", json={})
    assert r.status_code == 409 and "Activate" in r.text

    # Resend the key: to the address it went to last.
    r = admin.post(f"{P}/{pid}/sign-in/license-key", json={})
    assert r.status_code == 200 and r.json()["to"] == BOSS and r.json()["emailed"], r.text
    assert len([m for m in inbox.to(BOSS) if key in text_part(m)]) == 2

    done = admin.post(f"{P}/{pid}/activate").json()
    assert done["admin_emailed"]
    st = _status(admin, pid)
    assert "not_activated" not in st["problems"] and "license_pending" in st["problems"]
    assert st["users"][0]["email"] == BOSS and st["users"][0]["first_sign_in_pending"]
    assert st["emails"][0]["template_key"] == "welcome_user"

    # The partner lost the welcome: a new temporary password replaces the first one.
    r = admin.post(f"{P}/{pid}/sign-in/welcome", json={})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["to"] == BOSS and out["emailed"]
    assert out["temporary_password"] in text_part(inbox.to(BOSS)[-1])
    assert out["temporary_password"] != done["admin_temporary_password"]
    c = TestClient(admin.client.app)
    assert login(c, BOSS, done["admin_temporary_password"]).status_code == 401

    # Still no license in force: sign-in says so; after redeeming the key it works.
    r = login(TestClient(admin.client.app), BOSS, out["temporary_password"])
    assert r.status_code == 403 and r.json()["detail"] == "license_required"
    assert (
        TestClient(admin.client.app).post(f"{API}/license/redeem", json={"key": key}).status_code
        == 200
    )
    st = _status(admin, pid)
    assert st["problems"] == [] and not st["license"]["key_open"]
    assert admin.post(f"{P}/{pid}/sign-in/license-key", json={}).status_code == 409
    sign_in_new_user(admin.client, BOSS, out["temporary_password"])


def test_code_login_switch_and_failed_mail_shows(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    pid = _start(admin, "Code Co", "CODECO")["id"]
    _onboard(admin, pid, BOSS)
    done = admin.post(f"{P}/{pid}/activate").json()
    st = _status(admin, pid)
    uid, slug = st["users"][0]["id"], st["login_url"].rsplit("/", 1)[-1]
    assert st["login_url"].endswith(f"/p/{slug}")

    # "Email me a code" sends nothing while codes are off for the user (the page can't say why).
    c = TestClient(admin.client.app)
    before = len(inbox.messages)
    send = {"email": BOSS, "portal": slug}
    assert c.post(f"{API}/auth/login/code/send", json=send).status_code == 200
    assert len(inbox.messages) == before

    st = admin.post(f"{P}/{pid}/sign-in/code-login", json={"user_id": uid, "on": True}).json()
    assert st["users"][0]["email_login"]
    assert c.post(f"{API}/auth/login/code/send", json=send).status_code == 200
    code = login_code(inbox, BOSS)
    r = c.post(f"{API}/auth/login/code", json={"email": BOSS, "code": code, "portal": slug})
    assert r.status_code == 200, r.text
    assert _status(admin, pid)["emails"][0]["template_key"] == "login_code"
    assert done["admin_temporary_password"]

    # A failing message shows in the list as failed, not as nothing.
    orig = mail.render_for

    def broken(*a: Any, **k: Any) -> Any:
        raise RuntimeError("logo file missing")

    mail.render_for = broken
    try:
        r = admin.post(f"{P}/{pid}/sign-in/welcome", json={"user_id": uid})
        assert r.status_code == 200 and not r.json()["emailed"]
    finally:
        mail.render_for = orig
    st = _status(admin, pid)
    assert st["emails"][0]["status"] == "failed" and "logo file missing" in st["emails"][0]["error"]
    assert "welcome_failed" in st["problems"]

    # Only the Super Admin resends license keys; the API refuses a partner's own account.
    own = admin.get(f"{API}/auth/me").json()["tenant_id"]
    assert admin.get(f"{P}/{own}/sign-in").status_code == 403
