"""Sign-in, sign-out, password change and TOTP two-factor authentication."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SessionDep,
    SettingsDep,
    client_ip,
)
from app.core.security import (
    hash_password,
    needs_rehash,
    new_totp_secret,
    password_problems,
    totp_uri,
    verify_password,
    verify_totp,
)
from app.models import AuthSession, Branding, User, UserStatus
from app.models.base import utcnow
from app.services import audit, security, sessions
from app.services.tenancy import is_active_chain

router = APIRouter(prefix="/auth", tags=["auth"])

AuthStep = Literal["ok", "password_change_required", "mfa_enrollment_required", "mfa_required"]


class LoginForm(BaseModel):
    # Not EmailStr: sign-in must not reject addresses the validator dislikes (e.g. *.local).
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class AuthState(BaseModel):
    status: AuthStep
    csrf_token: str


class Me(BaseModel):
    id: str
    email: str
    full_name: str
    tenant_id: str
    tenant_name: str
    tenant_type: str
    roles: list[str]
    permissions: list[str]
    mfa_enabled: bool
    two_factor_on: bool  # False: the platform switched two-factor sign-in off
    status: AuthStep
    csrf_token: str


class PasswordChangeForm(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=256)


class CodeForm(BaseModel):
    code: str = Field(min_length=6, max_length=8)


class MfaEnrollment(BaseModel):
    secret: str
    otpauth_uri: str


def _totp_crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "totp")


def _set_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        settings.session_cookie_name,
        token,
        max_age=settings.session_ttl_hours * 3600,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        path="/",
    )


def _state(ctx: SessionContext, settings: Settings) -> AuthState:
    return AuthState(status=ctx.pending_step(settings) or "ok", csrf_token=ctx.session.csrf_token)


def _context(db: DbDep, session_row: AuthSession, user: User) -> SessionContext:
    return SessionContext(
        session=session_row,
        user=user,
        permissions=sessions.user_permissions(db, user),
        roles=sessions.user_role_keys(db, user),
        two_factor_on=security.two_factor_enabled(db),
    )


@router.post("/login", response_model=AuthState)
def login(
    form: LoginForm,
    request: Request,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    ip = client_ip(request) or "unknown"
    if not request.app.state.login_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")

    email = form.email.strip().lower()
    user = db.scalar(select(User).where(func.lower(User.email) == email))
    now = utcnow()

    if user is not None and user.locked_until is not None and user.locked_until > now:
        audit.record(
            db,
            action="auth.login_locked",
            meta=meta,
            tenant_id=user.tenant_id,
            actor_user_id=user.id,
            actor_email=user.email,
        )
        raise HTTPException(status.HTTP_423_LOCKED, "account_locked")

    valid = verify_password(user.password_hash if user else None, form.password)
    if user is None or not valid or user.status is not UserStatus.ACTIVE:
        if user is not None:
            user.failed_login_count += 1
            if user.failed_login_count >= settings.login_max_failures:
                user.locked_until = now + timedelta(minutes=settings.login_lockout_minutes)
                user.failed_login_count = 0
            audit.record(
                db,
                action="auth.login_failed",
                meta=meta,
                tenant_id=user.tenant_id,
                actor_user_id=user.id,
                actor_email=user.email,
            )
        else:
            audit.record(db, action="auth.login_failed", meta=meta, actor_email=email[:254])
        # Commit the failure counters even though we return an error.
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid_credentials")

    if not is_active_chain(db, user.tenant_id):
        audit.record(
            db,
            action="auth.login_suspended",
            meta=meta,
            tenant_id=user.tenant_id,
            actor_user_id=user.id,
            actor_email=user.email,
        )
        db.commit()
        raise HTTPException(status.HTTP_403_FORBIDDEN, "account_suspended")

    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(form.password)
    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now

    token, session_row = sessions.create_session(
        db, settings, user, ip=meta.ip, user_agent=meta.user_agent
    )
    _set_cookie(response, settings, token)
    audit.record(
        db,
        action="auth.login",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
    )
    return _state(_context(db, session_row, user), settings)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(
    ctx: SessionDep, response: Response, db: DbDep, settings: SettingsDep, meta: MetaDep
) -> None:
    audit.record(
        db,
        action="auth.logout",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
    )
    sessions.end_session(db, ctx.session)
    response.delete_cookie(settings.session_cookie_name, path="/")


@router.get("/me", response_model=Me)
def me(ctx: SessionDep, settings: SettingsDep) -> Me:
    u = ctx.user
    return Me(
        id=str(u.id),
        email=u.email,
        full_name=u.full_name,
        tenant_id=str(u.tenant_id),
        tenant_name=u.tenant.name,
        tenant_type=u.tenant.type.value,
        roles=sorted(ctx.roles),
        permissions=sorted(ctx.permissions),
        mfa_enabled=u.totp_enabled,
        two_factor_on=ctx.two_factor_on,
        status=ctx.pending_step(settings) or "ok",
        csrf_token=ctx.session.csrf_token,
    )


@router.post("/password", response_model=AuthState)
def change_password(
    form: PasswordChangeForm,
    ctx: SessionDep,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    user = ctx.user
    # Allowed before 2FA only when this is the forced first-login change.
    step = ctx.pending_step(settings)
    if step not in (None, "password_change_required"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, step)
    if not verify_password(user.password_hash, form.current_password):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "current_password_incorrect")
    if form.new_password == form.current_password:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Choose a different password."])
    if problems := password_problems(form.new_password, email=user.email):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, problems)

    user.password_hash = hash_password(form.new_password)
    user.must_change_password = False
    user.password_changed_at = utcnow()
    sessions.end_other_sessions(db, user.id, keep_id=ctx.session.id)
    token = sessions.rotate_session(db, ctx.session)
    _set_cookie(response, settings, token)
    audit.record(
        db,
        action="auth.password_changed",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
        entity_type="user",
        entity_id=str(user.id),
    )
    new_row = sessions.load_session(db, settings, token)
    assert new_row is not None
    return _state(_context(db, new_row.session, user), settings)


@router.post("/mfa/enroll", response_model=MfaEnrollment)
def mfa_enroll_start(ctx: SessionDep, db: DbDep, settings: SettingsDep) -> MfaEnrollment:
    user = ctx.user
    if user.must_change_password:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_change_required")
    if user.totp_enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "mfa_already_enabled")
    # Reuse a pending secret so a repeated request (reload, double click) shows the same QR code.
    crypto = _totp_crypto(settings)
    if user.totp_pending_enc:
        secret = crypto.decrypt(user.totp_pending_enc)
    else:
        secret = new_totp_secret()
        user.totp_pending_enc = crypto.encrypt(secret)
    branding = db.get(Branding, user.tenant_id)
    issuer = branding.platform_name if branding else settings.app_name
    return MfaEnrollment(secret=secret, otpauth_uri=totp_uri(secret, user.email, issuer))


@router.post("/mfa/enroll/confirm", response_model=AuthState)
def mfa_enroll_confirm(
    form: CodeForm,
    ctx: SessionDep,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    user = ctx.user
    if user.totp_enabled or not user.totp_pending_enc:
        raise HTTPException(status.HTTP_409_CONFLICT, "no_enrollment_in_progress")
    secret = _totp_crypto(settings).decrypt(user.totp_pending_enc)
    step = verify_totp(secret, form.code, last_step=None)
    if step is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid_code")
    user.totp_secret_enc = user.totp_pending_enc
    user.totp_pending_enc = None
    user.totp_enabled = True
    user.totp_last_step = step
    ctx.session.mfa_passed = True
    token = sessions.rotate_session(db, ctx.session)
    _set_cookie(response, settings, token)
    audit.record(
        db,
        action="auth.mfa_enabled",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
        entity_type="user",
        entity_id=str(user.id),
    )
    new_row = sessions.load_session(db, settings, token)
    assert new_row is not None
    return _state(_context(db, new_row.session, user), settings)


@router.post("/mfa/verify", response_model=AuthState)
def mfa_verify(
    form: CodeForm,
    request: Request,
    ctx: SessionDep,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    user = ctx.user
    if not user.totp_enabled or not user.totp_secret_enc:
        raise HTTPException(status.HTTP_409_CONFLICT, "mfa_not_enabled")
    if not request.app.state.mfa_limiter.allow(str(user.id)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    secret = _totp_crypto(settings).decrypt(user.totp_secret_enc)
    step = verify_totp(secret, form.code, last_step=user.totp_last_step)
    if step is None:
        audit.record(
            db,
            action="auth.mfa_failed",
            meta=meta,
            tenant_id=user.tenant_id,
            actor_user_id=user.id,
            actor_email=user.email,
        )
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid_code")
    user.totp_last_step = step
    ctx.session.mfa_passed = True
    token = sessions.rotate_session(db, ctx.session)
    _set_cookie(response, settings, token)
    audit.record(
        db,
        action="auth.mfa_passed",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
    )
    new_row = sessions.load_session(db, settings, token)
    assert new_row is not None
    return _state(_context(db, new_row.session, user), settings)
