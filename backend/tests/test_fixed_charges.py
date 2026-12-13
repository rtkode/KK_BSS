"""Fixed charges: a supplier's pricing policy (eSIM / pSIM activation, pSIM delivery, plan
charge, monthly recharge charge, network fees) is passed down partner rate cards (supplier ->
partner -> sub-partner), at cost unless a margin is set, and billed on partner invoices with the
plans' data at the card's rates."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from app.models import Customer, CustomerService, SimCard, TenantProfile
from tests.conftest import Session
from tests.test_network import make_tenant, partner_with_admin
from tests.test_partner_rates import API, SUP, _create, _priced_supplier, _save

CHARGES = {
    "esim_activation": 0.5, "psim_activation": 1, "psim_delivery": 3, "plan_charge": 0.1,
    "monthly_recharge": 0.2, "network_fee_esim": 0.3, "network_fee_recharge": 0.05,
}  # fmt: skip


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _charges(card: dict[str, Any]) -> dict[str, dict[str, Any]]:
    assert len(card["charges"]) == 1
    return {i["charge"]: i for i in card["charges"][0]["items"]}


def _network(admin: Session) -> tuple[str, str, Session, str]:
    """Supplier with charges -> Acme (charges + 20 %) -> Shop (Acme's prices, passed on)."""
    sid = _priced_supplier(admin)
    r = admin.post(f"{SUP}/{sid}/charges", json={"charges": CHARGES, "currency": "USD"})
    assert r.status_code == 201, r.text
    acme_id, acme = partner_with_admin(admin, "Acme")
    assert admin.put(f"{API}/{acme_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    card = _create(admin, acme_id, margin={"kind": "pct", "value": 50},
                   charge_margin={"kind": "pct", "value": 20}, activate=True)  # fmt: skip
    ch = _charges(card)
    assert ch["esim_activation"]["cost"] == 0.5 and ch["esim_activation"]["price"] == 0.6
    shop = make_tenant(acme, "Shop One")["tenant"]  # sub-partner: resellers have no rate card
    assert acme.put(f"{API}/{shop['id']}/suppliers",
                    json={"supplier_ids": [sid]}).status_code == 200  # fmt: skip
    return sid, acme_id, acme, shop["id"]


def test_supplier_charges_are_kept_by_day(admin: Session) -> None:
    sid = _priced_supplier(admin)
    got = admin.get(f"{SUP}/{sid}/charges").json()
    assert got["current"] is None and got["charges"][0] == "esim_activation"
    r = admin.post(f"{SUP}/{sid}/charges", json={"charges": {"esim_activation": 0.5}})
    assert r.status_code == 201 and r.json()["current"]["charges"] == {"esim_activation": 0.5}
    # Not back-dated, never negative, only known charges.
    past = (date.today() - timedelta(days=1)).isoformat()
    assert admin.post(f"{SUP}/{sid}/charges", json={"effective_from": past}).status_code == 422
    assert admin.post(f"{SUP}/{sid}/charges",
                      json={"charges": {"esim_activation": -1}}).status_code == 422  # fmt: skip
    assert admin.post(f"{SUP}/{sid}/charges",
                      json={"charges": {"setup_fee": 1}}).status_code == 422  # fmt: skip
    # A change from a later day is scheduled; it can be removed until then. Today's stays.
    later = (date.today() + timedelta(days=10)).isoformat()
    out = admin.post(
        f"{SUP}/{sid}/charges", json={"effective_from": later, "charges": {"esim_activation": 0.7}}
    ).json()
    states = {p["effective_from"]: p["state"] for p in out["policies"]}
    assert states[later] == "scheduled" and out["current"]["charges"]["esim_activation"] == 0.5
    sched = next(p for p in out["policies"] if p["state"] == "scheduled")
    cur = out["current"]
    assert admin.delete(f"{SUP}/{sid}/charges/{cur['id']}").status_code == 409
    assert admin.delete(f"{SUP}/{sid}/charges/{sched['id']}").status_code == 200


def test_charges_pass_down_and_follow_the_supplier(admin: Session) -> None:
    sid, acme_id, acme, shop_id = _network(admin)
    # The sub-partner's cost is Acme's price; passed on at cost unless a margin is set.
    card = _create(acme, shop_id, margin={"kind": "pct", "value": 10})
    ch = _charges(card)
    assert ch["esim_activation"]["cost"] == 0.6 and ch["esim_activation"]["price"] == 0.6
    assert ch["psim_delivery"]["cost"] == 3.6
    # A draft's charge can be priced by a margin or typed; below cost needs a yes.
    key = card["charges"][0]["key"]
    r = _save(acme, shop_id, card, charges={key: {
        "esim_activation": {"rule": {"kind": "amount", "value": 0.15}},
        "plan_charge": {"price": 0.05}}})  # fmt: skip
    assert r.status_code == 200, r.text
    ch = _charges(r.json())
    assert ch["esim_activation"]["price"] == 0.75 and ch["plan_charge"]["price"] == 0.05
    r = acme.post(f"{API}/{shop_id}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 409 and r.json()["detail"][0] == "below_cost:1"

    # The supplier raises a charge: Acme's card in use is flagged and updated, margin kept.
    admin.post(f"{SUP}/{sid}/charges", json={"charges": {**CHARGES, "esim_activation": 1}})
    active = next(c for c in admin.get(f"{API}/{acme_id}/rate-cards").json()["cards"]
                  if c["status"] == "active")  # fmt: skip
    assert active["cost_changes"] == 1
    r = admin.post(f"{API}/{acme_id}/rate-cards/{active['id']}/update-rates", json={})
    assert r.status_code == 201, r.text
    ch = _charges(r.json())
    assert ch["esim_activation"]["cost"] == 1 and ch["esim_activation"]["price"] == 1.2
    assert r.json()["cost_changes"] == 0


def _sold(admin: Session, tenant_id: str, sid: str) -> None:
    """Last month the shop sold: an eSIM with a US plan running into this month and a recharge
    on it, and a pSIM with a UK plan."""
    today = date.today()
    first = date(today.year, today.month, 1)
    last_month = (first - timedelta(days=1)).replace(day=1)

    def at(day: int) -> datetime:
        return datetime(last_month.year, last_month.month, day, 9, tzinfo=UTC)

    with _db(admin) as db:
        c = Customer(id=str(uuid.uuid4()), tenant_id=uuid.UUID(tenant_id),
                     email="ana@example.com", first_name="Ana", extra={})  # fmt: skip
        db.add(c)
        sims = {}
        for key, form, n in (("e", "esim", 1), ("p", "psim", 2)):
            sims[key] = SimCard(id=str(uuid.uuid4()), iccid=f"894400000000000000{n}",
                                supplier_id=sid, form_factor=form, status="active",
                                received_on=last_month, tenant_id=uuid.UUID(tenant_id))  # fmt: skip
            db.add(sims[key])
        db.flush()
        first_plan = str(uuid.uuid4())
        for sid_, sim, parent, plan, iso, mb, day, days in (
            (first_plan, "e", None, "USA 1 GB", "US", 1024, 5, 30),
            (str(uuid.uuid4()), "e", first_plan, "USA 1 GB top-up", "US", 1024, 20, 7),
            (str(uuid.uuid4()), "p", None, "UK 2 GB", "GB", 2048, 10, 7),
        ):
            db.add(CustomerService(
                id=sid_, tenant_id=c.tenant_id, customer_id=c.id, sim_id=sims[sim].id,
                iccid=sims[sim].iccid, supplier_id=sid, plan_name=plan, status="active",
                countries=[iso], data_mb=mb, validity_days=days, parent_id=parent,
                issued_at=at(day), activated_at=at(day),
                expires_at=at(day) + timedelta(days=days),
            ))  # fmt: skip
            db.flush()
        db.commit()


def _month(d: date) -> str:
    return f"{d.year:04d}-{d.month:02d}"


def test_partner_invoice_from_rate_card_and_charges(admin: Session) -> None:
    sid, acme_id, acme, shop_id = _network(admin)
    _create(acme, shop_id, margin={"kind": "pct", "value": 10}, activate=True)
    _sold(admin, shop_id, sid)
    today = date.today()
    last = _month(date(today.year, today.month, 1) - timedelta(days=1))
    # Fixed billing keeps the allowance basis (plans x card rates); usage billing is in
    # tests/test_invoicing.py.
    with _db(admin) as db:
        for t in (acme_id, shop_id):
            db.get(TenantProfile, uuid.UUID(t)).billing_type = "fixed"
        db.commit()
    assert admin.get(f"{API}/{acme_id}/invoices").json()["basis"] == "allowance"

    # Acme answers for its whole network: the shop's sales are on Acme's invoice, at Acme's card.
    r = admin.post(f"{API}/{acme_id}/invoices", json={"month": last})
    assert r.status_code == 201, r.text
    inv = r.json()
    got = {ln["kind"]: (ln["quantity"], ln["amount"]) for ln in inv["lines"]}
    assert got == {
        "plan_data": (4096, 27.648),  # 2 x 1024 MB x 0.0075 + 2048 MB x 0.006
        "esim_activation": (1, 0.6), "network_fee_esim": (1, 0.36),
        "psim_activation": (1, 1.2), "psim_delivery": (1, 3.6),
        "plan_charge": (3, 0.36), "network_fee_recharge": (1, 0.06),
        "monthly_recharge": (2, 0.48),  # two SIMs with a plan in the month
    }  # fmt: skip
    assert inv["total"] == 34.308 and inv["cost_total"] == 23.982
    assert inv["status"] == "draft" and inv["number"] is None and not inv["warnings"]

    # This month: the eSIM's first plan runs into it, so its monthly charge is due again.
    cur = admin.post(f"{API}/{acme_id}/invoices/preview", json={"month": _month(today)}).json()
    assert [(ln["kind"], ln["quantity"]) for ln in cur["lines"]] == [("monthly_recharge", 1)]
    assert admin.post(f"{API}/{acme_id}/invoices",
                      json={"month": _month(today)}).status_code == 201  # fmt: skip
    this = next(i for i in admin.get(f"{API}/{acme_id}/invoices").json()["invoices"]
                if i["period_start"].startswith(_month(today)))  # fmt: skip
    # A month that isn't over can't be issued.
    assert admin.post(f"{API}/{acme_id}/invoices/{this['id']}/issue",
                      json={}).status_code == 409  # fmt: skip

    # Issue last month's: numbered, frozen, one per month until voided.
    r = admin.post(f"{API}/{acme_id}/invoices/{inv['id']}/issue", json={})
    assert r.status_code == 200, r.text
    issued = r.json()
    assert issued["status"] == "issued" and issued["number"] == f"INV-{last.replace('-', '')}-0001"
    assert issued["due_on"]
    assert admin.post(f"{API}/{acme_id}/invoices", json={"month": last}).status_code == 409

    # Acme sees the invoice it was sent, without the platform's costs; never the drafts.
    rec = acme.get("/api/v1/invoices/received").json()
    assert [i["number"] for i in rec] == [issued["number"]] and rec[0]["cost_total"] is None
    one = acme.get(f"/api/v1/invoices/received/{issued['id']}").json()
    assert one["total"] == 34.308 and all(ln["cost"] is None for ln in one["lines"])
    assert acme.get(f"/api/v1/invoices/received/{this['id']}").status_code == 404
    # Acme can't bill itself.
    assert acme.get(f"{API}/{acme_id}/invoices").status_code in (403, 404)

    # Cancelled (kept, with its reason): the month can be invoiced again.
    r = admin.post(f"{API}/{acme_id}/invoices/{inv['id']}/void", json={"reason": "Wrong rate"})
    assert r.json()["status"] == "cancelled"
    r = admin.post(f"{API}/{acme_id}/invoices", json={"month": last})
    assert r.status_code == 201
    again = admin.post(f"{API}/{acme_id}/invoices/{r.json()['id']}/issue", json={}).json()
    # Paid: no longer cancellable.
    paid = admin.post(f"{API}/{acme_id}/invoices/{again['id']}/paid").json()
    assert paid["status"] == "paid" and paid["balance"] == 0 and paid["paid_total"] == 34.308
    assert admin.post(f"{API}/{acme_id}/invoices/{again['id']}/cancel",
                      json={"reason": "Too late"}).status_code == 409  # fmt: skip

    # Acme bills the shop at the shop's own card: costs are Acme's prices.
    r = acme.post(f"{API}/{shop_id}/invoices", json={"month": last})
    assert r.status_code == 201, r.text
    shop_inv = r.json()
    lines = {ln["kind"]: ln for ln in shop_inv["lines"]}
    assert lines["esim_activation"]["amount"] == 0.6 and lines["esim_activation"]["cost"] == 0.6
    assert shop_inv["cost_total"] == 34.308
