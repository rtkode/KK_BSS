"""Links inside engagement emails (no sign-in; the random token in the address is the key).

- GET  /e/o/{token}.gif    the open tracker (a 1x1 picture)
- GET  /e/c/{token}        the email's button: counts the click, then goes to the real address
- GET  /e/u/{token}        the unsubscribe page (asks first, so link scanners don't unsubscribe
                           people by opening the link)
- POST /e/u/{token}        unsubscribe: the page's button, or the mail app's own (RFC 8058)
- POST /e/u/{token}/again  subscribe again

Unsubscribing is the account's one marketing list (Campaigns > Contacts), so it stops campaigns
too. Emails about the customer's own plan and orders are not marketing and go on.
"""

from __future__ import annotations

import html

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from sqlalchemy import select

from app.core.deps import DbDep
from app.models import Branding, CampaignUnsubscribe, EngagementMessage
from app.models.base import utcnow
from app.modules.campaigns.public import GIF, NO_CACHE, _page
from app.services import campaigns, marketing_mail
from app.services import engagement as svc

router = APIRouter(prefix="/e", tags=["engagement links"], include_in_schema=False)


def _unknown() -> HTMLResponse:
    return HTMLResponse(_page("", campaigns.texts("en")["page_unknown"], ""), status_code=404)


@router.get("/o/{token}.gif")
def opened(token: str, db: DbDep) -> Response:
    m = svc.by_token(db, token)
    if m is not None and m.status == "sent" and m.opened_at is None:
        m.opened_at = utcnow()
    return Response(GIF, media_type="image/gif", headers=NO_CACHE)


@router.get("/c/{token}")
def clicked(token: str, db: DbDep) -> Response:
    m = svc.by_token(db, token)
    if m is None or not (m.link or "").startswith(("https://", "http://")):
        return _unknown()
    now = utcnow()
    m.clicked_at = m.clicked_at or now
    m.opened_at = m.opened_at or now  # pictures blocked, but it was read
    return RedirectResponse(str(m.link), status_code=302, headers=NO_CACHE)


def _texts(db: DbDep, m: EngagementMessage) -> tuple[dict[str, str], str, str]:
    b = db.get(Branding, m.tenant_id)
    return (campaigns.texts(campaigns.language_of(db, m.tenant_id)),
            marketing_mail.brand(db, m.tenant_id).name,
            b.primary_color if b else "#2563EB")  # fmt: skip


def _done(token: str, tx: dict[str, str], name: str, email: str, color: str) -> HTMLResponse:
    again = (
        f'<form method="post" action="{html.escape(token)}/again">'
        f'<button class="link" type="submit">{html.escape(tx["page_again"])}</button></form>'
    )
    return HTMLResponse(_page(tx["page_title"], tx["page_done"].format(sender=name, email=email),
                              again, color), headers=NO_CACHE)  # fmt: skip


@router.get("/u/{token}", response_class=HTMLResponse)
def unsubscribe_page(token: str, db: DbDep) -> HTMLResponse:
    m = svc.by_token(db, token)
    if m is None:
        return _unknown()
    tx, name, color = _texts(db, m)
    if db.scalar(select(CampaignUnsubscribe.id).where(
        CampaignUnsubscribe.tenant_id == m.tenant_id,
        CampaignUnsubscribe.email == campaigns.norm_email(m.email))) is not None:  # fmt: skip
        return _done(token, tx, name, m.email, color)
    form = (
        f'<form method="post" action="{html.escape(token)}"><textarea name="reason" maxlength="300"'
        f' placeholder="{html.escape(tx["page_reason"])}"></textarea>'
        f'<button type="submit">{html.escape(tx["page_button"])}</button></form>'
    )
    return HTMLResponse(_page(tx["page_title"],
                              tx["page_question"].format(sender=name, email=m.email), form, color),
                        headers=NO_CACHE)  # fmt: skip


@router.post("/u/{token}", response_class=HTMLResponse)
async def unsubscribe(token: str, request: Request, db: DbDep) -> HTMLResponse:
    m = svc.by_token(db, token)
    if m is None:
        return _unknown()
    form = await request.form()
    one_click = form.get("List-Unsubscribe") == "One-Click"
    m.unsubscribed_at = m.unsubscribed_at or utcnow()
    campaigns.unsubscribe(db, sender=m.tenant_id, email=m.email,
                          via="one_click" if one_click else "link",
                          reason=str(form.get("reason") or "").strip()[:300] or None)  # fmt: skip
    # Also someone who never was a marketing contact but said yes at an earlier checkout.
    c = svc._customer(db, m.tenant_id, m.email)
    if c is not None:
        c.marketing_opt_in = False
    tx, name, color = _texts(db, m)
    return _done(token, tx, name, m.email, color)


@router.post("/u/{token}/again", response_class=HTMLResponse)
def subscribe_again(token: str, db: DbDep) -> HTMLResponse:
    m = svc.by_token(db, token)
    if m is None:
        return _unknown()
    campaigns.resubscribe(db, sender=m.tenant_id, email=m.email)
    m.unsubscribed_at = None
    c = svc._customer(db, m.tenant_id, m.email)
    if c is not None:
        c.marketing_opt_in = True
    tx, name, color = _texts(db, m)
    return HTMLResponse(_page(tx["page_title"], tx["page_resubscribed"].format(sender=name), "",
                              color), headers=NO_CACHE)  # fmt: skip
