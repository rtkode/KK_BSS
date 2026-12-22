"""FastAPI dependencies: database session, request metadata, the signed-in user, permissions."""

from __future__ import annotations

import secrets
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Annotated

from fastapi import BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from app.core import catalog
from app.core.config import Settings
from app.core.database import Database
from app.models import AuthSession, Tenant, User
from app.models.base import utcnow
from app.services import mail, partner_access, security, sessions, signin_policy, view_as
from app.services.audit import RequestMeta
from app.services.tenancy import can_access

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def get_settings_dep(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def get_database(request: Request) -> Database:
    database: Database = request.app.state.database
    return database


def get_db(database: Annotated[Database, Depends(get_database)]) -> Iterator[Session]:
    if not database.configured:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "setup_required")
    yield from database.session_scope()


def client_ip(request: Request) -> str | None:
    # Behind the bundled nginx, the real client address arrives in X-Forwarded-For; uvicorn's
    # --proxy-headers option (set in the Dockerfile) applies it to request.client.
    return request.client.host if request.client else None


def get_meta(request: Request) -> RequestMeta:
    return RequestMeta(ip=client_ip(request), user_agent=request.headers.get("user-agent"))


DbDep = Annotated[Session, Depends(get_db)]
SettingsDep = Annotated[Settings, Depends(get_settings_dep)]
MetaDep = Annotated[RequestMeta, Depends(get_meta)]


@dataclass
class SessionContext:
    """The caller's session, before checking whether sign-in steps are complete."""

    session: AuthSession
    user: User
    permissions: set[str]
    roles: list[str]
    two_factor_on: bool = True  # platform switch (Settings > Security)
    # An admin who must use an authenticator app (Settings > Security): a code by email
    # doesn't count as their second step.
    app_required: bool = False
    # Permissions that are inert in the caller's account (module off or view-only): see
    # sessions.inert_permissions. Used only when checking what the caller may grant.
    inert: frozenset[str] = frozenset()
    # Set while the session views the app as an account below (services/view_as). Then `user`
    # is a read-only stand-in in the viewed account, and `viewer` is the real signed-in user.
    view: view_as.ViewState | None = None
    viewer: User | None = None
    viewer_permissions: set[str] | None = None

    @property
    def grantable(self) -> set[str]:
        return self.permissions | self.inert

    @property
    def is_super_admin(self) -> bool:
        return catalog.SUPER_ADMIN_ROLE in self.roles

    def mfa_required(self, settings: Settings) -> bool:
        if not self.two_factor_on:
            return False
        return (
            self.user.has_mfa
            or self.app_required
            or self.user.require_two_step
            or (self.is_super_admin and settings.require_mfa_for_super_admin)
        )

    @property
    def password_change_due(self) -> bool:
        """The temporary password must be replaced first. Only for people who sign in with a
        password and did so now: a code-only person, or one who came in with an emailed code,
        never used the temporary password and isn't asked about it."""
        return (
            self.user.must_change_password
            and self.user.password_login
            and self.session.login_method != "code"
        )

    def pending_step(self, settings: Settings) -> str | None:
        """What the user must do before full access: confirm a new device, change password,
        set up or pass 2FA."""
        if self.session.device_check:
            return "device_check_required"
        if self.password_change_due:
            return "password_change_required"
        if self.mfa_required(settings) and not self.user.has_mfa:
            return "mfa_enrollment_required"
        if self.app_required and not self.user.totp_enabled:
            return "mfa_enrollment_required"
        if self.mfa_required(settings) and not self.session.mfa_passed:
            return "mfa_required"
        return None


def get_session_context(request: Request, db: DbDep, settings: SettingsDep) -> SessionContext:
    token = request.cookies.get(settings.session_cookie_name)
    active = sessions.load_session(db, settings, token)
    if active is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_authenticated")
    if request.method not in SAFE_METHODS:
        sent = request.headers.get("x-csrf-token", "").encode()
        if not secrets.compare_digest(sent, active.session.csrf_token.encode()):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "csrf_failed")
    # Limit this request to the partners the user may work with (None: all below).
    partner_access.apply(db, active.user)
    permissions = sessions.user_permissions(db, active.user)
    two_factor_on = security.two_factor_enabled(db)
    roles = sessions.user_role_keys(db, active.user)
    policy = signin_policy.get(db)
    admin = signin_policy.is_admin(roles)
    if admin and not _admin_session_ok(policy, active, client_ip(request)):
        sessions.end_session(db, active.session)
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_authenticated")
    app_required = policy.app_for_admins and admin and two_factor_on
    view = None
    if active.session.view_tenant_id is not None:
        view = view_as.current(db, active.session, active.user, permissions, get_meta(request))
    if view is None:
        return SessionContext(
            session=active.session,
            user=active.user,
            permissions=permissions,
            roles=roles,
            two_factor_on=two_factor_on,
            app_required=app_required,
            inert=frozenset(sessions.inert_permissions(db, active.user)),
        )
    # Viewing as an account below: read-only, scoped to that account.
    path = request.url.path.removeprefix(request.scope.get("root_path", ""))
    path = path.removeprefix("/api/v1")
    if request.method not in SAFE_METHODS and (request.method, path) not in (
        view_as.ALLOWED_WRITES
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "view_as_read_only")
    if (request.method, path) not in {("POST", "/view-as/stop"), ("POST", "/auth/logout")}:
        view_as.guard_session(db)
    return SessionContext(
        session=active.session,
        user=view_as.ViewedUser(active.user, view.tenant),  # type: ignore[arg-type]
        permissions=view.permissions,
        roles=view.roles,
        two_factor_on=two_factor_on,
        app_required=app_required,
        view=view,
        viewer=active.user,
        viewer_permissions=permissions,
    )


def _admin_session_ok(
    policy: signin_policy.SignInPolicy, active: sessions.ActiveSession, ip: str | None
) -> bool:
    """Admin sessions: only from allowed addresses, and shorter (Settings > Security)."""
    if not signin_policy.ip_allowed(policy, ip):
        return False
    if policy.admin_timeouts:
        if active.idle_seconds > policy.admin_idle_minutes * 60:
            return False
        age = (utcnow() - active.session.created_at).total_seconds()
        if age > policy.admin_max_hours * 3600:
            return False
    return True


SessionDep = Annotated[SessionContext, Depends(get_session_context)]


def get_current(ctx: SessionDep, settings: SettingsDep) -> SessionContext:
    """A fully signed-in user (password changed, 2FA passed where required)."""
    step = ctx.pending_step(settings)
    if step is not None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, step)
    return ctx


CurrentDep = Annotated[SessionContext, Depends(get_current)]


def require(permission: str) -> Callable[[SessionContext], SessionContext]:
    def checker(ctx: CurrentDep) -> SessionContext:
        if permission not in ctx.permissions:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
        return ctx

    return checker


def require_any(*permissions: str) -> Callable[[SessionContext], SessionContext]:
    """Like `require`, but any one of the permissions will do."""

    def checker(ctx: CurrentDep) -> SessionContext:
        if not any(p in ctx.permissions for p in permissions):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
        return ctx

    return checker


def tenant_in_scope(
    db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None, *, below_only: bool = False
) -> Tenant:
    """The tenant the caller asked for, if it is theirs or below theirs; 404 otherwise.

    below_only: the caller's own tenant is refused too (you cannot suspend yourself, or switch
    your own modules or approve your own live access).
    """
    target_id = tenant_id or ctx.user.tenant_id
    tenant = db.get(Tenant, target_id)
    if tenant is None or not can_access(db, ctx.user.tenant_id, target_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if below_only and target_id == ctx.user.tenant_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "own_account")
    return tenant


@dataclass
class Mailer:
    """Queues automated emails for after the response (see services/mail.notify)."""

    db: Session
    settings: Settings
    database: Database
    background: BackgroundTasks
    fallback_url: str

    def send(
        self,
        tenant_id: uuid.UUID,
        key: str,
        recipients: list[tuple[str, str]],
        values: dict[str, str] | None = None,
    ) -> bool:
        """True if at least one email will go out."""
        return (
            mail.notify(
                self.db,
                self.settings,
                self.database,
                self.background.add_task,
                tenant_id=tenant_id,
                key=key,
                recipients=recipients,
                values=values,
                fallback_url=self.fallback_url,
            )
            > 0
        )


def get_mailer(
    request: Request, db: DbDep, settings: SettingsDep, background: BackgroundTasks
) -> Mailer:
    return Mailer(db, settings, request.app.state.database, background, str(request.base_url))


MailerDep = Annotated[Mailer, Depends(get_mailer)]
