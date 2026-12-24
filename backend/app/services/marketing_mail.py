"""Marketing's own mail settings, falling back to the account's main settings.

Campaign emails (sends, test sends, previews, the web view) read everything here:

- the sending server: marketing's own server when it is switched on and complete, else the
  account's main sender (Settings > Email, itself inherited from the account above);
- From name and Reply-To: marketing's, else the main server's (when it is the account's own);
- the brand: name, light and dark logos, support email, postal address and website, each
  marketing's own when filled in, else the account's Branding.

Only the account's own marketing settings count: an account below never uses the marketing
brand of the account above it (it would mail its customers under someone else's name).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import Branding, MailSettings, Tenant
from app.models.campaign import MarketingMailSettings
from app.services import mail


@dataclass
class Sender:
    """The server campaign mail goes through and the address it is sent from."""

    tenant_id: uuid.UUID  # the account whose server it is
    marketing: bool  # True: marketing's own server; False: the main mail settings
    host: str
    port: int
    security: str
    username: str | None
    password_enc: str | None
    from_email: str
    from_name: str | None
    reply_to: str | None

    def connection(self, settings: Settings) -> mail.Connection:
        password = mail.crypto(settings).decrypt(self.password_enc) if self.password_enc else None
        return mail.Connection(self.host, self.port, self.security, self.username, password)


@dataclass
class Brand:
    name: str
    logo_file: str | None
    logo_dark_file: str | None
    support_email: str
    address: str
    website: str
    app_store_url: str = ""
    play_store_url: str = ""
    footer_reason: str = ""
    view_text: str = ""
    unsubscribe_text: str = ""
    hide_view_link: bool = False
    hide_reason: bool = False


def own(db: Session, tenant_id: uuid.UUID) -> MarketingMailSettings | None:
    return db.get(MarketingMailSettings, tenant_id)


def server_ready(row: MarketingMailSettings | None) -> bool:
    return bool(row and row.server_on and row.host and row.port and row.from_email)


def main_sender(db: Session, tenant_id: uuid.UUID) -> MailSettings | None:
    return mail.sender_for(db, tenant_id)


def sender(db: Session, tenant_id: uuid.UUID) -> Sender | None:
    """Where campaign mail of the account goes out, None when no server is set up anywhere."""
    row = own(db, tenant_id)
    if row is not None and server_ready(row):
        return Sender(
            tenant_id=tenant_id,
            marketing=True,
            host=row.host or "",
            port=int(row.port or 587),
            security=row.security or "starttls",
            username=row.username,
            password_enc=row.password_enc,
            from_email=row.from_email or "",
            from_name=row.from_name,
            reply_to=row.reply_to,
        )
    main = main_sender(db, tenant_id)
    if main is None:
        return None
    # The main server's From name only when it is the account's own (an inherited server's
    # name is the account above's).
    main_own = main.tenant_id == tenant_id
    return Sender(
        tenant_id=main.tenant_id,
        marketing=False,
        host=main.host,
        port=main.port,
        security=main.security,
        username=main.username,
        password_enc=main.password_enc,
        from_email=main.from_email,
        from_name=(row.from_name if row else None) or (main.from_name if main_own else None),
        reply_to=(row.reply_to if row else None) or main.reply_to,
    )


def brand(db: Session, tenant_id: uuid.UUID) -> Brand:
    row = own(db, tenant_id)
    b = db.get(Branding, tenant_id)
    tenant = db.get(Tenant, tenant_id)

    def mine(field: str) -> str | None:
        v = getattr(row, field, None) if row is not None else None
        return (v or "").strip() or None

    main_name = (b.platform_name if b else None) or (tenant.name if tenant else "") or ""
    return Brand(
        name=mine("brand_name") or main_name,
        logo_file=mine("logo_file") or (b.logo_file if b else None),
        logo_dark_file=mine("logo_dark_file") or (b.logo_dark_file if b else None),
        support_email=mine("support_email") or (b.support_email if b else None) or "",
        address=mine("address") or "",
        website=mine("website") or "",
        app_store_url=mine("app_store_url") or "",
        play_store_url=mine("play_store_url") or "",
        footer_reason=mine("footer_reason") or "",
        view_text=mine("view_text") or "",
        unsubscribe_text=mine("unsubscribe_text") or "",
        hide_view_link=bool(row is not None and row.hide_view_link),
        hide_reason=bool(row is not None and row.hide_reason),
    )
