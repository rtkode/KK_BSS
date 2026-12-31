"""Payment gateways: the master list, each account's own gateway settings, and shop orders.

A **payment gateway** (Master data > Payment gateways) is set up once by the platform's admins,
step by step: which provider it uses (Stripe first), what every account must supply to use it
(keys, webhook secret ...), and the options it allows (test and live mode, currencies, payment
methods). It stays a draft until it is activated.

A gateway is then **assigned** to an account (`TenantPaymentGateway`). The account enters its
own keys from its provider account, the platform checks them with the provider (verify), sets up
the webhook, and the account activates it. Money goes straight to the account's own provider
account; the platform never sees a card. Secrets are encrypted at rest and only sent back masked.

A **shop order** (`StoreOrder`) is one purchase in a customer shop: the plan as it was sold, the
price paid, the promo code, and the payment at the provider. Delivering the eSIM is the next
phase; an order records that it is waiting for it.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    JSON,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin
from app.models.supplier import SupplierId, new_id


class PaymentGateway(TimestampMixin, Base):
    __tablename__ = "payment_gateways"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # Short unique code shown in lists and reports: "STRIPE", "STRIPE-EU".
    code: Mapped[str] = mapped_column(String(20), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    # The integration it uses: "stripe" (see app/services/payment_providers.py).
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    # Shown to accounts when they set it up.
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # draft (being set up), active (can be assigned and used), inactive (no longer offered;
    # accounts that use it keep working until it is taken away from them).
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="draft", index=True)
    setup_step: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    allow_test: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    allow_live: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # ISO 4217 codes the gateway may charge in; empty means every currency the provider takes.
    currencies: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    # Payment methods offered at checkout; empty means the ones switched on at the provider.
    payment_methods: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)  # for the platform's admins
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class TenantPaymentGateway(TimestampMixin, Base):
    """A gateway assigned to an account, with the account's own keys for it."""

    __tablename__ = "tenant_payment_gateways"
    __table_args__ = (UniqueConstraint("tenant_id", "gateway_id"),)

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    gateway_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("payment_gateways.id", ondelete="RESTRICT"), nullable=False,
        index=True,
    )  # fmt: skip
    mode: Mapped[str] = mapped_column(String(10), nullable=False, default="test")  # test, live
    # setup (keys missing or changed), verified (keys checked with the provider),
    # active (the shop takes payments with it), disabled (switched off by the account).
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="setup")
    # Values that are not secret: a publishable key, and what the provider told us about the
    # account (id, name, country, currency, whether it can take payments), the webhook's id.
    public: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Secrets as one encrypted JSON object ({"secret_key": ..., "webhook_secret": ...}).
    secrets_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The last four characters of each long secret, to recognise it.
    secret_hints: Mapped[dict[str, str]] = mapped_column(JSON, nullable=False, default=dict)
    verified_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_check_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_check_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    last_check_message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    activated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    assigned_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    gateway: Mapped[PaymentGateway] = relationship(lazy="joined")


class StoreOrder(TimestampMixin, Base):
    __tablename__ = "store_orders"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # Shown to the customer and on the provider's receipt: "WAN-7K3M9Q".
    number: Mapped[str] = mapped_column(String(24), nullable=False, unique=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # A random key the customer's browser holds, so an order's page can't be guessed.
    access_key: Mapped[str] = mapped_column(String(64), nullable=False)
    # pending (sent to pay), paid, failed, expired (not paid in time), refunded
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    # After payment (see app/services/fulfilment.py): waiting (paid, not handled yet),
    # kyc_pending (identity check first), awaiting_stock (no eSIM in stock yet), delivered (eSIM
    # issued and emailed), cancelled (identity check rejected, or refunded before delivery).
    fulfilment: Mapped[str | None] = mapped_column(String(20), nullable=True, index=True)
    fulfilment_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # The customer, once the order is paid; until then their details wait in customer_data
    # (identity document number encrypted in kyc_enc).
    customer_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("customers.id", ondelete="SET NULL"), nullable=True, index=True
    )
    customer_data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    kyc_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Where the buyer was: internet address and the country it maps to (None: unknown).
    buyer_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    buyer_country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    confirmation_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    country_iso2: Mapped[str | None] = mapped_column(String(2), nullable=True)
    # The plan as it was sold (names and amounts are copied, in case the catalogue changes).
    bundle_id: Mapped[str] = mapped_column(String(36), nullable=False)
    catalogue_id: Mapped[str] = mapped_column(String(36), nullable=False)
    # The catalogue area sold: the country, or the region id (None: the whole catalogue).
    area: Mapped[str | None] = mapped_column(String(36), nullable=True)
    plan_name: Mapped[str] = mapped_column(String(200), nullable=False)
    data_label: Mapped[str | None] = mapped_column(String(40), nullable=True)
    validity_days: Mapped[int | None] = mapped_column(Integer, nullable=True)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    price: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    discount: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False, default=0)
    total: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    promo_code: Mapped[str | None] = mapped_column(String(60), nullable=True)
    promotion_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    promo_code_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Paid with the customer's tokens (provider "tokens"): how many left the token wallet.
    # Also set on a card order paid partly from the wallet (`wallet_amount` is the money those
    # tokens cover; the card paid `total - wallet_amount`).
    tokens: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    wallet_amount: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    # A part payment's tokens: held (kept aside while the card is paid), captured, released.
    token_hold: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # The payment at the provider.
    gateway_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("tenant_payment_gateways.id", ondelete="SET NULL"), nullable=True
    )
    provider: Mapped[str] = mapped_column(String(20), nullable=False)
    mode: Mapped[str] = mapped_column(String(10), nullable=False)
    provider_session_id: Mapped[str | None] = mapped_column(String(255), nullable=True, index=True)
    provider_payment_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    checkout_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, index=True)
    failure_message: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Costing, taken when the order is made (see app/services/finance.py): the supplier the plan
    # comes from, when the costs were taken, whether they were worked out later from the rates
    # in force then (orders made before costing existed), and why a cost is missing, if one is.
    supplier_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    costed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    cost_estimated: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    cost_problem: Mapped[str | None] = mapped_column(String(300), nullable=True)
    # The customer chose to add this plan to an eSIM they already have from the plan's supplier
    # (None: a new eSIM from stock). Checked again when the order is fulfilled.
    target_sim_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Where it was sold: shop (the hosted shop), b2c (the account's own portal, through the B2C
    # API: eSIMs come from the account's own stock only) or b2b (the account's own system, through
    # the B2B API). Both APIs' customers paid the account itself: the total is what the account
    # pays, from its prepaid wallet (provider "wallet") or not at all here (provider "partner").
    # promo: an eSIM given away through a brand (services/promo_esims.py): the total is 0, the
    # account's own reports count it as a cost, and it is no order of the shop.
    channel: Mapped[str] = mapped_column(
        String(5), nullable=False, default="shop", server_default="shop"
    )
    # B2B: the caller's own reference (one order per reference), and whether we email its customer.
    api_credential_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    api_reference: Mapped[str | None] = mapped_column(String(80), nullable=True)
    email_customer: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="1"
    )

    __table_args__ = (
        Index("ix_store_orders_token_hold", "customer_id", "token_hold"),
        Index("ix_store_orders_api_credential", "api_credential_id", "created_at"),
        UniqueConstraint("tenant_id", "api_reference", name="uq_store_orders_api_reference"),
    )

    shares: Mapped[list[SaleShare]] = relationship(
        back_populates="order", cascade="all, delete-orphan", lazy="selectin",
        order_by="SaleShare.level",
    )  # fmt: skip


class SaleShare(Base):
    """How one order's money splits between the accounts it passed through, frozen at the sale.

    One row per account in the chain from the platform (level 0) down to the account whose shop
    sold it. `revenue` is what the account received (the customer's payment for the seller, the
    account below's buying price for the others) and `cost` what it paid: the account above's
    selling price on its active rate card, or for the platform the supplier's rate. Later rate
    changes never rewrite these.
    """

    __tablename__ = "store_order_shares"

    order_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("store_orders.id", ondelete="CASCADE"), primary_key=True
    )
    level: Mapped[int] = mapped_column(Integer, primary_key=True)  # 0 = platform
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    is_seller: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    revenue: Mapped[Decimal | None] = mapped_column(Numeric(14, 6), nullable=True)
    cost: Mapped[Decimal | None] = mapped_column(Numeric(14, 6), nullable=True)
    # Where the cost came from: supplier (supplier rate card in force), card (rate card line
    # costs, when the supplier's rates were not found) or rate_card (the account above's price).
    cost_source: Mapped[str | None] = mapped_column(String(12), nullable=True)

    order: Mapped[StoreOrder] = relationship(back_populates="shares")
