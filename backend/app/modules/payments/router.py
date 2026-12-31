"""Payment gateways: the master list (Master data > Payment gateways) and each account's payment
settings (Partners > Payments, and the Payments tab on a partner).

Master (platform only, payments.gateways): set up a gateway in four steps (provider, what
accounts must supply, options, review), activate it, and assign it to accounts.

Accounts (payments.view / payments.manage, for the caller's account and the ones below it):
enter the keys from the account's own provider account, verify them with the provider, connect
the webhook, and switch the gateway on. Only one gateway is on at a time; the shop's checkout
uses it. Secrets are never sent back, only their last four characters.

Every change is written to the audit log (never with a secret in it).
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import PaymentGateway, StoreOrder, Tenant, TenantPaymentGateway, TenantType
from app.models.base import utcnow
from app.services import audit, partners, tokens
from app.services import partner_rates as pr
from app.services import payment_providers as providers
from app.services import payments as svc
from app.services.media import media_url
from app.services.tenants import module_enabled

router = APIRouter(prefix="/payments", tags=["payments"])

ViewCtx = Annotated[SessionContext, Depends(require("payments.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("payments.manage"))]
GatewaysCtx = Annotated[SessionContext, Depends(require("payments.gateways"))]
CODE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{1,19}$")
STEPS = 4


# ---------------------------------------------------------------- shapes


class CredentialFieldOut(BaseModel):
    key: str
    label: str
    secret: bool
    required: bool
    prefixes: dict[str, list[str]]
    help: str
    where: str
    automatic: bool


class ChoiceOut(BaseModel):
    key: str
    label: str
    note: str


class ProviderOut(BaseModel):
    key: str
    name: str
    summary: str
    website: str
    docs_url: str
    dashboard_url: str
    available: bool
    requirements: list[str]
    credentials: list[CredentialFieldOut]
    payment_methods: list[ChoiceOut]
    currencies: list[str] | None
    webhook: Literal["auto", "manual"]
    webhook_events: list[str]
    steps: list[str]


class GatewayOut(BaseModel):
    id: str
    code: str
    name: str
    provider: str
    provider_name: str
    provider_available: bool
    description: str | None
    status: str
    setup_step: int
    allow_test: bool
    allow_live: bool
    currencies: list[str]
    payment_methods: list[str]
    notes: str | None
    accounts: int
    active_accounts: int
    created_by: str | None
    created_at: datetime
    updated_at: datetime
    activated_at: datetime | None


class GatewayIn(BaseModel):
    provider: str = Field(max_length=20)
    name: str = Field(min_length=2, max_length=80)
    code: str = Field(min_length=2, max_length=20)
    description: str | None = Field(default=None, max_length=2000)


class GatewayUpdateIn(BaseModel):
    """Any step's fields; only the ones sent are changed. `step` is the step just saved."""

    step: int = Field(ge=1, le=STEPS)
    name: str | None = Field(default=None, min_length=2, max_length=80)
    code: str | None = Field(default=None, min_length=2, max_length=20)
    description: str | None = Field(default=None, max_length=2000)
    allow_test: bool | None = None
    allow_live: bool | None = None
    currencies: list[str] | None = Field(default=None, max_length=200)
    payment_methods: list[str] | None = Field(default=None, max_length=30)
    notes: str | None = Field(default=None, max_length=4000)


class GatewayStatusIn(BaseModel):
    status: Literal["active", "inactive"]


class AssignedAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    status: str
    mode: str


class FieldValueOut(BaseModel):
    key: str
    label: str
    secret: bool
    required: bool
    automatic: bool
    help: str
    where: str
    prefixes: list[str]  # for the gateway's current mode
    value: str | None  # non-secret fields only
    is_set: bool
    hint: str | None


class AccountGatewayOut(BaseModel):
    id: str
    gateway: GatewayOut
    mode: str
    status: str
    fields: list[FieldValueOut]
    account_id: str | None
    account_name: str | None
    account_country: str | None
    default_currency: str | None
    charges_enabled: bool | None
    webhook: Literal["auto", "manual"]
    webhook_connected: bool
    webhook_url: str
    webhook_events: list[str]
    verified_at: datetime | None
    last_check_at: datetime | None
    last_check_ok: bool | None
    last_check_message: str | None
    activated_at: datetime | None
    problems: list[str]
    currency_ok: bool
    assigned_by: str | None
    updated_at: datetime
    updated_by: str | None


class PayAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    status: str
    parent_name: str | None
    own: bool
    logo_url: str | None
    currency: str | None
    module_on: bool
    gateways: int
    active_gateway: str | None
    active_provider: str | None
    mode: str | None
    paid_orders: int


class OrderOut(BaseModel):
    id: str
    number: str
    status: str
    fulfilment: str | None
    email: str
    country_iso2: str | None
    plan_name: str
    data_label: str | None
    validity_days: int | None
    currency: str
    price: Decimal
    discount: Decimal
    total: Decimal
    promo_code: str | None
    provider: str
    mode: str
    provider_payment_id: str | None
    failure_message: str | None
    created_at: datetime
    paid_at: datetime | None
    # card, tokens (the token wallet alone) or split (wallet + card); tokens and the money they
    # covered when the token wallet paid all or part of it.
    paid_with: str = "card"
    tokens: Decimal | None = None
    wallet_amount: Decimal | None = None


class AccountPaymentsOut(BaseModel):
    account: PayAccount
    gateways: list[AccountGatewayOut]
    can_assign: list[GatewayOut]
    can_manage: bool
    can_set_up_gateways: bool
    orders: list[OrderOut]


class AssignIn(BaseModel):
    gateway_id: str = Field(max_length=36)


class CredentialsIn(BaseModel):
    mode: Literal["test", "live"]
    # Field key -> value. For a secret, None or a missing key keeps the stored one and ""
    # clears an optional one.
    values: dict[str, str | None] = Field(default_factory=dict)


class CheckOut(BaseModel):
    ok: bool
    message: str
    gateway: AccountGatewayOut


class ActivateIn(BaseModel):
    active: bool


# ---------------------------------------------------------------- helpers


def _bad(msg: str | list[str]) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, msg if isinstance(msg, list)
                         else [msg])  # fmt: skip


def _is_platform(db: Session, ctx: SessionContext) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    return t is not None and t.type is TenantType.PLATFORM


def _platform_only(db: Session, ctx: SessionContext) -> None:
    if not _is_platform(db, ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")


def _fallback(request: Request) -> str:
    return str(request.base_url)


def _provider_out(p: providers.ProviderDef) -> ProviderOut:
    return ProviderOut(
        key=p.key, name=p.name, summary=p.summary, website=p.website, docs_url=p.docs_url,
        dashboard_url=p.dashboard_url, available=p.available, requirements=list(p.requirements),
        credentials=[CredentialFieldOut(
            key=f.key, label=f.label, secret=f.secret, required=f.required,
            prefixes={m: list(v) for m, v in f.prefixes.items()}, help=f.help, where=f.where,
            automatic=f.automatic,
        ) for f in p.credentials],
        payment_methods=[ChoiceOut(key=c.key, label=c.label, note=c.note)
                         for c in p.payment_methods],
        currencies=list(p.currencies) if p.currencies is not None else None,
        webhook=p.webhook, webhook_events=list(p.webhook_events), steps=list(p.steps),
    )  # fmt: skip


def _counts(db: Session) -> tuple[dict[str, int], dict[str, int]]:
    rows = db.execute(
        select(TenantPaymentGateway.gateway_id, TenantPaymentGateway.status, func.count())
        .group_by(TenantPaymentGateway.gateway_id, TenantPaymentGateway.status)
    ).tuples()  # fmt: skip
    total: dict[str, int] = {}
    active: dict[str, int] = {}
    for gid, st, n in rows:
        total[gid] = total.get(gid, 0) + n
        if st == "active":
            active[gid] = active.get(gid, 0) + n
    return total, active


def _gateway_out(g: PaymentGateway, counts: tuple[dict[str, int], dict[str, int]] | None = None
                 ) -> GatewayOut:  # fmt: skip
    p = providers.get(g.provider)
    total, active = counts or ({}, {})
    return GatewayOut(
        id=g.id, code=g.code, name=g.name, provider=g.provider,
        provider_name=p.name if p else g.provider, provider_available=bool(p and p.available),
        description=g.description, status=g.status, setup_step=g.setup_step,
        allow_test=g.allow_test, allow_live=g.allow_live, currencies=list(g.currencies or []),
        payment_methods=list(g.payment_methods or []), notes=g.notes,
        accounts=total.get(g.id, 0), active_accounts=active.get(g.id, 0),
        created_by=g.created_by, created_at=g.created_at, updated_at=g.updated_at,
        activated_at=g.activated_at,
    )  # fmt: skip


def _gateway(db: Session, gateway_id: str) -> PaymentGateway:
    g = db.get(PaymentGateway, gateway_id)
    if g is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return g


def _gateway_snap(g: PaymentGateway) -> dict[str, Any]:
    return {
        "code": g.code, "name": g.name, "provider": g.provider, "status": g.status,
        "allow_test": g.allow_test, "allow_live": g.allow_live,
        "currencies": list(g.currencies or []), "payment_methods": list(g.payment_methods or []),
    }  # fmt: skip


def _audit_gateway(db: Session, meta: MetaDep, ctx: SessionContext, g: PaymentGateway,
                   action: str, before: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="payment_gateway", entity_id=g.id,
        before=before, after=_gateway_snap(g),
    )  # fmt: skip


def _clean_currencies(raw: list[str]) -> list[str]:
    out: list[str] = []
    for c in raw:
        c = c.strip().upper()
        if not providers.CURRENCY.match(c):
            raise _bad(f"“{c}” is not a currency code (three letters, like EUR).")
        if c not in out:
            out.append(c)
    return out


def _account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id)
    if t.type is TenantType.PLATFORM:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _tg(db: Session, t: Tenant, tg_id: str) -> TenantPaymentGateway:
    tg = db.get(TenantPaymentGateway, tg_id)
    if tg is None or tg.tenant_id != t.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return tg


def _tg_snap(tg: TenantPaymentGateway) -> dict[str, Any]:
    return {
        "gateway": tg.gateway.code, "mode": tg.mode, "status": tg.status,
        "account_id": (tg.public or {}).get("account_id"),
        "secrets": sorted((tg.secret_hints or {}).keys()),
        "webhook": bool((tg.public or {}).get("webhook_id")),
    }  # fmt: skip


def _audit_tg(db: Session, meta: MetaDep, ctx: SessionContext, tg: TenantPaymentGateway,
              action: str, before: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=tg.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="tenant_payment_gateway", entity_id=tg.id,
        before=before, after=_tg_snap(tg),
    )  # fmt: skip


def _tg_out(db: Session, settings: SettingsDep, request: Request, tg: TenantPaymentGateway,
            currency: str | None) -> AccountGatewayOut:  # fmt: skip
    p = providers.get(tg.gateway.provider)
    stored = svc.read_secrets(settings, tg) if tg.secrets_enc else {}
    pub = tg.public or {}
    auto = p is not None and p.webhook == "auto"
    fields = [
        FieldValueOut(
            key=f.key, label=f.label, secret=f.secret, required=f.required,
            automatic=f.automatic and auto, help=f.help, where=f.where,
            prefixes=list(f.prefixes.get(tg.mode, ())),
            value=None if f.secret else pub.get(f.key),
            is_set=bool(stored.get(f.key) if f.secret else pub.get(f.key)),
            hint=(tg.secret_hints or {}).get(f.key) if f.secret else None,
        )
        for f in (p.credentials if p else ())
    ]  # fmt: skip
    return AccountGatewayOut(
        id=tg.id, gateway=_gateway_out(tg.gateway), mode=tg.mode, status=tg.status,
        fields=fields, account_id=pub.get("account_id"), account_name=pub.get("account_name"),
        account_country=pub.get("account_country"), default_currency=pub.get("default_currency"),
        charges_enabled=pub.get("charges_enabled"),
        webhook=p.webhook if p else "manual", webhook_connected=bool(stored.get("webhook_secret")),
        webhook_url=svc.webhook_url(settings, tg, _fallback(request)),
        webhook_events=list(p.webhook_events) if p else [],
        verified_at=tg.verified_at, last_check_at=tg.last_check_at,
        last_check_ok=tg.last_check_ok, last_check_message=tg.last_check_message,
        activated_at=tg.activated_at,
        problems=svc.activation_problems(settings, tg) if tg.status != "active" else [],
        currency_ok=svc.can_charge(tg, currency) if currency else True,
        assigned_by=tg.assigned_by, updated_at=tg.updated_at, updated_by=tg.updated_by,
    )  # fmt: skip


def _order_out(o: StoreOrder) -> OrderOut:
    out = OrderOut.model_validate(o, from_attributes=True)
    out.paid_with = tokens.paid_with(o)
    if out.paid_with == "card":
        out.tokens = out.wallet_amount = None
    elif out.paid_with == "tokens":
        out.wallet_amount = o.total
    return out


def _pay_account(db: Session, ctx: SessionContext, t: Tenant, parents: dict[uuid.UUID, Tenant],
                 tgs: list[TenantPaymentGateway], currency: str | None,
                 paid: dict[uuid.UUID, int]) -> PayAccount:  # fmt: skip
    parent = parents.get(t.parent_id) if t.parent_id else None
    on = next((x for x in tgs if x.status == "active"), None)
    p = providers.get(on.gateway.provider) if on else None
    return PayAccount(
        id=t.id, name=t.name, type=t.type.value, status=t.status.value,
        parent_name=parent.name if parent and parent.type is not TenantType.PLATFORM else None,
        own=t.id == ctx.user.tenant_id, logo_url=media_url(t.logo_file), currency=currency,
        module_on=module_enabled(db, t.id, "billing"), gateways=len(tgs),
        active_gateway=on.gateway.name if on else None, active_provider=p.name if p else None,
        mode=on.mode if on else None, paid_orders=paid.get(t.id, 0),
    )  # fmt: skip


def _paid_counts(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not ids:
        return {}
    return dict(db.execute(
        select(StoreOrder.tenant_id, func.count()).where(
            StoreOrder.tenant_id.in_(ids), StoreOrder.status == "paid",
            StoreOrder.channel != "promo",
        ).group_by(StoreOrder.tenant_id)
    ).tuples().all())  # fmt: skip


def _account_out(db: Session, settings: SettingsDep, request: Request, ctx: SessionContext,
                 t: Tenant) -> AccountPaymentsOut:  # fmt: skip
    tgs = list(db.scalars(select(TenantPaymentGateway).where(TenantPaymentGateway.tenant_id
                                                             == t.id)))  # fmt: skip
    tgs.sort(key=lambda x: (x.status != "active", x.created_at))
    card = pr.active_card(db, t.id)
    currency = card.currency if card else None
    parents = {t.parent_id: db.get(Tenant, t.parent_id)} if t.parent_id else {}
    platform = _is_platform(db, ctx)
    can_gw = platform and "payments.gateways" in ctx.permissions
    taken = {x.gateway_id for x in tgs}
    counts = _counts(db)
    orders = db.scalars(select(StoreOrder).where(StoreOrder.tenant_id == t.id,
                                 StoreOrder.channel != "promo")
                        .order_by(StoreOrder.created_at.desc()).limit(25))  # fmt: skip
    return AccountPaymentsOut(
        account=_pay_account(db, ctx, t, parents, tgs, currency,  # type: ignore[arg-type]
                             _paid_counts(db, [t.id])),
        gateways=[_tg_out(db, settings, request, x, currency) for x in tgs],
        can_assign=[_gateway_out(g, counts) for g in svc.offered(db) if g.id not in taken]
        if can_gw else [],
        can_manage="payments.manage" in ctx.permissions, can_set_up_gateways=can_gw,
        orders=[_order_out(o) for o in orders],
    )  # fmt: skip


# ---------------------------------------------------------------- master: gateways


@router.get("/providers", response_model=list[ProviderOut])
def list_providers(db: DbDep, ctx: GatewaysCtx) -> list[ProviderOut]:
    """Every provider the platform knows, with what each one needs."""
    _platform_only(db, ctx)
    return [_provider_out(p) for p in providers.PROVIDERS.values()]


@router.get("/gateways", response_model=list[GatewayOut])
def list_gateways(db: DbDep, ctx: GatewaysCtx) -> list[GatewayOut]:
    _platform_only(db, ctx)
    counts = _counts(db)
    rows = db.scalars(select(PaymentGateway).order_by(PaymentGateway.name))
    return [_gateway_out(g, counts) for g in rows]


@router.post("/gateways", response_model=GatewayOut, status_code=status.HTTP_201_CREATED)
def create_gateway(body: GatewayIn, db: DbDep, meta: MetaDep, ctx: GatewaysCtx) -> GatewayOut:
    """Step 1: the provider, a name and a code. The gateway starts as a draft."""
    _platform_only(db, ctx)
    p = providers.get(body.provider)
    if p is None:
        raise _bad("Pick one of the providers.")
    code = body.code.strip().upper()
    if not CODE.match(code):
        raise _bad("The code takes 2 to 20 capital letters, digits, - or _.")
    if db.scalar(select(PaymentGateway.id).where(PaymentGateway.code == code)):
        raise _bad("Another gateway has this code.")
    g = PaymentGateway(
        code=code, name=body.name.strip(), provider=p.key,
        description=(body.description or "").strip() or None, status="draft", setup_step=2,
        allow_test=True, allow_live=True, currencies=[], payment_methods=[],
        created_by=ctx.user.email,
    )  # fmt: skip
    db.add(g)
    db.flush()
    _audit_gateway(db, meta, ctx, g, "payment_gateway.create", None)
    return _gateway_out(g)


@router.get("/gateways/{gateway_id}", response_model=GatewayOut)
def get_gateway(gateway_id: str, db: DbDep, ctx: GatewaysCtx) -> GatewayOut:
    _platform_only(db, ctx)
    return _gateway_out(_gateway(db, gateway_id), _counts(db))


@router.get("/gateways/{gateway_id}/accounts", response_model=list[AssignedAccount])
def gateway_accounts(gateway_id: str, db: DbDep, ctx: GatewaysCtx) -> list[AssignedAccount]:
    """The accounts the gateway is assigned to."""
    _platform_only(db, ctx)
    _gateway(db, gateway_id)
    rows = db.execute(
        select(TenantPaymentGateway, Tenant).join(Tenant, Tenant.id == TenantPaymentGateway
                                                  .tenant_id)
        .where(TenantPaymentGateway.gateway_id == gateway_id).order_by(Tenant.name)
    ).tuples()  # fmt: skip
    return [AssignedAccount(id=t.id, name=t.name, type=t.type.value, status=tg.status,
                            mode=tg.mode) for tg, t in rows]  # fmt: skip


@router.put("/gateways/{gateway_id}", response_model=GatewayOut)
def update_gateway(
    gateway_id: str, body: GatewayUpdateIn, db: DbDep, meta: MetaDep, ctx: GatewaysCtx
) -> GatewayOut:
    """Save a step. The furthest step reached is kept, so a set-up can be finished later."""
    _platform_only(db, ctx)
    g = _gateway(db, gateway_id)
    p = providers.get(g.provider)
    before = _gateway_snap(g)
    if body.name is not None:
        g.name = body.name.strip()
    if body.code is not None:
        code = body.code.strip().upper()
        if not CODE.match(code):
            raise _bad("The code takes 2 to 20 capital letters, digits, - or _.")
        if code != g.code and db.scalar(select(PaymentGateway.id).where(
                PaymentGateway.code == code)):  # fmt: skip
            raise _bad("Another gateway has this code.")
        g.code = code
    if body.description is not None:
        g.description = body.description.strip() or None
    if body.allow_test is not None:
        g.allow_test = body.allow_test
    if body.allow_live is not None:
        g.allow_live = body.allow_live
    if not (g.allow_test or g.allow_live):
        raise _bad("Allow test mode, live mode or both.")
    if body.currencies is not None:
        cur = _clean_currencies(body.currencies)
        if p and p.currencies is not None and (bad := [c for c in cur if c not in p.currencies]):
            raise _bad(f"{p.name} doesn't take {', '.join(bad)}.")
        g.currencies = cur
    if body.payment_methods is not None:
        known = {c.key for c in p.payment_methods} if p else set()
        if bad := [m for m in body.payment_methods if m not in known]:
            raise _bad(f"Unknown payment method: {', '.join(bad)}.")
        g.payment_methods = list(dict.fromkeys(body.payment_methods))
    if body.notes is not None:
        g.notes = body.notes.strip() or None
    g.setup_step = max(g.setup_step, min(STEPS, body.step + 1))
    db.flush()
    _audit_gateway(db, meta, ctx, g, "payment_gateway.update", before)
    return _gateway_out(g, _counts(db))


@router.post("/gateways/{gateway_id}/status", response_model=GatewayOut)
def set_gateway_status(
    gateway_id: str, body: GatewayStatusIn, db: DbDep, meta: MetaDep, ctx: GatewaysCtx
) -> GatewayOut:
    """Activate (offer it to accounts) or take it off (accounts using it keep it)."""
    _platform_only(db, ctx)
    g = _gateway(db, gateway_id)
    before = _gateway_snap(g)
    if body.status == "active":
        p = providers.get(g.provider)
        if p is None or not p.available:
            raise _bad(f"{p.name if p else g.provider} can't be activated yet: its integration "
                       "is coming later.")  # fmt: skip
        if g.setup_step < STEPS:
            raise _bad("Finish the set-up steps first.")
        if g.activated_at is None:
            g.activated_at = utcnow()
    g.status = body.status
    db.flush()
    _audit_gateway(db, meta, ctx, g, f"payment_gateway.{body.status}", before)
    return _gateway_out(g, _counts(db))


@router.delete("/gateways/{gateway_id}", status_code=204)
def delete_gateway(gateway_id: str, db: DbDep, meta: MetaDep, ctx: GatewaysCtx) -> None:
    _platform_only(db, ctx)
    g = _gateway(db, gateway_id)
    if svc.gateways_in_use(db, g.id):
        raise _bad("Accounts have this gateway: take it away from them first, or set it "
                   "inactive.")  # fmt: skip
    _audit_gateway(db, meta, ctx, g, "payment_gateway.delete", _gateway_snap(g))
    db.delete(g)


# ---------------------------------------------------------------- accounts


@router.get("/accounts", response_model=list[PayAccount])
def accounts(db: DbDep, ctx: ViewCtx) -> list[PayAccount]:
    """The caller's account (unless it is the platform) and every account below it."""
    ids = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = [t for t in db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()])))
            if t.type is not TenantType.PLATFORM]  # fmt: skip
    tids = [t.id for t in rows]
    parents = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({t.parent_id for t in rows if t.parent_id} or {uuid.uuid4()})))}  # fmt: skip
    by: dict[uuid.UUID, list[TenantPaymentGateway]] = {}
    for tg in db.scalars(select(TenantPaymentGateway).where(
            TenantPaymentGateway.tenant_id.in_(tids or [uuid.uuid4()]))):  # fmt: skip
        by.setdefault(tg.tenant_id, []).append(tg)
    cards = pr.active_cards(db, tids)
    paid = _paid_counts(db, tids)
    out = [
        _pay_account(db, ctx, t, parents, by.get(t.id, []),
                     cards[t.id].currency if t.id in cards else None, paid)
        for t in rows
    ]  # fmt: skip
    out.sort(key=lambda a: (not a.own, a.active_gateway is None, a.name.lower()))
    return out


@router.get("/accounts/{tenant_id}", response_model=AccountPaymentsOut)
def account_payments(tenant_id: uuid.UUID, request: Request, db: DbDep, settings: SettingsDep,
                     ctx: ViewCtx) -> AccountPaymentsOut:  # fmt: skip
    return _account_out(db, settings, request, ctx, _account(db, ctx, tenant_id))


@router.get("/accounts/{tenant_id}/orders", response_model=list[OrderOut])
def account_orders(
    tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx,
    status_: Annotated[str | None, Query(alias="status", max_length=20)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[OrderOut]:  # fmt: skip
    t = _account(db, ctx, tenant_id)
    q = select(StoreOrder).where(StoreOrder.tenant_id == t.id,
                                 StoreOrder.channel != "promo")
    if status_:
        q = q.where(StoreOrder.status == status_)
    rows = db.scalars(q.order_by(StoreOrder.created_at.desc()).limit(limit))
    return [_order_out(o) for o in rows]


@router.post("/accounts/{tenant_id}/gateways", response_model=AccountPaymentsOut,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def assign_gateway(
    tenant_id: uuid.UUID, body: AssignIn, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: GatewaysCtx,
) -> AccountPaymentsOut:  # fmt: skip
    """Give an account a gateway; the account then enters its own keys for it."""
    _platform_only(db, ctx)
    t = _account(db, ctx, tenant_id)
    g = _gateway(db, body.gateway_id)
    if g.status != "active":
        raise _bad("Only an active gateway can be assigned.")
    if db.scalar(
        select(TenantPaymentGateway.id).where(
            TenantPaymentGateway.tenant_id == t.id, TenantPaymentGateway.gateway_id == g.id
        )
    ):
        raise _bad("The account already has this gateway.")  # fmt: skip
    tg = TenantPaymentGateway(
        tenant_id=t.id, gateway_id=g.id, mode="test" if g.allow_test else "live",
        status="setup", public={}, secret_hints={}, assigned_by=ctx.user.email,
        updated_by=ctx.user.email,
    )  # fmt: skip
    tg.gateway = g
    db.add(tg)
    db.flush()
    _audit_tg(db, meta, ctx, tg, "payment.gateway_assigned", None)
    return _account_out(db, settings, request, ctx, t)


@router.delete("/accounts/{tenant_id}/gateways/{tg_id}", response_model=AccountPaymentsOut)
def unassign_gateway(
    tenant_id: uuid.UUID, tg_id: str, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: GatewaysCtx,
) -> AccountPaymentsOut:  # fmt: skip
    _platform_only(db, ctx)
    t = _account(db, ctx, tenant_id)
    tg = _tg(db, t, tg_id)
    if tg.status == "active":
        raise _bad("Switch the gateway off first: the shop is taking payments with it.")
    _audit_tg(db, meta, ctx, tg, "payment.gateway_removed", _tg_snap(tg))
    db.delete(tg)
    db.flush()
    return _account_out(db, settings, request, ctx, t)


@router.put("/accounts/{tenant_id}/gateways/{tg_id}/credentials", response_model=AccountGatewayOut)
def save_credentials(
    tenant_id: uuid.UUID, tg_id: str, body: CredentialsIn, request: Request, db: DbDep,
    meta: MetaDep, settings: SettingsDep, ctx: ManageCtx,
) -> AccountGatewayOut:  # fmt: skip
    """The mode and keys. New keys need verifying again (and switch an active gateway off until
    they are)."""
    t = _account(db, ctx, tenant_id)
    tg = _tg(db, t, tg_id)
    before = _tg_snap(tg)
    try:
        changed = svc.save_credentials(settings, tg, body.mode, body.values)
    except svc.PaymentError as e:
        raise _bad(str(e)) from None
    tg.updated_by = ctx.user.email
    db.flush()
    if changed:
        _audit_tg(db, meta, ctx, tg, "payment.credentials_changed", before)
    card = pr.active_card(db, t.id)
    return _tg_out(db, settings, request, tg, card.currency if card else None)


@router.post("/accounts/{tenant_id}/gateways/{tg_id}/verify", response_model=CheckOut)
def verify_gateway(
    tenant_id: uuid.UUID, tg_id: str, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> CheckOut:  # fmt: skip
    """Ask the provider who the keys belong to and if the account can take payments."""
    t = _account(db, ctx, tenant_id)
    tg = _tg(db, t, tg_id)
    before = _tg_snap(tg)
    result = svc.verify(settings, tg)
    tg.updated_by = ctx.user.email
    db.flush()
    _audit_tg(db, meta, ctx, tg, "payment.verified" if result.ok else "payment.verify_failed",
              before)  # fmt: skip
    card = pr.active_card(db, t.id)
    return CheckOut(
        ok=result.ok,
        message=result.message,
        gateway=_tg_out(db, settings, request, tg, card.currency if card else None),
    )


@router.post("/accounts/{tenant_id}/gateways/{tg_id}/webhook", response_model=CheckOut)
def connect_webhook(
    tenant_id: uuid.UUID, tg_id: str, request: Request, db: DbDep, meta: MetaDep,
    settings: SettingsDep, ctx: ManageCtx,
) -> CheckOut:  # fmt: skip
    """Create the webhook at the provider with the account's key and keep its signing secret."""
    t = _account(db, ctx, tenant_id)
    tg = _tg(db, t, tg_id)
    before = _tg_snap(tg)
    result = svc.connect_webhook(settings, tg, _fallback(request))
    tg.updated_by = ctx.user.email
    db.flush()
    if result.ok:
        _audit_tg(db, meta, ctx, tg, "payment.webhook_connected", before)
    card = pr.active_card(db, t.id)
    return CheckOut(
        ok=result.ok,
        message=result.message,
        gateway=_tg_out(db, settings, request, tg, card.currency if card else None),
    )


@router.post("/accounts/{tenant_id}/gateways/{tg_id}/status", response_model=AccountPaymentsOut)
def set_active(
    tenant_id: uuid.UUID, tg_id: str, body: ActivateIn, request: Request, db: DbDep,
    meta: MetaDep, settings: SettingsDep, ctx: ManageCtx,
) -> AccountPaymentsOut:  # fmt: skip
    """Switch the gateway on for the shop (any other one is switched off), or off."""
    t = _account(db, ctx, tenant_id)
    tg = _tg(db, t, tg_id)
    before = _tg_snap(tg)
    if body.active:
        if problems := svc.activation_problems(settings, tg):
            raise _bad(problems)
        for other in db.scalars(select(TenantPaymentGateway).where(
                TenantPaymentGateway.tenant_id == t.id, TenantPaymentGateway.id != tg.id,
                TenantPaymentGateway.status == "active")):  # fmt: skip
            other_before = _tg_snap(other)
            other.status = "verified" if other.verified_at else "setup"
            _audit_tg(db, meta, ctx, other, "payment.deactivated", other_before)
        tg.status = "active"
        tg.activated_at = utcnow()
    elif tg.status == "active":
        tg.status = "verified" if tg.verified_at else "setup"
    tg.updated_by = ctx.user.email
    db.flush()
    _audit_tg(db, meta, ctx, tg, "payment.activated" if body.active else "payment.deactivated",
              before)  # fmt: skip
    return _account_out(db, settings, request, ctx, t)
