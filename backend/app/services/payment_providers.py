"""What each payment provider needs, so gateways can be set up step by step.

Providers differ in what an account must hand over (Stripe: a secret key and a webhook signing
secret; Razorpay: a key id and key secret; PayPal: a client id, a client secret and a webhook
id), in the currencies and payment methods they take, and in how their webhooks are set up.
Each provider is described here once; the set-up screens, the checks and the API read it.

Only providers with `available=True` have a working integration. The others are listed so the
platform can see what they will need; they cannot be activated yet.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

Mode = Literal["test", "live"]
MODES: tuple[Mode, ...] = ("test", "live")


@dataclass(frozen=True)
class CredentialField:
    key: str
    label: str
    secret: bool
    required: bool
    # What a value starts with in each mode ("sk_test_" ...). Empty: anything.
    prefixes: dict[str, tuple[str, ...]] = field(default_factory=dict)
    help: str = ""
    # Where to find it in the provider's dashboard.
    where: str = ""
    # Filled in by the platform (e.g. the webhook secret when it creates the webhook itself).
    automatic: bool = False


@dataclass(frozen=True)
class Choice:
    key: str
    label: str
    note: str = ""


@dataclass(frozen=True)
class ProviderDef:
    key: str
    name: str
    summary: str
    website: str
    docs_url: str
    dashboard_url: str
    available: bool
    # What the account needs before it can start (an account, business checks ...).
    requirements: tuple[str, ...]
    credentials: tuple[CredentialField, ...]
    payment_methods: tuple[Choice, ...]
    # None: the provider takes most currencies; the master can still narrow them down.
    currencies: tuple[str, ...] | None
    # How payment events reach us: "auto" (we create the webhook with the account's key) or
    # "manual" (the account creates it and pastes the signing secret).
    webhook: Literal["auto", "manual"]
    webhook_events: tuple[str, ...] = ()
    # Currencies without minor units (amounts are sent as whole numbers).
    zero_decimal: frozenset[str] = frozenset()
    steps: tuple[str, ...] = ()

    def field(self, key: str) -> CredentialField | None:
        return next((f for f in self.credentials if f.key == key), None)


STRIPE_ZERO_DECIMAL = frozenset(
    {"BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV",
     "XAF", "XOF", "XPF"}
)  # fmt: skip

STRIPE = ProviderDef(
    key="stripe",
    name="Stripe",
    summary="Cards, Apple Pay, Google Pay, Link and local payment methods in 135+ currencies, "
    "on a payment page hosted by Stripe.",
    website="https://stripe.com",
    docs_url="https://docs.stripe.com/payments/checkout",
    dashboard_url="https://dashboard.stripe.com/apikeys",
    available=True,
    requirements=(
        "A Stripe account in the partner's own name (money is paid out to it directly).",
        "For live mode: the account is activated in Stripe (business details and bank "
        "account added), so it can take payments.",
        "The payment methods to offer are switched on in Stripe (Settings > Payment methods).",
        "For webhooks: the platform's address is reachable from the internet over https.",
    ),
    credentials=(
        CredentialField(
            "secret_key",
            "Secret key",
            secret=True,
            required=True,
            prefixes={"test": ("sk_test_", "rk_test_"), "live": ("sk_live_", "rk_live_")},
            help="Used by the server to create payments. A restricted key (rk_) works if it "
            "can write Checkout Sessions and Webhook Endpoints and read the account.",
            where="Stripe Dashboard > Developers > API keys > Secret key",
        ),
        CredentialField(
            "publishable_key",
            "Publishable key",
            secret=False,
            required=False,
            prefixes={"test": ("pk_test_",), "live": ("pk_live_",)},
            help="Optional for now: the payment page is hosted by Stripe. Needed later for "
            "card forms inside the shop.",
            where="Stripe Dashboard > Developers > API keys > Publishable key",
        ),
        CredentialField(
            "webhook_secret",
            "Webhook signing secret",
            secret=True,
            required=False,
            prefixes={"test": ("whsec_",), "live": ("whsec_",)},
            help="Proves that payment events come from Stripe. Filled in automatically when "
            "the platform creates the webhook; paste it only if you made the webhook yourself.",
            where="Stripe Dashboard > Developers > Webhooks > your endpoint > Signing secret",
            automatic=True,
        ),
    ),
    payment_methods=(
        Choice("card", "Cards", "Includes Apple Pay and Google Pay where the device has them."),
        Choice("link", "Link", "Stripe's saved-details checkout."),
        Choice("ideal", "iDEAL", "Netherlands, EUR only."),
        Choice("bancontact", "Bancontact", "Belgium, EUR only."),
        Choice("alipay", "Alipay"),
        Choice("klarna", "Klarna", "Pay later, in supported countries."),
    ),
    currencies=None,
    webhook="auto",
    webhook_events=(
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed",
        "checkout.session.expired",
        "charge.refunded",
    ),
    zero_decimal=STRIPE_ZERO_DECIMAL,
    steps=(
        "Choose test or live mode.",
        "Paste the secret key (and the publishable key if you have it).",
        "Verify: the platform asks Stripe who the key belongs to and if it can take payments.",
        "Connect the webhook: the platform creates it in Stripe and keeps its secret.",
        "Activate: the shop's checkout opens with Stripe.",
    ),
)

RAZORPAY = ProviderDef(
    key="razorpay",
    name="Razorpay",
    summary="UPI, cards, net banking and wallets for India.",
    website="https://razorpay.com",
    docs_url="https://razorpay.com/docs/payments/payment-gateway/",
    dashboard_url="https://dashboard.razorpay.com/app/website-app-settings/api-keys",
    available=False,
    requirements=(
        "A Razorpay account with KYC completed for live mode.",
        "Charges are in INR for Indian accounts (international cards need approval).",
    ),
    credentials=(
        CredentialField(
            "key_id",
            "Key id",
            secret=False,
            required=True,
            prefixes={"test": ("rzp_test_",), "live": ("rzp_live_",)},
            where="Razorpay Dashboard > Account & Settings > API keys",
        ),
        CredentialField(
            "key_secret",
            "Key secret",
            secret=True,
            required=True,
            where="Shown once when the key is generated",
        ),
        CredentialField(
            "webhook_secret",
            "Webhook secret",
            secret=True,
            required=True,
            help="Chosen by you when you add the webhook in Razorpay.",
            where="Razorpay Dashboard > Account & Settings > Webhooks",
        ),
    ),
    payment_methods=(
        Choice("card", "Cards"),
        Choice("upi", "UPI"),
        Choice("netbanking", "Net banking"),
        Choice("wallet", "Wallets"),
    ),
    currencies=("INR",),
    webhook="manual",
)

PAYPAL = ProviderDef(
    key="paypal",
    name="PayPal",
    summary="PayPal balance, cards and Pay Later through PayPal Checkout.",
    website="https://www.paypal.com/business",
    docs_url="https://developer.paypal.com/docs/checkout/",
    dashboard_url="https://developer.paypal.com/dashboard/applications",
    available=False,
    requirements=("A PayPal Business account.", "A REST app in the PayPal developer dashboard."),
    credentials=(
        CredentialField(
            "client_id",
            "Client id",
            secret=False,
            required=True,
            where="Developer dashboard > Apps & Credentials",
        ),
        CredentialField(
            "client_secret",
            "Client secret",
            secret=True,
            required=True,
            where="Developer dashboard > Apps & Credentials",
        ),
        CredentialField(
            "webhook_id",
            "Webhook id",
            secret=False,
            required=True,
            help="Used to check that events come from PayPal.",
            where="Developer dashboard > your app > Webhooks",
        ),
    ),
    payment_methods=(
        Choice("paypal", "PayPal"),
        Choice("card", "Cards"),
        Choice("paylater", "Pay Later"),
    ),
    currencies=None,
    webhook="manual",
)

PROVIDERS: dict[str, ProviderDef] = {p.key: p for p in (STRIPE, RAZORPAY, PAYPAL)}
CURRENCY = re.compile(r"^[A-Z]{3}$")


def get(key: str) -> ProviderDef | None:
    return PROVIDERS.get(key)


def check_value(f: CredentialField, mode: str, value: str) -> str | None:
    """Why a value can't be right for this field and mode, or None."""
    if any(c.isspace() for c in value):
        return f"{f.label} can't contain spaces."
    if len(value) > 500:
        return f"{f.label} is too long."
    allowed = f.prefixes.get(mode)
    if allowed and not value.startswith(allowed):
        other = next((m for m, p in f.prefixes.items() if m != mode and value.startswith(p)), None)
        if other:
            return f"This {f.label.lower()} is for {other} mode, but the gateway is in {mode} mode."
        return f"{f.label} should start with {' or '.join(allowed)}."
    return None


def minor_units(provider: ProviderDef, currency: str, amount: float) -> int:
    """An amount in the provider's smallest unit (cents), as its API wants it."""
    from decimal import ROUND_HALF_UP, Decimal

    d = Decimal(str(amount))
    if currency.upper() in provider.zero_decimal:
        return int(d.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return int((d * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
