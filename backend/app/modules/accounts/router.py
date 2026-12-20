"""Accounts > Transactions: expenses and extra income booked by hand.

- `GET    /accounts/meta`                    who the caller can book for, the categories, and the
                                             currency a new transaction starts in
- `GET    /accounts/transactions`            the transactions in a period, with totals (or CSV)
- `POST   /accounts/transactions`            book an expense or income
- `PUT    /accounts/transactions/{id}`       change one
- `DELETE /accounts/transactions/{id}`       delete one
- `POST   /accounts/categories`              add a category (the platform's are shared by all)
- `PUT    /accounts/categories/{id}`         rename, reorder, hide or show one
- `DELETE /accounts/categories/{id}`         delete one nobody has used (else hide it)

A caller sees and books the transactions of its own account and of every account below it
(`accounts.view`, `accounts.manage`). A transaction only ever counts in the profit and loss of
the account it belongs to (Reports > Financial reports). Every change is in the audit log.
"""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, require
from app.models import AccountTransaction, Tenant, TenantType, TransactionCategory
from app.models.base import utcnow
from app.services import account_transactions as svc
from app.services import audit
from app.services import finance as fin
from app.services.media import media_url

router = APIRouter(prefix="/accounts", tags=["accounts"])

ViewCtx = Annotated[SessionContext, Depends(require("accounts.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("accounts.manage"))]
Kind = Literal["expense", "income"]
Money = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]
MAX_ROWS = 1000


# ---------------------------------------------------------------- shapes


class TxAccount(BaseModel):
    id: uuid.UUID
    name: str
    type: str
    depth: int
    logo_url: str | None
    currency: str  # what a new transaction for it starts in


class TxCategory(BaseModel):
    id: uuid.UUID
    kind: Kind
    name: str
    shared: bool  # one of the platform's, every account has it
    tenant_id: uuid.UUID | None
    sequence: int
    is_active: bool
    used: int  # transactions booked under it (that the caller can see)
    can_edit: bool


class TxMeta(BaseModel):
    viewer_id: uuid.UUID
    is_platform: bool
    can_manage: bool
    accounts: list[TxAccount]
    categories: list[TxCategory]
    today: date


class TxOut(BaseModel):
    id: uuid.UUID
    tenant_id: uuid.UUID
    account_name: str
    own: bool  # the caller's own account
    kind: Kind
    category_id: uuid.UUID | None
    category_name: str
    booked_on: date
    amount: float
    currency: str
    description: str
    counterparty: str | None
    reference: str | None
    note: str | None
    # Booked by an account above this one: its name (None when that is above the caller).
    entered_by: str | None
    entered_above: bool
    created_by: str | None
    updated_by: str | None


class TxTotal(BaseModel):
    currency: str
    income: float
    expenses: float
    net: float
    count: int


class TxCategoryTotal(BaseModel):
    kind: Kind
    name: str
    currency: str
    amount: float
    count: int


class TxList(BaseModel):
    start: date
    end: date
    rows: list[TxOut]
    total_rows: int
    totals: list[TxTotal]
    by_category: list[TxCategoryTotal]


class TxIn(BaseModel):
    tenant_id: uuid.UUID | None = None  # default: the caller's own account
    kind: Kind
    category_id: uuid.UUID | None = None
    booked_on: date
    amount: Money
    currency: str = Field(min_length=3, max_length=3, pattern=r"^[A-Za-z]{3}$")
    description: str = Field(min_length=1, max_length=200)
    counterparty: str | None = Field(default=None, max_length=120)
    reference: str | None = Field(default=None, max_length=100)
    note: str | None = Field(default=None, max_length=1000)


class CategoryIn(BaseModel):
    kind: Kind
    name: str = Field(min_length=1, max_length=80)


class CategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    sequence: int | None = Field(default=None, ge=0, le=100_000)
    is_active: bool | None = None


# ---------------------------------------------------------------- helpers


def _viewer(db: Session, ctx: SessionContext) -> Tenant:
    viewer = db.get(Tenant, ctx.user.tenant_id)
    assert viewer is not None
    return viewer


def _scope(db: Session, ctx: SessionContext) -> tuple[Tenant, dict[uuid.UUID, Tenant],
                                                     dict[uuid.UUID, int]]:  # fmt: skip
    viewer = _viewer(db, ctx)
    tenants, depth = fin.scope_tenants(db, viewer.id)
    tenants.setdefault(viewer.id, viewer)
    depth.setdefault(viewer.id, 0)
    return viewer, tenants, depth


def _tree(viewer: Tenant, tenants: dict[uuid.UUID, Tenant]) -> list[Tenant]:
    """The caller's account first, then each account followed by the ones below it."""
    kids: dict[uuid.UUID | None, list[Tenant]] = {}
    for t in tenants.values():
        if t.id != viewer.id and t.type is not TenantType.PLATFORM:
            # A partner picked further down (limited user) hangs straight under the viewer.
            kids.setdefault(t.parent_id if t.parent_id in tenants else viewer.id, []).append(t)
    out = [viewer]

    def walk(pid: uuid.UUID) -> None:
        for t in sorted(kids.get(pid, []), key=lambda x: x.name.lower()):
            out.append(t)
            walk(t.id)

    walk(viewer.id)
    return out


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [msg])


def _clean(v: str | None) -> str | None:
    v = (v or "").strip()
    return v or None


def _can_edit_category(viewer: Tenant, c: TransactionCategory) -> bool:
    if c.tenant_id is None:
        return viewer.type is TenantType.PLATFORM
    return c.tenant_id == viewer.id


def _out(t: AccountTransaction, tenants: dict[uuid.UUID, Tenant], viewer: Tenant) -> TxOut:
    acc = tenants.get(t.tenant_id)
    by = tenants.get(t.entered_by_tenant_id) if t.entered_by_tenant_id else None
    above = t.entered_by_tenant_id is not None and t.entered_by_tenant_id != t.tenant_id
    # Who in an account above booked it is that account's business: below, only its name shows.
    by_name = by.name if above and by is not None else None
    show_people = not above or t.entered_by_tenant_id in tenants
    return TxOut(
        id=t.id, tenant_id=t.tenant_id, account_name=acc.name if acc else "",
        own=t.tenant_id == viewer.id, kind=t.kind,
        category_id=t.category_id, category_name=svc.label(t), booked_on=t.booked_on,
        amount=float(t.amount), currency=t.currency, description=t.description,
        counterparty=t.counterparty, reference=t.reference, note=t.note, entered_by=by_name,
        entered_above=above,
        created_by=t.created_by if show_people else None,
        updated_by=t.updated_by if show_people else None,
    )  # fmt: skip


def _snap(t: AccountTransaction) -> dict[str, Any]:
    return {
        "kind": t.kind, "category": svc.label(t), "booked_on": t.booked_on.isoformat(),
        "amount": f"{Decimal(t.amount):.2f}", "currency": t.currency,
        "description": t.description, "counterparty": t.counterparty,
        "reference": t.reference, "note": t.note,
    }  # fmt: skip


def _record(db: Session, meta: Any, ctx: SessionContext, tenant_id: uuid.UUID, action: str,
            entity: str, entity_id: uuid.UUID, after: dict[str, Any] | None,
            before: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(db, action=action, meta=meta, tenant_id=tenant_id, entity_type=entity,
                 entity_id=str(entity_id), before=before, after=after,
                 actor_user_id=ctx.user.id, actor_email=ctx.user.email)  # fmt: skip


def _owned_tx(db: Session, ctx: SessionContext, tx_id: uuid.UUID
              ) -> tuple[AccountTransaction, Tenant, dict[uuid.UUID, Tenant]]:  # fmt: skip
    viewer, tenants, _ = _scope(db, ctx)
    t = db.get(AccountTransaction, tx_id)
    if t is None or t.tenant_id not in tenants:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t, viewer, tenants


def _apply(db: Session, t: AccountTransaction, body: TxIn) -> None:
    if body.category_id is not None:
        c = db.get(TransactionCategory, body.category_id)
        if c is None or (c.tenant_id is not None and c.tenant_id != t.tenant_id):
            raise _bad("Pick a category of this account.")
        if c.kind != body.kind:
            raise _bad("That category is for "
                       + ("income." if c.kind == "income" else "expenses."))  # fmt: skip
        if not c.is_active and c.id != t.category_id:
            raise _bad("That category is hidden. Show it again in Categories to use it.")
    today = utcnow().date()
    if body.booked_on > today + timedelta(days=366):
        raise _bad("The date is more than a year ahead.")
    if body.booked_on < date(2000, 1, 1):
        raise _bad("The date is too far back.")
    t.kind = body.kind
    t.category_id = body.category_id
    t.booked_on = body.booked_on
    t.amount = Decimal(body.amount)
    t.currency = body.currency.upper()
    t.description = body.description.strip()
    if not t.description:
        raise _bad("Say what it was for.")
    t.counterparty = _clean(body.counterparty)
    t.reference = _clean(body.reference)
    t.note = _clean(body.note)


# ---------------------------------------------------------------- endpoints


@router.get("/meta", response_model=TxMeta)
def meta(db: DbDep, ctx: ViewCtx) -> TxMeta:
    viewer, tenants, depth = _scope(db, ctx)
    accounts = [
        TxAccount(id=t.id, name=t.name, type=t.type.value, depth=depth.get(t.id, 0),
                  logo_url=media_url(t.logo_file), currency=svc.default_currency(db, t.id))
        for t in _tree(viewer, tenants)
    ]  # fmt: skip
    cats = svc.categories_for(db, list(tenants))
    used = dict(db.execute(
        select(AccountTransaction.category_id, func.count())
        .where(AccountTransaction.tenant_id.in_(list(tenants)),
               AccountTransaction.category_id.is_not(None))
        .group_by(AccountTransaction.category_id)
    ).tuples().all())  # fmt: skip
    return TxMeta(
        viewer_id=viewer.id, is_platform=viewer.type is TenantType.PLATFORM,
        can_manage="accounts.manage" in ctx.permissions, accounts=accounts,
        categories=[TxCategory(
            id=c.id, kind=c.kind, name=c.name, shared=c.tenant_id is None,
            tenant_id=c.tenant_id, sequence=c.sequence, is_active=c.is_active,
            used=used.get(c.id, 0), can_edit=_can_edit_category(viewer, c),
        ) for c in cats],
        today=utcnow().date(),
    )  # fmt: skip


TX_CSV = ["Date", "Account", "Type", "Category", "Description", "Paid to / received from",
          "Reference", "Amount", "Currency", "Note", "Booked by"]  # fmt: skip


@router.get("/transactions", response_model=TxList)
def list_transactions(
    db: DbDep, ctx: ViewCtx,
    start: date | None = None, end: date | None = None,
    account: uuid.UUID | None = None,
    kind: Kind | None = None,
    category: Annotated[str | None, Query(max_length=40)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    format: Literal["json", "csv"] = "json",
) -> TxList | Response:  # fmt: skip
    """Transactions booked in the period (both days included), newest first. `category` is a
    category id, or "none" for those without one."""
    viewer, tenants, _ = _scope(db, ctx)
    today = utcnow().date()
    end = end or today
    start = start or end.replace(day=1)
    if start > end:
        raise _bad("The start date is after the end date.")
    ids = list(tenants)
    if account is not None:
        if account not in tenants:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
        ids = [account]
    stmt = select(AccountTransaction).where(
        AccountTransaction.tenant_id.in_(ids),
        AccountTransaction.booked_on >= start, AccountTransaction.booked_on <= end,
    )  # fmt: skip
    if kind:
        stmt = stmt.where(AccountTransaction.kind == kind)
    if category == "none":
        stmt = stmt.where(AccountTransaction.category_id.is_(None))
    elif category:
        try:
            stmt = stmt.where(AccountTransaction.category_id == uuid.UUID(category))
        except ValueError:
            raise _bad("Unknown category.") from None
    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(or_(AccountTransaction.description.ilike(like),
                              AccountTransaction.counterparty.ilike(like),
                              AccountTransaction.reference.ilike(like)))  # fmt: skip
    order = (AccountTransaction.booked_on.desc(), AccountTransaction.created_at.desc())
    rows = list(db.scalars(stmt.order_by(*order)).unique())
    if format == "csv":
        out = [_out(t, tenants, viewer) for t in rows]
        name = f"transactions-{start.isoformat()}-to-{end.isoformat()}.csv"
        return Response(fin.to_csv(TX_CSV, ([
            r.booked_on.isoformat(), r.account_name, r.kind, r.category_name, r.description,
            r.counterparty, r.reference, f"{r.amount:.2f}", r.currency, r.note,
            r.entered_by or r.created_by,
        ] for r in out)), media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{name}"'})  # fmt: skip
    totals: dict[str, svc.Booked] = {}
    cats: dict[tuple[str, str, str], list[Decimal | int]] = {}
    for t in rows:
        totals.setdefault(t.currency, svc.Booked()).add(t)
        k = (t.kind, svc.label(t), t.currency)
        acc = cats.setdefault(k, [Decimal(0), 0])
        acc[0] = Decimal(acc[0]) + Decimal(t.amount)
        acc[1] = int(acc[1]) + 1
    return TxList(
        start=start, end=end, rows=[_out(t, tenants, viewer) for t in rows[:MAX_ROWS]],
        total_rows=len(rows),
        totals=[TxTotal(currency=c, income=float(b.income), expenses=float(b.expenses),
                        net=float(b.net), count=b.count)
                for c, b in sorted(totals.items(), key=lambda x: -x[1].count)],
        by_category=sorted([TxCategoryTotal(kind=k, name=n, currency=c,
                                            amount=float(v[0]), count=int(v[1]))
                            for (k, n, c), v in cats.items()],
                           key=lambda r: (r.kind, -r.amount)),
    )  # fmt: skip


@router.post("/transactions", response_model=TxOut, status_code=status.HTTP_201_CREATED)
def create_transaction(body: TxIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> TxOut:
    viewer, tenants, _ = _scope(db, ctx)
    tid = body.tenant_id or viewer.id
    if tid not in tenants:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    t = AccountTransaction(tenant_id=tid, entered_by_tenant_id=viewer.id,
                           created_by=ctx.user.email)  # fmt: skip
    _apply(db, t, body)
    db.add(t)
    db.flush()
    db.refresh(t)
    _record(db, meta, ctx, tid, f"account_transaction.{t.kind}.create", "account_transaction",
            t.id, _snap(t))  # fmt: skip
    db.commit()
    return _out(t, tenants, viewer)


@router.put("/transactions/{tx_id}", response_model=TxOut)
def update_transaction(tx_id: uuid.UUID, body: TxIn, db: DbDep, meta: MetaDep,
                       ctx: ManageCtx) -> TxOut:  # fmt: skip
    t, viewer, tenants = _owned_tx(db, ctx, tx_id)
    if body.tenant_id is not None and body.tenant_id != t.tenant_id:
        raise _bad("A transaction can't move to another account. Delete it and book it again.")
    before = _snap(t)
    _apply(db, t, body)
    t.updated_by = ctx.user.email
    db.flush()
    db.refresh(t)
    b, a = audit.diff(before, _snap(t))
    if a:
        _record(db, meta, ctx, t.tenant_id, "account_transaction.update",
                "account_transaction", t.id, a, b)  # fmt: skip
    db.commit()
    return _out(t, tenants, viewer)


@router.delete("/transactions/{tx_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(tx_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> Response:
    t, _, _ = _owned_tx(db, ctx, tx_id)
    _record(db, meta, ctx, t.tenant_id, "account_transaction.delete", "account_transaction",
            t.id, None, _snap(t))  # fmt: skip
    db.delete(t)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _category(db: Session, ctx: SessionContext, cat_id: uuid.UUID
              ) -> tuple[TransactionCategory, Tenant]:  # fmt: skip
    viewer = _viewer(db, ctx)
    c = db.get(TransactionCategory, cat_id)
    if c is None or not _can_edit_category(viewer, c):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return c, viewer


def _name_taken(db: Session, tenant_id: uuid.UUID | None, kind: str, name: str,
                skip: uuid.UUID | None = None) -> bool:  # fmt: skip
    """The same name for the same kind among the account's own and the shared categories."""
    stmt = select(TransactionCategory.id).where(
        TransactionCategory.kind == kind, func.lower(TransactionCategory.name) == name.lower(),
        or_(TransactionCategory.tenant_id.is_(None), TransactionCategory.tenant_id == tenant_id)
        if tenant_id is not None else TransactionCategory.tenant_id.is_(None),
    )  # fmt: skip
    if skip is not None:
        stmt = stmt.where(TransactionCategory.id != skip)
    return db.scalar(stmt.limit(1)) is not None


@router.post("/categories", response_model=TxCategory, status_code=status.HTTP_201_CREATED)
def create_category(body: CategoryIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> TxCategory:
    """A new category. The platform's categories are shared with every account."""
    viewer = _viewer(db, ctx)
    owner = None if viewer.type is TenantType.PLATFORM else viewer.id
    name = body.name.strip()
    if not name:
        raise _bad("Give the category a name.")
    if _name_taken(db, owner, body.kind, name):
        raise _bad("There is already a category with that name.")
    top = db.scalar(select(func.max(TransactionCategory.sequence)).where(
        TransactionCategory.kind == body.kind,
        TransactionCategory.tenant_id.is_(None) if owner is None
        else TransactionCategory.tenant_id == owner)) or 0  # fmt: skip
    c = TransactionCategory(tenant_id=owner, kind=body.kind, name=name, sequence=top + 10,
                            is_active=True)  # fmt: skip
    db.add(c)
    db.flush()
    _record(db, meta, ctx, viewer.id, "transaction_category.create", "transaction_category",
            c.id, {"kind": c.kind, "name": c.name, "shared": owner is None})  # fmt: skip
    db.commit()
    return TxCategory(id=c.id, kind=c.kind, name=c.name, shared=owner is None,
                      tenant_id=owner, sequence=c.sequence, is_active=True, used=0,
                      can_edit=True)  # fmt: skip


@router.put("/categories/{cat_id}", response_model=TxCategory)
def update_category(cat_id: uuid.UUID, body: CategoryUpdate, db: DbDep, meta: MetaDep,
                    ctx: ManageCtx) -> TxCategory:  # fmt: skip
    c, viewer = _category(db, ctx, cat_id)
    before = {"name": c.name, "sequence": c.sequence, "is_active": c.is_active}
    if body.name is not None:
        name = body.name.strip()
        if not name:
            raise _bad("Give the category a name.")
        if _name_taken(db, c.tenant_id, c.kind, name, skip=c.id):
            raise _bad("There is already a category with that name.")
        c.name = name
    if body.sequence is not None:
        c.sequence = body.sequence
    if body.is_active is not None:
        c.is_active = body.is_active
    b, a = audit.diff(before, {"name": c.name, "sequence": c.sequence, "is_active": c.is_active})
    if a:
        _record(db, meta, ctx, viewer.id, "transaction_category.update", "transaction_category",
                c.id, a, b)  # fmt: skip
    db.commit()
    used = db.scalar(select(func.count()).select_from(AccountTransaction)
                     .where(AccountTransaction.category_id == c.id)) or 0  # fmt: skip
    return TxCategory(id=c.id, kind=c.kind, name=c.name, shared=c.tenant_id is None,
                      tenant_id=c.tenant_id, sequence=c.sequence, is_active=c.is_active,
                      used=used, can_edit=True)  # fmt: skip


@router.delete("/categories/{cat_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_category(cat_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> Response:
    """Only a category nobody has used. One with transactions can be hidden instead."""
    c, viewer = _category(db, ctx, cat_id)
    used = db.scalar(select(func.count()).select_from(AccountTransaction)
                     .where(AccountTransaction.category_id == c.id)) or 0  # fmt: skip
    if used:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["Transactions are booked under this category. Hide it instead."],
        )
    _record(db, meta, ctx, viewer.id, "transaction_category.delete", "transaction_category",
            c.id, None, {"kind": c.kind, "name": c.name})  # fmt: skip
    db.delete(c)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
