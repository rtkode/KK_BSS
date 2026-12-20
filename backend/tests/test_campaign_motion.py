"""Animated banners (motion blocks) and moving words in campaign emails."""

from __future__ import annotations

import io
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.services import campaign_motion as motion
from app.services import campaign_render as cr
from tests.conftest import Session
from tests.test_campaigns import API, _enable
from tests.test_network import partner_with_admin

BANNER = {
    "effect": "confetti",
    "text_animation": "pop",
    "badge": "This weekend",
    "title": "BLACK\nFRIDAY",
    "subtitle": "Up to 50% off",
    "font": "condensed",
    "color1": "#000000",
    "color2": "#262626",
    "text_color": "#ffffff",
    "accent": "#FACC15",
    "height": 220,
    "link": "https://shop.example.com/bf",
}


def _gif(data: bytes) -> Image.Image:
    img = Image.open(io.BytesIO(data))
    assert img.format == "GIF"
    return img


@pytest.mark.parametrize("fx", motion.EFFECTS)
def test_every_effect_makes_a_looping_gif_that_starts_finished(fx: str) -> None:
    spec = motion.MotionSpec(
        fx=fx, ta="rise", t="Summer sale", s="Europe 10 GB for 19", b="New", h=180
    )
    img = _gif(motion.render(spec))
    assert img.size == (600, 180)
    assert img.n_frames > 1
    # Outlook shows only the first frame: it is the finished picture, so its words are there.
    first = img.convert("RGB")
    assert first.getextrema() != ((0, 0), (0, 0), (0, 0))


def test_still_banner_and_countdown() -> None:
    assert _gif(motion.render(motion.MotionSpec(fx="none", ta="none", t="Hi"))).n_frames == 1
    now = datetime(2026, 11, 20, 12, 0, tzinfo=UTC)
    spec = motion.MotionSpec(fx="none", ta="none", t="Ends in", u="2026-11-27T23:59")
    img = _gif(motion.render(spec, now))
    assert img.n_frames == 60  # one frame a second, played once
    # A countdown is remade each minute; other pictures never change.
    assert spec.key(now) != spec.key(now.replace(minute=1))
    plain = motion.MotionSpec(t="Hi")
    assert plain.key(now) == plain.key(now.replace(minute=1))


def test_spec_checks_its_values() -> None:
    with pytest.raises(ValueError):
        motion.MotionSpec(c1="red")
    with pytest.raises(ValueError):
        motion.MotionSpec(u="next friday")
    with pytest.raises(ValueError):
        motion.MotionSpec(t="x" * 61)
    assert motion.MotionSpec(c1="abcdef").c1 == "#ABCDEF"


def test_block_renders_an_absolute_picture_link_with_its_settings() -> None:
    design = cr.Design.model_validate({"blocks": [{"id": "m", "type": "motion", "props": BANNER}]})
    page = cr.render(design, subject="BF", asset_base="https://mail.example.com/")
    src = page.html.split('src="', 1)[1].split('"', 1)[0].replace("&amp;", "&")
    url = urlparse(src)
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://mail.example.com/api/v1/c/m.gif"
    q = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert q["fx"] == "confetti" and q["t"] == "BLACK\nFRIDAY" and q["tc"] == "FFFFFF"
    spec = motion.MotionSpec.model_validate(q)
    assert spec.f == "condensed" and spec.h == 220
    assert 'href="https://shop.example.com/bf"' in page.html
    assert 'alt="BLACK FRIDAY - Up to 50% off"' in page.html
    assert "BLACK FRIDAY" in page.text and "https://shop.example.com/bf" in page.text


def test_moving_words_are_classes_with_keyframes() -> None:
    design = cr.Design.model_validate(
        {
            "blocks": [
                {
                    "id": "h",
                    "type": "hero",
                    "props": {
                        "title": "Hi",
                        "subtitle": "There",
                        "animate": "pop",
                        "button_label": "Go",
                        "button_url": "https://x.example",
                        "button_animate": "pulse",
                    },
                },
                {
                    "id": "b",
                    "type": "button",
                    "props": {"url": "https://x.example", "animate": "wiggle"},
                },
                {"id": "o", "type": "offer", "props": {"code": "X1", "animate": "nope"}},
            ]
        }
    )
    html = cr.render(design, subject="x").html
    assert "@keyframes kk-pop" in html and "prefers-reduced-motion" in html
    assert '<h1 class="kk-a-pop"' in html and '<p class="kk-a-rise2"' in html
    assert 'class="kk-a-pulse"' in html and 'class="kk-a-wiggle"' in html
    assert html.count('class="kk-a-') == 4  # an unknown value adds nothing


def test_picture_address_serves_and_keeps_the_gif(client: TestClient, admin: Session) -> None:
    q = cr.motion_query(BANNER)
    r = client.get(f"/api/v1/c/m.gif?{q}")
    assert r.status_code == 200 and r.headers["content-type"] == "image/gif"
    assert "immutable" in r.headers["cache-control"]
    assert _gif(r.content).n_frames > 1
    again = client.get(f"/api/v1/c/m.gif?{q}")
    assert again.content == r.content
    bad = client.get("/api/v1/c/m.gif?c1=notacolour")
    assert bad.status_code == 422
    cd = client.get("/api/v1/c/m.gif?fx=none&ta=none&t=Ends&u=2030-01-01T00:00")
    assert cd.status_code == 200 and "max-age=60" in cd.headers["cache-control"]

    # A template with a motion block saves and previews with the picture's full address.
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    d = {"blocks": [{"id": "m", "type": "motion", "props": BANNER}]}
    r = acme.post(f"{API}/templates", json={"name": "BF", "subject": "BF", "design": d})
    assert r.status_code == 201, r.text
    assert not r.json()["problems"]
    page = acme.post(f"{API}/templates/preview", json={"design": d, "subject": "BF"}).json()["html"]
    assert "http://testserver/api/v1/c/m.gif?fx=confetti" in page


@pytest.mark.parametrize("face", ["luxe", "italic", "elegant", "modern", "serif"])
def test_premium_lettering_draws_spaced_caps_and_a_fine_badge(face: str) -> None:
    spec = motion.MotionSpec(
        fx="gold", ta="rise", t="Black Friday", s="Up to 50% off", b="Private sale", f=face, h=260
    )
    img = _gif(motion.render(spec))
    assert img.size == (600, 260) and img.n_frames > 1
    still = motion.MotionSpec(fx="none", ta="none", t="Ends in", f=face, u="2026-11-27T23:59")
    assert _gif(motion.render(still, datetime(2026, 11, 20, tzinfo=UTC))).n_frames == 60


def test_premium_design_uses_web_fonts_and_fine_styles() -> None:
    design = cr.Design.model_validate(
        {
            "settings": {
                "font": "montserrat",
                "heading_font": "playfair-display",
                "heading_weight": 500,
                "heading_spacing": 1,
                "button_caps": True,
            },
            "blocks": [
                {"id": "h", "type": "heading", "props": {"text": "Hi", "eyebrow": "Members only"}},
                {
                    "id": "o",
                    "type": "offer",
                    "props": {"code": "GOLD", "code_style": "line", "border": "#E3D6C1"},
                },
                {
                    "id": "c",
                    "type": "columns",
                    "props": {"card_border": "#3A3226", "items": [{"title": "A"}]},
                },
                {"id": "b", "type": "button", "props": {"url": "https://x.example"}},
            ],
        }
    )
    html = cr.render(design, subject="x").html
    assert "fonts.googleapis.com/css2?family=Playfair+Display" in html
    assert "family=Montserrat" in html
    assert "'Playfair Display'" in html and "font-weight:500;letter-spacing:1px" in html
    assert ">Members only</div>" in html
    assert "border:1px solid #E3D6C1" in html and "letter-spacing:6px" in html
    assert "dashed" not in html and "border:1px solid #3A3226" in html
    assert "text-transform:uppercase" in html
    with pytest.raises(ValueError):
        cr.Design.model_validate({"settings": {"font": "comic-sans"}})


def test_modern_lettering_on_a_colour_mesh_settles_and_stays() -> None:
    still = motion.MotionSpec(
        fx="none", ta="rise", t="Hello", s="There", b="New", f="clean", g="mesh"
    )
    img = _gif(motion.render(still))
    assert img.n_frames > 1 and "loop" not in img.info  # comes in once, then stays
    moving = motion.MotionSpec(fx="sparkle", ta="rise", t="Hello", f="warm", g="mesh")
    assert _gif(motion.render(moving)).info.get("loop") == 0
    clock = motion.MotionSpec(fx="none", t="Ends in", f="clean", u="2026-11-27T23:59")
    assert _gif(motion.render(clock, datetime(2026, 11, 20, tzinfo=UTC))).n_frames == 60
    with pytest.raises(ValueError):
        motion.MotionSpec(g="radial")


def test_summary_rows_link_buttons_and_soft_codes() -> None:
    design = cr.Design.model_validate(
        {
            "blocks": [
                {
                    "id": "s",
                    "type": "summary",
                    "props": {
                        "title": "Your order",
                        "rows": "Europe 10 GB | €19.00\nDiscount | -€3.80\n\nNote only",
                        "total": "Total | €15.20",
                    },
                },
                {
                    "id": "b",
                    "type": "button",
                    "props": {"label": "Learn more", "url": "https://x.example", "style": "link"},
                },
                {
                    "id": "o",
                    "type": "button",
                    "props": {"label": "Go", "url": "https://x.example", "style": "outline"},
                },
                {"id": "c", "type": "offer", "props": {"code": "SAVE", "code_style": "soft"}},
            ]
        }
    )
    page = cr.render(design, subject="x")
    assert "Your order" in page.html and "€19.00" in page.html and "Note only" in page.html
    assert "font-weight:700" in page.html.split("Total", 1)[1][:400]
    assert "Learn more&nbsp;&rsaquo;</a>" in page.html
    assert "background:transparent" in page.html
    assert "letter-spacing:3px" in page.html
    assert "Europe 10 GB: €19.00" in page.text and "Total: €15.20" in page.text
    assert cr.summary_rows("a|b\nc") == [("a", "b"), ("c", "")]


def test_header_logo_follows_the_background() -> None:
    """Header logo: the dark-theme logo on dark rows, the light-theme logo on light ones."""
    from app.services import campaign_render as cr

    def page(
        settings: dict[str, object], props: dict[str, object], dark: str | None = "https://x/d.png"
    ) -> str:
        d = cr.Design.model_validate(
            {"settings": settings, "blocks": [{"id": "h", "type": "header", "props": props}]}
        )
        return cr.render(d, subject="s", logo_url="https://x/l.png", logo_dark_url=dark).html

    assert "https://x/l.png" in page({}, {}) and "https://x/d.png" not in page({}, {})
    night = {"background": "#000000", "content_background": "#000000"}
    assert "https://x/d.png" in page(night, {}) and "https://x/l.png" not in page(night, {})
    assert "https://x/d.png" in page({}, {"background": "#111111"})
    assert "https://x/l.png" in page(night, {"logo_theme": "light"})
    assert "https://x/d.png" in page({}, {"logo_theme": "dark"})
    assert "https://x/l.png" in page(night, {}, dark=None)  # no dark-theme logo: the usual one
    assert "https://x/l.png" not in page({}, {"use_logo": False})
