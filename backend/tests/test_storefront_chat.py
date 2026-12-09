"""The chatbot on a storefront: the switch on the shop list, which bot, the rules for turning it
on, the widget on the shop's pages (and only there while on), and the bot answering from the
shop's pages even when it is locked to other domains."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_service import _bot
from tests.test_storefronts import API, make_zip, upload

CHAT = "/store-api/v1/chat"
MODS = {"storefront": "full", "service": "full", "support": "full"}


def _row(s: Session, pid: str) -> dict[str, Any]:
    return next(a for a in s.get(f"{API}/accounts").json() if a["id"] == pid)


def _set(s: Session, pid: str, **body: Any) -> Any:
    return s.post(f"{API}/{pid}/chat", json=body)


def test_chatbot_switch_on_the_shop(admin: Session) -> None:
    t = upload(admin, make_zip()).json()
    pid, acme = partner_with_admin(admin, "Acme")
    assert admin.put(f"/api/v1/partners/{pid}/access", json={"modules": MODS}).status_code == 200
    r = admin.put(f"{API}/{pid}", json={"template_id": t["id"], "domain": "shop.acme-travel.com"})
    assert r.status_code == 200, r.text
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    link = admin.post(f"{API}/{pid}/preview").json()["url"]
    token = link.split("preview=")[1].split("#")[0]

    def page() -> str:
        r = admin.client.get(f"/s/{slug}/", params={"preview": token})
        assert r.status_code == 200, r.text
        return r.text

    chat = _row(admin, pid)["chat"]
    assert chat == {"enabled": False, "bot_id": None, "service": True, "bots": [], "showing": None}
    assert "widget.js" not in page()

    # On needs a live chatbot of the account's own.
    r = _set(admin, pid, enabled=True)
    assert r.status_code == 422 and "no live chatbot" in r.text, r.text
    draft = _bot(acme, live=False)
    r = _set(admin, pid, enabled=True, bot_id=draft["id"])
    assert r.status_code == 422 and "isn't live" in r.text, r.text
    other_id, other = partner_with_admin(admin, "Globex")
    admin.put(f"/api/v1/partners/{other_id}/access", json={"modules": MODS})
    theirs = _bot(other)
    r = _set(admin, pid, enabled=True, bot_id=theirs["id"])
    assert r.status_code == 422 and "this account's chatbots" in r.text, r.text

    # A live bot locked to the partner's own site: on the shop it still answers.
    bot = _bot(acme, allowed_domains=["acme.example"])
    r = _set(acme, pid, enabled=True)  # the partner can switch its own shop's chat
    assert r.status_code == 200, r.text
    chat = r.json()["chat"]
    assert chat["enabled"] and chat["showing"] == "Acme Help" and chat["bot_id"] is None
    assert [b["live"] for b in chat["bots"]] == [True, False]
    html = page()
    assert f'data-bot="{bot["public_key"]}"' in html and f"kk-account:{slug}" in html
    assert html.index("widget.js") < html.lower().index("</head>")

    # The sandboxed shop page sends Origin "null": the referrer is the shop's own address.
    shop_page = {"origin": "null", "referer": f"http://testserver/s/{slug}/"}
    assert admin.client.get(f"{CHAT}/{bot['public_key']}", headers=shop_page).status_code == 200
    elsewhere = {"origin": "https://evil.example"}
    assert admin.client.get(f"{CHAT}/{bot['public_key']}", headers=elsewhere).status_code == 403
    own_domain = {"origin": "https://shop.acme-travel.com"}
    assert admin.client.get(f"{CHAT}/{bot['public_key']}", headers=own_domain).status_code == 200
    mine = {"origin": "https://www.acme.example"}
    assert admin.client.get(f"{CHAT}/{bot['public_key']}", headers=mine).status_code == 200
    conv = admin.client.post(f"{CHAT}/{bot['public_key']}/conversations",
                             json={"visitor_id": "v1"}, headers=shop_page)  # fmt: skip
    assert conv.status_code == 200, conv.text

    # Picking the draft bot fails; picking the live one by id works and is kept when off.
    r = _set(admin, pid, enabled=True, bot_id=bot["id"])
    assert r.status_code == 200 and r.json()["chat"]["bot_id"] == bot["id"]
    r = _set(admin, pid, enabled=False)
    assert r.json()["chat"] == {**r.json()["chat"], "enabled": False, "bot_id": bot["id"],
                                "showing": None}  # fmt: skip
    assert "widget.js" not in page()
    assert admin.client.get(f"{CHAT}/{bot['public_key']}", headers=own_domain).status_code == 403

    # Back on, then the bot goes back to draft: the shop stops showing it.
    _set(admin, pid, enabled=True, bot_id=bot["id"])
    acme.put(f"/api/v1/service/bots/{bot['id']}", json={"status": "draft"})
    chat = _row(admin, pid)["chat"]
    assert chat["enabled"] and chat["showing"] is None
    assert "widget.js" not in page()

    # Customer service taken away: no widget, and it can't be switched on again.
    acme.put(f"/api/v1/service/bots/{bot['id']}", json={"status": "live"})
    assert "widget.js" in page()
    mods = {"service": "off"}
    assert admin.put(f"/api/v1/partners/{pid}/access", json={"modules": mods}).status_code == 200
    chat = _row(admin, pid)["chat"]
    assert chat["enabled"] and not chat["service"] and chat["showing"] is None
    assert "widget.js" not in page()
    _set(admin, pid, enabled=False)
    r = _set(admin, pid, enabled=True)
    assert r.status_code == 422 and "Customer service" in r.text, r.text

    # Every change is in the audit log.
    for action in ("storefront.chat_on", "storefront.chat_off"):
        r = admin.get("/api/v1/audit-logs", params={"action": action, "limit": 50})
        assert r.status_code == 200 and r.json()["items"], r.text
