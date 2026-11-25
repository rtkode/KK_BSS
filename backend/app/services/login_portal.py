"""Sign-in pages ("portals"): the platform's own and one per partner that has its own.

Every partner or reseller with `own_login_page` has a sign-in page with its own address and
look. People can only sign in on the page their account belongs to: the nearest account at or
above theirs that has its own page, else the platform's page.

A page is found from the address in the browser, in this order:
1. the host is an account's custom domain (portal.acme.com),
2. the host is <slug>.<PARTNER_LOGIN_DOMAIN> (acme.kkbss.com),
3. the path /p/<slug> on the platform's own address (the web app sends the slug),
4. otherwise the platform's page.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import Branding, Tenant, TenantTree, TenantType

# Sub-domains that never name a partner, so the platform can live at admin.<domain> etc.
RESERVED_LABELS = {"www", "admin", "api", "app", "mail", "smtp", "static", "assets", "cdn"}


class PortalNotFound(LookupError):
    """The address names a sign-in page that does not exist."""


@dataclass(frozen=True)
class Portal:
    """A partner's sign-in page. The platform's page is represented by None."""

    tenant: Tenant
    branding: Branding


def clean_host(raw: str | None) -> str:
    return (raw or "").split(":", 1)[0].strip().lower().rstrip(".")


def _portal_of(db: Session, tenant: Tenant | None) -> Portal | None:
    """The page a tenant's people sign in on: the nearest account at or above it with its own
    page; None for the platform's page."""
    if tenant is None:
        return None
    rows = db.execute(
        select(Tenant, Branding)
        .join(TenantTree, TenantTree.ancestor_id == Tenant.id)
        .join(Branding, Branding.tenant_id == Tenant.id)
        .where(
            TenantTree.descendant_id == tenant.id,
            Tenant.type != TenantType.PLATFORM,
            Branding.own_login_page.is_(True),
        )
        .order_by(TenantTree.depth)
        .limit(1)
    ).first()
    return Portal(rows[0], rows[1]) if rows else None


def portal_for_tenant(db: Session, tenant_id: uuid.UUID) -> Portal | None:
    return _portal_of(db, db.get(Tenant, tenant_id))


def resolve(db: Session, settings: Settings, host: str | None, slug: str | None) -> Portal | None:
    """The sign-in page the browser is on. Raises PortalNotFound for an unknown partner
    address, so a mistyped link never quietly shows the platform's page."""
    host = clean_host(host)
    if host:
        by_domain = db.scalar(select(Branding).where(Branding.custom_domain == host))
        if by_domain is not None:
            return _portal_of(db, db.get(Tenant, by_domain.tenant_id))
        base = clean_host(settings.partner_login_domain)
        if base and host.endswith(f".{base}"):
            label = host[: -len(base) - 1]
            if "." not in label and label not in RESERVED_LABELS:
                tenant = db.scalar(select(Tenant).where(Tenant.slug == label))
                if tenant is None or tenant.type is TenantType.PLATFORM:
                    raise PortalNotFound(label)
                return _portal_of(db, tenant)
    slug = (slug or "").strip().lower()
    if slug:
        tenant = db.scalar(select(Tenant).where(Tenant.slug == slug))
        if tenant is None or tenant.type is TenantType.PLATFORM:
            raise PortalNotFound(slug)
        return _portal_of(db, tenant)
    return None


def same(a: Portal | None, b: Portal | None) -> bool:
    return (a.tenant.id if a else None) == (b.tenant.id if b else None)


def site_url(settings: Settings, portal: Portal | None, fallback: str) -> str:
    """Where the web app is reached for people of this page (no trailing slash)."""
    base = (settings.public_base_url or fallback).rstrip("/")
    if portal is None:
        return base
    if portal.branding.custom_domain:
        return f"https://{portal.branding.custom_domain}"
    domain = clean_host(settings.partner_login_domain)
    if domain:
        parts = urlsplit(base)
        scheme = parts.scheme or "https"
        port = f":{parts.port}" if parts.port and domain == "localhost" else ""
        return f"{scheme}://{portal.tenant.slug}.{domain}{port}"
    return base


def login_url(settings: Settings, portal: Portal | None, fallback: str) -> str:
    """The full address of the sign-in page."""
    site = site_url(settings, portal, fallback)
    if portal is None or portal.branding.custom_domain or clean_host(settings.partner_login_domain):
        return f"{site}/login"
    return f"{site}/p/{portal.tenant.slug}"


def addresses(settings: Settings, portal: Portal, fallback: str) -> list[str]:
    """Every address that opens this page, the main one first."""
    base = (settings.public_base_url or fallback).rstrip("/")
    out = [login_url(settings, portal, fallback)]
    for extra in (f"{base}/p/{portal.tenant.slug}",):
        if extra not in out:
            out.append(extra)
    return out
