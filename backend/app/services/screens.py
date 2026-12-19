"""Single screens that a role or an account can switch off.

A screen is a page of the admin menu (Settings > Menu), known by its address, plus a few
personal screens from the account menu (My appearance, Language). Rights decide what a user
may do; on top of that a role can hide screens from its users, and an account above can hide
screens from a partner (and so from everything below it).

A user can't open a screen when:
- their account or any account above it has it switched off, or
- every one of their roles has it switched off (a screen any role shows stays open).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import catalog
from app.models import MenuItem, Role, User, UserRole
from app.models.partner import TenantProfile
from app.services.tenancy import ancestor_ids

# Screens anyone signed in can open; they sit under "General" in the access grid.
GENERAL_SECTION = "general.screens"
PERSONAL_SCREENS: tuple[tuple[str, str], ...] = (
    ("/me/appearance", "My appearance"),
    ("/me/language", "Language"),
)

_SECTION_OF = {k: s.key for s in catalog.ACCESS_SECTIONS for k in s.permissions}
_MODULE_OF = {s.key: s.module_key for s in catalog.ACCESS_SECTIONS}


@dataclass(frozen=True)
class Screen:
    route: str
    label: str
    permission: str | None
    section_key: str

    @property
    def module_key(self) -> str:
        return _MODULE_OF.get(self.section_key, "general")


def all_screens(db: Session) -> list[Screen]:
    """Every menu page (active ones, in menu order) and the personal screens."""
    rows = db.scalars(
        select(MenuItem).where(MenuItem.is_active.is_(True)).order_by(MenuItem.sequence)
    ).all()
    parents = {m.id: m for m in rows if m.parent_id is None}
    out: list[Screen] = []
    seen: set[str] = set()
    ordered = sorted(
        (m for m in rows if m.parent_id is not None and m.route_path),
        key=lambda m: (parents[m.parent_id].sequence if m.parent_id in parents else 0, m.sequence),
    )
    for m in ordered:
        route = m.route_path or ""
        if route in seen or route == "/":
            continue
        seen.add(route)
        section = _SECTION_OF.get(m.permission or "", GENERAL_SECTION)
        out.append(Screen(route, m.label, m.permission, section))
    for route, label in PERSONAL_SCREENS:
        out.append(Screen(route, label, None, GENERAL_SECTION))
    return out


def known_routes(db: Session) -> set[str]:
    return {s.route for s in all_screens(db)}


def clean(db: Session, routes: list[str] | None) -> list[str] | None:
    """Keep only addresses of known screens, sorted; None when nothing is hidden."""
    known = known_routes(db)
    kept = sorted({r for r in routes or [] if r in known})
    return kept or None


def hidden_for_account(db: Session, tenant_id: uuid.UUID) -> set[str]:
    """Screens switched off for this account by an account above (its own list and its
    ancestors' lists)."""
    ids = [tenant_id, *ancestor_ids(db, tenant_id)]
    out: set[str] = set()
    for hidden in db.scalars(
        select(TenantProfile.hidden_screens).where(TenantProfile.tenant_id.in_(ids))
    ):
        out.update(hidden or [])
    return out


def hidden_for_user(db: Session, user: User) -> set[str]:
    roles = db.scalars(
        select(Role.hidden_screens)
        .join(UserRole, UserRole.role_id == Role.id)
        .where(UserRole.user_id == user.id)
    ).all()
    by_roles: set[str] = set()
    if roles:
        by_roles = set(roles[0] or [])
        for hidden in roles[1:]:
            by_roles &= set(hidden or [])
    return by_roles | hidden_for_account(db, user.tenant_id)
