# ruff: noqa: S608  (every table name in SQL here is a constant from this module)
"""Fresh start: clear test and activity data before going live (Super Admin only).

The data is split into groups. Activity groups (orders, customers, SIM stock, logs, ...) are
cleared by default; master and setup groups (suppliers, payment gateways, partners, ...) are
kept by default and can be cleared one by one. Some data is never touched: countries and
regions, the platform account and its Super Admins, system, security, branding and mail
settings, menus, modules, roles and permissions, and the database panel's own backups and
monitoring history.

Everything runs in one transaction with foreign keys switched on, so the database's own
cascade rules remove rows that belong to cleared data (a cleared partner takes its branding
and rate cards with it), and a rule that would leave a broken link stops the whole run.

`preview` runs the very same deletes and rolls them back, so the counts it shows are exact,
including rows that go because something they belong to goes.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Literal

from sqlalchemy import Connection, Engine, text

from app.core import catalog
from app.models import Base

Kind = Literal["activity", "master"]


@dataclass(frozen=True)
class Group:
    key: str
    kind: Kind
    # Tables cleared with the group, children first. A table may carry a WHERE clause.
    tables: tuple[str, ...]
    # Groups that must also be kept for this one to be kept (their rows are needed).
    requires: tuple[str, ...] = ()
    # Extra statements run after the deletes (resetting counters on rows that stay).
    after: tuple[str, ...] = ()
    # A custom delete instead of the plain table list (see _clear_partners / _clear_staff).
    custom: str | None = None
    extra_tables: tuple[str, ...] = field(default=())


GROUPS: tuple[Group, ...] = (
    # --- activity: cleared by default
    Group("orders", "activity", ("store_order_shares", "store_orders")),
    Group(
        "wallets",
        "activity",
        ("wallet_holds", "wallet_entries"),
        after=(
            "UPDATE wallets SET balance = 0, reserved = 0, refused_sales = 0, alert_state = 'ok',"
            " alert_sent_at = NULL, paused_since = NULL, last_refused_at = NULL,"
            " last_refusal_reason = NULL, last_top_up_at = NULL",
        ),
    ),
    # Subscriptions with their bills and number transfers, and the MVNO SIM stock.
    Group(
        "mvno",
        "activity",
        (
            "mvno_events",
            "mvno_port_requests",
            "mvno_usage",
            "mvno_usage_charges",
            "mvno_charges",
            "mvno_subscriptions",
            "mvno_sims",
        ),
        requires=("customers", "suppliers"),
    ),
    Group(
        "customers",
        "activity",
        (
            "customer_sessions",
            "customer_login_codes",
            "customer_sims",
            "customer_services",
            "customers",
        ),
    ),
    Group(
        "promo_uses",
        "activity",
        ("promo_redemptions",),
        requires=("promotions",),
        after=("UPDATE promotions SET usage_count = 0", "UPDATE promo_codes SET used = 0"),
    ),
    Group(
        "sims",
        "activity",
        ("sim_events", "sim_iccids", "sim_cards", "sim_import_batches"),
        requires=("suppliers",),
    ),
    Group(
        "campaigns",
        "activity",
        ("campaign_events", "campaign_recipients", "campaign_unsubscribes", "campaigns"),
    ),
    Group(
        "support",
        "activity",
        (
            "support_ticket_events",
            "support_tickets",
            "service_wa_links",
            "service_messages",
            "service_alerts",
            "service_conversations",
        ),
        requires=("service_setup",),
    ),
    # What the automation agents found and their run history (report cards start again).
    Group("automation", "activity", ("automation_issues", "automation_runs")),
    Group(
        "logs",
        "activity",
        (
            "audit_log",
            "mail_log",
            "api_request_log",
            "api_test_orders",
            "supplier_api_calls",
        ),
    ),
    # --- master and setup: kept by default
    Group(
        "suppliers",
        "master",
        (
            "s2p_profile_countries",
            "s2p_profile_suppliers",
            "tenant_suppliers",
            "sim_stock_levels",
            "supplier_rates",
            "supplier_rate_cards",
            "supplier_portals",
            "supplier_connections",
            "supplier_contacts",
            "supplier_countries",
            "suppliers",
        ),
        custom="suppliers",
    ),
    Group(
        "payment_gateways",
        "master",
        ("tenant_payment_gateways", "payment_gateways"),
    ),
    Group(
        "partners",
        "master",
        ("tenants",),
        custom="partners",
        extra_tables=("users",),
    ),
    Group("staff", "master", ("users",), custom="staff"),
    Group("api_keys", "master", ("api_credentials",)),
    Group(
        "rate_cards",
        "master",
        ("partner_rates", "partner_rate_cards", "partner_catalogue_bundles", "partner_catalogues"),
    ),
    # MVNO packages, roaming costs, partners' MVNO rate cards and plans.
    Group(
        "mvno_setup",
        "master",
        (
            "mvno_plans",
            "mvno_catalogues",
            "mvno_rate_lines",
            "mvno_rate_cards",
            "mvno_roaming_rates",
            "mvno_packages",
            "mvno_settings",
        ),
        requires=("suppliers", "partners"),
    ),
    Group("promotions", "master", ("promo_codes", "promotions")),
    Group("storefronts", "master", ("storefronts",), requires=("shop_templates",)),
    Group(
        "shop_templates",
        "master",
        ("storefront_template_versions", "storefront_templates"),
    ),
    # What each shop asks customers (set per shop in Storefronts, the platform's are the
    # default). Cleared, every shop is back on the built-in defaults.
    Group("customer_data", "master", ("customer_data_settings",)),
    Group(
        "service_setup",
        "master",
        (
            "service_wa_agents",
            "service_whatsapp",
            "service_knowledge",
            "service_answers",
            "service_flows",
            "service_bots",
            "support_categories",
            "support_settings",
            "service_ai_settings",
        ),
    ),
    # Each account's agent choices (on/off, limits) and email alerts. Cleared: the defaults.
    Group("automation_setup", "master", ("automation_agent_settings", "automation_settings")),
    Group(
        "campaign_setup", "master", ("campaign_contacts", "campaign_assets", "campaign_templates")
    ),
)
BY_KEY = {g.key: g for g in GROUPS}
DEFAULT_KEEP = frozenset(g.key for g in GROUPS if g.kind == "master")

# Never touched (shown on the page as "always kept").
ALWAYS_KEPT = (
    "countries",
    "platform",
    "settings",
    "mail",
    "access",
    "backups",
)

_lock = threading.Lock()


class CleanupError(Exception):
    """detail is the API error code."""

    def __init__(self, detail: str) -> None:
        super().__init__(detail)
        self.detail = detail


def check_keep(keep: set[str]) -> None:
    unknown = keep - BY_KEY.keys()
    if unknown:
        raise CleanupError("unknown_group")
    for key in keep:
        for need in BY_KEY[key].requires:
            if need not in keep:
                raise CleanupError("keep_requires")


def _owned_tables() -> dict[str, str]:
    """table -> group key, for the tables a group clears."""
    out: dict[str, str] = {}
    for g in GROUPS:
        for t in (*g.tables, *g.extra_tables):
            out.setdefault(t, g.key)
    return out


def all_tables() -> list[str]:
    return [t.name for t in Base.metadata.sorted_tables]


def counts(conn: Connection, tables: list[str] | None = None) -> dict[str, int]:
    out: dict[str, int] = {}
    for t in tables or all_tables():
        out[t] = int(conn.execute(text(f"SELECT COUNT(*) FROM `{t}`")).scalar() or 0)
    return out


def group_sizes(conn: Connection) -> dict[str, int]:
    """Rows each group would clear on its own (before cascades), for the page's first view."""
    out: dict[str, int] = {}
    for g in GROUPS:
        if g.custom == "partners":
            n = conn.execute(text("SELECT COUNT(*) FROM tenants WHERE type <> 'platform'")).scalar()
        elif g.custom == "staff":
            n = conn.execute(text(_STAFF_COUNT)).scalar()
        else:
            n = sum(
                int(conn.execute(text(f"SELECT COUNT(*) FROM `{t}`")).scalar() or 0)
                for t in g.tables
            )
        out[g.key] = int(n or 0)
    return out


_SUPER_ADMINS = (
    "SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    f" WHERE r.`key` = '{catalog.SUPER_ADMIN_ROLE}'"
)
_PLATFORM = "SELECT id FROM tenants WHERE type = 'platform'"
_STAFF_WHERE = (
    f"tenant_id IN ({_PLATFORM}) AND id NOT IN (SELECT user_id FROM ({_SUPER_ADMINS}) s)"
    " AND id <> :me"
)
_STAFF_COUNT = (
    f"SELECT COUNT(*) FROM users WHERE tenant_id IN ({_PLATFORM})"
    f" AND id NOT IN (SELECT user_id FROM ({_SUPER_ADMINS}) s)"
)


def _clear_partners(conn: Connection) -> None:
    # People of partner accounts first (users -> tenants is RESTRICT), then the accounts,
    # deepest first (a tenant can't go while it has children). Everything a partner owns
    # (branding, rate cards, shops, wallets, ...) goes with it through ON DELETE CASCADE.
    conn.execute(text(f"DELETE FROM users WHERE tenant_id NOT IN (SELECT id FROM ({_PLATFORM}) p)"))
    for _ in range(100):
        r = conn.execute(
            text(
                "DELETE FROM tenants WHERE type <> 'platform' AND id NOT IN"
                " (SELECT parent_id FROM (SELECT parent_id FROM tenants"
                " WHERE parent_id IS NOT NULL) x)"
            )
        )
        if not r.rowcount:
            break


def _clear(conn: Connection, g: Group, me: bytes) -> None:
    if g.custom == "partners":
        _clear_partners(conn)
        return
    if g.custom == "staff":
        conn.execute(text(f"DELETE FROM users WHERE {_STAFF_WHERE}"), {"me": me})
        return
    if g.custom == "suppliers":
        # A supplier can sit under another one (RESTRICT): unhook them first.
        conn.execute(text("UPDATE suppliers SET parent_id = NULL"))
    for t in g.tables:
        conn.execute(text(f"DELETE FROM `{t}`"))


def _apply(conn: Connection, keep: set[str], me: bytes) -> None:
    cleared = [g for g in GROUPS if g.key not in keep]
    for g in cleared:
        _clear(conn, g, me)
    for g in cleared:
        for stmt in g.after:
            conn.execute(text(stmt))


@dataclass
class TableChange:
    table: str
    group: str | None  # the group that owns the table (None: never cleared on its own)
    before: int
    removed: int


@dataclass
class Result:
    removed_total: int
    tables: list[TableChange]


def _diff(before: dict[str, int], after: dict[str, int]) -> Result:
    owned = _owned_tables()
    rows = [
        TableChange(t, owned.get(t), before[t], before[t] - after[t])
        for t in before
        if before[t] - after[t] > 0
    ]
    rows.sort(key=lambda r: (-r.removed, r.table))
    return Result(sum(r.removed for r in rows), rows)


def run_counted(engine: Engine, work: Callable[[Connection], None], *, commit: bool) -> Result:
    """Do `work` (deletes) in one transaction, counting every table before and after. Without
    commit it is undone again. One clean-up at a time (also services/data_removal)."""
    if not _lock.acquire(blocking=False):
        raise CleanupError("cleanup_busy")
    try:
        with engine.connect() as conn:
            trans = conn.begin()
            try:
                conn.execute(text("SET SESSION foreign_key_checks = 1"))
                before = counts(conn)
                work(conn)
                after = counts(conn)
            except Exception:
                trans.rollback()
                raise
            if commit:
                trans.commit()
            else:
                trans.rollback()
        return _diff(before, after)
    finally:
        _lock.release()


def _run(engine: Engine, keep: set[str], me: bytes, *, commit: bool) -> Result:
    check_keep(keep)
    return run_counted(engine, lambda conn: _apply(conn, keep, me), commit=commit)


def preview(engine: Engine, keep: set[str], me: bytes) -> Result:
    """Exactly what `run` would remove: the same deletes, rolled back."""
    return _run(engine, keep, me, commit=False)


def run(engine: Engine, keep: set[str], me: bytes) -> Result:
    return _run(engine, keep, me, commit=True)
