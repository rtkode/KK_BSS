"""Sign-in, sign-out, password change and two-factor sign-in (authenticator app or a code
sent by email)."""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any, Literal, get_args

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core import i18n
from app.core.config import Settings
from app.core.crypto import Encryptor
from app.core.deps import (
    CurrentDep,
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
from app.models.partner import TenantProfile
from app.modules.branding.router import Font, Theme
from app.modules.view_as.router import ViewAsState, state_of
from app.services import (
    audit,
    email_code,
    iam,
    licensing,
    login_portal,
    screens,
    security,
    sessions,
)
from app.services.login_portal import Portal
from app.services.tenancy import is_active_chain

router = APIRouter(prefix="/auth", tags=["auth"])

AuthStep = Literal["ok", "password_change_required", "mfa_enrollment_required", "mfa_required"]


class LoginForm(BaseModel):
    # Not EmailStr: sign-in must not reject addresses the validator dislikes (e.g. *.local).
    email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)
    # The partner short name from a /p/<portal> sign-in address (left out on the platform's
    # page, or when the partner's page has its own domain).
    portal: str | None = Field(default=None, max_length=100)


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
    mfa_method: Literal["app", "email"] | None
    password_login: bool  # False: signs in with a code by email only
    email_code_available: bool  # a mail server is set up, so codes by email are possible
    two_factor_on: bool  # False: the platform switched two-factor sign-in off
    language: str  # the language to show: the user's choice, else the account's default
    language_choice: str | None  # the user's own choice (None: follow the account)
    account_language: str  # the account's default language
    appearance: MyAppearance  # this person's own theme and fonts
    # The layout the account above chose for this account's people (full menu, simple
    # tiles or the one-screen cockpit). Locked: appearance.layout is ignored and nobody can switch.
    home_view: HomeView = "full"
    home_view_locked: bool = False
    login_url: str  # this person's sign-in page (where signing out goes)
    status: AuthStep
    csrf_token: str
    # Set while viewing the app as an account below (read-only): the account and tenant fields
    # above are then the viewed account's, and permissions are what it would have.
    view_as: ViewAsState | None = None
    # Rights that change things in modules this account only has view access to: the screens
    # for those show as view only, whatever the person's roles say.
    view_only_permissions: list[str] = []
    # Screens (by address) this person can't open: switched off by their roles or an account above.
    hidden_screens: list[str] = []
    # Every account this person reaches with this sign-in (more than one: they can switch).
    accounts: list[MyAccount] = []


class MyAccount(BaseModel):
    user_id: str
    tenant_id: str
    tenant_name: str
    tenant_type: str
    current: bool


class SwitchAccountIn(BaseModel):
    user_id: uuid.UUID


DashboardStyle = Literal["ivory", "pearl", "sage", "rose", "midnight", "mono"]
DashboardSize = Literal["full", "compact"]
TileSize = Literal["large", "medium", "small"]
# The super admin's dashboard: "key" (one screen of key numbers, never scrolls) or "full".
DashboardView = Literal["key", "full"]
# Cards of the key dashboard a person can hide.
DashboardCard = Literal[
    "suppliers", "inventory", "partners", "tickets", "database", "month", "payments", "log"
]
HomeView = Literal["full", "simple", "cockpit"]
HOME_VIEWS = get_args(HomeView)
# Dark themes are a personal choice only; an account's own look stays one of the light themes.
DarkTheme = Literal[
    "navy", "royal", "graphite", "obsidian", "forest", "teal", "plum", "wine", "aurora"
]
# Text colours: dark inks for light themes, light inks for dark themes. The app only uses one
# that suits the theme in effect, so text always stays readable.
LightThemeFontColor = Literal["graphite", "jet", "navy", "forest", "plum", "espresso"]
DarkThemeFontColor = Literal["snow", "silver", "ice", "mint", "lavender", "sand"]
FontColor = LightThemeFontColor | DarkThemeFontColor
# How heavy the menu's labels are (None: the theme's own, medium).
MenuWeight = Literal["regular", "medium", "semibold", "bold"]
# Light themes whose menu is a dark panel: their menu takes the light inks.
DARK_MENU_THEMES = ("classy",)


class MyAppearance(BaseModel):
    """None for any part: follow the account's appearance."""

    theme: Theme | DarkTheme | None = None
    font_body: Font | None = None
    font_heading: Font | None = None
    # Text colour (None: the theme's own). Must suit the theme: see _font_color_fits.
    font_color: FontColor | None = None
    # Colour of the menu's labels (None: the theme's own). Must suit the menu: see _menu_dark.
    menu_color: FontColor | None = None
    menu_weight: MenuWeight | None = None
    # The look of the dashboard's opening banner (None: the default, ivory).
    dashboard_style: DashboardStyle | None = None
    # How tall that banner is (None: full).
    dashboard_size: DashboardSize | None = None
    # The app's layout: "full" (menu on the left), "simple" (big module tiles on the home
    # page, no menu) or "cockpit" (one screen that never scrolls: a module rail, and a home
    # page with numbers, every module and its pages). None: the account's home view (Me.home_view).
    layout: HomeView | None = None
    # The simple view's tile size on the home page (None: medium).
    tile_size: TileSize | None = None
    # The dashboard's view (None: key, the one-screen view of key numbers).
    dashboard_view: DashboardView | None = None
    # Key dashboard cards this person has hidden (None: none).
    dashboard_hidden: list[DashboardCard] | None = None


class LanguageForm(BaseModel):
    # None: follow the account's default language.
    language: str | None = Field(default=None, max_length=10)


class PasswordChangeForm(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=1, max_length=256)


class LoginCodeRequest(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    portal: str | None = Field(default=None, max_length=100)


class LoginCodeForm(BaseModel):
    email: str = Field(min_length=3, max_length=254)
    code: str = Field(min_length=4, max_length=8)
    portal: str | None = Field(default=None, max_length=100)


class CodeForm(BaseModel):
    code: str = Field(min_length=4, max_length=8)


class LoginMethods(BaseModel):
    password: bool
    code: bool


class EmailCodeSent(BaseModel):
    sent_to: str  # masked address
    valid_minutes: int
    resend_after: int  # seconds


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


def _page(db: DbDep, settings: Settings, request: Request, portal: str | None) -> Portal | None:
    """The sign-in page the request came from."""
    try:
        return login_portal.resolve(db, settings, request.headers.get("host"), portal)
    except login_portal.PortalNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "portal_not_found") from None


def _check_page(
    db: DbDep,
    settings: Settings,
    request: Request,
    meta: MetaDep,
    user: User,
    page: Portal | None,
) -> None:
    """People sign in only on their own account's page. Called once the password or code has
    been accepted, so telling them where to go reveals nothing to a stranger."""
    home = login_portal.portal_for_tenant(db, user.tenant_id)
    if login_portal.same(home, page):
        return
    audit.record(
        db,
        action="auth.login_wrong_page",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
        after={"page": page.tenant.slug if page else "platform"},
    )
    db.commit()
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        {
            "code": "wrong_login_page",
            "login_url": login_portal.login_url(settings, home, str(request.base_url)),
            "name": home.branding.platform_name if home else None,
        },
    )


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

    page = _page(db, settings, request, form.portal)
    email = form.email.strip().lower()
    user = db.scalar(
        select(User).where(func.lower(User.email) == email, User.login_user_id.is_(None))
    )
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

    _check_page(db, settings, request, meta, user, page)

    if not user.password_login:
        # Right password, but this person signs in with a code by email.
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_login_off")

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
        raise HTTPException(status.HTTP_403_FORBIDDEN, licensing.blocked_code(db, user.tenant_id))

    if needs_rehash(user.password_hash):
        user.password_hash = hash_password(form.password)
    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now

    token, session_row = sessions.create_session(
        db, settings, user, ip=meta.ip, user_agent=meta.user_agent
    )
    session_row.login_method = "password"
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
def me(ctx: SessionDep, db: DbDep, settings: SettingsDep, request: Request) -> Me:
    u = ctx.user
    real = ctx.viewer or u
    # A linked account signs in, and keeps its 2FA, through the main one.
    main = db.get(User, real.login_user_id) if real.login_user_id else None
    sec = main or real
    # Signing out goes to the real person's own sign-in page, also while viewing as a partner.
    page = login_portal.portal_for_tenant(db, sec.tenant_id)
    return Me(
        login_url=login_portal.login_url(settings, page, str(request.base_url)),
        id=str(u.id),
        email=u.email,
        full_name=u.full_name,
        tenant_id=str(u.tenant_id),
        tenant_name=u.tenant.name,
        tenant_type=u.tenant.type.value,
        roles=sorted(ctx.roles),
        permissions=sorted(ctx.permissions),
        mfa_enabled=sec.has_mfa if ctx.view is None else u.has_mfa,
        mfa_method=sec.mfa_method if ctx.view is None else u.mfa_method,
        password_login=sec.password_login if ctx.view is None else u.password_login,
        email_code_available=email_code.available(db, u),
        two_factor_on=ctx.two_factor_on,
        language=i18n.user_language(db, u),
        language_choice=u.language if i18n.supported(u.language) else None,
        account_language=i18n.account_language(db, u.tenant_id),
        appearance=_my_appearance(u),
        **_home_view(db, u.tenant_id),
        status=ctx.pending_step(settings) or "ok",
        csrf_token=ctx.session.csrf_token,
        view_as=state_of(ctx, db),
        view_only_permissions=sorted(sessions.view_only_permissions(db, u.tenant_id)),
        hidden_screens=sorted(screens.hidden_for_user(db, u)),
        accounts=_accounts(db, real),
    )


def _accounts(db: Session, user: User) -> list[MyAccount]:
    rows = [
        r
        for r in iam.logins_of(db, user)
        if r.status is UserStatus.ACTIVE and is_active_chain(db, r.tenant_id)
    ]
    if len(rows) < 2:
        return []
    return [
        MyAccount(
            user_id=str(r.id),
            tenant_id=str(r.tenant_id),
            tenant_name=r.tenant.name,
            tenant_type=r.tenant.type.value,
            current=r.id == user.id,
        )
        for r in rows
    ]


@router.post("/switch-account", response_model=AuthState)
def switch_account(
    form: SwitchAccountIn, ctx: CurrentDep, db: DbDep, settings: SettingsDep, meta: MetaDep
) -> AuthState:
    """Move this session to another account of the same person (same sign-in)."""
    if ctx.view is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "view_as_active")
    to = next((r for r in _accounts(db, ctx.user) if r.user_id == str(form.user_id)), None)
    if to is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    target = db.get(User, form.user_id)
    assert target is not None
    ctx.session.user_id = target.id
    target.last_login_at = utcnow()
    audit.record(
        db,
        action="auth.account_switched",
        meta=meta,
        tenant_id=target.tenant_id,
        actor_user_id=target.id,
        actor_email=target.email,
        after={"from_tenant": str(ctx.user.tenant_id)},
    )
    db.flush()
    return _state(_context(db, ctx.session, target), settings)


def _linked_only_main(ctx: SessionContext) -> None:
    if ctx.user.login_user_id is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "main_account_only")


def _home_view(db: Session, tenant_id: uuid.UUID) -> dict[str, Any]:
    p = db.get(TenantProfile, tenant_id)
    if p is None:
        return {"home_view": "full", "home_view_locked": False}
    return {
        "home_view": p.home_view if p.home_view in HOME_VIEWS else "full",
        "home_view_locked": bool(p.home_view_locked),
    }


def _my_appearance(u: User) -> MyAppearance:
    try:
        return MyAppearance.model_validate(u.appearance or {})
    except ValueError:
        return MyAppearance()  # a theme or font that no longer exists: follow the account


def _font_color_fits(theme: str | None, color: str) -> bool:
    """Light inks only on dark themes, dark inks only on light ones (None: the account's
    theme, always light)."""
    dark = theme in get_args(DarkTheme)
    return color in get_args(DarkThemeFontColor if dark else LightThemeFontColor)


def _menu_dark(theme: str) -> bool:
    """True when the menu is a dark panel: every dark theme, and light ones with a dark menu."""
    return theme in get_args(DarkTheme) or theme in DARK_MENU_THEMES


HOME_CHOICES = {"tile_size", "dashboard_view", "dashboard_hidden"}


def _screen_open(db: Session, user: User, route: str) -> None:
    if route in screens.hidden_for_user(db, user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "This screen is switched off for you.")


@router.put("/me/appearance", response_model=Me)
def set_appearance(
    form: MyAppearance, ctx: SessionDep, db: DbDep, settings: SettingsDep, request: Request
) -> Me:
    """The signed-in user's own theme, fonts, text colour and menu style. Only they see them."""
    if "/me/appearance" in screens.hidden_for_user(db, ctx.user):
        # The My appearance screen is off: only the home page's own choices (tile size,
        # dashboard cards) can still change.
        before = MyAppearance.model_validate(ctx.user.appearance or {})
        if form.model_dump(exclude=HOME_CHOICES) != before.model_dump(exclude=HOME_CHOICES):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "This screen is switched off for you.")
    if form.font_color is not None and not _font_color_fits(form.theme, form.font_color):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ["Pick a light text colour for a dark theme, or a dark one for a light theme."],
        )
    if form.menu_color is not None:
        theme: str | None = form.theme
        if theme is None:  # following the account: its theme decides how the menu looks
            branding = db.get(Branding, ctx.user.tenant_id)
            theme = branding.theme if branding else "standard"
        dark = _menu_dark(theme)
        if form.menu_color not in get_args(DarkThemeFontColor if dark else LightThemeFontColor):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                ["Pick a light menu colour for a dark menu, or a dark one for a light menu."],
            )
    value = form.model_dump(exclude_none=True)
    ctx.user.appearance = value or None
    db.flush()
    return me(ctx, db, settings, request)


@router.put("/me/language", response_model=Me)
def set_language(
    form: LanguageForm,
    ctx: SessionDep,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    request: Request,
) -> Me:
    """The signed-in user's own language for the app and their emails."""
    _screen_open(db, ctx.user, "/me/language")
    code = (form.language or "").strip() or None
    if code is not None and not i18n.supported(code):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Unknown language."])
    if ctx.user.language != code:
        audit.record(
            db,
            action="user.language_changed",
            meta=meta,
            tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="user",
            entity_id=str(ctx.user.id),
            before={"language": ctx.user.language},
            after={"language": code},
        )
        ctx.user.language = code
        db.flush()
    return me(ctx, db, settings, request)


@router.post("/password", response_model=AuthState)
def change_password(
    form: PasswordChangeForm,
    ctx: SessionDep,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    _linked_only_main(ctx)
    user = ctx.user
    if not user.password_login:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_login_off")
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
    _linked_only_main(ctx)
    user = ctx.user
    if ctx.password_change_due:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_change_required")
    if user.has_mfa:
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
    _linked_only_main(ctx)
    user = ctx.user
    if user.has_mfa or not user.totp_pending_enc:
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
    if not user.has_mfa:
        raise HTTPException(status.HTTP_409_CONFLICT, "mfa_not_enabled")
    if not request.app.state.mfa_limiter.allow(str(user.id)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    if user.totp_enabled and user.totp_secret_enc:
        secret = _totp_crypto(settings).decrypt(user.totp_secret_enc)
        step = verify_totp(secret, form.code, last_step=user.totp_last_step)
        passed = step is not None
    else:
        step = None
        passed = email_code.check(db, settings, user, form.code)
    if not passed:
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
    if step is not None:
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


# ---------------------------------------------------------------- code by email


@router.post("/mfa/email/send", response_model=EmailCodeSent)
def mfa_email_send(
    request: Request, ctx: SessionDep, db: DbDep, settings: SettingsDep
) -> EmailCodeSent:
    """Email a 4-digit code: to set up codes by email, to finish signing in with one, or to
    confirm a sensitive change (e.g. switching two-factor sign-in off)."""
    user = ctx.user
    if ctx.password_change_due:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_change_required")
    if user.totp_enabled:
        raise HTTPException(status.HTTP_409_CONFLICT, "uses_authenticator_app")
    if not email_code.available(db, user):
        raise HTTPException(status.HTTP_409_CONFLICT, "email_unavailable")
    try:
        email_code.send(db, settings, user, fallback_url=str(request.base_url))
    except email_code.CodeError as exc:
        if exc.retry_after is not None:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                exc.detail,
                headers={"Retry-After": str(exc.retry_after)},
            ) from None
        code = 502 if exc.detail == "email_failed" else status.HTTP_409_CONFLICT
        raise HTTPException(code, exc.detail) from None
    return EmailCodeSent(
        sent_to=email_code.mask(user.email),
        valid_minutes=email_code.VALID_MINUTES,
        resend_after=email_code.RESEND_SECONDS,
    )


@router.post("/mfa/email/enroll/confirm", response_model=AuthState)
def mfa_email_enroll_confirm(
    form: CodeForm,
    request: Request,
    ctx: SessionDep,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    """Turn on codes by email, once the user has typed the code we sent."""
    _linked_only_main(ctx)
    user = ctx.user
    if ctx.password_change_due:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "password_change_required")
    if user.has_mfa:
        raise HTTPException(status.HTTP_409_CONFLICT, "mfa_already_enabled")
    if not request.app.state.mfa_limiter.allow(str(user.id)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    if not email_code.check(db, settings, user, form.code):
        db.commit()  # keep the wrong-guess count
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid_code")
    user.email_mfa_enabled = True
    user.totp_pending_enc = None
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
        after={"method": "email"},
    )
    new_row = sessions.load_session(db, settings, token)
    assert new_row is not None
    return _state(_context(db, new_row.session, user), settings)


# ---------------------------------------------------------------- sign in with a code


def _code_user(db: DbDep, email: str) -> User | None:
    email = email.strip().lower()
    return db.scalar(
        select(User).where(func.lower(User.email) == email, User.login_user_id.is_(None))
    )


@router.post("/login/methods", response_model=LoginMethods)
def login_methods(form: LoginCodeRequest, request: Request, db: DbDep) -> LoginMethods:
    """The ways this email can sign in, so the page shows only those. An address with no
    usable account gets both, the same as someone who has both, so the answer doesn't tell
    strangers which addresses have accounts with both ways on. Rate limited like sign-in."""
    ip = client_ip(request) or "unknown"
    if not request.app.state.login_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    user = _code_user(db, form.email)
    if user is None or user.status is not UserStatus.ACTIVE:
        return LoginMethods(password=True, code=True)
    if not (user.password_login or user.email_login):
        return LoginMethods(password=True, code=True)
    return LoginMethods(password=user.password_login, code=user.email_login)


@router.post("/login/code/send", response_model=EmailCodeSent)
def login_code_send(
    form: LoginCodeRequest, request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep
) -> EmailCodeSent:
    """Email a one-time login code to a user allowed to sign in that way. The answer is the
    same whether or not the address belongs to such a user, so it can't be used to find out
    who has an account."""
    ip = client_ip(request) or "unknown"
    if not request.app.state.login_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    page = _page(db, settings, request, form.portal)
    user = _code_user(db, form.email)
    sent = EmailCodeSent(
        sent_to=email_code.mask(form.email.strip().lower()),
        valid_minutes=email_code.VALID_MINUTES,
        resend_after=email_code.RESEND_SECONDS,
    )
    now = utcnow()
    if (
        user is None
        or not user.email_login
        or user.status is not UserStatus.ACTIVE
        or (user.locked_until is not None and user.locked_until > now)
        or not is_active_chain(db, user.tenant_id)
        or not login_portal.same(login_portal.portal_for_tenant(db, user.tenant_id), page)
        or not email_code.available(db, user, "login")
    ):
        if user is not None:
            audit.record(
                db,
                action="auth.login_code_refused",
                meta=meta,
                tenant_id=user.tenant_id,
                actor_user_id=user.id,
                actor_email=user.email,
            )
        return sent
    try:
        email_code.send(db, settings, user, fallback_url=str(request.base_url), purpose="login")
    except email_code.CodeError as exc:
        if exc.retry_after is not None:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                exc.detail,
                headers={"Retry-After": str(exc.retry_after)},
            ) from None
        return sent  # mail trouble shows up in the mail log, not to an anonymous caller
    audit.record(
        db,
        action="auth.login_code_sent",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
    )
    return sent


@router.post("/login/code", response_model=AuthState)
def login_with_code(
    form: LoginCodeForm,
    request: Request,
    response: Response,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
) -> AuthState:
    """Sign in with the code from the email. It stands in for the password; someone who also
    uses an authenticator app is still asked for its code."""
    ip = client_ip(request) or "unknown"
    if not request.app.state.login_limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "too_many_attempts")
    page = _page(db, settings, request, form.portal)
    user = _code_user(db, form.email)
    now = utcnow()
    if user is not None and user.locked_until is not None and user.locked_until > now:
        raise HTTPException(status.HTTP_423_LOCKED, "account_locked")
    if (
        user is None
        or not user.email_login
        or user.status is not UserStatus.ACTIVE
        or not email_code.check(db, settings, user, form.code, "login")
    ):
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
                after={"method": "email_code"},
            )
        db.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "invalid_code")
    _check_page(db, settings, request, meta, user, page)
    if not is_active_chain(db, user.tenant_id):
        db.commit()
        raise HTTPException(status.HTTP_403_FORBIDDEN, licensing.blocked_code(db, user.tenant_id))

    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now
    token, session_row = sessions.create_session(
        db, settings, user, ip=meta.ip, user_agent=meta.user_agent
    )
    # The emailed code already proves the inbox; only an authenticator app adds a step.
    session_row.mfa_passed = not user.totp_enabled
    session_row.login_method = "code"
    _set_cookie(response, settings, token)
    audit.record(
        db,
        action="auth.login",
        meta=meta,
        tenant_id=user.tenant_id,
        actor_user_id=user.id,
        actor_email=user.email,
        after={"method": "email_code"},
    )
    return _state(_context(db, session_row, user), settings)
