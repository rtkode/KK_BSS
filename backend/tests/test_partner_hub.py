"""The partner hub: one summary per area for the action widgets on a partner's page, limited to
the caller's branch and to the areas the caller may see."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_promotions import API as PROMOS
from tests.test_promotions import _promo, _shop

API = "/api/v1/partners"


def test_hub_counts_the_partners_own_business(admin: Session) -> None:
    pid, _asia, _india = _shop(admin)
    r = admin.post(PROMOS, params={"tenant_id": pid}, json=_promo())
    assert r.status_code == 201, r.text

    r = admin.get(f"{API}/{pid}/hub")
    assert r.status_code == 200, r.text
    hub = r.json()
    assert hub["catalogues"] == {"total": 2, "active": 2}
    assert hub["promotions"] == {"total": 1, "active": 0}
    assert hub["customers"] == {"total": 0, "active_services": 0, "kyc_waiting": 0}
    assert hub["payments"]["orders_30d"] == 0 and hub["payments"]["sales_30d"] == []
    assert hub["storefront"]["enabled"] is False
    assert hub["tokens"]["enabled"] is False and hub["tokens"]["holders"] == 0
    assert hub["wallet"]["state"] == "ok"


def test_hub_stays_inside_the_callers_branch(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    globex_id, _ = partner_with_admin(admin, "Globex")
    assert acme.get(f"{API}/{acme_id}/hub").status_code == 200
    assert acme.get(f"{API}/{globex_id}/hub").status_code == 404
