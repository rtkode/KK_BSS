"""Partner network management: creating child tenants, suspending them, switching modules."""

from __future__ import annotations

import uuid

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core import catalog
from app.models import Branding, Module, Tenant, TenantModule, TenantStatus, TenantTree, TenantType
from app.services import resellers
from app.services.tenancy import TenantRuleError, create_tenant


class ModuleRuleError(ValueError):
    pass


def enabled_modules(db: Session, tenant_id: uuid.UUID) -> set[str]:
    return set(
        db.scalars(
            select(TenantModule.module_key).where(
                TenantModule.tenant_id == tenant_id, TenantModule.enabled.is_(True)
            )
        )
    )


def module_enabled(
    db: Session, tenant_id: uuid.UUID, module_key: str, part: str | None = None
) -> bool:
    """The module is on for the account (at any level), and so is `part` of it if given.

    Also used where no signed-in user is involved (the public shop, checkout), so that what the
    account above has switched off stops there too."""
    row = db.get(TenantModule, (tenant_id, module_key))
    return bool(row and row.enabled and (part is None or part not in (row.parts_off or ())))


def create_child(
    db: Session,
    *,
    parent: Tenant,
    type: TenantType,
    name: str,
    slug: str,
    modules: set[str] | None = None,
) -> Tenant:
    """Create a partner, sub-partner or reseller under parent.

    Branding is copied from the parent (so a reseller looks like its partner until changed).
    Modules default to the parent's core modules; a child never gets a module its parent lacks.
    """
    from app.services import licensing

    if type is TenantType.PARTNER:
        try:
            licensing.check_sub_partner_room(db, parent)
        except licensing.LicenseError as exc:
            raise TenantRuleError(str(exc)) from None
    tenant = create_tenant(db, name=name, slug=slug, type=type, parent=parent)
    tenant.license_status = licensing.initial_status(db, tenant)
    parent_branding = db.get(Branding, parent.id)
    db.add(
        Branding(
            tenant_id=tenant.id,
            platform_name=name
            if parent.type is TenantType.PLATFORM
            else (parent_branding.platform_name if parent_branding else name),
            logo_file=parent_branding.logo_file if parent_branding else None,
            logo_dark_file=parent_branding.logo_dark_file if parent_branding else None,
            favicon_file=parent_branding.favicon_file if parent_branding else None,
            primary_color=parent_branding.primary_color if parent_branding else "#2563EB",
            accent_color=parent_branding.accent_color if parent_branding else "#0F172A",
            support_email=parent_branding.support_email if parent_branding else None,
            theme=parent_branding.theme if parent_branding else "standard",
            login_layout=parent_branding.login_layout if parent_branding else None,
            font_body=parent_branding.font_body if parent_branding else None,
            font_heading=parent_branding.font_heading if parent_branding else None,
            login_custom=parent_branding.login_custom if parent_branding else None,
            login_bg_file=parent_branding.login_bg_file if parent_branding else None,
            # Partners straight under the platform get their own sign-in page; accounts under
            # a partner use their partner's page until they are given their own.
            own_login_page=parent.type is TenantType.PLATFORM,
        )
    )
    parent_on = enabled_modules(db, parent.id)
    core = {m.key for m in catalog.MODULES if m.is_core}
    if type is TenantType.RESELLER:
        # A reseller gets its default set (resellers.RESELLER_MODULES), never more.
        core = set(resellers.RESELLER_MODULES)
        modules = {k for k in modules or set() if k in resellers.RESELLER_MODULES}
    # Core modules start on, unless the parent has had one switched off.
    wanted = (core & parent_on) | (modules or set())
    if bad := wanted - parent_on:
        raise ModuleRuleError(f"Not available to the parent: {', '.join(sorted(bad))}")
    parent_rows = {
        r.module_key: r
        for r in db.scalars(select(TenantModule).where(TenantModule.tenant_id == parent.id))
    }
    for m in db.scalars(select(Module.key)):
        above = parent_rows.get(m)
        from_above = above is not None and parent.type is not TenantType.PLATFORM
        inherited = above.access if from_above and above is not None else "full"
        db.add(
            TenantModule(
                tenant_id=tenant.id,
                module_key=m,
                enabled=m in wanted,
                # Never more than the parent: a view-only module or a part switched off above
                # starts the same way here.
                access=_child_access(type, m, inherited),
                parts_off=list(above.parts_off) if above is not None and above.parts_off else None,
            )
        )
    db.flush()
    return tenant


def _child_access(type: TenantType, key: str, level: str) -> str:
    if type is TenantType.RESELLER:
        return resellers.capped(key, level) if level != "off" else level
    return level


def set_module(db: Session, tenant: Tenant, module_key: str, enabled: bool) -> list[uuid.UUID]:
    """Switch a module for a tenant. Switching off also switches it off for every descendant.

    Returns the ids of tenants whose setting changed.
    """
    if module_key not in {m.key for m in catalog.MODULES}:
        raise ModuleRuleError("Unknown module.")
    if enabled:
        if module_key not in catalog.AVAILABLE_MODULES:
            raise ModuleRuleError("This module is not available yet.")
        if tenant.type is TenantType.RESELLER and module_key not in resellers.RESELLER_MODULES:
            raise ModuleRuleError("A reseller can't have this module.")
        if tenant.parent_id is not None and not module_enabled(db, tenant.parent_id, module_key):
            raise ModuleRuleError("Switch this module on for the parent first.")
        row = db.get(TenantModule, (tenant.id, module_key))
        if row is None:
            db.add(TenantModule(tenant_id=tenant.id, module_key=module_key, enabled=True))
        elif row.enabled:
            return []
        else:
            row.enabled = True
        db.flush()
        return [tenant.id]

    descendants = list(
        db.scalars(select(TenantTree.descendant_id).where(TenantTree.ancestor_id == tenant.id))
    )
    changed = list(
        db.scalars(
            select(TenantModule.tenant_id).where(
                TenantModule.tenant_id.in_(descendants),
                TenantModule.module_key == module_key,
                TenantModule.enabled.is_(True),
            )
        )
    )
    if changed:
        db.execute(
            update(TenantModule)
            .where(TenantModule.tenant_id.in_(changed), TenantModule.module_key == module_key)
            .values(enabled=False)
        )
    db.flush()
    return changed


def set_status(tenant: Tenant, status: TenantStatus) -> bool:
    """Suspending a tenant also blocks everything below it (checked at sign-in and API calls)."""
    if tenant.type is TenantType.PLATFORM:
        raise ModuleRuleError("The platform cannot be suspended.")
    if tenant.status is status:
        return False
    tenant.status = status
    return True
