"""Partner API keys: sandbox and live, approval, scopes, rotation, revocation, IP allowlist."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient

from tests.conftest import NEW_PASSWORD, Session
from tests.test_network import partner_with_admin

API = "/api/v1"
PAPI = "/partner-api/v1"
# Whatever touches a Production key asks for the password again.
PROOF = {"password": NEW_PASSWORD, "confirm": True}


def call(client: TestClient, key: str, path: str = "/ping") -> Any:
    return client.get(f"{PAPI}{path}", headers={"Authorization": f"Bearer {key}"})


def setup_partner(admin: Session) -> tuple[str, Session]:
    acme_id, acme = partner_with_admin(admin)
    r = admin.put(f"{API}/tenants/{acme_id}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 200
    return acme_id, acme


def new_key(s: Session, **body: Any) -> dict[str, Any]:
    r = s.post(f"{API}/api-credentials", json={"name": "Backend", "proof": PROOF, **body})
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_keys_need_the_module(admin: Session) -> None:
    _, acme = partner_with_admin(admin)
    # Without the Partner API module the account's API-key permissions don't apply at all.
    r = acme.post(f"{API}/api-credentials", json={"name": "Backend"})
    assert r.status_code == 403


def test_sandbox_key_works_and_live_needs_approval(admin: Session) -> None:
    acme_id, acme = setup_partner(admin)
    options = acme.get(f"{API}/api-credentials/options").json()
    assert options["sandbox_available"] is True and options["live_approved"] is False

    issued = new_key(acme)
    key = issued["api_key"]
    assert key.startswith("kk_test_")
    assert issued["credential"]["key_hint"].endswith("_…")
    assert key not in str(acme.get(f"{API}/api-credentials").json())  # never shown again

    r = call(acme.client, key)
    assert r.status_code == 200, r.text
    assert r.json()["environment"] == "sandbox"
    assert r.headers["x-request-id"]

    # Live keys are refused until the parent approves live access.
    r = acme.post(f"{API}/api-credentials", json={"name": "Prod", "environment": "live",
                                                     "proof": PROOF})  # fmt: skip
    assert r.status_code == 422
    r = admin.put(f"{API}/tenants/{acme_id}/live-api", json={"approved": True})
    assert r.status_code == 200 and r.json()["live_api_approved"] is True
    live = new_key(acme, environment="live")["api_key"]
    assert live.startswith("kk_live_")
    assert call(acme.client, live).json()["environment"] == "live"

    # Withdrawing approval stops live keys at once; sandbox keys keep working.
    admin.put(f"{API}/tenants/{acme_id}/live-api", json={"approved": False})
    r = call(acme.client, live)
    assert r.status_code == 403 and r.json()["error"]["code"] == "live_not_approved"
    assert call(acme.client, key).status_code == 200


def test_bad_keys_and_scopes(admin: Session) -> None:
    _, acme = setup_partner(admin)
    c = acme.client
    assert c.get(f"{PAPI}/ping").json()["error"]["code"] == "missing_key"
    assert call(c, "kk_test_nope").status_code == 401
    key = new_key(acme, scopes=["account.read"])["api_key"]
    assert call(c, key[:-2] + "xx").status_code == 401  # right id, wrong secret

    r = call(c, key, "/account")
    assert r.status_code == 200 and r.json()["name"] == "Acme"
    no_scope = new_key(acme, name="Ping only", scopes=["account.read"])
    # Scopes for modules that are off are refused at creation.
    r = acme.post(f"{API}/api-credentials", json={"name": "X", "scopes": ["orders.write"]})
    assert r.status_code == 422
    assert no_scope["credential"]["scopes"] == ["account.read"]


def test_rotation_with_grace_and_revocation(admin: Session) -> None:
    _, acme = setup_partner(admin)
    issued = new_key(acme)
    cred_id, old = issued["credential"]["id"], issued["api_key"]

    r = acme.post(f"{API}/api-credentials/{cred_id}/rotate", json={"grace_hours": 24})
    assert r.status_code == 200
    new = r.json()["api_key"]
    assert new != old and r.json()["credential"]["previous_key_valid_until"]
    assert call(acme.client, old).status_code == 200
    assert call(acme.client, new).status_code == 200

    r = acme.post(f"{API}/api-credentials/{cred_id}/rotate", json={"grace_hours": 0})
    newest = r.json()["api_key"]
    assert call(acme.client, new).status_code == 401
    assert call(acme.client, newest).status_code == 200

    assert acme.post(f"{API}/api-credentials/{cred_id}/revoke").json()["status"] == "revoked"
    r = call(acme.client, newest)
    assert r.status_code == 401 and r.json()["error"]["code"] == "key_revoked"

    log = acme.get(f"{API}/api-credentials/{cred_id}/requests").json()
    assert log[0]["error"] == "key_revoked" and log[0]["status_code"] == 401
    assert any(e["status_code"] == 200 for e in log)


def test_ip_allowlist_and_suspension(admin: Session) -> None:
    acme_id, acme = setup_partner(admin)
    r = acme.post(f"{API}/api-credentials", json={"name": "Office", "ip_allowlist": ["not-an-ip"]})
    assert r.status_code == 422
    locked = new_key(acme, ip_allowlist=["203.0.113.0/24"])
    r = call(acme.client, locked["api_key"])
    assert r.status_code == 403 and r.json()["error"]["code"] == "ip_not_allowed"

    key = new_key(acme)["api_key"]
    admin.patch(f"{API}/tenants/{acme_id}", json={"status": "suspended"})
    r = call(admin.client, key)
    assert r.status_code == 403 and r.json()["error"]["code"] == "account_suspended"


def test_keys_are_scoped_to_the_network(admin: Session) -> None:
    acme_id, acme = setup_partner(admin)
    globex_id, globex = partner_with_admin(admin, "Globex")
    r = admin.put(f"{API}/tenants/{globex_id}/modules/partner_api", json={"enabled": True})
    assert r.status_code == 200
    cred = new_key(acme)["credential"]
    assert globex.get(f"{API}/api-credentials/{cred['id']}/requests").status_code == 404
    assert globex.post(f"{API}/api-credentials/{cred['id']}/revoke").status_code == 404
    # The parent (Super Admin) can see and manage keys below it.
    r = admin.get(f"{API}/api-credentials?tenant_id={acme_id}")
    assert [c["id"] for c in r.json()] == [cred["id"]]
