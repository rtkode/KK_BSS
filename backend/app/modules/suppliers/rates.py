"""Suppliers & Inventory > rate cards: what each supplier charges, per country and network.

Versions (see app/models/supplier_rate.py): a draft is imported from a file, copied from the
rates in force, or started empty; it can be edited until it is published. Published versions
never change: a scheduled one (date still ahead) can be withdrawn, otherwise a new version
replaces it. Every change is written to the audit log.

Viewing needs suppliers.view; importing, editing and publishing need suppliers.rates. Only the
platform's own users see any of it.
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.core.config import Settings
from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require
from app.models import (
    GeoCountry,
    PartnerCatalogue,
    PartnerRate,
    PartnerRateCard,
    Supplier,
    SupplierRate,
    SupplierRateCard,
    Tenant,
)
from app.models.supplier import DEFAULT_SUPPLY_TYPE
from app.modules.suppliers.router import ViewCtx, _platform
from app.services import audit, geo_legacy
from app.services import supplier_rates as svc
from app.services import suppliers as supplier_svc

router = APIRouter(prefix="/suppliers", tags=["supplier rates"])

MODES = ("full", "partial")
CURRENCY = re.compile(r"^[A-Z]{3}$")
MCCMNC = re.compile(r"^\d{5,6}$")
Format = Literal["csv", "xlsx"]


def _rates_admin(
    ctx: Annotated[SessionContext, Depends(require("suppliers.rates"))], db: DbDep
) -> SessionContext:
    return _platform(db, ctx)


RatesCtx = Annotated[SessionContext, Depends(_rates_admin)]


# ---------------------------------------------------------------- shapes


class RateValues(BaseModel):
    data_per_mb: float | None = None
    sms: float | None = None
    voice_mo: float | None = None
    voice_mt: float | None = None


class RateLineOut(RateValues):
    id: str | None = None
    country_iso2: str
    network: str
    mccmnc: str
    notes: str | None = None
    # The supplier's own id for the country (its API is called with it).
    supplier_ref: str | None = None
    # Against what was in force just before: new, removed, up, down, mixed, same
    change: str | None = None
    before: RateValues | None = None
    pct: dict[str, float | None] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
    # Imports only: the file row it comes from, and whether the person chose not to import it.
    row: int | None = None
    left_out: bool = False


class RateCardSummary(BaseModel):
    id: str
    supplier_id: str
    version: int
    name: str | None
    mode: str
    status: str
    # draft, withdrawn, scheduled, current, superseded
    state: str
    # travel, local or iot: each type has its own line of versions.
    supply_type: str = "travel"
    currency: str
    effective_from: date
    notes: str | None
    source: str
    source_file: str | None
    lines: int
    countries: int
    created_by: str | None
    created_at: datetime
    published_at: datetime | None
    published_by: str | None


class RateCardDetail(RateCardSummary):
    items: list[RateLineOut]
    removed: list[RateLineOut]
    changes: dict[str, int]
    warnings: list[str]
    can_publish: bool


class EffectiveLine(RateValues):
    country_iso2: str
    network: str
    mccmnc: str
    notes: str | None
    supplier_ref: str | None = None
    card_id: str
    version: int
    effective_from: date
    currency: str


class EffectiveRates(BaseModel):
    on: date
    supply_type: str = "travel"
    lines: list[EffectiveLine]
    currencies: list[str]
    next_change: RateCardSummary | None
    # Countries the supplier serves (coverage step) with no rate, and priced ones it doesn't.
    coverage_missing: list[str]
    not_in_coverage: list[str]


class RateHistoryEntry(BaseModel):
    card_id: str
    version: int
    mode: str
    state: str
    effective_from: date
    currency: str
    lines: list[RateLineOut]


class RowIssue(BaseModel):
    row: int
    country: str
    messages: list[str]


class ImportVersion(BaseModel):
    effective_from: date
    mode: str
    lines: int
    changes: dict[str, int]


class FileColumn(BaseModel):
    index: int
    header: str
    field: str | None


class RateImportResult(BaseModel):
    applied: bool
    rows: int
    errors: list[RowIssue]
    warnings: list[RowIssue]
    notes: list[str]
    versions: list[ImportVersion]
    preview: list[RateLineOut]
    created: list[RateCardSummary]
    # Rows with errors that skip_errors leaves out, and (full price list) the current lines
    # kept for them so a skipped row doesn't end its country's rate.
    skipped: int = 0
    kept: int = 0
    # Rows whose only problems are rates that aren't valid numbers (blank_bad leaves them empty)
    bad_rates: int = 0
    left_out: int = 0
    # The file's columns: field is what each is read as; "?data_per_mb" marks a column that
    # could also be that field but isn't used (pick it with `columns`).
    columns: list[FileColumn] = Field(default_factory=list)


class LineForm(RateValues):
    country_iso2: str = Field(min_length=2, max_length=2)
    network: str = Field("", max_length=80)
    mccmnc: str = Field("", max_length=6)
    notes: str | None = Field(None, max_length=255)
    # Left out: the country keeps the id it already has.
    supplier_ref: str | None = Field(None, max_length=64)

    @field_validator("network", "mccmnc", mode="before")
    @classmethod
    def _strip(cls, v: Any) -> Any:
        return (v or "").strip() if isinstance(v, str) or v is None else v

    @field_validator("mccmnc")
    @classmethod
    def _mccmnc(cls, v: str) -> str:
        if v and not MCCMNC.match(v):
            raise ValueError("MCC-MNC codes are 5 or 6 digits.")
        return v

    @field_validator("data_per_mb", "sms", "voice_mo", "voice_mt")
    @classmethod
    def _rate(cls, v: float | None) -> float | None:
        if v is not None and not 0 <= v <= float(svc.MAX_RATE):
            raise ValueError("Rates can't be below 0.")
        return v


class CardHeader(BaseModel):
    name: str | None = Field(None, max_length=120)
    mode: Literal["full", "partial"] = "full"
    effective_from: date
    currency: str = Field("USD", min_length=3, max_length=3)
    notes: str | None = Field(None, max_length=2000)

    @field_validator("currency", mode="before")
    @classmethod
    def _currency(cls, v: Any) -> Any:
        v = str(v or "").strip().upper()
        if not CURRENCY.match(v):
            raise ValueError("Currency is a 3-letter code such as USD.")
        return v

    @field_validator("name", "notes", mode="before")
    @classmethod
    def _blank(cls, v: Any) -> Any:
        return (v.strip() or None) if isinstance(v, str) else v


class CardCreate(CardHeader):
    # "current": start from the rates in force on the date; "none": empty; or a version's id.
    copy_from: str = "current"
    # Rates typed in by hand: used instead of copy_from.
    lines: list[LineForm] | None = Field(None, max_length=svc.MAX_ROWS)
    # travel, local or iot: needed when the supplier has more than one type.
    supply_type: str | None = None
    # Publish straight away (only with lines).
    publish: bool = False
    # Publishing reaches the running system (partner rate cards, catalogues on sale), so it has
    # to be confirmed on purpose: without it publishing is refused with 409 ["confirm_live"].
    confirm_live: bool = False


class ConfirmLiveIn(BaseModel):
    confirm_live: bool = False


class CardSave(CardHeader):
    lines: list[LineForm] = Field(default_factory=list, max_length=svc.MAX_ROWS)


class CompareOffer(RateValues):
    supplier_id: str
    currency: str
    networks: int
    effective_from: date


class CompareCountry(BaseModel):
    iso2: str
    offers: list[CompareOffer]


class RangeOut(BaseModel):
    low: float | None
    high: float | None


class OverviewItem(BaseModel):
    """One supplier's rate card at a glance."""

    id: str
    code: str
    name: str
    kind: str  # mvno, ..., or s2p_profile
    parent_name: str | None  # the S2P of a profile
    status: str
    supply_types: list[str]  # travel, local (MVNO), iot
    currencies: list[str]
    current: RateCardSummary | None  # the version in force today
    next_change: RateCardSummary | None
    versions: int
    drafts: int
    countries: int  # priced today
    network_lines: int
    served: int  # countries in coverage
    served_no_rate: int
    ranges: dict[str, RangeOut]  # per rate: lowest and highest today
    updated_at: datetime | None


class CompareSupplier(BaseModel):
    id: str
    code: str
    name: str
    status: str
    currencies: list[str]


class RateComparison(BaseModel):
    on: date
    suppliers: list[CompareSupplier]
    countries: list[CompareCountry]


class DestinationSupplierInfo(BaseModel):
    id: str
    code: str
    name: str
    status: str
    data_only: bool  # voice and SMS rates are always empty


class DestinationSupplier(RateValues):
    """One supplier at a destination: whether its master data says it serves the country,
    and its rates in force there (empty when it has no rate for the country)."""

    supplier_id: str
    served: bool
    priced: bool
    currency: str | None
    networks: int
    effective_from: date | None


class DestinationCountry(BaseModel):
    iso2: str
    name: str
    continent: str
    active: bool  # offered for sale in the country master
    suppliers: list[DestinationSupplier]


class DestinationRates(BaseModel):
    on: date
    suppliers: list[DestinationSupplierInfo]
    countries: list[DestinationCountry]


class ImpactCatalogue(BaseModel):
    id: str
    name: str
    account: str
    countries: list[str]  # the asked countries it sells


class ImpactPartnerCard(BaseModel):
    id: str
    name: str | None
    tenant_id: str
    account: str
    countries: list[str]  # the asked countries it prices from this supplier


class RateImpact(BaseModel):
    """What a change to a supplier's rates reaches today: catalogues on sale built on the
    supplier and active partner rate cards whose costs come from it."""

    catalogues: list[ImpactCatalogue]
    partner_cards: list[ImpactPartnerCard]


class LegacyRatesResult(BaseModel):
    applied: bool
    rows: int
    versions: list[str]
    lines: int
    skipped_existing: int
    suppliers_missing: list[str]
    countries_unmatched: list[str]
    warnings: list[str]


# ---------------------------------------------------------------- helpers


def _today() -> date:
    return datetime.now(UTC).date()


def _f(v: Decimal | None) -> float | None:
    return None if v is None else float(v)


def _d(v: float | None) -> Decimal | None:
    return None if v is None else Decimal(str(v)).quantize(svc.SIX)


def _values(r: dict[str, Decimal | None]) -> RateValues:
    return RateValues(**{k: _f(r.get(k)) for k in svc.RATES})


def _supplier(db: DbDep, supplier_id: str) -> Supplier:
    s = db.get(Supplier, supplier_id.strip())
    if s is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return s


def _cards(db: DbDep, supplier_id: str) -> list[SupplierRateCard]:
    cards = list(
        db.scalars(
            select(SupplierRateCard)
            .where(SupplierRateCard.supplier_id == supplier_id)
            .order_by(SupplierRateCard.version.desc())
        )
    )
    # Cards published before "one live version at a time" are folded into full price lists
    # the first time they are read (the rates in force on every day don't change).
    if svc.fold_published(cards):
        db.flush()
    return cards


def _no_later(cards: list[SupplierRateCard], day: date, card_id: str | None = None,
              supply_type: str | None = None) -> None:  # fmt: skip
    """A version only goes live if no published version of its type dated after it would
    replace it straight away (or later drop its rates): withdraw a scheduled version first."""
    if any(c.status == "published" and c.id != card_id and c.effective_from > day
           for c in svc.of_type(cards, supply_type)):  # fmt: skip
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_later_version")


def _card(cards: list[SupplierRateCard], card_id: str) -> SupplierRateCard:
    for c in cards:
        if c.id == card_id:
            return c
    raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")


def _next_version(db: DbDep, supplier_id: str) -> int:
    top = db.scalar(select(func.max(SupplierRateCard.version)).where(
        SupplierRateCard.supplier_id == supplier_id))  # fmt: skip
    return (top or 0) + 1


def _supply(sup: Supplier, given: str | None) -> str:
    """The type a new version is for: one of the supplier's (it must say which when it has
    more than one)."""
    try:
        return supplier_svc.supply_type_for(sup, given)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None


def _summary(c: SupplierRateCard, cards: list[SupplierRateCard], today: date) -> RateCardSummary:
    return RateCardSummary(
        id=c.id, supplier_id=c.supplier_id, version=c.version, name=c.name, mode=c.mode,
        supply_type=c.supply_type or DEFAULT_SUPPLY_TYPE,
        status=c.status, state=svc.card_state(c, cards, today), currency=c.currency,
        effective_from=c.effective_from, notes=c.notes, source=c.source,
        source_file=c.source_file, lines=len(c.lines),
        countries=len({ln.country_iso2 for ln in c.lines}), created_by=c.created_by,
        created_at=c.created_at, published_at=c.published_at, published_by=c.published_by,
    )  # fmt: skip


def _line_warnings(sup: Supplier, iso2: str, rates: dict[str, Decimal | None],
                   change: svc.Change | None) -> list[str]:  # fmt: skip
    out: list[str] = []
    cov = {c.country_iso2: c for c in sup.coverage if c.is_active}
    if iso2 and cov and iso2 not in cov:
        out.append("not_in_coverage")
    offered = set(sup.services or [])
    if offered and any(rates.get(r) is not None and svc.RATE_SERVICE[r] not in offered
                       for r in svc.RATES):  # fmt: skip
        out.append("service_not_offered")
    if change and any(p is not None and abs(p) >= svc.BIG_CHANGE for p in change.pct.values()):
        out.append("big_change")
    if iso2 and rates.get("data_per_mb") is None and not (change and change.kind == "removed"):
        # No data rate: the country is listed, but no catalogue or data bundle can sell it.
        out.append("no_data_rate")
    return out


# A line to compare: (id, iso2, network, mccmnc, rates, notes).
_Row = tuple[str | None, str, str, str, dict[str, Decimal | None], str | None]


def _diff_lines(
    sup: Supplier,
    mode: str,
    lines: list[_Row],
    prior: dict[svc.Key, svc.Effective],
) -> tuple[list[RateLineOut], list[RateLineOut], dict[str, int]]:
    """Lines (id, iso2, network, mccmnc, rates, notes) against what was in force before."""
    counts = dict.fromkeys(("new", "removed", "up", "down", "mixed", "same"), 0)
    items: list[RateLineOut] = []
    seen: set[svc.Key] = set()
    for lid, iso2, network, mccmnc, rates, notes in lines:
        k = svc.key_of(iso2, mccmnc, network)
        seen.add(k)
        old = prior.get(k)
        blank = all(rates.get(r) is None for r in svc.RATES)
        if blank and mode == "partial":
            ch = svc.compare(svc.rates_of(old.line), None) if old else svc.Change("same", None, {})
        else:
            ch = svc.compare(svc.rates_of(old.line) if old else None, rates)
        counts[ch.kind] += 1
        items.append(RateLineOut(
            id=lid, country_iso2=iso2, network=network, mccmnc=mccmnc, notes=notes,
            **_values(rates).model_dump(), change=ch.kind,
            before=_values(ch.before) if ch.before else None, pct=ch.pct,
            warnings=_line_warnings(sup, iso2, rates, ch),
        ))  # fmt: skip
    removed: list[RateLineOut] = []
    if mode == "full":
        for k, e in prior.items():
            if k in seen:
                continue
            counts["removed"] += 1
            r = svc.rates_of(e.line)
            removed.append(RateLineOut(
                country_iso2=e.line.country_iso2, network=e.line.network, mccmnc=e.line.mccmnc,
                notes=e.line.notes, supplier_ref=e.line.supplier_ref, change="removed",
                before=_values(r),
            ))  # fmt: skip
    return items, removed, counts


def _detail(c: SupplierRateCard, cards: list[SupplierRateCard], sup: Supplier) -> RateCardDetail:
    today = _today()
    prior = svc.before(cards, c)
    items, removed, counts = _diff_lines(sup, c.mode, [
        (ln.id, ln.country_iso2, ln.network, ln.mccmnc, svc.rates_of(ln), ln.notes)
        for ln in c.lines], prior)  # fmt: skip
    for ln, it in zip(c.lines, items, strict=True):
        it.supplier_ref = ln.supplier_ref
    warnings: list[str] = []
    if c.status == "draft":
        if c.effective_from < today:
            warnings.append("backdated")
        currencies = {e.card.currency for e in prior.values()}
        if currencies and c.currency not in currencies:
            warnings.append("currency_differs")
        if c.mode == "full" and counts["removed"]:
            warnings.append("full_removes")
        if c.mode == "full" and not c.lines:
            warnings.append("empty")
    return RateCardDetail(
        **_summary(c, cards, today).model_dump(), items=items, removed=removed, changes=counts,
        warnings=warnings, can_publish=c.status == "draft" and bool(c.lines),
    )  # fmt: skip


def _coverage(sup: Supplier) -> set[str] | None:
    """Countries a supplier can be priced in, or None for any: its active coverage (for an S2P
    profile, the countries given to its suppliers, so none until some are given)."""
    cov = {c.country_iso2 for c in sup.coverage if c.is_active}
    return cov if cov or sup.kind == "s2p_profile" else None


def _outside(sup: Supplier, countries: Iterable[str]) -> None:
    cov = _coverage(sup)
    bad = sorted({c.upper() for c in countries} - cov) if cov is not None else []
    if bad:
        more = f" +{len(bad) - 10}" if len(bad) > 10 else ""
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [
            f"Rates can only be added for countries {sup.name} serves. Not served: "
            f"{', '.join(bad[:10])}{more}."])  # fmt: skip


def _check_lines(db: DbDep, sup: Supplier, mode: str, lines: list[LineForm]) -> None:
    known = set(_names(db))
    keys: set[svc.Key] = set()
    _outside(sup, (ln.country_iso2 for ln in lines))
    for ln in lines:
        iso2 = ln.country_iso2.upper()
        if iso2 not in known:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "country_not_found")
        k = svc.key_of(iso2, ln.mccmnc, ln.network)
        if k in keys:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_line_duplicate")
        keys.add(k)
        if mode == "full" and all(getattr(ln, r) is None for r in svc.RATES):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_line_empty")


def _record(db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, entity_id: str,
            before: dict[str, Any] | None, after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type="supplier_rate_card", entity_id=entity_id,
        before=before, after=after,
    )  # fmt: skip


def _snap(c: SupplierRateCard) -> dict[str, Any]:
    return {
        "supplier_id": c.supplier_id, "version": c.version, "name": c.name, "mode": c.mode,
        "status": c.status, "currency": c.currency, "supply_type": c.supply_type,
        "effective_from": c.effective_from.isoformat(), "lines": len(c.lines),
        "source": c.source, "source_file": c.source_file,
    }  # fmt: skip


def _download(data: bytes, name: str, fmt: Format) -> Response:
    media = ("text/csv; charset=utf-8" if fmt == "csv" else
             "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")  # fmt: skip
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-")
    return Response(data, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="{safe}.{fmt}"',
        "Cache-Control": "no-store"})  # fmt: skip


def _names(db: DbDep) -> dict[str, str]:
    return {c.iso2: c.name for c in db.scalars(select(GeoCountry))}


def _write(fmt: Format, lines: list[svc.OutLine], title: str,
           facts: list[tuple[str, str]]) -> bytes:  # fmt: skip
    return svc.to_csv(lines) if fmt == "csv" else svc.to_xlsx(lines, title, facts)


# ---------------------------------------------------------------- across suppliers
# (declared before /{supplier_id} routes so "rates" is never read as a supplier id)


@router.get("/rates/template")
def rate_template(ctx: ViewCtx, format: Annotated[Format, Query()] = "xlsx") -> Response:
    """An example file with every column the import understands."""
    data = _write(format, svc.template_lines(), "Supplier rate card",
                  [("How to use", "One row per country; add Network and MCCMNC for a rate that "
                    "applies to one network only. Leave a rate empty when the service is not "
                    "offered there.")])  # fmt: skip
    return _download(data, "supplier-rate-card-template", format)


@router.get("/rates/overview", response_model=list[OverviewItem])
def rates_overview(db: DbDep, ctx: ViewCtx) -> list[OverviewItem]:
    """Every supplier's rate card at a glance: the version in force, what's priced, what's next."""
    today = _today()
    out: list[OverviewItem] = []
    for s in db.scalars(select(Supplier).where(Supplier.kind != "s2p").order_by(Supplier.name)):
        cards = _cards(db, s.id)
        state = svc.effective(cards, today)
        live = [c for c in cards if c.status == "published"]
        current = next((c for c in svc.ordered(cards)[::-1] if c.effective_from <= today), None)
        upcoming = [c for c in svc.ordered(cards) if c.effective_from > today]
        priced = {e.line.country_iso2 for e in state.values()}
        served = {c.country_iso2 for c in s.coverage if c.is_active}
        ranges: dict[str, RangeOut] = {}
        for r in svc.RATES:
            vals = [float(v) for e in state.values() if (v := getattr(e.line, r)) is not None]
            ranges[r] = RangeOut(low=min(vals) if vals else None, high=max(vals) if vals else None)
        out.append(OverviewItem(
            id=s.id, code=s.code, name=s.name, kind=s.kind,
            parent_name=s.parent.name if s.parent else None, status=s.status,
            supply_types=list(s.supply_types or ["travel"]),
            currencies=sorted({e.card.currency for e in state.values()}),
            current=_summary(current, cards, today) if current else None,
            next_change=_summary(upcoming[0], cards, today) if upcoming else None,
            versions=len(live), drafts=sum(1 for c in cards if c.status == "draft"),
            countries=len(priced),
            network_lines=sum(1 for e in state.values() if e.line.network or e.line.mccmnc),
            served=len(served), served_no_rate=len(served - priced), ranges=ranges,
            updated_at=max((c.updated_at for c in cards if c.updated_at), default=None),
        ))  # fmt: skip
    return out


def _compared(
    db: Session, day: date, include_inactive: bool
) -> tuple[list[Supplier], dict[str, list[CompareOffer]], list[CompareSupplier]]:
    """Every supplier's rates in force on a day, per country. Where a supplier only has network
    lines in a country, the lowest of them is shown. Returns the suppliers looked at, the offers
    per country and the suppliers that have rates."""
    # Suppliers only: S2P profiles have rate cards of their own and are not compared here.
    plain = select(Supplier).where(Supplier.kind.not_in(("s2p", "s2p_profile")))
    sups = [s for s in db.scalars(plain.order_by(Supplier.name))
            if include_inactive or s.status in ("active", "draft", "suspended")]  # fmt: skip
    countries: dict[str, list[CompareOffer]] = {}
    out_sups: list[CompareSupplier] = []
    for s in sups:
        state = svc.effective(_cards(db, s.id), day)
        if not state:
            continue
        per: dict[str, list[svc.Effective]] = {}
        for e in state.values():
            per.setdefault(e.line.country_iso2, []).append(e)
        currencies: set[str] = set()
        for iso2, items in per.items():
            base = next((e for e in items if not e.line.network and not e.line.mccmnc), None)
            nets = [e for e in items if e is not base]
            vals: dict[str, float | None] = {}
            for r in svc.RATES:
                if base is not None and getattr(base.line, r) is not None:
                    vals[r] = _f(getattr(base.line, r))
                else:
                    found = [getattr(e.line, r) for e in nets if getattr(e.line, r) is not None]
                    vals[r] = _f(min(found)) if found else None
            src = base or nets[0]
            currencies.add(src.card.currency)
            countries.setdefault(iso2, []).append(CompareOffer(
                supplier_id=s.id, currency=src.card.currency, networks=len(nets),
                effective_from=max(e.card.effective_from for e in items), **vals,
            ))  # fmt: skip
        out_sups.append(CompareSupplier(id=s.id, code=s.code, name=s.name, status=s.status,
                                        currencies=sorted(currencies)))  # fmt: skip
    return sups, countries, out_sups


@router.get("/rates/compare", response_model=RateComparison)
def compare_suppliers(
    db: DbDep,
    ctx: ViewCtx,
    on: Annotated[date | None, Query()] = None,
    include_inactive: Annotated[bool, Query()] = False,
) -> RateComparison:
    """The rates in force on a day at every supplier, side by side per country. Where a
    supplier only has network lines in a country, the lowest of them is shown."""
    day = on or _today()
    _, countries, out_sups = _compared(db, day, include_inactive)
    return RateComparison(on=day, suppliers=out_sups, countries=[
        CompareCountry(iso2=k, offers=v) for k, v in sorted(countries.items())])  # fmt: skip


def _data_only(s: Supplier) -> bool:
    return bool(s.plan_types) and set(s.plan_types) <= {"data"}


@router.get("/rates/destinations", response_model=DestinationRates)
def destination_rates(
    db: DbDep,
    ctx: ViewCtx,
    on: Annotated[date | None, Query()] = None,
    include_inactive: Annotated[bool, Query()] = False,
) -> DestinationRates:
    """Every country in the country master as a destination, with each supplier that serves it
    (its coverage in the supplier master) or has a rate for it, and that supplier's rates in
    force on the day. Countries no supplier serves are listed too, with no suppliers. A
    data-only supplier's voice and SMS rates are always empty."""
    day = on or _today()
    sups, offers, _ = _compared(db, day, include_inactive)
    by_id = {s.id: s for s in sups}
    served: dict[str, set[str]] = {}
    for s in sups:
        for cov in s.coverage:
            if cov.is_active:
                served.setdefault(cov.country_iso2, set()).add(s.id)
    out: list[DestinationCountry] = []
    for c in db.scalars(select(GeoCountry).order_by(GeoCountry.name)):
        priced = {o.supplier_id: o for o in offers.get(c.iso2, [])}
        here = served.get(c.iso2, set())
        lines: list[DestinationSupplier] = []
        for sid in sorted(here | set(priced), key=lambda i: by_id[i].name.lower()):
            o = priced.get(sid)
            data_only = _data_only(by_id[sid])
            vals = {r: (None if o is None or (data_only and r != "data_per_mb")
                        else getattr(o, r)) for r in svc.RATES}  # fmt: skip
            lines.append(DestinationSupplier(
                supplier_id=sid, served=sid in here, priced=o is not None,
                currency=o.currency if o else None, networks=o.networks if o else 0,
                effective_from=o.effective_from if o else None, **vals,
            ))  # fmt: skip
        out.append(DestinationCountry(iso2=c.iso2, name=c.name, continent=c.continent,
                                      active=c.is_active, suppliers=lines))  # fmt: skip
    used = {ln.supplier_id for c in out for ln in c.suppliers}
    return DestinationRates(on=day, suppliers=[
        DestinationSupplierInfo(id=s.id, code=s.code, name=s.name, status=s.status,
                                data_only=_data_only(s))
        for s in sups if s.id in used], countries=out)  # fmt: skip


@router.post("/rates/legacy/import", response_model=LegacyRatesResult)
async def legacy_rates_import(
    db: DbDep,
    settings: SettingsDep,
    meta: MetaDep,
    ctx: RatesCtx,
    apply: Annotated[bool, Query()] = False,
) -> LegacyRatesResult:
    """Read the old system's supplier_rates and show what would be added; apply=true adds it.
    Import suppliers first: rates are only taken for suppliers that exist here (same id)."""
    cfg = geo_legacy.legacy_config(settings)
    if cfg is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "legacy_not_configured")
    try:
        rows = await run_in_threadpool(svc.read_legacy, cfg)
    except geo_legacy.LegacyUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "legacy_unavailable") from exc
    plan = await run_in_threadpool(
        svc.plan_legacy, db, rows, apply=apply, actor=ctx.user.email,
        next_version=lambda sid: _next_version(db, sid),
    )  # fmt: skip
    result = LegacyRatesResult(applied=apply, **plan.__dict__)
    if apply and plan.versions:
        audit.record(
            db, action="supplier.rates.legacy_imported", meta=meta, tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id, actor_email=ctx.user.email,
            entity_type="supplier_rate_card", entity_id=None, before=None,
            after={"versions": plan.versions, "lines": plan.lines},
        )  # fmt: skip
    return result


# ---------------------------------------------------------------- one supplier


@router.get("/{supplier_id}/rates", response_model=EffectiveRates)
def effective_rates(
    supplier_id: str,
    db: DbDep,
    ctx: ViewCtx,
    on: Annotated[date | None, Query()] = None,
    supply_type: Annotated[str | None, Query(max_length=10)] = None,
) -> EffectiveRates:
    """The rates in force on a day (today by default), each with the version it comes from.
    A supplier of several types: those of supply_type (left out: travel, else its first)."""
    sup = _supplier(db, supplier_id)
    every = _cards(db, sup.id)
    cards = svc.of_type(every, supply_type)
    kind = supply_type or svc.main_type(every)
    day = on or _today()
    state = svc.effective(cards, day)
    lines = sorted((EffectiveLine(
        country_iso2=e.line.country_iso2, network=e.line.network, mccmnc=e.line.mccmnc,
        notes=e.line.notes, supplier_ref=e.line.supplier_ref, card_id=e.card.id,
        version=e.card.version,
        effective_from=e.card.effective_from, currency=e.card.currency,
        **_values(svc.rates_of(e.line)).model_dump(),
    ) for e in state.values()), key=lambda x: (x.country_iso2, x.network, x.mccmnc))  # fmt: skip
    upcoming = [c for c in svc.ordered(cards) if c.effective_from > day]
    priced = {ln.country_iso2 for ln in lines}
    covered = {c.country_iso2 for c in sup.coverage if c.is_active}
    return EffectiveRates(
        on=day, supply_type=kind, lines=lines, currencies=sorted({ln.currency for ln in lines}),
        next_change=_summary(upcoming[0], cards, _today()) if upcoming else None,
        coverage_missing=sorted(covered - priced),
        not_in_coverage=sorted(priced - covered) if covered else [],
    )  # fmt: skip


@router.get("/{supplier_id}/rates/export")
def export_effective(
    supplier_id: str,
    db: DbDep,
    ctx: ViewCtx,
    on: Annotated[date | None, Query()] = None,
    format: Annotated[Format, Query()] = "xlsx",
) -> Response:
    """The rates in force on a day as a file, ready to share."""
    sup = _supplier(db, supplier_id)
    day = on or _today()
    names = _names(db)
    state = svc.effective(_cards(db, sup.id), day)
    lines = sorted((svc.OutLine(
        names.get(e.line.country_iso2, e.line.country_iso2), e.line.country_iso2,
        e.line.network, e.line.mccmnc, svc.rates_of(e.line), e.card.effective_from,
        e.card.currency, e.line.notes, e.line.supplier_ref) for e in state.values()),
        key=lambda x: (x.country, x.network))  # fmt: skip
    facts = [("Supplier", f"{sup.name} ({sup.code})"), ("Rates in force on", day.isoformat()),
             ("Currency", ", ".join(sorted({x.currency for x in lines})) or "—"),
             ("Units", "Data per MB, SMS per message, voice per minute"),
             ("Countries", str(len({x.iso2 for x in lines})))]  # fmt: skip
    data = _write(format, lines, f"{sup.name} rate card", facts)
    return _download(data, f"{sup.code}-rates-{day.isoformat()}", format)


@router.get("/{supplier_id}/rates/template")
def supplier_rate_template(
    supplier_id: str, db: DbDep, ctx: ViewCtx, format: Annotated[Format, Query()] = "xlsx"
) -> Response:
    """The import file for this supplier, ready to fill in: a row per country it serves (and
    per partner network there), today's rates already in where it has them."""
    sup = _supplier(db, supplier_id)
    names = _names(db)
    cov = [(c.country_iso2, names.get(c.country_iso2, c.country_iso2), c.networks or [])
           for c in sup.coverage if c.is_active]  # fmt: skip
    state = svc.effective(_cards(db, sup.id), _today())
    current = {k: svc.rates_of(e.line) for k, e in state.items()}
    currency = sup.currency or next((e.card.currency for e in state.values()), "USD")
    refs = svc.country_refs(e.line for e in state.values())
    lines = (svc.supplier_template_lines(cov, current, currency, refs) if cov
             else svc.template_lines())  # fmt: skip
    facts = [("Supplier", f"{sup.name} ({sup.code})"),
             ("How to use", "Fill in the rates and import this file on the supplier's Rate card "
              "page. Columns are found by name, so keep the header row."),
             ("Rows", "One per country the supplier serves. A network row is only needed when "
              "that network has its own price; delete it otherwise."),
             ("Supplier Country ID", "Required: the supplier's own id for the country, used "
              "when calling its API. The same on every row of a country."),
             ("Empty rates", "Leave a rate empty when the service is not offered. A country "
              "with no data rate is listed but can't be sold in catalogues or data bundles. A "
              "row with no rates and no Supplier Country ID is skipped."),
             ("Units", f"{currency}. Data per MB, SMS per message, voice per minute"),
             ("Effective date", "Leave empty to pick the date when importing, or fill one in "
              "per row.")]  # fmt: skip
    data = _write(format, lines, f"{sup.name} rate card template", facts)
    return _download(data, f"{sup.code}-rate-card-template", format)


def _need_live_confirm(confirmed: bool) -> None:
    """Published rates reach the running system: never by accident."""
    if not confirmed:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_live"])


@router.get("/{supplier_id}/rates/impact", response_model=RateImpact)
def rate_impact(
    supplier_id: str,
    db: DbDep,
    ctx: ViewCtx,
    countries: Annotated[str | None, Query(max_length=2000)] = None,
) -> RateImpact:
    """The catalogues on sale and active partner rate cards that use this supplier's rates in
    the given countries (comma separated ISO codes; all countries when left out), shown before
    a change is published."""
    sup = _supplier(db, supplier_id)
    want = {c.strip().upper() for c in (countries or "").split(",") if c.strip()} or None

    def pick(isos: Iterable[str]) -> list[str]:
        return sorted({i for i in isos if want is None or i in want})

    names: dict[Any, str] = {}

    def account(tid: Any) -> str:
        if tid not in names:
            t = db.get(Tenant, tid)
            names[tid] = t.name if t else ""
        return names[tid]

    cats: list[ImpactCatalogue] = []
    q = select(PartnerCatalogue).where(
        PartnerCatalogue.supplier_id == sup.id, PartnerCatalogue.status == "active"
    )
    for c in db.scalars(q.order_by(PartnerCatalogue.name)):
        isos = set(c.countries or [])
        for a in c.areas or []:
            isos.update(a.get("countries") or [])
        hit = pick(isos)
        if hit:
            cats.append(ImpactCatalogue(id=c.id, name=c.name, account=account(c.tenant_id),
                                        countries=hit))  # fmt: skip
    cards: dict[str, ImpactPartnerCard] = {}
    rows = db.execute(
        select(PartnerRateCard, PartnerRate.country_iso2)
        .join(PartnerRate, PartnerRate.card_id == PartnerRateCard.id)
        .where(PartnerRateCard.status == "active", PartnerRate.supplier_id == sup.id)
    ).all()
    per: dict[str, set[str]] = {}
    for card, iso2 in rows:
        per.setdefault(card.id, set()).add(iso2)
        if card.id not in cards:
            cards[card.id] = ImpactPartnerCard(
                id=card.id, name=card.name, tenant_id=str(card.tenant_id),
                account=account(card.tenant_id), countries=[],
            )  # fmt: skip
    out = []
    for cid, item in cards.items():
        item.countries = pick(per[cid])
        if item.countries:
            out.append(item)
    out.sort(key=lambda x: x.account.lower())
    return RateImpact(catalogues=cats, partner_cards=out)


@router.get("/{supplier_id}/rates/history", response_model=list[RateHistoryEntry])
def rate_history(
    supplier_id: str,
    db: DbDep,
    ctx: ViewCtx,
    country: Annotated[str, Query(min_length=2, max_length=2)],
) -> list[RateHistoryEntry]:
    """Every published or scheduled version's lines for one country, newest first."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    iso2 = country.upper()
    today = _today()
    out: list[RateHistoryEntry] = []
    for c in reversed(svc.ordered(cards)):
        lines = [ln for ln in c.lines if ln.country_iso2 == iso2]
        if not lines and c.mode == "partial":
            continue
        out.append(RateHistoryEntry(
            card_id=c.id, version=c.version, mode=c.mode, state=svc.card_state(c, cards, today),
            effective_from=c.effective_from, currency=c.currency,
            lines=[RateLineOut(id=ln.id, country_iso2=ln.country_iso2, network=ln.network,
                               mccmnc=ln.mccmnc, notes=ln.notes,
                               **_values(svc.rates_of(ln)).model_dump()) for ln in lines],
        ))  # fmt: skip
    return out


@router.get("/{supplier_id}/rate-cards", response_model=list[RateCardSummary])
def list_cards(supplier_id: str, db: DbDep, ctx: ViewCtx) -> list[RateCardSummary]:
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    today = _today()
    return [_summary(c, cards, today) for c in cards]


@router.post("/{supplier_id}/rate-cards", response_model=RateCardDetail,
             status_code=status.HTTP_201_CREATED)  # fmt: skip
def create_card(
    supplier_id: str, form: CardCreate, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> RateCardDetail:
    """A new version: rates typed in (`lines`, published at once with `publish`), or a draft
    copied from the rates in force on its date, from another version, or empty."""
    sup = _supplier(db, supplier_id)
    kind = _supply(sup, form.supply_type)
    every = _cards(db, sup.id)
    cards = svc.of_type(every, kind)
    if form.publish and form.lines:
        _need_live_confirm(form.confirm_live)
    lines: list[SupplierRate] = []
    if form.lines is not None:
        if not form.lines:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_card_empty")
        _check_lines(db, sup, form.mode, form.lines)
        src = []
        known = svc.country_refs(e.line for e in svc.effective(cards, form.effective_from).values())
        lines = [SupplierRate(country_iso2=ln.country_iso2.upper(), network=ln.network,
                              mccmnc=ln.mccmnc, notes=ln.notes,
                              supplier_ref=(ln.supplier_ref or "").strip()
                              or known.get(ln.country_iso2.upper()),
                              **{r: _d(getattr(ln, r)) for r in svc.RATES})
                 for ln in form.lines]  # fmt: skip
    elif form.publish:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_card_empty")
    elif form.copy_from == "current":
        src = [e.line for e in svc.effective(cards, form.effective_from).values()]
    elif form.copy_from == "none":
        src = []
    else:
        src = list(_card(every, form.copy_from).lines)
    cov = _coverage(sup)
    for ln in src:
        if cov is not None and ln.country_iso2 not in cov:
            continue
        lines.append(SupplierRate(country_iso2=ln.country_iso2, network=ln.network,
                                  mccmnc=ln.mccmnc, notes=ln.notes, supplier_ref=ln.supplier_ref,
                                  **{r: getattr(ln, r) for r in svc.RATES}))  # fmt: skip
    svc.remember_networks(db, [(x.country_iso2, x.network, x.mccmnc) for x in lines])
    card = SupplierRateCard(
        supplier_id=sup.id, version=_next_version(db, sup.id), name=form.name, mode=form.mode,
        supply_type=kind, status="draft", currency=form.currency,
        effective_from=form.effective_from,
        notes=form.notes, source="copy" if src else "manual", created_by=ctx.user.email,
        lines=lines,
    )  # fmt: skip
    db.add(card)
    db.flush()
    _record(db, meta, ctx, "supplier.rates.created", card.id, None, _snap(card))
    if form.publish:
        _no_later(cards, card.effective_from, supply_type=kind)
        before = _snap(card)
        svc.make_full(cards, card)
        card.status = "published"
        card.published_at = datetime.now(UTC)
        card.published_by = ctx.user.email
        db.flush()
        _record(db, meta, ctx, "supplier.rates.published", card.id, before, _snap(card))
    return _detail(card, [card, *cards], sup)


def _check_file(
    db: Session,
    sup: Supplier,
    settings: Settings,
    file: UploadFile,
    mode: str,
    effective_from: date | None,
    ccy: str,
    *,
    only_date: bool = False,
    fields: str | None = None,
    blank_bad: bool = False,
    exclude: str | None = None,
    columns: str | None = None,
    any_country: bool = False,
    known_refs: dict[str, str] | None = None,
) -> tuple[list[svc.ParsedLine], list[str], int, list[FileColumn]]:
    """Read and check an uploaded rate file: every row with its errors and warnings, notes
    about the whole file, and how many rows have rates that aren't valid numbers.
    only_date: every row must be for effective_from (importing into one draft version), so a
    row dated otherwise is an error. fields: the rate columns to import (comma separated; all
    by default): the others are imported empty, whatever the file has, and their problems
    don't count. blank_bad: a rate that isn't a valid number is left empty instead of being an
    error. exclude: file row numbers the person chose not to import (left_out). columns: which
    column to read a field from when two could be it, as "field=index,..." (e.g.
    "data_per_mb=5"). any_country: countries the supplier doesn't serve yet aren't errors
    (supplier setup checks a file before the countries it brings are saved). known_refs: the
    Supplier Country ID each country already has: a row without one takes it from another row
    of its country, else from these; a row still without one is an error (it's required)."""
    limit = settings.max_upload_bytes * 5
    data = file.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "file_too_large")
    try:
        choose = {f: int(i) for f, i in re.findall(r"(\w+)=(\d+)", columns or "")}
        raw, cols = svc.read_columns(file.filename or "", data, choose)
    except svc.RateFileError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)]) from None
    if not CURRENCY.match(ccy):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT,
                            ["Currency is a 3-letter code such as USD."])  # fmt: skip
    parsed = svc.parse_lines(db, raw)
    take = (
        {f.strip() for f in fields.split(",")} & set(svc.RATES)
        if fields is not None
        else set(svc.RATES)
    )
    labels = {r: f"{svc.LABELS[r]}:" for r in svc.RATES}
    skip_rows = {int(x) for x in re.findall(r"\d+", exclude or "")}
    bad_rates = 0
    for ln in parsed:
        for r in svc.RATES:
            if r not in take:
                ln.rates[r] = None
                ln.errors = [e for e in ln.errors if not e.startswith(labels[r])]
        bad = [e for e in ln.errors if any(e.startswith(x) for x in labels.values())]
        if bad:
            bad_rates += 1
            if blank_bad:
                ln.errors = [e for e in ln.errors if e not in bad]
                ln.warnings.append("bad_left_empty")
        ln.left_out = ln.row in skip_rows
    notes_out: list[str] = []
    file_ccy = {str(r.get("currency") or "").strip().upper() for _, r in raw} - {""}
    if file_ccy and file_ccy != {ccy}:
        notes_out.append(f"currency_in_file:{','.join(sorted(file_ccy))}")
    cov = None if any_country else _coverage(sup)
    for ln in parsed:
        if cov is not None and ln.iso2 and ln.iso2 not in cov:
            ln.errors.append(f"{sup.name} doesn't serve {ln.country}: add it to the "
                             "supplier's countries first.")  # fmt: skip
        if only_date and ln.effective_from not in (None, effective_from):
            ln.errors.append(f"Dated {ln.effective_from}, but this version starts on "
                             f"{effective_from}.")  # fmt: skip
        if ln.effective_from is None:
            if effective_from is None:
                ln.errors.append("No effective date: add an Effective Date column or pick one.")
            ln.effective_from = effective_from
        if ln.empty and mode == "full" and ln.iso2 and not ln.errors and not ln.keep_blank:
            # A blank row in a full list (often one left unfilled in the template) is skipped:
            # that country simply isn't in the new list. With a Supplier Country ID it's kept:
            # the country is listed with no data rate (flagged, not sellable).
            ln.warnings.append("skipped_blank")
    # Supplier Country ID: required, one per country.
    first: dict[str, svc.ParsedLine] = {}
    for ln in parsed:
        if ln.iso2 and ln.ref_in_file:
            f = first.setdefault(ln.iso2, ln)
            if f is not ln and f.supplier_ref != ln.supplier_ref:
                ln.errors.append(f"Supplier Country ID {ln.supplier_ref} differs from row "
                                 f"{f.row} ({f.supplier_ref}).")  # fmt: skip
    for ln in parsed:
        if not ln.iso2 or ln.supplier_ref or "skipped_blank" in ln.warnings:
            continue
        ln.supplier_ref = (first[ln.iso2].supplier_ref if ln.iso2 in first
                           else (known_refs or {}).get(ln.iso2))  # fmt: skip
        if not ln.supplier_ref:
            ln.errors.append("No Supplier Country ID.")
    seen: dict[tuple[date | None, svc.Key], int] = {}
    for ln in parsed:
        if not ln.iso2:
            continue
        k = (ln.effective_from, ln.key)
        if k in seen:
            ln.errors.append(f"Same country and network as row {seen[k]}.")
        else:
            seen[k] = ln.row
    if not parsed:
        notes_out.append("no_rows")
    return parsed, notes_out, bad_rates, [FileColumn(**c.__dict__) for c in cols]


def _usable(ln: svc.ParsedLine, mode: str) -> bool:
    """A row that goes into the import: a known country, no errors, chosen, and (in a full
    price list) with at least one rate."""
    return (bool(ln.iso2) and not ln.errors and not ln.left_out
            and not (ln.empty and mode == "full" and not ln.keep_blank))  # fmt: skip


def _left_out_items(
    sup: Supplier, rows: list[svc.ParsedLine], prior: dict[svc.Key, svc.Effective]
) -> list[RateLineOut]:
    """Rows the person chose not to import, shown in the preview so they can be chosen again."""
    if not rows:
        return []
    items, _, _ = _diff_lines(
        sup,
        "partial",
        [(None, ln.iso2 or "", ln.network, ln.mccmnc, ln.rates, ln.notes) for ln in rows],
        prior,
    )
    for ln, it in zip(rows, items, strict=True):
        it.row, it.left_out, it.warnings, it.supplier_ref = ln.row, True, [], ln.supplier_ref
    return items


@router.post("/{supplier_id}/rate-cards/import", response_model=RateImportResult)
def import_cards(
    supplier_id: str,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: RatesCtx,
    mode: Annotated[Literal["full", "partial"], Form()] = "full",
    effective_from: Annotated[date | None, Form()] = None,
    currency: Annotated[str | None, Form()] = None,
    name: Annotated[str | None, Form(max_length=120)] = None,
    notes: Annotated[str | None, Form(max_length=2000)] = None,
    apply: Annotated[bool, Form()] = False,
    skip_errors: Annotated[bool, Form()] = False,
    fields: Annotated[str | None, Form(max_length=200)] = None,
    blank_bad: Annotated[bool, Form()] = False,
    exclude: Annotated[str | None, Form(max_length=200_000)] = None,
    columns: Annotated[str | None, Form(max_length=500)] = None,
    any_country: Annotated[bool, Form()] = False,
    supply_type: Annotated[str | None, Form(max_length=10)] = None,
) -> RateImportResult:
    """Check a CSV / Excel file and show what it would change (apply=false), or save it as
    draft version(s) (apply=true). While any row has an error nothing is saved, unless
    skip_errors=true: then those rows are left out and the rest is saved. In a full price list
    a skipped row whose country is known keeps that country's current rate (its line is carried
    over unchanged); the preview always shows the result of skipping. An Effective Date column
    makes one version per date; otherwise effective_from is used. fields, blank_bad and
    exclude choose what to take from the file (see _check_file); a row left out is treated like
    a skipped one. any_country (checking only): rows for countries the supplier doesn't serve
    yet are fine; supplier setup picks its countries from the file and saves them first."""
    sup = _supplier(db, supplier_id)
    kind = _supply(sup, supply_type)
    if apply and any_country:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "any_country_check_only")
    ccy = (currency or sup.currency or "USD").strip().upper()
    cards = svc.of_type(_cards(db, sup.id), kind)
    known = svc.country_refs(e.line for e in svc.effective(cards, effective_from or _today())
                             .values())  # fmt: skip
    parsed, notes_out, bad_rates, file_cols = _check_file(
        db, sup, settings, file, mode, effective_from, ccy,
        fields=fields, blank_bad=blank_bad, exclude=exclude, columns=columns,
        any_country=any_country, known_refs=known,
    )  # fmt: skip

    groups: dict[date, list[svc.ParsedLine]] = {}
    for ln in parsed:
        if ln.effective_from and _usable(ln, mode):
            groups.setdefault(ln.effective_from, []).append(ln)
    out_days = {ln.effective_from for ln in parsed if ln.left_out and ln.effective_from}
    for d in out_days:
        groups.setdefault(d, [])
    versions: list[ImportVersion] = []
    preview: list[RateLineOut] = []
    warn_rows: dict[int, list[str]] = {ln.row: list(ln.warnings) for ln in parsed if ln.warnings}
    kept: dict[date, list[tuple[svc.Key, svc.Effective]]] = {}
    for d in sorted(groups):
        probe = SupplierRateCard(id="probe", status="draft", mode=mode, effective_from=d,
                                 currency=ccy, supply_type=kind, lines=[])  # fmt: skip
        prior = svc.before(cards, probe)
        outs = _left_out_items(sup, [ln for ln in parsed if ln.left_out and ln.iso2
                                     and ln.effective_from == d], prior)  # fmt: skip
        if not groups[d]:
            # Only left-out rows for this date: no version, but they still show.
            preview += outs
            continue
        if mode == "full":
            kept[d] = _kept_lines(parsed, groups[d], prior, d)
            for ln in parsed:
                if ln.errors and not ln.left_out and ln.key in {k for k, _ in kept[d]}:
                    warn_rows[ln.row] = [*warn_rows.get(ln.row, []), "skipped_kept"]
        rows: list[_Row] = [
            (None, ln.iso2 or "", ln.network, ln.mccmnc, ln.rates, ln.notes) for ln in groups[d]
        ]
        rows += [(None, e.line.country_iso2, e.line.network, e.line.mccmnc, svc.rates_of(e.line),
                  e.line.notes) for _, e in kept.get(d, [])]  # fmt: skip
        items, removed, counts = _diff_lines(sup, mode, rows, prior)
        for ln, item in zip(groups[d], items, strict=False):
            item.row, item.supplier_ref = ln.row, ln.supplier_ref
            if item.warnings:
                warn_rows[ln.row] = [*warn_rows.get(ln.row, []), *item.warnings]
        versions.append(ImportVersion(effective_from=d, mode=mode,
                                      lines=len(groups[d]) + len(kept.get(d, [])),
                                      changes=counts))  # fmt: skip
        # Lines kept for skipped rows aren't listed again: their rows say so.
        shown = items[: len(groups[d])] + removed + outs
        if len(preview) < 2000:
            preview += shown[: 2000 - len(preview)]
    errors = [RowIssue(row=ln.row, country=ln.country, messages=ln.errors)
              for ln in parsed if ln.errors]  # fmt: skip
    warnings = [RowIssue(row=ln.row, country=ln.country, messages=warn_rows[ln.row])
                for ln in parsed if ln.row in warn_rows]  # fmt: skip

    created: list[RateCardSummary] = []
    if apply:
        if (errors and not skip_errors) or not any(groups.values()):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_file_has_errors")
        new_cards: list[SupplierRateCard] = []
        svc.remember_networks(
            db, [(ln.iso2, ln.network, ln.mccmnc) for g in groups.values() for ln in g]
        )
        for d in sorted(groups):
            if not groups[d]:
                continue
            card = SupplierRateCard(
                supplier_id=sup.id, version=_next_version(db, sup.id), name=name, mode=mode,
                supply_type=kind, status="draft", currency=ccy, effective_from=d, notes=notes,
                source="upload",
                source_file=(file.filename or "")[:255] or None, created_by=ctx.user.email,
                lines=[SupplierRate(country_iso2=ln.iso2, network=ln.network, mccmnc=ln.mccmnc,
                                    notes=ln.notes, supplier_ref=ln.supplier_ref, **ln.rates)
                       for ln in groups[d]] + [
                       SupplierRate(country_iso2=e.line.country_iso2, network=e.line.network,
                                    mccmnc=e.line.mccmnc, notes=e.line.notes,
                                    supplier_ref=e.line.supplier_ref,
                                    **{r: getattr(e.line, r) for r in svc.RATES})
                       for _, e in kept.get(d, [])],
            )  # fmt: skip
            db.add(card)
            db.flush()
            new_cards.append(card)
            _record(db, meta, ctx, "supplier.rates.imported", card.id, None, _snap(card))
        all_cards = [*new_cards, *cards]
        created = [_summary(c, all_cards, _today()) for c in new_cards]
    return RateImportResult(
        applied=apply, rows=len(parsed), errors=errors, warnings=warnings, notes=notes_out,
        versions=versions, preview=preview, created=created, skipped=len(errors),
        kept=len({k for g in kept.values() for k, _ in g}), bad_rates=bad_rates, columns=file_cols,
        left_out=sum(1 for ln in parsed if ln.left_out),
    )  # fmt: skip


def _kept_lines(
    parsed: list[svc.ParsedLine],
    group: list[svc.ParsedLine],
    prior: dict[svc.Key, svc.Effective],
    day: date,
) -> list[tuple[svc.Key, svc.Effective]]:
    """In a full price list, the lines in force for rows that are skipped for an error, so the
    new version keeps them as they are rather than ending them. Only rows whose country is
    known (and dated this day, or not dated at all) are matched; a line the file also prices
    on another row is not doubled."""
    taken = {ln.key for ln in group}
    out: dict[svc.Key, svc.Effective] = {}
    for ln in parsed:
        if not (ln.errors or ln.left_out) or not ln.iso2 or ln.effective_from not in (day, None):
            continue
        k = ln.key
        if k in prior and k not in taken:
            out[k] = prior[k]
    return list(out.items())


@router.get("/{supplier_id}/rate-cards/{card_id}", response_model=RateCardDetail)
def get_card(supplier_id: str, card_id: str, db: DbDep, ctx: ViewCtx) -> RateCardDetail:
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    return _detail(_card(cards, card_id), cards, sup)


@router.put("/{supplier_id}/rate-cards/{card_id}", response_model=RateCardDetail)
def save_card(
    supplier_id: str, card_id: str, form: CardSave, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> RateCardDetail:
    """Change a draft: its details and all of its lines."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    card = _card(cards, card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_draft")
    _check_lines(db, sup, form.mode, form.lines)
    before = _snap(card)
    for attr in ("name", "mode", "effective_from", "currency", "notes"):
        setattr(card, attr, getattr(form, attr))
    old = {svc.key_of(x.country_iso2, x.mccmnc, x.network): x for x in card.lines}
    known = svc.country_refs([*card.lines, *(e.line for e in svc.before(cards, card).values())])
    new_lines: list[SupplierRate] = []
    for ln in form.lines:
        iso2 = ln.country_iso2.upper()
        row = old.get(svc.key_of(iso2, ln.mccmnc, ln.network)) or SupplierRate(
            country_iso2=iso2, network=ln.network, mccmnc=ln.mccmnc
        )
        row.notes = ln.notes
        row.supplier_ref = (ln.supplier_ref or "").strip() or row.supplier_ref or known.get(iso2)
        for r in svc.RATES:
            setattr(row, r, _d(getattr(ln, r)))
        new_lines.append(row)
    card.lines = new_lines
    svc.remember_networks(db, [(x.country_iso2, x.network, x.mccmnc) for x in new_lines])
    card.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(card)
    after = _snap(card)
    _record(db, meta, ctx, "supplier.rates.saved", card.id, before, after)
    return _detail(card, cards, sup)


@router.post("/{supplier_id}/rate-cards/{card_id}/import", response_model=RateImportResult)
def import_into_card(
    supplier_id: str,
    card_id: str,
    file: UploadFile,
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: RatesCtx,
    how: Annotated[Literal["replace", "update"], Form()] = "replace",
    apply: Annotated[bool, Form()] = False,
    skip_errors: Annotated[bool, Form()] = False,
    fields: Annotated[str | None, Form(max_length=200)] = None,
    blank_bad: Annotated[bool, Form()] = False,
    exclude: Annotated[str | None, Form(max_length=200_000)] = None,
    columns: Annotated[str | None, Form(max_length=500)] = None,
) -> RateImportResult:
    """Import a CSV / Excel file into a draft version (check it with apply=false first).
    how=replace: the file's rows become the draft's lines. how=update: they change the draft's
    lines for the same country and network and add the rest; other lines stay. The draft keeps
    its own type, date and currency; a row dated otherwise is an error. Rows with errors block
    the import unless skip_errors=true: then a skipped row leaves the draft's line for it as it
    is (or, replacing a full price list, keeps the rate in force), like a new import does."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    card = _card(cards, card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_draft")
    mode, d = card.mode, card.effective_from
    prior = svc.before(cards, card)
    known = svc.country_refs([*card.lines, *(e.line for e in prior.values())])
    parsed, notes_out, bad_rates, file_cols = _check_file(
        db, sup, settings, file, mode, d, card.currency, only_date=True,
        fields=fields, blank_bad=blank_bad, exclude=exclude, columns=columns, known_refs=known,
    )  # fmt: skip
    good = [ln for ln in parsed if _usable(ln, mode)]

    def of_line(x: SupplierRate) -> _Row:
        return (x.id, x.country_iso2, x.network, x.mccmnc, svc.rates_of(x), x.notes)

    draft = {svc.key_of(x.country_iso2, x.mccmnc, x.network): x for x in card.lines}
    result: dict[svc.Key, _Row] = (
        {} if how == "replace" else {k: of_line(x) for k, x in draft.items()}
    )
    # Supplier Country ID per line: the file's, else the line's own.
    refs: dict[svc.Key, str | None] = {k: x.supplier_ref for k, x in draft.items()}
    refs.update({k: e.line.supplier_ref for k, e in prior.items() if k not in refs})
    for ln in good:
        refs[ln.key] = ln.supplier_ref
        old = draft.get(ln.key)
        result[ln.key] = (old.id if old else None, ln.iso2 or "", ln.network, ln.mccmnc,
                          ln.rates, ln.notes)  # fmt: skip
    warn_rows: dict[int, list[str]] = {ln.row: list(ln.warnings) for ln in parsed if ln.warnings}
    kept = 0
    if how == "replace":
        for ln in parsed:
            if not (ln.errors or ln.left_out) or not ln.iso2 or ln.key in result:
                continue
            if ln.key in draft:
                result[ln.key] = of_line(draft[ln.key])
            elif mode == "full" and ln.key in prior:
                p = prior[ln.key].line
                result[ln.key] = (None, p.country_iso2, p.network, p.mccmnc, svc.rates_of(p),
                                  p.notes)  # fmt: skip
            else:
                continue
            kept += 1
            if not ln.left_out:
                warn_rows[ln.row] = [*warn_rows.get(ln.row, []), "skipped_kept"]
    rows = list(result.values())
    items, removed, counts = _diff_lines(sup, mode, rows, prior)
    by_key = {svc.key_of(r[1], r[3], r[2]): it for r, it in zip(rows, items, strict=True)}
    for k, line_out in by_key.items():
        line_out.supplier_ref = refs.get(k)
    for ln in good:
        it = by_key.get(ln.key)
        if it is not None:
            it.row = ln.row
            if it.warnings:
                warn_rows[ln.row] = [*warn_rows.get(ln.row, []), *it.warnings]
    outs = [ln for ln in parsed if ln.left_out and ln.iso2]
    # A left-out row shows once, as left out, not also as the line it keeps.
    out_keys = {ln.key for ln in outs} - {ln.key for ln in good}
    items = [it for k, it in by_key.items() if k not in out_keys]
    items += _left_out_items(sup, outs, prior)
    errors = [RowIssue(row=ln.row, country=ln.country, messages=ln.errors)
              for ln in parsed if ln.errors]  # fmt: skip
    warnings = [RowIssue(row=ln.row, country=ln.country, messages=warn_rows[ln.row])
                for ln in parsed if ln.row in warn_rows]  # fmt: skip
    versions = [ImportVersion(effective_from=d, mode=mode, lines=len(rows), changes=counts)]
    created: list[RateCardSummary] = []
    if apply:
        if (errors and not skip_errors) or not good:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "rate_file_has_errors")
        before = _snap(card)
        new_lines: list[SupplierRate] = []
        for lid, iso2, network, mccmnc, rates, line_notes in rows:
            line = draft.get(svc.key_of(iso2, mccmnc, network)) if lid else None
            line = line or SupplierRate(country_iso2=iso2, network=network, mccmnc=mccmnc)
            line.notes = line_notes
            line.supplier_ref = refs.get(svc.key_of(iso2, mccmnc, network)) or line.supplier_ref
            for r in svc.RATES:
                setattr(line, r, rates.get(r))
            new_lines.append(line)
        card.lines = new_lines
        svc.remember_networks(db, [(x.country_iso2, x.network, x.mccmnc) for x in new_lines])
        card.source = "upload"
        card.source_file = (file.filename or "")[:255] or None
        card.updated_at = datetime.now(UTC)
        db.flush()
        db.refresh(card)
        _record(db, meta, ctx, "supplier.rates.imported", card.id, before, _snap(card))
        created = [_summary(card, cards, _today())]
    return RateImportResult(
        applied=apply, rows=len(parsed), errors=errors, warnings=warnings, notes=notes_out,
        versions=versions, preview=(items + removed)[:2000], created=created,
        skipped=len(errors), kept=kept, bad_rates=bad_rates, columns=file_cols,
        left_out=sum(1 for ln in parsed if ln.left_out),
    )  # fmt: skip


@router.delete("/{supplier_id}/rate-cards/{card_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_card(supplier_id: str, card_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx) -> None:
    sup = _supplier(db, supplier_id)
    card = _card(_cards(db, sup.id), card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_draft")
    before = _snap(card)
    db.delete(card)
    _record(db, meta, ctx, "supplier.rates.deleted", card_id, before, None)


@router.post("/{supplier_id}/rate-cards/{card_id}/publish", response_model=RateCardDetail)
def publish_card(
    supplier_id: str,
    card_id: str,
    db: DbDep,
    meta: MetaDep,
    ctx: RatesCtx,
    body: ConfirmLiveIn | None = None,
) -> RateCardDetail:
    """Publish a draft: from its date it is used. After this it can't be changed. It reaches
    the running system, so it needs confirm_live (409 ["confirm_live"] otherwise)."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    card = _card(cards, card_id)
    if card.status != "draft":
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_draft")
    if not card.lines:
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_empty")
    _outside(sup, (x.country_iso2 for x in card.lines))
    _no_later(cards, card.effective_from, card.id, card.supply_type)
    _need_live_confirm(bool(body and body.confirm_live))
    before = _snap(card)
    # The published version is the whole price list: it alone is live from its date.
    svc.make_full(cards, card)
    card.status = "published"
    card.published_at = datetime.now(UTC)
    card.published_by = ctx.user.email
    db.flush()
    _record(db, meta, ctx, "supplier.rates.published", card.id, before, _snap(card))
    return _detail(card, cards, sup)


@router.post("/{supplier_id}/rate-cards/{card_id}/make-live", response_model=RateCardDetail)
def make_live(
    supplier_id: str,
    card_id: str,
    db: DbDep,
    meta: MetaDep,
    ctx: RatesCtx,
    body: ConfirmLiveIn | None = None,
) -> RateCardDetail:
    """Make an offline (replaced) version live again from today: its rates are published as a
    new version, which takes the live one offline. Past days keep the rates they had. Needs
    confirm_live like any publishing."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    card = _card(cards, card_id)
    today = _today()
    if card.status != "published" or svc.card_state(card, cards, today) != "superseded":
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_offline")
    _no_later(cards, today, supply_type=card.supply_type)
    _outside(sup, (x.country_iso2 for x in card.lines))
    _need_live_confirm(bool(body and body.confirm_live))
    now = datetime.now(UTC)
    new = SupplierRateCard(
        supplier_id=sup.id, version=_next_version(db, sup.id), name=card.name, mode="full",
        supply_type=card.supply_type, status="published", currency=card.currency,
        effective_from=today,
        notes=f"Made live again from v{card.version}.", source="copy",
        created_by=ctx.user.email, published_at=now, published_by=ctx.user.email,
        lines=[SupplierRate(country_iso2=x.country_iso2, network=x.network, mccmnc=x.mccmnc,
                            notes=x.notes, supplier_ref=x.supplier_ref,
                            **{r: getattr(x, r) for r in svc.RATES})
               for x in card.lines],
    )  # fmt: skip
    db.add(new)
    db.flush()
    _record(db, meta, ctx, "supplier.rates.made_live", new.id, _snap(card), _snap(new))
    return _detail(new, [new, *cards], sup)


@router.post("/{supplier_id}/rate-cards/{card_id}/withdraw", response_model=RateCardDetail)
def withdraw_card(
    supplier_id: str, card_id: str, db: DbDep, meta: MetaDep, ctx: RatesCtx
) -> RateCardDetail:
    """Take back a published version whose date hasn't come yet."""
    sup = _supplier(db, supplier_id)
    cards = _cards(db, sup.id)
    card = _card(cards, card_id)
    if card.status != "published" or card.effective_from <= _today():
        raise HTTPException(status.HTTP_409_CONFLICT, "rate_card_not_scheduled")
    before = _snap(card)
    card.status = "withdrawn"
    db.flush()
    _record(db, meta, ctx, "supplier.rates.withdrawn", card.id, before, _snap(card))
    return _detail(card, cards, sup)


@router.get("/{supplier_id}/rate-cards/{card_id}/export")
def export_card(
    supplier_id: str,
    card_id: str,
    db: DbDep,
    ctx: ViewCtx,
    format: Annotated[Format, Query()] = "xlsx",
) -> Response:
    sup = _supplier(db, supplier_id)
    card = _card(_cards(db, sup.id), card_id)
    names = _names(db)
    lines = sorted((svc.OutLine(
        names.get(ln.country_iso2, ln.country_iso2), ln.country_iso2, ln.network, ln.mccmnc,
        svc.rates_of(ln), card.effective_from, card.currency, ln.notes, ln.supplier_ref)
        for ln in card.lines),
        key=lambda x: (x.country, x.network))  # fmt: skip
    facts = [("Supplier", f"{sup.name} ({sup.code})"),
             ("Version", f"{card.version}{' · ' + card.name if card.name else ''}"),
             ("Type", "Full price list" if card.mode == "full" else "Changes only"),
             ("Effective from", card.effective_from.isoformat()), ("Currency", card.currency),
             ("Status", card.status),
             ("Units", "Data per MB, SMS per message, voice per minute")]  # fmt: skip
    data = _write(format, lines, f"{sup.name} rate card", facts)
    return _download(data, f"{sup.code}-rate-card-v{card.version}-{card.effective_from}", format)
