"""Which eSIM (ICCID) a shop sale goes on, for a partner with one supplier and a partner with two.

The rules (rajivt, 2026-12-10):

- A plan's eSIM comes from the partner's stock of the supplier of the catalogue the plan was sold
  from (one supplier per catalogue; where two suppliers sell a country, the shop shows only the
  default supplier's plans, so the default decides the supplier).
- A customer who already has an eSIM from that supplier is asked: add the plan to it, or get a
  new eSIM. With no eSIM from that supplier (a new customer, or eSIMs from other suppliers only),
  a new eSIM is given without asking.
- The order page shows the ICCID and every plan on it.

The worked example from the request: two suppliers, each with six eSIMs (SUP10001.. and
SUP20001..; here real ICCIDs ending in 10001.. and 20001..), Partner A on supplier 1 and
Partner B on both, Australia and the USA sold by both suppliers.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import select

from app.core.ratelimit import RateLimiter
from app.models import Customer, CustomerService, StoreOrder
from app.models.base import utcnow
from app.services import customer_auth
from tests.conftest import Session
from tests.test_customers import _pay
from tests.test_inventory import iccid
from tests.test_partner_rates import _create, _partner, _priced_supplier
from tests.test_payments import GOOD, PAY, FakeStripe, _gateway, stripe  # noqa: F401
from tests.test_storefronts import API as SHOPS
from tests.test_storefronts import PARTNERS, STORE, make_zip, upload

CATS = "/api/v1/catalogues"
INV = "/api/v1/inventory"
HEAD = ("Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
        "Voice MT Per Min Rate\n")  # fmt: skip
# The request's rates (10, 11, 12, 14 ...) as cents per MB. Both suppliers sell Australia and
# the USA, each on its own network (a partner card keeps one supplier per country and network).
SUPPLIER_1 = HEAD + (
    "India,,,0.010,,,\n"
    "Japan,,,0.011,,,\n"
    "Australia,Telstra,50501,0.012,,,\n"
    "United States,AT&T,310410,0.014,,,\n"
)
SUPPLIER_2 = HEAD + (
    "Nepal,,,0.014,,,\n"
    "China,,,0.011,,,\n"
    "Australia,Optus,50502,0.014,,,\n"
    "United States,T-Mobile,310260,0.010,,,\n"
)
PREFIX = "8901260123456"  # + 5 digits + check digit: 19 digits, ending in the SUP number


def sup(n: int) -> str:
    """The ICCID standing for the request's SUPn (SUP10001 -> ...10001 + check digit)."""
    return iccid(n, PREFIX)


def _suppliers(admin: Session) -> tuple[str, str]:
    s1 = _priced_supplier(admin, SUPPLIER_1, name="Supplier One", code="supplier-1",
                          legal_name="Supplier One", short_name="Sup 1", aliases=[])  # fmt: skip
    s2 = _priced_supplier(admin, SUPPLIER_2, name="Supplier Two", code="supplier-2",
                          legal_name="Supplier Two", short_name="Sup 2", aliases=[])  # fmt: skip
    # Six eSIMs each, in the platform's free stock.
    for n in range(10001, 10007):
        _sim_n(admin, s1, n)
    for n in range(20001, 20007):
        _sim_n(admin, s2, n)
    return s1, s2


def _sim_n(admin: Session, sid: str, n: int) -> None:
    r = admin.post(f"{INV}/sims", json={
        "iccid": sup(n), "supplier_id": sid, "form_factor": "esim", "service_type": "D",
        "secrets": {"activation_code": f"LPA:1$smdp.example.com$SUP{n}"},
    })  # fmt: skip
    assert r.status_code == 201, r.text


def _give_stock(admin: Session, pid: str, sid: str, numbers: list[int]) -> None:
    r = admin.post(f"{PARTNERS}/{pid}/stock/allocate", json={
        "supplier_id": sid, "form_factor": "esim", "iccids": [sup(n) for n in numbers],
        "apply": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["matched"] == len(numbers), r.text


def _partner_shop(admin: Session, name: str, code: str, sids: list[str]) -> dict[str, Any]:
    """A partner on these suppliers, its card, and an open shop taking test card payments."""
    pid = _partner(admin, sids[0], name=name, code=code)
    r = admin.put(f"{PARTNERS}/{pid}/suppliers", json={"supplier_ids": sids})
    assert r.status_code == 200, r.text
    card = _create(admin, pid, supplier_ids=sids, margin={"kind": "pct", "value": 25})
    r = admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 200, r.text
    mods = {"catalogue": "full", "storefront": "full", "billing": "full", "support": "full"}
    assert admin.put(f"{PARTNERS}/{pid}/access", json={"modules": mods}).status_code == 200
    t = upload(admin, make_zip()).json()
    assert admin.put(f"{SHOPS}/{pid}", json={"template_id": t["id"]}).status_code == 200
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    g = _gateway(admin)
    tg = admin.post(f"{PAY}/accounts/{pid}/gateways", json={"gateway_id": g["id"]}).json()
    tg_id = tg["gateways"][0]["id"]
    base = f"{PAY}/accounts/{pid}/gateways/{tg_id}"
    admin.put(f"{base}/credentials", json={"mode": "test", "values": {"secret_key": GOOD}})
    admin.post(f"{base}/verify")
    admin.post(f"{base}/webhook")
    assert admin.post(f"{base}/status", json={"active": True}).status_code == 200
    admin.client.app.state.store_checkout_limiter = RateLimiter(1000)
    admin.client.app.state.store_quote_limiter = RateLimiter(1000)
    admin.client.app.state.store_limiter = RateLimiter(1000)
    return {"pid": pid, "slug": slug, "tg": tg_id}


def _open(admin: Session, shop: dict[str, Any]) -> None:
    """The shop opens once something is on sale."""
    r = admin.post(f"{SHOPS}/{shop['pid']}/status", json={"enabled": True})
    assert r.status_code == 200, r.text


def _catalogue(admin: Session, pid: str, sid: str, name: str, countries: list[str]) -> str:
    """A single-country catalogue with three bundles, 1, 2 and 3 GB, put on sale."""
    bundles = [{"service": "data", "data_amount": gb, "data_unit": "GB", "validity_days": 30,
                "price_rule": {"kind": "pct", "value": 50, "charm": True}}
               for gb in (1, 2, 3)]  # fmt: skip
    r = admin.post(CATS, params={"tenant_id": pid}, json={
        "name": name, "kind": "single", "supplier_id": sid, "countries": countries,
        "bundles": bundles, "icon": "globe", "is_popular": False})  # fmt: skip
    assert r.status_code == 201, r.text
    cid = r.json()["id"]
    r = admin.post(f"{CATS}/{cid}/status", json={"status": "active", "confirm_live": True,
                                                 "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
    return str(cid)


def _plan(c: Any, slug: str, iso2: str, gb: int) -> dict[str, Any]:
    plans = c.get(f"{STORE}/stores/{slug}/destinations/{iso2}").json()["plans"]
    return next(p for p in plans if p["data_amount"] == gb and p["data_unit"] == "GB")


EMAIL = "customer.p@example.com"
OTHER = "customer.q@example.com"


def _choice(admin: Session, shop: dict[str, Any], iso2: str, gb: int,
            email: str = EMAIL) -> dict[str, Any]:  # fmt: skip
    """The question before paying: the eSIMs the customer has from this plan's supplier."""
    c, slug = admin.client, shop["slug"]
    plan = _plan(c, slug, iso2, gb)
    r = c.post(f"{STORE}/stores/{slug}/esim-choice", json={"plan_id": plan["id"], "email": email})
    assert r.status_code == 200, r.text
    return dict(r.json())


def _buy(admin: Session, shop: dict[str, Any], iso2: str, gb: int, esim: str | None = None,
         email: str = EMAIL) -> dict[str, Any]:  # fmt: skip
    """Pay for a plan (esim: "new" or the id of an eSIM the customer has); the order page."""
    c, slug = admin.client, shop["slug"]
    plan = _plan(c, slug, iso2, gb)
    body = {"plan_id": plan["id"], "email": email, "country": iso2, "esim": esim}
    r = c.post(f"{STORE}/stores/{slug}/checkout", json=body)
    assert r.status_code == 200, r.text
    made = r.json()
    _pay(admin, shop, made["order_id"])
    o = c.get(f"{STORE}/stores/{slug}/orders/{made['order_id']}",
              params={"key": made["key"]}).json()  # fmt: skip
    assert o["status"] == "paid" and o["fulfilment"] == "delivered", o
    return dict(o)


def _order_signed_in(admin: Session, shop: dict[str, Any], oid: str, email: str) -> Any:
    """The order page as `email`, signed in to the shop, sees it."""
    app: Any = admin.client.app
    with app.state.database.session() as db:
        o = db.get(StoreOrder, oid)
        me = db.scalar(
            select(Customer).where(Customer.tenant_id == o.tenant_id, Customer.email == email)
        )
        if me is None:
            me = Customer(tenant_id=o.tenant_id, email=email, extra={})
            db.add(me)
            db.flush()
        token = customer_auth._new_session(db, me, o.tenant_id, None, None)
        key = o.access_key
        db.commit()
    return admin.client.get(f"{STORE}/stores/{shop['slug']}/orders/{oid}", params={"key": key},
                            headers={"Authorization": f"Bearer {token}"}).json()  # fmt: skip


def _plans(order: dict[str, Any]) -> list[tuple[str, str]]:
    return [(p["countries"][0], p["data"]) for p in order["esim"]["plans"]]


def _profile(admin: Session, pid: str, email: str = EMAIL) -> dict[str, list[tuple[str, str]]]:
    """The customer's eSIMs as staff see them: ICCID -> [(country, data)] of its plans."""
    rows = admin.get("/api/v1/customers", params={"tenant_id": pid}).json()["items"]
    cid = next(x["id"] for x in rows if x["email"] == email)
    d = admin.get(f"/api/v1/customers/{cid}").json()
    out: dict[str, list[tuple[str, str]]] = {}
    for s in sorted(d["services"], key=lambda s: s["created_at"]):
        out.setdefault(s["iccid"], []).append((s["countries"][0], f"{s['data_mb'] / 1024:g} GB"))
    return out


def _esim(choice: dict[str, Any], n: int) -> str:
    """The id of the customer's eSIM SUPn in the question (only the last digits are shown)."""
    assert choice["ask"], choice
    return str(next(e["id"] for e in choice["esims"] if e["iccid"] == "•••• " + sup(n)[-6:]))


def test_partner_a_one_supplier(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    s1, s2 = _suppliers(admin)
    shop = _partner_shop(admin, "Partner A", "PARTA", [s1])
    pid, c, slug = shop["pid"], admin.client, shop["slug"]
    _give_stock(admin, pid, s1, [10001, 10002, 10003])

    # Partner A builds on supplier 1's countries only; supplier 2 isn't given to it.
    listed = admin.get(CATS, params={"tenant_id": pid}).json()
    assert [s["id"] for s in listed["suppliers"]] == [s1]
    r = admin.post(CATS, params={"tenant_id": pid}, json={
        "name": "Nepal", "kind": "single", "supplier_id": s2, "countries": ["NP"],
        "bundles": [], "icon": "globe"})  # fmt: skip
    assert r.status_code == 422
    _catalogue(admin, pid, s1, "Catalogue 1", ["IN", "JP", "AU", "US"])
    _open(admin, shop)
    dests = {d["code"] for d in c.get(f"{STORE}/stores/{slug}/destinations").json()}
    assert dests == {"IN", "JP", "AU", "US"}

    # Customer P (new) buys India 3 GB: not asked, a new eSIM from Partner A's stock.
    assert _choice(admin, shop, "IN", 3) == {"ask": False, "esims": [], "detail": False}
    o = _buy(admin, shop, "IN", 3)
    assert o["esim"]["iccid"] == sup(10001) and o["esim"]["added"] is False
    assert _plans(o) == [("IN", "3 GB")]

    # Japan 2 GB: P has supplier 1's eSIM, so P is asked; P keeps it: 1 eSIM, 2 plans.
    q = _choice(admin, shop, "JP", 2)
    assert q["ask"] and len(q["esims"]) == 1 and q["esims"][0]["plans"] == 1
    o = _buy(admin, shop, "JP", 2, esim=_esim(q, 10001))
    # Added to an eSIM bought before: not signed in, only its last digits and the new plan show.
    assert o["esim"]["iccid"] == "•••• " + sup(10001)[-6:] and o["esim"]["added"] is True
    assert _plans(o) == [("JP", "2 GB")]
    assert sup(10001) not in str(o)
    full = _order_signed_in(admin, shop, o["id"], EMAIL)
    assert full["esim"]["iccid"] == sup(10001)
    assert _plans(full) == [("IN", "3 GB"), ("JP", "2 GB")]
    assert _order_signed_in(admin, shop, o["id"], OTHER)["esim"]["iccid"].startswith("••••")
    assert _profile(admin, pid) == {sup(10001): [("IN", "3 GB"), ("JP", "2 GB")]}
    # Staff opening the eSIM see both plans, first bought first, each with its own order.
    sim = admin.get(f"{INV}/sims/by-iccid/{sup(10001)}").json()
    on_it = [(p["countries"], p["data_mb"]) for p in sim["plans"]]
    assert on_it == [(["IN"], 3072), (["JP"], 2048)]
    assert sim["plans"][1]["order_number"] == o["number"] != sim["plans"][0]["order_number"]
    assert admin.get(f"{INV}/sims/by-iccid/{sup(10002)}").json()["plans"] == []
    # A search that finds one plan brings the eSIM's other plan with it.
    first = sim["plans"][0]
    with admin.client.app.state.database.session() as db:
        db.get(CustomerService, first["id"]).plan_name = "Only this one"
        db.commit()
    found = admin.get("/api/v1/customers/services",
                      params={"tenant_id": pid, "q": "Only this"}).json()  # fmt: skip
    assert [s["id"] for s in found] == [p["id"] for p in sim["plans"]]

    # Customer Q takes the other road: India 3 GB, then Japan 2 GB on a new eSIM: 2 eSIMs.
    assert _buy(admin, shop, "IN", 3, email=OTHER)["esim"]["iccid"] == sup(10002)
    assert _choice(admin, shop, "JP", 2, email=OTHER)["ask"] is True
    o = _buy(admin, shop, "JP", 2, esim="new", email=OTHER)
    assert o["esim"]["iccid"] == sup(10003) and _plans(o) == [("JP", "2 GB")]
    assert _profile(admin, pid, OTHER) == {sup(10002): [("IN", "3 GB")],
                                           sup(10003): [("JP", "2 GB")]}  # fmt: skip
    # Q can't put a plan on P's eSIM.
    bad = c.post(
        f"{STORE}/stores/{slug}/checkout",
        json={"plan_id": _plan(c, slug, "US", 1)["id"], "email": OTHER, "esim": _esim(q, 10001)},
    )
    assert bad.status_code == 422 and "can't take this plan" in bad.text


def test_partner_b_two_suppliers(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    s1, s2 = _suppliers(admin)
    shop = _partner_shop(admin, "Partner B", "PARTB", [s1, s2])
    pid, c, slug = shop["pid"], admin.client, shop["slug"]
    _give_stock(admin, pid, s1, [10001, 10002, 10003])
    _give_stock(admin, pid, s2, [20001, 20002, 20003])

    # One catalogue can't mix suppliers: catalogue 1 on supplier 1, catalogue 2 on supplier 2.
    r = admin.post(CATS, params={"tenant_id": pid}, json={
        "name": "Mixed", "kind": "single", "supplier_id": s1, "countries": ["IN", "NP"],
        "bundles": [], "icon": "globe"})  # fmt: skip
    assert r.status_code == 422
    _catalogue(admin, pid, s1, "Catalogue 1", ["IN", "JP", "AU", "US"])
    _catalogue(admin, pid, s2, "Catalogue 2", ["NP", "CN", "AU", "US"])
    # The shared countries: USA defaults to catalogue 1's supplier, Australia to catalogue 2's.
    for iso2, sid in (("US", s1), ("AU", s2)):
        r = admin.put(f"{CATS}/defaults/{iso2}", params={"tenant_id": pid},
                      json={"supplier_id": sid})  # fmt: skip
        assert r.status_code == 200, r.text
    _open(admin, shop)
    dests = {d["code"] for d in c.get(f"{STORE}/stores/{slug}/destinations").json()}
    assert dests == {"IN", "JP", "NP", "CN", "AU", "US"}
    au = c.get(f"{STORE}/stores/{slug}/destinations/AU").json()["plans"]
    assert {p["catalogue_name"] for p in au} == {"Catalogue 2"}

    # Customer P (new) buys Australia 3 GB: from catalogue 2, so supplier 2's stock, no question.
    assert _choice(admin, shop, "AU", 3)["ask"] is False
    o = _buy(admin, shop, "AU", 3)
    assert o["esim"]["iccid"] == sup(20001) and _plans(o) == [("AU", "3 GB")]

    # Japan 2 GB is supplier 1's: P has no eSIM from it, so no question and a new eSIM.
    assert _choice(admin, shop, "JP", 2)["ask"] is False
    o = _buy(admin, shop, "JP", 2)
    assert o["esim"]["iccid"] == sup(10001) and _plans(o) == [("JP", "2 GB")]

    # USA 3 GB shows from catalogue 1 (the default): P has supplier 1's eSIM, so P is asked,
    # and only that eSIM is offered (not the supplier 2 one). P keeps it.
    us = c.get(f"{STORE}/stores/{slug}/destinations/US").json()["plans"]
    assert {p["catalogue_name"] for p in us} == {"Catalogue 1"}
    q = _choice(admin, shop, "US", 3)
    assert [e["iccid"] for e in q["esims"]] == ["•••• " + sup(10001)[-6:]]
    o = _buy(admin, shop, "US", 3, esim=_esim(q, 10001))
    assert o["esim"]["added"] and _plans(o) == [("US", "3 GB")]
    assert _profile(admin, pid) == {
        sup(20001): [("AU", "3 GB")],
        sup(10001): [("JP", "2 GB"), ("US", "3 GB")],
    }
    # Supplier 2's eSIM can't take a supplier 1 plan.
    sup2_sim = next(s["id"] for s in admin.get(f"{INV}/sims", params={"q": sup(20001)}).json()[
        "items"])  # fmt: skip
    bad = c.post(
        f"{STORE}/stores/{slug}/checkout",
        json={"plan_id": _plan(c, slug, "IN", 1)["id"], "email": EMAIL, "esim": sup2_sim},
    )
    assert bad.status_code == 422

    # Customer Q does the same but picks a new eSIM for the USA: 3 eSIMs.
    _buy(admin, shop, "AU", 3, email=OTHER)
    _buy(admin, shop, "JP", 2, email=OTHER)
    assert _choice(admin, shop, "US", 3, email=OTHER)["ask"] is True
    _buy(admin, shop, "US", 3, esim="new", email=OTHER)
    assert _profile(admin, pid, OTHER) == {
        sup(20002): [("AU", "3 GB")],
        sup(10002): [("JP", "2 GB")],
        sup(10003): [("US", "3 GB")],
    }


def test_an_esim_ends_with_its_last_plan(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    s1, _ = _suppliers(admin)
    shop = _partner_shop(admin, "Partner A", "PARTA", [s1])
    _give_stock(admin, shop["pid"], s1, [10001])
    _catalogue(admin, shop["pid"], s1, "Catalogue 1", ["IN", "JP", "AU"])
    _open(admin, shop)
    _buy(admin, shop, "IN", 3)
    for iso2 in ("JP", "AU"):
        _buy(admin, shop, iso2, 2, esim=_esim(_choice(admin, shop, iso2, 2), 10001))

    def sim() -> dict[str, Any]:
        return dict(admin.get(f"{INV}/sims/by-iccid/{sup(10001)}").json())

    def move(service_id: str, to: str) -> None:
        r = admin.post(f"/api/v1/customers/services/{service_id}/status", json={"status": to})
        assert r.status_code == 200, r.text

    india, japan, australia = (p["id"] for p in sim()["plans"])
    for p in (india, japan):
        move(p, "active")
    assert sim()["status"] == "active"
    # India runs out (found when a list is read): Japan still runs, so the eSIM stays on.
    with admin.client.app.state.database.session() as db:
        db.get(CustomerService, india).expires_at = utcnow() - timedelta(hours=1)
        db.commit()
    admin.get("/api/v1/customers/services", params={"tenant_id": shop["pid"]})
    assert [p["status"] for p in sim()["plans"]] == ["expired", "active", "ready"]
    assert sim()["status"] == "active"
    # Cancelling a finished plan doesn't touch it either.
    move(india, "cancelled")
    assert sim()["status"] == "active"
    # Australia is paused (the SIM with it) and then cancelled: back on for Japan.
    move(australia, "suspended")
    assert sim()["status"] == "suspended"
    move(australia, "cancelled")
    assert sim()["status"] == "active"
    # The last plan ends: so does the eSIM.
    move(japan, "expired")
    assert sim()["status"] == "terminated"
