"""The admin menu, kept in the database (Settings > Menu).

GET /menu gives the signed-in user their menu. The /system/menu endpoints let a Super Admin
add, change, reorder and remove modules and pages.
"""

from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select

from app.core.catalog import PERMISSIONS
from app.core.deps import CurrentDep, DbDep, MetaDep
from app.models import MenuItem, Tenant, TenantType
from app.modules.system.database_router import AdminCtx
from app.services import audit, screens

router = APIRouter(tags=["menu"])

ROUTE = r"^/[A-Za-z0-9/_\-]*$"
ICON = r"^[a-z0-9\-]{1,40}$"
PERMISSION_KEYS = frozenset(p.key for p in PERMISSIONS)
# Pages about the account's own place below another account: left out of the platform's menu,
# and shown to anyone holding one of these rights (the row's own permission is one of them).
BELOW_ONLY_ROUTES: dict[str, frozenset[str]] = {
    "/my-rate-card": frozenset({"tenants.view", "tenants.rates", "catalogue.view"}),
}
# Pages about two things with rights of their own: shown to anyone holding either right.
ANY_OF_ROUTES: dict[str, frozenset[str]] = {
    "/api-keys": frozenset({"api.credentials.view", "b2c.view"}),
}
# Pages a reseller never gets, whatever rights it holds: it has no partners below it (only
# resellers, on /resellers) and no rate card of its own.
NOT_FOR_RESELLERS = frozenset({"/network", "/my-rate-card"})


def _visible(m: MenuItem, perms: set[str], below: bool, reseller: bool = False) -> bool:
    if not m.is_active:
        return False
    if reseller and (m.route_path or "") in NOT_FOR_RESELLERS:
        return False
    any_of = BELOW_ONLY_ROUTES.get(m.route_path or "")
    if any_of is not None:
        return below and bool(any_of & perms)
    either = ANY_OF_ROUTES.get(m.route_path or "", frozenset())
    return not m.permission or m.permission in perms or bool(either & perms)


class MenuPage(BaseModel):
    id: uuid.UUID
    label: str
    route_path: str
    icon: str | None
    hint: str | None


class MenuModule(BaseModel):
    id: uuid.UUID
    label: str
    route_path: str | None
    icon: str | None
    hint: str | None
    pages: list[MenuPage]
    # True for a module with no page of its own and no visible pages yet. Only Super Admins
    # (who edit the menu) get these, so a new module shows up while it is being set up.
    empty: bool = False


class MenuItemOut(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    label: str
    route_path: str | None
    icon: str | None
    hint: str | None
    permission: str | None
    sequence: int
    is_active: bool
    is_system: bool


class MenuItemForm(BaseModel):
    parent_id: uuid.UUID | None = None
    label: str = Field(min_length=1, max_length=80)
    route_path: str | None = Field(default=None, max_length=255, pattern=ROUTE)
    icon: str | None = Field(default=None, pattern=ICON)
    hint: str | None = Field(default=None, max_length=150)
    permission: str | None = None
    sequence: int | None = Field(default=None, ge=0, le=100000)
    is_active: bool = True

    @field_validator("label", "hint", "route_path", "icon", "permission", mode="before")
    @classmethod
    def _blank_is_none(cls, v: Any) -> Any:
        if isinstance(v, str):
            v = v.strip()
            return v or None
        return v

    @field_validator("permission")
    @classmethod
    def _known_permission(cls, v: str | None) -> str | None:
        if v is not None and v not in PERMISSION_KEYS:
            raise ValueError("unknown permission")
        return v


class OrderEntry(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    sequence: int = Field(ge=0, le=100000)


class OrderForm(BaseModel):
    items: list[OrderEntry] = Field(min_length=1, max_length=1000)


def _all(db: DbDep) -> list[MenuItem]:
    return list(db.scalars(select(MenuItem).order_by(MenuItem.sequence, MenuItem.label)))


def _out(m: MenuItem) -> MenuItemOut:
    return MenuItemOut.model_validate(m, from_attributes=True)


def _snapshot(m: MenuItem) -> dict[str, Any]:
    d = _out(m).model_dump(mode="json")
    d.pop("id")
    return d


# ---------------------------------------------------------------- the user's menu


@router.get("/menu", response_model=list[MenuModule])
def my_menu(db: DbDep, ctx: CurrentDep) -> list[MenuModule]:
    """The menu for the signed-in user: active items they have permission for, in order.
    A module with no page of its own and no visible pages is left out, except for a Super
    Admin, who sees it marked `empty` so a module just added in Settings > Menu appears."""
    tenant = db.get(Tenant, ctx.user.tenant_id) if ctx.user.tenant_id else None
    below = tenant is not None and tenant.parent_id is not None
    reseller = tenant is not None and tenant.type is TenantType.RESELLER
    hidden = screens.hidden_for_user(db, ctx.user)
    items = [
        m
        for m in _all(db)
        if _visible(m, ctx.permissions, below, reseller)
        and not (m.parent_id is not None and m.route_path in hidden)
    ]
    pages: dict[uuid.UUID, list[MenuPage]] = {}
    for m in items:
        if m.parent_id is not None and m.route_path:
            pages.setdefault(m.parent_id, []).append(
                MenuPage(id=m.id, label=m.label, route_path=m.route_path, icon=m.icon, hint=m.hint)
            )
    out: list[MenuModule] = []
    for m in items:
        if m.parent_id is not None:
            continue
        mine = pages.get(m.id, [])
        empty = not m.route_path and not mine
        if empty and not ctx.is_super_admin:
            continue
        out.append(MenuModule(id=m.id, label=m.label, route_path=m.route_path, icon=m.icon,
                              hint=m.hint, pages=mine, empty=empty))  # fmt: skip
    return out


# ---------------------------------------------------------------- editing (Super Admin)


@router.get("/system/menu", response_model=list[MenuItemOut])
def list_items(db: DbDep, ctx: AdminCtx) -> list[MenuItemOut]:
    return [_out(m) for m in _all(db)]


def _check_parent(db: DbDep, parent_id: uuid.UUID | None, self_id: uuid.UUID | None) -> None:
    """Pages hang off a module; a module cannot sit inside another module or a page."""
    if parent_id is None:
        return
    parent = db.get(MenuItem, parent_id)
    if parent is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "parent_not_found")
    if parent.parent_id is not None or parent_id == self_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "menu_too_deep")
    if self_id is not None and db.scalar(
        select(MenuItem.id).where(MenuItem.parent_id == self_id).limit(1)
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "module_has_pages")


def _record(db: DbDep, meta: MetaDep, ctx: AdminCtx, action: str, m: MenuItem,
            before: dict[str, Any] | None, after: dict[str, Any] | None) -> None:  # fmt: skip
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=ctx.user.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="menu_item",
        entity_id=str(m.id),
        before=before,
        after=after,
    )


@router.post("/system/menu", response_model=MenuItemOut, status_code=status.HTTP_201_CREATED)
def create_item(form: MenuItemForm, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> MenuItemOut:
    _check_parent(db, form.parent_id, None)
    if form.parent_id is not None and not form.route_path:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "page_needs_route")
    sequence = form.sequence
    if sequence is None:  # after the last sibling
        siblings = [m.sequence for m in _all(db) if m.parent_id == form.parent_id]
        sequence = (max(siblings) if siblings else 0) + 10
    m = MenuItem(
        parent_id=form.parent_id, label=form.label, route_path=form.route_path, icon=form.icon,
        hint=form.hint, permission=form.permission, sequence=sequence, is_active=form.is_active,
    )  # fmt: skip
    db.add(m)
    db.flush()
    _record(db, meta, ctx, "menu.item_created", m, None, _snapshot(m))
    return _out(m)


def _get(db: DbDep, item_id: uuid.UUID) -> MenuItem:
    m = db.get(MenuItem, item_id)
    if m is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return m


@router.put("/system/menu/order", response_model=list[MenuItemOut])
def reorder(form: OrderForm, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> list[MenuItemOut]:
    """Set the order (and module) of many items at once, e.g. after moving one up or down."""
    items = {m.id: m for m in _all(db)}
    for e in form.items:
        if e.id not in items:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    new_parent = {m.id: m.parent_id for m in items.values()} | {
        e.id: e.parent_id for e in form.items
    }
    for e in form.items:
        p = e.parent_id
        if p is not None and (p not in items or new_parent.get(p) is not None or p == e.id):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "menu_too_deep")
        if p is not None and any(c == e.id for c in new_parent.values()):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "module_has_pages")
        if p is not None and not items[e.id].route_path:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "page_needs_route")
    changed = []
    for e in form.items:
        m = items[e.id]
        if (m.parent_id, m.sequence) != (e.parent_id, e.sequence):
            changed.append(
                {
                    "id": str(m.id),
                    "parent_id": str(e.parent_id) if e.parent_id else None,
                    "sequence": e.sequence,
                }
            )
            m.parent_id, m.sequence = e.parent_id, e.sequence
    if changed:
        audit.record(
            db, action="menu.reordered", meta=meta, tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id, actor_email=ctx.user.email, entity_type="menu_item",
            after={"items": changed},
        )  # fmt: skip
    db.flush()
    return [_out(m) for m in _all(db)]


@router.put("/system/menu/{item_id}", response_model=MenuItemOut)
def update_item(
    item_id: uuid.UUID, form: MenuItemForm, db: DbDep, meta: MetaDep, ctx: AdminCtx
) -> MenuItemOut:
    m = _get(db, item_id)
    _check_parent(db, form.parent_id, m.id)
    if form.parent_id is not None and not form.route_path:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "page_needs_route")
    before = _snapshot(m)
    m.parent_id = form.parent_id
    m.label = form.label
    m.route_path = form.route_path
    m.icon = form.icon
    m.hint = form.hint
    m.permission = form.permission
    if form.sequence is not None:
        m.sequence = form.sequence
    m.is_active = form.is_active
    db.flush()
    _record(db, meta, ctx, "menu.item_updated", m, before, _snapshot(m))
    return _out(m)


@router.delete("/system/menu/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_item(item_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: AdminCtx) -> None:
    """Remove a module (with its pages) or a page. Built-in items can only be hidden."""
    m = _get(db, item_id)
    children = list(db.scalars(select(MenuItem).where(MenuItem.parent_id == m.id)))
    if m.is_system or any(c.is_system for c in children):
        raise HTTPException(status.HTTP_409_CONFLICT, "built_in_menu_item")
    before = _snapshot(m) | {"pages": [c.label for c in children]}
    for c in children:
        db.delete(c)
    db.delete(m)
    _record(db, meta, ctx, "menu.item_deleted", m, before, None)
