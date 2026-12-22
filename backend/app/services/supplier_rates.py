"""Supplier rate cards: reading uploaded files, working out the rates in force, comparing
versions, writing CSV / Excel files, and the read-only import from the old system (tele2).

Files: CSV (comma, semicolon or tab; UTF-8) or Excel .xlsx (first sheet). The header row may
sit below a title block (as in the Excel files this module writes), so a file downloaded here
can be edited and uploaded again. Columns are recognised by name, in any order:
  Country Name | Country Code (ISO2/ISO3) | Network | MCCMNC | Data/MB Rate | Per SMS Rate |
  Voice Call Per Min Rate | Voice MT Per Min Rate | Effective Date | Notes
Only a country (name or code) and at least one rate are needed. When an Effective Date column
is given, each date becomes its own version.
"""

from __future__ import annotations

import csv
import difflib
import io
import re
import zipfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.core.instance import DatabaseConfig
from app.models import GeoCountry, GeoNetwork, Supplier, SupplierRate, SupplierRateCard
from app.models.supplier import DEFAULT_SUPPLY_TYPE, SUPPLY_TYPES
from app.services import geo_legacy
from app.services.geo_legacy import LegacyUnavailable

RATES = ("data_per_mb", "sms", "voice_mo", "voice_mt")
RATE_SERVICE = {"data_per_mb": "data", "sms": "sms", "voice_mo": "voice", "voice_mt": "voice"}
MAX_RATE = Decimal("100000")
MAX_ROWS = 20000
BIG_CHANGE = 0.5  # a rate moving by half or more is pointed out
SIX = Decimal("0.000001")

HEADERS = ("Country Name", "Country Code", "Supplier Country ID", "Network", "MCCMNC",
           "Data/MB Rate", "Per SMS Rate",
           "Voice Call Per Min Rate", "Voice MT Per Min Rate", "Effective Date", "Currency",
           "Notes")  # fmt: skip

Key = tuple[str, str, str]  # (country ISO2, MCC-MNC, network name in lower case)


class RateFileError(Exception):
    """The file can't be read at all (wrong type, no header row, too big)."""


def key_of(iso2: str, mccmnc: str, network: str) -> Key:
    return (iso2, mccmnc or "", (network or "").strip().lower())


# ---------------------------------------------------------------- reading files


def _norm_header(h: Any) -> tuple[str, list[str]]:
    s = str(h or "").strip().lower()
    return re.sub(r"[^a-z0-9]", "", s), re.findall(r"[a-z0-9]+", s)


# The supplier's own id for a country, used when calling its API (e.g. "Supplier Country ID").
SUPPLIER_REF_HEADERS = ("suppliercountryid", "suppliercountryref", "suppliercountrykey",
                        "suppliercountrycode", "countryid", "supplierid", "supplierref",
                        "destinationid", "locationid", "regionid", "externalid", "apicountryid",
                        "apiid", "skucountryid")  # fmt: skip


# Fields a person may assign to a column whose heading wasn't recognised.
PICKABLE = ("supplier_ref",)


def is_supplier_ref(flat: str) -> bool:
    # Also any "<prefix> country id" heading, e.g. "rom_COUNTRY_ID" (a supplier's own name for it).
    return (flat in SUPPLIER_REF_HEADERS or (flat.startswith("supplier") and flat.endswith("id"))
            or flat.endswith(("countryid", "countryref", "countrykey")))  # fmt: skip


def field_for(header: Any) -> str | None:
    """Which field a column holds, from its heading."""
    flat, words = _norm_header(header)
    if not flat:
        return None
    if flat in ("countryname", "country", "destination", "countryregion", "destinationname"):
        return "country"
    if flat in ("countrycode", "code", "iso", "iso2", "isocode", "countryiso", "iso31661", "iso3",
                "countryiso2", "cc"):  # fmt: skip
        return "code"
    if is_supplier_ref(flat):
        return "supplier_ref"
    if flat in ("network", "networkname", "operator", "operatorname", "carrier", "networks"):
        return "network"
    if flat in ("mccmnc", "plmn", "plmnid", "mccmnccode", "hni"):
        return "mccmnc"
    if flat.startswith(("effective", "validfrom", "startdate", "from")) or flat == "date":
        return "effective"
    if flat in ("notes", "note", "comment", "comments", "remarks"):
        return "notes"
    if flat in ("currency", "ccy"):
        return "currency"
    if "data" in flat or "mb" in words or flat.endswith("permb"):
        # "Data/MB", "Cost Rate/MB", "Price per MB", "USD/MB": a rate per megabyte is data.
        return "data_per_mb"
    if "sms" in flat:
        return "sms"
    if "voice" in flat or "call" in flat or "minute" in flat:
        if {"mt", "incoming", "terminated", "terminating", "receive", "received"} & set(words):
            return "voice_mt"
        return "voice_mo"
    return None


@dataclass
class Column:
    index: int  # 0-based position in the file
    header: str
    field: str | None  # what it's read as (None: not used)


def read_table(filename: str, data: bytes) -> list[tuple[int, dict[str, Any]]]:
    """The file's rows as (row number in the file, {field: raw value}), header row found."""
    return read_columns(filename, data)[0]


def read_columns(
    filename: str, data: bytes, choose: dict[str, int] | None = None
) -> tuple[list[tuple[int, dict[str, Any]]], list[Column]]:
    """read_table, plus the file's columns and what each is read as. When two columns could be
    the same field (e.g. "Cost Rate/MB" and "Selling Rate/MB"), the first is used unless
    `choose` names another column (by index) for that field; the other is then not used."""
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")) or data[:2] == b"PK":
        grid = _xlsx_rows(data)
    elif name.endswith((".csv", ".txt", ".tsv")) or not name:
        grid = _csv_rows(data)
    else:
        raise RateFileError("Upload a CSV or Excel (.xlsx) file.")
    for i, row in enumerate(grid[:20]):
        fields = [field_for(h) for h in row]
        if "country" in fields or "code" in fields:
            for want, idx in (choose or {}).items():
                # A column picked for a field: one the heading already suggests, or, for the
                # Supplier Country ID, any column the heading didn't name (e.g. "id").
                if not 0 <= idx < len(fields):
                    continue
                if fields[idx] == want or (want in PICKABLE and fields[idx] is None):
                    fields = [None if x == want else x for x in fields]
                    fields[idx] = want
            seen: set[str] = set()
            cols: list[Column] = []
            for j, (h, used) in enumerate(zip(row, fields, strict=False)):
                cols.append(
                    Column(j, str(h or "").strip(), used if used and used not in seen else None)
                )
                if used:
                    seen.add(used)
            # Every column a field could come from, so the choice can be offered.
            for j, could in enumerate(field_for(h) for h in row):
                if could and cols[j].field is None:
                    cols[j].field = f"?{could}"
            out: list[tuple[int, dict[str, Any]]] = []
            for n, values in enumerate(grid[i + 1 :], start=i + 2):
                rec: dict[str, Any] = {}
                for key, v in zip(fields, values, strict=False):
                    if key and key not in rec:
                        rec[key] = v
                if any(str(v).strip() for v in values if v is not None):
                    out.append((n, rec))
            if len(out) > MAX_ROWS:
                raise RateFileError(f"A file can have at most {MAX_ROWS} rows.")
            return out, cols
    raise RateFileError("No heading row with a Country Name or Country Code column was found.")


def _csv_rows(data: bytes) -> list[list[Any]]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("latin-1")
    sample = text[:4096]
    try:
        dialect: Any = csv.Sniffer().sniff(sample, delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    return [row for row in csv.reader(io.StringIO(text), dialect)]


MAX_XLSX_UNPACKED = 200 * 1024 * 1024


def _xlsx_rows(data: bytes) -> list[list[Any]]:
    try:
        # An Excel file is a zip: a small one can unpack to gigabytes and use up the memory.
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > MAX_XLSX_UNPACKED:
                raise RateFileError("This Excel file is too large.")
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except RateFileError:
        raise
    except Exception as exc:
        raise RateFileError("This Excel file can't be opened.") from exc
    try:
        ws = wb.worksheets[0]
        return [list(r) for r in ws.iter_rows(values_only=True)][: MAX_ROWS + 25]
    finally:
        wb.close()


# Cell values that mean "no rate" (the service isn't offered there).
BLANKS = {"", "-", "--", "\u2014", "\u2013", "n/a", "na", "null", "none", "nil", "not offered"}


def parse_rate(v: Any) -> Decimal | None:
    """'0.0050', '$0.005', '0,005', 0.005 -> Decimal; blank -> None. Raises ValueError."""
    if v is None:
        return None
    if isinstance(v, int | float | Decimal) and not isinstance(v, bool):
        d = Decimal(str(v))
    else:
        if str(v).strip().lower() in BLANKS:
            return None
        s = re.sub(r"[^\d.,\-]", "", str(v).strip())
        if not s:
            raise ValueError("not a number")
        if "," in s and "." not in s:
            s = s.replace(",", ".")
        s = s.replace(",", "")
        try:
            d = Decimal(s)
        except InvalidOperation as exc:
            raise ValueError("not a number") from exc
    if d < 0:
        raise ValueError("negative")
    if d > MAX_RATE:
        raise ValueError("too large")
    return d.quantize(SIX)


MONTHS = {
    m: i
    for i, m in enumerate(
        ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1
    )
}


def parse_date(v: Any) -> date | None:
    """2026-01-31, 31/01/2026, 31-01-2026, 31.01.2026, 31 Jan 2026, or an Excel date."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if isinstance(v, datetime):
        return v.date()
    if isinstance(v, date):
        return v
    s = str(v).strip()
    if m := re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?", s):
        return date(int(m[1]), int(m[2]), int(m[3]))
    if m := re.fullmatch(r"(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})", s):
        return date(int(m[3]), int(m[2]), int(m[1]))
    if m := re.fullmatch(r"(\d{1,2})[ \-]([A-Za-z]{3})[A-Za-z]*[ \-,]+(\d{4})", s):
        month = MONTHS.get(m[2].lower())
        if month:
            return date(int(m[3]), month, int(m[1]))
    raise ValueError("not a date")


@dataclass
class ParsedLine:
    row: int
    country: str
    iso2: str | None = None
    network: str = ""
    mccmnc: str = ""
    rates: dict[str, Decimal | None] = field(default_factory=dict)
    effective_from: date | None = None
    notes: str | None = None
    # The supplier's id for the country (its API uses it); from_file: the file gave it.
    supplier_ref: str | None = None
    ref_in_file: bool = False
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    left_out: bool = False  # the person chose not to import this row

    @property
    def key(self) -> Key:
        return key_of(self.iso2 or "", self.mccmnc, self.network)

    @property
    def empty(self) -> bool:
        return all(self.rates.get(r) is None for r in RATES)

    @property
    def keep_blank(self) -> bool:
        """A country row with a Supplier Country ID but no rates: kept, so the country is
        listed with no data rate (flagged, not sellable). A blank network row isn't."""
        return self.ref_in_file and not self.network and not self.mccmnc


def parse_lines(db: Session, raw: list[tuple[int, dict[str, Any]]]) -> list[ParsedLine]:
    match = geo_legacy.country_matcher(db)
    names = {c.name: c.iso2 for c in db.scalars(select(GeoCountry))}
    out: list[ParsedLine] = []
    for n, rec in raw:
        country = str(rec.get("country") or "").strip()
        code = str(rec.get("code") or "").strip()
        line = ParsedLine(row=n, country=country or code)
        c = match({"name": country, "code": code})
        if c is None and code and country:
            c = match({"name": country})
        if c is None:
            if not (country or code):
                line.errors.append("No country.")
            else:
                close = difflib.get_close_matches(country or code, list(names), n=1, cutoff=0.75)
                line.errors.append(f"Unknown country: {country or code}."
                                   + (f" Did you mean {close[0]}?" if close else ""))  # fmt: skip
        else:
            line.iso2 = c.iso2
            line.country = c.name
        line.network = str(rec.get("network") or "").strip()[:80]
        mccmnc = re.sub(r"[\s\-]", "", str(rec.get("mccmnc") or ""))
        if mccmnc.endswith(".0"):
            mccmnc = mccmnc[:-2]
        if mccmnc and not re.fullmatch(r"\d{5,6}", mccmnc):
            line.errors.append(f"MCCMNC {mccmnc} should be 5 or 6 digits.")
        line.mccmnc = mccmnc[:6]
        for r in RATES:
            try:
                line.rates[r] = parse_rate(rec.get(r))
            except ValueError as exc:
                line.errors.append(f"{LABELS[r]}: {RATE_ERRORS[str(exc)]}")
                line.rates[r] = None
        try:
            line.effective_from = parse_date(rec.get("effective"))
        except ValueError:
            line.errors.append(f"Effective date {rec.get('effective')} is not a date "
                               "(use YYYY-MM-DD).")  # fmt: skip
        except (TypeError, OverflowError):
            line.errors.append("Effective date is not a valid date.")
        notes = str(rec.get("notes") or "").strip()
        line.notes = notes[:255] or None
        ref = rec.get("supplier_ref")
        ref_s = "" if ref is None else str(ref).strip()
        if ref_s.endswith(".0") and ref_s[:-2].isdigit():
            ref_s = ref_s[:-2]  # a number read from Excel
        if ref_s.lower() in ("-", "n/a", "na", "none", "null"):
            ref_s = ""
        line.supplier_ref = ref_s[:64] or None
        line.ref_in_file = bool(line.supplier_ref)
        out.append(line)
    return out


LABELS = {"data_per_mb": "Data/MB", "sms": "SMS", "voice_mo": "Voice MO", "voice_mt": "Voice MT"}
RATE_ERRORS = {"not a number": "not a number.", "negative": "can't be below 0.",
               "too large": "too large."}  # fmt: skip


# ---------------------------------------------------------------- rates in force


@dataclass
class Effective:
    line: SupplierRate
    card: SupplierRateCard


def ordered(cards: Iterable[SupplierRateCard]) -> list[SupplierRateCard]:
    """Published versions in the order they apply."""
    pub = [c for c in cards if c.status == "published"]
    far = datetime.max.replace(tzinfo=UTC)
    return sorted(pub, key=lambda c: (c.effective_from, c.published_at or far, c.version))


def main_type(cards: Iterable[SupplierRateCard]) -> str:
    """The type whose rates stand for the supplier where no type is asked for (partner rate
    cards, the rate master): travel when it has travel cards (or none), else its first type."""
    have = {c.supply_type or DEFAULT_SUPPLY_TYPE for c in cards}
    if not have or DEFAULT_SUPPLY_TYPE in have:
        return DEFAULT_SUPPLY_TYPE
    return next((t for t in SUPPLY_TYPES if t in have), sorted(have)[0])


def of_type(cards: Iterable[SupplierRateCard], supply_type: str | None) -> list[SupplierRateCard]:
    """The versions of one type: each type is its own line of versions. None: the main type."""
    cards = list(cards)
    t = supply_type or main_type(cards)
    return [c for c in cards if (c.supply_type or DEFAULT_SUPPLY_TYPE) == t]


def effective(
    cards: Iterable[SupplierRateCard],
    on: date,
    *,
    extra: SupplierRateCard | None = None,
    exclude: str | None = None,
    supply_type: str | None = None,
) -> dict[Key, Effective]:
    """The lines in force on a day, for one type (None: the extra's type, else the main one).
    `extra` (a draft) is applied as if published last."""
    if supply_type is None and extra is not None:
        supply_type = extra.supply_type or DEFAULT_SUPPLY_TYPE
    cards = of_type(cards, supply_type)
    chain = [c for c in ordered(cards) if c.effective_from <= on and c.id != exclude]
    if extra is not None:
        chain.append(extra)
    return _apply(chain)


def _apply(chain: list[SupplierRateCard]) -> dict[Key, Effective]:
    state: dict[Key, Effective] = {}
    for card in chain:
        if card.mode == "full":
            state = {}
        for ln in card.lines:
            k = key_of(ln.country_iso2, ln.mccmnc, ln.network)
            if all(getattr(ln, r) is None for r in RATES):
                state.pop(k, None)  # a blank line in an update ends that country / network
            else:
                state[k] = Effective(ln, card)
    return state


def before(cards: Iterable[SupplierRateCard], card: SupplierRateCard) -> dict[Key, Effective]:
    """What was in force just before this version applied (a draft: as if published now)."""
    cards = of_type(cards, card.supply_type or DEFAULT_SUPPLY_TYPE)
    chain = ordered(c for c in cards if c.id != card.id)
    if card.status == "published":
        full = ordered(cards)
        chain = full[: full.index(card)] if card in full else chain
    else:
        chain = [c for c in chain if c.effective_from <= card.effective_from]
    return _apply(chain)


def make_full(cards: Iterable[SupplierRateCard], card: SupplierRateCard) -> bool:
    """Turn a "changes only" version into the full price list it results in: the lines in
    force just before it (a draft: as if published now) with its own laid over them, a blank
    line ending its country / network. Done when it is published, so the live version always
    holds every rate in force and only one version is live at a time. False: already full."""
    if card.mode != "partial":
        return False
    state = dict(before(cards, card))
    for ln in card.lines:
        k = key_of(ln.country_iso2, ln.mccmnc, ln.network)
        if all(getattr(ln, r) is None for r in RATES):
            state.pop(k, None)
        else:
            state[k] = Effective(ln, card)
    lines: list[SupplierRate] = []
    for e in state.values():
        if e.card is card:
            lines.append(e.line)
        else:
            src = e.line
            lines.append(SupplierRate(country_iso2=src.country_iso2, network=src.network,
                                      mccmnc=src.mccmnc, notes=src.notes,
                                      supplier_ref=src.supplier_ref,
                                      **{r: getattr(src, r) for r in RATES}))  # fmt: skip
    card.lines = lines
    card.mode = "full"
    return True


def fold_published(cards: list[SupplierRateCard]) -> list[SupplierRateCard]:
    """Rate cards published before "one live version at a time": every published "changes
    only" version becomes the full price list it resulted in, oldest first. The rates in force
    on every day stay exactly as they were; only the newest version in force is now live."""
    changed = []
    for t in {c.supply_type or DEFAULT_SUPPLY_TYPE for c in cards}:
        same = of_type(cards, t)
        for c in ordered(same):
            if make_full(same, c):
                changed.append(c)
    return changed


def card_state(card: SupplierRateCard, cards: list[SupplierRateCard], today: date) -> str:
    """draft, withdrawn, scheduled, current (the live version: its lines are in force) or
    superseded (offline: a later version replaced it)."""
    if card.status != "published":
        return card.status
    if card.effective_from > today:
        return "scheduled"
    now = effective(cards, today, supply_type=card.supply_type or DEFAULT_SUPPLY_TYPE)
    return "current" if any(e.card.id == card.id for e in now.values()) else "superseded"


@dataclass
class Change:
    kind: str  # new, removed, up, down, mixed, same
    before: dict[str, Decimal | None] | None
    pct: dict[str, float | None]


def compare(
    before: dict[str, Decimal | None] | None, after: dict[str, Decimal | None] | None
) -> Change:
    if before is None and after is not None:
        return Change("new", None, {})
    if after is None:
        return Change("removed", before, {})
    assert before is not None
    pct: dict[str, float | None] = {}
    ups = downs = 0
    for r in RATES:
        b, a = before.get(r), after.get(r)
        if b == a:
            continue
        if b is None or a is None:
            pct[r] = None
            ups += a is not None and b is None
            downs += a is None
            continue
        pct[r] = float((a - b) / b) if b else None
        ups += a > b
        downs += a < b
    kind = "same" if not (ups or downs) else "up" if not downs else "down" if not ups else "mixed"
    return Change(kind, before, pct)


def rates_of(x: SupplierRate | ParsedLine) -> dict[str, Decimal | None]:
    if isinstance(x, ParsedLine):
        return dict(x.rates)
    return {r: getattr(x, r) for r in RATES}


def country_refs(lines: Iterable[SupplierRate]) -> dict[str, str]:
    """The supplier's id per country, from rate lines (the first line in a country that has
    one)."""
    out: dict[str, str] = {}
    for ln in lines:
        if ln.supplier_ref and ln.country_iso2 not in out:
            out[ln.country_iso2] = ln.supplier_ref
    return out


def supplier_country_ref(
    db: Session, supplier_id: str, iso2: str, on: date | None = None,
    supply_type: str | None = None,
) -> str | None:  # fmt: skip
    """The supplier's own id for a country, for calls to its API: from the rates in force."""
    cards = list(db.scalars(select(SupplierRateCard)
                            .where(SupplierRateCard.supplier_id == supplier_id)))  # fmt: skip
    state = effective(cards, on or date.today(), supply_type=supply_type)
    return country_refs(e.line for e in state.values()).get(iso2.upper())


# ---------------------------------------------------------------- writing files


@dataclass
class OutLine:
    country: str
    iso2: str
    network: str
    mccmnc: str
    rates: dict[str, Decimal | None]
    effective_from: date | None  # None: left for the import dialog's date
    currency: str
    notes: str | None
    supplier_ref: str | None = None


def _num(v: Decimal | None) -> str:
    return "" if v is None else f"{v.normalize():f}" if v != 0 else "0"


def _float(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def to_csv(lines: list[OutLine]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(HEADERS)
    for ln in lines:
        w.writerow([ln.country, ln.iso2, ln.supplier_ref or "", ln.network, ln.mccmnc,
                    *(_num(ln.rates.get(r)) for r in RATES),
                    ln.effective_from.isoformat() if ln.effective_from else "",
                    ln.currency, ln.notes or ""])  # fmt: skip
    return ("﻿" + buf.getvalue()).encode("utf-8")


def to_xlsx(lines: list[OutLine], title: str, facts: list[tuple[str, str]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Rate card"
    ws["A1"] = title
    ws["A1"].font = Font(bold=True, size=14)
    for i, (k, v) in enumerate(facts, start=2):
        ws.cell(row=i, column=1, value=k).font = Font(bold=True, color="64748B")
        ws.cell(row=i, column=2, value=v)
    head = len(facts) + 3
    fill = PatternFill("solid", fgColor="0F172A")
    for col, h in enumerate(HEADERS, start=1):
        c = ws.cell(row=head, column=col, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = fill
        c.alignment = Alignment(vertical="center", wrap_text=True)
    for n, ln in enumerate(lines, start=head + 1):
        values: list[Any] = [ln.country, ln.iso2, ln.supplier_ref, ln.network or None,
                             ln.mccmnc or None,
                             *(_float(ln.rates.get(r)) for r in RATES),
                             ln.effective_from, ln.currency, ln.notes]  # fmt: skip
        for col, v in enumerate(values, start=1):
            c = ws.cell(row=n, column=col, value=v)
            if col == 3:
                c.number_format = "@"
            elif 6 <= col <= 9:
                c.number_format = "0.000000"
            elif col == 10:
                c.number_format = "yyyy-mm-dd"
    for col, width in enumerate((28, 13, 18, 22, 11, 14, 14, 16, 16, 14, 10, 30), start=1):
        ws.column_dimensions[get_column_letter(col)].width = width
    ws.row_dimensions[head].height = 30
    ws.freeze_panes = ws.cell(row=head + 1, column=2)
    if lines:
        ws.auto_filter.ref = f"A{head}:{get_column_letter(len(HEADERS))}{head + len(lines)}"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def template_lines() -> list[OutLine]:
    d = date.today()
    return [
        OutLine("United States", "US", "", "", {"data_per_mb": Decimal("0.005"),
                "sms": Decimal("0.001"), "voice_mo": Decimal("0.02"),
                "voice_mt": Decimal("0.015")}, d, "USD", None, "1001"),
        OutLine("United Kingdom", "GB", "", "", {"data_per_mb": Decimal("0.0045"),
                "sms": Decimal("0.0009"), "voice_mo": Decimal("0.018"),
                "voice_mt": Decimal("0.014")}, d, "USD", None, "1002"),
        OutLine("Germany", "DE", "Vodafone", "26202", {"data_per_mb": Decimal("0.004"),
                "sms": None, "voice_mo": None, "voice_mt": None}, d, "USD",
                "Network line: overrides the country line for this network", "1003"),
    ]  # fmt: skip


def supplier_template_lines(
    coverage: list[tuple[str, str, list[dict[str, Any]]]],
    current: dict[Key, dict[str, Decimal | None]],
    currency: str,
    refs: dict[str, str] | None = None,
) -> list[OutLine]:
    """A file to fill in for one supplier: a row per country it serves and per partner network
    there, with today's rates already in where it has them and the effective date left blank."""
    out: list[OutLine] = []
    for iso2, name, networks in sorted(coverage, key=lambda c: c[1]):
        ref = (refs or {}).get(iso2)
        out.append(OutLine(name, iso2, "", "", current.get(key_of(iso2, "", ""), {}), None,
                           currency, None, ref))  # fmt: skip
        for n in networks:
            net, mccmnc = str(n.get("name") or ""), str(n.get("mccmnc") or "")
            k = key_of(iso2, mccmnc, net)
            if net or mccmnc:
                note = "Network line: only if this network costs something else"
                rates = current.get(k, {})
                out.append(OutLine(name, iso2, net, mccmnc, rates, None, currency, note, ref))
    return out


# ---------------------------------------------------------------- import from tele2


@dataclass
class LegacyRatesPlan:
    rows: int = 0
    versions: list[str] = field(default_factory=list)
    lines: int = 0
    skipped_existing: int = 0
    suppliers_missing: list[str] = field(default_factory=list)
    countries_unmatched: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def read_legacy(cfg: DatabaseConfig) -> list[dict[str, Any]] | None:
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


def _read(conn: Connection) -> list[dict[str, Any]] | None:
    return geo_legacy.rows(
        conn,
        "supplier_rates",
        [
            "id",
            "country_name",
            "data_per_mb_rate",
            "per_sms_rate",
            "voice_call_per_min_rate",
            "voice_mt_per_min_rate",
            "supplier_id",
            "supplier_name",
            "effective_date",
            "status",
        ],
    )


def plan_legacy(
    db: Session,
    rows: list[dict[str, Any]] | None,
    *,
    apply: bool,
    actor: str | None,
    next_version: Callable[[str], int],
) -> LegacyRatesPlan:
    """Old rows become published versions, one per supplier and effective date: the oldest is a
    full version, later ones update the countries they list. A version already imported (same
    supplier and date, from tele2) is skipped, so the import can be run again."""
    plan = LegacyRatesPlan()
    if rows is None:
        plan.warnings.append("missing_table:supplier_rates")
        return plan
    plan.rows = len(rows)
    match = geo_legacy.country_matcher(db)
    suppliers = {s.id: s for s in db.scalars(select(Supplier))}
    have = {(c.supplier_id, c.effective_from) for c in db.scalars(
        select(SupplierRateCard).where(SupplierRateCard.source == "legacy"))}  # fmt: skip
    taken_ids = set(db.scalars(select(SupplierRate.id)))
    groups: dict[tuple[str, date], list[dict[str, Any]]] = {}
    unmatched: set[str] = set()
    missing: set[str] = set()
    for r in rows:
        if str(r.get("status") or "active").lower() not in ("active", "1", "true"):
            continue
        sid = str(r.get("supplier_id") or "").strip()
        if sid not in suppliers:
            missing.add(str(r.get("supplier_name") or sid))
            continue
        try:
            d = parse_date(r.get("effective_date")) or date.today()
        except ValueError:
            d = date.today()
        groups.setdefault((sid, d), []).append(r)
    plan.suppliers_missing = sorted(missing)
    first: set[str] = {c.supplier_id for c in db.scalars(
        select(SupplierRateCard).where(SupplierRateCard.status == "published"))}  # fmt: skip
    for (sid, d), group in sorted(groups.items(), key=lambda g: (g[0][0], g[0][1])):
        sup = suppliers[sid]
        if (sid, d) in have:
            plan.skipped_existing += 1
            first.add(sid)
            continue
        lines: dict[Key, SupplierRate] = {}
        for r in group:
            c = match({"name": r.get("country_name")})
            if c is None:
                unmatched.add(str(r.get("country_name")))
                continue
            vals = {}
            for ours, theirs in (("data_per_mb", "data_per_mb_rate"), ("sms", "per_sms_rate"),
                                 ("voice_mo", "voice_call_per_min_rate"),
                                 ("voice_mt", "voice_mt_per_min_rate")):  # fmt: skip
                try:
                    vals[ours] = parse_rate(r.get(theirs))
                except ValueError:
                    vals[ours] = None
            rid = str(r.get("id") or "").strip()[:36]
            lid = rid if rid and rid not in taken_ids else None
            if lid:
                taken_ids.add(lid)
            lines[key_of(c.iso2, "", "")] = SupplierRate(
                **({"id": lid} if lid else {}), country_iso2=c.iso2, network="", mccmnc="",
                **vals,
            )  # fmt: skip
        if not lines:
            continue
        plan.versions.append(f"{sup.name} {d.isoformat()}")
        plan.lines += len(lines)
        if not apply:
            first.add(sid)
            continue
        db.add(SupplierRateCard(
            supplier_id=sid, version=next_version(sid), name="From tele2",
            mode="partial" if sid in first else "full", status="published",
            currency=sup.currency or "USD", effective_from=d, source="legacy",
            created_by=actor, published_by=actor, published_at=datetime.now(UTC),
            notes="Imported from the previous system (tele2).", lines=list(lines.values()),
        ))  # fmt: skip
        first.add(sid)
        db.flush()
    plan.countries_unmatched = sorted(unmatched)
    return plan


def remember_networks(
    db: Session, lines: Iterable[tuple[str | None, str | None, str | None]]
) -> None:
    """Add networks typed on rate lines (country, name, MCC-MNC) to the country's network list,
    so the next rate card offers them. Names already listed only gain a missing code."""
    wanted: dict[tuple[str, str], tuple[str, str | None]] = {}
    for iso2, name, code in lines:
        name = " ".join((name or "").split())
        if name and iso2:
            wanted.setdefault((iso2.upper(), name.lower()), (name, code))
    if not wanted:
        return
    countries = {k[0] for k in wanted}
    have = {
        (n.country_iso2, n.name.lower()): n
        for n in db.scalars(select(GeoNetwork).where(GeoNetwork.country_iso2.in_(countries)))
    }
    for (iso2, low), (name, code) in wanted.items():
        n = have.get((iso2, low))
        if n is None:
            db.add(GeoNetwork(country_iso2=iso2, name=name, mccmnc=[code] if code else [],
                              technologies=[], is_active=True))  # fmt: skip
        elif code and code not in n.mccmnc:
            n.mccmnc = [*n.mccmnc, code]
