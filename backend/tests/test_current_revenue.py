"""Financials > Current revenue: this month's usage revenue, cost and profit per account below.

Platform -> Alpha -> Beta, Japan data: supplier 0.0014/MB, Alpha's card 0.0020, Beta's 0.0025.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest

from app.models import StoreOrder
from app.services import rating
from tests.conftest import Session
from tests.test_partner_rates import API
from tests.test_usage_rating import _db, _network, _sold, _usage

URL = "/api/v1/billing/current-revenue"


def _month() -> str:
    return datetime.now(UTC).strftime("%Y-%m")


def _setup(admin: Session) -> dict[str, Any]:
    n = _network(admin)
    with _db(admin) as db:
        svc, sim = _sold(db, n["b"], n["sid"], "8981000000000000501")
        _usage(db, n["sid"], svc, sim, n["b"], "8981000000000000501", 1536, "id:CR1")
        svc, sim = _sold(db, n["a"], n["sid"], "8981000000000000502")  # Alpha's own customer
        _usage(db, n["sid"], svc, sim, n["a"], "8981000000000000502", 1024, "id:CR2")
        _usage(db, n["sid"], None, None, None, "8981000000000000503", 100, "id:CR3")  # unmatched
        db.commit()
        rating.rate_usage(db)
        db.commit()
    return n


def test_platform_sees_revenue_from_each_partner(admin: Session) -> None:
    n = _setup(admin)
    r = admin.get(URL)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["period"] == _month() and d["is_platform"] and d["currency"] == "USD"
    alpha = next(a for a in d["accounts"] if a["tenant_id"] == n["a"])
    # Both Japan lines reach the platform through Alpha: 2560 MB at 0.0020 vs 0.0014.
    assert (alpha["revenue"], alpha["cost"], alpha["profit"]) == (5.12, 3.58, 1.54)
    assert alpha["margin"] == 30.0 and alpha["data_mb"] == 2560 and alpha["share"] == 100.0
    assert alpha["countries"][0]["country_iso2"] == "JP"
    t = d["total"]
    assert (t["revenue"], t["cost"], t["profit"], t["records"]) == (5.12, 3.58, 1.54, 2)
    # Usage nobody could be matched to costs the platform, kept out of the partner totals.
    assert d["unmatched"]["records"] == 1 and d["unmatched"]["cost"] == 0.14
    assert d["own"]["records"] == 0
    day = next(x for x in d["series"] if x["day"] == datetime.now(UTC).date().isoformat())
    assert day["revenue"] == 5.12 and not day["future"]


def test_partner_sees_its_own_below_and_own_customers_apart(admin: Session) -> None:
    n = _setup(admin)
    assert n["a_s"].get(URL).status_code == 403  # Reports and analytics is off for Alpha
    r = admin.put(f"{API}/{n['a']}/access", json={"modules": {"reporting": "full"}})
    assert r.status_code == 200, r.text
    d = n["a_s"].get(URL).json()
    assert not d["is_platform"]
    assert [a["tenant_id"] for a in d["accounts"]] == [n["b"]]
    beta = d["accounts"][0]
    # Beta pays Alpha 0.0025, Alpha pays the platform 0.0020 for the same 1536 MB.
    assert (beta["revenue"], beta["cost"], beta["profit"]) == (3.84, 3.07, 0.77)
    # Alpha's own subscriber: usage cost at the card from above; no shop payments yet.
    assert d["own"]["records"] == 1 and d["own"]["cost"] == 2.05 and d["own"]["revenue"] == 0
    assert (d["total"]["revenue"], d["total"]["cost"]) == (3.84, 5.12)
    assert d["unmatched"]["records"] == 0 and d["sales_mode"] == "live"

    # Shop payments are the subscribers' revenue: test ones until there is a live one.
    with _db(admin) as db:
        _order(db, n["a"], "test", "12.00")
        _order(db, n["a"], "test", "8.00")
        _order(db, n["a"], "test", "5.00", status="refunded")
        db.commit()
    d = n["a_s"].get(URL).json()
    assert d["sales_mode"] == "test" and d["sales_modes"] == {"live": 0, "test": 2}
    assert (d["own"]["revenue"], d["own"]["orders"], d["own"]["profit"]) == (20.0, 2, 17.95)
    assert d["total"]["revenue"] == 23.84 and d["own"]["share"] == 83.9
    with _db(admin) as db:
        _order(db, n["a"], "live", "30.00")
        db.commit()
    d = n["a_s"].get(URL).json()
    assert d["sales_mode"] == "live" and d["own"]["revenue"] == 30.0
    assert n["a_s"].get(URL, params={"mode": "test"}).json()["own"]["revenue"] == 20.0


def _order(db: Any, tenant: str, mode: str, total: str, status: str = "paid") -> None:
    db.add(StoreOrder(
        number=f"T{uuid.uuid4().hex[:12]}", tenant_id=uuid.UUID(tenant),
        access_key=uuid.uuid4().hex, status=status, email="ana@example.com", country_iso2="JP",
        bundle_id=str(uuid.uuid4()), catalogue_id=str(uuid.uuid4()), plan_name="Japan 2 GB",
        currency="USD", price=Decimal(total), total=Decimal(total), provider="stripe", mode=mode,
        paid_at=datetime.now(UTC),
    ))  # fmt: skip
    db.flush()


@pytest.mark.parametrize("period", ["2026-13", "26-01"])
def test_bad_month_refused(admin: Session, period: str) -> None:
    assert admin.get(URL, params={"period": period}).status_code == 422


def test_empty_month_lists_partners_with_no_usage(admin: Session) -> None:
    n = _network(admin)
    d = admin.get(URL, params={"period": "2020-01"}).json()
    assert d["total"]["revenue"] == 0 and d["days_in_month"] == 31 and d["days_elapsed"] == 31
    alpha = next(a for a in d["accounts"] if a["tenant_id"] == n["a"])
    assert alpha["records"] == 0 and alpha["revenue"] == 0 and alpha["margin"] is None
