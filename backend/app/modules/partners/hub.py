"""The partner hub: one short summary per area of a partner's business, for the action widgets
on the partner page (catalogues, promotions, shop, customers, payments, wallet, tokens).

Each area is filled in only when the caller has that area's view permission; the page leaves
out the widgets that come back empty. Counts are the partner's own, not its branch's.
"""

from __future__ import annotations

import uuid
from datetime import timedelta
from decimal import Decimal

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import ColumnElement, func, select

from app.core.deps import DbDep, tenant_in_scope
from app.models import (
    Customer,
    CustomerService,
    CustomerWallet,
    EngagementMessage,
    PartnerCatalogue,
    PartnerInvoice,
    PromoEsim,
    Promotion,
    SimCard,
    Storefront,
    StoreOrder,
    TenantPaymentGateway,
    TenantType,
    TokenSettings,
    Wallet,
)
from app.models.base import utcnow
from app.modules.resellers.held import resellers_of
from app.services import engagement, promo_esims, wallets
from app.services import storefronts as shops

from .router import ViewCtx

router = APIRouter(prefix="/partners", tags=["partners"])


class HubCount(BaseModel):
    total: int
    active: int


class HubPromoEsims(BaseModel):
    running: int  # eSIMs with brands, not used yet
    activated: int
    due: int  # unused past the end: to take back


class HubShop(BaseModel):
    exists: bool
    enabled: bool
    name: str | None
    domain: str | None
    template: str | None
    # The chatbot the shop's pages show now (Storefronts chat switch), if any.
    chatbot: str | None = None


class HubCustomers(BaseModel):
    total: int
    active_services: int
    kyc_waiting: int


class HubEngagement(BaseModel):
    on: int  # automatic emails switched on, the ones that always go out included
    total: int
    sent_30d: int
    paused: bool


class HubMoney(BaseModel):
    currency: str
    amount: Decimal


class HubPayments(BaseModel):
    gateways: int
    live: int
    orders_30d: int
    sales_30d: list[HubMoney]


class HubWallet(BaseModel):
    exists: bool
    currency: str | None
    balance: Decimal
    reserved: Decimal
    state: str  # ok, low, paused (sales stop)


class HubTokens(BaseModel):
    enabled: bool
    name: str
    symbol: str
    holders: int
    balance: Decimal


class HubInvoices(BaseModel):
    issued: int  # issued, not paid yet
    due: Decimal
    currency: str | None
    drafts: int


class HubResellers(BaseModel):
    count: int  # resellers selling this account's stock (any depth through resellers)
    direct: int  # straight below it
    sims: int  # SIMs they hold
    available: int  # of those, not installed or sold yet
    installed: int


class PartnerHub(BaseModel):
    catalogues: HubCount | None = None
    promotions: HubCount | None = None
    promo_esims: HubPromoEsims | None = None
    storefront: HubShop | None = None
    customers: HubCustomers | None = None
    engagement: HubEngagement | None = None
    payments: HubPayments | None = None
    wallet: HubWallet | None = None
    tokens: HubTokens | None = None
    invoices: HubInvoices | None = None
    resellers: HubResellers | None = None


@router.get("/{tenant_id}/hub", response_model=PartnerHub)
def partner_hub(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> PartnerHub:
    t = tenant_in_scope(db, ctx, tenant_id)
    can = ctx.permissions.__contains__
    out = PartnerHub()

    def count(model: type, *where: ColumnElement[bool]) -> int:
        return db.scalar(select(func.count()).select_from(model).where(*where)) or 0

    if can("catalogue.view"):
        out.catalogues = HubCount(
            total=count(PartnerCatalogue, PartnerCatalogue.tenant_id == t.id,
                        PartnerCatalogue.status != "killed"),
            active=count(PartnerCatalogue, PartnerCatalogue.tenant_id == t.id,
                         PartnerCatalogue.status == "active"),
        )  # fmt: skip
    if can("promo.view"):
        out.promotions = HubCount(
            total=count(Promotion, Promotion.tenant_id == t.id, Promotion.status != "archived"),
            active=count(Promotion, Promotion.tenant_id == t.id, Promotion.status == "active"),
        )
        if promo_esims.can_issue(t):
            figs = promo_esims.figures(db, PromoEsim.tenant_id == t.id, by=PromoEsim.tenant_id)
            f = figs.get(t.id, promo_esims.Figures())
            out.promo_esims = HubPromoEsims(running=f.out, activated=f.activated, due=f.expired)
    if can("storefront.view"):
        s = db.get(Storefront, t.id)
        out.storefront = HubShop(
            exists=s is not None and s.template_id is not None,
            enabled=bool(s and s.enabled),
            name=(s.display_name if s else None) or t.name,
            domain=s.domain if s else None,
            template=s.template.name if s and s.template else None,
            chatbot=bot.name if (bot := shops.chat_bot(db, s)) else None,
        )
    if can("customers.view"):
        out.customers = HubCustomers(
            total=count(Customer, Customer.tenant_id == t.id),
            active_services=count(CustomerService, CustomerService.tenant_id == t.id,
                                  CustomerService.status == "active"),
            kyc_waiting=count(Customer, Customer.tenant_id == t.id,
                              Customer.kyc_status == "submitted"),
        )  # fmt: skip
        st = engagement.settings_of(db, t.id)
        out.engagement = HubEngagement(
            on=sum(engagement.is_on(db, st, j) for j in engagement.JOURNEYS),
            total=len(engagement.JOURNEYS),
            sent_30d=count(EngagementMessage, EngagementMessage.tenant_id == t.id,
                           EngagementMessage.sent_at >= utcnow() - timedelta(days=30)),
            paused=not st.enabled,
        )  # fmt: skip
    if can("payments.view"):
        since = utcnow() - timedelta(days=30)
        paid = (StoreOrder.tenant_id == t.id, StoreOrder.status == "paid",
                StoreOrder.paid_at >= since, StoreOrder.channel != "promo")  # fmt: skip
        sales = db.execute(
            select(StoreOrder.currency, func.sum(StoreOrder.total))
            .where(*paid)
            .group_by(StoreOrder.currency)
            .order_by(func.sum(StoreOrder.total).desc())
        ).all()
        out.payments = HubPayments(
            gateways=count(TenantPaymentGateway, TenantPaymentGateway.tenant_id == t.id),
            live=count(TenantPaymentGateway, TenantPaymentGateway.tenant_id == t.id,
                       TenantPaymentGateway.status == "active",
                       TenantPaymentGateway.mode == "live"),
            orders_30d=count(StoreOrder, *paid),
            sales_30d=[HubMoney(currency=c, amount=a or Decimal(0)) for c, a in sales],
        )  # fmt: skip
    if can("wallet.view"):
        w = db.get(Wallet, t.id)
        out.wallet = HubWallet(
            exists=w is not None,
            currency=w.currency if w else None,
            balance=w.balance if w else Decimal(0),
            reserved=w.reserved if w else Decimal(0),
            state=wallets.state(w) if w else "ok",
        )
    if can("tokens.view"):
        ts = db.get(TokenSettings, t.id)
        holders, balance = db.execute(
            select(func.count(), func.coalesce(func.sum(CustomerWallet.balance), 0)).where(
                CustomerWallet.tenant_id == t.id, CustomerWallet.balance > 0
            )
        ).one()
        out.tokens = HubTokens(
            enabled=bool(ts and ts.enabled),
            name=ts.name if ts else "Tokens",
            symbol=ts.symbol if ts else "TK",
            holders=holders or 0,
            balance=Decimal(balance or 0),
        )
    if t.id != ctx.user.tenant_id and t.parent_id is not None:
        rows = list(
            db.scalars(
                select(PartnerInvoice).where(
                    PartnerInvoice.partner_id == t.id,
                    PartnerInvoice.status.in_(("draft", "issued")),
                )
            )
        )
        out.invoices = HubInvoices(
            issued=sum(r.status == "issued" for r in rows),
            due=sum((r.total for r in rows if r.status == "issued"), Decimal(0)),
            currency=next((r.currency for r in rows), None),
            drafts=sum(r.status == "draft" for r in rows),
        )  # fmt: skip
    if can("tenants.view") and t.type is not TenantType.PLATFORM:
        sellers = resellers_of(db, t)
        ids = [r.id for r in sellers]
        sims = available = installed = 0
        for i in range(0, len(ids), 1000):
            for st, inst, n in db.execute(
                select(SimCard.status, SimCard.installed_at.is_not(None), func.count())
                .where(SimCard.partner_id.in_(ids[i : i + 1000]))
                .group_by(SimCard.status, SimCard.installed_at.is_not(None))
            ):
                sims += n
                if inst or st in ("reserved", "assigned", "active"):
                    installed += n
                elif st == "available":
                    available += n
        out.resellers = HubResellers(
            count=len(sellers), direct=sum(r.parent_id == t.id for r in sellers),
            sims=sims, available=available, installed=installed,
        )  # fmt: skip
    return out
