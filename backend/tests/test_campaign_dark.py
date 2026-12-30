"""Campaign emails keep their margins and, in Gmail's dark mode, their designed colours."""

from __future__ import annotations

import re

from app.services import campaign_dark as dark
from app.services import campaign_render as cr


def _page(blocks: list[dict], **settings: object) -> str:
    d = cr.Design.model_validate(
        {"settings": settings, "blocks": [{"id": f"b{i}", **b} for i, b in enumerate(blocks)]}
    )
    return cr.render(d, subject="Hi", asset_base="https://app.example.com").html


def _bare(page: str) -> str:
    return re.sub(r"<style>.*?</style>|<[^>]+>", "", page, flags=re.S)


BOXED = {
    "type": "columns",
    "props": {
        "box_color": "#000000",
        "text_color": "#C4C4BC",
        "button_color": "#FFFFFF",
        "items": [
            {
                "asset": "tele/wrapup-ready.png",
                "text": "Hello {{first_name|you}} & co",
                "button_label": "Go",
                "button_url": "https://x.example",
            },
            {"asset": "tele/wrapup-suitcase.gif"},
        ],
    },
}


def test_columns_line_up_without_negative_margins():
    for n in (1, 2, 3):
        sides = [cr._gutter(i, n, 14)[1].split() for i in range(n)]
        assert sides[0][3] == "0px" and sides[-1][1] == "0px"
        assert len({int(s[1][:-2]) + int(s[3][:-2]) for s in sides}) == 1
    page = _page([BOXED, {"type": "stats", "props": {"stats": "1 | a\n2 | b\n3 | c"}}])
    assert "calc(" not in page and "margin:0 -" not in page
    assert page.count('class="kk-col kk-end"') == 2


def test_stand_in_gives_the_colour_back():
    for ink, back in (("#C4C4BC", "#000000"), ("#65665E", "#FFE9FE"), ("#000000", "#FFFFFF")):
        v = dark.stand_in(ink, back)
        got = [abs(int(v[i : i + 2], 16) - int(back[i : i + 2], 16)) for i in (1, 3, 5)]
        assert got == [int(ink[i : i + 2], 16) for i in (1, 3, 5)]


def test_colour_boxes_keep_their_colours_in_gmail():
    page = _page([BOXED])
    assert "u + .body .kk-ink{" in page
    assert "u + .body .kk-b000000{background-image:linear-gradient(#000000,#000000)" in page
    assert '<body class="body"' in page and "{{first_name|you}} &amp; co" in page
    # Pictures stay outside the blended layers.
    assert not re.search(r'<(span|div) class="kk-ink[^>]*>(?:(?!</\1>).)*<img', page, re.S)
    assert _bare(page) == _bare(_page([BOXED], keep_colors=False))


def test_other_designs_only_when_asked():
    text = {"type": "text", "props": {"text": "Hi **you**\n\n- one\n- two"}}
    assert "kk-ink" not in _page([text])
    on = _page([text], keep_colors=True)
    assert "kk-ink" in on and _bare(on) == _bare(_page([text]))


def test_markup_that_does_not_nest_is_left_alone():
    page = "<html><head></head><body><div><b>x</div></b></body></html>"
    assert dark.keep_colors(page) == page


def test_coloured_areas_and_vivid_words_are_left_to_gmail():
    def words(props: dict) -> str:
        return _page([{"type": "text", "props": {"text": "Zebra", **props}}], keep_colors=True)

    layered = '<span class="kk-ink kk-c'
    assert layered in words({"color": "#65665E"})
    assert layered not in words({"color": "#65665E", "box_color": "#55E0E0"}).split("Zebra")[0]
    assert layered not in words({"color": "#635BFF"}).split("Zebra")[0]
