"""SIM inventory: reading suppliers' files, checking every row, the template and downloads, and
the read-only import from the old system (tele2).

Files: CSV (comma, semicolon or tab) or Excel .xlsx (first sheet). The header row may sit below
a title block. Columns are recognised by name, in any order; only ICCID is required:
  ICCID | MSISDN | Subscription ID | Service Type | IMSI | Activation Code | Confirmation Code |
  SM-DP+ Address | PIN1 | PUK1 | PIN2 | PUK2 | MSISDN2 | MSISDN3 | IMSI2 | IMSI3 | EID |
  SIM Type | Lot | Received Date | Expiry Date | Unit Cost | Status | Assigned To | Notes
The suppliers' own spellings are understood too (Subscriptionid, servicetype, QR_CODE,
SUBSCRIBER_ID, MSISDN1, IMSI1, ...). Any other column is kept with the SIM as an extra field.

Excel stores long numbers as floating point, so an ICCID typed into a number cell loses its last
digits. Such a cell is refused with a hint to format the column as text; the template and the
downloads here already do that.
"""

from __future__ import annotations

import csv
import io
import json
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy.engine import Connection

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.core.instance import DatabaseConfig
from app.models.sim_inventory import STATUSES
from app.services import geo_legacy
from app.services.geo_legacy import LegacyUnavailable
from app.services.supplier_rates import RateFileError, _csv_rows, _xlsx_rows, parse_date

MAX_ROWS = 50000
SECRET_FIELDS = ("activation_code", "confirmation_code", "pin1", "puk1", "pin2", "puk2")

# Status changes allowed by hand. Terminated is the end.
MOVES: dict[str, tuple[str, ...]] = {
    "available": ("reserved", "assigned", "active", "faulty", "terminated"),
    "reserved": ("available", "assigned", "active", "terminated"),
    "assigned": ("available", "active", "suspended", "terminated"),
    "active": ("suspended", "available", "terminated"),
    "suspended": ("active", "available", "terminated"),
    "faulty": ("available", "terminated"),
    "terminated": (),
}

# (field, heading in the template / downloads, example)
COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("iccid", "ICCID", "8901260123456789020"),
    ("msisdn", "MSISDN", "+1234567900"),
    ("subscription_id", "Subscription ID", "SUB-2024-010"),
    ("service_type", "Service Type", "F"),
    ("imsi", "IMSI", "310260123456789"),
    ("activation_code", "Activation Code", "LPA:1$smdp.example.com$K2-4F7H2-1QWERT"),
    ("confirmation_code", "Confirmation Code", ""),
    ("smdp_address", "SM-DP+ Address", "smdp.example.com"),
    ("pin1", "PIN1", "0000"),
    ("puk1", "PUK1", "12345678"),
    ("pin2", "PIN2", ""),
    ("puk2", "PUK2", ""),
    ("msisdn2", "MSISDN2", ""),
    ("msisdn3", "MSISDN3", ""),
    ("imsi2", "IMSI2", ""),
    ("imsi3", "IMSI3", ""),
    ("eid", "EID", ""),
    ("form_factor", "SIM Type", "eSIM"),
    ("lot", "Lot / Order Ref", "PO-2026-118"),
    ("received_on", "Received Date", ""),
    ("expires_on", "Expiry Date", ""),
    ("unit_cost", "Unit Cost", "1.20"),
    ("status", "Status", ""),
    ("assigned_to", "Assigned To", ""),
    ("notes", "Notes", ""),
)
TEXT_FIELDS = {"iccid", "msisdn", "msisdn2", "msisdn3", "imsi", "imsi2", "imsi3", "pin1",
               "puk1", "pin2", "puk2", "eid", "subscription_id"}  # fmt: skip
LABEL = {f: h for f, h, _ in COLUMNS}

_ALIASES: dict[str, str] = {
    "iccid": "iccid", "iccid1": "iccid", "simiccid": "iccid", "iccidnumber": "iccid",
    **{f"iccid{n}": f"iccid{n}" for n in range(2, 9)},
    "simnumber": "iccid", "serialnumber": "iccid", "simserial": "iccid", "iccidno": "iccid",
    "msisdn": "msisdn", "msisdn1": "msisdn", "phonenumber": "msisdn", "mobilenumber": "msisdn",
    "number": "msisdn", "phone": "msisdn", "mdn": "msisdn",
    "msisdn2": "msisdn2", "msisdn3": "msisdn3",
    "imsi": "imsi", "imsi1": "imsi", "imsi2": "imsi2", "imsi3": "imsi3",
    "subscriptionid": "subscription_id", "subscription": "subscription_id",
    "subscriberid": "subscription_id", "subid": "subscription_id",
    "subscriptionnumber": "subscription_id", "simid": "subscription_id",
    "servicetype": "service_type", "service": "service_type", "type": "service_type",
    "plantype": "service_type",
    "activationcode": "activation_code", "qrcode": "activation_code", "qr": "activation_code",
    "lpa": "activation_code", "lpastring": "activation_code",
    "esimactivationcode": "activation_code",
    "confirmationcode": "confirmation_code", "cc": "confirmation_code",
    "smdp": "smdp_address", "smdpaddress": "smdp_address", "smdpplus": "smdp_address",
    "smdpplusaddress": "smdp_address", "smdpserver": "smdp_address",
    "pin": "pin1", "pin1": "pin1", "puk": "puk1", "puk1": "puk1", "pin2": "pin2", "puk2": "puk2",
    "eid": "eid",
    "simtype": "form_factor", "formfactor": "form_factor", "sim": "form_factor",
    "esimorpsim": "form_factor",
    "lot": "lot", "lotnumber": "lot", "batch": "lot", "batchnumber": "lot", "lotorderref": "lot",
    "orderref": "lot", "ponumber": "lot", "purchaseorder": "lot",
    "receiveddate": "received_on", "date": "received_on", "uploadeddate": "received_on",
    "dateadded": "received_on", "inventoryaddedon": "received_on", "received": "received_on",
    "expirydate": "expires_on", "expiry": "expires_on", "expires": "expires_on",
    "validuntil": "expires_on", "expirationdate": "expires_on", "expireson": "expires_on",
    "unitcost": "unit_cost", "cost": "unit_cost", "price": "unit_cost", "unitprice": "unit_cost",
    "status": "status", "simstatus": "status",
    "assignedto": "assigned_to", "customer": "assigned_to", "assignee": "assigned_to",
    "notes": "notes", "note": "notes", "remarks": "notes", "comment": "notes",
    "comments": "notes",
    "providername": "provider", "provider": "provider", "supplier": "provider",
    "suppliername": "provider", "simsupplier": "provider", "simidprovider": "provider",
    "accountname": "provider", "network": "provider", "operator": "provider",
}  # fmt: skip


def _flat(h: Any) -> str:
    return re.sub(r"[^a-z0-9+]", "", str(h or "").strip().lower()).replace("+", "plus")


def field_for(header: Any) -> str | None:
    """Which field a column holds, from its heading.

    Generated SIM files (`var_out:` files) name columns per supplier: ICCID_S2 is the ICCID
    from the SIM's 2nd supplier, IMSI3_S1 the 3rd IMSI from the 1st one."""
    flat = _flat(header)
    if m := re.fullmatch(r"iccids([1-8])", flat):
        return "iccid" if m[1] == "1" else f"iccid{m[1]}"
    if m := re.fullmatch(r"imsi(\d{1,2})s([1-8])", flat):
        return f"slotimsi_{m[2]}_{int(m[1]):02d}"
    return _ALIASES.get(flat)


def _var_out(data: bytes) -> list[list[Any]] | None:
    """A generated SIM file: `var_out:` and the column names joined by "/", then one SIM per
    line with the values separated by spaces. None if the file isn't one."""
    text = data.decode("utf-8-sig", errors="replace")
    lines = [ln.strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]
    if not lines or not lines[0].lower().startswith("var_out:"):
        return None
    head = [h.strip() for h in re.split(r"[/,;\s]+", lines[0].split(":", 1)[1]) if h.strip()]
    return [head, *(ln.split() for ln in lines[1:])]


# ---------------------------------------------------------------- reading files


@dataclass
class Sheet:
    rows: list[tuple[int, dict[str, Any], dict[str, Any]]]  # (row no, fields, extra columns)
    columns: list[tuple[str, str | None]]  # (heading, field it maps to or None = kept as extra)


def read_sheet(filename: str, data: bytes, names: dict[str, str] | None = None) -> Sheet:
    """`names` adds headings of the caller's own (flattened heading -> field), such as an S2P
    profile's supplier names for their ICCID columns."""
    name = (filename or "").lower()
    if data.lstrip(b"\xef\xbb\xbf \t\r\n")[:8].lower() == b"var_out:":
        grid = _var_out(data) or []
    elif name.endswith((".xlsx", ".xlsm")) or data[:2] == b"PK":
        grid = _xlsx_rows(data)
    elif name.endswith((".csv", ".txt", ".tsv")) or not name:
        grid = _csv_rows(data)
    else:
        raise RateFileError("Upload a CSV, Excel (.xlsx) or generated SIM (.out) file.")
    for i, row in enumerate(grid[:20]):
        fields = [field_for(h) or (names or {}).get(_flat(h)) for h in row]
        if "iccid" not in fields:
            continue
        heads = [str(h).strip() if h is not None else "" for h in row]
        columns = [(h, f) for h, f in zip(heads, fields, strict=True) if h]
        out: list[tuple[int, dict[str, Any], dict[str, Any]]] = []
        for n, values in enumerate(grid[i + 1 :], start=i + 2):
            if not any(str(v).strip() for v in values if v is not None):
                continue
            rec: dict[str, Any] = {}
            extra: dict[str, Any] = {}
            for h, f, v in zip(heads, fields, values, strict=False):
                if f:
                    rec.setdefault(f, v)
                elif h and v is not None and str(v).strip():
                    extra[h[:60]] = v if isinstance(v, int | float) else str(v).strip()[:500]
            out.append((n, rec, extra))
        if len(out) > MAX_ROWS:
            raise RateFileError(f"A file can have at most {MAX_ROWS:,} SIMs.")
        return Sheet(out, columns)
    raise RateFileError("No heading row with an ICCID column was found in the first 20 rows.")


# ---------------------------------------------------------------- cleaning values


class Bad(ValueError):
    pass


def _text(v: Any) -> str:
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, datetime | date):
        return v.isoformat()
    return str(v).strip()


def luhn_ok(digits: str) -> bool:
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2 == 1:
            d *= 2
            if d > 9:
                d -= 9
        total += d
    return total % 10 == 0


def clean_iccid(v: Any) -> str:
    if isinstance(v, float):
        raise Bad("ICCID is stored as a number, so Excel dropped its last digits. Format the "
                  "column as Text and paste the ICCIDs again.")  # fmt: skip
    s = re.sub(r"[\s\-]", "", _text(v)).upper()
    if re.fullmatch(r"\d(\.\d+)?E\+?\d+", s):
        raise Bad("ICCID is in scientific notation (like 8.9E+18), so its last digits are lost. "
                  "Format the column as Text.")  # fmt: skip
    s = s.rstrip("F")  # some suppliers pad to 20 digits with F
    if not s:
        raise Bad("ICCID is missing.")
    if not s.isdigit():
        raise Bad("ICCID can only have digits.")
    if not 18 <= len(s) <= 22:
        raise Bad(f"ICCID has {len(s)} digits; it should have 18 to 22.")
    return s


def iccid_warnings(iccid: str) -> list[str]:
    out = []
    if not iccid.startswith("89"):
        out.append("ICCID doesn't start with 89, as SIM card numbers do.")
    if len(iccid) in (19, 20) and not luhn_ok(iccid):
        out.append("ICCID check digit doesn't match: please check it for typos.")
    return out


def clean_msisdn(v: Any) -> str | None:
    if isinstance(v, float) and not v.is_integer():
        raise Bad("is not a phone number.")
    s = re.sub(r"[\s\-().]", "", _text(v))
    if not s:
        return None
    if s.startswith("00"):
        s = "+" + s[2:]
    if not re.fullmatch(r"\+?\d{6,15}", s):
        raise Bad("should be a phone number of 6 to 15 digits.")
    return s


def clean_digits(v: Any, lo: int, hi: int, what: str) -> str | None:
    s = re.sub(r"\s", "", _text(v))
    if not s:
        return None
    if not s.isdigit() or not lo <= len(s) <= hi:
        raise Bad(f"should be {lo}" + (f" to {hi}" if hi != lo else "") + f" digits ({what}).")
    return s


def clean_service(v: Any) -> str | None:
    s = _flat(v)
    if not s:
        return None
    if s in ("f", "full", "fullservice", "voice", "voicedata", "datavoicesms", "fs", "all"):
        return "F"
    if s in ("d", "data", "dataonly", "do"):
        return "D"
    raise Bad("Service Type should be F (full service) or D (data only).")


def clean_form(v: Any) -> str | None:
    s = _flat(v)
    if not s:
        return None
    if s in ("esim", "e", "embedded", "digital", "esimprofile"):
        return "esim"
    if s in ("psim", "p", "physical", "physicalsim", "sim", "simcard", "plastic"):
        return "psim"
    raise Bad("SIM Type should be eSIM or pSIM.")


_STATUS_WORDS = {
    "available": "available", "free": "available", "instock": "available", "new": "available",
    "unused": "available", "reserved": "reserved", "hold": "reserved", "onhold": "reserved",
    "assigned": "assigned", "allocated": "assigned", "sold": "assigned",
    "active": "active", "activated": "active", "inuse": "active",
    "suspended": "suspended", "inactive": "suspended", "blocked": "suspended",
    "faulty": "faulty", "damaged": "faulty", "defective": "faulty", "lost": "faulty",
    "terminated": "terminated", "deactivated": "terminated", "cancelled": "terminated",
    "retired": "terminated",
}  # fmt: skip


def clean_status(v: Any) -> str | None:
    s = _flat(v)
    if not s:
        return None
    if s in _STATUS_WORDS:
        return _STATUS_WORDS[s]
    raise Bad("Status should be one of: " + ", ".join(STATUSES) + ".")


def clean_money(v: Any) -> Decimal | None:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    s = re.sub(r"[^\d.,\-]", "", str(v)).replace(",", ".")
    try:
        d = Decimal(s)
    except InvalidOperation:
        raise Bad("Unit Cost is not a number.") from None
    if d < 0 or d > Decimal("100000"):
        raise Bad("Unit Cost should be between 0 and 100,000.")
    return d.quantize(Decimal("0.0001"))


def smdp_from(code: str | None) -> str | None:
    """The SM-DP+ address inside an activation code ("LPA:1$smdp.example.com$MATCHINGID")."""
    if not code:
        return None
    parts = code.split("$")
    if len(parts) >= 3 and parts[0].upper().startswith("LPA:1"):
        return parts[1][:255] or None
    if len(parts) >= 3 and parts[0] == "1":
        return parts[1][:255] or None
    return None


# ---------------------------------------------------------------- one row


@dataclass
class ParsedSim:
    row: int
    iccid: str | None = None
    values: dict[str, Any] = field(default_factory=dict)
    secrets: dict[str, str] = field(default_factory=dict)
    extra: dict[str, Any] = field(default_factory=dict)
    provider: str | None = None
    # An S2P SIM's other ICCIDs, by slot (2, 3, ...); slot 1 is `iccid`.
    slots: dict[int, str] = field(default_factory=dict)
    # IMSIs per slot from a generated file (IMSI1_S2, IMSI2_S2, ...), in order.
    slot_imsis: dict[int, list[str]] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def parse_row(n: int, rec: dict[str, Any], extra: dict[str, Any]) -> ParsedSim:
    p = ParsedSim(row=n, extra=extra)
    try:
        p.iccid = clean_iccid(rec.get("iccid"))
        p.warnings += iccid_warnings(p.iccid)
    except Bad as e:
        p.errors.append(str(e))
    for k in range(2, 9):
        if _text(rec.get(f"iccid{k}")):
            try:
                p.slots[k] = clean_iccid(rec[f"iccid{k}"])
                p.warnings += [f"ICCID{k}: {w}" for w in iccid_warnings(p.slots[k])]
            except Bad as e:
                p.errors.append(f"ICCID{k}: {e}")

    def take(f: str, fn: Any, *args: Any) -> None:
        if f not in rec:
            return
        try:
            v = fn(rec[f], *args)
        except Bad as e:
            msg = str(e)
            p.errors.append(msg if msg[0].isupper() else f"{LABEL[f]} {msg}")
            return
        except ValueError:
            p.errors.append(f"{LABEL[f]} is not a date.")
            return
        if v is not None:
            p.values[f] = v

    for f in ("msisdn", "msisdn2", "msisdn3"):
        take(f, clean_msisdn)
    for f in ("imsi", "imsi2", "imsi3"):
        take(f, clean_digits, 14, 15, "IMSI")
    for f in sorted(k for k in rec if k.startswith("slotimsi_")):
        _, sn, nth = f.split("_")
        if not _text(rec[f]):
            continue
        try:
            if v := clean_digits(rec[f], 14, 15, "IMSI"):
                p.slot_imsis.setdefault(int(sn), []).append(v)
        except Bad as e:
            p.errors.append(f"IMSI{int(nth)} of supplier {sn}: {e}")
    # The first supplier's IMSIs are the SIM's own IMSI, IMSI2 and IMSI3 unless those are given.
    for f, v in zip(("imsi", "imsi2", "imsi3"), p.slot_imsis.get(1, []), strict=False):
        p.values.setdefault(f, v)
    take("eid", clean_digits, 32, 32, "EID")
    take("service_type", clean_service)
    take("form_factor", clean_form)
    take("status", clean_status)
    take("unit_cost", clean_money)
    take("received_on", parse_date)
    take("expires_on", parse_date)
    for f, size in (("subscription_id", 100), ("lot", 100), ("assigned_to", 200),
                    ("smdp_address", 255), ("notes", 2000)):  # fmt: skip
        s = _text(rec.get(f))
        if s:
            if len(s) > size:
                p.errors.append(f"{LABEL[f]} is longer than {size} characters.")
            else:
                p.values[f] = s
    for f in ("pin1", "pin2"):
        if f in rec and isinstance(rec[f], int | float) and len(_text(rec[f])) < 4:
            p.warnings.append(f"{LABEL[f]} looks like it lost a leading 0 (Excel number cell).")
        s = re.sub(r"\s", "", _text(rec.get(f)))
        if s and not re.fullmatch(r"\d{4,8}", s):
            p.errors.append(f"{LABEL[f]} should be 4 to 8 digits.")
        elif s:
            p.secrets[f] = s
    for f in ("puk1", "puk2"):
        s = re.sub(r"\s", "", _text(rec.get(f)))
        if s and not re.fullmatch(r"\d{8}", s):
            p.errors.append(f"{LABEL[f]} should be 8 digits.")
        elif s:
            p.secrets[f] = s
    for f in ("activation_code", "confirmation_code"):
        s = _text(rec.get(f))
        if s:
            if len(s) > 500:
                p.errors.append(f"{LABEL[f]} is longer than 500 characters.")
            else:
                p.secrets[f] = s
    code = p.secrets.get("activation_code")
    if code and "smdp_address" not in p.values and (addr := smdp_from(code)):
        p.values["smdp_address"] = addr
    if code and not smdp_from(code):
        p.warnings.append("Activation Code isn't in the usual LPA:1$address$code form.")
    p.provider = _text(rec.get("provider")) or None
    return p


def parse_sheet(sheet: Sheet) -> list[ParsedSim]:
    return [parse_row(n, rec, extra) for n, rec, extra in sheet.rows]


# ---------------------------------------------------------------- secrets


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "sim-secrets")


def seal(box: Encryptor, secrets: dict[str, str]) -> tuple[str | None, list[str]]:
    clean = {k: v for k, v in secrets.items() if k in SECRET_FIELDS and v}
    if not clean:
        return None, []
    return box.encrypt(json.dumps(clean)), sorted(clean)


def unseal(box: Encryptor, token: str | None) -> dict[str, str]:
    if not token:
        return {}
    data = json.loads(box.decrypt(token))
    return {k: str(v) for k, v in data.items()} if isinstance(data, dict) else {}


# ---------------------------------------------------------------- writing files


def to_csv(heads: list[str], rows: Iterable[list[Any]]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(heads)
    for r in rows:
        w.writerow(["" if v is None else v for v in r])
    return ("﻿" + buf.getvalue()).encode("utf-8")


def to_xlsx(heads: list[str], rows: Iterable[list[Any]], *, title: str, sheet: str,
            facts: list[tuple[str, str]], text_cols: set[int]) -> bytes:  # fmt: skip
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = sheet[:31]
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=14)
    for i, (k, v) in enumerate(facts, start=2):
        ws.cell(row=i, column=1, value=k).font = Font(bold=True, color="64748B")
        ws.cell(row=i, column=2, value=v)
    head = len(facts) + 3
    fill = PatternFill("solid", fgColor="0F172A")
    for col, h in enumerate(heads, start=1):
        c = ws.cell(row=head, column=col, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = fill
        c.alignment = Alignment(vertical="center", wrap_text=True)
        width = 24 if col - 1 in text_cols else 16
        ws.column_dimensions[get_column_letter(col)].width = max(width, len(h) + 4)
    n = head
    for n, r in enumerate(rows, start=head + 1):
        for col, v in enumerate(r, start=1):
            c = ws.cell(row=n, column=col, value=v)
            if col - 1 in text_cols:
                c.number_format = "@"
            elif isinstance(v, date):
                c.number_format = "yyyy-mm-dd"
    # Keep long numbers typed in later as text too, so ICCIDs never lose digits.
    for col in text_cols:
        letter = get_column_letter(col + 1)
        for row in range(n + 1, max(n + 1, head + 1) + 2000):
            ws[f"{letter}{row}"].number_format = "@"
    ws.row_dimensions[head].height = 30
    ws.freeze_panes = ws.cell(row=head + 1, column=2)
    if n > head:
        ws.auto_filter.ref = f"A{head}:{get_column_letter(len(heads))}{n}"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def template(fmt: str, supplier: str | None, form: str, slots: list[str] | None = None) -> bytes:
    """`slots`: an S2P profile's suppliers in ICCID order; each gets its own ICCID column."""
    heads = [h for _, h, _ in COLUMNS]
    example = [ex for _, _, ex in COLUMNS]
    if form == "psim":
        example[5] = example[7] = ""
        example[17] = "pSIM"
    text_cols = {i for i, (f, _, _) in enumerate(COLUMNS) if f in TEXT_FIELDS}
    if slots and len(slots) > 1:
        heads[0] = "ICCID1"
        extra = [f"ICCID{k}" for k in range(2, len(slots) + 1)]
        heads[1:1] = extra
        example[1:1] = [f"8944{k:02d}0123456789012"[:19] for k in range(2, len(slots) + 1)]
        text_cols = {i if i == 0 else i + len(extra) for i in text_cols} | set(range(1, len(slots)))
    if fmt == "csv":
        return to_csv(heads, [example])
    facts = [("Supplier", supplier or "Pick the supplier when you upload")]
    if slots and len(slots) > 1:
        facts.append(("ICCIDs", "One ICCID per supplier on each SIM: " + ", ".join(
            f"ICCID{k} = {n}" for k, n in enumerate(slots, start=1)) + "."))  # fmt: skip
    facts += [("How to use", "One row per SIM. Only ICCID is required; delete the example row "
              "and any column you don't need. Service Type: F = full service, D = data only. "
              "PIN, PUK and activation codes are stored encrypted.")]  # fmt: skip
    return to_xlsx(heads, [example], title="SIM inventory upload", sheet="SIMs", facts=facts,
                   text_cols=text_cols)  # fmt: skip


# ---------------------------------------------------------------- import from tele2


@dataclass
class LegacySim:
    legacy_id: str
    iccid: Any
    provider: str | None
    values: dict[str, Any]
    secrets: dict[str, str]


def _legacy_status(r: dict[str, Any]) -> str:
    if r.get("isterminate") in (1, True, "1"):
        return "terminated"
    if r.get("isinuse") in (1, True, "1"):
        return "active"
    if r.get("isallocated") in (1, True, "1"):
        return "assigned"
    return "available"


def _dt(v: Any) -> datetime | None:
    return v if isinstance(v, datetime) else None


def read_legacy(cfg: DatabaseConfig) -> list[LegacySim] | None:
    engine = geo_legacy.engine(cfg)
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET SESSION TRANSACTION READ ONLY")
            conn.commit()
            with conn.begin():
                return _read(conn)
    except Exception as exc:  # network, credentials, permissions
        raise LegacyUnavailable(f"{type(exc).__name__}: {str(exc)[:200]}") from exc
    finally:
        engine.dispose()


def _read(conn: Connection) -> list[LegacySim] | None:
    # Column names are asked for (and come back) in lower case: MySQL doesn't mind.
    out: list[LegacySim] = []
    full = geo_legacy.rows(conn, "simcardinventory", [
        "id", "iccid", "msisdn", "msisdn2", "msisdn3", "subscriptionid", "servicetype",
        "activationcode", "isallocated", "isinuse", "imsi", "simid_provider", "subscriber_id",
        "allocatedon", "activationdate", "puk", "pin", "isterminate", "terminateon",
        "inventoryaddedon", "client_code", "sim_order_id",
    ])  # fmt: skip
    simple = geo_legacy.rows(conn, "esim_inventory", [
        "id", "iccid", "msisdn", "subscription_id", "service_type", "status", "uploaded_date",
        "assigned_to", "assigned_date",
    ])  # fmt: skip
    if full is None and simple is None:
        return None
    for r in full or []:
        added = _dt(r.get("inventoryaddedon"))
        out.append(LegacySim(
            legacy_id=f"simcardinventory:{r['id']}", iccid=r.get("iccid"),
            provider=_text(r.get("simid_provider")) or None,
            values={
                "msisdn": r.get("msisdn"), "msisdn2": r.get("msisdn2"),
                "msisdn3": r.get("msisdn3"), "subscription_id": r.get("subscriptionid"),
                "service_type": r.get("servicetype"), "imsi": r.get("imsi"),
                "status": _legacy_status(r), "subscriber_id": r.get("subscriber_id"),
                "assigned_to": r.get("client_code"), "order_ref": r.get("sim_order_id"),
                "assigned_at": _dt(r.get("allocatedon")),
                "activated_at": _dt(r.get("activationdate")),
                "terminated_at": _dt(r.get("terminateon")),
                "received_on": added.date() if added else None,
            },
            secrets={"activation_code": _text(r.get("activationcode")),
                     "pin1": _text(r.get("pin")), "puk1": _text(r.get("puk"))},
        ))  # fmt: skip
    for r in simple or []:
        up = _dt(r.get("uploaded_date"))
        out.append(LegacySim(
            legacy_id=f"esim_inventory:{r['id']}", iccid=r.get("iccid"), provider=None,
            values={
                "msisdn": r.get("msisdn"), "subscription_id": r.get("subscription_id"),
                "service_type": r.get("service_type"), "status": r.get("status"),
                "assigned_to": r.get("assigned_to"), "assigned_at": _dt(r.get("assigned_date")),
                "received_on": up.date() if up else None,
            },
            secrets={},
        ))  # fmt: skip
    return out


def legacy_row(s: LegacySim) -> ParsedSim:
    """Clean an old-system row the same way as an uploaded one."""
    rec: dict[str, Any] = {"iccid": s.iccid}
    for k in ("msisdn", "msisdn2", "msisdn3", "subscription_id", "service_type", "imsi",
              "status", "assigned_to"):  # fmt: skip
        v = s.values.get(k)
        if v not in (None, ""):
            rec[k] = v
    rec.update({k: v for k, v in s.secrets.items() if v})
    p = parse_row(0, rec, {})
    for k in ("subscriber_id", "order_ref"):
        v = _text(s.values.get(k))
        if v:
            p.values[k] = v[:100]
    for k in ("assigned_at", "activated_at", "terminated_at", "received_on"):
        if s.values.get(k):
            p.values[k] = s.values[k]
    p.provider = s.provider
    return p
