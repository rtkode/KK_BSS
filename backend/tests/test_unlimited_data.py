"""Unlimited data bundles (rajivt 2026-12-14): an "Unlimited" data choice when making bundles.
The bundle keeps an amount it is priced on (default 1 GB a day in the editor), so its cost is
the per-MB rate x that amount; customers see "Unlimited", and Roamability gets 1 TB."""

from __future__ import annotations

from decimal import Decimal

from app.models import CatalogueBundle
from app.services import fulfilment, roamability_catalogue, storefronts
from tests.conftest import Session
from tests.test_roamability_catalogue import API, _account, _body

UNL = {"service": "data", "data_amount": 7, "data_unit": "GB", "data_unlimited": True,
       "validity_days": 7, "price": 30}  # fmt: skip


def test_unlimited_bundle_is_costed_on_its_priced_amount(admin: Session) -> None:
    pid, sid = _account(admin)
    capped = {**UNL, "data_unlimited": False, "price": 29}
    r = admin.post(API, params={"tenant_id": pid},
                   json=_body(sid, countries=["JP"], bundles=[UNL, capped]))  # fmt: skip
    assert r.status_code == 201, r.text
    unl, seven = r.json()["items"]
    assert unl["data_unlimited"] is True and seven["data_unlimited"] is False
    # Same per-MB rate x 7 GB: an unlimited plan priced on 7 GB costs what 7 GB costs.
    assert unl["cost_now"] is not None and unl["cost_now"] == seven["cost_now"]

    # Two unlimited bundles for the same days are the same plan, whatever they're priced on.
    r = admin.post(
        API,
        params={"tenant_id": pid},
        json=_body(sid, countries=["JP"], bundles=[UNL, {**UNL, "data_amount": 3}]),
    )
    assert r.status_code == 422 and "Unlimited for 7 days" in r.text

    plans = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()
    assert "Unlimited" in {p["data"] for p in plans["items"]}


def test_roamability_preview_sends_one_terabyte_for_unlimited(admin: Session) -> None:
    pid, sid = _account(admin)
    out = admin.post(f"{API}/supplier-calls/preview", params={"tenant_id": pid},
                     json=_body(sid, countries=["JP"], bundles=[UNL])).json()  # fmt: skip
    pkg = out["calls"][1]
    assert pkg["body"]["dataByte"] == roamability_catalogue.UNLIMITED_BYTES == 1024**4
    assert pkg["body"]["prePaidPackageTemplateName"] == "Japan_MyCat - Unlimited 7Days"


def test_shop_and_customer_plan_show_unlimited() -> None:
    b = CatalogueBundle(service="data", data_amount=Decimal(7), data_unit="GB",
                        data_unlimited=True, validity_days=7)  # fmt: skip
    assert storefronts.data_label(b) == "Unlimited"
    assert fulfilment.data_mb(b) is None  # no cap on the customer's plan
    assert fulfilment.priced_mb(b) == Decimal(7 * 1024)  # what partner invoices bill
    assert fulfilment.data_text(None, True) == "Unlimited"
