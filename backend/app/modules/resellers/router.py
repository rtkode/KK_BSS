"""Partners > Resellers: accounts that sell the stock of the account above them, on commission.

A partner (or a reseller) creates resellers here in one go: name, the person who signs in and the
commission. The reseller is active at once and its admin is emailed a temporary password. It
has no catalogues, rate cards, shop, payments or billing (app/services/resellers.py); the detail
page is the usual partner page at /network/{id}, which shows only what a reseller has.

Viewing needs tenants.view, creating and changing need tenants.manage. Every reseller in the
caller's own network is listed, resellers of resellers included.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MailerDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import SimCard, Tenant, TenantProfile, TenantStatus, TenantTree, TenantType, User
from app.models.base import utcnow
from app.services import audit, iam, partner_access, resellers, tenants
from app.services.tenancy import TenantRuleError, limit_clause

router = APIRouter(prefix="/resellers", tags=["resellers"])

ViewCtx = Annotated[SessionContext, Depends(require("tenants.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("tenants.manage"))]
Commission = Literal["percent", "fixed"]
IN_USE = ("reserved", "assigned", "active", "suspended")


class ResellerStockCounts(BaseModel):
    total: int = 0
    available: int = 0
    in_use: int = 0


class ResellerRow(BaseModel):
    id: uuid.UUID
    name: str
    code: str | None
    status: str
    parent_id: uuid.UUID | None
    parent_name: str | None
    # 1: straight under the caller's account, 2: under one of its resellers, ...
    depth: int
    contact_name: str | None
    email: str | None
    phone: str | None
    currency: str | None
    commission_type: Commission | None
    commission_value: Decimal | None
    users: int
    resellers: int  # resellers straight under this one
    stock: ResellerStockCounts
    created_at: datetime


class ResellerParentOption(BaseModel):
    id: uuid.UUID
    name: str
    type: str


class ResellerList(BaseModel):
    items: list[ResellerRow]
    parents: list[ResellerParentOption]  # where a new reseller can go (caller's own account first)
    can_manage: bool


class ResellerIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    contact_name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=40)
    commission_type: Commission | None = None
    commission_value: Decimal | None = Field(default=None, ge=0, max_digits=12, decimal_places=4)


class ResellerCreate(ResellerIn):
    parent_id: uuid.UUID | None = None  # left out: the caller's own account
    email: EmailStr  # the reseller's admin: signs in with it
    send_welcome: bool = True


class ResellerCreated(BaseModel):
    reseller: ResellerRow
    admin_email: str | None
    admin_temporary_password: str | None
    admin_emailed: bool
    # The email already signs in elsewhere: that person now switches to this account too.
    linked_login: bool = False


def _bad(msg: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, [msg])


def _value(p: TenantProfile | None) -> Decimal | None:
    if p is None or p.commission_type is None:
        return None
    return p.commission_pct if p.commission_type == "percent" else p.commission_amount


def _rows(db: Session, me: uuid.UUID, only: uuid.UUID | None = None) -> list[ResellerRow]:
    stmt = (
        select(Tenant, TenantTree.depth)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(
            TenantTree.ancestor_id == me, TenantTree.depth > 0, Tenant.type == TenantType.RESELLER
        )
        .where(limit_clause(db, me, Tenant.id))
        .order_by(Tenant.name)
    )
    if only is not None:
        stmt = stmt.where(Tenant.id == only)
    found = db.execute(stmt).all()
    if not found:
        return []
    ids = [t.id for t, _ in found]
    profiles = {
        p.tenant_id: p
        for p in db.scalars(select(TenantProfile).where(TenantProfile.tenant_id.in_(ids)))
    }
    parents = {
        t.id: t.name
        for t in db.scalars(
            select(Tenant).where(Tenant.id.in_({t.parent_id for t, _ in found if t.parent_id}))
        )
    }
    users: dict[uuid.UUID | None, int] = {
        k: n
        for k, n in db.execute(
            select(User.tenant_id, func.count())
            .where(User.tenant_id.in_(ids))
            .group_by(User.tenant_id)
        ).tuples()
    }
    kids: dict[uuid.UUID | None, int] = {
        k: n
        for k, n in db.execute(
            select(Tenant.parent_id, func.count())
            .where(Tenant.parent_id.in_(ids), Tenant.type == TenantType.RESELLER)
            .group_by(Tenant.parent_id)
        ).tuples()
    }
    stock: dict[uuid.UUID, ResellerStockCounts] = {i: ResellerStockCounts() for i in ids}
    for pid, st, n in db.execute(
        select(SimCard.partner_id, SimCard.status, func.count())
        .where(SimCard.partner_id.in_(ids))
        .group_by(SimCard.partner_id, SimCard.status)
    ):
        c = stock[pid]
        c.total += n
        if st == "available":
            c.available += n
        elif st in IN_USE:
            c.in_use += n
    out = []
    for t, depth in found:
        p = profiles.get(t.id)
        out.append(
            ResellerRow(
                id=t.id,
                name=t.name,
                code=p.code if p else None,
                status=t.status.value,
                parent_id=t.parent_id,
                parent_name=parents.get(t.parent_id) if t.parent_id else None,
                depth=depth,
                contact_name=p.admin_name if p else None,
                email=(p.email or p.admin_email) if p else None,
                phone=p.phone if p else None,
                currency=p.currency if p else None,
                commission_type=p.commission_type if p else None,
                commission_value=_value(p),
                users=users.get(t.id, 0),
                resellers=kids.get(t.id, 0),
                stock=stock[t.id],
                created_at=t.created_at,
            )
        )
    return out


def _parents(db: Session, me: Tenant) -> list[ResellerParentOption]:
    """Where a new reseller can go: the caller's own account (unless it is the platform: a
    reseller sells some partner's stock) and every active partner and reseller below it."""
    out = []
    if me.type is not TenantType.PLATFORM:
        out.append(ResellerParentOption(id=me.id, name=me.name, type=me.type.value))
    for t in db.scalars(
        select(Tenant)
        .join(TenantTree, TenantTree.descendant_id == Tenant.id)
        .where(
            TenantTree.ancestor_id == me.id,
            TenantTree.depth > 0,
            Tenant.type.in_([TenantType.PARTNER, TenantType.RESELLER]),
            Tenant.status == TenantStatus.ACTIVE,
        )
        .where(limit_clause(db, me.id, Tenant.id))
        .order_by(Tenant.type, Tenant.name)
    ):
        if tenants.module_enabled(db, t.id, "tenants"):
            out.append(ResellerParentOption(id=t.id, name=t.name, type=t.type.value))
    return out


def _code(db: Session, name: str) -> str:
    base = (re.sub(r"[^A-Z0-9]", "", name.upper()) or "RESELLER")[:14]
    code, n = base, 1
    while db.scalar(select(TenantProfile.tenant_id).where(TenantProfile.code == code)):
        n += 1
        code = f"{base}-{n}"
    return code


def _set_commission(p: TenantProfile, form: ResellerIn) -> None:
    try:
        resellers.check_commission(form.commission_type, form.commission_value)
    except resellers.ResellerRuleError as exc:
        raise _bad(str(exc)) from None
    p.commission_type = form.commission_type
    p.commission_pct = form.commission_value if form.commission_type == "percent" else None
    p.commission_amount = form.commission_value if form.commission_type == "fixed" else None


def _me(db: Session, ctx: SessionContext) -> Tenant:
    me = db.get(Tenant, ctx.user.tenant_id)
    if me is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "permission_denied")
    return me


@router.get("", response_model=ResellerList)
def list_resellers(db: DbDep, ctx: ViewCtx) -> ResellerList:
    me = _me(db, ctx)
    can = "tenants.manage" in ctx.permissions and tenants.module_enabled(db, me.id, "tenants")
    return ResellerList(
        items=_rows(db, me.id), parents=_parents(db, me) if can else [], can_manage=can
    )


@router.get("/{tenant_id}", response_model=ResellerRow)
def get_reseller(tenant_id: uuid.UUID, db: DbDep, ctx: ViewCtx) -> ResellerRow:
    rows = _rows(db, ctx.user.tenant_id, tenant_id)
    if not rows:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return rows[0]


@router.post("", response_model=ResellerCreated, status_code=status.HTTP_201_CREATED)
def create_reseller(
    form: ResellerCreate, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> ResellerCreated:
    """Create a reseller, active at once, with its admin user (emailed a temporary password)."""
    parent = tenant_in_scope(db, ctx, form.parent_id or ctx.user.tenant_id)
    if parent.type is TenantType.PLATFORM:
        raise _bad("Pick the partner the reseller sells for.")
    if parent.status is not TenantStatus.ACTIVE:
        raise _bad("The account above isn't active.")
    if not tenants.module_enabled(db, parent.id, "tenants"):
        raise _bad("This account cannot have resellers below it.")
    email = str(form.email).strip().lower()
    # Someone who already signs in (a partner's admin, say) may run the reseller too: same
    # email, one sign-in, they switch between the accounts (iam.link_user).
    main = iam.main_login(db, email)
    if main is None and db.scalar(select(User.id).where(User.email == email)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["Someone already signs in with that email."])
    name = form.name.strip()
    code = _code(db, name)
    slug = code.lower().replace("_", "-").strip("-")
    if db.scalar(select(Tenant.id).where(Tenant.slug == slug)) is not None:
        slug = f"{slug}-{uuid.uuid4().hex[:4]}"
    try:
        child = tenants.create_child(
            db, parent=parent, type=TenantType.RESELLER, name=name, slug=slug
        )
    except (TenantRuleError, tenants.ModuleRuleError) as exc:
        db.rollback()
        raise _bad(str(exc)) from None
    partner_access.after_create(db, ctx.user, child)  # a limited user keeps their new partner
    pp = db.get(TenantProfile, parent.id)
    p = TenantProfile(
        tenant_id=child.id,
        code=code,
        segment="travel",
        business_types=["travel"],
        country_iso2=pp.country_iso2 if pp else None,
        currency=pp.currency if pp else None,
        timezone=pp.timezone if pp else None,
        language=pp.language if pp else None,
        markets=[],
        contacts=[],
        billing_model="prepaid",
        email=email,
        phone=form.phone,
        admin_email=email,
        admin_name=(form.contact_name or "").strip() or None,
        setup_step=9,
        activated_at=utcnow(),
        activated_by=ctx.user.id,
    )
    _set_commission(p, form)
    db.add(p)
    child.status = TenantStatus.ACTIVE
    db.flush()
    role = iam.default_admin_role(db, child)
    password: str | None = None
    try:
        if main is not None:
            user = iam.link_user(
                db,
                tenant=child,
                main=main,
                role_ids=[role.id] if role else [],
                granter_permissions=ctx.grantable,
            )
        else:
            user, password = iam.create_user(
                db,
                tenant=child,
                email=email,
                full_name=p.admin_name or email.split("@")[0],
                role_ids=[role.id] if role else [],
                granter_permissions=ctx.grantable,
            )
    except iam.IamRuleError as exc:
        db.rollback()
        raise _bad(str(exc)) from None
    audit.record(
        db,
        action="reseller.created",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="tenant",
        entity_id=str(child.id),
        before=None,
        after={
            "name": name,
            "code": code,
            "parent_id": str(parent.id),
            "admin_email": email,
            "linked_login": main is not None,
            "commission_type": p.commission_type,
            "commission_value": str(form.commission_value)
            if form.commission_value is not None
            else None,
        },
    )
    db.commit()
    emailed = False
    if form.send_welcome and password:
        emailed = mailer.send(
            child.id,
            "welcome_user",
            [(email, user.full_name)],
            {"temporary_password": password, "invited_by": ctx.user.email},
        )
    return ResellerCreated(
        reseller=_rows(db, ctx.user.tenant_id, child.id)[0],
        admin_email=email,
        admin_temporary_password=password,
        admin_emailed=emailed,
        linked_login=main is not None,
    )


@router.put("/{tenant_id}", response_model=ResellerRow)
def update_reseller(
    tenant_id: uuid.UUID, form: ResellerIn, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> ResellerRow:
    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if not resellers.is_reseller(t):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    p = db.get(TenantProfile, t.id)
    if p is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    before = {
        "name": t.name,
        "commission_type": p.commission_type,
        "commission_value": str(_value(p)) if _value(p) is not None else None,
    }
    t.name = form.name.strip()
    p.admin_name = (form.contact_name or "").strip() or None
    p.phone = form.phone
    _set_commission(p, form)
    audit.record(
        db,
        action="reseller.updated",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="tenant",
        entity_id=str(t.id),
        before=before,
        after={
            "name": t.name,
            "commission_type": p.commission_type,
            "commission_value": str(_value(p)) if _value(p) is not None else None,
        },
    )
    db.commit()
    return _rows(db, ctx.user.tenant_id, t.id)[0]


# Security fields a linked sign-in takes over when its main row goes with a deleted reseller.
_SIGN_IN = (
    "password_hash", "must_change_password", "password_login", "email_login",
    "totp_secret_enc", "totp_enabled", "totp_last_step", "email_mfa_enabled",
    "require_two_step",
)  # fmt: skip


def _keep_other_sign_ins(db: Session, users: list[User]) -> None:
    """A user of the reseller may be the main sign-in of the same person's other accounts:
    hand the sign-in to the first of those, so they keep their access."""
    for u in users:
        linked = list(
            db.scalars(
                select(User)
                .where(User.login_user_id == u.id, User.tenant_id != u.tenant_id)
                .order_by(User.created_at)
            )
        )
        if not linked:
            continue
        heir, rest = linked[0], linked[1:]
        for f in _SIGN_IN:
            setattr(heir, f, getattr(u, f))
        heir.login_user_id = None
        for r in rest:
            r.login_user_id = heir.id
        db.flush()


@router.delete("/{tenant_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_reseller(tenant_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    """Delete a reseller that holds no inventory (no SIMs at all) and has no resellers below.
    Its users, plans, custom plans and offers go with it."""
    from sqlalchemy import delete

    from app.models import (
        Branding,
        CatalogueBundle,
        ResellerOffer,
        ResellerPlan,
        TenantModule,
        TenantSupplier,
    )

    t = tenant_in_scope(db, ctx, tenant_id, below_only=True)
    if not resellers.is_reseller(t):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    if db.scalar(select(SimCard.id).where(SimCard.partner_id == t.id).limit(1)) is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            ["It still holds SIMs. Only a reseller with no inventory can be deleted."],
        )
    if db.scalar(select(Tenant.id).where(Tenant.parent_id == t.id).limit(1)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, ["It has resellers below it."])
    users = list(db.scalars(select(User).where(User.tenant_id == t.id)))
    _keep_other_sign_ins(db, users)
    audit.record(
        db,
        action="reseller.deleted",
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="tenant",
        entity_id=str(t.id),
        before={"name": t.name, "users": [u.email for u in users]},
        after=None,
    )
    custom = list(db.scalars(select(CatalogueBundle.id).where(CatalogueBundle.reseller_id == t.id)))
    db.execute(delete(ResellerPlan).where(ResellerPlan.tenant_id == t.id))
    db.execute(delete(ResellerOffer).where(ResellerOffer.reseller_id == t.id))
    if custom:
        db.execute(delete(CatalogueBundle).where(CatalogueBundle.id.in_(custom)))
    for u in users:
        db.delete(u)
    db.flush()
    for model in (TenantProfile, TenantSupplier, TenantModule, Branding):
        db.execute(delete(model).where(model.tenant_id == t.id))
    db.execute(delete(TenantTree).where(TenantTree.descendant_id == t.id))
    db.delete(t)
    db.commit()
