"""Supplier types: travel (roaming hub), local (MVNO monthly plans) and IoT.

The rules (rajivt, 2026-12-11):

- A supplier has one or more types. Everything that existed before types is travel (the
  platform was built as a travel hub).
- ICCID import, supplier rate cards and catalogues are tagged with a type. A supplier with one
  type needs no picker (its type is used); a supplier with several must be told which, so 100
  eSIMs can be loaded as travel and 100 as local.
- Each type keeps its own rate card versions (one live per type), and a plan sold from a
  catalogue of one type gets an eSIM of that type.
"""

from __future__ import annotations

from datetime import date
from typing import Any

from tests.conftest import Session
from tests.test_iccid_allocation import (
    CATS,
    INV,
    SUPPLIER_1,
    _buy,
    _give_stock,
    _open,
    _partner_shop,
    _sim_n,
    sup,
)
from tests.test_inventory import _upload, iccid
from tests.test_partner_rates import _priced_supplier
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_supplier_rates import LIVE
from tests.test_suppliers import API as SUPPLIERS

COMPANY_KEYS = ("name", "legal_name", "short_name", "code", "aliases", "kind", "website",
                "country_iso2", "address_line1", "address_line2", "city", "state",
                "postal_code", "registration_number", "tax_id", "notes")  # fmt: skip


def _types(admin: Session, sid: str, types: list[str]) -> Any:
    d = admin.get(f"{SUPPLIERS}/{sid}").json()
    body = {k: d[k] for k in COMPANY_KEYS} | {"supply_types": types}
    return admin.put(f"{SUPPLIERS}/{sid}/company", json=body)


def _file(first: int, count: int) -> str:
    rows = [f"{iccid(i)},D,LPA:1$smdp.example.com${i}" for i in range(first, first + count)]
    return "ICCID,Service Type,Activation Code\n" + "\n".join(rows) + "\n"


def _sims(admin: Session, sid: str, **params: Any) -> list[dict[str, Any]]:
    return list(admin.get(f"{INV}/sims", params={"supplier_id": sid, **params}).json()["items"])


def test_types_on_import_and_rate_cards(admin: Session) -> None:
    sid = _priced_supplier(admin, SUPPLIER_1, name="Supplier One", code="supplier-1",
                           legal_name="Supplier One", short_name="Sup 1", aliases=[])  # fmt: skip
    # Existing suppliers, stock and rate cards are travel.
    assert admin.get(f"{SUPPLIERS}/{sid}").json()["supply_types"] == ["travel"]
    opts = admin.get(f"{INV}/options").json()["suppliers"]
    assert next(s for s in opts if s["id"] == sid)["supply_types"] == ["travel"]
    cards = admin.get(f"{SUPPLIERS}/{sid}/rate-cards").json()
    assert [(c["supply_type"], c["state"]) for c in cards] == [("travel", "current")]

    # One type: no picker, the file loads as travel.
    done = _upload(admin, sid, _file(1, 3), apply=True).json()
    assert done["batch"]["supply_type"] == "travel"
    assert {s["supply_type"] for s in _sims(admin, sid)} == {"travel"}

    # Two types: the import, a hand-added SIM and a new rate card must say which.
    r = _types(admin, sid, ["local", "travel"])
    assert r.status_code == 200 and r.json()["supply_types"] == ["travel", "local"], r.text
    r = _upload(admin, sid, _file(11, 2), apply=True)
    assert r.status_code == 422 and "more than one type" in r.text
    assert _upload(admin, sid, _file(11, 2), apply=True, supply_type="iot").status_code == 422
    done = _upload(admin, sid, _file(11, 2), apply=True, supply_type="local").json()
    assert done["batch"]["supply_type"] == "local"
    assert len(_sims(admin, sid, supply_type="local")) == 2
    assert len(_sims(admin, sid, supply_type="travel")) == 3
    r = admin.post(f"{INV}/sims", json={"iccid": iccid(21), "supplier_id": sid,
                                        "form_factor": "esim", "service_type": "D"})  # fmt: skip
    assert r.status_code == 422, r.text

    # A local rate card is its own line of versions: the travel one stays live beside it.
    line = {"country_iso2": "IN", "data_per_mb": 0.002}
    card = {"currency": "USD", "mode": "full", "lines": [line], "publish": True,
            "effective_from": date.today().isoformat(), **LIVE}  # fmt: skip
    r = admin.post(f"{SUPPLIERS}/{sid}/rate-cards", json=card)
    assert r.status_code == 422 and "more than one type" in r.text
    r = admin.post(f"{SUPPLIERS}/{sid}/rate-cards", json=card | {"supply_type": "local"})
    assert r.status_code == 201 and r.json()["supply_type"] == "local", r.text
    cards = admin.get(f"{SUPPLIERS}/{sid}/rate-cards").json()
    states = {c["supply_type"]: c["state"] for c in cards}
    assert states == {"travel": "current", "local": "current"}
    travel = admin.get(f"{SUPPLIERS}/{sid}/rates").json()
    local = admin.get(f"{SUPPLIERS}/{sid}/rates", params={"supply_type": "local"}).json()
    assert travel["supply_type"] == "travel" and len(travel["lines"]) == 4
    assert local["supply_type"] == "local" and [x["country_iso2"] for x in local["lines"]] == ["IN"]

    # A type in use can't be taken off the supplier.
    r = _types(admin, sid, ["travel"])
    assert r.status_code == 422 and "local" in r.text


def test_catalogue_type_picks_the_esim(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    sid = _priced_supplier(admin, SUPPLIER_1, name="Supplier One", code="supplier-1",
                           legal_name="Supplier One", short_name="Sup 1", aliases=[])  # fmt: skip
    assert _types(admin, sid, ["travel", "local"]).status_code == 200
    for n in (10001, 10002):  # travel
        r = admin.post(f"{INV}/sims", json={
            "iccid": sup(n), "supplier_id": sid, "form_factor": "esim", "service_type": "D",
            "supply_type": "travel",
            "secrets": {"activation_code": f"LPA:1$smdp.example.com$SUP{n}"}})  # fmt: skip
        assert r.status_code == 201, r.text
    for n in (10003, 10004):  # local
        r = admin.post(f"{INV}/sims", json={
            "iccid": sup(n), "supplier_id": sid, "form_factor": "esim", "service_type": "D",
            "supply_type": "local",
            "secrets": {"activation_code": f"LPA:1$smdp.example.com$SUP{n}"}})  # fmt: skip
        assert r.status_code == 201, r.text
    shop = _partner_shop(admin, "Partner A", "PARTA", [sid])
    pid = shop["pid"]
    _give_stock(admin, pid, sid, [10001, 10002, 10003, 10004])
    listed = admin.get(CATS, params={"tenant_id": pid}).json()
    assert listed["suppliers"][0]["supply_types"] == ["travel", "local"]

    bundles = [{"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 30,
                "price_rule": {"kind": "pct", "value": 50}}]  # fmt: skip
    body = {"name": "India local", "kind": "single", "supplier_id": sid, "countries": ["IN"],
            "bundles": bundles, "icon": "globe"}  # fmt: skip
    r = admin.post(CATS, params={"tenant_id": pid}, json=body)
    assert r.status_code == 422 and "more than one type" in r.text
    ids = {}
    for name, iso2, kind in (("India local", "IN", "local"), ("Japan travel", "JP", "travel")):
        r = admin.post(
            CATS,
            params={"tenant_id": pid},
            json=body | {"name": name, "countries": [iso2], "supply_type": kind},
        )
        assert r.status_code == 201 and r.json()["supply_type"] == kind, r.text
        ids[iso2] = r.json()["id"]
        r = admin.post(f"{CATS}/{ids[iso2]}/status", json={
            "status": "active", "confirm_live": True, "confirm_below_cost": True})  # fmt: skip
        assert r.status_code == 200, r.text
    _open(admin, shop)
    # Saving again without a type keeps the catalogue's own.
    got = admin.get(f"{CATS}/{ids['IN']}").json()
    assert got["supply_type"] == "local"

    # India (local) gets the first local eSIM, Japan (travel) the first travel one.
    assert _buy(admin, shop, "IN", 1)["esim"]["iccid"] == sup(10003)
    assert _buy(admin, shop, "JP", 1, esim="new")["esim"]["iccid"] == sup(10001)


def test_single_type_supplier_needs_no_type(admin: Session) -> None:
    sid = _priced_supplier(admin, SUPPLIER_1, name="Supplier One", code="supplier-1",
                           legal_name="Supplier One", short_name="Sup 1", aliases=[])  # fmt: skip
    assert _types(admin, sid, ["local"]).status_code == 422  # travel cards are in use
    _sim_n(admin, sid, 10001)
    assert _sims(admin, sid)[0]["supply_type"] == "travel"
