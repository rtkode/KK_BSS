"""Supplier master helpers: secrets, connection checks, and the read-only import from tele2.

The old schema (TELEAdminBSS) keeps:
  suppliers(id, name, contact_person, email, phone, api_endpoint, api_key,
            services_provided JSON ["Data Bundles", "Voice Bundles", "Full Service"],
            operating_destinations JSON [destination ids], is_active)
  destination_suppliers(id, destination_id, supplier_id, rate_per_mb, rate_per_minute,
                        rate_per_sms, is_active)                    -> countries served
  destination_supplier_providers(destination_supplier_id, network_provider_id)
  country_network(id, name, country_id, has_3g, has_4g, has_5g, is_active)  -> networks
  destinations_new(id, country_id) + countries(id, name, code, iso_code)     -> ISO2

What an import changes here (never there):
  * a supplier missing here is created as a draft with the SAME id as in tele2, its contact
    person, the API endpoint and key (encrypted), its services and countries;
  * a supplier that already exists only gains countries and networks it is missing; anything
    edited here is left alone.
"""

from __future__ import annotations

import json
import re
import socket
import ssl
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.core.instance import DatabaseConfig
from app.models import GeoCountry, Supplier, SupplierConnection, SupplierContact, SupplierCountry
from app.models.supplier import DEFAULT_SUPPLY_TYPE, SUPPLY_TYPES
from app.services import geo_legacy
from app.services.geo_legacy import LegacyUnavailable

SERVICES = ("data", "voice", "sms")
# The plans a supplier offers, and the SIM service type each one uses (F / D in SIM stock).
PLAN_TYPES = ("data", "full")
SIM_SERVICE = {"data": "D", "full": "F"}


def plan_types_from_services(services: list[str] | None) -> list[str]:
    """What a supplier set up before plan types existed offered: full service when it carried
    voice or SMS, otherwise data only."""
    return ["full"] if {"voice", "sms"} & set(services or []) else ["data"]


def plan_types(s: Any) -> list[str]:
    """The plan types a supplier offers ("data", "full"), in that order. One whose services
    aren't set up yet isn't held to either."""
    if s.plan_types:
        have = set(s.plan_types)
    elif s.services:
        have = set(plan_types_from_services(s.services))
    else:
        have = set(PLAN_TYPES)
    return [p for p in PLAN_TYPES if p in have]


def sim_service_types(s: Any) -> list[str]:
    """The SIM service types its stock may hold: D for data-only plans, F for full service."""
    return [SIM_SERVICE[p] for p in plan_types(s)]


def default_sim_service(s: Any) -> str:
    """The service type a SIM loaded without one gets: data only when offered, else full."""
    kinds = sim_service_types(s)
    return "D" if "D" in kinds or not kinds else kinds[0]


def clean_plan_types(plans: list[str], services: list[str]) -> tuple[list[str], list[str]]:
    """Check plan types against the services carried and return both, tidied. Full service needs
    voice or SMS; a supplier with only data-only plans carries data alone."""
    have = set(plans)
    if not have or have - set(PLAN_TYPES):
        raise ValueError("Pick data only, full service or both.")
    out = [p for p in PLAN_TYPES if p in have]
    if "full" in have:
        if not {"voice", "sms"} & set(services):
            raise ValueError("Full service plans need voice or SMS (or both).")
        return out, services
    return out, ["data"]


def supply_types(s: Any) -> list[str]:
    """The types a supplier's SIMs are sold for (travel, local, iot), in that order; travel
    when none are set."""
    have = set(getattr(s, "supply_types", None) or [])
    out = [t for t in SUPPLY_TYPES if t in have]
    return out or [DEFAULT_SUPPLY_TYPE]


def clean_supply_types(types: list[str]) -> list[str]:
    have = set(types)
    if not have or have - set(SUPPLY_TYPES):
        raise ValueError("Pick travel, local (MVNO), IoT or more than one.")
    return [t for t in SUPPLY_TYPES if t in have]


def supply_type_for(s: Any, given: str | None) -> str:
    """The type something of this supplier is tagged with: the one given, which must be one
    of the supplier's, or its only one. A supplier of several types must be told which.
    ValueError with the message to show otherwise."""
    have = supply_types(s)
    if given:
        if given not in have:
            raise ValueError(f"{s.name} isn't set up as a {SUPPLY_LABELS.get(given, given)} "
                             "supplier.")  # fmt: skip
        return given
    if len(have) == 1:
        return have[0]
    raise ValueError(f"{s.name} supplies more than one type: pick travel, local or IoT.")


SUPPLY_LABELS = {"travel": "travel", "local": "local (MVNO)", "iot": "IoT"}


TECHNOLOGIES = ("2g", "3g", "4g", "5g", "lte_m", "nb_iot")


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "supplier-secrets")


def hint(secret: str) -> str | None:
    """The last four characters, only when the secret is long enough that they give little away."""
    return secret[-4:] if len(secret) >= 12 else None


def new_code(name: str, taken: set[str]) -> str:
    base = re.sub(r"[^A-Z0-9]+", "", name.upper())[:16] or "SUPPLIER"
    code, n = base, 2
    while code in taken:
        code = f"{base[:16]}{n}"
        n += 1
    taken.add(code)
    return code


# ---------------------------------------------------------------- connection check


@dataclass
class CheckResult:
    ok: bool
    message: str


def check_url(url: str, timeout: int) -> CheckResult:
    """Can we reach the supplier's server? A plain GET without credentials: any HTTP answer
    (even 401 or 404) proves the address, DNS, network path and TLS certificate are fine."""
    if not url.lower().startswith(("https://", "http://")):
        return CheckResult(False, "Only http:// and https:// addresses can be checked.")
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "KK-BSS/1.0"})  # noqa: S310
    started = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=min(timeout, 15)) as resp:  # noqa: S310
            code = resp.status
    except urllib.error.HTTPError as exc:
        code = exc.code
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, ssl.SSLCertVerificationError):
            return CheckResult(False, "The server's TLS certificate is not valid.")
        if isinstance(reason, socket.gaierror):
            return CheckResult(False, "The server name could not be found (DNS).")
        if isinstance(reason, TimeoutError | socket.timeout):
            return CheckResult(False, "The server did not answer in time.")
        if isinstance(reason, ConnectionRefusedError):
            return CheckResult(False, "The server refused the connection.")
        return CheckResult(False, f"Could not connect: {str(reason)[:150]}")
    except TimeoutError:
        return CheckResult(False, "The server did not answer in time.")
    except (OSError, ValueError) as exc:
        return CheckResult(False, f"Could not connect: {str(exc)[:150]}")
    ms = int((time.monotonic() - started) * 1000)
    return CheckResult(True, f"Reached the server: HTTP {code} in {ms} ms.")


# ---------------------------------------------------------------- import from tele2


@dataclass
class SupplierImportPlan:
    tables: dict[str, int] = field(default_factory=dict)
    created: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    countries_added: int = 0
    networks_added: int = 0
    countries_unmatched: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def read_legacy(cfg: DatabaseConfig) -> dict[str, Any]:
    """Everything the supplier import needs, in one read-only transaction."""
    rows = geo_legacy.rows
    engine = geo_legacy.engine(cfg)
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET SESSION TRANSACTION READ ONLY")
            conn.commit()
            with conn.begin():
                return _read(conn, rows)
    except Exception as exc:  # network, credentials, permissions
        raise LegacyUnavailable(f"{type(exc).__name__}: {str(exc)[:200]}") from exc
    finally:
        engine.dispose()


def _read(conn: Connection, rows: Any) -> dict[str, Any]:
    return {
        "suppliers": rows(conn, "suppliers", ["id", "name", "contact_person", "email", "phone",
                          "api_endpoint", "api_key", "services_provided",
                          "operating_destinations", "is_active"]),
        "destination_suppliers": rows(conn, "destination_suppliers", ["id", "destination_id",
                                      "supplier_id", "rate_per_mb", "rate_per_minute",
                                      "rate_per_sms", "is_active"]),
        "providers": rows(conn, "destination_supplier_providers",
                          ["destination_supplier_id", "network_provider_id"]),
        "networks": rows(conn, "country_network", ["id", "name", "country_id", "has_3g",
                         "has_4g", "has_5g", "is_active"]),
        "destinations": rows(conn, "destinations_new", ["id", "country_id"]),
        "countries": rows(conn, "countries", ["id", "name", "code", "iso_code"]),
    }  # fmt: skip


def _json_list(v: Any) -> list[Any]:
    if isinstance(v, list):
        return v
    if isinstance(v, str) and v.strip():
        try:
            parsed = json.loads(v)
        except ValueError:
            return [x.strip() for x in v.split(",") if x.strip()]
        return parsed if isinstance(parsed, list) else []
    return []


def _plan_types(v: Any) -> list[str]:
    """["Data Bundles", "Full Service"] -> ["data", "full"]: data bundles mean data-only plans,
    full service or voice bundles mean full-service plans."""
    out: set[str] = set()
    for s in _json_list(v):
        s = str(s).lower()
        if "full" in s or "voice" in s or "sms" in s:
            out.add("full")
        elif "data" in s:
            out.add("data")
    return [p for p in PLAN_TYPES if p in out]


def _services(v: Any) -> list[str]:
    out: set[str] = set()
    for s in _json_list(v):
        s = str(s).lower()
        if "full" in s:
            out |= set(SERVICES)
        if "data" in s:
            out.add("data")
        if "voice" in s:
            out.add("voice")
        if "sms" in s:
            out.add("sms")
    return [s for s in SERVICES if s in out]


def _on(v: Any) -> bool:
    return v is None or bool(v)


def _rate(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def plan_import(
    db: Session, settings: Settings, data: dict[str, Any], *, apply: bool
) -> SupplierImportPlan:
    plan = SupplierImportPlan()
    for key, rows in data.items():
        if rows is None:
            plan.warnings.append(f"missing_table:{key}")
        else:
            plan.tables[key] = len(rows)

    # Old country id -> our country, then old destination id -> our country.
    old_country = geo_legacy.match_countries(db, data.get("countries") or [])
    for row in data.get("countries") or []:
        if str(row["id"]) not in old_country:
            plan.countries_unmatched.append(str(row.get("name") or row.get("code")))
    dest_country = {
        str(d["id"]): old_country.get(str(d.get("country_id")))
        for d in data.get("destinations") or []
    }
    networks = {str(n["id"]): n for n in data.get("networks") or [] if _on(n.get("is_active"))}
    providers: dict[str, list[str]] = {}
    for p in data.get("providers") or []:
        providers.setdefault(str(p["destination_supplier_id"]), []).append(
            str(p["network_provider_id"])
        )

    # Per old supplier: country -> {voice, sms, networks, technologies}
    served: dict[str, dict[str, dict[str, Any]]] = {}

    def serve(sid: str, c: GeoCountry | None) -> dict[str, Any] | None:
        if c is None:
            return None
        return served.setdefault(sid, {}).setdefault(
            c.iso2, {"voice": False, "sms": False, "networks": {}, "tech": set()}
        )

    for ds in data.get("destination_suppliers") or []:
        if not _on(ds.get("is_active")):
            continue
        entry = serve(str(ds["supplier_id"]), dest_country.get(str(ds.get("destination_id"))))
        if entry is None:
            continue
        entry["voice"] |= _rate(ds.get("rate_per_minute")) > 0
        entry["sms"] |= _rate(ds.get("rate_per_sms")) > 0
        for nid in providers.get(str(ds["id"]), []):
            n = networks.get(nid)
            if n and n.get("name"):
                entry["networks"][str(n["name"]).strip()[:80]] = None
                entry["tech"] |= {t for t, k in (("3g", "has_3g"), ("4g", "has_4g"),
                                  ("5g", "has_5g")) if n.get(k)}  # fmt: skip
    for s in data.get("suppliers") or []:
        for did in _json_list(s.get("operating_destinations")):
            serve(str(s["id"]), dest_country.get(str(did)))

    ours = {x.id: x for x in db.scalars(select(Supplier))}
    codes = {x.code for x in ours.values()}
    known_iso = {c.iso2 for c in db.scalars(select(GeoCountry))}
    box = crypto(settings)

    for s in data.get("suppliers") or []:
        sid = str(s["id"]).strip()[:36]
        name = str(s.get("name") or "").strip()[:150] or sid
        services = _services(s.get("services_provided"))
        countries = {k: v for k, v in served.get(str(s["id"]), {}).items() if k in known_iso}
        existing = ours.get(sid)
        if existing is None:
            plan.created.append(name)
            plan.countries_added += len(countries)
            plan.networks_added += sum(len(v["networks"]) for v in countries.values())
            if not apply:
                continue
            sup = Supplier(
                id=sid, code=new_code(name, codes), name=name, aliases=[], kind="mvno",
                status="draft" if _on(s.get("is_active")) else "inactive", setup_step=1,
                email=_clean(s.get("email"), 254), phone=_clean(s.get("phone"), 40),
                services=services or ["data"], sim_types=[], technologies=[],
                plan_types=_plan_types(s.get("services_provided"))
                or plan_types_from_services(services),
                notes="Imported from the previous system (tele2).",
            )  # fmt: skip
            person = _clean(s.get("contact_person"), 120)
            if person:
                sup.contacts = [SupplierContact(
                    role="commercial", name=person, email=sup.email, phone=sup.phone,
                    is_primary=True, sort_order=0,
                )]  # fmt: skip
            endpoint = _clean(s.get("api_endpoint"), 500)
            if endpoint:
                key = str(s.get("api_key") or "").strip()
                sup.connections = [SupplierConnection(
                    name="API (from tele2)", purpose="provisioning", environment="production",
                    protocol="rest", base_url=endpoint, auth_type="api_key" if key else "none",
                    secret_enc=box.encrypt(key) if key else None,
                    secret_hint=hint(key) if key else None, their_ips=[], timeout_seconds=30,
                    is_active=True, sort_order=0,
                )]  # fmt: skip
            sup.coverage = [
                _coverage(iso2, v, sup.services) for iso2, v in sorted(countries.items())
            ]
            sup.technologies = sorted({t for v in countries.values() for t in v["tech"]})
            db.add(sup)
            ours[sid] = sup
            continue

        have = {c.country_iso2: c for c in existing.coverage}
        new = {k: v for k, v in countries.items() if k not in have}
        more_nets = 0
        for iso2, v in countries.items():
            if iso2 in have:
                names = {n.get("name") for n in have[iso2].networks or []}
                extra = [n for n in v["networks"] if n not in names]
                more_nets += len(extra)
                if apply and extra:
                    have[iso2].networks = list(have[iso2].networks or []) + [
                        {"name": n, "mccmnc": None} for n in extra
                    ]
        if not new and not more_nets:
            plan.unchanged.append(existing.name)
            continue
        plan.updated.append(existing.name)
        plan.countries_added += len(new)
        plan.networks_added += more_nets + sum(len(v["networks"]) for v in new.values())
        if apply:
            existing.coverage = list(existing.coverage) + [
                _coverage(iso2, v, existing.services) for iso2, v in sorted(new.items())
            ]
    if apply:
        db.flush()
    return plan


def _clean(v: Any, n: int) -> str | None:
    s = str(v or "").strip()
    return s[:n] or None


def _coverage(iso2: str, v: dict[str, Any], services: list[str]) -> SupplierCountry:
    return SupplierCountry(
        country_iso2=iso2, data="data" in services or not services,
        voice=v["voice"] and "voice" in services, sms=v["sms"] and "sms" in services,
        technologies=sorted(v["tech"]), is_active=True,
        networks=[{"name": n, "mccmnc": None} for n in v["networks"]],
    )  # fmt: skip
