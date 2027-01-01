"""Partners > Promo eSIMs: eSIMs a partner gives to a brand as QR coupons, with a plan on them
(app/services/promo_esims.py).

The partner itself and every account above it can see and run its issues. Viewing needs
promo.view; issuing, extending, taking back, marking as used and downloading the QR codes need
promo.manage (a QR code gives the eSIM away).
"""

from __future__ import annotations

import csv
import io
import re
import uuid
import zipfile
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

import segno
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import (
    PromoEsim,
    PromoEsimBatch,
    PromoVoucherDesign,
    SimCard,
    Tenant,
    TenantType,
)
from app.models.base import utcnow
from app.services import audit, finance, partners
from app.services import promo_esims as svc
from app.services.audit import RequestMeta
from app.services.media import media_url
from app.services.reseller_stock import StockRuleError

router = APIRouter(prefix="/promo-esims", tags=["promo eSIMs"])

ViewCtx = Annotated[SessionContext, Depends(require("promo.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("promo.manage"))]
State = Literal["issued", "opened", "activated", "expired", "returned"]
MAX_DAYS = 3 * 366


# ---------------------------------------------------------------- shapes


class PromoEsimFigures(BaseModel):
    issued: int
    waiting: int  # with the brand, the QR code not opened yet
    opened: int  # the QR code was opened, not in use yet
    activated: int
    expired: int  # unused and past the end: to take back
    expired_opened: int  # of those, someone has seen the activation code
    returned: int
    plan_cost: Decimal
    fees: Decimal
    cost: Decimal


class PromoEsimAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    parent_name: str | None
    own: bool
    logo_url: str | None
    issues: int
    running: int  # issues still open with the brand
    due: int  # issues with eSIMs to take back
    figures: PromoEsimFigures


class PromoEsimBatchOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    number: str
    name: str
    brand_name: str
    brand_contact: str | None
    brand_email: str | None
    note: str | None
    plan_name: str
    data_label: str | None
    validity_days: int
    price: Decimal | None
    currency: str
    plan_cost: Decimal | None  # per activation, when it was issued
    fees: Decimal
    issued_at: datetime
    issued_by: str | None
    expires_at: datetime
    design_id: str | None
    state: Literal["running", "due", "closed"]
    figures: PromoEsimFigures


class PromoEsimList(BaseModel):
    can_issue: bool
    free: int  # eSIMs in stock that could be given away
    totals: PromoEsimFigures
    currency: str | None
    items: list[PromoEsimBatchOut]


class PromoEsimPlan(BaseModel):
    bundle_id: str
    area: str
    name: str
    catalogue_name: str
    data_label: str
    validity_days: int
    price: Decimal | None
    currency: str | None
    cost: Decimal | None  # what the partner pays for the plan
    fees: Decimal  # the eSIM charges on its rate card
    free: int  # eSIMs in stock that can carry it
    problem: Literal["no_card", "no_cost"] | None


class PromoEsimIssueIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    brand_name: str = Field(min_length=1, max_length=120)
    brand_contact: str | None = Field(default=None, max_length=120)
    brand_email: EmailStr | None = None
    note: str | None = Field(default=None, max_length=500)
    bundle_id: str = Field(max_length=36)
    area: str = Field(default="", max_length=40)
    # That many of the oldest free eSIMs, or exactly these.
    quantity: int | None = Field(default=None, ge=1, le=svc.MAX_ISSUE)
    iccids: list[str] = Field(default_factory=list, max_length=svc.MAX_ISSUE)
    # How long the brand has: until the end of the day this many days from today.
    days: int = Field(ge=1, le=730)
    apply: bool = False

    @field_validator("name", "brand_name", "brand_contact", "note", mode="before")
    @classmethod
    def _trim(cls, v: Any) -> Any:
        return v.strip() if isinstance(v, str) else v


class PromoEsimIssueOut(BaseModel):
    applied: bool
    matched: int
    free: int
    problems: list[str]
    expires_at: datetime
    batch: PromoEsimBatchOut | None = None


class PromoEsimRow(BaseModel):
    id: str
    sim_id: str
    iccid: str
    state: State
    opened_at: datetime | None
    activated_at: datetime | None
    activated_how: str | None
    returned_at: datetime | None
    returned_by: str | None
    cost: Decimal | None


class PromoEsimDetail(BaseModel):
    batch: PromoEsimBatchOut
    items: list[PromoEsimRow]
    total: int


class PromoEsimCode(BaseModel):
    no: int  # its place in the issue, the same on every print
    iccid: str
    url: str
    state: State


class PromoEsimPrintIn(BaseModel):
    design_id: str | None = Field(default=None, max_length=36)  # remembered for the next print


class PromoEsimCodes(BaseModel):
    """What the printed vouchers need (the look comes from a voucher design)."""

    batch: PromoEsimBatchOut
    codes: list[PromoEsimCode]


class PromoEsimExtendIn(BaseModel):
    days: int = Field(ge=1, le=730)


class PromoEsimTakeBackIn(BaseModel):
    iccids: list[str] = Field(default_factory=list, max_length=svc.MAX_ISSUE)
    include_opened: bool = False  # also those whose activation code someone has seen
    early: bool = False  # before the end day
    apply: bool = False


class PromoEsimTakeBackOut(BaseModel):
    applied: bool
    returned: int
    opened_left: int
    batch: PromoEsimBatchOut


class PromoEsimUsedIn(BaseModel):
    iccids: list[str] = Field(min_length=1, max_length=svc.MAX_ISSUE)


class PromoEsimUsedOut(BaseModel):
    activated: int
    problems: list[str]
    batch: PromoEsimBatchOut


class PromoEsimCheckOut(BaseModel):
    checked: int
    activated: int
    failed: int
    no_api: list[str]
    batch: PromoEsimBatchOut


class PromoEsimReportRow(BaseModel):
    key: str
    label: str
    currency: str
    issued: int
    opened: int
    activated: int
    returned: int
    plan_cost: Decimal
    fees: Decimal
    cost: Decimal
    revenue: Decimal = Decimal(0)
    retail: Decimal


class PromoEsimReport(BaseModel):
    start: date
    end: date
    by: str
    rows: list[PromoEsimReportRow]
    totals: list[PromoEsimReportRow]  # one per currency


# ---------------------------------------------------------------- helpers


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _batch(db: Session, ctx: SessionContext, tenant_id: uuid.UUID, batch_id: str
           ) -> tuple[Tenant, PromoEsimBatch]:  # fmt: skip
    t = tenant_in_scope(db, ctx, tenant_id)
    b = db.get(PromoEsimBatch, batch_id)
    if b is None or b.tenant_id != t.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t, b


def _figures(f: svc.Figures | None) -> PromoEsimFigures:
    f = f or svc.Figures()
    return PromoEsimFigures(
        issued=f.issued, waiting=f.waiting, opened=f.opened, activated=f.activated,
        expired=f.expired, expired_opened=f.expired_opened, returned=f.returned,
        plan_cost=f.plan_cost, fees=f.fees, cost=f.cost,
    )  # fmt: skip


def _batch_out(b: PromoEsimBatch, f: svc.Figures | None) -> PromoEsimBatchOut:
    f = f or svc.Figures()
    return PromoEsimBatchOut(
        id=b.id, tenant_id=b.tenant_id, number=b.number, name=b.name, brand_name=b.brand_name,
        brand_contact=b.brand_contact, brand_email=b.brand_email, note=b.note,
        plan_name=b.plan_name, data_label=b.data_label, validity_days=b.validity_days,
        price=b.price, currency=b.currency, plan_cost=b.plan_cost, fees=b.fees,
        issued_at=b.issued_at, issued_by=b.issued_by, expires_at=b.expires_at,
        design_id=b.design_id, figures=_figures(f),
        state="due" if f.expired else "running" if f.out else "closed",
    )  # fmt: skip


def _one(db: Session, b: PromoEsimBatch) -> PromoEsimBatchOut:
    return _batch_out(b, svc.figures(db, PromoEsim.batch_id == b.id).get(b.id))


def _add(total: svc.Figures, f: svc.Figures) -> None:
    for k in ("issued", "waiting", "opened", "activated", "expired", "expired_opened",
              "returned", "plan_cost", "fees"):  # fmt: skip
        setattr(total, k, getattr(total, k) + getattr(f, k))


def _iccids(raw: list[str]) -> list[str]:
    return list(dict.fromkeys(d for x in raw if (d := re.sub(r"\D", "", x))))


def _log(db: Session, ctx: SessionContext, meta: RequestMeta, b: PromoEsimBatch, action: str,
         **after: Any) -> None:  # fmt: skip
    audit.record(
        db, action=f"promo_esims.{action}", meta=meta, tenant_id=b.tenant_id,
        actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="promo_esim_batch",
        entity_id=b.id, after={"number": b.number, "brand": b.brand_name, **after},
    )  # fmt: skip


def _claim_url(request: Request, settings: SettingsDep, token: str) -> str:
    base = (settings.public_base_url or str(request.base_url)).rstrip("/")
    return f"{base}/store-api/v1/claim/{token}"


# ---------------------------------------------------------------- looking


@router.get("", response_model=list[PromoEsimAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[PromoEsimAccount]:
    """Every partner the caller can see, with what its promotional eSIMs are doing."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = [t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
            if svc.can_issue(t)]  # fmt: skip
    tids = [t.id for t in rows] or [uuid.uuid4()]
    parents = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    figs = svc.figures(db, PromoEsim.tenant_id.in_(tids), by=PromoEsim.tenant_id)
    per = svc.figures(db, PromoEsim.tenant_id.in_(tids))
    owned = select(PromoEsimBatch.id, PromoEsimBatch.tenant_id)
    owners = dict(db.execute(owned.where(PromoEsimBatch.tenant_id.in_(tids))).tuples().all())
    out = []
    for t in rows:
        mine = [per.get(i, svc.Figures()) for i, owner in owners.items() if owner == t.id]
        up = parents.get(t.parent_id) if t.parent_id else None
        out.append(PromoEsimAccount(
            id=t.id, name=t.name, type=t.type.value, own=t.id == ctx.user.tenant_id,
            parent_name=up.name if up and up.type is not TenantType.PLATFORM else None,
            logo_url=media_url(t.logo_file), issues=len(mine),
            running=sum(1 for f in mine if f.out and not f.expired),
            due=sum(1 for f in mine if f.expired), figures=_figures(figs.get(t.id)),
        ))  # fmt: skip
    out.sort(key=lambda a: (not a.own, a.name.lower()))
    return out


@router.get("/{tenant_id}", response_model=PromoEsimList)
def batches(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> PromoEsimList:
    """A partner's issues, those with eSIMs to take back first, then the newest."""
    t = tenant_in_scope(db, ctx, tenant_id)
    figs = svc.figures(db, PromoEsim.tenant_id == t.id)
    rows = db.scalars(select(PromoEsimBatch).where(PromoEsimBatch.tenant_id == t.id)
                      .order_by(PromoEsimBatch.issued_at.desc()))  # fmt: skip
    items = [_batch_out(b, figs.get(b.id)) for b in rows]
    items.sort(key=lambda b: b.state != "due")
    total = svc.Figures()
    for f in figs.values():
        _add(total, f)
    free = db.scalar(select(func.count()).select_from(svc.pool(t).subquery())) or 0
    currencies = [b.currency for b in items]
    return PromoEsimList(
        can_issue=svc.can_issue(t) and "promo.manage" in ctx.permissions,
        free=free if svc.can_issue(t) else 0, totals=_figures(total),
        currency=max(set(currencies), key=currencies.count) if currencies else None, items=items,
    )  # fmt: skip


@router.get("/{tenant_id}/plans", response_model=list[PromoEsimPlan])
def plans(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> list[PromoEsimPlan]:
    """The partner's plans that can go on promotional eSIMs, with what each one costs it."""
    t = tenant_in_scope(db, ctx, tenant_id)
    if not svc.can_issue(t):
        return []
    ids = svc.pool(t).subquery()
    free: dict[tuple[str, str], int] = {
        (s, k): int(n) for s, k, n in db.execute(
            select(SimCard.supplier_id, SimCard.supply_type, func.count())
            .where(SimCard.id.in_(select(ids.c.id)))
            .group_by(SimCard.supplier_id, SimCard.supply_type)).tuples()
    }  # fmt: skip
    currency = svc.currency_of(db, t)  # the rate card's: plans are costed and priced in it
    out = []
    for o in svc.options(db, t):
        p = o.plan
        n = sum(v for (sid, kind), v in free.items()
                if kind == p.supply_type and p.supplier_id in (None, sid))  # fmt: skip
        out.append(PromoEsimPlan(
            bundle_id=p.bundle_id, area=p.area, name=p.name, catalogue_name=p.catalogue_name,
            data_label="Unlimited" if p.data_unlimited else
            f"{p.data_amount.normalize():f} {p.data_unit}",
            validity_days=p.validity_days, price=p.price, currency=currency, cost=o.cost,
            fees=o.fees, free=n, problem=o.problem,
        ))  # fmt: skip
    return out


REPORT_CSV = ["Name", "Currency", "eSIMs issued", "QR codes opened", "Activated", "Taken back",
              "Plan cost", "eSIM charges", "Total cost", "Revenue", "Net",
              "Retail value"]  # fmt: skip


@router.get("/{tenant_id}/report", response_model=PromoEsimReport)
def report(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    start: Annotated[date | None, Query()] = None,
    end: Annotated[date | None, Query()] = None,
    by: Literal["brand", "issue", "plan", "month"] = "brand",
    format: Literal["json", "csv"] = "json",
) -> PromoEsimReport | Response:
    """What the partner's promotional eSIMs cost it from start to end: no revenue comes in."""
    t = tenant_in_scope(db, ctx, tenant_id)
    end = end or utcnow().date()
    start = start or end - timedelta(days=89)
    if start > end or (end - start).days > MAX_DAYS:
        raise _bad("Pick a start day before the end day, three years apart at most.")

    def out(r: svc.ReportRow) -> PromoEsimReportRow:
        return PromoEsimReportRow(
            key=r.key, label=r.label, currency=r.currency, issued=r.issued, opened=r.opened,
            activated=r.activated, returned=r.returned, plan_cost=r.plan_cost, fees=r.fees,
            cost=r.plan_cost + r.fees, retail=r.retail,
        )  # fmt: skip

    rows = [out(r) for r in svc.report(db, [t.id], start, end, by)]
    totals: dict[str, PromoEsimReportRow] = {}
    for r in rows:
        s = totals.setdefault(r.currency, out(svc.ReportRow("total", "Total", r.currency)))
        for k in ("issued", "opened", "activated", "returned", "plan_cost", "fees", "cost",
                  "retail"):  # fmt: skip
            setattr(s, k, getattr(s, k) + getattr(r, k))
    if format == "csv":
        lines = [[_cell(r.label), r.currency, r.issued, r.opened, r.activated, r.returned,
                  _m(r.plan_cost), _m(r.fees), _m(r.cost), _m(r.revenue), _m(-r.cost),
                  _m(r.retail)] for r in [*rows, *totals.values()]]  # fmt: skip
        return _file(finance.to_csv(REPORT_CSV, lines).encode(), "text/csv; charset=utf-8",
                     f"promo-esims-{start}-to-{end}.csv")  # fmt: skip
    return PromoEsimReport(start=start, end=end, by=by, rows=rows, totals=list(totals.values()))


def _m(v: Decimal) -> float | None:
    return finance.money(v)


def _cell(v: str) -> str:
    """A name someone typed, so a spreadsheet can't read it as a formula."""
    return f"'{v}" if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


def _file(data: bytes, media: str, name: str) -> Response:
    heads = {"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"}
    return Response(data, media_type=media, headers=heads)


# ---------------------------------------------------------------- issuing


@router.post("/{tenant_id}", response_model=PromoEsimIssueOut)
def issue(tenant_id: uuid.UUID, form: PromoEsimIssueIn, db: DbDep, ctx: ManageCtx, meta: MetaDep
          ) -> PromoEsimIssueOut:  # fmt: skip
    """Issue eSIMs to a brand with a plan on them. apply=false only says what would happen."""
    t = tenant_in_scope(db, ctx, tenant_id)
    want = (form.bundle_id, form.area)
    opt = next((o for o in svc.options(db, t) if (o.plan.bundle_id, o.plan.area) == want), None)
    if opt is None:
        raise _bad("Pick one of this partner's plans.")
    try:
        got = svc.issue(
            db, t, opt, name=form.name, brand_name=form.brand_name,
            brand_contact=form.brand_contact or None, brand_email=form.brand_email,
            note=form.note or None, quantity=None if form.iccids else form.quantity,
            iccids=_iccids(form.iccids), days=form.days, apply=form.apply, actor=ctx.user.email,
        )  # fmt: skip
    except (svc.PromoError, StockRuleError) as e:
        db.rollback()
        raise _bad(str(e)) from None
    if got.batch is not None:
        _log(db, ctx, meta, got.batch, "issue", plan=got.batch.plan_name, esims=len(got.ids),
             until=got.batch.expires_at.date().isoformat())  # fmt: skip
        db.commit()
    return PromoEsimIssueOut(
        applied=got.batch is not None, matched=len(got.ids), free=got.free,
        problems=got.problems[:200], expires_at=svc.end_of(form.days),
        batch=_one(db, got.batch) if got.batch is not None else None,
    )  # fmt: skip


# ---------------------------------------------------------------- one issue


@router.get("/{tenant_id}/{batch_id}", response_model=PromoEsimDetail)
def detail(
    tenant_id: uuid.UUID,
    batch_id: str,
    db: DbDep,
    ctx: ViewCtx,
    show: Annotated[State | None, Query()] = None,
    q: Annotated[str | None, Query(max_length=40)] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=500)] = 50,
) -> PromoEsimDetail:
    _, b = _batch(db, ctx, tenant_id, batch_id)
    stmt = (
        select(PromoEsim)
        .join(PromoEsimBatch, PromoEsimBatch.id == PromoEsim.batch_id)
        .where(PromoEsim.batch_id == b.id)
    )
    if show:
        stmt = stmt.where(svc.in_state(show, utcnow()))
    if q and (digits := re.sub(r"\D", "", q)):
        stmt = stmt.where(PromoEsim.iccid.contains(digits))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.order_by(PromoEsim.iccid).offset((page - 1) * size).limit(size))
    return PromoEsimDetail(batch=_one(db, b), total=total, items=[
        PromoEsimRow(
            id=r.id, sim_id=r.sim_id, iccid=r.iccid, state=svc.state(r, b),
            opened_at=r.opened_at, activated_at=r.activated_at, activated_how=r.activated_how,
            returned_at=r.returned_at, returned_by=r.returned_by,
            cost=(r.plan_cost or Decimal(0)) + (r.fees or Decimal(0))
            if r.status == "activated" else None,
        ) for r in rows
    ])  # fmt: skip


def _out_rows(db: Session, b: PromoEsimBatch) -> list[PromoEsim]:
    """The eSIMs whose QR code still works."""
    if b.expires_at <= utcnow():
        raise _bad("This promotion has ended, so its QR codes no longer work. Give it more time"
                   " first.")  # fmt: skip
    out = select(PromoEsim).where(PromoEsim.batch_id == b.id, PromoEsim.status == "issued")
    return list(db.scalars(out.order_by(PromoEsim.iccid)))


@router.post("/{tenant_id}/{batch_id}/codes", response_model=PromoEsimCodes)
def codes(tenant_id: uuid.UUID, batch_id: str, request: Request, db: DbDep, settings: SettingsDep,
          ctx: ManageCtx, meta: MetaDep, form: PromoEsimPrintIn | None = None
          ) -> PromoEsimCodes:  # fmt: skip
    """The QR codes still working, to print as vouchers (kept in the audit log)."""
    t, b = _batch(db, ctx, tenant_id, batch_id)
    rows = _out_rows(db, b)
    if form and form.design_id:
        design = db.get(PromoVoucherDesign, form.design_id)
        if design is not None and design.tenant_id == t.id:
            b.design_id = design.id
    _log(db, ctx, meta, b, "print", codes=len(rows))
    db.commit()
    every = select(PromoEsim.id).where(PromoEsim.batch_id == b.id).order_by(PromoEsim.iccid)
    no = {i: n for n, i in enumerate(db.scalars(every), 1)}
    return PromoEsimCodes(
        batch=_one(db, b),
        codes=[PromoEsimCode(no=no[r.id], iccid=r.iccid,
                             url=_claim_url(request, settings, r.token), state=svc.state(r, b))
               for r in rows],
    )  # fmt: skip


@router.post("/{tenant_id}/{batch_id}/download")
def download(
    tenant_id: uuid.UUID, batch_id: str, request: Request, db: DbDep, settings: SettingsDep,
    ctx: ManageCtx, meta: MetaDep,
    format: Annotated[Literal["csv", "zip"], Query()] = "zip",
) -> Response:  # fmt: skip
    """The QR codes for the brand: a list of links (csv), or that list and a picture of each
    code (zip)."""
    _, b = _batch(db, ctx, tenant_id, batch_id)
    rows = _out_rows(db, b)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["No", "ICCID", "Plan", "Use before (UTC)", "Link in the QR code"])
    links = [_claim_url(request, settings, r.token) for r in rows]
    last = b.expires_at.date().isoformat()
    for i, (r, link) in enumerate(zip(rows, links, strict=True), 1):
        w.writerow([i, f"'{r.iccid}", _cell(b.plan_name), last, link])
    _log(db, ctx, meta, b, "download", codes=len(rows), format=format)
    db.commit()
    data = buf.getvalue().encode("utf-8-sig")
    name = f"{b.number}-{re.sub(r'[^A-Za-z0-9]+', '-', b.brand_name).strip('-') or 'brand'}"
    if format == "csv":
        return _file(data, "text/csv; charset=utf-8", f"{name}.csv")
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{name}.csv", data)
        for i, (r, link) in enumerate(zip(rows, links, strict=True), 1):
            png = io.BytesIO()
            segno.make(link, error="m").save(png, kind="png", scale=10, border=4)
            z.writestr(f"qr/{i:04d}-{r.iccid}.png", png.getvalue())
    return _file(out.getvalue(), "application/zip", f"{name}.zip")


@router.post("/{tenant_id}/{batch_id}/extend", response_model=PromoEsimBatchOut)
def extend(tenant_id: uuid.UUID, batch_id: str, form: PromoEsimExtendIn, db: DbDep,
           ctx: ManageCtx, meta: MetaDep) -> PromoEsimBatchOut:  # fmt: skip
    """More time for the brand: the QR codes work until the new day."""
    _, b = _batch(db, ctx, tenant_id, batch_id)
    before = b.expires_at.date().isoformat()
    try:
        svc.extend(db, b, form.days)
    except svc.PromoError as e:
        raise _bad(str(e)) from None
    _log(db, ctx, meta, b, "extend", was=before, until=b.expires_at.date().isoformat())
    db.commit()
    return _one(db, b)


@router.post("/{tenant_id}/{batch_id}/take-back", response_model=PromoEsimTakeBackOut)
def take_back(tenant_id: uuid.UUID, batch_id: str, form: PromoEsimTakeBackIn, db: DbDep,
              ctx: ManageCtx, meta: MetaDep) -> PromoEsimTakeBackOut:  # fmt: skip
    """Unused eSIMs back into the partner's stock, without the plan. apply=false only counts."""
    _, b = _batch(db, ctx, tenant_id, batch_id)
    try:
        got = svc.take_back(db, b, iccids=_iccids(form.iccids) or None, early=form.early,
                            include_opened=form.include_opened, apply=form.apply,
                            actor=ctx.user.email)  # fmt: skip
    except svc.PromoError as e:
        raise _bad(str(e)) from None
    if form.apply and got.returned:
        _log(db, ctx, meta, b, "take_back", esims=len(got.returned),
             opened_too=form.include_opened, early=form.early)  # fmt: skip
        db.commit()
    return PromoEsimTakeBackOut(applied=form.apply, returned=len(got.returned),
                                opened_left=got.opened, batch=_one(db, b))  # fmt: skip


@router.post("/{tenant_id}/{batch_id}/activated", response_model=PromoEsimUsedOut)
def mark_activated(tenant_id: uuid.UUID, batch_id: str, form: PromoEsimUsedIn, db: DbDep,
                   ctx: ManageCtx, meta: MetaDep) -> PromoEsimUsedOut:  # fmt: skip
    """Mark eSIMs as activated by hand, when the supplier can't tell: their plans start now."""
    _, b = _batch(db, ctx, tenant_id, batch_id)
    done, problems = svc.activate_iccids(db, b, _iccids(form.iccids), ctx.user.email)
    if done:
        _log(db, ctx, meta, b, "activated", esims=done, how="manual")
        db.commit()
    return PromoEsimUsedOut(activated=done, problems=problems[:200], batch=_one(db, b))


@router.post("/{tenant_id}/{batch_id}/check", response_model=PromoEsimCheckOut)
def check(tenant_id: uuid.UUID, batch_id: str, db: DbDep, settings: SettingsDep, ctx: ManageCtx
          ) -> PromoEsimCheckOut:  # fmt: skip
    """Ask the supplier which of the eSIMs still out are installed; those are activated."""
    _, b = _batch(db, ctx, tenant_id, batch_id)
    res = svc.check(db, settings, b, actor=ctx.user.email)
    db.commit()
    return PromoEsimCheckOut(checked=res.checked, activated=len(res.installed), failed=res.failed,
                             no_api=res.no_api, batch=_one(db, b))  # fmt: skip
