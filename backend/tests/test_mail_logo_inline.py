"""The logo travels inside a sent email as an embedded picture, never as a logo.png attachment."""

import email

from app.services import mail

PNG = mail.LOCK_PNG.read_bytes()


class Sender:
    from_email = "noreply@acme.example"
    reply_to = None


def _parts(html: str) -> list[email.message.Message]:
    rendered = mail.Rendered("s", html, "t", (PNG, "png"))
    msg = email.message_from_bytes(
        mail.build_message(Sender(), "Acme", "a@b.example", rendered).as_bytes()  # type: ignore[arg-type]
    )
    return [p for p in msg.walk() if p.get_content_maintype() == "image"]


def test_logo_is_embedded_without_a_file_name() -> None:
    parts = _parts('<img src="cid:logo">')
    assert len(parts) == 1
    p = parts[0]
    assert p.get("Content-ID") == "<logo>"
    assert p.get_filename() is None
    assert (p.get_content_disposition() or "inline") == "inline"


def test_logo_left_out_when_the_message_does_not_show_it() -> None:
    assert _parts("<p>No logo in this layout</p>") == []
