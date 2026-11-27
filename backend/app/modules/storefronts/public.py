"""The customer side of the shops: the Store API and the template's pages.

Store API (`/store-api/v1/stores/<short name>/...`), public and read-only for now:

- `GET  /stores/{slug}`                      the shop's name, look, currency and texts
- `GET  /stores/{slug}/destinations`         countries on sale, plans and lowest price each
- `GET  /stores/{slug}/destinations/{iso2}`  a country's plans (its own first, then regional
                                             and global ones that cover it), cheapest first
- `GET  /stores/{slug}/catalogues`           every catalogue on sale with its plans
- `GET  /stores/{slug}/plans/{plan_id}`      one plan and the countries it covers
- `POST /stores/{slug}/quote`                a promo code (or the best automatic offer) on a plan
- `GET  /domain-check?domain=`               200 when the domain is a shop's (for automatic
                                             certificates, e.g. Caddy's on-demand TLS "ask")

A closed shop answers only with `?preview=<token>` from a preview link. Calls carry no cookies
and are open to any origin (CORS *), so a template can live anywhere.

The template's pages are served at `/s/<short name>/` on the platform's address, and on the
storefront server for shop domains (`/_storefront/...`, picked by Host; see frontend/nginx.conf).
On the platform's address the page runs sandboxed (CSP `sandbox`), so a template can never act
with an admin's session there.
"""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, SettingsDep
from app.models import Branding
from app.services import promotions as promos
from app.services import storefront_templates as tpl
from app.services import storefronts as svc
from app.services.media import media_path

STORE_API = "/store-api/v1"
router = APIRouter(tags=["store"])

PAGE_SANDBOX = (
    "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
)
FILE_SANDBOX = "sandbox"
Preview = Query(default=None, max_length=400)


class StoreQuoteIn(BaseModel):
    plan_id: str = Field(max_length=36)
    code: str | None = Field(default=None, max_length=60)


def _limit(request: Request, bucket: str = "store") -> None:
    ip = request.client.host if request.client else "-"
    limiter = (
        request.app.state.store_quote_limiter
        if bucket == "quote"
        else request.app.state.store_limiter
    )
    if not limiter.allow(ip):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")


def _api_base(slug: str) -> str:
    return f"{STORE_API}/stores/{slug}"


def _shop(
    request: Request, db: Session, settings: Settings, slug: str, preview: str | None
) -> svc.Shop:
    _limit(request)
    shop = svc.by_slug(db, slug)
    if shop is None or not svc.visible(db, settings, shop, preview):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return shop


# ---------------------------------------------------------------- Store API


@router.get(f"{STORE_API}/domain-check")
def domain_check(request: Request, db: DbDep, settings: SettingsDep,
                 domain: str = Query(max_length=253)) -> dict[str, bool]:  # fmt: skip
    _limit(request)
    shop = svc.by_host(db, settings, domain)
    if shop is None or not shop.storefront.version_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return {"ok": True}


@router.get(f"{STORE_API}/stores/{{slug}}")
def store(slug: str, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    return svc.store_info(db, settings, shop, _api_base(shop.tenant.slug))


@router.get(f"{STORE_API}/stores/{{slug}}/destinations")
def destinations(slug: str, request: Request, db: DbDep, settings: SettingsDep,
                 preview: str | None = Preview) -> list[dict[str, Any]]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    return svc.destinations(svc.Shelf.load(db, shop.tenant.id))


@router.get(f"{STORE_API}/stores/{{slug}}/destinations/{{iso2}}")
def country(slug: str, iso2: str, request: Request, db: DbDep, settings: SettingsDep,
            preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id)
    code = iso2.strip().upper()[:2]
    offers = shelf.for_country(code)
    if not offers:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return {
        "country": svc.country_out(shelf.countries.get(code), code),
        "currency": shelf.currency,
        "plans": [svc.plan_out(o, shelf.currency) for o in offers],
    }


@router.get(f"{STORE_API}/stores/{{slug}}/catalogues")
def catalogues(slug: str, request: Request, db: DbDep, settings: SettingsDep,
               preview: str | None = Preview) -> list[dict[str, Any]]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id)
    return [svc.catalogue_out(c, shelf) for c in shelf.catalogues]


@router.get(f"{STORE_API}/stores/{{slug}}/plans/{{plan_id}}")
def plan(slug: str, plan_id: str, request: Request, db: DbDep, settings: SettingsDep,
         preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    shop = _shop(request, db, settings, slug, preview)
    shelf = svc.Shelf.load(db, shop.tenant.id)
    o = shelf.offer(plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    out = svc.plan_out(o, shelf.currency)
    out["coverage"] = [
        svc.country_out(shelf.countries.get(i), i) for i in o.catalogue.countries or []
    ]
    return out


@router.post(f"{STORE_API}/stores/{{slug}}/quote")
def quote(slug: str, body: StoreQuoteIn, request: Request, db: DbDep, settings: SettingsDep,
          preview: str | None = Preview) -> dict[str, Any]:  # fmt: skip
    """What a plan costs with a promo code, or with the best automatic offer when no code."""
    shop = _shop(request, db, settings, slug, preview)
    _limit(request, "quote")
    shelf = svc.Shelf.load(db, shop.tenant.id)
    o = shelf.offer(body.plan_id)
    if o is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    q = promos.quote(db, shop.tenant.id, body.code, o.bundle.id)
    price = svc.money(o.bundle.price)
    if not q.ok or q.item is None:
        return {
            "ok": False, "reason": q.reason, "message": promos.REASONS.get(q.reason or "", None),
            "price": price, "discount": 0.0, "final": price, "currency": shelf.currency,
            "promotion": None,
        }  # fmt: skip
    return {
        "ok": True, "reason": None, "message": None, "price": price,
        "discount": svc.money(q.item.discount), "final": svc.money(q.item.final),
        "extra_data_mb": float(q.item.extra_mb), "currency": shelf.currency,
        "promotion": (
            {"name": q.promotion.name, "badge": q.promotion.badge} if q.promotion else None
        ),
    }  # fmt: skip


@router.get(f"{STORE_API}/stores/{{slug}}/logo", include_in_schema=False)
@router.get(f"{STORE_API}/stores/{{slug}}/favicon", include_in_schema=False)
def logo(slug: str, request: Request, db: DbDep, settings: SettingsDep) -> FileResponse:
    _limit(request)
    shop = svc.by_slug(db, slug)
    if shop is None or not shop.storefront.version_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    b = db.get(Branding, shop.tenant.id)
    if request.url.path.endswith("/favicon"):
        name = svc.shop_favicon(shop.storefront, b)
    else:
        name = svc.shop_logo(shop.storefront, shop.tenant, b)
    path = media_path(settings, name) if name else None
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return FileResponse(path, headers={"Cache-Control": "public, max-age=300"})


# ---------------------------------------------------------------- the template's pages


NOT_OPEN = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Shop not found</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;
margin:0;background:#f8fafc;color:#0f172a}main{text-align:center;padding:24px}
h1{font-size:22px;margin:0 0 8px}p{color:#475569;margin:0}</style></head>
<body><main><h1>This shop isn't open</h1><p>Check the address, or come back soon.</p></main>
</body></html>"""


def _serve(request: Request, db: Session, settings: Settings, shop: svc.Shop | None, path: str,
           *, sandboxed: bool) -> Response:  # fmt: skip
    headers = {"Referrer-Policy": "strict-origin-when-cross-origin"}
    v = shop.storefront.version if shop else None
    if shop is None or v is None:
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    rel = path.strip("/")
    m = tpl.manifest_of(v)
    if rel and rel != m.entry:
        f = tpl.file_path(settings, v, rel)
        if f is not None:
            if sandboxed:
                headers["Content-Security-Policy"] = FILE_SANDBOX
                # The sandboxed page has an opaque origin ("null"), and module scripts,
                # stylesheets and fonts are fetched with CORS. The template's files hold no
                # shop data, so anyone may read them.
                headers["Access-Control-Allow-Origin"] = "*"
            headers["Cache-Control"] = "public, max-age=3600"
            return FileResponse(f, media_type=tpl.content_type(f), headers=headers)
        if PurePosixPath(rel).suffix:  # a missing file, not a page of the shop
            return Response("Not found", status_code=404, media_type="text/plain", headers=headers)
    preview = request.query_params.get("preview")
    if not svc.visible(db, settings, shop, preview):
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    entry = tpl.file_path(settings, v, m.entry)
    if entry is None:
        return HTMLResponse(NOT_OPEN, status_code=404, headers=headers)
    base = _api_base(shop.tenant.slug)
    info = svc.store_info(db, settings, shop, base)
    ok_preview = preview if preview and not svc.is_open(db, shop) else None
    html = svc.inject(entry.read_text("utf-8"), svc.config_script(info, base, ok_preview))
    headers["Cache-Control"] = "no-store"
    if sandboxed:
        headers["Content-Security-Policy"] = PAGE_SANDBOX
    return HTMLResponse(html, headers=headers)


@router.get("/s/{slug}", include_in_schema=False)
def shop_root(slug: str, request: Request) -> RedirectResponse:
    q = request.url.query
    return RedirectResponse(f"/s/{slug}/" + (f"?{q}" if q else ""), status_code=307)


@router.get("/s/{slug}/{path:path}", include_in_schema=False)
def shop_by_path(
    slug: str, path: str, request: Request, db: DbDep, settings: SettingsDep
) -> Response:
    _limit(request)
    return _serve(request, db, settings, svc.by_slug(db, slug), path, sandboxed=True)


@router.get("/_storefront/{path:path}", include_in_schema=False)
def shop_by_host(path: str, request: Request, db: DbDep, settings: SettingsDep) -> Response:
    """Shops on their own domain or a STORE_DOMAIN sub-domain (the storefront server sends every
    request here, keeping the Host)."""
    _limit(request)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    return _serve(request, db, settings, svc.by_host(db, settings, host), path, sandboxed=False)
