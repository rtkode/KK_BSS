"""Storefronts: template uploads and versions, a shop per account, its addresses, preview links,
the Store API (only what is on sale, never costs), and the template's pages served per shop."""

from __future__ import annotations

import io
import json
import zipfile
from datetime import datetime
from typing import Any

from sqlalchemy import select

from app.models import StorefrontTemplate
from tests.conftest import Session
from tests.test_catalogues import API as CATS
from tests.test_catalogues import _body as cat_body
from tests.test_catalogues import _live_partner
from tests.test_network import partner_with_admin

API = "/api/v1/storefronts"
STORE = "/store-api/v1"
PARTNERS = "/api/v1/partners"

MANIFEST: dict[str, Any] = {
    "key": "breeze",
    "name": "Breeze",
    "version": "1.0.0",
    "description": "A light shop",
    "preview": "preview.png",
    "settings": [
        {"key": "hero_title", "label": "Headline", "type": "text", "default": "Travel light"},
        {"key": "brand_color", "label": "Main colour", "type": "color", "default": "#0047FF"},
        {"key": "show_faq", "label": "Show questions", "type": "boolean", "default": True},
        {"key": "layout", "label": "Layout", "type": "select", "options": ["wide", "narrow"],
         "option_help": {"wide": "Full width"}, "preview": "#/layout-look"},
        {"key": "faq", "label": "Questions", "type": "list", "max_items": 3,
         "fields": [{"key": "q", "label": "Question"},
                    {"key": "a", "label": "Answer", "type": "textarea"}]},
    ],
}  # fmt: skip
PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def make_zip(manifest: dict[str, Any] | None = None, extra: dict[str, bytes] | None = None,
             folder: str = "") -> bytes:  # fmt: skip
    files = {
        "storefront.json": json.dumps(manifest or MANIFEST).encode(),
        "index.html": b"<!doctype html><html><head><title>Shop</title></head>"
        b"<body>hi</body></html>",
        "assets/app.js": b"console.log('shop')",
        "assets/logo.svg": b"<svg xmlns='http://www.w3.org/2000/svg'/>",
        "preview.png": PNG,
        "__MACOSX/._index.html": b"junk",
        **(extra or {}),
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in files.items():
            z.writestr(folder + name, data)
    return buf.getvalue()


def upload(s: Session, data: bytes) -> Any:
    return s.post(f"{API}/templates", files={"file": ("t.zip", data, "application/zip")})


def _shop_partner(admin: Session) -> tuple[str, dict[str, Any]]:
    """An active partner with one catalogue on sale (Asia Explorer: 1 GB and 500 MB)."""
    pid, sid = _live_partner(admin)
    c = admin.post(CATS, params={"tenant_id": pid}, json=cat_body(sid)).json()
    r = admin.post(
        f"{CATS}/{c['id']}/status",
        json={"status": "active", "confirm_below_cost": True, "confirm_live": True},
    )
    assert r.status_code == 200, r.text
    return pid, r.json()


def test_template_upload_checks_and_versions(admin: Session) -> None:
    r = upload(admin, make_zip(folder="breeze/"))  # zipped as a folder: fine
    assert r.status_code == 201, r.text
    t = r.json()
    assert (t["key"], t["latest_version"], t["shops"]) == ("breeze", "1.0.0", 0)
    v = t["versions"][0]
    assert v["files"] == 5 and v["settings"] == 5 and v["preview_url"]
    assert admin.get(v["preview_url"]).content == PNG

    # The same or a lower version is refused; a higher one is added.
    assert "higher version" in upload(admin, make_zip()).text
    t2 = upload(admin, make_zip({**MANIFEST, "version": "1.1.0"})).json()
    assert [x["version"] for x in t2["versions"]] == ["1.1.0", "1.0.0"]

    bad = [
        (make_zip(extra={"run.sh": b"rm -rf /"}), "only web files"),
        (make_zip(extra={"../evil.html": b"x"}), "not allowed"),
        (make_zip({**MANIFEST, "version": "one"}), "1.0.0"),
        (make_zip({**MANIFEST, "entry": "missing.html", "version": "2.0.0"}), "entry page"),
        (
            make_zip(
                {
                    **MANIFEST,
                    "version": "2.0.0",
                    "settings": [{"key": "x", "label": "X", "type": "select"}],
                }
            ),
            "no options",
        ),
        (
            make_zip(
                {
                    **MANIFEST,
                    "version": "2.0.0",
                    "settings": [
                        {
                            "key": "x",
                            "label": "X",
                            "type": "select",
                            "options": ["a"],
                            "option_help": {"b": "?"},
                        }
                    ],
                }
            ),
            "options it doesn't have",
        ),
        (
            make_zip(
                {
                    **MANIFEST,
                    "version": "2.0.0",
                    "settings": [{"key": "x", "label": "X", "preview": "https://evil.example/"}],
                }
            ),
            "preview",
        ),
        (b"not a zip", ".zip"),
    ]
    for data, msg in bad:
        r = upload(admin, data)
        assert r.status_code == 422 and msg in r.text, (msg, r.text)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("index.html", "<html></html>")
    assert "storefront.json" in upload(admin, buf.getvalue()).text


def test_shop_setup_preview_open_and_store_api(admin: Session) -> None:
    t = upload(admin, make_zip()).json()
    pid, catalogue = _shop_partner(admin)
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]

    shop = admin.get(f"{API}/{pid}").json()
    assert shop["template_id"] is None and not shop["enabled"]
    assert shop["addresses"][-1].endswith(f"/s/{slug}/")
    assert {c["key"]: c["done"] for c in shop["checks"]} == {
        "retail": True, "template": False, "catalogues": True, "account": False, "module": True,
        "catalogue_module": True,
    }  # fmt: skip

    body = {"template_id": t["id"], "display_name": "Nova Travel", "domain": "Shop.Nova.example.",
            "settings": {"hero_title": "  Fly far  ", "brand_color": "#112233", "layout": "wide",
                         "faq": [{"q": "Does it work?", "a": "Yes"}, {"q": " "}],
                         "unknown": "dropped"}}  # fmt: skip
    r = admin.put(f"{API}/{pid}", json=body)
    assert r.status_code == 200, r.text
    shop = r.json()
    assert shop["domain"] == "shop.nova.example" and shop["template"]["key"] == "breeze"
    layout = next(f for f in shop["settings_schema"] if f["key"] == "layout")
    assert layout["option_help"] == {"wide": "Full width"} and layout["preview"] == "#/layout-look"
    assert shop["settings"] == {
        "hero_title": "Fly far",
        "brand_color": "#112233",
        "layout": "wide",
        "faq": [{"q": "Does it work?", "a": "Yes"}],
    }
    assert shop["addresses"][0] == "https://shop.nova.example/"
    for bad, msg in [({"brand_color": "red"}, "#RRGGBB"), ({"layout": "tall"}, "pick one"),
                     ({"faq": [{"q": "x"}] * 4}, "at most 3")]:  # fmt: skip
        r = admin.put(f"{API}/{pid}", json={**body, "settings": bad})
        assert r.status_code == 422 and msg in r.text, r.text

    # Closed: the Store API and the page answer only with a preview link.
    assert admin.client.get(f"{STORE}/stores/{slug}").status_code == 404
    assert admin.client.get(f"/s/{slug}/").status_code == 404
    link = admin.post(f"{API}/{pid}/preview").json()["url"]
    token = link.split("preview=")[1].split("#")[0]
    info = admin.client.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()
    assert info["name"] == "Nova Travel" and info["currency"] == "USD" and not info["open"]
    assert info["settings"]["hero_title"] == "Fly far" and info["settings"]["show_faq"] is True
    page = admin.client.get(f"/s/{slug}/", params={"preview": token})
    assert page.status_code == 200 and 'id="kk-store"' in page.text
    assert "sandbox allow-scripts" in page.headers["content-security-policy"]
    assert admin.client.get(f"/s/{slug}/", params={"preview": "forged"}).status_code == 404
    # Not framed, except a preview link the admin shows beside a setting (embed=1).
    assert page.headers["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in page.headers["content-security-policy"]
    framed = admin.client.get(f"/s/{slug}/", params={"preview": token, "embed": "1"})
    assert "frame-ancestors 'self'" in framed.headers["content-security-policy"]
    assert "sandbox allow-scripts" in framed.headers["content-security-policy"]
    assert framed.headers["x-frame-options"] == "SAMEORIGIN"
    # The template's own files are served even while closed (they hold no shop data).
    js = admin.client.get(f"/s/{slug}/assets/app.js")
    assert js.status_code == 200 and js.headers["content-type"].startswith("text/javascript")
    # The sandboxed page has an opaque origin, so its scripts load only with CORS allowed.
    assert js.headers["access-control-allow-origin"] == "*"
    assert admin.client.get(f"/s/{slug}/assets/nope.js").status_code == 404
    assert admin.client.get(f"/s/{slug}/../storefront.json").status_code in (404, 400)

    # Opening needs an active account.
    r = admin.post(f"{API}/{pid}/status", json={"enabled": True})
    assert r.status_code == 422 and "active" in r.text
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    r = admin.post(f"{API}/{pid}/status", json={"enabled": True})
    assert r.status_code == 200 and r.json()["open"], r.text

    # Open: the shop shows what is on sale, at selling prices, never costs.
    c = admin.client
    dest = c.get(f"{STORE}/stores/{slug}/destinations").json()
    assert {d["code"] for d in dest} == {"IN", "CN"}
    india = next(d for d in dest if d["code"] == "IN")
    assert india["plans"] == 2 and india["from_price"] == 60.0 and india["name"] == "India"
    plans = c.get(f"{STORE}/stores/{slug}/destinations/in").json()
    assert [p["data"] for p in plans["plans"]] == ["500 MB", "1 GB"]
    assert plans["plans"][1]["price"] == 230.99 and plans["plans"][1]["kind"] == "regional"
    assert "cost" not in json.dumps(plans)
    assert c.get(f"{STORE}/stores/{slug}/destinations/fr").status_code == 404
    one = c.get(f"{STORE}/stores/{slug}/plans/{plans['plans'][1]['id']}").json()
    assert {x["code"] for x in one["coverage"]} == {"IN", "CN"}
    cats = c.get(f"{STORE}/stores/{slug}/catalogues").json()
    assert cats[0]["name"] == catalogue["name"] and len(cats[0]["plans"]) == 2
    q = c.post(f"{STORE}/stores/{slug}/quote", json={"plan_id": one["id"], "code": "NOPE"}).json()
    assert not q["ok"] and q["reason"] == "unknown_code" and q["final"] == 230.99
    pre = c.options(f"{STORE}/stores/{slug}", headers={"Origin": "null"})
    assert pre.status_code == 204 and pre.headers["access-control-allow-origin"] == "*"
    # Signed-in customer calls send a Bearer token: the sandboxed page (origin null) must be
    # allowed to send it, or the browser blocks the call ("Failed to fetch").
    assert "authorization" in pre.headers["access-control-allow-headers"]
    # A crash still answers with CORS headers, so the shop can show a message.
    from unittest import mock

    from fastapi.testclient import TestClient

    with mock.patch("app.modules.storefronts.public._shop", side_effect=RuntimeError("boom")):
        c500 = TestClient(c.app, raise_server_exceptions=False)
        r = c500.get(f"{STORE}/stores/{slug}")
    assert r.status_code == 500 and r.headers["access-control-allow-origin"] == "*"

    # Its own domain, through the storefront server (picked by Host).
    page = c.get("/_storefront/", headers={"host": "shop.nova.example"})
    assert page.status_code == 200 and "sandbox" not in page.headers["content-security-policy"]
    data = json.loads(page.text.split('type="application/json">')[1].split("</script>")[0])
    assert data["api"] == f"{STORE}/stores/{slug}" and data["preview"] is None
    # Not a shop's address: 421, so the web server shows the admin app there instead.
    assert c.get("/_storefront/", headers={"host": "other.example"}).status_code == 421
    assert c.get(f"{STORE}/domain-check", params={"domain": "shop.nova.example"}).status_code == 200
    assert c.get(f"{STORE}/domain-check", params={"domain": "x.example"}).status_code == 404

    # A version in use can't be removed; a template can be taken off the list.
    v = t["versions"][0]["id"]
    assert admin.delete(f"{API}/templates/{t['id']}/versions/{v}").status_code == 422
    accounts = {a["id"]: a for a in admin.get(f"{API}/accounts").json()}
    assert accounts[pid]["open"] and accounts[pid]["template_name"] == "Breeze"

    # A newer version is offered but the shop stays on its own until moved.
    t2 = upload(admin, make_zip({**MANIFEST, "version": "1.2.0"})).json()
    assert admin.get(f"{API}/accounts").json()[0]["newer_version"] == "1.2.0"
    assert admin.get(f"{API}/{pid}").json()["template"]["latest_version"] == "1.2.0"
    r = admin.put(f"{API}/{pid}", json={**body, "version_id": t2["latest_version_id"]})
    assert c.get(f"{STORE}/stores/{slug}").json()["template"]["version"] == "1.2.0"

    # Closing hides it again.
    admin.post(f"{API}/{pid}/status", json={"enabled": False})
    assert c.get(f"{STORE}/stores/{slug}/destinations").status_code == 404


def test_shop_logo_and_icon_of_its_own(admin: Session) -> None:
    t = upload(admin, make_zip()).json()
    pid, _ = _shop_partner(admin)
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    shop = admin.get(f"{API}/{pid}").json()
    assert not shop["own_logo"] and not shop["own_favicon"]

    # Uploading works before a template is picked, and the shop then has its own logo.
    png = PNG + b"logo"
    r = admin.post(f"{API}/{pid}/images/logo", files={"file": ("l.png", png, "image/png")})
    assert r.status_code == 200, r.text
    shop = r.json()
    assert shop["own_logo"] and shop["logo_url"].startswith("/api/v1/media/")
    bad = admin.post(f"{API}/{pid}/images/logo", files={"file": ("x.svg", b"<svg/>", "image/svg")})
    assert bad.status_code == 422
    ico = b"\x00\x00\x01\x00" + b"0" * 32
    r = admin.post(f"{API}/{pid}/images/favicon", files={"file": ("f.ico", ico, "image/x-icon")})
    assert r.status_code == 200 and r.json()["own_favicon"], r.text

    # The template gets it through the Store API.
    assert admin.put(f"{API}/{pid}", json={"template_id": t["id"]}).status_code == 200
    link = admin.post(f"{API}/{pid}/preview").json()["url"]
    token = link.split("preview=")[1].split("#")[0]
    info = admin.client.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()
    assert info["logo_url"] and "?v=" in info["logo_url"]
    path = info["logo_url"].split("?")[0]
    assert admin.client.get(path, params={"preview": token}).content == png

    # Taken off: back to the account's branding (none here).
    r = admin.delete(f"{API}/{pid}/images/logo")
    assert r.status_code == 200 and not r.json()["own_logo"]
    info = admin.client.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()
    assert info["logo_url"] is None or info["logo_url"] != path


def test_domains_and_who_can_do_what(admin: Session) -> None:
    t = upload(admin, make_zip()).json()
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["catalogue", "storefront"])
    zeta_id, _ = partner_with_admin(admin, "Zeta", modules=["catalogue", "storefront"])

    # Partners see the offered templates but can't upload.
    listed = acme.get(f"{API}/templates").json()
    assert not listed["can_upload"] and [x["key"] for x in listed["templates"]] == ["breeze"]
    assert upload(acme, make_zip({**MANIFEST, "version": "9.0.0"})).status_code == 403

    r = acme.put(f"{API}/{acme_id}", json={"template_id": t["id"], "domain": "shop.acme.example"})
    assert r.status_code == 200, r.text
    assert acme.get(f"{API}/{zeta_id}").status_code == 404
    # A domain is one shop's only, and never a sign-in page's.
    r = admin.put(f"{API}/{zeta_id}", json={"template_id": t["id"], "domain": "shop.acme.example"})
    assert r.status_code == 409
    admin.put("/api/v1/branding", params={"tenant_id": zeta_id}, json={
        "platform_name": "Zeta", "primary_color": "#2563EB", "accent_color": "#0F172A",
        "custom_domain": "portal.zeta.example"})  # fmt: skip
    r = admin.put(
        f"{API}/{zeta_id}", json={"template_id": t["id"], "domain": "portal.zeta.example"}
    )
    assert r.status_code == 409 and "sign-in" in r.text
    r = admin.put(f"{API}/{zeta_id}", json={"template_id": t["id"], "domain": "not a domain"})
    assert r.status_code == 422

    # A template taken off the list is no longer offered to partners.
    admin.put(f"{API}/templates/{t['id']}", json={"is_active": False})
    assert acme.get(f"{API}/templates").json()["templates"] == []
    assert len(admin.get(f"{API}/templates").json()["templates"]) == 1


def test_builtin_templates_install_once(client: Any) -> None:
    """The shipped templates are valid uploads and install on startup, once."""
    from app.services import storefront_templates as tpl

    db = client.app.state.database
    settings = client.app.state.settings
    with db.session() as s:
        assert tpl.install_builtin(s, settings) == [
            "emosim 1.10.1",
            "lumen 1.10.1",
            "signal 1.10.1",
            "studio 1.3.1",
        ]
        s.commit()
        assert tpl.install_builtin(s, settings) == []
        v = s.scalar(select(StorefrontTemplate).where(StorefrontTemplate.key == "emosim")).latest
        m = tpl.manifest_of(v)
        assert m.preview == "preview.png" and len(m.settings) >= 40
        for key in ("lumen", "signal"):
            t = s.scalar(select(StorefrontTemplate).where(StorefrontTemplate.key == key))
            assert t is not None and tpl.manifest_of(t.latest).preview == "preview.png"
        assert tpl.file_path(settings, v, "flags/in.svg") is not None

        # Files that went missing (a fresh checkout, another folder) come back on the next start.
        folder = tpl.version_dir(settings, v)
        folder.rename(folder.with_name(folder.name + ".gone"))
        assert tpl.file_path(settings, v, "flags/in.svg") is None
        assert tpl.install_builtin(s, settings) == []
        assert tpl.file_path(settings, v, "flags/in.svg") is not None
        entry = tpl.file_path(settings, v, "index.html")
        assert entry is not None
        entry.rename(entry.with_name("index.gone"))  # a folder with files missing
        assert tpl.install_builtin(s, settings) == []
        assert tpl.file_path(settings, v, "index.html") is not None

        # A shop on an earlier shipped version moves up on the next start; one on an uploaded
        # version stays.
        from app.models import Storefront, StorefrontTemplateVersion, Tenant

        old = StorefrontTemplateVersion(
            id="old-shipped",
            template_id=v.template_id,
            version="0.9.0",
            manifest=v.manifest,
            created_by="system",
            created_at=datetime(2020, 1, 1),
        )
        mine = StorefrontTemplateVersion(
            id="old-mine",
            template_id=v.template_id,
            version="0.8.0",
            manifest=v.manifest,
            created_by="a@b.c",
            created_at=datetime(2020, 1, 1),
        )
        s.add_all([old, mine])
        tenants = list(s.scalars(select(Tenant).limit(2)))
        s.add(Storefront(tenant_id=tenants[0].id, template_id=v.template_id, version_id=old.id))
        if len(tenants) > 1:
            s.add(
                Storefront(tenant_id=tenants[1].id, template_id=v.template_id, version_id=mine.id)
            )
        s.commit()
        assert tpl.install_builtin(s, settings) == []
        s.commit()
        assert s.get(Storefront, tenants[0].id).version_id == v.id
        if len(tenants) > 1:
            assert s.get(Storefront, tenants[1].id).version_id == "old-mine"


def test_bundles_follow_the_plans_the_supplier_offers(admin: Session) -> None:
    """A supplier offering data only can't carry full-service bundles, and a bundle whose
    supplier stops offering its service leaves the shop."""
    sup = "/api/v1/suppliers"
    t = upload(admin, make_zip()).json()
    pid, sid = _live_partner(admin)
    base = {"sim_types": ["esim"], "smdp_address": "smdp.example.com"}
    admin.put(f"{sup}/{sid}/services", json=base | {"services": ["data"]})
    listed = admin.get(CATS, params={"tenant_id": pid}).json()["suppliers"]
    assert [s["plan_types"] for s in listed if s["id"] == sid] == [["data"]]

    full = {"service": "full", "data_amount": 2, "data_unit": "GB", "voice_minutes": 100,
            "sms_count": 50, "validity_days": 30, "price": 300}  # fmt: skip
    body = cat_body(sid)
    body["bundles"] = [*body["bundles"], full]
    r = admin.post(CATS, params={"tenant_id": pid}, json=body)
    assert r.status_code == 422 and "supplies data only" in r.text

    # The same supplier offering both takes data-only and full-service bundles.
    both = base | {"services": ["data", "voice", "sms"], "plan_types": ["data", "full"]}
    assert admin.put(f"{sup}/{sid}/services", json=both).status_code == 200
    c = admin.post(CATS, params={"tenant_id": pid}, json=body)
    assert c.status_code == 201, c.text
    r = admin.post(f"{CATS}/{c.json()['id']}/status",
                   json={"status": "active", "confirm_below_cost": True,
                         "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    admin.put(f"{API}/{pid}", json={"template_id": t["id"], "display_name": "Nova"})
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    assert admin.post(f"{API}/{pid}/status", json={"enabled": True}).status_code == 200
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]

    def services() -> list[str]:
        cats = admin.client.get(f"{STORE}/stores/{slug}/catalogues").json()
        return sorted(p["service"] for x in cats for p in x["plans"])

    assert services() == ["data", "data", "full"]
    # Full service only now: the data-only bundles leave the shop, and come back with it.
    admin.put(f"{sup}/{sid}/services", json=both | {"plan_types": ["full"]})
    assert services() == ["full"]
    admin.put(f"{sup}/{sid}/services", json=both)
    assert services() == ["data", "data", "full"]


def test_shop_sells_each_country_and_region_at_its_price(admin: Session) -> None:
    from tests.test_catalogues import _regions

    t = upload(admin, make_zip()).json()
    pid, _ = _shop_partner(admin)
    sid = admin.get(CATS, params={"tenant_id": pid}).json()["suppliers"][0]["id"]
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    admin.put(f"{API}/{pid}", json={"template_id": t["id"], "display_name": "Nova"})
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    assert admin.post(f"{API}/{pid}/status", json={"enabled": True}).status_code == 200
    gb = {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
          "price_rule": {"kind": "pct", "value": 50, "charm": True}}  # fmt: skip
    regions = _regions(admin, pid, sid)
    for extra in ({"name": "Passes", "kind": "single", "countries": ["IN", "CN"]},
                  {"name": "Asia", "kind": "regional", "countries": [],
                   "regions": [regions["ASIA"]]}):  # fmt: skip
        c = admin.post(CATS, params={"tenant_id": pid},
                       json=cat_body(sid, bundles=[gb]) | extra).json()  # fmt: skip
        r = admin.post(f"{CATS}/{c['id']}/status", json={"status": "active", "confirm_live": True})
        assert r.status_code == 200, r.text

    c = admin.client
    plans = c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]
    # India's own pass (0.10/MB +50 %), the Asia plan (average 0.15/MB) and the older
    # catalogue of the shop's partner, cheapest single-country first.
    own = next(p for p in plans if p["catalogue_name"] == "Passes")
    asia = next(p for p in plans if p["catalogue_name"] == "Asia")
    assert own["id"].endswith(".IN") and own["price"] == 153.99 and own["countries"] == 1
    assert asia["region"] == "Asia" and asia["price"] == 230.99 and asia["countries"] == 2
    china = c.get(f"{STORE}/stores/{slug}/destinations/CN").json()["plans"]
    assert next(p for p in china if p["catalogue_name"] == "Passes")["price"] == 307.99
    one = c.get(f"{STORE}/stores/{slug}/plans/{own['id']}").json()
    assert [x["code"] for x in one["coverage"]] == ["IN"]
    q = c.post(f"{STORE}/stores/{slug}/quote", json={"plan_id": own["id"]}).json()
    assert q["price"] == 153.99 and q["final"] == 153.99
    assert c.get(f"{STORE}/stores/{slug}/plans/{own['bundle_id']}").status_code == 404
    # In the shop's catalogues, a single-country catalogue is one entry per country.
    cats = {x["name"]: x for x in c.get(f"{STORE}/stores/{slug}/catalogues").json()}
    assert "Passes" not in cats and cats["India"]["id"].endswith(".IN")
    assert [p["id"] for p in cats["India"]["plans"]] == [own["id"]]
    assert [x["code"] for x in cats["China"]["countries"]] == ["CN"]


def test_shop_order_and_default_supplier_for_shared_countries(admin: Session) -> None:
    from tests.test_catalogues import _regions
    from tests.test_partner_rates import _create, _priced_supplier

    t = upload(admin, make_zip()).json()
    pid, _ = _shop_partner(admin)  # Asia Explorer (regional, India and China), supplier one
    sid = admin.get(CATS, params={"tenant_id": pid}).json()["suppliers"][0]["id"]
    # A second supplier sells India too (on its own network, so the card keeps both).
    costs = ("Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
             "Voice MT Per Min Rate\nIndia,Airtel,40410,0.06,,,\n")  # fmt: skip
    other = _priced_supplier(admin, costs, name="Second Net", code="second-net",
                             legal_name="Second Net Ltd", short_name="Second",
                             aliases=[])  # fmt: skip
    assert admin.put(f"{PARTNERS}/{pid}/suppliers",
                     json={"supplier_ids": [sid, other]}).status_code == 200  # fmt: skip
    card = _create(admin, pid, supplier_ids=[sid, other], margin={"kind": "pct", "value": 25})
    assert admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate",
                      json={}).status_code == 200  # fmt: skip
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    admin.put(f"{API}/{pid}", json={"template_id": t["id"], "display_name": "Nova"})
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    assert admin.post(f"{API}/{pid}/status", json={"enabled": True}).status_code == 200
    gb = {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
          "price_rule": {"kind": "pct", "value": 50, "charm": True}}  # fmt: skip
    regions = _regions(admin, pid, sid)
    made = {}
    for s, extra in (
        (sid, {"name": "Global", "kind": "global", "countries": [],
               "regions": [regions["GLOBAL"]]}),
        (sid, {"name": "Picks", "kind": "custom", "countries": [],
               "areas": [{"name": "India and US", "countries": ["IN", "US"]}]}),
        (other, {"name": "India pass", "kind": "single", "countries": ["IN"]}),
    ):  # fmt: skip
        r = admin.post(CATS, params={"tenant_id": pid}, json=cat_body(s, bundles=[gb]) | extra)
        assert r.status_code == 201, r.text
        c = r.json()
        r = admin.post(f"{CATS}/{c['id']}/status", json={"status": "active", "confirm_live": True})
        assert r.status_code == 200, r.text
        made[extra["name"]] = c

    c = admin.client
    names = [p["catalogue_name"] for p in
             c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]]  # fmt: skip
    # No default yet: every supplier, country first, then region, global, custom.
    assert names[0] == "India pass" and names[-1] == "Picks"
    assert names.index("Asia Explorer") < names.index("Global") < names.index("Picks")

    # India is sold by two suppliers: pick one and the shop shows only its plans there.
    plans = admin.get(f"{CATS}/plans", params={"tenant_id": pid}).json()
    india = next(s for s in plans["shared"] if s["iso2"] == "IN")
    assert {x["id"] for x in india["suppliers"]} == {sid, other} and india["default"] is None
    r = admin.put(f"{CATS}/defaults/IN", params={"tenant_id": pid}, json={"supplier_id": other})
    assert r.status_code == 200, r.text
    assert next(s for s in r.json()["shared"] if s["iso2"] == "IN")["default"] == other
    names = [p["catalogue_name"] for p in
             c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]]  # fmt: skip
    assert names == ["India pass"]
    # China is sold by one supplier only: unchanged.
    china = c.get(f"{STORE}/stores/{slug}/destinations/CN").json()["plans"]
    assert "Asia Explorer" in [p["catalogue_name"] for p in china]
    r = admin.put(f"{CATS}/defaults/IN", params={"tenant_id": pid}, json={"supplier_id": sid})
    names = [p["catalogue_name"] for p in
             c.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"]]  # fmt: skip
    assert "India pass" not in names and names[-1] == "Picks"
    # Many countries at once (as the catalogue editor does), shown on the catalogue list too.
    r = admin.put(f"{CATS}/defaults", params={"tenant_id": pid},
                  json={"supplier_id": other, "countries": ["IN", "JP"]})  # fmt: skip
    assert r.status_code == 422  # the second supplier doesn't sell Japan here
    r = admin.put(f"{CATS}/defaults", params={"tenant_id": pid},
                  json={"supplier_id": other, "countries": ["in"]})  # fmt: skip
    assert r.status_code == 200 and r.json()["defaults"] == {"IN": other}
    assert admin.get(CATS, params={"tenant_id": pid}).json()["defaults"] == {"IN": other}


def test_moving_to_another_template_keeps_what_fits(admin: Session) -> None:
    """Settings made for the old template don't block a move: a choice in another case is
    matched, and a value the new template can't take is dropped (the new default shows)."""
    look = {"key": "offers_look", "label": "Offers look", "type": "select"}
    old = upload(admin, make_zip({**MANIFEST, "key": "olda", "settings": [
        {**look, "options": ["Ticket", "Minimal"]},
        {"key": "layout", "label": "Layout", "type": "select", "options": ["wide", "narrow"]},
        {"key": "brand_color", "label": "Main colour", "type": "color"}]})).json()  # fmt: skip
    new = upload(admin, make_zip({**MANIFEST, "key": "newb", "settings": [
        {**look, "options": ["ticket", "minimal"]},
        {"key": "layout", "label": "Layout", "type": "select", "options": ["full"]},
        {"key": "brand_color", "label": "Main colour", "type": "color"}]})).json()  # fmt: skip
    pid, _ = _shop_partner(admin)
    values = {"offers_look": "Minimal", "layout": "narrow", "brand_color": "#112233"}
    r = admin.put(f"{API}/{pid}", json={"template_id": old["id"], "settings": values})
    assert r.status_code == 200, r.text

    r = admin.put(f"{API}/{pid}", json={"template_id": new["id"],
                                        "version_id": new["latest_version_id"],
                                        "settings": r.json()["settings"]})  # fmt: skip
    assert r.status_code == 200, r.text
    assert r.json()["settings"] == {"offers_look": "minimal", "brand_color": "#112233"}
    # On the same template a wrong value is still refused.
    r = admin.put(f"{API}/{pid}", json={"template_id": new["id"], "settings": {"layout": "x"}})
    assert r.status_code == 422 and "pick one" in r.text


def test_own_domain_window(admin: Session, monkeypatch: Any) -> None:
    """Connect a domain bought elsewhere: the DNS records to add, then a check."""
    from app.services import shop_domains as dns

    acme_id, acme = partner_with_admin(admin, "Acme", modules=["catalogue", "storefront"])
    settings = acme.client.app.state.settings
    monkeypatch.setattr(settings, "store_dns_target", "shops.kkbss.example")
    monkeypatch.setattr(settings, "store_server_ip", "3.25.118.87")

    # Nothing saved: records for the domain being typed.
    r = acme.get(f"{API}/{acme_id}/domain", params={"domain": "shop.acme.co.uk"}).json()
    assert r["status"] == "waiting" and r["domain"] is None and not r["is_root"]
    assert r["root"] == "acme.co.uk"
    assert r["records"] == [{"type": "CNAME", "host": "shop", "value": "shops.kkbss.example",
                             "required": True}]  # fmt: skip
    r = acme.get(f"{API}/{acme_id}/domain", params={"domain": "acme.com"}).json()
    assert r["is_root"] and [(x["type"], x["host"], x["value"]) for x in r["records"]] == [
        ("A", "@", "3.25.118.87"), ("CNAME", "www", "shops.kkbss.example")]  # fmt: skip
    assert acme.get(f"{API}/{acme_id}/domain").json()["status"] == "not_set"
    assert acme.post(f"{API}/{acme_id}/domain/check").status_code == 422

    # Saved on its own (no template needed); the shop page shows it.
    r = acme.put(f"{API}/{acme_id}/domain", json={"domain": "https://Shop.Acme.com/"})
    assert r.status_code == 200, r.text
    assert r.json()["domain"] == "shop.acme.com" and r.json()["status"] == "waiting"
    assert acme.put(f"{API}/{acme_id}/domain", json={"domain": "nope"}).status_code == 422

    # Not pointing anywhere yet.
    def lookup(name: str) -> tuple[str, list[str], list[str]]:
        table = {"shops.kkbss.example": ["3.25.118.87"], "shop.acme.com": found}
        if name not in table or not table[name]:
            raise OSError("no such name")
        return (name if name != "shop.acme.com" else "shops.kkbss.example", [], table[name])

    asked: list[str] = []
    monkeypatch.setattr(dns, "_lookup", lookup)
    monkeypatch.setattr(dns, "_asks", lambda url, d: asked.append(url) or url.startswith("http:"))
    found: list[str] = []
    r = acme.post(f"{API}/{acme_id}/domain/check").json()
    assert r["status"] == "waiting" and r["check"]["message"] == "not_found" and not asked
    # Pointing at someone else's server: never asked anything.
    found = ["9.9.9.9"]
    r = acme.post(f"{API}/{acme_id}/domain/check").json()
    assert r["check"]["message"] == "elsewhere" and r["check"]["found_ips"] == ["9.9.9.9"]
    assert not asked
    # Pointing here and answering.
    found = ["3.25.118.87"]
    r = acme.post(f"{API}/{acme_id}/domain/check").json()
    assert r["status"] == "connected" and r["check"]["reaches"] and not r["check"]["https"]
    assert r["check"]["found_alias"] == "shops.kkbss.example" and r["connected_at"]
    shop = acme.get(f"{API}/{acme_id}").json()
    assert shop["domain"] == "shop.acme.com" and shop["domain_status"] == "connected"

    # A new domain starts unchecked; removing it clears it.
    r = acme.put(f"{API}/{acme_id}/domain", json={"domain": "acme.com"}).json()
    assert r["status"] == "waiting" and r["connected_at"] is None
    r = acme.put(f"{API}/{acme_id}/domain", json={"domain": None}).json()
    assert r["status"] == "not_set" and r["records"] == []
