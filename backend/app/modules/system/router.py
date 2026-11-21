"""Health, system status and branding media files."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy import func, select, text

from app.core.deps import DbDep, SessionContext, SettingsDep, require
from app.models import Module, Tenant, TenantModule, User
from app.services.media import CONTENT_TYPES, media_path
from app.services.tenancy import platform_tenant

router = APIRouter(tags=["system"])


class Health(BaseModel):
    status: str
    configured: bool


class ModuleState(BaseModel):
    key: str
    name: str
    description: str
    is_core: bool
    enabled: bool


class SystemStatus(BaseModel):
    database_version: str
    tenants: int
    users: int
    modules: list[ModuleState]


@router.get("/health", response_model=Health)
def health(request: Request) -> Health:
    return Health(status="ok", configured=request.app.state.database.configured)


@router.get("/system/status", response_model=SystemStatus)
def system_status(
    db: DbDep, ctx: Annotated[SessionContext, Depends(require("platform.settings.view"))]
) -> SystemStatus:
    platform = platform_tenant(db)
    assert platform is not None
    enabled = {
        tm.module_key: tm.enabled
        for tm in db.scalars(select(TenantModule).where(TenantModule.tenant_id == platform.id))
    }
    modules = [
        ModuleState(
            key=m.key,
            name=m.name,
            description=m.description,
            is_core=m.is_core,
            enabled=enabled.get(m.key, False),
        )
        for m in db.scalars(select(Module).order_by(Module.sort_order))
    ]
    return SystemStatus(
        database_version=str(db.execute(text("SELECT VERSION()")).scalar_one()),
        tenants=db.scalar(select(func.count()).select_from(Tenant)) or 0,
        users=db.scalar(select(func.count()).select_from(User)) or 0,
        modules=modules,
    )


@router.get("/media/{name}", include_in_schema=False)
def media(name: str, settings: SettingsDep) -> FileResponse:
    path = media_path(settings, name)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(
        path,
        media_type=CONTENT_TYPES[path.suffix.lstrip(".")],
        headers={
            "Cache-Control": "public, max-age=31536000, immutable",
            "X-Content-Type-Options": "nosniff",
        },
    )
