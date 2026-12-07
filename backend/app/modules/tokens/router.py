"""Subscriber tokens (Partners > Tokens, the Tokens tab on a partner, the wallet on a customer).

- `GET  /tokens/accounts`                        the caller's account and every account below:
                                                 tokens on or off, value, wallets, outstanding
- `GET  /tokens/accounts/{id}`                   one account: settings, what works, prices in
                                                 tokens, the last 30 days, recent activity
- `PUT  /tokens/accounts/{id}/settings`          switch tokens on or off, value, packs, limits
- `GET  /tokens/accounts/{id}/wallets`           customers' token wallets (search, page)
- `GET  /tokens/accounts/{id}/entries[.csv]`     the token ledger of every customer
- `GET  /tokens/accounts/{id}/report[.csv]`      a period: tokens bought, spent, outstanding,
                                                 by month
- `GET  /tokens/customers/{id}`                  one customer's wallet and ledger
- `POST /tokens/customers/{id}/adjustments`      add or take off tokens, with a reason
- `POST /tokens/customers/{id}/freeze`           freeze or unfreeze the wallet
- `POST /tokens/orders/{id}/refund`              refund a plan paid with tokens to the wallet

Seeing needs `tokens.view`, changing `tokens.manage`, and the account to be the caller's own or
below it (an account above can set up and correct the tokens of accounts below, like payments).
Every change is in the audit log.
"""

from __future__ import annotations

import csv
import io
import uuid
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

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
    Customer,
    CustomerWallet,
    CustomerWalletEntry,
    StoreOrder,
    Tenant,
    TenantType,
    TokenSettings,
    TokenTopUp,
)
from app.models.base import utcnow
from app.services import audit, fulfilment, partners, wallets
from app.services import catalogues as cat
from app.services import partner_rates as pr
from app.services import storefronts as shops
from app.services import tokens as svc
from app.services.media import MediaError, media_url, save_image
from app.services.tenants import module_enabled

router = APIRouter(prefix="/tokens", tags=["tokens"])

ViewCtx = Annotated[SessionContext, Depends(require("tokens.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tokens.manage"))]
Tokens = Annotated[Decimal, Field(max_digits=12, decimal_places=2)]


# ---------------------------------------------------------------- shapes


class TokenPackIO(BaseModel):
    tokens: float = Field(gt=0, le=1_000_000)
    bonus: float = Field(default=0, ge=0, le=1_000_000)
    price: float | None = None  # out only: what the pack costs


class TokenSettingsIO(BaseModel):
    enabled: bool
    name: str = Field(min_length=1, max_length=30)
    symbol: str = Field(min_length=1, max_length=6)
    # A built-in icon, or "image" for the uploaded picture (POST .../icon). Name and symbol keep
    # the case the partner types.
    icon: Literal["coin", "star", "gem", "bolt", "crown", "heart", "leaf", "flame", "rocket",
                  "gift", "image"] = "coin"  # fmt: skip
    value: Decimal = Field(gt=0, max_digits=12, decimal_places=4)
    decimals: int = Field(ge=0, le=2)
    pay_with_tokens: bool
    show_prices: bool
    packs: list[TokenPackIO] = Field(max_length=svc.MAX_PACKS)
    custom_amount: bool
    min_top_up: Tokens = Field(gt=0)
    max_top_up: Tokens = Field(gt=0)
    max_balance: Tokens | None = Field(default=None, gt=0)


class TokenSettingsOut(TokenSettingsIO):
    # The uploaded picture (kept while a built-in icon is picked, so it can be picked again).
    icon_url: str | None = None
    currency: str
    saved: bool
    updated_at: datetime | None
    updated_by: str | None


class TokenAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    parent_name: str | None
    own: bool
    logo_url: str | None
    currency: str | None  # the shop's currency (its active rate card)
    enabled: bool
    working: bool  # on, and working in the shop now
    symbol: str | None
    token_name: str | None
    icon: str | None
    icon_url: str | None
    value: float | None
    wallets: int
    outstanding: float  # tokens customers hold now


class TokenPricePreview(BaseModel):
    plan: str
    catalogue: str
    price: float
    tokens: float | None


class TokenPeriod(BaseModel):
    start: date
    end: date
    mode: str
    wallets: int
    with_balance: int
    outstanding: float
    outstanding_value: float
    topped_up_tokens: float
    bonus_tokens: float
    top_up_money: float
    top_ups: int
    spent_tokens: float
    spent_money: float
    purchases: int
    refunded_tokens: float
    reversed_tokens: float
    adjusted_tokens: float


class TokenMonthRow(BaseModel):
    month: str
    top_up_tokens: float
    bonus_tokens: float
    top_up_money: float
    spent_tokens: float
    spent_money: float
    refunded_tokens: float
    other_tokens: float


class TokenReportOut(BaseModel):
    currency: str
    symbol: str
    period: TokenPeriod
    months: list[TokenMonthRow]


class TokenEntryOut(BaseModel):
    id: int
    created_at: datetime
    kind: str
    tokens: float
    balance_after: float
    amount: float | None
    currency: str | None
    mode: str
    customer_id: str
    customer_name: str | None
    customer_email: str | None
    order_id: str | None
    top_up_id: str | None
    reference: str | None
    description: str | None
    note: str | None
    created_by: str | None


class TokenTopUpOut(BaseModel):
    id: str
    number: str
    status: str
    customer_id: str
    customer_email: str | None
    tokens: float
    bonus: float
    amount: float
    currency: str
    mode: str
    created_at: datetime
    paid_at: datetime | None


class AccountTokensOut(BaseModel):
    account: TokenAccount
    settings: TokenSettingsOut
    problems: list[str]
    part_on: bool
    payments_on: bool  # a gateway takes payments (customers can top up)
    accounts_on: bool  # the Customers module is on (customers can sign in and hold a wallet)
    can_manage: bool
    prices: list[TokenPricePreview]
    period: TokenPeriod
    entries: list[TokenEntryOut]
    top_ups: list[TokenTopUpOut]


class TokenWalletRow(BaseModel):
    customer_id: str
    name: str
    email: str
    balance: float
    value: float | None
    topped_up: float
    spent: float
    frozen: bool
    last_activity_at: datetime | None


class TokenWalletsOut(BaseModel):
    rows: list[TokenWalletRow]
    total: int


class CustomerTokenWalletOut(BaseModel):
    customer_id: str
    tenant_id: uuid.UUID
    enabled: bool
    symbol: str
    token_name: str
    icon: str
    icon_url: str | None
    value: float | None
    currency: str | None
    balance: float
    balance_value: float | None
    topped_up: float
    spent: float
    frozen: bool
    last_activity_at: datetime | None
    entries: list[TokenEntryOut]
    can_manage: bool


class TokenAdjustIn(BaseModel):
    tokens: Tokens
    reason: str = Field(min_length=3, max_length=2000)


class TokenFreezeIn(BaseModel):
    frozen: bool


class TokenRefundIn(BaseModel):
    reason: str | None = Field(default=None, max_length=500)


# ---------------------------------------------------------------- helpers


def _f(v: Decimal | None) -> float:
    return float(svc.q2(v))


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _currency(db: Session, tenant_id: uuid.UUID) -> str | None:
    card = cat.active_rate_card(db, tenant_id)
    return card.currency if card else None


def _settings_out(ts: TokenSettings, saved: bool) -> TokenSettingsOut:
    return TokenSettingsOut(
        enabled=ts.enabled, name=ts.name, symbol=ts.symbol, value=Decimal(ts.value),
        icon=ts.icon if ts.icon in svc.ICONS else "coin", icon_url=media_url(ts.icon_file),
        decimals=ts.decimals, pay_with_tokens=ts.pay_with_tokens, show_prices=ts.show_prices,
        packs=[TokenPackIO(tokens=p["tokens"], bonus=p.get("bonus") or 0,
                      price=float(svc.to_money(ts, p["tokens"]))) for p in ts.packs or []],
        custom_amount=ts.custom_amount, min_top_up=svc.q2(ts.min_top_up),
        max_top_up=svc.q2(ts.max_top_up),
        max_balance=svc.q2(ts.max_balance) if ts.max_balance is not None else None,
        currency=ts.currency, saved=saved,
        updated_at=ts.updated_at if saved else None, updated_by=ts.updated_by if saved else None,
    )  # fmt: skip


def _snap(ts: TokenSettings) -> dict[str, Any]:
    return {
        "enabled": ts.enabled, "name": ts.name, "symbol": ts.symbol, "value": str(ts.value),
        "icon": ts.icon, "icon_file": ts.icon_file,
        "currency": ts.currency, "decimals": ts.decimals, "pay": ts.pay_with_tokens,
        "show_prices": ts.show_prices, "packs": ts.packs, "custom": ts.custom_amount,
        "min": str(ts.min_top_up), "max": str(ts.max_top_up),
        "max_balance": str(ts.max_balance) if ts.max_balance is not None else None,
    }  # fmt: skip


def _row(
    db: Session,
    ctx: SessionContext,
    t: Tenant,
    parents: dict[uuid.UUID, Tenant],
    currency: str | None,
    counts: dict[uuid.UUID, tuple[int, Decimal]],
) -> TokenAccount:
    ts = svc.settings_of(db, t.id)
    parent = parents.get(t.parent_id) if t.parent_id else None
    n, held = counts.get(t.id, (0, svc.ZERO))
    return TokenAccount(
        id=t.id, name=t.name, type=t.type.value,
        parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
        own=t.id == ctx.user.tenant_id, logo_url=media_url(t.logo_file), currency=currency,
        enabled=bool(ts and ts.enabled), working=not svc.problems(db, ts, currency),
        symbol=ts.symbol if ts else None, token_name=ts.name if ts else None,
        icon=ts.icon if ts else None,
        icon_url=media_url(ts.icon_file) if ts and ts.icon == "image" else None,
        value=float(ts.value) if ts else None, wallets=n, outstanding=_f(held),
    )  # fmt: skip


def _counts(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, tuple[int, Decimal]]:
    rows = db.execute(
        select(CustomerWallet.tenant_id, func.count(), func.sum(CustomerWallet.balance))
        .where(CustomerWallet.tenant_id.in_(ids or [uuid.uuid4()]))
        .group_by(CustomerWallet.tenant_id)
    ).tuples()  # fmt: skip
    return {tid: (int(n), svc.q2(b)) for tid, n, b in rows}


def _entry_out(e: CustomerWalletEntry, c: Customer | None) -> TokenEntryOut:
    return TokenEntryOut(
        id=e.id, created_at=e.created_at, kind=e.kind, tokens=_f(e.tokens),
        balance_after=_f(e.balance_after),
        amount=float(e.amount) if e.amount is not None else None, currency=e.currency,
        mode=e.mode, customer_id=e.customer_id, customer_name=c.full_name if c else None,
        customer_email=c.email if c else None, order_id=e.order_id, top_up_id=e.top_up_id,
        reference=e.reference, description=e.description, note=e.note, created_by=e.created_by,
    )  # fmt: skip


def _people(db: Session, ids: set[str]) -> dict[str, Customer]:
    return {c.id: c for c in db.scalars(select(Customer).where(Customer.id.in_(ids or {""})))}


def _entries(db: Session, tenant_id: uuid.UUID, *, kind: str | None = None,
             before: int | None = None, limit: int = 50) -> list[TokenEntryOut]:  # fmt: skip
    q = select(CustomerWalletEntry).where(CustomerWalletEntry.tenant_id == tenant_id)
    if kind:
        q = q.where(CustomerWalletEntry.kind == kind)
    if before:
        q = q.where(CustomerWalletEntry.id < before)
    rows = list(db.scalars(q.order_by(CustomerWalletEntry.id.desc()).limit(limit)))
    who = _people(db, {e.customer_id for e in rows})
    return [_entry_out(e, who.get(e.customer_id)) for e in rows]


def _window(start: date | None, end: date | None, days: int = 30) -> tuple[date, date, datetime,
                                                                           datetime]:  # fmt: skip
    end = end or utcnow().date()
    start = start or end - timedelta(days=days - 1)
    if start > end:
        raise _bad("The start date is after the end date.")
    if (end - start).days > 3 * 366:
        raise _bad("Pick at most three years.")
    a = datetime.combine(start, time.min, tzinfo=UTC)
    b = datetime.combine(end + timedelta(days=1), time.min, tzinfo=UTC)
    return start, end, a, b


def _period(db: Session, t: Tenant, ts: TokenSettings, start: date | None, end: date | None,
            mode: str) -> TokenPeriod:  # fmt: skip
    s, e, a, b = _window(start, end)
    m = svc.summary(db, t.id, a, b, None if mode == "all" else mode)
    return TokenPeriod(
        start=s, end=e, mode=mode, wallets=m.wallets, with_balance=m.with_balance,
        outstanding=_f(m.outstanding), outstanding_value=float(svc.to_money(ts, m.outstanding)),
        topped_up_tokens=_f(m.topped_up_tokens), bonus_tokens=_f(m.bonus_tokens),
        top_up_money=_f(m.top_up_money), top_ups=m.top_ups, spent_tokens=_f(m.spent_tokens),
        spent_money=_f(m.spent_money), purchases=m.purchases,
        refunded_tokens=_f(m.refunded_tokens), reversed_tokens=_f(m.reversed_tokens),
        adjusted_tokens=_f(m.adjusted_tokens),
    )  # fmt: skip


def _effective(db: Session, t: Tenant, currency: str | None) -> tuple[TokenSettings, bool]:
    ts = svc.settings_of(db, t.id)
    return (ts, True) if ts is not None else (svc.defaults(t.id, currency), False)


def _prices(db: Session, t: Tenant, ts: TokenSettings) -> list[TokenPricePreview]:
    shelf = shops.Shelf.load(db, t.id)
    offers = sorted(shelf.offers(), key=lambda o: Decimal(o.bundle.price or 0))[:8]
    return [
        TokenPricePreview(
            plan=o.bundle.name or shops.data_label(o.bundle), catalogue=o.catalogue.name,
            price=float(o.bundle.price or 0),
            tokens=float(v) if (v := svc.to_tokens(ts, o.bundle.price)) else None,
        )
        for o in offers
    ]  # fmt: skip


def _detail(db: Session, ctx: SessionContext, t: Tenant) -> AccountTokensOut:
    from app.services import payments

    currency = _currency(db, t.id)
    ts, saved = _effective(db, t, currency)
    parents = {t.parent_id: db.get(Tenant, t.parent_id)} if t.parent_id else {}
    tops = list(db.scalars(select(TokenTopUp).where(TokenTopUp.tenant_id == t.id)
                           .order_by(TokenTopUp.created_at.desc()).limit(10)))  # fmt: skip
    who = _people(db, {x.customer_id for x in tops})
    tg = payments.active_gateway(db, t.id)
    return AccountTokensOut(
        account=_row(db, ctx, t, parents, currency, _counts(db, [t.id])),  # type: ignore[arg-type]
        settings=_settings_out(ts, saved),
        problems=svc.problems(db, ts if saved else None, currency) if ts.enabled else [],
        part_on=svc.part_on(db, t.id), payments_on=tg is not None,
        accounts_on=module_enabled(db, t.id, "support"),
        can_manage="tokens.manage" in ctx.permissions, prices=_prices(db, t, ts),
        period=_period(db, t, ts, None, None, "live"), entries=_entries(db, t.id, limit=25),
        top_ups=[
            TokenTopUpOut(id=x.id, number=x.number, status=x.status, customer_id=x.customer_id,
                     customer_email=who[x.customer_id].email if x.customer_id in who else None,
                     tokens=_f(x.tokens), bonus=_f(x.bonus), amount=_f(x.amount),
                     currency=x.currency, mode=x.mode, created_at=x.created_at,
                     paid_at=x.paid_at)
            for x in tops
        ],
    )  # fmt: skip


def _customer(db: Session, ctx: SessionContext, customer_id: str) -> Customer:
    c = db.get(Customer, customer_id[:36])
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, c.tenant_id)
    return c


def _customer_wallet(db: Session, ctx: SessionContext, c: Customer) -> CustomerTokenWalletOut:
    currency = _currency(db, c.tenant_id)
    ts = svc.settings_of(db, c.tenant_id)
    w = svc.wallet_of(db, c.id)
    rows = list(db.scalars(select(CustomerWalletEntry).where(
        CustomerWalletEntry.customer_id == c.id).order_by(CustomerWalletEntry.id.desc())
        .limit(100)))  # fmt: skip
    balance = svc.q2(w.balance) if w else svc.ZERO
    return CustomerTokenWalletOut(
        customer_id=c.id, tenant_id=c.tenant_id,
        enabled=not svc.problems(db, ts, currency), symbol=ts.symbol if ts else svc.SYMBOL_DEFAULT,
        token_name=ts.name if ts else svc.NAME_DEFAULT, icon=ts.icon if ts else "coin",
        icon_url=media_url(ts.icon_file) if ts and ts.icon == "image" else None,
        value=float(ts.value) if ts else None, currency=ts.currency if ts else currency,
        balance=float(balance), balance_value=float(svc.to_money(ts, balance)) if ts else None,
        topped_up=_f(w.topped_up) if w else 0.0, spent=_f(w.spent) if w else 0.0,
        frozen=bool(w and w.frozen), last_activity_at=w.last_activity_at if w else None,
        entries=[_entry_out(e, c) for e in rows],
        can_manage="tokens.manage" in ctx.permissions,
    )  # fmt: skip


def _audit(db: Session, meta: MetaDep, ctx: SessionContext, tenant_id: uuid.UUID, action: str,
           entity_type: str, entity_id: str, before: dict[str, Any] | None,
           after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity_type, entity_id=entity_id,
        before=before, after=after,
    )  # fmt: skip


def _csv(name: str, header: list[str], rows: list[list[Any]]) -> Response:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    w.writerows(rows)
    return Response(buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})  # fmt: skip


# ---------------------------------------------------------------- accounts


@router.get("/accounts", response_model=list[TokenAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[TokenAccount]:
    """The caller's account (unless it is the platform) and every account below it."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = [t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
            if t.type is not TenantType.PLATFORM]  # fmt: skip
    tids = [t.id for t in rows]
    parents = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    cards = pr.active_cards(db, tids)
    counts = _counts(db, tids)
    out = [
        _row(db, ctx, t, parents,
             cards[t.id].currency if t.id in cards else None, counts)
        for t in rows
    ]  # fmt: skip
    out.sort(key=lambda a: (not a.own, not a.enabled, a.name.lower()))
    return out


@router.get("/accounts/{tenant_id}", response_model=AccountTokensOut)
def account(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> AccountTokensOut:
    return _detail(db, ctx, _account(db, ctx, tenant_id))


@router.put("/accounts/{tenant_id}/settings", response_model=AccountTokensOut)
def save_settings(tenant_id: uuid.UUID, body: TokenSettingsIO, db: DbDep, meta: MetaDep,
                  ctx: ManageCtx) -> AccountTokensOut:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    currency = _currency(db, t.id)
    if body.enabled and not svc.part_on(db, t.id):
        raise _bad("Subscriber tokens are switched off for this account (Payments and billing).")
    if body.enabled and not currency:
        raise _bad("Tokens are priced in the shop's currency: the account needs an active rate"
                   " card first.")  # fmt: skip
    if body.min_top_up > body.max_top_up:
        raise _bad("The smallest top-up is more than the largest.")
    if body.max_balance is not None and body.max_balance < body.min_top_up:
        raise _bad("The wallet limit is below the smallest top-up.")
    if body.enabled and not body.packs and not body.custom_amount:
        raise _bad("Offer at least one top-up pack, or let customers type an amount.")
    try:
        packs = svc.clean_packs([p.model_dump(exclude={"price"}) for p in body.packs],
                                body.decimals)  # fmt: skip
    except svc.TokenError as e:
        raise _bad(str(e)) from None
    if body.max_balance is not None and any(
            Decimal(str(p["tokens"] + p["bonus"])) > body.max_balance for p in packs):  # fmt: skip
        raise _bad("A top-up pack is bigger than the wallet limit.")
    ts = svc.settings_of(db, t.id)
    if body.icon == "image" and not (ts and ts.icon_file):
        raise _bad("Upload a picture for the token first.")
    before = _snap(ts) if ts else None
    if ts is None:
        ts = svc.defaults(t.id, currency)
        db.add(ts)
    ts.enabled = body.enabled
    ts.icon = body.icon
    ts.name, ts.symbol = body.name.strip(), body.symbol.strip()
    ts.value = body.value
    ts.currency = currency or ts.currency
    ts.decimals = 0 if body.decimals == 0 else 2
    ts.pay_with_tokens, ts.show_prices = body.pay_with_tokens, body.show_prices
    ts.packs = packs
    ts.custom_amount = body.custom_amount
    ts.min_top_up, ts.max_top_up = body.min_top_up, body.max_top_up
    ts.max_balance = body.max_balance
    ts.updated_at = utcnow()
    ts.updated_by = ctx.user.email
    db.flush()
    _audit(db, meta, ctx, t.id, "tokens.settings", "token_settings", str(t.id), before,
           _snap(ts))  # fmt: skip
    db.commit()
    return _detail(db, ctx, t)


@router.post("/accounts/{tenant_id}/icon", response_model=AccountTokensOut)
def upload_icon(tenant_id: uuid.UUID, file: UploadFile, db: DbDep, meta: MetaDep,
                settings: SettingsDep, ctx: ManageCtx) -> AccountTokensOut:  # fmt: skip
    """The token's own picture (PNG, JPG or WebP, square works best), used instead of a
    built-in icon. Saved at once, like a logo; the other settings are untouched."""
    t = _account(db, ctx, tenant_id)
    data = file.file.read(settings.max_upload_bytes + 1)
    try:
        name = save_image(settings, data, allow_ico=False, max_bytes=512 * 1024)
    except MediaError as exc:
        raise _bad(str(exc)) from None
    ts = svc.settings_of(db, t.id)
    before = _snap(ts) if ts else None
    if ts is None:
        ts = svc.defaults(t.id, _currency(db, t.id))
        db.add(ts)
    ts.icon, ts.icon_file = "image", name
    ts.updated_at = utcnow()
    ts.updated_by = ctx.user.email
    db.flush()
    _audit(db, meta, ctx, t.id, "tokens.icon", "token_settings", str(t.id), before, _snap(ts))
    db.commit()
    return _detail(db, ctx, t)


@router.delete("/accounts/{tenant_id}/icon", response_model=AccountTokensOut)
def remove_icon(tenant_id: uuid.UUID, db: DbDep, meta: MetaDep,
                ctx: ManageCtx) -> AccountTokensOut:  # fmt: skip
    """Forget the uploaded picture: the token goes back to the coin."""
    t = _account(db, ctx, tenant_id)
    ts = svc.settings_of(db, t.id)
    if ts is not None and ts.icon_file:
        before = _snap(ts)
        ts.icon_file = None
        if ts.icon == "image":
            ts.icon = "coin"
        ts.updated_at = utcnow()
        ts.updated_by = ctx.user.email
        db.flush()
        _audit(db, meta, ctx, t.id, "tokens.icon", "token_settings", str(t.id), before,
               _snap(ts))  # fmt: skip
        db.commit()
    return _detail(db, ctx, t)


@router.get("/accounts/{tenant_id}/wallets", response_model=TokenWalletsOut)
def account_wallets(
    tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx,
    search: Annotated[str | None, Query(max_length=100)] = None,
    with_balance: bool = False,
    page: Annotated[int, Query(ge=1, le=10_000)] = 1,
    size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> TokenWalletsOut:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    ts = svc.settings_of(db, t.id)
    q = (select(CustomerWallet, Customer).join(Customer, Customer.id == CustomerWallet.customer_id)
         .where(CustomerWallet.tenant_id == t.id))  # fmt: skip
    if search:
        like = f"%{search.strip()}%"
        q = q.where(or_(Customer.email.like(like), Customer.first_name.like(like),
                        Customer.last_name.like(like)))  # fmt: skip
    if with_balance:
        q = q.where(CustomerWallet.balance != 0)
    total = db.scalar(select(func.count()).select_from(q.subquery())) or 0
    rows = db.execute(q.order_by(CustomerWallet.balance.desc(), Customer.email)
                      .offset((page - 1) * size).limit(size)).tuples()  # fmt: skip
    return TokenWalletsOut(total=int(total), rows=[
        TokenWalletRow(customer_id=c.id, name=c.full_name, email=c.email, balance=_f(w.balance),
                  value=float(svc.to_money(ts, w.balance)) if ts else None,
                  topped_up=_f(w.topped_up), spent=_f(w.spent), frozen=w.frozen,
                  last_activity_at=w.last_activity_at)
        for w, c in rows
    ])  # fmt: skip


ENTRY_HEADER = ["Date (UTC)", "Customer", "Email", "Kind", "Tokens", "Balance after", "Amount",
                "Currency", "Mode", "Reference", "Description", "Note", "By"]  # fmt: skip


@router.get("/accounts/{tenant_id}/entries", response_model=list[TokenEntryOut])
def account_entries(
    tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx,
    kind: Annotated[str | None, Query(max_length=12)] = None,
    before: int | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[TokenEntryOut]:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    return _entries(db, t.id, kind=kind, before=before, limit=limit)


@router.get("/accounts/{tenant_id}/entries.csv", response_class=Response)
def account_entries_csv(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    start: date | None = None,
    end: date | None = None,
) -> Response:
    t = _account(db, ctx, tenant_id)
    _, _, a, b = _window(start, end, days=366)
    rows = list(
        db.scalars(
            select(CustomerWalletEntry)
            .where(
                CustomerWalletEntry.tenant_id == t.id,
                CustomerWalletEntry.created_at >= a,
                CustomerWalletEntry.created_at < b,
            )
            .order_by(CustomerWalletEntry.id)
            .limit(100_000)
        )
    )
    who = _people(db, {e.customer_id for e in rows})
    return _csv(f"tokens-{t.slug}.csv", ENTRY_HEADER, [
        [e.created_at.strftime("%Y-%m-%d %H:%M"), who[e.customer_id].full_name
         if e.customer_id in who else "", who[e.customer_id].email if e.customer_id in who
         else "", e.kind, _f(e.tokens), _f(e.balance_after),
         "" if e.amount is None else _f(e.amount), e.currency or "", e.mode, e.reference or "",
         e.description or "", e.note or "", e.created_by or ""]
        for e in rows
    ])  # fmt: skip


def _report(db: Session, t: Tenant, start: date | None, end: date | None,
            mode: str) -> TokenReportOut:  # fmt: skip
    ts, _ = _effective(db, t, _currency(db, t.id))
    p = _period(db, t, ts, start, end, mode)
    _, _, a, b = _window(p.start, p.end)
    months = svc.by_month(db, t.id, a, b, None if mode == "all" else mode)
    return TokenReportOut(currency=ts.currency, symbol=ts.symbol, period=p,
                     months=[TokenMonthRow(**{k: (float(v) if isinstance(v, Decimal) else v)
                                         for k, v in r.items()}) for r in months])  # fmt: skip


Mode = Annotated[str, Query(pattern="^(live|test|all)$")]


@router.get("/accounts/{tenant_id}/report", response_model=TokenReportOut)
def report(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx, start: date | None = None,
           end: date | None = None, mode: Mode = "live") -> TokenReportOut:  # fmt: skip
    """A period's tokens: bought (and the money paid), given as bonus, spent on plans (and the
    plans' prices), refunded, corrected; and what customers hold now."""
    return _report(db, _account(db, ctx, tenant_id), start, end, mode)


@router.get("/accounts/{tenant_id}/report.csv", response_class=Response)
def report_csv(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx, start: date | None = None,
               end: date | None = None, mode: Mode = "live") -> Response:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    r = _report(db, t, start, end, mode)
    return _csv(f"token-report-{t.slug}.csv",
                ["Month", f"Tokens bought ({r.symbol})", f"Paid for tokens ({r.currency})",
                 "Bonus tokens", "Tokens spent", f"Plans bought with tokens ({r.currency})",
                 "Tokens refunded", "Other (corrections, reversals)"],
                [[m.month, m.top_up_tokens, m.top_up_money, m.bonus_tokens, m.spent_tokens,
                  m.spent_money, m.refunded_tokens, m.other_tokens] for m in r.months])  # fmt: skip


# ---------------------------------------------------------------- a customer's wallet


@router.get("/customers/{customer_id}", response_model=CustomerTokenWalletOut)
def customer_wallet(customer_id: str, db: DbDep, ctx: ViewCtx) -> CustomerTokenWalletOut:
    c = _customer(db, ctx, customer_id)
    return _customer_wallet(db, ctx, c)


@router.post("/customers/{customer_id}/adjustments", response_model=CustomerTokenWalletOut)
def adjust(customer_id: str, body: TokenAdjustIn, db: DbDep, meta: MetaDep,
           ctx: ManageCtx) -> CustomerTokenWalletOut:  # fmt: skip
    """Add tokens (goodwill, a mistake put right) or take them off, with the reason."""
    c = _customer(db, ctx, customer_id)
    try:
        e = svc.adjust(db, c, body.tokens, by=ctx.user.email, reason=body.reason)
    except svc.TokenError as err:
        raise _bad(str(err)) from None
    _audit(
        db,
        meta,
        ctx,
        c.tenant_id,
        "tokens.adjust",
        "customer_wallet",
        c.id,
        None,
        {"tokens": str(e.tokens), "balance": str(e.balance_after), "reason": e.note},
    )
    db.commit()
    return _customer_wallet(db, ctx, c)


@router.post("/customers/{customer_id}/freeze", response_model=CustomerTokenWalletOut)
def freeze(customer_id: str, body: TokenFreezeIn, db: DbDep, meta: MetaDep,
           ctx: ManageCtx) -> CustomerTokenWalletOut:  # fmt: skip
    """A frozen wallet can't pay for plans or be topped up until it is unfrozen."""
    c = _customer(db, ctx, customer_id)
    w = svc.set_frozen(db, c, body.frozen)
    _audit(db, meta, ctx, c.tenant_id, "tokens.freeze" if body.frozen else "tokens.unfreeze",
           "customer_wallet", c.id, None, {"frozen": w.frozen})  # fmt: skip
    db.commit()
    return _customer_wallet(db, ctx, c)


@router.post("/orders/{order_id}/refund", response_model=CustomerTokenWalletOut)
def refund(order_id: str, body: TokenRefundIn, db: DbDep, meta: MetaDep, ctx: ManageCtx,
           mailer: MailerDep, settings: SettingsDep) -> CustomerTokenWalletOut:  # fmt: skip
    """Refund a plan paid with tokens: the tokens go back into the customer's wallet, prepaid
    partner wallets get the sale back, and an eSIM not issued yet is cancelled."""
    o = db.scalar(select(StoreOrder).where(StoreOrder.id == order_id[:36]).with_for_update())
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, o.tenant_id)
    if o.provider != "tokens" or o.status != "paid":
        raise _bad("Only a paid plan that was paid with tokens can be refunded to the wallet.")
    try:
        svc.refund_order(db, o, by=ctx.user.email, reason=(body.reason or "").strip() or None)
    except svc.TokenError as e:
        raise _bad(str(e)) from None
    wallets.refund(db, o)
    o.status = "refunded"
    db.flush()
    fulfilment.run(db, settings, mailer.send, mailer.fallback_url, order_id=o.id)
    _audit(db, meta, ctx, o.tenant_id, "tokens.refund", "store_order", o.id,
           {"status": "paid"}, {"status": "refunded", "tokens": str(o.tokens),
                                "reason": body.reason})  # fmt: skip
    db.commit()
    c = db.get(Customer, o.customer_id) if o.customer_id else None
    if c is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return _customer_wallet(db, ctx, c)
