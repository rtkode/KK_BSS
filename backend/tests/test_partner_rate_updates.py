"""A partner's rate card is its suppliers' rates plus a margin. Building one can put it in use at
once (replacing the card in use, say with new margins); when a supplier publishes new rates the
card in use is flagged, and the account above updates it to today's costs with the same margins.
A catalogue is built on a supplier the account has been given."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_partner_rates import API, _create, _lines, _partner, _priced_supplier, _publish

CATS = "/api/v1/catalogues"


def _active(admin: Session, pid: str) -> dict:
    cards = admin.get(f"{API}/{pid}/rate-cards").json()["cards"]
    return next(c for c in cards if c["status"] == "active")


def _onboard(admin: Session, pid: str) -> dict:
    return {i["key"]: i for i in admin.get(f"{API}/{pid}").json()["onboarding"]}


def test_build_replaces_the_card_in_use_then_follows_new_supplier_rates(admin: Session) -> None:
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)
    v1 = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 20},
                 activate=True)  # fmt: skip
    assert v1["status"] == "active" and v1["cost_changes"] == 0
    assert "rates_current" in _onboard(admin, pid) and _onboard(admin, pid)["rates_current"]["ok"]

    # New margins: build again and use it straight away; the old card is kept, inactive.
    v2 = _create(admin, pid, supplier_ids=[sid], margin={"kind": "amount", "value": 0.001},
                 activate=True)  # fmt: skip
    assert v2["status"] == "active" and v2["version"] == 2
    cards = {c["version"]: c["status"] for c in
             admin.get(f"{API}/{pid}/rate-cards").json()["cards"]}  # fmt: skip
    assert cards == {1: "inactive", 2: "active"}
    assert _lines(v2)["US"]["sell"]["data_per_mb"] == 0.006

    # The supplier publishes new rates: the card in use is flagged.
    _publish(admin, sid, "Country Name,Data/MB Rate\nUnited States,0.0060\n", mode="partial")
    active = _active(admin, pid)
    assert active["version"] == 2 and active["cost_changes"] == 1
    assert not _onboard(admin, pid)["rates_current"]["ok"]

    # Updated by the account above: a new version on today's costs, same margin, in use at once.
    r = admin.post(f"{API}/{pid}/rate-cards/{v2['id']}/update-rates", json={})
    assert r.status_code == 201, r.text
    v3 = r.json()
    assert v3["status"] == "active" and v3["version"] == 3 and v3["cost_changes"] == 0
    us = _lines(v3)["US"]
    assert us["cost"]["data_per_mb"] == 0.006 and us["sell"]["data_per_mb"] == 0.007
    assert _onboard(admin, pid)["rates_current"]["ok"]
    # Nothing left to update, and only the card in use is updated.
    assert admin.post(f"{API}/{pid}/rate-cards/{v3['id']}/update-rates",
                      json={}).status_code == 409  # fmt: skip
    assert admin.post(f"{API}/{pid}/rate-cards/{v2['id']}/update-rates",
                      json={}).status_code == 409  # fmt: skip


def test_update_selling_below_cost_needs_a_yes(admin: Session) -> None:
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "amount", "value": 0.001},
                   activate=True)  # fmt: skip
    # A typed price that the new cost overtakes.
    _publish(admin, sid, "Country Name,Data/MB Rate\nUnited States,0.0060\n", mode="partial")
    lines = _lines(card)
    assert lines["US"]["rules"]
    r = admin.post(
        f"{API}/{pid}/rate-cards",
        json={"supplier_ids": [sid], "activate": True, "margin": {"kind": "pct", "value": -50}},
    )
    assert r.status_code == 409 and r.json()["detail"][0].startswith("below_cost:")
    # Nothing was kept from the refused build: the card in use is still v1.
    assert _active(admin, pid)["version"] == 1
    r = admin.post(f"{API}/{pid}/rate-cards", json={
        "supplier_ids": [sid], "activate": True, "accept_below_cost": True,
        "margin": {"kind": "pct", "value": -50}})  # fmt: skip
    assert r.status_code == 201 and r.json()["status"] == "active"


def test_a_catalogue_needs_a_supplier(admin: Session) -> None:
    from tests.test_catalogues import _body, _live_partner

    pid, sid = _live_partner(admin)
    r = admin.post(CATS, params={"tenant_id": pid}, json=_body(""))
    assert r.status_code == 422 and "supplier" in r.text
    assert admin.post(CATS, params={"tenant_id": pid}, json=_body(sid)).status_code == 201


def test_countries_new_on_the_supplier_card_reach_the_partner_card(admin: Session) -> None:
    """A supplier publishes a card with more countries: the partner's card in use counts them
    (new_lines, part of cost_changes) and updating it adds them on the card's usual margin, so
    a new catalogue can use them."""
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)
    v1 = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 50},
                 activate=True)  # fmt: skip
    assert "JP" not in _lines(v1)
    _publish(admin, sid, "Country Name,Data/MB Rate\nJapan,0.0100\nBrazil,0.0200\n",
             mode="partial")  # fmt: skip
    active = _active(admin, pid)
    assert active["new_lines"] == 2 and active["cost_changes"] == 2
    r = admin.post(f"{API}/{pid}/rate-cards/{v1['id']}/update-rates", json={})
    assert r.status_code == 201, r.text
    v2 = r.json()
    jp = _lines(v2)["JP"]
    assert jp["cost"]["data_per_mb"] == 0.01 and jp["sell"]["data_per_mb"] == 0.015
    assert v2["new_lines"] == 0 and v2["cost_changes"] == 0
