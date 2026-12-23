"""The copy icon beside one-time codes in emails: the code never reaches a server."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

import pytest
from sqlalchemy import select

from app.models import Tenant
from app.services import campaign_copy as copying
from app.services import mail
from app.services.mail_render import TEMPLATES
from tests.conftest import Session

SITE = "https://app.acme.example"
CODE_KEYS = [t.key for t in TEMPLATES if "{{code}}" in t.body]


def _render(admin: Session, key: str, *, site: str | None = SITE, **values: str) -> mail.Rendered:
    app: Any = admin.client.app
    settings = app.state.settings.model_copy(update={"public_base_url": site})
    with app.state.database.session() as db:
        tenant = db.scalar(select(Tenant.id).where(Tenant.parent_id.is_(None)))
        return mail.render_for(
            db, settings, tenant_id=tenant, key=key,
            values={"code": "482193", "name": "Asha", "minutes": "10", **values},
        )  # fmt: skip


def test_every_one_time_code_email_has_the_icon(admin: Session) -> None:
    assert set(CODE_KEYS) == {
        "sign_in_code", "login_code", "data_cleanup_code", "new_device_code",
        "customer_login_code",
    }  # fmt: skip
    for key in CODE_KEYS:
        page = _render(admin, key).html
        link = f"{SITE}/api/v1/c/otp?l=en#482193"
        assert page.count(f'href="{link}"') == 1, key
        assert f'src="{SITE}/api/v1/c/k.png?c=6B7280"' in page, key
        # What a browser sends of that address: everything before the #.
        sent = urlsplit(link)
        assert "482193" not in sent.path + sent.query and sent.fragment == "482193"


def test_the_link_never_goes_to_a_site_named_by_the_request(admin: Session) -> None:
    for url in ("https://evil.example/login", "http://localhost.evil.example/", "javascript:1"):
        page = _render(admin, "login_code", site=None, login_url=url).html
        assert "/c/otp" not in page and "KK-COPY" not in page and "482193" in page, url
    local = _render(admin, "login_code", site=None, login_url="http://localhost:5173/login")
    assert 'href="http://localhost:5173/api/v1/c/otp?l=en#482193"' in local.html
    assert 'src="cid:copy"' in local.html and local.copy is not None


@pytest.mark.parametrize("code", ["", "abc123", "12", "1234 5678", "<b>1</b>"])
def test_only_one_time_codes_are_linked(code: str) -> None:
    assert copying.one_time_link(SITE, code, "en") is None


def test_page_is_the_same_for_everybody_and_keeps_nothing(admin: Session) -> None:
    c = admin.client
    page = c.get("/api/v1/c/otp?l=es")
    assert page.status_code == 200 and "Copiar código" in page.text
    assert page.text == c.get("/api/v1/c/otp?l=es&code=482193").text
    assert page.headers["referrer-policy"] == "no-referrer"
    assert "no-store" in page.headers["cache-control"]
    assert "script-src 'self'" in page.headers["content-security-policy"]
    script = c.get("/api/v1/c/otp.js")
    assert script.headers["content-type"].startswith("text/javascript")
    assert "replaceState" in script.text and "fetch" not in script.text
