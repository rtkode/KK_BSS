"""Suppliers & Inventory > rate cards: import, versions, rates in force, files, tele2 import."""

from __future__ import annotations

import io
from collections.abc import Iterator
from dataclasses import asdict
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import create_engine, text

from app.core.instance import DatabaseConfig
from app.main import create_app
from tests.conftest import Session, complete_first_login, db_config, make_settings, reset_database
from tests.test_network import partner_with_admin
from tests.test_suppliers import API, COMPANY, LEGACY_SCHEMA, OLD_ID

TODAY = date.today()
# Publishing rates reaches the running system and has to be confirmed.
LIVE = {"confirm_live": True}
SOON = TODAY + timedelta(days=30)

# The template the team already uses (no effective date column).
TEMPLATE = (
    "Country Name,Data/Min Rate,Per SMS Rate,Voice Call Per Min Rate,Voice MT Per Min Rate\n"
    "United States,0.0050,0.0010,0.0200,0.0150\n"
    "United Kingdom,0.0045,0.0009,0.0180,0.0140\n"
)


def _supplier(admin: Session, **changes: Any) -> str:
    r = admin.post(API, json=COMPANY | changes)
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


def with_ids(content: str) -> str:
    """A CSV with a Supplier Country ID for every row (required on import), unless it has the
    column already: most tests aren't about the ID. Each country's ID is "ID-" + its first
    cell, so rows of one country share it."""
    lines = content.split("\n")
    head = next((i for i, x in enumerate(lines) if "country" in x.lower()), None)
    if head is None or "supplier country id" in lines[head].lower():
        return content
    sep = ";" if ";" in lines[head] and "," not in lines[head] else ","
    lines[head] += sep + "Supplier Country ID"
    for i in range(head + 1, len(lines)):
        if lines[i].strip():
            lines[i] += sep + "ID-" + lines[i].split(sep)[0].strip().upper()
    return "\n".join(lines)


def _upload(admin: Session, sid: str, content: str | bytes, *, filename: str = "rates.csv",
            apply: bool = False, ids: bool = True, **form: Any) -> Any:  # fmt: skip
    if isinstance(content, str) and ids:
        content = with_ids(content)
    data = content.encode() if isinstance(content, str) else content
    fields = {"apply": str(apply).lower(), **{k: str(v) for k, v in form.items()}}
    return admin.post(f"{API}/{sid}/rate-cards/import", files={"file": (filename, data)},
                      data=fields)  # fmt: skip


def _by_country(lines: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {ln["country_iso2"] + (":" + ln["network"] if ln["network"] else ""): ln
            for ln in lines}  # fmt: skip


def test_import_preview_then_publish(admin: Session) -> None:
    sid = _supplier(admin)
    # No date anywhere: every row says so.
    r = _upload(admin, sid, TEMPLATE).json()
    assert len(r["errors"]) == 2 and "effective date" in r["errors"][0]["messages"][0]

    r = _upload(admin, sid, TEMPLATE, effective_from=TODAY.isoformat(), currency="usd")
    preview = r.json()
    assert r.status_code == 200 and preview["errors"] == []
    assert preview["applied"] is False and preview["rows"] == 2
    assert preview["versions"][0]["changes"]["new"] == 2
    us = _by_country(preview["preview"])["US"]
    assert (us["data_per_mb"], us["sms"], us["voice_mo"], us["voice_mt"]) == (
        0.005,
        0.001,
        0.02,
        0.015,
    )
    assert admin.get(f"{API}/{sid}/rate-cards").json() == []

    done = _upload(admin, sid, TEMPLATE, apply=True, effective_from=TODAY.isoformat(),
                   currency="USD", name="Launch prices").json()  # fmt: skip
    card = done["created"][0]
    assert (card["version"], card["status"], card["state"], card["lines"]) == (
        1,
        "draft",
        "draft",
        2,
    )
    assert card["source"] == "upload" and card["source_file"] == "rates.csv"
    # A draft isn't used yet.
    assert admin.get(f"{API}/{sid}/rates").json()["lines"] == []

    # Publishing reaches the running system: it has to be confirmed on purpose.
    r = admin.post(f"{API}/{sid}/rate-cards/{card['id']}/publish")
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_live"]
    r = admin.post(f"{API}/{sid}/rate-cards/{card['id']}/publish", json={"confirm_live": False})
    assert r.status_code == 409
    pub = admin.post(f"{API}/{sid}/rate-cards/{card['id']}/publish", json=LIVE).json()
    assert (pub["status"], pub["state"]) == ("published", "current")
    eff = admin.get(f"{API}/{sid}/rates").json()
    assert sorted(ln["country_iso2"] for ln in eff["lines"]) == ["GB", "US"]
    assert eff["currencies"] == ["USD"] and eff["lines"][0]["version"] == 1
    # Published versions are fixed.
    assert admin.post(f"{API}/{sid}/rate-cards/{card['id']}/publish", json=LIVE).status_code == 409
    assert admin.delete(f"{API}/{sid}/rate-cards/{card['id']}").status_code == 409

    audit = admin.get("/api/v1/audit-logs", params={"action": "supplier.rates"}).json()
    actions = {a["action"] for a in audit["items"]}
    assert {"supplier.rates.imported", "supplier.rates.published"} <= actions


def test_updates_networks_schedules_and_history(admin: Session) -> None:
    sid = _supplier(admin)
    _upload(admin, sid, TEMPLATE, apply=True, effective_from=TODAY.isoformat())
    v1 = admin.get(f"{API}/{sid}/rate-cards").json()[0]
    admin.post(f"{API}/{sid}/rate-cards/{v1['id']}/publish", json=LIVE)

    # An update with two dates: today (UK cheaper, a Vodafone DE line) and next month
    # (US ends: an update line with no rates).
    update = (
        "Country,Network,MCCMNC,Data per MB,SMS,Voice MO,Voice MT,Effective Date\n"
        f"UK,,,0.004,0.0009,0.018,0.014,{TODAY.isoformat()}\n"
        f"Germany,Vodafone,26202,0.006,,,,{TODAY.isoformat()}\n"
        f"USA,,,,,,,{SOON.strftime('%d/%m/%Y')}\n"
    )
    pre = _upload(admin, sid, update, mode="partial").json()
    assert pre["errors"] == []
    assert [v["changes"] for v in pre["versions"]] == [
        {"new": 1, "removed": 0, "up": 0, "down": 1, "mixed": 0, "same": 0},
        {"new": 0, "removed": 1, "up": 0, "down": 0, "mixed": 0, "same": 0},
    ]
    done = _upload(admin, sid, update, mode="partial", apply=True).json()
    assert [c["effective_from"] for c in done["created"]] == [TODAY.isoformat(), SOON.isoformat()]
    for c in done["created"]:
        admin.post(f"{API}/{sid}/rate-cards/{c['id']}/publish", json=LIVE)
    states = {c["version"]: c["state"] for c in admin.get(f"{API}/{sid}/rate-cards").json()}
    # One version is live at a time: v2 holds every rate in force (it was published as the
    # whole price list), v1 is offline.
    assert states == {1: "superseded", 2: "current", 3: "scheduled"}

    now = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert sorted(now) == ["DE:Vodafone", "GB", "US"]
    assert now["GB"]["data_per_mb"] == 0.004 and now["GB"]["version"] == 2
    assert now["US"]["version"] == 2 and now["DE:Vodafone"]["mccmnc"] == "26202"
    eff = admin.get(f"{API}/{sid}/rates").json()
    assert eff["next_change"]["version"] == 3
    later = _by_country(admin.get(f"{API}/{sid}/rates", params={"on": SOON.isoformat()}).json()
                        ["lines"])  # fmt: skip
    assert sorted(later) == ["DE:Vodafone", "GB"]

    hist = admin.get(f"{API}/{sid}/rates/history", params={"country": "gb"}).json()
    assert [(h["version"], h["lines"][0]["data_per_mb"]) for h in hist] == [
        (3, 0.004), (2, 0.004), (1, 0.0045),
    ]  # fmt: skip

    # A scheduled version can be taken back; one in force can't.
    v3 = done["created"][1]["id"]
    assert admin.post(f"{API}/{sid}/rate-cards/{v3}/withdraw").json()["state"] == "withdrawn"
    assert admin.post(f"{API}/{sid}/rate-cards/{v1['id']}/withdraw").status_code == 409
    later = admin.get(f"{API}/{sid}/rates", params={"on": SOON.isoformat()}).json()["lines"]
    assert "US" in _by_country(later)

    cmp = admin.get(f"{API}/rates/compare").json()
    assert [s["id"] for s in cmp["suppliers"]] == [sid]
    de = next(c for c in cmp["countries"] if c["iso2"] == "DE")
    assert de["offers"][0]["data_per_mb"] == 0.006 and de["offers"][0]["networks"] == 1


def test_file_errors_are_listed_and_block_the_import(admin: Session) -> None:
    sid = _supplier(admin)
    bad = (
        "Country Name;Data/MB Rate;Per SMS Rate\n"
        "Germny;0,005;0.001\n"
        "France;abc;-1\n"
        "Spain;0.004;\n"
        "Spain;0.004;\n"
        "Italy;;\n"
    )
    r = _upload(admin, sid, bad, effective_from=TODAY.isoformat()).json()
    issues = {e["row"]: e["messages"] for e in r["errors"]}
    assert issues[2] == ["Unknown country: Germny. Did you mean Germany?"]
    assert issues[3] == ["Data/MB: not a number.", "SMS: can't be below 0."]
    assert issues[5] == ["Same country and network as row 4."]
    # A row with no rates but a Supplier Country ID is listed, flagged as having no data rate;
    # without the ID (say a template row left unfilled) it's left out, with a warning.
    assert 6 not in issues
    assert {w["row"]: w["messages"] for w in r["warnings"]}[6] == ["no_data_rate"]
    assert 4 not in issues
    blocked = _upload(admin, sid, bad, effective_from=TODAY.isoformat(), apply=True)
    assert blocked.status_code == 422 and blocked.json()["detail"] == "rate_file_has_errors"
    assert admin.get(f"{API}/{sid}/rate-cards").json() == []

    nohead = _upload(admin, sid, "a,b\n1,2\n", effective_from=TODAY.isoformat())
    assert nohead.status_code == 422
    assert _upload(admin, sid, b"x", filename="rates.pdf").status_code == 422


def test_skip_rows_with_errors_and_import_the_rest(admin: Session) -> None:
    sid = _supplier(admin)
    base = TEMPLATE + "France,0.006,0.001,0.02,0.015\n"
    done = _upload(admin, sid, base, apply=True, effective_from=TODAY.isoformat()).json()
    admin.post(f"{API}/{sid}/rate-cards/{done['created'][0]['id']}/publish", json=LIVE)

    # A full list with two bad rows: an unknown country and a bad UK rate.
    bad = (
        "Country Name,Data/MB,SMS,Voice MO,Voice MT\n"
        "United States,0.004,0.001,0.02,0.015\n"
        "United Kingdom,abc,0.0009,0.018,0.014\n"
        "Congo,0.01,0.002,0.03,0.02\n"
    )
    pre = _upload(admin, sid, bad, effective_from=SOON.isoformat()).json()
    assert sorted(e["row"] for e in pre["errors"]) == [3, 4]
    assert pre["skipped"] == 2 and pre["kept"] == 1
    # Skipping keeps the UK's current rate; France isn't in the file, so it ends.
    assert pre["versions"][0]["lines"] == 2
    assert pre["versions"][0]["changes"] == {"new": 0, "removed": 1, "up": 0, "down": 1,
                                             "mixed": 0, "same": 1}  # fmt: skip
    assert {w["row"]: w["messages"] for w in pre["warnings"]}[3] == ["skipped_kept"]

    # Without skip_errors nothing is saved.
    blocked = _upload(admin, sid, bad, effective_from=SOON.isoformat(), apply=True)
    assert blocked.status_code == 422 and blocked.json()["detail"] == "rate_file_has_errors"
    ok = _upload(admin, sid, bad, effective_from=SOON.isoformat(), apply=True,
                 skip_errors="true").json()  # fmt: skip
    card = ok["created"][0]
    assert card["lines"] == 2 and ok["skipped"] == 2
    lines = _by_country(admin.get(f"{API}/{sid}/rate-cards/{card['id']}").json()["items"])
    assert sorted(lines) == ["GB", "US"]
    assert lines["GB"]["data_per_mb"] == 0.0045 and lines["US"]["data_per_mb"] == 0.004

    # Changes only: a skipped row simply changes nothing.
    part = _upload(admin, sid, bad, mode="partial", effective_from=SOON.isoformat(),
                   apply=True, skip_errors="true").json()  # fmt: skip
    assert part["kept"] == 0 and part["created"][0]["lines"] == 1

    # A file where every row is bad has nothing to import, even when skipping.
    worse = "Country Name,Data/MB\nCongo,0.01\n"
    none = _upload(admin, sid, worse, effective_from=SOON.isoformat(), apply=True,
                   skip_errors="true")  # fmt: skip
    assert none.status_code == 422


def test_import_a_file_into_a_draft_version(admin: Session) -> None:
    sid = _supplier(admin)
    base = TEMPLATE + "France,0.006,0.001,0.02,0.015\n"
    done = _upload(admin, sid, base, apply=True, effective_from=TODAY.isoformat()).json()
    admin.post(f"{API}/{sid}/rate-cards/{done['created'][0]['id']}/publish", json=LIVE)
    draft = admin.post(f"{API}/{sid}/rate-cards", json={
        "mode": "full", "effective_from": SOON.isoformat(), "currency": "USD",
        "copy_from": "current"}).json()  # fmt: skip
    url = f"{API}/{sid}/rate-cards/{draft['id']}/import"

    def send(content: str, **form: Any) -> Any:
        fields = {k: str(v).lower() for k, v in form.items()}
        return admin.post(url, files={"file": ("new.csv", with_ids(content).encode())},
                          data=fields)  # fmt: skip

    sheet = (
        "Country Name,Data/MB,SMS,Voice MO,Voice MT,Effective Date\n"
        "United States,0.004,0.001,0.02,0.015,\n"
        "Germany,0.007,,,,\n"
        "United Kingdom,abc,,,,\n"
        f"Spain,0.004,,,,{TODAY.isoformat()}\n"
    )
    # Update: the file changes US, adds DE; the bad UK row and a row for another date are
    # errors; France stays as copied into the draft.
    pre = send(sheet, how="update").json()
    assert sorted(e["row"] for e in pre["errors"]) == [4, 5]
    assert "this version starts on" in pre["errors"][1]["messages"][0]
    assert pre["versions"][0]["lines"] == 4
    assert send(sheet, how="update", apply=True).status_code == 422
    ok = send(sheet, how="update", apply=True, skip_errors=True).json()
    assert ok["applied"] and ok["created"][0]["lines"] == 4
    card = admin.get(f"{API}/{sid}/rate-cards/{draft['id']}").json()
    lines = _by_country(card["items"])
    assert sorted(lines) == ["DE", "FR", "GB", "US"]
    assert lines["US"]["data_per_mb"] == 0.004 and lines["GB"]["data_per_mb"] == 0.0045
    assert card["source"] == "upload" and card["status"] == "draft"

    # Replace: only the file's rows; the skipped UK row keeps the draft's line.
    rep = send(sheet, how="replace", apply=True, skip_errors=True).json()
    assert rep["kept"] == 1
    lines = _by_country(admin.get(f"{API}/{sid}/rate-cards/{draft['id']}").json()["items"])
    assert sorted(lines) == ["DE", "GB", "US"]

    # A published version can't be imported into.
    pub = done["created"][0]["id"]
    r = admin.post(f"{API}/{sid}/rate-cards/{pub}/import", files={"file": ("a.csv", b"x")})
    assert r.status_code == 409


def test_choose_rates_rows_and_leave_bad_rates_empty(admin: Session) -> None:
    sid = _supplier(admin)
    base = TEMPLATE + "France,0.006,0.001,0.02,0.015\n"
    done = _upload(admin, sid, base, apply=True, effective_from=TODAY.isoformat()).json()
    admin.post(f"{API}/{sid}/rate-cards/{done['created'][0]['id']}/publish", json=LIVE)
    # A data-only supplier's sheet: voice and SMS say "n/a", "-" or are bad; one data rate too.
    # No Supplier Country ID column: each country keeps the ID it already has.
    sheet = (
        "Country Name,Data/MB,SMS,Voice MO,Voice MT\n"
        "United States,0.004,-,n/a,\n"
        "United Kingdom,0.003,abc,,\n"
        "France,xyz,0.001,,\n"
    )
    day = SOON.isoformat()
    pre = _upload(admin, sid, sheet, ids=False, effective_from=day).json()
    assert sorted(e["row"] for e in pre["errors"]) == [3, 4] and pre["bad_rates"] == 2

    # Data only: SMS and voice are imported empty and their problems don't count.
    data = _upload(admin, sid, sheet, ids=False, effective_from=day, fields="data_per_mb").json()
    assert [e["row"] for e in data["errors"]] == [4]
    # Bad rates left empty: France has no rate left, so it's left out of the full list.
    blank = _upload(admin, sid, sheet, ids=False, effective_from=day, fields="data_per_mb",
                    blank_bad="true").json()  # fmt: skip
    assert blank["errors"] == []
    warns = {w["row"]: w["messages"] for w in blank["warnings"]}
    assert "bad_left_empty" in warns[4] and "skipped_blank" in warns[4]

    # Leave the UK out: in a full list it keeps its current rate; it shows as left out.
    out = _upload(admin, sid, sheet, ids=False, effective_from=day, fields="data_per_mb",
                  blank_bad="true", exclude="3").json()  # fmt: skip
    assert out["left_out"] == 1 and out["kept"] == 1
    gb = [ln for ln in out["preview"] if ln["country_iso2"] == "GB"]
    assert len(gb) == 1 and gb[0]["left_out"] and gb[0]["row"] == 3
    ok = _upload(admin, sid, sheet, ids=False, effective_from=day, fields="data_per_mb",
                 blank_bad="true", exclude="3", apply=True).json()  # fmt: skip
    card = admin.get(f"{API}/{sid}/rate-cards/{ok['created'][0]['id']}").json()
    lines = _by_country(card["items"])
    assert sorted(lines) == ["GB", "US"]
    assert lines["US"]["data_per_mb"] == 0.004 and lines["US"]["sms"] is None
    assert lines["US"]["voice_mo"] is None and lines["GB"]["data_per_mb"] == 0.0045

    # The same choices work when importing into a draft.
    url = f"{API}/{sid}/rate-cards/{ok['created'][0]['id']}/import"
    r = admin.post(url, files={"file": ("s.csv", sheet.encode())},
                   data={"how": "update", "fields": "data_per_mb", "blank_bad": "true",
                         "exclude": "2", "apply": "true"})  # fmt: skip
    assert r.status_code == 200, r.text
    assert r.json()["left_out"] == 1


def test_two_data_rate_columns_and_a_code_column(admin: Session) -> None:
    sid = _supplier(admin)
    # A supplier's own layout: rates "per MB" (no "data" in the heading), two of them, and a
    # Code column that finds countries whose name isn't known.
    sheet = (
        "Country,Code,Operator,IMSI,Cost Rate/MB,Selling Rate/MB\n"
        "Afghanistan,AF,,,0.00517,0.0049\n"
        "Palestinian Territory,PS,,,0.004,0.0038\n"
    )
    r = _upload(admin, sid, sheet, effective_from=TODAY.isoformat()).json()
    assert r["errors"] == [] and r["warnings"] == []
    cols = {c["header"]: c["field"] for c in r["columns"]}
    assert cols == {"Country": "country", "Code": "code", "Operator": "network", "IMSI": None,
                    "Cost Rate/MB": "data_per_mb", "Selling Rate/MB": "?data_per_mb",
                    "Supplier Country ID": "supplier_ref"}  # fmt: skip
    assert _by_country(r["preview"])["AF"]["data_per_mb"] == 0.00517
    r = _upload(admin, sid, sheet, effective_from=TODAY.isoformat(), columns="data_per_mb=5").json()
    assert {c["header"]: c["field"] for c in r["columns"]}["Selling Rate/MB"] == "data_per_mb"
    assert _by_country(r["preview"])["PS"]["data_per_mb"] == 0.0038


def test_excel_download_can_be_uploaded_again(admin: Session) -> None:
    sid = _supplier(admin)
    done = _upload(admin, sid, TEMPLATE, apply=True, effective_from=TODAY.isoformat()).json()
    cid = done["created"][0]["id"]
    admin.post(f"{API}/{sid}/rate-cards/{cid}/publish", json=LIVE)

    x = admin.get(f"{API}/{sid}/rate-cards/{cid}/export", params={"format": "xlsx"})
    assert x.status_code == 200 and "GLO_TEL-rate-card-v1" in x.headers["content-disposition"]
    ws = load_workbook(io.BytesIO(x.content)).worksheets[0]
    assert ws["A1"].value == "Globetel Networks rate card"
    c = admin.get(f"{API}/{sid}/rates/export", params={"format": "csv"})
    assert c.text.lstrip("﻿").splitlines()[0].startswith("Country Name,Country Code")
    assert "United Kingdom,GB,ID-UNITED KINGDOM,,,0.0045,0.0009,0.018,0.014" in c.text

    # Same rates again: nothing changes.
    again = _upload(admin, sid, x.content, filename="back.xlsx").json()
    assert again["errors"] == [] and again["versions"][0]["changes"]["same"] == 2
    t = admin.get(f"{API}/rates/template", params={"format": "xlsx"})
    assert _upload(admin, sid, t.content, filename="t.xlsx").json()["errors"] == []


def test_supplier_template_lists_its_countries(admin: Session) -> None:
    sid = _supplier(admin)
    cov = [{"country_iso2": "DE", "networks": [{"name": "Vodafone", "mccmnc": "26202"}]},
           {"country_iso2": "FR"}]  # fmt: skip
    assert admin.put(f"{API}/{sid}/coverage", json={"countries": cov}).status_code == 200
    _upload(admin, sid, "Country Name,Data/MB Rate\nGermany,0.004\n", apply=True,
            effective_from=TODAY.isoformat())  # fmt: skip
    cid = admin.get(f"{API}/{sid}/rate-cards").json()[0]["id"]
    admin.post(f"{API}/{sid}/rate-cards/{cid}/publish", json=LIVE)

    c = admin.get(f"{API}/{sid}/rates/template", params={"format": "csv"})
    assert c.status_code == 200 and "rate-card-template.csv" in c.headers["content-disposition"]
    rows = c.text.lstrip("\ufeff").splitlines()
    assert rows[0].startswith("Country Name,Country Code")
    # France blank, today's rate already in for Germany with a network row under it; no date.
    # The Supplier Country ID is filled in where the country has one.
    assert rows[1] == "France,FR,,,,,,,,,USD,"
    assert rows[2].startswith("Germany,DE,ID-GERMANY,,,0.004,,,,,")
    assert rows[3].startswith("Germany,DE,ID-GERMANY,Vodafone,26202,,,,,,")

    # Fill in France only and import it straight back: the blank network row is skipped.
    x = admin.get(f"{API}/{sid}/rates/template", params={"format": "xlsx"})
    ws = load_workbook(io.BytesIO(x.content)).worksheets[0]
    head = next(r[0].row for r in ws.iter_rows() if r[0].value == "Country Name")
    ws.cell(row=head + 1, column=3, value="FR-77")
    ws.cell(row=head + 1, column=6, value=0.007)
    buf = io.BytesIO()
    ws.parent.save(buf)
    r = _upload(admin, sid, buf.getvalue(), filename="filled.xlsx",
                effective_from=SOON.isoformat()).json()  # fmt: skip
    assert r["errors"] == [] and r["versions"][0]["lines"] == 2
    assert [w["messages"] for w in r["warnings"]] == [["skipped_blank"]]


def test_draft_edit_copy_and_full_version_removals(admin: Session) -> None:
    sid = _supplier(admin)
    done = _upload(admin, sid, TEMPLATE, apply=True, effective_from=TODAY.isoformat()).json()
    admin.post(f"{API}/{sid}/rate-cards/{done['created'][0]['id']}/publish", json=LIVE)

    # A new draft starts from the rates in force.
    d = admin.post(
        f"{API}/{sid}/rate-cards",
        json={"effective_from": SOON.isoformat(), "currency": "USD", "mode": "full"},
    ).json()
    assert (d["version"], d["lines"], d["changes"]["same"]) == (2, 2, 2)
    lines = [{"country_iso2": "US", "data_per_mb": 0.006, "sms": 0.001},
             {"country_iso2": "fr", "network": "Orange", "mccmnc": "20801",
              "data_per_mb": 0.003}]  # fmt: skip
    saved = admin.put(f"{API}/{sid}/rate-cards/{d['id']}", json={
        "effective_from": SOON.isoformat(), "currency": "USD", "mode": "full",
        "name": "Q1", "lines": lines}).json()  # fmt: skip
    assert saved["changes"] == {"new": 1, "removed": 1, "up": 0, "down": 0, "mixed": 1,
                                "same": 0}  # fmt: skip
    assert saved["removed"][0]["country_iso2"] == "GB" and "full_removes" in saved["warnings"]
    us = _by_country(saved["items"])["US"]
    assert us["before"]["data_per_mb"] == 0.005 and round(us["pct"]["data_per_mb"], 2) == 0.2
    bad = admin.put(
        f"{API}/{sid}/rate-cards/{d['id']}",
        json={"effective_from": SOON.isoformat(), "currency": "USD", "lines": lines + lines[:1]},
    )
    assert bad.json()["detail"] == "rate_line_duplicate"
    assert admin.delete(f"{API}/{sid}/rate-cards/{d['id']}").status_code == 204


def test_partners_never_see_rates(admin: Session) -> None:
    sid = _supplier(admin)
    _, acme = partner_with_admin(admin)
    assert acme.get(f"{API}/{sid}/rates").status_code == 403
    assert acme.get(f"{API}/rates/compare").status_code == 403
    assert _upload(acme, sid, TEMPLATE, effective_from=TODAY.isoformat()).status_code == 403


def test_menu_has_rate_comparison(admin: Session) -> None:
    menu = {m["label"]: m for m in admin.get("/api/v1/menu").json()}
    pages = menu["Suppliers & Inventory"]["pages"]
    assert [p["route_path"] for p in pages] == [
        "/suppliers",
        "/s2p",
        "/inventory",
        "/promo-esims",
        "/suppliers/rates",
        "/suppliers/api-console",
        "/suppliers/cdr",
    ]


# ---------------------------------------------------------------- import from tele2

LEGACY_RATES = [
    """CREATE TABLE supplier_rates (id VARCHAR(36) PRIMARY KEY, country_name VARCHAR(255),
       data_per_mb_rate DOUBLE, per_sms_rate DOUBLE, voice_call_per_min_rate DOUBLE,
       voice_mt_per_min_rate DOUBLE, supplier_id VARCHAR(36), supplier_name VARCHAR(255),
       effective_date DATETIME, status VARCHAR(20))""",
    f"""INSERT INTO supplier_rates VALUES
       ('r1', 'Germany', 0.01, 0.02, 0.05, 0.01, '{OLD_ID}', 'PCCW Global',
        '2025-01-01 00:00:00', 'active'),
       ('r2', 'France', 0.012, 0.02, 0.06, 0.01, '{OLD_ID}', 'PCCW Global',
        '2025-01-01 00:00:00', 'active'),
       ('r3', 'Germany', 0.008, 0.02, 0.05, 0.01, '{OLD_ID}', 'PCCW Global',
        '2025-06-01 00:00:00', 'active'),
       ('r4', 'Atlantis', 0.1, 0, 0, 0, '{OLD_ID}', 'PCCW Global', '2025-06-01', 'active'),
       ('r5', 'Spain', 0.1, 0, 0, 0, 'nobody', 'Gone Ltd', '2025-06-01', 'active'),
       ('r6', 'Spain', 0.1, 0, 0, 0, '{OLD_ID}', 'PCCW Global', '2025-06-01', 'inactive')""",
]


@pytest.fixture
def legacy_admin(tmp_path: Path, fresh_db: DatabaseConfig) -> Iterator[Session]:
    legacy = DatabaseConfig(**{**asdict(db_config()), "database": f"{fresh_db.database}_legacy"})
    reset_database(legacy)
    engine = create_engine(legacy.url())
    with engine.begin() as conn:
        for sql in LEGACY_SCHEMA + LEGACY_RATES:
            conn.execute(text(sql))
    engine.dispose()
    settings = make_settings(
        tmp_path, legacy_db_host=legacy.host, legacy_db_port=legacy.port,
        legacy_db_user=legacy.user, legacy_db_password=legacy.password,
        legacy_db_name=legacy.database,
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        yield complete_first_login(c)


def test_legacy_rates_import(legacy_admin: Session) -> None:
    admin = legacy_admin
    admin.post(f"{API}/legacy/import", params={"apply": "true"})  # suppliers first
    pre = admin.post(f"{API}/rates/legacy/import").json()
    assert pre["versions"] == ["PCCW Global 2025-01-01", "PCCW Global 2025-06-01"]
    assert pre["lines"] == 3 and pre["suppliers_missing"] == ["Gone Ltd"]
    assert pre["countries_unmatched"] == ["Atlantis"]
    done = admin.post(f"{API}/rates/legacy/import", params={"apply": "true"}).json()
    assert done["applied"] is True
    cards = admin.get(f"{API}/{OLD_ID}/rate-cards").json()
    assert [(c["version"], c["mode"], c["state"]) for c in cards] == [
        (2, "full", "current"),
        (1, "full", "superseded"),
    ]
    now = _by_country(admin.get(f"{API}/{OLD_ID}/rates").json()["lines"])
    assert (now["DE"]["data_per_mb"], now["FR"]["data_per_mb"]) == (0.008, 0.012)
    card = admin.get(f"{API}/{OLD_ID}/rate-cards/{cards[1]['id']}").json()
    assert {ln["id"] for ln in card["items"]} == {"r1", "r2"}  # old ids kept
    again = admin.post(f"{API}/rates/legacy/import", params={"apply": "true"}).json()
    assert again["versions"] == [] and again["skipped_existing"] == 2


def test_rates_typed_in_and_published_at_once(admin: Session) -> None:
    sid = _supplier(admin)
    unconfirmed = admin.post(f"{API}/{sid}/rate-cards", json={
        "effective_from": TODAY.isoformat(), "mode": "partial", "publish": True,
        "lines": [{"country_iso2": "US", "data_per_mb": 0.005}]})  # fmt: skip
    assert unconfirmed.status_code == 409 and unconfirmed.json()["detail"] == ["confirm_live"]
    assert admin.get(f"{API}/{sid}/rate-cards").json() == []
    r = admin.post(f"{API}/{sid}/rate-cards", json={
        "effective_from": TODAY.isoformat(), "currency": "USD", "mode": "partial",
        "publish": True, "confirm_live": True, "lines": [
            {"country_iso2": "us", "data_per_mb": 0.005, "sms": 0.001, "voice_mo": 0.02,
             "voice_mt": 0.015},
            {"country_iso2": "DE", "network": "Vodafone", "mccmnc": "26202",
             "data_per_mb": 0.004},
        ]})  # fmt: skip
    assert r.status_code == 201, r.text
    c = r.json()
    assert (c["status"], c["state"], c["source"], c["lines"]) == ("published", "current",
                                                                  "manual", 2)  # fmt: skip
    now = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert now["US"]["voice_mt"] == 0.015 and now["DE:Vodafone"]["data_per_mb"] == 0.004
    # Publishing needs lines; a bad line is refused.
    empty = admin.post(
        f"{API}/{sid}/rate-cards", json={"effective_from": TODAY.isoformat(), "publish": True}
    )
    assert empty.json()["detail"] == "rate_card_empty"
    bad = admin.post(
        f"{API}/{sid}/rate-cards",
        json={"effective_from": TODAY.isoformat(), "lines": [{"country_iso2": "XX", "sms": 1}]},
    )
    assert bad.json()["detail"] == "country_not_found"


def _post_lines(admin: Session, sid: str, mode: str, lines: list[dict[str, Any]],
                *, publish: bool = True, day: date = TODAY) -> dict[str, Any]:  # fmt: skip
    r = admin.post(f"{API}/{sid}/rate-cards", json={
        "effective_from": day.isoformat(), "mode": mode, "publish": publish,
        "confirm_live": publish, "lines": lines})  # fmt: skip
    assert r.status_code == 201, r.text
    return dict(r.json())


def test_one_live_version_at_a_time(admin: Session) -> None:
    sid = _supplier(admin)
    v1 = _post_lines(
        admin,
        sid,
        "full",
        [
            {"country_iso2": "US", "data_per_mb": 0.005},
            {"country_iso2": "GB", "data_per_mb": 0.004},
        ],
    )
    # A "changes only" version is published as the whole price list: it alone is live.
    v2 = _post_lines(
        admin,
        sid,
        "partial",
        [{"country_iso2": "GB", "data_per_mb": 0.003}, {"country_iso2": "FR", "sms": 0.01}],
    )
    assert (v2["mode"], v2["lines"], v2["state"]) == ("full", 3, "current")
    states = {c["version"]: c["state"] for c in admin.get(f"{API}/{sid}/rate-cards").json()}
    assert states == {1: "superseded", 2: "current"}
    now = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert {k: v["version"] for k, v in now.items()} == {"US": 2, "GB": 2, "FR": 2}
    assert now["GB"]["data_per_mb"] == 0.003 and now["US"]["data_per_mb"] == 0.005

    # An older version made live again: published as a new version from today.
    url = f"{API}/{sid}/rate-cards/{v1['id']}/make-live"
    r = admin.post(url)
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_live"]
    v3 = admin.post(url, json=LIVE).json()
    assert (v3["version"], v3["state"], v3["lines"]) == (3, "current", 2)
    states = {c["version"]: c["state"] for c in admin.get(f"{API}/{sid}/rate-cards").json()}
    assert states == {1: "superseded", 2: "superseded", 3: "current"}
    now = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert set(now) == {"US", "GB"} and now["GB"]["data_per_mb"] == 0.004
    # Only an offline version can be made live again.
    r = admin.post(f"{API}/{sid}/rate-cards/{v3['id']}/make-live", json=LIVE)
    assert r.json()["detail"] == "rate_card_not_offline"

    # A version scheduled ahead would replace an earlier one: withdraw it first.
    later = _post_lines(admin, sid, "full", [{"country_iso2": "US", "sms": 0.002}],
                        day=TODAY + timedelta(days=10))  # fmt: skip
    assert later["state"] == "scheduled"
    draft = _post_lines(admin, sid, "partial", [{"country_iso2": "US", "sms": 0.003}],
                        publish=False)  # fmt: skip
    r = admin.post(f"{API}/{sid}/rate-cards/{draft['id']}/publish", json=LIVE)
    assert r.status_code == 409 and r.json()["detail"] == "rate_card_later_version"
    admin.post(f"{API}/{sid}/rate-cards/{later['id']}/withdraw")
    r = admin.post(f"{API}/{sid}/rate-cards/{draft['id']}/publish", json=LIVE)
    assert r.status_code == 200 and r.json()["state"] == "current" and r.json()["lines"] == 2


def test_old_changes_only_versions_fold_into_one_live(admin: Session, settings: Any) -> None:
    sid = _supplier(admin)
    _post_lines(admin, sid, "full", [{"country_iso2": "US", "data_per_mb": 0.005},
                                     {"country_iso2": "GB", "data_per_mb": 0.004}],
                day=TODAY - timedelta(days=5))  # fmt: skip
    draft = _post_lines(
        admin,
        sid,
        "partial",
        [{"country_iso2": "GB", "data_per_mb": 0.002}, {"country_iso2": "US"}],
        publish=False,
    )
    # Published the old way: a "changes only" version laid over the one before.
    engine = create_engine(db_config().url())
    with engine.begin() as conn:
        conn.execute(text("UPDATE supplier_rate_cards SET status='published' WHERE id=:id"),
                     {"id": draft["id"]})  # fmt: skip
    engine.dispose()
    cards = {c["version"]: c for c in admin.get(f"{API}/{sid}/rate-cards").json()}
    assert (cards[2]["mode"], cards[2]["lines"], cards[2]["state"]) == ("full", 1, "current")
    assert cards[1]["state"] == "superseded"
    now = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert set(now) == {"GB"} and now["GB"]["data_per_mb"] == 0.002
    # Past days keep the rates they had.
    then = (TODAY - timedelta(days=1)).isoformat()
    old = _by_country(admin.get(f"{API}/{sid}/rates", params={"on": then}).json()["lines"])
    assert set(old) == {"US", "GB"} and old["GB"]["data_per_mb"] == 0.004


def test_destination_rates_list_every_country(admin: Session) -> None:
    full = _supplier(admin)
    admin.put(f"{API}/{full}/services", json={"services": ["data", "voice", "sms"],
              "sim_types": ["esim"], "smdp_address": "smdp.globetel.example.com"})  # fmt: skip
    admin.put(f"{API}/{full}/coverage", json={"countries": [
        {"country_iso2": "US"}, {"country_iso2": "DE"}, {"country_iso2": "FR"}]})  # fmt: skip
    _post_lines(admin, full, "full", [
        {"country_iso2": "US", "data_per_mb": 0.005, "sms": 0.001, "voice_mo": 0.02,
         "voice_mt": 0.015},
        {"country_iso2": "DE", "data_per_mb": 0.004, "sms": 0.002},
    ])  # fmt: skip
    data = _supplier(admin, name="Aero Data", code="aero", short_name="Aero")
    admin.put(f"{API}/{data}/services", json={"services": ["data"], "sim_types": ["esim"]})
    admin.put(f"{API}/{data}/coverage", json={"countries": [{"country_iso2": "US"}]})
    # A data-only supplier's card may still carry a voice rate: it is never shown.
    _post_lines(admin, data, "full", [
        {"country_iso2": "US", "data_per_mb": 0.003, "voice_mo": 0.5},
    ])  # fmt: skip

    r = admin.get(f"{API}/rates/destinations")
    assert r.status_code == 200, r.text
    out = r.json()
    countries = {c["iso2"]: c for c in out["countries"]}
    assert {"US", "DE", "FR", "BR", "AQ"} <= set(countries)  # every country is listed
    assert countries["BR"]["suppliers"] == [] and countries["AQ"]["active"] is False
    sups = {s["id"]: s for s in out["suppliers"]}
    assert sups[data]["data_only"] is True and sups[full]["data_only"] is False

    us = {s["supplier_id"]: s for s in countries["US"]["suppliers"]}
    assert list(us) == [data, full]  # by name
    assert (us[full]["data_per_mb"], us[full]["sms"], us[full]["voice_mo"]) == (0.005, 0.001, 0.02)
    assert us[data]["data_per_mb"] == 0.003
    assert (us[data]["sms"], us[data]["voice_mo"], us[data]["voice_mt"]) == (None, None, None)
    assert all(s["served"] and s["priced"] for s in us.values())

    de = countries["DE"]["suppliers"]
    assert [(s["data_per_mb"], s["sms"], s["voice_mo"]) for s in de] == [(0.004, 0.002, None)]
    # Served by master data but no rate yet: the tag shows, the rates are empty.
    (fr,) = countries["FR"]["suppliers"]
    assert (
        fr["served"] and not fr["priced"] and fr["data_per_mb"] is None and fr["currency"] is None
    )

    _, acme = partner_with_admin(admin, "Acme")
    assert acme.get(f"{API}/rates/destinations").status_code == 403


def test_setup_checks_a_file_before_its_countries_are_saved(admin: Session) -> None:
    """Supplier setup (choose countries) imports a rate file: the check takes countries the
    supplier doesn't serve yet; saving needs them in its countries first."""
    sid = _supplier(admin)
    assert admin.put(f"{API}/{sid}/coverage", json={"countries": [{"country_iso2": "DE"}]}
                     ).status_code == 200  # fmt: skip
    sheet = ("Country,Code,Cost Rate/MB,Selling Rate/MB,SMS\n"
             "Germany,DE,0.004,0.006,n/a\nFrance,FR,0.005,0.007,-\n")  # fmt: skip
    day = TODAY.isoformat()
    r = _upload(admin, sid, sheet, effective_from=day, fields="data_per_mb").json()
    assert [e["country"] for e in r["errors"]] == ["France"]

    r = _upload(admin, sid, sheet, effective_from=day, fields="data_per_mb", any_country="true",
                columns="data_per_mb=3").json()  # fmt: skip
    assert r["errors"] == [] and r["versions"][0]["changes"]["new"] == 2
    fr = _by_country(r["preview"])["FR"]
    assert (fr["data_per_mb"], fr["sms"]) == (0.007, None)
    bad = _upload(admin, sid, sheet, apply=True, effective_from=day, any_country="true")
    assert bad.status_code == 422

    cov = [{"country_iso2": "DE"}, {"country_iso2": "FR"}]
    assert admin.put(f"{API}/{sid}/coverage", json={"countries": cov}).status_code == 200
    done = _upload(admin, sid, sheet, apply=True, effective_from=day, fields="data_per_mb",
                   columns="data_per_mb=3").json()  # fmt: skip
    assert done["created"][0]["lines"] == 2 and done["created"][0]["status"] == "draft"


def test_supplier_country_id_is_required_one_per_country_and_kept(admin: Session) -> None:
    """Every imported country needs the supplier's own id for it (its API is called with it):
    one per country, network rows take their country's, and a later file without the column
    keeps the ids already there. A country row with an id but no data rate is listed, flagged
    no_data_rate; a blank row without an id is skipped as before."""
    sid = _supplier(admin)
    day = TODAY.isoformat()
    none = _upload(admin, sid, TEMPLATE, ids=False, effective_from=day).json()
    assert [e["messages"] for e in none["errors"]] == [["No Supplier Country ID."]] * 2

    sheet = ("Country Name,Supplier Country ID,Network,Data/MB Rate,Per SMS Rate\n"
             "Germany,DE-9,,0.004,0.01\n"
             "Germany,,Vodafone,0.003,\n"
             "France,FR-2,,,0.02\n"
             "Italy,,,,\n"
             "Spain,ES-1,,0.005,\n"
             "Spain,ES-X,Movistar,0.004,\n")  # fmt: skip
    r = _upload(admin, sid, sheet, effective_from=day).json()
    assert [(e["row"], e["messages"]) for e in r["errors"]] == [
        (7, ["Supplier Country ID ES-X differs from row 6 (ES-1)."])
    ]
    warns = {w["row"]: w["messages"] for w in r["warnings"]}
    assert warns[5] == ["skipped_blank"] and "no_data_rate" in warns[4]
    lines = _by_country(r["preview"])
    assert lines["DE:Vodafone"]["supplier_ref"] == "DE-9" and lines["FR"]["supplier_ref"] == "FR-2"
    assert lines["FR"]["data_per_mb"] is None and "no_data_rate" in lines["FR"]["warnings"]

    done = _upload(admin, sid, sheet, effective_from=day, apply=True, skip_errors="true").json()
    cid = done["created"][0]["id"]
    card = admin.get(f"{API}/{sid}/rate-cards/{cid}").json()
    assert {k: v["supplier_ref"] for k, v in _by_country(card["items"]).items()} == {
        "DE": "DE-9",
        "DE:Vodafone": "DE-9",
        "FR": "FR-2",
        "ES": "ES-1",
    }
    assert admin.post(f"{API}/{sid}/rate-cards/{cid}/publish", json=LIVE).status_code == 200
    eff = _by_country(admin.get(f"{API}/{sid}/rates").json()["lines"])
    assert eff["FR"]["supplier_ref"] == "FR-2" and eff["FR"]["data_per_mb"] is None

    # A later file without the column: countries keep their ids; a new one has none.
    later = ("Country Name,Data/MB Rate\nGermany,0.005\nFrance,0.006\nSpain,0.005\n"
             "Portugal,0.004\n")  # fmt: skip
    r = _upload(admin, sid, later, ids=False, effective_from=SOON.isoformat()).json()
    assert [(e["country"], e["messages"]) for e in r["errors"]] == [
        ("Portugal", ["No Supplier Country ID."])
    ]
    assert _by_country(r["preview"])["FR"]["supplier_ref"] == "FR-2"

    # Typed lines keep the country's id when none is given.
    d = admin.post(f"{API}/{sid}/rate-cards", json={
        "mode": "full", "effective_from": SOON.isoformat(), "currency": "USD",
        "copy_from": "current"}).json()  # fmt: skip
    body = {k: d[k] for k in ("name", "mode", "effective_from", "currency", "notes")}
    body["lines"] = [
        {"country_iso2": "FR", "data_per_mb": 0.007},
        {"country_iso2": "ES", "data_per_mb": 0.005, "supplier_ref": "ES-2"},
    ]
    saved = admin.put(f"{API}/{sid}/rate-cards/{d['id']}", json=body).json()
    refs = {x["country_iso2"]: x["supplier_ref"] for x in saved["items"]}
    assert refs == {"FR": "FR-2", "ES": "ES-2"}

    # The download carries the column, filled in, and imports straight back.
    x = admin.get(f"{API}/{sid}/rates/export", params={"format": "csv"})
    head, *rows = x.text.lstrip("﻿").splitlines()
    assert head.split(",")[2] == "Supplier Country ID"
    assert any(row.startswith("France,FR,FR-2,") for row in rows)


def test_supplier_country_id_column_is_found_or_picked(admin: Session) -> None:
    """A supplier's own heading ("rom_COUNTRY_ID") is read as the Supplier Country ID; any other
    column (here "id") can be picked for it instead."""
    sid = _supplier(admin)
    sheet = ("id,rom_COUNTRY_ID,COUNTRY_NAME,ISO_CODE,rate_per_mb\n"
             "1,ROM-FR,France,FR,0.01\n2,ROM-DE,Germany,DE,0.02\n")  # fmt: skip
    day = TODAY.isoformat()
    r = _upload(admin, sid, sheet, ids=False, effective_from=day).json()
    assert {c["header"]: c["field"] for c in r["columns"]}["rom_COUNTRY_ID"] == "supplier_ref"
    assert _by_country(r["preview"])["FR"]["supplier_ref"] == "ROM-FR"
    r = _upload(admin, sid, sheet, ids=False, effective_from=day, columns="supplier_ref=0").json()
    cols = {c["header"]: c["field"] for c in r["columns"]}
    assert cols["id"] == "supplier_ref" and cols["rom_COUNTRY_ID"] == "?supplier_ref"
    assert _by_country(r["preview"])["DE"]["supplier_ref"] == "2" and not r["errors"]
