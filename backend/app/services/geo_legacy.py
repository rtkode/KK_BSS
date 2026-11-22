"""Import countries and regions from the previous system's database (tele2), read-only.

The old schema (TELEAdminBSS) keeps:
  countries(id, name, code, iso_code, continent_id, dialling_code, currency, status)
  continents(id, name, code)
  areas(id, name, code, description, display_order, is_active)          -> regions
  destination_areas(destination_id, area_id) + destinations_new(id, country_id)
  mcc_master(mcc, country_id, iso)                                       -> MCC codes

Every query is a SELECT inside a read-only transaction; columns are checked before they are
used, so a table that is missing or shaped differently is reported instead of failing.

What an import changes here (never there):
  * countries matched by ISO code (or name) get legacy_id, their on/off state, and the old
    dialling code / MCC codes where ours are empty;
  * each old area becomes a region (matched by code or name to an existing one, else created),
    and gains the old area's countries. Countries are only added to regions, never removed.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import create_engine, select, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.instance import DatabaseConfig
from app.models import GeoCountry, GeoRegion

# Old names that differ from the reference list's common names.
NAME_ALIASES = {
    "united states of america": "US", "usa": "US", "uk": "GB", "united kingdom of great britain":
    "GB", "great britain": "GB", "england": "GB", "russian federation": "RU", "korea": "KR",
    "south korea": "KR", "korea, republic of": "KR", "north korea": "KP", "vietnam": "VN",
    "viet nam": "VN", "czech republic": "CZ", "turkey": "TR", "turkiye": "TR", "türkiye": "TR",
    "macau": "MO", "macao": "MO", "hong kong sar": "HK", "taiwan, province of china": "TW",
    "uae": "AE", "laos": "LA", "lao people's democratic republic": "LA", "syria": "SY",
    "iran, islamic republic of": "IR", "tanzania, united republic of": "TZ", "bolivia": "BO",
    "venezuela": "VE", "moldova, republic of": "MD", "swaziland": "SZ", "eswatini": "SZ",
    "ivory coast": "CI", "cote d'ivoire": "CI", "côte d'ivoire": "CI", "cape verde": "CV",
    "burma": "MM", "macedonia": "MK", "north macedonia": "MK", "palestine": "PS",
    "vatican": "VA", "holy see": "VA", "congo (drc)": "CD", "dr congo": "CD",
    "democratic republic of the congo": "CD", "republic of the congo": "CG",
    "brunei darussalam": "BN", "curacao": "CW", "curaçao": "CW", "reunion": "RE",
    "réunion": "RE", "saint martin": "MF", "sint maarten": "SX", "micronesia": "FM",
}  # fmt: skip


class LegacyNotConfigured(Exception):
    pass


class LegacyUnavailable(Exception):
    pass


@dataclass
class LegacyPlan:
    tables: dict[str, int] = field(default_factory=dict)
    countries_matched: int = 0
    countries_unmatched: list[str] = field(default_factory=list)
    countries_switched_off: list[str] = field(default_factory=list)
    calling_codes_filled: int = 0
    mcc_countries: int = 0
    regions_created: list[str] = field(default_factory=list)
    regions_updated: list[str] = field(default_factory=list)
    region_countries_added: int = 0
    warnings: list[str] = field(default_factory=list)


def legacy_config(settings: Settings) -> DatabaseConfig | None:
    s = settings
    if not (s.legacy_db_host and s.legacy_db_user and s.legacy_db_name):
        return None
    password = s.legacy_db_password.get_secret_value() if s.legacy_db_password else ""
    return DatabaseConfig(
        s.legacy_db_host, s.legacy_db_port, s.legacy_db_user, password, s.legacy_db_name
    )


def engine(cfg: DatabaseConfig) -> Engine:
    """An engine for the old database (shared with the supplier import)."""
    return create_engine(
        cfg.url(), pool_pre_ping=True, connect_args={"connect_timeout": 8, "read_timeout": 60}
    )


def _columns(conn: Connection, table: str) -> set[str]:
    rows = conn.execute(
        text(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :t"
        ),
        {"t": table},
    )
    return {r[0].lower() for r in rows}


def rows(conn: Connection, table: str, wanted: list[str]) -> list[dict[str, Any]] | None:
    """SELECT the wanted columns that exist (missing ones come back as None)."""
    have = _columns(conn, table)
    if not have:
        return None
    cols = [c for c in wanted if c in have]
    if not cols:
        return []
    # Table and column names come from the fixed lists in this module, never from input.
    sql = f"SELECT {', '.join(f'`{c}`' for c in cols)} FROM `{table}`"  # noqa: S608
    return [{c: m.get(c) for c in wanted} for m in conn.execute(text(sql)).mappings()]


def _norm(s: Any) -> str:
    return re.sub(r"\s+", " ", str(s or "").strip().lower())


def _code(s: Any) -> str:
    return re.sub(r"[^A-Z0-9]+", "_", str(s or "").strip().upper()).strip("_")[:40]


def _active(row: dict[str, Any]) -> bool | None:
    if row.get("is_active") is not None:
        return bool(row["is_active"])
    if row.get("status") is not None:
        return _norm(row["status"]) == "active"
    return None


def read_legacy(cfg: DatabaseConfig) -> dict[str, Any]:
    """Everything the import needs, in one read-only transaction."""
    eng = engine(cfg)
    try:
        with eng.connect() as conn:
            # The session stays read-only: the server refuses any write on this connection.
            conn.exec_driver_sql("SET SESSION TRANSACTION READ ONLY")
            conn.commit()
            with conn.begin():
                return {
                    "countries": rows(conn, "countries", ["id", "name", "code", "iso_code",
                                       "dialling_code", "currency", "status"]),
                    "continents": rows(conn, "continents", ["id", "name", "code"]),
                    "areas": rows(conn, "areas", ["id", "name", "code", "description",
                                   "display_order", "is_active"]),
                    "destination_areas": rows(conn, "destination_areas",
                                               ["destination_id", "area_id"]),
                    "destinations": rows(conn, "destinations_new", ["id", "country_id"]),
                    "mcc": rows(conn, "mcc_master", ["mcc", "country_id", "iso", "is_active"]),
                }  # fmt: skip
    except Exception as exc:  # network, credentials, permissions
        raise LegacyUnavailable(f"{type(exc).__name__}: {str(exc)[:200]}") from exc
    finally:
        eng.dispose()


def plan_import(db: Session, data: dict[str, Any], *, apply: bool) -> LegacyPlan:
    plan = LegacyPlan()
    for key, rows in data.items():
        if rows is None:
            plan.warnings.append(f"missing_table:{key}")
        else:
            plan.tables[key] = len(rows)

    ours = {c.iso2: c for c in db.scalars(select(GeoCountry))}
    match = _matcher(ours)

    legacy_country: dict[str, GeoCountry] = {}
    for row in data.get("countries") or []:
        c = match(row)
        if c is None:
            plan.countries_unmatched.append(str(row.get("name") or row.get("code")))
            continue
        plan.countries_matched += 1
        legacy_country[str(row["id"])] = c
        active = _active(row)
        if active is False and c.is_active:
            plan.countries_switched_off.append(c.iso2)
        dial = str(row.get("dialling_code") or "").strip()
        fill_dial = bool(dial) and not c.calling_codes
        if fill_dial:
            plan.calling_codes_filled += 1
        if apply:
            c.legacy_id = str(row["id"])[:64]
            if active is not None:
                c.is_active = active
            if fill_dial:
                c.calling_codes = [dial if dial.startswith("+") else f"+{dial}"]

    # MCC codes: by the old country id, else by the ISO column.
    mcc: dict[str, set[str]] = {}
    for row in data.get("mcc") or []:
        code = str(row.get("mcc") or "").strip()
        if not code.isdigit() or row.get("is_active") is False:
            continue
        c = legacy_country.get(str(row.get("country_id") or "")) or ours.get(
            str(row.get("iso") or "").strip().upper()
        )
        if c is not None:
            mcc.setdefault(c.iso2, set()).add(code)
    for iso2, codes in mcc.items():
        c = ours[iso2]
        merged = sorted(set(c.mcc_codes or []) | codes)
        if merged != sorted(c.mcc_codes or []):
            plan.mcc_countries += 1
            if apply:
                c.mcc_codes = merged

    # Areas -> regions, with their countries through destinations.
    dest_country = {
        str(d["id"]): legacy_country.get(str(d.get("country_id")))
        for d in data.get("destinations") or []
    }
    area_countries: dict[str, set[str]] = {}
    for da in data.get("destination_areas") or []:
        c = dest_country.get(str(da.get("destination_id")))
        if c is not None:
            area_countries.setdefault(str(da.get("area_id")), set()).add(c.iso2)

    regions = list(db.scalars(select(GeoRegion)))
    r_by_legacy = {r.legacy_id: r for r in regions if r.legacy_id}
    r_by_code = {r.code: r for r in regions}
    r_by_name = {_norm(r.name): r for r in regions}
    next_order = max((r.sort_order for r in regions), default=0) + 10
    for area in data.get("areas") or []:
        aid = str(area["id"])
        name = str(area.get("name") or "").strip() or aid
        code = _code(area.get("code") or name) or f"LEGACY_{aid[:8]}"
        region = r_by_legacy.get(aid) or r_by_code.get(code) or r_by_name.get(_norm(name))
        members = area_countries.get(aid, set())
        if region is None:
            plan.regions_created.append(name)
            plan.region_countries_added += len(members)
            if apply:
                region = GeoRegion(
                    id=uuid.uuid4(), code=code, name=name[:120], translations={},
                    kind="custom", description=area.get("description"),
                    icon="map", is_active=_active(area) is not False,
                    sort_order=next_order, legacy_id=aid[:64],
                )  # fmt: skip
                next_order += 10
                region.countries = [ours[i] for i in sorted(members)]
                db.add(region)
                r_by_code[code] = region
            continue
        plan.regions_updated.append(region.name)
        have = {c.iso2 for c in region.countries}
        new = members - have
        plan.region_countries_added += len(new)
        if apply:
            region.legacy_id = aid[:64]
            region.countries = list(region.countries) + [ours[i] for i in sorted(new)]
    if apply:
        db.flush()
    return plan


def _matcher(ours: dict[str, GeoCountry]) -> Callable[[dict[str, Any]], GeoCountry | None]:
    by_iso3 = {c.iso3: c for c in ours.values()}
    by_name = {_norm(c.name): c for c in ours.values()}
    by_name |= {_norm(c.official_name): c for c in ours.values() if c.official_name}

    def match(row: dict[str, Any]) -> GeoCountry | None:
        for v in (row.get("iso_code"), row.get("code")):
            v = str(v or "").strip().upper()
            if len(v) == 2 and v in ours:
                return ours[v]
            if len(v) == 3 and v in by_iso3:
                return by_iso3[v]
        name = _norm(row.get("name"))
        if name in NAME_ALIASES:
            return ours.get(NAME_ALIASES[name])
        return by_name.get(name)

    return match


def country_matcher(db: Session) -> Callable[[dict[str, Any]], GeoCountry | None]:
    """Match {"name": ..., "code": ..., "iso_code": ...} to a country: ISO2 or ISO3 code first,
    then the name, the official name or a common other name ("USA", "UK", "Viet Nam")."""
    return _matcher({c.iso2: c for c in db.scalars(select(GeoCountry))})


def match_countries(db: Session, legacy_rows: list[dict[str, Any]]) -> dict[str, GeoCountry]:
    """Old country id -> our country: by the id a country import stored, else by code or name."""
    ours = {c.iso2: c for c in db.scalars(select(GeoCountry))}
    by_legacy = {c.legacy_id: c for c in ours.values() if c.legacy_id}
    match = _matcher(ours)
    out: dict[str, GeoCountry] = {}
    for row in legacy_rows:
        c = by_legacy.get(str(row["id"])) or match(row)
        if c is not None:
            out[str(row["id"])] = c
    return out
