"""The customer's side of support tickets (`/store-api/v1/support/...`): a page to raise a
complaint and to follow it, answer the team and rate the help.

- `GET  /support/page?bot=<key>`                     the complaint form (a chatbot's key names
                                                     the account)
- `GET  /support/page?t=<number>&k=<key>`            one ticket (the link in the emails)
- `GET  /support/form/{bot}`                         the account's name, colour and categories
- `POST /support/form/{bot}/tickets`                 raise a ticket
- `GET  /support/tickets/{number}?k=`                the ticket and its public history
- `POST /support/tickets/{number}/messages?k=`       the customer writes
- `POST /support/tickets/{number}/rate?k=`           1-5 stars and a comment, once solved

No cookies; the ticket's link carries its secret key. Open to any origin like the Store API.
"""

from __future__ import annotations

import secrets
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MailerDep, SettingsDep
from app.models import ChatBot, Storefront, SupportCategory, SupportTicket, Tenant
from app.services import service_bot as sb
from app.services import store_security
from app.services import support as svc

router = APIRouter(tags=["chat"], include_in_schema=False)
API = "/store-api/v1/support"
PAGE = Path(__file__).resolve().parents[2] / "service_widget" / "support.html"


def _limit(request: Request, bucket: str = "read") -> None:
    ip = request.client.host if request.client else "-"
    limiter = (
        request.app.state.chat_write_limiter
        if bucket == "write"
        else request.app.state.store_limiter
    )
    if not limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")


def _brand(db: Session, tenant_id: Any, bot: ChatBot | None = None) -> dict[str, Any]:
    t = db.get(Tenant, tenant_id)
    sf = db.get(Storefront, tenant_id)
    if bot is None:
        bot = db.scalar(select(ChatBot).where(ChatBot.tenant_id == tenant_id).limit(1))
    look = sb.merged_appearance(bot.appearance if bot else None)
    return {
        "account": (sf.display_name if sf else None) or (t.name if t else ""),
        "primary_color": look.get("primary_color") or "#4f46e5",
        "text_on_primary": look.get("text_on_primary") or "#ffffff",
    }


@router.get(f"{API}/page")
def page() -> Response:
    return FileResponse(
        PAGE,
        media_type="text/html",
        headers={
            "Cache-Control": "no-cache",
            "Content-Security-Policy": store_security.page_csp(sandboxed=False),
            # The address holds the ticket's key.
            "Referrer-Policy": "no-referrer",
        },
    )


@router.get(f"{API}/page.js")
def page_script() -> Response:
    return FileResponse(
        PAGE.with_suffix(".js"),
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache"},
    )


def _bot(db: Session, key: str) -> ChatBot:
    bot = db.scalar(select(ChatBot).where(ChatBot.public_key == key))
    if bot is None or not svc.tickets_on(db, svc.handler_for(db, bot.tenant_id)):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return bot


@router.get(f"{API}/form/{{key}}")
def form(key: str, request: Request, db: DbDep) -> dict[str, Any]:
    _limit(request)
    bot = _bot(db, key)
    cats = [c for c in svc.categories(db, bot.tenant_id) if c.active and c.visible]
    return {
        **_brand(db, bot.tenant_id, bot),
        "languages": sb.bot_languages(bot),
        "categories": [
            {
                "id": c.id,
                "name": c.name,
                "kind": c.kind,
                "description": c.description,
                "subcategories": c.subcategories or [],
            }
            for c in cats
        ],
    }


class NewTicketIn(BaseModel):
    email: EmailStr
    name: str | None = Field(None, max_length=120)
    phone: str | None = Field(None, max_length=30)
    category_id: str | None = Field(None, max_length=36)
    subcategory: str | None = Field(None, max_length=80)
    subject: str | None = Field(None, max_length=200)
    description: str = Field(min_length=5, max_length=5000)
    order_number: str | None = Field(None, max_length=24)
    country: str | None = Field(None, max_length=2)
    device: str | None = Field(None, max_length=80)


def _base(settings: SettingsDep, request: Request) -> str:
    return (settings.public_base_url or str(request.base_url)).rstrip("/")


@router.post(f"{API}/form/{{key}}/tickets", status_code=201)
def raise_ticket(
    key: str,
    body: NewTicketIn,
    request: Request,
    db: DbDep,
    settings: SettingsDep,
    mailer: MailerDep,
) -> dict[str, Any]:
    _limit(request, "write")
    bot = _bot(db, key)
    cat = db.get(SupportCategory, body.category_id) if body.category_id else None
    if cat is not None and cat.tenant_id != bot.tenant_id:
        cat = None
    subject = (body.subject or "").strip() or (body.subcategory or "") or body.description[:80]
    mail = svc.Mail(mailer.send, _base(settings, request))
    t = svc.create(
        db,
        tenant_id=bot.tenant_id,
        email=str(body.email),
        subject=subject,
        description=body.description,
        channel="customer",
        name=body.name,
        phone=body.phone,
        category_id=cat.id if cat else None,
        subcategory=body.subcategory,
        order_number=body.order_number,
        country=body.country,
        device=body.device,
        mail=mail,
    )
    return {"number": t.number, "key": t.access_key, "url": svc.ticket_url(t, mail.base_url)}


def _ticket(db: Session, number: str, k: str) -> SupportTicket:
    t = db.scalar(select(SupportTicket).where(SupportTicket.number == number.upper()))
    if t is None or not secrets.compare_digest(t.access_key.encode(), (k or "").encode()):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return t


STATUS_FOR_CUSTOMER = {
    "new": "received",
    "open": "in_progress",
    "waiting_customer": "waiting_you",
    "resolved": "solved",
    "closed": "closed",
}


def _public(db: Session, t: SupportTicket) -> dict[str, Any]:
    cat = db.get(SupportCategory, t.category_id) if t.category_id else None

    def when(d: datetime | None) -> str | None:
        return d.isoformat() if d else None

    return {
        **_brand(db, t.tenant_id),
        "number": t.number,
        "subject": t.subject,
        "category": cat.name if cat else None,
        "status": STATUS_FOR_CUSTOMER.get(t.status, t.status),
        "created_at": when(t.created_at),
        "resolved_at": when(t.resolved_at),
        "resolution": t.resolution if t.status in ("resolved", "closed") else None,
        "can_rate": t.status in ("resolved", "closed") and t.rating is None,
        "rating": t.rating,
        "can_write": t.status != "closed" or t.rating is None,
        "events": [
            {
                "kind": e.kind,
                "body": e.body,
                "author": e.author,
                "at": when(e.created_at),
                "data": {k: v for k, v in (e.data or {}).items() if k in ("to", "rating")},
            }
            for e in svc.events(db, t, public_only=True)
        ],
    }


@router.get(f"{API}/tickets/{{number}}")
def get_ticket(number: str, request: Request, db: DbDep, k: str = Query("")) -> dict[str, Any]:
    _limit(request)
    return _public(db, _ticket(db, number, k))


class CustomerMessageIn(BaseModel):
    body: str = Field(min_length=1, max_length=5000)


@router.post(f"{API}/tickets/{{number}}/messages")
def write(
    number: str, body: CustomerMessageIn, request: Request, db: DbDep, k: str = Query("")
) -> dict[str, Any]:
    _limit(request, "write")
    t = _ticket(db, number, k)
    try:
        svc.customer_message(db, t, body.body)
    except svc.TicketError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from None
    return _public(db, t)


class RateIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str | None = Field(None, max_length=1000)


@router.post(f"{API}/tickets/{{number}}/rate")
def rate(
    number: str, body: RateIn, request: Request, db: DbDep, k: str = Query("")
) -> dict[str, Any]:
    _limit(request, "write")
    t = _ticket(db, number, k)
    try:
        svc.rate(db, t, body.rating, body.comment)
    except svc.TicketError as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, [str(e)]) from None
    return _public(db, t)
