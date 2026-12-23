"""The copy icon beside a promo code in campaign emails, and the page that copies the code."""

from __future__ import annotations

import io

import pytest
from PIL import Image

from app.services import campaign_copy as copying
from app.services import campaign_pictures as pictures
from app.services import campaign_render as cr
from tests.conftest import make_settings

BASE = "https://app.example.com"


def _page(code: str, **props: object) -> cr.Rendered:
    design = cr.Design.model_validate(
        {"blocks": [{"id": "o", "type": "offer", "props": {"code": code, **props}}]}
    )
    return cr.render(design, subject="Hi", asset_base=BASE, track_links=True, lang="es")


@pytest.mark.parametrize("style", ["dashed", "line", "soft"])
def test_every_code_style_has_the_icon_in_its_colour(style: str) -> None:
    page = _page("EURO-20", code_style=style, accent="#0A7F5A")
    assert f'src="{BASE}/api/v1/c/k.png?c=0A7F5A"' in page.html
    assert f'href="{BASE}/api/v1/c/k?c=EURO-20&amp;a=0A7F5A&amp;l=es"' in page.html
    assert page.links == []  # link numbers of campaigns already being sent don't move


def test_a_personal_code_is_put_in_the_link() -> None:
    html = _page("{{attr_offer_code|NEXT25}}").html
    assert "/c/k?c=NEXT25&amp;" in cr.fill(html, {})
    assert "/c/k?c=MINE-7&amp;" in cr.fill(html, {"attr_offer_code": "MINE-7"})
    odd = cr.fill(html, {"attr_offer_code": 'A&b=" <x>'})
    assert "/c/k?c=A%26b%3D%22%20%3Cx%3E&amp;" in odd


def test_no_icon_without_a_real_code() -> None:
    assert "/c/k" not in _page("").html
    assert "/c/k" not in _page("No code needed!").html


def test_icon_picture_and_when_it_travels_inside_the_email(tmp_path) -> None:  # type: ignore[no-untyped-def]
    img = Image.open(io.BytesIO(copying.render(copying.IconSpec(c="EA580C"))))
    assert img.mode == "RGBA" and img.size == (72, 72)
    assert img.getpixel((0, 0))[3] == 0  # type: ignore[index]
    html = '<img src="http://localhost:8080/api/v1/c/k.png?c=EA580C">'
    page, carried = pictures.inline(make_settings(tmp_path), html, "http://localhost:8080")
    assert page == '<img src="cid:pic1">' and carried[0].subtype == "png"


def test_copy_page_shows_only_codes(client) -> None:  # type: ignore[no-untyped-def]
    r = client.get("/api/v1/c/k?c=EURO-20&a=0A7F5A&l=es")
    assert r.status_code == 200 and 'data-code="EURO-20"' in r.text and "Copiar código" in r.text
    assert "script-src 'self'" in r.headers["content-security-policy"]
    for bad in ("", "<script>", "Call 555 now", "x" * 41):
        assert client.get("/api/v1/c/k", params={"c": bad}).status_code == 404
    odd = client.get("/api/v1/c/k", params={"c": "OK", "a": '"><b>', "l": "../x"})
    assert odd.status_code == 200 and "<b>" not in odd.text
    assert client.get("/api/v1/c/k.js").headers["content-type"].startswith("text/javascript")
    assert client.get("/api/v1/c/k.png?c=0A7F5A").headers["content-type"] == "image/png"
    assert client.get("/api/v1/c/k.png?c=red").status_code == 422


def test_copy_icon_can_be_switched_off_and_code_selects_whole() -> None:
    from app.services import campaign_render as cr

    def page(props: dict) -> str:
        d = cr.Design.model_validate({"blocks": [{"id": "o", "type": "offer", "props": props}]})
        return cr.render(d, subject="Hi", asset_base="https://app.example.com").html

    on = page({"code": "HNY50"})
    off = page({"code": "HNY50", "copy_icon": False})
    assert "/api/v1/c/k" in on and "/api/v1/c/k" not in off
    assert 'style="user-select:all;-webkit-user-select:all">HNY50</span>' in off
