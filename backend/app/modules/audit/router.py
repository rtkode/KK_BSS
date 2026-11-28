"""Read-only audit log, limited to the caller's own tenant and the tenants below it."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import ColumnElement, func, or_, select

from app.core.deps import DbDep, SessionContext, require
from app.models import AuditLog
from app.services.tenancy import visible_tenant_ids

router = APIRouter(prefix="/audit-logs", tags=["audit"])


class AuditEntry(BaseModel):
    id: int
    created_at: datetime
    action: str
    actor_email: str | None
    entity_type: str | None
    entity_id: str | None
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    ip: str | None


class AuditPage(BaseModel):
    items: list[AuditEntry]
    total: int
    limit: int
    offset: int


# Details the account above records against an account that the account itself must not see in
# its own log: the markup on the rate card it buys at gives away what its parent pays.
_HIDDEN_FROM_OWNER: dict[str, frozenset[str]] = {
    "partner_rate_card": frozenset({"avg_markup", "below_cost"}),
}


def _redact(entity_type: str | None, data: dict[str, Any] | None) -> dict[str, Any] | None:
    hidden = _HIDDEN_FROM_OWNER.get(entity_type or "")
    if not hidden or not data:
        return data
    return {k: v for k, v in data.items() if k not in hidden}


@router.get("", response_model=AuditPage)
def list_audit(
    db: DbDep,
    ctx: Annotated[SessionContext, Depends(require("audit.view"))],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    action: Annotated[str | None, Query(max_length=100)] = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
) -> AuditPage:
    visible = visible_tenant_ids(db, ctx.user.tenant_id)
    scope: ColumnElement[bool] = AuditLog.tenant_id.in_(visible)
    if ctx.is_super_admin:
        # Platform-level events (e.g. failed sign-ins for unknown emails) have no tenant.
        scope = or_(scope, AuditLog.tenant_id.is_(None))
    stmt = select(AuditLog).where(scope)
    if action:
        stmt = stmt.where(AuditLog.action.startswith(action, autoescape=True))
    if q:
        stmt = stmt.where(AuditLog.actor_email.contains(q.lower(), autoescape=True))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(stmt.order_by(AuditLog.id.desc()).limit(limit).offset(offset))
    own = ctx.user.tenant_id
    items = [
        AuditEntry(
            id=r.id,
            created_at=r.created_at,
            action=r.action,
            actor_email=r.actor_email,
            entity_type=r.entity_type,
            entity_id=r.entity_id,
            before=_redact(r.entity_type, r.before) if r.tenant_id == own else r.before,
            after=_redact(r.entity_type, r.after) if r.tenant_id == own else r.after,
            ip=r.ip,
        )
        for r in rows
    ]
    return AuditPage(items=items, total=total, limit=limit, offset=offset)
