"""The one-time code emails: lock picture, centred serif heading and the code in a box."""

from __future__ import annotations

import email

from app.services import mail
from app.services.mail_render import (
    TEMPLATE_BY_KEY,
    BrandInfo,
    Layout,
    has_code_box,
    render,
    sample_values,
)

BRAND = BrandInfo("Acme", "#2563EB", "#0F172A", "help@acme.example", None)
CODE_KEYS = ("login_code", "sign_in_code", "customer_login_code")


def _render(body: str, code: str = "482193", lock_src: str | None = "cid:lock") -> tuple[str, str]:
    _, page, text = render(
        Layout(), BRAND, subject="{{code}}", body=body, button_label=None, button_url=None,
        values={"code": code, "name": "Asha"}, lock_src=lock_src,
    )  # fmt: skip
    return page, text


def test_code_messages_use_the_code_box() -> None:
    for key in CODE_KEYS:
        body = TEMPLATE_BY_KEY[key].body
        assert has_code_box(body), key
        assert body.startswith("# Use verification code to continue"), key
        _, page, _ = render(
            Layout(), BRAND, subject="s", body=body, button_label=None, button_url=None,
            values=sample_values(key), lock_src="cid:lock",
        )  # fmt: skip
        assert 'src="cid:lock"' in page
        assert "border-radius:16px" in page and "font-size:44px" in page
        assert "Georgia" in page


def test_older_custom_wording_gets_the_look_too() -> None:
    for line in ("**`{{code}}`**", "`{{code}}`", "## {{code}}", "{{ code }}"):
        page, text = _render(f"# Your code\n\nUse this:\n\n{line}\n\nBye.")
        assert "font-size:44px" in page and ">482193</td>" in page, line
        assert "\n482193\n" in text and "#" not in text


def test_other_messages_keep_the_plain_look() -> None:
    page, _ = _render("# Hello\n\nYour code is `{{code}}` in a sentence.")
    assert "cid:lock" not in page and "font-size:44px" not in page and "Georgia" not in page
    assert not has_code_box(TEMPLATE_BY_KEY["welcome_user"].body)


def test_code_is_escaped() -> None:
    page, _ = _render("{{code}}", code="<b>1</b>")
    assert "<b>1</b>" not in page and "&lt;b&gt;1&lt;/b&gt;" in page


def test_lock_travels_inline_with_the_message() -> None:
    rendered = mail.Rendered("s", '<img src="cid:lock">', "t", None, None,
                             mail.LOCK_PNG.read_bytes())  # fmt: skip

    class Sender:
        from_email = "noreply@acme.example"
        reply_to = None

    msg = email.message_from_bytes(
        mail.build_message(Sender(), "Acme", "a@b.example", rendered).as_bytes()  # type: ignore[arg-type]
    )
    parts = [p for p in msg.walk() if p.get("Content-ID") == "<lock>"]
    assert len(parts) == 1 and parts[0].get_content_type() == "image/png"
