"""Roamability calls for a single-country catalogue: one location zone per country, then one
prepaid package template per bundle sold in that country.

Nothing is sent from here yet: `plan()` builds every call in order with its full payload so it
can be reviewed first (catalogue editor, Review step, "Supplier API calls"). The ids the
supplier answers with are kept in catalogue_supplier_zones / catalogue_supplier_packages.

Rules (rajivt 2026-12-14):

- Zone call, per catalogue country: name "<Country>_<Catalogue name>", countries = the
  Supplier Country ID from the supplier's rate lines (supplier_rates.supplier_ref), key1 = the
  catalogue name, resellerId = the partner's own reseller id at the supplier, else the one
  above, else the supplier's (services/supplier_reseller.py).
- Package call, per bundle on sale in that country: name "<Country>_<Catalogue> - <data><unit>
  <validity>Days", locationZoneId = the zone made above, destinationZoneId fixed 1417, data in
  bytes (1 GB = 1024^3 bytes, 1 MB = 1024^2), voice seconds and SMS only for full service
  bundles (else 0), price 0, currency = the rate card's, key1 "<Country>_<Catalogue>_<zone id>",
  key2 = the bundle's id.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CatalogueSupplierPackage,
    CatalogueSupplierZone,
    GeoCountry,
    Supplier,
    SupplierConnection,
)
from app.services import supplier_reseller
from app.services.supplier_rates import supplier_country_ref

ADAPTER = "roamability"
DESTINATION_ZONE_ID = 1417
PRIORITY = 1
BASE_URL_PLACEHOLDER = "{ROAM_BASE_URL}"
ZONE_PATH = "/zones/location-zones"
PACKAGE_PATH = "/pre-paid-packages/templates"
GB = 1024**3
MB = 1024**2
# What an unlimited data bundle sends as dataByte: 1 TB, more than any traveller uses in a plan.
# Roamability's template has no "unlimited" flag; change this here if they give us one.
UNLIMITED_BYTES = 1024**4


@dataclass
class BundleSpec:
    id: str | None
    service: str  # data | full
    data_amount: Decimal
    data_unit: str  # MB | GB
    validity_days: int
    voice_minutes: int | None = None
    data_unlimited: bool = False
    sms_count: int | None = None
    is_active: bool = True
    off_in: set[str] = field(default_factory=set)  # countries where it isn't sold


@dataclass
class CatalogueSpec:
    id: str | None  # None: not saved yet
    name: str
    tenant_id: uuid.UUID
    supplier_id: str | None
    supply_type: str | None
    currency: str | None
    countries: list[str]
    bundles: list[BundleSpec]


@dataclass
class Call:
    step: int
    kind: str  # zone | package
    method: str
    url: str
    headers: dict[str, str]
    body: dict[str, Any]
    country: str
    country_name: str
    label: str
    bundle_id: str | None = None
    # Already made at the supplier: the id kept from before (the call would be skipped).
    existing_id: str | None = None
    depends_on: int | None = None  # the zone call whose id this package call uses
    problems: list[str] = field(default_factory=list)


@dataclass
class Plan:
    supplier_id: str | None
    supplier_name: str | None
    connection: str | None  # the Roamability connection's name, None when there is none
    base_url: str
    reseller_id: str | None
    currency: str | None
    calls: list[Call]
    skipped: list[str]  # bundle/country pairs left out (switched off) for the reviewer
    problems: list[str]


def data_bytes(amount: Decimal, unit: str) -> int:
    return int(Decimal(amount) * (GB if unit.upper() == "GB" else MB))


def bundle_bytes(b: BundleSpec) -> int:
    """dataByte for a bundle: its data, or UNLIMITED_BYTES for unlimited data."""
    return UNLIMITED_BYTES if b.data_unlimited else data_bytes(b.data_amount, b.data_unit)


def size(b: BundleSpec) -> str:
    """5GB, 500MB or Unlimited (in names and labels)."""
    return "Unlimited" if b.data_unlimited else f"{_amount(b.data_amount)}{b.data_unit.upper()}"


def _amount(v: Decimal) -> str:
    """2 -> "2", 1.5 -> "1.5"."""
    s = f"{Decimal(v).normalize():f}"
    return s


def zone_name(country: str, catalogue: str) -> str:
    return f"{country}_{catalogue}"


def package_name(country: str, catalogue: str, b: BundleSpec) -> str:
    return f"{zone_name(country, catalogue)} - {size(b)} {b.validity_days}Days"  # fmt: skip


def connection(db: Session, supplier_id: str | None) -> SupplierConnection | None:
    """The supplier's active Roamability connection (production first)."""
    if not supplier_id:
        return None
    from app.services.supplier_api import adapter_key

    rows = db.scalars(
        select(SupplierConnection)
        .where(SupplierConnection.supplier_id == supplier_id,
               SupplierConnection.is_active.is_(True))
        .order_by(SupplierConnection.sort_order)
    )  # fmt: skip
    for c in sorted(rows, key=lambda c: c.environment != "production"):
        if adapter_key(c) == ADAPTER:
            return c
    return None


def _number(v: str | None) -> int | str | None:
    if v is None:
        return None
    return int(v) if v.isdigit() else v


def plan(db: Session, spec: CatalogueSpec) -> Plan:
    sid = spec.supplier_id or None
    sup = db.get(Supplier, sid) if sid else None
    conn = connection(db, sid)
    base = (conn.base_url.rstrip("/") if conn is not None and conn.base_url
            else BASE_URL_PLACEHOLDER)  # fmt: skip
    reseller = supplier_reseller.for_tenant(db, spec.tenant_id, sid) if sid else None
    headers = {"Authorization": "Bearer <jwt>", "Content-Type": "application/json"}

    problems: list[str] = []
    if not sid:
        problems.append("The catalogue has no supplier.")
    elif conn is None:
        problems.append("This supplier has no active Roamability API connection. The calls are "
                        "shown as they would be sent; the address is a placeholder.")  # fmt: skip
    if sid and not reseller:
        problems.append("No reseller id for this supplier: set it on the partner's Suppliers "
                        "tab or on the supplier's API connection.")  # fmt: skip
    if not spec.countries:
        problems.append("The catalogue has no countries.")

    names = {
        c.iso2: c.name
        for c in db.scalars(select(GeoCountry).where(GeoCountry.iso2.in_(spec.countries or [""])))
    }
    zones: dict[str, CatalogueSupplierZone] = {}
    packages: dict[tuple[str, str], CatalogueSupplierPackage] = {}
    if spec.id:
        zones = {
            z.area_key: z
            for z in db.scalars(
                select(CatalogueSupplierZone).where(CatalogueSupplierZone.catalogue_id == spec.id)
            )
        }
        packages = {
            (p.bundle_id, p.area_key): p
            for p in db.scalars(
                select(CatalogueSupplierPackage).where(
                    CatalogueSupplierPackage.catalogue_id == spec.id
                )
            )
        }

    calls: list[Call] = []
    skipped: list[str] = []
    for iso in spec.countries:
        cname = names.get(iso, iso)
        zname = zone_name(cname, spec.name)
        ref = supplier_country_ref(db, sid, iso, supply_type=spec.supply_type) if sid else None
        zone = zones.get(iso)
        zstep = len(calls) + 1
        zcall = Call(
            step=zstep, kind="zone", method="POST", url=f"{base}{ZONE_PATH}", headers=headers,
            body={
                "name": zname,
                "countries": [{"id": _number(ref)}],
                "key1": spec.name,
                "resellerId": _number(reseller),
            },
            country=iso, country_name=cname, label=f"Create zone {zname}",
            existing_id=zone.zone_id if zone else None,
        )  # fmt: skip
        if not ref:
            zcall.problems.append(f"No Supplier Country ID for {cname} on the supplier's rates.")
        calls.append(zcall)

        zone_ref = _number(zone.zone_id) if zone else f"<zone id from call {zstep}>"
        key_zone = zone.zone_id if zone else f"<zone id from call {zstep}>"
        for b in spec.bundles:
            label = f"{cname} {size(b)} {b.validity_days}d"
            if not b.is_active:
                skipped.append(f"{label}: plan switched off")
                continue
            if iso in b.off_in:
                skipped.append(f"{label}: switched off in {cname}")
                continue
            full = b.service == "full"
            pname = package_name(cname, spec.name, b)
            pkg = packages.get((b.id, iso)) if b.id else None
            calls.append(Call(
                step=len(calls) + 1, kind="package", method="POST", url=f"{base}{PACKAGE_PATH}",
                headers=headers,
                body={
                    "prePaidPackageTemplateName": pname,
                    "priority": PRIORITY,
                    "validityPeriodDays": b.validity_days,
                    "locationZoneId": zone_ref,
                    "destinationZoneId": DESTINATION_ZONE_ID,
                    "mocSecond": (b.voice_minutes or 0) * 60 if full else 0,
                    "mtcSecond": 0,
                    "moSmsNumber": (b.sms_count or 0) if full else 0,
                    "mtSmsNumber": 0,
                    "dataByte": bundle_bytes(b),
                    "dataSlices": [],
                    "dailyResetSlices": False,
                    "prePaidPackagePrice": 0,
                    "currency": spec.currency,
                    "key1": f"{zname}_{key_zone}",
                    "key2": b.id or "<bundle id, given on save>",
                },
                country=iso, country_name=cname, label=f"Create package {pname}",
                bundle_id=b.id, existing_id=pkg.package_id if pkg else None,
                depends_on=None if zone else zstep,
            ))  # fmt: skip

    return Plan(
        supplier_id=sid, supplier_name=sup.name if sup else None,
        connection=conn.name if conn is not None else None, base_url=base,
        reseller_id=reseller, currency=spec.currency, calls=calls, skipped=skipped,
        problems=problems,
    )  # fmt: skip
