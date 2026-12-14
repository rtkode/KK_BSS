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
    SupplierLocationZone,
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
    # After running: made | exists | failed | skipped (preview: planned).
    status: str = "planned"
    http_status: int | None = None
    response: Any = None
    saved_id: str | None = None  # the supplier's id kept for this zone or package
    error: str | None = None
    # A zone made before for this country (same supplier + reseller id) by another catalogue:
    # its name. The zone is reused: no zone call, only the package calls.
    shared_from: str | None = None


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
    ran: bool = False  # the calls were sent (on save), not only previewed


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


def shared_zones(db: Session, supplier_id: str | None,
                 reseller_id: str | None) -> dict[str, SupplierLocationZone]:  # fmt: skip
    """One zone per country (rajivt 2026-12-14): the zone this supplier has for each country
    under this reseller id (supplier_location_zones), made by the first catalogue selling the
    country or from the partner's rate card. A catalogue selling that country reuses it and only
    adds its packages."""
    if not supplier_id or not reseller_id:
        return {}
    rows = db.scalars(select(SupplierLocationZone).where(
        SupplierLocationZone.supplier_id == supplier_id,
        SupplierLocationZone.reseller_id == str(reseller_id)))  # fmt: skip
    return {z.country_iso2: z for z in rows}


def keep_zone(db: Session, supplier_id: str, reseller_id: str, iso: str, *, zone_id: str,
              zone_name: str | None, request: dict[str, Any] | None, response: Any,
              actor_email: str | None) -> SupplierLocationZone:  # fmt: skip
    """Keep (or replace) the country's zone for this supplier and reseller id."""
    z = db.scalar(select(SupplierLocationZone).where(
        SupplierLocationZone.supplier_id == supplier_id,
        SupplierLocationZone.reseller_id == str(reseller_id),
        SupplierLocationZone.country_iso2 == iso))  # fmt: skip
    if z is None:
        z = SupplierLocationZone(supplier_id=supplier_id, reseller_id=str(reseller_id),
                                 country_iso2=iso, zone_id=zone_id)  # fmt: skip
        db.add(z)
    z.zone_id, z.zone_name, z.request, z.created_by = zone_id, zone_name, request, actor_email
    z.response = response if isinstance(response, dict) or response is None else {"raw": response}
    return z


def _link(db: Session, catalogue_id: str, iso: str) -> CatalogueSupplierZone | None:
    return db.scalar(select(CatalogueSupplierZone).where(
        CatalogueSupplierZone.catalogue_id == catalogue_id,
        CatalogueSupplierZone.area_key == iso))  # fmt: skip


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

    shared = shared_zones(db, sid, reseller) if sid and reseller else {}

    calls: list[Call] = []
    skipped: list[str] = []
    for iso in spec.countries:
        cname = names.get(iso, iso)
        zname = zone_name(cname, spec.name)
        ref = supplier_country_ref(db, sid, iso, supply_type=spec.supply_type) if sid else None
        own = zones.get(iso)
        if own is not None and str((own.request or {}).get("resellerId")) != str(reseller):
            own = None  # made under another reseller id: a new zone is needed
        master = shared.get(iso)
        zone: CatalogueSupplierZone | SupplierLocationZone | None = own
        from_other = None
        if master is not None and (own is None or own.zone_id != master.zone_id):
            # The country's zone (made by another catalogue, or made again from the rate card
            # after a reseller id change): used from now on.
            zone, from_other = master, master.zone_name or master.zone_id
        elif own is not None and (own.request or {}).get("reused"):
            from_other = own.zone_name or own.zone_id  # this catalogue reuses another's zone
        zstep = len(calls) + 1
        zcall = Call(
            step=zstep, kind="zone", method="POST", url=f"{base}{ZONE_PATH}", headers=headers,
            body={
                "name": zname,
                "countries": [{"id": _number(ref)}],
                "key1": spec.name,
                "resellerId": _number(reseller),
            },
            country=iso, country_name=cname,
            label=f"Use zone {from_other} for {cname} (not sent)" if from_other
            else f"Create zone {zname}",
            existing_id=zone.zone_id if zone else None, shared_from=from_other,
        )  # fmt: skip
        if not ref and zone is None:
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
            calls.append(call := Call(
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
            if pkg is not None and _changed(pkg.request, call.body):
                call.problems.append("This plan changed after its package was made; the "
                                     "supplier still has the package as first made.")  # fmt: skip

    return Plan(
        supplier_id=sid, supplier_name=sup.name if sup else None,
        connection=conn.name if conn is not None else None, base_url=base,
        reseller_id=reseller, currency=spec.currency, calls=calls, skipped=skipped,
        problems=problems,
    )  # fmt: skip


PACKAGE_FIELDS = ("prePaidPackageTemplateName", "validityPeriodDays", "dataByte", "mocSecond",
                  "moSmsNumber", "currency")  # fmt: skip


def _changed(before: dict[str, Any] | None, now: dict[str, Any]) -> bool:
    if not before:
        return False
    return any(before.get(k) != now.get(k) for k in PACKAGE_FIELDS)


def spec_of(c: Any, currency: str | None) -> CatalogueSpec:
    """The spec of a saved catalogue (PartnerCatalogue)."""
    from app.services.catalogues import area_off

    return CatalogueSpec(
        id=c.id, name=c.name, tenant_id=c.tenant_id, supplier_id=c.supplier_id,
        supply_type=c.supply_type, currency=currency, countries=list(c.countries or []),
        bundles=[
            BundleSpec(
                id=b.id, service=b.service, data_amount=Decimal(b.data_amount),
                data_unit=b.data_unit, validity_days=b.validity_days,
                voice_minutes=b.voice_minutes, sms_count=b.sms_count,
                data_unlimited=bool(getattr(b, "data_unlimited", False)),
                is_active=b.is_active,
                off_in={k for k in (b.area_prices or {}) if area_off(b, k)},
            )
            for b in c.bundles
        ],
    )  # fmt: skip


def _id_of(answer: Any, *keys: str) -> str | None:
    if isinstance(answer, dict):
        data = answer.get("data")
        for src in (answer, data if isinstance(data, dict) else {}):
            for k in keys:
                v = src.get(k)
                if v not in (None, "", 0):
                    return str(v)
    return None


def execute(db: Session, settings: Any, spec: CatalogueSpec, *,
            actor_email: str | None) -> Plan:  # fmt: skip
    """Make the calls for real, in order: each country's zone, then its packages. Zones and
    packages made before are not made again. Each id the supplier answers with is kept (and
    committed) at once, so a failure part way keeps what was made; saving again carries on.
    A country whose zone can't be made gets none of its packages."""
    from app.integrations.suppliers.base import SupplierApiError
    from app.models import SupplierApiCall
    from app.models.base import utcnow
    from app.services import supplier_api

    p = plan(db, spec)
    p.ran = True
    conn = connection(db, spec.supplier_id)
    adapter = supplier_api.build(conn, settings) if conn is not None else None
    stop = None
    if conn is None or adapter is None:
        stop = "No active Roamability API connection for this supplier."
    elif not p.reseller_id:
        stop = "No reseller id for this supplier, so nothing was sent."
    elif supplier_api.missing_env(conn):
        stop = "Not set in the server's .env: " + ", ".join(supplier_api.missing_env(conn))
    if stop:
        p.problems.append(stop)
        for c in p.calls:
            c.status, c.error = ("exists", None) if c.existing_id else ("skipped", stop)
        return p
    assert conn is not None and adapter is not None

    zone_ids: dict[int, str | None] = {}
    for c in p.calls:
        if c.existing_id:
            c.status, c.saved_id = "exists", c.existing_id
            if c.kind == "zone":
                zone_ids[c.step] = c.existing_id
                link = _link(db, spec.id, c.country) if c.shared_from and spec.id else None
                if c.shared_from and spec.id and (link is None or link.zone_id != c.existing_id):
                    # This catalogue uses the country's zone too: kept against it as well.
                    if link is None:
                        link = CatalogueSupplierZone(
                            catalogue_id=spec.id, area_key=c.country,
                            supplier_id=spec.supplier_id, zone_id=c.existing_id)  # fmt: skip
                        db.add(link)
                    link.zone_id, link.zone_name = c.existing_id, c.shared_from
                    link.request = {"resellerId": c.body.get("resellerId"), "reused": True}
                    link.response, link.created_by = None, actor_email
                    db.commit()
            continue
        if c.kind == "zone" and c.problems:
            c.status, c.error = "skipped", c.problems[0]
            zone_ids[c.step] = None
            continue
        if c.kind == "package" and c.depends_on is not None:
            zid = zone_ids.get(c.depends_on)
            if not zid:
                c.status, c.error = "skipped", f"Its zone (call {c.depends_on}) wasn't made."
                continue
            c.body["locationZoneId"] = _number(zid)
            c.body["key1"] = f"{c.body['key1'].rsplit('_<', 1)[0]}_{zid}"
        if c.kind == "package" and not c.bundle_id:
            c.status, c.error = "skipped", "The plan isn't saved yet."
            continue
        adapter.exchanges = []
        path = ZONE_PATH if c.kind == "zone" else PACKAGE_PATH
        answer: Any = None
        try:
            answer = adapter.call("POST", path, label=c.label, json_body=c.body)  # type: ignore[attr-defined]
            ok = True
        except SupplierApiError as exc:
            ok, c.error = False, exc.message
        ex = adapter.exchanges[-1] if adapter.exchanges else None
        c.http_status = ex.status if ex else None
        c.response = ex.response_body if ex else answer
        if ok:
            new_id = _id_of(answer, "id", "prePaidPackageTemplateId", "templateId", "zoneId")
            if new_id is None:
                ok, c.error = False, "The supplier answered without an id."
            else:
                c.saved_id = new_id
                if c.kind == "zone":
                    link = _link(db, spec.id, c.country) if spec.id else None
                    if link is None:
                        link = CatalogueSupplierZone(
                            catalogue_id=spec.id, area_key=c.country,
                            supplier_id=spec.supplier_id, zone_id=new_id)  # fmt: skip
                        db.add(link)
                    link.zone_id, link.zone_name = new_id, c.body.get("name")
                    link.request, link.created_by = c.body, actor_email
                    link.response = answer if isinstance(answer, dict) else {"raw": answer}
                    if spec.supplier_id and p.reseller_id:
                        keep_zone(db, spec.supplier_id, p.reseller_id, c.country, zone_id=new_id,
                                  zone_name=c.body.get("name"), request=c.body, response=answer,
                                  actor_email=actor_email)  # fmt: skip
                else:
                    db.add(CatalogueSupplierPackage(
                        bundle_id=c.bundle_id, catalogue_id=spec.id, area_key=c.country,
                        supplier_id=spec.supplier_id, zone_id=str(c.body["locationZoneId"]),
                        package_id=new_id, package_name=c.body.get("prePaidPackageTemplateName"),
                        request=c.body,
                        response=answer if isinstance(answer, dict) else {"raw": answer},
                        created_by=actor_email,
                    ))  # fmt: skip
        if c.kind == "zone":
            zone_ids[c.step] = c.saved_id if ok else None
        c.status = "made" if ok else "failed"
        db.add(SupplierApiCall(
            supplier_id=conn.supplier_id, connection_id=conn.id, connection_name=conn.name,
            adapter=ADAPTER,
            operation="create_location_zone" if c.kind == "zone" else "create_package_template",
            source="catalogue", changes_service=True, params=adapter.masker.value(c.body),
            ok=ok, http_status=c.http_status, duration_ms=ex.duration_ms if ex else 0,
            message=(c.error or f"Made {c.saved_id}")[:500],
            exchanges=[e.as_dict() for e in adapter.exchanges], actor_email=actor_email,
            created_at=utcnow(),
        ))  # fmt: skip
        db.commit()
    return p


# ---------------------------------------------------------------- zones from the rate card
#
# rajivt 2026-12-14: the partner's rate card lists every country the supplier prices with its
# zone, and can make it, or make it again (after a reseller id change), one country or all,
# with a zone name given there. The zone made replaces the country's zone for this supplier
# and reseller id; catalogues saved after that use it. Packages made before keep their zone.


@dataclass
class ZoneRow:
    iso2: str
    name: str
    supplier_ref: str | None
    zone_id: str | None
    zone_name: str | None
    made_at: Any = None
    made_by: str | None = None


@dataclass
class ZoneSetup:
    supplier_id: str
    supplier_name: str
    connection: str | None
    reseller_id: str | None
    problems: list[str]
    countries: list[ZoneRow]


@dataclass
class ZoneResult:
    iso2: str
    name: str
    status: str  # made | failed | skipped
    zone_id: str | None = None
    previous_zone_id: str | None = None
    http_status: int | None = None
    request: dict[str, Any] | None = None
    response: Any = None
    error: str | None = None


def supplier_refs(db: Session, supplier_id: str) -> dict[str, str | None]:
    """Every country the supplier prices now, with its Supplier Country ID."""
    from datetime import date

    from app.models import SupplierRateCard
    from app.services.supplier_rates import country_refs, effective

    cards = list(db.scalars(select(SupplierRateCard)
                            .where(SupplierRateCard.supplier_id == supplier_id)))  # fmt: skip
    state = effective(cards, date.today())
    lines = [e.line for e in state.values()]
    refs = country_refs(lines)
    return {ln.country_iso2: refs.get(ln.country_iso2) for ln in lines if ln.country_iso2}


def zone_setup(db: Session, tenant_id: uuid.UUID, supplier_id: str) -> ZoneSetup:
    sup = db.get(Supplier, supplier_id)
    conn = connection(db, supplier_id)
    reseller = supplier_reseller.for_tenant(db, tenant_id, supplier_id)
    problems = []
    if conn is None:
        problems.append("This supplier has no active Roamability API connection.")
    if not reseller:
        problems.append("No reseller id for this supplier: set it on the partner's Suppliers "
                        "tab or on the supplier's API connection.")  # fmt: skip
    refs = supplier_refs(db, supplier_id)
    names = {c.iso2: c.name for c in db.scalars(
        select(GeoCountry).where(GeoCountry.iso2.in_(list(refs) or [""])))}  # fmt: skip
    zones = shared_zones(db, supplier_id, reseller)
    rows = []
    for iso in refs:
        z = zones.get(iso)
        rows.append(ZoneRow(
            iso2=iso, name=names.get(iso, iso), supplier_ref=refs[iso],
            zone_id=z.zone_id if z else None, zone_name=z.zone_name if z else None,
            made_at=z.updated_at if z else None, made_by=z.created_by if z else None,
        ))  # fmt: skip
    rows.sort(key=lambda r: r.name.lower())
    return ZoneSetup(
        supplier_id=supplier_id, supplier_name=sup.name if sup else supplier_id,
        connection=conn.name if conn is not None else None, reseller_id=reseller,
        problems=problems, countries=rows,
    )  # fmt: skip


def make_zones(
    db: Session, settings: Any, tenant_id: uuid.UUID, supplier_id: str,
    wanted: list[tuple[str, str]], *, actor_email: str | None,
) -> list[ZoneResult]:  # fmt: skip
    """Make the zone for each (country, zone name), in order, and keep each id at once. A
    country that has a zone gets a new one, which replaces it."""
    from app.integrations.suppliers.base import SupplierApiError
    from app.models import SupplierApiCall
    from app.models.base import utcnow
    from app.services import supplier_api

    setup = zone_setup(db, tenant_id, supplier_id)
    rows = {r.iso2: r for r in setup.countries}
    conn = connection(db, supplier_id)
    adapter = supplier_api.build(conn, settings) if conn is not None else None
    stop = setup.problems[0] if setup.problems else None
    if stop is None and adapter is None:
        stop = "No active Roamability API connection for this supplier."
    if stop is None and conn is not None and supplier_api.missing_env(conn):
        stop = "Not set in the server's .env: " + ", ".join(supplier_api.missing_env(conn))
    out: list[ZoneResult] = []
    for iso, zname in wanted:
        iso = iso.upper()
        row = rows.get(iso)
        r = ZoneResult(iso2=iso, name=zname.strip(), status="skipped",
                       previous_zone_id=row.zone_id if row else None)  # fmt: skip
        out.append(r)
        if row is None:
            r.error = "The supplier doesn't price this country."
            continue
        if not r.name:
            r.error = "Give the zone a name."
            continue
        if not row.supplier_ref:
            r.error = f"No Supplier Country ID for {row.name} on the supplier's rates."
            continue
        if stop:
            r.error = stop
            continue
        assert conn is not None and adapter is not None and setup.reseller_id
        r.request = {
            "name": r.name,
            "countries": [{"id": _number(row.supplier_ref)}],
            "key1": r.name,
            "resellerId": _number(setup.reseller_id),
        }
        adapter.exchanges = []
        answer: Any = None
        try:
            answer = adapter.call("POST", ZONE_PATH, label=f"Create zone {r.name}",  # type: ignore[attr-defined]
                                  json_body=r.request)  # fmt: skip
            ok = True
        except SupplierApiError as exc:
            ok, r.error = False, exc.message
        ex = adapter.exchanges[-1] if adapter.exchanges else None
        r.http_status = ex.status if ex else None
        r.response = ex.response_body if ex else answer
        if ok:
            new_id = _id_of(answer, "id", "zoneId")
            if new_id is None:
                ok, r.error = False, "The supplier answered without an id."
            else:
                r.zone_id = new_id
                keep_zone(db, supplier_id, setup.reseller_id, iso, zone_id=new_id,
                          zone_name=r.name, request=r.request, response=answer,
                          actor_email=actor_email)  # fmt: skip
        r.status = "made" if ok else "failed"
        db.add(SupplierApiCall(
            supplier_id=conn.supplier_id, connection_id=conn.id, connection_name=conn.name,
            adapter=ADAPTER, operation="create_location_zone", source="rate_card",
            changes_service=True, params=adapter.masker.value(r.request), ok=ok,
            http_status=r.http_status, duration_ms=ex.duration_ms if ex else 0,
            message=(r.error or f"Made {r.zone_id}")[:500],
            exchanges=[e.as_dict() for e in adapter.exchanges], actor_email=actor_email,
            created_at=utcnow(),
        ))  # fmt: skip
        db.commit()
    return out
