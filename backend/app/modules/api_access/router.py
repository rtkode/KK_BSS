"""Admin screens for Partner API keys: create, rotate, revoke, and see recent calls."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core import catalog
from app.core.deps import DbDep, MailerDep, MetaDep, SessionContext, require, tenant_in_scope
from app.models import ApiCredential, ApiCredentialStatus, ApiEnvironment, ApiRequestLog
from app.models.base import utcnow
from app.services import api_keys, audit, mail
from app.services.tenants import enabled_modules

router = APIRouter(prefix="/api-credentials", tags=["partner api keys"])

ViewCtx = Annotated[SessionContext, Depends(require("api.credentials.view"))]
ManageCtx = Annotated[SessionContext, Depends(require("api.credentials.manage"))]


class CredentialOut(BaseModel):
    id: uuid.UUID
    tenant_id: uuid.UUID
    name: str
    environment: ApiEnvironment
    key_hint: str
    scopes: list[str]
    ip_allowlist: list[str]
    status: ApiCredentialStatus
    expired: bool
    expires_at: datetime | None
    previous_key_valid_until: datetime | None
    last_used_at: datetime | None
    last_used_ip: str | None
    created_at: datetime


class CredentialIssued(BaseModel):
    credential: CredentialOut
    api_key: str


class ScopeOption(BaseModel):
    key: str
    description: str
    available: bool


class ApiOptions(BaseModel):
    module_enabled: bool
    live_approved: bool
    sandbox_available: bool
    scopes: list[ScopeOption]
    base_path: str


class CredentialCreate(BaseModel):
    tenant_id: uuid.UUID | None = None
    name: str = Field(min_length=2, max_length=100)
    environment: ApiEnvironment = ApiEnvironment.SANDBOX
    scopes: list[str] = []
    ip_allowlist: list[str] = Field(default=[], max_length=50)
    expires_at: datetime | None = None


class CredentialUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=100)
    ip_allowlist: list[str] | None = Field(default=None, max_length=50)


class RotateForm(BaseModel):
    grace_hours: int = Field(default=24, ge=0, le=api_keys.MAX_GRACE_HOURS)


class RequestLogOut(BaseModel):
    created_at: datetime
    method: str
    path: str
    status_code: int
    duration_ms: int
    ip: str | None
    error: str | None


def _out(c: ApiCredential) -> CredentialOut:
    now = utcnow()
    grace = c.previous_expires_at if c.previous_expires_at and c.previous_expires_at > now else None
    return CredentialOut(
        id=c.id,
        tenant_id=c.tenant_id,
        name=c.name,
        environment=c.environment,
        key_hint=f"{api_keys.PREFIX[c.environment]}{c.public_id}_…",
        scopes=list(c.scopes),
        ip_allowlist=list(c.ip_allowlist),
        status=c.status,
        expired=c.expires_at is not None and c.expires_at <= now,
        expires_at=c.expires_at,
        previous_key_valid_until=grace,
        last_used_at=c.last_used_at,
        last_used_ip=c.last_used_ip,
        created_at=c.created_at,
    )


def _bad(exc: Exception) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(exc)])


def _credential(db: DbDep, ctx: SessionContext, credential_id: uuid.UUID) -> ApiCredential:
    cred = db.get(ApiCredential, credential_id)
    if cred is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    tenant_in_scope(db, ctx, cred.tenant_id)
    return cred


def _audit(
    db: DbDep, meta: MetaDep, ctx: SessionContext, action: str, c: ApiCredential, **extra: object
) -> None:
    audit.record(
        db,
        action=action,
        meta=meta,
        tenant_id=c.tenant_id,
        actor_user_id=ctx.user.id,
        actor_email=ctx.user.email,
        entity_type="api_credential",
        entity_id=str(c.id),
        after={"name": c.name, "environment": c.environment.value, **extra},
    )


@router.get("", response_model=list[CredentialOut])
def list_credentials(
    db: DbDep, ctx: ViewCtx, tenant_id: Annotated[uuid.UUID | None, Query()] = None
) -> list[CredentialOut]:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    rows = db.scalars(
        select(ApiCredential)
        .where(ApiCredential.tenant_id == tenant.id)
        .order_by(ApiCredential.status, ApiCredential.created_at.desc())
    )
    return [_out(c) for c in rows]


@router.get("/options", response_model=ApiOptions)
def credential_options(
    request: Request,
    db: DbDep,
    ctx: ViewCtx,
    tenant_id: Annotated[uuid.UUID | None, Query()] = None,
) -> ApiOptions:
    tenant = tenant_in_scope(db, ctx, tenant_id)
    on = enabled_modules(db, tenant.id)
    return ApiOptions(
        module_enabled="partner_api" in on,
        live_approved=tenant.live_api_approved_at is not None,
        sandbox_available=request.app.state.sandbox_database.configured,
        scopes=[
            ScopeOption(key=s.key, description=s.description, available=s.module_key in on)
            for s in catalog.API_SCOPES
        ],
        base_path="/partner-api/v1",
    )


@router.post("", response_model=CredentialIssued, status_code=status.HTTP_201_CREATED)
def create_credential(
    form: CredentialCreate, db: DbDep, meta: MetaDep, ctx: ManageCtx, mailer: MailerDep
) -> CredentialIssued:
    tenant = tenant_in_scope(db, ctx, form.tenant_id)
    try:
        issued = api_keys.issue(
            db,
            tenant=tenant,
            name=form.name.strip(),
            environment=form.environment,
            scopes=form.scopes,
            ip_allowlist=form.ip_allowlist,
            expires_at=form.expires_at,
            created_by=ctx.user.id,
        )
    except api_keys.ApiKeyRuleError as exc:
        raise _bad(exc) from None
    _audit(db, meta, ctx, "api_key.created", issued.credential, scopes=issued.credential.scopes)
    if form.environment is ApiEnvironment.LIVE:  # security notice to everyone who manages keys
        mailer.send(
            tenant.id,
            "api_key_created",
            mail.tenant_recipients(db, tenant.id, "api.credentials.manage"),
            {"key_name": issued.credential.name, "created_by": ctx.user.email},
        )
    return CredentialIssued(credential=_out(issued.credential), api_key=issued.token)


@router.patch("/{credential_id}", response_model=CredentialOut)
def update_credential(
    credential_id: uuid.UUID, form: CredentialUpdate, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CredentialOut:
    cred = _credential(db, ctx, credential_id)
    if form.name is not None:
        cred.name = form.name.strip()
    if form.ip_allowlist is not None:
        try:
            cred.ip_allowlist = api_keys.normalise_allowlist(form.ip_allowlist)
        except api_keys.ApiKeyRuleError as exc:
            raise _bad(exc) from None
    db.flush()
    _audit(db, meta, ctx, "api_key.updated", cred, ip_allowlist=cred.ip_allowlist)
    return _out(cred)


@router.post("/{credential_id}/rotate", response_model=CredentialIssued)
def rotate_credential(
    credential_id: uuid.UUID, form: RotateForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CredentialIssued:
    cred = _credential(db, ctx, credential_id)
    try:
        issued = api_keys.rotate(db, cred, form.grace_hours)
    except api_keys.ApiKeyRuleError as exc:
        raise _bad(exc) from None
    _audit(db, meta, ctx, "api_key.rotated", cred, grace_hours=form.grace_hours)
    return CredentialIssued(credential=_out(cred), api_key=issued.token)


@router.post("/{credential_id}/revoke", response_model=CredentialOut)
def revoke_credential(
    credential_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> CredentialOut:
    cred = _credential(db, ctx, credential_id)
    if cred.status is ApiCredentialStatus.ACTIVE:
        api_keys.revoke(cred)
        db.flush()
        _audit(db, meta, ctx, "api_key.revoked", cred)
    return _out(cred)


@router.get("/{credential_id}/requests", response_model=list[RequestLogOut])
def credential_requests(
    credential_id: uuid.UUID,
    db: DbDep,
    ctx: ViewCtx,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[RequestLogOut]:
    cred = _credential(db, ctx, credential_id)
    rows = db.scalars(
        select(ApiRequestLog)
        .where(ApiRequestLog.credential_id == cred.id)
        .order_by(ApiRequestLog.id.desc())
        .limit(limit)
    )
    return [
        RequestLogOut(
            created_at=r.created_at,
            method=r.method,
            path=r.path,
            status_code=r.status_code,
            duration_ms=r.duration_ms,
            ip=r.ip,
            error=r.error,
        )
        for r in rows
    ]
