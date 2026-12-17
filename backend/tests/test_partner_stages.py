"""Partner onboarding stages (rajivt 2026-12-17): details, active supplier, rate card from the
account above, activation, catalogue (required), payment gateway (needed for the shop), tokens and
storefront (optional). The storefront opens only once every required and shop step is done."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest

from app.services import partners as partners_svc
from app.services import payments as pay
from tests.conftest import Session
from tests.test_partners import _start
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import PARTNERS, _shop_partner, make_zip, upload


@pytest.fixture
def enforced() -> Iterator[None]:
    partners_svc.SHOP_NEEDS_ENFORCED = True
    try:
        yield
    finally:
        partners_svc.SHOP_NEEDS_ENFORCED = False


def _row(admin: Session, pid: str) -> dict[str, Any]:
    return next(i for i in admin.get(PARTNERS).json()["items"] if i["id"] == pid)


def test_new_partner_stages_point_at_the_first_missing_step(admin: Session) -> None:
    pid = _start(admin)["id"]
    stages = _row(admin, pid)["stages"]
    assert [s["key"] for s in stages] == [
        "details", "supplier", "rate_card", "activated", "catalogue", "payments", "tokens",
        "storefront",
    ]  # fmt: skip
    by = {s["key"]: s for s in stages}
    assert not any(s["ok"] for s in stages)
    assert by["details"]["target"] == "step:market"  # name and code are in; the market is next
    assert (by["supplier"]["target"], by["rate_card"]["target"]) == ("tab:suppliers", "tab:rates")
    assert [s["need"] for s in stages if s["need"] != "required"] == [
        "shop",
        "optional",
        "optional",
    ]
    assert by["storefront"]["locked"] is True
    # The partner page carries the same list; the caller's own row has none.
    assert admin.get(f"{PARTNERS}/{pid}").json()["stages"] == stages
    assert next(i for i in admin.get(PARTNERS).json()["items"] if i["depth"] == 0)["stages"] == []
    # The catalogue is required to be onboarded (but doesn't hold up activation).
    cat = next(i for i in admin.get(f"{PARTNERS}/{pid}").json()["onboarding"]
               if i["key"] == "catalogue")  # fmt: skip
    assert cat["required"] is True and cat["ok"] is False


def test_shop_opens_only_after_onboarding_and_payment_gateway(
    admin: Session, enforced: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid, _ = _shop_partner(admin)
    t = upload(admin, make_zip()).json()
    assert admin.put(f"{SHOPS}/{pid}", json={"template_id": t["id"]}).status_code == 200
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200

    sf = admin.get(f"{SHOPS}/{pid}").json()
    checks = {c["key"]: c["done"] for c in sf["checks"]}
    assert (checks["supplier"], checks["rate_card"], checks["payments"]) == (True, True, False)
    r = admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True})
    assert r.status_code == 422 and "payment gateway" in r.text

    row = _row(admin, pid)
    by = {s["key"]: s for s in row["stages"]}
    assert all(by[k]["ok"] for k in ("details", "supplier", "rate_card", "activated", "catalogue"))
    assert by["payments"]["ok"] is False and by["storefront"]["locked"] is True
    assert row["figures"]["catalogues"] == 1 and row["figures"]["shop_open"] is False

    # With a gateway switched on, the shop may open and the storefront step unlocks.
    monkeypatch.setattr(pay, "active_gateway", lambda db, tenant_id: object())
    r = admin.post(f"{SHOPS}/{pid}/status", json={"enabled": True})
    assert r.status_code == 200, r.text
    by = {s["key"]: s for s in _row(admin, pid)["stages"]}
    assert by["storefront"]["ok"] is True and by["storefront"]["locked"] is False
    assert _row(admin, pid)["figures"]["shop_open"] is True
