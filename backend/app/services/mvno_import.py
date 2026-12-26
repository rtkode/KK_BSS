"""A supplier's MVNO price list from a file: its monthly packages, and what roaming costs.

An Excel file can hold both, each on a sheet of its own (whatever the sheets are called: a sheet
is known by its headings). A CSV file holds one of them.

Packages: a package with a code already known is changed, a new code is added, and packages not
in the file stay as they are. An empty cost means that term isn't offered, an empty allowance
that the package has none of it, and "Unlimited" is understood.
Roaming: countries in the file get its rates, the others stay as they are.
"""

from __future__ import annotations

import io
import uuid
import zipfile
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Literal

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import MvnoPackage, MvnoPlan, MvnoRateLine, MvnoRoamingRate, Supplier
from app.services import geo_legacy, mvno
from app.services.mvno import MvnoError
from app.services.supplier_rates import (
    BLANKS,
    MAX_XLSX_UNPACKED,
    RateFileError,
    _csv_rows,
    parse_rate,
)

MAX_ROWS = 2000
Action = Literal["new", "change", "same"]
PACKAGE_HEADS = {
    "code": ("packagecode", "plancode", "productcode", "code", "sku"),
    "name": ("packagename", "planname", "productname", "name", "package", "plan"),
    "countries": ("country", "countries", "countrycode", "countrycodes", "iso", "iso2"),
    "region_name": ("region", "regionname"),
    "data_mb": ("datamb", "data", "datainmb"),
    "data_gb": ("datagb", "gb"),
    "voice_minutes": ("voiceminutes", "voice", "minutes", "callminutes", "voicemin"),
    "sms_count": ("sms", "smscount", "texts"),
    "currency": ("currency", "ccy"),
    "1": ("cost1month", "cost1months", "monthlycost", "costmonth", "1month"),
    "3": ("cost3months", "cost3month", "3months"),
    "6": ("cost6months", "cost6month", "6months"),
    "12": ("cost12months", "cost12month", "cost1year", "costyear", "yearlycost", "12months"),
}
ROAMING_HEADS = {
    "country": ("country", "countryname", "destination"),
    "iso": ("countrycode", "iso", "iso2", "code"),
    "currency": ("currency", "ccy"),
    "data_mb": ("datapermb", "datamb", "ratepermb", "data"),
    "call_out": ("callmadepermin", "callmadeperminute", "callsmade", "voicemo", "voicemopermin",
                 "outgoingpermin", "callout"),
    "call_in": ("callreceivedpermin", "callreceivedperminute", "callsreceived", "voicemt",
                "voicemtpermin", "incomingpermin", "callin"),
    "sms": ("smseach", "sms", "smsmo", "persms"),
}  # fmt: skip
ROAMING_ONLY = {"call_out", "call_in"}


@dataclass
class PackageRow:
    line: int
    raw: dict[str, Any]
    errors: list[str] = field(default_factory=list)
    package: MvnoPackage | None = None  # the one it changes
    action: Action = "new"
    used: bool = False  # on a partner's rate card or in its plans


@dataclass
class RoamingRow:
    line: int
    iso: str | None
    country: str
    currency: str
    rates: dict[str, Decimal | None]
    errors: list[str] = field(default_factory=list)
    action: Action = "new"


@dataclass
class PriceList:
    packages: list[PackageRow]
    roaming: list[RoamingRow]

    @property
    def wrong(self) -> int:
        return (sum(1 for p in self.packages if p.errors)
                + sum(1 for r in self.roaming if r.errors))  # fmt: skip

    @property
    def changes(self) -> int:
        """Good rows that add or change something."""
        return (sum(1 for p in self.packages if not p.errors and p.action != "same")
                + sum(1 for r in self.roaming if not r.errors and r.action != "same"))  # fmt: skip

    def live_with(self, has_roaming: bool) -> bool:
        """It changes something partners already pay for: a package they sell, or the roaming
        rates once there are some."""
        return any(p.used and p.action == "change" and not p.errors for p in self.packages) or (
            has_roaming and any(r.action != "same" and not r.errors for r in self.roaming)
        )


def _flat(h: Any) -> str:
    return "".join(ch for ch in str(h or "").lower() if ch.isalnum())


def _grids(filename: str, data: bytes) -> list[list[list[Any]]]:
    name = (filename or "").lower()
    if name.endswith((".xlsx", ".xlsm")) or data[:2] == b"PK":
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
            return [
                [list(r) for r in ws.iter_rows(values_only=True, max_row=MAX_ROWS + 25)]
                for ws in wb.worksheets[:10]
            ]
        finally:
            wb.close()
    if name.endswith((".csv", ".txt", ".tsv")) or not name:
        return [_csv_rows(data)[: MAX_ROWS + 25]]
    raise RateFileError("Upload a CSV or Excel (.xlsx) file.")


def _fields(row: list[Any], heads: dict[str, tuple[str, ...]]) -> dict[str, int]:
    """{field: column}, the first column that fits each."""
    flat = [_flat(h) for h in row]
    out: dict[str, int] = {}
    for f, names in heads.items():
        for n in names:
            if n in flat and flat.index(n) not in out.values():
                out[f] = flat.index(n)
                break
    return out


def _table(grid: list[list[Any]]) -> tuple[str, list[tuple[int, dict[str, Any]]]] | None:
    """("packages" | "roaming", rows) of one sheet, or None when it is neither."""
    for i, row in enumerate(grid[:20]):
        pkg, roam = _fields(row, PACKAGE_HEADS), _fields(row, ROAMING_HEADS)
        if "code" in pkg and "name" in pkg and any(t in pkg for t in ("1", "3", "6", "12")):
            kind, cols = "packages", pkg
        elif ("country" in roam or "iso" in roam) and ROAMING_ONLY & roam.keys():
            kind, cols = "roaming", roam
        else:
            continue
        rows = []
        for n, values in enumerate(grid[i + 1 :], start=i + 2):
            if any(str(v).strip() for v in values if v is not None):
                rows.append((n, {f: values[c] if c < len(values) else None
                                 for f, c in cols.items()}))  # fmt: skip
        if len(rows) > MAX_ROWS:
            raise RateFileError(f"A sheet can have at most {MAX_ROWS:,} rows.")
        return kind, rows
    return None


def _text(v: Any) -> str:
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v).strip() if v is not None else ""


def _blank(v: Any) -> bool:
    return _text(v).lower() in BLANKS


def _amount(v: Any, what: str, errors: list[str], scale: int = 1) -> tuple[int | None, bool]:
    """(how much a month, unlimited)."""
    if _blank(v):
        return None, False
    if _text(v).lower() in ("unlimited", "unl", "unlim"):
        return None, True
    try:
        d = parse_rate(v)
    except ValueError:
        d = None
    if d is None or d < 0 or d * scale != int(d * scale):
        errors.append(f"{what} not understood: {_text(v)[:30]}.")
        return None, False
    return int(d * scale) or None, False


def _package_row(n: int, rec: dict[str, Any], match: Any) -> PackageRow:
    r = PackageRow(n, {})
    codes = []
    for part in _text(rec.get("countries")).replace(";", ",").split(","):
        if part.strip():
            c = match({"name": part.strip(), "code": part.strip()})
            if c is None:
                r.errors.append(f"Unknown country: {part.strip()[:40]}.")
            else:
                codes.append(c.iso2)
    gb = _blank(rec.get("data_mb")) and not _blank(rec.get("data_gb"))
    data, data_un = _amount(rec.get("data_gb") if gb else rec.get("data_mb"), "Data", r.errors,
                            1024 if gb else 1)  # fmt: skip
    voice, voice_un = _amount(rec.get("voice_minutes"), "Voice minutes", r.errors)
    sms, sms_un = _amount(rec.get("sms_count"), "SMS", r.errors)
    costs: dict[str, str] = {}
    for term in ("1", "3", "6", "12"):
        v = rec.get(term)
        if _blank(v):
            continue
        try:
            costs[term] = str(parse_rate(v))
        except ValueError:
            r.errors.append(f"Cost for {term} months not understood: {_text(v)[:30]}.")
    r.raw = {
        "code": _text(rec.get("code")), "name": _text(rec.get("name")), "countries": codes,
        "region_name": _text(rec.get("region_name")) or None,
        "data_mb": data, "data_unlimited": data_un, "voice_minutes": voice,
        "voice_unlimited": voice_un, "sms_count": sms, "sms_unlimited": sms_un,
        "currency": _text(rec.get("currency")), "costs": costs,
    }  # fmt: skip
    return r


def _facts(p: MvnoPackage) -> dict[str, Any]:
    return {**mvno.plan_facts(p), "name": p.name, "currency": p.currency,
            "costs": {t: Decimal(c) for t, c in (p.costs or {}).items()}}  # fmt: skip


def _check_packages(db: Session, s: Supplier, rows: list[PackageRow], actor: str) -> None:
    have = {p.code.lower(): p for p in db.scalars(
        select(MvnoPackage).where(MvnoPackage.supplier_id == s.id))}  # fmt: skip
    used = set(db.scalars(select(MvnoRateLine.package_id).distinct())) | set(
        db.scalars(select(MvnoPlan.package_id).distinct()))  # fmt: skip
    seen: set[str] = set()
    for r in rows:
        key = r.raw["code"].lower()
        if key and key in seen:
            r.errors.append("This package code is in the file twice.")
        seen.add(key)
        old = have.get(key)
        if old is not None:
            r.package, r.used = old, old.id in used
            r.raw["code"] = old.code
            r.raw["region_name"] = r.raw["region_name"] or old.region_name
        r.raw["active"] = old.active if old is not None else True
        if r.errors:
            continue
        # The same rules as a package typed in, tried on a copy that is never saved.
        trial = MvnoPackage(id=old.id if old is not None else str(uuid.uuid4()), supplier_id=s.id)
        try:
            mvno.save_package(db, trial, r.raw, actor)
        except MvnoError as e:
            r.errors.append(str(e))
            continue
        if old is not None:
            r.action = "same" if _facts(old) == _facts(trial) else "change"


def _check_roaming(db: Session, s: Supplier, rows: list[tuple[int, dict[str, Any]]],
                   match: Any) -> list[RoamingRow]:  # fmt: skip
    have = {r.country_iso2: r for r in db.scalars(
        select(MvnoRoamingRate).where(MvnoRoamingRate.supplier_id == s.id))}  # fmt: skip
    out: list[RoamingRow] = []
    seen: set[str] = set()
    for n, rec in rows:
        name, code = _text(rec.get("country")), _text(rec.get("iso"))
        c = match({"name": name or code, "code": code}) or match({"name": name, "code": name})
        r = RoamingRow(n, c.iso2 if c else None, c.name if c else name or code,
                       _text(rec.get("currency")).upper(), {})  # fmt: skip
        if c is None:
            r.errors.append(f"Unknown country: {(name or code or '(empty)')[:40]}.")
        elif c.iso2 in seen:
            r.errors.append("This country is in the file twice.")
        else:
            seen.add(c.iso2)
        for k in mvno.ROAMING_KINDS:
            v = rec.get(k)
            try:
                r.rates[k] = None if _blank(v) else mvno.money(
                    parse_rate(v), r.country, unit=mvno.UNIT)  # fmt: skip
            except (ValueError, MvnoError):
                r.rates[k] = None
                r.errors.append(f"Rate not understood: {_text(v)[:30]}.")
        if not r.errors and all(v is None for v in r.rates.values()):
            r.errors.append("No rate for this country.")
        try:
            r.currency = mvno.clean_currency(r.currency)
        except MvnoError as e:
            r.errors.append(str(e))
        out.append(r)
    good = [r for r in out if not r.errors]
    main = good[0].currency if good else None
    for r in good:
        if r.currency != main:
            r.errors.append(f"All roaming rates of a supplier are in one currency ({main}).")
    left = {iso for iso in have if iso not in seen}
    kept = next((have[i].currency for i in left), None)
    if main and kept and kept != main:
        for r in good:
            r.errors.append(f"The rates of the other countries are in {kept}. Change the currency"
                            " with all of them in the file.")  # fmt: skip
    for r in out:
        old = have.get(r.iso or "")
        if old is not None:
            same = old.currency == r.currency and all(
                (Decimal(o) if (o := getattr(old, k)) is not None else None) == r.rates.get(k)
                for k in mvno.ROAMING_KINDS)  # fmt: skip
            r.action = "same" if same else "change"
    return out


def read(db: Session, s: Supplier, filename: str, data: bytes, actor: str) -> PriceList:
    """Check the file against what the supplier has. Nothing is saved."""
    match = geo_legacy.country_matcher(db)
    packages: list[PackageRow] = []
    roaming: list[tuple[int, dict[str, Any]]] = []
    for grid in _grids(filename, data):
        t = _table(grid)
        if t is None:
            continue
        if t[0] == "packages":
            packages += [_package_row(n, rec, match) for n, rec in t[1]]
        else:
            roaming += t[1]
    if not packages and not roaming:
        raise RateFileError("No packages or roaming rates were found. The headings should be like "
                            "those in the sample file.")  # fmt: skip
    trial = db.begin_nested()  # whatever saving a package also sets is undone: this only checks
    try:
        with db.no_autoflush:
            _check_packages(db, s, packages, actor)
            return PriceList(packages, _check_roaming(db, s, roaming, match))
    finally:
        trial.rollback()


SAMPLE: tuple[tuple[str, list[str], list[Any]], ...] = (
    ("Packages",
     ["Package code", "Package name", "Country", "Data (MB)", "Voice (minutes)",
      "SMS", "Currency", "Cost 1 month", "Cost 3 months", "Cost 6 months", "Cost 12 months"],
     ["UK-5", "UK 5 GB", "GB", 5120, 250, 250, "USD", 4, 11.4, 21.6, 40.8]),
    ("Roaming rates",
     ["Country", "Country code", "Currency", "Data per MB", "Call made per min",
      "Call received per min", "SMS each"],
     ["France", "FR", "USD", 0.01, 0.2, 0.05, 0.04]),
)  # fmt: skip


def template() -> bytes:
    """A file with both sheets, one example row on each."""
    wb = Workbook()
    for i, (title, heads, example) in enumerate(SAMPLE):
        ws = wb.worksheets[0] if i == 0 else wb.create_sheet()
        ws.title = title
        ws.append(heads)
        ws.append(example)
        for c, h in enumerate(heads, start=1):
            ws.cell(1, c).font = Font(bold=True)
            ws.column_dimensions[ws.cell(1, c).column_letter].width = max(12, len(h) + 3)
        ws.freeze_panes = "A2"
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def save(db: Session, s: Supplier, pl: PriceList, actor: str) -> tuple[int, int]:
    """Save the rows without problems: (packages, roaming countries) added or changed."""
    n = 0
    for r in pl.packages:
        if r.errors or r.action == "same":
            continue
        p = r.package or MvnoPackage(id=str(uuid.uuid4()), supplier_id=s.id)
        with db.no_autoflush:
            mvno.save_package(db, p, r.raw, actor)
        db.add(p)
        db.flush()
        n += 1
    good = [r for r in pl.roaming if not r.errors and r.action != "same"]
    if good:
        rows = {r.country_iso2: {"country_iso2": r.country_iso2, **{
            k: getattr(r, k) for k in mvno.ROAMING_KINDS}} for r in db.scalars(
                select(MvnoRoamingRate).where(MvnoRoamingRate.supplier_id == s.id))}  # fmt: skip
        for x in good:
            rows[x.iso or ""] = {"country_iso2": x.iso, **x.rates}
        mvno.save_roaming(db, s.id, good[0].currency, list(rows.values()))
    return n, len(good)
