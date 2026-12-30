"""Marketing > Mail settings: campaign emails' own sending server, sender and brand.

Everything is optional. What is left empty comes from the account's main settings: the server
from Settings > Email (or the account above), the name, logos and support email from Branding.
See services/marketing_mail.
"""

from __future__ import annotations

from datetime import datetime
from email.message import EmailMessage
from email.utils import formataddr
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, EmailStr, Field

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.core.i18n import account_language
from app.models import Branding, MailSettings, Tenant
from app.models.base import utcnow
from app.models.campaign import CampaignBounceBox, MarketingMailSettings
from app.modules.mail.router import SettingsForm, TestResult, _normalise
from app.services import audit, mail, marketing_mail
from app.services import campaign_bounces as bounces
from app.services import campaign_limits as limits
from app.services import campaign_pictures as pictures
from app.services import campaign_render as cr
from app.services import campaigns as svc
from app.services.media import MediaError, media_url, save_image

router = APIRouter(prefix="/campaigns/mail-settings", tags=["campaigns"])

ViewCtx = Annotated[SessionContext, Depends(require("campaigns.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("campaigns.manage"))]
LOGO_FIELDS = {"light": "logo_file", "dark": "logo_dark_file"}


def _bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [message])


class MainValues(BaseModel):
    """What applies when marketing leaves a value empty."""

    from_email: str | None
    server_owner: str | None  # the account whose main server it is
    from_name: str | None
    reply_to: str | None
    brand_name: str
    logo_url: str | None
    logo_dark_url: str | None
    support_email: str | None
    # The default footer words, in the account's language
    footer_reason: str = ""
    view_text: str = ""
    unsubscribe_text: str = ""


class InUse(BaseModel):
    """What campaign emails use now, and where each value comes from (marketing | main)."""

    server: Literal["marketing", "main", "none"]
    from_email: str | None
    from_name: str
    reply_to: str | None
    brand_name: str
    logo_url: str | None
    logo_dark_url: str | None
    support_email: str | None
    address: str | None
    website: str | None
    app_store_url: str | None
    play_store_url: str | None
    reason_text: str = ""  # the footer words in use, brand name filled in
    view_text: str = ""
    unsubscribe_text: str = ""
    own: list[str]  # fields taken from marketing's own settings


class MarketingMailOut(BaseModel):
    # sending server
    server_on: bool
    provider: str
    host: str | None
    port: int | None
    security: str | None
    username: str | None
    password_set: bool
    from_email: str | None
    daily_limit: int | None  # campaign emails per 24 hours, None: automatic
    last_test_at: datetime | None
    last_test_ok: bool | None
    last_error: str | None
    # sender and brand
    from_name: str | None
    reply_to: str | None
    brand_name: str | None
    logo_url: str | None
    logo_dark_url: str | None
    support_email: str | None
    address: str | None
    website: str | None
    app_store_url: str | None
    play_store_url: str | None
    footer_reason: str | None = None
    view_text: str | None = None
    unsubscribe_text: str | None = None
    hide_view_link: bool = False
    hide_reason: bool = False
    main: MainValues
    in_use: InUse


def _row(db: DbDep, ctx: SessionContext, create: bool = False) -> MarketingMailSettings | None:
    row = db.get(MarketingMailSettings, ctx.user.tenant_id)
    if row is None and create:
        row = MarketingMailSettings(tenant_id=ctx.user.tenant_id)
        db.add(row)
        db.flush()
    return row


def _out(db: DbDep, ctx: SessionContext) -> MarketingMailOut:
    tid = ctx.user.tenant_id
    row = _row(db, ctx)
    main = marketing_mail.main_sender(db, tid)
    b = db.get(Branding, tid)
    t = db.get(Tenant, tid)
    owner = db.get(Tenant, main.tenant_id) if main else None
    main_own = main is not None and main.tenant_id == tid
    mains = MainValues(
        from_email=main.from_email if main else None,
        server_owner=owner.name if owner else None,
        from_name=(main.from_name if main_own and main else None),
        reply_to=main.reply_to if main else None,
        brand_name=(b.platform_name if b else None) or (t.name if t else ""),
        logo_url=media_url(b.logo_file if b else None),
        logo_dark_url=media_url(b.logo_dark_file if b else None),
        support_email=b.support_email if b else None,
    )
    tx = svc.texts(account_language(db, tid))
    mains.footer_reason, mains.view_text, mains.unsubscribe_text = (
        tx["reason"],
        tx["view"],
        tx["unsubscribe"],
    )
    sender = marketing_mail.sender(db, tid)
    brand = marketing_mail.brand(db, tid)

    def has(field: str) -> bool:
        return bool(row is not None and (getattr(row, field) or "").strip())

    own = [
        f
        for f in (
            "from_name",
            "reply_to",
            "brand_name",
            "logo_file",
            "logo_dark_file",
            "support_email",
            "address",
            "website",
            "app_store_url",
            "play_store_url",
            "footer_reason",
            "view_text",
            "unsubscribe_text",
        )
        if has(f)
    ]
    if marketing_mail.server_ready(row):
        own.append("server")
    in_use = InUse(
        server="none" if sender is None else ("marketing" if sender.marketing else "main"),
        from_email=sender.from_email if sender else None,
        from_name=(sender.from_name if sender else None) or brand.name,
        reply_to=sender.reply_to if sender else None,
        brand_name=brand.name,
        logo_url=media_url(brand.logo_file),
        logo_dark_url=media_url(brand.logo_dark_file),
        support_email=brand.support_email or None,
        address=brand.address or None,
        website=brand.website or None,
        app_store_url=brand.app_store_url or None,
        play_store_url=brand.play_store_url or None,
        **svc.footer_texts(db, tid, tx, brand.name),
        own=own,
    )
    return MarketingMailOut(
        server_on=bool(row and row.server_on),
        provider=row.provider if row else "smtp",
        host=row.host if row else None,
        port=row.port if row else None,
        security=row.security if row else None,
        username=row.username if row else None,
        password_set=bool(row and row.password_enc),
        from_email=row.from_email if row else None,
        daily_limit=row.daily_limit if row else None,
        last_test_at=row.last_test_at if row else None,
        last_test_ok=row.last_test_ok if row else None,
        last_error=row.last_error if row else None,
        from_name=row.from_name if row else None,
        reply_to=row.reply_to if row else None,
        brand_name=row.brand_name if row else None,
        logo_url=media_url(row.logo_file if row else None),
        logo_dark_url=media_url(row.logo_dark_file if row else None),
        support_email=row.support_email if row else None,
        address=row.address if row else None,
        website=row.website if row else None,
        app_store_url=row.app_store_url if row else None,
        play_store_url=row.play_store_url if row else None,
        footer_reason=row.footer_reason if row else None,
        view_text=row.view_text if row else None,
        unsubscribe_text=row.unsubscribe_text if row else None,
        hide_view_link=bool(row and row.hide_view_link),
        hide_reason=bool(row and row.hide_reason),
        main=mains,
        in_use=in_use,
    )


def _audit(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, **after: object) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="marketing_mail",
        entity_id=str(ctx.user.tenant_id),
        after=dict(after) or None,
    )


@router.get("", response_model=MarketingMailOut)
def get_marketing_mail(db: DbDep, ctx: ViewCtx) -> MarketingMailOut:
    return _out(db, ctx)


# ---------------------------------------------------------------- sending server


def _private_ok(db: DbDep, settings: SettingsDep, ctx: SessionContext) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    assert t is not None
    return mail.private_hosts_allowed(settings, t)


def _saved(row: MarketingMailSettings | None) -> MailSettings | None:
    """What _normalise needs to know about the saved server: its password and whose it is."""
    if row is None or not row.password_enc:
        return None
    return MailSettings(host=row.host, username=row.username, password_enc=row.password_enc)


@router.put("/server", response_model=MarketingMailOut)
def save_server(
    form: SettingsForm, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> MarketingMailOut:
    """Marketing's own server. `enabled` off keeps the details but sends through the main one."""
    row = _row(db, ctx)
    saved = _saved(row)
    conn = _normalise(form, saved)
    try:
        mail.check_host(conn.host, allow_private=_private_ok(db, settings, ctx))
    except mail.MailError as exc:
        raise _bad(str(exc)) from None
    row = row or _row(db, ctx, create=True)
    assert row is not None
    changed = (row.host, row.port, row.username) != (conn.host, conn.port, conn.username)
    row.server_on, row.provider = form.enabled, form.provider
    row.host, row.port, row.security, row.username = (
        conn.host, conn.port, conn.security, conn.username,
    )  # fmt: skip
    if form.password:
        row.password_enc = mail.crypto(settings).encrypt(conn.password or "")
    row.from_email = str(form.from_email)
    row.updated_by = ctx.user.id
    if changed or form.password:
        row.last_test_at = row.last_test_ok = row.last_error = None
    db.flush()
    sender = marketing_mail.sender(db, ctx.user.tenant_id)
    if sender is not None and sender.marketing:
        limits.clear(db, limits.key_of(sender))  # new details: campaigns waiting try them at once
    _audit(
        db,
        meta,
        ctx,
        "marketing_mail.server_saved",
        provider=row.provider,
        host=row.host,
        from_email=row.from_email,
        on=row.server_on,
    )
    return _out(db, ctx)


@router.delete("/server", response_model=MarketingMailOut)
def remove_server(db: DbDep, meta: MetaDep, ctx: ManageCtx) -> MarketingMailOut:
    """Forget marketing's own server: campaigns go through the main mail settings again."""
    row = _row(db, ctx)
    if row is not None:
        row.server_on = False
        row.provider = "smtp"
        row.host = row.port = row.security = row.username = row.password_enc = None
        row.from_email = None
        row.last_test_at = row.last_test_ok = row.last_error = None
        row.updated_by = ctx.user.id
        db.flush()
        _audit(db, meta, ctx, "marketing_mail.server_removed")
    return _out(db, ctx)


@router.post("/server/test", response_model=TestResult)
def test_server(form: SettingsForm, db: DbDep, settings: SettingsDep, ctx: ManageCtx) -> TestResult:
    """Connect and sign in with these settings (saved password used if none is entered)."""
    row = _row(db, ctx)
    saved = _saved(row)
    conn = _normalise(form, saved)
    if conn.password == "" and row is not None and row.password_enc:
        conn.password = mail.crypto(settings).decrypt(row.password_enc)
    try:
        mail.check_host(conn.host, allow_private=_private_ok(db, settings, ctx))
        mail.test_connection(conn)
        ok, error = True, None
    except mail.MailError as exc:
        ok, error = False, str(exc)
    if row is not None and (row.host, row.port) == (conn.host, conn.port):
        row.last_test_at, row.last_test_ok, row.last_error = utcnow(), ok, error
    return TestResult(ok=ok, error=error)


class DailyLimitForm(BaseModel):
    daily_limit: int | None = Field(default=None, ge=1, le=10_000_000)  # None: automatic


@router.put("/daily-limit", response_model=MarketingMailOut)
def save_daily_limit(
    form: DailyLimitForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> MarketingMailOut:
    """How many campaign emails may go out per 24 hours (services/campaign_limits)."""
    row = _row(db, ctx, create=True)
    assert row is not None
    row.daily_limit = form.daily_limit
    row.updated_by = ctx.user.id
    db.flush()
    _audit(db, meta, ctx, "marketing_mail.daily_limit_saved", daily_limit=form.daily_limit)
    return _out(db, ctx)


# ---------------------------------------------------------------- bounced emails


class BounceBoxOut(BaseModel):
    """The mailbox bounced campaign emails come back to (services/campaign_bounces)."""

    reading: bool
    # Who sends, so whose mailbox it is. own: this account; above: the account above, which can
    # switch it on; none: no mail server yet.
    mailbox: Literal["own", "above", "none"]
    from_email: str | None  # bounces come back to this address
    owner: str | None  # the account above, for "above"
    # The reading server that takes the sending user name and password, empty: it needs its own.
    same_login_host: str | None
    same_login: bool
    host: str | None
    port: int | None
    username: str | None
    password_set: bool
    last_check_at: datetime | None
    last_ok: bool | None
    last_error: str | None
    found: int  # bounced emails found so far


class BounceBoxForm(BaseModel):
    reading: bool = True
    same_login: bool = True
    host: str | None = Field(default=None, max_length=253)
    port: int | None = Field(default=None, ge=1, le=65535)
    username: str | None = Field(default=None, max_length=254)
    password: str | None = Field(default=None, max_length=500)


class BounceCheckOut(BaseModel):
    ok: bool
    error: str | None = None
    new: int = 0


def _bounce_out(db: DbDep, ctx: SessionContext) -> BounceBoxOut:
    tid = ctx.user.tenant_id
    sender = marketing_mail.sender(db, tid)
    own = sender is not None and sender.tenant_id == tid
    row = db.get(CampaignBounceBox, tid)
    above = db.get(Tenant, sender.tenant_id) if sender is not None and not own else None
    return BounceBoxOut(
        reading=bounces.is_reading(db, tid),
        mailbox="own" if own else ("above" if sender is not None else "none"),
        from_email=sender.from_email if sender else None,
        owner=above.name if above else None,
        same_login_host=bounces.same_login_host(sender) if own else None,
        same_login=row.same_login if row else True,
        host=row.host if row else None,
        port=row.port if row else None,
        username=row.username if row else None,
        password_set=bool(row and row.password_enc),
        last_check_at=row.last_check_at if row and own else None,
        last_ok=row.last_ok if row and own else None,
        last_error=row.last_error if row and own else None,
        found=row.found if row else 0,
    )


def _bounce_row(
    form: BounceBoxForm, db: DbDep, settings: SettingsDep, ctx: SessionContext
) -> CampaignBounceBox:
    """What the form asks for, on a row that isn't saved."""
    tid = ctx.user.tenant_id
    sender = bounces.own_sender(db, tid)
    if sender is None:
        raise _bad("Bounced emails go to the account whose mail server sends the campaigns.")
    if form.same_login:
        if bounces.same_login_host(sender) is None:
            raise _bad("The sending login can't be used here. Enter the mailbox's own login.")
        return CampaignBounceBox(tenant_id=tid, same_login=True)
    host, user = (form.host or "").strip().lower(), (form.username or "").strip()
    if not host or not user:
        raise _bad("Enter the mailbox's server and user name.")
    saved = db.get(CampaignBounceBox, tid)
    if form.password:
        # Google shows app passwords in groups of four.
        password = form.password.replace(" ", "") if "gmail" in host else form.password
        password_enc = mail.crypto(settings).encrypt(password)
    elif saved is not None and saved.password_enc:
        # The saved password goes only to the server it was saved for.
        if (saved.host, saved.username) != (host, user):
            raise _bad("Enter the password again: the server or the user name has changed.")
        password_enc = saved.password_enc
    else:
        raise _bad("Enter the mailbox's password.")
    return CampaignBounceBox(
        tenant_id=tid, same_login=False, host=host, port=form.port or 993, username=user,
        password_enc=password_enc,
    )  # fmt: skip


@router.get("/bounces", response_model=BounceBoxOut)
def get_bounces(db: DbDep, ctx: ViewCtx) -> BounceBoxOut:
    return _bounce_out(db, ctx)


@router.put("/bounces", response_model=BounceBoxOut)
def save_bounces(
    form: BounceBoxForm, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: ManageCtx
) -> BounceBoxOut:
    """Read bounced emails from the mailbox campaigns are sent from, or stop reading it."""
    row = db.get(CampaignBounceBox, ctx.user.tenant_id)
    if form.reading:
        new = _bounce_row(form, db, settings, ctx)
        try:
            bounces.guard(db, settings, ctx.user.tenant_id, bounces.box_of(db, settings, new))
        except bounces.BoxError as exc:
            raise _bad(str(exc)) from None
        if row is None:
            row = CampaignBounceBox(tenant_id=ctx.user.tenant_id)
            db.add(row)
        row.same_login = new.same_login
        if not new.same_login:
            row.host, row.port, row.username, row.password_enc = (
                new.host, new.port, new.username, new.password_enc,
            )  # fmt: skip
        row.last_check_at = row.last_ok = row.last_error = None
    if row is not None:
        row.reading = form.reading
        row.updated_by = ctx.user.id
        db.flush()
        _audit(
            db, meta, ctx, "marketing_mail.bounces_saved",
            on=row.reading, same_login=row.same_login, host=row.host,
        )  # fmt: skip
    return _bounce_out(db, ctx)


@router.post("/bounces/test", response_model=BounceCheckOut)
def test_bounces(
    form: BounceBoxForm, db: DbDep, settings: SettingsDep, ctx: ManageCtx
) -> BounceCheckOut:
    """Sign in to the mailbox and open its inbox, without saving or reading anything."""
    try:
        box = bounces.box_of(db, settings, _bounce_row(form, db, settings, ctx))
        bounces.guard(db, settings, ctx.user.tenant_id, box)
        bounces.test_box(box)
    except bounces.BoxError as exc:
        return BounceCheckOut(ok=False, error=str(exc))
    return BounceCheckOut(ok=True)


@router.post("/bounces/check", response_model=BounceCheckOut)
def check_bounces(db: DbDep, settings: SettingsDep, ctx: ManageCtx) -> BounceCheckOut:
    """Look for bounced emails now instead of at the next round."""
    new = bounces.check(db, settings, ctx.user.tenant_id)
    row = db.get(CampaignBounceBox, ctx.user.tenant_id)
    if row is None or not row.reading:
        return BounceCheckOut(ok=False, error="Reading bounced emails is off.")
    return BounceCheckOut(ok=bool(row.last_ok), error=row.last_error, new=new)


# ---------------------------------------------------------------- sender and brand


class DetailsForm(BaseModel):
    """Empty values fall back to the main settings."""

    from_name: str | None = Field(default=None, max_length=100)
    reply_to: EmailStr | None = None
    brand_name: str | None = Field(default=None, max_length=100)
    support_email: EmailStr | None = None
    address: str | None = Field(default=None, max_length=300)
    website: str | None = Field(default=None, max_length=300)
    app_store_url: str | None = Field(default=None, max_length=500)
    play_store_url: str | None = Field(default=None, max_length=500)
    footer_reason: str | None = Field(default=None, max_length=300)
    view_text: str | None = Field(default=None, max_length=60)
    unsubscribe_text: str | None = Field(default=None, max_length=60)
    hide_view_link: bool = False  # the unsubscribe link can't be hidden
    hide_reason: bool = False  # leave out "You are receiving this email ..."


def _store_link(v: str | None, what: str) -> str | None:
    v = (v or "").strip() or None
    if v and not v.startswith(("http://", "https://")):
        v = "https://" + v
    if v and cr.safe_url(v) is None:
        raise _bad(f"The {what} link isn't a valid web address.")
    return v


@router.put("/details", response_model=MarketingMailOut)
def save_details(form: DetailsForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> MarketingMailOut:
    website = (form.website or "").strip() or None
    if website and not website.startswith(("http://", "https://")):
        website = "https://" + website
    if website and cr.safe_url(website) is None:
        raise _bad("The website isn't a valid web address.")
    app_store = _store_link(form.app_store_url, "App Store")
    play_store = _store_link(form.play_store_url, "Google Play")
    row = _row(db, ctx, create=True)
    assert row is not None

    def clean(v: object) -> str | None:
        return str(v).strip() or None if v is not None else None

    row.from_name = clean(form.from_name)
    row.reply_to = clean(form.reply_to)
    row.brand_name = clean(form.brand_name)
    row.support_email = clean(form.support_email)
    row.address = clean(form.address)
    row.website = website
    row.app_store_url = app_store
    row.play_store_url = play_store
    row.footer_reason = clean(form.footer_reason)
    row.view_text = clean(form.view_text)
    row.unsubscribe_text = clean(form.unsubscribe_text)
    row.hide_view_link = form.hide_view_link
    row.hide_reason = form.hide_reason
    row.updated_by = ctx.user.id
    db.flush()
    _audit(db, meta, ctx, "marketing_mail.details_saved", **form.model_dump(mode="json"))
    return _out(db, ctx)


@router.post("/logo/{kind}", response_model=MarketingMailOut)
def upload_logo(
    kind: Literal["light", "dark"],
    file: UploadFile,
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: ManageCtx,
) -> MarketingMailOut:
    """The logo campaign emails show on light (`light`) or dark (`dark`) backgrounds."""
    limit = settings.max_upload_bytes * 4  # an animated GIF logo is larger
    data = file.file.read(limit + 1)
    try:
        name = save_image(
            settings, data, allow_ico=False, max_bytes=limit, allow_gif=True, allow_svg=True
        )
    except MediaError as exc:
        raise _bad(str(exc)) from None
    row = _row(db, ctx, create=True)
    assert row is not None
    setattr(row, LOGO_FIELDS[kind], name)
    row.updated_by = ctx.user.id
    db.flush()
    _audit(db, meta, ctx, "marketing_mail.logo_saved", kind=kind)
    return _out(db, ctx)


@router.delete("/logo/{kind}", response_model=MarketingMailOut)
def remove_logo(
    kind: Literal["light", "dark"], db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> MarketingMailOut:
    """Back to the Branding logo (the file stays: sent emails may still show it)."""
    row = _row(db, ctx)
    if row is not None and getattr(row, LOGO_FIELDS[kind]):
        setattr(row, LOGO_FIELDS[kind], None)
        row.updated_by = ctx.user.id
        db.flush()
        _audit(db, meta, ctx, "marketing_mail.logo_removed", kind=kind)
    return _out(db, ctx)


# ---------------------------------------------------------------- test email


class TestSendIn(BaseModel):
    to: EmailStr | None = None  # default: the signed-in user


def _test_design(footer: str) -> cr.Design:
    return cr.Design.model_validate(
        {
            "blocks": [
                {"id": "l", "type": "header", "props": {"logo_theme": "light"}},
                {
                    "id": "d",
                    "type": "header",
                    "props": {"logo_theme": "dark", "background": "#0F172A"},
                },
                {"id": "h", "type": "heading", "props": {"text": "Your marketing mail works"}},
                {
                    "id": "t",
                    "type": "text",
                    "props": {
                        "text": (
                            "This test came through the server your campaigns use, from"
                            " {{account_name}}. Above: your logo on a light and on a"
                            " dark background."
                        )
                    },
                },
                {
                    "id": "f",
                    "type": "footer",
                    "props": {"text": footer},
                },
            ]
        }
    )


@router.post("/test-send", response_model=TestResult)
def test_send(
    body: TestSendIn, request: Request, db: DbDep, settings: SettingsDep, ctx: ManageCtx
) -> TestResult:
    """A short email through campaign mail settings: server, sender, both logos and footer."""
    tid = ctx.user.tenant_id
    sender = marketing_mail.sender(db, tid)
    if sender is None:
        return TestResult(ok=False, error=svc.NO_SERVER)
    base = str(request.base_url).rstrip("/")
    subject = "Test: marketing mail settings"
    name, _, support = svc.brand(db, tid)
    extra = svc.brand_values(db, tid)
    lines = [" · ".join(x for x in (name, extra["company_address"]) if x),
             " · ".join(x for x in (extra["website"], support) if x)]  # fmt: skip
    footer = "\n".join(x for x in lines if x)
    page = svc.preview_html(db, tid, _test_design(footer), subject, None, base=base)
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr((sender.from_name or name, sender.from_email))
    msg["To"] = str(body.to or ctx.user.email)
    if sender.reply_to:
        msg["Reply-To"] = sender.reply_to
    msg.set_content("This test came through the server your campaigns use.")
    pictures.add_html(msg, settings, page, base)
    try:
        mail.send_message(sender.connection(settings), msg)
    except mail.MailError as exc:
        return TestResult(ok=False, error=str(exc))
    return TestResult(ok=True)
