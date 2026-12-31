"""Suppliers & Inventory > Suppliers: the step-by-step supplier setup and the tele2 import."""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.instance import DatabaseConfig
from app.main import create_app
from tests.conftest import (
    Session,
    complete_first_login,
    db_config,
    make_settings,
    reset_database,
    sign_in_new_user,
)
from tests.test_network import partner_with_admin

API = "/api/v1/suppliers"
UUID_TEXT = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

COMPANY = {
    "name": "Globetel Networks", "legal_name": "Globetel Networks Ltd", "short_name": "Globetel",
    "code": "glo-tel", "aliases": ["GTN", " GTN ", "Globe Tel"], "kind": "mvno",
    "website": "globetel.example.com", "country_iso2": "gb", "city": "London",
    "registration_number": "01234567", "tax_id": "GB123456789",
}  # fmt: skip


def _new(admin: Session, **changes: Any) -> dict[str, Any]:
    r = admin.post(API, json=COMPANY | changes)
    assert r.status_code == 201, r.text
    return dict(r.json())


def _connection(**changes: Any) -> dict[str, Any]:
    return {
        "name": "Provisioning API", "purpose": "provisioning", "environment": "production",
        "protocol": "rest", "base_url": "https://api.globetel.example.com/v2",
        "auth_type": "oauth2", "username": "kk-client", "token_url":
        "https://auth.globetel.example.com/token", "secret": "s3cr3t-client-secret-9876",
        "callback_url": "https://bss.example.com/hooks/globetel",
        "callback_secret": "whsec_abcdefghijkl1234", "their_ips": ["203.0.113.0/24"],
    } | changes  # fmt: skip


def test_menu_has_suppliers(admin: Session) -> None:
    menu = {m["label"]: m for m in admin.get("/api/v1/menu").json()}
    pages = menu["Suppliers & Inventory"]["pages"]
    routes = [p["route_path"] for p in pages]
    assert routes == [
        "/suppliers",
        "/s2p",
        "/inventory",
        "/promo-esims",
        "/suppliers/rates",
        "/suppliers/api-console",
        "/suppliers/cdr",
    ]


def test_step_by_step_setup_then_activate(admin: Session) -> None:
    s = _new(admin)
    # Ids look like the old system's: a lowercase UUID as text.
    assert UUID_TEXT.match(s["id"])
    assert (s["code"], s["status"], s["setup_step"]) == ("GLO_TEL", "draft", 2)
    assert s["aliases"] == ["GTN", "Globe Tel"]
    assert s["website"] == "https://globetel.example.com" and s["country_iso2"] == "GB"
    assert s["can_activate"] is False
    sid = s["id"]

    # Can't activate a draft that is missing things.
    r = admin.post(f"{API}/{sid}/status", json={"status": "active"})
    assert r.status_code == 409 and r.json()["detail"] == "supplier_incomplete"

    s = admin.put(f"{API}/{sid}/contacts", json={
        "email": "sales@globetel.example.com", "phone": "+44 20 7946 0000",
        "support_email": "noc@globetel.example.com", "support_hours": "24/7",
        "contacts": [
            {"role": "commercial", "name": "Ana Silva", "email": "ana@globetel.example.com"},
            {"role": "technical", "name": "Raj Patel", "mobile": "+44 7700 900123",
             "is_primary": True},
        ],
    }).json()  # fmt: skip
    assert [c["is_primary"] for c in s["contacts"]] == [False, True]
    assert s["setup_step"] == 3
    bad = admin.put(f"{API}/{sid}/contacts", json={"phone": "call me"})
    assert bad.status_code == 422

    # Data only first; voice/SMS asked for a country are dropped.
    r = admin.put(f"{API}/{sid}/services", json={
        "services": ["data"], "sim_types": ["esim", "psim"], "technologies": ["5g", "4g"],
        "currency": "usd", "billing_model": "prepaid", "payment_terms_days": 30,
    })  # fmt: skip
    assert r.status_code == 200, r.text
    assert r.json()["technologies"] == ["4g", "5g"] and r.json()["currency"] == "USD"
    assert r.json()["plan_types"] == ["data"]
    assert admin.put(f"{API}/{sid}/services", json={"services": ["voice"], "sim_types":
                     ["esim"]}).status_code == 422  # fmt: skip

    coverage = [
        {"country_iso2": "de", "voice": True, "technologies": ["4g", "5g"],
         "networks": [{"name": "Vodafone", "mccmnc": "26202"}, {"name": "O2"}]},
        {"country_iso2": "FR"},
    ]  # fmt: skip
    s = admin.put(f"{API}/{sid}/coverage", json={"countries": coverage}).json()
    de = next(c for c in s["coverage"] if c["country_iso2"] == "DE")
    assert de["voice"] is False and de["networks"][0] == {"name": "Vodafone", "mccmnc": "26202"}
    assert admin.put(f"{API}/{sid}/coverage", json={"countries": [{"country_iso2": "QQ"}]}
                     ).status_code == 422  # fmt: skip

    # Full service now: voice can be switched on per country.
    admin.put(f"{API}/{sid}/services", json={"services": ["data", "voice", "sms"],
              "sim_types": ["esim"], "smdp_address": "smdp.globetel.example.com"})  # fmt: skip
    s = admin.put(f"{API}/{sid}/coverage", json={"countries": coverage}).json()
    assert next(c for c in s["coverage"] if c["country_iso2"] == "DE")["voice"] is True
    assert s["plan_types"] == ["full"]

    # Both: data-only plans and full-service plans from the same supplier.
    both = {"services": ["data", "voice", "sms"], "plan_types": ["full", "data"],
            "sim_types": ["esim"], "smdp_address": "smdp.globetel.example.com"}  # fmt: skip
    r = admin.put(f"{API}/{sid}/services", json=both)
    assert r.status_code == 200, r.text
    assert r.json()["plan_types"] == ["data", "full"]
    assert r.json()["services"] == ["data", "voice", "sms"]
    assert next(x for x in admin.get(API).json() if x["id"] == sid)["plan_types"] == [
        "data", "full"]  # fmt: skip
    # Full service needs voice or SMS; data only carries data alone.
    assert admin.put(f"{API}/{sid}/services", json=both | {"services": ["data"]}
                     ).status_code == 422  # fmt: skip
    assert admin.put(f"{API}/{sid}/services", json=both | {"plan_types": ["voice"]}
                     ).status_code == 422  # fmt: skip
    admin.put(f"{API}/{sid}/services", json=both)

    s = admin.put(f"{API}/{sid}/connections", json={"connections": [_connection()]}).json()
    conn = s["connections"][0]
    assert UUID_TEXT.match(conn["id"])
    assert conn["secret_set"] is True and conn["secret_hint"] == "9876"
    assert conn["callback_secret_set"] is True and "secret" not in conn
    assert "s3cr3t" not in str(s)

    s = admin.put(f"{API}/{sid}/portals", json={"portals": [{
        "name": "Partner portal", "url": "portal.globetel.example.com", "username": "ops@kk",
        "password": "short", "mfa_note": "Authenticator on the ops phone",
    }]}).json()  # fmt: skip
    portal = s["portals"][0]
    assert portal["url"] == "https://portal.globetel.example.com"
    assert portal["password_set"] is True and portal["password_hint"] is None  # too short to hint
    assert s["setup_step"] == 7 and s["can_activate"] is True

    s = admin.post(f"{API}/{sid}/status", json={"status": "active"}).json()
    assert s["status"] == "active" and s["activated_at"]
    listed = admin.get(API).json()
    assert [(x["code"], x["countries"], x["primary_contact"]) for x in listed] == [
        ("GLO_TEL", 2, "Raj Patel")
    ]
    # Ever active: can't be deleted any more, only set inactive.
    assert admin.delete(f"{API}/{sid}").status_code == 409

    audit = admin.get("/api/v1/audit-logs", params={"action": "supplier.", "limit": 200}).json()
    actions = {e["action"] for e in audit["items"]}
    assert {"supplier.created", "supplier.connections_updated", "supplier.active"} <= actions
    assert "s3cr3t" not in str(audit) and "whsec" not in str(audit)


def test_secrets_are_kept_masked_and_encrypted(admin: Session, settings: Any) -> None:
    sid = _new(admin)["id"]
    s = admin.put(f"{API}/{sid}/connections", json={"connections": [_connection()]}).json()
    cid = s["connections"][0]["id"]

    # Saving again without a secret keeps the saved one; ids keep the row.
    form = _connection(id=cid, secret=None, callback_secret=None, name="Provisioning v2")
    s = admin.put(f"{API}/{sid}/connections", json={"connections": [form]}).json()
    assert s["connections"][0]["id"] == cid and s["connections"][0]["secret_set"] is True

    engine = create_engine(db_config().url())
    with engine.connect() as c:
        stored = c.execute(text("SELECT secret_enc FROM supplier_connections")).scalar()
    engine.dispose()
    assert stored and "s3cr3t" not in stored

    shown = admin.post(f"{API}/{sid}/reveal", json={"kind": "connection", "item_id": cid})
    assert shown.json()["value"] == "s3cr3t-client-secret-9876"
    shown = admin.post(f"{API}/{sid}/reveal", json={"kind": "callback", "item_id": cid})
    assert shown.json()["value"] == "whsec_abcdefghijkl1234"
    audit = admin.get("/api/v1/audit-logs", params={"action": "supplier.", "limit": 200}).json()
    assert sum(e["action"] == "supplier.secret_shown" for e in audit["items"]) == 2

    form = form | {"clear_secret": True}
    s = admin.put(f"{API}/{sid}/connections", json={"connections": [form]}).json()
    assert s["connections"][0]["secret_set"] is False
    r = admin.post(f"{API}/{sid}/reveal", json={"kind": "connection", "item_id": cid})
    assert r.status_code == 404


def test_connection_check(admin: Session) -> None:
    sid = _new(admin)["id"]
    form = _connection(base_url="http://127.0.0.1:9/api", timeout_seconds=3)
    cid = admin.put(f"{API}/{sid}/connections", json={"connections": [form]}).json()["connections"][
        0
    ]["id"]
    r = admin.post(f"{API}/{sid}/connections/{cid}/test")
    assert r.status_code == 200 and r.json()["ok"] is False
    s = admin.get(f"{API}/{sid}").json()
    assert s["connections"][0]["last_test_ok"] is False


def test_codes_are_unique_and_drafts_can_be_deleted(admin: Session) -> None:
    sid = _new(admin)["id"]
    r = admin.post(API, json=COMPANY | {"name": "Other", "code": "GLO_TEL"})
    assert r.status_code == 409 and r.json()["detail"] == "supplier_code_taken"
    assert admin.delete(f"{API}/{sid}").status_code == 204
    assert admin.get(f"{API}/{sid}").status_code == 404


def test_partners_never_see_suppliers(admin: Session) -> None:
    sid = _new(admin)["id"]
    _, acme = partner_with_admin(admin)
    assert acme.get(API).status_code == 403
    assert acme.get(f"{API}/{sid}").status_code == 403
    assert "Suppliers & Inventory" not in {m["label"] for m in acme.get("/api/v1/menu").json()}


# ---------------------------------------------------------------- import from tele2

OLD_ID = "6b1f0c2e-3a4d-4e5f-8a9b-0c1d2e3f4a5b"

# Fixed test data only (no input reaches these statements).
LEGACY_SCHEMA = [
    """CREATE TABLE countries (id VARCHAR(36) PRIMARY KEY, name VARCHAR(150), code VARCHAR(10),
       iso_code VARCHAR(10))""",
    "CREATE TABLE destinations_new (id VARCHAR(36) PRIMARY KEY, country_id VARCHAR(36))",
    """CREATE TABLE suppliers (id VARCHAR(36) PRIMARY KEY, name VARCHAR(255),
       contact_person VARCHAR(255), email VARCHAR(255), phone VARCHAR(50),
       api_endpoint VARCHAR(500), api_key VARCHAR(500), services_provided JSON,
       operating_destinations JSON, is_active TINYINT(1))""",
    """CREATE TABLE destination_suppliers (id VARCHAR(36) PRIMARY KEY, destination_id
       VARCHAR(36), supplier_id VARCHAR(36), rate_per_mb DOUBLE, rate_per_minute DOUBLE,
       rate_per_sms DOUBLE, is_active TINYINT(1))""",
    """CREATE TABLE destination_supplier_providers (id VARCHAR(36) PRIMARY KEY,
       destination_supplier_id VARCHAR(36), network_provider_id VARCHAR(36))""",
    """CREATE TABLE country_network (id VARCHAR(36) PRIMARY KEY, name VARCHAR(255),
       country_id VARCHAR(36), has_3g TINYINT(1), has_4g TINYINT(1), has_5g TINYINT(1),
       is_active TINYINT(1))""",
    """INSERT INTO countries VALUES ('c-de', 'Germany', 'DE', 'DEU'),
       ('c-fr', 'France', 'FR', NULL), ('c-es', 'Spain', 'ES', 'ESP'),
       ('c-zz', 'Atlantis', 'ZZ', 'ZZZ')""",
    "INSERT INTO destinations_new VALUES ('d-de', 'c-de'), ('d-fr', 'c-fr'), ('d-es', 'c-es')",
    f"""INSERT INTO suppliers VALUES
       ('{OLD_ID}', 'PCCW Global', 'Mary Chan', 'mary@pccw.example.com', '+852 2888 2888',
        'https://api.pccw.example.com', 'pccw-api-key-000111222', '["Full Service"]',
        '["d-es"]', 1),
       ('old-2', 'Telna', NULL, NULL, NULL, NULL, NULL, '["Data Bundles"]', NULL, 0)""",
    f"""INSERT INTO destination_suppliers VALUES
       ('ds1', 'd-de', '{OLD_ID}', 0.01, 0.05, 0.02, 1),
       ('ds2', 'd-fr', '{OLD_ID}', 0.01, 0, 0, 1),
       ('ds3', 'd-de', 'old-2', 0.02, 0, 0, 1)""",
    """INSERT INTO country_network VALUES ('n1', 'Telekom', 'c-de', 1, 1, 1, 1),
       ('n2', 'Vodafone', 'c-de', 0, 1, 0, 1)""",
    "INSERT INTO destination_supplier_providers VALUES ('p1', 'ds1', 'n1'), ('p2', 'ds1', 'n2')",
]


@pytest.fixture
def legacy_admin(tmp_path: Path, fresh_db: DatabaseConfig) -> Iterator[Session]:
    legacy = DatabaseConfig(**{**asdict(db_config()), "database": f"{fresh_db.database}_legacy"})
    reset_database(legacy)
    engine = create_engine(legacy.url())
    with engine.begin() as conn:
        for sql in LEGACY_SCHEMA:
            conn.execute(text(sql))
    engine.dispose()
    settings = make_settings(
        tmp_path, legacy_db_host=legacy.host, legacy_db_port=legacy.port,
        legacy_db_user=legacy.user, legacy_db_password=legacy.password,
        legacy_db_name=legacy.database,
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        yield complete_first_login(c)


def test_legacy_preview_then_import(legacy_admin: Session) -> None:
    admin = legacy_admin
    assert admin.get(f"{API}/legacy").json()["configured"] is True
    preview = admin.post(f"{API}/legacy/import").json()
    assert preview["applied"] is False
    assert preview["created"] == ["PCCW Global", "Telna"]
    assert preview["countries_added"] == 4 and preview["networks_added"] == 2
    assert preview["countries_unmatched"] == ["Atlantis"]
    assert admin.get(API).json() == []

    done = admin.post(f"{API}/legacy/import", params={"apply": "true"}).json()
    assert done["applied"] is True
    # Same id as in tele2.
    s = admin.get(f"{API}/{OLD_ID}").json()
    assert (s["id"], s["code"], s["status"]) == (OLD_ID, "PCCWGLOBAL", "draft")
    assert s["services"] == ["data", "voice", "sms"] and s["plan_types"] == ["full"]
    assert s["contacts"][0]["name"] == "Mary Chan"
    assert s["connections"][0]["secret_set"] is True
    assert s["connections"][0]["secret_hint"] == "1222"
    cov = {c["country_iso2"]: c for c in s["coverage"]}
    assert sorted(cov) == ["DE", "ES", "FR"]
    assert cov["DE"]["voice"] and cov["DE"]["sms"] and not cov["FR"]["voice"]
    assert [n["name"] for n in cov["DE"]["networks"]] == ["Telekom", "Vodafone"]
    assert cov["DE"]["technologies"] == ["3g", "4g", "5g"]
    telna = admin.get(f"{API}/old-2").json()
    assert telna["status"] == "inactive" and telna["services"] == ["data"]
    assert telna["plan_types"] == ["data"]

    # Edits here survive a second import, which finds the same ids and adds nothing.
    admin.put(f"{API}/{OLD_ID}/coverage", json={"countries": [{"country_iso2": "DE"}]})
    again = admin.post(f"{API}/legacy/import", params={"apply": "true"}).json()
    assert again["created"] == [] and again["updated"] == ["PCCW Global"]
    assert again["countries_added"] == 2
    s = admin.get(f"{API}/{OLD_ID}").json()
    assert sorted(c["country_iso2"] for c in s["coverage"]) == ["DE", "ES", "FR"]
    third = admin.post(f"{API}/legacy/import", params={"apply": "true"}).json()
    assert third["updated"] == [] and set(third["unchanged"]) == {"PCCW Global", "Telna"}


def test_saved_credentials_never_follow_a_new_address(admin: Session) -> None:
    """Someone who may set up suppliers but not see their secrets can't have a saved password, or
    one kept in the server's .env, sent to a server of their own."""
    sid = _new(admin)["id"]
    url = f"{API}/{sid}/connections"
    cid = admin.put(url, json={"connections": [_connection()]}).json()["connections"][0]["id"]
    role = admin.post(
        "/api/v1/roles",
        json={"name": "Setup only", "permissions": ["suppliers.view", "suppliers.manage"]},
    )
    assert role.status_code == 201, role.text
    r = admin.post(
        "/api/v1/users",
        json={"email": "setup@example.com", "full_name": "Pat", "role_ids": [role.json()["id"]]},
    )
    assert r.status_code == 201, r.text
    pat = sign_in_new_user(admin.client, "setup@example.com", r.json()["temporary_password"])

    def save(s: Session, **changes: Any) -> int:
        form = _connection(id=cid, secret=None, callback_secret=None) | changes
        return int(s.put(url, json={"connections": [form]}).status_code)

    mine = "https://pat.example.net/v2"
    assert save(pat, name="Renamed") == 200  # same address: the saved password stays
    assert save(pat, base_url=mine) == 422
    assert save(pat, token_url="https://pat.example.net/token") == 422
    assert save(pat, base_url="http://api.globetel.example.com/v2") == 422  # no longer encrypted
    assert save(pat, base_url=mine, secret="my-own-password-1234") == 200
    # Credentials in .env are only named here: naming them is for people who may see secrets.
    assert save(pat, secret_env="GLOBETEL_SECRET") == 422
    assert save(pat, id=None, base_url=mine, secret_env="GLOBETEL_SECRET") == 422
    assert save(admin, secret_env="GLOBETEL_SECRET") == 200
    assert save(pat, secret_env="GLOBETEL_SECRET", name="Renamed again") == 200
    assert save(pat, secret_env="GLOBETEL_SECRET", base_url=mine) == 422
    assert save(admin, secret_env="GLOBETEL_SECRET", base_url=mine) == 200
