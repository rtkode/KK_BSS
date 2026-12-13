"""Usage rating: one supplier CDR record is priced once per commercial relationship, at each
relationship's own rate card, never twice, and corrections never touch invoiced rows.

The network is the requirement's example: Supplier -> Platform -> Partner A -> Partner B, Japan
data at 0.0014 / 0.0020 / 0.0025 per MB and a 0.30 eSIM activation at every level."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import select

from app.models import Customer, CustomerService, RatedCharge, SimCard, UsageRecord
from app.models.base import utcnow
from app.services import rating
from tests.conftest import Session
from tests.test_network import make_tenant, partner_with_admin
from tests.test_partner_rates import API, SUP, _create, _priced_supplier

COSTS = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate\n"
    "Japan,,,0.0014,0.0100,0.0500,\n"
    "United States,,,0.0050,0.0010,0.0200,0.0150\n"
)
MB = 1024 * 1024


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _network(admin: Session) -> dict[str, Any]:
    sid = _priced_supplier(admin, COSTS)
    r = admin.post(f"{SUP}/{sid}/charges", json={"charges": {"esim_activation": 0.3},
                                                 "currency": "USD"})  # fmt: skip
    assert r.status_code == 201, r.text
    a_id, a = partner_with_admin(admin, "Alpha")
    assert admin.put(f"{API}/{a_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    _create(admin, a_id, margin={"kind": "amount", "value": 0.0006}, activate=True)
    b = make_tenant(a, "Beta")["tenant"]  # a sub-partner: resellers have no rate card
    assert a.put(f"{API}/{b['id']}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    _create(a, b["id"], margin={"kind": "amount", "value": 0.0005}, activate=True)
    return {"sid": sid, "a": a_id, "a_s": a, "b": b["id"]}


def _sold(db: Any, tenant_id: str, sid: str, iccid: str) -> tuple[str, str]:
    """An activated eSIM plan for Japan sold by the account; returns (service id, sim id)."""
    now = utcnow()
    c = Customer(id=str(uuid.uuid4()), tenant_id=uuid.UUID(tenant_id),
                 email=f"{iccid[-4:]}@example.com", first_name="Ana", extra={})  # fmt: skip
    sim = SimCard(id=str(uuid.uuid4()), iccid=iccid, supplier_id=sid, form_factor="esim",
                  status="active", received_on=date.today(),
                  tenant_id=uuid.UUID(tenant_id))  # fmt: skip
    db.add_all([c, sim])
    db.flush()
    s = CustomerService(
        id=str(uuid.uuid4()), tenant_id=c.tenant_id, customer_id=c.id, sim_id=sim.id, iccid=iccid,
        supplier_id=sid, plan_name="Japan 2 GB", status="active", countries=["JP"],
        data_mb=2048, validity_days=7, issued_at=now, activated_at=now,
        expires_at=now + timedelta(days=7),
    )  # fmt: skip
    db.add(s)
    db.flush()
    return s.id, sim.id


def _usage(db: Any, sid: str, service_id: str | None, sim_id: str | None, tenant: str | None,
           iccid: str, mb: int, key: str, **kw: Any) -> UsageRecord:  # fmt: skip
    u = UsageRecord(
        id=str(uuid.uuid4()), supplier_id=sid, event_key=key, usage_type="data",
        started_at=utcnow(), iccid=iccid, sim_id=sim_id, customer_service_id=service_id,
        tenant_id=uuid.UUID(tenant) if tenant else None, country_iso2="JP", mccmnc="44010",
        bytes_total=mb * MB, match_status="matched" if sim_id else "unmatched", raw={}, **kw,
    )  # fmt: skip
    db.add(u)
    db.flush()
    return u


def _by_level(db: Any, **where: Any) -> dict[int, list[RatedCharge]]:
    q = select(RatedCharge).where(*[getattr(RatedCharge, k) == v for k, v in where.items()])
    out: dict[int, list[RatedCharge]] = {}
    for r in db.scalars(q):
        out.setdefault(r.level, []).append(r)
    return out


def test_usage_rated_once_per_relationship(admin: Session) -> None:
    n = _network(admin)
    with _db(admin) as db:
        svc_id, sim_id = _sold(db, n["b"], n["sid"], "8981000000000000011")
        _usage(db, n["sid"], svc_id, sim_id, n["b"], "8981000000000000011", 1536, "id:E1")
        db.commit()
        res = rating.rate_usage(db)
        rating.rate_fixed(db, date.today(), date.today())
        db.commit()
        assert res.usage_rated == 1 and res.rows == 3 and res.missing == 0
        rows = _by_level(db, source="usage")
        a, b = uuid.UUID(n["a"]), uuid.UUID(n["b"])
        # B pays A at B's card, A pays the platform at A's card, the platform pays the supplier.
        assert [(r.payer_id, r.payee_id, r.unit_rate, r.amount) for r in rows[2]] == [
            (b, a, Decimal("0.00250000"), Decimal("3.840000"))
        ]
        assert [(r.payer_id, r.unit_rate, r.amount) for r in rows[1]] == [
            (a, Decimal("0.00200000"), Decimal("3.072000"))
        ]
        assert [(r.payee_supplier_id, r.amount) for r in rows[0]] == [
            (n["sid"], Decimal("2.150400"))
        ]
        assert rows[2][0].quantity == Decimal("1536.000000") and rows[2][0].unit == "MB"
        # Activation: 0.30 once at every level, so the totals are 4.14 / 3.372 / 2.4504.
        act = _by_level(db, kind="esim_activation")
        assert {lv: [r.amount for r in rs] for lv, rs in act.items()} == {
            0: [Decimal("0.300000")],
            1: [Decimal("0.300000")],
            2: [Decimal("0.300000")],
        }
        totals = {lv: sum(r.amount for r in rs) for lv, rs in _by_level(db).items()}
        assert totals == {2: Decimal("4.14"), 1: Decimal("3.372"), 0: Decimal("2.4504")}
        # The plan keeps the chain it was sold under.
        assert db.get(CustomerService, svc_id).chain == [n["b"], n["a"]]

        # Rating again, and the same activation again, add nothing.
        again = rating.rate_usage(db)
        assert again.usage_rated == 0 and again.rows == 0
        assert rating.rate_fixed(db, date.today(), date.today()).fixed_rows == 0


def test_own_customer_not_billed_to_itself_and_zero_usage_activation(admin: Session) -> None:
    n = _network(admin)
    with _db(admin) as db:
        svc_id, sim_id = _sold(db, n["a"], n["sid"], "8981000000000000029")
        _usage(db, n["sid"], svc_id, sim_id, n["a"], "8981000000000000029", 100, "id:E2")
        # A second plan, activated but never used: still one activation fee per level.
        _sold(db, n["a"], n["sid"], "8981000000000000037")
        db.commit()
        rating.rate_usage(db)
        rating.rate_fixed(db, date.today(), date.today())
        db.commit()
        usage = _by_level(db, source="usage")
        assert sorted(usage) == [0, 1]  # A -> platform, platform -> supplier; no A -> A
        assert usage[1][0].payer_id == uuid.UUID(n["a"]) and usage[1][0].amount == Decimal("0.2")
        act = _by_level(db, kind="esim_activation")
        assert {lv: len(rs) for lv, rs in act.items()} == {0: 2, 1: 2}


def test_missing_rate_unmatched_usage_and_corrections(admin: Session) -> None:
    n = _network(admin)
    with _db(admin) as db:
        svc_id, sim_id = _sold(db, n["b"], n["sid"], "8981000000000000045")
        # Germany is on no card: every level is a missing rate.
        de = _usage(db, n["sid"], svc_id, sim_id, n["b"], "8981000000000000045", 10, "id:E3")
        de.country_iso2, de.mccmnc = "DE", "26202"
        # Unmatched SIM: only the platform's cost to the supplier.
        _usage(db, n["sid"], None, None, None, "8981000000000009999", 10, "id:E4")
        db.commit()
        res = rating.rate_usage(db)
        db.commit()
        assert res.missing == 3 and res.unattributed == 1
        un = _by_level(db, iccid="8981000000000009999")
        assert list(un) == [0] and un[0][0].amount == Decimal("0.014")

        # A corrected re-send: the old record's rows are voided (none were invoiced yet).
        old = _usage(db, n["sid"], svc_id, sim_id, n["b"], "8981000000000000045", 100, "id:E5")
        db.commit()
        rating.rate_usage(db)
        rows = _by_level(db, usage_id=old.id)
        rows[2][0].invoice_id = "inv-1"  # pretend B's row is on an issued invoice
        new = _usage(db, n["sid"], svc_id, sim_id, n["b"], "8981000000000000045", 120, "id:E5b")
        old.superseded_by = new.id
        db.commit()
        res = rating.rate_usage(db)
        db.commit()
        assert res.voided == 2 and res.adjustments == 1
        adj = db.scalars(select(RatedCharge).where(RatedCharge.source == "adjustment")).all()
        assert [(a.level, a.amount, a.adjusts_id) for a in adj] == [
            (2, Decimal("-0.250000"), rows[2][0].id)
        ]
        assert db.get(RatedCharge, (rows[2][0].id, rows[2][0].occurred_at)).status == "rated"
        assert {lv: rs[0].amount for lv, rs in _by_level(db, usage_id=new.id).items()} == {
            0: Decimal("0.168"),
            1: Decimal("0.24"),
            2: Decimal("0.3"),
        }


def test_pages_show_rated_usage_to_each_party_only(admin: Session) -> None:
    n = _network(admin)
    with _db(admin) as db:
        svc_id, sim_id = _sold(db, n["b"], n["sid"], "8981000000000000052")
        _usage(db, n["sid"], svc_id, sim_id, n["b"], "8981000000000000052", 1536, "id:E6")
        cust = db.get(CustomerService, svc_id).customer_id
        db.commit()
    period = f"{date.today():%Y-%m}"
    assert admin.post("/api/v1/billing/rate", json={"period": period}).status_code == 200
    a = n["a_s"]
    r = admin.put(f"{API}/{n['a']}/access", json={"modules": {"reporting": "full"}})
    assert r.status_code == 200, r.text
    assert a.post("/api/v1/billing/rate", json={"period": period}).status_code == 403

    # The platform: owed by Alpha, owes the supplier.
    got = admin.get("/api/v1/billing/summary", params={"period": period}).json()
    parts = {(c["direction"], c["party_kind"]): c for c in got["counterparties"]}
    assert parts[("payable", "supplier")]["amount"] == 2.4504
    assert parts[("receivable", "account")]["amount"] == 3.372
    # Alpha: owes the platform 3.372, owed 4.14 by Beta; never sees the supplier's level.
    got = a.get("/api/v1/billing/summary", params={"period": period}).json()
    amounts = {(c["direction"], c["party_kind"]): c["amount"] for c in got["counterparties"]}
    assert amounts == {("payable", "account"): 3.372, ("receivable", "account"): 4.14}
    assert [c["party_name"] for c in got["counterparties"] if c["direction"] == "receivable"] == [
        "Beta"
    ]

    # The customer's profile: usage and what Beta owes on it.
    usage = admin.get(f"/api/v1/customers/{cust}/usage").json()
    assert usage[0]["mb"] == 1536 and usage[0]["usage_amount"] == 3.84
    assert usage[0]["fixed_amount"] == 0.3 and usage[0]["countries"] == ["JP"]

    # Exceptions: nothing missing; a partner sees only its own levels.
    ex = admin.get("/api/v1/billing/exceptions", params={"period": period}).json()
    assert ex["missing_rates"] == [] and ex["unrated"] == 0
