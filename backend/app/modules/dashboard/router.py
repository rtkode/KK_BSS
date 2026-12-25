"""The platform dashboard: one call that pulls together partners, suppliers, SIM stock, rate
cards, database health and API traffic, plus what happened in the last 24 hours."""

from __future__ import annotations

import logging
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import ColumnElement, func, select, text

from app.core.deps import DbDep, SessionContext, require_any
from app.models import (
    ApiCredential,
    ApiRequestLog,
    AuditLog,
    AuthSession,
    DbAlert,
    DbBackup,
    GeoNetwork,
    MailSettings,
    SimCard,
    SimEvent,
    SimImportBatch,
    Supplier,
    SupplierConnection,
    SupplierCountry,
    Tenant,
    User,
)
from app.models.base import utcnow
from app.models.platform import ApiCredentialStatus, TenantStatus, TenantType, UserStatus
from app.models.s2p import PROFILE
from app.modules.inventory.router import StockView
from app.modules.inventory.router import summary as stock_summary
from app.modules.suppliers.rates import rates_overview
from app.modules.suppliers.router import _platform
from app.services import db_monitor as mon
from app.services.tenancy import limit_for, visible_tenant_ids

log = logging.getLogger(__name__)
router = APIRouter(prefix="/dashboard", tags=["dashboard"])

DAY = timedelta(hours=24)
TREND_DAYS = 14
# Sign-ins and the like: they'd crowd out the changes people actually made.
ROUTINE = ("auth.login", "auth.logout", "auth.mfa_passed", "auth.login_code_sent")


# Any of these opens the platform dashboard; each part then follows its own right, so a person
# with a custom role sees the same dashboard as the super admin, less what they can't open.
SETTINGS = "platform.settings.view"
OPENS = (SETTINGS, "tenants.view", "suppliers.view", "inventory.view")


def _staff(
    ctx: Annotated[SessionContext, Depends(require_any(*OPENS))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


StaffCtx = Annotated[SessionContext, Depends(_staff)]


class PartnersOut(BaseModel):
    total: int
    active: int
    onboarding: int
    suspended: int
    resellers: int
    live_api: int
    new_24h: int


class UsersOut(BaseModel):
    total: int
    active: int
    online: int
    logins_24h: int
    failed_24h: int


class SuppliersOut(BaseModel):
    total: int
    active: int
    draft: int
    s2p: int
    profiles: int
    countries: int
    networks: int
    connections: dict[str, int]  # by environment
    with_rates: int
    rate_gaps: int
    changes_scheduled: int


class DayPoint(BaseModel):
    day: date
    added: int
    activated: int


class LowStock(BaseModel):
    supplier_id: str
    supplier_name: str
    form_factor: str
    available: int
    min_available: int
    state: str


class InventoryOut(BaseModel):
    total: int
    by_status: dict[str, int]
    by_form: dict[str, int]
    available_by_form: dict[str, int] = {}
    by_source: dict[str, int]
    expiring: int
    added_24h: int
    activated_24h: int
    assigned_24h: int
    low: list[LowStock]
    trend: list[DayPoint]


class DatabaseOut(BaseModel):
    ok: bool
    status: str  # healthy, degraded, critical, unknown
    score: int | None
    version: str
    qps: float | None
    connections: int | None
    max_connections: int | None
    avg_latency_ms: float | None
    size_bytes: int | None
    last_backup_at: datetime | None
    open_alerts: int
    critical_alerts: int


class HourPoint(BaseModel):
    at: datetime
    ok: int
    errors: int


class ApiOut(BaseModel):
    requests_24h: int
    errors_24h: int  # 5xx
    rejected_24h: int  # 4xx
    avg_ms: float | None
    live_keys: int
    sandbox_keys: int
    last_request_at: datetime | None
    hourly: list[HourPoint]


class MailOut(BaseModel):
    enabled: bool
    last_test_ok: bool | None
    last_test_at: datetime | None


class EventOut(BaseModel):
    at: datetime
    level: str  # critical, warning, info, success
    kind: str
    params: dict[str, str | int] = {}
    link: str | None = None


class ActivityOut(BaseModel):
    at: datetime
    actor: str | None
    action: str
    entity_type: str | None


class DashboardOut(BaseModel):
    """A part is null when the caller has no right to it."""

    generated_at: datetime
    partners: PartnersOut | None
    users: UsersOut | None
    suppliers: SuppliersOut | None
    inventory: InventoryOut | None
    database: DatabaseOut | None
    api: ApiOut | None
    mail: MailOut | None
    events: list[EventOut]
    activity: list[ActivityOut] | None


def _count(db: DbDep, stmt: Any) -> int:
    return int(db.scalar(stmt) or 0)


def _partners(db: DbDep, ctx: SessionContext, since: datetime) -> PartnersOut:
    # Someone limited to some partners counts only those.
    mine = [Tenant.type != TenantType.PLATFORM,
            Tenant.id.in_(visible_tenant_ids(db, ctx.user.tenant_id))]  # fmt: skip
    rows = db.execute(
        select(Tenant.type, Tenant.status, func.count())
        .where(*mine)
        .group_by(Tenant.type, Tenant.status)
    ).all()
    st: Counter[str] = Counter()
    resellers = 0
    for typ, status, n in rows:
        st[str(status)] += n
        resellers += n if typ == TenantType.RESELLER else 0
    return PartnersOut(
        total=sum(st.values()),
        active=st[TenantStatus.ACTIVE],
        onboarding=st[TenantStatus.ONBOARDING],
        suspended=st[TenantStatus.SUSPENDED],
        resellers=resellers,
        live_api=_count(db, select(func.count()).select_from(Tenant).where(
            *mine, Tenant.live_api_approved_at.is_not(None))),
        new_24h=_count(db, select(func.count()).select_from(Tenant).where(
            *mine, Tenant.created_at >= since)),
    )  # fmt: skip


def _users(db: DbDep, now: datetime, since: datetime) -> UsersOut:
    def actions(name: str) -> int:
        return _count(db, select(func.count()).select_from(AuditLog).where(
            AuditLog.action == name, AuditLog.created_at >= since))  # fmt: skip

    return UsersOut(
        total=_count(db, select(func.count()).select_from(User)),
        active=_count(db, select(func.count()).select_from(User).where(
            User.status == UserStatus.ACTIVE)),
        online=_count(db, select(func.count(func.distinct(AuthSession.user_id))).where(
            AuthSession.expires_at > now,
            AuthSession.last_seen_at >= now - timedelta(minutes=15))),
        logins_24h=actions("auth.login"),
        failed_24h=actions("auth.login_failed") + actions("auth.mfa_failed"),
    )  # fmt: skip


def _suppliers(db: DbDep, ctx: SessionContext) -> SuppliersOut:
    kinds = db.execute(select(Supplier.kind, Supplier.status, func.count())
                       .group_by(Supplier.kind, Supplier.status)).all()  # fmt: skip
    plain: Counter[str] = Counter()
    s2p = profiles = 0
    for kind, status, n in kinds:
        if kind == "s2p":
            s2p += n
        elif kind == PROFILE:
            profiles += n
        else:
            plain[status] += n
    countries = _count(db, select(func.count(func.distinct(SupplierCountry.country_iso2)))
                       .join(Supplier, Supplier.id == SupplierCountry.supplier_id)
                       .where(Supplier.kind != PROFILE, Supplier.status == "active"))  # fmt: skip
    conns = {str(k): int(v) for k, v in db.execute(
        select(SupplierConnection.environment, func.count())
        .group_by(SupplierConnection.environment)).all()}  # fmt: skip
    cards = [x for x in rates_overview(db, ctx) if x.kind != PROFILE]
    return SuppliersOut(
        total=sum(plain.values()),
        active=plain["active"],
        draft=plain["draft"],
        s2p=s2p,
        profiles=profiles,
        countries=countries,
        networks=_count(db, select(func.count()).select_from(GeoNetwork)),
        connections=conns,
        with_rates=sum(1 for x in cards if x.current),
        rate_gaps=sum(x.served_no_rate for x in cards),
        changes_scheduled=sum(1 for x in cards if x.next_change),
    )


def _inventory(db: DbDep, ctx: SessionContext, since: datetime) -> InventoryOut:
    s = stock_summary(db, StockView(ctx, None))  # the dashboard is platform-only

    def moved(to: str) -> int:
        return _count(db, select(func.count()).select_from(SimEvent).where(
            SimEvent.at >= since, SimEvent.to_status == to))  # fmt: skip

    today = date.today()
    start = today - timedelta(days=TREND_DAYS - 1)
    added = {d: n for d, n in db.execute(
        select(func.date(SimCard.created_at), func.count())
        .where(SimCard.created_at >= datetime.combine(start, datetime.min.time()))
        .group_by(func.date(SimCard.created_at))).all()}  # fmt: skip
    activated = {d: n for d, n in db.execute(
        select(func.date(SimEvent.at), func.count())
        .where(SimEvent.at >= datetime.combine(start, datetime.min.time()),
               SimEvent.to_status == "active")
        .group_by(func.date(SimEvent.at))).all()}  # fmt: skip
    trend = []
    for i in range(TREND_DAYS):
        d = start + timedelta(days=i)
        trend.append(
            DayPoint(day=d, added=int(added.get(d, 0)), activated=int(activated.get(d, 0)))
        )
    return InventoryOut(
        total=s.total,
        by_status=s.by_status,
        by_form={f: sum(v.values()) for f, v in s.by_form.items()},
        available_by_form={f: v.get("available", 0) for f, v in s.by_form.items()},
        by_source={k: sum(v.values()) for k, v in s.by_source.items()},
        expiring=s.expiring,
        added_24h=_count(db, select(func.count()).select_from(SimCard).where(
            SimCard.created_at >= since)),
        activated_24h=moved("active"),
        assigned_24h=moved("assigned"),
        low=[LowStock(supplier_id=a.supplier_id, supplier_name=a.supplier_name,
                      form_factor=a.form_factor, available=a.available,
                      min_available=a.min_available, state=a.state) for a in s.alerts],
        trend=trend,
    )  # fmt: skip


def _database(db: DbDep) -> DatabaseOut:
    version = str(db.execute(text("SELECT VERSION()")).scalar_one()).split("-")[0]
    open_alerts = list(db.scalars(select(DbAlert).where(DbAlert.resolved_at.is_(None))))
    last_ok = db.scalar(select(func.max(DbBackup.finished_at)).where(DbBackup.status == "ok"))
    base: dict[str, Any] = {
        "ok": True, "version": version, "last_backup_at": last_ok,
        "open_alerts": len(open_alerts),
        "critical_alerts": sum(a.severity == "critical" for a in open_alerts),
    }  # fmt: skip
    try:
        sample = mon.fresh_sample(db)
        checks = mon.health_checks(db, sample)
    except Exception:  # the monitor can't read the server's stats: still show what we know
        log.exception("Dashboard could not read the database health")
        return DatabaseOut(status="unknown", score=None, qps=None, connections=None,
                           max_connections=None, avg_latency_ms=None, size_bytes=None,
                           **base)  # fmt: skip
    level = (
        "critical" if any(c["level"] == "critical" for c in checks)
        else "degraded" if any(c["level"] == "warning" for c in checks) else "healthy"
    )  # fmt: skip
    return DatabaseOut(
        status=level, score=mon.score(checks), qps=sample.qps, connections=sample.connections,
        max_connections=sample.max_connections, avg_latency_ms=sample.avg_latency_ms,
        size_bytes=sample.size_bytes, **base,
    )  # fmt: skip


def _api(db: DbDep, now: datetime, since: datetime) -> ApiOut:
    hour = func.floor(func.unix_timestamp(ApiRequestLog.created_at) / 3600)
    rows = db.execute(
        select(hour, func.sum(ApiRequestLog.status_code < 400),
               func.sum(ApiRequestLog.status_code >= 400))
        .where(ApiRequestLog.created_at >= since).group_by(hour)
    ).all()  # fmt: skip
    by_hour = {int(h): (int(ok or 0), int(bad or 0)) for h, ok, bad in rows}
    top = int(now.timestamp() // 3600)
    hourly = []
    for h in range(top - 23, top + 1):
        ok, bad = by_hour.get(h, (0, 0))
        hourly.append(HourPoint(at=datetime.fromtimestamp(h * 3600, tz=now.tzinfo), ok=ok,
                                errors=bad))  # fmt: skip
    agg = db.execute(
        select(func.count(), func.sum(ApiRequestLog.status_code >= 500),
               func.sum((ApiRequestLog.status_code >= 400) & (ApiRequestLog.status_code < 500)),
               func.avg(ApiRequestLog.duration_ms), func.max(ApiRequestLog.created_at))
        .where(ApiRequestLog.created_at >= since)
    ).one()  # fmt: skip
    keys = {str(k): int(v) for k, v in db.execute(
        select(ApiCredential.environment, func.count())
        .where(ApiCredential.status == ApiCredentialStatus.ACTIVE)
        .group_by(ApiCredential.environment)).all()}  # fmt: skip
    last = agg[4] or db.scalar(select(func.max(ApiRequestLog.created_at)))
    return ApiOut(
        requests_24h=int(agg[0] or 0), errors_24h=int(agg[1] or 0), rejected_24h=int(agg[2] or 0),
        avg_ms=round(float(agg[3]), 1) if agg[3] is not None else None,
        live_keys=keys.get("live", 0), sandbox_keys=keys.get("sandbox", 0),
        last_request_at=last, hourly=hourly,
    )  # fmt: skip


def _mail(db: DbDep, ctx: SessionContext) -> MailOut:
    m = db.scalar(select(MailSettings).where(MailSettings.tenant_id == ctx.user.tenant_id))
    if m is None:
        return MailOut(enabled=False, last_test_ok=None, last_test_at=None)
    return MailOut(enabled=m.enabled, last_test_ok=m.last_test_ok, last_test_at=m.last_test_at)


# Changes worth a line in the feed: the right that shows them, how they look, and their text.
NOTABLE = {
    "partner.activated": ("tenants.view", "success", "partner_activated"),
    "partner.onboarding_started": ("tenants.view", "info", "partner_onboarding"),
    "tenant.suspended": ("tenants.view", "warning", "partner_suspended"),
    "tenant.live_api_approved": ("tenants.view", "success", "partner_live"),
    "supplier.created": ("suppliers.view", "info", "supplier_created"),
    "supplier.rates.published": ("suppliers.view", "success", "rates_published"),
    "partner.stock_allocated": ("inventory.view", "info", "stock_allocated"),
}


def _log_scope(db: DbDep, ctx: SessionContext) -> list[ColumnElement[bool]]:
    """The change log rows the caller may see: as on the audit log page."""
    if SETTINGS in ctx.permissions:
        return []
    return [AuditLog.tenant_id.in_(visible_tenant_ids(db, ctx.user.tenant_id))]


def _stock_events(db: DbDep, now: datetime, since: datetime, inv: InventoryOut) -> list[EventOut]:
    ev: list[EventOut] = []
    for s in inv.low:
        ev.append(EventOut(at=now, level="critical" if s.state == "out" else "warning",
                           kind=f"stock_{s.state}",
                           params={"supplier": s.supplier_name, "form": s.form_factor,
                                   "available": s.available, "min": s.min_available},
                           link="/inventory"))  # fmt: skip
    if inv.expiring:
        ev.append(EventOut(at=now, level="warning", kind="sims_expiring",
                           params={"count": inv.expiring}, link="/inventory"))  # fmt: skip
    for b in db.scalars(select(SimImportBatch).where(SimImportBatch.created_at >= since)
                        .order_by(SimImportBatch.created_at.desc()).limit(5)):  # fmt: skip
        sup = db.get(Supplier, b.supplier_id)
        ev.append(EventOut(at=b.created_at, level="success", kind="sims_loaded",
                           params={"count": b.loaded, "supplier": sup.name if sup else ""},
                           link="/inventory"))  # fmt: skip
    return ev


def _contract_events(db: DbDep, now: datetime) -> list[EventOut]:
    ev: list[EventOut] = []
    soon = date.today() + timedelta(days=30)
    for sp in db.scalars(select(Supplier).where(
            Supplier.kind != PROFILE, Supplier.status == "active",
            Supplier.contract_end.is_not(None), Supplier.contract_end <= soon)):  # fmt: skip
        assert sp.contract_end is not None
        ev.append(EventOut(at=now, level="warning", kind="contract_ending",
                           params={"supplier": sp.name, "date": sp.contract_end.isoformat()},
                           link=f"/suppliers/{sp.id}"))  # fmt: skip
    return ev


def _events(db: DbDep, ctx: SessionContext, now: datetime, since: datetime,
            inv: InventoryOut | None, api: ApiOut | None, users: UsersOut | None,
            ) -> list[EventOut]:  # fmt: skip
    """What happened in the last 24 hours, from the areas the caller may see."""
    ev: list[EventOut] = []
    if SETTINGS in ctx.permissions:
        for a in db.scalars(select(DbAlert).where(DbAlert.opened_at >= since)
                            .order_by(DbAlert.opened_at.desc()).limit(10)):  # fmt: skip
            ev.append(EventOut(at=a.opened_at, level=a.severity, kind="db_alert",
                               params={"message": a.message,
                                       "state": "resolved" if a.resolved_at else "open"},
                               link="/settings/database"))  # fmt: skip
    if inv is not None:
        ev += _stock_events(db, now, since, inv)
    if api is not None and api.errors_24h:
        ev.append(EventOut(at=api.last_request_at or now, level="critical", kind="api_errors",
                           params={"count": api.errors_24h}, link="/api-keys"))  # fmt: skip
    if users is not None and users.failed_24h and "audit.view" in ctx.permissions:
        ev.append(EventOut(at=now, level="warning" if users.failed_24h >= 5 else "info",
                           kind="failed_logins", params={"count": users.failed_24h},
                           link="/audit"))  # fmt: skip
    if "suppliers.view" in ctx.permissions:
        ev += _contract_events(db, now)
    notable = {k: v[1:] for k, v in NOTABLE.items() if v[0] in ctx.permissions}
    for log_row in db.scalars(select(AuditLog).where(AuditLog.created_at >= since,
                                               AuditLog.action.in_(notable), *_log_scope(db, ctx))
                        .order_by(AuditLog.created_at.desc()).limit(15)):  # fmt: skip
        level, kind = notable[log_row.action]
        name = ""
        for blob in (log_row.after, log_row.before):
            if isinstance(blob, dict) and isinstance(blob.get("name"), str):
                name = blob["name"]
                break
        ev.append(EventOut(at=log_row.created_at, level=level, kind=kind,
                           params={"name": name, "by": log_row.actor_email or ""}))  # fmt: skip
    rank = {"critical": 0, "warning": 1, "success": 2, "info": 3}
    ev.sort(key=lambda e: (rank.get(e.level, 9), -e.at.timestamp()))
    return ev[:30]


@router.get("", response_model=DashboardOut)
def dashboard(db: DbDep, ctx: StaffCtx) -> DashboardOut:
    now = utcnow()
    since = now - DAY
    can = ctx.permissions.__contains__
    # Figures over every account are not for someone limited to some partners.
    everyone = limit_for(db, ctx.user.tenant_id) is None
    users = _users(db, now, since) if can("users.view") and everyone else None
    inv = _inventory(db, ctx, since) if can("inventory.view") else None
    api = _api(db, now, since) if can("api.credentials.view") and everyone else None
    activity = [
        ActivityOut(at=a.created_at, actor=a.actor_email, action=a.action,
                    entity_type=a.entity_type)
        for a in db.scalars(
            select(AuditLog).where(AuditLog.action.not_in(ROUTINE), *_log_scope(db, ctx))
            .order_by(AuditLog.created_at.desc()).limit(10))
    ] if can("audit.view") else None  # fmt: skip
    return DashboardOut(
        generated_at=now,
        partners=_partners(db, ctx, since) if can("tenants.view") else None,
        users=users,
        suppliers=_suppliers(db, ctx) if can("suppliers.view") else None,
        inventory=inv,
        database=_database(db) if can(SETTINGS) else None,
        api=api,
        mail=_mail(db, ctx) if can("mail.manage") else None,
        events=_events(db, ctx, now, since, inv, api, users),
        activity=activity,
    )
