"""Removing chosen partners, resellers and suppliers with everything that belongs to them."""

from __future__ import annotations

import shutil
import uuid
from typing import Any

import pyotp
from sqlalchemy import create_engine, func, select, text

from app.models import (
    AuditLog,
    Base,
    Customer,
    CustomerService,
    MvnoSim,
    MvnoSubscription,
    SimCard,
    SimEvent,
    StoreOrder,
    Supplier,
    Tenant,
    UsageDaily,
    User,
    Wallet,
    WalletHold,
)
from app.models.base import utcnow
from app.modules.system import data_removal_router
from tests.conftest import Session, db_config
from tests.mvno_helpers import market
from tests.test_payments import FakeStripe, stripe  # noqa: F401
from tests.test_reports import _buy, _selling_shop
from tests.test_reseller_stock import API, _setup
from tests.test_storefronts import STORE
from tests.test_usage_rating import _network, _sold, _usage

URL = "/api/v1/system/database/removal"


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _run(admin: Session, word: str, backup: bool = False, **pick: Any) -> dict[str, Any]:
    """Preview, then remove; both must say the same."""
    r = admin.post(f"{URL}/preview", json=pick)
    assert r.status_code == 200, r.text
    before = r.json()
    assert before["confirm_word"] == word
    assert admin.totp_secret
    with create_engine(db_config().url()).begin() as c:  # a step later than the last code
        c.execute(text("UPDATE users SET totp_last_step = totp_last_step - 2"))
    body = {**pick, "code": pyotp.TOTP(admin.totp_secret).now(), "backup_first": backup,
            "confirm": True, "confirm_word": word.lower()}  # fmt: skip
    r = admin.post(f"{URL}/run", json=body)
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    for k in ("removed_total", "tables", "sims_returned", "live_paid_orders", "accounts"):
        assert out[k] == before[k], k
    return out


def _mentions(db: Any, *ids: str) -> set[str]:
    """Every table.column that still holds one of the ids, plain or inside JSON."""
    found = set()
    for t in Base.metadata.sorted_tables:
        for c in t.columns:
            kind = str(c.type).upper()
            if "BINARY" in kind or type(c.type).__name__ == "UUIDBin":
                hit = f"`{c.name}` IN ({','.join(f':b{i}' for i in range(len(ids)))})"
            elif any(x in kind for x in ("CHAR", "TEXT", "JSON")):
                hit = " OR ".join(f"CAST(`{c.name}` AS CHAR) LIKE :s{i}" for i in range(len(ids)))
            else:
                continue
            args: dict[str, Any] = {}
            for i, x in enumerate(ids):
                if ":b" in hit:
                    args[f"b{i}"] = uuid.UUID(x).bytes
                else:
                    args[f"s{i}"] = f"%{x}%"
            n = db.execute(text(f"SELECT COUNT(*) FROM `{t.name}` WHERE {hit}"), args)
            if n.scalar():
                found.add(f"{t.name}.{c.name}")
    return found


def test_the_code_is_optional_but_checked_when_given(admin: Session, monkeypatch: Any) -> None:
    s = _setup(admin)
    assert admin.get(URL).json()["code_required"] is False
    body = {"accounts": [s["acme_id"]], "backup_first": False, "confirm": True}
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "Acme", "code": "000000"})
    assert r.status_code == 403 and r.json()["detail"] == "invalid_code"
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "wrong"})
    assert r.status_code == 422 and r.json()["detail"] == "confirm_word_mismatch"
    monkeypatch.setattr(data_removal_router, "CODE_REQUIRED", True)
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "Acme"})
    assert r.status_code == 403 and r.json()["detail"] == "invalid_code"
    monkeypatch.undo()
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "Acme"})
    assert r.status_code == 200, r.text
    with _db(admin) as db:
        assert db.get(Tenant, uuid.UUID(s["acme_id"])) is None


def test_only_the_super_admin_and_only_when_confirmed(admin: Session) -> None:
    s = _setup(admin)
    assert s["acme"].get(URL).status_code == 403
    assert s["acme"].post(f"{URL}/preview", json={"accounts": [s["rid"]]}).status_code == 403
    pick = {"accounts": [s["acme_id"]]}
    assert admin.post(f"{URL}/preview", json={}).status_code == 422
    r = admin.post(f"{URL}/preview", json={"accounts": [str(uuid.uuid4())]})
    assert r.status_code == 404
    with _db(admin) as db:
        platform = db.scalar(select(Tenant).where(Tenant.type == "platform"))
        assert admin.post(f"{URL}/preview", json={"accounts": [str(platform.id)]}
                          ).status_code == 404  # fmt: skip
    body = {**pick, "code": "000000", "backup_first": False, "confirm": True}
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "REMOVE"})
    assert r.status_code == 422 and r.json()["detail"] == "confirm_word_mismatch"
    r = admin.post(f"{URL}/run", json={**body, "confirm_word": "Acme"})
    assert r.status_code == 403 and r.json()["detail"] == "invalid_code"
    with _db(admin) as db:
        assert db.get(Tenant, uuid.UUID(s["acme_id"])) is not None

    rows = admin.get(URL).json()
    acme, vfs = rows["accounts"]
    assert (acme["name"], acme["depth"], acme["accounts_below"], acme["sims"]) == ("Acme", 0, 1, 10)
    assert (vfs["name"], vfs["type"], vfs["parent_name"]) == ("VFS", "reseller", "Acme")
    assert [(x["partners"], x["catalogues"], x["sims"]) for x in rows["suppliers"]] == [(1, 1, 12)]


def test_partner_goes_with_everything_below_it(admin: Session) -> None:
    s = _setup(admin)
    acme, rid = s["acme"], s["rid"]
    r = admin.put(f"{API}/resellers/{rid}/plans", json={"bundle_ids": [s["bundle"]]})
    backup = bool(shutil.which("mysqldump"))
    out = _run(admin, "Acme", backup, accounts=[s["acme_id"]])
    assert bool(out["backup_id"]) is backup
    assert r.status_code < 500
    assert out["accounts"] == ["Acme", "VFS"] and out["sims_returned"] == 10
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(Tenant)) == 1
        assert db.scalar(select(func.count()).select_from(User)) == 1
        sims = list(db.scalars(select(SimCard)))
        assert len(sims) == 12  # its ten are back in the platform's free stock
        assert all(x.partner_id is None and x.tenant_id is None for x in sims)
        notes = list(db.scalars(select(SimEvent.note).where(SimEvent.action == "withdrawn")))
        assert notes == ["Back in stock: Acme was removed"] * 10
        # Only the platform's own log still names them.
        assert _mentions(db, s["acme_id"], rid) <= {
            "audit_log.entity_id", "audit_log.before", "audit_log.after"}  # fmt: skip
        log = db.scalar(select(AuditLog).where(AuditLog.action == "database.data_removed"))
        assert log.after["accounts"] == ["Acme", "VFS"]
    assert acme.get("/api/v1/auth/me").status_code == 401  # signed out for good
    assert admin.get(f"{API}/partners").json() is not None
    assert admin.get(URL).json()["accounts"] == []


def test_reseller_alone_gives_its_free_sims_back_to_its_partner(admin: Session) -> None:
    s = _setup(admin)
    with _db(admin) as db:
        mine = list(db.scalars(select(SimCard).where(
            SimCard.partner_id == uuid.UUID(s["acme_id"]))))  # fmt: skip
        for x in mine[:4]:
            x.partner_id = uuid.UUID(s["rid"])
            x.plan_bundle_id = s["bundle"]
        mine[0].status = "active"  # used: it goes, the other three go back
        # One user limited to this reseller.
        u = db.scalar(select(User).where(User.tenant_id == uuid.UUID(s["acme_id"])))
        u.partner_scope = [s["rid"]]
        db.commit()
        uid = u.id
    out = _run(admin, "VFS", accounts=[s["rid"]])
    assert out["accounts"] == ["VFS"] and out["sims_returned"] == 3
    with _db(admin) as db:
        left = list(db.scalars(select(SimCard).where(
            SimCard.partner_id == uuid.UUID(s["acme_id"]))))  # fmt: skip
        assert len(left) == 9 and all(x.plan_bundle_id is None for x in left)
        assert db.get(User, uid).partner_scope == []  # never None, which would mean everybody
    assert s["acme"].get("/api/v1/auth/me").status_code == 200


def test_free_sims_can_be_deleted_too(admin: Session) -> None:
    s = _setup(admin)
    out = _run(admin, "Acme", accounts=[s["acme_id"]], free_sims="delete")
    assert out["sims_returned"] == 0
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(SimCard)) == 2


def test_shared_sign_in_survives_its_main_account(admin: Session) -> None:
    """The same person runs a reseller elsewhere with one sign-in: they keep it."""
    s = _setup(admin)
    with _db(admin) as db:
        main = db.scalar(select(User).where(User.tenant_id == uuid.UUID(s["rid"])))
        other = db.scalar(select(User).where(User.tenant_id == uuid.UUID(s["acme_id"])))
        other.email, other.login_user_id = main.email, main.id
        db.commit()
        password, uid = main.password_hash, other.id
    _run(admin, "VFS", accounts=[s["rid"]])
    with _db(admin) as db:
        u = db.get(User, uid)
        assert u.login_user_id is None and u.password_hash == password


def test_usage_charges_and_daily_totals(admin: Session) -> None:
    n = _network(admin)
    with _db(admin) as db:
        a, a_sim = _sold(db, n["a"], n["sid"], "8944000000000000011")
        b, b_sim = _sold(db, n["b"], n["sid"], "8944000000000000029")
        _usage(db, n["sid"], a, a_sim, n["a"], "8944000000000000011", 100, "k1")
        _usage(db, n["sid"], b, b_sim, n["b"], "8944000000000000029", 40, "k2")
        day = utcnow().date()
        db.add(
            UsageDaily(
                supplier_id=n["sid"],
                day=day,
                usage_type="data",
                country_iso2="JP",
                records=2,
                unmatched=0,
                bytes_total=140 * 10**6,
                seconds=0,
                events=0,
            )
        )
        db.commit()  # fmt: skip
        per = db.execute(text("SELECT MAX(bytes_total) / 100 FROM usage_records")).scalar()
        db.execute(text("UPDATE usage_daily SET bytes_total = :n"), {"n": int(per * 140)})
        db.commit()
    _run(admin, "Beta", accounts=[n["b"]])
    with _db(admin) as db:
        assert _mentions(db, n["b"], b_sim, b) <= {"audit_log.entity_id", "audit_log.before",
                                                    "audit_log.after"}  # fmt: skip
        d = db.scalar(select(UsageDaily))
        assert d.records == 1 and d.bytes_total == int(per * 100)
        assert db.get(CustomerService, a) is not None  # Alpha's own sale stays


def test_supplier_goes_with_what_was_sold_on_it(
    admin: Session,
    stripe: FakeStripe,  # noqa: F811
) -> None:
    pid, slug, nova, hook = _selling_shop(admin)
    plan = admin.client.get(f"{STORE}/stores/{slug}/destinations/IN").json()["plans"][0]
    _buy(admin, slug, hook, plan, 1)
    with _db(admin) as db:
        order = db.scalar(select(StoreOrder))
        sid, order_id = order.supplier_id, order.id
        order.mode = "live"
        name = db.get(Supplier, sid).name
        customers = db.scalar(select(func.count()).select_from(Customer))
        # Money held for a customer still paying is let go with the order.
        db.merge(Wallet(tenant_id=uuid.UUID(pid), currency="USD", balance=50, reserved=8))
        db.merge(WalletHold(order_id=order_id, tenant_id=uuid.UUID(pid), amount=5,
                            currency="USD", status="held"))  # fmt: skip
        db.commit()
    assert customers and sid
    out = _run(admin, name, suppliers=[sid])
    assert out["live_paid_orders"] == 1 and out["accounts"] == []
    with _db(admin) as db:
        assert _mentions(db, sid) <= {"audit_log.entity_id", "audit_log.before",
                                      "audit_log.after"}  # fmt: skip
        assert db.scalar(select(func.count()).select_from(StoreOrder)) == 0
        assert db.scalar(select(func.count()).select_from(Customer)) == customers
        w = db.get(Wallet, uuid.UUID(pid))
        assert (w.balance, w.reserved) == (50, 3)
    # The partner still works.
    assert nova.get("/api/v1/auth/me").status_code == 200
    assert admin.get(f"{API}/partners/{pid}").status_code == 200


def test_mvno_partner_and_supplier(admin: Session, stripe: FakeStripe) -> None:  # noqa: F811
    shop = market(admin, sims=4)
    pid, sid = shop["pid"], shop["sid"]
    with _db(admin) as db:
        sims = list(db.scalars(select(MvnoSim)))
        for x in sims[:3]:
            x.partner_id = uuid.UUID(pid)
        sims[0].status = "active"
        c = Customer(id=str(uuid.uuid4()), tenant_id=uuid.UUID(pid), email="m@example.com",
                     first_name="Mo", extra={})  # fmt: skip
        db.add(c)
        db.flush()
        db.add(MvnoSubscription(
            number="MV-1", access_key="k", tenant_id=c.tenant_id, customer_id=c.id,
            plan_id=shop["plan"], package_id=shop["pkg"], supplier_id=sid, plan={}, term=1,
            price=10, currency="USD", chain=[], sim_id=sims[0].id, status="active",
        ))  # fmt: skip
        db.commit()
        name = db.get(Tenant, uuid.UUID(pid)).name
        sup = db.get(Supplier, sid).name
    out = _run(admin, name, accounts=[pid])
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(MvnoSubscription)) == 0
        left = list(db.scalars(select(MvnoSim)))
        assert len(left) == 3 and all(x.partner_id is None for x in left)
        assert out["sims_returned"] >= 2
    _run(admin, sup, suppliers=[sid])
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(MvnoSim)) == 0
        assert _mentions(db, sid) <= {"audit_log.entity_id", "audit_log.before",
                                      "audit_log.after"}  # fmt: skip


def test_several_at_once_and_s2p_guard(admin: Session) -> None:
    from app.models import S2PProfileSupplier

    s = _setup(admin)
    with _db(admin) as db:
        s2p = Supplier(code="S2P1", name="Hub", kind="s2p", status="active")
        db.add(s2p)
        db.flush()
        prof = Supplier(code="S2P1A", name="Hub A", kind="s2p_profile", parent_id=s2p.id,
                        status="active")  # fmt: skip
        db.add(prof)
        db.flush()
        db.add(S2PProfileSupplier(profile_id=prof.id, supplier_id=s["sid"], slot=1))
        db.commit()
        hub = s2p.id
    r = admin.post(f"{URL}/preview", json={"suppliers": [s["sid"]]})
    assert r.status_code == 422 and "Hub A" in r.json()["detail"][0]
    out = _run(admin, "REMOVE", suppliers=[s["sid"], hub], accounts=[s["acme_id"], s["rid"]])
    assert sorted(out["suppliers"])[1:] == ["Hub", "Hub A"] and out["sims_returned"] == 0
    with _db(admin) as db:
        assert db.scalar(select(func.count()).select_from(Supplier)) == 0
        assert db.scalar(select(func.count()).select_from(SimCard)) == 0
