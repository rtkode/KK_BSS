"""Chatbot automation: the flow charts a chatbot follows (services/service_flow).

    GET    /service/flows                  the account's flows (tenant_id, bot_id to narrow)
    POST   /service/flows                  a new flow, from a ready-made chart (template)
    GET    /service/flows/{id}             one flow with its chart
    PUT    /service/flows/{id}             save the chart and its settings
    POST   /service/flows/{id}/duplicate   a copy, switched off
    POST   /service/flows/{id}/reset-stats start counting again
    DELETE /service/flows/{id}

`service.view` sees them, `service.manage` changes them; scope follows the account tree like
the rest of Customer Service.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext
from app.models import ChatBot, ChatFlow
from app.modules.service.router import (
    ManageCtx,
    TenantQ,
    ViewCtx,
    _bad,
    _check_bot_link,
    _names,
    _own_tenant,
    _record,
    _scope,
)
from app.services import service_flow as sf

router = APIRouter(prefix="/service", tags=["service"])


class FlowOption(BaseModel):
    id: str
    label: str
    next: str | None = None


class FlowNode(BaseModel):
    id: str
    type: Literal["start", "message", "question", "ask", "condition", "action", "end"]
    x: int = 0
    y: int = 0
    text: str = ""
    next: str | None = None
    options: list[FlowOption] = Field(default_factory=list)
    action: (
        Literal["handoff", "ticket", "link", "account", "tag", "rate", "flow", "plans"] | None
    ) = None
    url: str | None = None
    label: str | None = None
    tag: str | None = None
    flow_id: str | None = None
    # "ask" steps: what to collect and the name the answer is kept under ({name} in texts).
    input: Literal["text", "name", "email", "phone", "number", "country"] | None = None
    field: str | None = None
    # "condition" steps: what they check (and, for "answer", which answer and what words).
    check: Literal["has_email", "verified", "agents_online", "answer"] | None = None
    value: str | None = None


class FlowProblem(BaseModel):
    node: str
    kind: Literal["unreached", "no_next", "option_open"]
    option: str | None = None


class FlowRow(BaseModel):
    id: str
    tenant_id: uuid.UUID
    tenant_name: str
    bot_id: str | None
    bot_name: str | None
    name: str
    description: str | None
    start_on: Literal["words", "open"]
    triggers: list[str]
    menu_label: str | None
    language: str | None
    priority: int
    is_active: bool
    steps: int
    questions: int
    runs: int
    finished: int
    handoffs: int
    problems: int
    updated_at: datetime
    updated_by: str | None


class FlowOut(FlowRow):
    nodes: list[FlowNode]
    node_hits: dict[str, int]
    problem_list: list[FlowProblem]


class FlowIn(BaseModel):
    tenant_id: uuid.UUID | None = None
    bot_id: str | None = None
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(None, max_length=300)
    start_on: Literal["words", "open"] = "words"
    triggers: list[str] = Field(default_factory=list, max_length=30)
    menu_label: str | None = Field(None, max_length=60)
    language: Literal["en", "es"] | None = None
    priority: int = Field(0, ge=0, le=100)
    is_active: bool = False
    nodes: list[FlowNode] | None = None


class NewFlowIn(FlowIn):
    template: Literal["blank", "yes_no", "menu", "lead"] = "blank"


def _row_fields(f: ChatFlow, names: dict[uuid.UUID, str], bots: dict[str, str]) -> dict[str, Any]:
    nodes = f.nodes or []
    return {
        "id": f.id,
        "tenant_id": f.tenant_id,
        "tenant_name": names.get(f.tenant_id, ""),
        "bot_id": f.bot_id,
        "bot_name": bots.get(f.bot_id) if f.bot_id else None,
        "name": f.name,
        "description": f.description,
        "start_on": f.start_on,
        "triggers": list(f.triggers or []),
        "menu_label": f.menu_label,
        "language": f.language,
        "priority": f.priority,
        "is_active": f.is_active,
        "steps": len(nodes),
        "questions": sum(1 for n in nodes if n.get("type") == "question"),
        "runs": f.runs,
        "finished": f.finished,
        "handoffs": f.handoffs,
        "problems": len(sf.problems(nodes)),
        "updated_at": f.updated_at,
        "updated_by": f.updated_by,
    }


def _bot_names(db: Session, ids: set[str]) -> dict[str, str]:
    if not ids:
        return {}
    return {b.id: b.name for b in db.scalars(select(ChatBot).where(ChatBot.id.in_(ids)))}


def _out(db: Session, f: ChatFlow) -> FlowOut:
    nodes = f.nodes or []
    return FlowOut(
        **_row_fields(
            f, _names(db, {f.tenant_id}), _bot_names(db, {f.bot_id} if f.bot_id else set())
        ),
        nodes=[FlowNode.model_validate(n) for n in nodes],
        node_hits={k: int(v) for k, v in (f.node_hits or {}).items()},
        problem_list=[FlowProblem.model_validate(p) for p in sf.problems(nodes)],
    )


def _flow(db: Session, ctx: SessionContext, flow_id: str) -> ChatFlow:
    f = db.get(ChatFlow, flow_id)
    if f is None or f.tenant_id not in set(_scope(db, ctx, None)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return f


def _fill(db: Session, f: ChatFlow, body: FlowIn, actor: str) -> None:
    f.bot_id, f.name = body.bot_id, body.name.strip()
    f.description = (body.description or "").strip() or None
    f.start_on, f.language, f.priority = body.start_on, body.language, body.priority
    f.triggers = [x.strip()[:120] for x in body.triggers if x.strip()]
    f.menu_label = (body.menu_label or "").strip() or None
    if body.nodes is not None:
        try:
            f.nodes = sf.clean_nodes([n.model_dump() for n in body.nodes])
        except sf.FlowError as e:
            raise _bad(str(e)) from e
        for n in f.nodes:
            if n.get("action") == "flow":
                other = db.get(ChatFlow, n["flow_id"])
                if other is None or other.tenant_id != f.tenant_id or other.id == f.id:
                    raise _bad("Go-to-flow step: choose another flow of the same account.")
    if body.is_active and f.start_on == "words" and not (f.triggers or f.menu_label):
        raise _bad(
            "To switch it on, add a phrase or a menu button that starts it, or start it when a "
            "chat opens."
        )
    f.is_active = body.is_active
    f.updated_by = actor


@router.get("/flows", response_model=list[FlowRow])
def list_flows(
    db: DbDep, ctx: ViewCtx, tenant_id: TenantQ = None, bot_id: str | None = None
) -> list[FlowRow]:
    stmt = select(ChatFlow).where(ChatFlow.tenant_id.in_(_scope(db, ctx, tenant_id)))
    if bot_id:
        stmt = stmt.where(or_(ChatFlow.bot_id.is_(None), ChatFlow.bot_id == bot_id))
    rows = list(db.scalars(stmt.order_by(ChatFlow.priority.desc(), ChatFlow.name)))
    names = _names(db, {f.tenant_id for f in rows})
    bots = _bot_names(db, {f.bot_id for f in rows if f.bot_id})
    return [FlowRow(**_row_fields(f, names, bots)) for f in rows]


@router.post("/flows", response_model=FlowOut, status_code=201)
def create_flow(body: NewFlowIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> FlowOut:
    t = _own_tenant(db, ctx, body.tenant_id)
    _check_bot_link(db, ctx, t.id, body.bot_id)
    f = ChatFlow(tenant_id=t.id, node_hits={}, runs=0, finished=0, handoffs=0)
    if body.nodes is None:
        f.nodes = sf.clean_nodes(sf.template(body.template))
    _fill(db, f, body, ctx.user.email)
    db.add(f)
    db.flush()
    _record(db, meta, ctx, "service.flow.create", "service_flow", f.id, {"name": f.name})
    return _out(db, f)


@router.get("/flows/{flow_id}", response_model=FlowOut)
def get_flow(flow_id: str, db: DbDep, ctx: ViewCtx) -> FlowOut:
    return _out(db, _flow(db, ctx, flow_id))


@router.put("/flows/{flow_id}", response_model=FlowOut)
def update_flow(flow_id: str, body: FlowIn, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> FlowOut:
    f = _flow(db, ctx, flow_id)
    _check_bot_link(db, ctx, f.tenant_id, body.bot_id)
    _fill(db, f, body, ctx.user.email)
    _record(db, meta, ctx, "service.flow.update", "service_flow", f.id, {"name": f.name})
    db.flush()
    return _out(db, f)


@router.post("/flows/{flow_id}/duplicate", response_model=FlowOut, status_code=201)
def duplicate_flow(flow_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> FlowOut:
    src = _flow(db, ctx, flow_id)
    f = ChatFlow(
        tenant_id=src.tenant_id,
        bot_id=src.bot_id,
        name=f"{src.name} (copy)"[:120],
        description=src.description,
        start_on=src.start_on,
        triggers=list(src.triggers or []),
        menu_label=src.menu_label,
        language=src.language,
        priority=src.priority,
        is_active=False,
        nodes=[dict(n) for n in src.nodes or []],
        node_hits={},
        runs=0,
        finished=0,
        handoffs=0,
        updated_by=ctx.user.email,
    )
    db.add(f)
    db.flush()
    _record(db, meta, ctx, "service.flow.create", "service_flow", f.id, {"name": f.name})
    return _out(db, f)


@router.post("/flows/{flow_id}/reset-stats", response_model=FlowOut)
def reset_stats(flow_id: str, db: DbDep, ctx: ManageCtx) -> FlowOut:
    f = _flow(db, ctx, flow_id)
    f.runs = f.finished = f.handoffs = 0
    f.node_hits = {}
    db.flush()
    return _out(db, f)


@router.delete("/flows/{flow_id}", status_code=204)
def delete_flow(flow_id: str, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    f = _flow(db, ctx, flow_id)
    used = [
        o.name
        for o in db.scalars(select(ChatFlow).where(ChatFlow.tenant_id == f.tenant_id))
        if o.id != f.id and any(n.get("flow_id") == f.id for n in o.nodes or [])
    ]
    if used:
        raise _bad(f"Another flow goes to this one: {', '.join(used)}. Change that first.")
    _record(db, meta, ctx, "service.flow.delete", "service_flow", f.id, {"name": f.name})
    db.delete(f)
