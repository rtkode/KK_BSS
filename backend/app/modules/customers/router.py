"""Customers (module "support"): a shop's customers, their eSIMs and services, and what the shop
asks them.

- `customers.view`     see customers of the caller's account and the accounts below it
- `customers.manage`   change details, review identity checks, issue / resend eSIMs, change
                       services (switched on, paused, ended)
- `customers.settings` the customer data settings of the caller's account and those below

Customer data settings are set per shop: they are edited in Storefronts (each partner's shop has
a Customer data section), so `storefront.view` / `storefront.customer_data` reach them as well
as `customers.view` / `customers.settings`. Switching off the part "Customer data settings" of
Storefronts for an account takes both edit permissions away: its people see the settings
read-only, and the account above sets them (or the account keeps inheriting). An account
without its own uses the account above's.

Every list takes `tenant_id` to look at one account; without it, the caller's own account and
everything below it.
"""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    client_ip,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import Customer, CustomerService, MailLog, StoreOrder, Tenant
from app.models.base import utcnow
from app.models.customer import CUSTOMER_FIELDS, KYC_DOCUMENTS, SERVICE_STATUSES
from app.models.platform import TenantType
from app.services import audit, customer_auth, geoip, mvno_billing, partners, rating
from app.services import customers as svc
from app.services import fulfilment as ful

router = APIRouter(prefix="/customers", tags=["customers"])

ViewCtx = Annotated[SessionContext, Depends(require("customers.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("customers.manage"))]
# Customer data settings: from Customers or from the shop's page in Storefronts.
SettingsViewCtx = Annotated[
    SessionContext, Depends(require_any("customers.view", "storefront.view"))
]
SettingsCtx = Annotated[
    SessionContext, Depends(require_any("customers.settings", "storefront.customer_data"))
]
Mode = Literal["required", "optional", "hidden"]


# ---------------------------------------------------------------- shapes


class CustomerAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    own: bool
    customers: int
    kyc_waiting: int
    awaiting_stock: int
    active_services: int


class CustomerRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    name: str
    phone: str | None
    country: str | None
    kyc_status: str
    status: str
    services: int
    active_services: int
    last_order_at: datetime | None
    created_at: datetime


class CustomerPage(BaseModel):
    items: list[CustomerRow]
    total: int


class ServiceOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    customer_id: str
    customer_email: str
    customer_name: str
    order_id: str | None
    order_number: str | None
    sim_id: str | None
    iccid: str | None
    msisdn: str | None
    plan_name: str
    service: str
    data_mb: float | None
    data_unlimited: bool = False
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int | None
    countries: list[str]
    status: str
    status_note: str | None
    billing_type: str
    billing_period: str | None
    auto_renew: bool
    renews_at: datetime | None
    cycle: int
    issued_at: datetime | None
    activated_at: datetime | None
    expires_at: datetime | None
    ended_at: datetime | None
    data_used_mb: float | None
    voice_used_minutes: int | None
    sms_used: int | None
    usage_updated_at: datetime | None
    data_left_mb: float | None
    days_left: int | None
    esim_sent_at: datetime | None
    how_to_sent_at: datetime | None
    created_at: datetime
    moves: list[str]


class CustomerOrder(BaseModel):
    id: str
    number: str
    status: str
    fulfilment: str | None
    fulfilment_note: str | None
    plan_name: str
    total: float
    currency: str
    mode: str
    buyer_country: str | None
    created_at: datetime
    paid_at: datetime | None


class CustomerMail(BaseModel):
    template_key: str
    subject: str
    status: str
    error: str | None
    created_at: datetime


class CustomerDetail(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    title: str | None
    first_name: str | None
    last_name: str | None
    phone: str | None
    date_of_birth: date | None
    nationality: str | None
    address_line1: str | None
    address_line2: str | None
    city: str | None
    state: str | None
    postcode: str | None
    country: str | None
    status: str
    kyc_status: str
    kyc_document_type: str | None
    kyc_document_country: str | None
    kyc_document_expiry: date | None
    kyc_document_hint: str | None
    kyc_submitted_at: datetime | None
    kyc_reviewed_at: datetime | None
    kyc_reviewed_by: str | None
    kyc_note: str | None
    marketing_opt_in: bool
    terms_accepted_at: datetime | None
    last_ip: str | None
    last_ip_country: str | None
    first_order_at: datetime | None
    last_order_at: datetime | None
    notes: str | None
    created_at: datetime
    services: list[ServiceOut]
    orders: list[CustomerOrder]
    emails: list[CustomerMail]


class CustomerUpdate(BaseModel):
    email: EmailStr | None = None
    title: str | None = Field(None, max_length=20)
    first_name: str | None = Field(None, max_length=80)
    last_name: str | None = Field(None, max_length=80)
    phone: str | None = Field(None, max_length=20)
    date_of_birth: date | None = None
    nationality: str | None = Field(None, max_length=2)
    address_line1: str | None = Field(None, max_length=200)
    address_line2: str | None = Field(None, max_length=200)
    city: str | None = Field(None, max_length=100)
    state: str | None = Field(None, max_length=100)
    postcode: str | None = Field(None, max_length=20)
    country: str | None = Field(None, max_length=2)
    status: Literal["active", "blocked"] | None = None
    notes: str | None = Field(None, max_length=5000)


class KycReview(BaseModel):
    decision: Literal["approve", "reject"]
    note: str | None = Field(None, max_length=500)


class DocumentOut(BaseModel):
    document_number: str | None


class ServiceStatusIn(BaseModel):
    status: Literal["active", "suspended", "expired", "cancelled"]
    note: str | None = Field(None, max_length=300)


class LocationOut(BaseModel):
    """Where the shops' visitors' country comes from (set by the platform), and what it gives
    for the person looking now."""

    mode: Literal["auto", "ip", "cdn"]
    headers: list[str]
    database_ready: bool
    database_updated_at: datetime | None
    test_country: str | None
    country: str | None
    source: str | None
    can_edit: bool


class LocationIn(BaseModel):
    mode: Literal["auto", "ip", "cdn"]
    headers: list[str] = Field(default_factory=list, max_length=10)


class ActionOut(BaseModel):
    ok: bool
    message: str
    service: ServiceOut | None = None


class FieldModes(BaseModel):
    data: Mode = "hidden"
    full: Mode = "hidden"


class DataSettings(BaseModel):
    fields: dict[str, FieldModes]
    titles: list[Annotated[str, Field(max_length=20)]] = Field(default_factory=list, max_length=12)
    allowed_countries: list[Annotated[str, Field(max_length=2)]] = Field(
        default_factory=list, max_length=260
    )
    check_location: bool = False
    check_address: bool = False
    unknown_location: Literal["allow", "block"] = "allow"
    blocked_message: str | None = Field(None, max_length=300)
    kyc_data: bool = False
    kyc_full: bool = False
    kyc_documents: list[Literal["passport", "national_id", "driving_licence",
                                "residence_permit"]] = Field(default_factory=list)  # fmt: skip
    kyc_hold: bool = True
    require_terms: bool = False
    terms_url: str | None = Field(None, max_length=500)
    ask_marketing: bool = False
    send_how_to: bool = True


class DataSettingsOut(DataSettings):
    tenant_id: uuid.UUID
    tenant_name: str
    # Whose settings these are: this account's own, an account above it, or the defaults.
    source: Literal["own", "inherited", "default"]
    source_name: str | None
    updated_at: datetime | None
    updated_by: str | None
    can_edit: bool
    field_keys: list[str]
    documents: list[str]


# ---------------------------------------------------------------- helpers


def _scope(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None) -> list[uuid.UUID]:
    if tenant_id is not None:
        return [tenant_in_scope(db, ctx, tenant_id).id]
    return partners.descendants(db, ctx.user.tenant_id, include_self=True)


def _names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}


def _customer(db: Session, ctx: SessionContext, customer_id: str) -> Customer:
    c = db.get(Customer, customer_id[:36])
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, c.tenant_id)  # 404 when it isn't the caller's or below
    return c


def _service(db: Session, ctx: SessionContext, service_id: str) -> CustomerService:
    s = db.get(CustomerService, service_id[:36])
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, s.tenant_id)
    return s


def _f(v: Any) -> float | None:
    return float(v) if v is not None else None


def _service_out(s: CustomerService, names: dict[uuid.UUID, str],
                 numbers: dict[str, str]) -> ServiceOut:  # fmt: skip
    c = s.customer
    left = ful.summary_values(s)
    return ServiceOut(
        id=s.id, tenant_id=s.tenant_id, tenant_name=names.get(s.tenant_id, ""),
        customer_id=c.id, customer_email=c.email, customer_name=c.full_name,
        order_id=s.order_id, order_number=numbers.get(s.order_id or ""), sim_id=s.sim_id,
        iccid=s.iccid, msisdn=s.msisdn, plan_name=s.plan_name, service=s.service,
        data_mb=_f(s.data_mb), data_unlimited=s.data_unlimited,
        voice_minutes=s.voice_minutes, sms_count=s.sms_count,
        validity_days=s.validity_days, countries=list(s.countries or []), status=s.status,
        status_note=s.status_note, billing_type=s.billing_type, billing_period=s.billing_period,
        auto_renew=s.auto_renew, renews_at=s.renews_at, cycle=s.cycle, issued_at=s.issued_at,
        activated_at=s.activated_at, expires_at=s.expires_at, ended_at=s.ended_at,
        data_used_mb=_f(s.data_used_mb), voice_used_minutes=s.voice_used_minutes,
        sms_used=s.sms_used, usage_updated_at=s.usage_updated_at,
        data_left_mb=left["data_left_mb"], days_left=left["days_left"],
        esim_sent_at=s.esim_sent_at, how_to_sent_at=s.how_to_sent_at, created_at=s.created_at,
        moves=list(ful.MOVES.get(s.status, ())),
    )  # fmt: skip


def _numbers(db: Session, services: list[CustomerService]) -> dict[str, str]:
    ids = {s.order_id for s in services if s.order_id}
    if not ids:
        return {}
    return dict(db.execute(select(StoreOrder.id, StoreOrder.number)
                           .where(StoreOrder.id.in_(ids))).tuples().all())  # fmt: skip


def _one_service(db: Session, s: CustomerService) -> ServiceOut:
    return _service_out(s, _names(db, {s.tenant_id}), _numbers(db, [s]))


def _record(db: Session, meta: MetaDep, ctx: SessionContext, action: str, entity: str,
            entity_id: str, before: dict[str, Any] | None,
            after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity, entity_id=entity_id, before=before,
        after=after,
    )  # fmt: skip


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


# ---------------------------------------------------------------- accounts and lists


@router.get("/accounts", response_model=list[CustomerAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[CustomerAccount]:
    """The caller's account and every account below it, with what needs attention."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = list(db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()]))))

    def counts(stmt: Any) -> dict[uuid.UUID, int]:
        return dict(db.execute(stmt).tuples().all())

    tids = [t.id for t in rows] or [uuid.uuid4()]
    n = counts(select(Customer.tenant_id, func.count()).where(Customer.tenant_id.in_(tids))
               .group_by(Customer.tenant_id))  # fmt: skip
    kyc = counts(select(Customer.tenant_id, func.count()).where(
        Customer.tenant_id.in_(tids), Customer.kyc_status == "submitted",
    ).group_by(Customer.tenant_id))  # fmt: skip

    def by_status(*st: str) -> dict[uuid.UUID, int]:
        return counts(select(CustomerService.tenant_id, func.count()).where(
            CustomerService.tenant_id.in_(tids), CustomerService.status.in_(st),
        ).group_by(CustomerService.tenant_id))  # fmt: skip

    stock = by_status("awaiting_stock")
    active = by_status("ready", "active")
    out = [CustomerAccount(
        id=t.id, name=t.name, type=t.type.value, own=t.id == ctx.user.tenant_id,
        customers=n.get(t.id, 0), kyc_waiting=kyc.get(t.id, 0),
        awaiting_stock=stock.get(t.id, 0), active_services=active.get(t.id, 0),
    ) for t in rows]  # fmt: skip
    out.sort(key=lambda a: (not a.own, -a.customers, a.name.lower()))
    return out


@router.get("", response_model=CustomerPage)
def list_customers(
    db: DbDep, ctx: ViewCtx,
    tenant_id: uuid.UUID | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    kyc: Annotated[str | None, Query(max_length=12)] = None,
    status_: Annotated[str | None, Query(alias="status", max_length=10)] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> CustomerPage:  # fmt: skip
    scope = _scope(db, ctx, tenant_id)
    stmt = select(Customer).where(Customer.tenant_id.in_(scope or [uuid.uuid4()]))
    if q and q.strip():
        term = f"%{q.strip()}%"
        stmt = stmt.where(or_(Customer.email.like(term), Customer.first_name.like(term),
                              Customer.last_name.like(term), Customer.phone.like(term),
                              Customer.id.in_(select(CustomerService.customer_id).where(
                                  CustomerService.iccid.like(term)))))  # fmt: skip
    if kyc:
        stmt = stmt.where(Customer.kyc_status == kyc)
    if status_:
        stmt = stmt.where(Customer.status == status_)
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(Customer.last_order_at.desc(), Customer.created_at.desc())
                           .offset((page - 1) * size).limit(size)))  # fmt: skip
    names = _names(db, {c.tenant_id for c in rows})
    return CustomerPage(total=total, items=[CustomerRow(
        id=c.id, tenant_id=c.tenant_id, tenant_name=names.get(c.tenant_id, ""), email=c.email,
        name=c.full_name, phone=c.phone, country=c.country_iso2, kyc_status=c.kyc_status,
        status=c.status, services=len(c.services),
        active_services=sum(1 for s in c.services if s.status in ("ready", "active")),
        last_order_at=c.last_order_at, created_at=c.created_at,
    ) for c in rows])  # fmt: skip


@router.get("/services", response_model=list[ServiceOut])
def list_services(
    db: DbDep, ctx: ViewCtx,
    tenant_id: uuid.UUID | None = None,
    status_: Annotated[str | None, Query(alias="status", max_length=15)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    expiring_days: Annotated[int | None, Query(ge=1, le=365)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
) -> list[ServiceOut]:  # fmt: skip
    """Every service, for monitoring: who holds which eSIM, on which plan, until when. The other
    plans on a matching service's eSIM come along (after the matches), so an eSIM is always shown
    with everything on it."""
    scope = _scope(db, ctx, tenant_id)
    ful.refresh_expired(db, scope)
    stmt = select(CustomerService).where(CustomerService.tenant_id.in_(scope or [uuid.uuid4()]))
    if status_:
        if status_ not in SERVICE_STATUSES:
            raise _bad("Unknown status.")
        stmt = stmt.where(CustomerService.status == status_)
    if expiring_days:
        stmt = stmt.where(CustomerService.status == "active", CustomerService.expires_at
                          <= utcnow() + timedelta(days=expiring_days))  # fmt: skip
    if q and q.strip():
        term = f"%{q.strip()}%"
        stmt = stmt.join(Customer, Customer.id == CustomerService.customer_id).where(or_(
            CustomerService.iccid.like(term), CustomerService.plan_name.like(term),
            Customer.email.like(term), CustomerService.msisdn.like(term),
        ))  # fmt: skip
    rows = list(db.scalars(stmt.order_by(CustomerService.created_at.desc()).limit(limit)))
    sims = {s.sim_id for s in rows if s.sim_id}
    if sims:
        rows += db.scalars(select(CustomerService).where(
            CustomerService.sim_id.in_(sims), CustomerService.tenant_id.in_(scope),
            CustomerService.id.not_in([s.id for s in rows]),
        ).order_by(CustomerService.created_at.desc()))  # fmt: skip
    names = _names(db, {s.tenant_id for s in rows})
    numbers = _numbers(db, rows)
    return [_service_out(s, names, numbers) for s in rows]


# ---------------------------------------------------------------- data settings


def _can_edit_settings(ctx: SessionContext) -> bool:
    return "customers.settings" in ctx.permissions or "storefront.customer_data" in ctx.permissions


def _settings_out(db: Session, ctx: SessionContext, t: Tenant) -> DataSettingsOut:
    eff = svc.settings_for(db, t.id)
    source: Literal["own", "inherited", "default"] = (
        "default" if eff.owner is None else "own" if eff.owner == t.id else "inherited"
    )
    return DataSettingsOut(
        tenant_id=t.id, tenant_name=t.name, source=source,
        source_name=svc.tenant_name(db, eff.owner) if eff.owner else None,
        updated_at=eff.updated_at, updated_by=eff.updated_by,
        can_edit=_can_edit_settings(ctx),
        field_keys=list(CUSTOMER_FIELDS), documents=list(KYC_DOCUMENTS),
        fields={k: FieldModes(**v) for k, v in eff.fields.items()},
        titles=eff.titles, allowed_countries=eff.allowed_countries,
        check_location=eff.check_location, check_address=eff.check_address,
        unknown_location=eff.unknown_location,
        blocked_message=eff.blocked_message, kyc_data=eff.kyc_data, kyc_full=eff.kyc_full,
        kyc_documents=eff.kyc_documents,
        kyc_hold=eff.kyc_hold, require_terms=eff.require_terms, terms_url=eff.terms_url,
        ask_marketing=eff.ask_marketing, send_how_to=eff.send_how_to,
    )  # fmt: skip


@router.get("/settings", response_model=DataSettingsOut)
def get_settings(
    db: DbDep, ctx: SettingsViewCtx, tenant_id: uuid.UUID | None = None
) -> DataSettingsOut:
    return _settings_out(db, ctx, tenant_in_scope(db, ctx, tenant_id))


def _platform(db: Session, ctx: SessionContext) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    return t is not None and t.type is TenantType.PLATFORM


def _location_out(db: Session, settings: SettingsDep, request: Request,
                  ctx: SessionContext) -> LocationOut:  # fmt: skip
    src = svc.geo_source(db, settings)
    st = geoip.status(settings)
    country, source = svc.locate(db, settings, request.headers, client_ip(request))
    return LocationOut(
        mode=src.source, headers=src.headers, database_ready=st.ready,
        database_updated_at=st.updated_at, test_country=settings.geo_test_country or None,
        country=country, source=source,
        can_edit=_platform(db, ctx) and _can_edit_settings(ctx),
    )  # fmt: skip


@router.get("/settings/location", response_model=LocationOut)
def get_location(request: Request, db: DbDep, settings: SettingsDep,
                 ctx: SettingsViewCtx) -> LocationOut:  # fmt: skip
    """Where visitors' country comes from, and the country the shops see for you now."""
    return _location_out(db, settings, request, ctx)


@router.put("/settings/location", response_model=LocationOut)
def save_location(body: LocationIn, request: Request, db: DbDep, settings: SettingsDep,
                  meta: MetaDep, ctx: SettingsCtx) -> LocationOut:  # fmt: skip
    """Platform only: IP lookup, CDN header, or the header with the IP as fallback."""
    if not _platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "platform_only")
    before = svc.geo_source(db, settings)
    try:
        after = svc.save_geo_source(db, settings, body.mode, body.headers)
    except svc.CustomerError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "customers.location_source_saved", "system", svc.GEO_KEY,
            {"mode": before.source, "headers": before.headers},
            {"mode": after.source, "headers": after.headers})  # fmt: skip
    return _location_out(db, settings, request, ctx)


@router.post("/settings/location/database", response_model=LocationOut)
def update_location_database(request: Request, db: DbDep, settings: SettingsDep,
                             meta: MetaDep, ctx: SettingsCtx) -> LocationOut:  # fmt: skip
    """Platform only: download the IP to country database now (it also updates monthly)."""
    if not _platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "platform_only")
    try:
        geoip.update(settings)
    except Exception as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "customers.location_database_updated", "system", svc.GEO_KEY,
            None, None)  # fmt: skip
    return _location_out(db, settings, request, ctx)


@router.put("/settings", response_model=DataSettingsOut)
def save_settings(body: DataSettings, db: DbDep, meta: MetaDep, ctx: SettingsCtx,
                  tenant_id: uuid.UUID | None = None) -> DataSettingsOut:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    keep = set(DataSettings.model_fields)
    before = _settings_out(db, ctx, t).model_dump(mode="json", include=keep)
    try:
        svc.save_settings(db, t.id, body.model_dump(), ctx.user.email)
    except svc.CustomerError as e:
        raise _bad(str(e)) from None
    out = _settings_out(db, ctx, t)
    _record(db, meta, ctx, "customers.settings_saved", "tenant", str(t.id), before,
            out.model_dump(mode="json", include=set(DataSettings.model_fields)))  # fmt: skip
    return out


@router.delete("/settings", response_model=DataSettingsOut)
def reset_settings(db: DbDep, meta: MetaDep, ctx: SettingsCtx,
                   tenant_id: uuid.UUID | None = None) -> DataSettingsOut:  # fmt: skip
    """Drop the account's own settings: it uses the account above's (or the defaults) again."""
    from app.models import CustomerDataSettings

    t = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(CustomerDataSettings, t.id)
    if row is not None:
        db.delete(row)
        db.flush()
        _record(db, meta, ctx, "customers.settings_reset", "tenant", str(t.id), None, None)
    return _settings_out(db, ctx, t)


# ---------------------------------------------------------------- one customer


def _detail(db: Session, c: Customer) -> CustomerDetail:
    names = _names(db, {c.tenant_id})
    numbers = _numbers(db, list(c.services))
    orders = list(db.scalars(select(StoreOrder).where(
        StoreOrder.tenant_id == c.tenant_id, StoreOrder.email == c.email,
    ).order_by(StoreOrder.created_at.desc()).limit(100)))  # fmt: skip
    mails = list(db.scalars(select(MailLog).where(
        MailLog.tenant_id == c.tenant_id, MailLog.to_email == c.email,
    ).order_by(MailLog.id.desc()).limit(50)))  # fmt: skip
    return CustomerDetail(
        id=c.id, tenant_id=c.tenant_id, tenant_name=names.get(c.tenant_id, ""), email=c.email,
        title=c.title, first_name=c.first_name, last_name=c.last_name, phone=c.phone,
        date_of_birth=c.date_of_birth, nationality=c.nationality,
        address_line1=c.address_line1, address_line2=c.address_line2, city=c.city,
        state=c.state, postcode=c.postcode, country=c.country_iso2, status=c.status,
        kyc_status=c.kyc_status, kyc_document_type=c.kyc_document_type,
        kyc_document_country=c.kyc_document_country, kyc_document_expiry=c.kyc_document_expiry,
        kyc_document_hint=c.kyc_document_hint, kyc_submitted_at=c.kyc_submitted_at,
        kyc_reviewed_at=c.kyc_reviewed_at, kyc_reviewed_by=c.kyc_reviewed_by,
        kyc_note=c.kyc_note, marketing_opt_in=c.marketing_opt_in,
        terms_accepted_at=c.terms_accepted_at, last_ip=c.last_ip,
        last_ip_country=c.last_ip_country, first_order_at=c.first_order_at,
        last_order_at=c.last_order_at, notes=c.notes, created_at=c.created_at,
        services=[_service_out(s, names, numbers) for s in c.services],
        orders=[CustomerOrder(
            id=o.id, number=o.number, status=o.status, fulfilment=o.fulfilment,
            fulfilment_note=o.fulfilment_note, plan_name=o.plan_name, total=float(o.total),
            currency=o.currency, mode=o.mode, buyer_country=o.buyer_country,
            created_at=o.created_at, paid_at=o.paid_at,
        ) for o in orders],
        emails=[CustomerMail(template_key=m.template_key, subject=m.subject, status=m.status,
                             error=m.error, created_at=m.created_at) for m in mails],
    )  # fmt: skip


SNAP = ("email", "title", "first_name", "last_name", "phone", "date_of_birth", "nationality",
        "address_line1", "address_line2", "city", "state", "postcode", "country_iso2", "status",
        "notes")  # fmt: skip


def _snap(c: Customer) -> dict[str, Any]:
    return {k: (v.isoformat() if isinstance(v, date) else v)
            for k in SNAP if (v := getattr(c, k)) is not None}  # fmt: skip


@router.get("/{customer_id}", response_model=CustomerDetail)
def get_customer(customer_id: str, db: DbDep, ctx: ViewCtx) -> CustomerDetail:
    c = _customer(db, ctx, customer_id)
    ful.refresh_expired(db, [c.tenant_id])
    return _detail(db, c)


class PlanUsageOut(BaseModel):
    service_id: str
    plan: str
    iccid: str | None
    status: str
    records: int
    mb: float
    minutes: float
    sms: float
    countries: list[str]
    usage_amount: float  # what the selling account owes the account above for the usage
    fixed_amount: float  # its fixed charges (activation, plan charge, monthly charge ...)
    currency: str | None
    last_used_at: datetime | None


@router.get("/{customer_id}/usage", response_model=list[PlanUsageOut])
def customer_usage(customer_id: str, db: DbDep, ctx: ViewCtx) -> list[PlanUsageOut]:
    """The customer's usage per plan (supplier CDRs) and what the selling account owes on it."""
    c = _customer(db, ctx, customer_id)
    return [
        PlanUsageOut(
            service_id=u.service_id, plan=u.plan, iccid=u.iccid, status=u.status,
            records=u.records, mb=float(u.mb), minutes=float(u.minutes), sms=float(u.sms),
            countries=u.countries, usage_amount=float(u.usage_amount),
            fixed_amount=float(u.fixed_amount), currency=u.currency, last_used_at=u.last_used_at,
        )
        for u in rating.customer_usage(db, c.id)
    ]  # fmt: skip


@router.put("/{customer_id}", response_model=CustomerDetail)
def update_customer(customer_id: str, body: CustomerUpdate, db: DbDep, meta: MetaDep,
                    ctx: ManageCtx) -> CustomerDetail:  # fmt: skip
    c = _customer(db, ctx, customer_id)
    before = _snap(c)
    data = body.model_dump(exclude_unset=True)
    if "email" in data:
        email = str(data.pop("email") or "").strip().lower()
        if not email:
            raise _bad("The email address is needed.")
        if email != c.email and db.scalar(select(Customer.id).where(
                Customer.tenant_id == c.tenant_id, Customer.email == email)):  # fmt: skip
            raise _bad("Another customer of this shop has that email address.")
        c.email = email
    for k, v in data.items():
        v = v.strip() or None if isinstance(v, str) else v
        if k in ("country", "nationality") and v:
            v = v.upper()
        setattr(c, "country_iso2" if k == "country" else k, v)
    if c.status == "blocked" or c.email != before.get("email"):
        customer_auth.end_sessions(db, c.id)  # signed out of the shop
    db.flush()
    _record(db, meta, ctx, "customers.updated", "customer", c.id, before, _snap(c))
    return _detail(db, c)


@router.post("/{customer_id}/kyc", response_model=CustomerDetail)
def review_kyc(customer_id: str, body: KycReview, db: DbDep, meta: MetaDep,
               settings: SettingsDep, mailer: MailerDep,
               ctx: ManageCtx) -> CustomerDetail:  # fmt: skip
    """Approve (issues the eSIMs that waited for it) or reject (cancels them, emails the
    customer) an identity check."""
    c = _customer(db, ctx, customer_id)
    before = {"kyc_status": c.kyc_status}
    if body.decision == "reject" and not (body.note or "").strip():
        raise _bad("Say why, so the customer knows what to fix.")
    try:
        ful.review_kyc(db, settings, mailer.send, c, approve=body.decision == "approve",
                       note=body.note, actor=ctx.user.email)  # fmt: skip
        mvno_billing.kyc_reviewed(db, settings, mailer.send, c, actor=ctx.user.email,
                                  approve=body.decision == "approve")  # fmt: skip
    except ful.FulfilmentError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, f"customers.kyc_{body.decision}d", "customer", c.id, before,
            {"kyc_status": c.kyc_status, "note": c.kyc_note})  # fmt: skip
    return _detail(db, c)


@router.post("/{customer_id}/kyc/document", response_model=DocumentOut)
def show_document(customer_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
                  ctx: ManageCtx) -> DocumentOut:  # fmt: skip
    """The identity document number in full (written to the audit log)."""
    c = _customer(db, ctx, customer_id)
    number = svc.crypto(settings).decrypt(c.kyc_document_enc) if c.kyc_document_enc else None
    _record(db, meta, ctx, "customers.kyc_document_viewed", "customer", c.id, None, None)
    return DocumentOut(document_number=number)


# ---------------------------------------------------------------- one service


@router.post("/services/{service_id}/issue", response_model=ActionOut)
def issue_esim(service_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
               mailer: MailerDep, ctx: ManageCtx) -> ActionOut:  # fmt: skip
    """Try again to issue an eSIM for a service waiting for stock."""
    s = _service(db, ctx, service_id)
    try:
        ok = ful.retry(db, settings, mailer.send, s)
    except ful.FulfilmentError as e:
        raise _bad(str(e)) from None
    if ok:
        _record(db, meta, ctx, "customers.esim_issued", "customer_service", s.id, None,
                {"iccid": s.iccid})  # fmt: skip
    msg = (
        f"eSIM {s.iccid} issued and emailed to {s.customer.email}."
        if ok
        else "Still no matching eSIM in stock. Load stock for this supplier and try again."
    )
    return ActionOut(ok=ok, message=msg, service=_one_service(db, s))


@router.post("/services/{service_id}/resend", response_model=ActionOut)
def resend_esim(service_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
                mailer: MailerDep, ctx: ManageCtx) -> ActionOut:  # fmt: skip
    """Email the eSIM (QR code and codes) to the customer again."""
    s = _service(db, ctx, service_id)
    if s.status in ("cancelled", "expired"):
        raise _bad("This service has ended.")
    order = db.get(StoreOrder, s.order_id) if s.order_id else None
    try:
        sent = ful.send_esim(db, settings, mailer.send, s, s.customer, order, how_to=False)
    except ful.FulfilmentError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "customers.esim_resent", "customer_service", s.id, None,
            {"to": s.customer.email})  # fmt: skip
    msg = (
        f"The eSIM email is on its way to {s.customer.email}."
        if sent
        else "The email couldn't be sent: check Settings > Email (mail server, and that the eSIM"
        " message is switched on)."
    )
    return ActionOut(ok=sent, message=msg, service=_one_service(db, s))


@router.post("/services/{service_id}/status", response_model=ActionOut)
def change_service(service_id: str, body: ServiceStatusIn, db: DbDep, meta: MetaDep,
                   ctx: ManageCtx) -> ActionOut:  # fmt: skip
    s = _service(db, ctx, service_id)
    before = s.status
    try:
        ful.set_status(db, s, body.status, body.note, ctx.user.email)
    except ful.FulfilmentError as e:
        raise _bad(str(e)) from None
    _record(db, meta, ctx, "customers.service_status", "customer_service", s.id,
            {"status": before}, {"status": s.status, "note": s.status_note})  # fmt: skip
    return ActionOut(ok=True, message=f"Service is now {s.status}.", service=_one_service(db, s))
