"""Settings > Security: switching two-factor sign-in off (for development) and on again."""

from __future__ import annotations

import pyotp

from tests.conftest import ADMIN_EMAIL, NEW_PASSWORD, Session, db_config, login
from tests.test_db_switch import let_time_pass
from tests.test_network import partner_with_admin

API = "/api/v1"
SEC = f"{API}/system/security"


def _code(s: Session) -> str:
    let_time_pass(db_config())
    return pyotp.TOTP(s.totp_secret).now()


def test_switch_two_factor_off_and_on(admin: Session) -> None:
    assert admin.get(SEC).json() == {"two_factor_on": True}

    # Switching it off needs the password and a code.
    body = {"enabled": False, "password": NEW_PASSWORD, "confirm": True}
    assert admin.put(f"{SEC}/two-factor", json=body).status_code == 403
    r = admin.put(f"{SEC}/two-factor", json={**body, "code": _code(admin)})
    assert r.status_code == 200, r.text
    assert r.json() == {"two_factor_on": False}
    assert admin.get(f"{API}/auth/me").json()["two_factor_on"] is False

    # Signing in now skips the code, even for a user who has 2FA set up.
    r = login(admin.client, ADMIN_EMAIL, NEW_PASSWORD)
    assert r.json()["status"] == "ok"
    s = Session(admin.client, r.json()["csrf_token"])
    assert s.get(f"{API}/system/status").status_code == 200
    logs = s.get(f"{API}/audit-logs", params={"action": "security."}).json()["items"]
    assert [e["action"] for e in logs] == ["security.two_factor_disabled"]

    # Switching it back on needs only the password, and the code is asked again at sign-in.
    r = s.put(
        f"{SEC}/two-factor", json={"enabled": True, "password": NEW_PASSWORD, "confirm": True}
    )
    assert r.json() == {"two_factor_on": True}
    # Sessions that skipped the code must now pass it before doing anything else.
    assert s.get(f"{API}/system/status").json()["detail"] == "mfa_required"
    r = login(admin.client, ADMIN_EMAIL, NEW_PASSWORD)
    assert r.json()["status"] == "mfa_required"


def test_only_super_admin_can_switch(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    assert acme.get(SEC).status_code == 403
    body = {"enabled": False, "password": NEW_PASSWORD, "confirm": True}
    assert acme.put(f"{SEC}/two-factor", json=body).status_code == 403
