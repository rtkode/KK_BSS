"""Partners: the network below the caller, onboarding step by step, access, suppliers and stock.

/partners works on the same accounts (tenants) as /tenants, adding the business profile and
the onboarding flow: a new partner starts in "onboarding" status with nobody able to sign in,
is filled in one step at a time, and is activated at the end, which creates and emails its
first admin. Everything is limited to the caller's own branch (a partner never sees the
accounts above it or beside it).
"""

from __future__ import annotations

import contextlib
import re
import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import (
    ApiCredential,
    Branding,
    GeoCountry,
    PartnerRateCard,
    SimCard,
    Storefront,
    Supplier,
    Tenant,
    TenantModule,
    TenantProfile,
    TenantStatus,
    TenantSupplier,
    TenantTree,
    TenantType,
    User,
)
from app.models.base import utcnow
from app.models.partner import BILLING_MODELS, BILLING_TYPES, CONTACT_ROLES, SEGMENTS
from app.modules.partners.figures import PartnerFigures, figures
from app.services import (
    audit,
    branding_images,
    iam,
    mvno,
    partner_access,
    partner_rates,
    partners,
    resellers,
    screens,
    supplier_offline,
    supplier_reseller,
    tenants,
    wallets,
)
from app.services import business_types as btypes
from app.services import suppliers as supplier_svc
from app.services.media import MediaError, media_url, save_image
from app.services.tenancy import TenantRuleError, ancestor_ids, can_access, limit_clause

router = APIRouter(prefix="/partners", tags=["partners"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tenants.manage"))]
ModulesCtx = Annotated[SessionContext, Depends(require("modules.manage"))]
StockCtx = Annotated[SessionContext, Depends(require("inventory.manage"))]

Segment = Literal[
    "mvno", "mvne", "wholesale", "distributor", "retail", "travel", "enterprise", "affiliate"
]
Billing = Literal["prepaid", "postpaid", "wallet"]
BillingType = Literal["usage", "fixed"]
Level = Literal["off", "view", "full"]
_CODE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,19}$")
assert set(SEGMENTS) == set(Segment.__args__)  # type: ignore[attr-defined]
assert set(BILLING_MODELS) == set(Billing.__args__)  # type: ignore[attr-defined]
assert set(BILLING_TYPES) == set(BillingType.__args__)  # type: ignore[attr-defined]


def _blank(v: Any) -> Any:
    return (
        None if isinstance(v, str) and not v.strip() else (v.strip() if isinstance(v, str) else v)
    )


# --- shapes ----------------------------------------------------------------------------------


class PartnerKpis(BaseModel):
    partners: int
    sub_partners: int
    resellers: int
    onboarding: int
    suspended: int
    countries: int
    sims: int
    no_rate_card: int


class RateCardBadge(BaseModel):
    """The partner's active rate card, in short."""

    id: str
    version: int
    name: str | None
    currency: str
    lines: int
    activated_at: datetime | None


class PartnerRow(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    depth: int
    type: TenantType
    name: str
    code: str | None
    segment: str | None
    business_types: list[str] = []
    country_iso2: str | None
    currency: str | None
    status: TenantStatus
    setup_step: int
    children: int
    users: int
    sims: int
    modules_on: int
    created_at: datetime
    rate_card: RateCardBadge | None = None
    logo_url: str | None = None
    # Onboarding items done out of those that apply (0/0 for the caller's own account).
    onboarding_done: int = 0
    onboarding_total: int = 0
    # The onboarding path, in order (partners only; empty for the caller and for resellers).
    stages: list[StageOut] = Field(default_factory=list)
    figures: PartnerFigures = Field(default_factory=PartnerFigures)


class PartnerList(BaseModel):
    items: list[PartnerRow]
    kpis: PartnerKpis


class PartnerCrumb(BaseModel):
    id: uuid.UUID
    name: str


class PartnerContact(BaseModel):
    role: Literal["commercial", "billing", "technical", "support", "escalation"]
    name: str = Field(min_length=1, max_length=120)
    job_title: str | None = Field(default=None, max_length=120)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)

    _clean = field_validator("job_title", "email", "phone", mode="before")(_blank)


assert set(CONTACT_ROLES) == set(PartnerContact.model_fields["role"].annotation.__args__)  # type: ignore[union-attr]


class PartnerProfile(BaseModel):
    code: str | None
    legal_name: str | None
    segment: str | None
    business_types: list[str] = []
    country_iso2: str | None
    markets: list[str]
    currency: str | None
    timezone: str | None
    language: str | None
    registration_number: str | None
    tax_id: str | None
    address_line1: str | None
    address_line2: str | None
    city: str | None
    state: str | None
    postal_code: str | None
    website: str | None
    email: str | None
    phone: str | None
    support_email: str | None
    support_phone: str | None
    billing_model: str
    wallet_threshold: float | None = None  # wallet billing: the balance to warn at ...
    wallet_currency: str | None = None  # ... and its currency, that of the rate card
    billing_type: str = "usage"
    billing_email: str | None
    credit_limit: float | None
    payment_terms_days: int | None
    commission_pct: float | None
    contract_start: date | None
    contract_end: date | None
    contacts: list[PartnerContact]
    admin_email: str | None
    admin_name: str | None
    notes: str | None
    setup_step: int
    activated_at: datetime | None
    # The screen its people land on (full menu, simple big tiles or the one-screen cockpit),
    # and whether it's locked.
    home_view: Literal["full", "simple", "cockpit"] = "full"
    home_view_locked: bool = False


class ModulePart(BaseModel):
    """A part of a module (sub-module) that can be switched off on its own."""

    key: str
    name: str
    description: str
    on: bool
    allowed: bool  # the account above has it, so it can be switched on here


class ModuleAccess(BaseModel):
    key: str
    name: str
    description: str
    is_core: bool
    available: bool
    level: Level
    ceiling: Level
    parts: list[ModulePart] = Field(default_factory=list)


class SupplierChoice(BaseModel):
    id: str
    code: str
    name: str
    country_iso2: str | None
    sim_types: list[str]
    status: str
    assigned: bool
    # Plans the supplier offers: "data", "full" or both (SIM service types D / F).
    plan_types: list[str] = []
    # "s2p_profile" for a profile of a SIM service provider; group those under parent_name.
    kind: str = "mno"
    parent_id: str | None = None
    parent_name: str | None = None
    countries: int = 0
    # Reseller id at the supplier (used with its API). reseller_id_default is what the partner
    # gets with none of its own: the account above's, else the supplier's own. reseller_id is
    # the partner's own value, when it has one (services/supplier_reseller.py).
    reseller_id_default: str | None = None
    reseller_id: str | None = None


class CheckOut(BaseModel):
    key: str
    step: str
    ok: bool


class PartnerStockRow(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    service_type: str
    total: int
    available: int
    in_use: int  # reserved, assigned, active, suspended
    gone: int  # faulty, terminated
    free_pool: int  # unallocated stock left at the supplier that could still be given


class ChildOut(BaseModel):
    id: uuid.UUID
    name: str
    type: TenantType
    status: TenantStatus
    code: str | None
    logo_url: str | None = None


class OnboardOut(BaseModel):
    key: str
    stage: str
    ok: bool
    required: bool  # needed before the partner can be activated
    target: str  # "step:<wizard step>" or "tab:<partner page tab>"


class StageOut(BaseModel):
    """One step of the partner's onboarding path, in order (see services.partners.stages)."""

    key: str
    ok: bool
    need: str  # required | shop (before the storefront) | optional
    target: str  # "step:<wizard step>" or "tab:<partner page tab>"
    locked: bool = False  # the storefront, until every required and shop step is done


def _stages(db: Session, t: Tenant, p: TenantProfile | None) -> list[StageOut]:
    return [
        StageOut(key=i.key, ok=i.ok, need=i.need, target=i.target, locked=i.locked)
        for i in partners.stages(db, t, p)
    ]


class PartnerRights(BaseModel):
    manage: bool
    modules: bool
    allocate: bool
    rates: bool = False


class PartnerDetail(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    parent_name: str | None
    depth: int
    type: TenantType
    name: str
    slug: str
    status: TenantStatus
    created_at: datetime
    path: list[PartnerCrumb]
    profile: PartnerProfile
    modules: list[ModuleAccess]
    suppliers: list[SupplierChoice]
    checklist: list[CheckOut]
    stock: list[PartnerStockRow]
    children: list[ChildOut]
    user_count: int
    api_key_count: int
    live_api_approved: bool
    rights: PartnerRights
    rate_card: RateCardBadge | None = None
    logo_url: str | None = None
    onboarding: list[OnboardOut] = Field(default_factory=list)
    stages: list[StageOut] = Field(default_factory=list)
    # Screens switched off for this account (by the account above) and, apart, those an
    # account further up switched off (they stay off whatever is set here).
    hidden_screens: list[str] = Field(default_factory=list)
    hidden_above: list[str] = Field(default_factory=list)


class ParentChoice(BaseModel):
    id: uuid.UUID
    name: str
    type: TenantType
    depth: int
    country_iso2: str | None
    currency: str | None
    logo_url: str | None = None


class BusinessLayer(BaseModel):
    key: Literal["top", "second", "third"]
    types: list[str]


class PartnerOptions(BaseModel):
    parents: list[ParentChoice]
    segments: list[str]
    # Business types by layer; "soon" ones are shown but can't be picked yet.
    business_layers: list[BusinessLayer] = []
    business_soon: list[str] = []
    not_for_resellers: list[str] = []
    billing_models: list[str]
    billing_types: list[str] = list(BILLING_TYPES)
    contact_roles: list[str]


class BasicsIn(BaseModel):
    parent_id: uuid.UUID | None = None  # creation only
    type: Literal["partner", "reseller"] = "partner"  # creation only
    # Business types in three layers (services/business_types.py). Left out: the old single
    # segment is used instead (older clients).
    business_types: list[str] | None = Field(default=None, max_length=10)
    segment: Segment | None = None
    # Taking Retail away closes the account's shop: 409 ["confirm_storefront_off"] until true.
    confirm_storefront_off: bool = False
    name: str = Field(min_length=2, max_length=200)
    code: str = Field(min_length=2, max_length=20)
    legal_name: str | None = Field(default=None, max_length=200)

    _clean = field_validator("legal_name", mode="before")(_blank)

    @field_validator("code", mode="before")
    @classmethod
    def _code(cls, v: Any) -> Any:
        return v.strip().upper().replace(" ", "_") if isinstance(v, str) else v


class MarketIn(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    markets: list[str] = Field(default_factory=list, max_length=300)
    currency: str = Field(min_length=3, max_length=3, pattern=r"^[A-Za-z]{3}$")
    timezone: str | None = Field(default=None, max_length=64)
    language: str | None = Field(default=None, max_length=10)

    _clean = field_validator("timezone", "language", mode="before")(_blank)


class CompanyIn(BaseModel):
    legal_name: str = Field(min_length=2, max_length=200)
    registration_number: str | None = Field(default=None, max_length=60)
    tax_id: str | None = Field(default=None, max_length=60)
    address_line1: str | None = Field(default=None, max_length=200)
    address_line2: str | None = Field(default=None, max_length=200)
    city: str | None = Field(default=None, max_length=100)
    state: str | None = Field(default=None, max_length=100)
    postal_code: str | None = Field(default=None, max_length=20)
    website: str | None = Field(default=None, max_length=255)
    email: EmailStr
    phone: str | None = Field(default=None, max_length=40)
    support_email: EmailStr | None = None
    support_phone: str | None = Field(default=None, max_length=40)

    _clean = field_validator(
        "registration_number",
        "tax_id",
        "address_line1",
        "address_line2",
        "city",
        "state",
        "postal_code",
        "website",
        "phone",
        "support_email",
        "support_phone",
        mode="before",
    )(_blank)

    @field_validator("website")
    @classmethod
    def _web(cls, v: str | None) -> str | None:
        """Shown as a link, so only a web address: a bare "acme.com" gets https://."""
        if v is None or v.lower().startswith(("https://", "http://")):
            return v
        if ":" in v.split("/", 1)[0].split(".", 1)[0]:
            raise ValueError("Web addresses start with https:// (or http://).")
        return f"https://{v}"


class CommercialIn(BaseModel):
    billing_model: Billing
    billing_type: BillingType = "usage"
    billing_email: EmailStr | None = None
    credit_limit: Decimal | None = Field(default=None, ge=0, max_digits=14, decimal_places=2)
    # Wallet billing: warn when the balance drops below this. Left out: the level it has.
    wallet_threshold: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)
    payment_terms_days: int | None = Field(default=None, ge=0, le=365)
    commission_pct: Decimal | None = Field(
        default=None, ge=0, le=100, max_digits=5, decimal_places=2
    )
    contract_start: date | None = None
    contract_end: date | None = None
    notes: str | None = Field(default=None, max_length=4000)

    _clean = field_validator(
        "billing_email",
        "notes",
        "credit_limit",
        "wallet_threshold",
        "commission_pct",
        "payment_terms_days",
        "contract_start",
        "contract_end",
        mode="before",
    )(_blank)


class ContactsIn(BaseModel):
    admin_email: EmailStr
    admin_name: str = Field(min_length=1, max_length=200)
    contacts: list[PartnerContact] = Field(default_factory=list, max_length=20)


class AccessIn(BaseModel):
    modules: dict[str, Level]
    parts: dict[str, bool] = Field(default_factory=dict)
    # Screens switched off for the account (and everything below it). Left out: unchanged.
    hidden_screens: list[str] | None = None


class SuppliersIn(BaseModel):
    supplier_ids: list[str] = Field(default_factory=list, max_length=500)
    # Taking a supplier away takes the partner's catalogues on it offline (and those of the
    # accounts below it): with any on sale, 409 ["confirm_offline", n] until confirmed.
    confirm_live: bool = False
    # The partner's own reseller id per supplier; empty or the same as above = none of its own.
    # Left out: unchanged. The supplier master is never changed.
    reseller_ids: dict[str, str | None] | None = None


class AllocateIn(BaseModel):
    supplier_id: str
    form_factor: Literal["esim", "psim"]
    service_type: Literal["F", "D"] | None = None
    quantity: int | None = Field(default=None, ge=1, le=100000)
    iccids: list[str] | None = Field(default=None, max_length=20000)
    apply: bool = False


class ReleaseIn(BaseModel):
    supplier_id: str | None = None
    form_factor: Literal["esim", "psim"] | None = None
    quantity: int | None = Field(default=None, ge=1, le=100000)
    iccids: list[str] | None = Field(default=None, max_length=20000)
    apply: bool = False


class StockResult(BaseModel):
    matched: int
    pool: int
    problems: list[str]
    applied: bool
    partner: PartnerDetail | None = None


class Activated(BaseModel):
    partner: PartnerDetail
    admin_email: str | None
    admin_temporary_password: str | None
    admin_emailed: bool


# --- helpers ---------------------------------------------------------------------------------


def _is_platform(db: Session, ctx: SessionContext) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    return t is not None and t.type is TenantType.PLATFORM


def _profile(db: Session, t: Tenant, *, create: bool = False) -> TenantProfile | None:
    p = db.get(TenantProfile, t.id)
    if p is None and create:
        code = re.sub(r"[^A-Z0-9_-]", "_", t.slug.upper())[:20]
        while db.scalar(select(TenantProfile.tenant_id).where(TenantProfile.code == code)):
            code = f"{code[:15]}_{uuid.uuid4().hex[:4].upper()}"
        p = TenantProfile(
            tenant_id=t.id,
            code=code,
            segment="travel",
            business_types=["travel", "retail"],
            markets=[],
            contacts=[],
            billing_model="prepaid",
            setup_step=len(partners.STEPS),
        )
        db.add(p)
        db.flush()
    return p


def _profile_out(p: TenantProfile | None) -> PartnerProfile:
    if p is None:
        return PartnerProfile(
            code=None,
            legal_name=None,
            segment=None,
            business_types=[],
            country_iso2=None,
            markets=[],
            currency=None,
            timezone=None,
            language=None,
            registration_number=None,
            tax_id=None,
            address_line1=None,
            address_line2=None,
            city=None,
            state=None,
            postal_code=None,
            website=None,
            email=None,
            phone=None,
            support_email=None,
            support_phone=None,
            billing_model="prepaid",
            billing_email=None,
            credit_limit=None,
            payment_terms_days=None,
            commission_pct=None,
            contract_start=None,
            contract_end=None,
            contacts=[],
            admin_email=None,
            admin_name=None,
            notes=None,
            setup_step=len(partners.STEPS),
            activated_at=None,
        )
    return PartnerProfile(
        code=p.code,
        legal_name=p.legal_name,
        segment=p.segment,
        business_types=btypes.types_of(p),
        country_iso2=p.country_iso2,
        markets=list(p.markets or []),
        currency=p.currency,
        timezone=p.timezone,
        language=p.language,
        registration_number=p.registration_number,
        tax_id=p.tax_id,
        address_line1=p.address_line1,
        address_line2=p.address_line2,
        city=p.city,
        state=p.state,
        postal_code=p.postal_code,
        website=p.website,
        email=p.email,
        phone=p.phone,
        support_email=p.support_email,
        support_phone=p.support_phone,
        billing_model=p.billing_model,
        billing_type=p.billing_type or "usage",
        billing_email=p.billing_email,
        credit_limit=float(p.credit_limit) if p.credit_limit is not None else None,
        payment_terms_days=p.payment_terms_days,
        commission_pct=float(p.commission_pct) if p.commission_pct is not None else None,
        contract_start=p.contract_start,
        contract_end=p.contract_end,
        contacts=[PartnerContact.model_validate(c) for c in p.contacts or []],
        admin_email=p.admin_email,
        admin_name=p.admin_name,
        notes=p.notes,
        setup_step=p.setup_step,
        activated_at=p.activated_at,
        home_view=p.home_view if p.home_view in ("simple", "cockpit") else "full",
        home_view_locked=bool(p.home_view_locked),
    )


def _depth(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> int:
    return (
        db.scalar(
            select(TenantTree.depth).where(
                TenantTree.ancestor_id == ctx.user.tenant_id, TenantTree.descendant_id == tenant_id
            )
        )
        or 0
    )


IN_USE = ("reserved", "assigned", "active", "suspended")


def _stock(db: Session, t: Tenant) -> list[PartnerStockRow]:
    rows = db.execute(
        select(
            SimCard.supplier_id,
            SimCard.form_factor,
            SimCard.service_type,
            SimCard.status,
            func.count(),
        )
        .where(SimCard.partner_id == t.id)
        .group_by(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type, SimCard.status)
    ).all()
    assigned = partners.assigned_supplier_ids(db, t.id)
    pool = db.execute(
        select(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type, func.count())
        .where(
            SimCard.supplier_id.in_(assigned or {""}),
            SimCard.status == "available",
            SimCard.partner_id.is_(None),
            SimCard.tenant_id.is_(None),
        )
        .group_by(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type)
    ).all()
    names = {s.id: s.name for s in db.scalars(select(Supplier))}
    out: dict[tuple[str, str, str], PartnerStockRow] = {}

    def row(sid: str, ff: str, st: str) -> PartnerStockRow:
        key = (sid, ff, st)
        if key not in out:
            out[key] = PartnerStockRow(
                supplier_id=sid,
                supplier_name=names.get(sid, sid),
                form_factor=ff,
                service_type=st,
                total=0,
                available=0,
                in_use=0,
                gone=0,
                free_pool=0,
            )
        return out[key]

    for sid, ff, st, stat, n in rows:
        r = row(sid, ff, st)
        r.total += n
        if stat == "available":
            r.available += n
        elif stat in IN_USE:
            r.in_use += n
        else:
            r.gone += n
    for sid, ff, st, n in pool:
        row(sid, ff, st).free_pool += n
    return sorted(out.values(), key=lambda r: (r.supplier_name, r.form_factor, r.service_type))


def _detail(db: Session, ctx: SessionContext, t: Tenant) -> PartnerDetail:
    p = db.get(TenantProfile, t.id)
    chain = [t.id, *ancestor_ids(db, t.id)]
    crumbs = []
    for tid in reversed(chain):
        if can_access(db, ctx.user.tenant_id, tid):
            row = db.get(Tenant, tid)
            assert row is not None
            crumbs.append(PartnerCrumb(id=row.id, name=row.name))
    parent = db.get(Tenant, t.parent_id) if t.parent_id else None
    below = t.id != ctx.user.tenant_id
    lv = partners.levels(db, t.id)
    cap = partners.ceiling(db, t) if t.type is not TenantType.PLATFORM else lv
    on_parts = partners.parts(db, t.id)
    part_cap = partners.parts_ceiling(db, t) if t.type is not TenantType.PLATFORM else on_parts
    modules = [
        ModuleAccess(
            key=m.key,
            name=m.name,
            description=m.description,
            is_core=m.is_core,
            available=m.key in catalog.AVAILABLE_MODULES
            and (t.type is not TenantType.RESELLER or m.key in resellers.RESELLER_MODULES),
            level=lv.get(m.key, "off"),
            ceiling=cap.get(m.key, "off"),
            parts=[
                ModulePart(
                    key=sm.key,
                    name=sm.name,
                    description=sm.description,
                    on=on_parts.get(sm.key, False),
                    allowed=part_cap.get(sm.key, False),
                )
                for sm in catalog.SUBMODULES
                if sm.module_key == m.key
            ],
        )
        for m in sorted(catalog.MODULES, key=lambda m: m.sort_order)
    ]
    assigned = partners.assigned_supplier_ids(db, t.id)
    # Looking at your own account you see the suppliers you were given, not the full list the
    # account above you could choose from.
    choices = partners.available_suppliers(db, parent) if parent and below else []
    choice_ids = {s.id for s in choices}
    extra = [
        s
        for s in db.scalars(select(Supplier).where(Supplier.id.in_(assigned or {""})))
        if s.id not in choice_ids
    ]
    parent_ids = {s.parent_id for s in [*choices, *extra] if s.parent_id}
    parents = {
        x.id: x.name
        for x in db.scalars(select(Supplier).where(Supplier.id.in_(parent_ids or {""})))
    }
    listed = [*choices, *extra]
    rid_default = supplier_reseller.inherited(db, t, {s.id for s in listed})
    rid_own = supplier_reseller.own(db, t.id)
    suppliers = [
        SupplierChoice(
            id=s.id,
            code=s.code,
            name=s.name,
            country_iso2=s.country_iso2,
            sim_types=list(s.sim_types or []),
            plan_types=supplier_svc.plan_types(s),
            status=s.status,
            assigned=s.id in assigned,
            kind=s.kind,
            parent_id=s.parent_id,
            parent_name=parents.get(s.parent_id) if s.parent_id else None,
            countries=sum(1 for c in s.coverage if c.is_active),
            reseller_id_default=rid_default.get(s.id),
            reseller_id=rid_own.get(s.id),
        )
        for s in listed
    ]
    children = [
        ChildOut(
            id=c.id,
            name=c.name,
            type=c.type,
            status=c.status,
            code=db.scalar(select(TenantProfile.code).where(TenantProfile.tenant_id == c.id)),
            logo_url=media_url(c.logo_file),
        )
        for c in db.scalars(
            select(Tenant)
            .where(Tenant.parent_id == t.id, limit_clause(db, ctx.user.tenant_id, Tenant.id))
            .order_by(Tenant.name)
        )
    ]
    platform = _is_platform(db, ctx)
    return PartnerDetail(
        id=t.id,
        parent_id=t.parent_id,
        parent_name=parent.name
        if parent and can_access(db, ctx.user.tenant_id, parent.id)
        else None,
        depth=_depth(db, ctx, t.id),
        type=t.type,
        name=t.name,
        slug=t.slug,
        status=t.status,
        created_at=t.created_at,
        path=crumbs,
        hidden_screens=(p.hidden_screens or []) if p else [],
        hidden_above=sorted(screens.hidden_for_account(db, t.parent_id)) if t.parent_id else [],
        # The account above's internal notes about you stay with it.
        profile=_profile_out(p).model_copy(
            update={
                "wallet_threshold": wallets.threshold_of(db, t.id),
                "wallet_currency": wallets.currency_of(db, t),
            }
            | ({} if below else {"notes": None})
        ),
        modules=modules,
        suppliers=suppliers,
        checklist=[CheckOut(key=c.key, step=c.step, ok=c.ok) for c in partners.checklist(db, t, p)],
        stock=_stock(db, t) if platform else [],
        children=children,
        user_count=db.scalar(select(func.count()).where(User.tenant_id == t.id)) or 0,
        api_key_count=db.scalar(select(func.count()).where(ApiCredential.tenant_id == t.id)) or 0,
        live_api_approved=t.live_api_approved_at is not None,
        rights=PartnerRights(
            manage=below and "tenants.manage" in ctx.permissions,
            modules=below and "modules.manage" in ctx.permissions,
            allocate=below and platform and "inventory.manage" in ctx.permissions,
            rates=below and "tenants.rates" in ctx.permissions,
        ),
        rate_card=_badge(partner_rates.active_card(db, t.id)) if below else None,
        logo_url=media_url(t.logo_file),
        onboarding=[
            OnboardOut(key=i.key, stage=i.stage, ok=i.ok, required=i.required, target=i.target)
            for i in partners.onboarding(db, t, p)
        ]
        if below
        else [],
        stages=_stages(db, t, p) if below else [],
    )


def _badge(c: PartnerRateCard | None) -> RateCardBadge | None:
    if c is None:
        return None
    return RateCardBadge(id=c.id, version=c.version, name=c.name, currency=c.currency,
                         lines=len(c.lines), activated_at=c.activated_at)  # fmt: skip


def _bump(p: TenantProfile, step: str) -> None:
    p.setup_step = max(p.setup_step, partners.STEPS.index(step) + 2)
    p.setup_step = min(p.setup_step, len(partners.STEPS))


def _editable(
    db: Session, ctx: SessionContext, tenant_id: uuid.UUID
) -> tuple[Tenant, TenantProfile]:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    p = _profile(db, t, create=True)
    assert p is not None
    return t, p


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _business_types(form: BasicsIn, *, reseller: bool) -> list[str]:
    try:
        if form.business_types is not None:
            return btypes.clean(form.business_types, reseller=reseller)
        if form.segment is None:
            raise btypes.BusinessTypeError("Pick the partner's business types.")
        return btypes.from_segment(form.segment, has_shop=form.segment == "retail",
                                   reseller=reseller)  # fmt: skip
    except btypes.BusinessTypeError as exc:
        raise _bad(str(exc)) from None


def _record(
    db: Session,
    meta: Any,
    ctx: SessionContext,
    t: Tenant,
    action: str,
    after: dict[str, Any] | None = None,
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=t.id,
        entity_type="tenant",
        entity_id=str(t.id),
        after=after,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
    )


# --- endpoints -------------------------------------------------------------------------------


@router.get("/options", response_model=PartnerOptions)
def options(db: DbDep, ctx: ViewCtx) -> PartnerOptions:
    rows = db.execute(
        select(Tenant, TenantTree.depth)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(TenantTree.ancestor_id == ctx.user.tenant_id, Tenant.type != TenantType.RESELLER)
        .where(limit_clause(db, ctx.user.tenant_id, Tenant.id))
        .order_by(TenantTree.depth, Tenant.name)
    ).all()
    parents = []
    for t, d in rows:
        if not tenants.module_enabled(db, t.id, "tenants"):
            continue
        p = db.get(TenantProfile, t.id)
        parents.append(
            ParentChoice(
                id=t.id,
                name=t.name,
                type=t.type,
                depth=d,
                country_iso2=p.country_iso2 if p else None,
                currency=p.currency if p else None,
                logo_url=media_url(t.logo_file),
            )
        )
    return PartnerOptions(
        parents=parents,
        segments=list(SEGMENTS),
        business_layers=[BusinessLayer(key=k, types=list(v)) for k, v in btypes.LAYERS.items()],
        business_soon=list(btypes.SOON),
        not_for_resellers=list(btypes.NOT_FOR_RESELLERS),
        billing_models=list(BILLING_MODELS),
        billing_types=list(BILLING_TYPES),
        contact_roles=list(CONTACT_ROLES),
    )


@router.get("", response_model=PartnerList)
def list_partners(db: DbDep, ctx: ViewCtx) -> PartnerList:
    """The caller's own account and everything below it, in tree order, with KPIs."""
    rows = db.execute(
        select(Tenant, TenantTree.depth)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(TenantTree.ancestor_id == ctx.user.tenant_id)
        .where(limit_clause(db, ctx.user.tenant_id, Tenant.id))
        .order_by(TenantTree.depth, Tenant.name)
    ).all()
    ids = [t.id for t, _ in rows]
    profiles = {
        p.tenant_id: p
        for p in db.scalars(select(TenantProfile).where(TenantProfile.tenant_id.in_(ids)))
    }
    children = dict(
        db.execute(
            select(Tenant.parent_id, func.count())
            .where(Tenant.parent_id.in_(ids))
            .group_by(Tenant.parent_id)
        )
        .tuples()
        .all()
    )
    users = dict(
        db.execute(
            select(User.tenant_id, func.count())
            .where(User.tenant_id.in_(ids))
            .group_by(User.tenant_id)
        )
        .tuples()
        .all()
    )
    sims = dict(
        db.execute(
            select(SimCard.partner_id, func.count())
            .where(SimCard.partner_id.in_(ids))
            .group_by(SimCard.partner_id)
        )
        .tuples()
        .all()
    )
    mods = dict(
        db.execute(
            select(TenantModule.tenant_id, func.count())
            .where(TenantModule.tenant_id.in_(ids), TenantModule.enabled.is_(True))
            .group_by(TenantModule.tenant_id)
        )
        .tuples()
        .all()
    )
    cards = partner_rates.active_cards(db, [t.id for t, d in rows if d > 0])
    figs = figures(db, [t.id for t, d in rows if d > 0])
    items = []
    for t, d in rows:
        p = profiles.get(t.id)
        steps = partners.onboarding(db, t, p) if d > 0 else []
        items.append(
            PartnerRow(
                id=t.id,
                parent_id=t.parent_id,
                depth=d,
                type=t.type,
                name=t.name,
                code=p.code if p else None,
                segment=p.segment if p else None,
                business_types=btypes.types_of(p),
                country_iso2=p.country_iso2 if p else None,
                currency=p.currency if p else None,
                status=t.status,
                setup_step=p.setup_step if p else len(partners.STEPS),
                children=children.get(t.id, 0),
                users=users.get(t.id, 0),
                sims=sims.get(t.id, 0),
                modules_on=mods.get(t.id, 0),
                created_at=t.created_at,
                rate_card=_badge(cards.get(t.id)),
                logo_url=media_url(t.logo_file),
                onboarding_done=sum(1 for i in steps if i.ok),
                onboarding_total=len(steps),
                stages=_stages(db, t, p) if d > 0 else [],
                figures=figs.get(t.id) or PartnerFigures(),
            )
        )
    below = [i for i in items if i.depth > 0]
    parent_type = {i.id: i.type for i in items}
    kpis = PartnerKpis(
        partners=len(
            [
                i
                for i in below
                if i.type is TenantType.PARTNER
                and i.parent_id is not None
                and parent_type.get(i.parent_id) is not TenantType.PARTNER
            ]
        ),
        sub_partners=len(
            [
                i
                for i in below
                if i.type is TenantType.PARTNER
                and i.parent_id is not None
                and parent_type.get(i.parent_id) is TenantType.PARTNER
            ]
        ),
        resellers=sum(1 for i in below if i.type is TenantType.RESELLER),
        onboarding=sum(1 for i in below if i.status is TenantStatus.ONBOARDING),
        suspended=sum(1 for i in below if i.status is TenantStatus.SUSPENDED),
        countries=len({i.country_iso2 for i in below if i.country_iso2}),
        sims=sum(i.sims for i in below),
        no_rate_card=sum(1 for i in below if i.rate_card is None),
    )
    return PartnerList(items=items, kpis=kpis)


@router.post("", response_model=PartnerDetail, status_code=status.HTTP_201_CREATED)
def start_partner(form: BasicsIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> PartnerDetail:
    """Step 1: create the account in onboarding status. Nobody can sign in to it yet."""
    if form.type == "reseller":
        # Partners and resellers play different roles: resellers are made on the Resellers page.
        raise _bad("Add resellers from Partners > Resellers.")
    parent = tenant_in_scope(db, ctx, form.parent_id)
    types = _business_types(form, reseller=False)
    if parent.status is TenantStatus.SUSPENDED:
        raise _bad("The account above is suspended.")
    if not tenants.module_enabled(db, parent.id, "tenants"):
        raise _bad("This account cannot have partners or resellers below it.")
    if not _CODE.match(form.code):
        raise _bad("Code: 2 to 20 capital letters, digits, - or _.")
    if db.scalar(select(TenantProfile.tenant_id).where(TenantProfile.code == form.code)):
        raise HTTPException(status.HTTP_409_CONFLICT, ["That partner code is already used."])
    slug = form.code.lower().replace("_", "-").strip("-")
    if db.scalar(select(Tenant.id).where(Tenant.slug == slug)) is not None:
        slug = f"{slug}-{uuid.uuid4().hex[:4]}"
    try:
        child = tenants.create_child(
            db, parent=parent, type=TenantType(form.type), name=form.name.strip(), slug=slug
        )
    except (TenantRuleError, tenants.ModuleRuleError) as exc:
        db.rollback()
        raise _bad(str(exc)) from None
    partner_access.after_create(db, ctx.user, child)  # a limited user keeps their new partner
    child.status = TenantStatus.ONBOARDING
    pp = db.get(TenantProfile, parent.id)
    db.add(
        TenantProfile(
            tenant_id=child.id,
            code=form.code,
            legal_name=form.legal_name,
            segment=btypes.segment_of(types),
            business_types=types,
            # Start from the parent's country and currency: partners mostly sell where it does.
            country_iso2=pp.country_iso2 if pp else None,
            currency=pp.currency if pp else None,
            timezone=pp.timezone if pp else None,
            language=pp.language if pp else None,
            markets=[],
            contacts=[],
            billing_model="prepaid",
            setup_step=2,
        )
    )
    db.flush()
    mvno.sync_module(db, child, [], types)
    _record(
        db,
        meta,
        ctx,
        child,
        "partner.onboarding_started",
        {
            "name": child.name,
            "code": form.code,
            "type": child.type.value,
            "parent_id": str(parent.id),
            "business_types": types,
        },
    )
    return _detail(db, ctx, child)


@router.get("/{tenant_id}", response_model=PartnerDetail)
def get_partner(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> PartnerDetail:
    return _detail(db, ctx, tenant_in_scope(db, ctx, tenant_id))


@router.put("/{tenant_id}/basics", response_model=PartnerDetail)
def save_basics(
    tenant_id: uuid.UUID, form: BasicsIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t, p = _editable(db, ctx, tenant_id)
    if not _CODE.match(form.code):
        raise _bad("Code: 2 to 20 capital letters, digits, - or _.")
    if form.code != p.code and db.scalar(
        select(TenantProfile.tenant_id).where(TenantProfile.code == form.code)
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, ["That partner code is already used."])
    types = _business_types(form, reseller=t.type is TenantType.RESELLER)
    was = btypes.types_of(p)
    shop = db.get(Storefront, t.id)
    closing = "retail" in was and "retail" not in types and shop is not None and shop.enabled
    if closing and not form.confirm_storefront_off:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_storefront_off"])
    t.name, p.code = form.name.strip(), form.code
    try:
        mvno.sync_module(db, t, was, types)
    except mvno.MvnoError as exc:
        db.rollback()
        raise _bad(str(exc)) from None
    p.business_types, p.segment = types, btypes.segment_of(types)
    if form.legal_name is not None:
        p.legal_name = form.legal_name
    if closing and shop is not None:
        shop.enabled = False
        shop.updated_by = ctx.user.email
        _record(db, meta, ctx, t, "storefront.close", {"reason": "retail_removed"})
    _bump(p, "basics")
    _record(db, meta, ctx, t, "partner.updated",
            {"step": "basics", "business_types": types, "previous": was})  # fmt: skip
    db.flush()
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/market", response_model=PartnerDetail)
def save_market(
    tenant_id: uuid.UUID, form: MarketIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t, p = _editable(db, ctx, tenant_id)
    iso = form.country_iso2.upper()
    known = set(db.scalars(select(GeoCountry.iso2)))
    markets = list(dict.fromkeys(m.upper() for m in form.markets))
    if iso not in known or ((bad := [m for m in markets if m not in known]) and bad):
        raise _bad("Unknown country.")
    p.country_iso2, p.markets, p.currency = iso, markets, form.currency.upper()
    p.timezone, p.language = form.timezone, form.language
    _bump(p, "market")
    _record(
        db,
        meta,
        ctx,
        t,
        "partner.updated",
        {"step": "market", "country": iso, "currency": p.currency},
    )
    db.flush()
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/company", response_model=PartnerDetail)
def save_company(
    tenant_id: uuid.UUID, form: CompanyIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t, p = _editable(db, ctx, tenant_id)
    for k, v in form.model_dump().items():
        setattr(p, k, str(v) if k in ("email", "support_email") and v else v)
    _bump(p, "company")
    _record(db, meta, ctx, t, "partner.updated", {"step": "company"})
    db.flush()
    return _detail(db, ctx, t)


def _open_wallet(db: Session, ctx: SessionContext, t: Tenant) -> None:
    """An account put on wallet billing gets its wallet, and the Payments and billing module so
    its people can see the wallet (when the account above has the module)."""
    wallets.ensure(db, t.id, ctx.user.email)
    if not tenants.module_enabled(db, t.id, "billing"):
        with contextlib.suppress(tenants.ModuleRuleError):
            tenants.set_module(db, t, "billing", True)


@router.put("/{tenant_id}/commercial", response_model=PartnerDetail)
def save_commercial(
    tenant_id: uuid.UUID, form: CommercialIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t, p = _editable(db, ctx, tenant_id)
    if form.contract_start and form.contract_end and form.contract_end < form.contract_start:
        raise _bad("The contract can't end before it starts.")
    if form.billing_model == "postpaid" and not form.payment_terms_days:
        raise _bad("Postpaid partners need payment terms (days).")
    if form.billing_model == "wallet" and not (
        form.wallet_threshold or wallets.threshold_of(db, t.id)
    ):
        raise _bad("Set the wallet's warning limit: the balance to warn at.")
    was = p.billing_model
    for k, v in form.model_dump(exclude={"wallet_threshold"}).items():
        setattr(p, k, str(v) if k == "billing_email" and v else v)
    # Only postpaid buys on credit: a credit limit means nothing for prepaid or wallet billing.
    if p.billing_model != "postpaid":
        p.credit_limit = None
    if p.billing_model == "wallet":
        _open_wallet(db, ctx, t)
        if form.wallet_threshold:
            wallets.set_threshold(db, t.id, form.wallet_threshold, ctx.user.email)
        if was != "wallet":
            _record(db, meta, ctx, t, "wallet.billing_on", {"previous": was})
    _bump(p, "commercial")
    _record(
        db,
        meta,
        ctx,
        t,
        "partner.updated",
        {"step": "commercial", "billing_model": p.billing_model, "billing_type": p.billing_type}
        | ({"wallet_threshold": float(form.wallet_threshold)} if form.wallet_threshold else {}),
    )
    db.flush()
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/contacts", response_model=PartnerDetail)
def save_contacts(
    tenant_id: uuid.UUID, form: ContactsIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t, p = _editable(db, ctx, tenant_id)
    email = str(form.admin_email).strip().lower()
    taken = db.scalar(
        select(User.tenant_id).where(func.lower(User.email) == email, User.login_user_id.is_(None))
    )
    if taken is not None and taken != t.id:
        raise _bad("A user with this email already exists.")
    p.admin_email, p.admin_name = email, form.admin_name.strip()
    p.contacts = [c.model_dump(mode="json") for c in form.contacts]
    _bump(p, "contacts")
    _record(db, meta, ctx, t, "partner.updated", {"step": "contacts", "admin_email": email})
    db.flush()
    return _detail(db, ctx, t)


@router.put("/{tenant_id}/access", response_model=PartnerDetail)
def save_access(
    tenant_id: uuid.UUID, form: AccessIn, db: DbDep, meta: MetaDep, ctx: ModulesCtx
) -> PartnerDetail:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    try:
        changed = partners.set_levels(db, t, dict(form.modules), dict(form.parts))
    except partners.PartnerRuleError as exc:
        raise _bad(str(exc)) from None
    p = _profile(db, t, create=True)
    assert p is not None
    if form.hidden_screens is not None:
        hidden = screens.clean(db, form.hidden_screens)
        if (p.hidden_screens or None) != hidden:
            changed["screens"] = (
                ", ".join(p.hidden_screens or []) or "none",
                ", ".join(hidden or []) or "none",
            )
            p.hidden_screens = hidden
    _bump(p, "access")
    if changed:
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.access_changed",
            {k: f"{a} -> {b}" for k, (a, b) in changed.items()},
        )
    db.flush()
    return _detail(db, ctx, t)


class HomeViewIn(BaseModel):
    home_view: Literal["full", "simple", "cockpit"]
    # True: its people stay on this view (My appearance can't switch it).
    locked: bool = False


@router.put("/{tenant_id}/home-view", response_model=PartnerDetail)
def save_home_view(
    tenant_id: uuid.UUID, form: HomeViewIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    """The screen a partner's people land on when they sign in: the full menu, or the simple
    view (big tiles for the modules they can use) or the cockpit (one screen, no scrolling).
    Set by an account above it."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    p = _profile(db, t, create=True)
    assert p is not None
    before = (p.home_view, bool(p.home_view_locked))
    p.home_view, p.home_view_locked = form.home_view, form.locked
    if before != (form.home_view, form.locked):
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.updated",
            {"step": "home_view", "home_view": form.home_view, "locked": form.locked},
        )
    db.flush()
    return _detail(db, ctx, t)


@router.post("/{tenant_id}/suppliers/impact", response_model=supplier_offline.OfflineImpact)
def suppliers_impact(
    tenant_id: uuid.UUID, form: SuppliersIn, db: DbDep, ctx: ManageCtx
) -> supplier_offline.OfflineImpact:
    """What saving this supplier list takes offline: the catalogues on sale on the suppliers it
    leaves out, for the partner and the accounts below it. Changes nothing."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    removed = partners.assigned_supplier_ids(db, t.id) - set(form.supplier_ids)
    return supplier_offline.impact(db, removed, partners.descendants(db, t.id))


@router.put("/{tenant_id}/suppliers", response_model=PartnerDetail)
def save_suppliers(
    tenant_id: uuid.UUID, form: SuppliersIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> PartnerDetail:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    removed_now = partners.assigned_supplier_ids(db, t.id) - set(form.supplier_ids)
    if removed_now:
        supplier_offline.enforce(
            db, removed_now, partners.descendants(db, t.id), form.confirm_live, meta=meta,
            actor_id=ctx.user.id, actor_email=ctx.user.email, reason="supplier_removed",
        )  # fmt: skip
    try:
        added, removed = partners.set_suppliers(db, t, form.supplier_ids, ctx.user.id)
    except partners.PartnerRuleError as exc:
        raise _bad(str(exc)) from None
    rid_changes: dict[str, tuple[str | None, str | None]] = {}
    if form.reseller_ids:
        try:
            rid_changes = supplier_reseller.save(db, t, form.reseller_ids)
        except supplier_reseller.ResellerIdError as exc:
            raise _bad(str(exc)) from None
    p = _profile(db, t, create=True)
    assert p is not None
    _bump(p, "suppliers")
    if rid_changes:
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.reseller_ids_changed",
            {sid: {"before": b, "after": a} for sid, (b, a) in sorted(rid_changes.items())},
        )
    if added or removed:
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.suppliers_changed",
            {"added": sorted(added), "removed": sorted(removed)},
        )
    db.flush()
    return _detail(db, ctx, t)


@router.post("/{tenant_id}/steps/rates", response_model=PartnerDetail)
def rates_step_done(tenant_id: uuid.UUID, db: DbDep, ctx: ManageCtx) -> PartnerDetail:
    """Move on from the rate card step (the card itself is built on its own pages)."""
    t, p = _editable(db, ctx, tenant_id)
    if not partners.has_rate_card(db, t.id):
        raise _bad("Activate a rate card for this partner first.")
    _bump(p, "rates")
    db.flush()
    return _detail(db, ctx, t)


@router.post("/{tenant_id}/activate", response_model=Activated)
def activate(
    tenant_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> Activated:
    """Finish onboarding: check every step, create and email the first admin, open access."""
    t, p = _editable(db, ctx, tenant_id)
    if t.status is not TenantStatus.ONBOARDING:
        raise HTTPException(status.HTTP_409_CONFLICT, ["This partner is already active."])
    missing = [c.key for c in partners.checklist(db, t, p) if not c.ok]
    if missing:
        raise _bad(f"Not ready yet: {', '.join(missing)}.")
    password = email = None
    name = ""
    if p.admin_email and db.scalar(select(User.id).where(User.tenant_id == t.id)) is None:
        role = iam.default_admin_role(db, t)
        try:
            user, password = iam.create_user(
                db,
                tenant=t,
                email=p.admin_email,
                full_name=p.admin_name or p.admin_email.split("@")[0],
                role_ids=[role.id] if role else [],
                granter_permissions=ctx.grantable,
            )
        except iam.IamRuleError as exc:
            db.rollback()
            raise _bad(str(exc)) from None
        email, name = user.email, user.full_name
    t.status = TenantStatus.ACTIVE
    p.activated_at, p.activated_by = utcnow(), ctx.user.id
    p.setup_step = len(partners.STEPS)
    _record(db, meta, ctx, t, "partner.activated", {"admin_email": email})
    db.flush()
    emailed = False
    if email and password:
        emailed = mailer.send(
            t.id,
            "welcome_user",
            [(email, name)],
            {"temporary_password": password, "invited_by": ctx.user.email},
        )
    return Activated(
        partner=_detail(db, ctx, t),
        admin_email=email,
        admin_temporary_password=password,
        admin_emailed=emailed,
    )


@router.post("/{tenant_id}/logo", response_model=PartnerDetail)
def upload_logo(
    tenant_id: uuid.UUID,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
) -> PartnerDetail:
    """Set the partner's logo (PNG, JPG or WebP).

    Unless the partner has set its own logo under Branding, this becomes the logo of its admin
    and sign-in page too. Logos it only copied from the account above (also an older logo of the
    account above, and the dark-theme logo) make way, so the partner's own logo shows everywhere.
    """
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        name = save_image(settings, data, allow_ico=False)
    except MediaError as exc:
        raise _bad(str(exc)) from None
    b = db.get(Branding, t.id)
    if b is not None and (
        b.logo_file in (None, t.logo_file) or not branding_images.is_own(db, b, "logo_file")
    ):
        old = b.logo_file
        b.logo_file = name
        branding_images.hand_down(db, t.id, "logo_file", old, name)
        # A dark-theme logo copied from above would show on dark themes: drop it.
        if b.logo_dark_file is not None and not branding_images.is_own(db, b, "logo_dark_file"):
            old_dark = b.logo_dark_file
            b.logo_dark_file = None
            branding_images.hand_down(db, t.id, "logo_dark_file", old_dark, None)
    t.logo_file = name
    _record(db, meta, ctx, t, "partner.logo_changed", {"logo": name})
    db.flush()
    return _detail(db, ctx, t)


@router.delete("/{tenant_id}/logo", response_model=PartnerDetail)
def remove_logo(tenant_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> PartnerDetail:
    """Take the logo off: the partner's initials are shown instead. Its sign-in page keeps
    whatever logo it has (change that under Branding)."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if t.logo_file is not None:
        t.logo_file = None
        _record(db, meta, ctx, t, "partner.logo_removed")
        db.flush()
    return _detail(db, ctx, t)


@router.delete("/{tenant_id}", status_code=status.HTTP_204_NO_CONTENT)
def discard(tenant_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    """Throw away a partner that is still being onboarded (nothing below it, no users, no SIMs)."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if t.status is not TenantStatus.ONBOARDING:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["Only a partner still being set up can be discarded. Suspend it instead."],
        )
    if db.scalar(select(Tenant.id).where(Tenant.parent_id == t.id).limit(1)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["It has accounts below it."])
    if db.scalar(select(User.id).where(User.tenant_id == t.id).limit(1)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["It already has users."])
    if db.scalar(select(SimCard.id).where(SimCard.partner_id == t.id).limit(1)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["Take its SIM stock back first."])
    _record(db, meta, ctx, t, "partner.discarded", {"name": t.name})
    for model in (TenantProfile, TenantSupplier, TenantModule, Branding):
        db.execute(delete(model).where(model.tenant_id == t.id))
    db.execute(delete(TenantTree).where(TenantTree.descendant_id == t.id))
    db.delete(t)
    db.flush()


def _stock_partner(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    if not _is_platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return tenant_in_scope(db, ctx, tenant_id, below_only=True)


@router.post("/{tenant_id}/stock/allocate", response_model=StockResult)
def allocate(
    tenant_id: uuid.UUID, form: AllocateIn, db: DbDep, meta: MetaDep, ctx: StockCtx
) -> StockResult:
    """Give a partner SIMs from a supplier's free stock (apply=false only counts)."""
    t = _stock_partner(db, ctx, tenant_id)
    iccids = [re.sub(r"\D", "", x) for x in form.iccids or [] if re.sub(r"\D", "", x)]
    try:
        n, pool, problems = partners.allocate(
            db,
            t,
            supplier_id=form.supplier_id,
            form_factor=form.form_factor,
            service_type=form.service_type,
            quantity=form.quantity,
            iccids=iccids or None,
            apply=form.apply,
            actor=ctx.user.email,
        )
    except partners.PartnerRuleError as exc:
        raise _bad(str(exc)) from None
    if form.apply and n:
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.stock_allocated",
            {"supplier_id": form.supplier_id, "form_factor": form.form_factor, "count": n},
        )
    return StockResult(
        matched=n,
        pool=pool,
        problems=problems[:50],
        applied=form.apply and n > 0,
        partner=_detail(db, ctx, t) if form.apply else None,
    )


@router.post("/{tenant_id}/stock/release", response_model=StockResult)
def release(
    tenant_id: uuid.UUID, form: ReleaseIn, db: DbDep, meta: MetaDep, ctx: StockCtx
) -> StockResult:
    """Take SIMs back from a partner while they are still in stock (apply=false only counts)."""
    t = _stock_partner(db, ctx, tenant_id)
    iccids = [re.sub(r"\D", "", x) for x in form.iccids or [] if re.sub(r"\D", "", x)]
    try:
        n, held, problems = partners.release(
            db,
            t,
            supplier_id=form.supplier_id,
            form_factor=form.form_factor,
            quantity=form.quantity,
            iccids=iccids or None,
            apply=form.apply,
            actor=ctx.user.email,
        )
    except partners.PartnerRuleError as exc:
        raise _bad(str(exc)) from None
    if form.apply and n:
        _record(
            db,
            meta,
            ctx,
            t,
            "partner.stock_released",
            {"supplier_id": form.supplier_id, "count": n},
        )
    return StockResult(
        matched=n,
        pool=held,
        problems=problems[:50],
        applied=form.apply and n > 0,
        partner=_detail(db, ctx, t) if form.apply else None,
    )
