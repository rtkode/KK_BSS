"""Links inside campaign emails (no sign-in; the random token in the address is the key).

- GET  /c/o/{token}.gif        the open tracker (a 1x1 picture)
- GET  /c/c/{token}/{n}        a tracked link: counts the click, then goes to the real address
- GET  /c/v/{token}            the email in the browser
- GET  /c/u/{token}            the unsubscribe page (asks first, so link scanners don't
                               unsubscribe people by opening the link)
- POST /c/u/{token}            unsubscribe: the page's button, or the mail app's own
                               "Unsubscribe" button (RFC 8058 one-click)
- POST /c/u/{token}/again      subscribe again
- GET  /c/m.gif?fx=...         an animated banner (campaign_motion), addressed by its settings
- GET  /c/d.png?s=...          a dot illustration (campaign_dots), addressed by its settings
- GET  /c/k?c=CODE           the page behind the copy icon beside a promo code: copies the code
- GET  /c/k.js               that page's script
- GET  /c/k.png?c=EA580C     the copy icon, in a colour
- GET  /c/otp                the page behind the copy icon beside a one-time code; the code comes
                             after the # and so never reaches this server
- GET  /c/otp.js             that page's script
- GET  /c/b/{brand}/{file}     a picture that ships with a ready-made template
- GET  /c/f/{file}             a brand font file (Tele Display), for emails and the web view
"""

from __future__ import annotations

import base64
import html

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from pydantic import ValidationError

from app.core.deps import DbDep, SettingsDep, client_ip
from app.core.i18n import DEFAULT_LANGUAGE, normalize
from app.core.ratelimit import RateLimiter
from app.models import (
    Campaign,
    CampaignContact,
    CampaignEvent,
    CampaignRecipient,
    CampaignUnsubscribe,
)
from app.models.base import utcnow
from app.services import campaign_copy as copying
from app.services import campaign_dots as dots
from app.services import campaign_motion as motion
from app.services import campaign_render as cr
from app.services import campaigns as svc

router = APIRouter(prefix="/c", tags=["campaign links"], include_in_schema=False)

GIF = base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
NO_CACHE = {"Cache-Control": "no-store, no-cache, must-revalidate, private"}


@router.get("/o/{token}.gif")
def opened(token: str, db: DbDep) -> Response:
    r = svc.by_token(db, token)
    if r is not None and r.status == "sent":
        svc.track_open(db, r)
    return Response(GIF, media_type="image/gif", headers=NO_CACHE)


# Making a banner takes a fraction of a second; made ones are served from disk for free. Mail
# apps fetch pictures through their own proxies (one address for many readers), so only new
# pictures count against the limit.
_MAKE_PER_IP = RateLimiter(120)
_MAKE_ALL = RateLimiter(1200)


@router.get("/m.gif")
def motion_banner(request: Request, settings: SettingsDep) -> Response:
    try:
        spec = motion.MotionSpec.model_validate(dict(request.query_params))
    except ValidationError:
        return Response(GIF, media_type="image/gif", status_code=422)
    cache = settings.instance_dir / "motion"
    path = motion.cached(cache, spec)
    if path is None:
        if not (_MAKE_PER_IP.allow(client_ip(request) or "-") and _MAKE_ALL.allow("all")):
            return Response(GIF, media_type="image/gif", status_code=429, headers=NO_CACHE)
        path = motion.make(cache, spec)
    headers = (
        {"Cache-Control": "public, max-age=60"}
        if spec.u
        else {"Cache-Control": "public, max-age=31536000, immutable"}
    )
    return FileResponse(path, media_type="image/gif", headers=headers)


@router.get("/d.png")
def dot_picture(request: Request, settings: SettingsDep) -> Response:
    try:
        spec = dots.DotsSpec.model_validate(dict(request.query_params))
    except ValidationError:
        return Response(GIF, media_type="image/gif", status_code=422)
    cache = settings.instance_dir / "dots"
    path = cache / f"{spec.key()}.png"
    if not path.is_file():
        if not (_MAKE_PER_IP.allow(client_ip(request) or "-") and _MAKE_ALL.allow("all")):
            return Response(GIF, media_type="image/gif", status_code=429, headers=NO_CACHE)
        path = dots.make(cache, spec)
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/k.png")
def copy_icon(request: Request, settings: SettingsDep) -> Response:
    try:
        spec = copying.IconSpec.model_validate(dict(request.query_params))
    except ValidationError:
        return Response(GIF, media_type="image/gif", status_code=422)
    cache = settings.instance_dir / "copy-icon"
    path = copying.cached(cache, spec)
    if path is None:
        if not (_MAKE_PER_IP.allow(client_ip(request) or "-") and _MAKE_ALL.allow("all")):
            return Response(GIF, media_type="image/gif", status_code=429, headers=NO_CACHE)
        path = copying.make(cache, spec)
    return FileResponse(
        path,
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/k.js")
def copy_script() -> Response:
    return Response(
        copying.SCRIPT,
        media_type="text/javascript",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.get("/otp.js")
def one_time_script() -> Response:
    return Response(
        copying.ONE_TIME_SCRIPT,
        media_type="text/javascript",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.get("/otp", response_class=HTMLResponse)
def one_time_page(l: str = "en") -> HTMLResponse:  # noqa: E741
    """Copies a one-time code in the browser. The page is the same for everybody: the code stays
    in the part of the address that browsers don't send (see campaign_copy.one_time_link)."""
    tx = svc.texts(normalize(l) or DEFAULT_LANGUAGE)

    def t(key: str) -> str:
        return html.escape(tx[key], quote=True)

    form = (
        '<div id="box" hidden><div id="code" style="font-size:34px;font-weight:600;'
        "letter-spacing:4px;border:1px solid #E5E7EB;border-radius:14px;padding:18px;"
        'margin:0 0 20px"></div>'
        f'<button id="copy" type="button" data-done="{t("copy_done")}" '
        f'data-help="{t("otp_help")}">{t("copy")}</button>'
        f'<p id="said" role="status" hidden style="margin:16px 0 0">{t("otp_said")}</p></div>'
        '<script src="otp.js"></script>'
    )
    return HTMLResponse(
        _page(tx["copy_title"], tx["otp_gone"], form, "#0F172A"),
        headers={
            **NO_CACHE,
            "X-Robots-Tag": "noindex",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; "
            "style-src 'unsafe-inline'; frame-ancestors 'none'",
        },
    )


@router.get("/k", response_class=HTMLResponse)
def copy_page(c: str = "", a: str = "", l: str = "en") -> HTMLResponse:  # noqa: E741
    """Copies the promo code of an email. Only a code's own characters are shown."""
    tx = svc.texts(normalize(l) or DEFAULT_LANGUAGE)
    code = c.strip()
    if not copying.CODE.fullmatch(code):
        return HTMLResponse(_page("", tx["page_unknown"], ""), status_code=404)
    color = f"#{a}" if copying.COLOR.fullmatch(a) else "#2563EB"
    form = (
        '<div style="font-size:26px;font-weight:700;letter-spacing:3px;overflow-wrap:anywhere;'
        f'border:2px dashed {color};border-radius:12px;padding:16px;margin:0 0 20px">{code}</div>'
        f'<button id="copy" type="button" style="color:{cr._on(color)}" data-code="{code}" '
        f'data-done="{html.escape(tx["copy_done"], quote=True)}">{html.escape(tx["copy"])}</button>'
        f'<p id="said" role="status" hidden style="margin:16px 0 0">'
        f"{html.escape(tx['copy_said'])}</p>"
        '<script src="k.js"></script>'
    )
    return HTMLResponse(
        _page(tx["copy_title"], tx["copy_help"], form, color),
        headers={
            **NO_CACHE,
            "X-Robots-Tag": "noindex",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; "
            "style-src 'unsafe-inline'; frame-ancestors 'none'",
        },
    )


_ASSET_TYPES = {"png": "image/png", "gif": "image/gif", "jpg": "image/jpeg"}


@router.get("/b/{brand}/{file}")
def brand_asset(brand: str, file: str) -> Response:
    """A picture that ships with a ready-made template (a brand's logo, animated globe...)."""
    name = f"{brand}/{file}"
    if not cr.ASSET_NAME.match(name):
        return Response(status_code=404)
    path = cr.BRAND_ASSET_DIR / brand / file
    if not path.is_file():
        return Response(status_code=404)
    return FileResponse(
        path,
        media_type=_ASSET_TYPES[file.rsplit(".", 1)[1]],
        headers={"Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*"},
    )


_FONT_TYPES = {"woff2": "font/woff2", "ttf": "font/ttf"}


@router.get("/f/{file}")
def brand_font(file: str) -> Response:
    """A brand font for emails. Mail apps and the browser view fetch it from another origin,
    so it allows any (fonts need CORS)."""
    stem, _, ext = file.rpartition(".")
    if stem not in cr.BRAND_FONT_FILES or ext not in _FONT_TYPES:
        return Response(status_code=404)
    path = motion.FONT_DIR / file
    if not path.is_file():
        return Response(status_code=404)
    return FileResponse(
        path,
        media_type=_FONT_TYPES[ext],
        headers={"Cache-Control": "public, max-age=31536000", "Access-Control-Allow-Origin": "*"},
    )


@router.get("/c/{token}/{n}")
def clicked(token: str, n: int, db: DbDep, settings: SettingsDep) -> Response:
    r = svc.by_token(db, token)
    c = db.get(Campaign, r.campaign_id) if r else None
    if r is None or c is None or not 0 <= n < len(c.links or []):
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    svc.track_click(db, r, n)
    contact = db.get(CampaignContact, r.contact_id) if r.contact_id else None
    base = svc.campaign_base(db, settings, c)
    name, _, support = svc.brand(db, c.tenant_id)
    values = svc._values(c, r, contact, base, name, support, svc.brand_values(db, c.tenant_id))
    url = cr.safe_url(cr.fill(c.links[n], values, escape=False))
    if url is None or not url.startswith(("http://", "https://")):
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    return RedirectResponse(url, status_code=302, headers=NO_CACHE)


@router.get("/v/{token}", response_class=HTMLResponse)
def view(token: str, db: DbDep, settings: SettingsDep) -> HTMLResponse:
    r = svc.by_token(db, token)
    c = db.get(Campaign, r.campaign_id) if r else None
    if r is None or c is None:
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    _, page, _ = svc.recipient_page(db, c, r, svc.campaign_base(db, settings, c), tracking=False)
    return HTMLResponse(
        page,
        headers={
            **NO_CACHE,
            "Content-Security-Policy": "script-src 'none'; frame-ancestors 'none'",
        },
    )


def _page(title: str, message: str, form: str, color: str = "#2563EB") -> str:
    return f"""<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{html.escape(title)}</title>
<style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#EEF2F7;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0F172A}}
.card{{background:#fff;max-width:440px;margin:24px;padding:36px 32px;border-radius:18px;
box-shadow:0 20px 50px -20px rgba(15,23,42,.25);text-align:center}}
h1{{font-size:20px;margin:0 0 12px}} p{{color:#475569;line-height:1.55;margin:0 0 20px}}
button{{background:{color};color:#fff;border:0;border-radius:999px;padding:12px 26px;font-size:15px;
font-weight:700;cursor:pointer}} .link{{background:none;color:{color};padding:6px;font-weight:600}}
textarea{{width:100%;box-sizing:border-box;border:1px solid #CBD5E1;border-radius:10px;padding:10px;
font:inherit;margin:0 0 16px;min-height:70px}}</style></head>
<body><div class="card">{f"<h1>{html.escape(title)}</h1>" if title else ""}<p>{html.escape(message)}</p>{form}</div></body></html>"""


def _context(
    db: DbDep, token: str
) -> tuple[CampaignRecipient, Campaign, dict[str, str], str, str] | None:
    r = svc.by_token(db, token)
    c = db.get(Campaign, r.campaign_id) if r else None
    if r is None or c is None:
        return None
    from app.models import Branding

    b = db.get(Branding, c.tenant_id)
    name, _, _ = svc.brand(db, c.tenant_id)
    return (
        r,
        c,
        svc.texts(svc.language_of(db, c.tenant_id)),
        name,
        (b.primary_color if b else "#2563EB"),
    )


@router.get("/u/{token}", response_class=HTMLResponse)
def unsubscribe_page(token: str, db: DbDep) -> HTMLResponse:
    ctx = _context(db, token)
    if ctx is None:
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    r, c, tx, name, color = ctx
    if r.unsubscribed_at is not None or _gone(db, c, r):
        return HTMLResponse(_done(token, tx, name, r.email, color), headers=NO_CACHE)
    form = (
        f'<form method="post" action="{html.escape(token)}"><textarea name="reason" maxlength="300"'
        f' placeholder="{html.escape(tx["page_reason"])}"></textarea>'
        f'<button type="submit">{html.escape(tx["page_button"])}</button></form>'
    )
    msg = tx["page_question"].format(sender=name, email=r.email)
    return HTMLResponse(_page(tx["page_title"], msg, form, color), headers=NO_CACHE)


def _gone(db: DbDep, c: Campaign, r: CampaignRecipient) -> bool:
    from sqlalchemy import select

    return (
        db.scalar(
            select(CampaignUnsubscribe.id).where(
                CampaignUnsubscribe.tenant_id == c.tenant_id,
                CampaignUnsubscribe.email == r.email,
            )
        )
        is not None
    )


def _done(token: str, tx: dict[str, str], name: str, email: str, color: str) -> str:
    again = (
        f'<form method="post" action="{html.escape(token)}/again">'
        f'<button class="link" type="submit">{html.escape(tx["page_again"])}</button></form>'
    )
    return _page(tx["page_title"], tx["page_done"].format(sender=name, email=email), again, color)


@router.post("/u/{token}", response_class=HTMLResponse)
async def unsubscribe(token: str, request: Request, db: DbDep) -> HTMLResponse:
    ctx = _context(db, token)
    if ctx is None:
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    r, c, tx, name, color = ctx
    form = await request.form()
    one_click = form.get("List-Unsubscribe") == "One-Click"
    reason = str(form.get("reason") or "").strip()[:300] or None
    if r.unsubscribed_at is None:
        r.unsubscribed_at = utcnow()
        db.add(CampaignEvent(campaign_id=c.id, recipient_id=r.id, kind="unsub"))
    svc.unsubscribe(
        db,
        sender=c.tenant_id,
        email=r.email,
        via="one_click" if one_click else "link",
        reason=reason,
        campaign_id=c.id,
    )
    return HTMLResponse(_done(token, tx, name, r.email, color), headers=NO_CACHE)


@router.post("/u/{token}/again", response_class=HTMLResponse)
def subscribe_again(token: str, db: DbDep) -> HTMLResponse:
    ctx = _context(db, token)
    if ctx is None:
        return HTMLResponse(_page("", svc.texts("en")["page_unknown"], ""), status_code=404)
    r, c, tx, name, color = ctx
    svc.resubscribe(db, sender=c.tenant_id, email=r.email)
    r.unsubscribed_at = None
    return HTMLResponse(
        _page(tx["page_title"], tx["page_resubscribed"].format(sender=name), "", color),
        headers=NO_CACHE,
    )
