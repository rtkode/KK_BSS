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
    unmatched = admin.get(f"{CDR}/records", params={"match": "unmatched"}).json()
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
    voice = admin.get(f"{CDR}/records", params={"usage_type": "voice"}).json()["items"]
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
    rec = admin.get(f"{CDR}/records").json()["items"][0]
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
