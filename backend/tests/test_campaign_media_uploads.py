"""GIF and SVG pictures in emails (logos, template images) and the brand's own picture files."""

from __future__ import annotations

import io
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from app.services import campaign_render as cr
from app.services import media

SVG = (
    b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">'
    b'<rect width="40" height="20" fill="#02C473"/></svg>'
)


def _gif() -> bytes:
    out = io.BytesIO()
    frames = [Image.new("RGB", (8, 8), c) for c in ("red", "blue")]
    frames[0].save(out, "GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    return out.getvalue()


def _settings(tmp_path):
    return SimpleNamespace(media_dir=tmp_path, max_upload_bytes=1024 * 1024)


def test_svg_is_saved_as_a_sharp_png(tmp_path):
    name = media.save_image(_settings(tmp_path), SVG, allow_ico=False, allow_svg=True)
    assert name.endswith(".png")
    img = Image.open(tmp_path / name)
    assert img.size == (120, 60)  # drawn 3x for sharp screens


def test_svg_needs_the_switch_and_no_outside_files(tmp_path):
    with pytest.raises(media.MediaError):
        media.save_image(_settings(tmp_path), SVG, allow_ico=False)
    linked = SVG.replace(b"<rect", b'<image href="https://evil.example/x.png"/><rect')
    with pytest.raises(media.MediaError, match="outside files"):
        media.save_image(_settings(tmp_path), linked, allow_ico=False, allow_svg=True)


def test_gif_kept_animated_only_where_allowed(tmp_path):
    gif = _gif()
    with pytest.raises(media.MediaError, match="Upload a PNG, JPG or WebP"):
        media.save_image(_settings(tmp_path), gif, allow_ico=False)
    name = media.save_image(_settings(tmp_path), gif, allow_ico=False, allow_gif=True)
    assert name.endswith(".gif") and (tmp_path / name).read_bytes() == gif


def test_brand_pictures_render_from_this_server():
    d = cr.Design.model_validate(
        {
            "blocks": [
                {"id": "h", "type": "header", "props": {"asset": "tele/logo-black.png"}},
                {"id": "i", "type": "image", "props": {"asset": "tele/globe.gif"}},
                {"id": "x", "type": "image", "props": {"asset": "../../etc/passwd"}},
            ]
        }
    )
    html = cr.render(d, subject="Hi", asset_base="https://app.example.com").html
    assert 'src="https://app.example.com/api/v1/c/b/tele/logo-black.png"' in html
    assert 'src="https://app.example.com/api/v1/c/b/tele/globe.gif"' in html
    assert "passwd" not in html
    for f in (
        "logo-black.png",
        "logo-white.png",
        "logo-pink.png",
        "globe.gif",
        "palm.gif",
        "heart.png",
    ):
        assert (cr.BRAND_ASSET_DIR / "tele" / f).is_file()


def test_brand_picture_route(client: TestClient):
    r = client.get("/api/v1/c/b/tele/globe.gif")
    assert r.status_code == 200 and r.headers["content-type"] == "image/gif"
    assert r.content[:6] == b"GIF89a"
    assert client.get("/api/v1/c/b/tele/nope.png").status_code == 404
    assert client.get("/api/v1/c/b/tele/..%2Fx.png").status_code == 404


def test_pictures_travel_inside_the_mail_when_the_app_is_not_public(tmp_path):
    from email.message import EmailMessage

    from app.services import campaign_pictures as pics

    for base in ("https://app.tele.com", "http://32.236.117.243", "http://telkolab.orexplay.com"):
        assert pics.reachable(base), base
    for base in ("http://localhost:8000", "https://localhost", "http://testserver",
                 "https://192.168.1.4", "https://mac.local", "http://127.0.0.1:8000"):  # fmt: skip
        assert not pics.reachable(base), base
    settings = SimpleNamespace(
        media_dir=tmp_path, max_upload_bytes=1 << 20, instance_dir=tmp_path, public_base_url=None
    )
    up = media.save_image(settings, _gif(), allow_ico=False, allow_gif=True)
    page = (
        '<img src="http://localhost:8000/api/v1/c/b/tele/globe.gif">'
        f'<img src="http://localhost:8000/api/v1/media/{up}">'
        '<img src="http://localhost:8000/api/v1/c/b/tele/globe.gif">'
        '<img src="http://localhost:8000/api/v1/c/d.png?s=heart&amp;p=pink">'
        '<img src="https://cdn.example.com/x.png">'
        '<a href="http://localhost:8000/api/v1/c/c/tok/1">link</a>'
    )
    out, pictures = pics.inline(settings, page, "http://localhost:8000")
    assert out.count("cid:pic1") == 2 and "cid:pic2" in out and "cid:pic3" in out
    assert "https://cdn.example.com/x.png" in out and "/api/v1/c/c/tok/1" in out
    assert [p.subtype for p in pictures] == ["gif", "gif", "png"]
    # A public site: every picture of this app is linked from it (also ones saved with
    # http://localhost from the designer), nothing travels as a part of the message.
    out, carried = pics.inline(settings, page, "https://app.tele.com")
    assert carried == [] and 'src="http://localhost' not in out
    assert out.count('src="https://app.tele.com/api/v1/c/b/tele/globe.gif"') == 2
    assert f'src="https://app.tele.com/api/v1/media/{up}"' in out
    assert "https://cdn.example.com/x.png" in out
    # https wins over http; PUBLIC_BASE_URL is used when the site itself isn't public.
    settings.public_base_url = "https://telkolab.orexplay.com"
    out, _ = pics.inline(settings, page, "http://localhost:8000", "http://32.236.117.243")
    assert out.count("https://telkolab.orexplay.com/api/v1/c/b/tele/globe.gif") == 2
    settings.public_base_url = None

    msg = EmailMessage()
    msg.set_content("hi")
    pics.add_html(msg, settings, page, "http://localhost:8000")
    parts = [p for p in msg.walk() if p.get("Content-ID")]
    assert [p["Content-ID"] for p in parts] == ["<pic1>", "<pic2>", "<pic3>"]
    assert all(p.get_filename() is None for p in parts)


def test_app_store_badges_block():
    d = cr.Design.model_validate(
        {
            "settings": {"content_background": "#000000"},
            "blocks": [
                {
                    "id": "a",
                    "type": "apps",
                    "props": {
                        "app_store_url": "https://apps.apple.com/app/tele",
                        "show_play_store": False,
                    },
                }
            ],
        }
    )
    page = cr.render(d, subject="Hi", asset_base="https://app.example.com")
    assert 'src="https://app.example.com/api/v1/c/b/stores/app-store-white.png"' in page.html
    assert 'href="https://apps.apple.com/app/tele"' in page.html and "google-play" not in page.html
    assert "Download on the App Store: https://apps.apple.com/app/tele" in page.text
    for f in ("app-store", "google-play"):
        for theme in ("black", "white"):
            assert (cr.BRAND_ASSET_DIR / "stores" / f"{f}-{theme}.png").is_file()


def test_image_library_lists_the_brand_pictures(admin):
    from tests.test_campaigns import _enable
    from tests.test_network import partner_with_admin

    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    items = acme.get("/api/v1/campaigns/assets").json()
    groups = {a["url"]: a["group"] for a in items}
    assert groups["/api/v1/c/b/tele/globe.gif"] == "Tele.com"
    assert groups["/api/v1/c/b/stores/google-play-black.png"] == "App stores"
    assert acme.delete("/api/v1/campaigns/assets/b:tele/globe.gif").status_code in (404, 405)
