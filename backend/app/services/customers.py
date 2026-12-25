"""Customers: what a shop asks them, checking what they type, where they are, and their records.

Settings resolution for account A (like the email settings): A's own customer data settings if
it has them, otherwise the nearest account above with settings, otherwise the defaults (first
and last name optional, nothing else asked, no location rule, no identity check).

At checkout the shop sends the customer's answers (`clean_answers` checks them against the
settings for the plan's kind: data only or full service) and the visitor's country is read from
the request (`visitor_country`). When the order is paid, `upsert_customer` turns the answers into
the customer record (see app/services/fulfilment.py).
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.models import Customer, CustomerDataSettings, GeoCountry, StoreOrder, SystemSetting, Tenant
from app.models.base import utcnow
from app.models.customer import CUSTOMER_FIELDS, FIELD_MODES, KYC_DOCUMENTS, SERVICES
from app.services import geoip
from app.services.tenancy import ancestor_ids

LABELS = {
    "title": "Title", "first_name": "First name", "last_name": "Last name", "phone": "Phone",
    "date_of_birth": "Date of birth", "nationality": "Nationality",
    "address_line1": "Address", "address_line2": "Address line 2", "city": "City",
    "state": "State / region", "postcode": "Postcode / PIN code", "country": "Country",
}  # fmt: skip
TYPES = {"title": "select", "phone": "tel", "date_of_birth": "date", "nationality": "country",
         "country": "country"}  # fmt: skip
MAX_LEN = {"title": 20, "first_name": 80, "last_name": 80, "phone": 20, "address_line1": 200,
           "address_line2": 200, "city": 100, "state": 100, "postcode": 20}  # fmt: skip
DEFAULT_TITLES = ["Mr", "Mrs", "Ms", "Mx", "Dr"]
DOCUMENT_LABELS = {
    "passport": "Passport", "national_id": "National ID card",
    "driving_licence": "Driving licence", "residence_permit": "Residence permit",
}  # fmt: skip
DEFAULT_BLOCKED = "Sorry, this shop doesn't sell to your location."
UNKNOWN_LOCATION = (
    "We couldn't confirm where you are, so this shop can't sell to you right now. "
    "Try another network (switch off any VPN), or contact the shop."
)


class CustomerError(ValueError):
    pass


def default_fields() -> dict[str, dict[str, str]]:
    out = {k: {"data": "hidden", "full": "hidden"} for k in CUSTOMER_FIELDS}
    # Asked but not required by default, so a shop on a template from before customer data
    # settings existed (which only sends the email) keeps selling.
    out["first_name"] = {"data": "optional", "full": "optional"}
    out["last_name"] = {"data": "optional", "full": "optional"}
    return out


@dataclass
class Effective:
    """The settings an account's shop works with, and whose they are."""

    fields: dict[str, dict[str, str]]
    titles: list[str]
    allowed_countries: list[str]
    check_location: bool
    check_address: bool
    unknown_location: str
    blocked_message: str | None
    kyc_data: bool
    kyc_full: bool
    kyc_documents: list[str]
    kyc_hold: bool
    require_terms: bool
    terms_url: str | None
    ask_marketing: bool
    send_how_to: bool
    owner: uuid.UUID | None  # account whose settings these are; None = defaults
    updated_at: Any = None
    updated_by: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def mode(self, key: str, service: str) -> str:
        return (self.fields.get(key) or {}).get(service, "hidden")

    def kyc_for(self, service: str) -> bool:
        return self.kyc_full if service == "full" else self.kyc_data


def _from_row(row: CustomerDataSettings | None) -> Effective:
    if row is None:
        return Effective(
            fields=default_fields(), titles=list(DEFAULT_TITLES), allowed_countries=[],
            check_location=False, check_address=False, unknown_location="allow",
            blocked_message=None, kyc_data=False, kyc_full=False,
            kyc_documents=["passport", "national_id"], kyc_hold=True, require_terms=False,
            terms_url=None, ask_marketing=False, send_how_to=True, owner=None,
        )  # fmt: skip
    fields = default_fields()
    for k, v in (row.fields or {}).items():
        if k in fields and isinstance(v, dict):
            fields[k] = {s: str(v[s]) if v.get(s) in FIELD_MODES else fields[k][s]
                         for s in SERVICES}  # fmt: skip
    return Effective(
        fields=fields, titles=list(row.titles or DEFAULT_TITLES),
        allowed_countries=list(row.allowed_countries or []), check_location=row.check_location,
        check_address=row.check_address, unknown_location=row.unknown_location,
        blocked_message=row.blocked_message, kyc_data=row.kyc_data, kyc_full=row.kyc_full,
        kyc_documents=[d for d in (row.kyc_documents or []) if d in KYC_DOCUMENTS]
        or ["passport"],
        kyc_hold=row.kyc_hold, require_terms=row.require_terms, terms_url=row.terms_url,
        ask_marketing=row.ask_marketing, send_how_to=row.send_how_to, owner=row.tenant_id,
        updated_at=row.updated_at, updated_by=row.updated_by,
    )  # fmt: skip


def settings_for(db: Session, tenant_id: uuid.UUID) -> Effective:
    for tid in [tenant_id, *ancestor_ids(db, tenant_id)]:
        row = db.get(CustomerDataSettings, tid)
        if row is not None:
            return _from_row(row)
    return _from_row(None)


def save_settings(db: Session, tenant_id: uuid.UUID, data: dict[str, Any], actor: str) -> None:
    """Write an account's own settings (validated by the caller's schema; tidied here)."""
    fields = default_fields()
    for k, v in (data.get("fields") or {}).items():
        if k not in fields or not isinstance(v, dict):
            raise CustomerError(f"Unknown detail: {k}.")
        for s in SERVICES:
            m = v.get(s, fields[k][s])
            if m not in FIELD_MODES:
                raise CustomerError(f"{LABELS[k]}: pick required, optional or not asked.")
            fields[k][s] = m
    countries = sorted({c.strip().upper() for c in data.get("allowed_countries") or [] if c})
    known = set(db.scalars(select(GeoCountry.iso2).where(GeoCountry.iso2.in_(countries)))) \
        if countries else set()  # fmt: skip
    if bad := [c for c in countries if c not in known]:
        raise CustomerError(f"Unknown country codes: {', '.join(bad)}.")
    if (data.get("check_location") or data.get("check_address")) and not countries:
        raise CustomerError("Pick the countries customers may buy from, or switch the location"
                            " check off.")  # fmt: skip
    if data.get("check_address") and all(fields["country"][s] == "hidden" for s in SERVICES):
        raise CustomerError("Checking the address country needs the Country detail to be asked.")
    docs = [d for d in data.get("kyc_documents") or [] if d in KYC_DOCUMENTS]
    if (data.get("kyc_data") or data.get("kyc_full")) and not docs:
        raise CustomerError("Pick at least one identity document customers can use.")
    terms = (data.get("terms_url") or "").strip() or None
    if data.get("require_terms") and not terms:
        raise CustomerError("Give the address of your terms to ask customers to accept them.")
    if terms and not re.match(r"^https?://\S+$", terms):
        raise CustomerError("The terms address must start with https://.")
    titles = [t.strip()[:20] for t in data.get("titles") or [] if t and t.strip()][:12]
    row = db.get(CustomerDataSettings, tenant_id)
    if row is None:
        row = CustomerDataSettings(tenant_id=tenant_id)
        db.add(row)
    row.fields = fields
    row.titles = titles or list(DEFAULT_TITLES)
    row.allowed_countries = countries
    row.check_location = bool(data.get("check_location"))
    row.check_address = bool(data.get("check_address"))
    row.unknown_location = "block" if data.get("unknown_location") == "block" else "allow"
    row.blocked_message = (data.get("blocked_message") or "").strip()[:300] or None
    row.kyc_data = bool(data.get("kyc_data"))
    row.kyc_full = bool(data.get("kyc_full"))
    row.kyc_documents = docs or ["passport"]
    row.kyc_hold = bool(data.get("kyc_hold", True))
    row.require_terms = bool(data.get("require_terms"))
    row.terms_url = terms
    row.ask_marketing = bool(data.get("ask_marketing"))
    row.send_how_to = bool(data.get("send_how_to", True))
    row.updated_by = actor
    row.updated_at = utcnow()
    db.flush()


# ---------------------------------------------------------------- the shop's form


def form_out(eff: Effective, db: Session) -> dict[str, Any]:
    """What the shop's checkout asks, for the template (no secrets, nothing per visitor)."""

    def fields_for(service: str) -> list[dict[str, Any]]:
        out = []
        for k in CUSTOMER_FIELDS:
            m = eff.mode(k, service)
            if m == "hidden":
                continue
            f: dict[str, Any] = {"key": k, "label": LABELS[k], "type": TYPES.get(k, "text"),
                                 "required": m == "required"}  # fmt: skip
            if k == "title":
                f["options"] = eff.titles
            out.append(f)
        return out

    countries = None
    if eff.allowed_countries and (eff.check_address or eff.check_location):
        countries = eff.allowed_countries
    return {
        "fields": {s: fields_for(s) for s in SERVICES},
        "kyc": {
            "data": eff.kyc_data, "full": eff.kyc_full,
            "documents": [{"key": d, "label": DOCUMENT_LABELS[d]} for d in eff.kyc_documents],
        },
        "allowed_countries": countries,
        "terms": {"required": eff.require_terms, "url": eff.terms_url},
        "marketing": eff.ask_marketing,
    }  # fmt: skip


# How the platform finds a shop visitor's country (Customers > Settings > Location source, platform
# only; every shop uses it). ip: the visitor's address in the country database (services/geoip);
# cdn: a header set by the CDN or proxy in front (Cloudflare's CF-IPCountry...); auto: the IP,
# and the header only when the IP's country isn't known (a visitor can send any header).
GEO_KEY = "customers.geo_source"
GEO_SOURCES = ("auto", "ip", "cdn")


@dataclass
class GeoSource:
    source: str
    headers: list[str]


def geo_source(db: Session, settings: Settings) -> GeoSource:
    row = db.get(SystemSetting, GEO_KEY)
    v = row.value if row is not None and isinstance(row.value, dict) else {}
    src = str(v["source"]) if v.get("source") in GEO_SOURCES else "auto"
    raw = v.get("headers") or settings.geo_country_headers
    names = [h.strip().lower() for h in str(raw).split(",") if h.strip()]
    return GeoSource(src, names)


def save_geo_source(db: Session, settings: Settings, source: str, headers: list[str]) -> GeoSource:
    if source not in GEO_SOURCES:
        raise CustomerError("Pick where the visitor's country comes from.")
    names = [h.strip().lower() for h in headers if h.strip()]
    if any(not re.fullmatch(r"[a-z0-9\-]{1,60}", h) for h in names):
        raise CustomerError("Header names: letters, digits and dashes only.")
    if source != "ip" and not names:
        raise CustomerError("Name at least one header for the CDN to send the country in.")
    value = {"source": source, "headers": ",".join(names)}
    row = db.get(SystemSetting, GEO_KEY)
    if row is None:
        db.add(SystemSetting(key=GEO_KEY, value=value))
    else:
        row.value = value
    db.flush()
    return geo_source(db, settings)


def visitor_country(db: Session, settings: Settings, headers: Any, ip: str | None) -> str | None:
    """The visitor's country (None when not known)."""
    return locate(db, settings, headers, ip)[0]


def locate(db: Session, settings: Settings, headers: Any,
           ip: str | None) -> tuple[str | None, str | None]:  # fmt: skip
    """The visitor's country and where it came from: GEO_TEST_COUNTRY, a header's name, or
    "ip" (the visitor's address in the country database)."""
    if settings.geo_test_country:
        return (settings.geo_test_country.strip().upper()[:2] or None), "GEO_TEST_COUNTRY"
    src = geo_source(db, settings)
    if src.source == "ip":
        c = geoip.country(settings, ip)
        return (c, "ip") if c else (None, None)
    # A visitor can send these headers too, so by default ("auto") their address decides and a
    # header only fills in when the address isn't known. "cdn" trusts the header: pick it only
    # with a CDN in front that sets it on every request.
    if src.source == "auto" and (c := geoip.country(settings, ip)) is not None:
        return c, "ip"
    for name in src.headers:
        v = (headers.get(name) or "").strip().upper() if name else ""
        # XX / T1 (Tor) and the like mean "unknown".
        if re.fullmatch(r"[A-Z]{2}", v) and v not in ("XX", "ZZ", "T1", "A1", "A2", "O1"):
            return v, name
    return None, None


def location_problem(eff: Effective, country: str | None) -> str | None:
    """Why a visitor from `country` may not buy, or None."""
    if not eff.check_location or not eff.allowed_countries:
        return None
    if country is None:
        return None if eff.unknown_location == "allow" else UNKNOWN_LOCATION
    return None if country in eff.allowed_countries else (eff.blocked_message or DEFAULT_BLOCKED)


# ---------------------------------------------------------------- checking answers


@dataclass
class Answers:
    """A customer's checked answers: plain details, and the identity document (if any)."""

    details: dict[str, Any]
    kyc: dict[str, Any] | None  # type, country, expiry (no number)
    document_number: str | None
    marketing: bool
    terms: bool


_PHONE = re.compile(r"^\+?[0-9 ()\-]{6,20}$")
_ISO2 = re.compile(r"^[A-Z]{2}$")


def _date(v: Any, what: str) -> date | None:
    if v in (None, ""):
        return None
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        raise CustomerError(f"{what}: use a date like 1990-04-21.") from None


def clean_answers(eff: Effective, service: str, raw: dict[str, Any] | None,
                  kyc_raw: dict[str, Any] | None, *, marketing: bool, terms: bool,
                  ip_country: str | None) -> Answers:  # fmt: skip
    """Check the checkout form against the settings for this kind of plan. Raises CustomerError
    with every problem, joined, so the shop can show them at once."""
    raw = raw or {}
    out: dict[str, Any] = {}
    problems: list[str] = []
    for k in CUSTOMER_FIELDS:
        m = eff.mode(k, service)
        if m == "hidden":
            continue
        v = raw.get(k)
        v = v.strip() if isinstance(v, str) else v
        if v in (None, ""):
            if m == "required":
                problems.append(f"{LABELS[k]} is needed.")
            continue
        if k in ("country", "nationality"):
            v = str(v).upper()
            if not _ISO2.match(v):
                problems.append(f"{LABELS[k]}: pick a country.")
                continue
        elif k == "phone":
            if not _PHONE.match(str(v)):
                problems.append("Phone: use digits, with the country code (+44 7700 900123).")
                continue
        elif k == "date_of_birth":
            try:
                d = _date(v, LABELS[k])
            except CustomerError as e:
                problems.append(str(e))
                continue
            today = date.today()
            if d is None or d > today or d.year < today.year - 120:
                problems.append("Date of birth: check the date.")
                continue
            v = d.isoformat()
        elif k == "title" and eff.titles and v not in eff.titles:
            problems.append("Title: pick one from the list.")
            continue
        else:
            v = str(v)[: MAX_LEN.get(k, 200)]
        out[k] = v
    if (eff.check_address and eff.allowed_countries and out.get("country")
            and out["country"] not in eff.allowed_countries):  # fmt: skip
        problems.append(eff.blocked_message or DEFAULT_BLOCKED)
    kyc = None
    number = None
    if eff.kyc_for(service):
        kr = kyc_raw or {}
        dtype = kr.get("document_type")
        number = re.sub(r"\s+", "", str(kr.get("document_number") or "")).upper() or None
        country = str(kr.get("document_country") or "").strip().upper() or None
        if dtype not in eff.kyc_documents:
            problems.append("Identity check: pick the kind of document.")
        if not number or not re.fullmatch(r"[A-Z0-9\-/]{4,30}", number):
            problems.append("Identity check: enter the document number as printed.")
        if country is not None and not _ISO2.match(country):
            problems.append("Identity check: pick the country that issued the document.")
        try:
            expiry = _date(kr.get("document_expiry"), "Document expiry")
        except CustomerError as e:
            problems.append(str(e))
            expiry = None
        if expiry is not None and expiry < date.today():
            problems.append("Identity check: this document has expired.")
        kyc = {"document_type": dtype, "document_country": country,
               "document_expiry": expiry.isoformat() if expiry else None}  # fmt: skip
    if eff.require_terms and not terms:
        problems.append("Please accept the terms to continue.")
    if (p := location_problem(eff, ip_country)) is not None:
        problems.append(p)
    if problems:
        raise CustomerError(" ".join(dict.fromkeys(problems)))
    return Answers(out, kyc, number, bool(marketing and eff.ask_marketing), bool(terms))


# ---------------------------------------------------------------- records


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "customer-kyc")


def hint(number: str | None) -> str | None:
    return number[-4:] if number and len(number) >= 6 else None


def _fill(settings: Settings, c: Customer, data: dict[str, Any], kyc_enc: str | None) -> None:
    """Put checkout answers on the customer."""
    now = utcnow()
    details = data.get("details") or {}
    for k, v in details.items():
        attr = {"country": "country_iso2"}.get(k, k)
        if k == "date_of_birth":
            v = date.fromisoformat(v) if v else None
        if hasattr(c, attr):
            setattr(c, attr, v)
    if data.get("marketing"):
        c.marketing_opt_in = True
    if data.get("terms"):
        c.terms_accepted_at = now
    kyc = data.get("kyc")
    if kyc and kyc_enc:
        number = crypto(settings).decrypt(kyc_enc)
        same = (c.kyc_status == "approved" and c.kyc_document_enc is not None
                and crypto(settings).decrypt(c.kyc_document_enc) == number)  # fmt: skip
        if not same:
            c.kyc_status = "submitted"
            c.kyc_submitted_at = now
            c.kyc_reviewed_at = c.kyc_reviewed_by = c.kyc_note = None
        c.kyc_document_type = kyc.get("document_type")
        c.kyc_document_country = kyc.get("document_country")
        exp = kyc.get("document_expiry")
        c.kyc_document_expiry = date.fromisoformat(exp) if exp else None
        c.kyc_document_enc = crypto(settings).encrypt(number)
        c.kyc_document_hint = hint(number)


def apply_answers(db: Session, settings: Settings, c: Customer, a: Answers, *, ip: str | None,
                  ip_country: str | None) -> None:  # fmt: skip
    """Checked answers of a signed-in customer (an MVNO subscription) go straight on them."""
    enc = crypto(settings).encrypt(a.document_number) if a.document_number else None
    _fill(settings, c, {"details": a.details, "kyc": a.kyc, "marketing": a.marketing,
                        "terms": a.terms}, enc)  # fmt: skip
    c.last_ip, c.last_ip_country, c.last_order_at = ip, ip_country, utcnow()
    c.first_order_at = c.first_order_at or c.last_order_at
    db.flush()


def upsert_customer(db: Session, settings: Settings, order: StoreOrder) -> Customer:
    """The order's customer, made or updated from what was typed at checkout."""
    c = db.scalar(select(Customer).where(Customer.tenant_id == order.tenant_id,
                                         Customer.email == order.email))  # fmt: skip
    now = utcnow()
    if c is None:
        c = Customer(id=str(uuid.uuid4()), tenant_id=order.tenant_id, email=order.email,
                     first_order_at=now, extra={})  # fmt: skip
        db.add(c)
    _fill(settings, c, dict(order.customer_data or {}), order.kyc_enc)
    c.last_ip = order.buyer_ip
    c.last_ip_country = order.buyer_country
    c.last_order_at = now
    db.flush()
    order.customer_id = c.id
    return c


def tenant_name(db: Session, tenant_id: uuid.UUID) -> str:
    t = db.get(Tenant, tenant_id)
    return t.name if t else ""
