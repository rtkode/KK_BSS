"""Promotional eSIMs: issued to a brand with a plan, claimed by QR code, activated as a cost with
no revenue, and taken back into stock when nobody used them."""

from __future__ import annotations

import io
import uuid
import zipfile
from datetime import timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select, update

from app.models import (
    CustomerService,
    PartnerCatalogue,
    PromoEsim,
    PromoEsimBatch,
    SimCard,
    StoreOrder,
    SupplierCdrFile,
    UsageRecord,
)
from app.models.base import utcnow
from app.services import engagement, wallets
from app.services import promo_esims as svc
from tests.conftest import Session, sign_in_new_user
from tests.test_inventory import _upload, iccid
from tests.test_storefronts import PARTNERS, _shop_partner

API = "/api/v1"
P = f"{API}/promo-esims"


def _db(s: Session) -> Any:
    return s.client.app.state.database.session()  # type: ignore[attr-defined]


def _setup(admin: Session, sims: int = 8) -> dict[str, Any]:
    """Nova, a partner with plans on sale and `sims` eSIMs with their codes in its own stock."""
    pid, _ = _shop_partner(admin)
    with _db(admin) as db:
        sid = db.scalar(select(PartnerCatalogue.supplier_id).where(
            PartnerCatalogue.tenant_id == uuid.UUID(pid)))  # fmt: skip
    rows = "".join(f"{iccid(i)},D,LPA:1$smdp.example.com$CODE-{i}\n" for i in range(1, sims + 1))
    r = _upload(admin, sid, "ICCID,Service Type,Activation Code\n" + rows, apply=True)
    assert r.status_code == 200 and r.json()["applied"], r.text
    r = admin.post(f"{PARTNERS}/{pid}/stock/allocate", json={
        "supplier_id": sid, "form_factor": "esim", "quantity": sims, "apply": True})  # fmt: skip
    assert r.status_code == 200, r.text
    act = admin.post(f"{PARTNERS}/{pid}/activate").json()
    r = admin.put(f"{PARTNERS}/{pid}/access",
                  json={"modules": {"reporting": "full", "inventory": "full"}})  # fmt: skip
    assert r.status_code == 200, r.text
    nova = sign_in_new_user(admin.client, act["admin_email"], act["admin_temporary_password"])
    return {"pid": pid, "sid": sid, "nova": nova}


def _issue(s: Session, pid: str, n: int = 4, **more: Any) -> dict[str, Any]:
    plan = next(p for p in s.get(f"{P}/{pid}/plans").json() if p["data_label"] == "1 GB")
    body = {"name": "Summer launch", "brand_name": "Blue Cola", "bundle_id": plan["bundle_id"],
            "area": plan["area"], "quantity": n, "days": 30, "apply": True} | more  # fmt: skip
    r = s.post(f"{P}/{pid}", json=body)
    assert r.status_code == 200, r.text
    return dict(r.json()["batch"])


def _end(admin: Session, batch: dict[str, Any]) -> None:
    """The brand's time is up."""
    with _db(admin) as db:
        db.execute(update(PromoEsimBatch).where(PromoEsimBatch.id == batch["id"])
                   .values(expires_at=utcnow() - timedelta(hours=1)))  # fmt: skip
        db.commit()


def test_issue_binds_a_plan_and_marks_the_iccids(admin: Session) -> None:
    n = _setup(admin)
    nova, pid = n["nova"], n["pid"]
    plan = next(p for p in nova.get(f"{P}/{pid}/plans").json() if p["data_label"] == "1 GB")
    assert plan["free"] == 8 and plan["problem"] is None and float(plan["cost"]) > 0
    body = {"name": "Summer", "brand_name": "Blue Cola", "bundle_id": plan["bundle_id"],
            "area": plan["area"], "quantity": 5, "days": 30}  # fmt: skip
    pre = nova.post(f"{P}/{pid}", json=body).json()
    assert (pre["applied"], pre["matched"], pre["free"]) == (False, 5, 8)
    # A plan is needed, and enough free eSIMs.
    assert nova.post(f"{P}/{pid}", json=body | {"bundle_id": "x"}).status_code == 422
    r = nova.post(f"{P}/{pid}", json=body | {"quantity": 9, "apply": True})
    assert r.status_code == 422 and "Only 8" in r.text
    b = _issue(nova, pid, 5)
    assert b["number"] == "PROMO-0001" and b["state"] == "running" and b["figures"]["waiting"] == 5

    sims = nova.get(f"{API}/inventory/sims", params={"promo": True}).json()
    assert sims["total"] == 5
    s = sims["items"][0]
    assert s["status"] == "reserved" and s["promo"]["brand_name"] == "Blue Cola"
    others = nova.get(f"{API}/inventory/sims", params={"status": "available"}).json()["items"]
    assert len(others) == 3 and all(x["promo"] is None for x in others)
    held = admin.get(f"{PARTNERS}/{pid}/sim-stock", params={"show": "promo"}).json()
    assert held["total"] == 5 and held["items"][0]["promo"] == "Blue Cola · PROMO-0001"
    assert held["holders"][0]["promo"] == 5 and held["holders"][0]["active"] == 0

    # Nothing else can move them: not a hand change of status, not a withdrawal, not a new issue.
    r = admin.post(f"{API}/inventory/sims/{s['id']}/status", json={"status": "available"})
    assert r.status_code == 409 and "Promo eSIMs" in r.text
    bulk = admin.post(f"{API}/inventory/sims/bulk", json={
        "ids": [s["id"]], "status": "available", "apply": True}).json()  # fmt: skip
    assert bulk["changed"] == 0 and len(bulk["not_allowed"]) == 1
    r = nova.post(f"{P}/{pid}", json=body | {"quantity": None, "iccids": [s["iccid"]]}).json()
    assert r["matched"] == 0 and s["iccid"] in r["problems"][0]
    assert _issue(nova, pid, 1)["number"] == "PROMO-0002"

    # The platform sees and runs them too; another partner doesn't.
    [acc] = admin.get(P).json()
    assert acc["name"] and (acc["issues"], acc["figures"]["waiting"]) == (2, 6)
    assert nova.get(f"{P}/{uuid.uuid4()}").status_code == 404
    hub = admin.get(f"{PARTNERS}/{pid}/hub").json()["promo_esims"]
    assert hub == {"running": 6, "activated": 0, "due": 0}


def test_qr_page_shows_the_code_only_on_request(admin: Session) -> None:
    n = _setup(admin, 3)
    nova, pid = n["nova"], n["pid"]
    b = _issue(nova, pid, 3)
    codes = nova.post(f"{P}/{pid}/{b['id']}/codes").json()["codes"]
    assert len(codes) == 3 and all("LPA:" not in c["url"] for c in codes)
    path = codes[0]["url"][codes[0]["url"].index("/store-api") :]
    web = admin.client
    page = web.get(path)
    assert page.status_code == 200 and "Blue Cola" in page.text and "CODE-" not in page.text
    assert "script-src" not in page.headers["content-security-policy"]
    assert "regalo" in web.get(path, headers={"accept-language": "es-ES"}).text
    # Looking uses nothing up; pressing the button shows the code and counts as opened.
    assert nova.get(f"{P}/{pid}/{b['id']}").json()["batch"]["figures"]["opened"] == 0
    page = web.post(path)
    assert page.status_code == 200 and "smdp.example.com" in page.text and "CODE-" in page.text
    f = nova.get(f"{P}/{pid}/{b['id']}", params={"show": "opened"}).json()
    assert f["batch"]["figures"]["opened"] == 1 and f["items"][0]["iccid"] == codes[0]["iccid"]
    assert web.get("/store-api/v1/claim/nothing").status_code == 404

    z = nova.post(f"{P}/{pid}/{b['id']}/download")
    names = zipfile.ZipFile(io.BytesIO(z.content)).namelist()
    assert len(names) == 4 and names[0] == "PROMO-0001-Blue-Cola.csv"

    # Once the time is up the code is gone, also from a page opened before.
    _end(admin, b)
    page = web.get(path)
    assert page.status_code == 410 and "CODE-" not in page.text and "ended" in page.text
    assert web.post(path).status_code == 410
    assert nova.post(f"{P}/{pid}/{b['id']}/codes").status_code == 422
    # More time makes them work again.
    r = nova.post(f"{P}/{pid}/{b['id']}/extend", json={"days": 5})
    assert r.status_code == 200 and r.json()["state"] == "running"
    assert "CODE-" in web.get(path).text


def test_activation_is_a_cost_without_revenue(admin: Session) -> None:
    n = _setup(admin)
    nova, pid = n["nova"], n["pid"]
    b = _issue(nova, pid, 3)
    row = nova.get(f"{P}/{pid}/{b['id']}").json()["items"][0]
    r = nova.post(f"{P}/{pid}/{b['id']}/activated", json={"iccids": [row["iccid"], "8900"]}).json()
    assert r["activated"] == 1 and len(r["problems"]) == 1
    again = nova.post(f"{P}/{pid}/{b['id']}/activated", json={"iccids": [row["iccid"]]}).json()
    assert again["activated"] == 0 and "already activated" in again["problems"][0]

    sim = nova.get(f"{API}/inventory/sims/{row['sim_id']}").json()
    assert sim["status"] == "active" and sim["promo"]["state"] == "activated"
    assert "promo_activated" in {e["action"] for e in sim["events"]}
    with _db(admin) as db:
        s = db.scalar(select(CustomerService).where(CustomerService.iccid == row["iccid"]))
        assert s.status == "active" and str(s.tenant_id) == pid and s.data_mb == 1024
        o = db.get(StoreOrder, s.order_id)
        assert (o.channel, o.provider, o.total) == ("promo", "promo", Decimal(0))
        # Nobody's real address is behind it, so the automatic emails leave it alone.
        assert db.execute(engagement._plans(uuid.UUID(pid))).all() == []

    cost = float(b["plan_cost"])
    t = nova.get(f"{API}/reports/overview").json()["totals"]
    assert (t["orders"], t["revenue"], t["promo_esims"]) == (0, 0, 1)
    assert t["cost"] == t["promo_cost"] == round(cost, 2) and t["profit"] == -t["cost"]
    assert t["under_cost"] == 0
    pnl = {x["key"]: x["total"] for x in nova.get(f"{API}/reports/pnl").json()["lines"]}
    assert pnl["promo_cost"] == t["cost"] and pnl["revenue"] == 0 and pnl["promo_esims"] == 1
    [sale] = nova.get(f"{API}/reports/sales").json()["rows"]
    assert sale["paid_with"] == "promo" and not sale["shop_loss"]
    assert "no revenue" in nova.get(f"{API}/reports/sales", params={"format": "csv"}).text
    # The platform bills Nova for it as for any other sale: revenue there.
    up = admin.get(f"{API}/reports/overview").json()["totals"]
    assert up["revenue"] == round(cost, 2) and up["promo_esims"] == 0 and up["orders"] == 1
    # It is no order of the shop.
    assert nova.get(f"{API}/payments/accounts/{pid}/orders").json() == []

    rep = nova.get(f"{P}/{pid}/report").json()
    [line] = rep["rows"]
    assert (line["label"], line["issued"], line["activated"]) == ("Blue Cola", 3, 1)
    assert float(line["plan_cost"]) == cost and float(line["revenue"]) == 0
    assert float(line["cost"]) >= cost and float(line["retail"]) == float(b["price"])
    for by in ("issue", "plan", "month"):
        assert len(nova.get(f"{P}/{pid}/report", params={"by": by}).json()["rows"]) == 1
    assert "Blue Cola" in nova.get(f"{P}/{pid}/report", params={"format": "csv"}).text


def test_unused_esims_raise_an_alert_and_come_back(admin: Session) -> None:
    n = _setup(admin, 5)
    nova, pid = n["nova"], n["pid"]
    b = _issue(nova, pid, 5)
    url = nova.post(f"{P}/{pid}/{b['id']}/codes").json()["codes"][0]["url"]
    admin.client.post(url[url.index("/store-api") :])  # one was opened, not installed
    back = f"{P}/{pid}/{b['id']}/take-back"
    assert nova.post(back, json={"apply": True}).status_code == 422  # still running
    assert nova.get(f"{API}/inventory/summary").json()["promo_due"] == []

    _end(admin, b)
    for who in (nova, admin):
        [due] = who.get(f"{API}/inventory/summary").json()["promo_due"]
        assert (due["brand_name"], due["expired"], due["opened"]) == ("Blue Cola", 5, 1)
    assert nova.get(f"{P}/{pid}").json()["items"][0]["state"] == "due"
    assert admin.get(f"{PARTNERS}/{pid}/hub").json()["promo_esims"]["due"] == 5

    pre = nova.post(back, json={}).json()
    assert (pre["applied"], pre["returned"], pre["opened_left"]) == (False, 4, 1)
    r = nova.post(back, json={"apply": True}).json()
    assert r["returned"] == 4 and r["batch"]["figures"]["expired"] == 1
    free = nova.get(f"{API}/inventory/sims", params={"status": "available"}).json()
    assert free["total"] == 4 and all(x["promo"] is None for x in free["items"])
    with _db(admin) as db:
        for s in db.scalars(select(SimCard).where(SimCard.status == "available")):
            assert s.plan_bundle_id is None and s.assigned_to is None and s.order_ref is None
    # The opened one only on purpose; then the issue is closed and the alert gone.
    r = nova.post(back, json={"apply": True, "include_opened": True}).json()
    assert r["returned"] == 1 and r["batch"]["state"] == "closed"
    assert nova.get(f"{API}/inventory/summary").json()["promo_due"] == []
    # Back in stock means free for the next brand, with a new QR code.
    b2 = _issue(nova, pid, 5, brand_name="Red Air")
    assert b2["number"] == "PROMO-0002"
    assert admin.client.get(url[url.index("/store-api") :]).status_code == 410
    # Early, on purpose.
    r = nova.post(f"{P}/{pid}/{b2['id']}/take-back", json={"apply": True, "early": True}).json()
    assert r["returned"] == 5


def test_usage_and_supplier_activate(admin: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services import supplier_api

    n = _setup(admin, 3)
    nova, pid = n["nova"], n["pid"]
    b = _issue(nova, pid, 3)
    rows = nova.get(f"{P}/{pid}/{b['id']}").json()["items"]
    with _db(admin) as db:
        file = SupplierCdrFile(supplier_id=n["sid"], name="cdr.csv", local_path="cdr.csv",
                               status="imported")  # fmt: skip
        db.add(file)
        db.flush()
        db.add(UsageRecord(supplier_id=n["sid"], file_id=file.id, sim_id=rows[0]["sim_id"],
                           iccid=rows[0]["iccid"], event_key="k1", bytes_total=1024,
                           started_at=utcnow() + timedelta(minutes=1)))  # fmt: skip
        db.flush()
        assert svc.after_import(db, file.id) == 1
        db.commit()
        got = db.scalar(select(PromoEsim).where(PromoEsim.iccid == rows[0]["iccid"]))
        assert (got.status, got.activated_how) == ("activated", "usage")

    class Out:
        def __init__(self, ic: str) -> None:
            on = ic == rows[1]["iccid"]
            data = {"profileState": "INSTALLED" if on else "RELEASED"}
            self.result = type("R", (), {"ok": True, "data": data})()

    monkeypatch.setattr(supplier_api, "connection_for", lambda db, sid, std: (None, "sim_details"))
    monkeypatch.setattr(supplier_api, "run", lambda db, s, c, k, p, **kw: Out(p["iccid"]))
    r = nova.post(f"{P}/{pid}/{b['id']}/check").json()
    assert (r["checked"], r["activated"]) == (2, 1)
    assert r["batch"]["figures"]["activated"] == 2


def test_wallet_partner_pays_at_activation(admin: Session) -> None:
    n = _setup(admin, 2)
    nova, pid = n["nova"], n["pid"]
    r = admin.put(f"{PARTNERS}/{pid}/commercial", json={
        "billing_model": "wallet", "wallet_threshold": 5,
        "billing_email": "ap@nova.example.com"})  # fmt: skip
    assert r.status_code == 200, r.text
    b = _issue(nova, pid, 2)
    ic = nova.get(f"{P}/{pid}/{b['id']}").json()["items"][0]["iccid"]
    with _db(admin) as db:
        assert wallets.ensure(db, uuid.UUID(pid)).balance == 0
    nova.post(f"{P}/{pid}/{b['id']}/activated", json={"iccids": [ic]})
    w = admin.get(f"{API}/wallets/{pid}").json()
    assert w["wallet"]["balance"] == -round(float(b["plan_cost"]), 2)
    assert "Promotion" in w["entries"][0]["description"]


def test_a_plan_with_a_brand_cannot_be_deleted(admin: Session) -> None:
    n = _setup(admin, 1)
    b = _issue(n["nova"], n["pid"], 1)
    with _db(admin) as db:
        cid = db.scalar(select(PromoEsimBatch.catalogue_id).where(PromoEsimBatch.id == b["id"]))
    admin.post(f"{API}/catalogues/{cid}/status", json={"status": "draft"})
    r = admin.delete(f"{API}/catalogues/{cid}")
    assert r.status_code == 422
