"""Keeping a campaign email's designed colours when Gmail is in dark mode.

The Gmail app on iPhone turns every colour round in dark mode: a black panel becomes white and
white words become black, while pictures stay as they are, so a picture drawn for a black panel
shows up as a black slab on a white one. `keep_colors()` adds rules, in a style block only Gmail
reads (`u + .body`, from the <u> Gmail puts before the message), that bring the design back:

- a background colour is repeated as a one-colour gradient, which Gmail doesn't turn round;
- words sit in two layers blended by difference. The inner one takes the words (in a stand-in
  colour) away from its own black background: Gmail turns both round together, so the result is
  the same in light and dark. The outer one takes that away from the real background, which gives
  the designed colour. If an app drops the gradient, difference still leaves words that stand out.

Nothing changes in other mail apps, or in Gmail without style blocks: the rules just don't apply.
Left to Gmail, which keeps them readable on its own: everything on a photo, a gradient or a
mid-tone colour (the difference would be too faint there), and words in a vivid colour (Gmail
only shifts their shade).
See https://www.hteumeuleu.com/2021/fixing-gmail-dark-mode-css-blend-modes/
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from html.parser import HTMLParser

_VOID = {"br", "img", "hr", "meta", "link", "input", "col", "wbr", "area", "source"}
_INLINE = {"a", "span", "strong", "em", "b", "i", "u", "s", "small", "sup", "sub", "br", "font"}
_BLOCKS = {"div", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li"}
_HEX = re.compile(r"#[0-9A-Fa-f]{6}$")
_BG = re.compile(r"(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)", re.I)
_BG_IMAGE = re.compile(r"(?:^|;)\s*background(?:-image)?\s*:[^;]*(?:url|gradient)\(", re.I)
_COLOR = re.compile(r"(?:^|;)\s*color\s*:\s*([^;]+)", re.I)
_FADED = re.compile(r"(?:^|;)\s*opacity\s*:\s*0?\.\d", re.I)
_HIDDEN = re.compile(r"display\s*:\s*none", re.I)
_BODY = re.compile(r"(<body\b.*</body>)", re.S)


@dataclass
class _El:
    tag: str
    raw: str  # the start tag as written
    style: str = ""
    children: list[_El | str] = field(default_factory=list)
    end: str = ""

    def mark(self, cls: str) -> None:
        if re.search(r'\sclass="', self.raw):
            self.raw = re.sub(r'(\sclass=")', rf"\g<1>{cls} ", self.raw, count=1)
        else:
            self.raw = re.sub(r"^<([\w-]+)", rf'<\1 class="{cls}"', self.raw)

    def html(self) -> str:
        return self.raw + _join(self.children) + self.end


def _join(nodes: list[_El | str]) -> str:
    return "".join(n if isinstance(n, str) else n.html() for n in nodes)


class _Tree(HTMLParser):
    """The markup as a tree that writes back exactly as it came."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.root = _El("", "")
        self.open = [self.root]
        self.broken = False

    def _start(self, tag: str, attrs: list[tuple[str, str | None]]) -> _El:
        el = _El(tag, self.get_starttag_text() or "", dict(attrs).get("style") or "")
        self.open[-1].children.append(el)
        return el

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        el = self._start(tag, attrs)
        if tag not in _VOID:
            self.open.append(el)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._start(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if self.open[-1].tag != tag:
            self.broken = True  # markup of the author's own that doesn't nest: leave the page be
            return
        self.open.pop().end = f"</{tag}>"

    def handle_data(self, data: str) -> None:
        self.open[-1].children.append(data)

    def handle_entityref(self, name: str) -> None:
        self.handle_data(f"&{name};")

    def handle_charref(self, name: str) -> None:
        self.handle_data(f"&#{name};")

    def handle_comment(self, data: str) -> None:
        self.handle_data(f"<!--{data}-->")


def _hex(pattern: re.Pattern[str], style: str) -> str | None:
    found = pattern.findall(style)
    value = found[-1].strip() if found else ""
    return value.upper() if _HEX.match(value) else None


def stand_in(ink: str, back: str) -> str:
    """The colour whose difference from `back` is `ink`."""
    out = "#"
    for c, b in zip(_channels(ink), _channels(back), strict=True):
        out += f"{b - c if c <= b else min(255, b + c):02X}"
    return out


def _channels(color: str) -> list[int]:
    return [int(color[i : i + 2], 16) for i in (1, 3, 5)]


def _plain_back(color: str) -> bool:
    """Near white or near black: a background words can be blended against."""
    return min(_channels(color)) >= 0xC0 or max(_channels(color)) <= 0x40


def _vivid(color: str | None) -> bool:
    if not color:
        return False
    lo, hi = min(_channels(color)), max(_channels(color))
    return hi - lo > 80 and 0.25 < (lo + hi) / 510 < 0.75


def _only_words(node: _El | str) -> bool:
    if isinstance(node, str):
        return not node.startswith("<!--")
    return (
        node.tag in _INLINE | _BLOCKS
        and not _BG.search(node.style)
        and not _BG_IMAGE.search(node.style)
        and not _HIDDEN.search(node.style)
        and not _vivid(_hex(_COLOR, node.style))
        and all(_only_words(c) for c in node.children)
    )


def _has_words(node: _El | str) -> bool:
    if isinstance(node, str):
        return bool(re.sub(r"&(?:nbsp|zwnj|#\d+);", "", node).strip())
    return any(_has_words(c) for c in node.children)


def _has_block(node: _El | str) -> bool:
    return isinstance(node, _El) and (node.tag in _BLOCKS or any(map(_has_block, node.children)))


class _Keeper:
    def __init__(self) -> None:
        self.rules: dict[str, str] = {}

    def _rule(self, cls: str, css: str) -> str:
        self.rules[f".{cls}"] = css
        return cls

    def _ink(self, ink: str, back: str) -> str:
        v = stand_in(ink, back)
        return self._rule(f"kk-c{v[1:]}", f"color:{v}!important")

    def _recolor(self, nodes: list[_El | str], back: str) -> None:
        for n in nodes:
            if isinstance(n, _El):
                own = _hex(_COLOR, n.style)
                if own:
                    n.mark(self._ink(own, back))
                self._recolor(n.children, back)

    def _layer(self, run: list[_El | str], ink: str, back: str, alone: bool) -> _El:
        block = any(map(_has_block, run))
        tag = "div" if block else "span"
        show = ' style="display:block"' if alone and not block else ""
        self._recolor(run, back)
        inner = _El(tag, f'<{tag} class="kk-ink {self._ink(ink, back)}"{show}>', "", run)
        inner.end = f"</{tag}>"
        return _El(tag, f'<{tag} class="kk-ink"{show}>', "", [inner], f"</{tag}>")

    def walk(self, el: _El, ink: str, back: str | None) -> None:
        if _HIDDEN.search(el.style):
            return
        ink = _hex(_COLOR, el.style) or ink
        if _BG_IMAGE.search(el.style):
            return
        elif own := _hex(_BG, el.style):
            if not _plain_back(own):
                return
            back = own
            css = f"background-image:linear-gradient({own},{own})!important"
            if el.tag == "body":
                self.rules[""] = css
            else:
                el.mark(self._rule(f"kk-b{own[1:]}", css))
        if back and _FADED.search(el.style):
            # A faded element blends on its own, away from the background behind it.
            el.mark(self._rule("kk-solid", "opacity:1!important"))
        out: list[_El | str] = []
        run: list[_El | str] = []
        beside = any(
            isinstance(c, _El) and c.tag in _INLINE | {"img"} and not _only_words(c)
            for c in el.children
        )
        alone = not beside and not (el.tag in _INLINE and "block" not in el.style)

        def flush() -> None:
            if back and not _vivid(ink) and any(map(_has_words, run)):
                out.append(self._layer(list(run), ink, back, alone))
            else:
                out.extend(run)
            run.clear()

        for c in el.children:
            if _only_words(c):
                run.append(c)
                continue
            flush()
            out.append(c)
            if isinstance(c, _El):
                self.walk(c, ink, back)
        flush()
        el.children = out

    def style(self) -> str:
        css = "u + .body .kk-ink{background:#000000!important;mix-blend-mode:difference}"
        for cls, rule in self.rules.items():
            css += f"u + .body{' ' + cls if cls else ''}{{{rule}}}"
        return f"<style>{css}</style>"


def keep_colors(page: str) -> str:
    """The page with the Gmail-only layers and rules added; as it was if it can't be read."""
    found = _BODY.search(page)
    if not found:
        return page
    tree = _Tree()
    tree.feed(found.group(1))
    tree.close()
    if tree.broken or len(tree.open) != 1:
        return page
    keeper = _Keeper()
    keeper.walk(tree.root, "#000000", None)
    head = page[: found.start()].replace("</head>", keeper.style() + "</head>", 1)
    return head + tree.root.html() + page[found.end() :]
