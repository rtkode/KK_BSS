"""Suppliers & Inventory > SIM service providers (S2P).

An S2P is set up with its details and contract, then one or more profiles. A profile picks the
suppliers whose networks its SIMs use and gives each supplier its countries (on the map); a
country can only have one supplier in a profile. Each SIM of the profile carries one ICCID per
supplier, in the order the suppliers are listed (slot 1, 2, ...). See app/models/s2p.py.

Viewing needs suppliers.view; changes need suppliers.manage. Only the platform's own users see
any of it.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator
from sqlalchemy import delete, func, select

from app.core.deps import DbDep, MetaDep, SessionContext
from app.models import (
    GeoCountry,
    S2PProfileCountry,
    S2PProfileSupplier,
    SimCard,
    Supplier,
    SupplierContact,
    SupplierCountry,
    SupplierRateCard,
    TenantSupplier,
)
from app.models.base import utcnow
from app.models.s2p import MAX_SUPPLIERS, PROFILE, S2P, S2P_KINDS
from app.models.supplier import new_id
from app.modules.suppliers.router import CODE, CURRENCY, ManageCtx, ViewCtx, _blank, _phone
from app.services import audit, supplier_offline
from app.services import suppliers as supplier_svc

router = APIRouter(prefix="/s2p", tags=["sim service providers"])

SERVICES = ("data", "voice", "sms")
SIM_TYPES = ("esim", "psim")
BILLING = ("prepaid", "postpaid", "wallet")
STATUSES = ("draft", "active", "suspended", "inactive")


# ---------------------------------------------------------------- shapes


class S2PForm(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    code: str = Field(min_length=1, max_length=14)
    legal_name: str | None = Field(default=None, max_length=200)
    country_iso2: str | None = None
    website: str | None = Field(default=None, max_length=255)
    email: EmailStr | None = None
    phone: str | None = Field(default=None, max_length=40)
    contact_name: str | None = Field(default=None, max_length=120)
    services: list[str] = Field(default_factory=lambda: ["data"])
    # Data-only plans, full-service plans or both. Left out: read from services.
    plan_types: list[str] | None = None
    sim_types: list[str] = Field(default_factory=lambda: ["esim"])
    currency: str | None = None
    billing_model: str | None = None
    payment_terms_days: int | None = Field(default=None, ge=0, le=365)
    contract_start: date | None = None
    contract_end: date | None = None
    notes: str | None = Field(default=None, max_length=5000)

    _b = field_validator(
        "legal_name", "country_iso2", "website", "email", "phone", "contact_name", "currency",
        "billing_model", "notes", mode="before",
    )(_blank)  # fmt: skip
    _p = field_validator("phone")(_phone)

    @field_validator("code")
    @classmethod
    def _code(cls, v: str) -> str:
        v = re.sub(r"[\s\-]+", "_", v.strip().upper())
        if not CODE.match(v):
            raise ValueError("Codes use 2 to 14 letters, digits and _.")
        return v

    @field_validator("services")
    @classmethod
    def _services(cls, v: list[str]) -> list[str]:
        if not v or any(x not in SERVICES for x in v):
            raise ValueError("Pick at least one service: data, voice or SMS.")
        return [x for x in SERVICES if x in v]

    @field_validator("sim_types")
    @classmethod
    def _sims(cls, v: list[str]) -> list[str]:
        if not v or any(x not in SIM_TYPES for x in v):
            raise ValueError("Pick eSIM, pSIM or both.")
        return [x for x in SIM_TYPES if x in v]

    @field_validator("currency")
    @classmethod
    def _ccy(cls, v: str | None) -> str | None:
        if v is not None and not CURRENCY.match(v.upper()):
            raise ValueError("Currency is a 3-letter code, like USD.")
        return v.upper() if v else None

    @field_validator("billing_model")
    @classmethod
    def _billing(cls, v: str | None) -> str | None:
        if v is not None and v not in BILLING:
            raise ValueError("Unknown billing model.")
        return v

    @model_validator(mode="after")
    def _dates(self) -> S2PForm:
        if self.contract_start and self.contract_end and self.contract_end < self.contract_start:
            raise ValueError("The contract can't end before it starts.")
        return self

    @model_validator(mode="after")
    def _plans(self) -> S2PForm:
        plans = self.plan_types or supplier_svc.plan_types_from_services(self.services)
        self.plan_types, self.services = supplier_svc.clean_plan_types(plans, self.services)
        return self


class ProfileForm(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    sim_types: list[str] = Field(default_factory=lambda: ["esim"])

    _b = field_validator("description", mode="before")(_blank)
    _s = field_validator("sim_types")(S2PForm._sims.__func__)  # type: ignore[attr-defined]


class SupplierPart(BaseModel):
    supplier_id: str
    countries: list[str] = Field(default_factory=list, max_length=300)


class ProfileServices(BaseModel):
    """The suppliers in ICCID order, each with its countries."""

    suppliers: list[SupplierPart] = Field(max_length=MAX_SUPPLIERS)


class StatusForm(BaseModel):
    status: Literal["draft", "active", "suspended", "inactive"]
    # Stopping takes the catalogues on sale on the profiles offline: confirm it on purpose.
    confirm_live: bool = False


class PartOut(BaseModel):
    supplier_id: str
    code: str
    name: str
    status: str
    slot: int
    countries: list[str]
    # Assigned countries the supplier hasn't listed in its own coverage.
    outside_coverage: list[str]


class ProfileOut(BaseModel):
    id: str
    code: str
    name: str
    description: str | None
    status: str
    sim_types: list[str]
    suppliers: list[PartOut]
    countries: int
    sims: dict[str, int]  # by status
    rate_cards: int
    partners: int
    ready: bool  # has suppliers and countries
    updated_at: datetime


class S2POut(BaseModel):
    id: str
    code: str
    name: str
    legal_name: str | None
    country_iso2: str | None
    website: str | None
    email: str | None
    phone: str | None
    contact_name: str | None
    services: list[str]
    plan_types: list[str]
    sim_types: list[str]
    currency: str | None
    billing_model: str | None
    payment_terms_days: int | None
    contract_start: date | None
    contract_end: date | None
    contract_state: str  # none, upcoming, running, ending (within 60 days), ended
    notes: str | None
    status: str
    profiles: list[ProfileOut]
    created_at: datetime
    updated_at: datetime


class SupplierOption(BaseModel):
    id: str
    code: str
    name: str
    status: str
    sim_types: list[str]
    coverage: list[str]


# ---------------------------------------------------------------- helpers


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, entity_id: str,
            before: Any, after: Any) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="s2p", entity_id=entity_id, before=before,
        after=after,
    )  # fmt: skip


def _get(db: DbDep, s2p_id: str) -> Supplier:
    s = db.get(Supplier, s2p_id)
    if s is None or s.kind != S2P:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return s


def _profiles(db: DbDep, s: Supplier) -> list[Supplier]:
    return list(db.scalars(
        select(Supplier).where(Supplier.parent_id == s.id, Supplier.kind == PROFILE)
        .order_by(Supplier.created_at)
    ))  # fmt: skip


def _profile(db: DbDep, s: Supplier, profile_id: str) -> Supplier:
    p = db.get(Supplier, profile_id)
    if p is None or p.kind != PROFILE or p.parent_id != s.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return p


def _contract_state(s: Supplier, today: date) -> str:
    if not s.contract_start and not s.contract_end:
        return "none"
    if s.contract_start and s.contract_start > today:
        return "upcoming"
    if s.contract_end and s.contract_end < today:
        return "ended"
    if s.contract_end and (s.contract_end - today).days <= 60:
        return "ending"
    return "running"


def _profile_out(db: DbDep, p: Supplier) -> ProfileOut:
    parts = list(db.scalars(select(S2PProfileSupplier).where(S2PProfileSupplier.profile_id == p.id)
                            .order_by(S2PProfileSupplier.slot)))  # fmt: skip
    countries = list(db.scalars(select(S2PProfileCountry)
                                .where(S2PProfileCountry.profile_id == p.id)))  # fmt: skip
    by_sup: dict[str, list[str]] = defaultdict(list)
    for c in countries:
        by_sup[c.supplier_id].append(c.country_iso2)
    sups = {
        s.id: s
        for s in db.scalars(
            select(Supplier).where(Supplier.id.in_([x.supplier_id for x in parts] or [""]))
        )
    }
    out_parts = []
    for x in parts:
        sup = sups[x.supplier_id]
        own = {c.country_iso2 for c in sup.coverage if c.is_active}
        mine = sorted(by_sup.get(x.supplier_id, []))
        out_parts.append(PartOut(
            supplier_id=sup.id, code=sup.code, name=sup.name, status=sup.status, slot=x.slot,
            countries=mine, outside_coverage=[c for c in mine if c not in own],
        ))  # fmt: skip
    sims: dict[str, int] = dict(db.execute(  # type: ignore[arg-type]
        select(SimCard.status, func.count()).where(SimCard.supplier_id == p.id)
        .group_by(SimCard.status)
    ).all())  # fmt: skip
    cards = db.scalar(select(func.count()).select_from(SupplierRateCard)
                      .where(SupplierRateCard.supplier_id == p.id)) or 0  # fmt: skip
    partners = db.scalar(select(func.count()).select_from(TenantSupplier)
                         .where(TenantSupplier.supplier_id == p.id)) or 0  # fmt: skip
    return ProfileOut(
        id=p.id, code=p.code, name=p.short_name or p.name, description=p.notes, status=p.status,
        sim_types=p.sim_types or [], suppliers=out_parts, countries=len(countries),
        sims={k: int(v) for k, v in sims.items()}, rate_cards=int(cards), partners=int(partners),
        ready=bool(parts) and bool(countries), updated_at=p.updated_at,
    )  # fmt: skip


def _out(db: DbDep, s: Supplier) -> S2POut:
    contact = next((c for c in s.contacts if c.is_primary), s.contacts[0] if s.contacts else None)
    return S2POut(
        id=s.id, code=s.code, name=s.name, legal_name=s.legal_name,
        country_iso2=s.country_iso2, website=s.website, email=s.email, phone=s.phone,
        contact_name=contact.name if contact else None, services=s.services or [],
        plan_types=supplier_svc.plan_types(s) if s.services else [],
        sim_types=s.sim_types or [], currency=s.currency, billing_model=s.billing_model,
        payment_terms_days=s.payment_terms_days, contract_start=s.contract_start,
        contract_end=s.contract_end, contract_state=_contract_state(s, date.today()),
        notes=s.notes, status=s.status, profiles=[_profile_out(db, p) for p in _profiles(db, s)],
        created_at=s.created_at, updated_at=s.updated_at,
    )  # fmt: skip


def _snap(db: DbDep, s: Supplier) -> dict[str, Any]:
    return _out(db, s).model_dump(mode="json", exclude={"created_at", "updated_at", "profiles",
                                                         "contract_state"})  # fmt: skip


def _check_code(db: DbDep, code: str, skip: str | None = None) -> None:
    other = db.scalar(select(Supplier).where(Supplier.code == code))
    if other is not None and other.id != skip:
        raise HTTPException(status.HTTP_409_CONFLICT, "code_taken")


def _apply(db: DbDep, s: Supplier, f: S2PForm) -> None:
    if f.country_iso2 and db.get(GeoCountry, f.country_iso2.upper()) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Unknown country."])
    s.name, s.code, s.legal_name = f.name.strip(), f.code, f.legal_name
    s.country_iso2 = f.country_iso2.upper() if f.country_iso2 else None
    s.website, s.email, s.phone = f.website, str(f.email) if f.email else None, f.phone
    s.services, s.sim_types = f.services, f.sim_types
    s.plan_types = list(f.plan_types or [])
    s.currency, s.billing_model, s.payment_terms_days = f.currency, f.billing_model, \
        f.payment_terms_days  # fmt: skip
    s.contract_start, s.contract_end, s.notes = f.contract_start, f.contract_end, f.notes
    if f.contact_name:
        primary = next((c for c in s.contacts if c.is_primary), None)
        if primary is None:
            s.contacts.append(SupplierContact(
                id=new_id(), role="commercial", name=f.contact_name, email=s.email,
                phone=s.phone, is_primary=True, sort_order=0,
            ))  # fmt: skip
        else:
            primary.name = f.contact_name
    s.updated_at = utcnow()


def _sync_profile(db: DbDep, s2p: Supplier, p: Supplier) -> None:
    """Keep the profile's supplier row in step with its S2P: name, services, currency, and
    coverage = the countries it has given to suppliers."""
    p.name = f"{s2p.name} · {p.short_name}"[:150]
    p.services = s2p.services or []
    p.plan_types = list(s2p.plan_types or [])
    p.currency, p.billing_model = s2p.currency, s2p.billing_model
    p.contract_start, p.contract_end = s2p.contract_start, s2p.contract_end
    countries = set(db.scalars(select(S2PProfileCountry.country_iso2)
                               .where(S2PProfileCountry.profile_id == p.id)))  # fmt: skip
    have = {c.country_iso2: c for c in p.coverage}
    svc = set(s2p.services or [])
    for iso2 in countries:
        row = have.get(iso2)
        if row is None:
            p.coverage.append(SupplierCountry(
                country_iso2=iso2, data="data" in svc, voice="voice" in svc, sms="sms" in svc,
                technologies=[], networks=[], is_active=True,
            ))  # fmt: skip
        else:
            row.is_active = True
            row.data, row.voice, row.sms = "data" in svc, "voice" in svc, "sms" in svc
    p.coverage = [c for c in p.coverage if c.country_iso2 in countries]
    p.updated_at = utcnow()


# ---------------------------------------------------------------- S2P


@router.get("", response_model=list[S2POut])
def list_s2p(db: DbDep, ctx: ViewCtx) -> list[S2POut]:
    rows = db.scalars(select(Supplier).where(Supplier.kind == S2P).order_by(Supplier.name))
    return [_out(db, s) for s in rows]


@router.get("/suppliers", response_model=list[SupplierOption])
def supplier_options(db: DbDep, ctx: ViewCtx) -> list[SupplierOption]:
    """Suppliers a profile can use: any network supplier that is active or being set up."""
    rows = db.scalars(
        select(Supplier).where(Supplier.kind.not_in(S2P_KINDS),
                               Supplier.status.in_(("active", "draft"))).order_by(Supplier.name)
    )  # fmt: skip
    return [SupplierOption(
        id=s.id, code=s.code, name=s.name, status=s.status, sim_types=s.sim_types or [],
        coverage=sorted(c.country_iso2 for c in s.coverage if c.is_active),
    ) for s in rows]  # fmt: skip


@router.post("", response_model=S2POut, status_code=status.HTTP_201_CREATED)
def create_s2p(form: S2PForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> S2POut:
    _check_code(db, form.code)
    s = Supplier(id=new_id(), kind=S2P, status="draft", setup_step=1, aliases=[],
                 technologies=[], services=[], sim_types=[], plan_types=[])  # fmt: skip
    s.contacts = []
    _apply(db, s, form)
    db.add(s)
    db.flush()
    _record(db, meta, ctx, "s2p.created", s.id, None, _snap(db, s))
    return _out(db, s)


@router.get("/{s2p_id}", response_model=S2POut)
def get_s2p(s2p_id: str, db: DbDep, ctx: ViewCtx) -> S2POut:
    return _out(db, _get(db, s2p_id))


@router.put("/{s2p_id}", response_model=S2POut)
def update_s2p(s2p_id: str, form: S2PForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> S2POut:
    s = _get(db, s2p_id)
    _check_code(db, form.code, skip=s.id)
    before = _snap(db, s)
    _apply(db, s, form)
    for p in _profiles(db, s):
        _sync_profile(db, s, p)
    db.flush()
    _record(db, meta, ctx, "s2p.updated", s.id, before, _snap(db, s))
    return _out(db, s)


@router.post("/{s2p_id}/status", response_model=S2POut)
def set_status(s2p_id: str, form: StatusForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> S2POut:
    """Activating needs at least one ready profile. Suspending or retiring the S2P does the
    same to its profiles, so partners can't be given new stock from them."""
    s = _get(db, s2p_id)
    profiles = _profiles(db, s)
    if form.status == "active" and not any(_profile_out(db, p).ready for p in profiles):
        raise HTTPException(status.HTTP_409_CONFLICT, "s2p_no_ready_profile")
    if form.status in supplier_offline.STOPPED:
        supplier_offline.enforce(
            db, [p.id for p in profiles], None, form.confirm_live, meta=meta,
            actor_id=ctx.user.id, actor_email=ctx.user.email, reason=f"s2p_{form.status}",
        )  # fmt: skip
    before = {"status": s.status}
    s.status = form.status
    if form.status == "active":
        s.activated_at = s.activated_at or utcnow()
    for p in profiles:
        if form.status in ("suspended", "inactive") or (
            form.status == "active" and p.status == "draft" and _profile_out(db, p).ready
        ):
            p.status = form.status
            if form.status == "active":
                p.activated_at = p.activated_at or utcnow()
    s.updated_at = utcnow()
    db.flush()
    _record(db, meta, ctx, f"s2p.{form.status}", s.id, before, {"status": s.status})
    return _out(db, s)


@router.delete("/{s2p_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_s2p(s2p_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    s = _get(db, s2p_id)
    if s.activated_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "s2p_was_active")
    for p in _profiles(db, s):
        _check_profile_unused(db, p)
        db.delete(p)
    db.flush()
    before = _snap(db, s)
    db.delete(s)
    _record(db, meta, ctx, "s2p.deleted", s2p_id, before, None)


# ---------------------------------------------------------------- profiles


def _check_profile_unused(db: DbDep, p: Supplier) -> None:
    for model in (SimCard, SupplierRateCard, TenantSupplier):
        n = db.scalar(select(func.count()).select_from(model)
                      .where(model.supplier_id == p.id))  # fmt: skip
        if n:
            raise HTTPException(status.HTTP_409_CONFLICT, "profile_in_use")


@router.post("/{s2p_id}/profiles", response_model=S2POut, status_code=status.HTTP_201_CREATED)
def create_profile(
    s2p_id: str, form: ProfileForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> S2POut:
    s = _get(db, s2p_id)
    n = len(_profiles(db, s)) + 1
    code = f"{s.code}_P{n}"
    while db.scalar(select(Supplier.id).where(Supplier.code == code)):
        n += 1
        code = f"{s.code}_P{n}"
    p = Supplier(
        id=new_id(), kind=PROFILE, parent_id=s.id, code=code, short_name=form.name.strip(),
        name=form.name.strip(), notes=form.description, status="draft", setup_step=1,
        aliases=[], technologies=[], sim_types=form.sim_types, services=[],
        plan_types=[],
    )  # fmt: skip
    p.coverage, p.contacts = [], []
    db.add(p)
    db.flush()
    _sync_profile(db, s, p)
    db.flush()
    _record(db, meta, ctx, "s2p.profile_created", p.id, None,
            {"s2p": s.code, "profile": p.short_name, "code": p.code})  # fmt: skip
    return _out(db, s)


@router.put("/{s2p_id}/profiles/{profile_id}", response_model=S2POut)
def update_profile(
    s2p_id: str, profile_id: str, form: ProfileForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> S2POut:
    s = _get(db, s2p_id)
    p = _profile(db, s, profile_id)
    before = {"name": p.short_name, "description": p.notes, "sim_types": p.sim_types}
    p.short_name, p.notes, p.sim_types = form.name.strip(), form.description, form.sim_types
    _sync_profile(db, s, p)
    db.flush()
    _record(db, meta, ctx, "s2p.profile_updated", p.id, before,
            {"name": p.short_name, "description": p.notes, "sim_types": p.sim_types})  # fmt: skip
    return _out(db, s)


@router.put("/{s2p_id}/profiles/{profile_id}/services", response_model=S2POut)
def save_services(
    s2p_id: str, profile_id: str, form: ProfileServices, db: DbDep, meta: MetaDep,
    ctx: ManageCtx,
) -> S2POut:  # fmt: skip
    """Set the profile's suppliers (in ICCID order) and the countries each one serves.

    A country can be given to one supplier only. Once the profile has SIMs, its suppliers and
    their order are fixed (each SIM already carries their ICCIDs); countries can still move."""
    s = _get(db, s2p_id)
    p = _profile(db, s, profile_id)
    ids = [x.supplier_id for x in form.suppliers]
    if len(set(ids)) != len(ids):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["A supplier is listed twice."])
    sups = {x.id: x for x in db.scalars(select(Supplier).where(Supplier.id.in_(ids or [""])))}
    for sid in ids:
        sup = sups.get(sid)
        if sup is None or sup.kind in S2P_KINDS:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Unknown supplier."])
    owner: dict[str, str] = {}
    clashes: list[str] = []
    for part in form.suppliers:
        for iso2 in part.countries:
            iso2 = iso2.upper()
            if iso2 in owner and owner[iso2] != part.supplier_id:
                clashes.append(iso2)
            owner[iso2] = part.supplier_id
    if clashes:
        names = ", ".join(sorted(set(clashes))[:10])
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            [f"A country can only have one supplier in a profile: {names}."],
        )
    # A supplier can only be given countries it serves (its coverage, set on the supplier).
    outside: list[str] = []
    for part in form.suppliers:
        sup = sups[part.supplier_id]
        own = {c.country_iso2 for c in sup.coverage if c.is_active}
        bad = sorted({c.upper() for c in part.countries} - own)
        if bad:
            more = f" +{len(bad) - 10}" if len(bad) > 10 else ""
            outside.append(f"{sup.name}: {', '.join(bad[:10])}{more}")
    if outside:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ["A supplier can only serve countries in its own coverage. Not covered: "
             + "; ".join(outside) + "."],
        )  # fmt: skip
    known = set(db.scalars(select(GeoCountry.iso2).where(GeoCountry.iso2.in_(owner or [""]))))
    if missing := set(owner) - known:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            [f"Unknown country: {', '.join(sorted(missing))}."])  # fmt: skip
    old = list(db.scalars(select(S2PProfileSupplier).where(S2PProfileSupplier.profile_id == p.id)
                          .order_by(S2PProfileSupplier.slot)))  # fmt: skip
    has_sims = bool(db.scalar(select(func.count()).select_from(SimCard)
                              .where(SimCard.supplier_id == p.id)))  # fmt: skip
    if has_sims and [x.supplier_id for x in old] != ids:
        raise HTTPException(status.HTTP_409_CONFLICT, "profile_has_sims")
    before = _profile_out(db, p).model_dump(mode="json", include={"suppliers"})
    db.execute(delete(S2PProfileCountry).where(S2PProfileCountry.profile_id == p.id))
    db.execute(delete(S2PProfileSupplier).where(S2PProfileSupplier.profile_id == p.id))
    db.flush()
    for slot, sid in enumerate(ids, start=1):
        db.add(S2PProfileSupplier(profile_id=p.id, supplier_id=sid, slot=slot))
    for iso2, sid in owner.items():
        db.add(S2PProfileCountry(profile_id=p.id, country_iso2=iso2, supplier_id=sid))
    db.flush()
    _sync_profile(db, s, p)
    db.flush()
    after = _profile_out(db, p).model_dump(mode="json", include={"suppliers"})
    _record(db, meta, ctx, "s2p.profile_services", p.id, before, after)
    return _out(db, s)


@router.post("/{s2p_id}/profiles/{profile_id}/status", response_model=S2POut)
def profile_status(
    s2p_id: str, profile_id: str, form: StatusForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> S2POut:
    s = _get(db, s2p_id)
    p = _profile(db, s, profile_id)
    if form.status == "active" and not _profile_out(db, p).ready:
        raise HTTPException(status.HTTP_409_CONFLICT, "profile_not_ready")
    if form.status in supplier_offline.STOPPED and p.status not in supplier_offline.STOPPED:
        supplier_offline.enforce(
            db, [p.id], None, form.confirm_live, meta=meta, actor_id=ctx.user.id,
            actor_email=ctx.user.email, reason=f"s2p_profile_{form.status}",
        )  # fmt: skip
    before = {"status": p.status}
    p.status = form.status
    if form.status == "active":
        p.activated_at = p.activated_at or utcnow()
    p.updated_at = utcnow()
    db.flush()
    _record(db, meta, ctx, f"s2p.profile_{form.status}", p.id, before, {"status": p.status})
    return _out(db, s)


@router.delete("/{s2p_id}/profiles/{profile_id}", response_model=S2POut)
def delete_profile(
    s2p_id: str, profile_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> S2POut:
    """Only a profile with no SIMs, rate cards or partners can be removed."""
    s = _get(db, s2p_id)
    p = _profile(db, s, profile_id)
    _check_profile_unused(db, p)
    _record(db, meta, ctx, "s2p.profile_deleted", p.id, {"profile": p.short_name, "code": p.code},
            None)  # fmt: skip
    db.delete(p)
    db.flush()
    return _out(db, s)


def profile_slots(db: Any, profile_id: str) -> list[tuple[int, Supplier]]:
    """(slot, supplier) of a profile, in ICCID order. Empty for an ordinary supplier."""
    rows = db.execute(
        select(S2PProfileSupplier.slot, Supplier)
        .join(Supplier, Supplier.id == S2PProfileSupplier.supplier_id)
        .where(S2PProfileSupplier.profile_id == profile_id)
        .order_by(S2PProfileSupplier.slot)
    ).all()
    return [(int(slot), sup) for slot, sup in rows]


__all__ = ["profile_slots", "router"]
