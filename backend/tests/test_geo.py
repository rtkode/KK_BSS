"""Master data: country master, regions and the import from the old system (tele2)."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.instance import DatabaseConfig
from app.main import create_app
from tests.conftest import Session, complete_first_login, db_config, make_settings, reset_database
from tests.test_network import partner_with_admin

API = "/api/v1/geo"


def _country_form(c: dict[str, Any], **changes: Any) -> dict[str, Any]:
    keys = ("name", "official_name", "capital", "continent", "subregion", "latitude",
            "longitude", "calling_codes", "currencies", "timezones", "mcc_codes", "is_active",
            "is_popular", "notes")  # fmt: skip
    return {k: c[k] for k in keys} | changes


def test_reference_countries_and_regions_are_seeded(admin: Session) -> None:
    countries = admin.get(f"{API}/countries").json()
    assert len(countries) == 250
    de = admin.get(f"{API}/countries/de").json()
    assert (de["iso3"], de["numeric_code"], de["continent"]) == ("DEU", "276", "Europe")
    assert de["calling_codes"] == ["+49"] and de["currencies"][0]["code"] == "EUR"
    assert de["timezones"][0] == "Europe/Berlin"
    assert de["timezone_info"][0]["utc_offset"] in ("+01:00", "+02:00")
    assert de["bbox"] and de["latitude"] and "FR" in de["borders"]
    region_codes = {r["code"] for r in de["regions"]}
    assert {"GLOBAL", "EUROPE", "EU"} <= region_codes

    regions = {r["code"]: r for r in admin.get(f"{API}/regions").json()}
    assert len(regions["EU"]["countries"]) == 27
    assert regions["EUROPE"]["translations"]["es"] == "Europa"
    assert "AQ" not in regions["GLOBAL"]["countries"]
    # Antarctica is kept but not for sale.
    assert admin.get(f"{API}/countries/AQ").json()["is_active"] is False


def test_menu_has_master_data(admin: Session) -> None:
    menu = {m["label"]: m for m in admin.get("/api/v1/menu").json()}
    assert [p["route_path"] for p in menu["Master data"]["pages"]] == [
        "/master-data/countries",
        "/master-data/regions",
        "/master-data/payment-gateways",
        "/master-data/destination-rates",
    ]


def test_edit_country(admin: Session) -> None:
    fr = admin.get(f"{API}/countries/FR").json()
    asia = next(r for r in admin.get(f"{API}/regions").json() if r["code"] == "ASIA")
    form = _country_form(
        fr, is_popular=True, mcc_codes=["208"], calling_codes=["33"],
        timezones=["Europe/Paris"], region_ids=[*fr["region_ids"], asia["id"]], notes=" Hi ",
    )  # fmt: skip
    r = admin.put(f"{API}/countries/fr", json=form)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["is_popular"] and out["mcc_codes"] == ["208"] and out["calling_codes"] == ["+33"]
    assert out["notes"] == "Hi" and "ASIA" in {x["code"] for x in out["regions"]}
    assert (
        "FR"
        in next(x for x in admin.get(f"{API}/regions").json() if x["code"] == "ASIA")["countries"]
    )

    bad = [
        {"timezones": ["Mars/Olympus"]},
        {"mcc_codes": ["20"]},
        {"calling_codes": ["+1a"]},
        {"currencies": [{"code": "EURO"}]},
    ]
    for change in bad:
        assert admin.put(f"{API}/countries/FR", json=_country_form(fr, **change)).status_code == 422

    logs = admin.get("/api/v1/audit-logs", params={"action": "geo."}).json()["items"]
    assert logs[0]["action"] == "geo.country_updated"


def test_create_country_and_regions(admin: Session) -> None:
    de = admin.get(f"{API}/countries/DE").json()
    new = _country_form(de, name="Testland", continent="Europe", timezones=["UTC"]) | {
        "iso2": "QZ", "iso3": "QZZ",
    }  # fmt: skip
    new["timezones"] = ["Europe/Berlin"]
    assert admin.post(f"{API}/countries", json=new).status_code == 201
    assert admin.post(f"{API}/countries", json=new).status_code == 409

    r = admin.post(
        f"{API}/regions",
        json={"code": "dach plus", "name": "DACH", "translations": {"es": "DACH", "xx": ""},
              "countries": ["de", "AT", "CH", "QZ"], "icon": "map", "color": "#112233"},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    region = r.json()
    assert region["code"] == "DACH_PLUS" and region["countries"] == ["AT", "CH", "DE", "QZ"]
    assert region["translations"] == {"es": "DACH"}

    upd = {**region, "countries": ["DE"], "name": "Germany only"}
    r = admin.put(f"{API}/regions/{region['id']}", json=upd)
    assert r.status_code == 200 and r.json()["countries"] == ["DE"]
    assert admin.put(f"{API}/regions/{region['id']}", json={**upd, "code": "EU"}).status_code == 409
    assert (
        admin.put(f"{API}/regions/{region['id']}", json={**upd, "countries": ["ZZ"]}).status_code
        == 422
    )
    assert admin.delete(f"{API}/regions/{region['id']}").status_code == 204
    assert region["id"] not in {x["id"] for x in admin.get(f"{API}/regions").json()}


def test_partners_can_view_but_not_change(admin: Session) -> None:
    _, acme = partner_with_admin(admin, "Acme")
    assert len(acme.get(f"{API}/countries").json()) == 250
    assert acme.get(f"{API}/regions").status_code == 200
    menu = {m["label"] for m in acme.get("/api/v1/menu").json()}
    assert "Master data" in menu
    fr = acme.get(f"{API}/countries/FR").json()
    assert acme.put(f"{API}/countries/FR", json=_country_form(fr)).status_code == 403
    assert acme.post(f"{API}/legacy/import").status_code == 403


def test_legacy_not_configured(admin: Session) -> None:
    assert admin.get(f"{API}/legacy").json()["configured"] is False
    assert admin.post(f"{API}/legacy/import").status_code == 409


# ---------------------------------------------------------------- import from tele2

LEGACY_SCHEMA = [
    "CREATE TABLE continents (id VARCHAR(36) PRIMARY KEY, name VARCHAR(100), code VARCHAR(10))",
    """CREATE TABLE countries (id VARCHAR(36) PRIMARY KEY, name VARCHAR(150), code VARCHAR(10),
       iso_code VARCHAR(10), continent_id VARCHAR(36), dialling_code VARCHAR(20),
       currency VARCHAR(20), status VARCHAR(20))""",
    """CREATE TABLE areas (id VARCHAR(36) PRIMARY KEY, name VARCHAR(100), code VARCHAR(20),
       description TEXT, display_order INT, is_active TINYINT(1))""",
    "CREATE TABLE destinations_new (id VARCHAR(36) PRIMARY KEY, country_id VARCHAR(36))",
    """CREATE TABLE destination_areas (id VARCHAR(36) PRIMARY KEY, destination_id VARCHAR(36),
       area_id VARCHAR(36))""",
    """CREATE TABLE mcc_master (id VARCHAR(36) PRIMARY KEY, mcc VARCHAR(10), country_id
       VARCHAR(36), iso VARCHAR(5), is_active TINYINT(1))""",
    "INSERT INTO continents VALUES ('k1', 'Europe', 'EU')",
    """INSERT INTO countries VALUES
       ('c-de', 'Germany', 'DE', 'DEU', 'k1', '49', 'EUR', 'active'),
       ('c-fr', 'France', 'FR', NULL, 'k1', '33', 'EUR', 'inactive'),
       ('c-uk', 'United Kingdom of Great Britain', 'XX', NULL, 'k1', '44', 'GBP', 'active'),
       ('c-zz', 'Atlantis', 'ZZ', 'ZZZ', 'k1', '999', NULL, 'active')""",
    """INSERT INTO areas VALUES ('a1', 'Europe', 'europe', NULL, 1, 1),
       ('a2', 'Euro Saver', NULL, 'Cheap EU bundle', 2, 1)""",
    "INSERT INTO destinations_new VALUES ('d1', 'c-de'), ('d2', 'c-fr'), ('d3', 'c-uk')",
    """INSERT INTO destination_areas VALUES ('x1', 'd1', 'a2'), ('x2', 'd2', 'a2'),
       ('x3', 'd3', 'a1')""",
    """INSERT INTO mcc_master VALUES ('m1', '262', 'c-de', 'DE', 1), ('m2', '234', NULL, 'GB', 1),
       ('m3', '235', NULL, 'GB', 1)""",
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

    r = admin.post(f"{API}/legacy/import")
    assert r.status_code == 200, r.text
    preview = r.json()
    assert preview["applied"] is False
    assert preview["countries_matched"] == 3 and preview["countries_unmatched"] == ["Atlantis"]
    assert preview["countries_switched_off"] == ["FR"]
    assert preview["regions_created"] == ["Euro Saver"] and preview["regions_updated"] == ["Europe"]
    assert preview["tables"]["areas"] == 2
    # A preview changes nothing.
    assert admin.get(f"{API}/countries/FR").json()["is_active"] is True

    done = admin.post(f"{API}/legacy/import", params={"apply": "true"}).json()
    assert done["applied"] is True
    fr = admin.get(f"{API}/countries/FR").json()
    assert fr["is_active"] is False and fr["legacy_id"] == "c-fr"
    assert admin.get(f"{API}/countries/DE").json()["mcc_codes"] == ["262"]
    assert admin.get(f"{API}/countries/GB").json()["mcc_codes"] == ["234", "235"]
    regions = {r["code"]: r for r in admin.get(f"{API}/regions").json()}
    assert regions["EURO_SAVER"]["countries"] == ["DE", "FR"]
    assert regions["EURO_SAVER"]["legacy_id"] == "a2"
    assert regions["EUROPE"]["legacy_id"] == "a1" and "GB" in regions["EUROPE"]["countries"]

    # Running it again finds the same rows by their old ids and changes nothing more.
    again = admin.post(f"{API}/legacy/import", params={"apply": "true"}).json()
    assert again["regions_created"] == [] and again["region_countries_added"] == 0
    assert again["mcc_countries"] == 0
