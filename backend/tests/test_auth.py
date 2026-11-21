"""Sign-in, forced password change, 2FA, sessions, CSRF and lockout."""

from __future__ import annotations

import time
from pathlib import Path

import pyotp
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from tests.conftest import (
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    NEW_PASSWORD,
    Session,
    complete_first_login,
    login,
    make_settings,
)


def test_bootstrap_admin_must_change_password_and_enrol_mfa(client: TestClient) -> None:
    r = login(client)
    assert r.json()["status"] == "password_change_required"
    csrf = r.json()["csrf_token"]
    # Not fully signed in yet: protected endpoints refuse.
    r = client.get("/api/v1/audit-logs")
    assert r.status_code == 403
    assert r.json()["detail"] == "password_change_required"
    # /me still answers so the UI knows which step to show.
    me = client.get("/api/v1/auth/me").json()
    assert me["status"] == "password_change_required"
    assert "super_admin" in me["roles"]
    # Weak password is refused with reasons.
    r = client.post(
        "/api/v1/auth/password",
        json={"current_password": ADMIN_PASSWORD, "new_password": "short"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 422


def test_full_first_login(admin: Session) -> None:
    me = admin.client.get("/api/v1/auth/me").json()
    assert me["status"] == "ok"
    assert me["mfa_enabled"] is True
    assert "branding.manage" in me["permissions"]
    assert admin.client.get("/api/v1/audit-logs").status_code == 200


def test_second_login_needs_totp_and_rejects_replay(admin: Session, client: TestClient) -> None:
    assert admin.totp_secret
    admin.post("/api/v1/auth/logout")
    assert client.get("/api/v1/auth/me").status_code == 401

    r = login(client, password=NEW_PASSWORD)
    assert r.json()["status"] == "mfa_required"
    s = Session(client, r.json()["csrf_token"])
    assert client.get("/api/v1/branding").status_code == 403

    r = s.post("/api/v1/auth/mfa/verify", json={"code": "000000"})
    assert r.status_code == 400
    # The code used during enrollment cannot be replayed.
    totp = pyotp.TOTP(admin.totp_secret)
    r = s.post("/api/v1/auth/mfa/verify", json={"code": totp.now()})
    assert r.status_code == 400
    r = s.post("/api/v1/auth/mfa/verify", json={"code": totp.at(time.time() + 30)})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ok"


def test_csrf_header_required_for_writes(admin: Session) -> None:
    r = admin.client.post("/api/v1/auth/logout")
    assert r.status_code == 403
    assert r.json()["detail"] == "csrf_failed"
    r = admin.client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": "nope"})
    assert r.status_code == 403
    assert admin.post("/api/v1/auth/logout").status_code == 204


def test_session_cookie_is_http_only(client: TestClient) -> None:
    r = login(client)
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie


def test_lockout_after_repeated_failures(client: TestClient, settings: Settings) -> None:
    for _ in range(settings.login_max_failures):
        assert login(client, password="Wrong-Passw0rd!").status_code == 401
    r = login(client)  # correct password, but locked
    assert r.status_code == 423


def test_unknown_email_gives_same_error(client: TestClient) -> None:
    r = login(client, email="nobody@example.com")
    assert r.status_code == 401
    assert r.json()["detail"] == "invalid_credentials"


def test_login_rate_limit(tmp_path: Path, settings: Settings) -> None:
    s = make_settings(tmp_path, login_rate_limit_per_minute=3)
    with TestClient(create_app(s)) as c:
        codes = [login(c, email=f"x{i}@example.com").status_code for i in range(4)]
        assert codes == [401, 401, 401, 429]


def test_bootstrap_runs_only_once(tmp_path: Path, settings: Settings) -> None:
    with TestClient(create_app(settings)) as c:
        complete_first_login(c)
    # Restart with a different bootstrap password: it must not create or reset anything.
    s2 = make_settings(tmp_path, bootstrap_admin_password="Another-Passw0rd!")
    with TestClient(create_app(s2)) as c:
        assert login(c, password="Another-Passw0rd!").status_code == 401
        assert login(c, email=ADMIN_EMAIL, password=NEW_PASSWORD).json()["status"] == "mfa_required"


def test_mfa_enroll_is_stable_until_confirmed(client: TestClient) -> None:
    r = login(client)
    s = Session(client, r.json()["csrf_token"])
    r = s.post(
        "/api/v1/auth/password",
        json={"current_password": ADMIN_PASSWORD, "new_password": NEW_PASSWORD},
    )
    s.csrf = r.json()["csrf_token"]
    first = s.post("/api/v1/auth/mfa/enroll").json()["secret"]
    second = s.post("/api/v1/auth/mfa/enroll").json()["secret"]
    assert first == second
