"""Campaign data: contacts chosen by rules and saved as a tag (models.CampaignSegment).

A contact's **stage** says where the person stands on the way from signing up to buying again:

- ``lead``           a contact that never made a shop account (imported or added by hand)
- ``registered``     has a shop account, never bought a plan
- ``not_installed``  bought a plan, the eSIM is not installed and no plan has started
- ``installed``      the eSIM is installed on a device, no plan has started yet
- ``used_once``      a plan has started (used), one plan bought in all
- ``repeat``         bought two or more plans and used one (recharged / bought again)

Cancelled plans don't count. "Installed" comes from the SIM: its install time or the device EID
the supplier reported. "Last activity" is the last plan bought, else the day the person joined.

Building a segment puts its tag on every matching contact in the owning account and the accounts
below it, and takes the tag off those that no longer match, so the tag always holds the data the
rules describe. A live segment is built again before a campaign counts or sends to its tag.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, case, func, literal, or_, select, update
from sqlalchemy.orm import Session

from app.models import CampaignContact, CampaignSegment, Customer, CustomerService, SimCard
from app.models.base import utcnow
from app.services import partners

STAGES = ("lead", "registered", "not_installed", "installed", "used_once", "repeat")
TAG_RE = re.compile(r"^[a-z0-9][a-z0-9 _.+\-]{0,39}$")


def norm_tag(tag: str) -> str:
    return re.sub(r"\s+", " ", (tag or "").strip().lower())[:40]


class DayRange(BaseModel):
    """Days ago, both ends included; None = open."""

    min: int | None = Field(None, ge=0, le=36500)
    max: int | None = Field(None, ge=0, le=36500)


class SegmentRules(BaseModel):
    """What a segment's contacts have in common. Everything left empty matches everyone."""

    stages: list[str] = Field(default_factory=list, max_length=len(STAGES))
    # Days since the last plan was bought, else since they joined.
    active_days: DayRange = Field(default_factory=DayRange)
    joined_days: DayRange = Field(default_factory=DayRange)
    bought_days: DayRange = Field(default_factory=DayRange)
    plans_min: int | None = Field(None, ge=0, le=1000)
    plans_max: int | None = Field(None, ge=0, le=1000)
    customer: list[str] = Field(default_factory=list, max_length=3)
    countries: list[str] = Field(default_factory=list, max_length=260)
    sources: list[str] = Field(default_factory=list, max_length=4)
    languages: list[str] = Field(default_factory=list, max_length=10)
    tags: list[str] = Field(default_factory=list, max_length=50)
    exclude_tags: list[str] = Field(default_factory=list, max_length=50)
    # Only people who get marketing email.
    gets_emails: bool = False
    # Accounts whose contacts count; empty: the owner and every account below it.
    tenant_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)

    @field_validator("stages")
    @classmethod
    def _stages(cls, v: list[str]) -> list[str]:
        bad = [s for s in v if s not in STAGES]
        if bad:
            raise ValueError(f"Unknown stage: {bad[0]}")
        return v


# ---------------------------------------------------------------------------- matching


def _facts() -> Any:
    """Per customer: plans bought, any started, any eSIM installed, last plan bought."""
    S, Sim = CustomerService, SimCard
    return (
        select(
            S.customer_id.label("customer_id"),
            func.count(S.id).label("plans"),
            func.max(case((S.activated_at.is_not(None), 1), else_=0)).label("used"),
            func.max(
                case((or_(Sim.installed_at.is_not(None), Sim.eid.is_not(None)), 1), else_=0)
            ).label("installed"),
            func.max(S.created_at).label("last_plan"),
        )
        .outerjoin(Sim, Sim.id == S.sim_id)
        .where(S.status != "cancelled")
        .group_by(S.customer_id)
        .subquery()
    )


def _stage_expr(facts: Any) -> Any:
    plans = func.coalesce(facts.c.plans, 0)
    return case(
        (CampaignContact.customer_id.is_(None), literal("lead")),
        (plans == 0, literal("registered")),
        (and_(facts.c.used == 0, facts.c.installed == 0), literal("not_installed")),
        (facts.c.used == 0, literal("installed")),
        (plans >= 2, literal("repeat")),
        else_=literal("used_once"),
    )


def _days_between(col: Any, r: DayRange, now: datetime) -> list[Any]:
    out = []
    if r.min is not None:
        out.append(col <= now - timedelta(days=r.min))
    if r.max is not None:
        out.append(col > now - timedelta(days=r.max + 1))
    return out


def scope_of(db: Session, owner: uuid.UUID, rules: SegmentRules) -> list[uuid.UUID]:
    allowed = partners.descendants(db, owner, include_self=True)
    if not rules.tenant_ids:
        return allowed
    keep = set(allowed)
    return [t for t in rules.tenant_ids if t in keep]


def match_query(
    db: Session, owner: uuid.UUID, rules: SegmentRules, *, now: datetime | None = None
) -> Any:
    """select(contact id, stage, days since last activity) for the contacts matching the rules."""
    from app.services.campaigns import _tag_filter

    now = now or utcnow()
    C = CampaignContact
    facts = _facts()
    stage = _stage_expr(facts)
    joined = func.coalesce(Customer.created_at, C.created_at)
    bought = func.coalesce(Customer.last_order_at, facts.c.last_plan)
    active = func.coalesce(bought, joined)
    scope = scope_of(db, owner, rules) or [uuid.uuid4()]
    stmt = (
        select(C.id, stage.label("stage"), active.label("active_at"))
        .outerjoin(Customer, Customer.id == C.customer_id)
        .outerjoin(facts, facts.c.customer_id == C.customer_id)
        .where(C.tenant_id.in_(scope))
    )
    if rules.stages:
        stmt = stmt.where(stage.in_(rules.stages))
    conds = (
        _days_between(active, rules.active_days, now)
        + _days_between(joined, rules.joined_days, now)
        + _days_between(bought, rules.bought_days, now)
    )
    for c in conds:
        stmt = stmt.where(c)
    plans = func.coalesce(facts.c.plans, 0)
    if rules.plans_min is not None:
        stmt = stmt.where(plans >= rules.plans_min)
    if rules.plans_max is not None:
        stmt = stmt.where(plans <= rules.plans_max)
    if rules.customer:
        stmt = stmt.where(C.customer_state.in_(rules.customer))
    if rules.countries:
        stmt = stmt.where(C.country_iso2.in_([c.upper() for c in rules.countries]))
    if rules.sources:
        stmt = stmt.where(C.source.in_(rules.sources))
    if rules.languages:
        stmt = stmt.where(C.language.in_(rules.languages))
    if rules.tags:
        stmt = stmt.where(_tag_filter(C.tags, [norm_tag(t) for t in rules.tags]))
    if rules.exclude_tags:
        stmt = stmt.where(~_tag_filter(C.tags, [norm_tag(t) for t in rules.exclude_tags]))
    if rules.gets_emails:
        stmt = stmt.where(C.subscribed.is_(True))
    return stmt


@dataclass
class Preview:
    total: int
    gets_emails: int
    by_stage: dict[str, int] = field(default_factory=dict)
    sample: list[CampaignContact] = field(default_factory=list)


def preview(db: Session, owner: uuid.UUID, rules: SegmentRules, sample: int = 8) -> Preview:
    from app.services.campaigns import sync_customers

    sync_customers(db, scope_of(db, owner, rules))
    sub = match_query(db, owner, rules).subquery()
    C = CampaignContact
    by = dict(db.execute(select(sub.c.stage, func.count()).group_by(sub.c.stage)).tuples().all())
    total = sum(by.values())
    subs = db.scalar(
        select(func.count()).select_from(sub).join(C, C.id == sub.c.id).where(C.subscribed)
    )
    rows = list(
        db.scalars(
            select(C).join(sub, sub.c.id == C.id).order_by(sub.c.active_at.desc()).limit(sample)
        )
    )
    return Preview(int(total), int(subs or 0), {k: int(v) for k, v in by.items()}, rows)


# ---------------------------------------------------------------------------- building


def _has(tag: str) -> Any:
    return func.json_contains(CampaignContact.tags, func.json_quote(tag))


@dataclass
class Built:
    total: int
    added: int
    removed: int


def build(db: Session, seg: CampaignSegment) -> Built:
    """Put the segment's tag on the contacts that match its rules, take it off the rest."""
    from app.services.campaigns import sync_customers

    C = CampaignContact
    rules = SegmentRules.model_validate(seg.rules or {})
    tag = seg.tag
    scope = partners.descendants(db, seg.tenant_id, include_self=True) or [uuid.uuid4()]
    sync_customers(db, scope_of(db, seg.tenant_id, rules))
    db.flush()
    ids = set(db.scalars(match_query(db, seg.tenant_id, rules).with_only_columns(C.id)))
    had = set(db.scalars(select(C.id).where(C.tenant_id.in_(scope), _has(tag))))
    add, drop = ids - had, had - ids
    for chunk in _chunks(sorted(add)):
        db.execute(
            update(C)
            .where(C.id.in_(chunk))
            .values(tags=func.json_array_append(C.tags, "$", tag))
            .execution_options(synchronize_session=False)
        )
    for chunk in _chunks(sorted(drop)):
        db.execute(
            update(C)
            .where(C.id.in_(chunk))
            .values(
                tags=func.json_remove(
                    C.tags, func.json_unquote(func.json_search(C.tags, "one", tag))
                )
            )
            .execution_options(synchronize_session=False)
        )
    attrs = {k: v for k, v in (("offer_code", seg.offer_code), ("offer", seg.offer)) if v}
    if attrs and ids:
        args: list[Any] = []
        for k, v in attrs.items():
            args += [f"$.{k}", v]
        for chunk in _chunks(sorted(ids)):
            db.execute(
                update(C)
                .where(C.id.in_(chunk))
                .values(attributes=func.json_set(C.attributes, *args))
                .execution_options(synchronize_session=False)
            )
    seg.contacts = len(ids)
    seg.built_at = utcnow()
    db.flush()
    db.expire_all()
    return Built(len(ids), len(add), len(drop))


def untag(db: Session, seg: CampaignSegment) -> int:
    """Take the segment's tag off every contact (when the segment is deleted)."""
    C = CampaignContact
    scope = partners.descendants(db, seg.tenant_id, include_self=True) or [uuid.uuid4()]
    res = db.execute(
        update(C)
        .where(C.tenant_id.in_(scope), _has(seg.tag))
        .values(
            tags=func.json_remove(
                C.tags, func.json_unquote(func.json_search(C.tags, "one", seg.tag))
            )
        )
        .execution_options(synchronize_session=False)
    )
    db.expire_all()
    return int(res.rowcount or 0)  # type: ignore[attr-defined]


def _chunks(ids: list[str], n: int = 2000) -> list[list[str]]:
    return [ids[i : i + n] for i in range(0, len(ids), n)]


def refresh_live(
    db: Session, sender: uuid.UUID, tags: list[str], *, older_than: timedelta | None = None
) -> int:
    """Build again the live segments a campaign of `sender` uses (by tag). With `older_than`,
    only those built longer ago than that. Returns how many were built."""
    wanted = {norm_tag(t) for t in tags if t}
    if not wanted:
        return 0
    chain = set(partners.descendants(db, sender, include_self=True))
    from app.services.tenancy import ancestor_ids

    chain.update(ancestor_ids(db, sender))
    n = 0
    for seg in db.scalars(
        select(CampaignSegment).where(
            CampaignSegment.tag.in_(wanted),
            CampaignSegment.live.is_(True),
            CampaignSegment.tenant_id.in_(chain),
        )
    ):
        if older_than and seg.built_at and seg.built_at > utcnow() - older_than:
            continue
        build(db, seg)
        n += 1
    return n


def clash(db: Session, owner: uuid.UUID, tag: str, *, but: str | None = None) -> str | None:
    """Why `tag` can't be a data tag of `owner`, or None."""
    from app.services.tenancy import ancestor_ids

    if not TAG_RE.match(tag):
        return "Use letters, numbers, spaces and . _ - + for the tag (up to 40)."
    chain = set(partners.descendants(db, owner, include_self=True))
    chain.update(ancestor_ids(db, owner))
    q = select(CampaignSegment.id).where(
        CampaignSegment.tag == tag, CampaignSegment.tenant_id.in_(chain)
    )
    if but:
        q = q.where(CampaignSegment.id != but)
    if db.scalar(q.limit(1)):
        return "Another saved data tag already uses this name."
    if but is None:
        scope = partners.descendants(db, owner, include_self=True) or [uuid.uuid4()]
        if db.scalar(
            select(CampaignContact.id).where(CampaignContact.tenant_id.in_(scope), _has(tag))
        ):
            return "Contacts already carry this tag by hand. Pick another name."
    return None


# ---------------------------------------------------------------------------- scenarios


@dataclass(frozen=True)
class Scenario:
    key: str
    group: str  # last_60, d60_120, d120
    name: str
    tag: str
    stages: tuple[str, ...]
    days: tuple[int | None, int | None]
    offer: str
    offer_code: str
    action: str
    subject: str
    message: str
    cta: str
    wave: int
    day: int

    def rules(self) -> SegmentRules:
        lo, hi = self.days
        return SegmentRules(stages=list(self.stages), active_days=DayRange(min=lo, max=hi))


# From the End-of-Year reactivation brief: cohort x time since last activity.
SCENARIOS: tuple[Scenario, ...] = (
    Scenario(
        "eoy_60_registered",
        "last_60",
        "Registered, no purchase (last 60 days)",
        "eoy 60d registered",
        ("registered",),
        (None, 59),
        "50% OFF",
        "EOY60-FIRST50",
        "Buy your first eSIM",
        "50% OFF your first eSIM — your next adventure starts here 🌍",
        "You've signed up, but your travel adventures haven't started yet! Let's change that. "
        "Get 50% OFF your first Tele.com eSIM and say goodbye to expensive roaming and airport "
        "SIM hunting. Your next adventure deserves better connectivity.",
        "Get 50% OFF",
        1,
        1,
    ),
    Scenario(
        "eoy_60_not_installed",
        "last_60",
        "Bought, eSIM not installed (last 60 days)",
        "eoy 60d not installed",
        ("not_installed",),
        (None, 59),
        "30% OFF",
        "EOY60-INSTALL30",
        "Install your eSIM",
        "Get 30% OFF — install your Tele.com eSIM today",
        "You already have your Tele.com eSIM. Now let's get it out of the digital drawer! "
        "Install your eSIM and get ready to connect wherever your travels take you. Here's 30% "
        "OFF to make your next trip even better.",
        "Install My eSIM",
        1,
        1,
    ),
    Scenario(
        "eoy_60_installed",
        "last_60",
        "eSIM installed, not activated (last 60 days)",
        "eoy 60d installed",
        ("installed",),
        (None, 59),
        "30% OFF",
        "EOY60-ACTIVATE30",
        "Activate your eSIM",
        "Your 30% OFF is waiting — activate your eSIM!",
        "Your eSIM is installed, but the adventure hasn't started yet. Activate your Tele.com "
        "eSIM and enjoy connectivity wherever you go. Here's 30% OFF your next purchase to get "
        "you moving!",
        "Activate My eSIM",
        1,
        1,
    ),
    Scenario(
        "eoy_60_used_once",
        "last_60",
        "Used once, never bought again (last 60 days)",
        "eoy 60d used once",
        ("used_once",),
        (None, 59),
        "25% OFF",
        "EOY60-NEXT25",
        "Buy your next eSIM",
        "Get 25% OFF your next eSIM, traveller ✈️",
        "Remember your last trip with Tele.com? We'd love to be part of your next one too. "
        "Whether it's another city or another continent, stay connected without the roaming "
        "surprises. Enjoy 25% OFF your next eSIM.",
        "Get My Next eSIM",
        1,
        1,
    ),
    Scenario(
        "eoy_60_repeat",
        "last_60",
        "Bought again at least once (last 60 days)",
        "eoy 60d repeat",
        ("repeat",),
        (None, 59),
        "25% OFF",
        "EOY60-CLUB25",
        "Buy your next eSIM",
        "25% OFF your next eSIM — where are you off to next?",
        "You're already part of the Tele.com travel club! So why stop now? Wherever the next "
        "adventure takes you, we've got your connectivity covered. Enjoy 25% OFF your next eSIM.",
        "Buy My Next eSIM",
        1,
        1,
    ),
    Scenario(
        "eoy_120_registered",
        "d60_120",
        "Registered, no purchase (60-120 days)",
        "eoy 60-120d registered",
        ("registered",),
        (60, 119),
        "30% OFF",
        "EOY120-FIRST30",
        "Buy your first eSIM",
        "Come back for 30% OFF your first eSIM 🌍",
        "Hey! It's been a while since you joined Tele.com. Still dreaming about your next "
        "getaway? Whether it's a weekend escape or a trip around the world, we're here to keep "
        "you connected. Come back and experience hassle-free travel connectivity.",
        "Explore eSIM Plans",
        2,
        3,
    ),
    Scenario(
        "eoy_120_subscribed",
        "d60_120",
        "Bought, eSIM not activated (60-120 days)",
        "eoy 60-120d subscribed",
        ("not_installed", "installed"),
        (60, 119),
        "25% OFF",
        "EOY120-ACTIVATE25",
        "Activate your eSIM",
        "25% OFF to get you connected — your eSIM is ready 👀",
        "You got your Tele.com eSIM, but we haven't seen you connect yet. Don't let your eSIM "
        "collect digital dust! Install and activate it before your next trip and enjoy "
        "connectivity without the roaming headaches.",
        "Activate My eSIM",
        2,
        3,
    ),
    Scenario(
        "eoy_120_repeat",
        "d60_120",
        "Bought again at least once (60-120 days)",
        "eoy 60-120d repeat",
        ("repeat",),
        (60, 119),
        "20% OFF",
        "EOY120-BACK20",
        "Buy your next eSIM",
        "We saved you 20% OFF your next eSIM ✈️",
        "We miss being part of your adventures! New destinations, new experiences and plenty of "
        "pictures to share. Wherever you're heading next, Tele.com is ready to go with you. "
        "Here's a reason to come back.",
        "Shop eSIM Plans",
        2,
        3,
    ),
    Scenario(
        "eoy_120p_registered",
        "d120",
        "Registered, no purchase (120+ days)",
        "eoy 120d+ registered",
        ("registered",),
        (120, None),
        "50% OFF",
        "EOYBACK-FIRST50",
        "Buy your first eSIM",
        "A welcome-back gift: 50% OFF your first eSIM 🌍",
        "Hey stranger! It's been a while since you joined Tele.com. The world is still waiting "
        "to be explored, and we've got your connectivity covered. Whether you're planning a "
        "beach escape, a city break or an adventure somewhere new, let's get you connected "
        "again. Come back with 50% OFF your first eSIM. Your next adventure starts here!",
        "Come Back & Get 50% OFF",
        3,
        5,
    ),
)
SCENARIO_GROUPS = (
    ("last_60", "Last 60 days"),
    ("d60_120", "60-120 days"),
    ("d120", "120 days+"),
)


@dataclass(frozen=True)
class FollowUp:
    key: str
    name: str
    subject: str
    message: str
    cta: str
    wave: int
    day: int  # days after day 1; -2 = two days before the end date


# Sent to everyone still in the cohorts (live tags drop people who took the action).
FOLLOW_UPS: tuple[FollowUp, ...] = (
    FollowUp(
        "year_end",
        "Year-end sale",
        "50% OFF your next adventure — end the year connected 🌍",
        "The year is almost over, but your adventures don't have to be! Before the year wraps "
        "up, grab an exclusive Tele.com deal and get ready for your next trip. Less roaming. "
        "More exploring. More memories.",
        "Grab My Offer",
        0,
        0,
    ),
    FollowUp(
        "last_chance",
        "Last chance",
        "Last chance to claim your 50% OFF Tele.com deal ✈️",
        "Just a little reminder: your exclusive Tele.com offer won't be around forever. Don't "
        "miss your chance to get connected for less. Grab your eSIM, pack your bags and leave "
        "the roaming worries behind.",
        "Claim My Discount",
        4,
        7,
    ),
    FollowUp(
        "final_48h",
        "Final 48 hours",
        "48 hours left: claim your 50% OFF before it flies away",
        "The countdown is on! Your exclusive Tele.com offer is almost gone. Whether you're "
        "travelling tomorrow or planning your next getaway, now is the perfect time to get your "
        "eSIM sorted. Don't let this deal fly away!",
        "Shop Before It Ends",
        5,
        -2,
    ),
)


def scenario(key: str) -> Scenario | None:
    return next((s for s in SCENARIOS if s.key == key), None)


def follow_up(key: str) -> FollowUp | None:
    return next((f for f in FOLLOW_UPS if f.key == key), None)


def scenario_plan(s: Scenario) -> dict[str, Any]:
    return {
        "action": s.action,
        "subject": s.subject,
        "message": s.message,
        "cta": s.cta,
        "wave": s.wave,
        "day": s.day,
    }


def preheader_of(message: str) -> str:
    first = re.split(r"(?<=[.!?])\s", message.strip(), maxsplit=1)[0]
    return first[:200]
