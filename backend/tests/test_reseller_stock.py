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
    # The partner can't give the sub-reseller stock directly (only the one straight above).
    assert acme.post(f"{R}/{sub_id}/stock/assign", json={"quantity": 1}).status_code == 403
