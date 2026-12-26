"""Suppliers & Inventory > Suppliers: the network providers behind eSIM and pSIM services.

A supplier is set up in steps, each saved on its own so a long setup can be finished later:
  1 company   name, short names, code, type, address, registration and tax numbers
  2 contacts  main email / phone, support desk, people by role
  3 services  data only or full service, SIM types, network technologies, SM-DP+, commercial
  4 coverage  countries served, what works in each, partner networks there
  5 api       API connections per environment, how to sign in, callbacks
  6 portals   web portals and their sign-in
  7 review    checks, then activate

Only the platform's own users see suppliers (suppliers.view); changes need suppliers.manage.
Secrets are write-only: responses carry whether one is set and at most its last four
characters. Showing one in full needs suppliers.secrets and is written to the audit log.
"""

from __future__ import annotations

import re
from dataclasses import replace
from datetime import date, datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator
from sqlalchemy import func, select
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.integrations.suppliers import ADAPTERS, InputError, allowed_for
from app.integrations.suppliers.base import coerce_params
from app.models import (
    GeoCountry,
    Supplier,
    SupplierConnection,
    SupplierContact,
    SupplierCountry,
    SupplierPortal,
    Tenant,
    TenantType,
)
from app.models.base import utcnow
from app.models.catalogue import PartnerCatalogue
from app.models.sim_inventory import SimCard
from app.models.supplier import DEFAULT_SUPPLY_TYPE, new_id
from app.models.supplier_rate import SupplierRateCard
from app.services import audit, geo_legacy, supplier_api, supplier_env, supplier_offline
from app.services import mvno as mvno_svc
from app.services import suppliers as svc

router = APIRouter(prefix="/suppliers", tags=["suppliers"])

KINDS = ("mno", "mvno", "mvne", "aggregator", "hub", "other")
STATUSES = ("draft", "active", "suspended", "inactive")
CONTACT_ROLES = ("commercial", "technical", "support", "billing", "escalation", "other")
SIM_TYPES = ("esim", "psim")
BILLING = ("prepaid", "postpaid", "wallet")
PURPOSES = ("provisioning", "usage", "billing", "esim", "other")
ENVIRONMENTS = ("test", "production")
PROTOCOLS = ("rest", "soap", "graphql", "sftp", "other")
AUTH_TYPES = ("none", "api_key", "basic", "bearer", "oauth2", "token", "hmac", "mtls", "ssh_key")
PORTAL_PURPOSES = ("management", "billing", "support", "reporting", "other")
STEPS = 7

CODE = re.compile(r"^[A-Z0-9_]{2,20}$")
CURRENCY = re.compile(r"^[A-Z]{3}$")
PHONE = re.compile(r"^\+?[\d\s().\-/]{5,40}$")
URL = re.compile(r"^https?://[^\s/$.?#][^\s]*$", re.IGNORECASE)
SFTP_URL = re.compile(r"^(https?|sftp|ftps?)://[^\s/$.?#][^\s]*$", re.IGNORECASE)
MCCMNC = re.compile(r"^\d{5,6}$")
IP = re.compile(r"^[0-9a-fA-F:.]+(/\d{1,3})?$")


def _platform(db: DbDep, ctx: SessionContext) -> SessionContext:
    tenant = db.get(Tenant, ctx.user.tenant_id)
    if tenant is None or tenant.type is not TenantType.PLATFORM:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return ctx


def _viewer(
    ctx: Annotated[SessionContext, Depends(require("suppliers.view"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


def _manager(
    ctx: Annotated[SessionContext, Depends(require("suppliers.manage"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


def _secrets(
    ctx: Annotated[SessionContext, Depends(require("suppliers.secrets"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


ViewCtx = Annotated[SessionContext, Depends(_viewer)]
ManageCtx = Annotated[SessionContext, Depends(_manager)]
SecretsCtx = Annotated[SessionContext, Depends(_secrets)]


# ---------------------------------------------------------------- shared validators


def _blank(v: Any) -> Any:
    return (v.strip() or None) if isinstance(v, str) else v


def _one_of(v: str, allowed: tuple[str, ...], what: str) -> str:
    if v not in allowed:
        raise ValueError(f"Unknown {what}.")
    return v


def _subset(v: list[str], allowed: tuple[str, ...], what: str) -> list[str]:
    if any(x not in allowed for x in v):
        raise ValueError(f"Unknown {what}.")
    return [x for x in allowed if x in v]


def _phone(v: str | None) -> str | None:
    if v is not None and not PHONE.match(v):
        raise ValueError("Phone numbers use digits, spaces and + ( ) - only.")
    return v


def _host(url: str | None) -> str:
    u = urlsplit(url or "")
    return f"{u.scheme}://{u.netloc}".lower()


def _env_names(c: Any) -> set[str]:
    return {n for n in (c.username_env, c.secret_env, c.private_key_env) if n}


def _url(v: str | None, pattern: re.Pattern[str] = URL) -> str | None:
    if v is not None and not pattern.match(v):
        raise ValueError("Addresses start with https:// (or http://).")
    return v


# ---------------------------------------------------------------- shapes


class SupplierCheck(BaseModel):
    key: str
    ok: bool
    required: bool


class SupplierSummary(BaseModel):
    id: str
    code: str
    name: str
    short_name: str | None
    kind: str
    status: str
    setup_step: int
    services: list[str]
    plan_types: list[str]
    sim_types: list[str]
    supply_types: list[str] = ["travel"]
    country_iso2: str | None
    countries: int
    connections: int
    portals: int
    primary_contact: str | None
    email: str | None
    updated_at: datetime
    # Set on an S2P profile: the S2P it belongs to.
    parent_id: str | None = None
    parent_name: str | None = None


class ContactOut(BaseModel):
    id: str
    role: str
    name: str
    job_title: str | None
    email: str | None
    phone: str | None
    mobile: str | None
    notes: str | None
    is_primary: bool


class SupplierNetwork(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    mccmnc: str | None = None

    @field_validator("name", mode="before")
    @classmethod
    def _n(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v

    @field_validator("mccmnc", mode="before")
    @classmethod
    def _m(cls, v: Any) -> Any:
        v = _blank(v)
        if v is not None and not MCCMNC.match(str(v)):
            raise ValueError("MCC-MNC codes are five or six digits, like 26202.")
        return v


class CoverageOut(BaseModel):
    country_iso2: str
    data: bool
    voice: bool
    sms: bool
    technologies: list[str]
    networks: list[SupplierNetwork]
    is_active: bool
    notes: str | None


class ConnectionOut(BaseModel):
    id: str
    name: str
    purpose: str
    environment: str
    protocol: str
    base_url: str
    api_version: str | None
    docs_url: str | None
    auth_type: str
    username: str | None
    header_name: str | None
    token_url: str | None
    scope: str | None
    secret_set: bool
    secret_hint: str | None
    callback_url: str | None
    callback_secret_set: bool
    callback_secret_hint: str | None
    their_ips: list[str]
    timeout_seconds: int
    is_active: bool
    notes: str | None
    adapter: str | None
    settings: dict[str, Any]
    private_key_set: bool
    private_key_hint: str | None
    # Credentials read from the server's .env: the variable names, and whether each is set
    # there (never the value).
    username_env: str | None
    secret_env: str | None
    private_key_env: str | None
    env_set: dict[str, bool]
    last_test_at: datetime | None
    last_test_ok: bool | None
    last_test_message: str | None


class PortalOut(BaseModel):
    id: str
    name: str
    purpose: str
    url: str
    username: str | None
    password_set: bool
    password_hint: str | None
    mfa_note: str | None
    notes: str | None


class SupplierDetail(BaseModel):
    id: str
    code: str
    name: str
    # An S2P profile: the S2P it belongs to (it is managed on the S2P pages).
    parent_id: str | None = None
    legal_name: str | None
    short_name: str | None
    aliases: list[str]
    kind: str
    status: str
    setup_step: int
    website: str | None
    country_iso2: str | None
    address_line1: str | None
    address_line2: str | None
    city: str | None
    state: str | None
    postal_code: str | None
    registration_number: str | None
    tax_id: str | None
    email: str | None
    phone: str | None
    support_email: str | None
    support_phone: str | None
    support_hours: str | None
    services: list[str]
    plan_types: list[str]
    sim_types: list[str]
    supply_types: list[str] = ["travel"]
    mvno_country: str | None = None
    technologies: list[str]
    smdp_address: str | None
    default_apn: str | None
    currency: str | None
    billing_model: str | None
    payment_terms_days: int | None
    contract_start: date | None
    contract_end: date | None
    notes: str | None
    activated_at: datetime | None
    created_at: datetime
    updated_at: datetime
    contacts: list[ContactOut]
    coverage: list[CoverageOut]
    connections: list[ConnectionOut]
    portals: list[PortalOut]
    checks: list[SupplierCheck]
    can_activate: bool


# Step 1
class CompanyForm(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    legal_name: str | None = Field(default=None, max_length=200)
    short_name: str | None = Field(default=None, max_length=40)
    code: str = Field(min_length=1, max_length=20)
    aliases: list[str] = Field(default_factory=list, max_length=20)
    kind: str = "mvno"
    # travel, local, iot: one or more. Left out: kept as it is (travel for a new supplier).
    supply_types: list[str] | None = None
    website: str | None = Field(default=None, max_length=255)
    country_iso2: str | None = None
    address_line1: str | None = Field(default=None, max_length=200)
    address_line2: str | None = Field(default=None, max_length=200)
    city: str | None = Field(default=None, max_length=100)
    state: str | None = Field(default=None, max_length=100)
    postal_code: str | None = Field(default=None, max_length=20)
    registration_number: str | None = Field(default=None, max_length=60)
    tax_id: str | None = Field(default=None, max_length=60)
    notes: str | None = Field(default=None, max_length=5000)

    _b = field_validator(
        "legal_name", "short_name", "website", "country_iso2", "address_line1",
        "address_line2", "city", "state", "postal_code", "registration_number", "tax_id",
        "notes", mode="before",
    )(_blank)  # fmt: skip

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        v = re.sub(r"[\s\-]+", "_", v.strip().upper())
        if not CODE.match(v):
            raise ValueError("Supplier codes use 2 to 20 letters, digits and _.")
        return v

    @field_validator("aliases")
    @classmethod
    def _aliases(cls, v: list[str]) -> list[str]:
        out = [a.strip()[:80] for a in v if a.strip()]
        return list(dict.fromkeys(out))

    @field_validator("kind")
    @classmethod
    def _kind(cls, v: str) -> str:
        return _one_of(v, KINDS, "supplier type")

    @field_validator("supply_types")
    @classmethod
    def _supply(cls, v: list[str] | None) -> list[str] | None:
        return None if v is None else svc.clean_supply_types(v)

    @field_validator("website")
    @classmethod
    def _web(cls, v: str | None) -> str | None:
        if v is not None and not v.lower().startswith(("http://", "https://")):
            v = f"https://{v}"
        return _url(v)

    @field_validator("country_iso2")
    @classmethod
    def _iso(cls, v: str | None) -> str | None:
        return v.upper() if v else None


# Step 2
class ContactForm(BaseModel):
    id: str | None = None
    role: str = "commercial"
    name: str = Field(min_length=1, max_length=120)
    job_title: str | None = Field(default=None, max_length=120)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    mobile: str | None = Field(default=None, max_length=40)
    notes: str | None = Field(default=None, max_length=500)
    is_primary: bool = False

    _b = field_validator("job_title", "email", "phone", "mobile", "notes", mode="before")(_blank)

    @field_validator("role")
    @classmethod
    def _role(cls, v: str) -> str:
        return _one_of(v, CONTACT_ROLES, "contact role")

    @field_validator("phone", "mobile")
    @classmethod
    def _ph(cls, v: str | None) -> str | None:
        return _phone(v)


class ContactsForm(BaseModel):
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    support_email: EmailStr | None = None
    support_phone: str | None = Field(default=None, max_length=40)
    support_hours: str | None = Field(default=None, max_length=120)
    contacts: list[ContactForm] = Field(default_factory=list, max_length=50)

    _b = field_validator(
        "email", "phone", "support_email", "support_phone", "support_hours", mode="before"
    )(_blank)

    @field_validator("phone", "support_phone")
    @classmethod
    def _ph(cls, v: str | None) -> str | None:
        return _phone(v)


# Step 3
class ServicesForm(BaseModel):
    services: list[str] = Field(min_length=1)
    # Data-only plans, full-service plans or both. Left out: read from services, as before.
    plan_types: list[str] | None = None
    sim_types: list[str] = Field(min_length=1)
    technologies: list[str] = Field(default_factory=list)
    smdp_address: str | None = Field(default=None, max_length=255)
    default_apn: str | None = Field(default=None, max_length=100)
    currency: str | None = None
    billing_model: str | None = None
    payment_terms_days: int | None = Field(default=None, ge=0, le=365)
    contract_start: date | None = None
    contract_end: date | None = None

    _b = field_validator("smdp_address", "default_apn", "currency", "billing_model", mode="before")(
        _blank
    )

    @field_validator("services")
    @classmethod
    def _svc(cls, v: list[str]) -> list[str]:
        v = _subset(v, svc.SERVICES, "service")
        if "data" not in v:
            raise ValueError("Every supplier provides data; voice and SMS come on top.")
        return v

    @model_validator(mode="after")
    def _plans(self) -> ServicesForm:
        plans = self.plan_types or svc.plan_types_from_services(self.services)
        self.plan_types, self.services = svc.clean_plan_types(plans, self.services)
        return self

    @field_validator("sim_types")
    @classmethod
    def _sims(cls, v: list[str]) -> list[str]:
        return _subset(v, SIM_TYPES, "SIM type")

    @field_validator("technologies")
    @classmethod
    def _tech(cls, v: list[str]) -> list[str]:
        return _subset(v, svc.TECHNOLOGIES, "network technology")

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.upper()
        if not CURRENCY.match(v):
            raise ValueError("Currency codes are three letters, like EUR.")
        return v

    @field_validator("billing_model")
    @classmethod
    def _bill(cls, v: str | None) -> str | None:
        return None if v is None else _one_of(v, BILLING, "billing model")

    @model_validator(mode="after")
    def _dates(self) -> ServicesForm:
        if self.contract_start and self.contract_end and self.contract_end < self.contract_start:
            raise ValueError("The contract can't end before it starts.")
        return self


# Step 4
class CoverageForm(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    data: bool = True
    voice: bool = False
    sms: bool = False
    technologies: list[str] = Field(default_factory=list)
    networks: list[SupplierNetwork] = Field(default_factory=list, max_length=30)
    is_active: bool = True
    notes: str | None = Field(default=None, max_length=500)

    _b = field_validator("notes", mode="before")(_blank)

    @field_validator("country_iso2")
    @classmethod
    def _iso(cls, v: str) -> str:
        return v.upper()

    @field_validator("technologies")
    @classmethod
    def _tech(cls, v: list[str]) -> list[str]:
        return _subset(v, svc.TECHNOLOGIES, "network technology")


class CoverageListForm(BaseModel):
    countries: list[CoverageForm] = Field(default_factory=list, max_length=400)


class MvnoCountryForm(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    # Packages on sale move to the new country: that needs a firm yes.
    confirm_live: bool = False


# Step 5
class ConnectionForm(BaseModel):
    id: str | None = None
    name: str = Field(min_length=1, max_length=80)
    purpose: str = "provisioning"
    environment: str = "production"
    protocol: str = "rest"
    base_url: str = Field(min_length=1, max_length=500)
    api_version: str | None = Field(default=None, max_length=40)
    docs_url: str | None = Field(default=None, max_length=500)
    auth_type: str = "api_key"
    username: str | None = Field(default=None, max_length=200)
    header_name: str | None = Field(default=None, max_length=80)
    token_url: str | None = Field(default=None, max_length=500)
    scope: str | None = Field(default=None, max_length=255)
    # None keeps the saved secret; clear_secret removes it.
    secret: str | None = Field(default=None, max_length=4000)
    clear_secret: bool = False
    callback_url: str | None = Field(default=None, max_length=500)
    callback_secret: str | None = Field(default=None, max_length=4000)
    clear_callback_secret: bool = False
    their_ips: list[str] = Field(default_factory=list, max_length=50)
    timeout_seconds: int = Field(default=30, ge=1, le=300)
    is_active: bool = True
    notes: str | None = Field(default=None, max_length=1000)
    # The integration that calls this API (see /supplier-api/adapters) and its settings.
    adapter: str | None = Field(default=None, max_length=40)
    settings: dict[str, Any] = Field(default_factory=dict)
    # sFTP private key (OpenSSH / PEM). None keeps the saved one.
    private_key: str | None = Field(default=None, max_length=20000)
    clear_private_key: bool = False
    # Names of variables in the server's .env holding the credentials (e.g. ROAM_PASSWORD).
    # Setting one removes any value saved for it in the database.
    username_env: str | None = Field(default=None, max_length=80)
    secret_env: str | None = Field(default=None, max_length=80)
    private_key_env: str | None = Field(default=None, max_length=80)

    @field_validator("username_env", "secret_env", "private_key_env", mode="before")
    @classmethod
    def _env(cls, v: Any) -> Any:
        return supplier_env.check_name(v) if isinstance(v, str) else v

    _b = field_validator(
        "api_version", "docs_url", "username", "header_name", "token_url", "scope",
        "callback_url", "notes", mode="before",
    )(_blank)  # fmt: skip

    @field_validator("purpose")
    @classmethod
    def _p(cls, v: str) -> str:
        return _one_of(v, PURPOSES, "purpose")

    @field_validator("environment")
    @classmethod
    def _e(cls, v: str) -> str:
        return _one_of(v, ENVIRONMENTS, "environment")

    @field_validator("protocol")
    @classmethod
    def _pr(cls, v: str) -> str:
        return _one_of(v, PROTOCOLS, "protocol")

    @field_validator("auth_type")
    @classmethod
    def _a(cls, v: str) -> str:
        return _one_of(v, AUTH_TYPES, "sign-in method")

    @model_validator(mode="before")
    @classmethod
    def _base_scheme(cls, data: Any) -> Any:
        """A bare host ("sftp.supplier.com") gets the scheme of its protocol: sftp:// for an
        sFTP connection, https:// otherwise."""
        if isinstance(data, dict) and isinstance(data.get("base_url"), str):
            v = data["base_url"].strip()
            if v and "://" not in v:
                scheme = "sftp" if str(data.get("protocol") or "").lower() == "sftp" else "https"
                data = {**data, "base_url": f"{scheme}://{v}"}
        return data

    @field_validator("base_url", mode="before")
    @classmethod
    def _base(cls, v: Any) -> Any:
        v = v.strip() if isinstance(v, str) else v
        if v is not None and not SFTP_URL.match(v):
            raise ValueError("Addresses start with https:// (or sftp:// for an sFTP server).")
        return v

    @field_validator("docs_url", "token_url", "callback_url")
    @classmethod
    def _urls(cls, v: str | None) -> str | None:
        return _url(v)

    @field_validator("their_ips")
    @classmethod
    def _ips(cls, v: list[str]) -> list[str]:
        v = [x.strip() for x in v if x.strip()]
        if any(not IP.match(x) for x in v):
            raise ValueError("IP addresses look like 203.0.113.10 or 203.0.113.0/24.")
        return list(dict.fromkeys(v))

    @field_validator("secret", "callback_secret", "private_key", mode="before")
    @classmethod
    def _sec(cls, v: Any) -> Any:
        return (v.strip() or None) if isinstance(v, str) else v

    @field_validator("adapter", mode="before")
    @classmethod
    def _ad(cls, v: Any) -> Any:
        v = (v.strip() or None) if isinstance(v, str) else v
        if v is not None and v not in ADAPTERS:
            raise ValueError("Unknown integration.")
        return v

    @model_validator(mode="after")
    def _adapter_settings(self) -> ConnectionForm:
        """Only the adapter's own settings are kept, each checked and converted."""
        cls = ADAPTERS.get(self.adapter or "")
        if cls is None:
            self.settings = {}
            return self
        if self.protocol not in cls.protocols:
            raise ValueError(f"{cls.name} works over {', '.join(cls.protocols)} only.")
        if cls.auth_types and self.auth_type not in cls.auth_types:
            raise ValueError(
                f"{cls.name} needs the sign-in method: {', '.join(cls.auth_types)} "
                "(for Roamability choose 'Sign in for a token')."
            )
        fields = {f.name: f for f in cls.settings_fields}
        given = {k: v for k, v in self.settings.items() if k in fields}
        try:
            loose = [replace(f, required=False, default=None) for f in fields.values()]
            checked = coerce_params(loose, given, {})
        except InputError as exc:
            raise ValueError(exc.message) from exc
        self.settings = checked
        return self


class ConnectionsForm(BaseModel):
    connections: list[ConnectionForm] = Field(default_factory=list, max_length=20)


# Step 6
class PortalForm(BaseModel):
    id: str | None = None
    name: str = Field(min_length=1, max_length=80)
    purpose: str = "management"
    url: str = Field(min_length=1, max_length=500)
    username: str | None = Field(default=None, max_length=200)
    password: str | None = Field(default=None, max_length=1000)  # None keeps the saved one
    clear_password: bool = False
    mfa_note: str | None = Field(default=None, max_length=200)
    notes: str | None = Field(default=None, max_length=1000)

    _b = field_validator("username", "mfa_note", "notes", mode="before")(_blank)

    @field_validator("purpose")
    @classmethod
    def _p(cls, v: str) -> str:
        return _one_of(v, PORTAL_PURPOSES, "purpose")

    @field_validator("url", mode="before")
    @classmethod
    def _u(cls, v: Any) -> Any:
        v = v.strip() if isinstance(v, str) else v
        if isinstance(v, str) and v and not v.lower().startswith(("http://", "https://")):
            v = f"https://{v}"
        return _url(v)

    @field_validator("password", mode="before")
    @classmethod
    def _pw(cls, v: Any) -> Any:
        return (v or None) if isinstance(v, str) else v


class PortalsForm(BaseModel):
    portals: list[PortalForm] = Field(default_factory=list, max_length=20)


class SupplierStatusForm(BaseModel):
    status: Literal["active", "suspended", "inactive"]
    # Suspending or deactivating a supplier takes every catalogue on sale on it offline; with
    # anything on sale that has to be confirmed (409 ["confirm_offline", n] otherwise).
    confirm_live: bool = False


class SecretRevealForm(BaseModel):
    kind: Literal["connection", "callback", "portal", "private_key"]
    item_id: str


class RevealedSecret(BaseModel):
    value: str


class ConnectionTestResult(BaseModel):
    ok: bool
    message: str
    tested_at: datetime


class SupplierLegacyStatus(BaseModel):
    configured: bool
    host: str | None
    database: str | None


class SupplierLegacyResult(BaseModel):
    applied: bool
    tables: dict[str, int]
    created: list[str]
    updated: list[str]
    unchanged: list[str]
    countries_added: int
    networks_added: int
    countries_unmatched: list[str]
    warnings: list[str]


# ---------------------------------------------------------------- helpers


def _checks(s: Supplier) -> list[SupplierCheck]:
    types = svc.supply_types(s)
    mvno = "local" in types
    has_contact = bool(s.email or s.phone) or any(c.email or c.phone for c in s.contacts)
    live_api = any(c.is_active and c.environment == "production" for c in s.connections)
    needs_smdp = "esim" in s.sim_types
    return [
        SupplierCheck(key="company", ok=bool(s.name and s.code), required=True),
        SupplierCheck(key="contact", ok=has_contact, required=True),
        SupplierCheck(key="services", ok=bool(s.services and s.sim_types), required=True),
        # Where it has service: a map of countries, and for MVNO the one it operates in.
        *([SupplierCheck(key="coverage", ok=any(c.is_active for c in s.coverage), required=True)]
          if types != ["local"] else []),
        *([SupplierCheck(key="mvno_country", ok=bool(s.mvno_country), required=True)]
          if mvno else []),
        SupplierCheck(key="access", ok=live_api or bool(s.portals), required=True),
        SupplierCheck(key="smdp", ok=not needs_smdp or bool(s.smdp_address), required=False),
        SupplierCheck(key="technical_contact",
              ok=any(c.role in ("technical", "support") for c in s.contacts) or bool(
                  s.support_email or s.support_phone), required=False),
        SupplierCheck(key="commercial", ok=bool(s.currency and s.billing_model), required=False),
    ]  # fmt: skip


def _summary(s: Supplier) -> SupplierSummary:
    primary = next((c for c in s.contacts if c.is_primary), s.contacts[0] if s.contacts else None)
    return SupplierSummary(
        id=s.id, code=s.code, name=s.name, short_name=s.short_name, kind=s.kind,
        status=s.status, setup_step=s.setup_step, services=s.services or [],
        plan_types=svc.plan_types(s) if s.services else [], sim_types=s.sim_types or [],
        supply_types=svc.supply_types(s), country_iso2=s.country_iso2,
        countries=sum(1 for c in s.coverage if c.is_active), connections=len(s.connections),
        portals=len(s.portals), primary_contact=primary.name if primary else None,
        email=s.email, updated_at=s.updated_at, parent_id=s.parent_id,
        parent_name=s.parent.name if s.parent_id and s.parent else None,
    )  # fmt: skip


def _conn_out(c: SupplierConnection) -> ConnectionOut:
    return ConnectionOut(
        id=c.id, name=c.name, purpose=c.purpose, environment=c.environment,
        protocol=c.protocol, base_url=c.base_url, api_version=c.api_version,
        docs_url=c.docs_url, auth_type=c.auth_type, username=c.username,
        header_name=c.header_name, token_url=c.token_url, scope=c.scope,
        secret_set=bool(c.secret_enc), secret_hint=c.secret_hint,
        callback_url=c.callback_url, callback_secret_set=bool(c.callback_secret_enc),
        callback_secret_hint=c.callback_secret_hint, their_ips=c.their_ips or [],
        timeout_seconds=c.timeout_seconds, is_active=c.is_active, notes=c.notes,
        adapter=c.adapter, settings=c.settings or {}, private_key_set=bool(c.private_key_enc),
        private_key_hint=c.private_key_hint, username_env=c.username_env,
        secret_env=c.secret_env, private_key_env=c.private_key_env,
        env_set={n: supplier_env.is_set(n) for n in supplier_api.env_names(c).values()},
        last_test_at=c.last_test_at, last_test_ok=c.last_test_ok,
        last_test_message=c.last_test_message,
    )  # fmt: skip


def _detail(s: Supplier) -> SupplierDetail:
    checks = _checks(s)
    return SupplierDetail(
        id=s.id, code=s.code, name=s.name, legal_name=s.legal_name, short_name=s.short_name,
        parent_id=s.parent_id,
        aliases=s.aliases or [], kind=s.kind, status=s.status, setup_step=s.setup_step,
        website=s.website, country_iso2=s.country_iso2, address_line1=s.address_line1,
        address_line2=s.address_line2, city=s.city, state=s.state, postal_code=s.postal_code,
        registration_number=s.registration_number, tax_id=s.tax_id, email=s.email,
        phone=s.phone, support_email=s.support_email, support_phone=s.support_phone,
        support_hours=s.support_hours, services=s.services or [],
        plan_types=svc.plan_types(s) if s.services else [], sim_types=s.sim_types or [],
        supply_types=svc.supply_types(s), mvno_country=s.mvno_country,
        technologies=s.technologies or [],
        smdp_address=s.smdp_address,
        default_apn=s.default_apn, currency=s.currency, billing_model=s.billing_model,
        payment_terms_days=s.payment_terms_days, contract_start=s.contract_start,
        contract_end=s.contract_end, notes=s.notes, activated_at=s.activated_at,
        created_at=s.created_at, updated_at=s.updated_at,
        contacts=[ContactOut(
            id=c.id, role=c.role, name=c.name, job_title=c.job_title, email=c.email,
            phone=c.phone, mobile=c.mobile, notes=c.notes, is_primary=c.is_primary,
        ) for c in s.contacts],
        coverage=[CoverageOut(
            country_iso2=c.country_iso2, data=c.data, voice=c.voice, sms=c.sms,
            technologies=c.technologies or [],
            networks=[SupplierNetwork(**n) for n in c.networks or []],
            is_active=c.is_active, notes=c.notes,
        ) for c in s.coverage],
        connections=[_conn_out(c) for c in s.connections],
        portals=[PortalOut(
            id=p.id, name=p.name, purpose=p.purpose, url=p.url, username=p.username,
            password_set=bool(p.password_enc), password_hint=p.password_hint,
            mfa_note=p.mfa_note, notes=p.notes,
        ) for p in s.portals],
        checks=checks, can_activate=all(c.ok for c in checks if c.required),
    )  # fmt: skip


def _snapshot(s: Supplier) -> dict[str, Any]:
    """For the audit log: everything except secrets (only whether they are set)."""
    d = _detail(s).model_dump(mode="json", exclude={"checks", "can_activate", "updated_at",
                                                    "created_at", "id"})  # fmt: skip
    d["coverage"] = sorted(c["country_iso2"] for c in d["coverage"] if c["is_active"])
    for c in d["connections"]:
        c.pop("last_test_at", None), c.pop("last_test_message", None), c.pop("last_test_ok", None)
    return d


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, entity_id: str | None,
            before: dict[str, Any] | None, after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="supplier", entity_id=entity_id,
        before=before, after=after,
    )  # fmt: skip


def _get(db: DbDep, supplier_id: str, *, edit: bool = False) -> Supplier:
    s = db.get(Supplier, supplier_id.strip())
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if edit and s.kind in ("s2p", "s2p_profile"):
        # Set up on the SIM service providers page, which keeps the profile rows in step.
        raise HTTPException(status.HTTP_409_CONFLICT, "managed_by_s2p")
    return s


def _advance(s: Supplier, step: int) -> None:
    s.setup_step = min(STEPS, max(s.setup_step, step + 1))


def _save(db: DbDep, meta: MetaDep, ctx: SessionContext, s: Supplier,
          before: dict[str, Any], step: int, action: str) -> SupplierDetail:  # fmt: skip
    _advance(s, step)
    s.updated_at = utcnow()
    db.flush()
    db.refresh(s)
    after = _snapshot(s)
    if after != before:
        _record(db, meta, ctx, action, s.id, before, after)
    return _detail(s)


def _apply_company(db: DbDep, s: Supplier, form: CompanyForm) -> None:
    clash = db.scalar(select(Supplier).where(Supplier.code == form.code))
    if clash is not None and clash.id != s.id:
        raise HTTPException(status.HTTP_409_CONFLICT, "supplier_code_taken")
    if form.country_iso2 and db.get(GeoCountry, form.country_iso2) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "country_not_found")
    for k in ("name", "legal_name", "short_name", "code", "aliases", "kind", "website",
              "country_iso2", "address_line1", "address_line2", "city", "state",
              "postal_code", "registration_number", "tax_id", "notes"):  # fmt: skip
        setattr(s, k, getattr(form, k))
    s.name = form.name.strip()
    if form.supply_types is not None:
        gone = set(svc.supply_types(s)) - set(form.supply_types) if s.created_at else set()
        if gone and (used := _types_in_use(db, s.id, gone)):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, used)
        s.supply_types = form.supply_types
    elif not s.supply_types:
        s.supply_types = [DEFAULT_SUPPLY_TYPE]


def _types_in_use(db: DbDep, supplier_id: str, types: set[str]) -> list[str]:
    """Why these types can't be taken off the supplier: stock, rate cards or catalogues of
    that type still exist."""
    out = []
    for t in sorted(types):
        label = svc.SUPPLY_LABELS.get(t, t)
        for model, what in ((SimCard, "SIMs"), (SupplierRateCard, "rate cards"),
                            (PartnerCatalogue, "catalogues")):  # fmt: skip
            n = db.scalar(select(func.count()).select_from(model).where(
                model.supplier_id == supplier_id, model.supply_type == t))  # fmt: skip
            if n:
                out.append(f"{n} {what} are tagged {label}: the {label} type can't be removed.")
    return out


# ---------------------------------------------------------------- list, create, read


@router.get("", response_model=list[SupplierSummary])
def list_suppliers(db: DbDep, ctx: ViewCtx) -> list[SupplierSummary]:
    """Every supplier, S2P profiles included (they hold stock and rate cards like any other);
    the S2P itself is left out."""
    rows = db.scalars(select(Supplier).where(Supplier.kind != "s2p").order_by(Supplier.name))
    return [_summary(s) for s in rows]


@router.post("", response_model=SupplierDetail, status_code=status.HTTP_201_CREATED)
def create_supplier(form: CompanyForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> SupplierDetail:
    """Step 1 of a new supplier: it is saved as a draft and the setup continues from step 2."""
    s = Supplier(id=new_id(), status="draft", setup_step=1, services=[], sim_types=[],
                 plan_types=[], technologies=[], aliases=[])  # fmt: skip
    _apply_company(db, s, form)
    db.add(s)
    db.flush()
    _advance(s, 1)
    db.flush()
    db.refresh(s)
    _record(db, meta, ctx, "supplier.created", s.id, None, _snapshot(s))
    return _detail(s)


@router.get("/legacy", response_model=SupplierLegacyStatus)
def legacy_status(settings: SettingsDep, ctx: ManageCtx) -> SupplierLegacyStatus:
    cfg = geo_legacy.legacy_config(settings)
    return SupplierLegacyStatus(configured=cfg is not None, host=cfg.host if cfg else None,
                        database=cfg.database if cfg else None)  # fmt: skip


@router.post("/legacy/import", response_model=SupplierLegacyResult)
async def legacy_import(
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
    apply: Annotated[bool, Query()] = False,
) -> SupplierLegacyResult:
    """Read the old system's suppliers and show what would change; apply=true makes the
    changes. The old database is only read. Import countries first (Master data > Countries)
    so old country ids are known."""
    cfg = geo_legacy.legacy_config(settings)
    if cfg is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "legacy_not_configured")
    try:
        data = await run_in_threadpool(svc.read_legacy, cfg)
    except geo_legacy.LegacyUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "legacy_unavailable") from exc
    plan = await run_in_threadpool(svc.plan_import, db, settings, data, apply=apply)
    result = SupplierLegacyResult(applied=apply, **plan.__dict__)
    if apply:
        summary = result.model_dump(exclude={"countries_unmatched", "tables", "unchanged"})
        _record(db, meta, ctx, "supplier.legacy_imported", None, None, summary)
    return result


@router.get("/{supplier_id}", response_model=SupplierDetail)
def get_supplier(supplier_id: str, db: DbDep, ctx: ViewCtx) -> SupplierDetail:
    return _detail(_get(db, supplier_id))


@router.delete("/{supplier_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_supplier(supplier_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    """Only a draft can be deleted; a supplier that was ever active is set inactive instead,
    so the history that points at it stays intact."""
    s = _get(db, supplier_id, edit=True)
    if s.status != "draft" or s.activated_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "supplier_not_draft")
    before = _snapshot(s)
    db.delete(s)
    _record(db, meta, ctx, "supplier.deleted", supplier_id, before, None)


# ---------------------------------------------------------------- the steps


@router.put("/{supplier_id}/company", response_model=SupplierDetail)
def save_company(
    supplier_id: str, form: CompanyForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    _apply_company(db, s, form)
    return _save(db, meta, ctx, s, before, 1, "supplier.company_updated")


@router.put("/{supplier_id}/contacts", response_model=SupplierDetail)
def save_contacts(
    supplier_id: str, form: ContactsForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    s.email, s.phone = form.email, form.phone
    s.support_email, s.support_phone = form.support_email, form.support_phone
    s.support_hours = form.support_hours
    existing = {c.id: c for c in s.contacts}
    rows: list[SupplierContact] = []
    primary_seen = False
    for i, f in enumerate(form.contacts):
        c = existing.get(f.id or "") or SupplierContact()
        c.role, c.name, c.job_title = f.role, f.name.strip(), f.job_title
        c.email, c.phone, c.mobile, c.notes = f.email, f.phone, f.mobile, f.notes
        c.is_primary = f.is_primary and not primary_seen
        primary_seen |= c.is_primary
        c.sort_order = i
        rows.append(c)
    if rows and not primary_seen:
        rows[0].is_primary = True
    s.contacts = rows
    return _save(db, meta, ctx, s, before, 2, "supplier.contacts_updated")


@router.put("/{supplier_id}/services", response_model=SupplierDetail)
def save_services(
    supplier_id: str, form: ServicesForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    for k in ("services", "plan_types", "sim_types", "technologies", "smdp_address", "default_apn",
              "currency", "billing_model", "payment_terms_days", "contract_start",
              "contract_end"):  # fmt: skip
        setattr(s, k, getattr(form, k))
    # A country can't offer a service the supplier no longer provides.
    for c in s.coverage:
        c.voice = c.voice and "voice" in s.services
        c.sms = c.sms and "sms" in s.services
    return _save(db, meta, ctx, s, before, 3, "supplier.services_updated")


@router.put("/{supplier_id}/coverage", response_model=SupplierDetail)
def save_coverage(
    supplier_id: str, form: CoverageListForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    codes = [f.country_iso2 for f in form.countries]
    if len(set(codes)) != len(codes):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "duplicate_country")
    known = (
        set(db.scalars(select(GeoCountry.iso2).where(GeoCountry.iso2.in_(codes))))
        if codes
        else set()
    )
    if len(known) != len(codes):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "country_not_found")
    if svc.supply_types(s) == ["local"] and s.mvno_country:
        _serve_only(s, s.mvno_country)
        return _save(db, meta, ctx, s, before, 4, "supplier.coverage_updated")
    existing = {c.country_iso2: c for c in s.coverage}
    rows = []
    for f in form.countries:
        c = existing.get(f.country_iso2) or SupplierCountry(country_iso2=f.country_iso2)
        c.data = f.data
        c.voice = f.voice and "voice" in s.services
        c.sms = f.sms and "sms" in s.services
        c.technologies = f.technologies
        c.networks = [n.model_dump() for n in f.networks]
        c.is_active, c.notes = f.is_active, f.notes
        rows.append(c)
    s.coverage = rows
    return _save(db, meta, ctx, s, before, 4, "supplier.coverage_updated")


def _serve_only(s: Supplier, iso2: str) -> None:
    """A supplier of MVNO plans alone has service in its operating country, and nowhere else."""
    kept = [c for c in s.coverage if c.country_iso2 == iso2]
    if kept:
        kept[0].is_active = True
    s.coverage = kept or [SupplierCountry(
        country_iso2=iso2, data=True, voice="voice" in s.services, sms="sms" in s.services,
        technologies=list(s.technologies or []), networks=[], is_active=True,
    )]  # fmt: skip


@router.put("/{supplier_id}/mvno-country", response_model=SupplierDetail)
def save_mvno_country(
    supplier_id: str, form: MvnoCountryForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    """The one country an MVNO supplier operates in (step 4). Its packages are for that country,
    and so are the rate cards, partners' plans and shops built on them."""
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    with db.no_autoflush:
        try:
            moved = mvno_svc.set_operating_country(db, s, form.country_iso2)
        except mvno_svc.MvnoError as e:
            db.rollback()
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from None
        if moved and not form.confirm_live:
            db.rollback()
            raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_live", "active"])
        if moved and "mvno.packages" not in ctx.permissions:
            db.rollback()
            raise HTTPException(status.HTTP_403_FORBIDDEN, "forbidden")
    if svc.supply_types(s) == ["local"]:
        _serve_only(s, s.mvno_country or "")
    return _save(db, meta, ctx, s, before, min(s.setup_step - 1, 4),
                 "supplier.mvno_country_updated")  # fmt: skip


@router.put("/{supplier_id}/connections", response_model=SupplierDetail)
def save_connections(
    supplier_id: str,
    form: ConnectionsForm,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    box = svc.crypto(settings)
    existing = {c.id: c for c in s.connections}
    rows = []
    for i, f in enumerate(form.connections):
        chosen = ADAPTERS.get(f.adapter or "")
        if chosen is not None and not allowed_for(chosen, s.name, s.legal_name, s.code):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"{chosen.name} is another supplier's integration; choose {s.name}'s own.",
            )
        c = existing.get(f.id or "") or SupplierConnection()
        old_url = c.base_url
        moved = {_host(c.base_url), _host(c.token_url)} != {_host(f.base_url), _host(f.token_url)}
        kept = (c.secret_enc and not (f.secret or f.clear_secret)) or (
            c.private_key_enc and not (f.private_key or f.clear_private_key)
        )
        if moved and kept and "suppliers.secrets" not in ctx.permissions:
            # Saved credentials are sent to this address: someone who may not see them could
            # read them by naming a server of their own.
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                [f"{f.name}: enter the password or key again, the address has changed."],
            )
        # The same for credentials kept in the server's .env, which are named here, not entered.
        named = _env_names(f)
        if (
            named
            and (moved or not named <= _env_names(c))
            and "suppliers.secrets" not in ctx.permissions
        ):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                [f"{f.name}: only someone who may see supplier secrets can choose which "
                 "credentials go to which address."],
            )  # fmt: skip
        for k in ("name", "purpose", "environment", "protocol", "base_url", "api_version",
                  "docs_url", "auth_type", "username", "header_name", "token_url", "scope",
                  "callback_url", "their_ips", "timeout_seconds", "is_active",
                  "notes", "adapter", "settings", "username_env", "secret_env",
                  "private_key_env"):  # fmt: skip
            setattr(c, k, getattr(f, k))
        if f.username_env:
            c.username = None
        if f.secret_env:
            c.secret_enc = c.secret_hint = None
        if f.private_key_env:
            c.private_key_enc = c.private_key_hint = None
        if f.auth_type != "ssh_key":
            c.private_key_env = None
        if old_url != f.base_url:
            c.last_test_at = c.last_test_ok = c.last_test_message = None
        if f.clear_private_key or f.auth_type != "ssh_key":
            c.private_key_enc = c.private_key_hint = None
        elif f.private_key and not f.private_key_env:
            c.private_key_enc = box.encrypt(f.private_key)
            c.private_key_hint = None  # the end of a key is its footer: no hint
        if f.clear_secret or f.auth_type == "none":
            c.secret_enc = c.secret_hint = None
        elif f.secret and not f.secret_env:
            c.secret_enc, c.secret_hint = box.encrypt(f.secret), svc.hint(f.secret)
        if f.clear_callback_secret or not f.callback_url:
            c.callback_secret_enc = c.callback_secret_hint = None
        elif f.callback_secret:
            c.callback_secret_enc = box.encrypt(f.callback_secret)
            c.callback_secret_hint = svc.hint(f.callback_secret)
        c.sort_order = i
        rows.append(c)
    s.connections = rows
    return _save(db, meta, ctx, s, before, 5, "supplier.connections_updated")


@router.post("/{supplier_id}/connections/{connection_id}/test", response_model=ConnectionTestResult)
def test_connection(
    supplier_id: str,
    connection_id: str,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> ConnectionTestResult:
    """With an integration chosen: sign in (API) or log in and open the folder (sFTP).
    Without one: only check the address answers (DNS, network, TLS), no credentials sent."""
    s = _get(db, supplier_id, edit=True)
    c = next((x for x in s.connections if x.id == connection_id), None)
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    result = supplier_api.run(
        db, settings, c, "test_connection", {}, actor_email=ctx.user.email
    ).result
    assert c.last_test_at is not None
    _record(db, meta, ctx, "supplier.connection_tested", s.id, None,
            {"connection": c.name, "ok": result.ok, "message": result.message})  # fmt: skip
    return ConnectionTestResult(ok=result.ok, message=result.message, tested_at=c.last_test_at)


@router.put("/{supplier_id}/portals", response_model=SupplierDetail)
def save_portals(
    supplier_id: str,
    form: PortalsForm,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    before = _snapshot(s)
    box = svc.crypto(settings)
    existing = {p.id: p for p in s.portals}
    rows = []
    for i, f in enumerate(form.portals):
        p = existing.get(f.id or "") or SupplierPortal()
        p.name, p.purpose, p.url, p.username = f.name.strip(), f.purpose, f.url, f.username
        p.mfa_note, p.notes, p.sort_order = f.mfa_note, f.notes, i
        if f.clear_password:
            p.password_enc = p.password_hint = None
        elif f.password:
            p.password_enc, p.password_hint = box.encrypt(f.password), svc.hint(f.password)
        rows.append(p)
    s.portals = rows
    return _save(db, meta, ctx, s, before, 6, "supplier.portals_updated")


@router.get("/{supplier_id}/offline-impact", response_model=supplier_offline.OfflineImpact)
def offline_impact(supplier_id: str, db: DbDep, ctx: ViewCtx) -> supplier_offline.OfflineImpact:
    """What suspending or deactivating the supplier takes offline (for an S2P, its profiles)."""
    s = _get(db, supplier_id)
    ids = [s.id]
    if s.kind == "s2p":
        ids += list(db.scalars(select(Supplier.id).where(Supplier.parent_id == s.id)))
    return supplier_offline.impact(db, ids)


@router.post("/{supplier_id}/status", response_model=SupplierDetail)
def set_status(
    supplier_id: str, form: SupplierStatusForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> SupplierDetail:
    s = _get(db, supplier_id, edit=True)
    if form.status == "active" and not all(c.ok for c in _checks(s) if c.required):
        raise HTTPException(status.HTTP_409_CONFLICT, "supplier_incomplete")
    if form.status == s.status:
        return _detail(s)
    if form.status in supplier_offline.STOPPED:
        supplier_offline.enforce(
            db, [s.id], None, form.confirm_live, meta=meta, actor_id=ctx.user.id,
            actor_email=ctx.user.email, reason=f"supplier_{form.status}",
        )  # fmt: skip
    before = {"status": s.status}
    s.status = form.status
    if form.status == "active":
        s.activated_at = s.activated_at or utcnow()
        s.setup_step = STEPS
    s.updated_at = utcnow()
    db.flush()
    _record(db, meta, ctx, f"supplier.{form.status}", s.id, before, {"status": s.status})
    return _detail(s)


@router.post("/{supplier_id}/reveal", response_model=RevealedSecret)
def reveal_secret(
    supplier_id: str,
    form: SecretRevealForm,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: SecretsCtx,
) -> RevealedSecret:
    """Show one saved secret in full. Every use is written to the audit log."""
    s = _get(db, supplier_id)
    enc: str | None
    label: str
    if form.kind == "portal":
        p = next((x for x in s.portals if x.id == form.item_id), None)
        enc, label = (p.password_enc, p.name) if p else (None, "")
    else:
        c = next((x for x in s.connections if x.id == form.item_id), None)
        if c is None:
            enc, label = None, ""
        elif form.kind == "callback":
            enc, label = c.callback_secret_enc, c.name
        elif form.kind == "private_key":
            enc, label = c.private_key_enc, c.name
        else:
            enc, label = c.secret_enc, c.name
    if not enc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    _record(db, meta, ctx, "supplier.secret_shown", s.id, None,
            {"kind": form.kind, "item": label})  # fmt: skip
    return RevealedSecret(value=svc.crypto(settings).decrypt(enc))
