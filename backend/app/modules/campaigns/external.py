"""External contacts (Marketing > Contacts > External contacts): people from another system.

- `campaigns.view`      see the people, per activity category, and the past loads
- `campaigns.contacts`  check a file, load it (file or JSON rows from the other system), clear

A load goes into one account (the signed-in one or `tenant_id` below it). One email is one
person: when the other system sends the same email in several categories, the row furthest
along the way to buying again is kept (services/external_contacts). Campaigns reach the people
through their contact tags "external" and "ext.<category>".
"""

from __future__ import annotations

import csv
import io
import re
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, tenant_in_scope
from app.models import CampaignContact, ExternalContact, ExternalContactImport
from app.models.base import utcnow
from app.modules.campaigns.router import _names, _record
from app.services import external_contacts as ext
from app.services import partners

router = APIRouter(prefix="/campaigns/external", tags=["campaigns"])

ViewCtx = Annotated[SessionContext, Depends(require("campaigns.view"))]
ContactsCtx = Annotated[SessionContext, Depends(require("campaigns.contacts"))]
TenantQ = Annotated[uuid.UUID | None, Query()]
MAX_FILE = 60 * 1024 * 1024


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _scope(
    db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None, below: bool = False
) -> list[uuid.UUID]:
    if tenant_id is not None:
        t = tenant_in_scope(db, ctx, tenant_id)
        # below: the account and every account under it (a campaign sender's audience).
        return partners.descendants(db, t.id, include_self=True) if below else [t.id]
    return partners.descendants(db, ctx.user.tenant_id, include_self=True) or [uuid.uuid4()]


class ExtCategoryOut(BaseModel):
    key: str
    code: str
    stage: str
    window: str
    tag: str


class ExtImportRowOut(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    file_name: str | None
    mode: str
    rows: int
    people: int
    duplicates: int
    invalid: int
    added: int
    updated: int
    removed: int
    counts: dict[str, int]
    created_by: str | None
    created_at: datetime


class ExtSummaryOut(BaseModel):
    categories: list[ExtCategoryOut]
    total: int
    duplicates: int
    gets_emails: int
    with_iccid: int
    by_category: dict[str, int]
    imports: list[ExtImportRowOut]


class ExtSeenRow(BaseModel):
    category: str
    last_activity: str | None = None
    subscriber_id: str | None = None
    user_id: str | None = None
    iccid: str | None = None


class ExternalRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    email: str
    category: str
    subscriber_id: str | None
    user_id: str | None
    iccid: str | None
    last_activity_at: datetime | None
    days: int | None
    records: int
    seen: list[ExtSeenRow]
    contact_id: str | None
    subscribed: bool | None
    customer_state: str | None


class ExternalPage(BaseModel):
    items: list[ExternalRow]
    total: int


class ExtPairOut(BaseModel):
    categories: list[str]
    kept: str
    emails: int


class ExtSampleOut(BaseModel):
    email: str
    kept: str
    others: list[str]
    reason: str


class ExtCheckOut(BaseModel):
    rows: int
    people: int
    invalid: int
    invalid_rows: list[str]
    missing: list[str]
    rows_by: dict[str, int]
    people_by: dict[str, int]
    duplicates: int
    pairs: list[ExtPairOut]
    samples: list[ExtSampleOut]
    # People already loaded in the account who are not in this file (leave on "replace").
    leaving: int = 0
    new: int = 0


class ExtLoadOut(BaseModel):
    load: ExtImportRowOut
    check: ExtCheckOut


class ExtRowsIn(BaseModel):
    """Rows straight from the other system (same columns as the file)."""

    rows: list[dict[str, Any]] = Field(max_length=ext.MAX_ROWS)
    mode: Literal["replace", "update"] = "update"
    consent: bool = False
    file_name: str | None = Field(None, max_length=200)


def _check_out(db: Session, tenant_id: uuid.UUID, c: ext.Check, emails: set[str]) -> ExtCheckOut:
    have = set(
        db.scalars(select(ExternalContact.email).where(ExternalContact.tenant_id == tenant_id))
    )
    return ExtCheckOut(
        rows=c.rows,
        people=c.people,
        invalid=c.invalid,
        invalid_rows=c.invalid_rows,
        missing=c.missing,
        rows_by=c.rows_by,
        people_by=c.people_by,
        duplicates=c.duplicates,
        pairs=[ExtPairOut(**p) for p in c.pairs],
        samples=[ExtSampleOut(**s) for s in c.samples],
        leaving=len(have - emails),
        new=len(emails - have),
    )


def _import_out(r: ExternalContactImport, names: dict[uuid.UUID, str]) -> ExtImportRowOut:
    return ExtImportRowOut(
        id=r.id,
        tenant_id=r.tenant_id,
        tenant_name=names.get(r.tenant_id, ""),
        file_name=r.file_name,
        mode=r.mode,
        rows=r.rows,
        people=r.people,
        duplicates=r.duplicates,
        invalid=r.invalid,
        added=r.added,
        updated=r.updated,
        removed=r.removed,
        counts=r.counts or {},
        created_by=r.created_by,
        created_at=r.created_at,
    )


# The web server takes small requests only (2 MB), so the browser sends a big file in parts
# (POST /parts), kept under <instance>/external-uploads/<id>.csv until it is loaded.
PART_MAX = 1024 * 1024
UPLOAD_ID = re.compile(r"^[a-f0-9]{32}$")


def _uploads(settings: Any) -> Path:
    d = Path(settings.instance_dir) / "external-uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _upload_path(settings: Any, ctx: SessionContext, upload_id: str) -> Path:
    if not UPLOAD_ID.match(upload_id or ""):
        raise _bad("Unknown upload.")
    # Per user: nobody else can load someone's half-sent file.
    return _uploads(settings) / f"{ctx.user.id}-{upload_id}.csv"


class ExtPartOut(BaseModel):
    upload_id: str
    size: int


@router.post("/parts", response_model=ExtPartOut)
async def upload_part(
    file: UploadFile,
    settings: SettingsDep,
    ctx: ContactsCtx,
    upload_id: Annotated[str | None, Form()] = None,
) -> ExtPartOut:
    """One part of a big file (1 MB at most); the first part leaves upload_id out."""
    data = await file.read(PART_MAX + 1)
    if len(data) > PART_MAX:
        raise _bad("A part is 1 MB at most.")
    if upload_id is None:
        for old in _uploads(settings).glob("*.csv"):
            if old.stat().st_mtime < time.time() - 86400:
                old.unlink(missing_ok=True)
        upload_id = uuid.uuid4().hex
        path = _upload_path(settings, ctx, upload_id)
        path.write_bytes(b"")
    else:
        path = _upload_path(settings, ctx, upload_id)
        if not path.exists():
            raise _bad("Unknown upload.")
    size = path.stat().st_size + len(data)
    if size > MAX_FILE:
        path.unlink(missing_ok=True)
        raise _bad("The file is too big (60 MB at most).")
    with path.open("ab") as f:
        f.write(data)
    return ExtPartOut(upload_id=upload_id, size=size)


async def _read(
    file: UploadFile | None, upload_id: str | None, settings: Any, ctx: SessionContext
) -> ext.Parsed:
    if file is not None:
        data = await file.read(MAX_FILE + 1)
    elif upload_id:
        path = _upload_path(settings, ctx, upload_id)
        if not path.exists():
            raise _bad("Unknown upload.")
        data = path.read_bytes()
    else:
        raise _bad("Choose a file.")
    if len(data) > MAX_FILE:
        raise _bad("The file is too big (60 MB at most).")
    parsed = ext.read_csv(data)
    if parsed.missing:
        raise _bad(
            "The file needs an email column and an activity_category column "
            f"(missing: {', '.join(parsed.missing)})."
        )
    return parsed


@router.get("/summary", response_model=ExtSummaryOut)
def summary(
    db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None, below: bool = False
) -> ExtSummaryOut:
    scope = _scope(db, ctx, tenant_id, below)
    E, C = ExternalContact, CampaignContact
    by: dict[str, int] = {
        str(k): int(v)
        for k, v in db.execute(
            select(E.category, func.count()).where(E.tenant_id.in_(scope)).group_by(E.category)
        ).all()
    }
    dups = db.scalar(select(func.count()).where(E.tenant_id.in_(scope), E.records > 1)) or 0
    iccid = db.scalar(select(func.count()).where(E.tenant_id.in_(scope), E.iccid.is_not(None))) or 0
    gets = (
        db.scalar(
            select(func.count())
            .select_from(E)
            .join(C, C.id == E.contact_id)
            .where(E.tenant_id.in_(scope), C.subscribed.is_(True))
        )
        or 0
    )
    loads = list(
        db.scalars(
            select(ExternalContactImport)
            .where(ExternalContactImport.tenant_id.in_(scope))
            .order_by(ExternalContactImport.created_at.desc())
            .limit(10)
        )
    )
    names = _names(db, {r.tenant_id for r in loads})
    return ExtSummaryOut(
        categories=[
            ExtCategoryOut(
                key=c.key, code=c.code, stage=c.stage, window=c.window, tag=ext.tag_of(c.key)
            )
            for c in ext.CATEGORIES
        ],
        total=sum(by.values()),
        duplicates=int(dups),
        gets_emails=int(gets),
        with_iccid=int(iccid),
        by_category={k: int(v) for k, v in by.items()},
        imports=[_import_out(r, names) for r in loads],
    )


def _filtered(
    db: Session,
    scope: list[uuid.UUID],
    category: str | None,
    q: str | None,
    dup: bool,
) -> Any:
    E = ExternalContact
    stmt = select(E).where(E.tenant_id.in_(scope))
    if category:
        cats = [c.key for c in ext.CATEGORIES if c.key == category or c.stage == category]
        stmt = stmt.where(E.category.in_(cats or [category]))
    if dup:
        stmt = stmt.where(E.records > 1)
    if q and q.strip():
        term = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                E.email.like(term),
                E.subscriber_id.like(term),
                E.iccid.like(term),
                E.user_id.like(term),
            )
        )
    return stmt


@router.get("", response_model=ExternalPage)
def list_external(
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: TenantQ = None,
    category: Annotated[str | None, Query(max_length=48)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    dup: bool = False,
    page: Annotated[int, Query(ge=1)] = 1,
    size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> ExternalPage:
    scope = _scope(db, ctx, tenant_id)
    E, C = ExternalContact, CampaignContact
    base = _filtered(db, scope, category, q, dup)
    total = db.scalar(select(func.count()).select_from(base.subquery())) or 0
    rows = list(
        db.scalars(
            base.order_by(E.last_activity_at.desc(), E.email).offset((page - 1) * size).limit(size)
        )
    )
    cs = {
        c.id: c
        for c in db.scalars(select(C).where(C.id.in_([r.contact_id for r in rows if r.contact_id])))
    }
    names = _names(db, {r.tenant_id for r in rows})
    now = utcnow()
    out = []
    for r in rows:
        c = cs.get(r.contact_id or "")
        last = r.last_activity_at
        out.append(
            ExternalRow(
                id=r.id,
                tenant_id=r.tenant_id,
                tenant_name=names.get(r.tenant_id, ""),
                email=r.email,
                category=r.category,
                subscriber_id=r.subscriber_id,
                user_id=r.user_id,
                iccid=r.iccid,
                last_activity_at=last,
                days=max(0, (now - last).days) if last else None,
                records=r.records,
                seen=[ExtSeenRow(**s) for s in (r.seen or [])],
                contact_id=r.contact_id,
                subscribed=c.subscribed if c else None,
                customer_state=c.customer_state if c else None,
            )
        )
    return ExternalPage(items=out, total=int(total))


@router.get("/duplicates.csv")
def duplicates_csv(db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None) -> Response:
    """Every email the other system sent more than once: the category kept and the others."""
    scope = _scope(db, ctx, tenant_id)
    E = ExternalContact
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(
        [
            "email",
            "kept_category",
            "kept_last_activity",
            "kept_subscriber_id",
            "kept_iccid",
            "other_categories",
            "other_last_activity",
            "other_iccids",
            "records",
        ]
    )
    for r in db.scalars(select(E).where(E.tenant_id.in_(scope), E.records > 1).order_by(E.email)):
        seen = r.seen or []
        w.writerow(
            [
                r.email,
                ext.BY_KEY[r.category].code if r.category in ext.BY_KEY else r.category,
                r.last_activity_at.strftime("%Y-%m-%d %H:%M:%S") if r.last_activity_at else "",
                r.subscriber_id or "",
                r.iccid or "",
                "; ".join(
                    ext.BY_KEY[s["category"]].code
                    if s.get("category") in ext.BY_KEY
                    else str(s.get("category"))
                    for s in seen
                ),
                "; ".join((s.get("last_activity") or "")[:19].replace("T", " ") for s in seen),
                "; ".join(s.get("iccid") or "" for s in seen),
                r.records,
            ]
        )
    return Response(
        buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="external-contacts-duplicates.csv"'},
    )


@router.post("/check", response_model=ExtCheckOut)
async def check_file(
    db: DbDep,
    settings: SettingsDep,
    ctx: ContactsCtx,
    file: UploadFile | None = None,
    upload_id: Annotated[str | None, Form()] = None,
    tenant_id: TenantQ = None,
) -> ExtCheckOut:
    """Read a file (sent whole, or in parts first) and say what loading it would do."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    parsed = await _read(file, upload_id, settings, ctx)
    people = ext.pick(parsed.rows)
    return _check_out(db, tenant.id, ext.check(parsed, people), set(people))


def _done(
    db: Session, meta: MetaDep, ctx: SessionContext, tenant_id: uuid.UUID, loaded: ext.Loaded
) -> ExtLoadOut:
    rec = loaded.record
    _record(
        db,
        meta,
        ctx,
        "campaigns.external.import",
        "tenant",
        str(tenant_id),
        after={
            "file": rec.file_name,
            "mode": rec.mode,
            "people": rec.people,
            "added": rec.added,
            "updated": rec.updated,
            "removed": rec.removed,
            "duplicates": rec.duplicates,
        },
    )
    # A big load takes seconds to commit: do it before answering, so the page that reloads
    # right after sees the new people.
    db.commit()
    names = _names(db, {tenant_id})
    c = loaded.check
    return ExtLoadOut(
        load=_import_out(rec, names),
        check=ExtCheckOut(
            rows=c.rows,
            people=c.people,
            invalid=c.invalid,
            invalid_rows=c.invalid_rows,
            missing=c.missing,
            rows_by=c.rows_by,
            people_by=c.people_by,
            duplicates=c.duplicates,
            pairs=[ExtPairOut(**p) for p in c.pairs],
            samples=[ExtSampleOut(**s) for s in c.samples],
            leaving=rec.removed,
            new=rec.added,
        ),
    )


@router.post("/import", response_model=ExtLoadOut)
async def import_file(
    db: DbDep,
    meta: MetaDep,
    settings: SettingsDep,
    ctx: ContactsCtx,
    file: UploadFile | None = None,
    upload_id: Annotated[str | None, Form()] = None,
    file_name: Annotated[str | None, Form(max_length=200)] = None,
    mode: Annotated[Literal["replace", "update"], Form()] = "replace",
    consent: Annotated[bool, Form()] = False,
    tenant_id: TenantQ = None,
) -> ExtLoadOut:
    """Load a file from the other system. "replace": the file is the whole list."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    parsed = await _read(file, upload_id, settings, ctx)
    loaded = ext.load(
        db,
        tenant.id,
        parsed,
        mode=mode,
        consent=consent,
        file_name=(file.filename if file is not None else file_name),
        by=ctx.user.email,
    )
    out = _done(db, meta, ctx, tenant.id, loaded)
    if upload_id and file is None:
        _upload_path(settings, ctx, upload_id).unlink(missing_ok=True)
    return out


@router.post("/rows", response_model=ExtLoadOut)
def import_rows(
    body: ExtRowsIn, db: DbDep, meta: MetaDep, ctx: ContactsCtx, tenant_id: TenantQ = None
) -> ExtLoadOut:
    """Load rows sent by the other system as JSON (same column names as the file)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    parsed = ext.read_rows(body.rows, first_line=1)
    if parsed.missing:
        raise _bad(f"Rows need email and activity_category (missing: {', '.join(parsed.missing)}).")
    loaded = ext.load(
        db,
        tenant.id,
        parsed,
        mode=body.mode,
        consent=body.consent,
        file_name=body.file_name or "API",
        by=ctx.user.email,
    )
    return _done(db, meta, ctx, tenant.id, loaded)


@router.delete("", status_code=204)
def clear(db: DbDep, meta: MetaDep, ctx: ContactsCtx, tenant_id: TenantQ = None) -> None:
    """Remove the account's external contacts (their campaign contacts lose the tags)."""
    tenant = tenant_in_scope(db, ctx, tenant_id)
    n = ext.clear(db, tenant.id)
    _record(
        db, meta, ctx, "campaigns.external.clear", "tenant", str(tenant.id), after={"removed": n}
    )
    db.commit()
