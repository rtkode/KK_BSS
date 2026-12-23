"""Sending email: which account's mail server to use, building the message, SMTP, the log.

Resolution for an email to someone in account A:
- mail server: A's own settings if switched on, otherwise the nearest account above A with
  settings switched on (usually the platform's);
- design and wording: A's own if customised, otherwise the nearest above, otherwise defaults;
- language: the recipient's own language, else their account's default (see core/i18n). Each
  language has its own wording; switching a message off applies to every language;
- branding (name, logo, colours, support email): always A's own, so white-label partners'
  customers see the partner, even when the mail goes out through the platform's server.
"""

from __future__ import annotations

import base64
import io
import ipaddress
import logging
import smtplib
import socket
import ssl
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from email.message import EmailMessage, MIMEPart
from email.utils import formataddr, formatdate, make_msgid
from pathlib import Path
from urllib.parse import urlsplit

import segno
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.core.database import Database
from app.core.i18n import DEFAULT_LANGUAGE, account_language, section, user_language
from app.models import (
    Branding,
    MailLayout,
    MailLog,
    MailSettings,
    MailTemplate,
    Role,
    RolePermission,
    Tenant,
    TenantType,
    User,
    UserRole,
    UserStatus,
)
from app.models.base import utcnow
from app.services import campaign_copy as copying
from app.services import login_portal
from app.services.mail_render import (
    LOCALIZED_LAYOUT_FIELDS,
    TEMPLATE_BY_KEY,
    BrandInfo,
    Layout,
    TemplateDef,
    fill_plain,
    has_code_box,
    render,
)
from app.services.media import CONTENT_TYPES, media_path, picture_base
from app.services.tenancy import ancestor_ids

log = logging.getLogger(__name__)

GMAIL = {"host": "smtp.gmail.com", "port": 587, "security": "starttls"}
TIMEOUT = 15
COPY_ICON = copying.IconSpec(c="6B7280")
LOCK_PNG = Path(__file__).resolve().parent.parent / "data" / "mail_lock.png"


class MailError(RuntimeError):
    pass


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "mail")


def chain(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID]:
    """The account itself, then each account above it, nearest first."""
    return [tenant_id, *ancestor_ids(db, tenant_id)]


def sender_for(db: Session, tenant_id: uuid.UUID) -> MailSettings | None:
    for tid in chain(db, tenant_id):
        row = db.get(MailSettings, tid)
        if row is not None and row.enabled:
            return row
    return None


def layout_for(db: Session, tenant_id: uuid.UUID) -> tuple[Layout, uuid.UUID | None]:
    for tid in chain(db, tenant_id):
        row = db.get(MailLayout, tid)
        if row is not None:
            return Layout.model_validate(row.layout), tid
    return Layout(), None


@dataclass
class Wording:
    enabled: bool
    subject: str
    body: str
    button_label: str | None
    owner: uuid.UUID | None  # account whose custom wording this is; None = default


def default_wording(key: str, language: str = DEFAULT_LANGUAGE) -> tuple[str, str, str | None]:
    """Built-in subject, body and button label in a language (English where it has none)."""
    spec = TEMPLATE_BY_KEY[key]
    tr = section(language, "mail", "templates", key)
    button = tr.get("button_label", spec.button_label) if spec.button_label else None
    return tr.get("subject", spec.subject), tr.get("body", spec.body), button


def wording_for(
    db: Session, tenant_id: uuid.UUID, key: str, language: str = DEFAULT_LANGUAGE
) -> Wording:
    """The nearest account with wording for this message decides whether it is on; its text in
    this language is used if it has one, otherwise the built-in text in this language."""
    for tid in chain(db, tenant_id):
        rows = {
            r.language: r
            for r in db.scalars(
                select(MailTemplate).where(MailTemplate.tenant_id == tid, MailTemplate.key == key)
            )
        }
        if not rows:
            continue
        enabled = all(r.enabled for r in rows.values())
        row = rows.get(language)
        if row is not None:
            return Wording(enabled, row.subject, row.body, row.button_label, tid)
        return Wording(enabled, *default_wording(key, language), None)
    return Wording(True, *default_wording(key, language), None)


def localize_layout(layout: Layout, language: str) -> Layout:
    """Footer texts still at their English default read in the recipient's language."""
    tr = section(language, "mail", "layout")
    defaults = Layout()
    changes = {
        f: tr[f]
        for f in LOCALIZED_LAYOUT_FIELDS
        if f in tr and getattr(layout, f) == getattr(defaults, f)
    }
    return layout.model_copy(update=changes) if changes else layout


def recipient_language(db: Session, tenant_id: uuid.UUID, email: str) -> str:
    user = db.scalar(select(User).where(User.email == email, User.login_user_id.is_(None)))
    return user_language(db, user) if user is not None else account_language(db, tenant_id)


def brand_for(db: Session, tenant_id: uuid.UUID, *, logo_src: str | None) -> BrandInfo:
    b = db.get(Branding, tenant_id)
    if b is None:
        tenant = db.get(Tenant, tenant_id)
        return BrandInfo(tenant.name if tenant else "", "#2563EB", "#0F172A", None, None)
    return BrandInfo(
        b.platform_name,
        b.primary_color,
        b.accent_color,
        b.support_email,
        logo_src if b.logo_file else None,
    )


def base_url(db: Session, settings: Settings, tenant_id: uuid.UUID, fallback: str) -> str:
    """Where the account's people reach the web app (their sign-in page's site)."""
    page = login_portal.portal_for_tenant(db, tenant_id)
    return login_portal.site_url(settings, page, fallback)


def common_values(
    db: Session, settings: Settings, tenant_id: uuid.UUID, fallback_url: str
) -> dict[str, str]:
    brand = brand_for(db, tenant_id, logo_src=None)
    tenant = db.get(Tenant, tenant_id)
    page = login_portal.portal_for_tenant(db, tenant_id)
    url = login_portal.site_url(settings, page, fallback_url)
    return {
        "platform_name": brand.platform_name,
        "support_email": brand.support_email or "",
        "account_name": tenant.name if tenant else "",
        "login_url": login_portal.login_url(settings, page, fallback_url),
        "api_url": f"{url}/api-keys",
        "wallet_url": f"{url}/wallets",
        "year": str(utcnow().year),
    }


@dataclass
class Rendered:
    subject: str
    html: str
    text: str
    logo: tuple[bytes, str] | None  # bytes and image subtype for the inline logo
    qr: bytes | None = None  # the eSIM QR code (PNG), inline as cid:qr
    lock: bytes | None = None  # the lock picture over a code email (PNG), inline as cid:lock
    copy: bytes | None = None  # the copy icon beside a one-time code (PNG), inline as cid:copy


def render_for(
    db: Session,
    settings: Settings,
    *,
    tenant_id: uuid.UUID,
    key: str,
    values: dict[str, str],
    logo_url: str | None = None,
    layout: Layout | None = None,
    wording: Wording | None = None,
    language: str = DEFAULT_LANGUAGE,
) -> Rendered:
    """Render one message for an account. logo_url: for previews; otherwise an inline image."""
    spec: TemplateDef = TEMPLATE_BY_KEY[key]
    layout = localize_layout(layout or layout_for(db, tenant_id)[0], language)
    wording = wording or wording_for(db, tenant_id, key, language)
    b = db.get(Branding, tenant_id)
    site = picture_base(base_url(db, settings, tenant_id, ""), settings.public_base_url)
    logo: tuple[bytes, str] | None = None
    logo_src = logo_url
    if logo_url is None and b is not None and b.logo_file:
        hosted = hosted_media_url(settings, b.logo_file, site)
        path = media_path(settings, b.logo_file)
        if hosted is not None and path is not None:
            # Linked from the site, so mail apps show it in the message and never list it as
            # an attachment.
            logo_src = hosted
        elif path is not None:
            # The app has no public address (a computer): carry it inside the message instead.
            logo = (path.read_bytes(), CONTENT_TYPES[path.suffix.lstrip(".")].split("/")[1])
            logo_src = "cid:logo"
    brand = brand_for(db, tenant_id, logo_src=logo_src)
    button_url = values.get(spec.button_url) if spec.button_url else None
    qr: bytes | None = None
    qr_src: str | None = None
    if "qr_code" in spec.variables and values.get("activation_code"):
        qr = qr_png(values["activation_code"])
        # Previews show the picture inline; a sent email carries it as an attachment.
        qr_src = ("data:image/png;base64," + base64.b64encode(qr).decode()
                  if logo_url is not None else "cid:qr")  # fmt: skip
    lock: bytes | None = None
    lock_src: str | None = None
    if has_code_box(wording.body):
        lock = LOCK_PNG.read_bytes()
        lock_src = ("data:image/png;base64," + base64.b64encode(lock).decode()
                    if logo_url is not None
                    else f"{site}/api/v1/c/b/mail/lock.png" if site else "cid:lock")  # fmt: skip
    copy: tuple[str, str, str] | None = None
    icon: bytes | None = None
    code_site = site or _this_computer(values.get("login_url", ""))
    link = copying.one_time_link(code_site or "", values.get("code", ""), language)
    if lock is not None and link:
        icon = copying.render(COPY_ICON)
        if logo_url is not None:  # a preview
            icon_src = "data:image/png;base64," + base64.b64encode(icon).decode()
        else:
            icon_src = f"{site}/api/v1/c/k.png?c={COPY_ICON.c}" if site else "cid:copy"
        label = str(section(language, "campaigns").get("copy") or "Copy code")
        copy = (icon_src, link, label)
    subject, html_body, text = render(
        layout,
        brand,
        subject=wording.subject,
        body=wording.body,
        button_label=wording.button_label,
        button_url=button_url,
        values=values,
        qr_src=qr_src,
        lock_src=lock_src,
        copy=copy,
    )
    return Rendered(subject, html_body, text, logo, qr, lock, icon)


def _this_computer(url: str) -> str | None:
    """The site of an address on this computer, else None. The address can come from the request
    (its Host header), and a link that carries a secret code must never go to a site a stranger
    named, so only the configured sites and this computer are used for it."""
    parts = urlsplit(url)
    if parts.scheme in ("http", "https") and parts.hostname in ("localhost", "127.0.0.1"):
        return f"{parts.scheme}://{parts.netloc}"
    return None


def hosted_media_url(settings: Settings, name: str, site: str | None = None) -> str | None:
    """The public address of an uploaded picture, for linking from emails (shown in the message,
    never listed as an attachment); None when the app has no public address mail apps could load
    it from (running on a computer). https wins over http."""
    base = picture_base(site, settings.public_base_url)
    return f"{base}/api/v1/media/{name}" if base else None


def qr_png(data: str) -> bytes:
    """A QR code picture for an eSIM activation code (LPA:1$...)."""
    buf = io.BytesIO()
    segno.make(data, error="m").save(buf, kind="png", scale=8, border=2)
    return buf.getvalue()


def build_message(
    sender: MailSettings, from_name: str, to: str, rendered: Rendered
) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = rendered.subject
    msg["From"] = formataddr((from_name, sender.from_email))
    msg["To"] = to
    if sender.reply_to:
        msg["Reply-To"] = sender.reply_to
    msg["Date"] = formatdate(localtime=False)
    msg["Message-ID"] = make_msgid(domain=sender.from_email.rsplit("@", 1)[-1])
    msg["Auto-Submitted"] = "auto-generated"
    msg["X-Auto-Response-Suppress"] = "All"
    msg.set_content(rendered.text)
    msg.add_alternative(rendered.html, subtype="html")
    # Pictures go in only when the message shows them: a picture the HTML never uses is listed
    # as an attachment by mail apps. The logo has no file name, so Gmail and others show it in
    # the message instead of offering logo.png as a file.
    if rendered.logo is not None and "cid:logo" in rendered.html:
        data, subtype = rendered.logo
        html_part = msg.get_body(preferencelist=("html",))
        assert isinstance(html_part, MIMEPart)
        html_part.add_related(data, maintype="image", subtype=subtype, cid="<logo>",
                              disposition="inline")  # fmt: skip
    if rendered.qr is not None and "cid:qr" in rendered.html:
        html_part = msg.get_body(preferencelist=("html",))
        assert isinstance(html_part, MIMEPart)
        html_part.add_related(rendered.qr, maintype="image", subtype="png", cid="<qr>",
                              filename="esim-qr-code.png")  # fmt: skip
    if rendered.lock is not None and "cid:lock" in rendered.html:
        html_part = msg.get_body(preferencelist=("html",))
        assert isinstance(html_part, MIMEPart)
        html_part.add_related(rendered.lock, maintype="image", subtype="png", cid="<lock>")
    if rendered.copy is not None and "cid:copy" in rendered.html:
        html_part = msg.get_body(preferencelist=("html",))
        assert isinstance(html_part, MIMEPart)
        html_part.add_related(rendered.copy, maintype="image", subtype="png", cid="<copy>",
                              disposition="inline")  # fmt: skip
    return msg


def check_host(host: str, *, allow_private: bool) -> None:
    """Refuse servers on private or local addresses unless allowed (SSRF protection)."""
    if allow_private:
        return
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        raise MailError(f"Can't find the server {host}.") from None
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            raise MailError("Mail servers on private or local network addresses aren't allowed.")


def private_hosts_allowed(settings: Settings, owner: Tenant) -> bool:
    return owner.type is TenantType.PLATFORM or settings.mail_allow_private_hosts_for_partners


@dataclass
class Connection:
    host: str
    port: int
    security: str
    username: str | None
    password: str | None


def connection(settings: Settings, row: MailSettings) -> Connection:
    password = crypto(settings).decrypt(row.password_enc) if row.password_enc else None
    return Connection(row.host, row.port, row.security, row.username, password)


def _friendly(exc: Exception, conn: Connection) -> str:
    if isinstance(exc, smtplib.SMTPAuthenticationError):
        hint = (
            " For Gmail, use an app password (Google account > Security > App passwords),"
            " not your normal password."
            if "gmail" in conn.host
            else ""
        )
        return "The server refused the user name or password." + hint
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return "The server refused the recipient address."
    if isinstance(exc, smtplib.SMTPSenderRefused):
        return "The server refused the From address. It must be allowed for this account."
    if isinstance(exc, ssl.SSLError):
        return (
            "Secure connection failed. Check the port and security setting"
            " (587 = STARTTLS, 465 = SSL)."
        )
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return "The server didn't answer in time. Check the host, port and firewall."
    if isinstance(exc, ConnectionRefusedError):
        return "The server refused the connection. Check the host and port."
    msg = str(exc)
    if conn.password:
        msg = msg.replace(conn.password, "***")
    return msg[:300] or type(exc).__name__


def open_smtp(conn: Connection) -> smtplib.SMTP:
    context = ssl.create_default_context()
    smtp: smtplib.SMTP
    if conn.security == "ssl":
        smtp = smtplib.SMTP_SSL(conn.host, conn.port, timeout=TIMEOUT, context=context)
    else:
        smtp = smtplib.SMTP(conn.host, conn.port, timeout=TIMEOUT)
        smtp.ehlo()
        if conn.security == "starttls":
            smtp.starttls(context=context)
            smtp.ehlo()
    if conn.username:
        smtp.login(conn.username, conn.password or "")
    return smtp


def test_connection(conn: Connection) -> None:
    try:
        smtp = open_smtp(conn)
        smtp.noop()
        smtp.quit()
    except Exception as exc:
        raise MailError(_friendly(exc, conn)) from None


def send_message(conn: Connection, msg: EmailMessage) -> None:
    try:
        smtp = open_smtp(conn)
        try:
            smtp.send_message(msg)
        finally:
            smtp.quit()
    except Exception as exc:
        raise MailError(_friendly(exc, conn)) from None


# ---------------------------------------------------------------- automated messages


@dataclass
class Outgoing:
    """A fully prepared email, sent after the request (so the response isn't delayed)."""

    tenant_id: uuid.UUID
    sender_tenant_id: uuid.UUID | None
    key: str
    to: str
    subject: str  # for the mail log, codes and passwords left out (the message has them)
    message: EmailMessage | None
    conn: Connection | None
    skip_reason: str | None
    failed: bool = False  # skip_reason is an error, not a choice (logged as failed)


# What opens an account, an eSIM or a license: never kept in the mail log, which staff can read.
SECRET_VALUES = {"code", "temporary_password", "activation_code", "matching_id", "activation_key"}


def _log_subject(subject: str, values: dict[str, str]) -> str:
    """The subject as the mail log keeps it: "•••••• is your sign-in code"."""
    hidden = {k: "••••••" for k in values if k in SECRET_VALUES or k.endswith("_url")}
    return " ".join(fill_plain(subject, values | hidden).split())


def prepare(
    db: Session,
    settings: Settings,
    *,
    tenant_id: uuid.UUID,
    key: str,
    to: str,
    values: dict[str, str],
    fallback_url: str,
    language: str | None = None,
) -> Outgoing:
    """language: None picks the recipient's (or, for an unknown address, the account's)."""
    language = language or recipient_language(db, tenant_id, to)
    wording = wording_for(db, tenant_id, key, language)
    all_values = {**common_values(db, settings, tenant_id, fallback_url), **values, "email": to}
    rendered = render_for(
        db, settings, tenant_id=tenant_id, key=key, values=all_values, wording=wording,
        language=language,
    )  # fmt: skip
    logged = _log_subject(wording.subject, all_values)
    sender = sender_for(db, tenant_id)
    if not wording.enabled:
        return Outgoing(tenant_id, None, key, to, logged, None, None, "message is off")
    if sender is None:
        return Outgoing(tenant_id, None, key, to, logged, None, None, "no mail server")
    from_name = (
        all_values["platform_name"]
        if sender.tenant_id != tenant_id
        else (sender.from_name or all_values["platform_name"])
    )
    msg = build_message(sender, from_name, to, rendered)
    return Outgoing(
        tenant_id,
        sender.tenant_id,
        key,
        to,
        logged,
        msg,
        connection(settings, sender),
        None,
    )


def deliver(database: Database, out: Outgoing) -> None:
    """Send (or skip) and write the log row. Never raises: runs after the response."""
    status, error = ("failed" if out.failed else "skipped"), out.skip_reason
    if out.message is not None and out.conn is not None:
        try:
            send_message(out.conn, out.message)
            status, error = "sent", None
        except MailError as exc:
            status, error = "failed", str(exc)
            log.warning("Email %s to %s failed: %s", out.key, out.to, exc)
    try:
        with database.session() as db:
            db.add(
                MailLog(
                    tenant_id=out.tenant_id,
                    sender_tenant_id=out.sender_tenant_id,
                    template_key=out.key,
                    to_email=out.to,
                    subject=out.subject[:200],
                    status=status,
                    error=(error or None) and error[:500],
                )
            )
            db.commit()
    except Exception:
        log.exception("Could not write the mail log")


Schedule = Callable[..., None]


def notify(
    db: Session,
    settings: Settings,
    database: Database,
    schedule: Schedule,
    *,
    tenant_id: uuid.UUID,
    key: str,
    recipients: list[tuple[str, str]],
    values: dict[str, str] | None = None,
    fallback_url: str,
) -> int:
    """Prepare one email per (email, name) recipient now; send them after the response.
    Returns how many will actually be sent (not skipped)."""
    queued = 0
    for email, name in recipients:
        try:
            out = prepare(
                db,
                settings,
                tenant_id=tenant_id,
                key=key,
                to=email,
                values={**(values or {}), "name": name},
                fallback_url=fallback_url,
            )
        except Exception as exc:
            log.exception("Could not prepare email %s", key)
            # Leave a trace in the mail log, so a message that never went out shows up there.
            schedule(
                deliver,
                database,
                Outgoing(
                    tenant_id,
                    None,
                    key,
                    email,
                    key,
                    None,
                    None,
                    f"could not prepare: {exc}"[:400],
                    failed=True,
                ),
            )
            continue
        schedule(deliver, database, out)
        queued += out.message is not None
    return queued


def tenant_recipients(
    db: Session, tenant_id: uuid.UUID, permission: str | None = None
) -> list[tuple[str, str]]:
    """Active users of an account (optionally only those holding a permission)."""
    stmt = select(User).where(User.tenant_id == tenant_id, User.status == UserStatus.ACTIVE)
    if permission:
        stmt = (
            stmt.join(UserRole, UserRole.user_id == User.id)
            .join(Role, Role.id == UserRole.role_id)
            .join(RolePermission, RolePermission.role_id == Role.id)
            .where(RolePermission.permission_key == permission)
            .distinct()
        )
    return [(u.email, u.full_name) for u in db.scalars(stmt.limit(200))]


def last_sent(db: Session, tenant_id: uuid.UUID) -> datetime | None:
    return db.scalar(
        select(MailLog.created_at)
        .where(MailLog.tenant_id == tenant_id, MailLog.status == "sent")
        .order_by(MailLog.id.desc())
        .limit(1)
    )
