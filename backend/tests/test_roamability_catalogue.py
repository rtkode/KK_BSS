"""Roamability calls for a single-country catalogue, previewed before anything is sent
(rajivt 2026-12-14): one location zone per country, then a prepaid package template per plan
on sale there, each with its full payload."""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select

from app.integrations.suppliers import http as supplier_http
from app.integrations.suppliers.roamability import clear_token_cache
from app.models import CatalogueSupplierPackage, CatalogueSupplierZone, SupplierApiCall
from tests.conftest import Session
from tests.test_partner_rates import _create, _partner, _priced_supplier

API = "/api/v1/catalogues"
PARTNERS = "/api/v1/partners"
GB = 1024**3

COSTS = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate,Supplier Country ID\n"
    "Japan,,,0.02,,,,103\n"
    "India,,,0.01,,,,93\n"
    "United Kingdom,,,0.015,,,,77\n"
)


def _account(admin: Session) -> tuple[str, str]:
    sid = _priced_supplier(admin, COSTS)
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 25})
    r = admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 200, r.text
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"catalogue": "full"}})
    assert r.status_code == 200, r.text
    return pid, sid


def _body(sid: str, **changes: Any) -> dict[str, Any]:
    return {
        "name": "MyCat", "kind": "single", "supplier_id": sid, "countries": ["JP", "IN"],
        "bundles": [
            {"service": "data", "data_amount": 2, "data_unit": "GB", "validity_days": 7,
             "price": 10},
            {"service": "data", "data_amount": 500, "data_unit": "MB", "validity_days": 3,
             "price": 4},
        ],
        **changes,
    }  # fmt: skip


def test_single_country_catalogue_previews_zone_then_package_calls(admin: Session) -> None:
    pid, sid = _account(admin)

    # Before saving: the editor's catalogue as it stands. No reseller id anywhere yet.
    r = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid}, json=_body(sid))
    assert r.status_code == 200, r.text
    out = r.json()
    assert [c["kind"] for c in out["calls"]] == ["zone", "package", "package"] * 2
    assert any("reseller id" in p for p in out["problems"])
    jp_zone, jp_2gb = out["calls"][0], out["calls"][1]
    assert jp_zone["url"].endswith("/zones/location-zones") and jp_zone["method"] == "POST"
    assert jp_zone["body"] == {"name": "Japan_MyCat", "countries": [{"id": 103}],
                               "key1": "MyCat", "resellerId": None}  # fmt: skip
    assert out["calls"][3]["body"]["countries"] == [{"id": 93}]  # India
    assert jp_2gb["body"] == {
        "prePaidPackageTemplateName": "Japan_MyCat - 2GB 7Days", "priority": 1,
        "validityPeriodDays": 7, "locationZoneId": "<zone id from call 1>",
        "destinationZoneId": 1417, "mocSecond": 0, "mtcSecond": 0, "moSmsNumber": 0,
        "mtSmsNumber": 0, "dataByte": 2 * GB, "dataSlices": [], "dailyResetSlices": False,
        "prePaidPackagePrice": 0, "currency": "USD", "key1": "Japan_MyCat_<zone id from call 1>",
        "key2": "<bundle id, given on save>",
    }  # fmt: skip
    assert jp_2gb["depends_on"] == 1
    assert out["calls"][2]["body"]["dataByte"] == 500 * 1024**2

    # Saved, with the partner's own reseller id; the 500 MB plan switched off in India.
    r = admin.put(f"{PARTNERS}/{pid}/suppliers",
                  json={"supplier_ids": [sid], "reseller_ids": {sid: "173090"}})  # fmt: skip
    assert r.status_code == 200, r.text
    c = admin.post(API, params={"tenant_id": pid}, json=_body(sid)).json()
    body = _body(sid)
    body["bundles"] = [b | {"id": x["id"]} for b, x in zip(body["bundles"], c["items"],
                                                            strict=True)]  # fmt: skip
    body["bundles"][1]["area_off"] = ["IN"]
    out = admin.post(f"{API}/supplier-calls/preview", params={"catalogue_id": c["id"]},
                     json=body).json()  # fmt: skip
    assert [x["label"] for x in out["calls"]] == [
        "Create zone Japan_MyCat", "Create package Japan_MyCat - 2GB 7Days",
        "Create package Japan_MyCat - 500MB 3Days", "Create zone India_MyCat",
        "Create package India_MyCat - 2GB 7Days",
    ]  # fmt: skip
    assert out["skipped"] == ["India 500MB 3d: switched off in India"]
    assert out["reseller_id"] == "173090" and out["calls"][0]["body"]["resellerId"] == 173090
    assert out["calls"][1]["body"]["key2"] == c["items"][0]["id"]
    assert not any("reseller id" in p for p in out["problems"])

    # A zone made before: shown as made, and its id used by the package calls.
    app: Any = admin.client.app
    with app.state.database.session() as db:
        db.add(CatalogueSupplierZone(catalogue_id=c["id"], area_key="JP", supplier_id=sid,
                                     zone_id="4947", zone_name="Japan_MyCat",
                                     request={"resellerId": 173090}))  # fmt: skip
        db.commit()
    out = admin.post(f"{API}/supplier-calls/preview", params={"catalogue_id": c["id"]},
                     json=body).json()  # fmt: skip
    assert out["calls"][0]["existing_id"] == "4947"
    pkg = out["calls"][1]
    assert pkg["body"]["locationZoneId"] == 4947 and pkg["depends_on"] is None
    assert pkg["body"]["key1"] == "Japan_MyCat_4947"


def test_full_service_bundle_sends_voice_and_sms(admin: Session) -> None:
    pid, sid = _account(admin)
    bundle = {"service": "full", "data_amount": 1, "data_unit": "GB", "validity_days": 30,
              "voice_minutes": 100, "sms_count": 50, "price": 20}  # fmt: skip
    out = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                     json=_body(sid, countries=["JP"], bundles=[bundle])).json()  # fmt: skip
    pkg = out["calls"][1]["body"]
    assert (pkg["mocSecond"], pkg["mtcSecond"], pkg["moSmsNumber"]) == (6000, 0, 50)


def test_only_single_country_catalogues(admin: Session) -> None:
    pid, sid = _account(admin)
    r = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                   json=_body(sid, kind="regional"))  # fmt: skip
    assert r.status_code == 422 and "single-country" in r.text


def test_calls_go_to_the_suppliers_roamability_connection(admin: Session) -> None:
    sid = _priced_supplier(admin, COSTS, name="Roamability", code="ROAM")
    r = admin.put(f"/api/v1/suppliers/{sid}/connections", json={"connections": [{
        "name": "Roamability API", "purpose": "provisioning", "environment": "production",
        "protocol": "rest", "base_url": "https://roam.example.com/portal/", "auth_type": "token",
        "username": "kk", "secret": "Secret-Passw0rd!", "adapter": "roamability",
        "settings": {"reseller_id": "173074"},
    }]})  # fmt: skip
    assert r.status_code == 200, r.text
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 25})
    admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"catalogue": "full"}})
    out = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                     json=_body(sid, countries=["JP"])).json()  # fmt: skip
    assert out["connection"] == "Roamability API" and out["problems"] == []
    assert out["calls"][0]["url"] == "https://roam.example.com/portal/zones/location-zones"
    assert out["calls"][1]["url"] == "https://roam.example.com/portal/pre-paid-packages/templates"
    # No reseller id of the partner's own: the supplier's.
    assert out["calls"][0]["body"]["resellerId"] == 173074


# ---------------------------------------------------------------- calls made on save


class _Roam:
    """Roamability answering zone and package template calls."""

    def __init__(self, fail_package: str | None = None) -> None:
        self.bodies: list[tuple[str, dict[str, Any]]] = []
        self.next_id = 4947
        self.fail_package = fail_package

    def __call__(self, req: httpx.Request) -> httpx.Response:
        path = req.url.path
        if path == "/auth":
            return httpx.Response(200, json={"jwt": "a.b.c"})
        assert req.headers["authorization"] == "Bearer a.b.c"
        body = json.loads(req.content)
        self.bodies.append((path, body))
        self.next_id += 10
        if path == "/portal/zones/location-zones":
            answer = {"id": self.next_id, "name": body["name"], "key1": ""}
            return httpx.Response(200, json=answer | {"resellerId": body["resellerId"]})
        if path == "/portal/pre-paid-packages/templates":
            if self.fail_package and self.fail_package in body["prePaidPackageTemplateName"]:
                return httpx.Response(400, json={"message": "Zone not allowed"})
            return httpx.Response(200, json={"id": self.next_id, "name": "x"})
        return httpx.Response(404, json={"message": path})


@pytest.fixture
def fake() -> Iterator[_Roam]:
    f = _Roam()
    clear_token_cache()
    supplier_http.transport_override = httpx.MockTransport(f)
    yield f
    supplier_http.transport_override = None
    clear_token_cache()


def _roam_account(admin: Session) -> tuple[str, str]:
    sid = _priced_supplier(admin, COSTS, name="Roamability", code="ROAM")
    r = admin.put(f"/api/v1/suppliers/{sid}/connections", json={"connections": [{
        "name": "Roamability API", "purpose": "provisioning", "environment": "production",
        "protocol": "rest", "base_url": "https://roam.example.com/portal", "auth_type": "token",
        "token_url": "https://roam.example.com/auth", "username": "kk",
        "secret": "Secret-Passw0rd!", "adapter": "roamability",
        "settings": {"reseller_id": "173074"},
    }]})  # fmt: skip
    assert r.status_code == 200, r.text
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 25})
    admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"catalogue": "full"}})
    return pid, sid


def test_saving_makes_zones_then_packages_and_keeps_their_ids(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    r = admin.post(API, params={"tenant_id": pid}, json=_body(sid))
    assert r.status_code == 201, r.text
    c = r.json()
    run = c["supplier_calls"]
    assert run["ran"] and [x["status"] for x in run["calls"]] == ["made"] * 6
    jp_zone, jp_pkg = run["calls"][0], run["calls"][1]
    assert jp_zone["saved_id"] == "4957" and jp_zone["response"]["name"] == "Japan_MyCat"
    assert jp_pkg["body"]["locationZoneId"] == 4957
    assert jp_pkg["body"]["key1"] == "Japan_MyCat_4957"
    assert jp_pkg["body"]["key2"] == c["items"][0]["id"]
    # What went to the supplier, in order.
    sent = [(p.rsplit("/", 1)[-1], b.get("name") or b["prePaidPackageTemplateName"])
            for p, b in fake.bodies]  # fmt: skip
    assert sent == [
        ("location-zones", "Japan_MyCat"), ("templates", "Japan_MyCat - 2GB 7Days"),
        ("templates", "Japan_MyCat - 500MB 3Days"), ("location-zones", "India_MyCat"),
        ("templates", "India_MyCat - 2GB 7Days"), ("templates", "India_MyCat - 500MB 3Days"),
    ]  # fmt: skip
    assert fake.bodies[0][1]["resellerId"] == 173074

    app: Any = admin.client.app
    with app.state.database.session() as db:
        zones = {z.area_key: z.zone_id for z in db.scalars(select(CatalogueSupplierZone))}
        pkgs = db.scalars(select(CatalogueSupplierPackage)).all()
        logged = db.scalar(select(func.count()).select_from(SupplierApiCall)
                           .where(SupplierApiCall.source == "catalogue"))  # fmt: skip
    assert zones == {"JP": "4957", "IN": "4987"} and len(pkgs) == 4 and logged == 6

    # Saving again makes only what's new: a country added.
    body = _body(sid, countries=["JP", "IN", "GB"])
    body["bundles"] = [b | {"id": x["id"]} for b, x in zip(body["bundles"], c["items"],
                                                            strict=True)]  # fmt: skip
    fake.bodies.clear()
    run = admin.put(f"{API}/{c['id']}", json=body).json()["supplier_calls"]
    assert [x["status"] for x in run["calls"]] == ["exists"] * 6 + ["made"] * 3
    assert [b.get("name", "pkg") for _, b in fake.bodies] == [
        "United Kingdom_MyCat", "pkg", "pkg"]  # fmt: skip


def test_a_failed_call_is_shown_and_saving_again_carries_on(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    fake.fail_package = "India_MyCat - 2GB"
    body = _body(sid)
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    calls = c["supplier_calls"]["calls"]
    assert [x["status"] for x in calls] == ["made", "made", "made", "made", "failed", "made"]
    bad = calls[4]
    assert bad["http_status"] == 400 and "Zone not allowed" in bad["error"]
    assert bad["saved_id"] is None and bad["response"] == {"message": "Zone not allowed"}

    fake.fail_package = None
    body["bundles"] = [b | {"id": x["id"]} for b, x in zip(body["bundles"], c["items"],
                                                            strict=True)]  # fmt: skip
    calls = admin.put(f"{API}/{c['id']}", json=body).json()["supplier_calls"]["calls"]
    assert [x["status"] for x in calls] == ["exists"] * 4 + ["made", "exists"]


def test_no_calls_without_a_roamability_connection(admin: Session) -> None:
    pid, sid = _account(admin)
    c = admin.post(API, params={"tenant_id": pid}, json=_body(sid)).json()
    assert c["supplier_calls"] is None


def test_one_zone_per_country_reused_by_other_catalogues(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    first = admin.post(API, params={"tenant_id": pid},
                       json=_body(sid, countries=["JP"])).json()  # fmt: skip
    assert first["supplier_calls"]["calls"][0]["saved_id"] == "4957"
    zones = admin.get(f"{API}/supplier-zones", params={"tenant_id": pid, "supplier_id": sid})
    assert zones.json() == [{"country": "JP", "zone_id": "4957", "zone_name": "Japan_MyCat"}]

    # Another catalogue with Japan and India: Japan's zone is reused (only packages), India's
    # zone is made.
    fake.bodies.clear()
    body = _body(sid, name="Asia Trip", countries=["JP", "IN"])
    preview = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                         json=body).json()["calls"]  # fmt: skip
    assert preview[0]["existing_id"] == "4957" and preview[0]["shared_from"] == "Japan_MyCat"
    assert preview[1]["body"]["locationZoneId"] == 4957 and preview[1]["depends_on"] is None
    run = admin.post(API, params={"tenant_id": pid}, json=body).json()["supplier_calls"]
    assert [x["status"] for x in run["calls"]] == ["exists", "made", "made"] + ["made"] * 3
    assert run["calls"][1]["body"]["key1"] == "Japan_Asia Trip_4957"
    assert [p.rsplit("/", 1)[-1] for p, _ in fake.bodies] == [
        "templates", "templates", "location-zones", "templates", "templates"]  # fmt: skip
    countries = [z["country"] for z in admin.get(
        f"{API}/supplier-zones", params={"tenant_id": pid, "supplier_id": sid}).json()]  # fmt: skip
    assert countries == ["IN", "JP"]

    # Under another reseller id the zones aren't shared.
    admin.put(f"{PARTNERS}/{pid}/suppliers",
              json={"supplier_ids": [sid], "reseller_ids": {sid: "999001"}})  # fmt: skip
    zones = admin.get(f"{API}/supplier-zones", params={"tenant_id": pid, "supplier_id": sid})
    assert zones.json() == []


def test_saving_again_keeps_showing_the_reused_zone(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    admin.post(API, params={"tenant_id": pid}, json=_body(sid, countries=["JP"]))
    body = _body(sid, name="Asia Trip", countries=["JP"])
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    body["bundles"] = [b | {"id": x["id"]} for b, x in zip(body["bundles"], c["items"],
                                                            strict=True)]  # fmt: skip
    first = admin.put(f"{API}/{c['id']}", json=body).json()["supplier_calls"]["calls"][0]
    assert (first["status"], first["shared_from"], first["saved_id"]) == (
        "exists", "Japan_MyCat", "4957")  # fmt: skip


# ---------------------------------------------------------------- zones from the rate card


def test_rate_card_lists_and_remakes_a_countrys_zone(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    url = f"{PARTNERS}/{pid}/supplier-zones"
    [sup] = admin.get(url).json()
    assert sup["reseller_id"] == "173074" and sup["problems"] == []
    assert [(c["iso2"], c["supplier_ref"], c["zone_id"]) for c in sup["countries"]] == [
        ("IN", "93", None), ("JP", "103", None), ("GB", "77", None)]  # fmt: skip

    first = admin.post(API, params={"tenant_id": pid}, json=_body(sid, countries=["JP"])).json()
    jp = {c["iso2"]: c for c in admin.get(url).json()[0]["countries"]}["JP"]
    assert (jp["zone_id"], jp["zone_name"]) == ("4957", "Japan_MyCat")

    # Made again with a name given here: it replaces Japan's zone.
    fake.bodies.clear()
    want = {"supplier_id": sid, "countries": [{"iso2": "JP", "name": "Japan_KK"}]}
    [r] = admin.post(url, json=want).json()
    assert (r["status"], r["previous_zone_id"], r["zone_id"]) == ("made", "4957", "4987")
    assert fake.bodies == [
        (
            "/portal/zones/location-zones",
            {
                "name": "Japan_KK",
                "countries": [{"id": 103}],
                "key1": "Japan_KK",
                "resellerId": 173074,
            },
        )
    ]
    jp = {c["iso2"]: c for c in admin.get(url).json()[0]["countries"]}["JP"]
    assert (jp["zone_id"], jp["zone_name"]) == ("4987", "Japan_KK")

    # A new catalogue uses the new zone; the first one, saved again, moves to it too (its
    # packages already made stay as they are).
    body = _body(sid, name="Asia Trip", countries=["JP"])
    calls = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                       json=body).json()["calls"]  # fmt: skip
    assert (calls[0]["existing_id"], calls[0]["shared_from"]) == ("4987", "Japan_KK")
    again = _body(sid, countries=["JP"])
    again["bundles"] = [b | {"id": x["id"]} for b, x in zip(again["bundles"], first["items"],
                                                             strict=True)]  # fmt: skip
    run = admin.put(f"{API}/{first['id']}", json=again).json()["supplier_calls"]["calls"]
    assert (run[0]["status"], run[0]["saved_id"]) == ("exists", "4987")
    app: Any = admin.client.app
    with app.state.database.session() as db:
        link = db.scalar(select(CatalogueSupplierZone).where(
            CatalogueSupplierZone.catalogue_id == first["id"]))  # fmt: skip
        assert link is not None and link.zone_id == "4987"


def test_rate_card_zones_follow_the_reseller_id(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    url = f"{PARTNERS}/{pid}/supplier-zones"
    admin.post(API, params={"tenant_id": pid}, json=_body(sid, countries=["JP"]))
    admin.put(f"{PARTNERS}/{pid}/suppliers",
              json={"supplier_ids": [sid], "reseller_ids": {sid: "999001"}})  # fmt: skip
    [sup] = admin.get(url).json()
    assert sup["reseller_id"] == "999001" and {c["zone_id"] for c in sup["countries"]} == {None}

    fake.bodies.clear()
    want = [{"iso2": c["iso2"], "name": f"{c['name']}_KK"} for c in sup["countries"]]
    out = admin.post(url, json={"supplier_id": sid, "countries": want}).json()
    assert [r["status"] for r in out] == ["made"] * 3
    assert {b["resellerId"] for _, b in fake.bodies} == {999001}
    assert {c["zone_name"] for c in admin.get(url).json()[0]["countries"]} == {
        "India_KK", "Japan_KK", "United Kingdom_KK"}  # fmt: skip


def test_rate_card_zone_needs_a_country_the_supplier_prices(admin: Session, fake: _Roam) -> None:
    pid, sid = _roam_account(admin)
    [r] = admin.post(f"{PARTNERS}/{pid}/supplier-zones", json={
        "supplier_id": sid, "countries": [{"iso2": "FR", "name": "France"}]}).json()  # fmt: skip
    assert r["status"] == "skipped" and "doesn't price" in r["error"] and fake.bodies == []
