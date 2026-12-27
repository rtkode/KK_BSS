"""The MVNO chain: suppliers' packages and roaming costs, partners' rate cards with margins, their
plans with their own margins, the shop's section, SIM stock of its own, and who sees what. The
travel eSIM side stays as it was."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import update

from app.core.config import Settings
from app.models import PartnerCatalogue
from tests.conftest import Session
from tests.mvno_helpers import (
    API,
    ROAMING,
    Provider,
    Shopper,
    lines,
    load_sims,
    make_mvno,
    market,
    package,
    partner_user,
    plans_body,
    sim_file,
)
from tests.test_inventory import iccid
from tests.test_network import make_tenant
from tests.test_storefronts import PARTNERS, STORE


@pytest.fixture
def stripe(settings: Settings) -> Iterator[Provider]:
    fake = Provider()
    settings.stripe_api_base = fake.url
    settings.public_base_url = "https://admin.example.com"
    yield fake
    fake.server.shutdown()


def test_plans_belong_to_a_partner(admin: Session, stripe: Provider) -> None:
    """The supplier charges the platform 8, the platform adds 20%: the partner pays 9.60, adds
    10% and its customer pays 10.56."""
    shop = market(admin)
    pid, sid = shop["pid"], shop["sid"]
    r = admin.post(f"{API}/packages", json=package(sid, "GB8", costs={"1": 8}))
    pkg = r.json()["id"]
    line = {"package_id": pkg, "term": 1, "margin_type": "percent", "margin_value": 20}
    card = {"currency": "USD", "status": "active", "lines": [line], "confirm_live": True}
    body = plans_body(pkg)
    body["plans"][0]["prices"] = {"1": {"type": "percent", "value": 10}}

    # The platform has no shop plans of its own, live or draft.
    for state in ("live", "draft"):
        r = admin.put(f"{API}/plans", json={**body, "status": state})
        assert r.status_code == 422 and "belong to a partner" in r.text
    # Nothing the partner's rate card doesn't have can be sold.
    r = admin.put(f"{API}/plans", params={"tenant_id": pid}, json=body)
    assert r.status_code == 422, r.text

    r = admin.put(f"{API}/rate-cards/{pid}", json=card)
    assert r.status_code == 200, r.text
    r = admin.put(f"{API}/plans", params={"tenant_id": pid}, json=body)
    assert r.status_code == 200, r.text
    d = r.json()
    assert [(p["id"], p["terms"]) for p in d["packages"]] == [(pkg, [{"term": 1, "cost": "9.60"}])]
    price = d["plans"][0]["prices"]["1"]
    assert (price["cost"], price["price"]) == ("9.60", "10.56")
    above = admin.get(f"{API}/rate-cards/{pid}").json()["lines"][0]
    assert (above["cost"], above["price"]) == ("8.00", "9.60")
    row = next(a for a in admin.get(f"{API}/overview").json()["accounts"] if a["id"] == pid)
    assert (row["rate_card"], row["plans"], row["plans_on_sale"]) == ("active", "live", 1)
    # The partner itself sees what it pays, never the supplier's cost.
    boss = partner_user(admin, pid, "partner_admin")
    own = boss.get(f"{API}/rate-cards/{pid}").json()
    assert own["lines"][0]["cost"] == "9.60" and "8.00" not in str(own)


def test_mobile_only_partner_is_sent_to_its_mvno_pages(admin: Session) -> None:
    pid = make_tenant(admin, "Mobile Only")["tenant"]["id"]
    d = admin.get(f"{PARTNERS}/{pid}").json()
    basics = {"name": d["name"], "code": d["profile"]["code"] or "MOB"}
    for types, tabs in ((["mvno", "retail"], ("tab:mvnoCard", "tab:mvnoPlans")),
                        (["mvno", "travel"], ("tab:rates", "tab:catalogues"))):  # fmt: skip
        r = admin.put(f"{PARTNERS}/{pid}/basics", json={**basics, "business_types": types})
        assert r.status_code == 200, r.text
        d = admin.get(f"{PARTNERS}/{pid}").json()
        for rows in (d["onboarding"], d["stages"]):
            by = {x["key"]: x["target"] for x in rows}
            assert (by["rate_card"], by["catalogue"]) == tabs


def test_chain_from_supplier_to_shop(admin: Session, stripe: Provider) -> None:
    shop = market(admin)
    pid, sid, pkg = shop["pid"], shop["sid"], shop["pkg"]

    # Cost 10 and 100, plus 20% for the partner: 12 and 120. The partner's own prices: 20 fixed
    # and 50% on 120.
    card = admin.get(f"{API}/rate-cards/{pid}").json()
    assert {(x["term"], float(x["cost"]), float(x["price"])) for x in card["lines"]} == {
        (1, 10, 12), (12, 100, 120)}  # fmt: skip
    mine = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()
    p = mine["plans"][0]["prices"]
    assert (float(p["1"]["cost"]), float(p["1"]["price"])) == (12, 20)
    assert (float(p["12"]["cost"]), float(p["12"]["price"])) == (120, 180)

    # The shop has a section of its own for it, with roaming at both margins (20%, then 50%).
    shelf = admin.client.get(f"{STORE}/stores/{shop['slug']}/mvno").json()
    assert shelf["open"] and shelf["currency"] == "USD" and shelf["checkout"]
    plan = shelf["plans"][0]
    assert plan["prices"] == {"1": 20.0, "12": 180.0}
    assert (plan["data_mb"], plan["voice_minutes"], plan["sms_count"]) == (2048, 100, 200)
    rates = {r["country"]: r for r in shelf["roaming"][0]["rates"]}
    assert rates["FR"]["call_out"] == pytest.approx(0.2 * 1.2 * 1.5)
    assert rates["TR"]["sms"] is None
    # Nothing a customer shouldn't know.
    text = admin.client.get(f"{STORE}/stores/{shop['slug']}/mvno").text
    assert "cost" not in text and "supplier" not in text and sid not in text and pkg not in text

    # Travel destinations are still sold as before.
    dest = admin.client.get(f"{STORE}/stores/{shop['slug']}/destinations/IN").json()
    assert dest["plans"]

    # Unlimited everything at another price; the country is the supplier's own.
    r = admin.post(f"{API}/packages", json=package(
        sid, "MAX", countries=[], data_mb=None,
        data_unlimited=True, voice_minutes=None, voice_unlimited=True, sms_count=1000,
        costs={"1": 25}))  # fmt: skip
    assert r.status_code == 201 and "nlimited" in r.json()["allowance"], r.text
    assert r.json()["countries"] == ["GB"]
    # The same code twice, no cost, another country or several, nothing in it.
    for bad in (package(sid, "UK2"), package(sid, "X", costs={}),
                package(sid, "X", countries=["FR"]),
                package(sid, "X", countries=["GB", "FR"], region_name="Two"),
                package(sid, "X", data_mb=None, voice_minutes=None, sms_count=None),
                package(sid, "X", costs={"1": -5})):  # fmt: skip
        assert admin.post(f"{API}/packages", json=bad).status_code == 422, bad


def test_rate_cards_page_shows_mvno_next_to_travel(admin: Session, stripe: Provider) -> None:
    shop = market(admin, sims=0)
    pid, sid = shop["pid"], shop["sid"]
    row = next(x for x in admin.get("/api/v1/suppliers/rates/overview").json() if x["id"] == sid)
    assert row["supply_types"] == ["travel", "local"] and row["current"]

    def partner(who: Session, tid: str) -> dict[str, Any]:
        rows = who.get(f"{PARTNERS}/rate-card-overview").json()
        return next(x for x in rows if x["tenant_id"] == tid)

    # 20% on cost is a margin of 16.7% of the price, the same figure as in the MVNO menu.
    p = partner(admin, pid)
    assert p["card"]["status"] == "active" and not p["mvno_only"]
    assert p["mvno"] == {"status": "active", "currency": "USD", "packages": 1, "margin": 16.7,
                         "drift": 0}  # fmt: skip
    mine = next(x for x in admin.get(f"{API}/rate-cards").json() if x["tenant_id"] == pid)
    assert {k: mine[k] for k in p["mvno"]} == p["mvno"]

    # A partner of mobile plans alone needs no travel card; a travel one has no MVNO part.
    other = make_tenant(admin, "Mobile Only")["tenant"]["id"]
    for types, only, has in ((["mvno"], True, True), (["travel"], False, False)):
        r = admin.put(f"{PARTNERS}/{other}/basics", json={
            "business_types": types, "name": "Mobile Only", "code": "MOB"})  # fmt: skip
        assert r.status_code == 200, r.text
        p = partner(admin, other)
        assert p["card"] is None and p["mvno_only"] is only and bool(p["mvno"]) is has
        assert not p["mvno"] or p["mvno"]["status"] is None


def test_costs_that_move_are_flagged_not_applied(admin: Session, stripe: Provider) -> None:
    shop = market(admin)
    pid, sid, pkg = shop["pid"], shop["sid"], shop["pkg"]
    new = package(sid, costs={"1": 15, "12": 100})
    r = admin.put(f"{API}/packages/{pkg}", json=new)
    assert r.status_code == 409 and r.json()["detail"][0] == "confirm_live"
    assert admin.put(f"{API}/packages/{pkg}", json={**new, "confirm_live": True}).status_code == 200

    card = admin.get(f"{API}/rate-cards/{pid}").json()
    assert [(d["term"], float(d["was"]), float(d["now"])) for d in card["drift"]] == [(1, 10, 15)]
    assert float(next(x for x in card["lines"] if x["term"] == 1)["price"]) == 12
    url = f"{API}/rate-cards/{pid}/refresh"
    assert admin.post(url, json={}).status_code == 409
    card = admin.post(url, json={"confirm_live": True}).json()
    assert float(next(x for x in card["lines"] if x["term"] == 1)["price"]) == 18
    assert card["drift"] == []

    # Now the partner's own plan is on an old cost, and its fixed price still covers it.
    mine = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()
    assert [d["term"] for d in mine["drift"]] == [1]
    mine = admin.post(f"{API}/plans/refresh", params={"tenant_id": pid},
                      json={"confirm_live": True}).json()  # fmt: skip
    assert mine["drift"] == [] and float(mine["plans"][0]["prices"]["1"]["price"]) == 20
    # Never sold below cost.
    low = plans_body(pkg)
    low["plans"][0]["prices"] = {"1": {"type": "price", "value": 17}}
    r = admin.put(f"{API}/plans", params={"tenant_id": pid}, json=low)
    assert r.status_code == 422, r.text

    # A package switched off is gone from the shop; one in use can't be deleted.
    assert admin.delete(f"{API}/packages/{pkg}").status_code == 422
    admin.put(f"{API}/packages/{pkg}", json={**new, "active": False, "confirm_live": True})
    assert not admin.client.get(f"{STORE}/stores/{shop['slug']}/mvno").json()["open"]


def test_a_partner_sees_its_own_part_only(admin: Session, stripe: Provider) -> None:
    shop = market(admin)
    pid, sid, pkg = shop["pid"], shop["sid"], shop["pkg"]
    boss = partner_user(admin, pid, "partner_admin")
    assert boss.get(f"{API}/packages").status_code == 403
    assert boss.put(f"{API}/suppliers/{sid}/roaming", json=ROAMING).status_code == 403
    mine = boss.get(f"{API}/plans").json()
    assert mine["packages"][0]["supplier_name"] is None
    assert float(mine["packages"][0]["terms"][0]["cost"]) == 12
    card = boss.get(f"{API}/rate-cards/{pid}").json()
    assert {float(x["cost"]) for x in card["lines"]} == {12, 120}  # not our 10 and 100
    assert card["roaming_margin"] == 0 and not card["can_edit"] and card["updated_by"] is None
    own = {"currency": "USD", "status": "active", "lines": lines(pkg, 0, 0), "confirm_live": True}
    assert boss.put(f"{API}/rate-cards/{pid}", json=own).status_code == 403
    o = boss.get(f"{API}/overview").json()
    assert o["name"] and not o["platform"] and o["plans_on_sale"] == 1

    # A partner below it, at a margin of its own: 12 plus 25% is 15.
    sub = make_tenant(boss, "Nova North")["tenant"]["id"]
    assert boss.get(f"{API}/plans", params={"tenant_id": sub}).status_code == 409  # MVNO off
    d = boss.get(f"{PARTNERS}/{sub}").json()
    r = boss.put(f"{PARTNERS}/{sub}/basics", json={
        "business_types": ["mvno", "wholesale"], "name": d["name"], "code": "NNTH"})  # fmt: skip
    assert r.status_code == 200, r.text
    r = boss.put(f"{PARTNERS}/{sub}/suppliers", json={"supplier_ids": [sid]})
    assert r.status_code == 200, r.text
    r = boss.put(f"{API}/rate-cards/{sub}", json={
        "currency": "USD", "status": "active", "roaming_margin": 0, "lines": lines(pkg, 25, 25)[:1],
        "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    assert float(r.json()["lines"][0]["cost"]) == 12 and float(r.json()["lines"][0]["price"]) == 15
    # Another partner's account isn't there for it.
    other = make_tenant(admin, "Globex")["tenant"]["id"]
    assert boss.get(f"{API}/plans", params={"tenant_id": other}).status_code == 404


def test_sim_stock_is_its_own(admin: Session, stripe: Provider) -> None:
    shop = market(admin, sims=0)
    pid, sid = shop["pid"], shop["sid"]
    code = "LPA:1$smdp.example.com$TRAVEL"
    r = admin.post("/api/v1/inventory/sims", json={
        "iccid": iccid(900), "supplier_id": sid, "form_factor": "esim", "service_type": "D",
        "supply_type": "travel", "secrets": {"activation_code": code}})  # fmt: skip
    assert r.status_code == 201, r.text
    url = f"{API}/sims/import"

    def check(data: bytes, **form: Any) -> Any:
        return admin.post(url, data={"supplier_id": sid, **form},
                          files={"file": ("s.csv", data, "text/csv")}).json()  # fmt: skip

    got = check(sim_file(1, 2) + b"\n" + sim_file(900, 1).split(b"\n")[1] + b"\n"
                + sim_file(1, 1).split(b"\n")[1] + b"\n8944,12,eSIM,,1,2")  # fmt: skip
    assert (got["good"], got["wrong"], got["loaded"]) == (2, 3, 0)
    text = str(got["rows"])
    assert "travel SIM stock" in text and "also on line" in text
    assert load_sims(admin, sid, 1, 6).json()["loaded"] == 6
    assert check(sim_file(1, 1))["wrong"] == 1  # there already
    assert load_sims(admin, sid, 20, 2, "pSIM").json()["loaded"] == 2

    s = admin.get(f"{API}/sims").json()
    assert s["total"] == 8 and s["counts"] == {"available": 8} and s["can_load"]
    # The travel stock doesn't know them.
    travel = admin.get("/api/v1/inventory/sims", params={"supplier_id": sid}).json()
    assert travel["total"] == 1

    # Give some to the partner, by number and by hand; codes are shown on request only.
    r = admin.post(f"{API}/sims/allocate", json={"count": 3, "partner_id": pid})
    assert r.status_code == 200 and r.json() == {"moved": 3}, r.text
    assert admin.post(f"{API}/sims/allocate",
                      json={"count": 99, "partner_id": pid}).status_code == 422  # fmt: skip
    held = {h["name"]: h["esim"] for h in admin.get(f"{API}/sims").json()["holders"]}
    assert held[None] == 3 and 3 in held.values()
    sim = s["items"][0]
    assert "puk1" in sim["secrets"] and "1000000" not in str(s)
    codes = admin.post(f"{API}/sims/{sim['id']}/secrets").json()
    assert codes["puk1"].startswith("100000") and codes["pin1"] == "1234"
    log = admin.get("/api/v1/audit-logs", params={"action": "mvno.sim_codes_shown"})
    assert log.status_code == 200 and "mvno.sim_codes_shown" in log.text
    assert admin.delete(f"{API}/sims/{sim['id']}").status_code == 204


def test_either_or_both(admin: Session, stripe: Provider) -> None:
    """A partner is travel, MVNO or both; MVNO pages and shop section are off for travel only."""
    from tests.test_customers import _shop

    shop = _shop(admin)
    pid, slug = shop["pid"], shop["slug"]
    assert admin.get(f"{API}/plans", params={"tenant_id": pid}).status_code == 409
    assert admin.client.get(f"{STORE}/stores/{slug}/mvno").json()["open"] is False
    assert admin.client.get(f"{STORE}/stores/{slug}").json()["mvno"] is None
    make_mvno(admin, pid, shop["sid"])
    assert admin.get(f"{API}/plans", params={"tenant_id": pid}).status_code == 200
    # MVNO only.
    r = admin.post(PARTNERS, json={"business_types": ["mvno", "retail"], "name": "Only", "code":
                                   "ONLY"})  # fmt: skip
    assert r.status_code == 201, r.text
    only = r.json()["id"]
    assert admin.get(f"{API}/plans", params={"tenant_id": only}).status_code == 200
    # Back to travel only, while nobody is subscribed.
    d = admin.get(f"{PARTNERS}/{pid}").json()
    r = admin.put(f"{PARTNERS}/{pid}/basics", json={
        "business_types": ["travel", "retail"], "name": d["name"],
        "code": d["profile"]["code"]})  # fmt: skip
    assert r.status_code == 200, r.text
    assert admin.get(f"{API}/plans", params={"tenant_id": pid}).status_code == 409


def test_mobile_plans_never_replace_the_travel_home_page(
    admin: Session, stripe: Provider,
) -> None:  # fmt: skip
    """A partner with travel plans on sale keeps its travel shop, also when its business types
    say MVNO only: the mobile plans are an extra section."""
    shop = market(admin, sims=0)
    pid, info = shop["pid"], f"{STORE}/stores/{shop['slug']}"
    assert admin.client.get(info).json()["mvno"]["travel"] is True
    d = admin.get(f"{PARTNERS}/{pid}").json()
    r = admin.put(f"{PARTNERS}/{pid}/basics", json={
        "business_types": ["mvno", "retail"], "name": d["name"],
        "code": d["profile"]["code"]})  # fmt: skip
    assert r.status_code == 200, r.text
    assert admin.client.get(info).json()["mvno"]["travel"] is True
    assert admin.client.get(f"{info}/destinations").json()
    # Without any travel catalogue the shop does open with the mobile plans.
    with admin.client.app.state.database.session() as s:  # type: ignore[attr-defined]
        s.execute(update(PartnerCatalogue).values(status="draft"))
        s.commit()
    assert admin.client.get(info).json()["mvno"]["travel"] is False


def test_reminder_rules(admin: Session, stripe: Provider) -> None:
    shop = market(admin, sims=0)
    q = {"tenant_id": shop["pid"]}
    d = admin.get(f"{API}/rules", params=q).json()
    assert (d["remind_days"], d["alert_days"], d["retry_days"], d["grace_days"], d["own"]) == (
        [7, 3, 1], 3, [1, 3, 5], 7, False)  # fmt: skip
    body = {"remind_days": [5, 10], "alert_days": 4, "retry_days": [2], "grace_days": 6}
    d = admin.put(f"{API}/rules", params=q, json=body).json()
    assert d["own"] and d["remind_days"] == [10, 5]
    for bad in ({"alert_days": 0}, {"grace_days": 0}, {"remind_days": []}, {"retry_days": [9]}):
        r = admin.put(f"{API}/rules", params=q, json={**body, **bad})
        assert r.status_code == 422, (bad, r.text)


def test_an_mvno_supplier_operates_in_one_country(admin: Session, stripe: Provider) -> None:
    shop = market(admin)
    sid, pkg = shop["sid"], shop["pkg"]
    url = f"/api/v1/suppliers/{sid}"

    # The first package said which country (this supplier sells travel eSIMs too: its map stays).
    s = admin.get(url).json()
    assert s["mvno_country"] == "GB" and "travel" in s["supply_types"]
    served = {c["country_iso2"] for c in s["coverage"]}
    assert {c["key"] for c in s["checks"]} >= {"coverage", "mvno_country"}
    listed = admin.get(f"{API}/packages").json()["suppliers"]
    assert next(x for x in listed if x["id"] == sid)["country"] == "GB"

    # Another country moves the packages on sale, after a firm yes, all the way to the shop.
    def move(iso2: str, **over: Any) -> Any:
        return admin.put(f"{url}/mvno-country", json={"country_iso2": iso2, **over})

    assert move("ZZ", confirm_live=True).status_code == 422
    r = move("FR")
    assert r.status_code == 409 and r.json()["detail"][0] == "confirm_live"
    assert admin.get(url).json()["mvno_country"] == "GB"
    r = move("FR", confirm_live=True)
    assert r.status_code == 200 and r.json()["mvno_country"] == "FR", r.text
    assert {c["country_iso2"] for c in r.json()["coverage"]} == served
    assert [p["countries"] for p in admin.get(f"{API}/packages").json()["packages"]] == [["FR"]]
    card = admin.get(f"{API}/rate-cards/{shop['pid']}").json()
    assert next(p for p in card["packages"] if p["id"] == pkg)["countries"] == ["FR"]
    shelf = admin.client.get(f"{STORE}/stores/{shop['slug']}/mvno").json()
    assert "FR" in str(shelf["plans"][0]) and "GB" not in str(shelf["plans"][0]["countries"])


def test_a_package_with_subscribers_keeps_its_country(
    admin: Session, stripe: Provider, monkeypatch: pytest.MonkeyPatch
) -> None:
    shop = market(admin)
    who = Shopper(admin, shop, stripe, monkeypatch)
    who.buy()
    r = admin.put(f"/api/v1/suppliers/{shop['sid']}/mvno-country",
                  json={"country_iso2": "FR", "confirm_live": True})  # fmt: skip
    assert r.status_code == 422 and "subscribed" in r.text


def test_setting_up_a_supplier_of_mvno_plans_alone(admin: Session) -> None:
    r = admin.post("/api/v1/suppliers", json={
        "name": "Isle Mobile", "code": "ISLE", "supply_types": ["local"]})  # fmt: skip
    assert r.status_code == 201, r.text
    url = f"/api/v1/suppliers/{r.json()['id']}"
    assert admin.put(f"{url}/contacts", json={"email": "a@isle.example.com"}).status_code == 200
    r = admin.put(f"{url}/services", json={
        "services": ["data", "voice", "sms"], "plan_types": ["full"], "sim_types": ["psim"],
        "technologies": ["4g"]})  # fmt: skip
    assert r.status_code == 200, r.text
    keys = {c["key"]: c["ok"] for c in r.json()["checks"]}
    assert keys["mvno_country"] is False and "coverage" not in keys
    r = admin.put(f"{url}/mvno-country", json={"country_iso2": "GB"})
    assert r.status_code == 200 and r.json()["setup_step"] == 4, r.text
    # A package can be added while it is still a draft, before the step is finished.
    sid = r.json()["id"]
    assert admin.post(f"{API}/packages", json=package(sid)).status_code == 201
    assert sid in {x["id"] for x in admin.get(f"{API}/packages").json()["suppliers"]}
    r = admin.put(f"{url}/coverage", json={"countries": []})
    assert r.status_code == 200 and r.json()["setup_step"] == 5
    assert [c["country_iso2"] for c in r.json()["coverage"]] == ["GB"]
    assert next(c for c in r.json()["checks"] if c["key"] == "mvno_country")["ok"]
