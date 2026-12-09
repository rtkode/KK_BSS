"""A supplier that stops takes what is sold on it offline: taking it off a partner, or suspending
or deactivating it, lists the catalogues, plans, countries and shops hit, needs a firm
confirmation, and then switches those catalogues off. A country another supplier also sells keeps
that supplier's plans."""

from __future__ import annotations

from typing import Any

from tests.conftest import Session
from tests.test_catalogues import API as CATS
from tests.test_catalogues import _body as cat_body
from tests.test_storefronts import _shop_partner, make_zip, upload

PARTNERS = "/api/v1/partners"
SUP = "/api/v1/suppliers"
STORE = "/store-api/v1"


def _setup(admin: Session) -> dict[str, Any]:
    """Nova, open shop: Asia Explorer (supplier one: India, China) on sale, and India pass (a
    second supplier, India) on sale and the default for India."""
    from tests.test_partner_rates import _create, _priced_supplier

    t = upload(admin, make_zip()).json()
    pid, asia = _shop_partner(admin)
    sid = asia["supplier_id"]
    costs = ("Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
             "Voice MT Per Min Rate\nIndia,Airtel,40410,0.06,,,\n")  # fmt: skip
    other = _priced_supplier(admin, costs, name="Second Net", code="second-net",
                             legal_name="Second Net Ltd", short_name="Second",
                             aliases=[])  # fmt: skip
    assert admin.put(f"{PARTNERS}/{pid}/suppliers",
                     json={"supplier_ids": [sid, other]}).status_code == 200  # fmt: skip
    card = _create(admin, pid, supplier_ids=[sid, other], margin={"kind": "pct", "value": 25})
    assert admin.post(f"{PARTNERS}/{pid}/rate-cards/{card['id']}/activate",
                      json={}).status_code == 200  # fmt: skip
    admin.put(f"/api/v1/storefronts/{pid}", json={"template_id": t["id"], "display_name": "Nova"})
    assert admin.post(f"{PARTNERS}/{pid}/activate").status_code == 200
    assert admin.post(f"/api/v1/storefronts/{pid}/status",
                      json={"enabled": True}).status_code == 200  # fmt: skip
    gb = {"service": "data", "data_amount": 1, "data_unit": "GB", "validity_days": 7,
          "price_rule": {"kind": "pct", "value": 50, "charm": True}}  # fmt: skip
    r = admin.post(CATS, params={"tenant_id": pid}, json=cat_body(
        other, bundles=[gb], name="India pass", kind="single", countries=["IN"]))  # fmt: skip
    assert r.status_code == 201, r.text
    india = r.json()
    r = admin.post(f"{CATS}/{india['id']}/status", json={"status": "active", "confirm_live": True})
    assert r.status_code == 200, r.text
    r = admin.put(f"{CATS}/defaults/IN", params={"tenant_id": pid}, json={"supplier_id": other})
    assert r.status_code == 200, r.text
    slug = admin.get(f"/api/v1/tenants/{pid}").json()["slug"]
    _make_active(admin, sid)
    return {"pid": pid, "sid": sid, "other": other, "asia": asia["id"], "india": india["id"],
            "slug": slug}  # fmt: skip


def _make_active(admin: Session, sid: str) -> None:
    """The test suppliers are left in setup; a live supplier is what gets suspended."""
    from sqlalchemy import update

    from app.models import Supplier
    from app.models.base import utcnow

    with admin.client.app.state.database.session() as s:
        s.execute(update(Supplier).where(Supplier.id == sid)
                  .values(status="active", activated_at=utcnow()))  # fmt: skip
        s.commit()


def _plans(admin: Session, slug: str, iso: str) -> list[str]:
    r = admin.client.get(f"{STORE}/stores/{slug}/destinations/{iso}")
    return [p["catalogue_name"] for p in r.json().get("plans", [])] if r.status_code == 200 else []


def _status(admin: Session, cid: str) -> str:
    return str(admin.get(f"{CATS}/{cid}").json()["status"])


def test_removing_a_supplier_from_a_partner_warns_then_takes_its_catalogues_offline(
    admin: Session,
) -> None:
    x = _setup(admin)
    pid, sid, other = x["pid"], x["sid"], x["other"]
    assert _plans(admin, x["slug"], "IN") == ["India pass"]  # the default's plans only

    # What leaving out the second supplier takes offline, before anything changes.
    r = admin.post(f"{PARTNERS}/{pid}/suppliers/impact", json={"supplier_ids": [sid]})
    assert r.status_code == 200, r.text
    imp = r.json()
    assert imp["suppliers"] == ["Second Net"]
    assert [(c["name"], c["plans"], c["countries"]) for c in imp["catalogues"]] == [
        ("India pass", 1, ["IN"])]  # fmt: skip
    assert imp["plans"] == 1
    india = imp["countries"][0]
    assert india["iso2"] == "IN" and india["was_default"] and india["still_sold_by"]
    assert [(s["name"], s["catalogues_left"]) for s in imp["shops"]] == [("Nova", 1)]
    # Keeping every supplier takes nothing offline.
    r = admin.post(f"{PARTNERS}/{pid}/suppliers/impact", json={"supplier_ids": [sid, other]})
    assert r.json()["catalogues"] == []

    # Saving without confirming is refused and changes nothing.
    r = admin.put(f"{PARTNERS}/{pid}/suppliers", json={"supplier_ids": [sid]})
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_offline", "1"]
    assert _status(admin, x["india"]) == "active"
    assert other in {s["id"] for s in admin.get(f"{PARTNERS}/{pid}").json()["suppliers"]
                     if s["assigned"]}  # fmt: skip

    r = admin.put(f"{PARTNERS}/{pid}/suppliers",
                  json={"supplier_ids": [sid], "confirm_live": True})  # fmt: skip
    assert r.status_code == 200, r.text
    assert _status(admin, x["india"]) == "inactive"
    assert _status(admin, x["asia"]) == "active"
    # The default went with it, so the shop shows supplier one's plans for India again.
    assert admin.get(CATS, params={"tenant_id": pid}).json()["defaults"] == {}
    assert set(_plans(admin, x["slug"], "IN")) == {"Asia Explorer"}

    # It can't go back on sale while the supplier isn't the partner's.
    r = admin.post(f"{CATS}/{x['india']}/status", json={"status": "active", "confirm_live": True})
    assert r.status_code == 422 and "Second Net" in r.text


def test_suspending_or_deactivating_a_supplier_takes_its_catalogues_offline(
    admin: Session,
) -> None:
    x = _setup(admin)
    sid = x["sid"]

    r = admin.get(f"{SUP}/{sid}/offline-impact")
    assert r.status_code == 200, r.text
    imp = r.json()
    assert [c["name"] for c in imp["catalogues"]] == ["Asia Explorer"]
    by = {c["iso2"]: c for c in imp["countries"]}
    assert by["CN"]["still_sold_by"] == []  # nothing left to sell in China
    assert by["IN"]["still_sold_by"] == ["Second Net"] and not by["IN"]["was_default"]

    r = admin.post(f"{SUP}/{sid}/status", json={"status": "suspended"})
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_offline", "1"]
    assert admin.get(f"{SUP}/{sid}").json()["status"] == "active"

    r = admin.post(f"{SUP}/{sid}/status", json={"status": "suspended", "confirm_live": True})
    assert r.status_code == 200 and r.json()["status"] == "suspended"
    assert _status(admin, x["asia"]) == "inactive"
    assert _plans(admin, x["slug"], "CN") == []
    assert _plans(admin, x["slug"], "IN") == ["India pass"]

    # Nothing is on sale on it any more: deactivating needs no confirmation.
    assert admin.get(f"{SUP}/{sid}/offline-impact").json()["catalogues"] == []
    r = admin.post(f"{SUP}/{sid}/status", json={"status": "inactive"})
    assert r.status_code == 200, r.text
    r = admin.post(f"{CATS}/{x['asia']}/status", json={"status": "active", "confirm_live": True})
    assert r.status_code == 422

    # Back again: its catalogues stay off until someone puts them on sale.
    _make_active(admin, sid)
    assert _status(admin, x["asia"]) == "inactive"
    r = admin.post(f"{CATS}/{x['asia']}/status", json={"status": "active", "confirm_live": True,
                                                       "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 200, r.text
