"""Automation: monitoring agents that watch the account and its branch (module "automation").

Each **agent** (`services/automation.AGENTS`) looks after one area of the business (customer
onboarding, partners, SIM stock, supplier APIs, payments, ...) and runs a few **checks** (its
sub-tasks) on a schedule. An account that has the module runs its own agents over itself and
the accounts below it; the platform's also watch what only the platform has (suppliers, the
database).

- `AutomationAgentSetting`: an account's choices for one agent: on or off, how often it runs and
  its limits. No row: the agent's defaults.
- `AutomationRun`: one run of one agent, with what each check found and the agent's score. The
  report card and its trend are built from these.
- `AutomationIssue`: a problem a check found. The same problem (same dedupe key) stays one issue,
  counted, while it lasts; an issue the check no longer finds is closed by itself. People can
  acknowledge or resolve one by hand.
- `AutomationSettings`: who is emailed about new issues, and from which severity.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, BigInteger, Boolean, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, UTCDateTime, UUIDBin, utcnow
from app.models.supplier import SupplierId, new_id

ISSUE_STATUSES = ("open", "acknowledged", "resolved")
OPEN_ISSUE_STATUSES = ("open", "acknowledged")
SEVERITIES = ("info", "warning", "critical")


class AutomationAgentSetting(Base):
    __tablename__ = "automation_agent_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    agent_key: Mapped[str] = mapped_column(String(30), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    interval_minutes: Mapped[int] = mapped_column(Integer, nullable=False, default=15)
    # Limits by check key: {"failure_rate": {"on": true, "pct": 20, "min_calls": 5}, ...}
    params: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class AutomationSettings(Base):
    __tablename__ = "automation_settings"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    # The master switch: off stops every agent at once (each agent keeps its own setting).
    agents_on: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # Email the people who can see the agents (and any extra addresses) about new issues.
    email_on: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    email_min_severity: Mapped[str] = mapped_column(String(10), nullable=False, default="critical")
    extra_emails: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    updated_at: Mapped[datetime] = mapped_column(
        UTCDateTime, default=utcnow, onupdate=utcnow, nullable=False
    )
    updated_by: Mapped[str | None] = mapped_column(String(254), nullable=True)


class AutomationRun(Base):
    __tablename__ = "automation_runs"
    __table_args__ = (Index("ix_automation_runs_agent", "tenant_id", "agent_key", "started_at"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    agent_key: Mapped[str] = mapped_column(String(30), nullable=False)
    # schedule (the worker) or manual (someone pressed Run now)
    trigger: Mapped[str] = mapped_column(String(10), nullable=False, default="schedule")
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    duration_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # ok, warning, critical (worst check), error (the agent itself failed)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="ok")
    score: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    # Per check: {"key": {"status": "ok", "found": 0, "value": 12.5}}
    checks: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # The agent's figures for its card: {"customers_7d": 12, ...}
    stats: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)


class AutomationIssue(Base):
    __tablename__ = "automation_issues"
    __table_args__ = (
        Index("ix_automation_issues_tenant_status", "tenant_id", "status", "last_seen_at"),
        Index("ix_automation_issues_dedupe", "tenant_id", "dedupe_key", "status"),
    )

    id: Mapped[str] = mapped_column(SupplierId, primary_key=True, default=new_id)
    # The account whose agent raised it.
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False
    )
    agent_key: Mapped[str] = mapped_column(String(30), nullable=False)
    check_key: Mapped[str] = mapped_column(String(40), nullable=False)
    # The account it happened in (the account itself or one below it), if any.
    subject_tenant_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBin, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True, index=True
    )
    # What it is about, in words (a supplier's name, an order number, ...).
    subject: Mapped[str | None] = mapped_column(String(200), nullable=True)
    severity: Mapped[str] = mapped_column(String(10), nullable=False, default="warning")
    # English, for emails and the audit log; the app words it from check_key and data.
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    # Where to fix it in the app ("/customers?kyc=submitted").
    link: Mapped[str | None] = mapped_column(String(300), nullable=True)
    dedupe_key: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(14), nullable=False, default="open")
    # How many runs have found it.
    count: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    first_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    last_seen_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False, default=utcnow)
    acknowledged_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    acknowledged_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # A person's email, or None when the agent saw it was gone by itself.
    resolved_by: Mapped[str | None] = mapped_column(String(254), nullable=True)
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    emailed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
