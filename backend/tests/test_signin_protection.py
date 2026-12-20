"""Settings > Security > Sign-in protection: each protection switched on and doing its job."""

from __future__ import annotations

import json
import re
from datetime import timedelta
from typing import Any

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.crypto import Encryptor
from app.services import email_code, signin_policy
from tests.conftest import NEW_PASSWORD, Session, db_config, login, sign_in_new_user
from tests.test_db_switch import let_time_pass
from tests.test_mail import Inbox, setup_platform_mail, text_part
from tests.test_mail import smtp as mail_server  # noqa: F401  (fixture)
from tests.test_network import partner_with_admin

API = "/api/v1"
POLICY = f"{API}/system/security/policy"
PW = "Kim-Passw0rd-2026!"


@pytest.fixture(autouse=True)
def no_resend_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_code, "RESEND_SECONDS", 0)


def _confirm(admin: Session) -> dict[str, Any]:
    let_time_pass(db_config())
    assert admin.totp_secret
    return {"password": NEW_PASSWORD, "code": pyotp.TOTP(admin.totp_secret).now(), "confirm": True}


def set_policy(admin: Session, **changes: Any) -> dict[str, Any]:
    current = admin.get(POLICY).json()
    current.pop("your_ip")
    r = admin.put(POLICY, json={"policy": {**current, **changes}, **_confirm(admin)})
    assert r.status_code == 200, r.text
    return r.json()


def user_with_password(admin: Session, email: str) -> Session:
    r = admin.post(f"{API}/users", json={"email": email, "full_name": "Kim", "role_ids": []})
    assert r.status_code == 201, r.text
    s = sign_in_new_user(admin.client, email, r.json()["temporary_password"])
    return s


def _sql(sql: str, **params: Any) -> None:
    engine = create_engine(db_config().url())
    with engine.begin() as conn:
        conn.execute(text(sql), params)
    engine.dispose()


def test_defaults_and_saving_needs_the_password(admin: Session) -> None:
    p = admin.get(POLICY).json()
    assert p["limits"] is True and p["devices_page"] is True
    assert not any(p[k] for k in ("app_for_admins", "captcha", "new_device", "alerts",
                                  "ip_allowlist", "admin_timeouts", "hide_accounts"))  # fmt: skip
    p.pop("your_ip")
    body = {"policy": {**p, "alerts": True}, "password": "wrong", "confirm": True}
    assert admin.put(POLICY, json=body).status_code == 403
    assert set_policy(admin, alerts=True)["alerts"] is True
    logs = admin.get(f"{API}/audit-logs", params={"action": "security.policy"}).json()["items"]
    assert logs[0]["after"] == {"alerts": True}

    # The admin address list must hold the address saving it.
    r = admin.put(
        POLICY,
        json={
            "policy": {**p, "ip_allowlist": True, "allowed_ips": ["10.9.9.9"]},
            **_confirm(admin),
        },
    )
    assert r.status_code == 409 and r.json()["detail"] == "own_ip_not_listed"
    r = admin.put(
        POLICY,
        json={"policy": {**p, "allowed_ips": ["not an ip"]}, **_confirm(admin)},
    )
    assert r.status_code == 422

    # Partners can't see or change it.
    _, acme = partner_with_admin(admin)
    assert acme.get(POLICY).status_code == 403


def test_ip_list_matching() -> None:
    p = signin_policy.SignInPolicy(
        ip_allowlist=True, allowed_ips=["203.0.113.0/24", "198.51.100.7"]
    )
    assert p.allowed_ips == ["203.0.113.0/24", "198.51.100.7/32"]
    assert signin_policy.ip_allowed(p, "203.0.113.200")
    assert signin_policy.ip_allowed(p, "198.51.100.7")
    assert not signin_policy.ip_allowed(p, "198.51.100.8")
    assert not signin_policy.ip_allowed(p, None)
    assert signin_policy.ip_allowed(p.model_copy(update={"ip_allowlist": False}), "1.1.1.1")


def _answer(admin: Session, token: str) -> str:
    secret = admin.client.app.state.settings.app_secret_key.get_secret_value()
    return str(json.loads(Encryptor(secret, "captcha").decrypt(token))["a"])


def test_lockout_and_picture_check(admin: Session) -> None:
    user_with_password(admin, "kim@example.com")
    set_policy(admin, captcha=True, captcha_after=2, max_failures=4)
    c = TestClient(admin.client.app)
    ways = c.post(f"{API}/auth/login/methods", json={"email": "kim@example.com"}).json()
    assert ways["captcha"] is False
    for _ in range(2):
        assert login(c, "kim@example.com", "nope").status_code == 401
    assert c.post(f"{API}/auth/login/methods", json={"email": "kim@example.com"}).json()["captcha"]
    r = login(c, "kim@example.com", NEW_PASSWORD)
    assert r.status_code == 400 and r.json()["detail"] == "captcha_required"

    pic = c.post(f"{API}/auth/captcha").json()
    assert pic["image"].startswith("data:image/png;base64,")
    body = {"email": "kim@example.com", "password": NEW_PASSWORD, "captcha_token": pic["token"]}
    r = c.post(f"{API}/auth/login", json={**body, "captcha_answer": "WRONG"})
    assert r.json()["detail"] == "captcha_wrong"
    # A picture works once, even with the right letters after a wrong try.
    r = c.post(f"{API}/auth/login", json={**body, "captcha_answer": _answer(admin, pic["token"])})
    assert r.json()["detail"] == "captcha_wrong"
    pic = c.post(f"{API}/auth/captcha").json()
    r = c.post(
        f"{API}/auth/login",
        json={
            **body,
            "captcha_token": pic["token"],
            "captcha_answer": _answer(admin, pic["token"]),
        },
    )
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text

    # Wrong passwords lock the account after max_failures (picture solved each time).
    set_policy(admin, captcha=False)
    for _ in range(4):
        assert login(c, "kim@example.com", "nope").status_code == 401
    r = login(c, "kim@example.com", NEW_PASSWORD)
    assert r.status_code == 423 and r.json()["detail"] == "account_locked"

    failed = admin.get(f"{API}/system/security/failed").json()
    assert failed["total"] >= 6
    assert failed["top_emails"][0] == {
        "key": "kim@example.com",
        "count": failed["top_emails"][0]["count"],
    }
    locked = [u for u in failed["locked"] if u["email"] == "kim@example.com"]
    assert locked and not locked[0]["by_owner"]
    assert admin.post(f"{API}/system/security/unlock/{locked[0]['id']}").status_code == 204
    assert login(c, "kim@example.com", NEW_PASSWORD).json()["status"] == "ok"


def _mail(inbox: Inbox, to: str, subject: str) -> str:
    msgs = [m for m in inbox.to(to) if subject in str(m["Subject"])]
    assert msgs, [m["Subject"] for m in inbox.to(to)]
    return text_part(msgs[-1])


def test_new_device_check_and_lock_link(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    user_with_password(admin, "kim@example.com")  # first sign-in: nothing to compare with
    set_policy(admin, new_device=True, code_minutes=5)

    # Same password, new browser: a code by email first, and a "Was this you?" email.
    c = TestClient(admin.client.app)
    r = login(c, "kim@example.com", NEW_PASSWORD)
    assert r.json()["status"] == "device_check_required", r.text
    s = Session(c, r.json()["csrf_token"])
    assert s.get(f"{API}/catalogues").json()["detail"] == "device_check_required"
    sent = s.post(f"{API}/auth/device/send").json()
    assert sent["valid_minutes"] == 5
    code = re.search(r"\b(\d{6})\b", _mail(inbox, "kim@example.com", "new device")).group(1)  # type: ignore[union-attr]
    assert (
        s.post(
            f"{API}/auth/device/verify", json={"code": "000000" if code != "000000" else "1"}
        ).status_code
        == 400
    )
    r = s.post(f"{API}/auth/device/verify", json={"code": code})
    assert r.status_code == 200 and r.json()["status"] == "ok", r.text

    # Known now: no check next time in this browser.
    assert login(c, "kim@example.com", NEW_PASSWORD).json()["status"] == "ok"

    # The lock link in the "Was this you?" email.
    body = _mail(inbox, "kim@example.com", "New sign-in")
    token = re.search(r"lock-account\?t=([A-Za-z0-9_\-=]+)", body).group(1)  # type: ignore[union-attr]
    anon = TestClient(admin.client.app)
    check = anon.post(f"{API}/auth/lock/check", json={"token": token}).json()
    assert check == {"email": "k**@example.com", "locked": False}
    assert anon.post(f"{API}/auth/lock", json={"token": token}).json()["locked"] is True
    assert c.get(f"{API}/auth/me").status_code == 401  # signed out everywhere
    r = login(TestClient(admin.client.app), "kim@example.com", NEW_PASSWORD)
    assert r.status_code == 423 and r.json()["detail"] == "account_locked_by_owner"
    assert anon.post(f"{API}/auth/lock/check", json={"token": "x" * 40}).status_code == 404

    # Only a password reset unlocks it.
    uid = next(u["id"] for u in admin.get(f"{API}/users").json() if u["email"] == "kim@example.com")
    assert admin.post(f"{API}/system/security/unlock/{uid}").status_code == 409
    assert admin.post(f"{API}/users/{uid}/reset-password").status_code == 200


def test_sign_in_alerts(
    admin: Session,
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    user_with_password(admin, "kim@example.com")
    set_policy(admin, alerts=True)
    assert (
        login(TestClient(admin.client.app), "kim@example.com", NEW_PASSWORD).json()["status"]
        == "ok"
    )
    assert "Lock my account" in _mail(inbox, "kim@example.com", "You signed in")


def test_admins_must_use_an_authenticator_app(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    assert acme.get(f"{API}/auth/me").json()["status"] == "ok"
    set_policy(admin, app_for_admins=True)
    me = acme.get(f"{API}/auth/me").json()
    assert me["status"] == "mfa_enrollment_required" and me["app_required"] is True
    assert acme.post(f"{API}/auth/mfa/email/send").json()["detail"] == "app_required"
    secret = acme.post(f"{API}/auth/mfa/enroll").json()["secret"]
    r = acme.post(f"{API}/auth/mfa/enroll/confirm", json={"code": pyotp.TOTP(secret).now()})
    assert r.json()["status"] == "ok"
    # The Super Admin already uses an app: nothing changes for them.
    assert admin.get(f"{API}/auth/me").json()["status"] == "ok"


def test_hide_which_accounts_exist(admin: Session) -> None:
    user_with_password(admin, "kim@example.com")
    c = TestClient(admin.client.app)
    assert (
        c.post(f"{API}/auth/login/methods", json={"email": "kim@example.com"}).json()["code"]
        is False
    )
    set_policy(admin, hide_accounts=True)
    ways = c.post(f"{API}/auth/login/methods", json={"email": "kim@example.com"}).json()
    assert ways == {"password": True, "code": True, "captcha": False}
    _sql("UPDATE users SET locked_until = UTC_TIMESTAMP() + INTERVAL 1 HOUR WHERE email = :e",
         e="kim@example.com")  # fmt: skip
    # A wrong password on a locked account looks like any wrong password...
    r = login(c, "kim@example.com", "nope")
    assert r.status_code == 401 and r.json()["detail"] == "invalid_credentials"
    # ...and only the right one says it's locked.
    assert login(c, "kim@example.com", NEW_PASSWORD).status_code == 423


def test_signed_in_devices(admin: Session) -> None:
    kim = user_with_password(admin, "kim@example.com")
    other = TestClient(admin.client.app)
    assert login(other, "kim@example.com", NEW_PASSWORD).json()["status"] == "ok"
    rows = kim.get(f"{API}/auth/sessions").json()
    assert len(rows) == 2 and sum(r["current"] for r in rows) == 1
    gone = next(r for r in rows if not r["current"])
    assert kim.delete(f"{API}/auth/sessions/{gone['id']}").status_code == 204
    assert other.get(f"{API}/auth/me").status_code == 401
    assert len(kim.get(f"{API}/auth/sessions").json()) == 1
    assert kim.post(f"{API}/auth/sessions/sign-out-others").status_code == 204

    set_policy(admin, devices_page=False)
    assert kim.get(f"{API}/auth/me").json()["devices_page_on"] is False
    assert kim.get(f"{API}/auth/sessions").status_code == 403


def test_shorter_admin_sessions(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    kim = user_with_password(admin, "kim@example.com")
    set_policy(admin, admin_timeouts=True, admin_max_hours=2)
    old = (timedelta(hours=3).total_seconds(),)
    _sql(
        "UPDATE auth_sessions SET created_at = UTC_TIMESTAMP() - INTERVAL :s SECOND",
        s=int(old[0]),
    )
    assert acme.get(f"{API}/auth/me").status_code == 401  # admin: signed out
    assert kim.get(f"{API}/auth/me").status_code == 200  # not an admin: unchanged


def test_old_failures_never_lock_and_the_picture_comes_first(admin: Session) -> None:
    user_with_password(admin, "lee@example.com")
    # Mistakes from earlier in the day (counter high, no recent failures) don't lock.
    _sql("UPDATE users SET failed_login_count = 4 WHERE email = 'lee@example.com'")
    c = TestClient(admin.client.app)
    assert login(c, "lee@example.com", "nope").status_code == 401
    assert login(c, "lee@example.com", NEW_PASSWORD).json()["status"] == "ok"

    # The picture must be asked for before the lock can happen.
    current = admin.get(POLICY).json()
    current.pop("your_ip")
    r = admin.put(
        POLICY,
        json={"policy": {**current, "captcha": True, "captcha_after": 5, "max_failures": 5},
              **_confirm(admin)},
    )  # fmt: skip
    assert r.status_code == 422, r.text
