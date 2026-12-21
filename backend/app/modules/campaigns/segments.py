"""Campaign data (Marketing > Contacts > Campaign data): contacts picked by rules, saved as a tag.

- `campaigns.view`      list saved data tags, ready scenarios, preview what rules match
- `campaigns.contacts`  save, change, build again and delete data tags
- `campaigns.manage`    plan draft campaigns (one per data tag, in waves) from saved data tags

A data tag belongs to one account and covers its contacts and those of the accounts below it.
Campaigns pick the data through the usual audience tags; a live data tag is built again right
before a campaign counts or sends to it.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import Campaign, CampaignSegment
from app.modules.campaigns.router import ContactRow, _contact_row, _names, _record
from app.services import campaign_segments as seg_svc
from app.services import campaigns as svc
from app.services import partners

router = APIRouter(prefix="/campaigns/segments", tags=["campaigns"])

ViewCtx = Annotated[SessionContext, Depends(require("campaigns.view"))]
ContactsCtx = Annotated[SessionContext, Depends(require("campaigns.contacts"))]
ManageCtx = Annotated[SessionContext, Depends(require("campaigns.manage"))]
TenantQ = Annotated[uuid.UUID | None, Query()]


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


class SegmentPlan(BaseModel):
    action: str | None = Field(None, max_length=120)
    subject: str | None = Field(None, max_length=200)
    message: str | None = Field(None, max_length=2000)
    cta: str | None = Field(None, max_length=60)
    wave: int | None = Field(None, ge=1, le=20)
    day: int | None = Field(None, ge=1, le=366)


class SegmentOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    tag: str
    name: str
    description: str | None
    rules: dict[str, Any]
    live: bool
    offer_code: str | None
    offer: str | None
    plan: SegmentPlan
    scenario: str | None
    contacts: int
    built_at: datetime | None
    created_by: str | None
    updated_at: datetime
    can_edit: bool


class SegmentIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    tag: str = Field(min_length=1, max_length=40)
    description: str | None = Field(None, max_length=500)
    rules: seg_svc.SegmentRules = Field(default_factory=seg_svc.SegmentRules)
    live: bool = True
    offer_code: str | None = Field(None, max_length=40)
    offer: str | None = Field(None, max_length=60)
    plan: SegmentPlan = Field(default_factory=SegmentPlan)
    scenario: str | None = Field(None, max_length=40)


class SegmentUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    description: str | None = Field(None, max_length=500)
    rules: seg_svc.SegmentRules | None = None
    live: bool | None = None
    offer_code: str | None = Field(None, max_length=40)
    offer: str | None = Field(None, max_length=60)
    plan: SegmentPlan | None = None


class SegmentPreviewIn(BaseModel):
    rules: seg_svc.SegmentRules
    tenant_id: uuid.UUID | None = None


class SegmentPreviewOut(BaseModel):
    total: int
    gets_emails: int
    by_stage: dict[str, int]
    sample: list[ContactRow]


class SegmentBuildOut(BaseModel):
    segment: SegmentOut
    added: int
    removed: int


class ScenarioOut(BaseModel):
    key: str
    group: str
    name: str
    tag: str
    rules: dict[str, Any]
    offer: str
    offer_code: str
    plan: SegmentPlan
    saved_id: str | None
    contacts: int | None


class FollowUpOut(BaseModel):
    key: str
    name: str
    subject: str
    message: str
    cta: str
    wave: int
    day: int


class ScenarioGroup(BaseModel):
    key: str
    label: str


class ScenariosOut(BaseModel):
    title: str
    goal: str
    groups: list[ScenarioGroup]
    scenarios: list[ScenarioOut]
    follow_ups: list[FollowUpOut]


class FromScenariosIn(BaseModel):
    keys: list[str] = Field(min_length=1, max_length=50)
    tenant_id: uuid.UUID | None = None


class CampaignPlanIn(BaseModel):
    segment_ids: list[str] = Field(min_length=1, max_length=50)
    follow_ups: list[str] = Field(default_factory=list, max_length=5)
    # Day 1 of the plan (send time of wave 1), with its time zone.
    start_at: datetime
    # When the offer ends: "Final 48 hours" goes two days before it.
    end_at: datetime | None = None
    timezone: str | None = Field(None, max_length=64)
    name: str = Field("End-of-year reactivation", min_length=1, max_length=60)
    tenant_id: uuid.UUID | None = None


class PlannedCampaignOut(BaseModel):
    id: str
    name: str
    wave: int
    subject: str
    tags: list[str]
    scheduled_at: datetime | None


# ------------------------------------------------------------------------------- helpers


def _out(
    db: Session, ctx: SessionContext, s: CampaignSegment, names: dict[uuid.UUID, str]
) -> SegmentOut:
    mine = set(partners.descendants(db, ctx.user.tenant_id, include_self=True))
    return SegmentOut(
        id=s.id,
        tenant_id=s.tenant_id,
        tenant_name=names.get(s.tenant_id, ""),
        tag=s.tag,
        name=s.name,
        description=s.description,
        rules=s.rules or {},
        live=s.live,
        offer_code=s.offer_code,
        offer=s.offer,
        plan=SegmentPlan.model_validate(s.plan or {}),
        scenario=s.scenario,
        contacts=s.contacts,
        built_at=s.built_at,
        created_by=s.created_by,
        updated_at=s.updated_at,
        can_edit="campaigns.contacts" in ctx.permissions and s.tenant_id in mine,
    )


def _one(db: Session, ctx: SessionContext, segment_id: str) -> CampaignSegment:
    s = db.get(CampaignSegment, segment_id[:36])
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, s.tenant_id)
    return s


def _check_rules(db: Session, owner: uuid.UUID, rules: seg_svc.SegmentRules) -> None:
    allowed = set(partners.descendants(db, owner, include_self=True))
    if any(t not in allowed for t in rules.tenant_ids):
        raise _bad("Data can only come from the account and the accounts below it.")


def _code(v: str | None) -> str | None:
    v = (v or "").strip()
    return v or None


# ------------------------------------------------------------------------------- routes


@router.get("", response_model=list[SegmentOut])
def list_segments(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> list[SegmentOut]:
    if tenant_id is not None:
        scope = [tenant_in_scope(db, ctx, tenant_id).id]
    else:
        scope = partners.descendants(db, ctx.user.tenant_id, include_self=True)
    rows = list(
        db.scalars(
            select(CampaignSegment)
            .where(CampaignSegment.tenant_id.in_(scope or [uuid.uuid4()]))
            .order_by(CampaignSegment.created_at, CampaignSegment.tag)
        )
    )
    names = _names(db, {s.tenant_id for s in rows})
    return [_out(db, ctx, s, names) for s in rows]


@router.get("/scenarios", response_model=ScenariosOut)
def scenarios(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> ScenariosOut:
    owner = tenant_in_scope(db, ctx, tenant_id).id
    saved = {
        s.scenario: s
        for s in db.scalars(
            select(CampaignSegment).where(
                CampaignSegment.tenant_id == owner, CampaignSegment.scenario.is_not(None)
            )
        )
    }
    return ScenariosOut(
        title="End-of-year reactivation",
        goal="Get people to their next best action (buy, install, activate, buy again) before "
        "1 January, with a stronger offer for colder groups.",
        groups=[ScenarioGroup(key=k, label=v) for k, v in seg_svc.SCENARIO_GROUPS],
        scenarios=[
            ScenarioOut(
                key=s.key,
                group=s.group,
                name=s.name,
                tag=s.tag,
                rules=s.rules().model_dump(mode="json"),
                offer=s.offer,
                offer_code=s.offer_code,
                plan=SegmentPlan.model_validate(seg_svc.scenario_plan(s)),
                saved_id=saved[s.key].id if s.key in saved else None,
                contacts=saved[s.key].contacts if s.key in saved else None,
            )
            for s in seg_svc.SCENARIOS
        ],
        follow_ups=[
            FollowUpOut(
                key=f.key,
                name=f.name,
                subject=f.subject,
                message=f.message,
                cta=f.cta,
                wave=f.wave,
                day=f.day,
            )
            for f in seg_svc.FOLLOW_UPS
        ],
    )


@router.post("/preview", response_model=SegmentPreviewOut)
def preview(body: SegmentPreviewIn, db: DbDep, ctx: ViewCtx) -> SegmentPreviewOut:
    owner = tenant_in_scope(db, ctx, body.tenant_id).id
    _check_rules(db, owner, body.rules)
    p = seg_svc.preview(db, owner, body.rules)
    names = _names(db, {c.tenant_id for c in p.sample})
    return SegmentPreviewOut(
        total=p.total,
        gets_emails=p.gets_emails,
        by_stage=p.by_stage,
        sample=[_contact_row(c, names) for c in p.sample],
    )


def _create(db: Session, ctx: SessionContext, owner: uuid.UUID, body: SegmentIn) -> CampaignSegment:
    tag = seg_svc.norm_tag(body.tag)
    why = seg_svc.clash(db, owner, tag)
    if why:
        raise _bad(why)
    _check_rules(db, owner, body.rules)
    s = CampaignSegment(
        tenant_id=owner,
        tag=tag,
        name=body.name.strip(),
        description=(body.description or "").strip() or None,
        rules=body.rules.model_dump(mode="json"),
        live=body.live,
        offer_code=_code(body.offer_code),
        offer=_code(body.offer),
        plan=body.plan.model_dump(exclude_none=True),
        scenario=body.scenario,
        created_by=ctx.user.email,
        updated_by=ctx.user.email,
    )
    db.add(s)
    db.flush()
    seg_svc.build(db, s)
    return s


@router.post("", response_model=SegmentOut, status_code=201)
def create_segment(
    body: SegmentIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx, tenant_id: TenantQ = None
) -> SegmentOut:
    owner = tenant_in_scope(db, ctx, tenant_id).id
    s = _create(db, ctx, owner, body)
    _record(db, meta, ctx, "campaigns.segment.create", "campaign_segment", s.id,
            after={"tag": s.tag, "contacts": s.contacts})  # fmt: skip
    return _out(db, ctx, s, _names(db, {s.tenant_id}))


@router.post("/from-scenarios", response_model=list[SegmentOut], status_code=201)
def from_scenarios(
    body: FromScenariosIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx
) -> list[SegmentOut]:
    owner = tenant_in_scope(db, ctx, body.tenant_id).id
    have = {
        s.scenario: s
        for s in db.scalars(
            select(CampaignSegment).where(
                CampaignSegment.tenant_id == owner, CampaignSegment.scenario.is_not(None)
            )
        )
    }
    out: list[CampaignSegment] = []
    for key in dict.fromkeys(body.keys):
        sc = seg_svc.scenario(key)
        if sc is None:
            raise _bad(f"Unknown scenario: {key}")
        if key in have:
            seg_svc.build(db, have[key])
            out.append(have[key])
            continue
        out.append(
            _create(
                db,
                ctx,
                owner,
                SegmentIn(
                    name=sc.name,
                    tag=sc.tag,
                    rules=sc.rules(),
                    live=True,
                    offer_code=sc.offer_code,
                    offer=sc.offer,
                    plan=SegmentPlan.model_validate(seg_svc.scenario_plan(sc)),
                    scenario=sc.key,
                ),
            )
        )
    _record(db, meta, ctx, "campaigns.segment.from_scenarios", "campaign_segment",
            out[0].id if out else "",
            after={"keys": body.keys, "ids": [s.id for s in out]})  # fmt: skip
    names = _names(db, {owner})
    return [_out(db, ctx, s, names) for s in out]


@router.put("/{segment_id}", response_model=SegmentOut)
def update_segment(
    segment_id: str, body: SegmentUpdate, db: DbDep, meta: MetaDep, ctx: ContactsCtx
) -> SegmentOut:
    s = _one(db, ctx, segment_id)
    data = body.model_dump(exclude_unset=True)
    if body.rules is not None:
        _check_rules(db, s.tenant_id, body.rules)
        s.rules = body.rules.model_dump(mode="json")
    if body.plan is not None:
        s.plan = body.plan.model_dump(exclude_none=True)
    if body.name is not None:
        s.name = body.name.strip()
    if "description" in data:
        s.description = (body.description or "").strip() or None
    if body.live is not None:
        s.live = body.live
    if "offer_code" in data:
        s.offer_code = _code(body.offer_code)
    if "offer" in data:
        s.offer = _code(body.offer)
    s.updated_by = ctx.user.email
    db.flush()
    seg_svc.build(db, s)
    _record(db, meta, ctx, "campaigns.segment.update", "campaign_segment", s.id,
            after={"fields": sorted(data), "contacts": s.contacts})  # fmt: skip
    return _out(db, ctx, s, _names(db, {s.tenant_id}))


@router.post("/{segment_id}/build", response_model=SegmentBuildOut)
def build_segment(segment_id: str, db: DbDep, ctx: ContactsCtx) -> SegmentBuildOut:
    s = _one(db, ctx, segment_id)
    b = seg_svc.build(db, s)
    return SegmentBuildOut(segment=_out(db, ctx, s, _names(db, {s.tenant_id})), added=b.added,
                    removed=b.removed)  # fmt: skip


@router.delete("/{segment_id}", status_code=204)
def delete_segment(segment_id: str, db: DbDep, meta: MetaDep, ctx: ContactsCtx) -> None:
    s = _one(db, ctx, segment_id)
    n = seg_svc.untag(db, s)
    _record(db, meta, ctx, "campaigns.segment.delete", "campaign_segment", s.id,
            before={"tag": s.tag, "contacts": n})  # fmt: skip
    db.delete(s)
    db.flush()


@router.post("/plan", response_model=list[PlannedCampaignOut], status_code=201)
def plan_campaigns(
    body: CampaignPlanIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> list[PlannedCampaignOut]:
    """Draft campaigns from data tags: one per tag on its wave's day, then the chosen follow-ups
    to everyone still in those tags. Drafts carry subject, preview text, audience and a
    suggested send time; a template is picked in each before it can be scheduled."""
    sender = tenant_in_scope(db, ctx, body.tenant_id).id
    if body.start_at.tzinfo is None or (body.end_at and body.end_at.tzinfo is None):
        raise _bad("Give the time with its time zone.")
    if body.end_at and body.end_at <= body.start_at:
        raise _bad("The offer must end after day 1.")
    chain = set(partners.descendants(db, sender, include_self=True))
    from app.services.tenancy import ancestor_ids

    chain.update(ancestor_ids(db, sender))
    segs = [_one(db, ctx, i) for i in dict.fromkeys(body.segment_ids)]
    if any(s.tenant_id not in chain for s in segs):
        raise _bad("A data tag of another part of the network can't be used by this account.")
    start = body.start_at
    out: list[Campaign] = []
    waves: dict[str, int] = {}

    def add(name: str, subject: str, message: str | None, tags: list[str], wave: int,
            at: datetime | None) -> None:  # fmt: skip
        c = Campaign(
            tenant_id=sender,
            name=name[:120],
            subject=subject[:200],
            preheader=seg_svc.preheader_of(message) if message else None,
            audience=svc.Audience(tags=tags).model_dump(mode="json"),
            status="draft",
            scheduled_at=at,
            timezone=body.timezone,
            created_by=ctx.user.email,
            updated_by=ctx.user.email,
            links=[],
        )
        db.add(c)
        out.append(c)
        waves[name] = wave

    ordered = sorted(segs, key=lambda s: ((s.plan or {}).get("wave") or 1, s.created_at))
    for s in ordered:
        p = s.plan or {}
        wave = int(p.get("wave") or 1)
        day = int(p.get("day") or 1)
        add(f"{body.name} · Wave {wave} · {s.name}", p.get("subject") or s.name,
            p.get("message"), [s.tag], wave, start + timedelta(days=day - 1))  # fmt: skip
    tags = [s.tag for s in segs]
    for key in dict.fromkeys(body.follow_ups):
        f = seg_svc.follow_up(key)
        if f is None:
            raise _bad(f"Unknown follow-up: {key}")
        if f.day < 0:
            at = (body.end_at + timedelta(days=f.day)) if body.end_at else None
        else:
            at = start + timedelta(days=max(f.day, 1) - 1)
        wave = f.wave or 1
        add(f"{body.name} · Wave {wave} · {f.name}", f.subject, f.message, tags, wave, at)
    db.flush()
    ids = out[0].id if out else ""
    _record(db, meta, ctx, "campaigns.campaign.plan", "campaign", ids,
            after={"count": len(out), "tags": tags, "ids": [c.id for c in out]})  # fmt: skip
    return [
        PlannedCampaignOut(
            id=c.id,
            name=c.name,
            wave=waves[c.name],
            subject=c.subject,
            tags=list(c.audience.get("tags") or []),
            scheduled_at=c.scheduled_at,
        )
        for c in out
    ]
