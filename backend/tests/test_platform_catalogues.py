"""The platform (super admin) builds catalogues of its own, with the same wizard as partners,
costed from its suppliers' live rate cards (it has no partner rate card above it)."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_catalogues import _body
from tests.test_network import partner_with_admin
from tests.test_partner_rates import _priced_supplier, _publish, _supplier

API = "/api/v1/catalogues"

# What the platform pays its supplier: no margin on top, these are its costs.
COSTS = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate\n"
    "India,,,0.08,0.008,0.04,0.02\n"
    "China,,,0.16,0.024,0.08,\n"
    "Germany,Vodafone,26202,0.02,,,\n"
    "Germany,Telekom,26201,0.04,,,\n"
)


def test_platform_has_no_rates_until_a_supplier_card_is_live(admin: Session) -> None:
    sid = _supplier(admin)  # a draft supplier, nothing published
    out = admin.get(API).json()
    assert out["account"]["type"] == "platform" and out["rate_card"] is None
    r = admin.post(API, json=_body(sid))
    assert r.status_code == 422 and "no active rate card" in r.text


def test_platform_builds_catalogues_on_live_supplier_rates(admin: Session) -> None:
    sid = _priced_supplier(admin, COSTS)

    # The catalogues dashboard lists the platform's own account, costed from supplier rates.
    rows = admin.get(f"{API}/accounts").json()
    own = next(a for a in rows if a["own"])
    assert own["type"] == "platform" and own["rate_card"] == "Live supplier rates"

    listed = admin.get(API).json()
    assert listed["rate_card"]["platform"] is True and listed["rate_card"]["currency"] == "USD"
    assert listed["can_manage"]
    assert [(s["id"], s["countries"], s["can_use"]) for s in listed["suppliers"]] == [
        (sid, 3, True)
    ]

    # Base rates are the supplier's live rates; a country priced per network averages them.
    rates = admin.get(f"{API}/rates", params={"supplier_id": sid}).json()
    by = {c["iso2"]: c for c in rates["countries"]}
    assert by["IN"]["rates"]["data_per_mb"] == 0.08 and by["CN"]["rates"]["data_per_mb"] == 0.16
    assert by["DE"]["rates"]["data_per_mb"] == 0.03 and by["DE"]["networks"] == 2

    r = admin.post(API, json=_body(sid))
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["averages"]["data_per_mb"]["value"] == 0.12
    gb, _ = c["items"]
    assert gb["cost"] == 122.88  # 0.12 x 1024
    assert gb["price"] == 184.99  # +50 % = 184.32, rounded up to .99

    r = admin.post(f"{API}/{c['id']}/status", json={"status": "active", "confirm_below_cost": True,
                                                    "confirm_live": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["status"] == "active"
    own = next(a for a in admin.get(f"{API}/accounts").json() if a["own"])
    assert (own["catalogues"], own["on_sale"]) == (1, 1)

    # A new supplier rate shows at once in the costs now (the saved cost is kept until recost).
    _publish(admin, sid, COSTS.replace("India,,,0.08", "India,,,0.10"))
    again = admin.get(f"{API}/{c['id']}").json()
    assert again["items"][0]["cost"] == 122.88 and again["items"][0]["cost_now"] == 133.12

    # A partner never sees the platform's catalogues.
    _, other = partner_with_admin(admin, "Zeta", modules=["catalogue"])
    assert other.get(f"{API}/{c['id']}").status_code == 404
    assert other.get(API, params={"tenant_id": own["id"]}).status_code == 404
    assert all(not a["own"] or a["type"] != "platform" for a in other.get(f"{API}/accounts").json())


def test_only_active_suppliers_cost_platform_catalogues(admin: Session) -> None:
    sid = _priced_supplier(admin, COSTS)
    draft = _supplier(
        admin, name="Second Net", short_name="Second", code="second", aliases=[]
    )  # priced, but still in setup
    _publish(admin, draft, COSTS)
    assert [s["id"] for s in admin.get(API).json()["suppliers"]] == [sid]
