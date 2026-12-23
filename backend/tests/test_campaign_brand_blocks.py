"""Dot pictures, chat bubbles and brand fonts in campaign emails (Tele.com templates)."""

from __future__ import annotations

import io

from PIL import Image

from app.services import campaign_dots as dots
from app.services import campaign_render as cr
from app.services.campaign_motion import FONT_DIR


def _design(blocks: list[dict], **settings: object) -> cr.Design:
    return cr.Design.model_validate(
        {"settings": settings, "blocks": [{"id": f"b{i}", **b} for i, b in enumerate(blocks)]}
    )


def test_every_dot_shape_is_a_clean_grid_and_draws():
    for name, grid in dots.SHAPES.items():
        assert len({len(r) for r in grid}) == 1, name
        assert set("".join(grid)) <= set(".ab"), name
    png = dots.render(dots.DotsSpec(s="globe", p="mixed"))
    img = Image.open(io.BytesIO(png))
    assert img.mode == "RGBA" and img.size == dots.size("globe")
    assert png == dots.render(dots.DotsSpec(s="globe", p="mixed"))  # same address, same picture


def test_dots_block_points_at_the_picture_on_this_server():
    d = _design([{"type": "dots", "props": {"shape": "heart", "palette": "pink", "width": 120}}])
    page = cr.render(d, subject="Hi", asset_base="https://app.example.com/")
    assert 'src="https://app.example.com/api/v1/c/d.png?s=heart&amp;p=pink"' in page.html
    bad = _design([{"type": "dots", "props": {"shape": "<x>", "palette": "nope"}}])
    assert "s=globe&amp;p=mixed" in cr.render(bad, subject="Hi").html


def test_chat_bubbles_sides_typing_and_plain_text():
    d = _design(
        [{"type": "chat", "props": {"messages": "Hey, where are you?\n> Lisbon!\n...\n\n"}}],
        heading_font="tele-display",
        font="funnel-sans",
    )
    page = cr.render(d, subject="Hi", asset_base="https://app.example.com")
    assert page.html.count("display:inline-block;max-width:82%") == 3
    assert "text-align:right" in page.html and "Lisbon!" in page.html
    text = cr.plain_text(d, "Unsubscribe", "View")
    assert "Hey, where are you?" in text and "> Lisbon!" in text


def test_brand_font_is_served_from_the_app_with_its_fallback():
    d = _design(
        [{"type": "heading", "props": {"text": "Made for your world"}}],
        heading_font="tele-display",
        font="funnel-sans",
    )
    html = cr.render(d, subject="Hi", asset_base="https://app.example.com").html
    assert "@font-face{font-family:'Tele Display';font-style:normal;font-weight:600" in html
    assert "https://app.example.com/api/v1/c/f/TeleDisplay-600.woff2" in html
    assert "family=Funnel+Sans" in html
    assert "'Tele Display','Funnel Sans'" in html
    for f in cr.BRAND_FONT_FILES:
        for ext in ("woff2", "ttf"):
            assert (FONT_DIR / f"{f}.{ext}").is_file()


def test_columns_take_a_colour_per_card_and_badge():
    d = _design(
        [
            {
                "type": "columns",
                "props": {
                    "items": [
                        {
                            "title": "A",
                            "background": "#A2F2EE",
                            "badge": "01",
                            "badge_color": "#55E0E0",
                        },
                        {"title": "B"},
                    ]
                },
            }
        ]
    )
    html = cr.render(d, subject="Hi").html
    assert "background:#A2F2EE;border-radius" in html
    assert "background:#55E0E0;color:#0F172A" in html


def test_big_numbers_and_tags():
    d = _design(
        [
            {
                "type": "stats",
                "props": {
                    "stats": "200+ | destinations\n24/7 | support\n\n",
                    "box_background": "#9FFC8E",
                },
            },
            {
                "type": "tags",
                "props": {"tags": "France, Italy\nJapan,<b>", "pill_color": "#000000"},
            },
            {"type": "stats", "props": {"stats": ""}},
        ]
    )
    page = cr.render(d, subject="Hi")
    assert page.html.count('class="kk-col" width="50%"') == 2
    assert "200+</div>" in page.html and "background:#9FFC8E" in page.html
    assert page.html.count("border-radius:999px;background:#000000") == 4
    assert "color:#FFFFFF" in page.html and "&lt;b&gt;" in page.html
    assert "200+ destinations" in page.text and "France · Italy · Japan · <b>" in page.text


def test_colour_box_and_card_options() -> None:
    from app.services import campaign_render as cr

    d = cr.Design.model_validate(
        {
            "blocks": [
                {
                    "id": "a",
                    "type": "text",
                    "props": {
                        "text": "Hi",
                        "box_color": "#000000",
                        "box_round": "top",
                        "box_padding": 40,
                    },
                },
                {
                    "id": "b",
                    "type": "columns",
                    "props": {
                        "text_color": "#C4C4BC",
                        "button_color": "#FFFFFF",
                        "image_pad": 16,
                        "valign": "middle",
                        "items": [
                            {
                                "asset": "tele/wrapup-ready.png",
                                "text": "Go",
                                "button_label": "Plans",
                                "button_url": "https://x.example",
                            }
                        ],
                    },
                },
            ]
        }
    )
    html = cr.render(d, subject="x", asset_base="https://app.example.com").html
    assert 'class="kk-box" style="background:#000000;border-radius:28px 28px 0 0' in html
    assert "padding:6px 40px 6px 40px" in html
    assert "https://app.example.com/api/v1/c/b/tele/wrapup-ready.png" in html
    assert 'valign="middle"' in html and "color:#C4C4BC" in html
    for f in ("wrapup-2026.gif", "wrapup-title.png", "wrapup-suitcase.gif", "wrapup-stat-sims.gif"):
        assert (cr.BRAND_ASSET_DIR / "tele" / f).is_file()
