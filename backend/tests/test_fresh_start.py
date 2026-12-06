"""Fresh start: the Super Admin clears test data before going live, keeping what they choose."""

from __future__ import annotations

import re
import shutil
from typing import Any

import pyotp
import pytest
from sqlalchemy import create_engine, text

from app.services import email_code
from tests.conftest import Session, db_config
from tests.test_mail import Inbox, setup_platform_mail, text_part
from tests.test_mail import smtp as mail_server  # noqa: F401  (fixture)
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_reports import _buy, _selling_shop
from tests.test_storefronts import STORE

API = "/api/v1/system/database/cleanup"


@pytest.fixture(autouse=True)
def no_resend_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_code, "RESEND_SECONDS", 0)


def rows(table: str, where: str = "") -> int:
    engine = create_engine(db_config().url())
    try:
        with engine.connect() as c:
            return int(c.execute(text(f"SELECT COUNT(*) FROM `{table}` {where}")).scalar() or 0)
    finally:
        engine.dispose()


def last_code(inbox: Inbox, to: str) -> str:
    msg = [m for m in inbox.to(to) if "clear data" in m["Subject"]][-1]
    match = re.search(r"\b(\d{6})\b", text_part(msg))
    assert match, text_part(msg)
    return match.group(1)


def test_fresh_start(
    admin: Session,
    stripe: FakeStripe,  # noqa: F811
    mail_server: tuple[int, Inbox],  # noqa: F811
) -> None:
    _pid, slug, nova, hook = _selling_shop(admin)
    plan = admin.client.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    _buy(admin, slug, hook, plan, 1)
    _buy(admin, slug, hook, plan, 2)
    assert rows("store_orders") == 2 and rows("tenants", "WHERE type <> 'platform'") == 1

    # Only the Super Admin.
    assert nova.get(API).status_code == 403
    assert nova.post(f"{API}/preview", json={"keep": []}).status_code == 403

    # The platform's customer data settings (every shop's default) are setup, kept by default.
    r = admin.put("/api/v1/customers/settings", json={"fields": {}, "ask_marketing": True})
    assert r.status_code == 200, r.text

    info = admin.get(API).json()
    groups = {g["key"]: g for g in info["groups"]}
    assert groups["customer_data"]["keep_by_default"] and groups["customer_data"]["rows"] == 1
    assert groups["orders"]["rows"] >= 2 and not groups["orders"]["keep_by_default"]
    assert groups["suppliers"]["keep_by_default"] and groups["payment_gateways"]["keep_by_default"]
    assert info["confirm_word"] == "FRESH START" and "countries" in info["always_kept"]
    keep = [k for k, g in groups.items() if g["keep_by_default"]]

    # A preview counts exactly and changes nothing.
    p = admin.post(f"{API}/preview", json={"keep": keep}).json()
    by_table = {t["table"]: t["removed"] for t in p["tables"]}
    assert by_table["store_orders"] == 2 and "tenants" not in by_table
    assert "suppliers" not in by_table and "payment_gateways" not in by_table
    assert rows("store_orders") == 2
    # Keeping SIM stock needs its suppliers.
    r = admin.post(f"{API}/preview", json={"keep": ["sims"]})
    assert r.status_code == 422 and r.json()["detail"] == "keep_requires"

    # No mail server yet: the authenticator app's code is asked for instead.
    assert admin.post(f"{API}/code").json()["via"] == "app"
    body: dict[str, Any] = {"keep": keep, "confirm_word": "fresh start", "confirm": True,
                            "backup_first": bool(shutil.which("mysqldump"))}  # fmt: skip
    r = admin.post(f"{API}/run", json={**body, "code": "000000", "confirm_word": "nope"})
    assert r.status_code == 422 and r.json()["detail"] == "confirm_word_mismatch"
    r = admin.post(f"{API}/run", json={**body, "code": "000000"})
    assert r.status_code == 403 and r.json()["detail"] == "invalid_code"
    assert rows("store_orders") == 2

    assert admin.totp_secret
    with create_engine(db_config().url()).begin() as c:  # a step later than the sign-in code
        c.execute(text("UPDATE users SET totp_last_step = totp_last_step - 2"))
    r = admin.post(f"{API}/run", json={**body, "code": pyotp.TOTP(admin.totp_secret).now()})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["removed_total"] > 0 and out["groups"]["orders"] >= 2
    if body["backup_first"]:
        assert out["backup_id"]
    assert rows("store_orders") == 0 and rows("customers") == 0
    assert rows("tenants", "WHERE type <> 'platform'") == 1  # the partner is kept
    assert rows("payment_gateways") == 1 and rows("tenant_payment_gateways") == 1
    assert rows("storefronts") == 1 and rows("suppliers") >= 1
    assert rows("customer_data_settings") == 1
    # The log starts again with the fresh start itself.
    assert rows("audit_log", "WHERE action = 'database.fresh_start'") == 1
    assert rows("audit_log", "WHERE action <> 'database.fresh_start'") == 0

    # Now clear everything that can be cleared, confirmed by a code sent by email.
    port, inbox = mail_server
    setup_platform_mail(admin, port)
    sent = admin.post(f"{API}/code").json()
    assert sent["via"] == "email" and sent["sent_to"] == "a****@example.com"
    code = last_code(inbox, "admin@example.com")
    body = {**body, "keep": [], "backup_first": False, "code": code}
    r = admin.post(f"{API}/run", json=body)
    assert r.status_code == 200, r.text
    assert rows("tenants") == 1 and rows("users") == 1  # the platform and its Super Admin
    for t in ("suppliers", "payment_gateways", "storefronts", "promotions", "partner_rate_cards",
              "api_credentials", "storefront_templates", "customer_data_settings"):  # fmt: skip
        assert rows(t) == 0, t
    assert rows("geo_countries") > 200  # countries are always kept
    assert rows("branding") == 1 and rows("mail_settings") == 1
    # The code worked once.
    r = admin.post(f"{API}/run", json=body)
    assert r.status_code == 403
    # The Super Admin is still signed in and the platform still works.
    assert admin.get("/api/v1/auth/me").json()["status"] == "ok"
    assert admin.get("/api/v1/tenants").status_code == 200
