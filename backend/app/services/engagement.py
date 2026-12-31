"""Engagement: the automatic emails an account sends its shop's customers, from the first sign-up
to winning them back.

JOURNEYS lists what can be sent. Each account switches on what it wants (nothing here is
inherited from the account above, and everything new starts off); the order, eSIM and how-to
emails that always went out are journeys too, so the partner decides about all of them in one
place.

One round of the worker, for each account with something switched on:

    detect   what happened (or is due) since the journey was switched on, at most a few days
             back, becomes a queued message. Its dedupe key is unique, so the same thing is
             never emailed twice, whatever restarts or runs at the same time.
    send     each queued message is checked again (still switched on, still true, still wanted)
             and sent. Reminders and marketing wait for the account's hours.

Three kinds of journey:

- instant    about something that just happened to the customer's own plan: sent at any hour;
- reminder   about their own plan, but it can wait for the morning;
- marketing  needs the customer's consent (the checkout question or a subscribed marketing
             contact), carries an unsubscribe link, goes out through Marketing's mail settings
             and is limited to one per customer in `cap_days`.

Usage comes from the suppliers' usage files (`after_import`), so emails about usage arrive as
fast as the supplier sends those files, not the second it happens.
"""

from __future__ import annotations

import html
import logging
import secrets
import threading
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from email.message import EmailMessage
from types import SimpleNamespace
from typing import Any, Literal, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import and_, exists, func, or_, select, text
from sqlalchemy.orm import Session, aliased

from app.core.config import Settings
from app.core.database import Database
from app.core.i18n import section
from app.models import (
    CampaignContact,
    CampaignUnsubscribe,
    Customer,
    CustomerService,
    CustomerSession,
    EngagementMessage,
    EngagementSettings,
    EngagementUsage,
    GeoCountry,
    MailLog,
    MailSettings,
    MailTemplate,
    MvnoSubscription,
    PromoCode,
    StoreOrder,
    Tenant,
    TenantProfile,
    TenantStatus,
    UsageRecord,
)
from app.models.base import utcnow
from app.models.mvno import SUBSCRIPTION_OPEN
from app.services import campaign_limits as limits
from app.services import campaigns, mail, marketing_mail, promotions
from app.services import fulfilment as ful
from app.services import storefronts as shops
from app.services.mail_render import TEMPLATE_BY_KEY

log = logging.getLogger(__name__)

LOCK = "kkbss_engagement"
TICK_S = 60
TRIES = 3
RETRY = (timedelta(minutes=5), timedelta(minutes=30))
# How far back something may have happened and still be emailed about (the worker was off, the
# supplier's file came late).
GRACE = {"instant": timedelta(days=3), "reminder": timedelta(days=3),
         "marketing": timedelta(days=5)}  # fmt: skip
STALE = timedelta(days=3)  # a queued message older than this is dropped
ROUND_MAX = 100  # emails per account and round
FAILS_IN_A_ROW = 3
PURCHASE_WINDOW = timedelta(days=14)
MB = 1024 * 1024
# A plan bought long ago and never used no longer counts as a plan the customer "has".
FORGOTTEN = timedelta(days=45)

Kind = Literal["existing", "instant", "reminder", "marketing"]
Unit = Literal["percent", "days", "days_before", "hours"]


class EngagementError(ValueError):
    pass


@dataclass(frozen=True)
class Journey:
    key: str
    stage: str  # welcome, order, plan, winback: where in the customer's life
    kind: Kind
    template: str
    steps: tuple[int, ...] = ()  # the timing it starts with
    unit: Unit | None = None
    low: int = 0
    high: int = 0
    max_steps: int = 1
    recommended: bool = False
    locked: bool = False  # always on
    offer: bool = False  # can carry a promo code

    @property
    def marketing(self) -> bool:
        return self.kind == "marketing"


JOURNEYS: tuple[Journey, ...] = (
    Journey("welcome", "welcome", "instant", "customer_welcome", recommended=True),
    Journey("never_bought", "welcome", "marketing", "customer_first_plan", (3,), "days", 1, 60, 3,
            offer=True),
    Journey("checkout_left", "welcome", "marketing", "customer_checkout_left", (3,), "hours",
            1, 72, 1, recommended=True, offer=True),
    Journey("order", "order", "existing", "customer_order", recommended=True),
    Journey("esim", "order", "existing", "customer_esim", recommended=True, locked=True),
    Journey("how_to", "order", "existing", "customer_how_to", recommended=True),
    Journey("unused", "order", "reminder", "customer_unused", (3, 14), "days", 1, 180, 4,
            recommended=True),
    Journey("activated", "plan", "instant", "customer_activated", recommended=True),
    Journey("arrived", "plan", "instant", "customer_arrived", recommended=True),
    Journey("usage", "plan", "instant", "customer_usage", (80,), "percent", 10, 99, 3,
            recommended=True),
    Journey("used_up", "plan", "instant", "customer_used_up", recommended=True),
    Journey("expiring", "plan", "reminder", "customer_expiring", (1,), "days_before", 1, 14, 2,
            recommended=True),
    Journey("expired", "plan", "reminder", "customer_expired"),
    Journey("feedback", "winback", "marketing", "customer_feedback", (2,), "days", 1, 30, 1),
    Journey("inactive_login", "winback", "marketing", "customer_miss_you", (60, 120), "days",
            7, 720, 4, recommended=True, offer=True),
    Journey("no_purchase", "winback", "marketing", "customer_win_back", (60, 120), "days",
            7, 720, 4, recommended=True, offer=True),
    Journey("birthday", "winback", "marketing", "customer_birthday", offer=True),
)  # fmt: skip
BY_KEY = {j.key: j for j in JOURNEYS}
# When a customer is due more than one marketing email, the first of these goes.
MARKETING_ORDER = ("checkout_left", "birthday", "feedback", "never_bought", "no_purchase",
                   "inactive_login")  # fmt: skip


# ---------------------------------------------------------------- settings


def own_timezone(db: Session, tenant_id: uuid.UUID) -> str:
    for tid in mail.chain(db, tenant_id):
        p = db.get(TenantProfile, tid)
        if p is not None and p.timezone:
            return p.timezone
    return "UTC"


def zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def settings_of(db: Session, tenant_id: uuid.UUID) -> EngagementSettings:
    """The account's settings; the defaults (not saved) when it has none yet."""
    row = db.get(EngagementSettings, tenant_id)
    if row is not None:
        return row
    return EngagementSettings(tenant_id=tenant_id, enabled=True, active_since=utcnow(),
                              journeys={}, hour_from=9, hour_to=20,
                              timezone=own_timezone(db, tenant_id), cap_days=7)  # fmt: skip


def _own(db: Session, tenant_id: uuid.UUID, actor: str) -> EngagementSettings:
    row = settings_of(db, tenant_id)
    if row not in db:
        db.add(row)
    row.updated_by = actor
    return row


def is_on(db: Session, st: EngagementSettings, j: Journey) -> bool:
    """Whether the account wants this email (pausing is separate, see `enabled`)."""
    if j.locked:
        return True
    saved = (st.journeys or {}).get(j.key) or {}
    if "on" in saved:
        return bool(saved["on"])
    if j.key == "how_to":  # the switch it had before Engagement, inherited as it was
        from app.services import customers

        return customers.settings_for(db, st.tenant_id).send_how_to
    return j.kind == "existing"


def steps_of(st: EngagementSettings, j: Journey) -> tuple[int, ...]:
    saved = ((st.journeys or {}).get(j.key) or {}).get("steps")
    return tuple(int(x) for x in saved) if saved else j.steps


def code_of(st: EngagementSettings, j: Journey) -> str | None:
    return ((st.journeys or {}).get(j.key) or {}).get("code") or None if j.offer else None


def since_of(st: EngagementSettings, j: Journey, now: datetime) -> datetime:
    """Nothing before this is emailed about: when it was switched on, when the account resumed,
    and never further back than the grace period."""
    raw = ((st.journeys or {}).get(j.key) or {}).get("since")
    on = datetime.fromisoformat(raw) if raw else now
    return max(on, st.active_since, now - GRACE[j.kind])


def wants(db: Session, tenant_id: uuid.UUID, key: str) -> bool:
    """For the emails sent by the order flow itself (order, how_to)."""
    return is_on(db, settings_of(db, tenant_id), BY_KEY[key])


def offer_problem(db: Session, tenant_id: uuid.UUID, code: str) -> str | None:
    """Why a promo code can't go in an email to many people, None when it can."""
    row = db.scalar(select(PromoCode).where(PromoCode.tenant_id == tenant_id,
                                            PromoCode.code == code.upper()))  # fmt: skip
    if row is None:
        return f"There is no promo code {code} in this account."
    if row.promotion.mode != "code":
        return f"{code} is a single-use code. Pick a promotion with one shared code."
    if promotions.state(row.promotion) != "live":
        return f"The promotion of {code} isn't running now."
    return None


def save_journey(db: Session, tenant_id: uuid.UUID, key: str, *, on: bool,
                 steps: Sequence[int] | None, code: str | None, actor: str,
                 now: datetime | None = None) -> EngagementSettings:  # fmt: skip
    j = BY_KEY.get(key)
    if j is None:
        raise EngagementError("Unknown email.")
    if j.locked and not on:
        raise EngagementError("This email always goes: without it the customer has no eSIM.")
    now = now or utcnow()
    st = _own(db, tenant_id, actor)
    before = dict((st.journeys or {}).get(key) or {})
    new: dict[str, Any] = {"on": on}
    if j.unit:
        want = sorted({int(x) for x in steps}) if steps is not None else list(steps_of(st, j))
        if not 1 <= len(want) <= j.max_steps:
            raise EngagementError(f"Choose between 1 and {j.max_steps} moments.")
        if want[0] < j.low or want[-1] > j.high:
            raise EngagementError(f"Choose values between {j.low} and {j.high}.")
        new["steps"] = want
    if j.offer and (code := (code or "").strip().upper()):
        if code != before.get("code") and (bad := offer_problem(db, tenant_id, code)):
            raise EngagementError(bad)
        new["code"] = code
    if on:
        was_on = bool(before.get("on")) and before.get("since")
        new["since"] = before["since"] if was_on else now.isoformat()
        # Switched off in Settings > Email > Messages by the account itself: this is the switch
        # that counts, so it comes back on there too.
        for t in db.scalars(
            select(MailTemplate).where(
                MailTemplate.tenant_id == tenant_id, MailTemplate.key == j.template
            )
        ):
            t.enabled = True
    st.journeys = {**(st.journeys or {}), key: new}
    db.flush()
    return st


def switch_on_recommended(db: Session, tenant_id: uuid.UUID, actor: str) -> list[str]:
    """Switch on every recommended email that is off, with its timing as it is."""
    st = settings_of(db, tenant_id)
    done = []
    for j in JOURNEYS:
        if j.recommended and not is_on(db, st, j):
            st = save_journey(db, tenant_id, j.key, on=True, steps=None, code=code_of(st, j),
                              actor=actor)  # fmt: skip
            done.append(j.key)
    return done


def save_rules(db: Session, tenant_id: uuid.UUID, *, enabled: bool, hour_from: int, hour_to: int,
               timezone: str, cap_days: int, review_url: str | None,
               actor: str) -> EngagementSettings:  # fmt: skip
    if not 0 <= hour_from < hour_to <= 24:
        raise EngagementError("The first hour must be before the last one.")
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise EngagementError("Unknown time zone.") from None
    if not 1 <= cap_days <= 60:
        raise EngagementError("Choose between 1 and 60 days between marketing emails.")
    review_url = (review_url or "").strip() or None
    if review_url and not review_url.startswith("https://"):
        raise EngagementError("The review page address must start with https://")
    st = _own(db, tenant_id, actor)
    if enabled and not st.enabled:
        st.active_since = utcnow()  # what happened while paused stays unsaid
    st.enabled, st.hour_from, st.hour_to = enabled, hour_from, hour_to
    st.timezone, st.cap_days, st.review_url = timezone, cap_days, review_url
    db.flush()
    return st


# ---------------------------------------------------------------- usage


def after_import(db: Session, file_id: str) -> int:
    """Add up the use of every plan seen in a usage file. Never raises: a usage file is never
    refused over this, and the next file with the plan puts it right."""
    try:
        with db.begin_nested():
            return _add_up(db, file_id)
    except Exception:
        log.exception("Adding up usage for engagement failed for file %s", file_id)
        return 0


def _add_up(db: Session, file_id: str) -> int:
    R, S = UsageRecord, CustomerService
    seen = db.execute(
        select(S.id, S.tenant_id, R.sim_id).join(R, R.customer_service_id == S.id)
        .where(R.file_id == file_id, R.sim_id.is_not(None)).distinct()
    ).tuples().all()  # fmt: skip
    owner = {sid: tid for sid, tid, _ in seen}
    size = func.coalesce(R.bytes_billable, R.bytes_total)
    now = utcnow()
    for i in range(0, len(seen), 500):
        part = seen[i : i + 500]
        ids = {x[0] for x in part}
        have = {u.service_id: u for u in db.scalars(
            select(EngagementUsage).where(EngagementUsage.service_id.in_(ids)))}  # fmt: skip
        rows = db.execute(
            select(R.customer_service_id, R.country_iso2, func.min(R.started_at),
                   func.max(R.started_at), func.sum(size))
            .where(R.sim_id.in_({x[2] for x in part}), R.customer_service_id.in_(ids),
                   R.superseded_by.is_(None))
            .group_by(R.customer_service_id, R.country_iso2)
        ).all()  # fmt: skip
        by: dict[str, list[tuple[str | None, datetime, datetime, int]]] = {}
        for sid, iso, first, last, total in rows:
            by.setdefault(str(sid), []).append((iso, _utc(first), _utc(last), int(total or 0)))
        for sid, parts in by.items():
            u = have.get(sid)
            if u is None:
                u = EngagementUsage(service_id=sid, tenant_id=owner[sid])
                db.add(u)
            u.first_used_at = min(p[1] for p in parts)
            u.last_used_at = max(p[2] for p in parts)
            u.data_bytes = sum(p[3] for p in parts)
            u.countries = {p[0]: p[1].isoformat() for p in parts if p[0]}
            u.updated_at = now
    db.flush()
    return len(owner)


def _utc(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)


# ---------------------------------------------------------------- detecting what is due

S, U, C, O = CustomerService, EngagementUsage, Customer, StoreOrder  # noqa: E741
# When a plan ends: as set when it was started, else counted from its first use.
END = func.coalesce(S.expires_at, func.timestampadd(text("DAY"), S.validity_days, U.first_used_at))
START = func.coalesce(S.activated_at, U.first_used_at)


@dataclass
class Due:
    dedupe: str
    email: str
    name: str
    customer_id: str | None = None
    service_id: str | None = None
    order_id: str | None = None
    step: int | None = None
    data: dict[str, Any] | None = None


def _bounced(tenant_id: uuid.UUID) -> Any:
    return exists().where(CampaignContact.tenant_id == tenant_id,
                          CampaignContact.email == C.email,
                          CampaignContact.bounced_at.is_not(None))  # fmt: skip


def _plans(tenant_id: uuid.UUID, *cols: Any) -> Any:
    """Plans whose customer may be written to: not blocked, address works, and not sold through
    the API by a caller that writes to its customers itself. Vouchers and promotional eSIMs have
    a stand-in customer without a real address."""
    return (
        select(S, C, U, *cols).join(C, C.id == S.customer_id)
        .outerjoin(U, U.service_id == S.id).outerjoin(O, O.id == S.order_id)
        .where(S.tenant_id == tenant_id, C.status == "active", ~_bounced(tenant_id),
               C.email.not_like("%@vouchers.invalid"),
               or_(O.id.is_(None), O.email_customer.is_(True)))
    )  # fmt: skip


def _for_plan(key: str, s: CustomerService, c: Customer, step: int | None = None,
              data: dict[str, Any] | None = None) -> Due:  # fmt: skip
    return Due(key, c.email, ful.first_name(c), c.id, s.id, s.order_id, step, data)


def _welcome(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    # Signing up makes the customer with a sign-in; one made by a checkout gets the order email.
    rows = db.scalars(
        select(C).where(
            C.tenant_id == st.tenant_id, C.status == "active", C.last_login_at.is_not(None),
            C.created_at >= since_of(st, j, now), ~_bounced(st.tenant_id),
            or_(C.first_order_at.is_(None),
                C.first_order_at > func.timestampadd(text("SECOND"), 60, C.created_at)),
        )
    )  # fmt: skip
    return [Due(f"welcome:{c.id}", c.email, ful.first_name(c), c.id) for c in rows]


def _arrived(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    since = since_of(st, j, now)
    out = []
    for s, c, u in db.execute(
        _plans(st.tenant_id).where(U.last_used_at >= since, S.status.in_(RUNNING))
    ):
        for iso, first in (u.countries or {}).items():
            if (s.countries and iso not in s.countries) or datetime.fromisoformat(first) < since:
                continue
            out.append(_for_plan(f"arrived:{s.id}:{iso}", s, c, data={"country": iso}))
    return out


RUNNING = ("ready", "active")


def _activated(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    # Started and in use at the destination in one go: the arrival email says both.
    told = exists().where(EngagementMessage.service_id == S.id,
                          EngagementMessage.journey == "arrived")  # fmt: skip
    rows = db.execute(_plans(st.tenant_id).where(
        since_of(st, j, now) <= START, now >= START, S.status.in_(RUNNING), ~told))  # fmt: skip
    return [_for_plan(f"activated:{s.id}", s, c) for s, c, _ in rows]


def _percent_used(s: CustomerService, u: EngagementUsage | None) -> float | None:
    """None for unlimited plans, and plans without data."""
    if u is None or s.data_unlimited or not s.data_mb:
        return None
    return u.data_bytes / MB / float(s.data_mb) * 100


def _in_use(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> Any:
    since = since_of(st, j, now)
    return db.execute(_plans(st.tenant_id).where(
        U.last_used_at >= since, U.updated_at >= since, S.status.in_(RUNNING),
        S.data_unlimited.is_(False), S.data_mb > 0))  # fmt: skip


def _usage(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    used_up_on = is_on(db, st, BY_KEY["used_up"])
    out = []
    for s, c, u in _in_use(db, st, j, now):
        pct = _percent_used(s, u) or 0
        if pct >= 100 and used_up_on:
            continue
        passed = [x for x in steps_of(st, j) if pct >= x]
        if passed:  # only the highest: nobody needs "50% used" once 80% is
            out.append(_for_plan(f"usage:{s.id}:{max(passed)}", s, c, max(passed),
                                 {"bytes": u.data_bytes}))  # fmt: skip
    return out


def _used_up(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    return [_for_plan(f"used_up:{s.id}", s, c, data={"bytes": u.data_bytes})
            for s, c, u in _in_use(db, st, j, now)
            if (_percent_used(s, u) or 0) >= 100]  # fmt: skip


def _expiring(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    since = since_of(st, j, now)
    out: list[Due] = []
    for n in steps_of(st, j):
        gap = timedelta(days=n)
        for s, c, u in db.execute(_plans(st.tenant_id).where(
            since + gap <= END, now + gap >= END, now < END, S.status.in_(RUNNING),
            S.auto_renew.is_(False), S.validity_days > n, ~_said(S.id, "used_up"),
        )):  # fmt: skip
            if (_percent_used(s, u) or 0) < 100:
                out.append(_for_plan(f"expiring:{s.id}:{n}", s, c, n))
    return out


def _said(service_id: Any, journey: str) -> Any:
    return exists().where(EngagementMessage.service_id == service_id,
                          EngagementMessage.journey == journey)  # fmt: skip


def _expired(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    rows = db.execute(_plans(st.tenant_id).where(
        since_of(st, j, now) <= END, now >= END, S.status.in_((*RUNNING, "expired")),
        S.auto_renew.is_(False), ~_said(S.id, "used_up")))  # fmt: skip
    return [_for_plan(f"expired:{s.id}", s, c) for s, c, _ in rows]


def _never_used() -> Any:
    """No use on record: neither added up here nor in the records from before this existed."""
    s = S
    u, r = aliased(EngagementUsage), aliased(UsageRecord)
    return and_(
        ~exists().where(u.service_id == s.id),
        ~exists().where(r.sim_id == s.sim_id, r.started_at >= s.issued_at),
    )


def _unused(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    since = since_of(st, j, now)
    out: list[Due] = []
    for n in steps_of(st, j):
        gap = timedelta(days=n)
        rows = db.execute(_plans(st.tenant_id).where(
            S.issued_at >= since - gap, S.issued_at <= now - gap, S.status == "ready",
            S.activated_at.is_(None), S.sim_id.is_not(None), _never_used()))  # fmt: skip
        out += [_for_plan(f"unused:{s.id}:{n}", s, c, n) for s, c, _ in rows]
    return out


# ---- marketing


def _consent(tenant_id: uuid.UUID) -> Any:
    """The customer said yes to news, never took it back, and the address works."""
    return and_(
        C.status == "active", ~_bounced(tenant_id), ~_opted_out(tenant_id, C.email),
        or_(C.marketing_opt_in.is_(True),
            exists().where(CampaignContact.tenant_id == tenant_id,
                           CampaignContact.email == C.email,
                           CampaignContact.subscribed.is_(True))),
    )  # fmt: skip


def _opted_out(tenant_id: uuid.UUID, email: Any) -> Any:
    return exists().where(CampaignUnsubscribe.tenant_id == tenant_id,
                          CampaignUnsubscribe.email == email)  # fmt: skip


def _has_plan(now: datetime) -> Any:
    """The customer still has a plan (or a mobile subscription): nothing to win back."""
    s2, u2 = S.__table__.alias("s2"), U.__table__.alias("u2")
    end = func.coalesce(
        s2.c.expires_at, func.timestampadd(text("DAY"), s2.c.validity_days, u2.c.first_used_at)
    )
    plan = (
        select(s2.c.id).select_from(s2.outerjoin(u2, u2.c.service_id == s2.c.id))
        .where(s2.c.customer_id == C.id, or_(
            s2.c.status.in_(("pending_kyc", "awaiting_stock")),
            and_(s2.c.status == "active", or_(end.is_(None), end > now)),
            and_(s2.c.status == "ready", or_(end > now, and_(
                end.is_(None), s2.c.issued_at > now - FORGOTTEN))),
        ))
    ).correlate(C).exists()  # fmt: skip
    line = exists().where(MvnoSubscription.customer_id == C.id,
                          MvnoSubscription.status.in_(SUBSCRIPTION_OPEN))  # fmt: skip
    return or_(plan, line)


def _bought(tenant_id: uuid.UUID) -> Any:
    return exists().where(O.tenant_id == tenant_id, O.email == C.email,
                          O.status.in_(("paid", "refunded")))  # fmt: skip


def _in_steps(st: EngagementSettings, j: Journey, now: datetime, col: Any,
              unit: str = "days") -> list[tuple[int, Any]]:  # fmt: skip
    since = since_of(st, j, now)
    out = []
    for n in steps_of(st, j):
        gap = timedelta(**{unit: n})
        out.append((n, and_(col >= since - gap, col <= now - gap)))
    return out


def _never_bought(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    out: list[Due] = []
    for n, when in _in_steps(st, j, now, C.created_at):
        rows = db.scalars(select(C).where(
            C.tenant_id == st.tenant_id, when, C.last_login_at.is_not(None),
            C.first_order_at.is_(None), ~_bought(st.tenant_id), ~_has_plan(now),
            _consent(st.tenant_id)))  # fmt: skip
        out += [Due(f"never_bought:{c.id}:{n}", c.email, ful.first_name(c), c.id, step=n)
                for c in rows]  # fmt: skip
    return out


def _no_purchase(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    out: list[Due] = []
    # Sold only through the API by a caller that writes to its customers itself: not ours to win.
    ours = or_(
        C.last_login_at.is_not(None),
        exists().where(O.customer_id == C.id, O.email_customer.is_(True), O.status == "paid"),
    )
    for n, when in _in_steps(st, j, now, C.last_order_at):
        rows = db.scalars(select(C).where(C.tenant_id == st.tenant_id, when, ours,
                                          ~_has_plan(now), _consent(st.tenant_id)))  # fmt: skip
        out += [Due(f"no_purchase:{c.id}:{n}:{c.last_order_at:%Y%m%d}", c.email,
                    ful.first_name(c), c.id, step=n) for c in rows]  # fmt: skip
    return out


def _seen() -> Any:
    """When the customer was last signed in to the shop (None: never)."""
    session = (
        select(func.max(CustomerSession.last_seen_at))
        .where(CustomerSession.customer_id == C.id)
        .correlate(C)
        .scalar_subquery()
    )
    return func.greatest(C.last_login_at, func.coalesce(session, C.last_login_at))


def _inactive_login(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    out: list[Due] = []
    seen = _seen()
    for n, when in _in_steps(st, j, now, seen):
        rows = db.execute(select(C, seen).where(
            C.tenant_id == st.tenant_id, C.last_login_at.is_not(None),
            C.last_login_at <= now - timedelta(days=n), when,
            or_(C.last_order_at.is_(None), C.last_order_at <= now - timedelta(days=n)),
            ~_has_plan(now), _consent(st.tenant_id)))  # fmt: skip
        out += [Due(f"inactive_login:{c.id}:{n}:{at:%Y%m%d}", c.email, ful.first_name(c), c.id,
                    step=n) for c, at in rows]  # fmt: skip
    return out


def _feedback(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    out: list[Due] = []
    for n, when in _in_steps(st, j, now, END):
        rows = db.execute(_plans(st.tenant_id).where(
            when, START.is_not(None), S.status.in_((*RUNNING, "expired")),
            _consent(st.tenant_id)))  # fmt: skip
        out += [_for_plan(f"feedback:{s.id}", s, c, n) for s, c, _ in rows]
    return out


def _birthday(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    today = now.astimezone(zone(st.timezone)).date()
    rows = db.scalars(select(C).where(
        C.tenant_id == st.tenant_id, func.month(C.date_of_birth) == today.month,
        func.dayofmonth(C.date_of_birth) == today.day,
        func.year(C.date_of_birth) <= today.year - 18,  # no marketing to minors
        _consent(st.tenant_id)))  # fmt: skip
    return [Due(f"birthday:{c.id}:{today.year}", c.email, ful.first_name(c), c.id) for c in rows]


def _checkout_left(db: Session, st: EngagementSettings, j: Journey, now: datetime) -> list[Due]:
    """Orders never paid. The buyer may not be a customer yet: consent is the one typed at that
    checkout, or the customer's."""
    out: list[Due] = []
    for n, when in _in_steps(st, j, now, O.created_at, "hours"):
        for o in db.scalars(select(O).where(
            O.tenant_id == st.tenant_id, O.channel == "shop",
            O.status.in_(("pending", "failed", "expired")), when,
        ).order_by(O.created_at.desc())):  # fmt: skip
            if not checkout_consent(db, o) or _paid_since(db, o):
                continue
            c = _customer(db, o.tenant_id, o.email)
            typed = ((o.customer_data or {}).get("details") or {}).get("first_name")
            name = ful.first_name(c) if c else (typed or o.email.split("@", 1)[0])
            out.append(Due(f"checkout_left:{o.id}", o.email, str(name), c.id if c else None,
                           order_id=o.id, step=n))  # fmt: skip
    return out


def _customer(db: Session, tenant_id: uuid.UUID, email: str) -> Customer | None:
    return db.scalar(select(C).where(C.tenant_id == tenant_id, C.email == email))


def _paid_since(db: Session, o: StoreOrder) -> bool:
    return db.scalar(select(O.id).where(
        O.tenant_id == o.tenant_id, O.email == o.email, O.status.in_(("paid", "refunded")),
        O.created_at >= o.created_at - timedelta(days=1)).limit(1)) is not None  # fmt: skip


def reachable(db: Session, tenant_id: uuid.UUID, email: str) -> bool:
    """A customer who may get marketing now."""
    return db.scalar(select(C.id).where(C.tenant_id == tenant_id, C.email == email,
                                        _consent(tenant_id))) is not None  # fmt: skip


def checkout_consent(db: Session, o: StoreOrder) -> bool:
    if reachable(db, o.tenant_id, o.email):
        return True
    if not (o.customer_data or {}).get("marketing"):
        return False
    if _customer(db, o.tenant_id, o.email) is not None and db.scalar(
        select(C.id).where(C.tenant_id == o.tenant_id, C.email == o.email, C.status != "active")
    ):
        return False
    email = campaigns.norm_email(o.email)
    no = select(CampaignUnsubscribe.id).where(CampaignUnsubscribe.tenant_id == o.tenant_id,
                                              CampaignUnsubscribe.email == email)  # fmt: skip
    bounced = select(CampaignContact.id).where(
        CampaignContact.tenant_id == o.tenant_id, CampaignContact.email == email,
        CampaignContact.bounced_at.is_not(None))  # fmt: skip
    return db.scalar(no) is None and db.scalar(bounced) is None


# Arrival before activation (one email for both), and marketing in order of importance.
DETECT: tuple[tuple[str, Any], ...] = (
    ("welcome", _welcome), ("arrived", _arrived), ("activated", _activated),
    ("used_up", _used_up), ("usage", _usage), ("expiring", _expiring), ("expired", _expired),
    ("unused", _unused), ("checkout_left", _checkout_left), ("birthday", _birthday),
    ("feedback", _feedback), ("never_bought", _never_bought), ("no_purchase", _no_purchase),
    ("inactive_login", _inactive_login),
)  # fmt: skip


def detect(db: Session, st: EngagementSettings, now: datetime | None = None) -> int:
    """Queue what is due for one account. Returns how many were queued."""
    now = now or utcnow()
    n = 0
    for key, find in DETECT:
        j = BY_KEY[key]
        if not is_on(db, st, j) or not ((st.journeys or {}).get(key) or {}).get("since"):
            continue
        try:  # one that can't be worked out doesn't hold up the others
            with db.begin_nested():
                due = find(db, st, j, now)
                if due:
                    n += _queue(db, st, j, due, now)
        except Exception:
            log.exception("Engagement: could not work out %s for account %s", key, st.tenant_id)
    return n


def _queue(db: Session, st: EngagementSettings, j: Journey, due: list[Due], now: datetime) -> int:
    M = EngagementMessage
    keys = [d.dedupe for d in due]
    have: set[str] = set()
    for i in range(0, len(keys), 500):
        have.update(db.scalars(select(M.dedupe_key).where(
            M.tenant_id == st.tenant_id, M.dedupe_key.in_(keys[i : i + 500]))))  # fmt: skip
    due = [d for d in due if d.dedupe not in have]
    if j.marketing and due:
        due = _under_cap(db, st, due, now)
    n = 0
    for d in due:
        if d.dedupe in have:
            continue
        have.add(d.dedupe)
        db.add(M(tenant_id=st.tenant_id, customer_id=d.customer_id, service_id=d.service_id,
                 order_id=d.order_id, email=d.email, name=d.name[:160], journey=j.key,
                 step=d.step, marketing=j.marketing, dedupe_key=d.dedupe, data=d.data or {},
                 token=secrets.token_urlsafe(24), created_at=now))  # fmt: skip
        n += 1
    db.flush()
    return n


def _under_cap(db: Session, st: EngagementSettings, due: list[Due], now: datetime) -> list[Due]:
    """One marketing email per person in `cap_days`, counting the ones about to go."""
    M = EngagementMessage
    emails = {d.email for d in due}
    lately: set[str] = set()
    listed = list(emails)
    for i in range(0, len(listed), 500):
        lately.update(db.scalars(select(M.email).where(
            M.tenant_id == st.tenant_id, M.email.in_(listed[i : i + 500]), M.marketing.is_(True),
            M.status.in_(("queued", "sent")),
            func.coalesce(M.sent_at, M.created_at) > now - timedelta(days=st.cap_days),
        )))  # fmt: skip
    out = []
    for d in due:
        if d.email not in lately:
            lately.add(d.email)
            out.append(d)
    return out


# ---------------------------------------------------------------- the words' values


MONTHS_ES = ("ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic")


def date_text(t: datetime | date, language: str, tz: ZoneInfo | None = None) -> str:
    d = t.astimezone(tz) if isinstance(t, datetime) and tz else t
    month = MONTHS_ES[d.month - 1] if language == "es" else f"{d:%b}"
    return f"{d.day} {month} {d.year}"


def shop_url(db: Session, settings: Settings, tenant_id: uuid.UUID, base: str) -> str:
    _, shop = ful._shop(db, tenant_id)
    if shop is None or not shop.storefront.enabled:
        return ""
    return shops.addresses(settings, shop, base)[0]


def offer_text(db: Session, st: EngagementSettings, j: Journey, language: str) -> str:
    code = code_of(st, j)
    if not code or offer_problem(db, st.tenant_id, code):
        return ""
    words = section(language, "engagement").get("offer", "Use code {code} at checkout.")
    return str(words).format(code=code)


def data_words(mb: float) -> str:
    return f"{mb / 1024:.1f}".rstrip("0").rstrip(".") + " GB" if mb >= 1024 else f"{mb:.0f} MB"


def values_of(db: Session, settings: Settings, st: EngagementSettings, m: EngagementMessage,
              language: str, base: str) -> dict[str, str]:  # fmt: skip
    """Everything the message's words can use, with its real link under `link_url`."""
    j = BY_KEY[m.journey]
    shop = shop_url(db, settings, st.tenant_id, base)
    name, _ = ful._shop(db, st.tenant_id)
    out = {"name": m.name, "shop_name": name, "link_url": shop}
    if j.offer:
        out["offer"] = offer_text(db, st, j, language)
    order = db.get(O, m.order_id) if m.order_id else None
    service = db.get(S, m.service_id) if m.service_id else None
    if service is not None:
        customer = service.customer
        out |= ful._base_values(db, order, service, customer)
        u = db.get(U, service.id)
        start = service.activated_at or (u.first_used_at if u else None)
        end = service.expires_at or (
            start + timedelta(days=service.validity_days) if start and service.validity_days
            else None)  # fmt: skip
        out["iccid"] = service.iccid or ""
        out["end_date"] = date_text(end, language, zone(st.timezone)) if end else ""
        pct = _percent_used(service, u)
        if pct is not None and u is not None:
            used = min(u.data_bytes / MB, float(service.data_mb or 0))
            out |= {"percent": str(min(100, int(pct))), "used": data_words(used),
                    "left": data_words(float(service.data_mb or 0) - used)}  # fmt: skip
        if order is not None and m.journey in ("unused", "activated", "arrived"):
            out["link_url"] = ful.order_url(db, settings, order, base) or shop
    elif order is not None:
        out |= {
            "order_number": order.number,
            "plan_name": order.plan_name,
            "data": order.data_label or "",
            "validity_days": str(order.validity_days or ""),
        }
    if m.journey == "no_purchase":
        last = db.scalar(select(S.plan_name).where(S.customer_id == m.customer_id)
                         .order_by(S.created_at.desc()).limit(1))  # fmt: skip
        out["plan_name"] = last or ""
    if m.journey == "arrived":
        iso = str(m.data.get("country") or "")
        country = db.scalar(select(GeoCountry.name).where(GeoCountry.iso2 == iso))
        out["country"] = country or iso
    if m.journey == "feedback":
        out["link_url"] = st.review_url or ""
    return out


# ---------------------------------------------------------------- sending


def in_hours(st: EngagementSettings, now: datetime) -> bool:
    return st.hour_from <= now.astimezone(zone(st.timezone)).hour < st.hour_to


def not_now(db: Session, st: EngagementSettings, m: EngagementMessage,
            now: datetime) -> str | None:  # fmt: skip
    """Why a queued message is no longer right, None when it still is."""
    j = BY_KEY.get(m.journey)
    if j is None or not is_on(db, st, j):
        return "switched off"
    if m.created_at < now - STALE:
        return "too late"
    service = db.get(S, m.service_id, populate_existing=True) if m.service_id else None
    if j.stage in ("plan", "order"):
        if service is None or service.status in ("cancelled", "suspended"):
            return "plan stopped"
        if m.journey == "unused" and (service.status != "ready" or not db.scalar(
            select(S.id).where(S.id == service.id, _never_used())
        )):  # fmt: skip
            return "plan in use"
    if j.marketing:
        order = db.get(O, m.order_id, populate_existing=True) if m.order_id else None
        if m.journey == "checkout_left":
            if order is None or order.status == "paid" or _paid_since(db, order):
                return "bought meanwhile"
            if not checkout_consent(db, order):
                return "no consent"
        elif not reachable(db, st.tenant_id, m.email):
            return "no consent"
        elif m.journey in ("never_bought", "no_purchase", "inactive_login"):
            c = db.get(C, m.customer_id, populate_existing=True) if m.customer_id else None
            if c is None or (c.last_order_at and c.last_order_at > m.created_at):
                return "bought meanwhile"
    return None


@dataclass
class Prepared:
    conn: mail.Connection | None
    message: EmailMessage | None
    subject: str
    sender_tenant_id: uuid.UUID | None
    link: str | None
    reason: str | None = None
    mailbox: str | None = None


def public_base(db: Session, settings: Settings, tenant_id: uuid.UUID) -> str:
    fallback = settings.public_base_url or "http://localhost:5173"
    return mail.base_url(db, settings, tenant_id, fallback).rstrip("/")


def _sender(db: Session, settings: Settings, tenant_id: uuid.UUID, marketing: bool,
            platform_name: str) -> tuple[Any, mail.Connection, str, str | None] | None:  # fmt: skip
    """(who it is from, the server, the From name, the marketing mailbox key)."""
    if marketing:
        s = marketing_mail.sender(db, tenant_id)
        if s is None:
            return None
        return s, s.connection(settings), s.from_name or platform_name, limits.key_of(s)
    row = mail.sender_for(db, tenant_id)
    if row is None:
        return None
    own = row.tenant_id == tenant_id and row.from_name
    return row, mail.connection(settings, row), own or platform_name, None


def compose(
    db: Session,
    settings: Settings,
    *,
    tenant_id: uuid.UUID,
    template: str,
    to: str,
    values: dict[str, str],
    token: str | None,
    language: str | None = None,
) -> Prepared:
    """The email, ready to send. token: its links are counted; None for a test."""
    spec = TEMPLATE_BY_KEY[template]
    base = public_base(db, settings, tenant_id)
    language = language or mail.recipient_language(db, tenant_id, to)
    wording = mail.wording_for(db, tenant_id, template, language)
    link = values.get("link_url") or None
    allv = {**mail.common_values(db, settings, tenant_id, base), **values, "email": to}
    brand = marketing_mail.brand(db, tenant_id) if spec.marketing else None
    if brand is not None:
        allv["platform_name"] = brand.name
        allv["support_email"] = brand.support_email or allv["support_email"]
    if token and link:
        allv["link_url"] = f"{base}/api/v1/e/c/{token}"
    unsubscribe = None
    if brand is not None:
        words = campaigns.texts(language)["unsubscribe"]
        unsubscribe = (words, f"{base}/api/v1/e/u/{token or 'test'}", brand.address)
    rendered = mail.render_for(
        db,
        settings,
        tenant_id=tenant_id,
        key=template,
        values=allv,
        wording=wording,
        language=language,
        unsubscribe=unsubscribe,
    )
    subject = " ".join(rendered.subject.split())
    if not wording.enabled:
        return Prepared(None, None, subject, None, link, "message is off")
    found = _sender(db, settings, tenant_id, spec.marketing, allv["platform_name"])
    if found is None:
        return Prepared(None, None, subject, None, link, "no mail server")
    s, conn, from_name, mailbox = found
    if token:
        pixel = html.escape(f"{base}/api/v1/e/o/{token}.gif", quote=True)
        rendered.html = rendered.html.replace(
            "</body>", f'<img src="{pixel}" width="1" height="1" alt="" '
            'style="display:block;border:0;width:1px;height:1px"></body>')  # fmt: skip
    # build_message only reads the From and Reply-To addresses.
    who = cast(MailSettings, SimpleNamespace(from_email=s.from_email, reply_to=s.reply_to))
    msg = mail.build_message(who, from_name, to, rendered)
    if unsubscribe and token:
        msg["List-Unsubscribe"] = f"<{unsubscribe[1]}>"
        msg["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
        msg["Precedence"] = "bulk"
    return Prepared(conn, msg, subject, s.tenant_id, link, None, mailbox)


def _marketing_room(db: Session, tenant_id: uuid.UUID, now: datetime) -> int:
    """How many marketing emails the mailbox takes now: campaigns use the same daily limit."""
    s = marketing_mail.sender(db, tenant_id)
    if s is None:
        return 0
    r = limits.room(db, limits.key_of(s), limits.daily_cap(db, s, tenant_id), now)
    if r.reason is not None:
        return 0
    if r.left is None:
        return ROUND_MAX
    M = EngagementMessage
    mine = db.scalar(select(func.count()).select_from(M).where(
        M.tenant_id == tenant_id, M.marketing.is_(True),
        M.sent_at > now - timedelta(days=1))) or 0  # fmt: skip
    return max(0, r.left - int(mine))


def send_due(db: Session, settings: Settings, st: EngagementSettings,
             now: datetime | None = None) -> dict[str, int]:  # fmt: skip
    """Send an account's queued messages. Commits after each one, so nothing goes twice."""
    now = now or utcnow()
    M = EngagementMessage
    out = {"sent": 0, "failed": 0, "skipped": 0}
    open_now = in_hours(st, now)
    room = _marketing_room(db, st.tenant_id, now) if open_now else 0
    waits = [j.key for j in JOURNEYS if j.kind in ("reminder", "marketing")]
    stmt = select(M.id).where(M.tenant_id == st.tenant_id, M.status == "queued",
                              or_(M.next_try_at.is_(None), M.next_try_at <= now))  # fmt: skip
    if not open_now:
        stmt = stmt.where(or_(M.journey.not_in(waits), M.created_at < now - STALE))
    bad = 0
    for mid in list(db.scalars(stmt.order_by(M.marketing, M.created_at).limit(ROUND_MAX))):
        m = db.get(M, mid)
        if m is None or m.status != "queued":
            continue
        why = not_now(db, st, m, now)
        if why is None and m.marketing and room <= 0:
            continue
        if why is not None:
            m.status, m.error = "skipped", why
            out["skipped"] += 1
            db.commit()
            continue
        try:
            language = mail.recipient_language(db, st.tenant_id, m.email)
            values = values_of(
                db, settings, st, m, language, public_base(db, settings, m.tenant_id)
            )
            p = compose(db, settings, tenant_id=m.tenant_id, template=BY_KEY[m.journey].template,
                        to=m.email, values=values, token=m.token, language=language)  # fmt: skip
        except Exception as exc:
            log.exception("Could not prepare engagement email %s", m.id)
            p = Prepared(None, None, m.journey, None, None, f"could not prepare: {exc}"[:400])
        if p.reason == "no mail server":
            m.error = p.reason  # stays queued: it goes as soon as there is one
            db.commit()
            break
        m.link = (p.link or None) and p.link[:1000]
        error = p.reason
        if p.message is not None and p.conn is not None:
            try:
                mail.send_message(p.conn, p.message)
            except mail.MailError as exc:
                error = str(exc)
        if error is None:
            m.status, m.sent_at, m.error = "sent", utcnow(), None
            out["sent"] += 1
            bad = 0
            room -= m.marketing
        elif error == "message is off":
            m.status, m.error = "skipped", error
            out["skipped"] += 1
        else:
            m.attempts, m.error = m.attempts + 1, error[:500]
            bad += 1
            if m.attempts >= TRIES:
                m.status = "failed"
                out["failed"] += 1
            else:
                m.next_try_at = now + RETRY[min(m.attempts, len(RETRY)) - 1]
        if m.status != "queued":
            db.add(MailLog(tenant_id=m.tenant_id, sender_tenant_id=p.sender_tenant_id,
                           template_key=BY_KEY[m.journey].template, to_email=m.email,
                           subject=p.subject[:200], status=m.status, error=m.error))  # fmt: skip
        db.commit()
        if bad >= FAILS_IN_A_ROW:
            break  # the server has a problem: the rest waits for the next round
    return out


# ---------------------------------------------------------------- the worker


def run(database: Database, settings: Settings, now: datetime | None = None,
        tenant_ids: Iterable[uuid.UUID] | None = None) -> dict[str, int]:  # fmt: skip
    """One round over every account that isn't paused."""
    total = {"queued": 0, "sent": 0, "failed": 0, "skipped": 0}
    with database.session() as db:
        stmt = (
            select(EngagementSettings.tenant_id)
            .join(Tenant, Tenant.id == EngagementSettings.tenant_id)
            .where(EngagementSettings.enabled.is_(True), Tenant.status == TenantStatus.ACTIVE)
        )
        if tenant_ids is not None:
            stmt = stmt.where(EngagementSettings.tenant_id.in_(list(tenant_ids)))
        ids = list(db.scalars(stmt))
    for tid in ids:
        try:
            with database.session() as db:
                st = db.get(EngagementSettings, tid)
                if st is None:
                    continue
                total["queued"] += detect(db, st, now)
                db.commit()
                for k, v in send_due(db, settings, st, now).items():
                    total[k] += v
        except Exception:
            log.exception("Engagement round failed for account %s", tid)
    return total


class Worker:
    """A round every TICK_S seconds, in one process only."""

    def __init__(self, state: Any, settings: Settings) -> None:
        self.state, self.settings = state, settings
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._loop, name="engagement", daemon=True)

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
                log.exception("Engagement round failed")

    def round(self) -> None:
        database: Database = self.state.database
        if not database.configured:
            return
        with campaigns.only_one(database, LOCK) as mine:
            if mine:
                run(database, self.settings)


# ---------------------------------------------------------------- links in the emails


def by_token(db: Session, token: str) -> EngagementMessage | None:
    if not 20 <= len(token) <= 43:
        return None
    return db.scalar(select(EngagementMessage).where(EngagementMessage.token == token))


# ---------------------------------------------------------------- figures


@dataclass
class Stats:
    sent: int = 0
    opened: int = 0
    clicked: int = 0
    failed: int = 0
    queued: int = 0
    orders: int = 0


def stats(db: Session, tenant_id: uuid.UUID, days: int = 30) -> dict[str, Stats]:
    """Per journey, over the last days. The order, eSIM and how-to emails are counted from the
    mail log and have no opens or clicks."""
    M = EngagementMessage
    since = utcnow() - timedelta(days=days)
    out = {j.key: Stats() for j in JOURNEYS}
    for key, status, n, opened, clicked in db.execute(
        select(M.journey, M.status, func.count(), func.count(M.opened_at),
               func.count(M.clicked_at))
        .where(M.tenant_id == tenant_id, or_(M.created_at >= since, M.status == "queued"))
        .group_by(M.journey, M.status)
    ):  # fmt: skip
        s = out.setdefault(key, Stats())
        if status in ("sent", "failed", "queued"):
            setattr(s, status, n)
        if status == "sent":
            s.opened, s.clicked = opened, clicked
    # Bought within two weeks of an email (each order once per journey).
    for key, n in db.execute(
        select(M.journey, func.count(O.id.distinct())).join(O, and_(
            O.customer_id == M.customer_id, O.status == "paid", O.paid_at > M.sent_at,
            O.paid_at < func.timestampadd(text("DAY"), PURCHASE_WINDOW.days, M.sent_at)))
        .where(M.tenant_id == tenant_id, M.status == "sent", M.created_at >= since)
        .group_by(M.journey)
    ):  # fmt: skip
        out.setdefault(key, Stats()).orders = n
    mine = {j.template: j.key for j in JOURNEYS if j.kind == "existing"}
    for key, status, n in db.execute(
        select(MailLog.template_key, MailLog.status, func.count())
        .where(MailLog.tenant_id == tenant_id, MailLog.created_at >= since,
               MailLog.template_key.in_(mine), MailLog.status.in_(("sent", "failed")))
        .group_by(MailLog.template_key, MailLog.status)
    ):  # fmt: skip
        setattr(out[mine[key]], status, n)
    return out


def orders_after(
    db: Session, tenant_id: uuid.UUID, days: int = 30
) -> tuple[int, dict[str, Decimal]]:
    """Orders paid within two weeks of an engagement email, each once, and their value."""
    M = EngagementMessage
    since = utcnow() - timedelta(days=days)
    after = exists().where(
        M.customer_id == O.customer_id, M.tenant_id == tenant_id, M.status == "sent",
        M.created_at >= since, O.paid_at > M.sent_at,
        O.paid_at < func.timestampadd(text("DAY"), PURCHASE_WINDOW.days, M.sent_at))  # fmt: skip
    rows = db.execute(
        select(O.currency, func.count(), func.sum(O.total))
        .where(O.tenant_id == tenant_id, O.status == "paid", O.paid_at >= since, after)
        .group_by(O.currency)
    ).all()  # fmt: skip
    return sum(r[1] for r in rows), {r[0]: Decimal(r[2] or 0) for r in rows}


def audience(db: Session, tenant_id: uuid.UUID) -> tuple[int, int]:
    """(customers, of whom may get marketing)."""
    total = db.scalar(select(func.count()).select_from(C).where(C.tenant_id == tenant_id)) or 0
    ok = db.scalar(select(func.count()).select_from(C).where(C.tenant_id == tenant_id,
                                                            _consent(tenant_id))) or 0  # fmt: skip
    return int(total), int(ok)
