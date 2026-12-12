"""Partner sign-in help, on the partner page: can the partner's people sign in, which emails went
to them and what happened to each, and buttons to fix the usual problems without leaving the
page — resend the welcome email with a new temporary password, resend the license activation
key, and let a user sign in with a code by email.

Why this exists: a partner can get its activation key (sent by License Management) yet never get
a way in: the account was not activated yet (the admin user is only made at activation), the
welcome email failed or went to spam, or the user tried "email me a code" while code sign-in was
off for them (the login page never says so, to keep addresses private).
"""

from __future__ import annotations

import uuid
from datetime import datetime

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import and_, or_, select

from app.core.deps import DbDep, MailerDep, MetaDep, SessionContext, tenant_in_scope
from app.core.security import hash_password
from app.models import MailLog, Tenant, TenantProfile, User, UserStatus
from app.models.base import utcnow
from app.models.platform import TenantStatus
from app.services import iam, licensing, login_portal, mail, sessions

from .router import ManageCtx, ViewCtx, _record

router = APIRouter(prefix="/partners", tags=["partners"])

WELCOME = "welcome_user"
LICENSE_MAIL = "partner_license_key"
# Emails a partner's people get about getting in (the rest of the log is under Settings > Mail).
SIGN_IN_MAILS = (WELCOME, "welcome_user_code", "password_reset", "login_code", "sign_in_code",
                 LICENSE_MAIL)  # fmt: skip


class SignInUser(BaseModel):
    id: uuid.UUID
    email: str
    full_name: str
    status: str
    password_login: bool
    email_login: bool
    # Still on the temporary password: has not finished the first sign-in.
    first_sign_in_pending: bool
    last_login_at: datetime | None
    locked: bool


class SignInLicense(BaseModel):
    number: str | None
    state: str  # pending, issued, active, covered, expiring, expired, suspended, revoked
    key_open: bool  # an unused key is on file, so it can be emailed again
    sent_to: str | None
    sent_at: datetime | None
    send_count: int
    can_resend: bool  # the caller may resend it (License Management is the Super Admin's)


class SignInMail(BaseModel):
    id: int
    template_key: str
    to_email: str
    subject: str
    status: str  # sent, failed, skipped
    error: str | None
    created_at: datetime


class SignInStatus(BaseModel):
    account_status: str  # onboarding, active, suspended
    # Why nobody at the partner can sign in right now (empty: they can), most important first:
    # not_activated, no_admin, account_suspended / onboarding (an account above),
    # license_pending / license_suspended / license_revoked / license_expired, no_mail_server,
    # welcome_off, welcome_failed.
    problems: list[str]
    blocked_by: str | None  # the account above causing a suspended / license problem, if not this
    # The page the partner's people must sign in on (a code asked for on any other page, such as
    # the platform's, never comes).
    login_url: str
    admin_email: str | None  # who the wizard said the first admin is
    admin_name: str | None
    users: list[SignInUser]
    license: SignInLicense | None
    licensing_enforced: bool
    mail_server: bool
    welcome_on: bool
    login_code_on: bool
    emails: list[SignInMail]


class WelcomeIn(BaseModel):
    # Who to send it to; left out: the partner's first admin (made now from the wizard's admin
    # contact if the account has no user yet).
    user_id: uuid.UUID | None = None


class WelcomeOut(BaseModel):
    to: str
    temporary_password: str
    emailed: bool  # queued to go out now; the email list shows how it went
    status: SignInStatus


class CodeLoginIn(BaseModel):
    user_id: uuid.UUID
    on: bool


class LicenseKeyIn(BaseModel):
    to: str | None = Field(default=None, max_length=254)
    app_url: str | None = Field(default=None, max_length=300)


class LicenseKeyOut(BaseModel):
    to: str
    emailed: bool
    status: SignInStatus


def _users(db: DbDep, t: Tenant) -> list[User]:
    return list(
        db.scalars(select(User).where(User.tenant_id == t.id).order_by(User.created_at).limit(50))
    )


def _can_resend_license(ctx: SessionContext) -> bool:
    return bool(ctx.is_super_admin) and ctx.view is None


def _status(db: DbDep, ctx: SessionContext, t: Tenant, request: Request) -> SignInStatus:
    settings = request.app.state.settings
    settings_secret = settings.app_secret_key.get_secret_value()
    now = utcnow()
    prof = db.get(TenantProfile, t.id)
    users = _users(db, t)
    lic_out: SignInLicense | None = None
    if licensing.needs_license(t):
        lic = licensing.current(db, t.id)
        key_open = bool(
            lic is not None
            and lic.status == "issued"
            and licensing.stored_key(settings_secret, lic) is not None
        )
        lic_out = SignInLicense(
            number=lic.number if lic else None,
            state=licensing.shown_status(lic) if lic else (t.license_status or "pending"),
            key_open=key_open,
            sent_to=lic.sent_to if lic else None,
            sent_at=lic.sent_at if lic else None,
            send_count=(lic.send_count or 0) if lic else 0,
            can_resend=key_open and _can_resend_license(ctx),
        )

    addresses = {u.email.lower() for u in users}
    if prof and prof.admin_email:
        addresses.add(prof.admin_email.lower())
    if lic_out and lic_out.sent_to:
        addresses.add(lic_out.sent_to.lower())
    logs = list(
        db.scalars(
            select(MailLog)
            .where(
                MailLog.template_key.in_(SIGN_IN_MAILS),
                or_(
                    MailLog.tenant_id == t.id,
                    # License keys go out from the platform's own mail, logged under it.
                    and_(
                        MailLog.template_key == LICENSE_MAIL,
                        MailLog.to_email.in_(addresses or {""}),
                    ),
                ),
            )
            .order_by(MailLog.id.desc())
            .limit(15)
        )
    )

    sender = mail.sender_for(db, t.id)
    welcome_on = mail.wording_for(db, t.id, WELCOME).enabled
    code_on = mail.wording_for(db, t.id, "login_code").enabled
    problems: list[str] = []
    blocked_by: str | None = None
    if t.status is TenantStatus.ONBOARDING:
        problems.append("not_activated")
    elif not users:
        problems.append("no_admin")
    block = licensing.access_block(db, t)
    if block is not None and not (block[0] == "onboarding" and block[1].id == t.id):
        code, who = block
        problems.append(code if code.startswith("license_") else f"account_{code}")
        if who.id != t.id:
            blocked_by = who.name
    if sender is None:
        problems.append("no_mail_server")
    if not welcome_on:
        problems.append("welcome_off")
    last_welcome = next((m for m in logs if m.template_key == WELCOME), None)
    if last_welcome is not None and last_welcome.status != "sent":
        problems.append("welcome_failed")

    return SignInStatus(
        account_status=t.status.value,
        problems=problems,
        blocked_by=blocked_by,
        login_url=login_portal.login_url(
            settings, login_portal.portal_for_tenant(db, t.id), str(request.base_url)
        ),
        admin_email=prof.admin_email if prof else None,
        admin_name=prof.admin_name if prof else None,
        users=[
            SignInUser(
                id=u.id,
                email=u.email,
                full_name=u.full_name,
                status=u.status.value,
                password_login=u.password_login,
                email_login=u.email_login,
                first_sign_in_pending=u.must_change_password and u.password_login,
                last_login_at=u.last_login_at,
                locked=u.locked_until is not None and u.locked_until > now,
            )
            for u in users
        ],
        license=lic_out,
        licensing_enforced=licensing.enforced(db),
        mail_server=sender is not None,
        welcome_on=welcome_on,
        login_code_on=code_on,
        emails=[
            SignInMail(
                id=m.id,
                template_key=m.template_key,
                to_email=m.to_email,
                subject=m.subject,
                status=m.status,
                error=m.error,
                created_at=m.created_at,
            )
            for m in logs
        ],
    )


def _secret(request: Request) -> str:
    return str(request.app.state.settings.app_secret_key.get_secret_value())


def _user_of(db: DbDep, ctx: SessionContext, t: Tenant, user_id: uuid.UUID) -> User:
    user = db.get(User, user_id)
    if user is None or user.tenant_id != t.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if sessions.user_permissions(db, user) - ctx.grantable:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "user_outranks_you")
    return user


@router.get("/{tenant_id}/sign-in", response_model=SignInStatus)
def sign_in_status(tenant_id: uuid.UUID, request: Request, db: DbDep, ctx: ViewCtx) -> SignInStatus:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    return _status(db, ctx, t, request)


@router.post("/{tenant_id}/sign-in/welcome", response_model=WelcomeOut)
def resend_welcome(
    tenant_id: uuid.UUID,
    form: WelcomeIn,
    request: Request,
    db: DbDep,
    meta: MetaDep,
    ctx: ManageCtx,
    mailer: MailerDep,
) -> WelcomeOut:
    """Give a user of the partner a new temporary password and email the welcome message again.
    The old password stops working and the user is signed out everywhere. With no user yet (an
    active partner whose admin was never made), the wizard's admin contact is made admin now."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if t.status is TenantStatus.ONBOARDING:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["Activate the partner first: its admin user is made, and emailed, at activation."],
        )
    created = False
    if form.user_id is not None:
        user = _user_of(db, ctx, t, form.user_id)
    else:
        first = next((u for u in _users(db, t) if u.status is UserStatus.ACTIVE), None)
        if first is not None:
            user = _user_of(db, ctx, t, first.id)
        else:
            prof = db.get(TenantProfile, t.id)
            if prof is None or not prof.admin_email:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    ["Add the partner's admin contact (Details > Contacts) first."],
                )
            role = iam.default_admin_role(db, t)
            try:
                user, _ = iam.create_user(
                    db,
                    tenant=t,
                    email=prof.admin_email,
                    full_name=prof.admin_name or prof.admin_email.split("@")[0],
                    role_ids=[role.id] if role else [],
                    granter_permissions=ctx.grantable,
                )
            except iam.IamRuleError as exc:
                db.rollback()
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, [str(exc)]) from None
            created = True
    if user.status is not UserStatus.ACTIVE:
        raise HTTPException(
            status.HTTP_409_CONFLICT, ["This user is switched off. Switch them on under Users."]
        )
    password = iam.temporary_password()
    user.password_hash = hash_password(password)
    user.password_login = True
    user.must_change_password = True
    user.failed_login_count = 0
    user.locked_until = None
    sessions.end_other_sessions(db, user.id, None)
    _record(db, meta, ctx, t, "partner.welcome_resent",
            {"email": user.email, "user_created": created})  # fmt: skip
    db.flush()
    emailed = mailer.send(
        t.id,
        WELCOME,
        [(user.email, user.full_name)],
        {"temporary_password": password, "invited_by": ctx.user.email},
    )
    return WelcomeOut(
        to=user.email,
        temporary_password=password,
        emailed=emailed,
        status=_status(db, ctx, t, request),
    )


@router.post("/{tenant_id}/sign-in/code-login", response_model=SignInStatus)
def set_code_login(
    tenant_id: uuid.UUID, form: CodeLoginIn, request: Request, db: DbDep, meta: MetaDep,
    ctx: ManageCtx,
) -> SignInStatus:  # fmt: skip
    """Let a user sign in with a one-time code by email ("Email me a code" on the sign-in page),
    or stop it. Off for new users, so a code they ask for never comes until this is on."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    user = _user_of(db, ctx, t, form.user_id)
    if not form.on and not user.password_login:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            ["This user has no password: resend the welcome email first, then switch codes off."],
        )
    if user.email_login != form.on:
        user.email_login = form.on
        _record(db, meta, ctx, t, "partner.code_login_changed",
                {"email": user.email, "on": form.on})  # fmt: skip
        db.flush()
    return _status(db, ctx, t, request)


@router.post("/{tenant_id}/sign-in/license-key", response_model=LicenseKeyOut)
def resend_license_key(
    tenant_id: uuid.UUID,
    form: LicenseKeyIn,
    request: Request,
    db: DbDep,
    ctx: ManageCtx,
    mailer: MailerDep,
) -> LicenseKeyOut:
    """Email the partner's unused license activation key again (Super Admin only, like License
    Management). To: the given address, else where it went last, else the admin contact."""
    from app.modules.licenses.router import _actor, _app_url, _send

    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if not _can_resend_license(ctx):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "super_admin_only")
    lic = licensing.current(db, t.id) if licensing.needs_license(t) else None
    key = licensing.stored_key(_secret(request), lic) if lic is not None else None
    if lic is None or key is None or lic.status != "issued":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["There is no unused key to send. Issue a new one in License Management."],
        )
    prof = db.get(TenantProfile, t.id)
    to = (form.to or lic.sent_to or (prof.admin_email if prof else None) or "").strip()
    if "@" not in to:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, ["Give an email address."])
    emailed = _send(db, mailer, lic, key, to, _app_url(form.app_url, request), _actor(ctx))
    db.flush()
    return LicenseKeyOut(to=to, emailed=emailed, status=_status(db, ctx, t, request))
