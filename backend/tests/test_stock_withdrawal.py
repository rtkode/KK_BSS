"""Inventory > Withdraw stock: an account takes SIMs still available back from an account
below it, part or all, with remarks and a confirmation; the partner can be emailed about it."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.models import MailLog, SimCard
from tests.conftest import Session, make_suppliers_active, sign_in_new_user
from tests.test_inventory import _supplier, _their_file, _upload
from tests.test_network import make_tenant, partner_with_admin

PARTNERS = "/api/v1/partners"
W = "/api/v1/inventory/withdrawals"


def _setup(admin: Session) -> tuple[str, str, Session, str, Session]:
    """Platform stock of 10; Acme (inventory on) gets 3, its child Acme Kid gets 5."""
    sid = _supplier(admin)
    assert _upload(admin, sid, _their_file(1, 10), apply=True).status_code == 200
    make_suppliers_active(admin, sid)
    acme_id, acme = partner_with_admin(admin, "Acme", modules=["inventory"])
    admin.put(f"{PARTNERS}/{acme_id}/suppliers", json={"supplier_ids": [sid]})
    kid = make_tenant(acme, "Acme Kid", admin_email="boss@kid.example.com", admin_name="Kid Boss")
    kid_id = kid["tenant"]["id"]
    kid_s = sign_in_new_user(admin.client, "boss@kid.example.com",
                             kid["admin_temporary_password"])  # fmt: skip
    assert (
        acme.put(f"{PARTNERS}/{kid_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    )
    for pid, n in ((acme_id, 3), (kid_id, 5)):
        body = {"supplier_id": sid, "form_factor": "esim", "quantity": n, "apply": True}
        r = admin.post(f"{PARTNERS}/{pid}/stock/allocate", json=body)
        assert r.status_code == 200, r.text
    return sid, acme_id, acme, kid_id, kid_s


def _held(admin: Session) -> dict[Any, int]:
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        out: dict[Any, int] = {}
        for s in db.scalars(select(SimCard).where(SimCard.status == "available")):
            k = str(s.partner_id) if s.partner_id else None
            out[k] = out.get(k, 0) + 1
        return out


def test_parent_withdraws_part_then_all_from_child(admin: Session) -> None:
    sid, acme_id, acme, kid_id, kid = _setup(admin)
    # One of the kid's SIMs is given out: it can't come back.
    sims = admin.get("/api/v1/inventory/sims", params={"partner_id": kid_id}).json()["items"]
    r = admin.post(f"/api/v1/inventory/sims/{sims[0]['id']}/status", json={"status": "assigned"})
    assert r.status_code == 200, r.text

    o = acme.get(f"{W}/options").json()
    assert o["can_withdraw"] and o["destination"] == "own"
    [p] = o["partners"]
    assert (p["name"], p["available"], p["in_use"]) == ("Acme Kid", 4, 1)
    assert p["lines"][0]["supplier_id"] == sid

    body = {"partner_id": kid_id, "mode": "partial", "quantity": 2}
    pre = acme.post(W, json=body).json()
    assert (pre["matched"], pre["held"], pre["applied"]) == (2, 4, False)
    assert pre["recipients"] == ["boss@kid.example.com"]
    # Remarks and a confirmation are both needed.
    assert acme.post(W, json=body | {"apply": True, "confirm": True}).status_code == 422
    r = acme.post(W, json=body | {"apply": True, "remarks": "Moving to Dubai"})
    assert r.status_code == 409 and r.json()["detail"] == ["confirm_withdraw"]
    done = acme.post(
        W,
        json=body | {"apply": True, "confirm": True, "remarks": "Moving to Dubai", "notify": True},
    ).json()
    assert done["applied"] and done["matched"] == 2 and done["lines"][0]["count"] == 2
    assert _held(admin)[acme_id] == 5 and _held(admin)[kid_id] == 2

    # Full: everything still available, nothing in use.
    full = {"partner_id": kid_id, "mode": "full", "remarks": "Closing the account",
            "confirm": True, "apply": True}  # fmt: skip
    assert acme.post(W, json=full).json()["matched"] == 2
    assert kid_id not in _held(admin) and _held(admin)[acme_id] == 7
    assert acme.post(W, json=full).status_code == 422  # nothing left

    # The record, seen by the parent and by the child.
    rows = acme.get(W).json()
    assert [(x["mode"], x["quantity"], x["notify"]) for x in rows] == [
        ("full", 2, False),
        ("partial", 2, True),
    ]
    assert rows[1]["remarks"] == "Moving to Dubai" and rows[1]["by_account"] == "Acme"
    kid_rows = kid.get(W)
    assert kid_rows.status_code == 403  # the kid has no inventory module
    # The opted-in email went (or was logged) to the kid's admin, the other one didn't.
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        keys = [m.to_email for m in db.scalars(
            select(MailLog).where(MailLog.template_key == "partner_stock_withdrawn"))]  # fmt: skip
    assert keys == ["boss@kid.example.com"]


def test_platform_withdraws_back_to_unallocated_and_rules(admin: Session) -> None:
    _sid, acme_id, acme, kid_id, kid = _setup(admin)
    o = admin.get(f"{W}/options").json()
    assert o["destination"] == "unallocated"
    assert {p["name"]: p["available"] for p in o["partners"]} == {"Acme": 3, "Acme Kid": 5}
    body = {"partner_id": acme_id, "mode": "full", "remarks": "Unused", "confirm": True,
            "apply": True}  # fmt: skip
    assert admin.post(W, json=body).json()["matched"] == 3
    assert _held(admin).get(acme_id) is None and _held(admin)[None] == 5

    # Not from yourself, nor from above, nor without the right.
    assert acme.post(W, json=body | {"partner_id": acme_id}).status_code in (403, 404)
    assert kid.post(W, json=body | {"partner_id": acme_id}).status_code == 403
    # Partial needs a number (or ICCIDs).
    r = admin.post(W, json={"partner_id": kid_id, "mode": "partial"})
    assert r.status_code == 422
    # By ICCID: only the partner's own free SIMs.
    sims = admin.get("/api/v1/inventory/sims", params={"partner_id": kid_id}).json()["items"]
    pre = admin.post(
        W, json={"partner_id": kid_id, "iccids": [sims[0]["iccid"], "8900000000000000000"]}
    ).json()
    assert pre["matched"] == 1 and pre["problems"]
