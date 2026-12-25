"""SIM service providers (S2P): profiles with several suppliers and one supplier per country,
SIMs with one ICCID per supplier, partners getting one profile, and network providers per
country on rate cards."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session, make_suppliers_active
from tests.test_inventory import _supplier, _upload, iccid
from tests.test_partners import API as PARTNERS
from tests.test_partners import _start

API = "/api/v1/s2p"
INV = "/api/v1/inventory"
GEO = "/api/v1/geo"

S2P = {
    "name": "Roam Freely", "code": "roamfree", "legal_name": "Roam Freely Pte Ltd",
    "country_iso2": "SG", "email": "ops@roamfree.example.com", "contact_name": "Mia Tan",
    "services": ["data"], "sim_types": ["esim", "psim"], "currency": "USD",
    "contract_start": "2026-01-01", "contract_end": "2027-12-31",
}  # fmt: skip


def _setup(admin: Session) -> tuple[dict[str, Any], str, str, str]:
    """An S2P with one profile using two suppliers: A for India and UAE, B for Australia."""
    a = _supplier(admin)
    b = _supplier(admin, name="Southern Cross", code="SCROSS", short_name="SCross", aliases=[])
    for sid, iso in ((a, ["IN", "AE"]), (b, ["AU", "AE"])):
        cov = {"countries": [{"country_iso2": c} for c in iso]}
        assert admin.put(f"/api/v1/suppliers/{sid}/coverage", json=cov).status_code == 200
    r = admin.post(API, json=S2P)
    assert r.status_code == 201, r.text
    s2p = r.json()
    assert s2p["code"] == "ROAMFREE" and s2p["contact_name"] == "Mia Tan"
    r = admin.post(f"{API}/{s2p['id']}/profiles", json={"name": "Asia + Oceania"})
    assert r.status_code == 201, r.text
    prof = r.json()["profiles"][0]
    assert prof["code"] == "ROAMFREE_P1" and not prof["ready"]
    # A supplier can't be given a country outside its own coverage.
    wrong = {"suppliers": [{"supplier_id": b, "countries": ["IN"]}]}
    r = admin.put(f"{API}/{s2p['id']}/profiles/{prof['id']}/services", json=wrong)
    assert r.status_code == 422 and "Southern Cross: IN" in r.text
    body = {"suppliers": [{"supplier_id": a, "countries": ["IN", "AE"]},
                          {"supplier_id": b, "countries": ["AU"]}]}  # fmt: skip
    r = admin.put(f"{API}/{s2p['id']}/profiles/{prof['id']}/services", json=body)
    assert r.status_code == 200, r.text
    return r.json(), prof["id"], a, b


def test_profile_suppliers_and_countries(admin: Session) -> None:
    s2p, pid, a, b = _setup(admin)
    prof = s2p["profiles"][0]
    assert prof["ready"] and prof["countries"] == 3
    assert [(p["slot"], p["supplier_id"], p["countries"]) for p in prof["suppliers"]] == [
        (1, a, ["AE", "IN"]), (2, b, ["AU"])]  # fmt: skip

    # A country can have only one supplier in a profile.
    clash = {"suppliers": [{"supplier_id": a, "countries": ["IN"]},
                           {"supplier_id": b, "countries": ["IN", "AU"]}]}  # fmt: skip
    r = admin.put(f"{API}/{s2p['id']}/profiles/{pid}/services", json=clash)
    assert r.status_code == 422 and "IN" in r.text

    # The profile is a supplier of its own: coverage is the countries it was given, and it has
    # rate cards like any supplier. The S2P itself is not in the supplier list.
    listed = {s["id"]: s for s in admin.get("/api/v1/suppliers").json()}
    assert s2p["id"] not in listed
    assert listed[pid]["kind"] == "s2p_profile" and listed[pid]["parent_name"] == "Roam Freely"
    assert listed[pid]["countries"] == 3
    # ...but it is changed only from the S2P pages.
    assert admin.post(f"/api/v1/suppliers/{pid}/status", json={"status": "active"}).json()[
        "detail"] == "managed_by_s2p"  # fmt: skip

    # Activating the S2P activates its ready profiles.
    r = admin.post(f"{API}/{s2p['id']}/status", json={"status": "active"})
    assert r.status_code == 200, r.text
    assert r.json()["profiles"][0]["status"] == "active"


def test_sims_carry_one_iccid_per_supplier(admin: Session) -> None:
    s2p, pid, a, b = _setup(admin)
    opts = {s["id"]: s for s in admin.get(f"{INV}/options").json()["suppliers"]}
    assert opts[pid]["slots"] == ["Globetel Networks", "Southern Cross"]
    assert s2p["id"] not in opts

    rows = [f"{iccid(i)},{iccid(i, '89610123456789')},D" for i in range(1, 4)]
    good = "ICCID1,ICCID2,Service Type\n" + "\n".join(rows) + "\n"
    pre = _upload(admin, pid, good).json()
    assert (pre["new"], pre["error_rows"]) == (3, 0), pre["errors"]
    assert pre["preview"][0]["iccids"] == [iccid(1, "89610123456789")]

    # Each supplier's ICCID is needed; supplier-named columns are understood too.
    missing = "ICCID,Service Type\n" + f"{iccid(9)},D\n"
    bad = _upload(admin, pid, missing).json()
    assert "No ICCID for Southern Cross" in bad["errors"][0]["messages"][0]
    named = f"Globetel ICCID,SCross ICCID,Service Type\n{iccid(7)},{iccid(7, '89610123456789')},D\n"
    assert _upload(admin, pid, named).json()["new"] == 1

    assert _upload(admin, pid, good, apply=True).status_code == 200
    # Any of the ICCIDs finds the SIM, which lists all of them.
    sim = admin.get(f"{INV}/sims/by-iccid/{iccid(2, '89610123456789')}").json()
    assert sim["iccid"] == iccid(2)
    assert [(x["slot"], x["supplier_id"]) for x in sim["iccids"]] == [(1, a), (2, b)]
    found = admin.get(f"{INV}/sims", params={"q": iccid(3, "89610123456789")}).json()
    assert found["total"] == 1

    # An ICCID can't be on two SIMs.
    again = f"ICCID1,ICCID2,Service Type\n{iccid(5)},{iccid(1, '89610123456789')},D\n"
    assert "already on another SIM" in str(_upload(admin, pid, again).json()["errors"])

    # Adding one by hand needs every supplier's ICCID.
    one = {"iccid": iccid(20), "supplier_id": pid, "form_factor": "esim", "service_type": "D"}
    assert admin.post(f"{INV}/sims", json=one).status_code == 422
    both = {
        "more_iccids": [iccid(20, "89610123456789")],
        "slot_imsis": ["260036615600020", "454006361760020"],
    }
    r = admin.post(f"{INV}/sims", json=one | both)
    assert r.status_code == 201, r.text
    assert r.json()["imsi"] == "260036615600020"
    assert [x["imsis"] for x in r.json()["iccids"]] == [["260036615600020"], ["454006361760020"]]

    # Once a profile has SIMs its suppliers are fixed, but countries can move.
    body = {"suppliers": [{"supplier_id": b, "countries": ["AU"]}]}
    r = admin.put(f"{API}/{s2p['id']}/profiles/{pid}/services", json=body)
    assert r.status_code == 409 and r.json()["detail"] == "profile_has_sims"
    body = {"suppliers": [{"supplier_id": a, "countries": ["IN"]},
                          {"supplier_id": b, "countries": ["AU", "AE"]}]}  # fmt: skip
    assert admin.put(f"{API}/{s2p['id']}/profiles/{pid}/services", json=body).status_code == 200
    assert admin.delete(f"{API}/{s2p['id']}/profiles/{pid}").status_code == 409


def test_partner_gets_one_profile_per_s2p(admin: Session) -> None:
    s2p, pid, _, _ = _setup(admin)
    r = admin.post(f"{API}/{s2p['id']}/profiles", json={"name": "Europe"})
    p2 = r.json()["profiles"][1]["id"]
    # Only active suppliers are offered, and a profile only while its S2P is active.
    make_suppliers_active(admin, pid, p2)
    assert pid not in {c["id"] for c in _start(admin, "Early", "EARLY")["suppliers"]}
    make_suppliers_active(admin, s2p["id"])
    p = _start(admin, "Roamly", "ROAMLY")
    choices = {c["id"]: c for c in p["suppliers"]}
    assert s2p["id"] not in choices
    assert choices[pid]["parent_name"] == "Roam Freely" and choices[pid]["kind"] == "s2p_profile"
    both = admin.put(f"{PARTNERS}/{p['id']}/suppliers", json={"supplier_ids": [pid, p2]})
    assert both.status_code == 422
    one = admin.put(f"{PARTNERS}/{p['id']}/suppliers", json={"supplier_ids": [pid]})
    assert one.status_code == 200, one.text


def test_network_providers_per_country(admin: Session) -> None:
    jio = {n["name"] for n in admin.get(f"{GEO}/networks", params={"country": "IN"}).json()}
    assert {"Jio", "Airtel"} <= jio
    r = admin.post(f"{GEO}/networks", json={"country_iso2": "IN", "name": "Jio"})
    assert r.status_code == 409
    r = admin.post(
        f"{GEO}/networks",
        json={"country_iso2": "NP", "name": " Ncell ", "mccmnc": ["42902"], "technologies": ["4G"]},
    )
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "Ncell"
    assert (
        admin.post(
            f"{GEO}/networks", json={"country_iso2": "NP", "name": "X", "mccmnc": ["12"]}
        ).status_code
        == 422
    )


def test_profile_rates_only_for_its_countries(admin: Session) -> None:
    _, pid, _, _ = _setup(admin)
    card = {"mode": "partial", "effective_from": "2026-01-01", "currency": "USD",
            "publish": True, "confirm_live": True}  # fmt: skip
    line = {"network": "", "mccmnc": "", "data_per_mb": 0.01}
    r = admin.post(f"/api/v1/suppliers/{pid}/rate-cards",
                   json=card | {"lines": [line | {"country_iso2": "FR"}]})  # fmt: skip
    assert r.status_code == 422 and "Not served: FR" in r.text
    ok = card | {"lines": [line | {"country_iso2": c} for c in ("IN", "AE", "AU")]}
    r = admin.post(f"/api/v1/suppliers/{pid}/rate-cards", json=ok)
    assert r.status_code == 201, r.text
    # The rate card overview has the profile (as a profile); the comparison is suppliers only.
    over = {x["id"]: x for x in admin.get("/api/v1/suppliers/rates/overview").json()}
    assert over[pid]["kind"] == "s2p_profile" and over[pid]["parent_name"] == "Roam Freely"
    assert over[pid]["countries"] == 3 and over[pid]["current"]["version"] == 1
    assert over[pid]["ranges"]["data_per_mb"] == {"low": 0.01, "high": 0.01}
    cmp = admin.get("/api/v1/suppliers/rates/compare").json()
    assert pid not in {x["id"] for x in cmp["suppliers"]}
    csv = (
        "Country,Data/MB,Effective Date,Supplier Country ID\n"
        "India,0.02,2026-02-01,IN-1\nFrance,0.02,2026-02-01,FR-1\n"
    )
    files = {"file": ("r.csv", csv.encode())}
    r = admin.post(
        f"/api/v1/suppliers/{pid}/rate-cards/import", files=files, data={"mode": "partial"}
    )
    pre = r.json()
    assert [e["country"] for e in pre["errors"]] == ["France"]


def test_generated_file_with_iccids_and_imsis_per_supplier(admin: Session) -> None:
    _, pid, a, b = _setup(admin)
    head = "var_out:ICCID_S1/ICCID_S2/IMSI1_S2/IMSI2_S2/IMSI3_S1/IMSI4_S1/IMSI5_S1\n"
    rows = [
        f"{iccid(i)} {iccid(i, '89610123456789')} 45400636176{i:04d} 42503301052{i:04d} "
        f"26003661560{i:04d} 26006602038{i:04d} 31084013273{i:04d}"
        for i in range(1, 4)
    ]
    text = head + "\n".join(rows) + "\n"
    pre = _upload(admin, pid, text, filename="MergedData_P2_10K.out", service_type="D").json()
    assert (pre["new"], pre["error_rows"]) == (3, 0), pre["errors"]
    r = _upload(admin, pid, text, filename="MergedData_P2_10K.out", service_type="D", apply=True)
    assert r.status_code == 200, r.text

    sim = admin.get(f"{INV}/sims/by-iccid/{iccid(2)}").json()
    assert sim["imsi"] == "260036615600002" and sim["imsi3"] == "310840132730002"
    assert sim["s2p_name"] == "Roam Freely"
    assert [(x["slot"], x["supplier_id"], x["imsis"]) for x in sim["iccids"]] == [
        (1, a, ["260036615600002", "260066020380002", "310840132730002"]),
        (2, b, ["454006361760002", "425033010520002"])]  # fmt: skip

    # The list marks S2P SIMs, carries every ICCID, and can show them apart from the rest.
    page = admin.get(f"{INV}/sims", params={"source": "s2p"}).json()
    assert page["total"] == 3 and len(page["items"][0]["iccids"]) == 2
    assert admin.get(f"{INV}/sims", params={"source": "direct"}).json()["total"] == 0
    assert admin.get(f"{INV}/summary").json()["by_source"]["s2p"] == {"available": 3}

    # A file with a 3rd supplier's ICCID doesn't fit a two-supplier profile.
    bad = (
        head.replace("IMSI5_S1", "ICCID_S3")
        + rows[0].rsplit(" ", 1)[0]
        + f" {iccid(9, '89440123456789')}\n"
    )
    err = _upload(admin, pid, bad, service_type="D").json()
    assert "this profile has 2 suppliers" in str(err["errors"])
