"""What the MVNO pages share: who may see which account, and how errors are answered."""

from __future__ import annotations

import uuid
from typing import Annotated, Any

from fastapi import Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.deps import MetaDep, SessionContext, require, tenant_in_scope
from app.models import Tenant, TenantType
from app.services import audit, mvno

ViewCtx = Annotated[SessionContext, Depends(require("mvno.view"))]
PackagesCtx = Annotated[SessionContext, Depends(require("mvno.packages"))]
RatesCtx = Annotated[SessionContext, Depends(require("mvno.rates"))]
StockCtx = Annotated[SessionContext, Depends(require("mvno.stock"))]
PlansCtx = Annotated[SessionContext, Depends(require("mvno.plans"))]
WorkCtx = Annotated[SessionContext, Depends(require("mvno.subscribers"))]
SecretsCtx = Annotated[SessionContext, Depends(require("mvno.secrets"))]


def bad(msg: object) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(msg)])


def not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "not_found")


def account(db: Session, ctx: SessionContext, tenant_id: uuid.UUID | None, *,
            below_only: bool = False) -> Tenant:  # fmt: skip
    """The caller's account or one below it, when it takes part in the MVNO market."""
    t = tenant_in_scope(db, ctx, tenant_id, below_only=below_only)
    if not mvno.on(db, t):
        raise HTTPException(status.HTTP_409_CONFLICT, "mvno_off")
    return t


def is_platform(ctx: SessionContext, db: Session) -> bool:
    t = db.get(Tenant, ctx.user.tenant_id)
    return t is not None and t.type is TenantType.PLATFORM


def record(db: Session, meta: MetaDep, ctx: SessionContext, action: str, entity: str,
           entity_id: str, before: dict[str, Any] | None = None,
           after: dict[str, Any] | None = None) -> None:  # fmt: skip
    audit.record(
        db, action=action, meta=meta, tenant_id=ctx.user.tenant_id, actor_user_id=ctx.user.id,
        actor_email=ctx.user.email, entity_type=entity, entity_id=entity_id, before=before,
        after=after,
    )  # fmt: skip


def confirm_live(asked: bool, live: bool, state: str) -> None:
    """A change customers or partners feel at once needs a firm yes."""
    if live and not asked:
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_live", state])
