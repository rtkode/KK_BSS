"""Prepaid wallets (Partners > Wallets, the Wallet tab on a partner, the low-balance notice).

- `GET  /wallets`                    the caller's own wallet (when it pays by wallet) and the
                                     wallets of every account below it
- `GET  /wallets/me`                 the caller's own wallet state, for the notice at the top
- `GET  /wallets/{id}`               one wallet: balance, what is held, recent totals, ledger
- `GET  /wallets/{id}/entries`       the ledger, page by page (`before`), or as CSV (`.csv`)
- `POST /wallets/{id}/top-ups`       money received: add it (the account above only)
- `POST /wallets/{id}/adjustments`   a correction in or out, with a reason (the account above)
- `PUT  /wallets/{id}/settings`      the low-balance alert level, and the currency while unused

Seeing a wallet needs `wallet.view` and the account to be the caller's own or below it. Changing
one needs `wallet.manage` and the wallet to be held with the caller's account: only the account
straight above (the one that receives the money) tops it up. Nobody tops up their own wallet.

The account itself sees its ledger with the reference of each top-up, never the notes the
account above keeps on it, nor who in the account above entered it.
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import (
    CurrentDep,
    DbDep,
    MailerDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    tenant_in_scope,
)
from app.models import (
    MvnoCharge,
    StoreOrder,
    Tenant,
    TenantProfile,
    TenantType,
    Wallet,
    WalletEntry,
)
from app.models.base import utcnow
from app.services import audit, finance, mvno, partners, storefronts
from app.services import wallets as svc
from app.services.media import media_url

router = APIRouter(prefix="/wallets", tags=["wallets"])

ViewCtx = Annotated[SessionContext, Depends(require("wallet.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("wallet.manage"))]
SERVICE_NAMES = {"esim": "eSIM", "mvno": "MVNO"}
Money = Annotated[Decimal, Field(max_digits=12, decimal_places=2)]


# ---------------------------------------------------------------- shapes


class WalletOut(BaseModel):
    tenant_id: uuid.UUID
    name: str
    type: str
    logo_url: str | None
    parent_name: str | None  # the account it is held with (None: the platform)
    own: bool
    on_wallet: bool  # the account pays by wallet now (else the wallet is kept for its history)
    currency: str
    balance: float
    reserved: float
    available: float
    threshold: float | None
    state: Literal["ok", "low", "paused"]
    refused_sales: int
    paused_since: datetime | None
    last_refused_at: datetime | None
    last_refusal_reason: str | None
    last_top_up_at: datetime | None
    can_manage: bool
    can_change_currency: bool


class WalletList(BaseModel):
    wallets: list[WalletOut]
    # Accounts below on wallet billing whose wallet is low or sales paused.
    attention: int
    can_manage: bool


class EntryOut(BaseModel):
    id: int
    created_at: datetime
    kind: str
    amount: float
    balance_after: float
    currency: str
    order_id: str | None
    order_number: str | None
    seller_name: str | None
    description: str | None
    reference: str | None
    service: Literal["esim", "mvno"] | None  # what a sale (or its refund) was for
    note: str | None  # the account above's own note: not shown to the account itself
    created_by: str | None  # who entered it; the account itself sees the account above's name


class ServiceSpend(BaseModel):
    amount: float  # sales less refunds
    count: int  # sales


class HiddenPlans(BaseModel):
    """What the account's own shop leaves out because a wallet can't pay for it."""

    hidden: int
    total: int


class HoldOut(BaseModel):
    service: Literal["esim", "mvno"]
    order_id: str
    order_number: str | None
    amount: float
    created_at: datetime


class Period(BaseModel):
    days: int
    top_ups: float
    sales: float  # money out for sales (positive)
    refunds: float
    adjustments: float
    sale_count: int
    esim: ServiceSpend
    mvno: ServiceSpend


class WalletDetail(BaseModel):
    wallet: WalletOut
    plans: HiddenPlans | None  # null: no open shop taking live payments
    period: Period
    holds: list[HoldOut]
    entries: list[EntryOut]
    more: bool


class TopUpIn(BaseModel):
    amount: Money = Field(gt=0)
    reference: str | None = Field(default=None, max_length=100)
    note: str | None = Field(default=None, max_length=2000)


class AdjustIn(BaseModel):
    amount: Money
    reason: str = Field(min_length=3, max_length=2000)


class SettingsIn(BaseModel):
    threshold: Money = Field(gt=0)
    currency: str | None = Field(default=None, min_length=3, max_length=3)


class MeOut(BaseModel):
    on_wallet: bool
    state: Literal["ok", "low", "paused"] | None = None
    available: float | None = None
    currency: str | None = None
    threshold: float | None = None
    refused_sales: int = 0


# ---------------------------------------------------------------- helpers


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(svc.cents(v))


def _holds_with_caller(db: Session, ctx: SessionContext, t: Tenant) -> bool:
    return t.parent_id == ctx.user.tenant_id


def _used(db: Session, tenant_id: uuid.UUID) -> bool:
    return db.scalar(select(WalletEntry.id).where(WalletEntry.tenant_id == tenant_id).limit(1)
                     ) is not None  # fmt: skip


def _out(db: Session, ctx: SessionContext, t: Tenant, w: Wallet,
         parents: dict[uuid.UUID, Tenant] | None = None) -> WalletOut:  # fmt: skip
    parent = (parents or {}).get(t.parent_id) if t.parent_id else None
    if parent is None and t.parent_id:
        parent = db.get(Tenant, t.parent_id)
    manage = ("wallet.manage" in ctx.permissions and _holds_with_caller(db, ctx, t)
              and svc.on_wallet(db, t.id))  # fmt: skip
    return WalletOut(
        tenant_id=t.id, name=t.name, type=t.type.value, logo_url=media_url(t.logo_file),
        parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
        own=t.id == ctx.user.tenant_id, on_wallet=svc.on_wallet(db, t.id), currency=w.currency,
        balance=float(svc.cents(w.balance)), reserved=float(svc.cents(w.reserved)),
        available=float(svc.available(w)), threshold=_f(w.low_balance_threshold),
        state=svc.state(w), refused_sales=w.refused_sales, paused_since=w.paused_since,
        last_refused_at=w.last_refused_at, last_refusal_reason=w.last_refusal_reason,
        last_top_up_at=w.last_top_up_at, can_manage=manage,
        can_change_currency=manage and not _used(db, t.id) and svc.cents(w.reserved) == 0,
    )  # fmt: skip


def _wallet_tenant(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> tuple[Tenant, Wallet]:
    """An account the caller may see, and its wallet (opened for an account on wallet billing
    that has none yet)."""
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    w = db.get(Wallet, t.id)
    if w is None:
        if not svc.on_wallet(db, t.id):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "no_wallet")
        w = svc.ensure(db, t.id)
    return t, w


def _manageable(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> tuple[Tenant, Wallet]:
    t, w = _wallet_tenant(db, ctx, tenant_id)
    if t.id == ctx.user.tenant_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "own_account")
    # Prepaid (the platform's payment gateway) and postpaid (invoices) accounts have no wallet
    # in use: what's left of an old one is kept for its history but can't be topped up.
    if not svc.on_wallet(db, t.id):
        raise HTTPException(status.HTTP_409_CONFLICT, ["not_on_wallet"])
    if not _holds_with_caller(db, ctx, t):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "not_held_here")
    return t, w


def _names(db: Session, ids: set[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    ids_ = {i for i in ids if i}
    if not ids_:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids_)))}


def _entries_out(db: Session, ctx: SessionContext, t: Tenant,
                 rows: list[WalletEntry]) -> list[EntryOut]:  # fmt: skip
    above = t.id != ctx.user.tenant_id  # the caller is the account above (or higher)
    sellers = _names(db, {e.seller_id for e in rows})
    holder = svc.holder(db, t.id)
    holder_name = holder.name if holder else None
    return [
        EntryOut(
            id=e.id,
            created_at=e.created_at,
            kind=e.kind,
            amount=float(e.amount),
            balance_after=float(e.balance_after),
            currency=e.currency,
            order_id=e.order_id,
            order_number=e.order_number,
            seller_name=sellers.get(e.seller_id) if e.seller_id else None,
            description=e.description,
            service=e.service if e.service in ("esim", "mvno") else None,
            reference=e.reference,
            note=e.note if above or e.kind == "adjustment" else None,
            created_by=(e.created_by if above else holder_name) if e.created_by else None,
        )
        for e in rows
    ]


def _record(db: Session, meta: Any, ctx: SessionContext, t: Tenant, action: str,
            after: dict[str, Any], before: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(db, action=action, meta=meta, tenant_id=t.id, entity_type="wallet",
                 entity_id=str(t.id), before=before, after=after, actor_user_id=ctx.user.id,
                 actor_email=ctx.user.email)  # fmt: skip


def _window(start: date | None, end: date | None) -> tuple[datetime | None, datetime | None]:
    lo = datetime.combine(start, time.min, tzinfo=UTC) if start else None
    hi = datetime.combine(end + timedelta(days=1), time.min, tzinfo=UTC) if end else None
    return lo, hi


def _hidden(db: Session, t: Tenant, test_orders: bool) -> HiddenPlans | None:
    if svc.cover_for(db, t.id, test_orders) is None:
        return None
    shelf = storefronts.Shelf.load(db, t.id, test_orders)
    mobile = sum(len(o.prices) for o in mvno.offers(db, t))
    shown = sum(len(o.prices) for o in mvno.shop_offers(db, t, test_orders=test_orders))
    total = len(shelf.offers()) + len(shelf.hidden) + mobile
    return HiddenPlans(hidden=len(shelf.hidden) + mobile - shown, total=total)


# ---------------------------------------------------------------- endpoints


@router.get("", response_model=WalletList)
def list_wallets(db: DbDep, ctx: ViewCtx) -> WalletList:
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    tenants = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_(ids or [uuid.uuid4()]), Tenant.type != TenantType.PLATFORM))}  # fmt: skip
    billed = set(db.scalars(select(TenantProfile.tenant_id).where(
        TenantProfile.tenant_id.in_(list(tenants) or [uuid.uuid4()]),
        TenantProfile.billing_model == "wallet")))  # fmt: skip
    for tid in billed:  # an account switched to wallet billing gets its (empty) wallet
        svc.ensure(db, tid)
    found = {w.tenant_id: w for w in db.scalars(select(Wallet).where(
        Wallet.tenant_id.in_(list(tenants) or [uuid.uuid4()])))}  # fmt: skip
    parents = {t.id: t for t in db.scalars(select(Tenant).where(Tenant.id.in_(
        {t.parent_id for t in tenants.values() if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    out = [_out(db, ctx, tenants[tid], w, parents) for tid, w in found.items()]
    rank = {"paused": 0, "low": 1, "ok": 2}
    out.sort(key=lambda x: (not x.own, not x.on_wallet, rank[x.state], x.name.lower()))
    return WalletList(
        wallets=out,
        attention=sum(1 for x in out if not x.own and x.on_wallet and x.state != "ok"),
        can_manage="wallet.manage" in ctx.permissions,
    )


@router.get("/me", response_model=MeOut)
def my_wallet(db: DbDep, ctx: CurrentDep) -> MeOut:
    """The signed-in account's own wallet, for the notice at the top of every page. Only users
    who can see the wallet learn its figures."""
    tid = ctx.user.tenant_id
    if "wallet.view" not in ctx.permissions or not svc.on_wallet(db, tid):
        return MeOut(on_wallet=False)
    w = svc.ensure(db, tid)
    return MeOut(on_wallet=True, state=svc.state(w), available=float(svc.available(w)),
                 currency=w.currency, threshold=_f(w.low_balance_threshold),
                 refused_sales=w.refused_sales)  # fmt: skip


@router.get("/{tenant_id}", response_model=WalletDetail)
def get_wallet(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx, settings: SettingsDep,
               days: Annotated[int, Query(ge=1, le=366)] = 30) -> WalletDetail:  # fmt: skip
    t, w = _wallet_tenant(db, ctx, tenant_id)
    since = utcnow() - timedelta(days=days)
    sums = svc.totals(db, t.id, since)
    sale_count = len(list(db.scalars(select(WalletEntry.id).where(
        WalletEntry.tenant_id == t.id, WalletEntry.kind == "sale",
        WalletEntry.created_at >= since))))  # fmt: skip
    holds = svc.open_holds(db, t.id)
    held = [h.order_id for h in holds] or ["-"]
    numbers = dict(db.execute(select(StoreOrder.id, StoreOrder.number).where(
        StoreOrder.id.in_(held))).tuples().all())  # fmt: skip
    numbers |= dict(db.execute(select(MvnoCharge.id, MvnoCharge.number).where(
        MvnoCharge.id.in_(held))).tuples().all())  # fmt: skip
    by_service = {k: ServiceSpend(amount=float(v.amount), count=v.count)
                  for k, v in svc.spent(db, t.id, since).items()}  # fmt: skip
    rows = svc.entries(db, t.id, limit=51)
    return WalletDetail(
        wallet=_out(db, ctx, t, w),
        plans=_hidden(db, t, settings.wallet_charge_test_orders),
        period=Period(
            days=days,
            top_ups=float(sums["top_up"]),
            sales=float(-sums["sale"]),
            refunds=float(sums["refund"]),
            adjustments=float(sums["adjustment"]),
            sale_count=sale_count,
            esim=by_service["esim"],
            mvno=by_service["mvno"],
        ),
        holds=[
            HoldOut(
                service="mvno" if h.service == "mvno" else "esim",
                order_id=h.order_id,
                order_number=numbers.get(h.order_id),
                amount=float(h.amount),
                created_at=h.created_at,
            )
            for h in holds
        ],
        entries=_entries_out(db, ctx, t, rows[:50]),
        more=len(rows) > 50,
    )


@router.get("/{tenant_id}/entries", response_model=list[EntryOut])
def list_entries(
    tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx,
    kind: Annotated[str | None, Query(max_length=12)] = None,
    service: Literal["esim", "mvno"] | None = None,
    before: Annotated[int | None, Query(ge=1)] = None,
    start: date | None = None, end: date | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
) -> list[EntryOut]:  # fmt: skip
    t, _ = _wallet_tenant(db, ctx, tenant_id)
    lo, hi = _window(start, end)
    rows = svc.entries(db, t.id, kind=kind or None, service=service, before=before, start=lo,
                       end=hi, limit=limit)  # fmt: skip
    return _entries_out(db, ctx, t, rows)


@router.get("/{tenant_id}/entries.csv", response_class=Response)
def entries_csv(
    tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx,
    start: date | None = None, end: date | None = None,
) -> Response:  # fmt: skip
    t, _ = _wallet_tenant(db, ctx, tenant_id)
    lo, hi = _window(start, end)
    rows = _entries_out(db, ctx, t, svc.entries(db, t.id, start=lo, end=hi, limit=100_000))
    body = finance.to_csv(
        ["Date (UTC)", "Type", "Service", "Description", "Order", "Shop", "Reference", "Amount",
         "Balance", "Currency", "Note", "By"],
        ([e.created_at.strftime("%Y-%m-%d %H:%M:%S"), e.kind, SERVICE_NAMES.get(e.service or ""),
          e.description, e.order_number,
          e.seller_name, e.reference, f"{e.amount:.2f}", f"{e.balance_after:.2f}", e.currency,
          e.note, e.created_by] for e in reversed(rows)),
    )  # fmt: skip
    name = f"wallet-{t.slug}-{utcnow():%Y%m%d}.csv"
    return Response(body, media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})  # fmt: skip


@router.post("/{tenant_id}/top-ups", response_model=WalletDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def top_up(tenant_id: uuid.UUID, body: TopUpIn, db: DbDep, meta: MetaDep, mailer: MailerDep,
           settings: SettingsDep, ctx: ManageCtx) -> WalletDetail:  # fmt: skip
    """Money received from the account: add it to its wallet (sales start again at once)."""
    t, w = _manageable(db, ctx, tenant_id)
    before = float(svc.cents(w.balance))
    try:
        e = svc.top_up(db, t.id, Decimal(body.amount), by=ctx.user.email,
                       reference=(body.reference or "").strip() or None,
                       note=(body.note or "").strip() or None)  # fmt: skip
    except svc.WalletError as err:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(err)]) from None
    _record(db, meta, ctx, t, "wallet.topped_up",
            {"amount": float(e.amount), "currency": e.currency, "reference": e.reference,
             "balance": float(e.balance_after)}, {"balance": before})  # fmt: skip
    db.commit()  # before answering, so a page reloading right after sees the new figures
    svc.send_alerts(db, mailer.send)
    return get_wallet(t.id, db, ctx, settings)


@router.post("/{tenant_id}/adjustments", response_model=WalletDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def adjust(tenant_id: uuid.UUID, body: AdjustIn, db: DbDep, meta: MetaDep, mailer: MailerDep,
           settings: SettingsDep, ctx: ManageCtx) -> WalletDetail:  # fmt: skip
    """A correction in (positive) or out (negative), with the reason, which the account sees."""
    t, w = _manageable(db, ctx, tenant_id)
    before = float(svc.cents(w.balance))
    try:
        e = svc.adjust(db, t.id, Decimal(body.amount), by=ctx.user.email, reason=body.reason)
    except svc.WalletError as err:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(err)]) from None
    _record(db, meta, ctx, t, "wallet.adjusted",
            {"amount": float(e.amount), "currency": e.currency, "reason": e.note,
             "balance": float(e.balance_after)}, {"balance": before})  # fmt: skip
    db.commit()  # before answering, so a page reloading right after sees the new figures
    svc.send_alerts(db, mailer.send)
    return get_wallet(t.id, db, ctx, settings)


@router.put("/{tenant_id}/settings", response_model=WalletDetail)
def save_settings(tenant_id: uuid.UUID, body: SettingsIn, db: DbDep, meta: MetaDep,
                  mailer: MailerDep, settings: SettingsDep,
                  ctx: ManageCtx) -> WalletDetail:  # fmt: skip
    """The low-balance alert level (required while it pays by wallet), and the currency while
    the wallet has never been used."""
    t, _ = _manageable(db, ctx, tenant_id)
    w = svc.lock(db, [t.id])[t.id]
    before = {"threshold": _f(w.low_balance_threshold), "currency": w.currency}
    if body.currency and body.currency.upper() != w.currency:
        cur = body.currency.upper()
        if not cur.isalpha():
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Use a 3-letter code."])
        if _used(db, t.id) or svc.cents(w.reserved) != 0:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                ["The currency can't change once the wallet has been used."],
            )
        w.currency = cur
    w.low_balance_threshold = svc.cents(body.threshold)
    w.updated_by = ctx.user.email
    svc.review(db, w)
    db.flush()
    _record(
        db,
        meta,
        ctx,
        t,
        "wallet.settings_changed",
        {"threshold": _f(w.low_balance_threshold), "currency": w.currency},
        before,
    )
    db.commit()  # before answering, so a page reloading right after sees the new figures
    svc.send_alerts(db, mailer.send)
    return get_wallet(t.id, db, ctx, settings)
