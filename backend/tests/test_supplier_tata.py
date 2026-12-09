"""Tata Communications MOVE adapter: OAuth sign-in, the MOVE headers, .env fallback, masking."""

from __future__ import annotations

import json
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.core.config import Settings
from app.integrations.suppliers import ConnectionConfig, get_adapter
from app.integrations.suppliers import http as supplier_http
from app.integrations.suppliers.base import MASK
from app.integrations.suppliers.tata import TataMoveAdapter, clear_token_cache
from app.services import supplier_api

CLIENT_SECRET = "tata-client-secret-xyz"
SUB_KEY = "sub-key-0123456789"
IOT_KEY = "iot-key-9876543210"
TOKEN = "tata-access-token-abc"


class FakeTata:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.tokens = 0
        self.refuse_next = False

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        path = req.url.path
        if path == "/api-connect/token":
            form = dict(httpx.QueryParams(req.content.decode()))
            if form != {
                "grant_type": "client_credentials",
                "client_id": "cid",
                "client_secret": CLIENT_SECRET,
                "scope": "api://x/.default",
            }:
                return httpx.Response(401, json={"error": "invalid_client"})
            self.tokens += 1
            return httpx.Response(200, json={"access_token": TOKEN, "expires_in": 3599})
        if req.headers.get("authorization") != f"Bearer {TOKEN}" or self.refuse_next:
            self.refuse_next = False
            return httpx.Response(401, json={"message": "Unauthorized"})
        if not req.headers.get("InitiatorID") or not req.headers.get("TransactionID"):
            return httpx.Response(400, json={"message": "missing MOVE headers"})
        key = req.headers.get("Ocp-Apim-Subscription-Key")
        if path.startswith("/moveiot/"):
            assert key == IOT_KEY
            return httpx.Response(200, json={"iot": True})
        assert key == SUB_KEY
        if path == "/movertapi/v4/accounts/ACC1":
            return httpx.Response(200, json={"id": "ACC1", "name": "KK"})
        if path == "/movertapi/v4/subscriptions/SUB1/addOns" and req.method == "GET":
            return httpx.Response(
                200, json={"addOns": [], "showExpired": req.url.params["showExpired"]}
            )
        if path == "/movertapi/v4/subscriptions/SUB1/addOns" and req.method == "POST":
            return httpx.Response(201, json={"echo": json.loads(req.content)})
        if path == "/movertapi/v4/subscriptions/SUB1/status":
            assert json.loads(req.content) == {"status": "Suspended"}
            return httpx.Response(204)
        if path == "/esimhub-rt/v1/iccidDetails/8991":
            return httpx.Response(200, json={"iccid": "8991", "state": "AVAILABLE"})
        return httpx.Response(404, json={"message": f"No route {path}"})


@pytest.fixture
def tata() -> Iterator[FakeTata]:
    fake = FakeTata()
    clear_token_cache()
    supplier_http.transport_override = httpx.MockTransport(fake)
    yield fake
    supplier_http.transport_override = None
    clear_token_cache()


def _settings(**kw: Any) -> Settings:
    values: dict[str, Any] = {
        "app_secret_key": "x" * 40,
        "tata_token_url": "https://api.move.tatacommunications.com/api-connect/token",
        "tata_scope": "api://x/.default", "tata_client_id": "cid",
        "tata_client_secret": CLIENT_SECRET,
        "tata_subscription_key": SUB_KEY, "tata_initiator_id": "INIT-7",
        "tata_iot_subscription_key": IOT_KEY,
    }  # fmt: skip
    values.update(kw)
    return Settings(_env_file=None, **values)  # type: ignore[call-arg]


def _adapter(env: Settings | None = None, **conn: Any) -> TataMoveAdapter:
    config = ConnectionConfig(
        connection_id="c1", supplier_id="s1", name="Tata", environment="test", protocol="rest",
        base_url=conn.pop("base_url", "https://api.move.tatacommunications.com/movertapi/v4"),
        auth_type="oauth2", settings=conn.pop("settings", {"account_id": "ACC1",
                                                          "suspend_status": "Suspended"}),
        **conn,
    )  # fmt: skip
    supplier_api.apply_env(config, TataMoveAdapter, env or _settings())
    return TataMoveAdapter(config)


def test_registered() -> None:
    assert get_adapter("tata") is TataMoveAdapter
    assert "TATA_CLIENT_ID" in TataMoveAdapter.env_fallbacks.values()


def test_env_wins_and_connection_fills_gaps() -> None:
    a = _adapter(username="own-id", secret="saved-secret-id", settings={"initiator_id": "OWN"})
    assert a.config.username == "cid"
    assert a.config.secret == CLIENT_SECRET
    assert a.config.settings["initiator_id"] == "INIT-7"
    assert a.config.extra_secrets == {"subscription_key": SUB_KEY, "iot_subscription_key": IOT_KEY}
    b = _adapter(_settings(tata_client_secret=None), secret="saved-secret-value")
    assert b.config.secret == "saved-secret-value" and "secret" not in b.config.from_env


def test_rejected_secret_says_where_it_came_from(tata: FakeTata) -> None:
    r = _adapter(_settings(tata_client_secret="wrong-secret-id")).run("test_connection", {})
    assert not r.ok and "TATA_CLIENT_SECRET" in r.message


def test_test_connection_signs_in_and_reads_account(tata: FakeTata) -> None:
    r = _adapter().run("test_connection", {})
    assert r.ok, r.message
    assert "ACC1" in r.message
    assert tata.tokens == 1
    dumped = json.dumps([e.as_dict() for e in r.exchanges], ensure_ascii=False)
    for secret in (CLIENT_SECRET, SUB_KEY, TOKEN):
        assert secret not in dumped
    assert MASK in dumped


def test_token_reused_and_refreshed_on_401(tata: FakeTata) -> None:
    a = _adapter()
    assert a.run("list_addons", {"subscriptionId": "SUB1"}).data["showExpired"] == "false"
    assert a.run("list_addons", {"subscriptionId": "SUB1", "showExpired": True}).ok
    assert tata.tokens == 1
    tata.refuse_next = True
    assert a.run("list_addons", {"subscriptionId": "SUB1"}).ok
    assert tata.tokens == 2


def test_operations(tata: FakeTata) -> None:
    a = _adapter()
    r = a.run("add_addon", {"subscriptionId": "SUB1", "addOn": "PLAN-1GB"})
    assert r.ok and r.data == {"echo": {"addOn": "PLAN-1GB"}}
    r = a.run("suspend", {"subscriptionId": "SUB1"})  # status from the connection setting
    assert r.ok and "Suspended" in r.message
    assert a.run("iccid_details", {"iccid": "8991"}).data["state"] == "AVAILABLE"
    r = a.run("custom_request", {"method": "GET", "path": "/moveiot/v1/things", "key": "iot"})
    assert r.ok and r.data == {"iot": True}


def test_inputs_and_missing_env(tata: FakeTata) -> None:
    a = _adapter()
    assert not a.run("custom_request", {"method": "GET", "path": "https://evil.example/x"}).ok
    assert not a.run("reserve_profile", {}).ok
    r = _adapter(_settings(tata_subscription_key=None)).run("test_connection", {})
    assert not r.ok and "TATA_SUBSCRIPTION_KEY" in r.message
    r = _adapter(_settings(tata_client_secret=None)).run("test_connection", {})
    assert not r.ok and "TATA_CLIENT_SECRET" in r.message


def test_config_for_reads_env() -> None:
    conn = SimpleNamespace(
        id="c1", supplier_id="s1", name="Tata", environment="production", protocol="rest",
        base_url="https://api.move.tatacommunications.com", auth_type="oauth2", username=None,
        secret_enc=None, header_name=None, token_url=None, scope=None, private_key_enc=None,
        settings={}, timeout_seconds=30, adapter="tata", supplier=None, username_env=None,
        secret_env=None, private_key_env=None,
    )  # fmt: skip
    config = supplier_api.config_for(conn, _settings())  # type: ignore[arg-type]
    assert config.username == "cid" and config.secret == CLIENT_SECRET
    assert config.token_url and config.token_url.endswith("/api-connect/token")
    assert config.settings["initiator_id"] == "INIT-7"


def test_each_supplier_gets_its_own_integration() -> None:
    from app.integrations.suppliers import ADAPTERS, allowed_for, own_adapter

    roam, sftp = ADAPTERS["roamability"], ADAPTERS["sftp"]
    assert own_adapter("Tata Communications", None, "TATA") is TataMoveAdapter
    assert own_adapter("Roamability", None, "ROAM") is roam
    assert not allowed_for(roam, "Tata Communications", None, "TATA")
    assert allowed_for(sftp, "Tata Communications", None, "TATA")
    # A supplier no integration belongs to by name may use any.
    assert own_adapter("Acme Mobile", None, "ACME") is None
    assert allowed_for(roam, "Acme Mobile", None, "ACME")


def test_tata_connection_uses_tata_not_another_suppliers() -> None:
    tata = SimpleNamespace(name="Tata Communications", legal_name=None, code="TATA")
    other = SimpleNamespace(name="Acme Mobile", legal_name=None, code="ACME")

    def conn(supplier: Any, adapter: str | None, protocol: str = "rest") -> Any:
        return SimpleNamespace(supplier=supplier, adapter=adapter, protocol=protocol)

    assert supplier_api.adapter_key(conn(tata, None)) == "tata"
    assert supplier_api.adapter_key(conn(tata, "roamability")) == "tata"
    assert supplier_api.adapter_key(conn(tata, None, "sftp")) == "sftp"
    assert supplier_api.adapter_key(conn(other, "roamability")) == "roamability"
    assert supplier_api.adapter_key(conn(other, None)) is None
