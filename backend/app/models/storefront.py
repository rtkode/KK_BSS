"""Storefronts: the customer shop each partner, sub-partner or reseller can run.

A shop's look comes from a **template**: a built web site (HTML, scripts, styles, pictures)
uploaded as a zip by the platform's admins, with a `storefront.json` manifest that names it,
gives it a version and lists the settings it accepts (headline, FAQ, contact details ...).
Templates are kept as versions; a shop stays on the version it was given until someone moves it
to a newer one, so a fix to a template never changes a live shop by surprise.

Each account has at most one shop (`Storefront`): the template version it uses, the values for
that template's settings, its own address (a custom domain, else a sub-domain of STORE_DOMAIN,
else `/s/<short name>` on the platform's address) and whether it is open. Prices always come from
the account's catalogues on sale; the template only decides how they look.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, Boolean, ForeignKey, Integer, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id


class StorefrontTemplate(TimestampMixin, Base):
    __tablename__ = "storefront_templates"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # From the manifest: a short name that stays the same across versions ("emosim").
    key: Mapped[str] = mapped_column(String(40), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(80), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Offered to partners. A template taken off keeps working for the shops already using it.
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)

    versions: Mapped[list[StorefrontTemplateVersion]] = relationship(
        back_populates="template", cascade="all, delete-orphan", lazy="selectin",
        order_by="StorefrontTemplateVersion.created_at.desc()",
    )  # fmt: skip

    @property
    def latest(self) -> StorefrontTemplateVersion | None:
        return self.versions[0] if self.versions else None


class StorefrontTemplateVersion(Base):
    __tablename__ = "storefront_template_versions"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    template_id: Mapped[str] = mapped_column(
        SupplierId, ForeignKey("storefront_templates.id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    version: Mapped[str] = mapped_column(String(20), nullable=False)
    # The manifest as uploaded (settings, entry page, preview picture ...).
    manifest: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    files: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    template: Mapped[StorefrontTemplate] = relationship(back_populates="versions")


class Storefront(Base):
    __tablename__ = "storefronts"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    template_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("storefront_templates.id", ondelete="RESTRICT"), nullable=True
    )
    version_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("storefront_template_versions.id", ondelete="RESTRICT"),
        nullable=True,
    )  # fmt: skip
    # The shop's name for customers (None: the account's name).
    display_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Values for the template's settings, by key. Keys a later version drops are kept but unused.
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # The shop's own domain (shop.acme.com); separate from the sign-in page's domain.
    domain: Mapped[str | None] = mapped_column(String(253), nullable=True, unique=True)
    # The last "Check" of that domain (services/shop_domains.py): not_set, waiting (DNS not
    # pointing here yet), pointing (DNS right, the server doesn't answer for it) or connected.
    domain_status: Mapped[str | None] = mapped_column(String(20), nullable=True)
    domain_checked_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    domain_connected_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # The shop's own logo and browser-tab icon (media files). None: the account's branding.
    logo_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    favicon_file: Mapped[str | None] = mapped_column(String(100), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    opened_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # The builder (templates with a "builder" section, see services/storefront_builder.py):
    # what customers see, the partner's unpublished draft, and the pictures uploaded for it.
    layout: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    layout_draft: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    layout_assets: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    layout_published_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    layout_published_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    # The account's chat widget on the shop's pages (services/storefronts.chat_bot): on/off, and
    # which of its chatbots (None: its first live one).
    chat_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    chat_bot_id: Mapped[str | None] = mapped_column(
        SupplierId, ForeignKey("service_bots.id", ondelete="SET NULL"), nullable=True
    )

    # The front end the shop runs on: "static" (its template, served by the API) or "nextjs"
    # (the shared Next.js storefront server renders the pages; see services/storefront_next.py).
    framework: Mapped[str] = mapped_column(
        String(10), nullable=False, default="static", server_default="static"
    )

    template: Mapped[StorefrontTemplate | None] = relationship(lazy="joined")
    version: Mapped[StorefrontTemplateVersion | None] = relationship(lazy="joined")


class StorefrontLayout(Base):
    """A published builder layout, kept so a partner can go back to it (the newest 20)."""

    __tablename__ = "storefront_layouts"

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("storefronts.tenant_id", ondelete="CASCADE"), nullable=False,
        index=True,
    )  # fmt: skip
    layout: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    blocks: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
