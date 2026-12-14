"""Roamability calls for a single-country catalogue, previewed before anything is sent
(rajivt 2026-12-14): one location zone per country, then a prepaid package template per plan
on sale there, each with its full payload."""

from __future__ import annotations

from typing import Any

from app.models import CatalogueSupplierZone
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
                                     zone_id="4947", zone_name="Japan_MyCat"))  # fmt: skip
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
