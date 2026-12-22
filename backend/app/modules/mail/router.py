"""Mail settings: sending server (SMTP or Gmail app password), email design, message wording,
preview, test send and the sent-mail log. Per account, inherited from the account above."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select

from app.core import i18n
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.core.i18n import DEFAULT_LANGUAGE
from app.models import Branding, MailLayout, MailLog, MailSettings, MailTemplate, Tenant
from app.models.base import utcnow
from app.services import audit, mail
from app.services.mail_render import (
    FONTS,
    LAYOUT_VARIABLES,
    TEMPLATE_BY_KEY,
    TEMPLATES,
    Layout,
    sample_values,
    unknown_variables,
)

router = APIRouter(prefix="/mail", tags=["mail"])

Ctx = Annotated[SessionContext, Depends(require("mail.manage"))]
TenantQuery = Annotated[uuid.UUID | None, Query()]


def _bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [message])


def _owner_name(db: DbDep, tenant_id: uuid.UUID | None) -> str | None:
    if tenant_id is None:
        return None
    t = db.get(Tenant, tenant_id)
    return t.name if t else None


def _audit(db: DbDep, meta: MetaDep, ctx: SessionContext, tenant: Tenant, action: str,
           **after: object) -> None:  # fmt: skip
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=tenant.id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="mail",
        entity_id=str(tenant.id),
        after=dict(after) or None,
    )


# ---------------------------------------------------------------- sending server


class SettingsForm(BaseModel):
    enabled: bool = True
    provider: Literal["smtp", "gmail"] = "smtp"
    host: str | None = Field(default=None, max_length=253)
    port: int | None = Field(default=None, ge=1, le=65535)
    security: Literal["starttls", "ssl", "none"] | None = None
    username: str | None = Field(default=None, max_length=254)
    password: str | None = Field(default=None, max_length=256)  # None: keep the saved one
    from_email: EmailStr
    from_name: str | None = Field(default=None, max_length=100)
    reply_to: EmailStr | None = None


class SettingsOut(BaseModel):
    own: bool
    enabled: bool
    provider: str
    host: str | None
    port: int | None
    security: str | None
    username: str | None
    password_set: bool
    from_email: str | None
    from_name: str | None
    reply_to: str | None
    last_test_at: datetime | None
    last_test_ok: bool | None
    last_error: str | None
    effective_from: str | None
    effective_owner: str | None
    last_sent_at: datetime | None


class TestResult(BaseModel):
    ok: bool
    error: str | None = None


def _settings_out(db: DbDep, tenant: Tenant) -> SettingsOut:
    row = db.get(MailSettings, tenant.id)
    sender = mail.sender_for(db, tenant.id)
    return SettingsOut(
        own=row is not None,
        enabled=bool(row and row.enabled),
        provider=row.provider if row else "smtp",
        host=row.host if row else None,
        port=row.port if row else None,
        security=row.security if row else None,
        username=row.username if row else None,
        password_set=bool(row and row.password_enc),
        from_email=row.from_email if row else None,
        from_name=row.from_name if row else None,
        reply_to=row.reply_to if row else None,
        last_test_at=row.last_test_at if row else None,
        last_test_ok=row.last_test_ok if row else None,
        last_error=row.last_error if row else None,
        effective_from=sender.from_email if sender else None,
        effective_owner=_owner_name(db, sender.tenant_id) if sender else None,
        last_sent_at=mail.last_sent(db, tenant.id),
    )


def _normalise(form: SettingsForm, saved: MailSettings | None) -> mail.Connection:
    """Fill Gmail presets and the saved password; validate what's left."""
    username: str | None
    if form.provider == "gmail":
        host, port, security = mail.GMAIL["host"], 587, "starttls"
        username = (form.username or str(form.from_email)).strip()
    else:
        if not form.host or not form.port or not form.security:
            raise _bad("Enter the server host, port and security.")
        host, port, security = form.host.strip().lower(), form.port, form.security
        username = (form.username or "").strip() or None
    password = form.password
    if password is not None and form.provider == "gmail":
        password = password.replace(" ", "")  # Google shows app passwords in groups of four
    if password is None and saved is not None and saved.password_enc:
        # The saved password goes only to the server it was saved for: otherwise whoever may edit
        # these settings could read it by naming a server of their own.
        if (saved.host, saved.username) != (host, username):
            raise _bad("Enter the password again: the server or the user name has changed.")
        password = ""  # marker: use the saved one (filled by the caller)
    return mail.Connection(str(host), int(port), str(security), username, password)


@router.get("/settings", response_model=SettingsOut)
def get_settings_(db: DbDep, ctx: Ctx, tenant_id: TenantQuery = None) -> SettingsOut:
    return _settings_out(db, tenant_in_scope(db, ctx, tenant_id))


@router.put("/settings", response_model=SettingsOut)
def save_settings(
    form: SettingsForm, db: DbDep, settings: SettingsDep, meta: MetaDep, ctx: Ctx,
    tenant_id: TenantQuery = None,
) -> SettingsOut:  # fmt: skip
    tenant = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(MailSettings, tenant.id)
    conn = _normalise(form, row)
    try:
        mail.check_host(conn.host, allow_private=mail.private_hosts_allowed(settings, tenant))
    except mail.MailError as exc:
        raise _bad(str(exc)) from None
    if row is None:
        row = MailSettings(tenant_id=tenant.id, host=conn.host, from_email=str(form.from_email))
        db.add(row)
    changed_server = (row.host, row.port, row.username) != (conn.host, conn.port, conn.username)
    row.enabled, row.provider = form.enabled, form.provider
    row.host, row.port, row.security, row.username = (
        conn.host, conn.port, conn.security, conn.username,
    )  # fmt: skip
    if form.password:
        row.password_enc = mail.crypto(settings).encrypt(conn.password or "")
    row.from_email = str(form.from_email)
    row.from_name = (form.from_name or "").strip() or None
    row.reply_to = str(form.reply_to) if form.reply_to else None
    row.updated_by = ctx.user.id
    if changed_server or form.password:
        row.last_test_at = row.last_test_ok = row.last_error = None
    db.flush()
    _audit(db, meta, ctx, tenant, "mail.settings_saved", provider=row.provider, host=row.host,
           from_email=row.from_email, enabled=row.enabled)  # fmt: skip
    return _settings_out(db, tenant)


@router.delete("/settings", response_model=SettingsOut)
def remove_settings(
    db: DbDep, meta: MetaDep, ctx: Ctx, tenant_id: TenantQuery = None
) -> SettingsOut:
    """Stop using this account's own server; mail then goes through the account above."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(MailSettings, tenant.id)
    if row is not None:
        db.delete(row)
        db.flush()
        _audit(db, meta, ctx, tenant, "mail.settings_removed")
    return _settings_out(db, tenant)


@router.post("/settings/test", response_model=TestResult)
def test_settings(
    form: SettingsForm, db: DbDep, settings: SettingsDep, ctx: Ctx, tenant_id: TenantQuery = None
) -> TestResult:
    """Connect and sign in with these settings (saved password used if none is entered)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(MailSettings, tenant.id)
    conn = _normalise(form, row)
    if conn.password == "" and row is not None and row.password_enc:
        conn.password = mail.crypto(settings).decrypt(row.password_enc)
    try:
        mail.check_host(conn.host, allow_private=mail.private_hosts_allowed(settings, tenant))
        mail.test_connection(conn)
        ok, error = True, None
    except mail.MailError as exc:
        ok, error = False, str(exc)
    if row is not None and (row.host, row.port) == (conn.host, conn.port):
        row.last_test_at, row.last_test_ok, row.last_error = utcnow(), ok, error
    return TestResult(ok=ok, error=error)


class TestSendForm(BaseModel):
    to: EmailStr | None = None  # default: the signed-in user
    key: str = "test"  # any message, filled with sample values
    language: str | None = None  # default: the recipient's language


@router.post("/test-send", response_model=TestResult)
def test_send(
    form: TestSendForm, request: Request, db: DbDep, settings: SettingsDep, meta: MetaDep,
    ctx: Ctx, tenant_id: TenantQuery = None,
) -> TestResult:  # fmt: skip
    """Send a message now with the saved server, design and wording (sample values)."""
    _spec(form.key)
    tenant = tenant_in_scope(db, ctx, tenant_id)
    to = str(form.to) if form.to else ctx.user.email
    values = {"name": ctx.user.full_name}
    if form.key != "test":
        values = {**sample_values(form.key), **values, "account_name": tenant.name}
    out = mail.prepare(
        db, settings, tenant_id=tenant.id, key=form.key, to=to, values=values,
        fallback_url=str(request.base_url), language=_language(form.language, required=False),
    )  # fmt: skip
    if out.skip_reason == "message is off":
        return TestResult(ok=False, error="This message is switched off. Switch it on to test it.")
    if out.conn is None or out.message is None:
        return TestResult(ok=False, error="No mail server is set up for this account or above it.")
    owner = db.get(Tenant, out.sender_tenant_id) if out.sender_tenant_id else None
    try:
        mail.check_host(
            out.conn.host, allow_private=mail.private_hosts_allowed(settings, owner or tenant)
        )
        mail.send_message(out.conn, out.message)
        ok, error = True, None
    except mail.MailError as exc:
        ok, error = False, str(exc)
    db.add(MailLog(tenant_id=tenant.id, sender_tenant_id=out.sender_tenant_id,
                   template_key=form.key, to_email=to, subject=out.subject[:200],
                   status="sent" if ok else "failed", error=error))  # fmt: skip
    _audit(db, meta, ctx, tenant, "mail.test_sent", to=to, template=form.key, ok=ok)
    return TestResult(ok=ok, error=error)


# ---------------------------------------------------------------- design


class FontOption(BaseModel):
    key: str
    label: str


class LayoutOut(BaseModel):
    layout: Layout
    own: bool
    inherited_from: str | None
    fonts: list[FontOption]
    variables: list[str]


def _layout_out(db: DbDep, tenant: Tenant) -> LayoutOut:
    layout, owner = mail.layout_for(db, tenant.id)
    return LayoutOut(
        layout=layout,
        own=owner == tenant.id,
        inherited_from=_owner_name(db, owner) if owner and owner != tenant.id else None,
        fonts=[FontOption(key=k, label=v[0]) for k, v in FONTS.items()],
        variables=list(LAYOUT_VARIABLES),
    )


def _check_layout_text(layout: Layout) -> None:
    for text in (layout.footer_text, layout.below_footer_text, layout.header_text or ""):
        if bad := unknown_variables(text, LAYOUT_VARIABLES):
            raise _bad(f"Unknown variables: {', '.join(bad)}. Use: {', '.join(LAYOUT_VARIABLES)}.")


@router.get("/layout", response_model=LayoutOut)
def get_layout(db: DbDep, ctx: Ctx, tenant_id: TenantQuery = None) -> LayoutOut:
    return _layout_out(db, tenant_in_scope(db, ctx, tenant_id))


@router.put("/layout", response_model=LayoutOut)
def save_layout(
    layout: Layout, db: DbDep, meta: MetaDep, ctx: Ctx, tenant_id: TenantQuery = None
) -> LayoutOut:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    _check_layout_text(layout)
    row = db.get(MailLayout, tenant.id)
    if row is None:
        row = MailLayout(tenant_id=tenant.id, layout={})
        db.add(row)
    row.layout, row.updated_by = layout.model_dump(), ctx.user.id
    db.flush()
    _audit(db, meta, ctx, tenant, "mail.layout_saved")
    return _layout_out(db, tenant)


@router.delete("/layout", response_model=LayoutOut)
def reset_layout(db: DbDep, meta: MetaDep, ctx: Ctx, tenant_id: TenantQuery = None) -> LayoutOut:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(MailLayout, tenant.id)
    if row is not None:
        db.delete(row)
        db.flush()
        _audit(db, meta, ctx, tenant, "mail.layout_reset")
    return _layout_out(db, tenant)


# ---------------------------------------------------------------- messages


class TemplateOut(BaseModel):
    key: str
    language: str
    name: str
    description: str
    variables: list[str]
    enabled: bool
    subject: str
    body: str
    button_label: str | None
    has_button: bool
    customized: bool
    inherited_from: str | None
    default_subject: str
    default_body: str
    default_button_label: str | None


class TemplateForm(BaseModel):
    enabled: bool = True
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=10_000)
    button_label: str | None = Field(default=None, max_length=60)


def _language(code: str | None, *, required: bool = True) -> str | None:
    """A supported language code; None/blank gives English (or None when not required)."""
    if not code:
        return DEFAULT_LANGUAGE if required else None
    if not i18n.supported(code):
        raise _bad(f"Unknown language: {code}.")
    return code


LanguageQuery = Annotated[str | None, Query(max_length=10)]


def _template_out(db: DbDep, tenant: Tenant, key: str, language: str) -> TemplateOut:
    spec = TEMPLATE_BY_KEY[key]
    w = mail.wording_for(db, tenant.id, key, language)
    default_subject, default_body, default_button = mail.default_wording(key, language)
    return TemplateOut(
        key=key,
        language=language,
        name=spec.name,
        description=spec.description,
        variables=list(spec.variables),
        enabled=w.enabled or key == "test",
        subject=w.subject,
        body=w.body,
        button_label=w.button_label,
        has_button=spec.button_url is not None,
        customized=w.owner == tenant.id,
        inherited_from=_owner_name(db, w.owner) if w.owner and w.owner != tenant.id else None,
        default_subject=default_subject,
        default_body=default_body,
        default_button_label=default_button,
    )


def _spec(key: str) -> None:
    if key not in TEMPLATE_BY_KEY:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")


@router.get("/templates", response_model=list[TemplateOut])
def list_templates(
    db: DbDep, ctx: Ctx, tenant_id: TenantQuery = None, language: LanguageQuery = None
) -> list[TemplateOut]:
    """Every message's wording in one language (English when not given)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(language) or DEFAULT_LANGUAGE
    return [_template_out(db, tenant, t.key, lang) for t in TEMPLATES]


@router.put("/templates/{key}", response_model=TemplateOut)
def save_template(
    key: str, form: TemplateForm, db: DbDep, meta: MetaDep, ctx: Ctx,
    tenant_id: TenantQuery = None, language: LanguageQuery = None,
) -> TemplateOut:  # fmt: skip
    _spec(key)
    spec = TEMPLATE_BY_KEY[key]
    lang = _language(language) or DEFAULT_LANGUAGE
    tenant = tenant_in_scope(db, ctx, tenant_id)
    for text in (form.subject, form.body, form.button_label or ""):
        if bad := unknown_variables(text, spec.variables):
            raise _bad(f"Unknown variables: {', '.join(bad)}. Use: {', '.join(spec.variables)}.")
    row = db.get(MailTemplate, (tenant.id, key, lang))
    if row is None:
        row = MailTemplate(tenant_id=tenant.id, key=key, language=lang, subject="", body="")
        db.add(row)
    enabled = form.enabled or key == "test"
    row.subject, row.body = form.subject.strip(), form.body.strip()
    row.button_label = (form.button_label or "").strip() or None
    row.updated_by = ctx.user.id
    # On or off is one switch for the message, whatever the language.
    for other in db.scalars(
        select(MailTemplate).where(MailTemplate.tenant_id == tenant.id, MailTemplate.key == key)
    ):
        other.enabled = enabled
    row.enabled = enabled
    db.flush()
    _audit(db, meta, ctx, tenant, "mail.template_saved", template=key, language=lang,
           enabled=row.enabled)  # fmt: skip
    return _template_out(db, tenant, key, lang)


@router.delete("/templates/{key}", response_model=TemplateOut)
def reset_template(
    key: str, db: DbDep, meta: MetaDep, ctx: Ctx, tenant_id: TenantQuery = None,
    language: LanguageQuery = None,
) -> TemplateOut:  # fmt: skip
    _spec(key)
    lang = _language(language) or DEFAULT_LANGUAGE
    tenant = tenant_in_scope(db, ctx, tenant_id)
    row = db.get(MailTemplate, (tenant.id, key, lang))
    if row is not None:
        db.delete(row)
        db.flush()
        _audit(db, meta, ctx, tenant, "mail.template_reset", template=key, language=lang)
    return _template_out(db, tenant, key, lang)


# ---------------------------------------------------------------- preview and log


class PreviewForm(BaseModel):
    key: str = "welcome_user"
    language: str | None = None  # default: English
    layout: Layout | None = None  # unsaved design to preview
    subject: str | None = Field(default=None, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)
    button_label: str | None = Field(default=None, max_length=60)


class PreviewOut(BaseModel):
    subject: str
    html: str
    text: str


@router.post("/preview", response_model=PreviewOut)
def preview(
    form: PreviewForm, request: Request, db: DbDep, settings: SettingsDep, ctx: Ctx,
    tenant_id: TenantQuery = None,
) -> PreviewOut:  # fmt: skip
    """Render a message with sample values (and optionally unsaved design or wording)."""
    _spec(form.key)
    tenant = tenant_in_scope(db, ctx, tenant_id)
    lang = _language(form.language) or DEFAULT_LANGUAGE
    saved = mail.wording_for(db, tenant.id, form.key, lang)
    wording = mail.Wording(
        True,
        form.subject if form.subject is not None else saved.subject,
        form.body if form.body is not None else saved.body,
        form.button_label if form.subject is not None else saved.button_label,
        None,
    )
    b = db.get(Branding, tenant.id)
    values = {
        **mail.common_values(db, settings, tenant.id, str(request.base_url)),
        **sample_values(form.key),
        "account_name": tenant.name,
        "name": ctx.user.full_name,
        "email": ctx.user.email,
    }
    rendered = mail.render_for(
        db, settings, tenant_id=tenant.id, key=form.key, values=values,
        logo_url=f"/api/v1/media/{b.logo_file}" if b and b.logo_file else "",
        layout=form.layout, wording=wording, language=lang,
    )  # fmt: skip
    return PreviewOut(subject=rendered.subject, html=rendered.html, text=rendered.text)


class LogEntry(BaseModel):
    created_at: datetime
    template_key: str
    to_email: str
    subject: str
    status: str
    error: str | None


@router.get("/log", response_model=list[LogEntry])
def mail_log(
    db: DbDep, ctx: Ctx, tenant_id: TenantQuery = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[LogEntry]:  # fmt: skip
    tenant = tenant_in_scope(db, ctx, tenant_id)
    rows = db.scalars(
        select(MailLog)
        .where(MailLog.tenant_id == tenant.id)
        .order_by(MailLog.id.desc())
        .limit(limit)
    )
    return [
        LogEntry(created_at=r.created_at, template_key=r.template_key, to_email=r.to_email,
                 subject=r.subject, status=r.status, error=r.error)
        for r in rows
    ]  # fmt: skip
