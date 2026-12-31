"""The page behind the QR code of a promotional eSIM (no sign-in: the random link is the key).

GET shows the gift and a button; the button (POST) shows the activation code, so a link scanner
or a preview that only opens the address uses nothing up. The code is shown as long as the eSIM
is out on the promotion: not after its end, once it is taken back, or once it is in use.
The page is plain HTML without scripts, in English or Spanish by the phone's language.
"""

from __future__ import annotations

import html
import io
import re
from datetime import datetime
from typing import Any
from urllib.parse import quote

import segno
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from app.core.deps import DbDep, SettingsDep
from app.models import Branding, PromoEsimBatch, SimCard, Tenant
from app.services import promo_esims as svc
from app.services.fulfilment import esim_values
from app.services.media import media_url

router = APIRouter(prefix="/claim", tags=["promo eSIMs"], include_in_schema=False)

HEADERS = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline';"
    " img-src 'self' https: data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
}
ANDROID = "https://esimsetup.android.com/esim_qrcode_provisioning?carddata="
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")

TEXT: dict[str, dict[str, str]] = {
    "en": {
        "gift": "A gift from {brand}",
        "title": "Your free eSIM",
        "days": "{n} days from the first use",
        "day": "1 day from the first use",
        "until": "Use it before the end of {date}",
        "need": "You need a phone that supports eSIM and an internet connection.",
        "get": "Get my eSIM",
        "one": "This code is for one phone only.",
        "ready": "Your eSIM is ready",
        "iphone": "Install on this iPhone",
        "android": "Install on this Android phone",
        "other": "Or scan this with the phone that will use it",
        "manual": "Or type it in",
        "code": "Activation code",
        "after": "Then turn on data roaming for this eSIM. Keep it installed: it can't be"
        " installed twice.",
        "used_t": "This eSIM is already in use",
        "used": "The QR code was used to set up an eSIM. It works only once.",
        "ended_t": "This offer has ended",
        "ended": "The time to use this eSIM is over. Please ask {brand} if there is a new offer.",
        "none_t": "We can't find this eSIM",
        "none": "Check that you scanned the whole QR code.",
        "by": "eSIM by {partner}",
        "help": "Need help? {email}",
    },
    "es": {
        "gift": "Un regalo de {brand}",
        "title": "Tu eSIM gratis",
        "days": "{n} días desde el primer uso",
        "day": "1 día desde el primer uso",
        "until": "Úsala antes de que termine el {date}",
        "need": "Necesitas un teléfono compatible con eSIM y conexión a internet.",
        "get": "Obtener mi eSIM",
        "one": "Este código es para un solo teléfono.",
        "ready": "Tu eSIM está lista",
        "iphone": "Instalar en este iPhone",
        "android": "Instalar en este teléfono Android",
        "other": "O escanea esto con el teléfono que la usará",
        "manual": "O escribe los datos",
        "code": "Código de activación",
        "after": "Después activa la itinerancia de datos para esta eSIM. No la borres: no se"
        " puede instalar dos veces.",
        "used_t": "Esta eSIM ya está en uso",
        "used": "El código QR ya se usó para configurar una eSIM. Solo funciona una vez.",
        "ended_t": "Esta oferta ha terminado",
        "ended": "El plazo para usar esta eSIM terminó. Pregunta a {brand} si hay otra oferta.",
        "none_t": "No encontramos esta eSIM",
        "none": "Comprueba que escaneaste el código QR completo.",
        "by": "eSIM de {partner}",
        "help": "¿Necesitas ayuda? {email}",
    },
}

CSS = """
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:#f1f5f9;color:#0f172a;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;
place-items:center;padding:20px}
main{width:100%;max-width:420px;background:#fff;border-radius:24px;overflow:hidden;
box-shadow:0 20px 50px -20px rgba(15,23,42,.35)}
header{background:var(--c);color:#fff;padding:28px 24px;text-align:center}
.logo{display:inline-block;background:#fff;border-radius:12px;padding:8px 12px;margin-bottom:16px}
.logo img{display:block;height:28px;max-width:180px}.gift{margin:0;opacity:.9;font-size:14px}
h1{margin:4px 0 0;font-size:26px;line-height:1.2}
section{padding:24px;text-align:center}.plan{font-size:20px;font-weight:700;margin:0}
.muted{color:#64748b;font-size:14px;margin:6px 0 0}.box{background:#f8fafc;border-radius:16px;
padding:18px;margin-bottom:18px}
.btn{display:block;width:100%;border:0;border-radius:14px;background:var(--c);color:#fff;
font:600 17px system-ui,sans-serif;padding:15px;margin-top:12px;text-decoration:none;cursor:pointer}
.btn.alt{background:#0f172a}.qr{width:220px;height:220px;margin:8px auto 0;display:block}
dl{margin:8px 0 0;text-align:left;font-size:13px}dt{color:#64748b}dd{margin:0 0 8px;
font-family:ui-monospace,monospace;word-break:break-all;user-select:all;-webkit-user-select:all}
h2{font-size:14px;margin:22px 0 0;color:#475569;font-weight:600}
footer{padding:0 24px 22px;text-align:center;color:#94a3b8;font-size:12px}
"""


def _lang(request: Request) -> str:
    first = (request.headers.get("accept-language") or "").strip().lower()
    return "es" if first.startswith("es") else "en"


def _day(d: datetime, lang: str) -> str:
    return d.strftime("%d/%m/%Y") if lang == "es" else f"{d.day} {d.strftime('%B %Y')}"


def _page(db: DbDep, request: Request, *, title: str, body: str, batch: PromoEsimBatch | None,
          code: int = 200) -> HTMLResponse:  # fmt: skip
    lang = _lang(request)
    t = TEXT[lang]
    esc = html.escape
    color, head, foot = "#2563EB", "", ""
    if batch is not None:
        owner = db.get(Tenant, batch.tenant_id)
        brand = db.get(Branding, batch.tenant_id)
        partner = (brand.platform_name if brand else None) or (owner.name if owner else "")
        if brand and COLOR.fullmatch(brand.primary_color or ""):
            color = brand.primary_color
        logo = media_url(brand.logo_file if brand and brand.logo_file
                         else owner.logo_file if owner else None)  # fmt: skip
        if logo:
            head = f'<div class="logo"><img src="{esc(logo)}" alt="{esc(partner)}"></div>'
        head += f'<p class="gift">{esc(t["gift"].format(brand=batch.brand_name))}</p>'
        foot = esc(t["by"].format(partner=partner))
        if brand and brand.support_email:
            foot += "<br>" + esc(t["help"].format(email=brand.support_email))
    page = (
        f'<!doctype html><html lang="{lang}"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{esc(title)}</title><style>:root{{--c:{color}}}{CSS}</style></head><body><main>"
        f"<header>{head}<h1>{esc(title)}</h1></header><section>{body}</section>"
        f"<footer>{foot}</footer></main></body></html>"
    )
    return HTMLResponse(page, status_code=code, headers=HEADERS)


def _message(db: DbDep, request: Request, key: str, batch: PromoEsimBatch | None,
             code: int) -> HTMLResponse:  # fmt: skip
    t = TEXT[_lang(request)]
    text = t[key].format(brand=batch.brand_name if batch else "")
    return _page(db, request, title=t[f"{key}_t"], body=f"<p>{html.escape(text)}</p>",
                 batch=batch, code=code)  # fmt: skip


def _found(db: DbDep, request: Request, token: str) -> Any:
    """(row, batch) for an eSIM still out, else the page that says why not."""
    got = svc.by_token(db, token)
    if got is None:
        return _message(db, request, "none", None, 404)
    row, batch = got
    st = svc.state(row, batch)
    if st == "activated":
        return _message(db, request, "used", batch, 410)
    if st in ("expired", "returned"):
        return _message(db, request, "ended", batch, 410)
    return got


@router.get("/{token}")
def claim(token: str, request: Request, db: DbDep, settings: SettingsDep) -> Response:
    got = _found(db, request, token)
    if isinstance(got, Response):
        return got
    row, batch = got
    lang = _lang(request)
    t = TEXT[lang]
    esc = html.escape
    n = batch.validity_days
    plan = (
        f'<div class="box"><p class="plan">{esc(batch.plan_name)}</p><p class="muted">'
        f"{esc(t['day'] if n == 1 else t['days'].format(n=n))}<br>"
        f"{esc(t['until'].format(date=_day(batch.expires_at, lang)))}</p></div>"
    )
    if row.opened_at is None:
        body = (
            f'{plan}<p class="muted">{esc(t["need"])}</p>'
            f'<form method="post" action="/store-api/v1/claim/{quote(row.token)}">'
            f'<button class="btn">{esc(t["get"])}</button></form>'
            f'<p class="muted">{esc(t["one"])}</p>'
        )
        return _page(db, request, title=t["title"], body=body, batch=batch)
    sim = db.get(SimCard, row.sim_id)
    v = esim_values(settings, sim) if sim is not None else {}
    code = v.get("activation_code") or ""
    if not code:
        return _message(db, request, "none", batch, 404)
    pic = io.BytesIO()
    segno.make(code, error="m").save(pic, kind="svg", scale=4, border=2, xmldecl=False)
    svg = "data:image/svg+xml;utf8," + quote(pic.getvalue().decode())
    ua = (request.headers.get("user-agent") or "").lower()
    iphone = f'<a class="btn" href="{esc(v["install_url"])}">{esc(t["iphone"])}</a>'
    android = (
        f'<a class="btn alt" href="{esc(ANDROID + quote(code, safe=":$"))}">'
        f"{esc(t['android'])}</a>"
    )
    links = iphone if "iphone" in ua else android if "android" in ua else iphone + android
    body = (
        f'{plan}{links}<h2>{esc(t["other"])}</h2><img class="qr" src="{svg}" alt="QR">'
        f"<h2>{esc(t['manual'])}</h2><dl><dt>SM-DP+</dt><dd>{esc(v['smdp_address'])}</dd>"
        f"<dt>{esc(t['code'])}</dt><dd>{esc(v['matching_id'])}</dd></dl>"
        f'<p class="muted">{esc(t["after"])}</p>'
    )
    return _page(db, request, title=t["ready"], body=body, batch=batch)


@router.post("/{token}")
def open_code(token: str, request: Request, db: DbDep) -> Response:
    got = _found(db, request, token)
    if isinstance(got, Response):
        return got
    svc.open_code(db, *got)
    db.commit()
    return RedirectResponse(f"/store-api/v1/claim/{quote(token)}", status_code=303, headers=HEADERS)
