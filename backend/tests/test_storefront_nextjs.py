"""Next.js front end for a shop: the choice on the shop, the API passing its pages (and the Next.js
server's files) to the Next.js storefront server, and falling back when that server is away."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.core.ratelimit import RateLimiter
from app.services import storefront_next as nxt
from tests.conftest import Session
from tests.test_storefronts import API, PARTNERS, STORE, _shop_partner, make_zip, upload

SECRET = "next-secret-0123456789"


class FakeNext:
    """Stands in for the Next.js server: records what it was asked, answers with a page."""

    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []
        self.down = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError("refused", request=request)
        self.calls.append(request)
        path = request.url.path
        if path == "/api/health":
            return httpx.Response(200, json={"ok": True})
        if path.startswith(("/_next/static/", "/theme/")):
            return httpx.Response(200, text="console.log(1)", headers={
                "content-type": "application/javascript",
                "cache-control": "public, max-age=31536000, immutable",
            })  # fmt: skip
        if path == "/old":
            return httpx.Response(308, headers={"location": "/esim/india"})
        status = 404 if path == "/nope" else 200
        html = (
            f"<!doctype html><html><head><title>Next {path}</title></head><body>SSR</body></html>"
        )
        return httpx.Response(status, text=html, headers={"content-type": "text/html"})


@pytest.fixture
def fake() -> Iterator[FakeNext]:
    f = FakeNext()
    nxt.TRANSPORT = httpx.MockTransport(f)
    nxt.forget_health()
    yield f
    nxt.TRANSPORT = None
    nxt.forget_health()


def _configure(admin: Session, url: str | None) -> None:
    app: Any = admin.client.app
    app.state.settings = app.state.settings.model_copy(update={
        "nextjs_store_url": url, "nextjs_store_secret": SecretStr(SECRET) if url else None,
    })  # fmt: skip
    nxt.forget_health()


def test_nextjs_front_end(admin: Session, fake: FakeNext) -> None:
    pid, _ = _shop_partner(admin)
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200

    shop = admin.get(f"{API}/{pid}").json()
    assert shop["framework"] == "static" and not shop["nextjs_configured"]
    assert not shop["nextjs_ready"]

    # Next.js needs no template: it alone lets the shop open.
    r = admin.put(f"{API}/{pid}", json={"framework": "nextjs", "domain": "shop.next.example"})
    assert r.status_code == 200, r.text
    shop = r.json()
    assert shop["framework"] == "nextjs" and shop["template_id"] is None
    assert {c["key"]: c["done"] for c in shop["checks"]}["template"]
    r = admin.post(f"{API}/{pid}/status", json={"enabled": True})
    assert r.status_code == 200 and r.json()["open"], r.text
    row = next(a for a in admin.get(f"{API}/accounts").json() if a["id"] == pid)
    assert row["framework"] == "nextjs" and row["open"]
    c = admin.client
    assert c.get(f"{STORE}/stores/{slug}").json()["framework"] == "nextjs"
    # Leaving framework out of a save keeps it.
    kept = admin.put(f"{API}/{pid}", json={"domain": "shop.next.example"}).json()
    assert kept["framework"] == "nextjs"

    # No Next.js server set up, and no template to fall back on: a "starting" page.
    page = c.get(f"/s/{slug}/")
    assert page.status_code == 503 and "starting up" in page.text
    assert not fake.calls

    _configure(admin, "http://next.internal:3000")
    shop = admin.get(f"{API}/{pid}").json()
    assert shop["nextjs_configured"] and shop["nextjs_ready"]

    # On the platform's address: sandboxed, links start at /s/<shop>/.
    fake.calls.clear()
    page = c.get(f"/s/{slug}/esim/india", params={"x": "1"})
    assert page.status_code == 200 and "Next /esim/india" in page.text, page.text
    assert "sandbox allow-scripts" in page.headers["content-security-policy"]
    assert page.headers["cache-control"] == "no-store"
    sent = fake.calls[-1]
    assert sent.url.path == "/esim/india" and sent.url.params["x"] == "1"
    assert sent.headers["x-kk-shop"] == slug and sent.headers["x-kk-base"] == f"/s/{slug}/"
    assert sent.headers["x-kk-secret"] == SECRET and sent.headers["x-kk-preview"] == ""
    assert sent.headers["x-kk-canonical"] == "https://shop.next.example/"
    # Its 404s and redirects come through (redirects kept under /s/<shop>/).
    assert c.get(f"/s/{slug}/nope").status_code == 404
    moved = c.get(f"/s/{slug}/old", follow_redirects=False)
    assert moved.status_code == 308 and moved.headers["location"] == f"/s/{slug}/esim/india"

    # On its own domain: not sandboxed, links start at /.
    page = c.get("/_storefront/destinations", headers={"host": "shop.next.example"})
    assert page.status_code == 200 and "sandbox" not in page.headers["content-security-policy"]
    assert fake.calls[-1].headers["x-kk-base"] == "/"

    # The Next.js server's own addresses are never passed on.
    asked = len(fake.calls)
    for path in ("_next/image?url=/x&w=64&q=75", "_next/data/b/index.json", "api/health",
                 "%5Fnext/image", "x/%2e%2e/api/health", "__nextjs_font/x"):  # fmt: skip
        assert c.get(f"/s/{slug}/{path}").status_code == 404, path
        assert c.get(f"/_storefront/{path}", headers={"host": "shop.next.example"}).status_code \
            == 404, path  # fmt: skip
    assert len(fake.calls) == asked

    # The Next.js server's scripts and styles, under a path every shop address passes on.
    js = c.get(f"{STORE}/next/_next/static/chunks/app.js")
    assert js.status_code == 200 and js.text == "console.log(1)"
    assert js.headers["access-control-allow-origin"] == "*"
    assert "immutable" in js.headers["cache-control"]
    # Next.js names the catch-all page's script "[[...path]]-<hash>.js".
    page_js = c.get(f"{STORE}/next/_next/static/chunks/pages/%5B%5B...path%5D%5D-1.js")
    assert page_js.status_code == 200
    assert fake.calls[-1].url.raw_path == b"/_next/static/chunks/pages/%5B%5B...path%5D%5D-1.js"
    # A design's own files (the Emosim pages' CSS, pictures and flags).
    css = c.get(f"{STORE}/next/theme/emosim/build/emosim.css")
    assert css.status_code == 200 and fake.calls[-1].url.path == "/theme/emosim/build/emosim.css"
    assert c.get(f"{STORE}/next/theme/../api/health").status_code == 404
    assert c.get(f"{STORE}/next/api/health").status_code == 404
    assert c.get(f"{STORE}/next/_next/static/../../x").status_code == 404

    # The Next.js server's own Store API calls (with the secret) are not rate-limited.
    c.app.state.store_limiter = RateLimiter(1)  # type: ignore[attr-defined]
    for _ in range(3):
        r = c.get(f"{STORE}/stores/{slug}/destinations", headers={"x-kk-secret": SECRET})
        assert r.status_code == 200
    c.get(f"{STORE}/stores/{slug}/destinations")
    assert c.get(f"{STORE}/stores/{slug}/destinations").status_code == 429
    bad = c.get(f"{STORE}/stores/{slug}/destinations", headers={"x-kk-secret": "guess"})
    assert bad.status_code == 429
    c.app.state.store_limiter = RateLimiter(1000)  # type: ignore[attr-defined]

    # A closed shop: only a preview link, passed on to Next.js; the link has no "#/".
    admin.post(f"{API}/{pid}/status", json={"enabled": False})
    assert c.get(f"/s/{slug}/").status_code == 404
    link = admin.post(f"{API}/{pid}/preview").json()["url"]
    assert "#" not in link
    token = link.split("preview=")[1]
    page = c.get(f"/s/{slug}/", params={"preview": token})
    assert page.status_code == 200 and fake.calls[-1].headers["x-kk-preview"] == token
    admin.post(f"{API}/{pid}/status", json={"enabled": True})

    # With a template, a Next.js shop falls back on it while the Next.js server is away.
    t = upload(admin, make_zip()).json()
    r = admin.put(f"{API}/{pid}", json={"framework": "nextjs", "template_id": t["id"]})
    assert r.status_code == 200, r.text
    fake.down = True
    page = c.get(f"/s/{slug}/")
    assert page.status_code == 200 and 'id="kk-store"' in page.text
    assert not admin.get(f"{API}/{pid}").json()["nextjs_ready"]

    # Back to the current framework: the template again, Next.js not asked.
    fake.down = False
    fake.calls.clear()
    r = admin.put(f"{API}/{pid}", json={"framework": "static", "template_id": t["id"]})
    assert r.json()["framework"] == "static"
    page = c.get(f"/s/{slug}/")
    assert page.status_code == 200 and 'id="kk-store"' in page.text
    assert not [x for x in fake.calls if x.url.path != "/api/health"]


def test_static_shop_needs_a_template(admin: Session) -> None:
    pid, _ = _shop_partner(admin)
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    r = admin.put(f"{API}/{pid}", json={"framework": "static"})
    assert r.status_code == 200 and r.json()["framework"] == "static"
    assert not {c["key"]: c["done"] for c in r.json()["checks"]}["template"]
    r = admin.post(f"{API}/{pid}/status", json={"enabled": True})
    assert r.status_code == 422 and "template" in r.text
    assert admin.put(f"{API}/{pid}", json={"framework": "react"}).status_code == 422
