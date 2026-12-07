"""The drag-and-drop storefront builder: layouts checked against the template's builder spec,
draft / publish / discard / history, the shop's own pictures, and what the shop pages get."""

from __future__ import annotations

import copy
import json
from typing import Any

import pytest

from app.services import storefront_builder as sb
from tests.conftest import Session
from tests.test_storefronts import API, MANIFEST, PNG, STORE, _shop_partner, make_zip, upload

SPEC: dict[str, Any] = {
    "custom_pages": 2,
    "theme": [{"key": "primary", "label": "Main colour", "type": "color", "default": "#0047FF"}],
    "style": [{"key": "pad", "label": "Space", "type": "select", "options": ["s", "m", "l"],
               "default": "m"}],
    "pages": [{"key": "home", "label": "Home", "route": "#/"},
              {"key": "destinations", "label": "Destinations", "route": "#/destinations",
               "core": "destination_list"}],
    "blocks": [
        {"type": "header", "label": "Header", "places": ["top"], "max": 1,
         "fields": [{"key": "cta", "label": "Button", "type": "text", "max_length": 20},
                    {"key": "link", "label": "Link", "type": "url"}]},
        {"type": "hero", "label": "Hero", "places": ["page"],
         "fields": [{"key": "title", "label": "Headline", "type": "text", "default": "Hi"},
                    {"key": "image", "label": "Picture", "type": "image"},
                    {"key": "ticks", "label": "Ticks", "type": "list", "max_items": 2,
                     "fields": [{"key": "text", "label": "Text"}]}]},
        {"type": "destination_list", "label": "All destinations", "places": ["page"],
         "core": True},
    ],
    "presets": [{"key": "plain", "name": "Plain", "layout": {
        "top": [{"type": "header", "props": {"cta": "Shop"}}],
        "pages": [{"key": "home", "blocks": [{"type": "hero", "props": {"title": "Fly"}}]}]}}],
}  # fmt: skip


def _spec() -> sb.BuilderSpec:
    return sb.parse_spec(SPEC)


def test_layouts_are_checked_against_the_spec() -> None:
    spec = _spec()
    first = sb.starter(spec)
    assert [p["key"] for p in first["pages"]] == ["home", "destinations"]
    assert (
        first["top"][0]["props"]["cta"] == "Shop" and first["theme"] == {}
    )  # defaults stay in the spec
    # The destinations page always holds its main part, which can't be hidden.
    assert [b["type"] for b in first["pages"][1]["blocks"]] == ["destination_list"]

    raw = {
        "theme": {"primary": "#112233", "nope": 1},
        "top": [{"id": "head", "type": "header", "props": {"cta": " Buy ", "x": 1},
                 "style": {"pad": "l"}}],
        "pages": [
            {"key": "home", "title": " Welcome ", "blocks": [
                {"id": "h1", "type": "hero", "hidden": True,
                 "props": {"ticks": [{"text": "Fast"}, {"text": " "}],
                           "image": "asset:abcdefgh12.png"}}]},
            {"key": "destinations",
             "blocks": [{"type": "destination_list", "hidden": True}]},
            {"key": "custom", "slug": "About-Us", "title": "About us", "nav": True,
             "blocks": [{"id": "h1", "type": "hero"}]},
            {"key": "gone", "blocks": []},
        ],
    }  # fmt: skip
    out = sb.clean_layout(spec, raw, assets={"abcdefgh12.png"})
    assert out["theme"] == {"primary": "#112233"}
    assert out["top"][0] == {"id": "head", "type": "header", "props": {"cta": "Buy"},
                             "style": {"pad": "l"}}  # fmt: skip
    home, dest, about = out["pages"]
    assert home["title"] == "Welcome" and home["blocks"][0]["hidden"] is True
    assert home["blocks"][0]["props"]["ticks"] == [{"text": "Fast"}]
    assert "hidden" not in dest["blocks"][0]
    assert about["slug"] == "about-us" and about["nav"] is True
    assert about["blocks"][0]["id"] != "h1"  # ids are unique across the layout
    assert sb.assets_in(out) == {"abcdefgh12.png"}

    def bad(change: Any, msg: str) -> None:
        r = copy.deepcopy(raw)
        change(r)
        with pytest.raises(sb.BuilderError, match=msg):
            sb.clean_layout(spec, r, assets={"abcdefgh12.png"})

    bad(lambda r: r["top"].append({"type": "header"}), "at most 1")
    bad(lambda r: r["top"].append({"type": "hero"}), "can't go there")
    bad(lambda r: r["pages"][0]["blocks"].append({"type": "magic"}), "no 'magic' block")
    bad(lambda r: r["pages"][0]["blocks"].append({"type": "destination_list"}), "its own page")
    bad(lambda r: r["pages"][2].update(slug="checkout"), "lower-case")
    bad(lambda r: r["pages"][2].update(title=" "), "a name")
    bad(lambda r: r["pages"].extend([{**r["pages"][2], "slug": "x"}] * 2), "At most 2 pages")
    bad(lambda r: r["pages"].append({**r["pages"][2], "title": "Again"}), "Two pages")
    bad(lambda r: r["theme"].update(primary="blue"), "#RRGGBB")
    bad(lambda r: r["top"][0]["props"].update(cta="x" * 21), "at most 20")
    bad(lambda r: r["top"][0]["props"].update(link="javascript:alert(1)"), "https://")
    bad(
        lambda r: r["pages"][0]["blocks"][0]["props"].update(image="asset:zzzzzzzz99.png"),
        "upload the picture again",
    )
    bad(
        lambda r: r["pages"][0]["blocks"][0]["props"].update(ticks=[{"text": "a"}] * 3),
        "at most 2 rows",
    )


def test_a_bad_builder_spec_is_refused_on_upload(admin: Session) -> None:
    broken = copy.deepcopy(SPEC)
    broken["blocks"][0]["fields"][0]["type"] = "hologram"
    r = upload(admin, make_zip({**MANIFEST, "key": "brokenb", "builder": broken}))
    assert r.status_code == 422, r.text


def _builder_shop(admin: Session) -> tuple[str, str, str]:
    t = upload(admin, make_zip({**MANIFEST, "key": "blocks", "builder": SPEC})).json()
    pid, _ = _shop_partner(admin)
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    r = admin.put(f"{API}/{pid}", json={"template_id": t["id"], "display_name": "Nova"})
    assert r.status_code == 200, r.text
    assert r.json()["builder"] and r.json()["builder_published_at"] is None
    link = admin.post(f"{API}/{pid}/preview").json()["url"]
    token = link.split("preview=")[1].split("#")[0]
    return pid, slug, token


def test_draft_publish_discard_and_history(admin: Session) -> None:
    pid, slug, token = _builder_shop(admin)
    c = admin.client
    b = admin.get(f"{API}/{pid}/builder").json()
    assert b["template"]["key"] == "blocks" and b["published"] is None and b["changed"]
    assert b["draft"]["top"][0]["props"]["cta"] == "Shop" and b["can_manage"]
    assert b["preview_url"].endswith(f"?preview={b['preview_token']}") and b["history"] == []

    # Never published: the shop shows the template's first starter.
    info = c.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()
    assert info["layout"]["top"][0]["props"]["cta"] == "Shop"

    draft = copy.deepcopy(b["draft"])
    draft["pages"][0]["blocks"][0]["props"]["title"] = "Summer sale"
    r = admin.put(f"{API}/{pid}/builder/draft", json={"layout": draft})
    assert r.status_code == 200 and r.json()["changed"], r.text
    bad = copy.deepcopy(draft)
    bad["theme"]["primary"] = "red"
    r = admin.put(f"{API}/{pid}/builder/draft", json={"layout": bad})
    assert r.status_code == 422 and "#RRGGBB" in r.text

    # The draft shows only through a preview link that asks for it.
    title = lambda x: x["layout"]["pages"][0]["blocks"][0]["props"]["title"]  # noqa: E731
    assert title(c.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()) == "Fly"
    info = c.get(f"{STORE}/stores/{slug}", params={"preview": token, "draft": True}).json()
    assert title(info) == "Summer sale"
    page = c.get(f"/s/{slug}/", params={"preview": token, "draft": "1"})
    assert page.status_code == 200 and "Summer sale" in page.text
    assert "Summer sale" not in c.get(f"/s/{slug}/", params={"draft": "1"}).text

    r = admin.post(f"{API}/{pid}/builder/publish", json={"note": "Sale banner"})
    assert r.status_code == 200, r.text
    out = r.json()
    assert not out["changed"] and out["published_at"] and out["history"][0]["note"] == "Sale banner"
    assert title(c.get(f"{STORE}/stores/{slug}", params={"preview": token}).json()) == "Summer sale"
    assert admin.get(f"{API}/{pid}").json()["builder_published_at"]

    # A change, then discarded: back to what is live.
    draft["pages"][0]["blocks"][0]["props"]["title"] = "Winter"
    assert admin.put(f"{API}/{pid}/builder/draft", json={"layout": draft}).json()["changed"]
    out = admin.post(f"{API}/{pid}/builder/discard").json()
    assert not out["changed"] and out["draft"]["pages"][0]["blocks"][0]["props"]["title"] == (
        "Summer sale"
    )

    # Publish again, then restore the first version into the draft.
    admin.put(f"{API}/{pid}/builder/draft", json={"layout": draft})
    out = admin.post(f"{API}/{pid}/builder/publish", json={}).json()
    assert len(out["history"]) == 2
    first = out["history"][1]["id"]
    out = admin.post(f"{API}/{pid}/builder/history/{first}/restore").json()
    assert out["changed"] and out["draft"]["pages"][0]["blocks"][0]["props"]["title"] == (
        "Summer sale"
    )
    assert admin.post(f"{API}/{pid}/builder/history/nope/restore").status_code == 404

    log = admin.get("/api/v1/audit-logs", params={"action": "storefront.layout_published"})
    assert log.status_code == 200 and len(log.json()["items"]) == 2, log.text


def test_pictures_of_the_shop(admin: Session) -> None:
    pid, slug, token = _builder_shop(admin)
    c = admin.client
    png = PNG + b"hero"
    r = admin.post(f"{API}/{pid}/builder/assets", files={"file": ("h.png", png, "image/png")})
    assert r.status_code == 201, r.text
    pic = r.json()
    assert pic["ref"] == f"asset:{pic['name']}"
    bad = admin.post(
        f"{API}/{pid}/builder/assets", files={"file": ("x.svg", b"<svg/>", "image/svg")}
    )
    assert bad.status_code == 422

    draft = admin.get(f"{API}/{pid}/builder").json()["draft"]
    draft["pages"][0]["blocks"][0]["props"]["image"] = pic["ref"]
    assert admin.put(f"{API}/{pid}/builder/draft", json={"layout": draft}).status_code == 200
    assert admin.get(f"{API}/{pid}/builder").json()["assets"][0]["name"] == pic["name"]

    # Served to the shop (only the shop's own pictures), and kept while in use.
    m = c.get(f"{STORE}/stores/{slug}/media/{pic['name']}", params={"preview": token})
    assert m.status_code == 200 and m.content == png
    assert m.headers["access-control-allow-origin"] == "*"
    assert c.get(f"{STORE}/stores/{slug}/media/abcdefgh12.png").status_code == 404
    r = admin.delete(f"{API}/{pid}/builder/assets/{pic['name']}")
    assert r.status_code == 422 and "uses this picture" in r.text

    admin.post(f"{API}/{pid}/builder/discard")
    assert admin.delete(f"{API}/{pid}/builder/assets/{pic['name']}").status_code == 204
    assert admin.get(f"{API}/{pid}/builder").json()["assets"] == []
    assert c.get(f"{STORE}/stores/{slug}/media/{pic['name']}").status_code == 404


def test_a_template_without_a_builder(admin: Session) -> None:
    t = upload(admin, make_zip()).json()
    pid, _ = _shop_partner(admin)
    admin.put(f"{API}/{pid}", json={"template_id": t["id"]})
    r = admin.get(f"{API}/{pid}/builder")
    assert r.status_code == 422 and "no builder" in r.text
    assert not admin.get(f"{API}/{pid}").json()["builder"]


def test_studio_ships_with_a_builder(client: Any) -> None:
    """The built-in Studio template's spec parses and every starter is a valid layout."""
    from app.services import storefront_templates as tpl

    settings = client.app.state.settings
    with client.app.state.database.session() as s:
        tpl.install_builtin(s, settings)
        s.commit()
        from sqlalchemy import select

        from app.models import StorefrontTemplate

        t = s.scalar(select(StorefrontTemplate).where(StorefrontTemplate.key == "studio"))
        assert t is not None
        spec = sb.spec_of(t.latest.manifest)
        assert spec is not None and len(spec.blocks) >= 25 and len(spec.presets) >= 3
        for p in spec.presets:
            out = sb.clean_layout(spec, p.layout, assets=set())
            assert out["pages"][0]["blocks"], p.key
            assert len(json.dumps(out)) < sb.MAX_BYTES
