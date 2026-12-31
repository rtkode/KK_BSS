"""Supplier CDRs: sync files from the supplier's sFTP server to a local folder, then read them
into usage_records.

    sync(db, settings, connection, trigger=..., actor=...)   download new files + import
    import_folder(db, settings, connection, run)              import what waits locally
    import_file(db, connection, file_row)                     one file (also "Import again")

The local folder is the connection's "local_folder" setting, or <instance>/cdr/<supplier code>.
Files are kept there as the raw copy. A file is downloaded again only when its size on the
server changed; a file with the same content (sha256) as one already imported is skipped, and a
record already imported (same supplier + event_key) is never added twice.

Files are CSV-like (comma, semicolon, pipe or tab; .gz and .zip are opened). The header row is
found by its column names, e.g. ICCID / IMSI / MSISDN, Start time, Bytes up / down / total,
Duration, MCCMNC, Country, Usage type, Record id (see COLUMNS for every name understood).
"""

from __future__ import annotations

import csv
import functools
import gzip
import hashlib
import io
import itertools
import json
import logging
import re
import threading
import zipfile
from collections.abc import Iterable, Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from sqlalchemy import func, insert, or_, select, text
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.integrations.suppliers.base import SupplierApiError
from app.integrations.suppliers.sftp import SftpAdapter, safe_name
from app.models import (
    CatalogueBundle,
    CustomerService,
    GeoCountry,
    MvnoUsage,
    SimCard,
    SupplierApiCall,
    SupplierCdrFile,
    SupplierCdrRun,
    SupplierConnection,
    SupplierCountry,
    UsageDaily,
    UsageRecord,
)
from app.models.base import utcnow
from app.models.supplier import new_id
from app.services import mvno_usage, rating, supplier_api

log = logging.getLogger(__name__)

BATCH = 1000
BAD_LINES_KEPT = 20
MAX_FILE_BYTES = 2 * 1024**3  # a CDR file bigger than this is refused (read whole into memory)
_EXT = (".csv", ".txt", ".cdr", ".dat", ".tsv", ".gz", ".zip")


class CdrError(Exception):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


# ---------------------------------------------------------------- the local folder


def default_folder(settings: Settings, c: SupplierConnection) -> Path:
    code = safe_name(c.supplier.code if c.supplier else c.supplier_id) or c.supplier_id
    return Path(settings.instance_dir) / "cdr" / code.lower()


def local_folder(settings: Settings, c: SupplierConnection) -> Path:
    """The folder files are synced to. A relative path is taken inside the instance folder."""
    given = str((c.settings or {}).get("local_folder") or "").strip()
    if not given:
        return default_folder(settings, c).resolve()
    if "\x00" in given or ".." in Path(given).parts:
        raise CdrError("The local folder may not contain '..'.")
    p = Path(given).expanduser()
    if not p.is_absolute():
        p = Path(settings.instance_dir) / p
    p = p.resolve()
    if len(p.parts) < 3:  # "/" or "/var": too broad to fill with CDR files
        raise CdrError(f"Choose a folder of its own for CDR files, not {p}.")
    return p


def folder_clash(db: Session, settings: Settings, c: SupplierConnection) -> str | None:
    """Each supplier keeps its CDR files in a folder of its own: the name of another supplier
    whose folder is the same as, inside or around this one's."""
    try:
        mine = local_folder(settings, c)
    except CdrError:
        return None
    others = db.scalars(
        select(SupplierConnection).where(
            SupplierConnection.protocol == "sftp",
            SupplierConnection.supplier_id != c.supplier_id,
        )
    ).all()
    for o in others:
        try:
            theirs = local_folder(settings, o)
        except CdrError:
            continue
        if mine == theirs or mine.is_relative_to(theirs) or theirs.is_relative_to(mine):
            return o.supplier.name if o.supplier else o.supplier_id
    return None


def folder_state(
    settings: Settings, c: SupplierConnection, db: Session | None = None
) -> dict[str, Any]:
    clash = folder_clash(db, settings, c) if db is not None else None
    try:
        p = local_folder(settings, c)
        if clash:
            raise CdrError(
                f"{clash} already uses this folder. Each supplier needs a CDR folder of its own."
            )
    except CdrError as exc:
        return {
            "path": None,
            "exists": False,
            "writable": False,
            "error": exc.message,
            "default": False,
        }
    exists = p.is_dir()
    writable = exists and _writable(p)
    return {"path": str(p), "exists": exists, "writable": writable, "error": None,
            "default": not str((c.settings or {}).get("local_folder") or "").strip()}  # fmt: skip


def _writable(p: Path) -> bool:
    probe = p / ".kkbss-write-test"
    try:
        probe.write_bytes(b"")
        probe.unlink()
        return True
    except OSError:
        return False


def _ensure(p: Path) -> Path:
    try:
        p.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise CdrError(f"The local folder {p} could not be made: {exc.strerror or exc}") from exc
    if not _writable(p):
        raise CdrError(f"The local folder {p} can't be written to by the server.")
    return p


# ---------------------------------------------------------------- schedule


def every_minutes(c: SupplierConnection) -> int:
    try:
        return int(str((c.settings or {}).get("sync_every") or "0"))
    except ValueError:
        return 0


def last_run(db: Session, c: SupplierConnection) -> SupplierCdrRun | None:
    return db.scalars(
        select(SupplierCdrRun)
        .where(SupplierCdrRun.connection_id == c.id)
        .order_by(SupplierCdrRun.started_at.desc())
        .limit(1)
    ).first()


def next_due(db: Session, c: SupplierConnection, now: datetime | None = None) -> datetime | None:
    """When the schedule runs the connection next (now, if it never ran); None when off."""
    n = every_minutes(c)
    if not n or not c.is_active:
        return None
    last = last_run(db, c)
    return (last.started_at + timedelta(minutes=n)) if last else (now or utcnow())


def due_connections(db: Session, now: datetime | None = None) -> list[SupplierConnection]:
    now = now or utcnow()
    rows = db.scalars(
        select(SupplierConnection).where(
            SupplierConnection.protocol == "sftp", SupplierConnection.is_active.is_(True)
        )
    ).all()
    out = []
    for c in rows:
        due = next_due(db, c, now)
        if due is not None and due <= now:
            out.append(c)
    return out


# ---------------------------------------------------------------- sync


_running: set[str] = set()
_running_lock = threading.Lock()


def sync(
    db: Session,
    settings: Settings,
    c: SupplierConnection,
    *,
    trigger: str = "manual",
    actor: str | None = None,
    download: bool = True,
) -> SupplierCdrRun:
    """Download new files (unless download=False), then import every file waiting in the local
    folder. One sync per connection at a time."""
    with _running_lock:
        if c.id in _running:
            raise CdrError("A sync of this connection is already running.")
        _running.add(c.id)
    run = SupplierCdrRun(supplier_id=c.supplier_id, connection_id=c.id, trigger=trigger,
                         started_at=utcnow(), actor_email=actor)  # fmt: skip
    db.add(run)
    notes: list[str] = []
    try:
        if clash := folder_clash(db, settings, c):
            raise CdrError(
                f"{clash} already uses this folder. Each supplier needs a CDR folder of its own."
            )
        folder = _ensure(local_folder(settings, c))
        if download:
            _download(db, settings, c, folder, run, actor)
        import_folder(db, settings, c, run, folder=folder)
        run.ok = run.files_failed == 0
    except (CdrError, SupplierApiError) as exc:
        notes.append(exc.message)
        run.ok = False
    finally:
        with _running_lock:
            _running.discard(c.id)
    run.finished_at = utcnow()
    run.message = _summary(run, notes)[:500]
    db.flush()
    return run


def _summary(run: SupplierCdrRun, notes: list[str]) -> str:
    parts = []
    if run.files_found or run.files_downloaded:
        parts.append(f"{run.files_downloaded} new file(s) of {run.files_found} on the server")
    parts.append(f"{run.files_imported} file(s) read, {run.rows_imported} record(s) added")
    if run.rows_duplicate:
        parts.append(f"{run.rows_duplicate} already there")
    if run.rows_bad:
        parts.append(f"{run.rows_bad} bad line(s)")
    if run.files_failed:
        parts.append(f"{run.files_failed} file(s) failed")
    return "; ".join(notes + parts) + "."


def _download(
    db: Session,
    settings: Settings,
    c: SupplierConnection,
    folder: Path,
    run: SupplierCdrRun,
    actor: str | None,
) -> None:
    adapter = supplier_api.build(c, settings)
    if not isinstance(adapter, SftpAdapter):
        raise CdrError("This connection does not use the sFTP integration.")
    missing = supplier_api.missing_env(c)
    if missing:
        raise CdrError(f"Not set in the server's .env: {', '.join(missing)}.")
    known: dict[str, int] = dict(
        db.execute(
            select(SupplierCdrFile.name, SupplierCdrFile.size).where(
                SupplierCdrFile.connection_id == c.id, SupplierCdrFile.source == "sftp"
            )
        )
        .tuples()
        .all()
    )
    error: str | None = None
    got: list[dict[str, Any]] = []
    try:
        run.files_found, got = adapter.download_new(folder, known)
    except SupplierApiError as exc:
        error = exc.message
    finally:
        db.add(SupplierApiCall(
            supplier_id=c.supplier_id, connection_id=c.id, connection_name=c.name,
            adapter="sftp", operation="download_files",
            source="system" if run.trigger == "schedule" else "console",
            params={"folder": str(folder)}, ok=error is None, message=(error or
                f"{len(got)} file(s) downloaded of {run.files_found}.")[:500],
            exchanges=[e.as_dict() for e in adapter.exchanges], actor_email=actor,
            created_at=utcnow(),
        ))  # fmt: skip
    if error:
        raise CdrError(error)
    now = utcnow()
    for g in got:
        name = Path(g["local_path"]).name
        row = db.scalars(
            select(SupplierCdrFile).where(
                SupplierCdrFile.connection_id == c.id, SupplierCdrFile.name == name
            )
        ).first()
        if row is None:
            row = SupplierCdrFile(supplier_id=c.supplier_id, connection_id=c.id, name=name)
            db.add(row)
        elif row.status == "imported":
            # The supplier changed a file already read: read it again (records already
            # imported are skipped by their key).
            row.error = None
        row.source, row.remote_path = "sftp", g["remote_path"]
        row.remote_modified = _iso(g.get("modified"))
        row.local_path, row.size, row.status = g["local_path"], int(g["size"] or 0), "downloaded"
        row.downloaded_at = now
        run.files_downloaded += 1
    db.flush()


def _iso(v: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v)).astimezone(UTC).replace(tzinfo=None)
    except (TypeError, ValueError):
        return None


# ---------------------------------------------------------------- import


def import_folder(
    db: Session,
    settings: Settings,
    c: SupplierConnection,
    run: SupplierCdrRun,
    *,
    folder: Path | None = None,
) -> None:
    """Read every file waiting in the local folder: downloaded ones, and files put there by
    other means (copied by hand, another sync tool) that match the file pattern."""
    folder = folder or local_folder(settings, c)
    if not folder.is_dir():
        return
    pattern = str((c.settings or {}).get("file_pattern") or "").strip()
    rows = {
        f.name: f
        for f in db.scalars(select(SupplierCdrFile).where(SupplierCdrFile.connection_id == c.id))
    }
    for p in sorted(folder.iterdir(), key=lambda x: x.stat().st_mtime):
        if not p.is_file() or p.name.startswith(".") or p.suffix == ".part":
            continue
        if pattern and pattern not in p.name:
            continue
        if not p.name.lower().endswith(_EXT):
            continue
        row = rows.get(p.name)
        if row is None:
            row = SupplierCdrFile(supplier_id=c.supplier_id, connection_id=c.id, name=p.name,
                                  source="local", local_path=str(p), size=p.stat().st_size,
                                  status="downloaded", downloaded_at=utcnow())  # fmt: skip
            db.add(row)
            db.flush()
        if row.status != "downloaded":
            continue
        import_file(db, settings, c, row, run)


@dataclass
class _Cols:
    idx: dict[str, int] = field(default_factory=dict)

    def get(self, row: list[str], key: str) -> str:
        i = self.idx.get(key)
        if i is None or i >= len(row):
            return ""
        return row[i].strip()


def import_file(
    db: Session,
    settings: Settings,
    c: SupplierConnection,
    f: SupplierCdrFile,
    run: SupplierCdrRun | None = None,
) -> SupplierCdrFile:
    """Read one file into usage_records. Never raises for a bad file: the file is marked failed
    with the reason."""
    for k in ("rows_total", "rows_imported", "rows_duplicate", "rows_bad", "rows_unmatched"):
        setattr(f, k, 0)
    f.bad_lines, f.error = [], None
    sp = db.begin_nested()  # a file that fails adds nothing
    try:
        path = Path(f.local_path)
        data = path.read_bytes() if path.stat().st_size <= MAX_FILE_BYTES else None
        if data is None:
            raise CdrError("The file is larger than 2 GB.")
        f.size = len(data)
        f.sha256 = hashlib.sha256(data).hexdigest()
        twin = db.scalars(
            select(SupplierCdrFile.name).where(
                SupplierCdrFile.supplier_id == f.supplier_id, SupplierCdrFile.sha256 == f.sha256,
                SupplierCdrFile.status == "imported", SupplierCdrFile.id != f.id,
            ).limit(1)
        ).first()  # fmt: skip
        if twin is not None:
            f.status, f.error = "duplicate", f"Same content as {twin}, already imported."
            f.imported_at = utcnow()
            db.flush()
            sp.commit()
            return f
        _read_into(db, c, f, data)
        f.status, f.imported_at = "imported", utcnow()
        db.flush()
        # Permanent (MVNO) SIMs: usage goes to their subscription, roaming on its next bill.
        mvno_usage.after_import(db, c.supplier_id)
        # A reseller's voucher SIM seen in use is installed: its plan starts before rating.
        from app.services import b2c_portal, engagement, promo_esims, reseller_activation

        reseller_activation.after_import(db, f.id)
        # The same for an eSIM a partner gave away through a brand.
        promo_esims.after_import(db, f.id)
        # So is a plan assigned through the B2C API, if its portal didn't say it was started.
        b2c_portal.after_import(db, f.id)
        # What each plan has used so far, for the emails about it.
        engagement.after_import(db, f.id)
        rating.after_import(db, f.id)
        sp.commit()
        if run is not None:
            run.files_imported += 1
    except Exception as exc:  # any failure is shown on the file, and the sync goes on
        known = (CdrError, OSError, UnicodeError, csv.Error, zipfile.BadZipFile, EOFError)
        if not isinstance(exc, known):
            log.exception("CDR file %s could not be imported", f.name)
        if sp.is_active:
            sp.rollback()
        msg = (
            exc.message
            if isinstance(exc, CdrError)
            else f"Could not read the file: {exc}"
            if isinstance(exc, known)
            else f"Import stopped by an unexpected error ({type(exc).__name__}: {exc}). "
            "Nothing from this file was added; details are in the server log."
        )
        for k in ("rows_imported", "rows_duplicate", "rows_unmatched"):
            setattr(f, k, 0)
        f.status, f.error = "failed", msg[:500]
        if run is not None:
            run.files_failed += 1
    if run is not None:
        run.rows_imported += f.rows_imported
        run.rows_duplicate += f.rows_duplicate
        run.rows_bad += f.rows_bad
    db.flush()
    return f


def _text(name: str, data: bytes) -> str:
    low = name.lower()
    if low.endswith(".gz"):
        data = gzip.decompress(data)
    elif low.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            inner = [n for n in z.namelist() if not n.endswith("/")]
            if not inner:
                raise CdrError("The zip file is empty.")
            data = b"".join(z.read(n) for n in inner[:1])
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    raise CdrError("The file's text could not be read.")


def _rows(text_: str) -> Iterator[list[str]]:
    sample = text_[:20000]
    counts = {d: sample.count(d) for d in (",", ";", "|", "\t")}
    delim = max(counts, key=lambda d: counts[d]) if any(counts.values()) else ","
    yield from csv.reader(io.StringIO(text_), delimiter=delim)


def _key(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


# Column names understood (compared without spaces, case or punctuation).
COLUMNS: dict[str, tuple[str, ...]] = {
    "iccid": ("iccid", "simiccid", "iccidno", "iccidnumber", "simnumber", "sim"),
    "imsi": ("imsi", "imsino", "imsinumber", "servedimsi"),
    "msisdn": ("msisdn", "servedmsisdn", "mobilenumber", "phonenumber", "msisdnno"),
    "event_id": ("recordid", "cdrid", "eventid", "sessionid", "chargingid", "transactionid",
                 "uniqueid", "recordnumber", "cdrnumber", "sequenceno", "callid", "id"),
    "start": ("starttime", "startdatetime", "sessionstart", "sessionstarttime", "eventtime",
              "recordopeningtime", "startdate", "usagestart", "calldate", "eventdate",
              "datetime", "timestamp", "usagedate", "date"),
    # A time of day in its own column (CallDate + CallTime).
    "time": ("calltime", "usagetime", "eventclock", "time", "starttimeofday"),
    "end": ("endtime", "enddatetime", "sessionend", "sessionendtime", "stoptime", "enddate",
            "usageend"),
    "type": ("usagetype", "servicetype", "recordtype", "eventtype", "calltype", "service",
             "trafficttype", "traffictype", "type"),
    "bytes_up": ("bytesup", "uplink", "uplinkbytes", "uploadbytes", "upload", "ulbytes",
                 "datavolumeuplink", "ulvolume", "bytesuplink", "uplinkvolume"),
    "bytes_down": ("bytesdown", "downlink", "downlinkbytes", "downloadbytes", "download",
                   "dlbytes", "datavolumedownlink", "dlvolume", "bytesdownlink",
                   "downlinkvolume"),
    "bytes_total": ("totalbytes", "bytes", "bytestotal", "volumebytes", "databytes",
                    "usagebytes"),
    # The actual volume, when the file also gives a billed (rounded) one in "Bytes".
    "bytes_actual": ("actualbytes", "actualvolume", "actualusage", "realbytes"),
    "addon_id": ("activeaddonid", "addonid", "bundleid", "activebundleid", "sequenceid",
                 "addonsequenceid", "prepaidpackageid", "packageid", "subscriberpackageid"),
    "addon_name": ("activeaddonname", "addonname", "bundlename", "activebundlename"),
    "kb_total": ("totalkb", "kb", "usagekb", "datakb", "volumekb", "kilobytes"),
    "mb_total": ("totalmb", "mb", "usagemb", "datamb", "volumemb", "megabytes", "datausagemb"),
    "volume": ("volume", "datavolume", "totalvolume", "usage", "datausage", "data", "quantity",
               "usedvolume", "chargedvolume"),
    "seconds": ("duration", "durationsec", "durationseconds", "seconds", "callduration",
                "usageseconds", "chargeableduration"),
    "minutes": ("durationmin", "minutes", "durationminutes", "usageminutes"),
    "events": ("smscount", "events", "eventcount", "count", "units", "noofsms", "sms"),
    "country": ("country", "countrycode", "countryiso", "iso2", "visitedcountry",
                "countryname", "roamingcountry", "destination"),
    "mccmnc": ("mccmnc", "plmn", "plmnid", "servingplmn", "visitedplmn", "networkcode",
               "operatorcode", "tadig"),
    # A quantity whose unit is in another column (Roamability: QuantityUnits +
    # QuantityDescription = bytes | seconds | units).
    "quantity": ("quantityunits", "quantityused", "usedquantity"),
    "quantity_unit": ("quantitydescription", "quantityunit", "unitofmeasure", "uom"),
    # What the supplier charges us for the event.
    "charge": ("resellercharge", "suppliercharge", "wholesalecharge", "cost", "charge",
               "amount"),
    "mcc": ("mcc",),
    "mnc": ("mnc",),
    "network": ("network", "operator", "operatorname", "carrier", "networkname",
                "visitednetwork", "servingnetwork"),
}  # fmt: skip
_ALIAS = {a: k for k, names in COLUMNS.items() for a in names}


# Files sent without a header row: their columns in order, recognised by the number of fields
# and a time in the right place.
LAYOUTS: dict[str, tuple[str, ...]] = {
    # Roamability near real time CDRs (cdr_format_7): <Account>-<from>-<to>.csv, comma, no header.
    "roamability": (
        "CdrID", "TimeStamp", "SubscriberID", "IMSI", "ICCID", "MSISDN", "AccountID",
        "AccountName", "UsageTypeID", "UsageType", "MCC", "MNC", "NetworkName", "CountryName",
        "TadigCode", "DestinationNumber", "SessionID", "APN", "RadioAccessType", "IMEI",
        "DownloadBitRate", "UploadBitRate", "QuantityUnits", "QuantityDescription",
        "ResellerCharge", "SubscriberRate", "SubscriberCharge", "PrepaidPackageId",
        "OrderBatchName",
    ),
}  # fmt: skip


def _cols_of(names: Iterable[str]) -> _Cols:
    cols = _Cols()
    for i, name in enumerate(names):
        k = _ALIAS.get(_key(name))
        if k and k not in cols.idx:
            cols.idx[k] = i
    return cols


def _layout(row: list[str]) -> tuple[_Cols, list[str]] | None:
    """A known headerless layout this data row fits."""
    for names in LAYOUTS.values():
        if len(row) != len(names):
            continue
        cols = _cols_of(names)
        ids = [_digits(cols.get(row, k), 22) for k in ("iccid", "imsi", "msisdn")]
        if any(ids) and parse_time(cols.get(row, "start")):
            return cols, list(names)
    return None


def _header(rows: Iterator[list[str]]) -> tuple[_Cols, int, list[str], list[list[str]]]:
    """The first row (of the first 20) naming at least an identifier and a time; or, for a
    file with no header row, a known layout its first row fits. Also returns data rows read
    while looking (to be read before the rest)."""
    seen: list[list[str]] = []
    for n, row in enumerate(rows, start=1):
        if not any(x.strip() for x in row):
            continue
        if not seen and (known := _layout(row)):
            return known[0], 0, known[1], [row]
        seen.append(row)
        cols = _cols_of(row)
        ids = {"iccid", "imsi", "msisdn"} & cols.idx.keys()
        if ids and "start" in cols.idx:
            return cols, n, [h.strip() for h in row], []
        if n >= 20:
            break
    if not seen:  # an empty file
        return _Cols(), 0, [], []
    raise CdrError(
        "No header row found: the file needs columns for the SIM (ICCID, IMSI or MSISDN) "
        "and the time (e.g. Start time)."
    )


_TIME_FORMATS = (
    "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y/%m/%d %H:%M:%S",
    "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d-%m-%Y %H:%M:%S", "%d.%m.%Y %H:%M:%S",
    "%Y%m%d%H%M%S", "%Y%m%d %H%M%S", "%Y-%m-%d", "%d/%m/%Y", "%Y%m%d",
)  # fmt: skip


def parse_time(v: str) -> datetime | None:
    """A time in UTC (naive). Times with an offset are converted; times without one are UTC."""
    v = v.strip()
    if not v:
        return None
    if re.fullmatch(r"\d{10}(\.\d+)?|\d{13}", v):  # epoch seconds / milliseconds
        n = float(v) / (1000 if len(v) == 13 else 1)
        return datetime.fromtimestamp(n, UTC).replace(tzinfo=None)
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
        return d.astimezone(UTC).replace(tzinfo=None) if d.tzinfo else d
    except ValueError:
        pass
    base = re.sub(r"\.\d+$", "", v)
    for fmt in _TIME_FORMATS:
        try:
            return datetime.strptime(base, fmt)
        except ValueError:
            continue
    return None


def _num(v: str) -> Decimal | None:
    v = v.strip().replace(" ", "")
    if not v:
        return None
    v = v.replace(",", ".") if "," in v and "." not in v else v.replace(",", "")
    try:
        return Decimal(v)
    except InvalidOperation:
        return None


_UNIT = {"bytes": 1, "KB": 1024, "MB": 1024 * 1024}


def _usage_type(v: str, bytes_: int, seconds: int, events: int) -> str:
    t = v.lower()
    if "sms" in t or "text" in t or "message" in t:
        return "sms"
    if any(w in t for w in ("voice", "call", "moc", "mtc", "speech")):
        return "voice"
    if any(w in t for w in ("data", "gprs", "internet", "ps", "lte", "packet")):
        return "data"
    if bytes_:
        return "data"
    if seconds:
        return "voice"
    if events:
        return "sms"
    return "data"


def _digits(v: str, size: int) -> str | None:
    d = re.sub(r"[^0-9]", "", v.upper().rstrip("F"))
    return d[:size] or None


def _read_into(db: Session, c: SupplierConnection, f: SupplierCdrFile, data: bytes) -> None:
    rows = _rows(_text(f.name, data))
    cols, header_line, header, first = _header(rows)
    unit = _UNIT.get(str((c.settings or {}).get("data_unit") or "bytes"), 1)
    networks = _networks(db, c.supplier_id)
    mccs = _mcc_countries(db)
    pending: list[dict[str, Any]] = []
    for line, row in enumerate(itertools.chain(first, rows), start=header_line + 1):
        if not any(x.strip() for x in row):
            continue
        f.rows_total += 1
        rec, error = _record(cols, row, unit, networks, mccs)
        if error:
            f.rows_bad += 1
            if len(f.bad_lines) < BAD_LINES_KEPT:
                f.bad_lines = [*f.bad_lines, {"line": line, "error": error}]
            continue
        assert rec is not None
        raw = {h: x.strip() for h, x in zip(header, row, strict=False) if h and x.strip()}
        rec.update(line_no=line, raw=raw)
        pending.append(rec)
        if len(pending) >= BATCH:
            _store(db, c, f, pending)
            pending = []
    if pending:
        _store(db, c, f, pending)
    # A header with no records is a normal file: the supplier sends one every 15 minutes, used
    # or not.


def _record(
    cols: _Cols,
    row: list[str],
    unit: int,
    networks: dict[str, tuple[str, str]],
    mccs: dict[str, str],
) -> tuple[dict[str, Any] | None, str | None]:
    def g(k: str) -> str:
        return cols.get(row, k)

    iccid, imsi, msisdn = _digits(g("iccid"), 22), _digits(g("imsi"), 15), _digits(g("msisdn"), 16)
    if not (iccid or imsi or msisdn):
        return None, "No ICCID, IMSI or MSISDN"
    when = g("start")
    if g("time") and re.fullmatch(r"\d{8}|\d{4}-\d{2}-\d{2}|\d{2}/\d{2}/\d{4}", when):
        when = f"{when} {g('time')}"
    started = parse_time(when)
    if started is None:
        return None, f"Start time not understood: {when[:40] or '(empty)'}"
    ended = parse_time(g("end"))
    up, down = _num(g("bytes_up")), _num(g("bytes_down"))
    total = _num(g("bytes_total"))
    billable: Decimal | None = None
    if (actual := _num(g("bytes_actual"))) is not None:
        billable, total = total, actual
    if total is None and (k := _num(g("kb_total"))) is not None:
        total = k * 1024
    if total is None and (m := _num(g("mb_total"))) is not None:
        total = m * 1024 * 1024
    if total is None and (v := _num(g("volume"))) is not None:
        total = v * unit
    if total is None and (up is not None or down is not None):
        total = (up or Decimal(0)) + (down or Decimal(0))
    qty, qty_unit = _num(g("quantity")), g("quantity_unit").lower()
    secs = _num(g("seconds"))
    events = _num(g("events"))
    if qty is not None:
        if qty_unit.startswith(("sec", "min")):
            secs = secs if secs is not None else qty * (60 if qty_unit.startswith("min") else 1)
        elif qty_unit.startswith(("unit", "sms", "event", "message")):
            events = events if events is not None else qty
        elif total is None:
            total = qty * _UNIT.get({"kb": "KB", "mb": "MB"}.get(qty_unit, "bytes"), unit)
    if secs is None and (mins := _num(g("minutes"))) is not None:
        secs = mins * 60
    if secs is None and ended is not None and ended >= started:
        secs = Decimal((ended - started).total_seconds())
    bytes_total = int(total or 0)
    if bytes_total < 0:
        return None, "Negative data volume"
    kind = _usage_type(g("type"), bytes_total, int(secs or 0), int(events or 0))
    seconds = int(secs or 0) if kind != "sms" else 0  # a data session's length too
    count = int(events or 0) if kind == "sms" else 0
    if kind == "sms" and not count:
        count = 1
    mccmnc = _digits(g("mccmnc"), 6)
    if not mccmnc and g("mcc") and g("mnc"):
        mccmnc = _digits(g("mcc") + g("mnc").zfill(2), 6)
    country = g("country").upper()
    known = networks.get(mccmnc or "")
    mcc = _digits(g("mcc"), 3) or (mccmnc[:3] if mccmnc else None)
    iso2 = (
        country if re.fullmatch(r"[A-Z]{2}", country)
        else known[0] if known else mccs.get(mcc or "")
    )  # fmt: skip
    event_id = g("event_id")[:100] or None
    key = f"id:{event_id}" if event_id else "h:" + hashlib.sha256("|".join(
        str(x or "") for x in (iccid, imsi, msisdn, kind, started.isoformat(),
                               ended.isoformat() if ended else "", bytes_total, seconds, count,
                               mccmnc)).encode()).hexdigest()  # fmt: skip
    return {
        "event_key": key[:80], "supplier_event_id": event_id, "usage_type": kind,
        "started_at": started, "ended_at": ended, "iccid": iccid, "imsi": imsi,
        "msisdn": msisdn, "country_iso2": iso2, "mccmnc": mccmnc,
        "network": (g("network") or (known[1] if known else ""))[:100] or None,
        "bytes_up": int(up) if up is not None and kind == "data" else None,
        "bytes_down": int(down) if down is not None and kind == "data" else None,
        "bytes_total": bytes_total if kind == "data" else 0, "seconds": seconds, "events": count,
        "bytes_billable": int(billable) if billable is not None and kind == "data" else None,
        "active_addon_id": g("addon_id")[:100] or None,
        "active_addon_name": g("addon_name")[:150] or None,
        "supplier_charge": _num(g("charge")),
    }, None  # fmt: skip


@functools.cache
def _builtin_mccs() -> dict[str, str]:
    """ITU E.212 mobile country codes -> ISO2 (the main country where an MCC is shared)."""
    path = Path(__file__).resolve().parent.parent / "data" / "mcc_countries.json"
    return dict(json.loads(path.read_text()))


def _mcc_countries(db: Session) -> dict[str, str]:
    """Mobile country code -> ISO2: the countries' own MCC codes (Master data) first, then the
    built-in list."""
    out: dict[str, str] = {}
    for iso2, codes in db.execute(
        select(GeoCountry.iso2, GeoCountry.mcc_codes).order_by(GeoCountry.iso2)
    ):
        for code in codes or []:
            out.setdefault(str(code), iso2)
    for code, iso2 in _builtin_mccs().items():
        out.setdefault(code, iso2)
    return out


def _networks(db: Session, supplier_id: str) -> dict[str, tuple[str, str]]:
    """MCCMNC -> (country, network name), from the supplier's coverage."""
    out: dict[str, tuple[str, str]] = {}
    for iso2, nets in db.execute(
        select(SupplierCountry.country_iso2, SupplierCountry.networks).where(
            SupplierCountry.supplier_id == supplier_id
        )
    ):
        for n in nets or []:
            code = re.sub(r"[^0-9]", "", str(n.get("mccmnc") or ""))
            if code:
                out[code] = (iso2, str(n.get("name") or ""))
    return out


def _store(
    db: Session, c: SupplierConnection, f: SupplierCdrFile, recs: list[dict[str, Any]]
) -> None:
    keys = {r["event_key"] for r in recs}
    first = min(r["started_at"] for r in recs)
    last = max(r["started_at"] for r in recs)
    have = set(
        db.scalars(
            select(UsageRecord.event_key).where(
                UsageRecord.supplier_id == c.supplier_id,
                UsageRecord.event_key.in_(keys),
                # Only the months of this batch are read (the table is partitioned by month).
                UsageRecord.started_at.between(first, last),
            )
        )
    )
    fresh: dict[str, dict[str, Any]] = {}
    for r in recs:
        if r["event_key"] in have or r["event_key"] in fresh:
            f.rows_duplicate += 1
        else:
            fresh[r["event_key"]] = r
    if not fresh:
        return
    sims = _match(db, c.supplier_id, list(fresh.values()))
    permanent = mvno_usage.find_sims(
        db, c.supplier_id, [r for k, r in fresh.items() if k not in sims]
    )
    now = utcnow()
    for r in fresh.values():
        sim, svc = sims.get(r["event_key"], (None, None))
        r.update(
            id=new_id(), supplier_id=c.supplier_id, connection_id=c.id,
            file_id=f.id, created_at=now, match_status="matched" if sim else "unmatched",
            sim_id=sim.id if sim else None, tenant_id=sim.tenant_id if sim else None,
            partner_id=sim.partner_id if sim else None,
            customer_service_id=svc.id if svc else None, order_id=svc.order_id if svc else None,
        )  # fmt: skip
        if own := permanent.get(r["event_key"]):
            r.update(match_status="mvno", partner_id=own.partner_id)
        elif not sim:
            f.rows_unmatched += 1
    rows = list(fresh.values())
    # Which subscription used them, and with it the shop (tenant) they belong to.
    links = mvno_usage.links(db, [(r, permanent[r["event_key"]]) for r in rows
                                  if r["event_key"] in permanent])  # fmt: skip
    db.execute(insert(UsageRecord), rows)
    if links:
        db.execute(insert(MvnoUsage), links)
    _add_daily(db, c.supplier_id, rows)
    f.rows_imported += len(fresh)


def _add_daily(db: Session, supplier_id: str, rows: list[dict[str, Any]]) -> None:
    """Add the records to usage_daily (one upsert per day, type and country)."""
    sums: dict[tuple[Any, str, str], list[int]] = {}
    for r in rows:
        k = (r["started_at"].date(), r["usage_type"], r["country_iso2"] or "")
        t = sums.setdefault(k, [0, 0, 0, 0, 0])
        t[0] += 1
        t[1] += r["match_status"] == "unmatched"
        t[2] += r["bytes_total"]
        t[3] += r["seconds"]
        t[4] += r["events"]
    values = [
        {"supplier_id": supplier_id, "day": d, "usage_type": u, "country_iso2": iso,
         "records": t[0], "unmatched": t[1], "bytes_total": t[2], "seconds": t[3], "events": t[4]}
        for (d, u, iso), t in sums.items()
    ]  # fmt: skip
    stmt = mysql_insert(UsageDaily).values(values)
    db.execute(
        stmt.on_duplicate_key_update(
            {k: getattr(UsageDaily, k) + getattr(stmt.inserted, k)
             for k in ("records", "unmatched", "bytes_total", "seconds", "events")}
        )
    )  # fmt: skip


def _match(
    db: Session, supplier_id: str, recs: list[dict[str, Any]]
) -> dict[str, tuple[SimCard, CustomerService | None]]:
    """Each record's SIM (by ICCID, else IMSI, else MSISDN) and the plan it was used on.

    Every line is matched on its own (a file holds many SIMs and plans). The plan is, in order:
    the SIM's plan whose supplier_addon_id is the record's ActiveAddonID (ICCID + that id is
    unique); the SIM's plan whose bundle has that master addon id; else the latest plan begun
    on the SIM before the record started (a plan of the B2C API that nobody started yet leaves
    it to one that is running: usage starts such a plan, see b2c_portal.after_import)."""
    iccids = {r["iccid"] for r in recs if r["iccid"]}
    imsis = {r["imsi"] for r in recs if r["imsi"]}
    msisdns = {r["msisdn"] for r in recs if r["msisdn"]}
    conds = []
    if iccids:
        conds.append(SimCard.iccid.in_(iccids))
    if imsis:
        conds += [SimCard.imsi.in_(imsis), SimCard.imsi2.in_(imsis), SimCard.imsi3.in_(imsis)]
    if msisdns:
        conds.append(SimCard.msisdn.in_(msisdns))
    if not conds:
        return {}
    sims = db.scalars(select(SimCard).where(or_(*conds))).all()
    by_iccid = {s.iccid: s for s in sims}
    by_imsi = {i: s for s in sims for i in (s.imsi, s.imsi2, s.imsi3) if i}
    by_msisdn = {s.msisdn: s for s in sims if s.msisdn and s.supplier_id == supplier_id}
    services: dict[str, list[CustomerService]] = {}
    bundle_addon: dict[str, str] = {}
    if sims:
        rows = db.scalars(
            select(CustomerService)
            .where(CustomerService.sim_id.in_([s.id for s in sims]))
            .order_by(CustomerService.created_at)
        ).all()
        for cs in rows:
            services.setdefault(cs.sim_id or "", []).append(cs)
        bundle_ids = {cs.bundle_id for cs in rows if cs.bundle_id}
        if bundle_ids:
            bundle_addon = {
                b: a or "" for b, a in db.execute(
                    select(CatalogueBundle.id, CatalogueBundle.supplier_addon_id).where(
                        CatalogueBundle.id.in_(bundle_ids),
                        CatalogueBundle.supplier_addon_id.is_not(None),
                    )
                ).tuples()
            }  # fmt: skip
    out: dict[str, tuple[SimCard, CustomerService | None]] = {}
    for r in recs:
        sim = (by_iccid.get(r["iccid"] or "") or by_imsi.get(r["imsi"] or "")
               or by_msisdn.get(r["msisdn"] or ""))  # fmt: skip
        if sim is None:
            continue
        plans = services.get(sim.id, [])
        addon = r.get("active_addon_id")
        plan = None
        if addon:
            plan = next((cs for cs in plans if cs.supplier_addon_id == addon), None) or next(
                (cs for cs in reversed(plans) if bundle_addon.get(cs.bundle_id or "") == addon
                 and _began(cs) <= r["started_at"]), None,
            )  # fmt: skip
        if plan is None:
            running = any(_runs(cs, r["started_at"]) for cs in plans)
            for cs in plans:
                if running and cs.status == "ready" and cs.id == cs.order_id:  # b2c, not started
                    continue
                if _began(cs) <= r["started_at"]:
                    plan = cs  # the latest plan begun before the event
        out[r["event_key"]] = (sim, plan)
    return out


def _runs(cs: CustomerService, at: datetime) -> bool:
    """Whether the plan was started and its days weren't over at that moment (naive UTC)."""
    end = cs.expires_at
    if end is not None and end.tzinfo:
        end = end.astimezone(UTC).replace(tzinfo=None)
    return cs.activated_at is not None and _began(cs) <= at and (end is None or end > at)


def _began(cs: CustomerService) -> datetime:
    """When the plan began, as naive UTC like the records' times (the database gives aware)."""
    d = cs.activated_at or cs.created_at
    return d.astimezone(UTC).replace(tzinfo=None) if d.tzinfo else d


# ---------------------------------------------------------------- partitions


def ensure_partitions(db: Session, months_ahead: int = 3, table: str = "usage_records") -> int:
    """Keep monthly partitions of usage_records (or rated_charges) ready for the coming months:
    split the catch-all pmax. Returns how many were added. Does nothing if the table isn't
    partitioned."""
    assert table in ("usage_records", "rated_charges")
    names = set(
        db.scalars(
            text(
                "SELECT PARTITION_NAME FROM information_schema.PARTITIONS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t "
                "AND PARTITION_NAME IS NOT NULL"
            ),
            {"t": table},
        )
    )
    if "pmax" not in names:
        return 0
    today = utcnow().date()
    y, m = today.year, today.month
    todo = []
    for _ in range(months_ahead + 1):
        name = f"p{y:04d}{m:02d}"
        y2, m2 = (y + 1, 1) if m == 12 else (y, m + 1)
        if name not in names:
            todo.append(f"PARTITION {name} VALUES LESS THAN (TO_DAYS('{y2:04d}-{m2:02d}-01'))")
        y, m = y2, m2
    if not todo:
        return 0
    # Only months past the last existing one can be split off pmax.
    last = max((n for n in names if re.fullmatch(r"p\d{6}", n)), default="")
    todo = [t for t in todo if t.split()[1] > last]
    if todo:
        db.execute(text(
            f"ALTER TABLE {table} REORGANIZE PARTITION pmax INTO ("
            + ", ".join([*todo, "PARTITION pmax VALUES LESS THAN MAXVALUE"]) + ")"
        ))  # fmt: skip
    return len(todo)


# ---------------------------------------------------------------- status


def status(db: Session, settings: Settings, c: SupplierConnection) -> dict[str, Any]:
    counts: dict[str, int] = dict(
        db.execute(
            select(SupplierCdrFile.status, func.count())
            .where(SupplierCdrFile.connection_id == c.id)
            .group_by(SupplierCdrFile.status)
        )
        .tuples()
        .all()
    )
    # The supplier's totals from the daily rollup: never count the (big) usage table.
    total, unmatched = db.execute(
        select(
            func.coalesce(func.sum(UsageDaily.records), 0),
            func.coalesce(func.sum(UsageDaily.unmatched), 0),
        ).where(UsageDaily.supplier_id == c.supplier_id)
    ).one()
    return {
        "folder": folder_state(settings, c, db),
        "sync_every": every_minutes(c),
        "next_sync": next_due(db, c),
        "files": {s: int(counts.get(s, 0)) for s in
                  ("downloaded", "imported", "failed", "duplicate")},
        "records": int(total or 0),
        "unmatched": int(unmatched or 0),
    }  # fmt: skip


# ---------------------------------------------------------------- worker

TICK_S = 60
LOCK = "kkbss_cdr_sync"


class Worker:
    """Runs scheduled syncs. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="cdr-sync", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.round()
            except Exception:
                log.exception("CDR sync round failed")

    def round(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                ensure_partitions(db)
                ensure_partitions(db, table="rated_charges")
                run_due(db, self.settings)
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})


def run_due(db: Session, settings: Settings) -> int:
    n = 0
    for c in due_connections(db):
        try:
            sync(db, settings, c, trigger="schedule")
            db.commit()
            n += 1
        except CdrError:
            db.rollback()
        except Exception:
            db.rollback()
            log.exception("Scheduled CDR sync failed for connection %s", c.id)
    return n
