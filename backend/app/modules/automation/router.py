"""Automation (module "automation"): the monitoring agents, their report cards and issues.

- `automation.view`    see the agents, their report cards and the issues
- `automation.manage`  switch agents on or off, set their checks and limits, run them now, set
  email alerts
- `automation.issues`  acknowledge and resolve issues

Everything is the signed-in account's own: its agents watch it and the accounts below it (see
services/automation). Issues can be narrowed to one account below with `account`.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MailerDep, MetaDep, SessionContext, require
from app.models import (
    AutomationAgentSetting,
    AutomationIssue,
    AutomationRun,
    AutomationSettings,
    Tenant,
)
from app.models.automation import OPEN_ISSUE_STATUSES
from app.models.base import utcnow
from app.services import audit
from app.services import automation as svc
from app.services.tenancy import can_access
from app.services.tenants import module_enabled

router = APIRouter(prefix="/automation", tags=["automation"])

ViewCtx = Annotated[SessionContext, Depends(require("automation.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("automation.manage"))]
IssuesCtx = Annotated[SessionContext, Depends(require("automation.issues"))]
Severity = Literal["info", "warning", "critical"]
TREND = 14


def _tenant(db: Session, ctx: SessionContext) -> Tenant:
    t = db.get(Tenant, ctx.user.tenant_id)
    if t is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


def _agent(db: Session, tenant: Tenant, key: str) -> svc.AgentDef:
    agent = svc.BY_KEY.get(key)
    if agent is None or agent not in svc.agents_for(db, tenant):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return agent


def _record(
    db: Session, meta: MetaDep, ctx: SessionContext, action: str, entity_id: str,
    after: dict[str, Any] | None = None, before: dict[str, Any] | None = None,
) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="automation", entity_id=entity_id,
        before=before, after=after,
    )  # fmt: skip


# ================================================================ overview


class AutomationLimitOut(BaseModel):
    key: str
    value: int
    default: int
    min: int
    max: int


class AutomationCheckOut(BaseModel):
    key: str
    on: bool
    # ok, info, warning, critical, error, off; None: not run yet
    status: str | None
    found: int
    value: float | None
    limits: list[AutomationLimitOut]


class AutomationReportOut(BaseModel):
    """A report agent's daily email: when, for which day, to whom."""

    email_on: bool
    send_at: str  # HH:MM in timezone
    day: str  # today (so far, at send time) or yesterday (the whole day)
    timezone: str
    emails: list[str]
    # Also the people who can see the agents.
    team: bool
    last_sent: str | None  # local date it last went out
    # How many people get it now (team and addresses, no duplicates).
    recipients: int


class AutomationAgentOut(BaseModel):
    key: str
    lane: str
    icon: str
    module: str
    # The account has the module this agent watches.
    available: bool
    enabled: bool
    interval_minutes: int
    # ok, warning, critical, error (last run); idle (never run); off (switched off or no module)
    status: str
    score: int | None
    grade: str | None
    last_run_at: datetime | None
    next_run_at: datetime | None
    duration_ms: int | None
    stats: dict[str, Any]
    checks: list[AutomationCheckOut]
    open_issues: int
    critical_issues: int
    trend: list[int]
    # Report agents only.
    report: AutomationReportOut | None = None


class AutomationAccountIssues(BaseModel):
    id: uuid.UUID
    name: str
    open: int
    critical: int


class AutomationEmailSettings(BaseModel):
    # The master switch for every agent of the account.
    agents_on: bool
    email_on: bool
    email_min_severity: str
    extra_emails: list[str]
    # The module part "Email alerts" is on for the account (the account above can switch it off).
    allowed: bool
    # The module part "Watch accounts below" is on.
    network: bool


class AutomationOverview(BaseModel):
    agents: list[AutomationAgentOut]
    health: int | None
    active: int
    total: int
    open_issues: int
    by_severity: dict[str, int]
    last_run_at: datetime | None
    accounts_watched: int
    top_accounts: list[AutomationAccountIssues]
    emailed_24h: int
    settings: AutomationEmailSettings
    can_manage: bool
    can_handle: bool


def _settings_out(db: Session, tenant: Tenant) -> AutomationEmailSettings:
    s = svc.settings_for(db, tenant.id)
    platform = tenant.parent_id is None
    return AutomationEmailSettings(
        agents_on=s.agents_on,
        email_on=s.email_on,
        email_min_severity=s.email_min_severity,
        extra_emails=list(s.extra_emails or []),
        allowed=platform or module_enabled(db, tenant.id, svc.MODULE, svc.PART_ALERTS),
        network=platform or module_enabled(db, tenant.id, svc.MODULE, svc.PART_NETWORK),
    )


def _agent_out(
    db: Session, tenant: Tenant, agent: svc.AgentDef, last: AutomationRun | None,
    counts: dict[str, tuple[int, int]], trend: list[int],
) -> AutomationAgentOut:  # fmt: skip
    s = svc.agent_setting(db, tenant.id, agent)
    params = svc.merged_params(agent, s.params)
    avail = svc.available(db, tenant, agent)
    on = avail and s.enabled and svc.settings_for(db, tenant.id).agents_on
    checks = []
    for chk in agent.checks:
        p = params[chk.key]
        res = (last.checks or {}).get(chk.key, {}) if last else {}
        checks.append(
            AutomationCheckOut(
                key=chk.key,
                on=p["on"],
                status=("off" if not p["on"] else res.get("status")) if on else "off",
                found=int(res.get("found") or 0),
                value=res.get("value"),
                limits=[
                    AutomationLimitOut(
                        key=lim.key, value=p[lim.key], default=lim.default, min=lim.lo, max=lim.hi
                    )
                    for lim in chk.limits
                ],
            )
        )  # fmt: skip
    if not on:
        state = "off"
    elif last is None:
        state = "idle"
    else:
        state = last.status
    open_n, crit = counts.get(agent.key, (0, 0))
    return AutomationAgentOut(
        key=agent.key, lane=agent.lane, icon=agent.icon, module=agent.module, available=avail,
        enabled=s.enabled, interval_minutes=s.interval_minutes, status=state,
        score=last.score if last and on else None,
        grade=svc.grade(last.score) if last and on else None,
        last_run_at=last.started_at if last else None,
        next_run_at=(last.started_at + timedelta(minutes=s.interval_minutes)) if last and on
        else None,
        duration_ms=last.duration_ms if last else None,
        stats=(last.stats or {}) if last else {}, checks=checks, open_issues=open_n,
        critical_issues=crit, trend=trend, report=_report_out(db, tenant, s) if agent.report
        else None,
    )  # fmt: skip


def _report_out(db: Session, tenant: Tenant, s: AutomationAgentSetting) -> AutomationReportOut:
    cfg = svc.report_config(s)
    return AutomationReportOut(
        email_on=bool(cfg["email_on"]), send_at=str(cfg["send_at"]), day=str(cfg["day"]),
        timezone=str(cfg["timezone"]), emails=list(cfg["emails"]), team=bool(cfg["team"]),
        last_sent=cfg.get("last_sent"),
        recipients=len(svc.report_recipients(db, tenant.id, cfg)),
    )  # fmt: skip


def _trend(db: Session, tenant_id: uuid.UUID, key: str) -> list[int]:
    rows = db.scalars(
        select(AutomationRun.score)
        .where(AutomationRun.tenant_id == tenant_id, AutomationRun.agent_key == key)
        .order_by(AutomationRun.id.desc())
        .limit(TREND)
    ).all()
    return list(reversed(rows))


@router.get("", response_model=AutomationOverview)
def overview(db: DbDep, ctx: ViewCtx) -> AutomationOverview:
    tenant = _tenant(db, ctx)
    last = svc.last_runs(db, tenant.id)
    I = AutomationIssue  # noqa: E741
    open_q = (I.tenant_id == tenant.id, I.status.in_(OPEN_ISSUE_STATUSES))
    counts: dict[str, tuple[int, int]] = {}
    sev: dict[str, int] = {"info": 0, "warning": 0, "critical": 0}
    for key, severity, n in db.execute(
        select(I.agent_key, I.severity, func.count())
        .where(*open_q)
        .group_by(I.agent_key, I.severity)
    ).all():
        o, c = counts.get(key, (0, 0))
        counts[key] = (o + n, c + (n if severity == "critical" else 0))
        sev[severity] = sev.get(severity, 0) + n
    agents = [
        _agent_out(db, tenant, a, last.get(a.key), counts, _trend(db, tenant.id, a.key))
        for a in svc.agents_for(db, tenant)
    ]
    scored = [a.score for a in agents if a.score is not None]
    top = _top_accounts(db, tenant.id)
    emailed = db.scalar(
        select(func.count()).where(
            I.tenant_id == tenant.id, I.emailed.is_(True),
            I.first_seen_at >= utcnow() - timedelta(hours=24),
        )
    )  # fmt: skip
    return AutomationOverview(
        agents=agents,
        health=round(sum(scored) / len(scored)) if scored else None,
        active=sum(1 for a in agents if a.status != "off"),
        total=len(agents),
        open_issues=sum(sev.values()),
        by_severity=sev,
        last_run_at=max((r.started_at for r in last.values()), default=None),
        accounts_watched=len(svc.scope_of(db, tenant)),
        top_accounts=top,
        emailed_24h=emailed or 0,
        settings=_settings_out(db, tenant),
        can_manage="automation.manage" in ctx.permissions,
        can_handle="automation.issues" in ctx.permissions,
    )


def _top_accounts(db: Session, tenant_id: uuid.UUID) -> list[AutomationAccountIssues]:
    I = AutomationIssue  # noqa: E741
    rows = db.execute(
        select(I.subject_tenant_id, I.severity, func.count())
        .where(
            I.tenant_id == tenant_id,
            I.status.in_(OPEN_ISSUE_STATUSES),
            I.subject_tenant_id.is_not(None),
        )
        .group_by(I.subject_tenant_id, I.severity)
    ).all()
    agg: dict[uuid.UUID, list[int]] = {}
    for tid, severity, n in rows:
        a = agg.setdefault(tid, [0, 0])
        a[0] += n
        a[1] += n if severity == "critical" else 0
    names = {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(list(agg))))}
    out = [AutomationAccountIssues(id=k, name=names.get(k, "?"), open=v[0], critical=v[1])
           for k, v in agg.items()]  # fmt: skip
    out.sort(key=lambda a: (-a.critical, -a.open, a.name))
    return out[:6]


# ================================================================ one agent


class AutomationRunOut(BaseModel):
    id: int
    trigger: str
    started_at: datetime
    duration_ms: int
    status: str
    score: int
    grade: str
    checks: dict[str, Any]
    stats: dict[str, Any]


def _run_out(r: AutomationRun) -> AutomationRunOut:
    return AutomationRunOut(
        id=r.id, trigger=r.trigger, started_at=r.started_at, duration_ms=r.duration_ms,
        status=r.status, score=r.score, grade=svc.grade(r.score), checks=r.checks or {},
        stats=r.stats or {},
    )  # fmt: skip


@router.get("/agents/{key}/runs", response_model=list[AutomationRunOut])
def agent_runs(
    key: str, db: DbDep, ctx: ViewCtx, limit: Annotated[int, Query(ge=1, le=100)] = 20
) -> list[AutomationRunOut]:
    tenant = _tenant(db, ctx)
    agent = _agent(db, tenant, key)
    rows = db.scalars(
        select(AutomationRun)
        .where(AutomationRun.tenant_id == tenant.id, AutomationRun.agent_key == agent.key)
        .order_by(AutomationRun.id.desc())
        .limit(limit)
    )
    return [_run_out(r) for r in rows]


@router.post("/agents/{key}/run", response_model=AutomationRunOut)
def run_agent(key: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> AutomationRunOut:
    tenant = _tenant(db, ctx)
    agent = _agent(db, tenant, key)
    if not svc.available(db, tenant, agent):
        raise HTTPException(status.HTTP_409_CONFLICT, "module_off")
    if not svc.settings_for(db, tenant.id).agents_on:
        raise HTTPException(status.HTTP_409_CONFLICT, "agents_off")
    run = svc.run_agent(db, tenant, agent, "manual")
    _record(db, meta, ctx, "automation.run", agent.key, {"score": run.score})
    return _run_out(run)


class AutomationReportSent(BaseModel):
    recipients: int


@router.post("/agents/{key}/send-report", response_model=AutomationReportSent)
def send_report(
    key: str, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> AutomationReportSent:
    """Email a report agent's report now (the day it covers at this moment), to check it.
    The daily email still goes at its time."""
    tenant = _tenant(db, ctx)
    agent = _agent(db, tenant, key)
    if not agent.report:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if not svc.available(db, tenant, agent):
        raise HTTPException(status.HTTP_409_CONFLICT, "module_off")
    if tenant.parent_id is not None and not module_enabled(
        db, tenant.id, svc.MODULE, svc.PART_ALERTS
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "emails_off")
    base = (mailer.settings.public_base_url or mailer.fallback_url).rstrip("/")

    def send(tid: uuid.UUID, people: list[tuple[str, str]], values: dict[str, str]) -> None:
        mailer.send(tid, "automation_sales_report", people,
                    {**values, "report_url": f"{base}/automation?agent={agent.key}"})  # fmt: skip

    n = svc.send_report(db, tenant, agent, send)
    if not n:
        raise HTTPException(status.HTTP_409_CONFLICT, "no_recipients")
    _record(db, meta, ctx, "automation.report.send", agent.key, {"recipients": n})
    return AutomationReportSent(recipients=n)


class AutomationRunAll(BaseModel):
    ran: int


@router.post("/run", response_model=AutomationRunAll)
def run_all(db: DbDep, meta: MetaDep, ctx: ManageCtx) -> AutomationRunAll:
    tenant = _tenant(db, ctx)
    runs = svc.run_all(db, tenant, "manual")
    _record(db, meta, ctx, "automation.run_all", str(tenant.id), {"ran": len(runs)})
    return AutomationRunAll(ran=len(runs))


class AutomationCheckIn(BaseModel):
    on: bool = True
    limits: dict[str, int] = Field(default_factory=dict)


class AutomationReportIn(BaseModel):
    email_on: bool = True
    send_at: str = Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
    day: Literal["today", "yesterday"] = "today"
    timezone: str = Field("UTC", max_length=64)
    emails: list[EmailStr] = Field(default_factory=list, max_length=svc.MAX_REPORT_EMAILS)
    team: bool = True


class AutomationAgentIn(BaseModel):
    enabled: bool
    interval_minutes: int = Field(ge=1, le=1440)
    checks: dict[str, AutomationCheckIn] = Field(default_factory=dict)
    # Report agents: the daily email (left out: unchanged).
    report: AutomationReportIn | None = None


@router.put("/agents/{key}", response_model=AutomationAgentOut)
def save_agent(
    key: str, body: AutomationAgentIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> AutomationAgentOut:
    tenant = _tenant(db, ctx)
    agent = _agent(db, tenant, key)
    row = db.get(AutomationAgentSetting, (tenant.id, agent.key))
    before = None
    if row is None:
        row = svc.agent_setting(db, tenant.id, agent)
        db.add(row)
    else:
        before = {"enabled": row.enabled, "interval_minutes": row.interval_minutes,
                  "params": row.params}  # fmt: skip
    known = {c.key: c for c in agent.checks}
    params: dict[str, Any] = {}
    for ck, cin in body.checks.items():
        if ck not in known:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["unknown_check"])
        params[ck] = {"on": cin.on, **{k: v for k, v in cin.limits.items()
                                      if k in {lim.key for lim in known[ck].limits}}}  # fmt: skip
    row.enabled = body.enabled
    row.interval_minutes = body.interval_minutes
    if agent.report:
        cfg = svc.report_config(row)
        if body.report is not None:
            r = body.report
            if not svc.valid_zone(r.timezone):
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["timezone"])
            changed_when = (r.send_at, r.timezone) != (cfg["send_at"], cfg["timezone"])
            cfg = {**cfg, "email_on": r.email_on, "send_at": r.send_at, "day": r.day,
                   "timezone": r.timezone, "team": r.team,
                   "emails": sorted({str(e).lower() for e in r.emails})}  # fmt: skip
            if changed_when:
                # A new time can send again today: later today, as now chosen.
                cfg["last_sent"] = None
        params["_report"] = cfg
    # Clamped to each limit's range, so what is saved is what runs.
    merged = svc.merged_params(agent, params)
    row.params = merged
    row.updated_by = ctx.user.email
    if not body.enabled:
        # Its open issues would never close: close them now.
        for i in db.scalars(
            select(AutomationIssue).where(
                AutomationIssue.tenant_id == tenant.id,
                AutomationIssue.agent_key == agent.key,
                AutomationIssue.status.in_(OPEN_ISSUE_STATUSES),
            )
        ):
            i.status, i.resolved_at, i.resolved_by = "resolved", utcnow(), ctx.user.email
            i.note = "Agent switched off"
    _record(db, meta, ctx, "automation.agent.update", agent.key,
            {"enabled": row.enabled, "interval_minutes": row.interval_minutes, "params": merged},
            before)  # fmt: skip
    db.flush()
    last = svc.last_runs(db, tenant.id).get(agent.key)
    I = AutomationIssue  # noqa: E741
    n = db.execute(
        select(func.count(), func.sum(case((I.severity == "critical", 1), else_=0))).where(
            I.tenant_id == tenant.id, I.agent_key == agent.key,
            I.status.in_(OPEN_ISSUE_STATUSES),
        )
    ).one()  # fmt: skip
    counts = {agent.key: (int(n[0] or 0), int(n[1] or 0))}
    return _agent_out(db, tenant, agent, last, counts, _trend(db, tenant.id, agent.key))


# ================================================================ master switch


class AutomationPowerIn(BaseModel):
    agents_on: bool


@router.put("/power", response_model=AutomationEmailSettings)
def set_power(
    body: AutomationPowerIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> AutomationEmailSettings:
    """Switch every agent of the account off (or back on) at once. Each agent keeps its own
    on/off choice, so switching back on returns to how they were."""
    tenant = _tenant(db, ctx)
    row = db.get(AutomationSettings, tenant.id)
    if row is None:
        row = svc.settings_for(db, tenant.id)
        db.add(row)
    before = row.agents_on
    row.agents_on = body.agents_on
    row.updated_by = ctx.user.email
    closed = 0
    if not body.agents_on:
        # Nothing will check them again, so they would never close by themselves.
        for i in db.scalars(
            select(AutomationIssue).where(
                AutomationIssue.tenant_id == tenant.id,
                AutomationIssue.status.in_(OPEN_ISSUE_STATUSES),
            )
        ):
            i.status, i.resolved_at, i.resolved_by = "resolved", utcnow(), ctx.user.email
            i.note = "All agents switched off"
            closed += 1
    after = {"agents_on": row.agents_on, "issues_closed": closed}
    _record(db, meta, ctx, "automation.power", str(tenant.id), after, {"agents_on": before})
    db.flush()
    return _settings_out(db, tenant)


# ================================================================ email settings


class AutomationEmailSettingsIn(BaseModel):
    email_on: bool
    email_min_severity: Severity
    extra_emails: list[EmailStr] = Field(default_factory=list, max_length=20)


@router.put("/settings", response_model=AutomationEmailSettings)
def save_settings(
    body: AutomationEmailSettingsIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> AutomationEmailSettings:
    tenant = _tenant(db, ctx)
    row = db.get(AutomationSettings, tenant.id)
    if row is None:
        row = svc.settings_for(db, tenant.id)
        db.add(row)
    row.email_on = body.email_on
    row.email_min_severity = body.email_min_severity
    row.extra_emails = sorted({str(e).lower() for e in body.extra_emails})
    row.updated_by = ctx.user.email
    _record(db, meta, ctx, "automation.settings.update", str(tenant.id),
            {"email_on": row.email_on, "email_min_severity": row.email_min_severity,
             "extra_emails": row.extra_emails})  # fmt: skip
    db.flush()
    return _settings_out(db, tenant)


# ================================================================ issues


class AutomationIssueOut(BaseModel):
    id: str
    agent_key: str
    check_key: str
    severity: str
    status: str
    title: str
    data: dict[str, Any]
    subject: str | None
    account_id: uuid.UUID | None
    account_name: str | None
    link: str | None
    count: int
    first_seen_at: datetime
    last_seen_at: datetime
    acknowledged_at: datetime | None
    acknowledged_by: str | None
    resolved_at: datetime | None
    resolved_by: str | None
    note: str | None


class AutomationIssuePage(BaseModel):
    items: list[AutomationIssueOut]
    total: int
    counts: dict[str, int]


def _issue_out(i: AutomationIssue, names: dict[uuid.UUID, str]) -> AutomationIssueOut:
    return AutomationIssueOut(
        id=i.id, agent_key=i.agent_key, check_key=i.check_key, severity=i.severity,
        status=i.status, title=i.title, data=i.data or {}, subject=i.subject,
        account_id=i.subject_tenant_id,
        account_name=names.get(i.subject_tenant_id) if i.subject_tenant_id else None,
        link=i.link, count=i.count, first_seen_at=i.first_seen_at, last_seen_at=i.last_seen_at,
        acknowledged_at=i.acknowledged_at, acknowledged_by=i.acknowledged_by,
        resolved_at=i.resolved_at, resolved_by=i.resolved_by, note=i.note,
    )  # fmt: skip


def _names(db: Session, ids: set[uuid.UUID | None]) -> dict[uuid.UUID, str]:
    real = [i for i in ids if i is not None]
    if not real:
        return {}
    return {t.id: t.name for t in db.scalars(select(Tenant).where(Tenant.id.in_(real)))}


@router.get("/issues", response_model=AutomationIssuePage)
def issues(
    db: DbDep,
    ctx: ViewCtx,
    state: Annotated[
        Literal["open", "acknowledged", "resolved", "active", "all"], Query()
    ] = "active",
    agent: str | None = None,
    severity: Severity | None = None,
    account: uuid.UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AutomationIssuePage:
    tenant = _tenant(db, ctx)
    I = AutomationIssue  # noqa: E741
    where: list[Any] = [I.tenant_id == tenant.id]
    if account is not None:
        if not can_access(db, tenant.id, account):
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        where.append(I.subject_tenant_id == account)
    if agent:
        where.append(I.agent_key == agent)
    if severity:
        where.append(I.severity == severity)
    counts = {
        s: int(n)
        for s, n in db.execute(select(I.status, func.count()).where(*where).group_by(I.status))
    }
    if state == "active":
        where.append(I.status.in_(OPEN_ISSUE_STATUSES))
    elif state != "all":
        where.append(I.status == state)
    total = db.scalar(select(func.count()).where(*where)) or 0
    sev_rank = func.field(I.severity, "critical", "warning", "info")
    order = [I.resolved_at.desc()] if state == "resolved" else [sev_rank, I.last_seen_at.desc()]
    rows = list(db.scalars(select(I).where(*where).order_by(*order).limit(limit).offset(offset)))
    names = _names(db, {r.subject_tenant_id for r in rows})
    return AutomationIssuePage(
        items=[_issue_out(r, names) for r in rows], total=total, counts=counts
    )


class AutomationIssueAction(BaseModel):
    note: str | None = Field(default=None, max_length=500)


@router.post("/issues/{issue_id}/{action}", response_model=AutomationIssueOut)
def act_on_issue(
    issue_id: str,
    action: Literal["acknowledge", "resolve", "reopen"],
    body: AutomationIssueAction,
    db: DbDep,
    meta: MetaDep,
    ctx: IssuesCtx,
) -> AutomationIssueOut:
    tenant = _tenant(db, ctx)
    i = db.get(AutomationIssue, issue_id)
    if i is None or i.tenant_id != tenant.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    now = utcnow()
    if action == "acknowledge":
        if i.status != "open":
            raise HTTPException(status.HTTP_409_CONFLICT, "not_open")
        i.status, i.acknowledged_at, i.acknowledged_by = "acknowledged", now, ctx.user.email
    elif action == "resolve":
        if i.status == "resolved":
            raise HTTPException(status.HTTP_409_CONFLICT, "already_resolved")
        i.status, i.resolved_at, i.resolved_by = "resolved", now, ctx.user.email
    else:
        if i.status != "resolved":
            raise HTTPException(status.HTTP_409_CONFLICT, "not_resolved")
        # Only while the same problem isn't already open again.
        again = db.scalar(
            select(AutomationIssue.id).where(
                AutomationIssue.tenant_id == tenant.id,
                AutomationIssue.dedupe_key == i.dedupe_key,
                AutomationIssue.status.in_(OPEN_ISSUE_STATUSES),
            )
        )
        if again is not None:
            raise HTTPException(status.HTTP_409_CONFLICT, "open_again")
        i.status, i.resolved_at, i.resolved_by = "open", None, None
    if body.note is not None:
        i.note = body.note.strip() or None
    _record(db, meta, ctx, f"automation.issue.{action}", i.id, {"title": i.title})
    db.flush()
    return _issue_out(i, _names(db, {i.subject_tenant_id}))
