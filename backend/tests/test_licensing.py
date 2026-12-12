"""Partner licensing: Super Admin keys, one-time redemption, sub-partner cover, enforcement."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select

from app.models import MailLog
from app.services import licensing
from tests.conftest import NEW_PASSWORD, Session, login, sign_in_new_user
from tests.test_network import make_tenant

API = "/api/v1"
LIC = f"{API}/licenses"


@pytest.fixture
def enforced(admin: Session) -> Iterator[Session]:
    licensing.CONFIG_ENFORCED = True
    try:
        yield admin
    finally:
        licensing.CONFIG_ENFORCED = False


def _partner(s: Session, name: str, **extra: Any) -> tuple[str, str, str]:
    email = f"boss@{name.lower().replace(' ', '')}.example.com"
    created = make_tenant(s, name, admin_email=email, admin_name=f"{name} Boss", **extra)
    return created["tenant"]["id"], email, created["admin_temporary_password"]


def _issue(admin: Session, tid: str, **body: Any) -> dict[str, Any]:
    r = admin.post(f"{LIC}/partners/{tid}/issue", json={"plan": "growth", **body})
    assert r.status_code == 200, r.text
    return dict(r.json())


def _row(admin: Session, tid: str) -> dict[str, Any]:
    r = admin.get(f"{LIC}/partners/{tid}")
    assert r.status_code == 200, r.text
    return dict(r.json()["row"])


def test_new_partner_waits_for_its_key_which_works_once(enforced: Session) -> None:
    admin = enforced
    tid, email, password = _partner(admin, "Acme")
    assert _row(admin, tid)["state"] == "pending"
    r = login(admin.client.__class__(admin.client.app), email, password)
    assert r.status_code == 403 and r.json()["detail"] == "license_required"

    out = _issue(admin, tid, email_to=email, app_url="https://admin.example.com",
                 max_sub_partners=1, covers_sub_partners=True)  # fmt: skip
    key = out["key"]
    assert key.startswith("KKL1-") and out["detail"]["row"]["license"]["key_open"]
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        sent = db.scalars(select(MailLog).where(MailLog.template_key == "partner_license_key"))
        assert [m.to_email for m in sent] == [email]

    # Anyone can check and redeem it, without signing in; a tampered key is refused.
    pub = admin.client.__class__(admin.client.app)
    bad = key[:-4] + ("AAAA" if not key.endswith("AAAA") else "BBBB")
    assert pub.post(f"{API}/license/check", json={"key": bad}).json()["code"] == "key_invalid"
    chk = pub.post(f"{API}/license/check", json={"key": key}).json()
    assert chk["ok"] and chk["partner_name"] == "Acme"
    r = pub.post(f"{API}/license/redeem", json={"key": key})
    assert r.status_code == 200 and r.json()["works"], r.text
    r = pub.post(f"{API}/license/redeem", json={"key": key})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "key_used"
    assert _row(admin, tid)["state"] == "active"

    acme = sign_in_new_user(admin.client, email, password)
    assert acme.get(f"{API}/auth/me").status_code == 200
    # License Management is the Super Admin's only.
    assert acme.get(LIC).status_code == 403

    # The license covers one sub-partner: the first works at once, a second is refused.
    sub = make_tenant(acme, "Acme North", admin_email="n@acme.example.com", admin_name="N")
    sub_id = sub["tenant"]["id"]
    assert _row(admin, sub_id)["state"] == "covered"
    north = sign_in_new_user(admin.client, "n@acme.example.com", sub["admin_temporary_password"])
    r = acme.post(f"{API}/tenants", json={"type": "partner", "name": "Acme South",
                                         "slug": "acme-south"})  # fmt: skip
    assert r.status_code == 422 and "sub-partner" in r.text

    # Suspending the parent stops the parent and the sub-partner below it; resuming restarts.
    lid = _row(admin, tid)["license"]["id"]
    assert admin.post(f"{LIC}/{lid}/suspend", json={"reason": "Unpaid invoice"}).status_code == 200
    assert acme.get(f"{API}/tenants").status_code == 401
    assert north.get(f"{API}/tenants").status_code == 401
    assert admin.post(f"{LIC}/{lid}/resume").status_code == 200
    acme2 = admin.client.__class__(admin.client.app)
    assert login(acme2, email, NEW_PASSWORD).status_code == 200

    # Ended licenses stop working until extended.
    now = datetime.now(UTC)
    r = admin.patch(f"{LIC}/{lid}", json={
        "plan": "growth", "starts_at": (now - timedelta(days=30)).isoformat(),
        "expires_at": (now - timedelta(days=1)).isoformat(), "max_sub_partners": 1,
        "covers_sub_partners": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["row"]["state"] == "expired", r.text
    r = login(admin.client.__class__(admin.client.app), email, NEW_PASSWORD)
    assert r.status_code == 403 and r.json()["detail"] == "license_required"
    r = admin.post(f"{LIC}/{lid}/extend", json={"days": 90})
    assert r.status_code == 200 and r.json()["row"]["state"] in ("active", "expiring")

    # Revoking needs the partner's code typed; the history keeps every step.
    code = _row(admin, tid)["code"] or tid
    assert admin.post(f"{LIC}/{lid}/revoke", json={"reason": "Contract ended",
                                                   "code": "WRONG"}).status_code == 422  # fmt: skip
    r = admin.post(f"{LIC}/{lid}/revoke", json={"reason": "Contract ended", "code": code})
    assert r.status_code == 200 and r.json()["row"]["state"] == "revoked"
    actions = [e["action"] for e in r.json()["events"]]
    assert {"key_emailed", "email_failed"} & set(actions)  # no mail server in tests: logged
    for a in ("issued", "redeemed", "suspended", "resumed", "extended",
              "revoked"):  # fmt: skip
        assert a in actions, actions
    # Its sub-partner, covered by that license, needs its own now.
    assert _row(admin, sub_id)["state"] == "pending"


def test_admin_activates_new_key_replaces_old_and_switch(enforced: Session) -> None:
    admin = enforced
    tid, email, password = _partner(admin, "Bolt")
    first = _issue(admin, tid)["key"]
    second = _issue(admin, tid, plan="enterprise")
    lic = second["detail"]["row"]["license"]
    assert lic["plan"] == "enterprise"
    # Issuing again withdraws the unused older key.
    pub = admin.client.__class__(admin.client.app)
    r = pub.post(f"{API}/license/redeem", json={"key": first})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "key_withdrawn"
    # The Super Admin can copy the open key, or activate without it.
    assert admin.get(f"{LIC}/{lic['id']}/key").json()["key"] == second["key"]
    r = admin.post(f"{LIC}/{lic['id']}/activate")
    assert r.status_code == 200 and r.json()["row"]["state"] == "active"
    assert admin.get(f"{LIC}/{lic['id']}/key").status_code == 409
    assert login(pub, email, password).status_code == 200

    # A renewal key replaces the active license once used.
    renewal = _issue(admin, tid, plan="starter", activate_now=True)
    states = {x["number"]: x["status"] for x in renewal["detail"]["licenses"]}
    assert sorted(states.values()) == ["active", "replaced", "replaced"]

    # With the Super Admin's switch off, a partner without a license works again.
    _cid, cemail, cpw = _partner(admin, "Coast")
    pub2 = admin.client.__class__(admin.client.app)
    assert login(pub2, cemail, cpw).status_code == 403
    r = admin.put(f"{LIC}/settings", json={"enforced": False, "confirm": True})
    assert r.status_code == 200 and not r.json()["enforced"]
    assert login(pub2, cemail, cpw).status_code == 200
    overview = admin.get(LIC).json()
    assert overview["kpis"]["pending"] == 1 and overview["kpis"]["total"] == 2


def test_view_as_shows_why_an_account_cannot_work(enforced: Session) -> None:
    admin = enforced
    tid, _email, _pw = _partner(admin, "Delta")
    lid = _issue(admin, tid, activate_now=True, covers_sub_partners=True)["detail"]["row"][
        "license"
    ]["id"]
    sub = make_tenant(admin, "Delta Kid", parent_id=tid)["tenant"]["id"]

    def view(target: str) -> dict[str, Any]:
        r = admin.post(f"{API}/view-as/start", json={"tenant_id": target})
        assert r.status_code == 200, r.text
        state = admin.get(f"{API}/auth/me").json()["view_as"]
        assert admin.post(f"{API}/view-as/stop").status_code == 204
        return dict(state)

    assert view(tid)["blocked"] is None
    admin.post(f"{LIC}/{lid}/suspend", json={"reason": "Unpaid"})
    assert view(tid)["blocked"] == "license_suspended"
    kid = view(sub)
    assert kid["blocked"] == "license_suspended" and kid["blocked_by"] == "Delta"
    admin.post(f"{LIC}/{lid}/resume")
    # The account itself suspended (Partners > Suspend) shows too.
    r = admin.patch(f"{API}/tenants/{tid}", json={"status": "suspended"})
    assert r.status_code == 200, r.text
    assert view(tid)["blocked"] == "suspended"
