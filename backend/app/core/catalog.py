"""The platform's built-in modules, permission keys and system roles.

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
class RoleDef:
    key: str
    name: str
    description: str
    permissions: tuple[str, ...]


MODULES: tuple[ModuleDef, ...] = (
    ModuleDef("platform", "Platform", "System settings, setup and health", True, 10),
    ModuleDef("branding", "Branding", "Logos, colours and white-label settings", True, 20),
    ModuleDef("audit", "Audit log", "Record of every change and sign-in", True, 30),
    ModuleDef("tenants", "Partner network", "Partners, sub-partners and resellers", True, 40),
    ModuleDef("iam", "Users and roles", "Users, roles and permissions", True, 50),
    # Business modules: defined now so they can be switched on per tenant as they are built.
    ModuleDef(
        "catalogue", "Catalogue and pricing", "Destinations, bundles, price lists", False, 100
    ),
    ModuleDef("inventory", "SIM inventory", "eSIM and pSIM stock and provisioning", False, 110),
    ModuleDef("orders", "Orders", "Orders, coupons and fulfilment", False, 120),
    ModuleDef("billing", "Billing and wallets", "Payments, wallets, invoices", False, 130),
    ModuleDef("support", "Customer care", "Customers and tickets", False, 140),
    ModuleDef("notifications", "Notifications", "Push and email campaigns", False, 150),
    ModuleDef("reporting", "Reports and analytics", "Sales, usage and margin reports", False, 160),
)

PERMISSIONS: tuple[PermissionDef, ...] = (
    PermissionDef("platform.settings.view", "platform", "View system status and settings"),
    PermissionDef("platform.settings.manage", "platform", "Change system settings"),
    PermissionDef("branding.view", "branding", "View branding"),
    PermissionDef("branding.manage", "branding", "Change branding, logos and colours"),
    PermissionDef("audit.view", "audit", "View the audit log"),
    PermissionDef("tenants.view", "tenants", "View partners and resellers"),
    PermissionDef("tenants.manage", "tenants", "Create and change partners and resellers"),
    PermissionDef("users.view", "iam", "View users"),
    PermissionDef("users.manage", "iam", "Create and change users and their roles"),
    PermissionDef("roles.manage", "iam", "Create and change roles"),
)

SUPER_ADMIN_ROLE = "super_admin"

ROLES: tuple[RoleDef, ...] = (
    RoleDef(
        SUPER_ADMIN_ROLE,
        "Super Admin",
        "Full control of the whole platform",
        tuple(p.key for p in PERMISSIONS),
    ),
)
