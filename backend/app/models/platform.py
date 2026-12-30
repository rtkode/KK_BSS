"""Platform tables: tenants and their tree, users, roles, permissions, modules, branding,
settings, sessions and the audit log."""

from __future__ import annotations

import enum
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    Enum,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow


class TenantType(enum.StrEnum):
    PLATFORM = "platform"  # the single root, owned by the Super Admin
    PARTNER = "partner"  # partners and sub-partners (a partner whose parent is a partner)
    RESELLER = "reseller"


class TenantStatus(enum.StrEnum):
    ACTIVE = "active"
    SUSPENDED = "suspended"
    # Being set up: nobody in it can sign in or use the API until it is activated.
    ONBOARDING = "onboarding"


class UserStatus(enum.StrEnum):
    ACTIVE = "active"
    DISABLED = "disabled"


def _enum(e: type[enum.Enum], name: str) -> Enum:
    return Enum(e, name=name, values_callable=lambda x: [m.value for m in x], native_enum=True)


class Tenant(TimestampMixin, Base):
    __tablename__ = "tenants"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=True, index=True
    )
    type: Mapped[TenantType] = mapped_column(_enum(TenantType, "tenant_type"), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    slug: Mapped[str] = mapped_column(String(100), nullable=False, unique=True)
    status: Mapped[TenantStatus] = mapped_column(
        _enum(TenantStatus, "tenant_status"), nullable=False, default=TenantStatus.ACTIVE
    )
    # Live partner API keys can be issued only after a parent partner or Super Admin approves.
    live_api_approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    live_api_approved_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    # The same approval for the B2C API (a client's own portal), given on its own.
    b2c_live_approved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    b2c_live_approved_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    # The account's own logo, shown next to its name in lists, cards and pages (None: its
    # initials are shown instead). Separate from Branding.logo_file, which starts as a copy of
    # the parent's sign-in logo.
    logo_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Where the account stands on its license (models/license.py): pending, active, covered,
    # suspended, revoked; NULL for the platform and resellers, which need none.
    license_status: Mapped[str | None] = mapped_column(String(10), nullable=True)
    license_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class TenantTree(Base):
    """Closure table: one row per (ancestor, descendant) pair, including (t, t) at depth 0."""

    __tablename__ = "tenant_tree"

    ancestor_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    descendant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    depth: Mapped[int] = mapped_column(Integer, nullable=False)

    __table_args__ = (Index("ix_tenant_tree_descendant", "descendant_id", "depth"),)


class User(TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (UniqueConstraint("tenant_id", "email", name="uq_users_tenant_email"),)

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    # Unique among main sign-ins (login_user_id None); a linked row repeats its main's email.
    email: Mapped[str] = mapped_column(String(254), nullable=False, index=True)
    # A linked row: the same person's account in another tenant (a reseller run by a partner's
    # admin). Signs in through the main row (password, 2FA) and switches to it.
    login_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True
    )
    full_name: Mapped[str] = mapped_column(String(200), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    status: Mapped[UserStatus] = mapped_column(
        _enum(UserStatus, "user_status"), nullable=False, default=UserStatus.ACTIVE
    )
    must_change_password: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    totp_secret_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    totp_pending_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    totp_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    totp_last_step: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    # Second step by email: a 6-digit code sent from the configured mail server.
    email_mfa_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    email_code_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    email_code_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    email_code_sent_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    email_code_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # How this person may sign in, set by whoever manages users. At least one of the first two.
    password_login: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    email_login: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Password sign-ins must be followed by a second step (authenticator app or emailed code).
    require_two_step: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    failed_login_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    password_changed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Set when the person used "Lock my account" from a sign-in email. Nobody signs in until an
    # admin resets the password (which unlocks).
    self_locked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The language this person reads the app and their emails in (None: the account's default).
    language: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # This person's own look: {"theme", "font_body", "font_heading"}; a missing or None value
    # follows the account's appearance.
    appearance: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    # Which partners below their account this person may work with (services/partner_access):
    # None = all of them; a list of tenant ids = only those (and everything below each one).
    partner_scope: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)

    tenant: Mapped[Tenant] = relationship(lazy="joined")

    @property
    def has_mfa(self) -> bool:
        """Has a second sign-in step: an authenticator app or a code by email."""
        return self.totp_enabled or self.email_mfa_enabled

    @property
    def mfa_method(self) -> Literal["app", "email"] | None:
        return "app" if self.totp_enabled else "email" if self.email_mfa_enabled else None


class Permission(Base):
    __tablename__ = "permissions"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    module_key: Mapped[str] = mapped_column(String(50), nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False)


class Role(TimestampMixin, Base):
    __tablename__ = "roles"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    # NULL tenant = system role available platform-wide.
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True
    )
    key: Mapped[str] = mapped_column(String(100), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # Screen addresses this role's users can't open (services/screens.py). NULL = none.
    hidden_screens: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)

    __table_args__ = (UniqueConstraint("tenant_id", "key", name="uq_roles_tenant_key"),)


class RolePermission(Base):
    __tablename__ = "role_permissions"

    role_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True
    )
    permission_key: Mapped[str] = mapped_column(
        String(100), ForeignKey("permissions.key", ondelete="CASCADE"), primary_key=True
    )


class UserRole(Base):
    __tablename__ = "user_roles"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    role_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("roles.id", ondelete="CASCADE"), nullable=False
    )
    # The role applies to this tenant and its sub-tree (NULL = the user's own tenant).
    scope_tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True
    )


class Module(Base):
    __tablename__ = "modules"

    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    is_core: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class TenantModule(Base):
    __tablename__ = "tenant_modules"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    module_key: Mapped[str] = mapped_column(
        String(50), ForeignKey("modules.key", ondelete="CASCADE"), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # "full" or "view" (view-only: only the module's *.view permissions take effect).
    access: Mapped[str] = mapped_column(String(10), nullable=False, default="full")
    # Sub-module keys (catalog.SUBMODULES) switched off while the module itself is on.
    parts_off: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)


class Branding(Base):
    __tablename__ = "branding"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    platform_name: Mapped[str] = mapped_column(String(100), nullable=False)
    logo_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # A second logo for dark themes (light lettering). None: the logo above is used everywhere.
    logo_dark_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    favicon_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    primary_color: Mapped[str] = mapped_column(String(7), nullable=False, default="#2563EB")
    accent_color: Mapped[str] = mapped_column(String(7), nullable=False, default="#0F172A")
    login_title: Mapped[str | None] = mapped_column(String(150), nullable=True)
    login_subtitle: Mapped[str | None] = mapped_column(String(255), nullable=True)
    support_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    custom_domain: Mapped[str | None] = mapped_column(String(253), nullable=True, unique=True)
    # Look and feel: one of the named themes, and how the sign-in page is laid out
    # (None = the theme's own default layout).
    theme: Mapped[str] = mapped_column(
        String(20), nullable=False, default="telko", server_default="telko"
    )
    login_layout: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Web fonts for body text and headings (None = the theme's own fonts).
    font_body: Mapped[str | None] = mapped_column(String(40), nullable=True)
    font_heading: Mapped[str | None] = mapped_column(String(40), nullable=True)
    # Changes on top of the sign-in style (frame, position, background, headline).
    login_custom: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    login_bg_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Language for the sign-in page, new users and emails (None: the account above decides).
    default_language: Mapped[str | None] = mapped_column(String(10), nullable=True)
    # Partners and resellers: True gives the account its own sign-in page (its own address and
    # look) that only its people can use; False sends them to the sign-in page of the account
    # above. Not used for the platform account.
    own_login_page: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("1")
    )
    # The account's own pages on social networks, network -> address (services/social_links).
    social_links: Mapped[dict[str, str] | None] = mapped_column(JSON, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )


class AuthSession(Base):
    __tablename__ = "auth_sessions"

    # SHA-256 of the session token; the token itself is only ever in the user's cookie.
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    csrf_token: Mapped[str] = mapped_column(String(64), nullable=False)
    mfa_passed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, index=True)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # How this session signed in: "password" or "code" (emailed code). None = before 0087.
    login_method: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Signed in from a browser (or country) this person never used: a code by email is needed
    # before anything else (Settings > Security > New device check).
    device_check: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # "View as partner": while set, the session sees the app as this account (and, if set, as
    # this one user of it) does, read-only. See services/view_as.
    view_tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    view_user_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    view_started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    view_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class UserDevice(Base):
    """A browser someone signed in from, known by a long-lived cookie (only its hash here)."""

    __tablename__ = "user_devices"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    country: Mapped[str | None] = mapped_column(String(2), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)

    __table_args__ = (UniqueConstraint("user_id", "token_hash", name="uq_user_devices_token"),)


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    actor_user_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    actor_email: Mapped[str | None] = mapped_column(String(254), nullable=True)
    action: Mapped[str] = mapped_column(String(100), nullable=False)
    entity_type: Mapped[str | None] = mapped_column(String(50), nullable=True)
    entity_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    before: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    after: Mapped[Any | None] = mapped_column(JSON, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (
        Index("ix_audit_log_tenant_created", "tenant_id", "created_at"),
        Index("ix_audit_log_action", "action"),
    )


class ApiEnvironment(enum.StrEnum):
    SANDBOX = "sandbox"
    LIVE = "live"


class ApiCredentialStatus(enum.StrEnum):
    ACTIVE = "active"
    REVOKED = "revoked"


class ApiCredential(TimestampMixin, Base):
    """An API key of one of the two APIs. Only hashes of the secret are stored; the full key is
    shown once. `api`: b2b (the account's own systems, /partner-api) or b2c (its own portal,
    /store-api/b2c). A key never works on the other API."""

    __tablename__ = "api_credentials"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    api: Mapped[str] = mapped_column(String(5), nullable=False, default="b2b")
    environment: Mapped[ApiEnvironment] = mapped_column(
        _enum(ApiEnvironment, "api_environment"), nullable=False
    )
    # Public part of the key (kk_test_<public_id>_<secret>), used to look the key up.
    public_id: Mapped[str] = mapped_column(String(32), nullable=False, unique=True)
    secret_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    # During rotation the previous secret keeps working until previous_expires_at.
    previous_secret_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    previous_expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    scopes: Mapped[list[str]] = mapped_column(JSON, nullable=False)
    ip_allowlist: Mapped[list[str]] = mapped_column(JSON, nullable=False)
    # No longer used: B2C keys once worked in web pages, from the websites listed here.
    websites: Mapped[list[str] | None] = mapped_column(JSON, nullable=True)
    status: Mapped[ApiCredentialStatus] = mapped_column(
        _enum(ApiCredentialStatus, "api_credential_status"),
        nullable=False,
        default=ApiCredentialStatus.ACTIVE,
    )
    expires_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_used_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_used_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Stopped for now (services/api_keys.pause): refused until someone switches it on again.
    paused_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    rotated_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Calls a minute; empty = the server's own limit.
    rate_per_minute: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # B2B Production: the most this key may order in a day (UTC); empty = no limit.
    daily_orders: Mapped[int | None] = mapped_column(Integer, nullable=True)
    daily_spend: Mapped[Decimal | None] = mapped_column(Numeric(14, 2), nullable=True)
    # What services/api_guard.py last wrote about: blocked calls, and the days left to expiry.
    alerted_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    expiry_notice: Mapped[int | None] = mapped_column(Integer, nullable=True)


class ApiTestOrder(Base):
    """An order placed with a Development key. Kept in the sandbox database only: nothing is
    charged, no eSIM leaves stock and nobody is emailed. `tenant_id` has no foreign key because
    accounts live in the main database."""

    __tablename__ = "api_test_orders"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(UUIDBin, nullable=False)
    api: Mapped[str] = mapped_column(String(5), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(80), nullable=True)
    access_key: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (
        UniqueConstraint("tenant_id", "api", "reference", name="uq_api_test_orders_reference"),
        Index("ix_api_test_orders_tenant_created", "tenant_id", "api", "created_at"),
    )


class ApiRequestLog(Base):
    """One row per partner API call: for support, usage reports and abuse detection."""

    __tablename__ = "api_request_log"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    credential_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    environment: Mapped[str | None] = mapped_column(String(10), nullable=True)
    method: Mapped[str] = mapped_column(String(10), nullable=False)
    path: Mapped[str] = mapped_column(String(255), nullable=False)
    status_code: Mapped[int] = mapped_column(Integer, nullable=False)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False)
    ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    error: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # The X-Request-Id the caller got, to find a call it asks about.
    request_id: Mapped[str | None] = mapped_column(String(32), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (
        Index("ix_api_request_log_credential_created", "credential_id", "created_at"),
        Index("ix_api_request_log_tenant_created", "tenant_id", "created_at"),
    )


# ---------------------------------------------------------------- system mail


class MailSettings(TimestampMixin, Base):
    """How an account sends email. Accounts without their own use the nearest one above."""

    __tablename__ = "mail_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    provider: Mapped[str] = mapped_column(String(20), nullable=False, default="smtp")
    host: Mapped[str] = mapped_column(String(253), nullable=False)
    port: Mapped[int] = mapped_column(Integer, nullable=False, default=587)
    security: Mapped[str] = mapped_column(String(10), nullable=False, default="starttls")
    username: Mapped[str | None] = mapped_column(String(254), nullable=True)
    password_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    from_email: Mapped[str] = mapped_column(String(254), nullable=False)
    from_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reply_to: Mapped[str | None] = mapped_column(String(254), nullable=True)
    last_test_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_test_ok: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class MailLayout(TimestampMixin, Base):
    """The look of an account's emails (logo, colours, font, header, footer). JSON, validated
    by app.services.mail.Layout; missing keys fall back to the account's branding."""

    __tablename__ = "mail_layouts"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    layout: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class MailTemplate(TimestampMixin, Base):
    """An account's wording for one automated message in one language (defaults live in code
    and app/locales)."""

    __tablename__ = "mail_templates"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(50), primary_key=True)
    # Each language has its own wording; a language without any uses the built-in text.
    language: Mapped[str] = mapped_column(String(10), primary_key=True, default="en")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    button_label: Mapped[str | None] = mapped_column(String(60), nullable=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)


class MailLog(Base):
    """One row per email the platform tried to send (no message bodies: they may hold
    temporary passwords)."""

    __tablename__ = "mail_log"
    __table_args__ = (Index("ix_mail_log_tenant_created", "tenant_id", "created_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    sender_tenant_id: Mapped[uuid.UUID | None] = mapped_column(UUIDBin, nullable=True)
    template_key: Mapped[str] = mapped_column(String(50), nullable=False)
    to_email: Mapped[str] = mapped_column(String(254), nullable=False)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False)  # sent, failed, skipped
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)


class MenuItem(TimestampMixin, Base):
    """The admin menu, kept in the database so it can change without a release.

    Two levels: a module (no parent) and its pages. A module either links straight to a page
    (route_path set, e.g. Dashboard) or opens to show its pages. Built-in items (is_system)
    can be renamed, moved or hidden but not deleted, because their pages exist in the app.
    """

    __tablename__ = "menu_items"

    id: Mapped[uuid.UUID] = mapped_column(UUIDBin, primary_key=True, default=uuid.uuid4)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("menu_items.id", ondelete="CASCADE"), nullable=True, index=True
    )
    label: Mapped[str] = mapped_column(String(80), nullable=False)
    route_path: Mapped[str | None] = mapped_column(String(255), nullable=True)
    icon: Mapped[str | None] = mapped_column(String(40), nullable=True)
    hint: Mapped[str | None] = mapped_column(String(150), nullable=True)
    # Who sees it: users holding this permission (None = everyone signed in).
    permission: Mapped[str | None] = mapped_column(String(100), nullable=True)
    sequence: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    is_system: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
