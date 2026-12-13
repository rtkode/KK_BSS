"""Supplier CDRs over sFTP: sync to the local folder, read into usage_records, never twice."""

# ruff: noqa: F811 - tests take the imported sftp_server fixture as a parameter

from __future__ import annotations

import gzip
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

from app.models import SimCard, SupplierConnection
from app.models.base import utcnow
from app.services import cdr_import
from tests.conftest import Session
from tests.test_supplier_api import sftp_server  # noqa: F401 - the fake sFTP server fixture

SUP = "/api/v1/suppliers"
CDR = "/api/v1/supplier-cdr"
ICCID = "8944500000000000017"

HEADER = "Record ID;ICCID;IMSI;Start Time;End Time;Bytes Up;Bytes Down;MCCMNC;Usage Type\n"
LINES = [
    f"R1;{ICCID}F;234500000000017;2026-12-01 10:00:00;2026-12-01 10:30:00;1000;9000;44010;DATA\n",
    "R2;8944500000000000999;;2026-12-01 11:00:00;;0;2048;44010;DATA\n",  # no such SIM
    f"R3;{ICCID};;not a time;;1;1;44010;DATA\n",  # bad line
    "R4;;234500000000017;1796119200;;;;44010;SMS\n",  # epoch, matched by IMSI
]


def _setup(admin: Session, port: int, fp: str, local: Path, **settings: Any) -> tuple[str, str]:
    s = admin.post(SUP, json={"name": "Tata", "code": "TATA", "kind": "mvno"}).json()
    conn = {
        "name": "CDR sFTP", "purpose": "usage", "environment": "production", "protocol": "sftp",
        "base_url": f"sftp://127.0.0.1:{port}/out", "auth_type": "basic", "username": "cdr",
        "secret": "sftp-Passw0rd-1", "adapter": "sftp",
        "settings": {"host_key_fingerprint": fp, "file_pattern": "CDRTrafficDetail",
                     "local_folder": str(local), **settings},
    }  # fmt: skip
    r = admin.put(f"{SUP}/{s['id']}/connections", json={"connections": [conn]})
    assert r.status_code == 200, r.text
    c = r.json()["connections"][0]
    assert c["settings"]["local_folder"] == str(local)
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.add(SimCard(id=str(uuid.uuid4()), iccid=ICCID, imsi="234500000000017",
                       supplier_id=s["id"], form_factor="esim", status="active",
                       received_on=date(2026, 11, 1)))  # fmt: skip
        db.commit()
    return s["id"], c["id"]


def _sync(admin: Session, sid: str, cid: str, **body: Any) -> dict[str, Any]:
    r = admin.post(f"{CDR}/suppliers/{sid}/connections/{cid}/sync", json=body)
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_sync_downloads_imports_and_never_twice(
    admin: Session,
    sftp_server: tuple[int, str],
    tmp_path: Path,
) -> None:
    port, fp = sftp_server
    remote = tmp_path / "out" / "X_CDRTrafficDetail_1.csv"
    remote.write_text(HEADER + "".join(LINES))
    local = tmp_path / "cdr-local"
    sid, cid = _setup(admin, port, fp, local)

    st = _sync(admin, sid, cid)
    run = st["last_run"]
    assert run["ok"] is True, run["message"]
    assert run["files_found"] == 1 and run["files_downloaded"] == 1  # readme.txt not matched
    assert (local / "X_CDRTrafficDetail_1.csv").read_text() == remote.read_text()  # raw copy
    assert run["rows_imported"] == 3 and run["rows_bad"] == 1
    assert st["records"] == 3 and st["unmatched"] == 1
    assert st["files"]["imported"] == 1 and st["folder"]["path"] == str(local.resolve())

    files = admin.get(f"{CDR}/files", params={"supplier_id": sid}).json()
    f = files["items"][0]
    assert f["status"] == "imported" and f["source"] == "sftp"
    assert f["bad_lines"] == [{"line": 4, "error": "Start time not understood: not a time"}]

    recs = admin.get(f"{CDR}/records", params={"file_id": f["id"]}).json()["items"]
    by = {r["supplier_event_id"]: r for r in recs}
    assert by["R1"]["iccid"] == ICCID and by["R1"]["match_status"] == "matched"
    assert by["R1"]["bytes_total"] == 10000 and by["R1"]["usage_type"] == "data"
    assert by["R1"]["started_at"].startswith("2026-12-01T10:00:00")
    assert by["R2"]["match_status"] == "unmatched"
    assert by["R4"]["usage_type"] == "sms" and by["R4"]["events"] == 1
    assert by["R4"]["match_status"] == "matched" and by["R4"]["bytes_total"] == 0
    unmatched = admin.get(
        f"{CDR}/records", params={"match": "unmatched", "day_from": "2026-12-01"}
    ).json()
    assert unmatched["total"] == 1

    # Again: nothing new on the server, nothing downloaded or added.
    run = _sync(admin, sid, cid)["last_run"]
    assert run["files_downloaded"] == 0 and run["rows_imported"] == 0

    # The supplier appends a record to the same file: downloaded again, only the new one added.
    remote.write_text(HEADER + "".join(LINES) + f"R5;{ICCID};;2026-12-02 09:00:00;;5;5;;DATA\n")
    run = _sync(admin, sid, cid)["last_run"]
    assert run["files_downloaded"] == 1
    assert run["rows_imported"] == 1 and run["rows_duplicate"] == 3

    # A file copied into the local folder by hand is read too; the same content twice is not.
    (local / "Y_CDRTrafficDetail_2.csv").write_text(
        f"ICCID,Start time,Duration,Type\n{ICCID},2026-12-03T08:00:00Z,125,Voice call\n"
    )
    (local / "Z_CDRTrafficDetail_copy.csv").write_bytes(remote.read_bytes())
    (local / "notes.csv").write_text("ICCID,Start time\n1,2026-12-03\n")  # not the pattern
    st = _sync(admin, sid, cid, download=False)
    items = {f["name"]: f for f in admin.get(f"{CDR}/files").json()["items"]}
    assert items["Y_CDRTrafficDetail_2.csv"]["source"] == "local"
    assert items["Y_CDRTrafficDetail_2.csv"]["rows_imported"] == 1
    assert items["Z_CDRTrafficDetail_copy.csv"]["status"] == "duplicate"
    assert "notes.csv" not in items
    voice = admin.get(
        f"{CDR}/records", params={"usage_type": "voice", "day_from": "2026-12-01"}
    ).json()["items"]
    assert voice[0]["seconds"] == 125 and voice[0]["bytes_total"] == 0
    assert st["records"] == 5

    # The connection list shows the sync; history in supplier_api_calls says what was fetched.
    conns = admin.get(f"{CDR}/connections").json()["connections"]
    assert conns[0]["connection_id"] == cid and len(conns[0]["runs"]) == 4


def test_failed_file_can_be_fixed_and_imported_again(
    admin: Session,
    sftp_server: tuple[int, str],
    tmp_path: Path,
) -> None:
    port, fp = sftp_server
    (tmp_path / "out" / "X_CDRTrafficDetail_1.csv").write_text("hello;world\n1;2\n")
    local = tmp_path / "cdr"
    sid, cid = _setup(admin, port, fp, local)
    run = _sync(admin, sid, cid)["last_run"]
    assert run["ok"] is False and run["files_failed"] == 1
    f = admin.get(f"{CDR}/files", params={"status": "failed"}).json()["items"][0]
    assert "No header row" in f["error"]

    (local / f["name"]).write_text(
        "MSISDN|Event time|Usage MB\n447700900123|2026-12-05 12:00|1.5\n"
    )
    again = admin.post(f"{CDR}/files/{f['id']}/import").json()
    assert again["status"] == "imported" and again["rows_imported"] == 1
    rec = admin.get(f"{CDR}/records", params={"day_from": "2026-12-01"}).json()["items"][0]
    assert rec["bytes_total"] == 1572864 and rec["msisdn"] == "447700900123"


def test_bad_folder_and_wrong_password_are_reported(
    admin: Session,
    sftp_server: tuple[int, str],
    tmp_path: Path,
) -> None:
    port, fp = sftp_server
    sid, cid = _setup(admin, port, fp, tmp_path / "x" / ".." / "y")
    st = _sync(admin, sid, cid)
    assert st["last_run"]["ok"] is False and "'..'" in st["last_run"]["message"]
    assert st["folder"]["error"]

    # Empty local folder: the instance folder's cdr/<supplier code>.
    conn = admin.get(f"{SUP}/{sid}").json()["connections"][0]
    body = {k: conn[k] for k in ("name", "purpose", "environment", "protocol", "base_url",
                                 "auth_type", "adapter", "username")}  # fmt: skip
    body |= {"id": cid, "secret": "wrong", "settings": {"host_key_fingerprint": fp}}
    assert admin.put(f"{SUP}/{sid}/connections", json={"connections": [body]}).status_code == 200
    st = _sync(admin, sid, cid)
    assert st["folder"]["default"] is True and st["folder"]["path"].endswith("/cdr/tata")
    assert st["last_run"]["ok"] is False and "refused the sign-in" in st["last_run"]["message"]


def test_schedule_runs_when_due(
    admin: Session,
    sftp_server: tuple[int, str],
    tmp_path: Path,
) -> None:
    port, fp = sftp_server
    (tmp_path / "out" / "X_CDRTrafficDetail_1.csv").write_text(HEADER + LINES[0])
    _, cid = _setup(admin, port, fp, tmp_path / "cdr", sync_every="60")
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        assert [c.id for c in cdr_import.due_connections(db)] == [cid]
        assert cdr_import.run_due(db, app.state.settings) == 1
        assert cdr_import.due_connections(db) == []  # next one in an hour
        later = utcnow() + timedelta(minutes=61)
        assert [c.id for c in cdr_import.due_connections(db, later)] == [cid]
        c = db.get(SupplierConnection, cid)
        assert c is not None and cdr_import.last_run(db, c).trigger == "schedule"  # type: ignore[union-attr]


def test_parser_reads_common_layouts() -> None:
    rows = list(cdr_import._rows("a\tb\n1\t2\n"))
    assert rows == [["a", "b"], ["1", "2"]]
    assert cdr_import.parse_time("2026-12-01T10:00:00+02:00") == datetime(2026, 12, 1, 8, 0)
    assert cdr_import.parse_time("01/12/2026 10:00:00") == datetime(2026, 12, 1, 10, 0)
    assert cdr_import.parse_time("20261201100000") == datetime(2026, 12, 1, 10, 0)
    assert cdr_import.parse_time("1796119200000") == datetime(2026, 12, 1, 10, 0)
    text = cdr_import._text("x.csv.gz", gzip.compress(b"ICCID,Start\n1,2\n"))
    assert text.startswith("ICCID")


# The Tata MOVE layout (CREDIT_PILOT_..._CDRTrafficDetail_...csv): date and time in their own
# columns, billed "Bytes" beside "ActualBytes", MCC/MNC apart, the plan as ActiveAddonID.
TATA_HEAD = (
    "CDRId;CDRVersion;BusinessUnit;InvoicePeriod;TadigCode;MCC;MNC;Country;Operator;ProductId;"
    "MSISDN;SIM;eUICCID;CallType;TrafficType;CallDate;CallTime;Duration;Bytes;Zone;"
    "ActualBytes;ActiveAddonID;ActiveAddonName;ActualUsage;IMSI\n"
)
ADDON = "8FC8120C-1720-4BDD-A4C2-A17877ECF854"


def _tata_line(cdr: str, iccid: str, day: str, time: str, billed: int, actual: int,
               addon: str = ADDON, mcc: str = "440", mnc: str = "10") -> str:  # fmt: skip
    return (f"{cdr};1;CreditPilot;202612;JPNDO;{mcc};{mnc};JAPAN;NTT DOCOMO;P1;3163798;"
            f"{iccid};;Data;MO;{day};{time};600;{billed};ZONE1;{actual};{addon};"
            f"200 GB SHB MONTHLY;{actual};2080115\n")  # fmt: skip


def test_tata_layout_links_each_line_to_its_sim_and_plan(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path
) -> None:
    import uuid as _uuid

    from sqlalchemy import text

    from app.models import CustomerService

    port, fp = sftp_server
    other = "8944500000000000025"
    out = tmp_path / "out"
    (out / "X_CDRTrafficDetail_1.csv").unlink()
    (out / "CREDIT_PILOT_HOL_01_CDRTrafficDetail_000256590_20261206000007.csv").write_text(
        TATA_HEAD
    )
    (out / "CREDIT_PILOT_HOL_01_CDRTrafficDetail_000256592_20261206003008.csv").write_text(
        TATA_HEAD
        + _tata_line("70C5BB5C-D942", ICCID, "20261206", "22:12:40", 307200, 234289)
        + _tata_line("7189F5AF-E8EF", other, "20261206", "17:35:08", 104960000, 104871578,
                     addon="3DD7AE34-4195", mcc="234", mnc="30")
    )  # fmt: skip
    sid, cid = _setup(admin, port, fp, tmp_path / "cdr")
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        sim2 = SimCard(id=str(_uuid.uuid4()), iccid=other, supplier_id=sid, form_factor="esim",
                       status="active", received_on=date(2026, 11, 1))  # fmt: skip
        db.add(sim2)
        sim1 = db.query(SimCard).filter_by(iccid=ICCID).one()
        tenant = db.execute(text("SELECT id FROM tenants LIMIT 1")).scalar()
        cust = db.execute(text("SELECT id FROM customers LIMIT 1")).scalar()
        plans = {}
        # Two plans on SIM 1: the CDR names the older one by its addon id.
        for key, addon, made in (("old", ADDON, datetime(2026, 11, 20)),
                                 ("new", "OTHER-ADDON", datetime(2026, 12, 1))):  # fmt: skip
            plans[key] = str(_uuid.uuid4())
            if cust is not None:
                db.add(CustomerService(
                    id=plans[key], tenant_id=tenant, customer_id=cust, sim_id=sim1.id,
                    iccid=ICCID, plan_name=key, supplier_addon_id=addon, created_at=made,
                    activated_at=made,
                ))  # fmt: skip
        db.commit()

    st = _sync(admin, sid, cid)
    run = st["last_run"]
    assert run["ok"] is True, run["message"]
    assert run["files_imported"] == 2 and run["rows_imported"] == 2  # the empty file is fine
    files = {f["name"][-18:]: f for f in admin.get(f"{CDR}/files").json()["items"]}
    assert files["20261206000007.csv"]["status"] == "imported"
    assert files["20261206000007.csv"]["rows_total"] == 0

    recs = admin.get(f"{CDR}/records", params={"day_from": "2026-12-06", "day_to": "2026-12-06"})
    by = {r["supplier_event_id"]: r for r in recs.json()["items"]}
    r1, r2 = by["70C5BB5C-D942"], by["7189F5AF-E8EF"]
    assert r1["started_at"].startswith("2026-12-06T22:12:40")
    assert r1["bytes_total"] == 234289 and r1["bytes_billable"] == 307200
    assert r1["country_iso2"] == "JP" and r1["active_addon_id"] == ADDON
    assert r1["active_addon_name"] == "200 GB SHB MONTHLY" and r1["seconds"] == 600
    if cust is not None:
        assert r1["customer_service_id"] == plans["old"]  # ICCID + addon id, not the newest
    assert r2["iccid"] == other and r2["country_iso2"] == "GB"
    assert r2["match_status"] == "matched" and r2["customer_service_id"] is None

    # Daily totals come from usage_daily, not from counting records.
    daily = admin.get(f"{CDR}/daily", params={"day_from": "2026-12-06", "day_to": "2026-12-06"})
    jp = next(d for d in daily.json() if d["country_iso2"] == "JP")
    assert jp["records"] == 1 and jp["bytes_total"] == 234289

    # A record outside the period isn't listed; the default period is the last 7 days.
    assert admin.get(f"{CDR}/records", params={"day_from": "2026-12-07"}).json()["total"] == 0


def test_usage_records_are_partitioned_by_month(admin: Session) -> None:
    from sqlalchemy import text

    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        names = set(db.scalars(text(
            "SELECT PARTITION_NAME FROM information_schema.PARTITIONS WHERE "
            "TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usage_records'"
        )))  # fmt: skip
        assert {"p_old", "p202612", "p202712", "pmax"} <= names
        assert cdr_import.ensure_partitions(db) == 0  # the coming months exist already


def _roam_line(
    cdr_id: int,
    when: str,
    iccid: str,
    usage: str,
    qty: str,
    unit: str,
    package: str = "1128017",
    mcc: str = "286",
    mnc: str = "2",
) -> str:
    """A Roamability near real time CDR line (29 fields, no header row; synthetic values)."""
    f = [str(cdr_id), when, "6057940", "286020000000017", iccid, "447700900017", "353986",
         "EXAMPLE_TEST_0", "33", usage, mcc, mnc, "Test Network", "Turkey", "TURTS", "",
         f"sess;{cdr_id}", "internet", "6", "350000000000017", "300000000", "300000000", qty,
         unit, "0.01413", "-1", "", package, "EXAMPLE_TEST_0"]  # fmt: skip
    return ",".join(f) + "\n"


def test_roamability_file_without_header_row(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path
) -> None:
    from app.models import CustomerService

    port, fp = sftp_server
    out = tmp_path / "out"
    (out / "X_CDRTrafficDetail_1.csv").unlink()
    (out / "readme.txt").unlink()
    (tmp_path / "processed").mkdir()
    name = "EXAMPLE-20261206110359-20261206111359.csv"
    (out / name).write_text(
        _roam_line(9001, "2026-12-06 11:03:59", ICCID, "Data", "31917846.03648", "bytes")
        + _roam_line(9002, "2026-12-06 11:05:00", ICCID, "Outgoing Text", "1", "units")
        + _roam_line(9003, "2026-12-06 11:06:00", ICCID, "Outgoing Call", "95", "seconds")
        # A package id no plan has: the plan in use then (latest begun before) is taken.
        + _roam_line(9004, "2026-12-06 11:07:00", ICCID, "Data", "1024", "bytes", package="777")
    )
    sid, cid = _setup(admin, port, fp, tmp_path / "cdr", file_pattern="", move_to="processed")
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        from sqlalchemy import text

        sim = db.query(SimCard).filter_by(iccid=ICCID).one()
        tenant = db.execute(text("SELECT id FROM tenants LIMIT 1")).scalar()
        cust = db.execute(text("SELECT id FROM customers LIMIT 1")).scalar()
        tenant = uuid.UUID(bytes=tenant) if isinstance(tenant, bytes) else tenant
        sim.tenant_id = tenant
        plan = str(uuid.uuid4())
        if cust is not None:
            made = datetime(2026, 12, 1)
            db.add(CustomerService(
                id=plan, tenant_id=tenant, customer_id=cust, sim_id=sim.id, iccid=ICCID,
                plan_name="TR 1GB", supplier_addon_id="1128017", created_at=made,
                activated_at=made,
            ))  # fmt: skip
        db.commit()

    run = _sync(admin, sid, cid)["last_run"]
    assert run["ok"] is True, run["message"]
    assert run["files_imported"] == 1 and run["rows_imported"] == 4
    # Downloaded files are moved to the supplier's processed folder, as Roamability asks.
    assert not (out / name).exists() and (tmp_path / "processed" / name).exists()

    recs = admin.get(f"{CDR}/records", params={"day_from": "2026-12-06", "day_to": "2026-12-06"})
    by = {r["supplier_event_id"]: r for r in recs.json()["items"]}
    data, sms, call = by["9001"], by["9002"], by["9003"]
    assert data["usage_type"] == "data" and data["bytes_total"] == 31917846
    assert data["country_iso2"] == "TR" and data["active_addon_id"] == "1128017"
    assert data["supplier_charge"] == "0.014130" or float(data["supplier_charge"]) == 0.01413
    assert sms["usage_type"] == "sms" and sms["events"] == 1
    assert call["usage_type"] == "voice" and call["seconds"] == 95
    if cust is not None:
        assert data["customer_service_id"] == plan
        assert by["9004"]["customer_service_id"] == plan

    # What the sync brought in: usage and the supplier's charge, after every download.
    st = admin.get(f"{CDR}/suppliers/{sid}/connections/{cid}").json()
    used = st["last_run"]["usage"]
    assert used["records"] == 4 and used["bytes_total"] == 31917846 + 1024
    assert used["seconds"] == 95 and used["sms"] == 1
    assert [c["currency"] for c in used["cost"]] == ["USD"]
    assert abs(float(used["cost"][0]["amount"]) - 0.0565) < 0.0001 and used["unpriced"] == 0
    assert used["countries"][0]["country_iso2"] == "TR"
    f = admin.get(f"{CDR}/files").json()["items"][0]
    assert f["usage"]["records"] == 4

    # The account holding the SIM, and the customer, see their usage (no supplier cost).
    period = {"day_from": "2026-12-01", "day_to": "2026-12-31"}
    acc = admin.get(
        f"/api/v1/usage/accounts/{tenant}",
        params=period,
    )
    assert acc.status_code == 200, acc.text
    assert (
        acc.json()["usage"]["bytes_total"] == 31917846 + 1024 and acc.json()["usage"]["cost"] == []
    )
    assert acc.json()["accounts"][0]["usage"]["records"] == 4
    if cust is not None:
        cu = admin.get(f"/api/v1/usage/customers/{cust}", params=period).json()
        assert cu["usage"]["records"] == 4 and cu["lines"][0]["plan_name"] == "TR 1GB"

    # Nothing left on the server: the next sync downloads nothing.
    assert _sync(admin, sid, cid)["last_run"]["files_downloaded"] == 0


def test_each_supplier_keeps_its_own_folder(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path
) -> None:
    port, fp = sftp_server
    _setup(admin, port, fp, tmp_path / "cdr")
    other = admin.post(SUP, json={"name": "Roam", "code": "ROAM", "kind": "mvno"}).json()
    conn = {
        "name": "CDR", "purpose": "usage", "environment": "production", "protocol": "sftp",
        "base_url": f"sftp://127.0.0.1:{port}/out", "auth_type": "basic", "username": "cdr",
        "secret": "sftp-Passw0rd-1", "adapter": "sftp",
        "settings": {"host_key_fingerprint": fp, "local_folder": str(tmp_path / "cdr" / "x")},
    }  # fmt: skip
    r = admin.put(f"{SUP}/{other['id']}/connections", json={"connections": [conn]})
    oid = r.json()["connections"][0]["id"]
    st = admin.get(f"{CDR}/suppliers/{other['id']}/connections/{oid}").json()
    assert "Tata already uses this folder" in st["folder"]["error"]
    run = _sync(admin, other["id"], oid)["last_run"]
    assert run["ok"] is False and "own" in run["message"]


def test_unexpected_error_fails_only_that_file(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path, monkeypatch: Any
) -> None:
    port, fp = sftp_server
    remote = tmp_path / "out" / "X_CDRTrafficDetail_1.csv"
    remote.write_text(HEADER + "".join(LINES))
    sid, cid = _setup(admin, port, fp, tmp_path / "cdr")

    def boom(*a: Any, **k: Any) -> Any:
        raise RuntimeError("kaboom")

    monkeypatch.setattr(cdr_import, "_match", boom)
    run = _sync(admin, sid, cid)["last_run"]
    assert run["ok"] is False and run["files_failed"] == 1
    f = admin.get(f"{CDR}/files").json()["items"][0]
    assert f["status"] == "failed" and "RuntimeError: kaboom" in f["error"]
    assert f["rows_imported"] == 0
    recs = admin.get(f"{CDR}/records", params={"day_from": "2026-11-01"}).json()
    assert recs["total"] == 0  # nothing from the failed file was added

    monkeypatch.undo()
    r = admin.post(f"{CDR}/files/{f['id']}/import")
    assert r.json()["status"] == "imported" and r.json()["rows_imported"] == 3


def test_missing_rates_lists_countries_without_a_rate(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path
) -> None:
    port, fp = sftp_server
    remote = tmp_path / "out" / "X_CDRTrafficDetail_1.csv"
    remote.write_text(HEADER + LINES[0] + LINES[1] + "R9;;;2026-12-01 12:00:00;;1;1;;DATA\n")
    sid, cid = _setup(admin, port, fp, tmp_path / "cdr")
    st = _sync(admin, sid, cid)
    run = st["last_run"]
    assert run["usage"]["unpriced"] == 2  # no rate card: R1 and R2 (JP); R9 has no SIM id
    f = admin.get(f"{CDR}/files").json()["items"][0]
    for params in ({"file_id": f["id"]}, {"run_id": run["id"]}):
        got = admin.get(f"{CDR}/missing-rates", params=params)
        assert got.status_code == 200, got.text
        gaps = got.json()["suppliers"]
        assert [(g["country_iso2"], g["usage_type"], g["records"], g["reason"]) for g in gaps] == [
            ("JP", "data", 2, "no_rate")
        ]
        assert gaps[0]["supplier_name"] == "Tata" and gaps[0]["first_day"] == "2026-12-01"
        assert gaps[0]["networks"] == ["44010"]
    assert admin.get(f"{CDR}/missing-rates").status_code == 422


def test_sync_timer_is_set_on_the_cdr_page(
    admin: Session, sftp_server: tuple[int, str], tmp_path: Path
) -> None:
    port, fp = sftp_server
    sid, cid = _setup(admin, port, fp, tmp_path / "cdr")
    url = f"{CDR}/suppliers/{sid}/connections/{cid}/schedule"
    r = admin.put(url, json={"sync_every": "60"})
    assert r.status_code == 200, r.text
    assert r.json()["sync_every"] == 60 and r.json()["next_sync"] is not None
    conn = admin.get(f"{SUP}/{sid}").json()["connections"][0]
    assert conn["settings"]["sync_every"] == "60"  # the same setting as the connection's
    assert admin.put(url, json={"sync_every": "7"}).status_code == 422
    off = admin.put(url, json={"sync_every": ""}).json()
    assert off["sync_every"] == 0 and off["next_sync"] is None
