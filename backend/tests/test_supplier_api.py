"""Supplier APIs: connection settings, the Roamability adapter, the sFTP check and the console."""

from __future__ import annotations

import base64
import json
import os
import socket
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import paramiko
import pytest
from sqlalchemy import create_engine, text

from app.integrations.suppliers import http as supplier_http
from app.integrations.suppliers.roamability import clear_token_cache
from tests.conftest import Session, db_config

SUP = "/api/v1/suppliers"
CON = "/api/v1/supplier-api"
PASSWORD = "R0am-Secret-Passw0rd!"


def _jwt(exp_in: int = 3600) -> str:
    def part(d: dict[str, Any]) -> str:
        return base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip("=")

    return f"{part({'alg': 'HS256'})}.{part({'exp': int(time.time()) + exp_in})}.sig"


class FakeRoam:
    """Answers like Roamability: a token endpoint and a few API paths."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.tokens = 0
        self.expire_next_token = False

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        path = req.url.path
        if path in ("/auth/token", "/api/auth"):
            body = json.loads(req.content)
            if body != {"userName": "kk-reseller", "password": PASSWORD}:
                return httpx.Response(401, json={"message": "Bad credentials"})
            self.tokens += 1
            return httpx.Response(200, json={"jwt": _jwt()})
        auth = req.headers.get("authorization", "")
        if not auth.startswith("Bearer ") or self.expire_next_token:
            self.expire_next_token = False
            return httpx.Response(401, json={"message": "Token expired"})
        if path == "/api/subscribers/4242":
            return httpx.Response(200, json={"subscriberId": 4242, "status": "ACTIVE"})
        if path == "/api/reseller-info/555001/financials":
            return httpx.Response(200, json={"balance": 1200.5, "currency": "USD"})
        if path == "/api/subscriber-info/api/suspend":
            assert json.loads(req.content) == {"subscriberId": 4242}
            return httpx.Response(200, json={"resultCode": "SUCCESS"})
        if path == "/api/pre-paid-packages/list/4242":
            return httpx.Response(200, json=[{"id": 9, "show": req.url.params["show_expired"]}])
        return httpx.Response(404, json={"message": f"No route {path}"})


@pytest.fixture
def roam() -> Iterator[FakeRoam]:
    fake = FakeRoam()
    clear_token_cache()
    supplier_http.transport_override = httpx.MockTransport(fake)
    yield fake
    supplier_http.transport_override = None
    clear_token_cache()


def _roam_connection(**changes: Any) -> dict[str, Any]:
    return {
        "name": "Roamability API", "purpose": "provisioning", "environment": "production",
        "protocol": "rest", "base_url": "https://roam.example.com/api", "auth_type": "token",
        "token_url": "https://roam.example.com/auth/token", "username": "kk-reseller",
        "secret": PASSWORD, "adapter": "roamability",
        "settings": {"reseller_id": "555001", "time_zone": "Asia/Kolkata", "junk": "dropped"},
    } | changes  # fmt: skip


def _supplier(admin: Session, *connections: dict[str, Any]) -> dict[str, Any]:
    s = admin.post(SUP, json={"name": "Roamability", "code": "ROAM", "kind": "mvno"}).json()
    r = admin.put(f"{SUP}/{s['id']}/connections", json={"connections": list(connections)})
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_connection_settings_are_checked_and_secrets_never_returned(admin: Session) -> None:
    s = _supplier(admin, _roam_connection())
    c = s["connections"][0]
    assert c["adapter"] == "roamability" and c["auth_type"] == "token"
    # Only the adapter's own settings are kept, converted to their type.
    assert c["settings"] == {"reseller_id": 555001, "time_zone": "Asia/Kolkata"}
    assert c["secret_set"] is True and PASSWORD not in json.dumps(s)
    eng = create_engine(db_config().url())
    with eng.connect() as conn:
        stored = conn.execute(text("SELECT secret_enc FROM supplier_connections")).scalar()
    eng.dispose()
    assert stored and PASSWORD not in stored

    bad = _roam_connection(settings={"reseller_id": "abc"})
    r = admin.put(f"{SUP}/{s['id']}/connections", json={"connections": [bad]})
    assert r.status_code == 422 and "whole number" in r.text
    r = admin.put(f"{SUP}/{s['id']}/connections",
                  json={"connections": [_roam_connection(adapter="nope")]})  # fmt: skip
    assert r.status_code == 422


def test_catalog_lists_roamability_operations(admin: Session) -> None:
    cat = admin.get(f"{CON}/adapters").json()
    roam = next(a for a in cat["adapters"] if a["key"] == "roamability")
    ops = {o["key"]: o for o in roam["operations"]}
    assert {"test_connection", "suspend", "reactivate", "disconnect", "assign_package",
            "expire_package", "set_services", "reseller_financials"} <= set(ops)  # fmt: skip
    assert ops["suspend"]["changes_service"] is True and ops["suspend"]["standard"] == "suspend"
    assert ops["subscriber_details"]["changes_service"] is False
    assert any(f["name"] == "reseller_id" for f in roam["settings_fields"])
    assert {s["key"] for s in cat["standard_operations"]} >= {"suspend", "assign_plan"}


def test_test_connection_signs_in_and_masks_secrets(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection())
    cid = s["connections"][0]["id"]
    r = admin.post(f"{CON}/connections/{cid}/test")
    assert r.status_code == 200, r.text
    call = r.json()
    assert call["ok"] is True and "token received" in call["message"]
    ex = call["exchanges"][0]
    assert ex["method"] == "POST" and ex["status"] == 200
    assert ex["request_body"] == {"userName": "kk-reseller", "password": "••••••"}
    assert ex["response_body"] == {"jwt": "••••••"}
    assert PASSWORD not in r.text
    # The wizard's Test button now signs in too.
    t = admin.post(f"{SUP}/{s['id']}/connections/{cid}/test").json()
    assert t["ok"] is True
    assert admin.get(f"{SUP}/{s['id']}").json()["connections"][0]["last_test_ok"] is True


def test_wrong_password_is_reported(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection(secret="wrong-password-123"))
    call = admin.post(f"{CON}/connections/{s['connections'][0]['id']}/test").json()
    assert call["ok"] is False and call["http_status"] == 401
    assert "Bad credentials" in call["message"]


def test_read_operations_use_settings_and_reuse_the_token(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection())
    cid = s["connections"][0]["id"]
    sub = admin.post(f"{CON}/connections/{cid}/run",
                     json={"operation": "subscriber_details",
                           "params": {"subscriberId": "4242"}}).json()  # fmt: skip
    assert sub["ok"] is True and sub["data"] == {"subscriberId": 4242, "status": "ACTIVE"}
    # Reseller id comes from the connection settings when left empty.
    fin = admin.post(
        f"{CON}/connections/{cid}/run", json={"operation": "reseller_financials", "params": {}}
    ).json()
    assert fin["ok"] is True and fin["data"]["balance"] == 1200.5
    assert fin["exchanges"][-1]["url"].endswith("/reseller-info/555001/financials")
    assert fin["exchanges"][-1]["request_headers"]["Authorization"] == "Bearer ••••••"
    pk = admin.post(
        f"{CON}/connections/{cid}/run",
        json={
            "operation": "list_packages",
            "params": {"subscriberId": 4242, "show_expired": False},
        },
    ).json()
    assert pk["data"] == [{"id": 9, "show": "false"}]
    assert roam.tokens == 1  # signed in once, token kept

    # A refused token: signs in again once and retries.
    roam.expire_next_token = True
    again = admin.post(f"{CON}/connections/{cid}/run",
                       json={"operation": "subscriber_details",
                             "params": {"subscriberId": 4242}}).json()  # fmt: skip
    assert again["ok"] is True and roam.tokens == 2
    assert "after signing in again" in again["exchanges"][-1]["label"]


def test_missing_inputs_are_explained(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection())
    r = admin.post(
        f"{CON}/connections/{s['connections'][0]['id']}/run",
        json={"operation": "subscriber_details", "params": {"subscriberId": "x"}},
    )
    assert r.json()["ok"] is False and "whole number" in r.json()["message"]
    assert roam.requests == []


def test_live_changes_need_confirmation_and_are_audited(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection())
    cid = s["connections"][0]["id"]
    body = {"operation": "suspend", "params": {"subscriberId": 4242}}
    r = admin.post(f"{CON}/connections/{cid}/run", json=body)
    assert r.status_code == 409 and r.json()["detail"] == "confirm_live_change"
    assert roam.requests == []
    r = admin.post(f"{CON}/connections/{cid}/run", json=body | {"confirm": True})
    assert r.status_code == 200 and r.json()["data"] == {"resultCode": "SUCCESS"}
    calls = admin.get(f"{CON}/calls", params={"supplier_id": s["id"]}).json()
    assert calls[0]["operation"] == "suspend" and calls[0]["changes_service"] is True
    assert calls[0]["supplier_name"] == "Roamability"
    detail = admin.get(f"{CON}/calls/{calls[0]['id']}").json()
    assert detail["params"] == {"subscriberId": 4242} and len(detail["exchanges"]) == 2
    audit = admin.get("/api/v1/audit-logs", params={"action": "supplier.", "limit": 50}).json()
    actions = [a["action"] for a in audit["items"]]
    assert "supplier.api_operation" in actions


def test_test_environment_runs_changes_without_confirmation(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection(environment="test"))
    r = admin.post(
        f"{CON}/connections/{s['connections'][0]['id']}/run",
        json={"operation": "suspend", "params": {"subscriberId": 4242}},
    )
    assert r.status_code == 200 and r.json()["ok"] is True


def test_run_standard_finds_the_right_connection(
    admin: Session, roam: FakeRoam, client: Any
) -> None:
    from app.services import supplier_api

    s = _supplier(admin, _roam_connection())
    settings = client.app.state.settings
    with client.app.state.database.session() as db:
        out = supplier_api.run_standard(db, settings, s["id"], "suspend", {"subscriberId": 4242})
        assert out.result.ok and out.call.source == "system"
        with pytest.raises(supplier_api.NoConnection):
            supplier_api.connection_for(db, s["id"], "suspend", environment="test")
        db.rollback()


def test_console_needs_its_permission(admin: Session, client: Any) -> None:
    from tests.test_network import partner_with_admin

    _, partner = partner_with_admin(admin)
    assert partner.get(f"{CON}/adapters").status_code == 403
    menu = {m["label"]: m for m in admin.get("/api/v1/menu").json()}
    routes = [p["route_path"] for p in menu["Suppliers & Inventory"]["pages"]]
    assert "/suppliers/api-console" in routes


# ---------------------------------------------------------------- sFTP


class _Server(paramiko.ServerInterface):
    def check_auth_password(self, username: str, password: str) -> int:
        ok = (username, password) == ("cdr", "sftp-Passw0rd-1")
        return paramiko.AUTH_SUCCESSFUL if ok else paramiko.AUTH_FAILED

    def get_allowed_auths(self, username: str) -> str:
        return "password"

    def check_channel_request(self, kind: str, chanid: int) -> int:
        return paramiko.OPEN_SUCCEEDED


class _Sftp(paramiko.SFTPServerInterface):
    root: Path

    def list_folder(self, path: str) -> Any:
        out = []
        for f in (self.root / path.strip("/")).iterdir():
            a = paramiko.SFTPAttributes.from_stat(os.stat(f))
            a.filename = f.name
            out.append(a)
        return out

    def stat(self, path: str) -> Any:
        return paramiko.SFTPAttributes.from_stat(os.stat(self.root / path.strip("/")))

    lstat = stat

    def rename(self, oldpath: str, newpath: str) -> int:
        (self.root / oldpath.strip("/")).rename(self.root / newpath.strip("/"))
        return paramiko.SFTP_OK

    def open(self, path: str, flags: int, attr: Any) -> Any:
        """Read only (enough for downloads)."""
        h = paramiko.SFTPHandle(flags)
        h.readfile = (self.root / path.strip("/")).open("rb")  # type: ignore[attr-defined]
        return h


@pytest.fixture
def sftp_server(tmp_path: Path) -> Iterator[tuple[int, str]]:
    (tmp_path / "out").mkdir()
    (tmp_path / "out" / "X_CDRTrafficDetail_1.csv").write_text("a;b\n")
    (tmp_path / "out" / "readme.txt").write_text("hi")
    _Sftp.root = tmp_path
    host_key = paramiko.Ed25519Key.from_private_key_file(_ed25519(tmp_path))
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(5)
    port = sock.getsockname()[1]
    stop = threading.Event()

    def serve() -> None:
        sock.settimeout(0.5)
        while not stop.is_set():
            try:
                conn, _ = sock.accept()
            except TimeoutError:
                continue
            t = paramiko.Transport(conn)
            t.add_server_key(host_key)
            t.set_subsystem_handler("sftp", paramiko.SFTPServer, _Sftp)
            t.start_server(server=_Server())

    th = threading.Thread(target=serve, daemon=True)
    th.start()
    from app.integrations.suppliers.sftp import fingerprint

    yield port, fingerprint(host_key)
    stop.set()
    th.join(2)
    sock.close()


def _ed25519(tmp: Path) -> str:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    path = tmp / "host_key"
    path.write_bytes(Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH,
        serialization.NoEncryption(),
    ))  # fmt: skip
    return str(path)


def test_sftp_connection_test_and_listing(admin: Session, sftp_server: tuple[int, str]) -> None:
    port, fp = sftp_server
    conn = {
        "name": "CDR sFTP", "purpose": "usage", "environment": "production", "protocol": "sftp",
        "base_url": f"sftp://127.0.0.1:{port}/out", "auth_type": "basic", "username": "cdr",
        "secret": "sftp-Passw0rd-1", "settings": {"file_pattern": "CDRTrafficDetail"},
    }  # fmt: skip
    s = _supplier(admin, conn)
    c = s["connections"][0]
    # No adapter chosen: sFTP connections use the sFTP one.
    assert c["adapter"] is None and c["settings"] == {}
    listed = admin.get(f"{CON}/suppliers").json()[0]["connections"][0]
    assert listed["adapter"] == "sftp"
    call = admin.post(f"{CON}/connections/{c['id']}/test").json()
    assert call["ok"] is True, call["message"]
    assert fp in call["message"] and call["data"]["host_key"] == fp
    assert "sftp-Passw0rd-1" not in json.dumps(call)

    # Pinned to the right key, with the file filter: only the CDR file is listed.
    conn |= {
        "adapter": "sftp",
        "settings": {"host_key_fingerprint": fp, "file_pattern": "CDRTrafficDetail"},
    }
    s = admin.put(
        f"{SUP}/{s['id']}/connections",
        json={"connections": [conn | {"id": c["id"], "secret": None}]},
    ).json()
    files = admin.post(
        f"{CON}/connections/{c['id']}/run", json={"operation": "list_files", "params": {}}
    ).json()
    assert files["ok"] is True, files["message"]
    assert [f["name"] for f in files["data"]["files"]] == ["X_CDRTrafficDetail_1.csv"]

    # A different pinned key: refused before signing in.
    conn["settings"] = {"host_key_fingerprint": "SHA256:somethingelse"}
    admin.put(
        f"{SUP}/{s['id']}/connections",
        json={"connections": [conn | {"id": c["id"], "secret": None}]},
    )
    bad = admin.post(f"{CON}/connections/{c['id']}/test").json()
    assert bad["ok"] is False and "does not match" in bad["message"]


def test_token_url_defaults_to_base_auth(admin: Session, roam: FakeRoam) -> None:
    s = _supplier(admin, _roam_connection(token_url=None))
    call = admin.post(f"{CON}/connections/{s['connections'][0]['id']}/test").json()
    assert call["ok"] is True, call["message"]
    assert call["exchanges"][0]["url"] == "https://roam.example.com/api/auth"


def test_roamability_needs_token_sign_in(admin: Session) -> None:
    s = admin.post(SUP, json={"name": "Roamability", "code": "ROAM", "kind": "mvno"}).json()
    r = admin.put(
        f"{SUP}/{s['id']}/connections",
        json={"connections": [_roam_connection(auth_type="basic")]},
    )
    assert r.status_code == 422 and "Sign in for a token" in r.text


def test_credentials_from_env(
    admin: Session, roam: FakeRoam, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Credentials named as .env variables: only the names are stored, values read per call."""
    monkeypatch.delenv("ROAM_TEST_USER", raising=False)
    monkeypatch.delenv("ROAM_TEST_PASS", raising=False)
    s = _supplier(admin, _roam_connection(
        username=None, secret=None, username_env="roam_test_user", secret_env="ROAM_TEST_PASS",
    ))  # fmt: skip
    c = s["connections"][0]
    assert c["username_env"] == "ROAM_TEST_USER" and c["secret_env"] == "ROAM_TEST_PASS"
    assert c["secret_set"] is False and c["username"] is None
    assert c["env_set"] == {"ROAM_TEST_USER": False, "ROAM_TEST_PASS": False}

    # Not set on the server: nothing is sent, and the message names the variables.
    call = admin.post(f"{CON}/connections/{c['id']}/test").json()
    assert call["ok"] is False and "ROAM_TEST_USER, ROAM_TEST_PASS" in call["message"]
    assert call["exchanges"] == []
    console = admin.get(f"{CON}/suppliers").json()[0]["connections"][0]
    assert console["missing_env"] == ["ROAM_TEST_USER", "ROAM_TEST_PASS"]

    monkeypatch.setenv("ROAM_TEST_USER", "kk-reseller")
    monkeypatch.setenv("ROAM_TEST_PASS", PASSWORD)
    call = admin.post(f"{CON}/connections/{c['id']}/test").json()
    assert call["ok"] is True, call["message"]
    assert call["exchanges"][0]["request_body"] == {"userName": "kk-reseller", "password": "••••••"}
    assert PASSWORD not in json.dumps(call)
    detail = admin.get(f"{SUP}/{s['id']}").json()["connections"][0]
    assert detail["env_set"] == {"ROAM_TEST_USER": True, "ROAM_TEST_PASS": True}
    assert PASSWORD not in json.dumps(detail)
    console = admin.get(f"{CON}/suppliers").json()[0]["connections"][0]
    assert console["secret_set"] is True and console["missing_env"] == []


def test_env_name_replaces_a_saved_secret(admin: Session) -> None:
    s = _supplier(admin, _roam_connection())
    c = s["connections"][0]
    assert c["secret_set"] is True
    r = admin.put(f"{SUP}/{s['id']}/connections", json={"connections": [
        _roam_connection(id=c["id"], secret=None, secret_env="ROAM_PASSWORD"),
    ]})  # fmt: skip
    assert r.status_code == 200, r.text
    assert r.json()["connections"][0]["secret_set"] is False
    eng = create_engine(db_config().url())
    with eng.connect() as conn:
        stored = conn.execute(text("SELECT secret_enc, secret_env FROM supplier_connections")).one()
    eng.dispose()
    assert stored == (None, "ROAM_PASSWORD")


@pytest.mark.parametrize(
    "name", ["DB_PASSWORD", "APP_SECRET_KEY", "PATH", "AWS_SECRET", "bad name"]
)
def test_platform_variables_can_not_be_named(admin: Session, name: str) -> None:
    s = admin.post(SUP, json={"name": "Roamability", "code": "ROAM", "kind": "mvno"}).json()
    r = admin.put(f"{SUP}/{s['id']}/connections",
                  json={"connections": [_roam_connection(secret_env=name)]})  # fmt: skip
    assert r.status_code == 422, name
