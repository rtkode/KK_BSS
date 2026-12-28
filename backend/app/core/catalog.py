"""The platform's built-in modules, permission keys, system roles and partner API scopes.

This is the single source of truth: it is synced into the database on every startup, so a
new permission added here appears without a hand-written data migration.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ModuleDef:
    key: str
    name: str
    description: str
    is_core: bool
    sort_order: int


@dataclass(frozen=True)
class PermissionDef:
    key: str
    module_key: str
    description: str


@dataclass(frozen=True)
class SubModuleDef:
    """A part of a module that can be switched off on its own for a partner.

    Its permissions only take effect while both the module and the part are on.
    """

    key: str
    module_key: str
    name: str
    description: str
    permissions: tuple[str, ...]


@dataclass(frozen=True)
class RoleDef:
    key: str
    name: str
    description: str
    permissions: tuple[str, ...]
    # Tenant types whose users may hold this role.
    tenant_types: tuple[str, ...]


@dataclass(frozen=True)
class ApiScopeDef:
    key: str
    module_key: str
    description: str


MODULES: tuple[ModuleDef, ...] = (
    ModuleDef("platform", "Platform", "System settings, setup and health", True, 10),
    ModuleDef("branding", "Branding", "Logos, colours and white-label settings", True, 20),
    ModuleDef("audit", "Audit log", "Record of every change and sign-in", True, 30),
    ModuleDef("tenants", "Partner network", "Partners, sub-partners and resellers", True, 40),
    ModuleDef("iam", "Users and roles", "Users, roles and permissions", True, 50),
    ModuleDef(
        "master_data",
        "Master data",
        "Countries, regions and other reference data shared by every account",
        True,
        55,
    ),
    ModuleDef(
        "partner_api",
        "B2B API",
        "B2B: API keys for the account's own systems, development and production",
        False,
        60,
    ),
    ModuleDef(
        "b2c_api",
        "B2C API",
        "B2C: the account's own storefront sells its catalogues and allotted eSIMs through an API",
        False,
        62,
    ),
    # Business modules: defined now so they can be switched on per tenant as they are built.
    ModuleDef(
        "catalogue", "Catalogue and pricing", "Destinations, bundles, price lists", False, 100
    ),
    ModuleDef(
        "storefront",
        "Storefronts",
        "Customer shops on the partner's own address, built from templates",
        False,
        105,
    ),
    ModuleDef(
        "inventory",
        "Suppliers and inventory",
        "Network suppliers, eSIM and pSIM stock and provisioning",
        False,
        110,
    ),
    ModuleDef(
        "mvno",
        "MVNO",
        "Monthly plans with a permanent number: packages, rate cards, SIM stock, subscribers",
        False,
        115,
    ),
    ModuleDef("orders", "Orders", "Orders, coupons and fulfilment", False, 120),
    ModuleDef(
        "billing",
        "Payments and billing",
        "Payment gateways for the shop, then wallets and invoices",
        False,
        130,
    ),
    ModuleDef(
        "support",
        "Customers",
        "Shop customers, their data and identity checks, their eSIMs and services",
        False,
        140,
    ),
    ModuleDef(
        "notifications",
        "Marketing",
        "Marketing contacts, email templates with approval, scheduled campaigns and their results",
        False,
        150,
    ),
    ModuleDef(
        "service",
        "Customer Service",
        "Chatbots on the account's own pages, live chat with customers, knowledge base and alerts",
        False,
        145,
    ),
    ModuleDef(
        "control",
        "Control Center",
        "Everyday tools in one place: generate QR codes, quick fixes, reminders and more",
        False,
        148,
    ),
    ModuleDef("reporting", "Reports and analytics", "Sales, usage and margin reports", False, 160),
    ModuleDef(
        "automation",
        "Automation",
        "Monitoring agents that watch each area of the business and report issues",
        False,
        170,
    ),
)

# Modules that are built and can be switched on. The rest show as "coming later".
AVAILABLE_MODULES = frozenset(
    {
        "platform",
        "branding",
        "audit",
        "tenants",
        "iam",
        "master_data",
        "partner_api",
        "b2c_api",
        "inventory",
        "mvno",
        "catalogue",
        "storefront",
        "billing",
        "reporting",
        "support",
        "notifications",
        "service",
        "control",
        "automation",
    }
)

PERMISSIONS: tuple[PermissionDef, ...] = (
    PermissionDef("platform.settings.view", "platform", "View system status and settings"),
    PermissionDef("platform.settings.manage", "platform", "Change system settings"),
    PermissionDef("branding.view", "branding", "View branding"),
    PermissionDef("branding.manage", "branding", "Change branding, logos and colours"),
    PermissionDef("mail.manage", "branding", "Set up email sending, email design and messages"),
    PermissionDef("audit.view", "audit", "View the audit log"),
    PermissionDef("tenants.view", "tenants", "View partners and resellers"),
    PermissionDef("tenants.manage", "tenants", "Create, change and suspend partners and resellers"),
    PermissionDef("modules.manage", "tenants", "Switch modules on or off for partners below you"),
    PermissionDef(
        "tenants.view_as",
        "tenants",
        "View the app as a partner or reseller below you sees it (read-only, logged)",
    ),
    PermissionDef(
        "tenants.rates",
        "tenants",
        "Build, import and activate the rate cards partners below you buy at",
    ),
    PermissionDef(
        "catalogue.view", "catalogue", "View catalogues, their bundles and the rates they cost at"
    ),
    PermissionDef(
        "catalogue.manage", "catalogue", "Create and change catalogues, bundles and their prices"
    ),
    PermissionDef("promo.view", "catalogue", "View promotions, their codes and how they are used"),
    PermissionDef("promo.manage", "catalogue", "Create, change and run promotions and promo codes"),
    PermissionDef("storefront.view", "storefront", "View customer shops and the templates"),
    PermissionDef(
        "storefront.manage",
        "storefront",
        "Pick a shop's template, change its texts and address, open and close it",
    ),
    PermissionDef(
        "storefront.customer_data",
        "storefront",
        "Set what the shop asks customers at checkout, where it sells and when an ID check is"
        " needed",
    ),
    PermissionDef(
        "storefront.templates",
        "storefront",
        "Upload storefront templates and their new versions (platform only)",
    ),
    PermissionDef(
        "payments.view", "billing", "View payment gateway settings and the shop's payments"
    ),
    PermissionDef(
        "payments.manage",
        "billing",
        "Enter payment gateway keys, verify them and switch the gateway on or off",
    ),
    PermissionDef(
        "payments.gateways",
        "billing",
        "Set up payment gateways in master data and assign them to accounts (platform only)",
    ),
    PermissionDef(
        "wallet.view",
        "billing",
        "View prepaid wallets: your own balance and transactions, and those of accounts below",
    ),
    PermissionDef(
        "wallet.manage",
        "billing",
        "Top up and correct the prepaid wallets of accounts below, set their low-balance alerts",
    ),
    PermissionDef(
        "tokens.view",
        "billing",
        "View subscriber tokens: the token's value and top-up packs, customers' token wallets"
        " and the token reports",
    ),
    PermissionDef(
        "tokens.manage",
        "billing",
        "Set up subscriber tokens, correct or freeze a customer's token wallet, refund a plan"
        " paid with tokens",
    ),
    PermissionDef(
        "reports.view",
        "reporting",
        "View financial reports: sales, profit and loss, products and partners",
    ),
    PermissionDef(
        "accounts.view",
        "reporting",
        "View transactions: expenses and extra income booked for your account and those below",
    ),
    PermissionDef(
        "accounts.manage",
        "reporting",
        "Book, change and delete expenses and extra income, and keep the transaction categories",
    ),
    PermissionDef(
        "customers.view",
        "support",
        "View shop customers, their details, eSIMs and services",
    ),
    PermissionDef(
        "customers.manage",
        "support",
        "Change customers, review identity checks, issue and resend eSIMs, change services",
    ),
    PermissionDef(
        "customers.settings",
        "support",
        "Set what the shop asks customers, where they may buy from and when an ID check is needed",
    ),
    PermissionDef(
        "campaigns.view",
        "notifications",
        "View marketing contacts, email templates, campaigns and their results",
    ),
    PermissionDef(
        "campaigns.contacts",
        "notifications",
        "Add, import and change marketing contacts; subscribe and unsubscribe them",
    ),
    PermissionDef(
        "campaigns.manage",
        "notifications",
        "Design email templates and send them for approval; create, schedule and run campaigns",
    ),
    PermissionDef(
        "campaigns.approve",
        "notifications",
        "Approve or reject email templates and share approved ones with accounts below",
    ),
    PermissionDef("control.qr", "control", "Generate QR codes (Control Center)"),
    PermissionDef("control.fix", "control", "Run quick fixes (Control Center)"),
    PermissionDef("control.reminders", "control", "Set reminders (Control Center)"),
    PermissionDef(
        "service.view",
        "service",
        "View chatbots, chats, the knowledge base, automated answers and alerts",
    ),
    PermissionDef(
        "service.manage",
        "service",
        "Set up chatbots (behaviour, look, rules, embed script), the knowledge base and answers",
    ),
    PermissionDef(
        "service.agent",
        "service",
        "Answer customers in live chats, take over from the bot, handle alerts",
    ),
    PermissionDef(
        "tickets.view",
        "service",
        "See customer support tickets and the customer details on them",
    ),
    PermissionDef(
        "tickets.work",
        "service",
        "Work on tickets: reply to customers, change status, run the suggested fixes"
        " (send the eSIM again, ...)",
    ),
    PermissionDef(
        "tickets.manage",
        "service",
        "Set up support: categories and time limits, escalation, who handles the tickets of"
        " accounts below; support reports",
    ),
    PermissionDef(
        "automation.view",
        "automation",
        "See the monitoring agents, their report cards and the issues they raise",
    ),
    PermissionDef(
        "automation.manage",
        "automation",
        "Switch agents on or off, set their checks and limits, run them now, set email alerts",
    ),
    PermissionDef(
        "automation.issues",
        "automation",
        "Acknowledge and resolve the issues the agents raise",
    ),
    PermissionDef("users.view", "iam", "View users"),
    PermissionDef("users.manage", "iam", "Create and change users and their roles"),
    PermissionDef("roles.manage", "iam", "Create and change custom roles"),
    PermissionDef("masters.view", "master_data", "View master data: countries and regions"),
    PermissionDef(
        "masters.manage", "master_data", "Change master data, import it from the old system"
    ),
    PermissionDef("suppliers.view", "inventory", "View suppliers"),
    PermissionDef(
        "suppliers.manage",
        "inventory",
        "Set up and change suppliers, import them from the old system",
    ),
    PermissionDef(
        "suppliers.secrets", "inventory", "Show suppliers' API keys and portal passwords in full"
    ),
    PermissionDef(
        "suppliers.api",
        "inventory",
        "Use the supplier API console: test connections and run supplier operations, "
        "including ones that change a live service",
    ),
    PermissionDef(
        "suppliers.rates",
        "inventory",
        "Import, edit and publish suppliers' rate cards",
    ),
    PermissionDef("inventory.view", "inventory", "View SIM stock"),
    PermissionDef(
        "inventory.manage",
        "inventory",
        "Load suppliers' SIM files, add and change SIMs, set low-stock levels",
    ),
    PermissionDef(
        "inventory.secrets", "inventory", "Show SIM activation codes, PIN and PUK in full"
    ),
    PermissionDef(
        "mvno.view", "mvno", "View the MVNO market: packages, rate cards, plans, SIMs, subscribers"
    ),
    PermissionDef(
        "mvno.packages",
        "mvno",
        "Set up suppliers' MVNO packages and roaming costs (platform only)",
    ),
    PermissionDef(
        "mvno.rates", "mvno", "Build the MVNO rate cards partners below you buy at"
    ),
    PermissionDef(
        "mvno.stock", "mvno", "Load MVNO SIMs and phone numbers and give them to partners"
    ),
    PermissionDef(
        "mvno.plans",
        "mvno",
        "Set up the shop's MVNO plans and prices, reminders and payment rules",
    ),
    PermissionDef(
        "mvno.subscribers",
        "mvno",
        "Work on MVNO subscriptions: activate SIMs, record payments, port numbers in and out,"
        " cancel",
    ),
    PermissionDef("mvno.secrets", "mvno", "Show MVNO SIMs' PIN, PUK and activation codes"),
    PermissionDef("api.credentials.view", "partner_api", "View B2B API keys"),
    PermissionDef(
        "api.credentials.manage", "partner_api", "Create, roll, stop and revoke B2B keys"
    ),
    PermissionDef(
        "api.live.approve", "partner_api", "Approve B2B production access for partners below you"
    ),
    PermissionDef("b2c.view", "b2c_api", "View B2C API keys and what is open for B2C"),
    PermissionDef(
        "b2c.manage", "b2c_api", "Create and revoke B2C API keys and open catalogues for B2C"
    ),
    PermissionDef("b2c.approve", "b2c_api", "Approve B2C production access for partners below you"),
)

# Parts of a module that can be switched off for a partner while the rest stays on.
SUBMODULES: tuple[SubModuleDef, ...] = (
    SubModuleDef(
        "branding.look",
        "branding",
        "Logos and colours",
        "Brand, logos, colours and sign-in page",
        ("branding.view", "branding.manage"),
    ),
    SubModuleDef(
        "branding.mail",
        "branding",
        "Email",
        "Email sending, email design and messages",
        ("mail.manage",),
    ),
    SubModuleDef(
        "tenants.partners",
        "tenants",
        "Partners and resellers",
        "See, add and change accounts below",
        ("tenants.view", "tenants.manage", "tenants.view_as"),
    ),
    SubModuleDef(
        "tenants.rates",
        "tenants",
        "Rate cards",
        "Build and activate the rate cards accounts below buy at",
        ("tenants.rates",),
    ),
    SubModuleDef(
        "tenants.modules",
        "tenants",
        "Module access",
        "Switch modules on or off for accounts below",
        ("modules.manage",),
    ),
    SubModuleDef(
        "iam.users", "iam", "Users", "See, add and change users", ("users.view", "users.manage")
    ),
    SubModuleDef("iam.roles", "iam", "Roles", "Create and change custom roles", ("roles.manage",)),
    SubModuleDef(
        "inventory.suppliers",
        "inventory",
        "Suppliers",
        "Network suppliers and their details",
        ("suppliers.view", "suppliers.manage", "suppliers.secrets", "suppliers.api"),
    ),
    SubModuleDef(
        "inventory.rates", "inventory", "Rate cards", "Suppliers' rate cards", ("suppliers.rates",)
    ),
    SubModuleDef(
        "inventory.sims",
        "inventory",
        "SIM stock",
        "eSIM and pSIM stock, loads and low-stock levels",
        ("inventory.view", "inventory.manage", "inventory.secrets"),
    ),
    SubModuleDef(
        "mvno.network",
        "mvno",
        "MVNO partners below",
        "Build MVNO rate cards for, and give SIMs to, accounts below",
        ("mvno.rates", "mvno.stock"),
    ),
    SubModuleDef(
        "catalogue.promos",
        "catalogue",
        "Promotions",
        "Promo codes and discounts on catalogues and bundles",
        ("promo.view", "promo.manage"),
    ),
    SubModuleDef(
        "storefront.customer_data",
        "storefront",
        "Customer data settings",
        "Choose its own checkout details, selling countries and ID checks (off: the account"
        " above sets them)",
        # customers.settings too, so switching the part off closes the Customers route as well.
        ("storefront.customer_data", "customers.settings"),
    ),
    SubModuleDef(
        "billing.wallets",
        "billing",
        "Wallets of accounts below",
        "Top up and correct the prepaid wallets of accounts below",
        ("wallet.manage",),
    ),
    SubModuleDef(
        "billing.tokens",
        "billing",
        "Subscriber tokens",
        "Customers top up a token wallet and pay for plans with tokens",
        ("tokens.view", "tokens.manage"),
    ),
    SubModuleDef(
        "reporting.transactions",
        "reporting",
        "Transactions",
        "Book expenses and extra income so the profit and loss shows the net profit",
        ("accounts.view", "accounts.manage"),
    ),
    SubModuleDef(
        "notifications.approve",
        "notifications",
        "Template approval",
        "Approve email templates in this account (off: templates wait for an account above)",
        ("campaigns.approve",),
    ),
    SubModuleDef(
        "service.ai",
        "service",
        "AI answers",
        "Chatbots may answer with AI (Claude); off: automated answers and the knowledge base only",
        (),
    ),
    SubModuleDef(
        "service.live",
        "service",
        "Live chat",
        "People can take over chats from the bot",
        ("service.agent",),
    ),
    SubModuleDef(
        "service.tickets",
        "service",
        "Support tickets",
        "The account works its customers' complaints as tickets (off: the account above handles"
        " them)",
        ("tickets.view", "tickets.work", "tickets.manage"),
    ),
    SubModuleDef(
        "control.qr",
        "control",
        "Generate QR codes",
        "Make QR codes, e.g. for eSIM installs and shop links",
        ("control.qr",),
    ),
    SubModuleDef(
        "control.fix",
        "control",
        "Quick Fix",
        "One-click fixes for common problems",
        ("control.fix",),
    ),
    SubModuleDef(
        "control.reminders",
        "control",
        "Set Reminders",
        "Reminders for yourself and your team",
        ("control.reminders",),
    ),
    SubModuleDef(
        "automation.network",
        "automation",
        "Watch accounts below",
        "Agents also watch the sub-partners and resellers below (off: only the account itself)",
        (),
    ),
    SubModuleDef(
        "automation.alerts",
        "automation",
        "Email alerts",
        "Agents email new issues to the account's people (off: issues show in the app only)",
        (),
    ),
    SubModuleDef(
        "partner_api.keys",
        "partner_api",
        "B2B API keys",
        "Development and production keys",
        ("api.credentials.view", "api.credentials.manage"),
    ),
    SubModuleDef(
        "partner_api.live",
        "partner_api",
        "B2B production approval",
        "Approve B2B production access for accounts below",
        ("api.live.approve",),
    ),
    SubModuleDef(
        "b2c_api.keys",
        "b2c_api",
        "B2C API keys",
        "Development and production keys, websites and open catalogues",
        ("b2c.view", "b2c.manage"),
    ),
    SubModuleDef(
        "b2c_api.live",
        "b2c_api",
        "B2C production approval",
        "Approve B2C production access for accounts below",
        ("b2c.approve",),
    ),
)


@dataclass(frozen=True)
class AccessSectionDef:
    """A sub-module as the role editor shows it: a named group of a module's permissions.

    Every permission sits in exactly one section. Rights ending in ".view" are the section's
    read-only rights: "Partial" access in the role editor starts from those.
    """

    key: str
    module_key: str
    name: str
    permissions: tuple[str, ...]


ACCESS_SECTIONS: tuple[AccessSectionDef, ...] = (
    AccessSectionDef(
        "platform.settings",
        "platform",
        "System settings",
        ("platform.settings.view", "platform.settings.manage"),
    ),
    AccessSectionDef(
        "branding.look", "branding", "Logos and colours", ("branding.view", "branding.manage")
    ),
    AccessSectionDef("branding.mail", "branding", "Email", ("mail.manage",)),
    AccessSectionDef("audit.log", "audit", "Audit log", ("audit.view",)),
    AccessSectionDef(
        "tenants.partners",
        "tenants",
        "Partners and resellers",
        ("tenants.view", "tenants.manage", "tenants.view_as"),
    ),
    AccessSectionDef("tenants.rates", "tenants", "Rate cards for partners", ("tenants.rates",)),
    AccessSectionDef("tenants.modules", "tenants", "Module access", ("modules.manage",)),
    AccessSectionDef("iam.users", "iam", "Users", ("users.view", "users.manage")),
    AccessSectionDef("iam.roles", "iam", "Roles", ("roles.manage",)),
    AccessSectionDef(
        "master_data.places",
        "master_data",
        "Countries and regions",
        ("masters.view", "masters.manage"),
    ),
    AccessSectionDef(
        "partner_api.keys",
        "partner_api",
        "B2B API keys",
        ("api.credentials.view", "api.credentials.manage"),
    ),
    AccessSectionDef(
        "partner_api.live", "partner_api", "B2B production approval", ("api.live.approve",)
    ),
    AccessSectionDef("b2c_api.keys", "b2c_api", "B2C API keys", ("b2c.view", "b2c.manage")),
    AccessSectionDef("b2c_api.live", "b2c_api", "B2C production approval", ("b2c.approve",)),
    AccessSectionDef(
        "mvno.market",
        "mvno",
        "Packages, rate cards and plans",
        ("mvno.view", "mvno.packages", "mvno.rates", "mvno.plans"),
    ),
    AccessSectionDef(
        "mvno.subscribers",
        "mvno",
        "SIM stock and subscribers",
        ("mvno.stock", "mvno.subscribers", "mvno.secrets"),
    ),
    AccessSectionDef(
        "catalogue.catalogues",
        "catalogue",
        "Catalogues and bundles",
        ("catalogue.view", "catalogue.manage"),
    ),
    AccessSectionDef("catalogue.promos", "catalogue", "Promotions", ("promo.view", "promo.manage")),
    AccessSectionDef(
        "storefront.shops", "storefront", "Shops", ("storefront.view", "storefront.manage")
    ),
    AccessSectionDef(
        "storefront.customer_data",
        "storefront",
        "Checkout details and ID checks",
        ("storefront.customer_data",),
    ),
    AccessSectionDef("storefront.templates", "storefront", "Templates", ("storefront.templates",)),
    AccessSectionDef(
        "billing.payments",
        "billing",
        "Payment gateways and payments",
        ("payments.view", "payments.manage", "payments.gateways"),
    ),
    AccessSectionDef("billing.wallets", "billing", "Wallets", ("wallet.view", "wallet.manage")),
    AccessSectionDef(
        "billing.tokens", "billing", "Subscriber tokens", ("tokens.view", "tokens.manage")
    ),
    AccessSectionDef("reporting.reports", "reporting", "Financial reports", ("reports.view",)),
    AccessSectionDef(
        "reporting.transactions",
        "reporting",
        "Transactions",
        ("accounts.view", "accounts.manage"),
    ),
    AccessSectionDef(
        "support.customers", "support", "Customers", ("customers.view", "customers.manage")
    ),
    AccessSectionDef("support.settings", "support", "Customer settings", ("customers.settings",)),
    AccessSectionDef(
        "notifications.campaigns",
        "notifications",
        "Contacts, templates and campaigns",
        ("campaigns.view", "campaigns.contacts", "campaigns.manage"),
    ),
    AccessSectionDef(
        "notifications.approve", "notifications", "Template approval", ("campaigns.approve",)
    ),
    AccessSectionDef(
        "service.chatbots",
        "service",
        "Chatbots and knowledge base",
        ("service.view", "service.manage"),
    ),
    AccessSectionDef("service.live", "service", "Live chat", ("service.agent",)),
    AccessSectionDef(
        "service.tickets",
        "service",
        "Support tickets",
        ("tickets.view", "tickets.work", "tickets.manage"),
    ),
    AccessSectionDef("control.qr", "control", "Generate QR codes", ("control.qr",)),
    AccessSectionDef("control.fix", "control", "Quick Fix", ("control.fix",)),
    AccessSectionDef("control.reminders", "control", "Set Reminders", ("control.reminders",)),
    AccessSectionDef(
        "automation.agents",
        "automation",
        "Monitoring agents",
        ("automation.view", "automation.manage"),
    ),
    AccessSectionDef("automation.issues", "automation", "Issues", ("automation.issues",)),
    AccessSectionDef(
        "inventory.suppliers",
        "inventory",
        "Suppliers",
        ("suppliers.view", "suppliers.manage", "suppliers.secrets", "suppliers.api"),
    ),
    AccessSectionDef("inventory.rates", "inventory", "Supplier rate cards", ("suppliers.rates",)),
    AccessSectionDef(
        "inventory.sims",
        "inventory",
        "SIM stock",
        ("inventory.view", "inventory.manage", "inventory.secrets"),
    ),
)


# Permissions that only ever work for the platform's own users. A partner or reseller user never
# holds them, whatever role they are given: they are dropped from the user's rights, can't be put
# into a role owned by a partner, and a role that carries them can't be given to a partner's user.
# The screens behind them also check for the platform; this is the second line.
PLATFORM_ONLY_PERMISSIONS = frozenset(
    {
        "platform.settings.view",
        "platform.settings.manage",
        "masters.manage",
        "suppliers.view",
        "suppliers.manage",
        "suppliers.secrets",
        "suppliers.api",
        "suppliers.rates",
        "inventory.manage",
        "inventory.secrets",
        "storefront.templates",
        "payments.gateways",
        "mvno.packages",
    }
)

SUPER_ADMIN_ROLE = "super_admin"

_PARTNER_ADMIN = (
    "branding.view", "branding.manage", "mail.manage", "audit.view",
    "tenants.view", "tenants.manage", "modules.manage", "tenants.rates", "tenants.view_as",
    "users.view", "users.manage", "roles.manage", "masters.view",
    "api.credentials.view", "api.credentials.manage", "api.live.approve",
    "b2c.view", "b2c.manage", "b2c.approve",
    "inventory.view", "catalogue.view", "catalogue.manage", "promo.view", "promo.manage",
    "storefront.view", "storefront.manage", "storefront.customer_data",
    "payments.view", "payments.manage", "reports.view", "accounts.view", "accounts.manage",
    "wallet.view", "wallet.manage", "customers.view", "customers.manage", "customers.settings",
    "tokens.view", "tokens.manage",
    "campaigns.view", "campaigns.contacts", "campaigns.manage", "campaigns.approve",
    "service.view", "service.manage", "service.agent",
    "tickets.view", "tickets.work", "tickets.manage",
    "control.qr", "control.fix", "control.reminders",
    "automation.view", "automation.manage", "automation.issues",
    "mvno.view", "mvno.rates", "mvno.stock", "mvno.plans", "mvno.subscribers", "mvno.secrets",
)  # fmt: skip

# Someone who only solves customer complaints: the ticket workspace and nothing else.
_SUPPORT_AGENT = ("tickets.view", "tickets.work")

# Marketing people: the Marketing section (contacts, email templates, campaigns) and nothing else.
_MARKETING = ("campaigns.view", "campaigns.contacts", "campaigns.manage")

ROLES: tuple[RoleDef, ...] = (
    RoleDef(
        SUPER_ADMIN_ROLE,
        "Super Admin",
        "Full control of the whole platform",
        tuple(p.key for p in PERMISSIONS),
        ("platform",),
    ),
    RoleDef(
        "partner_admin",
        "Partner admin",
        "Runs a partner: its network, users, branding, API keys and SIM stock",
        _PARTNER_ADMIN,
        ("partner",),
    ),
    RoleDef(
        "partner_viewer",
        "Partner viewer",
        "Read-only access to a partner's network, users and audit log",
        (
            "branding.view",
            "audit.view",
            "tenants.view",
            "users.view",
            "masters.view",
            "api.credentials.view",
            "b2c.view",
            "inventory.view",
            "catalogue.view",
            "promo.view",
            "storefront.view",
            "payments.view",
            "reports.view",
            "accounts.view",
            "wallet.view",
            "tokens.view",
            "customers.view",
            "campaigns.view",
            "service.view",
            "tickets.view",
            "automation.view",
            "mvno.view",
        ),
        ("partner",),
    ),
    RoleDef(
        "reseller_admin",
        "Reseller admin",
        "Runs a reseller account: the stock and plans given to it, vouchers, its own resellers"
        " and users. No catalogues, shop, payments or billing of its own",
        (
            "audit.view",
            "users.view",
            "users.manage",
            "roles.manage",
            "tenants.view",
            "tenants.manage",
            "inventory.view",
            "catalogue.view",
            "reports.view",
        ),
        ("reseller",),
    ),
    RoleDef(
        "support_agent",
        "Support agent",
        "Solves customer complaints: sees only the ticket workspace, with the customer's"
        " details and the suggested fixes",
        _SUPPORT_AGENT,
        ("platform", "partner", "reseller"),
    ),
    RoleDef(
        "support_lead",
        "Support team lead",
        "Runs customer support: all tickets, escalations, categories and time limits, reports",
        ("tickets.view", "tickets.work", "tickets.manage", "service.view", "service.agent"),
        ("platform", "partner", "reseller"),
    ),
    RoleDef(
        "marketing_manager",
        "Marketing manager",
        "Runs marketing: contacts, email templates and campaigns, and approves templates",
        (*_MARKETING, "campaigns.approve"),
        ("platform", "partner"),
    ),
    RoleDef(
        "marketing_user",
        "Marketing",
        "Works on marketing: contacts, email templates and campaigns (templates need approval)",
        _MARKETING,
        ("platform", "partner"),
    ),
    RoleDef(
        "marketing_viewer",
        "Marketing viewer",
        "Read-only: sees marketing contacts, email templates, campaigns and their results",
        ("campaigns.view",),
        ("platform", "partner"),
    ),
)

# Partner API scopes. Endpoint definitions come later, module by module; a scope can only be
# granted when its module is switched on for the tenant.
API_SCOPES: tuple[ApiScopeDef, ...] = (
    ApiScopeDef("account.read", "partner_api", "Read the account and key details"),
    ApiScopeDef("catalogue.read", "catalogue", "Read plans and prices"),
    ApiScopeDef("orders.read", "catalogue", "Read orders"),
    ApiScopeDef("orders.write", "catalogue", "Place and cancel orders"),
    ApiScopeDef("esim.read", "catalogue", "Read eSIM status, usage and QR codes"),
    ApiScopeDef("wallet.read", "billing", "Read wallet balance and transactions"),
)
