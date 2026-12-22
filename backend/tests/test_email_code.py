"""Sign-in codes by email: a 6-digit code as the second step instead of an authenticator app."""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from app.services import email_code
from tests.conftest import NEW_PASSWORD, Session, login
from tests.test_mail import Inbox, setup_platform_mail, text_part
from tests.test_mail import smtp as mail_server  # noqa: F401  (fixture)
from tests.test_network import partner_with_admin

API = "/api/v1"
BOSS = "boss@acme.example.com"


def last_code(inbox: Inbox, address: str = BOSS) -> str:
    msg = [m for m in inbox.to(address) if "sign-in code" in m["Subject"]][-1]
    match = re.search(r"\b(\d{6})\b", text_part(msg))
    assert match, text_part(msg)
    assert msg["Subject"].startswith(match.group(1))
    return match.group(1)


def sign_in(app_client: TestClient) -> Session:
    c = TestClient(app_client.app)
    r = login(c, BOSS, NEW_PASSWORD)
    assert r.status_code == 200, r.text
    return Session(c, r.json()["csrf_token"])


@pytest.fixture(autouse=True)
def no_resend_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_code, "RESEND_SECONDS", 0)


def test_turn_on_and_sign_in_with_an_email_code(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    acme_id, boss = partner_with_admin(admin)
    me = boss.get(f"{API}/auth/me").json()
    assert me["email_code_available"] is True and me["mfa_method"] is None

    # Turn it on: we send a code, the user types it back.
    r = boss.post(f"{API}/auth/mfa/email/send")
    assert r.status_code == 200, r.text
    assert r.json()["sent_to"] == "b***@acme.example.com"
    assert boss.post(f"{API}/auth/mfa/email/enroll/confirm", json={"code": "12"}).status_code == 422
    wrong = "000000" if last_code(inbox) != "000000" else "111111"
    r = boss.post(f"{API}/auth/mfa/email/enroll/confirm", json={"code": wrong})
    assert r.status_code == 400 and r.json()["detail"] == "invalid_code"
    r = boss.post(f"{API}/auth/mfa/email/enroll/confirm", json={"code": last_code(inbox)})
    assert r.status_code == 200, r.text
    boss.csrf = r.json()["csrf_token"]
    me = boss.get(f"{API}/auth/me").json()
    assert me["mfa_method"] == "email" and me["mfa_enabled"] is True
    # An authenticator app can't be added on top.
    assert boss.post(f"{API}/auth/mfa/enroll").status_code == 409

    # Next sign-in asks for a code by email.
    s = sign_in(admin.client)
    assert s.get(f"{API}/auth/me").json()["status"] == "mfa_required"
    assert s.get(f"{API}/tenants").status_code == 403
    assert s.post(f"{API}/auth/mfa/email/send").status_code == 200
    code = last_code(inbox)
    r = s.post(f"{API}/auth/mfa/verify", json={"code": code})
    assert r.status_code == 200 and r.json()["status"] == "ok"
    s.csrf = r.json()["csrf_token"]
    assert s.get(f"{API}/tenants").status_code == 200

    # A code works once.
    again = sign_in(admin.client)
    r = again.post(f"{API}/auth/mfa/verify", json={"code": code})
    assert r.status_code == 400

    # Right after a code was used, a new one can be sent; but not twice in a row.
    monkeypatch.setattr(email_code, "RESEND_SECONDS", 30)
    assert again.post(f"{API}/auth/mfa/email/send").status_code == 200
    r = again.post(f"{API}/auth/mfa/email/send")
    assert r.status_code == 429 and int(r.headers["Retry-After"]) > 0

    # The send is logged; the code itself is not stored in plain text.
    log = admin.get(f"{API}/mail/log", params={"tenant_id": acme_id}).json()
    mails = [e for e in log if e["template_key"] == "sign_in_code"]
    assert mails and mails[0]["status"] == "sent"
    # The subject has the code in the email itself, never in the log that staff can open.
    assert all(e["subject"].startswith("•••••• is your") for e in mails), mails


def test_too_many_wrong_codes_and_admin_reset(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    acme_id, boss = partner_with_admin(admin)
    boss.post(f"{API}/auth/mfa/email/send")
    r = boss.post(f"{API}/auth/mfa/email/enroll/confirm", json={"code": last_code(inbox)})
    assert r.status_code == 200

    s = sign_in(admin.client)
    s.post(f"{API}/auth/mfa/email/send")
    code = last_code(inbox)
    wrong = "000000" if code != "000000" else "111111"
    for _ in range(email_code.MAX_ATTEMPTS):
        assert s.post(f"{API}/auth/mfa/verify", json={"code": wrong}).status_code == 400
    # The right code no longer works; a new one does.
    assert s.post(f"{API}/auth/mfa/verify", json={"code": code}).status_code == 400
    s.post(f"{API}/auth/mfa/email/send")
    assert s.post(f"{API}/auth/mfa/verify", json={"code": last_code(inbox)}).status_code == 200

    # An admin removes it (e.g. no access to the mailbox): the user chooses again.
    users = admin.get(f"{API}/users", params={"tenant_id": acme_id}).json()
    user = next(u for u in users if u["email"] == BOSS)
    assert user["mfa_enabled"] is True
    admin.post(f"{API}/users/{user['id']}/reset-mfa")
    fresh = sign_in(admin.client)
    me = fresh.get(f"{API}/auth/me").json()
    assert me["mfa_method"] is None and me["status"] == "ok"


def test_not_offered_without_a_mail_server(admin: Session) -> None:
    me = admin.get(f"{API}/auth/me").json()
    assert me["email_code_available"] is False and me["mfa_method"] == "app"
    _, boss = partner_with_admin(admin)
    assert boss.get(f"{API}/auth/me").json()["email_code_available"] is False
    r = boss.post(f"{API}/auth/mfa/email/send")
    assert r.status_code == 409 and r.json()["detail"] == "email_unavailable"
    # Someone using an authenticator app doesn't get email codes.
    assert admin.post(f"{API}/auth/mfa/email/send").status_code == 409
