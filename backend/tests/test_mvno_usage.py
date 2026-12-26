"""Usage files of MVNO suppliers: the subscriber's allowance, roaming on the next bill, and the
price list (packages and roaming rates) from a file."""

from __future__ import annotations

import io
from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import func, select

from app.core.config import Settings
from app.models import MvnoUsage, RatedCharge, UsageRecord
from app.services import mvno_billing
from tests.conftest import Session
from tests.mvno_helpers import API, Clock, Post, Provider, Shopper, load_sims, market
from tests.test_inventory import iccid

CDR = "/api/v1/supplier-cdr"
HEAD = ("Record ID,ICCID,IMSI,MSISDN,Usage Type,Start Time,End Time,Total Bytes,Duration,"
        "SMS Count,MCCMNC,Country,Network")  # fmt: skip
MB = 1024 * 1024


@pytest.fixture
def stripe(settings: Settings) -> Iterator[Provider]:
    fake = Provider()
    settings.stripe_api_base = fake.url
    yield fake
    fake.server.shutdown()


@pytest.fixture
def post() -> Post:
    return Post()


class Folder:
    """A CDR connection of the supplier whose files are put in its local folder."""

    def __init__(self, admin: Session, sid: str, path: Path) -> None:
        self.admin, self.sid, self.path, self.n = admin, sid, path, 0
        path.mkdir()
        r = admin.put(f"/api/v1/suppliers/{sid}/connections", json={"connections": [{
            "name": "CDR", "purpose": "usage", "environment": "production", "protocol": "sftp",
            "base_url": "sftp://127.0.0.1:1/out", "auth_type": "basic", "username": "cdr",
            "secret": "sftp-Passw0rd-1", "adapter": "sftp",
            "settings": {"local_folder": str(path)}}]})  # fmt: skip
        assert r.status_code == 200, r.text
        self.cid = r.json()["connections"][-1]["id"]

    def read(self, *rows: str, name: str | None = None) -> dict[str, Any]:
        self.n += 1
        name = name or f"cdr-{self.n}.csv"
        (self.path / name).write_text("\n".join([HEAD, *rows]) + "\n")
        r = self.admin.post(f"{CDR}/suppliers/{self.sid}/connections/{self.cid}/sync",
                            json={"download": False})  # fmt: skip
        assert r.status_code == 200, r.text
        files = self.admin.get(f"{CDR}/files", params={"supplier_id": self.sid}).json()["items"]
        return dict(next(f for f in files if f["name"] == name))


def row(n: str, kind: str, when: Any, country: str, *, sim: int = 1, mb: float = 0,
        seconds: int = 0, sms: int = 0, by: str = "iccid") -> str:  # fmt: skip
    ids = [iccid(sim) if by == "iccid" else "", "",
           f"4477009{sim:05d}" if by == "msisdn" else ""]  # fmt: skip
    at = when.strftime("%Y-%m-%dT%H:%M:%SZ")
    return ",".join([n, *ids, kind, at, at, str(int(mb * MB)), str(seconds), str(sms), "",
                     country, ""])  # fmt: skip


def _detail(admin: Session, sub: str) -> dict[str, Any]:
    return dict(admin.get(f"{API}/subscribers/{sub}").json())


def _db(admin: Session) -> Any:
    return admin.client.app.state.database.session()  # type: ignore[attr-defined]


def test_usage_file_reaches_the_subscriber_and_the_next_bill(
    admin: Session, stripe: Provider, post: Post, monkeypatch: Any, tmp_path: Path
) -> None:
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy()
    cdrs = Folder(admin, shop["sid"], tmp_path / "cdr")
    now = clock.now + timedelta(minutes=5)
    f = cdrs.read(
        row("A1", "DATA", now, "GB", mb=400),
        row("A2", "VOICE", now, "GB", seconds=90),
        row("A3", "SMS", now, "GB", sms=4),
        row("A4", "DATA", now, "FR", mb=50, by="msisdn"),
        row("A5", "VOICE", now, "FR", seconds=240),
        row("A6", "Voice MT", now, "FR", seconds=60),
        row("A7", "DATA", now, "JP", mb=10),  # no roaming rate there
        row("A8", "DATA", now, "GB", mb=1, sim=3),  # a SIM nobody has yet
        row("A9", "DATA", now, "GB", mb=1, sim=77),  # not one of ours
    )
    assert (f["rows_imported"], f["rows_unmatched"]) == (9, 1), f

    mine = ann.mine()[0]
    used = mine["used"]
    assert (used["data_mb"], used["minutes"], used["sms"]) == (400, 1.5, 4)
    # +20% and +50% on 0.01, 0.20 and 0.05: 50 MB, 4 minutes out, 1 minute in.
    lines = {(x["country"], x["kind"]): x["amount"] for x in mine["roaming_lines"]}
    assert lines == {("FR", "data_mb"): 0.9, ("FR", "call_out"): 1.44, ("FR", "call_in"): 0.09}
    assert mine["roaming_waiting"] == pytest.approx(2.43)
    d = _detail(admin, sub)
    assert d["month"]["data_mb"] == 400 and d["month"]["unpriced"] == ["JP"]
    assert d["plan"]["data_mb"] == 2048

    # The travel rating leaves these records alone; the one with no SIM is still its business.
    with _db(admin) as db:
        ids = select(UsageRecord.id).where(UsageRecord.match_status == "mvno")
        assert db.scalar(select(func.count()).select_from(ids.subquery())) == 8
        assert db.scalar(select(func.count()).select_from(RatedCharge).where(
            RatedCharge.usage_id.in_(ids))) == 0  # fmt: skip

    # The same records again add nothing; more use grows the line.
    f = cdrs.read(row("A4", "DATA", now, "FR", mb=50), row("B1", "DATA", now, "FR", mb=50))
    assert (f["rows_imported"], f["rows_duplicate"]) == (1, 1)
    mine = ann.mine()[0]
    assert len(mine["roaming_lines"]) == 3 and mine["roaming_waiting"] == pytest.approx(3.33)

    # A rate for Japan: what waited is priced at once.
    rates = {"currency": "USD", "confirm_live": True, "rows": [
        {"country_iso2": "FR", "data_mb": "0.01", "call_out": "0.20", "call_in": "0.05"},
        {"country_iso2": "JP", "data_mb": "0.10"}]}  # fmt: skip
    r = admin.put(f"{API}/suppliers/{shop['sid']}/roaming", json=rates)
    assert r.status_code == 200, r.text
    assert ann.mine()[0]["roaming_waiting"] == pytest.approx(5.13)
    assert _detail(admin, sub)["month"]["unpriced"] == []

    clock.days_to_end(sub, 2)
    ann.finish(ann.do(sub, "pay").json()["checkout_url"])
    b = _detail(admin, sub)["bills"][0]
    assert (b["plan_amount"], b["roaming_amount"], b["amount"]) == (20, 5.13, 25.13)
    # Paid early: this month's use is still shown until the new month starts.
    assert ann.mine()[0]["used"]["data_mb"] == 400
    # Later use goes on a new line, not on the paid bill.
    cdrs.read(row("C1", "DATA", clock.now, "FR", mb=10))
    assert ann.mine()[0]["roaming_waiting"] == pytest.approx(0.18)
    clock.to(clock.now + timedelta(days=5))
    assert ann.mine()[0]["used"]["data_mb"] == 0


def test_less_than_a_cent_waits_and_a_removed_line_stays_away(
    admin: Session, stripe: Provider, post: Post, monkeypatch: Any, tmp_path: Path
) -> None:
    shop = market(admin)
    clock = Clock(admin, monkeypatch, post)
    ann = Shopper(admin, shop, stripe, monkeypatch)
    sub = ann.buy()
    cdrs = Folder(admin, shop["sid"], tmp_path / "cdr")
    cdrs.read(row("A1", "DATA", clock.now, "FR", mb=0.25))  # 0.0045
    assert ann.mine()[0]["roaming_waiting"] == 0
    cdrs.read(row("A2", "DATA", clock.now, "FR", mb=0.75))
    assert ann.mine()[0]["roaming_waiting"] == pytest.approx(0.02)
    line = _detail(admin, sub)["usage"][0]
    assert line["quantity"] == 1
    r = admin.delete(f"{API}/subscribers/{sub}/usage/{line['id']}")
    assert r.status_code == 200, r.text
    cdrs.read(row("A3", "DATA", clock.now, "FR", mb=10))
    assert ann.mine()[0]["roaming_waiting"] == pytest.approx(0.18)


def test_records_read_before_the_sim_was_loaded(
    admin: Session, stripe: Provider, post: Post, monkeypatch: Any, tmp_path: Path
) -> None:
    shop = market(admin, sims=0)
    cdrs = Folder(admin, shop["sid"], tmp_path / "cdr")
    now = mvno_billing.utcnow()
    first = cdrs.read(row("A1", "DATA", now, "GB", mb=100), row("A2", "DATA", now, "FR", mb=100))
    assert first["rows_unmatched"] == 2
    assert load_sims(admin, shop["sid"], 1, 2).status_code == 200
    shop["plan"] = admin.get(f"{API}/plans", params={"tenant_id": shop["pid"]}).json()["plans"][0][
        "id"
    ]
    ann = Shopper(admin, shop, stripe, monkeypatch)
    ann.buy()
    assert ann.mine()[0]["used"]["data_mb"] == 0
    cdrs.read(row("A3", "DATA", now, "GB", mb=1))
    mine = ann.mine()[0]
    assert mine["used"]["data_mb"] == 101 and mine["roaming_waiting"] == pytest.approx(1.8)
    files = admin.get(f"{CDR}/files", params={"supplier_id": shop["sid"]}).json()["items"]
    assert [f["rows_unmatched"] for f in files] == [0, 0]
    st = admin.get(f"{CDR}/suppliers/{shop['sid']}/connections/{cdrs.cid}").json()
    assert st["unmatched"] == 0
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(MvnoUsage)) == 3
        assert db.scalar(select(func.count()).select_from(RatedCharge).where(
            RatedCharge.usage_id.is_not(None))) == 0  # fmt: skip


PACKAGES = ["Package code", "Package name", "Country", "Data (MB)", "Voice (minutes)",
            "SMS", "Currency", "Cost 1 month", "Cost 3 months",
            "Cost 6 months", "Cost 12 months"]  # fmt: skip
ROAMING = ["Country", "Country code", "Currency", "Data per MB", "Call made per min",
           "Call received per min", "SMS each"]  # fmt: skip


def _xlsx(packages: list[list[Any]], roaming: list[list[Any]]) -> bytes:
    wb = Workbook()
    a, b = wb.worksheets[0], wb.create_sheet("Roaming rates")
    for ws, rows in ((a, [PACKAGES, *packages]), (b, [ROAMING, *roaming])):
        for x in rows:
            ws.append(x)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_price_list_from_a_file(admin: Session, stripe: Provider) -> None:
    shop = market(admin, sims=0)
    url = f"{API}/suppliers/{shop['sid']}/import"

    def send(data: bytes, name: str = "list.xlsx", **form: str) -> Any:
        return admin.post(url, data=form, files={"file": (name, data)})

    book = _xlsx(
        [["UK2", "UK UK2", "GB", 2048, 100, 200, "USD", 10, None, None, 100],  # as it is
         ["UK-MAX", "UK Max", "United Kingdom", "Unlimited", 3000, None, "USD", 13, 37.05, 70.2,
          132.6],
         ["BAD", "Bad", "Nowhere", 1, 1, 1, "USD", 1, None, None, None]],
        [["France", "FR", "USD", 0.01, 0.25, 0.05, 0.04],
         ["Spain", "ES", "USD", 0.01, 0.2, 0.05, 0.04]],
    )  # fmt: skip
    r = send(book)
    assert r.status_code == 200, r.text
    d = r.json()
    assert [(p["code"], p["action"], bool(p["errors"])) for p in d["packages"]] == [
        ("UK2", "same", False), ("UK-MAX", "new", False), ("BAD", "new", True)]  # fmt: skip
    assert [(x["country_iso2"], x["action"]) for x in d["roaming"]] == [
        ("FR", "change"), ("ES", "new")]  # fmt: skip
    assert (d["good"], d["wrong"], d["changes"], d["live"], d["saved"]) == (4, 1, 3, True, False)

    assert send(book, apply="true").status_code == 422  # a wrong row
    r = send(book, apply="true", skip_errors="true")
    assert r.status_code == 409 and r.json()["detail"][0] == "confirm_live"
    r = send(book, apply="true", skip_errors="true", confirm_live="true")
    assert r.status_code == 200 and r.json()["saved"], r.text
    rows = {p["code"]: p for p in admin.get(f"{API}/packages").json()["packages"]}
    assert set(rows) == {"UK2", "UK-MAX"}
    assert rows["UK-MAX"]["data_unlimited"] and rows["UK-MAX"]["sms_count"] is None
    assert rows["UK-MAX"]["costs"] == {"1": "13.00", "3": "37.05", "6": "70.20", "12": "132.60"}
    rates = admin.get(f"{API}/suppliers/{shop['sid']}/roaming").json()["rows"]
    # Turkey wasn't in the file and stays.
    assert {x["country_iso2"]: x["call_out"] for x in rates} == {"FR": 0.25, "ES": 0.2, "TR": 0.5}
    assert send(book, apply="true", skip_errors="true").status_code == 422  # nothing new

    # A CSV of one kind; another currency for only some countries is refused.
    text = ",".join(ROAMING) + "\nFrance,FR,EUR,0.01,0.2,0.05,0.04\n"
    d = send(text.encode(), "roaming.csv").json()
    assert d["wrong"] == 1 and "USD" in d["roaming"][0]["errors"][0]
    assert send(b"a,b\n1,2\n", "x.csv").status_code == 422
    # Packages are for the supplier's one country: another is refused, none is filled in.
    text = "Code,Name,Country,Data (MB),Currency,Cost 1 month\nX1,X1,FR,1,USD,1\nX2,X2,,1,USD,1\n"
    d = send(text.encode(), "packages.csv").json()
    assert "GB" in d["packages"][0]["errors"][0] and not d["packages"][1]["errors"], d

    # The sample file can be loaded as it is.
    r = admin.get(f"{API}/price-list/template")
    assert load_workbook(io.BytesIO(r.content)).sheetnames == ["Packages", "Roaming rates"]
    d = send(r.content).json()
    assert d["wrong"] == 0 and d["packages"][0]["costs"]["3"], d
