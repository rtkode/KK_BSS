"""A reseller's plans and stock: the partner gives it plans from its catalogues and SIMs from its
own stock, binds plans to SIMs, both see the stock, and free SIMs can be withdrawn."""

from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from app.models import CatalogueBundle, PartnerCatalogue, SimCard
from tests.conftest import Session, make_suppliers_active, sign_in_new_user
from tests.test_inventory import _supplier, _their_file, _upload
from tests.test_network import partner_with_admin

API = "/api/v1"
R = f"{API}/resellers"


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _setup(admin: Session) -> dict[str, Any]:
    """Acme holds 10 eSIMs of one supplier and sells Japan 5 GB / 4 days; VFS is its reseller."""
    sid = _supplier(admin)
    assert _upload(admin, sid, _their_file(1, 12), apply=True).status_code == 200
    make_suppliers_active(admin, sid)
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["inventory", "catalogue"])
    admin.put(f"{API}/partners/{acme_id}/suppliers", json={"supplier_ids": [sid]})
    r = admin.post(
        f"{API}/partners/{acme_id}/stock/allocate",
        json={"supplier_id": sid, "form_factor": "esim", "quantity": 10, "apply": True},
    )
    assert r.status_code == 200, r.text
    with _db(admin) as db:
        c = PartnerCatalogue(
            tenant_id=uuid.UUID(acme_id),
            name="Asia",
            kind="single",
            countries=["JP", "TH"],
            supplier_id=sid,
            status="active",
            areas=[],
        )
        db.add(c)
        db.flush()
        b = CatalogueBundle(
            catalogue_id=c.id,
            data_amount=Decimal(5),
            data_unit="GB",
            validity_days=4,
            price=Decimal(10),
            area_prices={"JP": {"price": "12"}, "TH": {"price": "9"}},
        )
        db.add(b)
        db.commit()
        bundle = b.id
    made = acme.post(
        R,
        json={
            "name": "VFS",
            "email": "desk@vfs.example.com",
            "commission_type": "percent",
            "commission_value": "10",
        },
    ).json()
    vfs = sign_in_new_user(admin.client, "desk@vfs.example.com", made["admin_temporary_password"])
    return {
        "sid": sid,
        "acme_id": acme_id,
        "acme": acme,
        "bundle": bundle,
        "rid": made["reseller"]["id"],
        "vfs": vfs,
    }


def test_partner_gives_plans_and_stock_and_binds(admin: Session) -> None:
    n = _setup(admin)
    acme, vfs, rid, bundle = n["acme"], n["vfs"], n["rid"], n["bundle"]
    opts = acme.get(f"{R}/{rid}/plans/options").json()
    jp = next(o for o in opts if o["area"] == "JP")
    assert jp["name"] == "Japan 5 GB 4 days" and float(jp["price"]) == 12
    assert len(opts) == 2
    # The reseller itself can't give itself plans.
    assert vfs.get(f"{R}/{rid}/plans/options").status_code == 403
    r = acme.post(f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]})
    assert r.status_code == 200, r.text
    [plan] = r.json()["plans"]
    # Not someone else's plan.
    r = acme.post(f"{R}/{rid}/plans", json={"items": [{"bundle_id": "nope", "area": ""}]})
    assert r.status_code == 422

    # 3,000 in real life; 6 here: preview, then give them with the plan bound.
    body = {"quantity": 6, "plan_id": plan["id"]}
    pre = acme.post(f"{R}/{rid}/stock/assign", json=body).json()
    assert (pre["matched"], pre["held"], pre["applied"]) == (6, 10, False)
    done = acme.post(f"{R}/{rid}/stock/assign", json=body | {"apply": True}).json()
    assert done["applied"] and done["matched"] == 6
    # And 2 more without a plan, then bind the plan to one of them.
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 2, "apply": True})
    r = acme.post(
        f"{R}/{rid}/stock/bind", json={"plan_id": plan["id"], "quantity": 1, "apply": True}
    )
    assert r.json()["matched"] == 1

    # Both see it.
    for s in (acme, vfs):
        st = s.get(f"{R}/{rid}/stock").json()
        [line] = st["lines"]
        assert (line["total"], line["ready"], line["free"]) == (8, 7, 1)
        plans = s.get(f"{R}/{rid}/plans").json()["plans"]
        assert plans[0]["sims_free"] == 7
    assert acme.get(f"{R}/{rid}/stock").json()["pool"][0]["free"] == 2
    assert vfs.get(f"{R}/{rid}/stock").json()["pool"] == []
    page = vfs.get(f"{R}/{rid}/sims", params={"show": "ready"}).json()
    assert page["total"] == 7 and page["items"][0]["plan_name"] == "Japan 5 GB 4 days"
    # The reseller can't give itself stock.
    assert vfs.post(f"{R}/{rid}/stock/assign", json={"quantity": 1}).status_code == 403

    # Withdraw free SIMs back: they come back without the plan.
    w = acme.post(
        f"{API}/inventory/withdrawals",
        json={
            "partner_id": rid,
            "mode": "partial",
            "quantity": 3,
            "apply": True,
            "confirm": True,
            "remarks": "Rebalancing",
        },
    )
    assert w.status_code == 200, w.text
    with _db(admin) as db:
        back = db.scalars(
            select(SimCard).where(SimCard.partner_id == uuid.UUID(n["acme_id"]))
        ).all()
        assert len(back) == 5 and all(s.plan_bundle_id is None for s in back)

    # Taking the plan away unbinds its free SIMs.
    r = acme.delete(f"{R}/{rid}/plans/{plan['id']}")
    assert r.status_code == 200 and r.json()["plans"] == []
    [line] = acme.get(f"{R}/{rid}/stock").json()["lines"]
    assert line["ready"] == 0 and line["free"] == 5


def test_reseller_passes_its_plans_and_stock_to_its_own_reseller(admin: Session) -> None:
    n = _setup(admin)
    acme, vfs, rid, bundle = n["acme"], n["vfs"], n["rid"], n["bundle"]
    [plan] = acme.post(
        f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "TH"}]}
    ).json()["plans"]
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 4, "plan_id": plan["id"], "apply": True})
    sub = vfs.post(R, json={"name": "VFS Airport", "email": "air@vfs.example.com"}).json()
    sub_id = sub["reseller"]["id"]
    opts = vfs.get(f"{R}/{sub_id}/plans/options").json()
    assert [(o["area"], o["name"]) for o in opts] == [("TH", "Thailand 5 GB 4 days")]
    # Only plans it was given.
    r = vfs.post(f"{R}/{sub_id}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]})
    assert r.status_code == 422
    [sp] = vfs.post(
        f"{R}/{sub_id}/plans", json={"items": [{"bundle_id": bundle, "area": "TH"}]}
    ).json()["plans"]
    r = vfs.post(
        f"{R}/{sub_id}/stock/assign", json={"quantity": 2, "plan_id": sp["id"], "apply": True}
    )
    assert r.json()["matched"] == 2
    # The partner at the top sees both.
    items = {i["name"]: i["stock"]["total"] for i in acme.get(R).json()["items"]}
    assert items == {"VFS": 2, "VFS Airport": 2}
    # The partner may act for VFS: a sub-reseller's SIMs come from VFS's own stock.
    r = acme.post(f"{R}/{sub_id}/stock/assign", json={"quantity": 1})
    assert r.status_code == 200, r.text


def test_installed_sim_starts_its_plan_with_bonus_and_pays_commission(admin: Session) -> None:
    from app.models import CustomerService, ResellerCommission

    n = _setup(admin)
    acme, vfs, rid, bundle = n["acme"], n["vfs"], n["rid"], n["bundle"]
    [plan] = acme.post(
        f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "TH"}]}
    ).json()["plans"]
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 4, "plan_id": plan["id"], "apply": True})
    sub = vfs.post(
        R,
        json={
            "name": "VFS Airport",
            "email": "air@vfs.example.com",
            "commission_type": "fixed",
            "commission_value": "0.25",
        },
    ).json()
    sub_id = sub["reseller"]["id"]
    [sp] = vfs.post(
        f"{R}/{sub_id}/plans", json={"items": [{"bundle_id": bundle, "area": "TH"}]}
    ).json()["plans"]
    vfs.post(f"{R}/{sub_id}/stock/assign", json={"quantity": 2, "plan_id": sp["id"], "apply": True})
    # Acme gives 50 % more data on VFS's Thailand plan.
    r = acme.post(
        f"{API}/reseller-offers",
        json={"name": "Songkran", "reseller_id": rid, "plan_id": plan["id"], "bonus_pct": "50"},
    )
    assert r.status_code == 201, r.text
    assert r.json()["live"] and r.json()["plan_name"] == "Thailand 5 GB 4 days"
    # The sub-reseller sees the offer reaching it.
    assert [
        o["name"] for o in vfs.get(f"{API}/reseller-offers", params={"reseller_id": sub_id}).json()
    ] == ["Songkran"]

    sims = vfs.get(f"{R}/{sub_id}/sims").json()["items"]
    ic = sims[0]["iccid"]
    # Only an account above can mark it installed, and it must confirm.
    body = {"iccids": [ic]}
    assert vfs.post(f"{R}/{rid}/sims/installed", json=body).status_code in (403, 404)
    r = acme.post(f"{R}/{rid}/sims/installed", json=body)
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_installed"]
    r = acme.post(f"{R}/{rid}/sims/installed", json=body | {"confirm": True})
    assert r.status_code == 200, r.text
    assert [x["iccid"] for x in r.json()["installed"]] == [ic]
    again = acme.post(f"{R}/{rid}/sims/installed", json=body | {"confirm": True}).json()
    assert again["installed"] == [] and "already installed" in again["problems"][0]

    with _db(admin) as db:
        s = db.scalar(select(CustomerService).where(CustomerService.iccid == ic))
        assert s is not None and s.status == "active" and str(s.tenant_id) == n["acme_id"]
        assert float(s.data_mb) == 5 * 1024 * 1.5 and s.countries == ["TH"]
        lines = {
            str(c.reseller_id): (float(c.amount), str(c.payer_id))
            for c in db.scalars(select(ResellerCommission))
        }
    # VFS: 10 % of 9; VFS Airport: 0.25 fixed, owed by VFS.
    assert lines == {rid: (0.9, n["acme_id"]), sub_id: (0.25, rid)}

    mine = vfs.get(f"{R}/{rid}/commissions").json()
    assert float(mine["totals"]["due"]) == 0.9 and float(mine["totals"]["owing"]) == 0.25
    assert not mine["can_pay"]
    assert vfs.post(f"{R}/{rid}/commissions/pay", json={"all_due": True}).status_code in (403, 404)
    paid = acme.post(f"{R}/{rid}/commissions/pay", json={"all_due": True, "note": "Dec"}).json()
    assert float(paid["totals"]["paid"]) == 0.9 and float(paid["totals"]["due"]) == 0
    # Stock shows it in use.
    [line] = vfs.get(f"{R}/{sub_id}/stock").json()["lines"]
    assert (line["active"], line["ready"]) == (1, 1)

    # Acme's profit or loss: the plan sells at 9 and costs it 6 (estimate, nothing rated yet),
    # the 50 % bonus costs 3 more, VFS earns 0.90: a loss of 0.90 (charity).
    with _db(admin) as db:
        b = db.get(CatalogueBundle, bundle)
        b.area_prices = {**b.area_prices, "TH": {"price": "9", "cost": "6"}}
        db.commit()
    p = acme.get(f"{R}/{rid}/pnl").json()
    tot = {k: float(v) for k, v in p["total"].items()}
    assert tot["installed"] == 1 and tot["revenue"] == 9 and tot["supplier_cost"] == 6
    assert (tot["bonus_cost"], tot["commission"], tot["net"], tot["estimated"]) == (3, 0.9, -0.9, 1)
    assert [x["label"] for x in p["by_plan"]] == ["Thailand 5 GB 4 days"]
    assert [x["label"] for x in p["by_reseller"]] == ["VFS Airport"]
    every = acme.get(f"{API}/resellers-pnl").json()
    assert float(every["total"]["net"]) == -0.9 and len(every["items"]) == 2
    # Only the account whose catalogue it is sees it.
    assert vfs.get(f"{R}/{sub_id}/pnl").status_code == 404
    assert vfs.get(f"{API}/resellers-pnl").json()["items"] == []


def test_supplier_says_installed(admin: Session, monkeypatch: Any) -> None:
    from app.services import reseller_activation as act
    from app.services import supplier_api

    assert act.looks_installed({"profile": {"state": "Enabled"}})
    assert act.looks_installed({"eid": "89049032000001000000123456789012"})
    assert not act.looks_installed({"status": "ACTIVE", "profileState": "RELEASED"})

    n = _setup(admin)
    acme, rid, bundle = n["acme"], n["rid"], n["bundle"]
    [plan] = acme.post(
        f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]}
    ).json()["plans"]
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 3, "plan_id": plan["id"], "apply": True})
    first = acme.get(f"{R}/{rid}/sims").json()["items"][0]["iccid"]

    class Out:
        def __init__(self, iccid: str) -> None:
            self.result = type(
                "R",
                (),
                {
                    "ok": True,
                    "data": {"profileState": "INSTALLED" if iccid == first else "RELEASED"},
                },
            )()

    monkeypatch.setattr(supplier_api, "connection_for", lambda db, sid, std: (None, "sim_details"))
    monkeypatch.setattr(supplier_api, "run", lambda db, s, c, k, p, **kw: Out(p["iccid"]))
    r = acme.post(f"{R}/{rid}/sims/check", json={}).json()
    assert r["checked"] == 3 and [x["iccid"] for x in r["installed"]] == [first]


def test_vouchers_print_ready_sims_once_and_reprint_on_request(admin: Session) -> None:
    n = _setup(admin)
    acme, vfs, rid, bundle = n["acme"], n["vfs"], n["rid"], n["bundle"]
    [plan] = acme.post(
        f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]}
    ).json()["plans"]
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 3, "plan_id": plan["id"], "apply": True})
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 1, "apply": True})  # no plan
    from app.services import sim_inventory

    box = sim_inventory.crypto(admin.client.app.state.settings)  # type: ignore[attr-defined]
    with _db(admin) as db:
        for s in db.scalars(select(SimCard).where(SimCard.partner_id == uuid.UUID(rid))):
            code = f"LPA:1$smdp.example.com${s.iccid[-6:]}"
            s.secrets_enc, s.secret_fields = sim_inventory.seal(box, {"activation_code": code})
        db.commit()

    # The reseller prints its own vouchers: the ready SIMs only, with the QR code and plan.
    r = vfs.post(f"{R}/{rid}/vouchers", json={"template": "sheet", "count": 5})
    assert r.status_code == 200, r.text
    sheet = r.json()
    assert len(sheet["vouchers"]) == 3 and sheet["problems"], sheet
    v = sheet["vouchers"][0]
    assert v["activation_code"].startswith("LPA:1$") and v["matching_id"]
    assert v["plan_name"] == "Japan 5 GB 4 days" and v["data"] == "5 GB" and not v["reprint"]
    assert sheet["brand"]["name"] and sheet["reseller_name"] == "VFS"
    tiles = vfs.get(f"{R}/{rid}/stock").json()["lines"][0]
    assert tiles["printed"] == 3 and tiles["ready"] == 0, tiles

    # Nothing left to print; a printed SIM again only as a reprint.
    assert vfs.post(f"{R}/{rid}/vouchers", json={"count": 1}).json()["vouchers"] == []
    again = vfs.post(f"{R}/{rid}/vouchers", json={"iccids": [v["iccid"]]}).json()
    assert again["vouchers"] == [] and "printed before" in again["problems"][0]
    again = acme.post(f"{R}/{rid}/vouchers", json={"iccids": [v["iccid"]], "reprint": True})
    assert again.json()["vouchers"][0]["reprint"] is True

    # Both see every run; another account can't print them.
    runs = acme.get(f"{R}/{rid}/vouchers/prints").json()
    assert sorted((x["count"], x["reprints"]) for x in runs) == [(1, 1), (3, 0)]
    _, other = partner_with_admin(admin, "Other", modules=["inventory"])
    assert other.post(f"{R}/{rid}/vouchers", json={"count": 1}).status_code == 404


def test_custom_plan_for_one_reseller_stays_out_of_the_catalogue(admin: Session) -> None:
    n = _setup(admin)
    acme, vfs, rid = n["acme"], n["vfs"], n["rid"]
    [asia] = acme.get(f"{R}/{rid}/plans/catalogues").json()
    assert {a["key"]: a["name"] for a in asia["areas"]} == {"JP": "Japan", "TH": "Thailand"}
    body = {"catalogue_id": asia["id"], "area": "JP", "data_amount": "5", "validity_days": 4,
            "price": "7.50"}  # fmt: skip
    assert vfs.post(f"{R}/{rid}/plans/custom", json=body).status_code in (403, 404)
    r = acme.post(f"{R}/{rid}/plans/custom", json=body)
    assert r.status_code == 200, r.text
    [p] = r.json()["plans"]
    assert p["custom"] and p["name"] == "Japan 5 GB 4 days" and float(p["price"]) == 7.5
    # Not in the catalogue's own bundles nor among the plans to give others.
    with _db(admin) as db:
        c = db.get(PartnerCatalogue, asia["id"])
        assert [b.id for b in c.bundles] == [n["bundle"]]
    options = acme.get(f"{R}/{rid}/plans/options").json()
    assert p["bundle_id"] not in {o["bundle_id"] for o in options}
    # It binds to SIMs like any plan.
    give = {"quantity": 2, "plan_id": p["id"], "apply": True}
    r = acme.post(f"{R}/{rid}/stock/assign", json=give)
    assert r.status_code == 200, r.text
    assert vfs.get(f"{R}/{rid}/plans").json()["plans"][0]["sims_free"] == 2


def test_super_admin_gives_plans_and_sims_for_the_partner(admin: Session) -> None:
    n = _setup(admin)
    rid, bundle = n["rid"], n["bundle"]
    assert admin.get(f"{R}/{rid}/plans").json()["can_manage"]
    stock = admin.get(f"{R}/{rid}/stock").json()
    assert sum(x["free"] for x in stock["pool"]) == 10  # Acme's free SIMs, not the platform's
    r = admin.post(f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]})
    assert r.status_code == 200, r.text
    [plan] = r.json()["plans"]
    give = {"quantity": 3, "plan_id": plan["id"], "apply": True}
    r = admin.post(f"{R}/{rid}/stock/assign", json=give)
    assert r.status_code == 200, r.text
    assert n["vfs"].get(f"{R}/{rid}/plans").json()["plans"][0]["sims_free"] == 3
    # The partner signed in sees the same buttons.
    assert n["acme"].get(f"{R}/{rid}/plans").json()["can_manage"]
    # The reseller itself doesn't give to itself.
    assert not n["vfs"].get(f"{R}/{rid}/plans").json()["can_manage"]


def test_partner_stock_lists_sims_held_by_its_resellers(admin: Session) -> None:
    n = _setup(admin)
    acme, vfs, rid, bundle, acme_id = n["acme"], n["vfs"], n["rid"], n["bundle"], n["acme_id"]
    [plan] = acme.post(
        f"{R}/{rid}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]}
    ).json()["plans"]
    acme.post(f"{R}/{rid}/stock/assign", json={"quantity": 4, "plan_id": plan["id"], "apply": True})
    sub_id = vfs.post(R, json={"name": "VFS Airport", "email": "air@vfs.example.com"}).json()[
        "reseller"
    ]["id"]
    [sp] = vfs.post(
        f"{R}/{sub_id}/plans", json={"items": [{"bundle_id": bundle, "area": "JP"}]}
    ).json()["plans"]
    vfs.post(f"{R}/{sub_id}/stock/assign", json={"quantity": 1, "plan_id": sp["id"], "apply": True})

    r = acme.get(f"{API}/partners/{acme_id}/sim-stock")
    assert r.status_code == 200, r.text
    out = r.json()
    cards = {h["name"]: (h["own"], h["total"], h["free"], h["ready"]) for h in out["holders"]}
    assert cards == {
        "Acme": (True, 6, 6, 0),
        "VFS": (False, 3, 0, 3),
        "VFS Airport": (False, 1, 0, 1),
    }
    assert out["total"] == 10
    tags = sorted(i["holder_name"] for i in out["items"])
    assert tags.count("VFS") == 3 and tags.count("Acme") == 6
    held = [i for i in out["items"] if i["holder_name"] == "VFS"]
    assert {i["plan_name"] for i in held} == {"Japan 5 GB 4 days"}
    one = acme.get(f"{API}/partners/{acme_id}/sim-stock", params={"holder": rid}).json()
    assert one["total"] == 3
    assert (
        acme.get(
            f"{API}/partners/{acme_id}/sim-stock", params={"holder": "own", "show": "ready"}
        ).json()["total"]
        == 0
    )
    # The reseller sees its own stock and the one below it, not the partner's.
    mine = vfs.get(f"{API}/partners/{rid}/sim-stock").json()
    assert [(h["name"], h["total"]) for h in mine["holders"]] == [("VFS", 3), ("VFS Airport", 1)]
    assert vfs.get(f"{API}/partners/{acme_id}/sim-stock").status_code == 404
    # The partner hub's Resellers card.
    hub = acme.get(f"{API}/partners/{acme_id}/hub").json()["resellers"]
    assert hub == {"count": 2, "direct": 1, "sims": 4, "available": 4, "installed": 0}
