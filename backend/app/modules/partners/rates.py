"""Partners > (a partner) > Rate cards: the prices a partner pays, built from its costs with a
margin on every line (see app/models/partner_rate.py and app/services/partner_rates.py).

A card is a draft until it is activated; only one card per partner is active, and activating
one retires the one before. Active and retired cards never change: copy one to a new draft to
change prices. Costs are never taken from the browser: they are always looked up again here.

Viewing needs tenants.view; building, importing and activating need tenants.rates. Only cards
of accounts below the caller's own are reachable (a partner never sees what it costs above).

The account's own card (the one the account above built for it) is shown to the account itself
by GET /partners/me/rate-card, view only, with the prices it pays and nothing else: no costs,
margins or suppliers from above.
"""

from __future__ import annotations

import re
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import (
    DbDep,
    MetaDep,
    SessionContext,
    SettingsDep,
    require,
    require_any,
    tenant_in_scope,
)
from app.models import (
    GeoCountry,
    PartnerRate,
    PartnerRateCard,
    Supplier,
    Tenant,
    TenantProfile,
    TenantStatus,
)
from app.models.base import utcnow
from app.models.supplier_rate import CHARGES
from app.services import audit, business_types, mvno, partners, resellers
from app.services import charges as chg
from app.services import partner_rates as pr
from app.services import roamability_catalogue as roam
from app.services import supplier_rates as svc
from app.services.tenancy import visible_tenant_ids

router = APIRouter(prefix="/partners", tags=["partner rates"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
RatesCtx = Annotated[SessionContext, Depends(require("tenants.rates"))]
# The account's own card: anyone who works with partners, rate cards or catalogues may read it.
# (Same rights as the menu row, menu_router.BELOW_ONLY_ROUTES.)
OwnCtx = Annotated[
    SessionContext, Depends(require_any("tenants.view", "tenants.rates", "catalogue.view"))
]
CURRENCY = re.compile(r"^[A-Z]{3}$")
MCCMNC = re.compile(r"^\d{5,6}$")
Format = Literal["csv", "xlsx"]
DRAFT_ONLY = "Only a draft can be changed. Copy this card to change prices."
RateKey = Literal["data_per_mb", "sms", "voice_mo", "voice_mt"]


# ---------------------------------------------------------------- shapes


class RateValues(BaseModel):
    data_per_mb: float | None = None
    sms: float | None = None
    voice_mo: float | None = None
    voice_mt: float | None = None


class Rule(BaseModel):
    kind: Literal["pct", "amount"]
    value: float
    round: int | None = Field(default=None, ge=0, le=6)


class CardHealth(BaseModel):
    lines: int
    countries: int
    priced: int
    below_cost: int
    at_cost: int
    no_cost: int
    unpriced: int
    avg_markup: float | None
    min_markup: float | None


class CardSummary(BaseModel):
    id: str
    tenant_id: uuid.UUID
    version: int
    name: str | None
    status: str
    currency: str
    source: str
    supplier_ids: list[str]
    supplier_names: list[str]
    source_file: str | None
    costs_on: date | None
    notes: str | None
    created_by: str | None
    created_at: datetime
    activated_at: datetime | None
    activated_by: str | None
    retired_at: datetime | None
    health: CardHealth
    # Lines whose cost moved since the card was built: the suppliers' (or the partner above's)
    # rates changed. On the active card that is the alert to update it, margins kept.
    cost_changes: int = 0
    # Of those, countries / networks the suppliers price now that the card has no line for
    # (a supplier's new card added countries); updating the card adds them on its usual margins.
    new_lines: int = 0


class LineOut(BaseModel):
    id: str
    country_iso2: str
    network: str
    mccmnc: str
    supplier_id: str | None
    cost: RateValues
    sell: RateValues
    rules: dict[str, Rule]
    notes: str | None
    # Today's cost when it is no longer what the line was built on.
    cost_now: RateValues | None = None


class ChargeOut(BaseModel):
    charge: str
    cost: float | None
    price: float | None
    rule: Rule | None
    # Today's cost when it is no longer what the card was built on.
    cost_now: float | None = None
    cost_moved: bool = False


class ChargeGroupOut(BaseModel):
    key: str
    supplier_id: str
    supplier_name: str | None
    supply_type: str
    currency: str
    items: list[ChargeOut]


class CardDetail(CardSummary):
    lines: list[LineOut]
    charges: list[ChargeGroupOut] = Field(default_factory=list)
    editable: bool


class SourceSupplier(BaseModel):
    id: str
    name: str
    code: str
    currency: str | None
    lines: int
    countries: int


class RateCardsOut(BaseModel):
    cards: list[CardSummary]
    source: str  # suppliers or parent
    suppliers: list[SourceSupplier]
    partner_currency: str | None
    partner_status: TenantStatus
    can_manage: bool


def _all_rates() -> list[RateKey]:
    return ["data_per_mb", "sms", "voice_mo", "voice_mt"]


class CreateIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    supplier_ids: list[str] = Field(default_factory=list, max_length=50)
    margin: Rule = Field(default_factory=lambda: Rule(kind="pct", value=0))
    rates: list[RateKey] = Field(default_factory=_all_rates)
    notes: str | None = Field(default=None, max_length=2000)
    # Margin on the fixed charges (eSIM activation, network fees, ...): none passes them on at
    # cost, the usual way.
    charge_margin: Rule | None = None
    # Make it the partner's card straight away, replacing the one in use (new margins).
    activate: bool = False
    accept_below_cost: bool = False


class LineIn(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    network: str = Field(default="", max_length=80)
    mccmnc: str = Field(default="", max_length=6)
    sell: RateValues
    rules: dict[RateKey, Rule | None] = Field(default_factory=dict)
    notes: str | None = Field(default=None, max_length=255)


class ChargeIn(BaseModel):
    price: float | None = None
    rule: Rule | None = None


class SaveIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    lines: list[LineIn] = Field(max_length=svc.MAX_ROWS)
    # {"<supplier_id>/<type>": {charge: {price, rule}}}; left out keeps the charges as they are.
    charges: dict[str, dict[str, ChargeIn]] | None = None


class ActivateIn(BaseModel):
    accept_below_cost: bool = False


class CopyIn(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    refresh_costs: bool = True


class RowIssue(BaseModel):
    row: int
    country: str
    messages: list[str]


class ImportResult(BaseModel):
    applied: bool
    rows: int
    lines: int
    with_cost: int
    without_cost: int
    below_cost: int
    currency: str
    errors: list[RowIssue]
    warnings: list[RowIssue]
    created: CardDetail | None = None


class Refreshed(BaseModel):
    card: CardDetail
    changed: int
    repriced: int
    lost_cost: int


# ---------------------------------------------------------------- helpers


def _today() -> date:
    return datetime.now(UTC).date()


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _d(v: float | None) -> Decimal | None:
    if v is None:
        return None
    d = Decimal(str(v))
    if not d.is_finite() or d < 0 or d > pr.MAX_RATE:
        raise _bad("Prices are numbers from 0 up to 100000.")
    return d.quantize(pr.SIX)


def _values(r: dict[str, Decimal | None]) -> RateValues:
    return RateValues(**{k: _f(r.get(k)) for k in pr.RATES})


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _partner(db: Session, ctx: SessionContext, tenant_id: uuid.UUID) -> Tenant:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    try:
        pr.source_kind(db, t)
    except pr.PartnerRatesError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found") from None
    return t


def _cards(db: Session, tenant_id: uuid.UUID) -> list[PartnerRateCard]:
    return list(
        db.scalars(
            select(PartnerRateCard)
            .where(PartnerRateCard.tenant_id == tenant_id)
            .order_by(PartnerRateCard.version.desc())
        )
    )


def _card(db: Session, tenant_id: uuid.UUID, card_id: str) -> PartnerRateCard:
    c = db.get(PartnerRateCard, card_id)
    if c is None or c.tenant_id != tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c


def _health(lines: list[PartnerRate]) -> CardHealth:
    h = pr.health(lines)
    return CardHealth(
        lines=h.lines, countries=h.countries, priced=h.priced, below_cost=h.below_cost,
        at_cost=h.at_cost, no_cost=h.no_cost, unpriced=h.unpriced, avg_markup=h.avg_markup,
        min_markup=h.min_markup,
    )  # fmt: skip


def _summary(db: Session, c: PartnerRateCard, names: dict[str, str] | None = None) -> CardSummary:
    names = names if names is not None else pr.supplier_names(db, set(c.supplier_ids or []))
    return CardSummary(
        id=c.id, tenant_id=c.tenant_id, version=c.version, name=c.name, status=c.status,
        currency=c.currency, source=c.source, supplier_ids=list(c.supplier_ids or []),
        supplier_names=[names[s] for s in c.supplier_ids or [] if s in names],
        source_file=c.source_file, costs_on=c.costs_on, notes=c.notes, created_by=c.created_by,
        created_at=c.created_at, activated_at=c.activated_at, activated_by=c.activated_by,
        retired_at=c.retired_at, health=_health(c.lines),
    )  # fmt: skip


def _rules_out(raw: dict[str, Any] | None) -> dict[str, Rule]:
    out: dict[str, Rule] = {}
    for k, v in (raw or {}).items():
        if k in pr.RATES and v:
            out[k] = Rule(kind=v["kind"], value=float(v["value"]), round=v.get("round"))
    return out


def _charges_out(db: Session, t: Tenant, c: PartnerRateCard) -> list[ChargeGroupOut]:
    moved = set(chg.drift(db, t, c, _today())) if c.charges else set()
    now: dict[str, chg.Costs] = {}
    if moved:
        try:
            now = chg.costs(db, t, c.supplier_ids or None, _today())
        except pr.PartnerRatesError:
            now = {}
    groups = c.charges or {}
    names = pr.supplier_names(db, {k.split("/")[0] for k in groups})
    out: list[ChargeGroupOut] = []
    for key, g in groups.items():
        sid, _, typ = key.partition("/")
        items = []
        for k in CHARGES:
            v = (g.get("items") or {}).get(k)
            if v is None:
                continue
            r = v.get("rule")
            cur = now[key].amounts.get(k) if key in now else None
            items.append(ChargeOut(
                charge=k, cost=_fv(v.get("cost")), price=_fv(v.get("price")),
                rule=Rule(kind=r["kind"], value=float(r["value"]), round=r.get("round"))
                if r else None,
                cost_now=float(cur) if f"{key}:{k}" in moved and cur is not None else None,
                cost_moved=f"{key}:{k}" in moved,
            ))  # fmt: skip
        out.append(
            ChargeGroupOut(
                key=key,
                supplier_id=sid,
                supplier_name=names.get(sid),
                supply_type=typ or "travel",
                currency=g.get("currency") or c.currency,
                items=items,
            )
        )
    out.sort(key=lambda x: ((x.supplier_name or "").lower(), x.supply_type))
    return out


def _fv(v: Any) -> float | None:
    return None if v is None else float(v)


def _detail(db: Session, t: Tenant, c: PartnerRateCard) -> CardDetail:
    moved = pr.drift(db, t, c, _today())
    lines = [LineOut(
        id=ln.id, country_iso2=ln.country_iso2, network=ln.network, mccmnc=ln.mccmnc,
        supplier_id=ln.supplier_id, cost=_values(pr.costs_of(ln)), sell=_values(pr.sells_of(ln)),
        rules=_rules_out(ln.rules), notes=ln.notes,
        cost_now=_values(moved[ln.id].rates) if ln.id in moved else None,
    ) for ln in c.lines]  # fmt: skip
    s = _summary(db, c)
    new = len(pr.added(db, t, c, _today()))
    return CardDetail(**s.model_dump(exclude={"cost_changes", "new_lines"}), lines=lines,
                      charges=_charges_out(db, t, c), new_lines=new,
                      cost_changes=len(moved) + len(chg.drift(db, t, c, _today())) + new,
                      editable=c.status == "draft")  # fmt: skip


def _record(db: Session, meta: MetaDep, ctx: SessionContext, t: Tenant, action: str,
            c: PartnerRateCard, after: dict[str, Any] | None = None,
            before: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=t.id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="partner_rate_card", entity_id=c.id,
        before=before, after={"version": c.version, "name": c.name, **(after or {})},
    )  # fmt: skip


def _snap(c: PartnerRateCard) -> dict[str, Any]:
    h = pr.health(c.lines)
    return {"status": c.status, "lines": h.lines, "below_cost": h.below_cost,
            "avg_markup": round(h.avg_markup, 2) if h.avg_markup is not None else None}  # fmt: skip


def _new_card(db: Session, t: Tenant, ctx: SessionContext, **kw: Any) -> PartnerRateCard:
    card = PartnerRateCard(tenant_id=t.id, version=pr.next_version(db, t.id), status="draft",
                           created_by=ctx.user.email, **kw)  # fmt: skip
    db.add(card)
    return card


def _known_countries(db: Session, iso: set[str]) -> set[str]:
    return set(db.scalars(select(GeoCountry.iso2).where(GeoCountry.iso2.in_(iso or {""}))))


# ---------------------------------------------------------------- list and sources


class OverviewCard(BaseModel):
    """A partner's rate card at a glance: what it covers and what it sells."""

    id: str
    version: int
    name: str | None
    status: str
    currency: str
    supplier_names: list[str]
    activated_at: datetime | None
    created_at: datetime
    countries: int
    lines: int
    # Lines with a selling price for each service.
    data: int
    sms: int
    voice: int
    avg_markup: float | None
    below_cost: int
    cost_changes: int = 0


class OverviewMvno(BaseModel):
    """The partner's MVNO rate card: packages with a number, priced per term."""

    status: str | None  # active, draft, or None when there is no card yet
    currency: str | None
    packages: int
    margin: float | None
    drift: int  # prices whose cost above has moved


class OverviewPartner(BaseModel):
    tenant_id: uuid.UUID
    name: str
    type: str
    status: str
    parent_name: str | None
    # The card in force; else the newest draft; None when the partner has no card yet.
    card: OverviewCard | None
    # Only for partners in the MVNO market, and callers who may see MVNO rate cards.
    mvno: OverviewMvno | None
    # Sells mobile plans only, so it needs no travel rate card.
    mvno_only: bool
    drafts: int
    versions: int


def _overview_card(
    db: Session, t: Tenant, c: PartnerRateCard, names: dict[str, str]
) -> OverviewCard:
    h = pr.health(c.lines)
    live = c.status == "active"
    return OverviewCard(
        id=c.id, version=c.version, name=c.name, status=c.status, currency=c.currency,
        supplier_names=[names[s] for s in c.supplier_ids or [] if s in names],
        activated_at=c.activated_at, created_at=c.created_at,
        countries=h.countries, lines=h.lines,
        data=sum(1 for ln in c.lines if ln.data_per_mb is not None),
        sms=sum(1 for ln in c.lines if ln.sms is not None),
        voice=sum(1 for ln in c.lines if ln.voice_mo is not None or ln.voice_mt is not None),
        avg_markup=h.avg_markup, below_cost=h.below_cost,
        cost_changes=(len(pr.drift(db, t, c, _today())) + len(chg.drift(db, t, c, _today()))
                      + len(pr.added(db, t, c, _today()))) if live else 0,
    )  # fmt: skip


@router.get("/rate-card-overview", response_model=list[OverviewPartner])
def rate_card_overview(db: DbDep, ctx: ViewCtx) -> list[OverviewPartner]:
    """Every partner below the caller that can hold a rate card, with its card in force (or
    newest draft). Partners with an active card come first."""
    ids = [i for i in visible_tenant_ids(db, ctx.user.tenant_id) if i != ctx.user.tenant_id]
    tenants = list(db.scalars(select(Tenant).where(Tenant.id.in_(ids or [uuid.uuid4()]))))
    parent_ids = {t.parent_id for t in tenants if t.parent_id} or {uuid.uuid4()}
    parents = {p.id: p.name for p in db.scalars(select(Tenant).where(Tenant.id.in_(parent_ids)))}
    see_mvno = "mvno.rates" in ctx.permissions
    out: list[OverviewPartner] = []
    for t in tenants:
        try:
            pr.source_kind(db, t)
        except pr.PartnerRatesError:
            continue  # resellers and the like: no rate card of their own
        cards = _cards(db, t.id)
        pick = next((c for c in cards if c.status == "active"), None) or next(
            (c for c in cards if c.status == "draft"), None)  # fmt: skip
        names = pr.supplier_names(db, set(pick.supplier_ids or [])) if pick else {}
        sells = business_types.types_of(db.get(TenantProfile, t.id))
        out.append(OverviewPartner(
            tenant_id=t.id, name=t.name, type=t.type.value, status=t.status.value,
            parent_name=parents.get(t.parent_id) if t.parent_id else None,
            card=_overview_card(db, t, pick, names) if pick else None,
            mvno=OverviewMvno(**mvno.card_facts(db, t))
            if see_mvno and "mvno" in sells else None,
            mvno_only="mvno" in sells and "travel" not in sells,
            drafts=sum(1 for c in cards if c.status == "draft"), versions=len(cards),
        ))  # fmt: skip
    rank = {"active": 0, "draft": 1}
    out.sort(key=lambda p: (rank.get(p.card.status, 2) if p.card else 3, p.name.lower()))
    return out


@router.get("/{tenant_id}/rate-cards", response_model=RateCardsOut)
def list_cards(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> RateCardsOut:
    """The partner's cards (newest first) and where a new card's costs would come from."""
    t = _partner(db, ctx, tenant_id)
    cards = _cards(db, t.id)
    ids = {s for c in cards for s in c.supplier_ids or []}
    kind = pr.source_kind(db, t)
    assigned = sorted(partners.assigned_supplier_ids(db, t.id))
    names = pr.supplier_names(db, ids | set(assigned))
    sources: list[SourceSupplier] = []
    sups = {s.id: s for s in db.scalars(select(Supplier).where(Supplier.id.in_(assigned or [""])))}
    for sid in assigned:
        table = pr.costs(db, t, [sid], _today())
        s = sups[sid]
        sources.append(SourceSupplier(
            id=sid, name=s.name, code=s.code,
            currency=next(iter({c.currency for c in table.values()}), None),
            lines=len(table), countries=len({k[0] for k in table}),
        ))  # fmt: skip
    sources.sort(key=lambda x: x.name.lower())
    prof = db.get(TenantProfile, t.id)
    summaries = []
    for c in cards:
        sm = _summary(db, c, names)
        if c.status != "inactive":
            sm.new_lines = len(pr.added(db, t, c, _today()))
            sm.cost_changes = (
                len(pr.drift(db, t, c, _today()))
                + len(chg.drift(db, t, c, _today()))
                + sm.new_lines
            )
        summaries.append(sm)
    return RateCardsOut(
        cards=summaries, source=kind, suppliers=sources,
        partner_currency=prof.currency if prof else None, partner_status=t.status,
        can_manage="tenants.rates" in ctx.permissions,
    )  # fmt: skip


# ---------------------------------------------------------------- build


@router.post("/{tenant_id}/rate-cards", response_model=CardDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def create_card(
    tenant_id: uuid.UUID, form: CreateIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> CardDetail:
    """A new draft with a line for every country / network the chosen suppliers price today,
    selling at cost plus the starting margin on the chosen services."""
    t = _partner(db, ctx, tenant_id)
    if resellers.is_reseller(t):
        msg = "A reseller has no rate card: it sells its parent's plans."
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])
    try:
        rule = pr.clean_rule(form.margin.model_dump())
        charge_rule = pr.clean_rule(form.charge_margin.model_dump()) if form.charge_margin else None
        table = pr.costs(db, t, form.supplier_ids or None, _today())
        currency = pr.one_currency(table)
        fixed = chg.costs(db, t, form.supplier_ids or None, _today())
    except pr.PartnerRatesError as exc:
        raise _bad(str(exc)) from None
    if not table:
        raise _bad(
            "There are no rates to start from: none of the chosen suppliers has a rate card in "
            "force today." if pr.source_kind(db, t) == "suppliers" else
            "There are no rates to start from: the partner above has no active rate card yet."
        )  # fmt: skip
    chosen = form.supplier_ids or sorted({c.supplier_id for c in table.values() if c.supplier_id})
    card = _new_card(
        db, t, ctx, name=(form.name or "").strip() or None, currency=currency or "USD",
        source=pr.source_kind(db, t), supplier_ids=chosen, costs_on=_today(),
        notes=(form.notes or "").strip() or None,
    )  # fmt: skip
    wanted = set(form.rates)
    for (iso2, mccmnc, _net), cost in table.items():
        ln = PartnerRate(country_iso2=iso2, mccmnc=mccmnc, network=cost.network,
                         supplier_id=cost.supplier_id)  # fmt: skip
        pr.set_costs(ln, cost.rates)
        rules: dict[str, Any] = {}
        for r in pr.RATES:
            c = cost.rates.get(r)
            if r in wanted and c is not None:
                setattr(ln, r, pr.price(c, rule))
                rules[r] = rule
        ln.rules = rules or None
        card.lines.append(ln)
    card.charges = chg.build(fixed, charge_rule)
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.created", card, _snap(card))
    if form.activate:
        _make_active(db, meta, ctx, t, card, form.accept_below_cost)
    return _detail(db, t, card)


# ---------------------------------------------------------------- one card


@router.get("/{tenant_id}/rate-cards/{card_id}", response_model=CardDetail)
def get_card(tenant_id: uuid.UUID, card_id: str, db: DbDep, ctx: ViewCtx) -> CardDetail:
    t = _partner(db, ctx, tenant_id)
    return _detail(db, t, _card(db, t.id, card_id))


@router.put("/{tenant_id}/rate-cards/{card_id}", response_model=CardDetail)
def save_card(
    tenant_id: uuid.UUID, card_id: str, form: SaveIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> CardDetail:
    """Save a draft: its name, notes and every line's selling prices. Lines left out are
    removed; costs stay as they were (a new line gets today's cost)."""
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, [DRAFT_ONLY])
    before = _snap(card)
    known = _known_countries(db, {ln.country_iso2.upper() for ln in form.lines})
    existing = {svc.key_of(ln.country_iso2, ln.mccmnc, ln.network): ln for ln in card.lines}
    table: dict[svc.Key, pr.Cost] | None = None
    seen: set[svc.Key] = set()
    keep: list[PartnerRate] = []
    for i, row in enumerate(form.lines, start=1):
        iso2 = row.country_iso2.upper()
        if iso2 not in known:
            raise _bad(f"Line {i}: unknown country {iso2}.")
        mccmnc = re.sub(r"\s", "", row.mccmnc)
        if mccmnc and not MCCMNC.match(mccmnc):
            raise _bad(f"Line {i}: MCC-MNC is 5 or 6 digits.")
        k = svc.key_of(iso2, mccmnc, row.network)
        if k in seen:
            raise _bad(f"Line {i}: the same country and network is in the card twice.")
        seen.add(k)
        ln = existing.get(k)
        if ln is None:
            if table is None:
                try:
                    table = pr.costs(db, t, card.supplier_ids or None, _today())
                except pr.PartnerRatesError:
                    table = {}
            cost = pr.cost_for(table, iso2, mccmnc, row.network)
            ln = PartnerRate(country_iso2=iso2, mccmnc=mccmnc, network=row.network.strip(),
                             supplier_id=cost.supplier_id if cost else None)  # fmt: skip
            pr.set_costs(ln, cost.rates if cost else {})
        sells = row.sell.model_dump()
        for r in pr.RATES:
            setattr(ln, r, _d(sells.get(r)))
        rules: dict[str, Any] = {}
        try:
            for r, rule in row.rules.items():
                if rule is not None and sells.get(r) is not None:
                    rules[r] = pr.clean_rule(rule.model_dump())
        except pr.PartnerRatesError as exc:
            raise _bad(f"Line {i}: {exc}") from None
        ln.rules = rules or None
        ln.notes = (row.notes or "").strip() or None
        keep.append(ln)
    card.lines[:] = keep
    if form.charges is not None:
        try:
            chg.set_prices(card, {k: {c: v.model_dump() for c, v in items.items()}
                                  for k, items in form.charges.items()})  # fmt: skip
        except (pr.PartnerRatesError, chg.ChargesError) as exc:
            raise _bad(str(exc)) from None
    card.name = (form.name or "").strip() or None
    card.notes = (form.notes or "").strip() or None
    card.updated_at = utcnow()
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.saved", card, _snap(card), before)
    return _detail(db, t, card)


@router.post("/{tenant_id}/rate-cards/{card_id}/activate", response_model=CardDetail)
def activate_card(
    tenant_id: uuid.UUID, card_id: str, form: ActivateIn, db: DbDep, meta: MetaDep,
    ctx: RatesCtx,
) -> CardDetail:  # fmt: skip
    """Make this the partner's card. The card active until now is retired. Selling below cost
    has to be confirmed."""
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    if card.status == "active":
        raise HTTPException(status.HTTP_409_CONFLICT, ["This card is already active."])
    _make_active(db, meta, ctx, t, card, form.accept_below_cost)
    return _detail(db, t, card)


def _make_active(db: Session, meta: MetaDep, ctx: SessionContext, t: Tenant,
                 card: PartnerRateCard, accept_below_cost: bool) -> None:  # fmt: skip
    """Make `card` the partner's card, retiring the one in use. Selling below cost has to be
    confirmed (409 ["below_cost:<n>", ...] otherwise)."""
    h = pr.health(card.lines)
    if h.priced == 0:
        raise _bad("The card has no selling prices yet.")
    below = h.below_cost + chg.below_cost(card)
    if below and not accept_below_cost:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            [f"below_cost:{below}",
             f"{below} line(s) or charge(s) sell below cost. Confirm to activate anyway."],
        )  # fmt: skip
    old = pr.active_card(db, t.id)
    now = utcnow()
    if old is not None:
        old.status, old.retired_at = "inactive", now
        db.flush()  # one active card per partner, even mid-transaction
        _record(db, meta, ctx, t, "partner.rates.retired", old, {"replaced_by": card.id})
    card.status, card.activated_at, card.activated_by = "active", now, ctx.user.email
    card.retired_at = None
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.activated", card,
            {**_snap(card), "replaced": old.id if old else None,
             "accepted_below_cost": below or None})  # fmt: skip


class UpdateRatesIn(BaseModel):
    accept_below_cost: bool = False


@router.post("/{tenant_id}/rate-cards/{card_id}/update-rates", response_model=CardDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def update_rates(
    tenant_id: uuid.UUID, card_id: str, form: UpdateRatesIn, db: DbDep, meta: MetaDep,
    ctx: RatesCtx,
) -> CardDetail:  # fmt: skip
    """The suppliers' rates changed under the partner's card: put today's costs on it, keeping
    every margin (prices typed in stay as they are), as a new version that replaces it at once.
    Only the account above the partner (the one that sets its card) can do it."""
    t = _partner(db, ctx, tenant_id)
    src = _card(db, t.id, card_id)
    if src.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, ["Only the card in use is updated."])
    new = pr.added(db, t, src, _today())
    if not pr.drift(db, t, src, _today()) and not chg.drift(db, t, src, _today()) and not new:
        raise HTTPException(status.HTTP_409_CONFLICT, ["The card already has today's costs."])
    card = _new_card(
        db, t, ctx, name=src.name, currency=src.currency, source=src.source,
        supplier_ids=list(src.supplier_ids or []), copied_from=src.id,
        source_file=src.source_file, costs_on=_today(), notes=src.notes,
        charges=src.charges,
    )  # fmt: skip
    for s in src.lines:
        ln = PartnerRate(country_iso2=s.country_iso2, network=s.network, mccmnc=s.mccmnc,
                         supplier_id=s.supplier_id, rules=dict(s.rules) if s.rules else None,
                         notes=s.notes, **pr.sells_of(s))  # fmt: skip
        pr.set_costs(ln, pr.costs_of(s))
        card.lines.append(ln)
    changed, repriced, lost = _refresh(db, t, card)
    # Countries the suppliers price now that the card didn't have: on the card's usual margins.
    rules = pr.usual_rules(src)
    for key, cost in new.items():
        card.lines.append(pr.new_line(key, cost, rules))
    db.flush()
    moved = {"from": src.id, "changed": changed, "repriced": repriced, "lost_cost": lost,
             "added": len(new)}  # fmt: skip
    _record(db, meta, ctx, t, "partner.rates.updated_from_suppliers", card, moved)
    _make_active(db, meta, ctx, t, card, form.accept_below_cost)
    return _detail(db, t, card)


@router.post("/{tenant_id}/rate-cards/{card_id}/deactivate", response_model=CardDetail)
def deactivate_card(
    tenant_id: uuid.UUID, card_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> CardDetail:
    """Switch the active card off. Only while the partner is not live: a live partner always
    has an active card, so activate another one instead."""
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    if card.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, ["This card is not active."])
    if t.status is TenantStatus.ACTIVE:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["A live partner always needs an active rate card: activate another card instead."],
        )
    card.status, card.retired_at = "inactive", utcnow()
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.deactivated", card)
    return _detail(db, t, card)


@router.post("/{tenant_id}/rate-cards/{card_id}/copy", response_model=CardDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def copy_card(
    tenant_id: uuid.UUID, card_id: str, form: CopyIn, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> CardDetail:
    """A new draft with the same lines and margins, on today's costs by default (prices set
    by a margin follow the new costs; prices typed in stay as they are)."""
    t = _partner(db, ctx, tenant_id)
    src = _card(db, t.id, card_id)
    card = _new_card(
        db, t, ctx, name=(form.name or "").strip() or src.name, currency=src.currency,
        source="copy", supplier_ids=list(src.supplier_ids or []), copied_from=src.id,
        source_file=src.source_file, costs_on=_today() if form.refresh_costs else src.costs_on,
        notes=src.notes, charges=src.charges,
    )  # fmt: skip
    for s in src.lines:
        ln = PartnerRate(country_iso2=s.country_iso2, network=s.network, mccmnc=s.mccmnc,
                         supplier_id=s.supplier_id, rules=dict(s.rules) if s.rules else None,
                         notes=s.notes, **pr.sells_of(s))  # fmt: skip
        pr.set_costs(ln, pr.costs_of(s))
        card.lines.append(ln)
    if form.refresh_costs:
        _refresh(db, t, card)
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.copied", card, {**_snap(card), "from": src.id})
    return _detail(db, t, card)


def _refresh(db: Session, t: Tenant, card: PartnerRateCard) -> tuple[int, int, int]:
    """Put today's costs on every line. Returns (lines whose cost changed, prices worked out
    again, lines with no cost any more)."""
    try:
        table = pr.costs(db, t, card.supplier_ids or None, _today())
        pr.one_currency(table)
    except pr.PartnerRatesError as exc:
        raise _bad(str(exc)) from None
    cur = pr.one_currency(table)
    if cur and cur != card.currency:
        raise _bad(f"Costs are now in {cur} but the card is in {card.currency}.")
    changed = repriced = lost = 0
    for ln in card.lines:
        cost = pr.cost_for(table, ln.country_iso2, ln.mccmnc, ln.network)
        if cost is None:
            if any(v is not None for v in pr.costs_of(ln).values()):
                lost += 1
            continue
        if cost.rates != pr.costs_of(ln):
            changed += 1
            before = pr.sells_of(ln)
            pr.set_costs(ln, cost.rates)
            ln.supplier_id = cost.supplier_id
            pr.reprice(ln)
            repriced += before != pr.sells_of(ln)
    try:
        fixed = chg.costs(db, t, card.supplier_ids or None, _today())
    except pr.PartnerRatesError:
        fixed = {}
    card.charges = chg.build(fixed, None, card.charges)
    card.costs_on = _today()
    return changed, repriced, lost


@router.post("/{tenant_id}/rate-cards/{card_id}/refresh-costs", response_model=Refreshed)
def refresh_costs(
    tenant_id: uuid.UUID, card_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> Refreshed:
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, [DRAFT_ONLY])
    changed, repriced, lost = _refresh(db, t, card)
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.costs_refreshed", card,
            {"changed": changed, "repriced": repriced, "lost_cost": lost})  # fmt: skip
    return Refreshed(card=_detail(db, t, card), changed=changed, repriced=repriced, lost_cost=lost)


@router.delete("/{tenant_id}/rate-cards/{card_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_card(
    tenant_id: uuid.UUID, card_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> None:
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    if card.status == "active":
        raise HTTPException(status.HTTP_409_CONFLICT, ["The active card can't be deleted."])
    if card.status == "inactive" and card.activated_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            ["A card that was in use is kept for the record."])  # fmt: skip
    _record(db, meta, ctx, t, "partner.rates.deleted", card, before=_snap(card))
    db.delete(card)
    db.flush()


# ---------------------------------------------------------------- the account's own card


class OwnLine(BaseModel):
    country_iso2: str
    country: str
    network: str
    mccmnc: str
    rates: RateValues


class OwnCard(BaseModel):
    id: str
    version: int
    name: str | None
    currency: str
    activated_at: datetime | None
    countries: int
    lines: list[OwnLine]


class OwnCardOut(BaseModel):
    # False for the platform: it buys from suppliers, nobody builds it a card.
    has_parent: bool
    card: OwnCard | None


def _own(db: Session, ctx: SessionContext) -> tuple[Tenant | None, PartnerRateCard | None]:
    t = db.get(Tenant, ctx.user.tenant_id) if ctx.user.tenant_id else None
    if t is None or t.parent_id is None:
        return t, None
    return t, pr.active_card(db, t.id)


def _priced(card: PartnerRateCard) -> list[PartnerRate]:
    return [ln for ln in card.lines if any(v is not None for v in pr.sells_of(ln).values())]


def _own_lines(db: Session, card: PartnerRateCard) -> list[OwnLine]:
    names = {c.iso2: c.name for c in db.scalars(select(GeoCountry))}
    out = [OwnLine(country_iso2=ln.country_iso2,
                   country=names.get(ln.country_iso2, ln.country_iso2),
                   network=ln.network, mccmnc=ln.mccmnc, rates=_values(pr.sells_of(ln)))
           for ln in _priced(card)]  # fmt: skip
    out.sort(key=lambda x: (x.country, x.network))
    return out


@router.get("/me/rate-card", response_model=OwnCardOut)
def own_card(db: DbDep, ctx: OwnCtx) -> OwnCardOut:
    """The rate card in use for the caller's own account: the prices it pays the account above.
    Only the selling prices of the active card; never its costs, margins or suppliers."""
    t, card = _own(db, ctx)
    if t is None or t.parent_id is None:
        return OwnCardOut(has_parent=False, card=None)
    if card is None:
        return OwnCardOut(has_parent=True, card=None)
    lines = _own_lines(db, card)
    return OwnCardOut(has_parent=True, card=OwnCard(
        id=card.id, version=card.version, name=card.name, currency=card.currency,
        activated_at=card.activated_at, countries=len({ln.country_iso2 for ln in lines}),
        lines=lines,
    ))  # fmt: skip


@router.get("/me/rate-card/export")
def export_own_card(
    db: DbDep, ctx: OwnCtx, format: Annotated[Format, Query()] = "xlsx"
) -> Response:
    """The caller's own rate card as a file: prices only, as on the page."""
    t, card = _own(db, ctx)
    if t is None or card is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    names = {c.iso2: c.name for c in db.scalars(select(GeoCountry))}
    lines = [svc.OutLine(names.get(ln.country_iso2, ln.country_iso2), ln.country_iso2,
                         ln.network, ln.mccmnc, pr.sells_of(ln), None, card.currency, None)
             for ln in _priced(card)]  # fmt: skip
    lines.sort(key=lambda x: (x.country, x.network))
    label = f"v{card.version}" + (f" {card.name}" if card.name else "")
    facts = [("Account", t.name), ("Rate card", label), ("Currency", card.currency),
             ("Units", "Data per MB, SMS per message, voice per minute")]  # fmt: skip
    if format == "csv":
        data, media, ext = svc.to_csv(lines), "text/csv; charset=utf-8", "csv"
    else:
        data = svc.to_xlsx(lines, f"{t.name} rate card", facts)
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ext = "xlsx"
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", t.slug)
    return Response(data, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="{slug}-rate-card-v{card.version}.{ext}"'
    })  # fmt: skip


# ---------------------------------------------------------------- files


@router.get("/{tenant_id}/rate-cards/{card_id}/export")
def export_card(
    tenant_id: uuid.UUID,
    card_id: str,
    db: DbDep,
    ctx: ViewCtx,
    format: Annotated[Format, Query()] = "xlsx",
) -> Response:
    """The selling prices, in the same layout the import reads (costs are never in it), ready
    to send to the partner or to edit and import back."""
    t = _partner(db, ctx, tenant_id)
    card = _card(db, t.id, card_id)
    names = {c.iso2: c.name for c in db.scalars(select(GeoCountry))}
    priced = [ln for ln in card.lines if any(v is not None for v in pr.sells_of(ln).values())]
    lines = [svc.OutLine(names.get(ln.country_iso2, ln.country_iso2), ln.country_iso2,
                         ln.network, ln.mccmnc, pr.sells_of(ln), None, card.currency, ln.notes)
             for ln in priced]  # fmt: skip
    lines.sort(key=lambda x: (x.country, x.network))
    label = f"v{card.version}" + (f" {card.name}" if card.name else "")
    facts = [("Partner", t.name), ("Rate card", label), ("Status", card.status),
             ("Currency", card.currency),
             ("Units", "Data per MB, SMS per message, voice per minute")]  # fmt: skip
    if format == "csv":
        data, media, ext = svc.to_csv(lines), "text/csv; charset=utf-8", "csv"
    else:
        data = svc.to_xlsx(lines, f"{t.name} rate card", facts)
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        ext = "xlsx"
    slug = re.sub(r"[^A-Za-z0-9_-]+", "-", t.slug)
    filename = f"{slug}-rate-card-v{card.version}.{ext}"
    return Response(
        data,
        media_type=media,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/{tenant_id}/rate-cards/import", response_model=ImportResult)
def import_card(
    tenant_id: uuid.UUID,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: RatesCtx,
    supplier_ids: Annotated[str | None, Form(max_length=2000)] = None,
    currency: Annotated[str | None, Form(max_length=3)] = None,
    name: Annotated[str | None, Form(max_length=120)] = None,
    notes: Annotated[str | None, Form(max_length=2000)] = None,
    apply: Annotated[bool, Form()] = False,
) -> ImportResult:
    """Check a CSV / Excel file of selling prices (apply=false) or save it as a new draft
    (apply=true; nothing is saved while a row has an error). Same columns as a supplier rate
    file. Each line gets its cost from the partner's suppliers, so the margin shows."""
    t = _partner(db, ctx, tenant_id)
    limit = settings.max_upload_bytes * 5
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
    try:
        raw = svc.read_table(file.filename or "", data)
    except svc.RateFileError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    ids = [s.strip() for s in (supplier_ids or "").split(",") if s.strip()]
    try:
        table = pr.costs(db, t, ids or None, _today())
        cost_ccy = pr.one_currency(table)
    except pr.PartnerRatesError as exc:
        raise _bad(str(exc)) from None
    prof = db.get(TenantProfile, t.id)
    ccy = (currency or cost_ccy or (prof.currency if prof else None) or "USD").strip().upper()
    if not CURRENCY.match(ccy):
        raise _bad("Currency is a 3-letter code such as USD.")
    if cost_ccy and ccy != cost_ccy:
        raise _bad(f"Costs are in {cost_ccy}, so the card has to be in {cost_ccy} too.")
    parsed = svc.parse_lines(db, raw)
    file_ccy = {str(r.get("currency") or "").strip().upper() for _, r in raw} - {""}
    warnings: list[RowIssue] = []
    seen: dict[svc.Key, int] = {}
    good: list[tuple[svc.ParsedLine, pr.Cost | None]] = []
    for ln in parsed:
        if file_ccy and file_ccy != {ccy} and ln.row == parsed[0].row:
            ln.errors.append(f"The file's currency ({', '.join(sorted(file_ccy))}) is not the "
                             f"card's ({ccy}).")  # fmt: skip
        if ln.iso2:
            if ln.key in seen:
                ln.errors.append(f"Same country and network as row {seen[ln.key]}.")
            else:
                seen[ln.key] = ln.row
        if ln.errors or not ln.iso2:
            continue
        if ln.empty:
            warnings.append(RowIssue(row=ln.row, country=ln.country, messages=["skipped_blank"]))
            continue
        cost = pr.cost_for(table, ln.iso2, ln.mccmnc, ln.network)
        msgs = []
        if cost is None:
            msgs.append("no_cost")
        else:
            below = [svc.LABELS[r] for r in pr.RATES if ln.rates.get(r) is not None
                     and cost.rates.get(r) is not None and ln.rates[r] < cost.rates[r]]  # type: ignore[operator]  # fmt: skip
            if below:
                msgs.append("below_cost:" + ", ".join(below))
            extra = [svc.LABELS[r] for r in pr.RATES if ln.rates.get(r) is not None
                     and cost.rates.get(r) is None]  # fmt: skip
            if extra:
                msgs.append("not_offered:" + ", ".join(extra))
        if msgs:
            warnings.append(RowIssue(row=ln.row, country=ln.country, messages=msgs))
        good.append((ln, cost))
    errors = [RowIssue(row=ln.row, country=ln.country, messages=ln.errors)
              for ln in parsed if ln.errors]  # fmt: skip
    result = ImportResult(
        applied=apply, rows=len(parsed), lines=len(good),
        with_cost=sum(1 for _, c in good if c), without_cost=sum(1 for _, c in good if not c),
        below_cost=sum(1 for w in warnings if any(m.startswith("below_cost") for m in w.messages)),
        currency=ccy, errors=errors, warnings=warnings,
    )  # fmt: skip
    if not apply:
        return result
    if errors or not good:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_file_has_errors")
    chosen = ids or sorted({c.supplier_id for c in table.values() if c.supplier_id})
    card = _new_card(
        db, t, ctx, name=(name or "").strip() or None, currency=ccy, source="import",
        supplier_ids=chosen, source_file=(file.filename or "")[:255] or None,
        costs_on=_today(), notes=(notes or "").strip() or None,
    )  # fmt: skip
    for ln, cost in good:
        row = PartnerRate(country_iso2=ln.iso2, network=ln.network, mccmnc=ln.mccmnc,
                          supplier_id=cost.supplier_id if cost else None, notes=ln.notes,
                          **ln.rates)  # fmt: skip
        pr.set_costs(row, cost.rates if cost else {})
        card.lines.append(row)
    db.flush()
    _record(db, meta, ctx, t, "partner.rates.imported", card,
            {**_snap(card), "file": card.source_file})  # fmt: skip
    result.created = _detail(db, t, card)
    return result


# ---------------------------------------------------------------- supplier location zones


class ZoneCountryOut(BaseModel):
    iso2: str
    name: str
    supplier_ref: str | None
    zone_id: str | None
    zone_name: str | None
    made_at: datetime | None = None
    made_by: str | None = None


class ZoneSupplierOut(BaseModel):
    supplier_id: str
    supplier_name: str
    connection: str | None
    reseller_id: str | None
    problems: list[str]
    countries: list[ZoneCountryOut]


class ZoneWant(BaseModel):
    iso2: str = Field(min_length=2, max_length=2)
    name: str = Field(min_length=1, max_length=200)


class ZonesIn(BaseModel):
    supplier_id: str = Field(max_length=36)
    countries: list[ZoneWant] = Field(min_length=1, max_length=300)


class ZoneResultOut(BaseModel):
    iso2: str
    name: str
    status: str  # made | failed | skipped
    zone_id: str | None
    previous_zone_id: str | None
    http_status: int | None
    request: dict[str, Any] | None
    response: Any = None
    error: str | None


def _zone_supplier(s: roam.ZoneSetup) -> ZoneSupplierOut:
    return ZoneSupplierOut(
        supplier_id=s.supplier_id, supplier_name=s.supplier_name, connection=s.connection,
        reseller_id=s.reseller_id, problems=s.problems,
        countries=[ZoneCountryOut(**vars(r)) for r in s.countries],
    )  # fmt: skip


@router.get("/{tenant_id}/supplier-zones", response_model=list[ZoneSupplierOut])
def supplier_zones(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> list[ZoneSupplierOut]:
    """Each Roamability supplier given to the partner: every country it prices, with the
    location zone made for it under the partner's reseller id (rajivt 2026-12-14)."""
    t = _partner(db, ctx, tenant_id)
    out = []
    for sid in sorted(partners.assigned_supplier_ids(db, t.id)):
        if roam.connection(db, sid) is not None:
            out.append(_zone_supplier(roam.zone_setup(db, t.id, sid)))
    out.sort(key=lambda x: x.supplier_name.lower())
    return out


@router.post("/{tenant_id}/supplier-zones", response_model=list[ZoneResultOut])
def make_supplier_zones(tenant_id: uuid.UUID, body: ZonesIn, db: DbDep, ctx: RatesCtx,
                        settings: SettingsDep) -> list[ZoneResultOut]:  # fmt: skip
    """Make (or make again, e.g. after a reseller id change) the location zone of each country
    given, with the zone name given. Each new zone replaces the country's zone; catalogues
    saved after that use it."""
    t = _partner(db, ctx, tenant_id)
    if body.supplier_id not in partners.assigned_supplier_ids(db, t.id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "supplier_not_assigned")
    if roam.connection(db, body.supplier_id) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "no_roamability_connection")
    done = roam.make_zones(db, settings, t.id, body.supplier_id,
                           [(c.iso2, c.name) for c in body.countries],
                           actor_email=ctx.user.email)  # fmt: skip
    return [ZoneResultOut(**vars(r)) for r in done]
