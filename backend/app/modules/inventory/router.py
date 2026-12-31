"""Suppliers & Inventory > SIM inventory: the eSIM and pSIM stock bought from suppliers.

Stock comes in from a supplier's file: pick the supplier, upload, see every row checked (nothing
is saved yet), then load. A load can be undone while its SIMs are still untouched in stock. SIMs
can also be added by hand or brought over from the old system. Every SIM is kept by its ICCID.

The overview shows stock per supplier and kind, how fast it goes out, how many days it will
last, and warns when it falls below the level set for it. SIMs are searched by ICCID, MSISDN,
IMSI or the supplier's subscription id, changed one by one or in bulk (pasting a list of ICCIDs
works), and downloaded as CSV / Excel.

Viewing needs inventory.view; loading and changing stock needs inventory.manage; seeing
activation codes, PIN and PUK needs inventory.secrets and is written to the audit log. Only the
platform's own users see any of it.
"""

from __future__ import annotations

import re
import uuid
from collections import Counter, defaultdict
from collections.abc import Iterable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Select, and_, delete, func, insert, or_, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.models import (
    CustomerService,
    SimCard,
    SimEvent,
    SimIccid,
    SimImportBatch,
    SimStockLevel,
    StoreOrder,
    Supplier,
    Tenant,
    TenantType,
)
from app.models.s2p import PROFILE
from app.models.sim_inventory import IN_STOCK
from app.modules.suppliers.router import _platform
from app.modules.suppliers.s2p import profile_slots
from app.services import audit, geo_legacy, promo_esims
from app.services import sim_inventory as svc
from app.services import suppliers as supplier_svc
from app.services.fulfilment import summary_values
from app.services.media import media_url
from app.services.partners import assigned_supplier_ids, descendants
from app.services.supplier_rates import RateFileError

router = APIRouter(prefix="/inventory", tags=["inventory"])

Format = Literal["csv", "xlsx"]
Status = Literal["available", "reserved", "assigned", "active", "suspended", "faulty",
                 "terminated"]  # fmt: skip
Form_ = Literal["esim", "psim"]
Service = Literal["F", "D"]
CHUNK = 1000
WINDOW_DAYS = 30


def _viewer(
    ctx: Annotated[SessionContext, Depends(require("inventory.view"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


def _manager(
    ctx: Annotated[SessionContext, Depends(require("inventory.manage"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


def _secrets(
    ctx: Annotated[SessionContext, Depends(require("inventory.secrets"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


class StockView:
    """Who is looking at SIM stock: `scope` is None for the platform (everything), or the
    accounts whose allocated SIMs a partner may see."""

    def __init__(self, ctx: SessionContext, scope: list[uuid.UUID] | None) -> None:
        self.ctx = ctx
        self.scope = scope

    @property
    def permissions(self) -> set[str]:
        return set(self.ctx.permissions)

    def limit(self, stmt: Select[tuple[SimCard]]) -> Select[tuple[SimCard]]:
        return stmt if self.scope is None else stmt.where(SimCard.partner_id.in_(self.scope))


def _stock_viewer(
    ctx: Annotated[SessionContext, Depends(require("inventory.view"))], db: DbDep
) -> StockView:
    """inventory.view for the platform, or for a partner or reseller: then only the SIMs
    allocated to it or to an account below it, read-only."""
    tenant = db.get(Tenant, ctx.user.tenant_id)
    if tenant is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    if tenant.type is TenantType.PLATFORM:
        return StockView(ctx, None)
    return StockView(ctx, descendants(db, tenant.id))


ViewCtx = Annotated[SessionContext, Depends(_viewer)]
StockCtx = Annotated[StockView, Depends(_stock_viewer)]
ManageCtx = Annotated[SessionContext, Depends(_manager)]
SecretsCtx = Annotated[SessionContext, Depends(_secrets)]


def _now() -> datetime:
    return datetime.now(UTC)


# ---------------------------------------------------------------- shapes


class IccidOut(BaseModel):
    slot: int
    supplier_id: str
    supplier_code: str
    supplier_name: str
    iccid: str
    imsi: str | None
    imsis: list[str] = []
    msisdn: str | None


class SimPromo(BaseModel):
    """The brand promotion an eSIM is out on, or was activated from (Promo eSIMs)."""

    batch_id: str
    tenant_id: uuid.UUID
    number: str
    name: str
    brand_name: str
    state: str  # issued, opened, activated, expired
    expires_at: datetime


class SimOut(BaseModel):
    id: str
    iccid: str
    supplier_id: str
    supplier_code: str
    supplier_name: str
    form_factor: str
    service_type: str
    supply_type: str = "travel"
    status: str
    msisdn: str | None
    imsi: str | None
    subscription_id: str | None
    assigned_to: str | None
    tenant_id: uuid.UUID | None
    tenant_name: str | None
    partner_id: uuid.UUID | None
    partner_name: str | None
    subscriber_id: str | None
    lot: str | None
    batch_id: str | None
    received_on: date
    expires_on: date | None
    secret_fields: list[str]
    status_changed_at: datetime | None
    updated_at: datetime
    # A SIM of an S2P profile: the provider's name, and one ICCID per supplier of the profile
    # (slot 1 is `iccid`). None / empty for a supplier's own SIM.
    s2p_name: str | None = None
    iccids: list[IccidOut] = []
    promo: SimPromo | None = None


class SimEventOut(BaseModel):
    id: str
    at: datetime
    action: str
    from_status: str | None
    to_status: str | None
    changes: dict[str, Any]
    note: str | None
    actor: str | None


class BatchOut(BaseModel):
    id: str
    supplier_id: str
    supplier_code: str
    supplier_name: str
    source: str
    filename: str | None
    form_factor: str
    service_type: str | None
    supply_type: str = "travel"
    reference: str | None
    notes: str | None
    rows: int
    loaded: int
    updated: int
    skipped: int
    status: str
    in_stock: int
    created_by: str | None
    created_at: datetime
    undone_at: datetime | None
    undone_by: str | None


class SimPlanOut(BaseModel):
    """A plan on the SIM (a customer can put several plans on one eSIM)."""

    id: str
    customer_id: str
    plan_name: str
    service: str
    data_mb: float | None
    data_unlimited: bool
    voice_minutes: int | None
    sms_count: int | None
    validity_days: int | None
    countries: list[str]
    status: str
    data_used_mb: float | None
    expires_at: datetime | None
    days_left: int | None
    order_number: str | None
    created_at: datetime


class SimDetail(SimOut):
    msisdn2: str | None
    msisdn3: str | None
    imsi2: str | None
    imsi3: str | None
    smdp_address: str | None
    eid: str | None
    unit_cost: float | None
    currency: str | None
    order_ref: str | None
    assigned_at: datetime | None
    activated_at: datetime | None
    terminated_at: datetime | None
    notes: str | None
    extra: dict[str, Any]
    legacy_id: str | None
    created_at: datetime
    batch: BatchOut | None
    events: list[SimEventOut]
    moves: list[str]
    plans: list[SimPlanOut] = []  # first bought first


class SimPage(BaseModel):
    items: list[SimOut]
    total: int
    page: int
    size: int
    counts: dict[str, int]  # by status, for the current filters without the status filter


class SimSecrets(BaseModel):
    activation_code: str | None = None
    confirmation_code: str | None = None
    pin1: str | None = None
    puk1: str | None = None
    pin2: str | None = None
    puk2: str | None = None


def _strip(v: Any) -> Any:
    return (v.strip() or None) if isinstance(v, str) else v


class SimFields(BaseModel):
    msisdn: str | None = Field(None, max_length=20)
    msisdn2: str | None = Field(None, max_length=20)
    msisdn3: str | None = Field(None, max_length=20)
    imsi: str | None = Field(None, max_length=15)
    imsi2: str | None = Field(None, max_length=15)
    imsi3: str | None = Field(None, max_length=15)
    subscription_id: str | None = Field(None, max_length=100)
    service_type: Service = "D"
    # travel, local or iot. Left out: the supplier's only type (one of several must be picked);
    # on an edit, left as it is.
    supply_type: str | None = Field(None, max_length=10)
    smdp_address: str | None = Field(None, max_length=255)
    eid: str | None = Field(None, max_length=32)
    lot: str | None = Field(None, max_length=100)
    unit_cost: Decimal | None = Field(None, ge=0, le=100000)
    currency: str | None = Field(None, max_length=3)
    expires_on: date | None = None
    assigned_to: str | None = Field(None, max_length=200)
    tenant_id: uuid.UUID | None = None
    subscriber_id: str | None = Field(None, max_length=50)
    order_ref: str | None = Field(None, max_length=100)
    notes: str | None = Field(None, max_length=2000)

    @field_validator("*", mode="before")
    @classmethod
    def _blank(cls, v: Any) -> Any:
        return _strip(v)

    @field_validator("msisdn", "msisdn2", "msisdn3")
    @classmethod
    def _msisdn(cls, v: str | None) -> str | None:
        return _check(svc.clean_msisdn, v)

    @field_validator("imsi", "imsi2", "imsi3")
    @classmethod
    def _imsi(cls, v: str | None) -> str | None:
        return _check(lambda x: svc.clean_digits(x, 14, 15, "IMSI"), v)

    @field_validator("eid")
    @classmethod
    def _eid(cls, v: str | None) -> str | None:
        return _check(lambda x: svc.clean_digits(x, 32, 32, "EID"), v)

    @field_validator("currency")
    @classmethod
    def _ccy(cls, v: str | None) -> str | None:
        if v is not None and not re.fullmatch(r"[A-Z]{3}", v.upper()):
            raise ValueError("invalid_currency")
        return v.upper() if v else None


def _check(fn: Any, v: str | None) -> str | None:
    if v is None:
        return None
    try:
        out: str | None = fn(v)
    except svc.Bad as e:
        raise ValueError(str(e)) from None
    return out


class SecretFields(BaseModel):
    """Leave a field out to keep it; send "" to clear it."""

    activation_code: str | None = Field(None, max_length=500)
    confirmation_code: str | None = Field(None, max_length=100)
    pin1: str | None = Field(None, pattern=r"^(\d{4,8})?$")
    puk1: str | None = Field(None, pattern=r"^(\d{8})?$")
    pin2: str | None = Field(None, pattern=r"^(\d{4,8})?$")
    puk2: str | None = Field(None, pattern=r"^(\d{8})?$")


class SimCreate(SimFields):
    iccid: str
    # For an S2P profile: the ICCIDs of suppliers 2, 3, ... in the profile's order.
    more_iccids: list[str] = Field(default_factory=list, max_length=7)
    # The IMSI from each supplier, in the same order as the ICCIDs (slot 1 first); blank for
    # none. Slot 1's is also the SIM's own IMSI.
    slot_imsis: list[str | None] = Field(default_factory=list, max_length=8)
    supplier_id: str
    form_factor: Form_
    status: Status = "available"
    received_on: date | None = None
    secrets: SecretFields | None = None

    @field_validator("iccid")
    @classmethod
    def _iccid(cls, v: str) -> str:
        out = _check(svc.clean_iccid, v)
        assert out is not None
        return out

    @field_validator("slot_imsis")
    @classmethod
    def _imsis(cls, v: list[str | None]) -> list[str | None]:
        def imsi(x: str) -> str | None:
            return svc.clean_digits(x, 14, 15, "IMSI")

        return [_check(imsi, x) if x else None for x in v]

    @field_validator("more_iccids")
    @classmethod
    def _more(cls, v: list[str]) -> list[str]:
        out = []
        for x in v:
            c = _check(svc.clean_iccid, x)
            assert c is not None
            out.append(c)
        return out


class SimUpdate(SimFields):
    form_factor: Form_
    received_on: date
    secrets: SecretFields | None = None


class StatusChange(BaseModel):
    status: Status
    note: str | None = Field(None, max_length=500)
    assigned_to: str | None = Field(None, max_length=200)
    tenant_id: uuid.UUID | None = None
    subscriber_id: str | None = Field(None, max_length=50)
    order_ref: str | None = Field(None, max_length=100)


class BulkAction(StatusChange):
    ids: list[str] = Field(default_factory=list, max_length=10000)
    iccids: list[str] = Field(default_factory=list, max_length=10000)
    apply: bool = False


class BulkResult(BaseModel):
    applied: bool
    matched: int
    changed: int
    not_found: list[str]
    not_allowed: list[dict[str, str]]  # {iccid, status}
    same: int


class RowIssue(BaseModel):
    row: int
    iccid: str | None
    messages: list[str]


class ColumnMap(BaseModel):
    heading: str
    field: str | None


class PreviewRow(BaseModel):
    row: int
    iccid: str
    msisdn: str | None
    imsi: str | None
    subscription_id: str | None
    service_type: str
    form_factor: str
    status: str
    secrets: list[str]
    action: str  # new, update, skip
    iccids: list[str] = []  # an S2P SIM's other ICCIDs, slot 2 onwards


class ImportCheck(BaseModel):
    applied: bool
    rows: int
    new: int
    update: int
    skip: int
    error_rows: int
    warning_rows: int
    errors: list[RowIssue]
    warnings: list[RowIssue]
    columns: list[ColumnMap]
    by_kind: dict[str, int]
    preview: list[PreviewRow]
    batch: BatchOut | None


class UndoResult(BaseModel):
    batch: BatchOut
    removed: int
    kept: int


class LevelIn(BaseModel):
    supplier_id: str
    form_factor: Form_
    service_type: Literal["", "F", "D"] = ""
    min_available: int | None = Field(None, ge=0, le=10_000_000)  # None removes it


class LevelOut(BaseModel):
    id: str
    supplier_id: str
    form_factor: str
    service_type: str
    min_available: int


class StockRow(BaseModel):
    supplier_id: str
    supplier_code: str
    supplier_name: str
    supplier_status: str
    form_factor: str
    total: int
    by_status: dict[str, int]
    by_service: dict[str, int]  # available, per service type
    out_30d: int
    per_day: float
    days_left: float | None
    expiring: int
    min_available: int | None
    state: str  # ok, low, out, none (no level set and nothing in stock)


class Alert(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    service_type: str
    available: int
    min_available: int
    state: str  # low, out


class DayPoint(BaseModel):
    day: date
    added: int
    out: int


class Holding(BaseModel):
    """SIMs of one supplier that one partner holds (partner_id None: not allocated), by status."""

    supplier_id: str
    partner_id: uuid.UUID | None
    by_status: dict[str, int]


class HoldingPartner(BaseModel):
    id: uuid.UUID
    name: str
    logo_url: str | None = None


class PromoDue(BaseModel):
    """eSIMs given to a brand whose time is up unused: they can be taken back."""

    batch_id: str
    tenant_id: uuid.UUID
    tenant_name: str
    number: str
    name: str
    brand_name: str
    expired: int
    opened: int  # of those, someone has seen the activation code
    expired_at: datetime


class StockSummary(BaseModel):
    total: int
    by_status: dict[str, int]
    by_form: dict[str, dict[str, int]]
    # "direct" (suppliers' own SIMs) and "s2p" (SIMs of S2P profiles), by status.
    by_source: dict[str, dict[str, int]] = {}
    in_stock_value: dict[str, float]  # per currency, available + reserved with a cost
    rows: list[StockRow]
    alerts: list[Alert]
    expiring: int
    trend: list[DayPoint]
    recent: list[BatchOut]
    levels: list[LevelOut]
    # Who holds the stock: every supplier against every partner it is allocated to.
    holdings: list[Holding] = []
    partners: list[HoldingPartner] = []
    promo_due: list[PromoDue] = []


class OptionSupplier(BaseModel):
    id: str
    code: str
    name: str
    status: str
    sim_types: list[str]
    services: list[str]
    plan_types: list[str] = []
    supply_types: list[str] = ["travel"]
    currency: str | None
    kind: str = "mno"
    # An S2P profile: its suppliers in ICCID order (one ICCID each on every SIM).
    slots: list[str] = []


class OptionTenant(BaseModel):
    id: uuid.UUID
    name: str
    type: str


class InventoryOptions(BaseModel):
    suppliers: list[OptionSupplier]
    tenants: list[OptionTenant]
    can_manage: bool
    can_see_secrets: bool
    # "partner": a partner's own allocated stock, read-only (no costs, loads or stock levels).
    scope: Literal["platform", "partner"] = "platform"


class LegacyIn(BaseModel):
    apply: bool = False
    # Rows with no provider name (the old esim_inventory table) go to this supplier.
    default_supplier_id: str | None = None


class LegacyProvider(BaseModel):
    provider: str
    rows: int
    supplier_id: str | None
    supplier_name: str | None


class LegacyResult(BaseModel):
    applied: bool
    rows: int
    new: int
    existing: int
    errors: int
    no_supplier: int
    providers: list[LegacyProvider]
    sample_errors: list[RowIssue]
    batches: list[BatchOut]


# ---------------------------------------------------------------- helpers


def _supplier(db: Session, supplier_id: str) -> Supplier:
    sup = db.get(Supplier, supplier_id)
    if sup is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "supplier_not_found")
    return sup


def _tenant_names(db: Session, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids)))}


def _check_tenant(db: Session, tenant_id: uuid.UUID | None) -> None:
    if tenant_id is None:
        return
    t = db.get(Tenant, tenant_id)
    if t is None or t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "tenant_not_found")


def _out(s: SimCard, sup: Supplier, tenants: dict[uuid.UUID, str]) -> SimOut:
    return SimOut(
        id=s.id, iccid=s.iccid, supplier_id=s.supplier_id, supplier_code=sup.code,
        supplier_name=sup.name, form_factor=s.form_factor, service_type=s.service_type,
        supply_type=s.supply_type,
        status=s.status, msisdn=s.msisdn, imsi=s.imsi, subscription_id=s.subscription_id,
        assigned_to=s.assigned_to, tenant_id=s.tenant_id,
        tenant_name=tenants.get(s.tenant_id) if s.tenant_id else None,
        partner_id=s.partner_id, partner_name=tenants.get(s.partner_id) if s.partner_id else None,
        subscriber_id=s.subscriber_id, lot=s.lot, batch_id=s.batch_id, received_on=s.received_on,
        expires_on=s.expires_on, secret_fields=list(s.secret_fields or []),
        status_changed_at=s.status_changed_at, updated_at=s.updated_at,
        s2p_name=sup.parent.name if sup.kind == PROFILE and sup.parent else None,
    )  # fmt: skip


def _promos(db: Session, sims: Iterable[SimCard]) -> dict[str, SimPromo]:
    return {k: SimPromo(**vars(m)) for k, m in promo_esims.marks(db, sims).items()}


def _iccids(db: Session, sim_ids: list[str]) -> dict[str, list[IccidOut]]:
    """The ICCIDs of S2P SIMs, by SIM, in slot order."""
    out: dict[str, list[IccidOut]] = defaultdict(list)
    if not sim_ids:
        return out
    rows = db.execute(select(SimIccid, Supplier).join(Supplier, Supplier.id == SimIccid.supplier_id)
                      .where(SimIccid.sim_id.in_(sim_ids))
                      .order_by(SimIccid.sim_id, SimIccid.slot)).all()  # fmt: skip
    for r, x in rows:
        out[r.sim_id].append(IccidOut(
            slot=r.slot, supplier_id=x.id, supplier_code=x.code, supplier_name=x.name,
            iccid=r.iccid, imsi=r.imsi, imsis=list(r.imsis or ([r.imsi] if r.imsi else [])),
            msisdn=r.msisdn))  # fmt: skip
    return out


def _batch_out(db: Session, b: SimImportBatch, in_stock: int | None = None) -> BatchOut:
    if in_stock is None:
        in_stock = db.scalar(select(func.count()).select_from(SimCard).where(
            SimCard.batch_id == b.id, SimCard.status.in_(IN_STOCK))) or 0  # fmt: skip
    return BatchOut(
        id=b.id, supplier_id=b.supplier_id, supplier_code=b.supplier.code,
        supplier_name=b.supplier.name, source=b.source, filename=b.filename,
        form_factor=b.form_factor, service_type=b.service_type, supply_type=b.supply_type,
        reference=b.reference,
        notes=b.notes, rows=b.rows, loaded=b.loaded, updated=b.updated, skipped=b.skipped,
        status=b.status, in_stock=in_stock, created_by=b.created_by, created_at=b.created_at,
        undone_at=b.undone_at, undone_by=b.undone_by,
    )  # fmt: skip


def _event(db: Session, sim_id: str, action: str, actor: str | None, *,
           frm: str | None = None, to: str | None = None,
           changes: dict[str, Any] | None = None, note: str | None = None) -> None:  # fmt: skip
    db.add(SimEvent(sim_id=sim_id, at=_now(), action=action, from_status=frm, to_status=to,
                    changes=changes or {}, note=note, actor=actor))  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, action: str, entity: str,
            entity_id: str, before: dict[str, Any] | None,
            after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity, entity_id=entity_id, before=before,
        after=after,
    )  # fmt: skip


def _plain(v: Any) -> Any:
    if isinstance(v, Decimal):
        return float(v)
    if isinstance(v, date | datetime):
        return v.isoformat()
    if isinstance(v, uuid.UUID):
        return str(v)
    return v


PROMO_OUT = "This eSIM is with a brand as a promotion. Take it back from Promo eSIMs first."


def _move(s: SimCard, to: str, change: StatusChange, now: datetime) -> dict[str, Any]:
    """Apply a status change and what goes with it; returns the fields that changed."""
    before = {k: getattr(s, k) for k in ("status", "assigned_to", "tenant_id", "subscriber_id",
                                         "order_ref")}  # fmt: skip
    s.status = to
    s.status_changed_at = now
    if to == "available" and before["status"] != "available":  # back in stock: no one has it
        s.assigned_to = s.subscriber_id = s.order_ref = None
        s.tenant_id = s.promo_esim_id = None
    if to in ("reserved", "assigned", "active", "suspended"):
        for k in ("assigned_to", "tenant_id", "subscriber_id", "order_ref"):
            v = getattr(change, k)
            if v is not None and v != "":
                setattr(s, k, v)
    if to in ("assigned", "active") and s.assigned_at is None:
        s.assigned_at = now
    if to == "active" and s.activated_at is None:
        s.activated_at = now
    if to == "terminated":
        s.terminated_at = now
    return {k: [_plain(v), _plain(getattr(s, k))] for k, v in before.items()
            if k != "status" and v != getattr(s, k)}  # fmt: skip


def _filtered(
    q: str | None,
    supplier_id: str | None,
    status_: list[str],
    form_factor: str | None,
    service_type: str | None,
    batch_id: str | None,
    tenant_id: uuid.UUID | None,
    expiring: bool,
    lot: str | None,
    partner_id: uuid.UUID | None = None,
    source: str | None = None,
    supply_type: str | None = None,
    promo: bool = False,
) -> Select[tuple[SimCard]]:
    stmt = select(SimCard)
    if promo:
        stmt = stmt.where(SimCard.promo_esim_id.is_not(None))
    if supply_type:
        stmt = stmt.where(SimCard.supply_type == supply_type)
    if source:
        profiles = select(Supplier.id).where(Supplier.kind == PROFILE)
        stmt = stmt.where(SimCard.supplier_id.in_(profiles) if source == "s2p"
                          else SimCard.supplier_id.not_in(profiles))  # fmt: skip
    if supplier_id:
        stmt = stmt.where(SimCard.supplier_id == supplier_id)
    if status_:
        stmt = stmt.where(SimCard.status.in_(status_))
    if form_factor:
        stmt = stmt.where(SimCard.form_factor == form_factor)
    if service_type:
        stmt = stmt.where(SimCard.service_type == service_type)
    if batch_id:
        stmt = stmt.where(SimCard.batch_id == batch_id)
    if tenant_id:
        stmt = stmt.where(SimCard.tenant_id == tenant_id)
    if lot:
        stmt = stmt.where(SimCard.lot == lot)
    if partner_id:
        stmt = stmt.where(SimCard.partner_id == partner_id)
    if expiring:
        stmt = stmt.where(SimCard.expires_on.is_not(None),
                          SimCard.expires_on <= date.today() + timedelta(days=WINDOW_DAYS),
                          SimCard.status.in_(IN_STOCK))  # fmt: skip
    if q and (term := q.strip()):
        digits = re.sub(r"[\s\-+]", "", term)
        like = f"%{term}%"
        conds = [SimCard.subscription_id.like(like), SimCard.assigned_to.like(like),
                 SimCard.lot.like(like), SimCard.order_ref.like(like),
                 SimCard.subscriber_id == term]  # fmt: skip
        if digits.isdigit():
            other = select(SimIccid.sim_id).where(
                or_(SimIccid.iccid.like(f"{digits}%"), SimIccid.iccid.like(f"%{digits}"))
            )
            conds += [SimCard.id.in_(other),
                      SimCard.iccid.like(f"{digits}%"), SimCard.iccid.like(f"%{digits}"),
                      SimCard.msisdn.like(f"%{digits}%"), SimCard.imsi.like(f"{digits}%"),
                      SimCard.eid == digits]  # fmt: skip
        stmt = stmt.where(or_(*conds))
    return stmt


SORTS = {
    "received": (SimCard.received_on.desc(), SimCard.iccid),
    "iccid": (SimCard.iccid,),
    "status": (SimCard.status, SimCard.iccid),
    "updated": (SimCard.updated_at.desc(),),
    "expires": (SimCard.expires_on.is_(None), SimCard.expires_on, SimCard.iccid),
}


class Filters:
    def __init__(
        self,
        q: Annotated[str | None, Query(max_length=100)] = None,
        supplier_id: str | None = None,
        status: Annotated[list[Status] | None, Query()] = None,
        form_factor: Form_ | None = None,
        service_type: Service | None = None,
        batch_id: str | None = None,
        tenant_id: uuid.UUID | None = None,
        expiring: bool = False,
        lot: Annotated[str | None, Query(max_length=100)] = None,
        partner_id: uuid.UUID | None = None,
        source: Literal["s2p", "direct"] | None = None,
        supply_type: Annotated[str | None, Query(max_length=10)] = None,
        promo: bool = False,  # only eSIMs given to brands (Promo eSIMs)
    ) -> None:
        statuses = [str(x) for x in status or []]
        self.args = (q, supplier_id, statuses, form_factor, service_type, batch_id,
                     tenant_id, expiring, lot, partner_id, source, supply_type, promo)  # fmt: skip

    def stmt(self, *, with_status: bool = True) -> Select[tuple[SimCard]]:
        (q, sup, st, form, service, batch, tenant, expiring, lot, partner, source, kind,
         promo) = self.args  # fmt: skip
        return _filtered(
            q,
            sup,
            st if with_status else [],
            form,
            service,
            batch,
            tenant,
            expiring,
            lot,
            partner,
            source,
            kind,
            promo,
        )


FiltersDep = Annotated[Filters, Depends()]


def _suppliers(db: Session) -> dict[str, Supplier]:
    return {s.id: s for s in db.scalars(select(Supplier))}


def _download(data: bytes, name: str, fmt: Format) -> Response:
    media = ("text/csv; charset=utf-8" if fmt == "csv" else
             "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")  # fmt: skip
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-")
    return Response(data, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="{safe}.{fmt}"',
        "Cache-Control": "no-store"})  # fmt: skip


# ---------------------------------------------------------------- overview


@router.get("/options", response_model=InventoryOptions)
def options(db: DbDep, view: StockCtx) -> InventoryOptions:
    ctx = view.ctx
    sup_q = select(Supplier).where(Supplier.kind != "s2p").order_by(Supplier.name)
    tenant_q = select(Tenant).where(Tenant.type != TenantType.PLATFORM)
    if view.scope is not None:
        sup_q = sup_q.where(Supplier.id.in_(assigned_supplier_ids(db, ctx.user.tenant_id) or {""}))
        tenant_q = tenant_q.where(Tenant.id.in_(view.scope))
    sups = db.scalars(sup_q).all()
    tenants = db.scalars(tenant_q.order_by(Tenant.name).limit(1000)).all()
    return InventoryOptions(
        suppliers=[OptionSupplier(id=s.id, code=s.code, name=s.name, status=s.status,
                                  sim_types=list(s.sim_types or []),
                                  services=list(s.services or []),
                                  plan_types=supplier_svc.plan_types(s),
                                  supply_types=supplier_svc.supply_types(s), currency=s.currency,
                                  kind=s.kind, slots=[x.name for _, x in profile_slots(db, s.id)]
                                  if s.kind == PROFILE else [])
                   for s in sups],
        tenants=[OptionTenant(id=t.id, name=t.name, type=t.type.value) for t in tenants],
        can_manage=view.scope is None and "inventory.manage" in ctx.permissions,
        can_see_secrets=view.scope is None and "inventory.secrets" in ctx.permissions,
        scope="platform" if view.scope is None else "partner",
    )  # fmt: skip


def _levels(db: Session) -> list[SimStockLevel]:
    return list(db.scalars(select(SimStockLevel)))


def _level_out(lv: SimStockLevel) -> LevelOut:
    return LevelOut(id=lv.id, supplier_id=lv.supplier_id, form_factor=lv.form_factor,
                    service_type=lv.service_type, min_available=lv.min_available)  # fmt: skip


@router.get("/summary", response_model=StockSummary)
def summary(db: DbDep, view: StockCtx) -> StockSummary:
    sups = _suppliers(db)
    mine = view.scope is None
    # A partner sees only its allocated SIMs, and not what they cost nor the platform's loads.
    own = SimCard.partner_id.in_(view.scope) if view.scope is not None else and_(True)
    today = date.today()
    since = _now() - timedelta(days=WINDOW_DAYS)
    counts = db.execute(
        select(SimCard.supplier_id, SimCard.form_factor, SimCard.service_type, SimCard.status,
               func.count()).where(own).group_by(SimCard.supplier_id, SimCard.form_factor,
                                                 SimCard.service_type, SimCard.status)
    ).all()  # fmt: skip
    outflow = db.execute(
        select(SimCard.supplier_id, SimCard.form_factor, func.count())
        .join(SimEvent, SimEvent.sim_id == SimCard.id)
        .where(own, SimEvent.at >= since, SimEvent.from_status.in_(IN_STOCK),
               SimEvent.to_status.not_in(IN_STOCK))
        .group_by(SimCard.supplier_id, SimCard.form_factor)
    ).all()  # fmt: skip
    expiring_rows = db.execute(
        select(SimCard.supplier_id, SimCard.form_factor, func.count())
        .where(own, SimCard.status.in_(IN_STOCK), SimCard.expires_on.is_not(None),
               SimCard.expires_on <= today + timedelta(days=WINDOW_DAYS))
        .group_by(SimCard.supplier_id, SimCard.form_factor)
    ).all()  # fmt: skip
    value_rows = db.execute(
        select(SimCard.currency, func.sum(SimCard.unit_cost))
        .where(SimCard.status.in_(IN_STOCK), SimCard.unit_cost.is_not(None))
        .group_by(SimCard.currency)
    ).all() if mine else []  # fmt: skip
    levels = _levels(db) if mine else []
    held: dict[tuple[str, uuid.UUID | None], Counter[str]] = defaultdict(Counter)
    for sup_id, partner_id, st, n in db.execute(
        select(SimCard.supplier_id, SimCard.partner_id, SimCard.status, func.count())
        .where(own).group_by(SimCard.supplier_id, SimCard.partner_id, SimCard.status)
    ).all():  # fmt: skip
        held[(sup_id, partner_id)][st] += n
    partner_ids = {p for _, p in held if p is not None}
    holders = (
        db.scalars(select(Tenant).where(Tenant.id.in_(partner_ids))).all() if partner_ids else []
    )

    by_status: Counter[str] = Counter()
    by_form: dict[str, Counter[str]] = defaultdict(Counter)
    by_source: dict[str, Counter[str]] = {"direct": Counter(), "s2p": Counter()}
    grid: dict[tuple[str, str], dict[str, Any]] = {}
    avail_kind: Counter[tuple[str, str, str]] = Counter()
    for sup_id, form, service, st, n in counts:
        by_status[st] += n
        by_form[form][st] += n
        x = sups.get(sup_id)
        by_source["s2p" if x is not None and x.kind == PROFILE else "direct"][st] += n
        g = grid.setdefault((sup_id, form), {"total": 0, "by_status": Counter(),
                                             "by_service": Counter()})  # fmt: skip
        g["total"] += n
        g["by_status"][st] += n
        if st == "available":
            g["by_service"][service] += n
            avail_kind[(sup_id, form, service)] += n
            avail_kind[(sup_id, form, "")] += n
    for lv in levels:
        grid.setdefault((lv.supplier_id, lv.form_factor),
                        {"total": 0, "by_status": Counter(), "by_service": Counter()})  # fmt: skip
    out_map = {(s, f): n for s, f, n in outflow}
    exp_map = {(s, f): n for s, f, n in expiring_rows}

    alerts: list[Alert] = []
    worst: dict[tuple[str, str], str] = {}
    for lv in levels:
        have = avail_kind[(lv.supplier_id, lv.form_factor, lv.service_type)]
        state = "out" if have == 0 and lv.min_available > 0 else (
            "low" if have < lv.min_available else "ok")  # fmt: skip
        key = (lv.supplier_id, lv.form_factor)
        rank = {"ok": 0, "low": 1, "out": 2}
        if rank[state] >= rank.get(worst.get(key, "ok"), 0):
            worst[key] = state
        if state != "ok" and (sup := sups.get(lv.supplier_id)):
            alerts.append(Alert(supplier_id=sup.id, supplier_name=sup.name,
                                form_factor=lv.form_factor, service_type=lv.service_type,
                                available=have, min_available=lv.min_available,
                                state=state))  # fmt: skip

    rows: list[StockRow] = []
    for (sup_id, form), g in grid.items():
        sup = sups.get(sup_id)
        if sup is None:
            continue
        avail = g["by_status"].get("available", 0)
        out30 = out_map.get((sup_id, form), 0)
        per_day = out30 / WINDOW_DAYS
        mins = [lv.min_available for lv in levels if lv.supplier_id == sup_id
                and lv.form_factor == form and lv.service_type == ""]  # fmt: skip
        state = worst.get((sup_id, form)) or ("none" if g["total"] == 0 else "ok")
        if avail == 0 and g["total"] > 0 and state == "ok" and not mins:
            state = "out"
        rows.append(StockRow(
            supplier_id=sup_id, supplier_code=sup.code, supplier_name=sup.name,
            supplier_status=sup.status, form_factor=form, total=g["total"],
            by_status=dict(g["by_status"]), by_service=dict(g["by_service"]), out_30d=out30,
            per_day=round(per_day, 2),
            days_left=round(avail / per_day, 1) if per_day > 0 else None,
            expiring=exp_map.get((sup_id, form), 0), min_available=mins[0] if mins else None,
            state=state,
        ))  # fmt: skip
    rows.sort(key=lambda r: (r.supplier_name.lower(), r.form_factor))
    alerts.sort(key=lambda a: (a.state != "out", a.supplier_name.lower()))

    start = today - timedelta(days=WINDOW_DAYS - 1)
    added: dict[Any, int] = dict(db.execute(  # type: ignore[arg-type]
        select(func.date(SimCard.created_at), func.count())
        .where(own, SimCard.created_at >= datetime.combine(start, datetime.min.time(), UTC))
        .group_by(func.date(SimCard.created_at))
    ).all())  # fmt: skip
    gone: dict[Any, int] = dict(db.execute(  # type: ignore[arg-type]
        select(func.date(SimEvent.at), func.count())
        .join(SimCard, SimCard.id == SimEvent.sim_id)
        .where(own, SimEvent.at >= datetime.combine(start, datetime.min.time(), UTC),
               SimEvent.from_status.in_(IN_STOCK), SimEvent.to_status.not_in(IN_STOCK))
        .group_by(func.date(SimEvent.at))
    ).all())  # fmt: skip

    def _day(m: dict[Any, int], d: date) -> int:
        return int(m.get(d, 0) or m.get(d.isoformat(), 0) or 0)

    trend = [
        DayPoint(
            day=start + timedelta(days=i),
            added=_day(added, start + timedelta(days=i)),
            out=_day(gone, start + timedelta(days=i)),
        )
        for i in range(WINDOW_DAYS)
    ]
    recent = db.scalars(select(SimImportBatch).order_by(SimImportBatch.created_at.desc())
                        .limit(6)).all() if mine else []  # fmt: skip
    return StockSummary(
        total=sum(by_status.values()), by_status=dict(by_status),
        by_form={k: dict(v) for k, v in by_form.items()},
        by_source={k: dict(v) for k, v in by_source.items()},
        in_stock_value={(c or "—"): float(v or 0) for c, v in value_rows},
        rows=rows, alerts=alerts, expiring=sum(exp_map.values()), trend=trend,
        recent=[_batch_out(db, b) for b in recent], levels=[_level_out(lv) for lv in levels],
        holdings=[Holding(supplier_id=s, partner_id=p, by_status=dict(c))
                  for (s, p), c in held.items() if s in sups],
        partners=sorted((HoldingPartner(id=t.id, name=t.name, logo_url=media_url(t.logo_file))
                         for t in holders), key=lambda x: x.name.lower()),
        promo_due=[PromoDue(
            batch_id=d.batch.id, tenant_id=d.batch.tenant_id, tenant_name=d.tenant_name,
            number=d.batch.number, name=d.batch.name, brand_name=d.batch.brand_name,
            expired=d.expired, opened=d.opened, expired_at=d.batch.expires_at,
        ) for d in promo_esims.due(db, None if mine else list(view.scope or []))],
    )  # fmt: skip


@router.get("/levels", response_model=list[LevelOut])
def list_levels(db: DbDep, ctx: ViewCtx) -> list[LevelOut]:
    return [_level_out(lv) for lv in _levels(db)]


@router.put("/levels", response_model=list[LevelOut])
def set_level(form: LevelIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> list[LevelOut]:
    """Set (or with min_available null, remove) the low-stock level for one kind of SIM."""
    _supplier(db, form.supplier_id)
    lv = db.scalar(select(SimStockLevel).where(
        SimStockLevel.supplier_id == form.supplier_id,
        SimStockLevel.form_factor == form.form_factor,
        SimStockLevel.service_type == form.service_type))  # fmt: skip
    before = {"min_available": lv.min_available} if lv else None
    if form.min_available is None:
        if lv:
            db.delete(lv)
    elif lv:
        lv.min_available = form.min_available
    else:
        lv = SimStockLevel(
            supplier_id=form.supplier_id,
            form_factor=form.form_factor,
            service_type=form.service_type,
            min_available=form.min_available,
        )
        db.add(lv)
    _record(db, meta, ctx, "inventory.level.set", "sim_stock_level",
            f"{form.supplier_id}:{form.form_factor}:{form.service_type}", before,
            {"min_available": form.min_available})  # fmt: skip
    db.commit()
    return [_level_out(x) for x in _levels(db)]


# ---------------------------------------------------------------- SIMs


@router.get("/sims", response_model=SimPage)
def list_sims(
    db: DbDep,
    view: StockCtx,
    filters: FiltersDep,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=500)] = 50,
    sort: Literal["received", "iccid", "status", "updated", "expires"] = "received",
) -> SimPage:
    base = view.limit(filters.stmt())
    total = db.scalar(select(func.count()).select_from(base.subquery())) or 0
    sims = db.scalars(base.order_by(*SORTS[sort]).offset((page - 1) * size).limit(size)).all()
    sub = view.limit(filters.stmt(with_status=False)).subquery()
    counts = {st: n for st, n in db.execute(
        select(sub.c.status, func.count()).group_by(sub.c.status))}  # fmt: skip
    sups = _suppliers(db)
    tenants = _tenant_names(db, {x for s in sims for x in (s.tenant_id, s.partner_id) if x})
    more = _iccids(db, [s.id for s in sims if sups[s.supplier_id].kind == PROFILE])
    promo = _promos(db, sims)
    items = [_out(s, sups[s.supplier_id], tenants).model_copy(
        update={"iccids": more.get(s.id, []), "promo": promo.get(s.id)}) for s in sims]  # fmt: skip
    return SimPage(items=items, total=total,
                   page=page, size=size, counts=counts)  # fmt: skip


EXPORT_HEADS = ["ICCID", "Supplier", "Supplier Code", "SIM Type", "Service Type", "Status",
                "MSISDN", "MSISDN2", "MSISDN3", "IMSI", "IMSI2", "IMSI3", "Subscription ID",
                "SM-DP+ Address", "EID", "Lot / Order Ref", "Received Date", "Expiry Date",
                "Unit Cost", "Currency", "Assigned To", "Partner", "Subscriber ID", "Order Ref",
                "Assigned At", "Activated At", "Notes", "Supplier Type"]  # fmt: skip
SUPPLY_NAMES = {"travel": "Travel", "local": "Local (MVNO)", "iot": "IoT"}
SECRET_HEADS = ["Activation Code", "Confirmation Code", "PIN1", "PUK1", "PIN2", "PUK2"]


@router.get("/sims/export")
def export_sims(
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    view: StockCtx,
    filters: FiltersDep,
    format: Format = "xlsx",
    include_secrets: bool = False,
) -> Response:
    """The SIMs matching the filters. Activation codes, PIN and PUK only with include_secrets
    (needs inventory.secrets; written to the audit log)."""
    ctx = view.ctx
    if include_secrets and (view.scope is not None or "inventory.secrets" not in ctx.permissions):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    sims = db.scalars(view.limit(filters.stmt()).order_by(SimCard.supplier_id, SimCard.iccid)
                      .limit(200_000)).all()  # fmt: skip
    sups = _suppliers(db)
    tenants = _tenant_names(db, {x for s in sims for x in (s.tenant_id, s.partner_id) if x})
    box = svc.crypto(settings) if include_secrets else None
    heads = EXPORT_HEADS + (SECRET_HEADS if include_secrets else [])
    form_label = {"esim": "eSIM", "psim": "pSIM"}

    def dt(v: datetime | None) -> str | None:
        return v.strftime("%Y-%m-%d %H:%M") if v else None

    def rows() -> Any:
        for s in sims:
            sup = sups[s.supplier_id]
            r: list[Any] = [
                s.iccid, sup.name, sup.code, form_label[s.form_factor], s.service_type, s.status,
                s.msisdn, s.msisdn2, s.msisdn3, s.imsi, s.imsi2, s.imsi3, s.subscription_id,
                s.smdp_address, s.eid, s.lot, s.received_on, s.expires_on,
                float(s.unit_cost) if s.unit_cost is not None and view.scope is None else None,
                s.currency,
                s.assigned_to, tenants.get(s.tenant_id) if s.tenant_id else None,
                s.subscriber_id, s.order_ref, dt(s.assigned_at), dt(s.activated_at), s.notes,
                SUPPLY_NAMES.get(s.supply_type, s.supply_type),
            ]  # fmt: skip
            if box is not None:
                sec = svc.unseal(box, s.secrets_enc)
                r += [sec.get(k) for k in svc.SECRET_FIELDS]
            yield r

    if include_secrets:
        _record(db, meta, ctx, "inventory.secrets.exported", "sim_card", "export", None,
                {"sims": len(sims)})  # fmt: skip
        db.commit()
    text_cols = {0, 6, 7, 8, 9, 10, 11, 12, 14} | (
        {len(EXPORT_HEADS) + i for i in range(2, 6)} if include_secrets else set()
    )
    name = f"sim-inventory-{date.today().isoformat()}"
    if format == "csv":
        return _download(svc.to_csv(heads, rows()), name, format)
    data = svc.to_xlsx(heads, rows(), title="SIM inventory", sheet="SIMs", facts=[
        ("Downloaded", datetime.now(UTC).strftime("%Y-%m-%d %H:%M UTC")),
        ("SIMs", f"{len(sims):,}")], text_cols=text_cols)  # fmt: skip
    return _download(data, name, format)


def _sim(db: Session, sim_id: str) -> SimCard:
    s = db.get(SimCard, sim_id)
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "sim_not_found")
    return s


def _plans(db: Session, sim_id: str) -> list[SimPlanOut]:
    rows = db.execute(
        select(CustomerService, StoreOrder.number)
        .outerjoin(StoreOrder, StoreOrder.id == CustomerService.order_id)
        .where(CustomerService.sim_id == sim_id)
        .order_by(CustomerService.created_at, CustomerService.id)
    ).tuples()
    return [SimPlanOut(
        id=p.id, customer_id=p.customer_id, plan_name=p.plan_name, service=p.service,
        data_mb=float(p.data_mb) if p.data_mb is not None else None,
        data_unlimited=p.data_unlimited, voice_minutes=p.voice_minutes, sms_count=p.sms_count,
        validity_days=p.validity_days, countries=list(p.countries or []), status=p.status,
        data_used_mb=float(p.data_used_mb) if p.data_used_mb is not None else None,
        expires_at=p.expires_at, days_left=summary_values(p)["days_left"],
        order_number=number, created_at=p.created_at,
    ) for p, number in rows]  # fmt: skip


def _detail(db: Session, s: SimCard) -> SimDetail:
    sup = db.get(Supplier, s.supplier_id)
    assert sup is not None
    tenants = _tenant_names(db, {x for x in (s.tenant_id, s.partner_id) if x})
    events = db.scalars(select(SimEvent).where(SimEvent.sim_id == s.id)
                        .order_by(SimEvent.at.desc()).limit(200)).all()  # fmt: skip
    base = _out(s, sup, tenants).model_dump(exclude={"iccids", "promo"})
    return SimDetail(
        **base, promo=_promos(db, [s]).get(s.id),
        iccids=_iccids(db, [s.id])[s.id], msisdn2=s.msisdn2, msisdn3=s.msisdn3,
        imsi2=s.imsi2, imsi3=s.imsi3,
        smdp_address=s.smdp_address, eid=s.eid,
        unit_cost=float(s.unit_cost) if s.unit_cost is not None else None, currency=s.currency,
        order_ref=s.order_ref, assigned_at=s.assigned_at, activated_at=s.activated_at,
        terminated_at=s.terminated_at, notes=s.notes, extra=s.extra or {},
        legacy_id=s.legacy_id, created_at=s.created_at,
        batch=_batch_out(db, s.batch) if s.batch else None,
        events=[SimEventOut(id=e.id, at=e.at, action=e.action, from_status=e.from_status,
                            to_status=e.to_status, changes=e.changes or {}, note=e.note,
                            actor=e.actor) for e in events],
        moves=list(svc.MOVES[s.status]), plans=_plans(db, s.id),
    )  # fmt: skip


def _apply_secrets(box: Any, s: SimCard, given: SecretFields | None) -> list[str]:
    """Merge the secrets sent (None = keep, "" = clear). Returns the names that changed."""
    if given is None:
        return []
    current = svc.unseal(box, s.secrets_enc)
    changed = []
    for k, v in given.model_dump(exclude_unset=True).items():
        v = (v or "").strip()
        if current.get(k, "") != v:
            changed.append(k)
            if v:
                current[k] = v
            else:
                current.pop(k, None)
    if changed:
        s.secrets_enc, s.secret_fields = svc.seal(box, current)
        code = current.get("activation_code")
        if "activation_code" in changed and code and not s.smdp_address:
            s.smdp_address = svc.smdp_from(code)
    return changed


SNAP = ("form_factor", "service_type", "supply_type", "msisdn", "msisdn2", "msisdn3", "imsi",
        "imsi2", "imsi3", "subscription_id", "smdp_address", "eid", "lot", "unit_cost", "currency",
        "received_on", "expires_on", "assigned_to", "tenant_id", "subscriber_id", "order_ref",
        "notes")  # fmt: skip


def _snap(s: SimCard) -> dict[str, Any]:
    return {k: _plain(getattr(s, k)) for k in SNAP}


def _not_offered(sup: Supplier, service_type: str) -> str:
    what = "full service" if service_type == "F" else "data-only plans"
    return f"{sup.name} doesn't offer {what}."


def _supply(sup: Supplier, given: str | None) -> str:
    """The type SIMs of this supplier are loaded as: the one picked (one of the supplier's), or
    its only type. A supplier of several types needs one picked (422 with the reason)."""
    try:
        return supplier_svc.supply_type_for(sup, given)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None


def _check_service(sup: Supplier, service_type: str) -> None:
    """A SIM's service type must be one its supplier offers (D data only, F full service)."""
    if service_type not in supplier_svc.sim_service_types(sup):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            [_not_offered(sup, service_type)])  # fmt: skip


@router.post("/sims", response_model=SimDetail, status_code=status.HTTP_201_CREATED)
def create_sim(form: SimCreate, db: DbDep, meta: MetaDep, settings: SettingsDep,
               ctx: ManageCtx) -> SimDetail:  # fmt: skip
    sup = _supplier(db, form.supplier_id)
    _check_service(sup, form.service_type)
    kind = _supply(sup, form.supply_type)
    _check_tenant(db, form.tenant_id)
    slots = _slots(db, sup)
    all_iccids = [form.iccid, *form.more_iccids]
    if slots and len(all_iccids) != len(slots):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            [f"This profile's SIMs have {len(slots)} ICCIDs, one per supplier."],
        )
    if not slots and form.more_iccids:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ["Only an S2P profile's SIMs have more than one ICCID."],
        )
    if len(set(all_iccids)) != len(all_iccids):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, ["Each supplier's ICCID must be different."]
        )
    if (other := db.scalar(select(SimCard).where(SimCard.iccid.in_(all_iccids)))) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "sim_exists", "id": other.id})
    if (taken := db.scalar(select(SimIccid).where(SimIccid.iccid.in_(all_iccids)))) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, {"code": "sim_exists", "id": taken.sim_id})
    now = _now()
    data = form.model_dump(exclude={"secrets", "iccid", "more_iccids", "slot_imsis", "supplier_id",
                                    "status", "received_on"})  # fmt: skip
    if not data.get("imsi") and form.slot_imsis and form.slot_imsis[0]:
        data["imsi"] = form.slot_imsis[0]
    data["supply_type"] = kind
    s = SimCard(id=str(uuid.uuid4()), iccid=form.iccid, supplier_id=sup.id, status="available",
                received_on=form.received_on or date.today(), status_changed_at=now,
                currency=form.currency or (sup.currency if form.unit_cost is not None else None),
                secret_fields=[], extra={},
                **{k: v for k, v in data.items() if k != "currency"})  # fmt: skip
    _apply_secrets(svc.crypto(settings), s, form.secrets)
    if s.smdp_address is None and form.form_factor == "esim":
        s.smdp_address = sup.smdp_address
    db.add(s)
    db.flush()
    for (slot, x), code in zip(slots, all_iccids if slots else [], strict=True):
        nums = _slot_numbers(form.model_dump(), slot)
        if slot <= len(form.slot_imsis) and (own := form.slot_imsis[slot - 1]):
            nums["imsi"] = own
        db.add(SimIccid(sim_id=s.id, slot=slot, supplier_id=x.id, iccid=code, **nums,
                        imsis=[nums["imsi"]] if nums["imsi"] else None))  # fmt: skip
    _event(db, s.id, "added", ctx.user.email, to="available", note="Added by hand")
    if form.status != "available":
        if form.status not in svc.MOVES["available"]:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "status_not_allowed")
        changes = _move(s, form.status, StatusChange(**form.model_dump(include={
            "status", "assigned_to", "tenant_id", "subscriber_id", "order_ref"})), now)  # fmt: skip
        _event(db, s.id, "status", ctx.user.email, frm="available", to=form.status,
               changes=changes)  # fmt: skip
    _record(db, meta, ctx, "inventory.sim.added", "sim_card", s.id, None,
            {"iccid": s.iccid, "supplier": sup.code, **_snap(s), "status": s.status,
             "secrets": s.secret_fields, **({"iccids": all_iccids} if slots else {})})  # fmt: skip
    db.commit()
    return _detail(db, s)


@router.get("/sims/{sim_id}", response_model=SimDetail)
def get_sim(sim_id: str, db: DbDep, view: StockCtx) -> SimDetail:
    return _seen_by(view, _detail(db, _visible(view, _sim(db, sim_id))))


@router.get("/sims/by-iccid/{iccid}", response_model=SimDetail)
def get_sim_by_iccid(iccid: str, db: DbDep, view: StockCtx) -> SimDetail:
    digits = re.sub(r"\D", "", iccid)
    s = db.scalar(select(SimCard).where(SimCard.iccid == digits))
    if s is None:
        s = db.scalar(select(SimCard).join(SimIccid, SimIccid.sim_id == SimCard.id)
                      .where(SimIccid.iccid == digits))  # fmt: skip
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "sim_not_found")
    return _seen_by(view, _detail(db, _visible(view, s)))


def _visible(view: StockView, s: SimCard) -> SimCard:
    """A partner only finds SIMs allocated to it or below it (others look like they don't exist)."""
    if view.scope is not None and s.partner_id not in view.scope:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "sim_not_found")
    return s


def _seen_by(view: StockView, d: SimDetail) -> SimDetail:
    """A partner doesn't see what the SIM cost the platform, nor the load it came in."""
    if view.scope is None:
        return d
    return d.model_copy(update={"unit_cost": None, "batch": None, "batch_id": None})


@router.put("/sims/{sim_id}", response_model=SimDetail)
def update_sim(sim_id: str, form: SimUpdate, db: DbDep, meta: MetaDep, settings: SettingsDep,
               ctx: ManageCtx) -> SimDetail:  # fmt: skip
    s = _sim(db, sim_id)
    if s.status == "terminated":
        raise HTTPException(status.HTTP_409_CONFLICT, "sim_terminated")
    _check_tenant(db, form.tenant_id)
    if form.service_type != s.service_type:
        _check_service(_supplier(db, s.supplier_id), form.service_type)
    if form.supply_type is not None and form.supply_type != s.supply_type:
        _supply(_supplier(db, s.supplier_id), form.supply_type)
    before = _snap(s)
    for k, v in form.model_dump(exclude={"secrets"}).items():
        if k == "supply_type" and v is None:
            continue
        setattr(s, k, v)
    secret_changes = _apply_secrets(svc.crypto(settings), s, form.secrets)
    after = _snap(s)
    changed = {k: [before[k], after[k]] for k in SNAP if before[k] != after[k]}
    if secret_changes:
        changed["secrets"] = sorted(secret_changes)  # names only, never values
    if changed:
        _event(db, s.id, "edited", ctx.user.email, changes=changed)
        b, a = audit.diff(before, after)
        if secret_changes:
            a["secrets_changed"] = sorted(secret_changes)
        _record(db, meta, ctx, "inventory.sim.updated", "sim_card", s.id, b, a)
    db.commit()
    return _detail(db, s)


@router.post("/sims/{sim_id}/status", response_model=SimDetail)
def change_status(sim_id: str, form: StatusChange, db: DbDep, meta: MetaDep,
                  ctx: ManageCtx) -> SimDetail:  # fmt: skip
    s = _sim(db, sim_id)
    _check_tenant(db, form.tenant_id)
    frm = s.status
    if form.status != frm and form.status not in svc.MOVES[frm]:
        raise HTTPException(status.HTTP_409_CONFLICT, "status_not_allowed")
    if form.status != frm and promo_esims.out_on_promo(db, [s]):
        raise HTTPException(status.HTTP_409_CONFLICT, [PROMO_OUT])
    changes = _move(s, form.status, form, _now())
    if form.status != frm or changes:
        _event(db, s.id, "status" if form.status != frm else "assigned", ctx.user.email,
               frm=frm, to=form.status, changes=changes, note=form.note)  # fmt: skip
        _record(db, meta, ctx, "inventory.sim.status", "sim_card", s.id, {"status": frm},
                {"status": form.status, "note": form.note,
                 **{k: v[1] for k, v in changes.items()}})  # fmt: skip
    db.commit()
    return _detail(db, s)


@router.post("/sims/{sim_id}/secrets", response_model=SimSecrets)
def reveal(sim_id: str, db: DbDep, meta: MetaDep, settings: SettingsDep,
           ctx: SecretsCtx) -> SimSecrets:  # fmt: skip
    """The activation code, PIN and PUK in full. Written to the SIM's history and the audit log."""
    s = _sim(db, sim_id)
    values = svc.unseal(svc.crypto(settings), s.secrets_enc)
    _event(db, s.id, "secrets_viewed", ctx.user.email, changes={"fields": sorted(values)})
    _record(db, meta, ctx, "inventory.secrets.viewed", "sim_card", s.id, None,
            {"iccid": s.iccid, "fields": sorted(values)})  # fmt: skip
    db.commit()
    return SimSecrets(**values)


@router.post("/sims/bulk", response_model=BulkResult)
def bulk(form: BulkAction, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> BulkResult:
    """Change the status (and who has them) of many SIMs, picked by id or by pasted ICCIDs.
    apply=false only says what would happen."""
    _check_tenant(db, form.tenant_id)
    wanted_iccids: list[str] = []
    for raw in form.iccids:
        d = re.sub(r"\D", "", raw).rstrip()
        if d:
            wanted_iccids.append(d)
    sims: dict[str, SimCard] = {}
    for i in range(0, len(form.ids), CHUNK):
        for s in db.scalars(select(SimCard).where(SimCard.id.in_(form.ids[i : i + CHUNK]))):
            sims[s.id] = s
    found: set[str] = set()
    for i in range(0, len(wanted_iccids), CHUNK):
        for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(wanted_iccids[i : i + CHUNK]))):
            sims[s.id] = s
            found.add(s.iccid)
    not_found = list(dict.fromkeys(x for x in wanted_iccids if x not in found))
    not_allowed: list[dict[str, str]] = []
    same = 0
    todo: list[SimCard] = []
    with_brand = promo_esims.out_on_promo(db, sims.values())
    for s in sims.values():
        if s.status == form.status:
            same += 1
            if any(getattr(form, k) for k in ("assigned_to", "tenant_id", "subscriber_id",
                                              "order_ref")):  # fmt: skip
                todo.append(s)
        elif form.status in svc.MOVES[s.status] and s.id not in with_brand:
            todo.append(s)
        else:
            not_allowed.append({"iccid": s.iccid, "status": s.status})
    changed = 0
    if form.apply and todo:
        now = _now()
        for s in todo:
            frm = s.status
            changes = _move(s, form.status, form, now)
            if frm != form.status or changes:
                changed += 1
                _event(db, s.id, "status" if frm != form.status else "assigned", ctx.user.email,
                       frm=frm, to=form.status, changes=changes, note=form.note)  # fmt: skip
        _record(db, meta, ctx, "inventory.sim.bulk_status", "sim_card", "bulk", None,
                {"status": form.status, "sims": changed, "note": form.note,
                 "assigned_to": form.assigned_to,
                 "tenant_id": str(form.tenant_id) if form.tenant_id else None})  # fmt: skip
        db.commit()
    return BulkResult(applied=form.apply, matched=len(sims), changed=changed if form.apply
                      else len(todo), not_found=not_found[:1000], not_allowed=not_allowed[:1000],
                      same=same)  # fmt: skip


# ---------------------------------------------------------------- loading files


@router.get("/template")
def template(
    db: DbDep,
    ctx: ViewCtx,
    format: Format = "xlsx",
    supplier_id: str | None = None,
    form_factor: Form_ = "esim",
) -> Response:
    """A file to fill in, with every column the upload understands (only ICCID is required)."""
    sup = _supplier(db, supplier_id) if supplier_id else None
    name = f"sim-inventory-{sup.code.lower() if sup else 'upload'}-template"
    label = f"{sup.name} ({sup.code})" if sup else None
    slots = [x.name for _, x in _slots(db, sup)] if sup else []
    return _download(svc.template(format, label, form_factor, slots), name, format)


def _slots(db: Session, sup: Supplier) -> list[tuple[int, Supplier]]:
    """An S2P profile's suppliers in ICCID order; [] for an ordinary supplier."""
    if sup.kind != PROFILE:
        return []
    slots = profile_slots(db, sup.id)
    if not slots:
        raise HTTPException(status.HTTP_409_CONFLICT, "profile_has_no_suppliers")
    return slots


def _slot_numbers(values: dict[str, Any], slot: int) -> dict[str, Any]:
    """The IMSI and MSISDN of one slot: IMSI / MSISDN for slot 1, IMSI2 / MSISDN2 for 2, ..."""
    sfx = "" if slot == 1 else str(slot)
    return {"imsi": values.get(f"imsi{sfx}") if slot <= 3 else None,
            "msisdn": values.get(f"msisdn{sfx}") if slot <= 3 else None}  # fmt: skip


def _norm(s: str | None) -> str:
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


def _names_of(sup: Supplier) -> set[str]:
    names = {sup.code, sup.name, sup.short_name, sup.legal_name, *(sup.aliases or [])}
    return {_norm(n) for n in names if n} - {""}


@router.post("/imports", response_model=ImportCheck)
def import_file(
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ManageCtx,
    supplier_id: Annotated[str, Form()],
    form_factor: Annotated[Form_, Form()],
    service_type: Annotated[Service | None, Form()] = None,
    supply_type: Annotated[str | None, Form(max_length=10)] = None,
    reference: Annotated[str | None, Form(max_length=100)] = None,
    notes: Annotated[str | None, Form(max_length=2000)] = None,
    received_on: Annotated[date | None, Form()] = None,
    expires_on: Annotated[date | None, Form()] = None,
    unit_cost: Annotated[Decimal | None, Form(ge=0, le=100000)] = None,
    currency: Annotated[str | None, Form(pattern=r"^[A-Za-z]{3}$")] = None,
    on_duplicate: Annotated[Literal["skip", "update"], Form()] = "skip",
    skip_errors: Annotated[bool, Form()] = False,
    apply: Annotated[bool, Form()] = False,
) -> ImportCheck:
    """Check a supplier's file (apply=false: nothing is saved) or load it (apply=true).

    Every row is checked: ICCID format and check digit, numbers, PIN / PUK, service type,
    repeats in the file, and SIMs already in stock (skipped, or updated with on_duplicate=update
    when they are still untouched in stock from the same supplier). Rows with errors stop the
    load unless skip_errors is set, in which case only the good rows are loaded.

    supply_type (travel, local, iot) tags every SIM of the file; a supplier of several types
    must be given one, a supplier of one type needs none. SIMs updated from the file take it
    too (how stock loaded under the wrong type is put right)."""
    sup = _supplier(db, supplier_id)
    kind = _supply(sup, supply_type)
    offered = supplier_svc.sim_service_types(sup)
    if service_type is not None and service_type not in offered:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            [_not_offered(sup, service_type)])  # fmt: skip
    # A supplier with one kind of plan needs no Service Type column: its SIMs are all that kind.
    if service_type is None and len(offered) == 1:
        service_type = "F" if offered[0] == "F" else "D"
    limit = settings.max_upload_bytes * 20
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
    slots = _slots(db, sup)
    heads: dict[str, str] = {}
    for sn, x in slots:
        target = "iccid" if sn == 1 else f"iccid{sn}"
        for n in _names_of(x):
            for h in (n, f"{n}iccid", f"iccid{n}"):
                heads.setdefault(h, target)
    try:
        sheet = svc.read_sheet(file.filename or "", data, heads)
    except RateFileError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    parsed = svc.parse_sheet(sheet)
    names = _names_of(sup)
    seen: dict[str, int] = {}
    for p in parsed:
        if p.iccid:
            if p.iccid in seen:
                p.errors.append(f"Same ICCID as row {seen[p.iccid]}.")
            else:
                seen[p.iccid] = p.row
        for sn, code in p.slots.items():
            if sn > len(slots):
                p.errors.append(f"ICCID{sn} is filled, but " + (
                    f"this profile has {len(slots)} suppliers." if slots else
                    "only an S2P profile's SIMs have more than one ICCID."))  # fmt: skip
            elif code in seen and seen[code] != p.row:
                p.errors.append(f"ICCID{sn} is also in row {seen[code]}.")
            elif code == p.iccid or code in [c for j, c in p.slots.items() if j < sn]:
                p.errors.append(f"ICCID{sn} repeats another ICCID of this SIM.")
            else:
                seen[code] = p.row
        for sn in p.slot_imsis:
            if sn > max(len(slots), 1):
                p.errors.append(f"IMSIs for supplier {sn} are filled, but " + (
                    f"this profile has {len(slots)} suppliers." if slots else
                    "only an S2P profile's SIMs have more than one supplier."))  # fmt: skip
        for sn, x in slots[1:]:
            if sn not in p.slots and not any(e.startswith(f"ICCID{sn}") for e in p.errors):
                p.errors.append(f"No ICCID for {x.name} (column ICCID{sn}).")
        if "service_type" not in p.values and service_type is None and \
                not any(e.startswith("Service Type") for e in p.errors):  # fmt: skip
            p.errors.append("No Service Type: add the column or pick one for the whole file.")
        if (row_service := p.values.get("service_type")) and row_service not in offered:
            p.errors.append(f"Service Type {row_service}: {_not_offered(sup, row_service)}")
        if p.provider and _norm(p.provider) not in names:
            p.warnings.append(f"Provider in the file is “{p.provider}”, not {sup.name}.")
        if form_factor == "psim" and p.values.get("form_factor", "psim") == "psim" and \
                "activation_code" in p.secrets:  # fmt: skip
            p.warnings.append("Activation Code on a pSIM row: is this an eSIM?")
        st = p.values.get("status")
        if st == "terminated":
            p.warnings.append("Loaded as terminated: it can't be used.")

    existing: dict[str, SimCard] = {}
    iccids = [p.iccid for p in parsed if p.iccid]
    for i in range(0, len(iccids), CHUNK):
        for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(iccids[i : i + CHUNK]))):
            existing[s.iccid] = s
    # ICCIDs already on SIMs as one of their profile's ICCIDs.
    on_sims: dict[str, SimIccid] = {}
    every = [*iccids, *(c for p in parsed for c in p.slots.values())]
    for i in range(0, len(every), CHUNK):
        for r in db.scalars(select(SimIccid).where(SimIccid.iccid.in_(every[i : i + CHUNK]))):
            on_sims[r.iccid] = r
    more = [c for p in parsed for c in p.slots.values()]
    for i in range(0, len(more), CHUNK):
        for s in db.scalars(select(SimCard).where(SimCard.iccid.in_(more[i : i + CHUNK]))):
            existing[s.iccid] = s
    other_sups = _suppliers(db)
    action: dict[int, str] = {}
    for p in parsed:
        if p.errors or not p.iccid:
            continue
        old = existing.get(p.iccid)
        own = old.id if old is not None else None
        hit = on_sims.get(p.iccid)
        if hit is not None and hit.sim_id != own:
            p.errors.append("ICCID is already on another SIM.")
            continue
        for sn, code in p.slots.items():
            hit = on_sims.get(code)
            if (hit is not None and hit.sim_id != own) or code in existing:
                p.errors.append(f"ICCID{sn} is already on another SIM.")
        if p.errors:
            continue
        if old is None:
            action[p.row] = "new"
        elif old.supplier_id != sup.id:
            other = other_sups.get(old.supplier_id)
            p.errors.append(f"Already in stock from {other.name if other else 'another supplier'}.")
        elif on_duplicate == "update" and old.status in IN_STOCK:
            action[p.row] = "update"
        else:
            action[p.row] = "skip"
            p.warnings.append("Already in stock: skipped." if on_duplicate == "skip" else
                              f"Already in stock and {old.status}: left as it is.")  # fmt: skip

    errors = [p for p in parsed if p.errors]
    kinds: Counter[str] = Counter()
    preview: list[PreviewRow] = []
    for p in parsed:
        if p.row not in action or not p.iccid:
            continue
        form = p.values.get("form_factor", form_factor)
        service = (p.values.get("service_type", service_type)
                   or supplier_svc.default_sim_service(sup))  # fmt: skip
        kinds[f"{form}:{service}:{action[p.row]}"] += 1
        if len(preview) < 25:
            preview.append(PreviewRow(
                row=p.row, iccid=p.iccid, msisdn=p.values.get("msisdn"),
                imsi=p.values.get("imsi"), subscription_id=p.values.get("subscription_id"),
                service_type=service, form_factor=form,
                status=p.values.get("status", "available"), secrets=sorted(p.secrets),
                action=action[p.row], iccids=[p.slots[k] for k in sorted(p.slots)]))  # fmt: skip

    def issues(items: list[svc.ParsedSim], attr: str) -> list[RowIssue]:
        return [RowIssue(row=p.row, iccid=p.iccid, messages=getattr(p, attr))
                for p in items[:500]]  # fmt: skip

    count = Counter(action.values())
    batch_out: BatchOut | None = None
    if apply:
        if errors and not skip_errors:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "sim_file_has_errors")
        if not count["new"] and not count["update"]:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "sim_file_nothing_to_load")
        batch = SimImportBatch(
            id=str(uuid.uuid4()), supplier_id=sup.id, source="upload",
            filename=(file.filename or "")[:255] or None, form_factor=form_factor,
            service_type=service_type, supply_type=kind, reference=reference, notes=notes,
            rows=len(parsed),
            loaded=count["new"], updated=count["update"],
            skipped=count["skip"] + len(errors), status="loaded", created_by=ctx.user.email,
        )  # fmt: skip
        db.add(batch)
        db.flush()
        box = svc.crypto(settings)
        now = _now()
        new_rows: list[dict[str, Any]] = []
        slot_rows: list[dict[str, Any]] = []
        have_slots: dict[str, set[int]] = defaultdict(set)
        upd_ids = [existing[p.iccid].id for p in parsed
                   if action.get(p.row) == "update" and p.iccid and slots]  # fmt: skip
        for i in range(0, len(upd_ids), CHUNK):
            for sim_id, k in db.execute(
                select(SimIccid.sim_id, SimIccid.slot).where(
                    SimIccid.sim_id.in_(upd_ids[i : i + CHUNK])
                )
            ):
                have_slots[sim_id].add(k)  # fmt: skip
        ccy = (currency or sup.currency or "USD").upper()
        for p in parsed:
            act = action.get(p.row)
            if act is None or not p.iccid or p.errors:
                continue
            v = p.values
            sim_id = str(uuid.uuid4()) if act == "new" else existing[p.iccid].id
            codes = {1: p.iccid, **p.slots}
            for slot, x in slots:
                if slot not in have_slots[sim_id] and slot in codes:
                    nums = _slot_numbers(v, slot)
                    imsis = p.slot_imsis.get(slot) or ([nums["imsi"]] if nums["imsi"] else [])
                    slot_rows.append({"id": str(uuid.uuid4()), "sim_id": sim_id, "slot": slot,
                                      "supplier_id": x.id, "iccid": codes[slot], **nums,
                                      "imsi": imsis[0] if imsis else None,
                                      "imsis": imsis or None})  # fmt: skip
            if act == "new":
                enc, fields_ = svc.seal(box, p.secrets)
                st = v.get("status", "available")
                cost = v.get("unit_cost", unit_cost)
                new_rows.append({
                    "id": sim_id, "iccid": p.iccid, "supplier_id": sup.id,
                    "batch_id": batch.id, "form_factor": v.get("form_factor", form_factor),
                    "service_type": v.get("service_type", service_type)
                    or supplier_svc.default_sim_service(sup), "supply_type": kind, "status": st,
                    **{k: v.get(k) for k in ("msisdn", "msisdn2", "msisdn3", "imsi", "imsi2",
                                             "imsi3", "subscription_id", "eid", "lot", "notes",
                                             "assigned_to")},
                    "smdp_address": v.get("smdp_address") or (
                        sup.smdp_address if v.get("form_factor", form_factor) == "esim"
                        else None),
                    "lot": v.get("lot") or reference,
                    "secrets_enc": enc, "secret_fields": fields_,
                    "unit_cost": cost, "currency": ccy if cost is not None else None,
                    "received_on": v.get("received_on") or received_on or date.today(),
                    "expires_on": v.get("expires_on") or expires_on,
                    "assigned_at": now if st in ("assigned", "active", "suspended") else None,
                    "activated_at": now if st == "active" else None,
                    "terminated_at": now if st == "terminated" else None,
                    "status_changed_at": now, "extra": p.extra, "created_at": now,
                    "updated_at": now,
                })  # fmt: skip
            else:
                s = existing[p.iccid]
                before = _snap(s)
                for k in ("msisdn", "msisdn2", "msisdn3", "imsi", "imsi2", "imsi3",
                          "subscription_id", "eid", "lot", "notes", "smdp_address",
                          "service_type", "form_factor", "expires_on", "unit_cost"):  # fmt: skip
                    if v.get(k) is not None:
                        setattr(s, k, v[k])
                s.supply_type = kind
                if p.secrets:
                    cur = svc.unseal(box, s.secrets_enc)
                    cur.update(p.secrets)
                    s.secrets_enc, s.secret_fields = svc.seal(box, cur)
                if p.extra:
                    s.extra = {**(s.extra or {}), **p.extra}
                after = _snap(s)
                diff = {k: [before[k], after[k]] for k in SNAP if before[k] != after[k]}
                if p.secrets:
                    diff["secrets"] = sorted(p.secrets)
                if diff:
                    _event(db, s.id, "edited", ctx.user.email, changes=diff,
                           note=f"Updated from {batch.filename or 'a file'}")  # fmt: skip
        for i in range(0, len(new_rows), CHUNK):
            db.execute(insert(SimCard), new_rows[i : i + CHUNK])
        for i in range(0, len(slot_rows), CHUNK):
            db.execute(insert(SimIccid), slot_rows[i : i + CHUNK])
        _record(db, meta, ctx, "inventory.imported", "sim_import_batch", batch.id, None,
                {"supplier": sup.code, "file": batch.filename, "rows": batch.rows,
                 "loaded": batch.loaded, "updated": batch.updated, "skipped": batch.skipped,
                 "form_factor": form_factor, "supply_type": kind,
                 "reference": reference})  # fmt: skip
        db.commit()
        batch_out = _batch_out(db, batch)
    return ImportCheck(
        applied=apply, rows=len(parsed), new=count["new"], update=count["update"],
        skip=count["skip"], error_rows=len(errors),
        warning_rows=sum(1 for p in parsed if p.warnings), errors=issues(errors, "errors"),
        warnings=issues([p for p in parsed if p.warnings], "warnings"),
        columns=[ColumnMap(heading=h, field=f) for h, f in sheet.columns], by_kind=dict(kinds),
        preview=preview, batch=batch_out,
    )  # fmt: skip


@router.get("/imports", response_model=list[BatchOut])
def list_imports(db: DbDep, ctx: ViewCtx, supplier_id: str | None = None,
                 limit: Annotated[int, Query(ge=1, le=500)] = 100) -> list[BatchOut]:  # fmt: skip
    stmt = select(SimImportBatch).order_by(SimImportBatch.created_at.desc()).limit(limit)
    if supplier_id:
        stmt = stmt.where(SimImportBatch.supplier_id == supplier_id)
    batches = db.scalars(stmt).all()
    stock: dict[str | None, int] = dict(db.execute(  # type: ignore[arg-type]
        select(SimCard.batch_id, func.count()).where(
            SimCard.batch_id.in_([b.id for b in batches]), SimCard.status.in_(IN_STOCK))
        .group_by(SimCard.batch_id)).all())  # fmt: skip
    return [_batch_out(db, b, stock.get(b.id, 0)) for b in batches]


@router.get("/imports/{batch_id}", response_model=BatchOut)
def get_import(batch_id: str, db: DbDep, ctx: ViewCtx) -> BatchOut:
    b = db.get(SimImportBatch, batch_id)
    if b is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "batch_not_found")
    return _batch_out(db, b)


def _untouched(batch_id: str) -> Any:
    touched = select(SimEvent.sim_id).where(SimEvent.sim_id == SimCard.id,
                                            SimEvent.action != "added")  # fmt: skip
    return and_(SimCard.batch_id == batch_id, SimCard.status == "available",
                ~touched.exists())  # fmt: skip


@router.post("/imports/{batch_id}/undo", response_model=UndoResult)
def undo_import(batch_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> UndoResult:
    """Take a load's SIMs back out, as long as they are still untouched in stock. SIMs that
    have been given out or changed since stay (and are counted as kept)."""
    b = db.get(SimImportBatch, batch_id)
    if b is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "batch_not_found")
    if b.status == "undone":
        raise HTTPException(status.HTTP_409_CONFLICT, "batch_already_undone")
    ids = list(db.scalars(select(SimCard.id).where(_untouched(b.id))))
    for i in range(0, len(ids), CHUNK):
        db.execute(delete(SimCard).where(SimCard.id.in_(ids[i : i + CHUNK])))
    kept = db.scalar(select(func.count()).select_from(SimCard)
                     .where(SimCard.batch_id == b.id)) or 0  # fmt: skip
    b.status = "partly_undone" if kept else "undone"
    b.undone_at = _now()
    b.undone_by = ctx.user.email
    _record(db, meta, ctx, "inventory.import.undone", "sim_import_batch", b.id, None,
            {"removed": len(ids), "kept": kept})  # fmt: skip
    db.commit()
    return UndoResult(batch=_batch_out(db, b), removed=len(ids), kept=kept)


# ---------------------------------------------------------------- old system


@router.post("/legacy/import", response_model=LegacyResult)
async def legacy_import(form: LegacyIn, db: DbDep, meta: MetaDep, settings: SettingsDep,
                        ctx: ManageCtx) -> LegacyResult:  # fmt: skip
    """Bring over the old system's SIMs (simcardinventory and esim_inventory). ICCIDs already
    here are left alone. apply=false only shows what would happen."""
    cfg = geo_legacy.legacy_config(settings)
    if cfg is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "legacy_not_configured")
    try:
        data = await run_in_threadpool(svc.read_legacy, cfg)
    except geo_legacy.LegacyUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "legacy_unavailable") from exc
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "legacy_inventory_missing")
    default = _supplier(db, form.default_supplier_id) if form.default_supplier_id else None
    sups = list(_suppliers(db).values())
    by_name: dict[str, Supplier] = {}
    for s in sups:
        for n in _names_of(s):
            by_name.setdefault(n, s)

    parsed = [(svc.legacy_row(r), r) for r in data]
    existing: set[str] = set()
    iccids = [p.iccid for p, _ in parsed if p.iccid]
    for i in range(0, len(iccids), CHUNK):
        existing |= set(db.scalars(select(SimCard.iccid).where(
            SimCard.iccid.in_(iccids[i : i + CHUNK]))))  # fmt: skip
    providers: dict[str, LegacyProvider] = {}
    plan: dict[str, list[tuple[svc.ParsedSim, svc.LegacySim]]] = defaultdict(list)
    errors: list[RowIssue] = []
    n_err = n_exist = n_nosup = 0
    seen: set[str] = set()
    for p, r in parsed:
        label = p.provider or "(no provider)"
        sup = by_name.get(_norm(p.provider)) if p.provider else default
        lp = providers.setdefault(label, LegacyProvider(
            provider=label, rows=0, supplier_id=sup.id if sup else None,
            supplier_name=sup.name if sup else None))  # fmt: skip
        lp.rows += 1
        if p.errors or not p.iccid:
            n_err += 1
            if len(errors) < 50:
                errors.append(RowIssue(row=0, iccid=str(r.iccid or "")[:30],
                                       messages=[r.legacy_id, *p.errors]))  # fmt: skip
            continue
        if p.iccid in existing or p.iccid in seen:
            n_exist += 1
            continue
        if sup is None:
            n_nosup += 1
            continue
        seen.add(p.iccid)
        plan[sup.id].append((p, r))

    batches: list[BatchOut] = []
    if form.apply:
        box = svc.crypto(settings)
        now = _now()
        for sup_id, items in plan.items():
            sup = next(s for s in sups if s.id == sup_id)
            forms = Counter("esim" if "activation_code" in p.secrets else "psim" for p, _ in items)
            batch = SimImportBatch(id=str(uuid.uuid4()), supplier_id=sup_id, source="legacy",
                                   filename="Old system", form_factor=forms.most_common(1)[0][0],
                                   rows=len(items), loaded=len(items), status="loaded",
                                   created_by=ctx.user.email)  # fmt: skip
            db.add(batch)
            db.flush()
            rows: list[dict[str, Any]] = []
            for p, r in items:
                v = p.values
                enc, fields_ = svc.seal(box, p.secrets)
                form_ = "esim" if "activation_code" in p.secrets else (
                    "esim" if r.legacy_id.startswith("esim_inventory") else "psim")  # fmt: skip
                rows.append({
                    "id": str(uuid.uuid4()), "iccid": p.iccid, "supplier_id": sup_id,
                    "batch_id": batch.id, "form_factor": form_,
                    "service_type": v.get("service_type") or "D",
                    "status": v.get("status") or "available",
                    **{k: v.get(k) for k in ("msisdn", "msisdn2", "msisdn3", "imsi",
                                             "subscription_id", "smdp_address", "assigned_to",
                                             "subscriber_id", "order_ref", "assigned_at",
                                             "activated_at", "terminated_at")},
                    "secrets_enc": enc, "secret_fields": fields_,
                    "received_on": v.get("received_on") or date.today(),
                    "status_changed_at": now, "extra": {}, "legacy_id": r.legacy_id[:50],
                    "created_at": now, "updated_at": now,
                })  # fmt: skip
            for i in range(0, len(rows), CHUNK):
                db.execute(insert(SimCard), rows[i : i + CHUNK])
            _record(db, meta, ctx, "inventory.legacy_imported", "sim_import_batch", batch.id,
                    None, {"supplier": sup.code, "sims": len(items)})  # fmt: skip
            batches.append(_batch_out(db, batch, None))
        db.commit()
    return LegacyResult(
        applied=form.apply, rows=len(parsed), new=sum(len(v) for v in plan.values()),
        existing=n_exist, errors=n_err, no_supplier=n_nosup,
        providers=sorted(providers.values(), key=lambda x: -x.rows), sample_errors=errors,
        batches=batches,
    )  # fmt: skip
