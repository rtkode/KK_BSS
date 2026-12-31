"""One partner asks for another partner's data, by every address of the admin API that reads."""

from __future__ import annotations

import io
import re
import uuid
import zipfile
from typing import Any

import pytest
from sqlalchemy import select

from app.core import catalog
from app.models import Base, Tenant
from app.services.supplier_rates import RateFileError, _xlsx_rows
from tests.conftest import Session
from tests.test_customers import _pay, _shop
from tests.test_network import partner_with_admin
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_service import _bot, _enable, _start
from tests.test_store_security import _routes
from tests.test_storefronts import PARTNERS, STORE

BUYER = "buyer.of.nova@example.com"
MAIL = "/api/v1/mail"


def test_a_partner_cannot_read_another_partners_data(
    admin: Session,
    stripe: FakeStripe,  # noqa: F811
) -> None:
    shop = _shop(admin)
    nova, c = shop["pid"], admin.client
    bravo_id, bravo = partner_with_admin(admin, "Bravo")
    mods = {m: "full" for m in catalog.AVAILABLE_MODULES}
    r = admin.put(f"{PARTNERS}/{bravo_id}/access", json={"modules": mods})
    if r.status_code == 422:  # platform-only modules can't be given to a partner
        keep = ("tenants", "iam", "catalogue", "storefront", "inventory", "billing", "support",
                "notifications", "service", "reporting", "automation", "partner_api")  # fmt: skip
        mods = {m: "full" for m in keep}
        r = admin.put(f"{PARTNERS}/{bravo_id}/access", json={"modules": mods})
    assert r.status_code == 200, r.text
    country = c.get(f"{STORE}/stores/{shop['slug']}/destinations").json()[0]["code"]
    plan = c.get(f"{STORE}/stores/{shop['slug']}/destinations/{country}").json()["plans"][0]
    order = c.post(f"{STORE}/stores/{shop['slug']}/checkout",
                   json={"plan_id": plan["id"], "email": BUYER}).json()  # fmt: skip
    _pay(admin, shop, order["order_id"])

    # One row of each kind of thing Nova has.
    app: Any = c.app
    ids = [nova]
    with app.state.database.session() as db:
        for m in Base.registry.mappers:
            if m.class_ is Tenant or len(m.primary_key) != 1 or not hasattr(m.class_, "tenant_id"):
                continue
            ids += db.scalars(
                select(m.primary_key[0]).where(m.class_.tenant_id == uuid.UUID(nova)).limit(1)
            ).all()
    ids = list(dict.fromkeys(str(i) for i in ids))
    assert len(ids) > 10

    asked = 0
    for path, route in _routes(app.routes):
        if "GET" not in route.methods or not path.startswith("/api/v1"):
            continue
        if path.startswith(("/api/v1/c/", "/api/v1/e/")):  # links in emails, public by nature
            continue
        params = re.findall(r"{[^}]+}", path)
        if not params:
            r = bravo.get(path, params={"tenant_id": nova, "partner_id": nova})
            assert r.status_code < 500, path
            assert BUYER not in r.text and "Nova Mobile" not in r.text, path
            continue
        for i in ids:
            url = path
            for n, p in enumerate(params):
                url = url.replace(p, nova if n == 0 and len(params) > 1 else i)
            r = bravo.get(url)
            asked += 1
            assert r.status_code in (400, 403, 404, 409, 422), f"{path}: {r.status_code} {i}"
    assert asked > 1000


def test_a_saved_mail_password_never_goes_to_another_server(admin: Session) -> None:
    form = {"provider": "smtp", "host": "smtp.example.com", "port": 587, "security": "starttls",
            "username": "me", "password": "s3cret", "from_email": "me@example.com"}  # fmt: skip
    assert admin.put(f"{MAIL}/settings", json=form).status_code == 200
    moved = {**form, "password": None, "host": "mail.evil.example"}
    for r in (admin.post(f"{MAIL}/settings/test", json=moved),
              admin.put(f"{MAIL}/settings", json=moved)):  # fmt: skip
        assert r.status_code == 422 and "password again" in r.text
    same = {**form, "password": None, "from_name": "New name"}
    assert admin.put(f"{MAIL}/settings", json=same).status_code == 200


def test_chat_page_address_is_a_web_address(admin: Session) -> None:
    pid, acme = partner_with_admin(admin, "Acme")
    _enable(admin, pid)
    key = _bot(acme)["public_key"]
    for sent, kept in (("javascript:alert(1)", None), ("https://acme.com/x", "https://acme.com/x")):
        conv = _start(acme, key, page_url=sent, visitor_id=uuid.uuid4().hex)
        r = acme.get(f"/api/v1/service/conversations/{conv['id']}")
        assert r.status_code == 200 and r.json()["page_url"] == kept


def test_odd_security_headers_are_refused_calmly(admin: Session) -> None:
    r = admin.client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": "é".encode()})
    assert r.status_code == 403 and r.json()["detail"] == "csrf_failed"


def test_an_excel_file_that_unpacks_to_gigabytes_is_refused(monkeypatch: Any) -> None:
    monkeypatch.setattr("app.services.supplier_rates.MAX_XLSX_UNPACKED", 1024 * 1024)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("xl/worksheets/sheet1.xml", b"0" * 2_000_000)
    assert len(buf.getvalue()) < 10_000
    with pytest.raises(RateFileError, match="too large"):
        _xlsx_rows(buf.getvalue())
