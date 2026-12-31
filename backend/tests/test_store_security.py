"""The public side of the shops: who may call the Store API, what a shop's domain serves, the
security headers of its pages, and which addresses need no sign-in at all."""

from __future__ import annotations

import uuid
from datetime import timedelta
from typing import Any

import pytest
from fastapi.routing import APIRoute
from sqlalchemy import select

from app.core.ratelimit import RateLimiter
from app.main import create_app
from app.models import Customer, CustomerSession, Storefront
from app.models.base import utcnow
from app.services import customer_auth, storefronts
from app.services.payments import PaymentError
from tests.conftest import Session, make_settings
from tests.test_customers import _shop
from tests.test_payments import stripe  # noqa: F401
from tests.test_storefronts import PARTNERS, STORE, _shop_partner, make_zip, upload

DOMAIN = "shop.secure.example"


def _open_shop(admin: Session) -> str:
    """An open shop on its own domain; its short name."""
    pid, _ = _shop_partner(admin)
    tid = upload(admin, make_zip()).json()["id"]
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    r = admin.put(
        f"/api/v1/storefronts/{pid}", json={"template_id": tid, "domain": DOMAIN, "settings": {}}
    )
    assert r.status_code == 200, r.text
    r = admin.post(f"/api/v1/storefronts/{pid}/status", json={"enabled": True})
    assert r.status_code == 200 and r.json()["open"], r.text
    return str(admin.get(f"/api/v1/tenants/{pid}").json()["slug"])


def test_other_websites_cannot_call_the_store_api(admin: Session) -> None:
    slug = _open_shop(admin)
    c = admin.client
    url = f"{STORE}/stores/{slug}"
    bad = {"origin": "https://evil.example"}
    r = c.get(url, headers=bad)
    assert r.status_code == 403 and r.json() == {"detail": "origin_not_allowed"}
    assert "access-control-allow-origin" not in r.headers
    assert c.options(f"{url}/checkout", headers=bad).status_code == 403
    assert c.post(f"{url}/quote", json={"plan_id": "x"}, headers=bad).status_code == 403
    # Look-alikes of the shop's own address.
    for o in (f"https://{DOMAIN}.evil.example", f"https://x{DOMAIN}", "https://", "file://"):
        assert c.get(url, headers={"origin": o, "host": DOMAIN}).status_code == 403, o
    # The shop's own pages: its domain, and the sandboxed page on the platform's address.
    assert c.get(url, headers={"origin": f"https://{DOMAIN}", "host": DOMAIN}).status_code == 200
    assert c.get(url, headers={"origin": "null"}).status_code == 200
    assert c.get(url).status_code == 200
    # A website the platform's owner allowed.
    app: Any = c.app
    app.state.settings = app.state.settings.model_copy(
        update={"store_allowed_origins": ["https://evil.example"]}
    )
    r = c.get(url, headers=bad)
    assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "*"
    # Payment events come from the provider's servers: no page may read the answer.
    r = c.post(f"{STORE}/payments/webhooks/stripe/none", content=b"{}")
    assert r.status_code == 404 and "access-control-allow-origin" not in r.headers


def test_a_shop_domain_never_serves_the_admin_api(admin: Session) -> None:
    _open_shop(admin)
    c = admin.client
    shop = {"host": DOMAIN}
    for path in ("/api/v1/health", "/api/v1/auth/me", "/api/v1/branding/public",
                 "/api/v1/setup/status", "/partner-api/v1/ping"):  # fmt: skip
        assert c.get(path, headers=shop).status_code == 404, path
    r = c.post("/api/v1/auth/login", json={"email": "a@b.co", "password": "x"}, headers=shop)
    assert r.status_code == 404
    app: Any = c.app
    with app.state.database.session() as db:
        assert storefronts.own_domains(db) == [DOMAIN]  # the ones that get a certificate
    # Pictures and links in emails keep working there, and the platform's own address too.
    assert c.get("/api/v1/c/o/unknown.gif", headers=shop).status_code == 200
    assert c.get("/api/v1/e/o/unknown.gif", headers=shop).status_code == 200
    assert c.get("/api/v1/health").status_code == 200
    # Which shop a page is for comes from the address itself, not a header anyone can add.
    r = c.get("/_storefront/", headers={"host": "testserver", "x-forwarded-host": DOMAIN})
    assert r.status_code == 421


def test_security_headers(admin: Session) -> None:
    slug = _open_shop(admin)
    c = admin.client
    for page in (c.get(f"/s/{slug}/"), c.get("/_storefront/", headers={"host": DOMAIN})):
        assert page.status_code == 200, page.text
        csp = page.headers["content-security-policy"]
        rules = {r.split()[0]: set(r.split()[1:]) for r in csp.split("; ")}
        for rule in ("script-src", "base-uri", "form-action", "connect-src"):
            assert "'self'" in rules[rule] and rules[rule] <= {"'self'", "http://testserver"}, csp
        assert "object-src 'none'" in csp and "frame-ancestors 'none'" in csp
        assert page.headers["x-frame-options"] == "DENY"
        assert page.headers["x-content-type-options"] == "nosniff"
        assert "camera=()" in page.headers["permissions-policy"]
        assert "strict-transport-security" not in page.headers  # plain http
    # Safari matches 'self' with nothing on a sandboxed page: its address is written out too.
    csp = c.get(f"/s/{slug}/").headers["content-security-policy"]
    for rule in ("connect-src", "form-action", "script-src"):
        assert f"{rule} 'self' http://testserver;" in csp, csp
    odd = c.get(f"/s/{slug}/", headers={"host": "x;script-src *"})
    assert "script-src *" not in odd.headers.get("content-security-policy", "")
    api = c.get(f"{STORE}/stores/{slug}")
    assert api.headers["content-security-policy"].startswith("default-src 'none'")
    admin_api = c.get("/api/v1/health").headers  # nginx leaves these to the API
    assert admin_api["content-security-policy"].startswith("default-src 'none'")
    assert admin_api["x-frame-options"] == "DENY" and "permissions-policy" in admin_api
    from fastapi.testclient import TestClient

    https = TestClient(c.app, base_url="https://testserver")
    for path in (f"/s/{slug}/", "/api/v1/health"):
        assert "max-age" in https.get(path).headers["strict-transport-security"]


def test_payment_provider_errors_stay_private(
    admin: Session,
    stripe: Any,  # noqa: F811
    monkeypatch: Any,
) -> None:
    shop = _shop(admin)
    c = admin.client
    iso = c.get(f"{STORE}/stores/{shop['slug']}/destinations").json()[0]["code"]
    plan = c.get(f"{STORE}/stores/{shop['slug']}/destinations/{iso}").json()["plans"][0]

    def refuse(*a: Any, **kw: Any) -> None:
        raise PaymentError("No such account: acct_1SECRET")

    monkeypatch.setattr("app.services.payments.start_checkout", refuse)
    r = c.post(f"{STORE}/stores/{shop['slug']}/checkout",
               json={"plan_id": plan["id"], "email": "a@example.com"})  # fmt: skip
    assert r.status_code == 502 and "acct_1SECRET" not in r.text
    assert "try again" in r.json()["detail"][0]


def test_customer_sessions_end_when_unused(admin: Session) -> None:
    _open_shop(admin)
    app: Any = admin.client.app
    with app.state.database.session() as db:
        tid = db.scalar(select(Storefront.tenant_id).where(Storefront.domain == DOMAIN))
        me = Customer(tenant_id=tid, email="idle@example.com", extra={})
        db.add(me)
        db.flush()
        token = customer_auth._new_session(db, me, tid, None, None)
        assert customer_auth.current(db, tid, token) is me
        s = db.scalar(select(CustomerSession).where(CustomerSession.customer_id == me.id))
        s.last_seen_at = utcnow() - timedelta(days=customer_auth.IDLE_DAYS, minutes=1)
        db.flush()
        assert customer_auth.current(db, tid, token) is None


def test_a_refresh_keeps_the_customer_signed_in(
    admin: Session,
    stripe: Any,  # noqa: F811
) -> None:
    """Sandboxed shop pages have no storage: a cookie for the shop's pages remembers them."""
    shop = _shop(admin)
    slug = shop["slug"]
    app: Any = admin.client.app
    from fastapi.testclient import TestClient

    with app.state.database.session() as db:
        sf = db.scalar(select(Storefront).where(Storefront.tenant_id == uuid.UUID(shop["pid"])))
        assert sf is not None
        sf.domain = DOMAIN
        tid = sf.tenant_id
        me = Customer(tenant_id=tid, email="stay@example.com", extra={})
        db.add(me)
        db.flush()
        token = customer_auth._new_session(db, me, tid, None, None)
        db.commit()
    c = TestClient(app)
    page, keep = f"/s/{slug}/", f"/s/{slug}/signed-in"
    null = {"origin": "null"}
    assert "kk-signed-in" not in c.get(page).text
    # Another website can't sign a visitor in, and a made-up session is not kept.
    evil = {"origin": "https://evil.example"}
    assert c.post(keep, data={"token": token}, headers=evil).status_code == 403
    assert c.post(keep, data={"token": "made-up"}, headers=null).status_code == 204
    assert "kk-signed-in" not in c.get(page).text

    r = c.post(keep, data={"token": token}, headers=null)
    assert r.status_code == 204
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and f"path=/s/{slug}/;" in cookie
    r = c.get(page)
    assert f'<meta name="kk-signed-in" content="{token}"' in r.text
    assert r.headers["cache-control"] == "no-store"
    # The Store API takes no cookie; the shop's own domain has storage and needs none.
    assert c.get(f"{STORE}/stores/{slug}/account").status_code == 401
    own = c.get("/_storefront/", headers={"host": DOMAIN, "cookie": f"kk_shop_session={token}"})
    assert own.status_code == 200 and "kk-signed-in" not in own.text

    # Signed out: forgotten at once, and the old session is no use even if the cookie stayed.
    auth = {"authorization": f"Bearer {token}"}
    assert c.post(f"{STORE}/stores/{slug}/account/sign-out", headers=auth).status_code < 300
    assert "kk-signed-in" not in c.get(page).text
    c.post(keep, data={"token": ""}, headers=null)
    assert "kk_shop_session" not in c.cookies


def test_rate_limiter_forgets_old_callers() -> None:
    limiter = RateLimiter(2, window_seconds=0.01)
    for i in range(500):
        limiter.allow(f"ip-{i}")
    import time

    time.sleep(0.03)
    assert limiter.allow("new")
    assert len(limiter._hits) == 1


# Every address that answers without an admin sign-in or an API key. A new one must be added
# here on purpose, after checking that it may be public.
PUBLIC = {
    "/api/v1/setup/status", "/api/v1/setup/database/test", "/api/v1/setup/database/save",
    "/api/v1/auth/login", "/api/v1/auth/login/methods", "/api/v1/auth/login/code/send",
    "/api/v1/auth/login/code", "/api/v1/auth/captcha", "/api/v1/auth/lock/check",
    "/api/v1/auth/lock", "/api/v1/branding/public", "/api/v1/health", "/api/v1/media/{name}",
    "/api/v1/license/check", "/api/v1/license/redeem", "/api/v1/system/database/job",
    "/s/{slug}", "/s/{slug}/signed-in", "/s/{slug}/{path:path}", "/_storefront/{path:path}",
    "/api/v1/branding/public/social",  # only the platform's own page links, for the website
    "/store-api/b2c/v1/test-pay/{order_id}",  # the pretend payment page: needs the order's key
}  # fmt: skip
PUBLIC_UNDER = ("/api/v1/c/", "/api/v1/e/", "/store-api/v1/")
SIGNED_IN = {
    "get_session_context", "get_current", "get_partner", "get_b2c", "require.<locals>.checker",
    "require_any.<locals>.checker", "require_scope.<locals>.checker",
}  # fmt: skip


def _routes(routes: Any, prefix: str = "") -> Any:
    for r in routes:
        if hasattr(r, "original_router"):
            yield from _routes(r.original_router.routes, prefix + r.include_context.prefix)
        elif isinstance(r, APIRoute):
            yield prefix + r.path, r


def _calls(dependant: Any) -> set[str]:
    out: set[str] = set()
    for d in dependant.dependencies:
        out |= {getattr(d.call, "__qualname__", "")} | _calls(d)
    return out


def test_no_address_is_public_by_accident(tmp_path: Any) -> None:
    app = create_app(make_settings(tmp_path, with_db=False, app_env="production"))
    assert app.openapi_url is None and app.docs_url is None
    found = list(_routes(app.routes))
    assert len(found) > 600
    public = {p for p, r in found if not _calls(r.dependant) & SIGNED_IN}
    extra = {p for p in public - PUBLIC if not p.startswith(PUBLIC_UNDER)}
    assert not extra, f"No sign-in needed: {sorted(extra)}"


@pytest.mark.parametrize("path", ["/openapi.json", "/docs"])
def test_api_description_is_not_published(tmp_path: Any, path: str) -> None:
    app = create_app(make_settings(tmp_path, with_db=False, app_env="production"))
    from fastapi.testclient import TestClient

    r = TestClient(app).get(path)
    assert r.status_code == 404
    # A server whose .env was copied from a computer still doesn't show it.
    dev = make_settings(tmp_path, with_db=False, app_env="development")
    assert create_app(dev).docs_url == "/docs"
    live = dev.model_copy(update={"public_base_url": "https://bss.example.com"})
    app = create_app(live)
    assert app.openapi_url is None and app.docs_url is None
