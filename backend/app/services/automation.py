"""Automation: the monitoring agents (module "automation").

Every account with the module runs its own agents. An agent looks after one area of the business
and runs a few checks (its sub-tasks); each check looks at the account and, unless the module's
part "Watch accounts below" is off, every account below it. Agents that look at what only the
platform has (supplier APIs, the database) run for the platform alone.

A check returns findings. Each finding becomes an issue (`AutomationIssue`), one per problem
(dedupe key) for as long as the problem lasts: later runs count it and keep its severity up to
date, and once a run no longer finds it the issue closes by itself. People can acknowledge or
resolve issues by hand; a resolved problem that comes back is a new issue.

Each run is kept (`AutomationRun`) with the result of every check, the agent's figures for its
card and a score out of 100 (100, less 25 for a check with a critical finding, 10 for a warning,
3 for an info), so the report card can show a grade and a trend. Runs older than RUN_KEEP_DAYS
are removed.

The worker runs every TICK_S seconds: each agent that is due (its interval has passed since its
last run) runs, then new issues at or above the account's email level are emailed, one email
per account per round.
"""

from __future__ import annotations

import contextlib
import logging
import threading
import time
import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from datetime import time as dtime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, case, delete, func, or_, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.database import Database
from app.models import (
    ApiRequestLog,
    AutomationAgentSetting,
    AutomationIssue,
    AutomationRun,
    AutomationSettings,
    Campaign,
    CampaignRecipient,
    CampaignTemplate,
    Customer,
    DbAlert,
    DbBackup,
    MailLog,
    PartnerRateCard,
    ServiceAlert,
    SimCard,
    SimEvent,
    SimStockLevel,
    Storefront,
    StoreOrder,
    Supplier,
    SupplierApiCall,
    SupplierConnection,
    SupportTicket,
    Tenant,
    TenantPaymentGateway,
    TenantStatus,
    TenantTree,
    TenantType,
    User,
    Wallet,
)
from app.models.automation import OPEN_ISSUE_STATUSES, SEVERITIES
from app.models.base import utcnow
from app.models.support import OPEN_STATUSES as TICKET_OPEN
from app.services import mail
from app.services.tenancy import visible_tenant_ids
from app.services.tenants import module_enabled

log = logging.getLogger("app.automation")
MODULE = "automation"
PART_NETWORK = "automation.network"
PART_ALERTS = "automation.alerts"
LOCK = "kkbss_automation"
TICK_S = 60
RUN_KEEP_DAYS = 30
LANES = ("customers", "partners", "operations")
PENALTY = {"critical": 25, "warning": 10, "info": 3}


def rank(severity: str) -> int:
    return {"info": 0, "warning": 1, "critical": 2}.get(severity, 1)


def grade(score: int) -> str:
    for limit, letter in ((90, "A"), (75, "B"), (60, "C"), (40, "D")):
        if score >= limit:
            return letter
    return "F"


# --- definitions ------------------------------------------------------------------------------


@dataclass
class Finding:
    key: str  # what makes it the same problem next time (with the agent and check)
    severity: str
    title: str  # English, for emails
    data: dict[str, Any] = field(default_factory=dict)
    subject_tenant_id: uuid.UUID | None = None
    subject: str | None = None
    link: str | None = None


@dataclass
class Ctx:
    db: Session
    tenant: Tenant
    scope: list[uuid.UUID]  # the account, and the accounts below it it watches
    names: dict[uuid.UUID, str]
    now: datetime
    # A report agent's settings (report_config): when it sends, for which day, to whom.
    report: dict[str, Any] = field(default_factory=dict)

    @property
    def is_platform(self) -> bool:
        return self.tenant.type is TenantType.PLATFORM

    @property
    def below(self) -> list[uuid.UUID]:
        return [t for t in self.scope if t != self.tenant.id]

    def name(self, tenant_id: uuid.UUID | None) -> str:
        return self.names.get(tenant_id, "?") if tenant_id else "?"


CheckFn = Callable[[Ctx, dict[str, Any]], tuple[list[Finding], float | None]]
StatsFn = Callable[[Ctx], dict[str, Any]]


@dataclass(frozen=True)
class Limit:
    key: str
    default: int
    lo: int
    hi: int


@dataclass(frozen=True)
class CheckDef:
    key: str
    fn: CheckFn
    limits: tuple[Limit, ...] = ()


@dataclass(frozen=True)
class AgentDef:
    key: str
    lane: str
    icon: str
    # The module the account needs on for the agent to have anything to watch.
    module: str
    checks: tuple[CheckDef, ...]
    stats: StatsFn
    platform_only: bool = False
    interval: int = 15  # minutes
    # A report agent also emails a daily summary at a set time (see send_reports); its interval
    # only keeps the figures on its card fresh.
    report: bool = False


def _pairs(rows: Iterable[Any]) -> dict[Any, Any]:
    return {r[0]: r[1] for r in rows}


# --- customers --------------------------------------------------------------------------------


def _kyc_waiting(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(hours=p["hours"])
    rows = c.db.execute(
        select(Customer.tenant_id, func.count(), func.min(Customer.kyc_submitted_at))
        .where(
            Customer.tenant_id.in_(c.scope),
            Customer.kyc_status == "submitted",
            Customer.kyc_submitted_at < since,
        )
        .group_by(Customer.tenant_id)
    ).all()
    out = []
    for tid, n, oldest in rows:
        hours = int((c.now - oldest).total_seconds() // 3600) if oldest else p["hours"]
        out.append(
            Finding(
                str(tid),
                "critical" if hours >= p["hours"] * 3 else "warning",
                f"{n} identity check(s) waiting over {p['hours']} h at {c.name(tid)}",
                {"count": int(n), "hours": hours, "limit": p["hours"], "account": c.name(tid)},
                tid,
                c.name(tid),
                "/customers?kyc=submitted",
            )
        )
    return out, float(sum(int(r[1]) for r in rows))


def _orders_stuck(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=p["minutes"])
    rows = c.db.execute(
        select(StoreOrder.tenant_id, func.count())
        .where(
            StoreOrder.tenant_id.in_(c.scope),
            StoreOrder.status == "paid",
            StoreOrder.fulfilment.in_(("waiting", "awaiting_stock")),
            StoreOrder.paid_at < since,
        )
        .group_by(StoreOrder.tenant_id)
    ).all()
    out = [
        Finding(
            str(tid),
            "critical",
            f"{n} paid order(s) without an eSIM for over {p['minutes']} min at {c.name(tid)}",
            {"count": int(n), "minutes": p["minutes"], "account": c.name(tid)},
            tid,
            c.name(tid),
            "/customers",
        )
        for tid, n in rows
    ]
    return out, float(sum(int(r[1]) for r in rows))


def _signup_drop(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    week = c.now - timedelta(days=7)
    fortnight = c.now - timedelta(days=14)
    rows = c.db.execute(
        select(
            Customer.tenant_id,
            func.sum(case((Customer.created_at >= week, 1), else_=0)),
            func.sum(case((Customer.created_at < week, 1), else_=0)),
        )
        .where(Customer.tenant_id.in_(c.scope), Customer.created_at >= fortnight)
        .group_by(Customer.tenant_id)
    ).all()
    out = []
    for tid, now_n, prev_n in rows:
        now_n, prev_n = int(now_n or 0), int(prev_n or 0)
        if prev_n < p["min_customers"]:
            continue
        drop = round((prev_n - now_n) * 100 / prev_n)
        if drop >= p["pct"]:
            out.append(
                Finding(
                    str(tid),
                    "warning",
                    f"New customers at {c.name(tid)} down {drop}% on the week before",
                    {"pct": drop, "now": now_n, "before": prev_n, "account": c.name(tid)},
                    tid,
                    c.name(tid),
                    "/customers",
                )
            )
    return out, None


def _customer_stats(c: Ctx) -> dict[str, Any]:
    week = c.now - timedelta(days=7)
    new = c.db.scalar(
        select(func.count()).where(Customer.tenant_id.in_(c.scope), Customer.created_at >= week)
    )
    kyc = c.db.scalar(
        select(func.count()).where(
            Customer.tenant_id.in_(c.scope), Customer.kyc_status == "submitted"
        )
    )
    delivered = c.db.scalar(
        select(func.count()).where(
            StoreOrder.tenant_id.in_(c.scope),
            StoreOrder.fulfilment == "delivered",
            StoreOrder.paid_at >= week,
        )
    )
    return {"new_7d": new or 0, "kyc_waiting": kyc or 0, "delivered_7d": delivered or 0}


# --- support ----------------------------------------------------------------------------------


def _overdue_tickets(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    rows = c.db.execute(
        select(
            SupportTicket.handler_tenant_id,
            func.count(),
            func.sum(case((SupportTicket.priority == "urgent", 1), else_=0)),
        )
        .where(
            SupportTicket.handler_tenant_id.in_(c.scope),
            SupportTicket.status.in_(TICKET_OPEN),
            SupportTicket.resolve_due < c.now,
        )
        .group_by(SupportTicket.handler_tenant_id)
    ).all()
    out = []
    for tid, n, urgent in rows:
        if int(n) < p["min_tickets"]:
            continue
        out.append(
            Finding(
                str(tid),
                "critical" if int(urgent or 0) else "warning",
                f"{n} ticket(s) past their time limit at {c.name(tid)}",
                {"count": int(n), "urgent": int(urgent or 0), "account": c.name(tid)},
                tid,
                c.name(tid),
                "/service/tickets",
            )
        )
    return out, float(sum(int(r[1]) for r in rows))


def _unassigned_urgent(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=p["minutes"])
    rows = c.db.execute(
        select(SupportTicket.handler_tenant_id, func.count())
        .where(
            SupportTicket.handler_tenant_id.in_(c.scope),
            SupportTicket.status == "new",
            SupportTicket.priority.in_(("high", "urgent")),
            SupportTicket.assignee_id.is_(None),
            SupportTicket.created_at < since,
        )
        .group_by(SupportTicket.handler_tenant_id)
    ).all()
    out = [
        Finding(
            str(tid),
            "critical",
            f"{n} high-priority ticket(s) nobody has taken at {c.name(tid)}",
            {"count": int(n), "minutes": p["minutes"], "account": c.name(tid)},
            tid,
            c.name(tid),
            "/service/tickets",
        )
        for tid, n in rows
    ]
    return out, float(sum(int(r[1]) for r in rows))


def _chat_alerts(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    rows = c.db.execute(
        select(ServiceAlert.tenant_id, func.count())
        .where(
            ServiceAlert.tenant_id.in_(c.scope),
            ServiceAlert.status == "open",
            ServiceAlert.severity == "critical",
        )
        .group_by(ServiceAlert.tenant_id)
    ).all()
    out = [
        Finding(
            str(tid),
            "warning",
            f"{n} critical chat alert(s) open at {c.name(tid)}",
            {"count": int(n), "account": c.name(tid)},
            tid,
            c.name(tid),
            "/service/alerts",
        )
        for tid, n in rows
        if int(n) >= p["min_alerts"]
    ]
    return out, float(sum(int(r[1]) for r in rows))


def _low_ratings(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(days=7)
    rows = c.db.execute(
        select(SupportTicket.handler_tenant_id, func.count())
        .where(
            SupportTicket.handler_tenant_id.in_(c.scope),
            SupportTicket.rated_at >= since,
            SupportTicket.rating <= 2,
        )
        .group_by(SupportTicket.handler_tenant_id)
    ).all()
    out = [
        Finding(
            str(tid),
            "info",
            f"{n} poor customer rating(s) this week at {c.name(tid)}",
            {"count": int(n), "account": c.name(tid)},
            tid,
            c.name(tid),
            "/service/tickets/reports",
        )
        for tid, n in rows
        if int(n) >= p["min_ratings"]
    ]
    return out, None


def _support_stats(c: Ctx) -> dict[str, Any]:
    T = SupportTicket
    open_n = c.db.scalar(
        select(func.count()).where(T.handler_tenant_id.in_(c.scope), T.status.in_(TICKET_OPEN))
    )
    overdue = c.db.scalar(
        select(func.count()).where(
            T.handler_tenant_id.in_(c.scope), T.status.in_(TICKET_OPEN), T.resolve_due < c.now
        )
    )
    rating = c.db.scalar(
        select(func.avg(T.rating)).where(
            T.handler_tenant_id.in_(c.scope), T.rated_at >= c.now - timedelta(days=30)
        )
    )
    return {
        "open_tickets": open_n or 0,
        "overdue": overdue or 0,
        "rating_30d": round(float(rating), 1) if rating is not None else None,
    }


# --- campaigns --------------------------------------------------------------------------------


def _send_failures(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(hours=24)
    R = CampaignRecipient
    rows = c.db.execute(
        select(
            Campaign.tenant_id,
            func.sum(case((R.status == "failed", 1), else_=0)),
            func.sum(case((R.status.in_(("sent", "failed")), 1), else_=0)),
        )
        .join(Campaign, Campaign.id == R.campaign_id)
        .where(Campaign.tenant_id.in_(c.scope), R.created_at >= since)
        .group_by(Campaign.tenant_id)
    ).all()
    out, worst = [], 0.0
    for tid, failed, tried in rows:
        failed, tried = int(failed or 0), int(tried or 0)
        if tried < p["min_sends"] or not failed:
            continue
        pct = round(failed * 100 / tried)
        worst = max(worst, pct)
        if pct >= p["pct"]:
            out.append(
                Finding(
                    str(tid),
                    "critical" if pct >= 50 else "warning",
                    f"{pct}% of campaign emails failed in 24 h at {c.name(tid)}",
                    {"pct": pct, "failed": failed, "tried": tried, "account": c.name(tid)},
                    tid,
                    c.name(tid),
                    "/campaigns",
                )
            )
    return out, worst


def _approvals_waiting(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(hours=p["hours"])
    rows = c.db.execute(
        select(CampaignTemplate.tenant_id, func.count())
        .where(
            CampaignTemplate.tenant_id.in_(c.scope),
            CampaignTemplate.status == "pending",
            CampaignTemplate.submitted_at < since,
        )
        .group_by(CampaignTemplate.tenant_id)
    ).all()
    out = [
        Finding(
            str(tid),
            "info",
            f"{n} email template(s) waiting for approval over {p['hours']} h ({c.name(tid)})",
            {"count": int(n), "hours": p["hours"], "account": c.name(tid)},
            tid,
            c.name(tid),
            "/campaigns/templates",
        )
        for tid, n in rows
    ]
    return out, None


def _campaign_stats(c: Ctx) -> dict[str, Any]:
    R = CampaignRecipient
    since = c.now - timedelta(days=7)
    sent, opened = c.db.execute(
        select(
            func.sum(case((R.status == "sent", 1), else_=0)),
            func.sum(case((R.opened_at.is_not(None), 1), else_=0)),
        )
        .join(Campaign, Campaign.id == R.campaign_id)
        .where(Campaign.tenant_id.in_(c.scope), R.created_at >= since)
    ).one()
    sent, opened = int(sent or 0), int(opened or 0)
    running = c.db.scalar(
        select(func.count()).where(
            Campaign.tenant_id.in_(c.scope), Campaign.status.in_(("scheduled", "sending"))
        )
    )
    return {
        "sent_7d": sent,
        "open_rate": round(opened * 100 / sent) if sent else None,
        "scheduled": running or 0,
    }


# --- partners ---------------------------------------------------------------------------------


def _stuck_onboarding(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    if not c.below:
        return [], 0.0
    since = c.now - timedelta(days=p["days"])
    rows = c.db.execute(
        select(Tenant.id, Tenant.name, Tenant.created_at).where(
            Tenant.id.in_(c.below),
            Tenant.status == TenantStatus.ONBOARDING,
            Tenant.created_at < since,
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "warning",
            f"{name} has been onboarding for {(c.now - created).days} days",
            {"days": (c.now - created).days, "limit": p["days"], "account": name},
            tid,
            name,
            f"/network/{tid}",
        )
        for tid, name, created in rows
    ]
    return out, float(len(rows))


def _no_rate_card(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    if not c.below:
        return [], 0.0
    with_card = select(PartnerRateCard.tenant_id).where(PartnerRateCard.status == "active")
    rows = c.db.execute(
        select(Tenant.id, Tenant.name).where(
            Tenant.id.in_(c.below),
            Tenant.status == TenantStatus.ACTIVE,
            Tenant.id.not_in(with_card),
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "critical",
            f"{name} is live without an active rate card",
            {"account": name},
            tid,
            name,
            f"/network/{tid}",
        )
        for tid, name in rows
    ]
    return out, float(len(rows))


def _never_signed_in(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    if not c.below:
        return [], 0.0
    since = c.now - timedelta(days=p["days"])
    signed = select(User.tenant_id).where(User.last_login_at.is_not(None))
    rows = c.db.execute(
        select(Tenant.id, Tenant.name).where(
            Tenant.id.in_(c.below),
            Tenant.status == TenantStatus.ACTIVE,
            Tenant.created_at < since,
            Tenant.id.not_in(signed),
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "info",
            f"Nobody at {name} has signed in yet",
            {"account": name, "days": p["days"]},
            tid,
            name,
            f"/network/{tid}",
        )
        for tid, name in rows
    ]
    return out, None


def _partner_stats(c: Ctx) -> dict[str, Any]:
    if not c.below:
        return {"partners": 0, "onboarding": 0, "suspended": 0}
    rows = _pairs(
        c.db.execute(
            select(Tenant.status, func.count())
            .where(Tenant.id.in_(c.below))
            .group_by(Tenant.status)
        ).all()
    )
    return {
        "partners": sum(rows.values()),
        "onboarding": rows.get(TenantStatus.ONBOARDING, 0),
        "suspended": rows.get(TenantStatus.SUSPENDED, 0),
    }


# --- SIM stock --------------------------------------------------------------------------------


def _low_stock(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    """The platform's own levels per supplier and kind (Suppliers & Inventory > SIM inventory)."""
    if not c.is_platform:
        return [], None
    out = []
    for lv in c.db.scalars(select(SimStockLevel)):
        q = select(func.count()).where(
            SimCard.supplier_id == lv.supplier_id,
            SimCard.form_factor == lv.form_factor,
            SimCard.status == "available",
        )
        if lv.service_type:
            q = q.where(SimCard.service_type == lv.service_type)
        have = c.db.scalar(q) or 0
        if have < lv.min_available:
            sup = c.db.get(Supplier, lv.supplier_id)
            name = sup.name if sup else "?"
            kind = lv.form_factor + (f" {lv.service_type}" if lv.service_type else "")
            out.append(
                Finding(
                    f"{lv.supplier_id}:{lv.form_factor}:{lv.service_type}",
                    "critical" if have == 0 else "warning",
                    f"{name} {kind} stock is low: {have} left (keep {lv.min_available})",
                    {"supplier": name, "kind": kind, "have": have, "min": lv.min_available},
                    None,
                    name,
                    "/inventory",
                )
            )
    return out, float(len(out))


def _partner_stock(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    """Accounts that hold stock of their own and are running out of it."""
    rows = c.db.execute(
        select(
            SimCard.partner_id,
            func.sum(case((SimCard.status == "available", 1), else_=0)),
            func.count(),
        )
        .where(SimCard.partner_id.in_(c.scope))
        .group_by(SimCard.partner_id)
    ).all()
    out = []
    for tid, avail, total in rows:
        avail = int(avail or 0)
        if int(total) and avail < p["min_sims"]:
            out.append(
                Finding(
                    str(tid),
                    "critical" if avail == 0 else "warning",
                    f"{c.name(tid)} has {avail} SIM(s) left in its stock",
                    {"have": avail, "min": p["min_sims"], "account": c.name(tid)},
                    tid,
                    c.name(tid),
                    f"/network/{tid}" if tid != c.tenant.id else "/inventory",
                )
            )
    return out, float(len(out))


def _stock_q(c: Ctx) -> Any:
    """SIMs this account can see: all of them for the platform, else its branch's."""
    if c.is_platform:
        return SimCard.id.is_not(None)
    return SimCard.partner_id.in_(c.scope)


def _expiring(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    until = (c.now + timedelta(days=p["days"])).date()
    n = (
        c.db.scalar(
            select(func.count()).where(
                _stock_q(c), SimCard.status == "available", SimCard.expires_on <= until
            )
        )
        or 0
    )
    if n < p["min_sims"]:
        return [], float(n)
    return [
        Finding(
            "all",
            "warning",
            f"{n} SIM(s) in stock expire within {p['days']} days",
            {"count": n, "days": p["days"]},
            None,
            None,
            "/inventory",
        )
    ], float(n)


def _faulty(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(hours=24)
    n = (
        c.db.scalar(
            select(func.count())
            .select_from(SimEvent)
            .join(SimCard, SimCard.id == SimEvent.sim_id)
            .where(_stock_q(c), SimEvent.to_status == "faulty", SimEvent.at >= since)
        )
        or 0
    )
    if n < p["count"]:
        return [], float(n)
    return [
        Finding(
            "all",
            "warning",
            f"{n} SIM(s) marked faulty in the last 24 h",
            {"count": n},
            None,
            None,
            "/inventory",
        )
    ], float(n)


def _stock_stats(c: Ctx) -> dict[str, Any]:
    rows = _pairs(
        c.db.execute(
            select(SimCard.status, func.count()).where(_stock_q(c)).group_by(SimCard.status)
        ).all()
    )
    return {
        "available": rows.get("available", 0),
        "in_use": rows.get("active", 0) + rows.get("assigned", 0),
        "faulty": rows.get("faulty", 0),
    }


# --- wallets ----------------------------------------------------------------------------------


def _wallet_low(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    rows = c.db.execute(
        select(Wallet.tenant_id, Wallet.balance, Wallet.currency).where(
            Wallet.tenant_id.in_(c.scope), Wallet.alert_state == "low"
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "warning",
            f"{c.name(tid)}'s wallet is running low ({bal} {cur})",
            {"balance": f"{bal} {cur}", "account": c.name(tid)},
            tid,
            c.name(tid),
            f"/wallets/{tid}",
        )
        for tid, bal, cur in rows
    ]
    return out, float(len(rows))


def _wallet_paused(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    rows = c.db.execute(
        select(Wallet.tenant_id, Wallet.refused_sales).where(
            Wallet.tenant_id.in_(c.scope), Wallet.alert_state == "paused"
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "critical",
            f"Sales are paused at {c.name(tid)}: its wallet is empty",
            {"refused": int(refused or 0), "account": c.name(tid)},
            tid,
            c.name(tid),
            f"/wallets/{tid}",
        )
        for tid, refused in rows
    ]
    return out, float(len(rows))


def _wallet_stats(c: Ctx) -> dict[str, Any]:
    rows = _pairs(
        c.db.execute(
            select(Wallet.alert_state, func.count())
            .where(Wallet.tenant_id.in_(c.scope))
            .group_by(Wallet.alert_state)
        ).all()
    )
    return {
        "wallets": sum(rows.values()),
        "low": rows.get("low", 0),
        "paused": rows.get("paused", 0),
    }


# --- supplier APIs (platform) -----------------------------------------------------------------


def _supplier_names(c: Ctx) -> dict[str, str]:
    return _pairs(c.db.execute(select(Supplier.id, Supplier.name)).all())


def _api_failures(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=p["minutes"])
    A = SupplierApiCall
    rows = c.db.execute(
        select(A.supplier_id, func.count(), func.sum(case((A.ok.is_(False), 1), else_=0)))
        .where(A.created_at >= since)
        .group_by(A.supplier_id)
    ).all()
    names = _supplier_names(c)
    out, worst = [], 0.0
    for sid, total, failed in rows:
        total, failed = int(total), int(failed or 0)
        if total < p["min_calls"]:
            continue
        pct = round(failed * 100 / total)
        worst = max(worst, pct)
        if pct >= p["pct"]:
            name = names.get(sid, "?")
            out.append(
                Finding(
                    sid,
                    "critical" if pct >= 50 else "warning",
                    f"{pct}% of {name} API calls failed in the last {p['minutes']} min",
                    {"pct": pct, "failed": failed, "calls": total, "supplier": name,
                     "minutes": p["minutes"]},
                    None,
                    name,
                    f"/suppliers/{sid}",
                )
            )  # fmt: skip
    return out, worst


def _api_streak(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    """The last N calls the platform itself made to a supplier all failed."""
    A = SupplierApiCall
    names = _supplier_names(c)
    out = []
    since = c.now - timedelta(days=1)
    sids = c.db.scalars(
        select(A.supplier_id).where(A.source == "system", A.created_at >= since).distinct()
    ).all()
    for sid in sids:
        last = c.db.scalars(
            select(A.ok)
            .where(A.supplier_id == sid, A.source == "system")
            .order_by(A.created_at.desc())
            .limit(p["calls"])
        ).all()
        if len(last) >= p["calls"] and not any(last):
            name = names.get(sid, "?")
            out.append(
                Finding(
                    sid,
                    "critical",
                    f"The last {p['calls']} calls to {name} all failed",
                    {"calls": p["calls"], "supplier": name},
                    None,
                    name,
                    f"/suppliers/{sid}",
                )
            )
    return out, float(len(out))


def _api_slow(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=60)
    A = SupplierApiCall
    rows = c.db.execute(
        select(A.supplier_id, func.count(), func.avg(A.duration_ms))
        .where(A.created_at >= since, A.ok.is_(True))
        .group_by(A.supplier_id)
    ).all()
    names = _supplier_names(c)
    out = []
    for sid, n, avg in rows:
        if int(n) >= 3 and avg is not None and float(avg) >= p["ms"]:
            name = names.get(sid, "?")
            out.append(
                Finding(
                    sid,
                    "warning",
                    f"{name} API is slow: {int(avg)} ms on average",
                    {"ms": int(avg), "limit": p["ms"], "supplier": name},
                    None,
                    name,
                    f"/suppliers/{sid}",
                )
            )
    return out, None


def _connections_down(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    S = SupplierConnection
    rows = c.db.execute(
        select(S.id, S.name, S.supplier_id, S.last_test_message).where(
            S.is_active.is_(True), S.last_test_ok.is_(False)
        )
    ).all()
    names = _supplier_names(c)
    out = [
        Finding(
            cid,
            "warning",
            f'{names.get(sid, "?")} connection "{cname}" failed its last check',
            {"supplier": names.get(sid, "?"), "connection": cname, "message": msg or ""},
            None,
            names.get(sid, "?"),
            f"/suppliers/{sid}",
        )
        for cid, cname, sid, msg in rows
    ]
    return out, float(len(rows))


def _supplier_stats(c: Ctx) -> dict[str, Any]:
    A = SupplierApiCall
    total, ok, avg = c.db.execute(
        select(
            func.count(), func.sum(case((A.ok.is_(True), 1), else_=0)), func.avg(A.duration_ms)
        ).where(A.created_at >= c.now - timedelta(hours=24))
    ).one()
    total, ok = int(total or 0), int(ok or 0)
    return {
        "calls_24h": total,
        "success_pct": round(ok * 100 / total) if total else None,
        "avg_ms": int(avg) if avg is not None else None,
    }


# --- payments ---------------------------------------------------------------------------------


def _payment_failures(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=p["minutes"])
    SO = StoreOrder
    rows = c.db.execute(
        select(
            SO.tenant_id,
            func.sum(case((SO.status == "failed", 1), else_=0)),
            func.sum(case((SO.status.in_(("paid", "failed", "refunded")), 1), else_=0)),
        )
        .where(SO.tenant_id.in_(c.scope), SO.created_at >= since)
        .group_by(SO.tenant_id)
    ).all()
    out, worst = [], 0.0
    for tid, failed, tried in rows:
        failed, tried = int(failed or 0), int(tried or 0)
        if tried < p["min_payments"] or not failed:
            continue
        pct = round(failed * 100 / tried)
        worst = max(worst, pct)
        if pct >= p["pct"]:
            out.append(
                Finding(
                    str(tid),
                    "critical",
                    f"{pct}% of payments failed at {c.name(tid)} in the last {p['minutes']} min",
                    {"pct": pct, "failed": failed, "tried": tried, "minutes": p["minutes"],
                     "account": c.name(tid)},
                    tid,
                    c.name(tid),
                    f"/payments/{tid}",
                )
            )  # fmt: skip
    return out, worst


def _gateway_checks(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    G = TenantPaymentGateway
    rows = c.db.execute(
        select(G.id, G.tenant_id, G.last_check_message).where(
            G.tenant_id.in_(c.scope), G.status == "active", G.last_check_ok.is_(False)
        )
    ).all()
    out = [
        Finding(
            gid,
            "critical",
            f"{c.name(tid)}'s payment gateway failed its last check",
            {"account": c.name(tid), "message": msg or ""},
            tid,
            c.name(tid),
            f"/payments/{tid}",
        )
        for gid, tid, msg in rows
    ]
    return out, float(len(rows))


def _shop_no_gateway(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    active = select(TenantPaymentGateway.tenant_id).where(TenantPaymentGateway.status == "active")
    rows = c.db.execute(
        select(Storefront.tenant_id).where(
            Storefront.tenant_id.in_(c.scope),
            Storefront.enabled.is_(True),
            Storefront.tenant_id.not_in(active),
        )
    ).all()
    out = [
        Finding(
            str(tid),
            "warning",
            f"{c.name(tid)}'s shop is open but can't take payments",
            {"account": c.name(tid)},
            tid,
            c.name(tid),
            f"/payments/{tid}",
        )
        for (tid,) in rows
    ]
    return out, float(len(rows))


def _payment_stats(c: Ctx) -> dict[str, Any]:
    SO = StoreOrder
    paid, failed = c.db.execute(
        select(
            func.sum(case((SO.status.in_(("paid", "refunded")), 1), else_=0)),
            func.sum(case((SO.status == "failed", 1), else_=0)),
        ).where(SO.tenant_id.in_(c.scope), SO.created_at >= c.now - timedelta(hours=24))
    ).one()
    paid, failed = int(paid or 0), int(failed or 0)
    return {
        "paid_24h": paid,
        "failed_24h": failed,
        "success_pct": round(paid * 100 / (paid + failed)) if paid + failed else None,
    }


# --- platform ---------------------------------------------------------------------------------


def _db_alerts(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    rows = list(c.db.scalars(select(DbAlert).where(DbAlert.resolved_at.is_(None))))
    out = [
        Finding(
            a.id,
            a.severity if a.severity in SEVERITIES else "warning",
            f"Database: {a.message}",
            {"message": a.message},
            None,
            None,
            "/settings/database",
        )
        for a in rows
    ]
    return out, float(len(rows))


def _backups(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    last = c.db.scalar(select(DbBackup).order_by(DbBackup.started_at.desc()).limit(1))
    if last is None:
        return [], None
    if last.status == "failed":
        return [
            Finding(
                "failed",
                "critical",
                "The last database backup failed",
                {"error": (last.error or "")[:200]},
                None,
                None,
                "/settings/database",
            )
        ], None
    ok = c.db.scalar(select(func.max(DbBackup.started_at)).where(DbBackup.status == "ok"))
    if ok is not None and ok < c.now - timedelta(hours=p["hours"]):
        hours = int((c.now - ok).total_seconds() // 3600)
        return [
            Finding(
                "old",
                "warning",
                f"No database backup for {hours} h",
                {"hours": hours, "limit": p["hours"]},
                None,
                None,
                "/settings/database",
            )
        ], float(hours)
    return [], None


def _api_errors(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(minutes=60)
    total, errors = c.db.execute(
        select(func.count(), func.sum(case((ApiRequestLog.status_code >= 500, 1), else_=0))).where(
            ApiRequestLog.created_at >= since
        )
    ).one()
    total, errors = int(total or 0), int(errors or 0)
    if total < p["min_calls"] or not errors:
        return [], 0.0
    pct = round(errors * 100 / total)
    if pct < p["pct"]:
        return [], float(pct)
    return [
        Finding(
            "all",
            "warning",
            f"{pct}% of partner API calls failed with a server error in the last hour",
            {"pct": pct, "errors": errors, "calls": total},
            None,
            None,
            "/api-keys",
        )
    ], float(pct)


def _mail_failures(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    since = c.now - timedelta(hours=24)
    n = (
        c.db.scalar(
            select(func.count()).where(MailLog.status == "failed", MailLog.created_at >= since)
        )
        or 0
    )
    if n < p["count"]:
        return [], float(n)
    return [
        Finding(
            "all",
            "warning",
            f"{n} system email(s) failed to send in 24 h",
            {"count": n},
            None,
            None,
            "/settings/mail",
        )
    ], float(n)


def _platform_stats(c: Ctx) -> dict[str, Any]:
    alerts = c.db.scalar(select(func.count()).where(DbAlert.resolved_at.is_(None)))
    calls = c.db.scalar(
        select(func.count()).where(ApiRequestLog.created_at >= c.now - timedelta(hours=24))
    )
    mails = c.db.scalar(
        select(func.count()).where(
            MailLog.status == "sent", MailLog.created_at >= c.now - timedelta(hours=24)
        )
    )
    return {"db_alerts": alerts or 0, "api_calls_24h": calls or 0, "emails_24h": mails or 0}


# --- daily SIM sales (a report agent) --------------------------------------------------------
#
# "SIMs sold" are paid shop orders that got a new eSIM; a plan added to an eSIM the customer
# already has is counted apart (plans added). Refunded or unpaid orders don't count. The day is
# the account's chosen time zone. The account's own shop and each partner directly below it
# (with everything below that partner) are one line each; while the module part "Watch accounts
# below" is off, only the account's own sales count.

REPORT_DAYS = ("today", "yesterday")
REPORT_DEFAULTS: dict[str, Any] = {
    "email_on": True,
    "send_at": "23:55",
    "day": "today",
    "timezone": "UTC",
    "emails": [],
    "team": True,
    "last_sent": None,
}
MAX_REPORT_EMAILS = 50


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=ZoneInfo("UTC"))


def valid_zone(name: str) -> bool:
    try:
        ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        return False
    return True


def zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def report_config(setting: AutomationAgentSetting) -> dict[str, Any]:
    """A report agent's settings, from what the account saved (kept in params["_report"])."""
    raw = (setting.params or {}).get("_report")
    saved: dict[str, Any] = raw if isinstance(raw, dict) else {}
    out = {**REPORT_DEFAULTS, **{k: v for k, v in saved.items() if k in REPORT_DEFAULTS}}
    out["emails"] = list(out["emails"] or [])
    return out


def report_day(cfg: dict[str, Any], now: datetime) -> tuple[date, datetime, datetime]:
    """The day the report covers in the account's zone, and its start and end in UTC (the end
    is now while the day is still going)."""
    tz = zone(cfg.get("timezone"))
    local = _aware(now).astimezone(tz)
    day = local.date() - timedelta(days=1 if cfg.get("day") == "yesterday" else 0)
    start = datetime.combine(day, dtime(0), tz)
    end = min(start + timedelta(days=1), local)
    utc = ZoneInfo("UTC")
    return day, start.astimezone(utc), end.astimezone(utc)


def sales_breakdown(
    db: Session, tenant: Tenant, scope: list[uuid.UUID], start: datetime, end: datetime
) -> dict[str, Any]:
    """SIMs sold, plans added and takings between start and end (UTC): in all, and per line
    (the account itself, then each partner directly below it with its own accounts below)."""
    SO = StoreOrder
    rows = db.execute(
        select(
            SO.tenant_id,
            func.sum(case((SO.target_sim_id.is_(None), 1), else_=0)),
            func.sum(case((SO.target_sim_id.is_not(None), 1), else_=0)),
            SO.currency,
            func.sum(SO.total),
        )
        .where(SO.tenant_id.in_(scope), SO.status == "paid", SO.paid_at >= start,
               SO.paid_at < end)
        .group_by(SO.tenant_id, SO.currency)
    ).all()  # fmt: skip
    # Each account below, to the partner directly below the account that it sits under.
    children = list(
        db.execute(
            select(Tenant.id, Tenant.name)
            .where(Tenant.parent_id == tenant.id, Tenant.id.in_(scope))
            .order_by(Tenant.name)
        ).all()
    )
    line_of: dict[uuid.UUID, uuid.UUID] = {tenant.id: tenant.id}
    if children:
        for anc, desc in db.execute(
            select(TenantTree.ancestor_id, TenantTree.descendant_id).where(
                TenantTree.ancestor_id.in_([c[0] for c in children])
            )
        ):
            line_of[desc] = anc
    lines: dict[uuid.UUID, dict[str, Any]] = {
        tenant.id: {"id": str(tenant.id), "name": tenant.name, "own": True, "sims": 0,
                    "plans": 0, "takings": {}},
    }  # fmt: skip
    for cid, cname in children:
        lines[cid] = {"id": str(cid), "name": cname, "own": False, "sims": 0, "plans": 0,
                      "takings": {}}  # fmt: skip
    total: dict[str, Any] = {"sims": 0, "plans": 0, "takings": {}}
    for tid, sims, plans, cur, amount in rows:
        line = lines.get(line_of.get(tid, tenant.id), lines[tenant.id])
        for bucket in (line, total):
            bucket["sims"] += int(sims or 0)
            bucket["plans"] += int(plans or 0)
            bucket["takings"][cur] = round(
                float(bucket["takings"].get(cur, 0)) + float(amount or 0), 2
            )
    return {**total, "lines": list(lines.values()),
            "selling": sum(1 for x in lines.values() if x["sims"] or x["plans"])}  # fmt: skip


def _sims_sold(c: Ctx, p: dict[str, Any]) -> tuple[list[Finding], float | None]:
    _day, start, end = report_day(c.report or REPORT_DEFAULTS, c.now)
    return [], float(sales_breakdown(c.db, c.tenant, c.scope, start, end)["sims"])


def _sales_stats(c: Ctx) -> dict[str, Any]:
    cfg = c.report or REPORT_DEFAULTS
    day, start, end = report_day(cfg, c.now)
    b = sales_breakdown(c.db, c.tenant, c.scope, start, end)
    return {
        "sims_sold": b["sims"],
        "plans_added": b["plans"],
        "accounts_selling": b["selling"],
        "day": day.isoformat(),
        "by_account": [x for x in b["lines"] if x["own"] or x["sims"] or x["plans"]],
        "direct_partners": sum(1 for x in b["lines"] if not x["own"]),
        "takings": b["takings"],
    }


# --- the agents -------------------------------------------------------------------------------

AGENTS: tuple[AgentDef, ...] = (
    AgentDef(
        "customers", "customers", "user-plus", "support",
        (
            CheckDef("kyc_waiting", _kyc_waiting, (Limit("hours", 24, 1, 720),)),
            CheckDef("orders_stuck", _orders_stuck, (Limit("minutes", 30, 5, 1440),)),
            CheckDef("signup_drop", _signup_drop,
                     (Limit("pct", 50, 10, 100), Limit("min_customers", 5, 1, 10000))),
        ),
        _customer_stats, interval=10,
    ),
    AgentDef(
        "support", "customers", "headphones", "service",
        (
            CheckDef("overdue_tickets", _overdue_tickets, (Limit("min_tickets", 1, 1, 1000),)),
            CheckDef("unassigned_urgent", _unassigned_urgent, (Limit("minutes", 15, 1, 1440),)),
            CheckDef("chat_alerts", _chat_alerts, (Limit("min_alerts", 1, 1, 1000),)),
            CheckDef("low_ratings", _low_ratings, (Limit("min_ratings", 3, 1, 1000),)),
        ),
        _support_stats, interval=5,
    ),
    AgentDef(
        "campaigns", "customers", "megaphone", "notifications",
        (
            CheckDef("send_failures", _send_failures,
                     (Limit("pct", 20, 1, 100), Limit("min_sends", 20, 1, 100000))),
            CheckDef("approvals_waiting", _approvals_waiting, (Limit("hours", 48, 1, 720),)),
        ),
        _campaign_stats, interval=30,
    ),
    AgentDef(
        "partners", "partners", "handshake", "tenants",
        (
            CheckDef("stuck_onboarding", _stuck_onboarding, (Limit("days", 14, 1, 365),)),
            CheckDef("no_rate_card", _no_rate_card),
            CheckDef("never_signed_in", _never_signed_in, (Limit("days", 7, 1, 365),)),
        ),
        _partner_stats, interval=60,
    ),
    AgentDef(
        "stock", "partners", "card-sim", "inventory",
        (
            CheckDef("low_stock", _low_stock),
            CheckDef("partner_stock", _partner_stock, (Limit("min_sims", 10, 1, 100000),)),
            CheckDef("expiring", _expiring,
                     (Limit("days", 30, 1, 365), Limit("min_sims", 1, 1, 100000))),
            CheckDef("faulty", _faulty, (Limit("count", 5, 1, 10000),)),
        ),
        _stock_stats, interval=30,
    ),
    AgentDef(
        "wallets", "partners", "wallet", "billing",
        (
            CheckDef("wallet_low", _wallet_low),
            CheckDef("wallet_paused", _wallet_paused),
        ),
        _wallet_stats, interval=10,
    ),
    AgentDef(
        "suppliers", "operations", "plug", "inventory",
        (
            CheckDef("api_failures", _api_failures,
                     (Limit("pct", 25, 1, 100), Limit("min_calls", 5, 1, 10000),
                      Limit("minutes", 60, 5, 1440))),
            CheckDef("api_streak", _api_streak, (Limit("calls", 3, 2, 50),)),
            CheckDef("api_slow", _api_slow, (Limit("ms", 5000, 200, 120000),)),
            CheckDef("connections_down", _connections_down),
        ),
        _supplier_stats, platform_only=True, interval=5,
    ),
    AgentDef(
        "payments", "operations", "credit-card", "billing",
        (
            CheckDef("payment_failures", _payment_failures,
                     (Limit("pct", 30, 1, 100), Limit("min_payments", 5, 1, 10000),
                      Limit("minutes", 60, 5, 1440))),
            CheckDef("gateway_checks", _gateway_checks),
            CheckDef("shop_no_gateway", _shop_no_gateway),
        ),
        _payment_stats, interval=5,
    ),
    AgentDef(
        "platform", "operations", "server", "platform",
        (
            CheckDef("db_alerts", _db_alerts),
            CheckDef("backups", _backups, (Limit("hours", 36, 1, 720),)),
            CheckDef("api_errors", _api_errors,
                     (Limit("pct", 5, 1, 100), Limit("min_calls", 20, 1, 100000))),
            CheckDef("mail_failures", _mail_failures, (Limit("count", 5, 1, 10000),)),
        ),
        _platform_stats, platform_only=True, interval=10,
    ),
    AgentDef(
        "sales", "partners", "receipt", "storefront",
        (CheckDef("sims_sold", _sims_sold),),
        _sales_stats, interval=60, report=True,
    ),
)  # fmt: skip
BY_KEY = {a.key: a for a in AGENTS}


# --- settings ---------------------------------------------------------------------------------


def agents_for(db: Session, tenant: Tenant) -> list[AgentDef]:
    """The agents an account has: platform-only ones only for the platform."""
    return [a for a in AGENTS if not a.platform_only or tenant.type is TenantType.PLATFORM]


def available(db: Session, tenant: Tenant, agent: AgentDef) -> bool:
    """Whether the account has the module the agent watches (core modules always)."""
    if agent.module in ("platform", "tenants"):
        return True
    return module_enabled(db, tenant.id, agent.module)


def merged_params(agent: AgentDef, raw: dict[str, Any] | None) -> dict[str, dict[str, Any]]:
    """Each check's limits, from the defaults and what the account saved (clamped)."""
    raw = raw or {}
    out: dict[str, dict[str, Any]] = {}
    for chk in agent.checks:
        got = raw.get(chk.key)
        saved: dict[str, Any] = got if isinstance(got, dict) else {}
        vals: dict[str, Any] = {"on": bool(saved.get("on", True))}
        for lim in chk.limits:
            v = lim.default
            if lim.key in saved:
                with contextlib.suppress(TypeError, ValueError):
                    v = max(lim.lo, min(lim.hi, int(saved[lim.key])))
            vals[lim.key] = v
        out[chk.key] = vals
    if isinstance(raw.get("_report"), dict):
        out["_report"] = raw["_report"]
    return out


def agent_setting(db: Session, tenant_id: uuid.UUID, agent: AgentDef) -> AutomationAgentSetting:
    """The saved row, or an unsaved one with the defaults."""
    row = db.get(AutomationAgentSetting, (tenant_id, agent.key))
    if row is None:
        row = AutomationAgentSetting(
            tenant_id=tenant_id, agent_key=agent.key, enabled=True,
            interval_minutes=agent.interval, params={},
        )  # fmt: skip
    return row


def settings_for(db: Session, tenant_id: uuid.UUID) -> AutomationSettings:
    row = db.get(AutomationSettings, tenant_id)
    if row is None:
        row = AutomationSettings(
            tenant_id=tenant_id,
            agents_on=True,
            email_on=True,
            email_min_severity="critical",
            extra_emails=[],
        )
    return row


def scope_of(db: Session, tenant: Tenant) -> list[uuid.UUID]:
    if tenant.type is TenantType.PLATFORM or module_enabled(db, tenant.id, MODULE, PART_NETWORK):
        return visible_tenant_ids(db, tenant.id)
    return [tenant.id]


# --- running ----------------------------------------------------------------------------------


def _raise(db: Session, tenant_id: uuid.UUID, agent: AgentDef, chk: CheckDef, f: Finding,
           now: datetime) -> AutomationIssue:  # fmt: skip
    key = f"{agent.key}:{chk.key}:{f.key}"[:160]
    row = db.scalar(
        select(AutomationIssue).where(
            AutomationIssue.tenant_id == tenant_id,
            AutomationIssue.dedupe_key == key,
            AutomationIssue.status.in_(OPEN_ISSUE_STATUSES),
        )
    )
    if row is not None:
        row.count += 1
        row.last_seen_at = now
        row.title = f.title[:300]
        row.data = f.data
        # A problem that got worse is worth telling again.
        if rank(f.severity) > rank(row.severity):
            row.emailed = False
        row.severity = f.severity
        return row
    row = AutomationIssue(
        tenant_id=tenant_id, agent_key=agent.key, check_key=chk.key,
        subject_tenant_id=f.subject_tenant_id, subject=(f.subject or None) and f.subject[:200],
        severity=f.severity, title=f.title[:300], data=f.data, link=f.link, dedupe_key=key,
        status="open", count=1, first_seen_at=now, last_seen_at=now, emailed=False,
    )  # fmt: skip
    db.add(row)
    return row


def run_agent(
    db: Session, tenant: Tenant, agent: AgentDef, trigger: str = "schedule"
) -> AutomationRun:
    """Run every check of one agent for one account, record the run and its issues."""
    now = utcnow()
    started = time.perf_counter()
    scope = scope_of(db, tenant)
    names = _pairs(db.execute(select(Tenant.id, Tenant.name).where(Tenant.id.in_(scope))).all())
    ctx = Ctx(db, tenant, scope, names, now)
    setting = agent_setting(db, tenant.id, agent)
    if agent.report:
        ctx.report = report_config(setting)
    params = merged_params(agent, setting.params)
    results: dict[str, Any] = {}
    score = 100
    for chk in agent.checks:
        p = params[chk.key]
        if not p["on"]:
            results[chk.key] = {"status": "off", "found": 0, "value": None}
            continue
        try:
            with db.begin_nested():
                findings, value = chk.fn(ctx, p)
        except Exception as exc:  # one broken check never stops the others
            log.exception("Automation check %s.%s failed", agent.key, chk.key)
            results[chk.key] = {"status": "error", "found": 0, "value": None,
                                "error": str(exc)[:200]}  # fmt: skip
            continue
        seen = set()
        status = "ok"
        for f in findings:
            issue = _raise(db, tenant.id, agent, chk, f, now)
            seen.add(issue.dedupe_key)
            if status == "ok" or rank(f.severity) > rank(status):
                status = f.severity
        # Problems this check no longer finds close by themselves.
        db.flush()
        for old in db.scalars(
            select(AutomationIssue).where(
                AutomationIssue.tenant_id == tenant.id,
                AutomationIssue.agent_key == agent.key,
                AutomationIssue.check_key == chk.key,
                AutomationIssue.status.in_(OPEN_ISSUE_STATUSES),
            )
        ):
            if old.dedupe_key not in seen:
                old.status, old.resolved_at, old.resolved_by = "resolved", now, None
        if status != "ok":
            score -= PENALTY.get(status, 10)
        results[chk.key] = {
            "status": status, "found": len(findings),
            "value": round(value, 1) if isinstance(value, float) else value,
        }  # fmt: skip
    try:
        with db.begin_nested():
            stats = agent.stats(ctx)
    except Exception:
        log.exception("Automation stats for %s failed", agent.key)
        stats = {}
    run = AutomationRun(
        tenant_id=tenant.id, agent_key=agent.key, trigger=trigger, started_at=now,
        duration_ms=int((time.perf_counter() - started) * 1000),
        status=run_status([r["status"] for r in results.values()]), score=max(0, score),
        checks=results, stats=stats,
    )  # fmt: skip
    db.add(run)
    db.flush()
    return run


def run_status(statuses: list[str]) -> str:
    """critical or warning (an info counts as a warning on the card), else error, else ok."""
    for want, got in (
        ("critical", ("critical",)),
        ("warning", ("warning", "info")),
        ("error", ("error",)),
    ):
        if any(x in got for x in statuses):
            return want
    return "ok"


def last_runs(db: Session, tenant_id: uuid.UUID) -> dict[str, AutomationRun]:
    latest = (
        select(AutomationRun.agent_key, func.max(AutomationRun.id).label("id"))
        .where(AutomationRun.tenant_id == tenant_id)
        .group_by(AutomationRun.agent_key)
        .subquery()
    )
    rows = db.scalars(select(AutomationRun).join(latest, latest.c.id == AutomationRun.id))
    return {r.agent_key: r for r in rows}


def due_agents(db: Session, tenant: Tenant) -> list[AgentDef]:
    if not settings_for(db, tenant.id).agents_on:
        return []
    last = last_runs(db, tenant.id)
    now = utcnow()
    out = []
    for agent in agents_for(db, tenant):
        if not available(db, tenant, agent):
            continue
        s = agent_setting(db, tenant.id, agent)
        if not s.enabled:
            continue
        prev = last.get(agent.key)
        if prev is None or prev.started_at <= now - timedelta(minutes=s.interval_minutes):
            out.append(agent)
    return out


def run_all(db: Session, tenant: Tenant, trigger: str = "manual") -> list[AutomationRun]:
    """Every agent the account has switched on, now (none while all agents are off)."""
    runs: list[AutomationRun] = []
    if not settings_for(db, tenant.id).agents_on:
        return runs
    for agent in agents_for(db, tenant):
        if available(db, tenant, agent) and agent_setting(db, tenant.id, agent).enabled:
            runs.append(run_agent(db, tenant, agent, trigger))
    return runs


def prune(db: Session) -> None:
    db.execute(
        delete(AutomationRun).where(
            AutomationRun.started_at < utcnow() - timedelta(days=RUN_KEEP_DAYS)
        )
    )
    db.execute(
        delete(AutomationIssue).where(
            AutomationIssue.status == "resolved",
            AutomationIssue.resolved_at < utcnow() - timedelta(days=90),
        )
    )


def watching_tenants(db: Session) -> list[Tenant]:
    """Active accounts with the module on."""
    from app.models import TenantModule

    return list(
        db.scalars(
            select(Tenant)
            .join(TenantModule, and_(TenantModule.tenant_id == Tenant.id,
                                     TenantModule.module_key == MODULE))
            .where(TenantModule.enabled.is_(True),
                   or_(Tenant.status == TenantStatus.ACTIVE, Tenant.type == TenantType.PLATFORM))
        )
    )  # fmt: skip


# --- email alerts -----------------------------------------------------------------------------


AGENT_NAMES = {
    "customers": "Customer onboarding",
    "support": "Support desk",
    "campaigns": "Campaigns",
    "partners": "Partner health",
    "stock": "SIM stock",
    "wallets": "Wallets",
    "suppliers": "Supplier APIs",
    "payments": "Payments",
    "platform": "Platform",
    "sales": "Daily SIM sales",
}

Send = Callable[[uuid.UUID, list[tuple[str, str]], dict[str, str]], None]


def recipients(db: Session, tenant_id: uuid.UUID, s: AutomationSettings) -> list[tuple[str, str]]:
    people = {e.lower(): n for e, n in mail.tenant_recipients(db, tenant_id, "automation.view")}
    for e in s.extra_emails or []:
        people.setdefault(e.lower(), e)
    return list(people.items())


def _more(n: int) -> str:
    if not n:
        return ""
    return (
        f"{n} more new issue{'s' if n != 1 else ''} {'are' if n != 1 else 'is'} waiting in the app."
    )


def email_new_issues(db: Session, tenant: Tenant, send: Send) -> int:
    """One email about this account's new issues at or above its level. Returns 1 if sent."""
    s = settings_for(db, tenant.id)
    allowed = tenant.type is TenantType.PLATFORM or module_enabled(
        db, tenant.id, MODULE, PART_ALERTS
    )
    fresh = list(
        db.scalars(
            select(AutomationIssue)
            .where(
                AutomationIssue.tenant_id == tenant.id,
                AutomationIssue.status == "open",
                AutomationIssue.emailed.is_(False),
            )
            .order_by(AutomationIssue.first_seen_at)
        )
    )
    if not fresh:
        return 0
    # Whatever happens, these are dealt with: nothing is emailed late, all at once.
    for i in fresh:
        i.emailed = True
    level = rank(s.email_min_severity)
    wanted = [i for i in fresh if rank(i.severity) >= level]
    if not (s.email_on and allowed and wanted):
        return 0
    wanted.sort(key=lambda i: -rank(i.severity))
    top = wanted[0]
    more = len(wanted) - 1
    people = recipients(db, tenant.id, s)
    if not people:
        return 0
    send(
        tenant.id,
        people,
        {
            "issue": top.title,
            "agent": AGENT_NAMES.get(top.agent_key, top.agent_key),
            "severity": top.severity,
            "more": _more(more),
        },
    )
    return 1


# --- daily reports ----------------------------------------------------------------------------


SendReport = Callable[[uuid.UUID, list[tuple[str, str]], dict[str, str]], None]


def report_recipients(
    db: Session, tenant_id: uuid.UUID, cfg: dict[str, Any]
) -> list[tuple[str, str]]:
    """The report's own addresses, and the people who can see the agents if "team" is on."""
    people: dict[str, str] = {}
    if cfg.get("team"):
        people.update(
            {e.lower(): n for e, n in mail.tenant_recipients(db, tenant_id, "automation.view")}
        )
    for e in cfg.get("emails") or []:
        people.setdefault(str(e).lower(), str(e))
    return list(people.items())


def _money(takings: dict[str, float]) -> str:
    return ", ".join(f"{cur} {amt:,.2f}" for cur, amt in sorted(takings.items())) or "0"


def report_values(tenant: Tenant, day: date, b: dict[str, Any], cfg: dict[str, Any],
                  until: datetime | None) -> dict[str, str]:  # fmt: skip
    """The email's figures: one line per account selling, the rest summed up."""
    shown = [x for x in b["lines"] if x["own"] or x["sims"] or x["plans"]]
    quiet = sum(1 for x in b["lines"] if not (x["own"] or x["sims"] or x["plans"]))
    rows = []
    for x in sorted(shown, key=lambda x: (not x["own"], -x["sims"], x["name"])):
        label = f"{x['name']} (own shop)" if x["own"] else x["name"]
        extra = f", {x['plans']} plan(s) added" if x["plans"] else ""
        rows.append(f"{label}: {x['sims']} SIM(s){extra}")
    if quiet:
        rows.append(f"{quiet} other partner(s): none sold")
    tz = cfg.get("timezone") or "UTC"
    return {
        "day": day.strftime("%d %b %Y"),
        "period": f"up to {until.astimezone(zone(tz)).strftime('%H:%M')} {tz}" if until
        else f"whole day, {tz}",
        "sims": str(b["sims"]),
        "plans_added": str(b["plans"]),
        "takings": _money(b["takings"]),
        "breakdown": "\n".join(rows),
    }  # fmt: skip


def send_report(db: Session, tenant: Tenant, agent: AgentDef, send: SendReport,
                now: datetime | None = None) -> int:  # fmt: skip
    """Email the report for the day it covers now. Returns how many people it went to."""
    now = now or utcnow()
    setting = agent_setting(db, tenant.id, agent)
    cfg = report_config(setting)
    day, start, end = report_day(cfg, now)
    b = sales_breakdown(db, tenant, scope_of(db, tenant), start, end)
    people = report_recipients(db, tenant.id, cfg)
    if not people:
        return 0
    until = end if end < start + timedelta(days=1) else None
    send(tenant.id, people, report_values(tenant, day, b, cfg, until))
    return len(people)


def reports_due(db: Session, tenant: Tenant, now: datetime | None = None) -> list[AgentDef]:
    """Report agents whose send time has come today (in their zone) and that haven't sent."""
    if not settings_for(db, tenant.id).agents_on:
        return []
    if tenant.type is not TenantType.PLATFORM and not module_enabled(
        db, tenant.id, MODULE, PART_ALERTS
    ):
        return []
    now = now or utcnow()
    out = []
    for agent in agents_for(db, tenant):
        if not agent.report or not available(db, tenant, agent):
            continue
        s = agent_setting(db, tenant.id, agent)
        cfg = report_config(s)
        if not (s.enabled and cfg["email_on"]):
            continue
        local = _aware(now).astimezone(zone(cfg["timezone"]))
        try:
            hh, mm = (int(x) for x in str(cfg["send_at"]).split(":"))
        except ValueError:
            hh, mm = 23, 55
        if (local.hour, local.minute) < (hh, mm):
            continue
        if cfg.get("last_sent") == local.date().isoformat():
            continue
        out.append(agent)
    return out


def mark_sent(db: Session, tenant: Tenant, agent: AgentDef, now: datetime) -> None:
    """Remember the local day the report went out, so it goes once a day."""
    row = db.get(AutomationAgentSetting, (tenant.id, agent.key))
    if row is None:
        row = agent_setting(db, tenant.id, agent)
        db.add(row)
    cfg = report_config(row)
    local = _aware(now).astimezone(zone(cfg["timezone"]))
    params = dict(row.params or {})
    params["_report"] = {**cfg, "last_sent": local.date().isoformat()}
    row.params = params


def send_reports(db: Session, tenant: Tenant, send: SendReport, now: datetime | None = None) -> int:
    now = now or utcnow()
    sent = 0
    for agent in reports_due(db, tenant, now):
        # Marked first: a failing mail server never makes it send over and over.
        mark_sent(db, tenant, agent, now)
        sent += bool(send_report(db, tenant, agent, send, now))
    return sent


# --- worker -----------------------------------------------------------------------------------


def tick(db: Session, send: Send | None, send_rep: SendReport | None = None) -> int:
    """One round: run what is due, email what is new and the daily reports. Returns how many
    agents ran."""
    ran = 0
    for tenant in watching_tenants(db):
        for agent in due_agents(db, tenant):
            try:
                with db.begin_nested():
                    run_agent(db, tenant, agent)
                ran += 1
            except Exception:
                log.exception("Automation agent %s failed for %s", agent.key, tenant.id)
        if send is not None:
            try:
                email_new_issues(db, tenant, send)
            except Exception:
                log.exception("Automation email for %s failed", tenant.id)
        if send_rep is not None:
            try:
                with db.begin_nested():
                    send_reports(db, tenant, send_rep)
            except Exception:
                log.exception("Automation report for %s failed", tenant.id)
    prune(db)
    return ran


class Worker:
    """Runs a round every TICK_S seconds. A MySQL named lock keeps it to one process."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="automation", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def shutdown(self) -> None:
        self.stop.set()
        self.thread.join(timeout=5)

    def _loop(self) -> None:
        while not self.stop.wait(TICK_S):
            try:
                self.round()
            except Exception:
                log.exception("Automation round failed")

    def round(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with database.session() as db:
            if not db.execute(text("SELECT GET_LOCK(:n, 0)"), {"n": LOCK}).scalar():
                return
            try:
                tick(
                    db,
                    mailer(db, self.settings, database),
                    report_mailer(db, self.settings, database),
                )
                db.commit()
            finally:
                db.execute(text("SELECT RELEASE_LOCK(:n)"), {"n": LOCK})


def mailer(db: Session, settings: Settings, database: Database) -> Send:
    base = (settings.public_base_url or "http://localhost:5173").rstrip("/")

    def send(tenant_id: uuid.UUID, people: list[tuple[str, str]], values: dict[str, str]) -> None:
        mail.notify(
            db, settings, database, lambda fn, *a: fn(*a), tenant_id=tenant_id,
            key="automation_alert", recipients=people, fallback_url=base,
            values={**values, "issues_url": f"{base}/automation/issues"},
        )  # fmt: skip

    return send


def report_mailer(db: Session, settings: Settings, database: Database) -> SendReport:
    base = (settings.public_base_url or "http://localhost:5173").rstrip("/")

    def send(tenant_id: uuid.UUID, people: list[tuple[str, str]], values: dict[str, str]) -> None:
        mail.notify(
            db, settings, database, lambda fn, *a: fn(*a), tenant_id=tenant_id,
            key="automation_sales_report", recipients=people, fallback_url=base,
            values={**values, "report_url": f"{base}/automation?agent=sales"},
        )  # fmt: skip

    return send
