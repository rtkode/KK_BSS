"""Suppliers & Inventory > SIM inventory: loading suppliers' files, stock levels, SIM changes,
protected codes, downloads and the tele2 import."""

from __future__ import annotations

import io
from collections.abc import Iterator
from dataclasses import asdict
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import create_engine, text

from app.core.instance import DatabaseConfig
from app.main import create_app
from app.services.sim_inventory import luhn_ok
from tests.conftest import Session, complete_first_login, db_config, make_settings, reset_database
from tests.test_network import partner_with_admin
from tests.test_suppliers import API as SUPPLIERS
from tests.test_suppliers import COMPANY, LEGACY_SCHEMA, OLD_ID

API = "/api/v1/inventory"


def iccid(n: int, prefix: str = "89012601234567") -> str:
    """A 19-digit ICCID with a correct check digit."""
    body = f"{prefix}{n:04d}"
    return next(body + str(d) for d in range(10) if luhn_ok(body + str(d)))


def _supplier(admin: Session, **changes: Any) -> str:
    r = admin.post(SUPPLIERS, json=COMPANY | changes)
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def _upload(admin: Session, sid: str, content: str | bytes, *, filename: str = "sims.csv",
            apply: bool = False, form_factor: str = "esim", **form: Any) -> Any:  # fmt: skip
    data = content.encode() if isinstance(content, str) else content
    fields = {"apply": str(apply).lower(), "supplier_id": sid, "form_factor": form_factor,
              **{k: str(v) for k, v in form.items()}}  # fmt: skip
    return admin.post(f"{API}/imports", files={"file": (filename, data)}, data=fields)


# The supplier's own template, as the team uses it today.
def _their_file(first: int, count: int) -> str:
    rows = [f"{iccid(i)},+12345679{i:02d},SUB-2024-{i:03d},F" for i in range(first, first + count)]
    return "ICCID,MSISDN,Subscriptionid,servicetype\n" + "\n".join(rows) + "\n"


def test_check_then_load_then_undo(admin: Session) -> None:
    sid = _supplier(admin)
    pre = _upload(admin, sid, _their_file(1, 3)).json()
    assert pre["applied"] is False and (pre["rows"], pre["new"], pre["error_rows"]) == (3, 3, 0)
    assert {c["heading"]: c["field"] for c in pre["columns"]} == {
        "ICCID": "iccid", "MSISDN": "msisdn", "Subscriptionid": "subscription_id",
        "servicetype": "service_type"}  # fmt: skip
    assert pre["by_kind"] == {"esim:F:new": 3}
    assert admin.get(f"{API}/sims").json()["total"] == 0  # nothing saved by a check

    done = _upload(admin, sid, _their_file(1, 3), apply=True, reference="PO-1").json()
    batch = done["batch"]
    assert (batch["loaded"], batch["in_stock"], batch["reference"]) == (3, 3, "PO-1")
    page = admin.get(f"{API}/sims", params={"supplier_id": sid}).json()
    assert page["total"] == 3 and page["counts"] == {"available": 3}
    sim = page["items"][0]
    assert sim["supplier_code"] == "GLO_TEL" and sim["service_type"] == "F"
    assert sim["lot"] == "PO-1" and sim["form_factor"] == "esim"

    # Loading the same file again skips what is already in stock.
    again = _upload(admin, sid, _their_file(1, 4), apply=True).json()
    assert (again["new"], again["skip"]) == (1, 3)

    # Undo takes back only untouched SIMs.
    first = admin.get(f"{API}/sims", params={"batch_id": batch["id"], "sort": "iccid"}).json()
    moved = first["items"][0]["id"]
    assert admin.post(f"{API}/sims/{moved}/status", json={"status": "assigned",
                      "assigned_to": "Order 77"}).status_code == 200  # fmt: skip
    undo = admin.post(f"{API}/imports/{batch['id']}/undo").json()
    assert (undo["removed"], undo["kept"], undo["batch"]["status"]) == (2, 1, "partly_undone")
    assert admin.get(f"{API}/sims").json()["total"] == 2


def test_rows_are_checked(admin: Session) -> None:
    sid = _supplier(admin)
    other = _supplier(admin, code="TELNA", name="Telna", aliases=[], short_name=None,
                      legal_name=None)  # fmt: skip
    _upload(admin, other, f"ICCID,Service Type\n{iccid(9)},D\n", apply=True)
    bad_check = iccid(1)[:-1] + str((int(iccid(1)[-1]) + 1) % 10)
    content = (
        "ICCID,MSISDN,Service Type,PIN1,PUK1,Provider Name,Vendor SKU\n"
        f"{iccid(1)},+44 7700 900123,Data,1234,12345678,Globetel,SKU-1\n"
        f"{iccid(1)},,F,,,,\n"  # repeated
        "8.90126E+18,,F,,,,\n"  # Excel scientific notation
        f"{iccid(9)},,F,,,,\n"  # another supplier's SIM
        f"{iccid(2)},12,X,12,1,,\n"  # bad number, service, PIN, PUK
        f"{bad_check},,F,,,Acme Mobile,\n"  # check digit wrong, other provider: warnings
        f"{iccid(3)},,,,,,\n"  # no service type and no default
    )
    r = _upload(admin, sid, content).json()
    errs = {e["row"]: " ".join(e["messages"]) for e in r["errors"]}
    assert set(errs) == {3, 4, 5, 6, 8}
    assert "Same ICCID as row 2" in errs[3] and "scientific" in errs[4]
    assert "Already in stock from Telna" in errs[5]
    assert all(w in errs[6] for w in ("MSISDN", "Service Type", "PIN1", "PUK1"))
    assert "No Service Type" in errs[8]
    warns = {w["row"]: " ".join(w["messages"]) for w in r["warnings"]}
    assert "check digit" in warns[7] and "Acme Mobile" in warns[7]
    assert {c["heading"]: c["field"] for c in r["columns"]}["Vendor SKU"] is None
    # Errors stop the load, unless only the good rows are wanted.
    assert _upload(admin, sid, content, apply=True).json()["detail"] == "sim_file_has_errors"
    ok = _upload(admin, sid, content, apply=True, skip_errors="true", service_type="D").json()
    assert ok["batch"]["loaded"] == 3  # rows 2, 7 and 8 (8 now gets the default service)
    sim = admin.get(f"{API}/sims/by-iccid/{iccid(1)}").json()
    assert sim["msisdn"] == "+447700900123" and sim["service_type"] == "D"
    assert sim["extra"] == {"Vendor SKU": "SKU-1"} and sim["secret_fields"] == ["pin1", "puk1"]


def test_secrets_are_protected(admin: Session) -> None:
    sid = _supplier(admin)
    content = ("ICCID,Service Type,QR_CODE,PIN1,PUK1\n"
               f"{iccid(1)},F,LPA:1$smdp.globetel.example$K2-ABC-123,0000,87654321\n")  # fmt: skip
    _upload(admin, sid, content, apply=True)
    sim = admin.get(f"{API}/sims/by-iccid/{iccid(1)}").json()
    assert sim["smdp_address"] == "smdp.globetel.example"
    assert sim["secret_fields"] == ["activation_code", "pin1", "puk1"]
    assert "K2-ABC" not in str(sim) and "87654321" not in str(sim)
    shown = admin.post(f"{API}/sims/{sim['id']}/secrets").json()
    assert shown["activation_code"] == "LPA:1$smdp.globetel.example$K2-ABC-123"
    assert (shown["pin1"], shown["puk1"]) == ("0000", "87654321")
    history = admin.get(f"{API}/sims/{sim['id']}").json()["events"]
    assert history[0]["action"] == "secrets_viewed"
    audit = admin.get("/api/v1/audit-logs", params={"action": "inventory.secrets.viewed"}).json()
    assert audit["items"] and "87654321" not in str(audit)

    # Change one, clear another, keep the rest.
    body = {k: sim[k] for k in ("form_factor", "received_on", "service_type")}
    r = admin.put(f"{API}/sims/{sim['id']}", json=body | {"msisdn": "+447700900555",
                  "secrets": {"pin1": "4321", "puk1": ""}})  # fmt: skip
    assert r.status_code == 200 and r.json()["secret_fields"] == ["activation_code", "pin1"]
    assert r.json()["events"][0]["changes"]["secrets"] == ["pin1", "puk1"]
    assert admin.post(f"{API}/sims/{sim['id']}/secrets").json()["pin1"] == "4321"

    # The plain download leaves codes out; asking for them needs the permission.
    plain = admin.get(f"{API}/sims/export", params={"format": "csv"}).text
    assert iccid(1) in plain and "K2-ABC" not in plain
    full = admin.get(f"{API}/sims/export", params={"format": "csv", "include_secrets": "true"})
    assert "K2-ABC-123" in full.text


def test_status_moves_and_bulk(admin: Session) -> None:
    sid = _supplier(admin)
    _upload(admin, sid, _their_file(1, 5), apply=True)
    _, acme = partner_with_admin(admin)
    partner = admin.get(f"{API}/options").json()["tenants"][0]
    s1 = admin.get(f"{API}/sims/by-iccid/{iccid(1)}").json()
    r = admin.post(f"{API}/sims/{s1['id']}/status", json={
        "status": "active", "tenant_id": partner["id"], "subscriber_id": "sub-42",
        "note": "Sold online"}).json()  # fmt: skip
    assert (r["status"], r["tenant_name"], r["subscriber_id"]) == ("active", partner["name"],
                                                                    "sub-42")  # fmt: skip
    assert r["assigned_at"] and r["activated_at"] and "terminated" in r["moves"]
    # Back to stock clears who had it.
    back = admin.post(f"{API}/sims/{s1['id']}/status", json={"status": "available"}).json()
    assert back["tenant_id"] is None and back["subscriber_id"] is None
    term = admin.post(f"{API}/sims/{s1['id']}/status", json={"status": "terminated"}).json()
    assert term["moves"] == []
    stuck = admin.post(f"{API}/sims/{s1['id']}/status", json={"status": "available"})
    assert stuck.status_code == 409 and stuck.json()["detail"] == "status_not_allowed"

    pasted = [iccid(2), f" {iccid(3)} ", iccid(1), "8900000000000000000"]
    pre = admin.post(f"{API}/sims/bulk", json={"iccids": pasted, "status": "reserved",
                     "assigned_to": "Acme launch"}).json()  # fmt: skip
    assert (pre["applied"], pre["matched"], pre["changed"]) == (False, 3, 2)
    assert pre["not_found"] == ["8900000000000000000"]
    assert pre["not_allowed"] == [{"iccid": iccid(1), "status": "terminated"}]
    done = admin.post(f"{API}/sims/bulk", json={"iccids": pasted, "status": "reserved",
                      "assigned_to": "Acme launch", "apply": True}).json()  # fmt: skip
    assert done["changed"] == 2
    page = admin.get(f"{API}/sims", params={"status": "reserved", "q": "Acme"}).json()
    assert page["total"] == 2
    # Search by the end of an ICCID, a phone number, or the supplier's subscription id.
    assert admin.get(f"{API}/sims", params={"q": iccid(4)[-6:]}).json()["total"] == 1
    assert admin.get(f"{API}/sims", params={"q": "SUB-2024-005"}).json()["total"] == 1
    assert acme.get(f"{API}/sims").status_code == 403


def test_stock_levels_and_overview(admin: Session) -> None:
    sid = _supplier(admin)
    _upload(admin, sid, _their_file(1, 4), apply=True, unit_cost="1.50")
    for n in (1, 2):
        s = admin.get(f"{API}/sims/by-iccid/{iccid(n)}").json()
        admin.post(f"{API}/sims/{s['id']}/status", json={"status": "assigned"})
    lv = admin.put(f"{API}/levels", json={"supplier_id": sid, "form_factor": "esim",
                                          "min_available": 5})  # fmt: skip
    assert lv.status_code == 200 and lv.json()[0]["min_available"] == 5
    o = admin.get(f"{API}/summary").json()
    assert o["total"] == 4 and o["by_status"] == {"available": 2, "assigned": 2}
    row = o["rows"][0]
    assert (row["form_factor"], row["by_service"], row["out_30d"]) == ("esim", {"F": 2}, 2)
    assert row["state"] == "low" and row["min_available"] == 5 and row["days_left"] == 30.0
    assert o["alerts"][0]["available"] == 2 and o["in_stock_value"] == {"USD": 3.0}
    assert sum(p["added"] for p in o["trend"]) == 4 and sum(p["out"] for p in o["trend"]) == 2
    admin.put(f"{API}/levels", json={"supplier_id": sid, "form_factor": "esim",
                                     "min_available": None})  # fmt: skip
    assert admin.get(f"{API}/summary").json()["alerts"] == []


def test_add_by_hand_and_template(admin: Session) -> None:
    sid = _supplier(admin)
    r = admin.post(f"{API}/sims", json={
        "iccid": iccid(7) + "F", "supplier_id": sid, "form_factor": "psim", "service_type": "F",
        "msisdn": "0044 7700 900777", "secrets": {"pin1": "1111", "puk1": "22223333"},
    })  # fmt: skip
    assert r.status_code == 201, r.text
    assert (r.json()["iccid"], r.json()["msisdn"]) == (iccid(7), "+447700900777")
    assert r.json()["events"][0]["action"] == "added"
    dup = admin.post(f"{API}/sims", json={"iccid": iccid(7), "supplier_id": sid,
                                          "form_factor": "psim"})  # fmt: skip
    assert dup.status_code == 409
    bad = admin.post(f"{API}/sims", json={"iccid": "1234", "supplier_id": sid,
                                          "form_factor": "esim"})  # fmt: skip
    assert bad.status_code == 422

    # The Excel template keeps ICCIDs as text and can be uploaded once filled in.
    t = admin.get(f"{API}/template", params={"supplier_id": sid})
    wb = load_workbook(io.BytesIO(t.content))
    ws = wb.active
    assert ws is not None
    heads = [c.value for c in ws[5]]
    assert heads[:4] == ["ICCID", "MSISDN", "Subscription ID", "Service Type"]
    assert ws["A6"].number_format == "@" and ws["A40"].number_format == "@"
    ws["A6"] = iccid(8)
    buf = io.BytesIO()
    wb.save(buf)
    up = _upload(admin, sid, buf.getvalue(), filename="filled.xlsx").json()
    assert up["new"] == 1 and up["error_rows"] == 0

    # A number cell loses an ICCID's last digits: refused.
    wb2 = Workbook()
    ws2 = wb2.active
    assert ws2 is not None
    ws2.append(["ICCID", "Service Type"])
    ws2.append([8901260123456789020.0, "F"])
    buf2 = io.BytesIO()
    wb2.save(buf2)
    lost = _upload(admin, sid, buf2.getvalue(), filename="x.xlsx").json()
    assert "dropped its last digits" in lost["errors"][0]["messages"][0]


# ---------------------------------------------------------------- import from tele2

LEGACY_SIMS = [
    """CREATE TABLE simcardinventory (id INT PRIMARY KEY, ICCID VARCHAR(20), MSISDN VARCHAR(15),
       MSISDN2 VARCHAR(15), MSISDN3 VARCHAR(15), SubscriptionId VARCHAR(50),
       ServiceType VARCHAR(200), ActivationCode VARCHAR(500), IsAllocated INT, IsInUse INT,
       IMSI VARCHAR(50), SIMID_Provider VARCHAR(100), subscriber_id VARCHAR(50),
       AllocatedOn DATETIME, ActivationDate DATETIME, PUK VARCHAR(20), pin VARCHAR(10),
       isTerminate INT, TerminateOn DATETIME, inventoryAddedOn DATETIME,
       client_code VARCHAR(50), sim_order_id VARCHAR(50))""",
    f"""INSERT INTO simcardinventory VALUES
       (1, '{iccid(1)}', '+85291234567', NULL, NULL, 'S-1', 'F', 'LPA:1$smdp.pccw$AAA', 1, 1,
        '454001234567890', 'PCCW Global', 'sub-9', '2025-03-01', '2025-03-02', '12345678',
        '1234', 0, NULL, '2025-01-01', 'ACME', 'ord-1'),
       (2, '{iccid(2)}', '+85291234568', NULL, NULL, 'S-2', 'D', '', 0, 0, NULL,
        'PCCW Global', NULL, NULL, NULL, NULL, NULL, 0, NULL, '2025-01-01', NULL, NULL),
       (3, 'oops', '', NULL, NULL, 'S-3', 'D', '', 0, 0, NULL, 'PCCW Global', NULL, NULL,
        NULL, NULL, NULL, 0, NULL, '2025-01-01', NULL, NULL),
       (4, '{iccid(4)}', '', NULL, NULL, 'S-4', 'D', '', 0, 0, NULL, 'Unknown Telco', NULL,
        NULL, NULL, NULL, NULL, 0, NULL, '2025-01-01', NULL, NULL)""",
    """CREATE TABLE esim_inventory (id VARCHAR(36) PRIMARY KEY, iccid VARCHAR(100),
       msisdn VARCHAR(50), subscription_id VARCHAR(100), service_type VARCHAR(10),
       status VARCHAR(50), uploaded_date DATETIME, assigned_to VARCHAR(255),
       assigned_date DATETIME)""",
    f"""INSERT INTO esim_inventory VALUES
       ('e1', '{iccid(5)}', '+1234567900', 'SUB-2024-010', 'F', 'Assigned', '2025-02-01',
        'Jane Doe', '2025-02-03'),
       ('e2', '{iccid(1)}', '+1234567901', 'dup', 'F', 'Available', '2025-02-01', NULL, NULL)""",
]


@pytest.fixture
def legacy_admin(tmp_path: Path, fresh_db: DatabaseConfig) -> Iterator[Session]:
    legacy = DatabaseConfig(**{**asdict(db_config()), "database": f"{fresh_db.database}_legacy"})
    reset_database(legacy)
    engine = create_engine(legacy.url())
    with engine.begin() as conn:
        for sql in LEGACY_SCHEMA + LEGACY_SIMS:
            conn.execute(text(sql))
    engine.dispose()
    settings = make_settings(
        tmp_path, legacy_db_host=legacy.host, legacy_db_port=legacy.port,
        legacy_db_user=legacy.user, legacy_db_password=legacy.password,
        legacy_db_name=legacy.database,
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        yield complete_first_login(c)


def test_legacy_inventory_import(legacy_admin: Session) -> None:
    admin = legacy_admin
    admin.post(f"{SUPPLIERS}/legacy/import", params={"apply": "true"})  # suppliers first
    pre = admin.post(f"{API}/legacy/import", json={}).json()
    assert (pre["rows"], pre["new"], pre["errors"], pre["existing"]) == (6, 2, 1, 1)
    assert pre["no_supplier"] == 2  # unknown provider, and esim_inventory has none
    by = {p["provider"]: p for p in pre["providers"]}
    assert by["PCCW Global"]["supplier_id"] == OLD_ID and by["Unknown Telco"]["supplier_id"] is None

    done = admin.post(f"{API}/legacy/import", json={"apply": True,
                      "default_supplier_id": OLD_ID}).json()  # fmt: skip
    assert done["new"] == 3 and len(done["batches"]) == 1
    s1 = admin.get(f"{API}/sims/by-iccid/{iccid(1)}").json()
    assert (s1["status"], s1["subscriber_id"], s1["assigned_to"]) == ("active", "sub-9", "ACME")
    assert s1["form_factor"] == "esim" and s1["legacy_id"] == "simcardinventory:1"
    assert s1["secret_fields"] == ["activation_code", "pin1", "puk1"]
    s5 = admin.get(f"{API}/sims/by-iccid/{iccid(5)}").json()
    assert (s5["status"], s5["assigned_to"]) == ("assigned", "Jane Doe")
    again = admin.post(f"{API}/legacy/import", json={"apply": True}).json()
    assert again["new"] == 0 and again["existing"] == 4


def test_sims_follow_the_plans_the_supplier_offers(admin: Session) -> None:
    sid = _supplier(admin)
    base = {"sim_types": ["esim"], "smdp_address": "smdp.globetel.example.com"}
    admin.put(f"{SUPPLIERS}/{sid}/services", json=base | {"services": ["data"]})
    opt = next(s for s in admin.get(f"{API}/options").json()["suppliers"] if s["id"] == sid)
    assert opt["plan_types"] == ["data"]

    # Data only: a full-service SIM is refused, by hand and in a file.
    r = admin.post(f"{API}/sims", json={"iccid": iccid(1), "supplier_id": sid,
                                        "form_factor": "esim", "service_type": "F"})  # fmt: skip
    assert r.status_code == 422 and "doesn't offer full service" in r.text
    r = _upload(admin, sid, f"ICCID,Service Type\n{iccid(1)},F\n{iccid(2)},D\n").json()
    assert [e["row"] for e in r["errors"]] == [2]
    assert "doesn't offer full service" in r["errors"][0]["messages"][0]
    assert _upload(admin, sid, f"ICCID\n{iccid(1)}\n", service_type="F").status_code == 422
    # With one kind of plan, a file needs no Service Type: the SIMs are all that kind.
    r = _upload(admin, sid, f"ICCID\n{iccid(3)}\n").json()
    assert r["error_rows"] == 0 and r["by_kind"] == {"esim:D:new": 1}

    # Full service only: files without a Service Type load as F.
    full = base | {"services": ["data", "voice", "sms"], "plan_types": ["full"]}
    assert admin.put(f"{SUPPLIERS}/{sid}/services", json=full).status_code == 200
    r = _upload(admin, sid, f"ICCID\n{iccid(3)}\n", apply=True).json()
    assert r["by_kind"] == {"esim:F:new": 1}
    sim = admin.get(f"{API}/sims/by-iccid/{iccid(3)}").json()
    assert sim["service_type"] == "F"
    keep = ("form_factor", "received_on", "msisdn", "imsi", "lot")
    edit = {k: sim[k] for k in keep} | {"service_type": "D"}
    assert admin.put(f"{API}/sims/{sim['id']}", json=edit).status_code == 422

    # Both: either kind is taken, and a file must say which.
    both = full | {"plan_types": ["data", "full"]}
    assert admin.put(f"{SUPPLIERS}/{sid}/services", json=both).status_code == 200
    r = _upload(admin, sid, f"ICCID,Service Type\n{iccid(4)},F\n{iccid(5)},D\n{iccid(6)},\n").json()
    assert [e["row"] for e in r["errors"]] == [4]
    assert "No Service Type" in r["errors"][0]["messages"][0]
    assert admin.put(f"{API}/sims/{sim['id']}", json=edit).status_code == 200
