"""Marketing > Mail settings: campaigns' own server, sender and brand, each falling back to the
account's main mail settings and Branding when not set."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session
from tests.test_campaigns import API, _approved, _customer, _enable, _run
from tests.test_mail import Inbox, html_part, server_form, setup_platform_mail, smtp  # noqa: F401
from tests.test_network import partner_with_admin

MM = f"{API}/mail-settings"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def _send(s: Session, admin: Session, template: dict[str, Any], name: str) -> None:
    camp = s.post(API, json={"name": name, "template_id": template["id"]}).json()
    r = s.post(f"{API}/{camp['id']}/schedule", json={})
    assert r.status_code == 200, r.text
    _run(admin)


def test_marketing_falls_back_to_main_settings(admin: Session, smtp: tuple[int, Inbox]) -> None:  # noqa: F811
    port, inbox = smtp
    m = admin.get(MM).json()
    assert m["in_use"]["server"] == "none" and m["in_use"]["own"] == []
    # Main mail settings only: campaigns use them and the Branding name.
    setup_platform_mail(admin, port)
    m = admin.get(MM).json()
    assert m["in_use"]["server"] == "main"
    assert m["in_use"]["from_email"] == "noreply@kkbss.example.com"
    assert m["in_use"]["brand_name"] == m["main"]["brand_name"]

    _customer(admin, admin.get("/api/v1/auth/me").json()["tenant_id"], "ana@example.com", True)
    tpl = _approved(admin)
    _send(admin, admin, tpl, "Main settings")
    msg = inbox.to("ana@example.com")[-1]
    assert "noreply@kkbss.example.com" in msg["From"]

    # Marketing's own sender, brand and logos.
    r = admin.put(
        f"{MM}/details",
        json={
            "from_name": "Deals Team",
            "reply_to": "deals@kkbss.example.com",
            "brand_name": "KK Deals",
            "support_email": "help@deals.example.com",
            "address": "1 Market Street, Sydney",
            "website": "deals.example.com",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["website"] == "https://deals.example.com"
    r = admin.post(f"{MM}/logo/light", files={"file": ("l.png", PNG, "image/png")})
    assert r.status_code == 200 and r.json()["logo_url"], r.text
    r = admin.post(f"{MM}/logo/dark", files={"file": ("d.png", PNG, "image/png")})
    m = r.json()
    assert m["in_use"]["logo_url"] == m["logo_url"]
    assert m["in_use"]["logo_dark_url"] == m["logo_dark_url"]
    assert set(m["in_use"]["own"]) >= {"from_name", "brand_name", "logo_file", "address"}
    assert m["in_use"]["server"] == "main"  # no own server yet

    _send(admin, admin, tpl, "Marketing brand")
    msg = inbox.to("ana@example.com")[-1]
    assert msg["From"].startswith("Deals Team") and "noreply@kkbss.example.com" in msg["From"]
    assert msg["Reply-To"] == "deals@kkbss.example.com"
    # The test app isn't on a public https address, so the logo travels inside the mail.
    assert 'src="cid:pic1"' in html_part(msg)
    logo = next(p for p in msg.walk() if p.get("Content-ID") == "<pic1>")
    assert logo.get_payload(decode=True) == PNG

    # Marketing's own server: mail goes out From its address; switched off, the main one again.
    r = admin.put(
        f"{MM}/server",
        json=server_form(port, from_email="news@kkbss.example.com", enabled=True),
    )
    assert r.status_code == 200 and r.json()["in_use"]["server"] == "marketing", r.text
    assert admin.post(f"{MM}/server/test", json=server_form(port)).json()["ok"]
    _send(admin, admin, tpl, "Own server")
    assert "news@kkbss.example.com" in inbox.to("ana@example.com")[-1]["From"]

    r = admin.post(f"{MM}/test-send", json={"to": "me@example.com"})
    assert r.json() == {"ok": True, "error": None}
    test = inbox.to("me@example.com")[-1]
    body = html_part(test)
    assert "1 Market Street, Sydney" in body and 'src="cid:pic1"' in body

    r = admin.put(f"{MM}/server", json=server_form(port, from_email="news@kkbss.example.com",
                                                   enabled=False))  # fmt: skip
    assert r.json()["in_use"]["server"] == "main" and r.json()["host"] == "127.0.0.1"
    r = admin.delete(f"{MM}/server")
    assert r.json()["host"] is None and r.json()["from_name"] == "Deals Team"

    # Clearing a value or a logo falls back to Branding again.
    r = admin.delete(f"{MM}/logo/light")
    assert r.json()["logo_url"] is None
    assert r.json()["in_use"]["logo_url"] == r.json()["main"]["logo_url"]
    r = admin.put(f"{MM}/details", json={})
    assert r.json()["in_use"]["brand_name"] == r.json()["main"]["brand_name"]
    assert r.json()["in_use"]["own"] == ["logo_dark_file"]


def test_partner_never_uses_the_marketing_brand_above(admin: Session) -> None:
    admin.put(f"{MM}/details", json={"brand_name": "KK Deals", "address": "Sydney"})
    pid, acme = partner_with_admin(admin, "Acme")
    _enable(admin, pid)
    m = acme.get(MM).json()
    assert m["in_use"]["brand_name"] != "KK Deals" and m["in_use"]["address"] is None
    # Only managers change it.
    r = acme.put(f"{MM}/details", json={"brand_name": "Acme Offers"})
    assert r.status_code == 200 and r.json()["in_use"]["brand_name"] == "Acme Offers"
    assert admin.get(MM).json()["in_use"]["brand_name"] == "KK Deals"


def test_store_links_are_set_once_in_mail_settings(admin: Session) -> None:
    """App Store / Google Play badges without their own link use the links saved in Marketing >
    Mail settings; a badge's own link wins. The saved links aren't click-counted links."""
    from app.services import campaign_render as cr

    r = admin.put(f"{MM}/details", json={"app_store_url": "apps.apple.com/app/tele"})
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["app_store_url"] == "https://apps.apple.com/app/tele"
    assert m["play_store_url"] is None and "app_store_url" in m["in_use"]["own"]
    # The page sends the whole form; a link that isn't a web address is refused.
    bad = {"app_store_url": "https://apps.apple.com/app/tele", "play_store_url": "https://a b"}
    assert admin.put(f"{MM}/details", json=bad).status_code in (400, 422)

    design = cr.Design.model_validate(
        {
            "blocks": [
                {"id": "a", "type": "apps", "props": {"play_store_url": "https://own.example/p"}}
            ]
        }
    )
    urls = {"app_store": "https://apps.apple.com/app/tele", "play_store": "https://saved.example"}
    page = cr.render(design, subject="Hi", track_links=True, store_urls=urls)
    assert 'href="https://apps.apple.com/app/tele"' in page.html  # saved link, not tracked
    assert "saved.example" not in page.html  # the badge's own link wins
    assert page.links == ["https://own.example/p"]

    tpl = _approved(admin)
    got = admin.get(f"{API}/templates/{tpl['id']}").json()
    assert got["store_urls"] == {"app_store": "https://apps.apple.com/app/tele", "play_store": ""}


def test_footer_words_are_set_in_mail_settings(admin: Session, smtp: tuple[int, Inbox]) -> None:  # noqa: F811
    """The footer's words come from Marketing > Mail settings; the links always stay."""
    port, inbox = smtp
    setup_platform_mail(admin, port)
    m = admin.get(MM).json()
    assert "{sender}" in m["main"]["footer_reason"] and m["main"]["unsubscribe_text"]
    r = admin.put(
        f"{MM}/details",
        json={
            "brand_name": "Tele.com",
            "footer_reason": "You get this because you travel with {sender}.",
            "view_text": "Open online",
            "unsubscribe_text": "Stop these emails",
        },
    )
    assert r.status_code == 200, r.text
    use = r.json()["in_use"]
    assert use["reason_text"] == "You get this because you travel with Tele.com."
    assert use["unsubscribe_text"] == "Stop these emails"

    _customer(admin, admin.get("/api/v1/auth/me").json()["tenant_id"], "ana@example.com", True)
    _send(admin, admin, _approved(admin), "Footer words")
    body = html_part(inbox.to("ana@example.com")[-1])
    assert "You get this because you travel with Tele.com." in body
    assert "Open online</a>" in body and "Stop these emails</a>" in body
    assert "/api/v1/c/u/" in body  # the unsubscribe link stays


def test_view_link_can_be_hidden_but_unsubscribe_stays(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    r = admin.put(f"{MM}/details", json={"hide_view_link": True, "view_text": "Open online"})
    assert r.status_code == 200, r.text
    assert r.json()["hide_view_link"] is True and r.json()["in_use"]["view_text"] == ""
    _customer(admin, admin.get("/api/v1/auth/me").json()["tenant_id"], "ana@example.com", True)
    _send(admin, admin, _approved(admin), "No view link")
    msg = inbox.to("ana@example.com")[-1]
    body = html_part(msg)
    assert "Open online" not in body and "/api/v1/c/v/" not in body
    assert "/api/v1/c/u/" in body  # unsubscribe always stays


def test_reason_line_can_be_hidden_but_unsubscribe_stays(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    form = {"hide_reason": True, "footer_reason": "You get this from {sender}."}
    r = admin.put(f"{MM}/details", json=form)
    assert r.status_code == 200, r.text
    assert r.json()["hide_reason"] is True and r.json()["in_use"]["reason_text"] == ""
    _customer(admin, admin.get("/api/v1/auth/me").json()["tenant_id"], "ana@example.com", True)
    _send(admin, admin, _approved(admin), "No reason line")
    body = html_part(inbox.to("ana@example.com")[-1])
    assert "You get this from" not in body and "You are receiving" not in body
    assert "/api/v1/c/u/" in body and "/api/v1/c/v/" in body  # links stay
    # Off again: the line is back.
    r = admin.put(f"{MM}/details", json={"footer_reason": "You get this from {sender}."})
    assert r.json()["hide_reason"] is False
    assert r.json()["in_use"]["reason_text"].startswith("You get this from")
