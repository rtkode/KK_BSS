"""Partner catalogues: packages costed from the partner's active rate card, with the per-unit
rate averaged over the countries, type rules for the countries, prices by margin, going on
sale, and who can see them."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_partner_rates import _create, _partner, _priced_supplier

API = "/api/v1/catalogues"
PARTNERS = "/api/v1/partners"

# Supplier costs; the partner's card adds 25 %, so it pays India 0.10/MB and China 0.20/MB.
COSTS = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate\n"
    "India,,,0.08,0.008,0.04,0.02\n"
    "China,,,0.16,0.024,0.08,\n"
    "United States,,,0.04,,,\n"
    "Germany,Vodafone,26202,0.02,,,\n"
    "Germany,Telekom,26201,0.04,,,\n"
)


def _live_partner(admin: Session) -> tuple[str, str]:
    sid = _priced_supplier(admin, COSTS)
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 25})
    r = admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 200, r.text
    # What it sells with: catalogues, a shop and payments.
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {
        "catalogue": "full", "storefront": "full", "billing": "full"}})  # fmt: skip
    assert r.status_code == 200, r.text
    return pid, sid


def _body(sid: str, **changes: Any) -> dict[str, Any]:
    return {
        "name": "Asia Explorer", "image_url": "https://cdn.example.com/asia.png",
        "icon": "globe", "is_popular": True, "kind": "regional", "supplier_id": sid,
        "countries": ["IN", "CN"],
        "bundles": [
            {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
             "price_rule": {"kind": "pct", "value": 50, "charm": True}},
            {"service": "data", "data_amount": 500, "data_unit": "MB", "validity_days": 3,
             "price": 60},
        ],
        **changes,
    }  # fmt: skip


def test_regional_bundles_cost_the_average_rate(admin: Session) -> None:
    pid, sid = _live_partner(admin)

    accounts = {a["id"]: a for a in admin.get(f"{API}/accounts").json()}
    assert accounts[pid]["rate_card"] == "v1" and accounts[pid]["catalogues"] == 0
    listed = admin.get(API, params={"tenant_id": pid}).json()
    assert listed["rate_card"]["currency"] == "USD" and listed["can_manage"]
    assert [(s["id"], s["countries"]) for s in listed["suppliers"]] == [(sid, 4)]

    # Base rates are what the partner pays; a country priced per network averages them.
    rates = admin.get(f"{API}/rates", params={"tenant_id": pid, "supplier_id": sid}).json()
    by = {c["iso2"]: c for c in rates["countries"]}
    assert by["IN"]["rates"]["data_per_mb"] == 0.1 and by["CN"]["rates"]["data_per_mb"] == 0.2
    assert by["DE"]["rates"]["data_per_mb"] == 0.0375 and by["DE"]["networks"] == 2
    asia = next(g for g in rates["regions"] if g["code"] == "ASIA")
    assert asia["countries"] == ["CN", "IN"]

    r = admin.post(API, params={"tenant_id": pid}, json=_body(sid))
    assert r.status_code == 201, r.text
    c = r.json()
    assert c["averages"]["data_per_mb"]["value"] == 0.15
    assert (c["averages"]["data_per_mb"]["lowest"], c["averages"]["data_per_mb"]["highest"]) == (
        0.1, 0.2,
    )  # fmt: skip
    gb, mb = c["items"]
    assert gb["cost"] == 153.6 and gb["cost_now"] == 153.6  # 0.15 x 1024
    assert gb["cost_highest"] == 204.8  # if it were all used in China
    assert gb["price"] == 230.99  # +50 % = 230.40, rounded up to .99
    assert mb["cost"] == 75 and mb["price"] == 60 and round(mb["margin"]) == -20
    assert c["status"] == "draft" and c["below_cost"] == 1 and c["price_from"] == 60

    # Selling below cost has to be confirmed before it goes on sale.
    r = admin.post(f"{API}/{c['id']}/status", json={"status": "active", "confirm_live": True})
    assert r.status_code == 409 and "below_cost" in r.text
    r = admin.post(f"{API}/{c['id']}/status", json={"status": "active", "confirm_below_cost": True,
                                                    "confirm_live": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["status"] == "active"
    assert admin.delete(f"{API}/{c['id']}").status_code == 422

    # A change to the supplier's rates shows what it reaches before it is published: this
    # catalogue on sale and the partner's active rate card, for the countries changed.
    imp = admin.get(f"/api/v1/suppliers/{sid}/rates/impact", params={"countries": "in,US"}).json()
    assert [(x["name"], x["countries"]) for x in imp["catalogues"]] == [("Asia Explorer", ["IN"])]
    assert [(x["tenant_id"], x["countries"]) for x in imp["partner_cards"]] == [(pid, ["IN", "US"])]
    none = admin.get(f"/api/v1/suppliers/{sid}/rates/impact", params={"countries": "FR"}).json()
    assert none == {"catalogues": [], "partner_cards": []}

    # A single country uses its own rate; full service adds voice and SMS.
    full = _body(sid, name="India Talk", kind="single", countries=["IN"], bundles=[
        {"service": "full", "data_amount": 2, "data_unit": "GB", "voice_minutes": 100,
         "sms_count": 50, "validity_days": 30, "price": 300},
    ])  # fmt: skip
    r = admin.post(API, params={"tenant_id": pid}, json=full)
    assert r.status_code == 201, r.text
    # 0.10 x 2048 + 0.05 x 100 + 0.01 x 50
    assert r.json()["items"][0]["cost"] == 210.3

    # Averages over two countries for voice and SMS too.
    full["kind"], full["countries"] = "regional", ["IN", "CN"]
    r = admin.post(API, params={"tenant_id": pid}, json=full)
    avg = r.json()["averages"]
    assert (avg["voice_mo"]["value"], avg["sms"]["value"]) == (0.075, 0.02)
    assert r.json()["items"][0]["cost"] == 307.2 + 7.5 + 1  # 0.15 x 2048 + 0.075 x 100 + 0.02 x 50

    copied = admin.post(f"{API}/{c['id']}/copy").json()
    assert copied["status"] == "draft" and len(copied["items"]) == 2
    rows = admin.get(API, params={"tenant_id": pid}).json()["catalogues"]
    assert len(rows) == 4

    # The dashboard's partner card counts what is on sale.
    acc = next(a for a in admin.get(f"{API}/accounts").json() if a["id"] == pid)
    assert (acc["catalogues"], acc["on_sale"], acc["drafts"]) == (4, 1, 3)
    assert (acc["bundles"], acc["countries"], acc["below_cost"]) == (2, 2, 1)


def test_live_changes_need_a_firm_confirmation(admin: Session) -> None:
    """Nothing goes on sale, and nothing on sale changes, without confirm_live."""
    pid, sid = _live_partner(admin)
    c = admin.post(API, params={"tenant_id": pid}, json=_body(sid)).json()
    url = f"{API}/{c['id']}"

    # A draft saves freely.
    assert admin.put(url, json=_body(sid, name="Asia Max")).status_code == 200

    # Putting it on sale needs the confirmation, as well as the below-cost one.
    r = admin.post(f"{url}/status", json={"status": "active", "confirm_below_cost": True})
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_live", "draft"]
    assert admin.get(url).json()["status"] == "draft"
    r = admin.post(f"{url}/status", json={"status": "active", "confirm_below_cost": True,
                                          "confirm_live": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["status"] == "active"

    # Once it's on sale, a save without it changes nothing.
    cheap = _body(sid, bundles=[{"service": "data", "data_amount": 5, "data_unit": "GB",
                                 "validity_days": 30, "price": 1}])  # fmt: skip
    r = admin.put(url, json=cheap)
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_live", "active"]
    after = admin.get(url).json()
    assert after["name"] == "Asia Max" and len(after["items"]) == 2
    r = admin.put(url, json=cheap | {"confirm_live": True})
    assert r.status_code == 200 and [i["price"] for i in r.json()["items"]] == [1]

    # Refreshing costs moves margin prices on sale, so it needs it too.
    assert admin.post(f"{url}/recost").status_code == 409
    assert admin.post(f"{url}/recost", json={"confirm_live": True}).status_code == 200

    # Taking it off sale is always allowed, and then it saves freely again.
    assert admin.post(f"{url}/status", json={"status": "inactive"}).status_code == 200
    assert admin.put(url, json=_body(sid)).status_code == 200
    assert admin.post(f"{url}/recost").status_code == 200


def test_countries_follow_the_type_and_the_rate_card(admin: Session) -> None:
    pid, sid = _live_partner(admin)

    def post(**changes: Any) -> Any:
        return admin.post(API, params={"tenant_id": pid}, json=_body(sid, **changes))

    assert post(kind="single").status_code == 201  # many countries, each sold on its own
    assert "at least one" in post(kind="single", countries=[]).text
    assert "at least two" in post(countries=["IN"]).text
    assert "more than one continent" in post(kind="global").text
    assert post(kind="global", countries=["IN", "CN", "US"]).status_code == 201
    assert "no data rate" in post(countries=["IN", "FR"]).text
    assert "supplier" in post(supplier_id="nope").text
    assert "http" in post(image_url="javascript:alert(1)").text
    dup = {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7}
    assert "the same" in post(bundles=[dup, dup]).text
    assert "voice minutes or SMS" in post(bundles=[dup | {"service": "full"}]).text


def test_account_sees_its_own_catalogues_not_others(admin: Session) -> None:
    pid, sid = _live_partner(admin)
    c = admin.post(API, params={"tenant_id": pid}, json=_body(sid)).json()
    _, plain = partner_with_admin(admin, "Plain")  # the catalogue module is off for it
    assert plain.get(API).status_code == 403
    _, other = partner_with_admin(admin, "Zeta", modules=["catalogue"])
    assert other.get(f"{API}/{c['id']}").status_code == 404
    assert other.get(API, params={"tenant_id": pid}).status_code == 404
    assert other.get(API).json()["rate_card"] is None  # its own: no card yet
    # The platform has catalogues of its own (tests/test_platform_catalogues.py), never shown
    # to a partner.
    own = admin.get(API).json()
    assert own["account"]["type"] == "platform" and own["catalogues"] == []
    assert other.get(API, params={"tenant_id": own["account"]["id"]}).status_code == 404


def _regions(admin: Session, pid: str, sid: str) -> dict[str, str]:
    rates = admin.get(f"{API}/rates", params={"tenant_id": pid, "supplier_id": sid}).json()
    return {g["code"]: g["id"] for g in rates["regions"]}


def test_single_country_catalogue_prices_each_country(admin: Session) -> None:
    pid, sid = _live_partner(admin)
    body = _body(
        sid,
        name="Country passes",
        kind="single",
        countries=["IN", "CN", "US"],
        bundles=[_body(sid)["bundles"][0]],
    )  # 1 GB / 7 days at cost + 50 %, .99
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    assert [a["key"] for a in c["areas"]] == ["IN", "CN", "US"]
    gb = c["items"][0]
    by = {a["key"]: a for a in gb["areas"]}
    # Each country at its own rate: India 0.10/MB, China 0.20/MB, US 0.05/MB.
    assert (by["IN"]["cost"], by["CN"]["cost"], by["US"]["cost"]) == (102.4, 204.8, 51.2)
    assert (by["IN"]["price"], by["CN"]["price"], by["US"]["price"]) == (153.99, 307.99, 76.99)
    assert gb["cost"] == 51.2 and gb["price"] == 76.99 and c["price_from"] == 76.99

    # A price typed for one country stays; the others follow the margin. Countries can be
    # added later (Germany) and get a price too.
    body["countries"] = ["IN", "CN", "US", "DE"]
    body["bundles"][0] |= {"id": gb["id"], "area_prices": {"CN": 250}}
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    by = {a["key"]: a for a in c["items"][0]["areas"]}
    assert by["CN"]["price"] == 250 and by["CN"]["fixed"] and not by["IN"]["fixed"]
    assert by["DE"]["cost"] == 38.4 and by["DE"]["price"] == 57.99  # 0.0375 x 1024
    # Saving without area_prices keeps what was typed.
    body["bundles"][0].pop("area_prices")
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    assert {a["key"]: a["price"] for a in c["items"][0]["areas"]}["CN"] == 250


def test_single_country_plans_switch_off_per_country(admin: Session) -> None:
    """Every bundle is a plan in every country; plans (or a whole country) can be switched off
    from the editor, and a country taken out of the catalogue."""
    pid, sid = _live_partner(admin)
    bundles = [b | {"price_rule": {"kind": "pct", "value": 50, "charm": True}, "price": None}
               for b in _body(sid)["bundles"]]  # fmt: skip
    body = _body(sid, name="Every country", kind="single", countries=["IN", "CN", "US"],
                 bundles=bundles)  # fmt: skip
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    assert (c["plans_on_sale"], c["areas_on_sale"]) == (6, 3)  # 2 bundles x 3 countries

    # China off for both bundles (the whole country), the US off for the 500 MB one.
    ids = [b["id"] for b in c["items"]]
    body["bundles"] = [b | {"id": i} for b, i in zip(bundles, ids, strict=True)]
    body["bundles"][0]["area_off"] = ["CN"]
    body["bundles"][1]["area_off"] = ["CN", "US"]
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    off = {b["id"]: sorted(a["key"] for a in b["areas"] if a["off"]) for b in c["items"]}
    assert off == {ids[0]: ["CN"], ids[1]: ["CN", "US"]}
    assert (c["plans_on_sale"], c["areas_on_sale"]) == (3, 2)
    # China's cost is the dearest; switched off, it no longer sets the lowest price.
    assert c["price_from"] == min(a["price"] for b in c["items"] for a in b["areas"]
                                  if not a["off"])  # fmt: skip

    # Saving without area_off keeps the switches; an empty list puts every country back on.
    for b in body["bundles"]:
        b.pop("area_off")
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    assert c["plans_on_sale"] == 3
    body["bundles"][1]["area_off"] = []
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    assert c["plans_on_sale"] == 5

    # Taking a country out drops its plans.
    body["countries"] = ["IN", "US"]
    c = admin.put(f"{API}/{c['id']}", json=body).json()
    assert [a["key"] for a in c["areas"]] == ["IN", "US"]
    assert (c["plans_on_sale"], c["areas_on_sale"]) == (4, 2)

    plans = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()["items"]
    areas = sorted(p["area"] for p in plans if p["catalogue_id"] == c["id"])
    assert areas == ["IN", "IN", "US", "US"]


def test_global_catalogue_under_a_name_of_its_own(admin: Session) -> None:
    """A global catalogue is one list of countries the shop shows under a name (say World),
    costed on the average of the countries' rates."""
    pid, sid = _live_partner(admin)
    one = [_body(sid)["bundles"][0]]
    body = _body(sid, name="World pass", kind="global", countries=[], bundles=one,
                 areas=[{"id": "cworld000001", "name": "World",
                         "countries": ["IN", "CN", "US", "DE"]}])  # fmt: skip
    r = admin.post(API, params={"tenant_id": pid}, json=body)
    assert r.status_code == 201, r.text
    c = r.json()
    assert [(a["key"], a["name"]) for a in c["areas"]] == [("cworld000001", "World")]
    # India 0.10, China 0.20, the US 0.05, Germany 0.0375 per MB: 0.096875 x 1024.
    assert c["items"][0]["areas"][0]["cost"] == 99.2
    plans = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()["items"]
    assert [(p["area_name"], p["rate_per_gb"]) for p in plans] == [("World", 99.2)]

    # It needs its name, and is one list.
    nameless = body | {"areas": [{"name": " ", "countries": ["IN", "CN"]}]}
    assert "name the shop shows" in admin.post(API, params={"tenant_id": pid}, json=nameless).text
    two = body | {"areas": [{"name": "A", "countries": ["IN"]}, {"name": "B", "countries": ["CN"]}]}
    assert "one list" in admin.post(API, params={"tenant_id": pid}, json=two).text


def test_regional_catalogue_sells_regions(admin: Session) -> None:
    pid, sid = _live_partner(admin)
    regions = _regions(admin, pid, sid)
    body = _body(sid, name="Regions", countries=[], regions=[regions["ASIA"], regions["EUROPE"]],
                 bundles=[_body(sid)["bundles"][0]])  # fmt: skip
    r = admin.post(API, params={"tenant_id": pid}, json=body)
    assert r.status_code == 201, r.text
    c = r.json()
    areas = {a["name"]: a for a in c["areas"]}
    # Only the countries the supplier prices count: Asia is India and China, Europe Germany.
    assert areas["Asia"]["countries"] == ["CN", "IN"] and areas["Europe"]["countries"] == ["DE"]
    assert sorted(c["countries"]) == ["CN", "DE", "IN"]
    by = {a["key"]: a for a in c["items"][0]["areas"]}
    assert by[regions["ASIA"]]["cost"] == 153.6  # the region's average, 0.15 x 1024
    assert by[regions["EUROPE"]]["cost"] == 38.4

    # A global region belongs in a global catalogue, and the other way round.
    bad = admin.post(API, params={"tenant_id": pid}, json=body | {"regions": [regions["GLOBAL"]]})
    assert "global catalogue" in bad.text
    g = admin.post(API, params={"tenant_id": pid},
                   json=body | {"kind": "global", "regions": [regions["GLOBAL"]]})  # fmt: skip
    assert g.status_code == 201 and len(g.json()["areas"]) == 1
    assert "regional catalogue" in admin.post(API, params={"tenant_id": pid}, json=body | {
        "kind": "global"}).text  # fmt: skip

    # On sale, every region needs a price.
    r = admin.post(f"{API}/{c['id']}/status", json={"status": "active", "confirm_live": True,
                                                    "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text


def test_region_country_lists_custom_groups_and_all_plans(admin: Session) -> None:
    pid, sid = _live_partner(admin)
    regions = _regions(admin, pid, sid)
    gb = _body(sid)["bundles"][0]
    # A region's country list can be edited: Asia without China.
    body = _body(sid, name="Asia lite", countries=[], bundles=[gb],
                 areas=[{"region_id": regions["ASIA"], "countries": ["IN"]}])  # fmt: skip
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    assert c["areas"][0]["countries"] == ["IN"] and c["areas"][0]["region_id"] == regions["ASIA"]
    bad = admin.post(API, params={"tenant_id": pid}, json=body | {"areas": [
        {"region_id": regions["ASIA"], "countries": ["JP"]}]})  # fmt: skip
    assert bad.status_code == 422  # not priced by this supplier

    # A custom catalogue: groups with a name of their own, from countries and whole regions.
    body = _body(sid, name="Favourites", kind="custom", countries=[], bundles=[gb], areas=[
        {"id": "cnewgroup1", "name": "India, US, Germany", "countries": ["IN", "US", "DE"]},
        {"name": "Asia plus US", "region_id": regions["ASIA"], "countries": ["US"]},
    ])  # fmt: skip
    body["bundles"][0] = gb | {"area_prices": {"cnewgroup1": 99}}
    r = admin.post(API, params={"tenant_id": pid}, json=body)
    assert r.status_code == 201, r.text
    custom = r.json()
    groups = {a["name"]: a for a in custom["areas"]}
    assert groups["India, US, Germany"]["key"] == "cnewgroup1"
    assert sorted(groups["Asia plus US"]["countries"]) == ["CN", "IN", "US"]
    prices = {a["key"]: a["price"] for a in custom["items"][0]["areas"]}
    assert prices["cnewgroup1"] == 99
    assert admin.post(API, params={"tenant_id": pid}, json=body | {"areas": []}).status_code == 422

    # All plans: one row per bundle and country or region, across catalogues.
    out = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()
    mine = [p for p in out["items"] if p["catalogue_id"] == custom["id"]]
    assert len(mine) == 2 and not any(p["on_sale"] for p in mine)
    key = groups["Asia plus US"]["key"]
    change = {"catalogue_id": custom["id"], "bundle_id": custom["items"][0]["id"], "area": key}
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [change | {"price": 180, "off": True}]})  # fmt: skip
    assert r.status_code == 200, r.text
    row = next(p for p in r.json()["items"] if p["area"] == key)
    assert row["price"] == 180 and row["fixed"] and row["off"]

    # On sale: a change there needs the firm confirmation, and a plan switched off stays off.
    r = admin.post(f"{API}/{custom['id']}/status", json={"status": "active", "confirm_live": True,
                                                        "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [change | {"off": False}]})  # fmt: skip
    assert r.status_code == 409 and "confirm_live" in r.text
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid}, json={
        "changes": [change | {"off": False}], "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    assert next(p for p in r.json()["items"] if p["area"] == key)["on_sale"]

    # Delete a plan in one group: gone from All plans and the editor keeps it gone; deleting it
    # in the last group removes the package.
    other = groups["India, US, Germany"]["key"]
    gone = {"catalogue_id": custom["id"], "bundle_id": custom["items"][0]["id"], "area": other}
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [gone | {"delete": True}]})  # fmt: skip
    assert r.status_code == 409 and "confirm_live" in r.text
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [gone | {"delete": True}], "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    left = [p["area"] for p in r.json()["items"] if p["catalogue_id"] == custom["id"]]
    assert left == [key]
    got = admin.get(f"{API}/{custom['id']}").json()
    assert {a["key"]: a["gone"] for a in got["items"][0]["areas"]}[other] is True
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [gone | {"off": False}], "confirm_live": True})  # fmt: skip
    assert r.status_code == 404
    last = {"changes": [change | {"delete": True}], "confirm_live": True}
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid}, json=last)
    assert r.status_code == 422  # an active catalogue keeps at least one plan on sale
    r = admin.post(f"{API}/{custom['id']}/status", json={"status": "draft", "confirm_live": True})
    assert r.status_code == 200, r.text
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [change | {"delete": True}]})  # fmt: skip
    assert r.status_code == 200, r.text
    assert admin.get(f"{API}/{custom['id']}").json()["items"] == []


def test_voice_bundle_skips_countries_without_a_voice_rate(admin: Session) -> None:
    pid, sid = _live_partner(admin)
    full = {"service": "full", "data_amount": 2, "data_unit": "GB", "validity_days": 10,
            "voice_minutes": 100, "sms_count": 50,
            "price_rule": {"kind": "pct", "value": 20, "charm": True}}  # fmt: skip
    body = _body(sid, name="All countries", kind="single", countries=["IN", "CN", "US", "DE"],
                 bundles=[full])  # fmt: skip
    c = admin.post(API, params={"tenant_id": pid}, json=body).json()
    by = {a["key"]: a for a in c["items"][0]["areas"]}
    # The US and Germany have no voice rate: no cost, no price, so not sold there.
    assert by["US"]["cost"] is None and by["US"]["price"] is None
    assert by["IN"]["price"] is not None
    r = admin.post(f"{API}/{c['id']}/status", json={"status": "active", "confirm_live": True,
                                                    "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
    plans = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()["items"]
    sold = sorted(p["area"] for p in plans if p["catalogue_id"] == c["id"] and p["on_sale"])
    assert sold == ["CN", "IN"]


# A data-only supplier: its rate file has no voice or SMS rate (they are null, never 0).
DATA_ONLY = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate\n"
    "France,,,0.03,,,\n"
    "Japan,,,0.05,,,\n"
)


def test_one_supplier_per_catalogue_and_data_only_has_no_voice(admin: Session) -> None:
    """A partner with two suppliers builds each catalogue on one of them; a data-only supplier's
    bundles can't include voice minutes or SMS."""
    sid = _priced_supplier(admin, COSTS)
    data = _priced_supplier(admin, DATA_ONLY, name="Datalink", legal_name="Datalink Ltd",
                            short_name="Datalink", code="datalink", aliases=[])  # fmt: skip
    pid = _partner(admin, sid)
    r = admin.put(f"{PARTNERS}/{pid}/suppliers", json={"supplier_ids": [sid, data]})
    assert r.status_code == 200, r.text
    card = _create(admin, pid, supplier_ids=[sid, data], margin={"kind": "pct", "value": 25})
    r = admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 200, r.text
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"catalogue": "full"}})
    assert r.status_code == 200, r.text

    sups = {s["id"]: s for s in admin.get(API, params={"tenant_id": pid}).json()["suppliers"]}
    assert sups[data]["plan_types"] == ["data"]
    assert (sups[data]["voice"], sups[data]["sms"]) == (False, False)
    assert sups[sid]["voice"] and sups[sid]["sms"] and sups[sid]["can_use"]

    # Each catalogue on its own supplier: one per supplier is fine.
    a = admin.post(API, params={"tenant_id": pid}, json=_body(sid, kind="single",
                                                              countries=["IN"]))  # fmt: skip
    assert a.status_code == 201, a.text
    b = admin.post(
        API,
        params={"tenant_id": pid},
        json=_body(data, name="Data Japan", kind="single", countries=["JP"]),
    )
    assert b.status_code == 201, b.text
    assert b.json()["supplier_id"] == data

    # One catalogue can't take countries from the other supplier: Japan is Datalink's.
    r = admin.post(API, params={"tenant_id": pid}, json=_body(sid, kind="single",
                                                              countries=["IN", "JP"]))  # fmt: skip
    assert r.status_code == 422 and "JP" in r.text

    # Voice or SMS on the data-only supplier is refused, on create and on save.
    full = {"service": "full", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
            "voice_minutes": 30, "sms_count": None, "price": 20}  # fmt: skip
    r = admin.post(
        API,
        params={"tenant_id": pid},
        json=_body(data, kind="single", countries=["JP"], bundles=[full]),
    )
    assert r.status_code == 422 and "data only" in r.text
    r = admin.put(f"{API}/{b.json()['id']}",
                  json=_body(data, kind="single", countries=["JP"], bundles=[full | {
                      "voice_minutes": None, "sms_count": 10}]))  # fmt: skip
    assert r.status_code == 422 and "data only" in r.text

    # The full supplier takes voice where it has a voice rate, but not SMS where it has none.
    r = admin.post(API, params={"tenant_id": pid},
                   json=_body(sid, name="US talk", kind="single", countries=["US"],
                              bundles=[full]))  # fmt: skip
    assert r.status_code == 422 and "no voice rate" in r.text
    r = admin.post(API, params={"tenant_id": pid},
                   json=_body(sid, name="India talk", kind="single", countries=["IN"],
                              bundles=[full]))  # fmt: skip
    assert r.status_code == 201, r.text
    assert r.json()["extras_blocked"] == 0


def test_countries_without_a_data_rate_are_listed_but_never_sold(admin: Session) -> None:
    """A supplier line with no data rate (an SMS rate only, say) shows the country on the rate
    card, flagged; the catalogue editor lists it as not sellable and saving refuses it."""
    sid = _priced_supplier(admin, COSTS + "France,,,,0.01,,\n")
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "pct", "value": 25})
    assert admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate",
                      json={}).status_code == 200  # fmt: skip
    admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"catalogue": "full"}})
    rates = admin.get(f"{API}/rates", params={"tenant_id": pid, "supplier_id": sid}).json()
    assert rates["no_data_rate"] == ["FR"]
    assert "FR" not in {c["iso2"] for c in rates["countries"]}
    r = admin.post(API, params={"tenant_id": pid},
                   json=_body(sid, kind="single", countries=["IN", "FR"]))  # fmt: skip
    assert r.status_code == 422 and "no data rate" in r.text
