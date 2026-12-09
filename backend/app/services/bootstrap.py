"""First-run and every-startup tasks: migrations, catalog sync, platform tenant, Super Admin."""

from __future__ import annotations

import dataclasses
import logging
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.config import Settings
from app.core.database import Database, ensure_database
from app.core.instance import DatabaseConfig
from app.core.security import hash_password, password_problems
from app.models import (
    Branding,
    Module,
    Permission,
    Role,
    RolePermission,
    SystemSetting,
    TenantModule,
    TenantType,
    User,
    UserRole,
)
from app.services import audit
from app.services.tenancy import create_tenant, platform_tenant

log = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parents[2]
BOOTSTRAP_DONE_KEY = "bootstrap.super_admin_created"


def run_migrations(engine: Engine) -> None:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    with engine.begin() as conn:
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "head")


def sync_catalog(db: Session) -> None:
    """Upsert modules, permissions and system roles from app.core.catalog."""
    for m in catalog.MODULES:
        row = db.get(Module, m.key) or Module(key=m.key)
        row.name, row.description, row.is_core, row.sort_order = (
            m.name,
            m.description,
            m.is_core,
            m.sort_order,
        )
        db.add(row)
    for p in catalog.PERMISSIONS:
        prow = db.get(Permission, p.key) or Permission(key=p.key)
        prow.module_key, prow.description = p.module_key, p.description
        db.add(prow)
    db.flush()
    for r in catalog.ROLES:
        role = db.scalar(select(Role).where(Role.tenant_id.is_(None), Role.key == r.key))
        if role is None:
            role = Role(key=r.key, tenant_id=None, is_system=True, name=r.name)
            db.add(role)
        role.name, role.description = r.name, r.description
        db.flush()
        db.execute(delete(RolePermission).where(RolePermission.role_id == role.id))
        db.add_all(RolePermission(role_id=role.id, permission_key=k) for k in r.permissions)
    db.flush()


def ensure_platform(db: Session, settings: Settings) -> None:
    platform = platform_tenant(db)
    if platform is None:
        platform = create_tenant(
            db, name=settings.app_name, slug="platform", type=TenantType.PLATFORM, parent=None
        )
        db.add(Branding(tenant_id=platform.id, platform_name=settings.app_name))
        log.info("Created platform tenant")
    existing = {
        tm.module_key
        for tm in db.scalars(select(TenantModule).where(TenantModule.tenant_id == platform.id))
    }
    for m in catalog.MODULES:
        if m.key not in existing:
            db.add(
                TenantModule(
                    tenant_id=platform.id,
                    module_key=m.key,
                    enabled=m.key in catalog.AVAILABLE_MODULES,
                )
            )
    # The platform always has every module that is built, at full access.
    for tm in db.scalars(select(TenantModule).where(TenantModule.tenant_id == platform.id)):
        if tm.module_key in catalog.AVAILABLE_MODULES:
            tm.enabled, tm.access = True, "full"
    db.flush()


def ensure_super_admin(db: Session, settings: Settings) -> None:
    """Create the first Super Admin from BOOTSTRAP_ADMIN_* exactly once."""
    if db.get(SystemSetting, BOOTSTRAP_DONE_KEY) is not None:
        if settings.bootstrap_admin_password is not None:
            log.warning("BOOTSTRAP_ADMIN_PASSWORD is still set; it is ignored and can be removed.")
        return
    email = (settings.bootstrap_admin_email or "").strip().lower()
    password = (
        settings.bootstrap_admin_password.get_secret_value()
        if settings.bootstrap_admin_password
        else ""
    )
    if not email or not password:
        log.warning("No Super Admin yet: set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD.")
        return
    if problems := password_problems(password, email=email):
        log.error("BOOTSTRAP_ADMIN_PASSWORD is too weak: %s", " ".join(problems))
        return

    platform = platform_tenant(db)
    assert platform is not None
    role = db.scalar(
        select(Role).where(Role.tenant_id.is_(None), Role.key == catalog.SUPER_ADMIN_ROLE)
    )
    assert role is not None
    user = User(
        tenant_id=platform.id,
        email=email,
        full_name=settings.bootstrap_admin_name,
        password_hash=hash_password(password),
        must_change_password=True,
    )
    db.add(user)
    db.flush()
    db.add(UserRole(user_id=user.id, role_id=role.id, scope_tenant_id=platform.id))
    db.add(SystemSetting(key=BOOTSTRAP_DONE_KEY, value={"user_id": str(user.id)}))
    audit.record(
        db,
        action="bootstrap.super_admin_created",
        meta=audit.RequestMeta(),
        tenant_id=platform.id,
        entity_type="user",
        entity_id=str(user.id),
        after={"email": email},
    )
    log.info("Created Super Admin %s (password change required at first sign-in)", email)


def bootstrap(engine: Engine, db: Session, settings: Settings) -> None:
    run_migrations(engine)
    sync_catalog(db)
    ensure_platform(db, settings)
    ensure_super_admin(db, settings)
    db.commit()
    if settings.install_builtin_templates:
        _builtin_templates(db, settings)


def _builtin_templates(db: Session, settings: Settings) -> None:
    from app.services import storefront_templates

    try:
        added = storefront_templates.install_builtin(db, settings)
        db.commit()
        if added:
            log.info("Storefront templates installed: %s", ", ".join(added))
        gone = storefront_templates.missing_files(db, settings)
        if gone:
            log.warning(
                "Shops use template versions whose files are not in %s: %s. Those shops show "
                "as not open until the template is uploaded again.",
                settings.storefront_dir,
                ", ".join(gone),
            )
    except Exception:
        db.rollback()
        log.exception("Could not install the built-in storefront templates")


def start_sandbox(sandbox: Database, settings: Settings, config: DatabaseConfig) -> bool:
    """Open the Partner API sandbox database next to the main one (created if missing).

    Optional: on failure only sandbox calls fail (503); the rest of the platform runs.
    """
    target = dataclasses.replace(
        config, database=settings.sandbox_db_name or f"{config.database}_sandbox"
    )
    try:
        ensure_database(target)
        sandbox.init(target)
        run_migrations(sandbox.engine)
        log.info("Partner API sandbox database ready (%s)", target.database)
        return True
    except Exception as exc:
        sandbox.dispose()
        log.warning("Partner API sandbox unavailable: %s", type(exc).__name__)
        return False
