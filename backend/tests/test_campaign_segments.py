"""Campaign data: contacts picked by rules (customer stage, days since last activity, ...) and
saved as a tag; ready scenarios from the end-of-year brief; live tags built again before a
campaign counts or sends; draft campaigns planned in waves from data tags."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import select

from app.models import Campaign, CampaignContact, Customer, CustomerService, SimCard
from tests.conftest import Session
from tests.test_campaigns import API, _enable
from tests.test_network import partner_with_admin

SEG = f"{API}/segments"
NOW = datetime.now(UTC).replace(tzinfo=None)


def _person(
    admin: Session,
    tenant_id: str,
    email: str,
    *,
    days_ago: int,
    plans: int = 0,
    used: bool = False,
    installed: bool = False,
    sid: str | None = None,
) -> str:
    """A shop customer who joined `days_ago` days ago, with `plans` plans bought then."""
    db_ = admin.client.app.state.database  # type: ignore[attr-defined]
    at = NOW - timedelta(days=days_ago)
    with db_.session() as db:
        c = Customer(id=str(uuid.uuid4()), tenant_id=uuid.UUID(tenant_id), email=email,
                     marketing_opt_in=True, extra={}, created_at=at,
                     last_order_at=at if plans else None)  # fmt: skip
        db.add(c)
        db.flush()
        for i in range(plans):
            sim_id = None
            if installed and sid:
                sim = SimCard(id=str(uuid.uuid4()), iccid=f"8944{uuid.uuid4().int % 10**15:015d}",
                              supplier_id=sid, form_factor="esim", status="active",
                              received_on=date(2026, 11, 1), eid="8904" + "0" * 28)  # fmt: skip
                db.add(sim)
                db.flush()
                sim_id = sim.id
            db.add(
                CustomerService(
                    id=str(uuid.uuid4()),
                    tenant_id=c.tenant_id,
                    customer_id=c.id,
                    plan_name="Europe 10 GB",
                    status="active" if used else "ready",
                    countries=[],
                    sim_id=sim_id,
                    created_at=at,
                    activated_at=at if used and i == 0 else None,
                )
            )
        db.commit()
        return c.id


def _tags(admin: Session, email: str) -> list[str]:
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        c = db.scalar(select(CampaignContact).where(CampaignContact.email == email))
        assert c is not None
        return list(c.tags or [])


def _attrs(admin: Session, email: str) -> dict[str, Any]:
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        c = db.scalar(select(CampaignContact).where(CampaignContact.email == email))
        assert c is not None
        return dict(c.attributes or {})


def test_stages_rules_tags_and_live_refresh(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    sid = admin.post("/api/v1/suppliers", json={"name": "Tata", "code": "TATA", "kind": "mvno"})
    sid = sid.json()["id"]
    _person(admin, acme_id, "reg@example.com", days_ago=10)
    _person(admin, acme_id, "old@example.com", days_ago=200)
    _person(admin, acme_id, "notinst@example.com", days_ago=5, plans=1)
    _person(admin, acme_id, "inst@example.com", days_ago=5, plans=1, installed=True, sid=sid)
    _person(admin, acme_id, "once@example.com", days_ago=20, plans=1, used=True)
    _person(admin, acme_id, "again@example.com", days_ago=90, plans=2, used=True)
    r = acme.post(f"{API}/contacts", json={"email": "lead@example.com"})
    assert r.status_code == 201, r.text

    # Preview: every stage, and a time window.
    p = acme.post(f"{SEG}/preview", json={"rules": {}}).json()
    assert p["total"] == 7
    assert p["by_stage"] == {"registered": 2, "not_installed": 1, "installed": 1,
                             "used_once": 1, "repeat": 1, "lead": 1}  # fmt: skip
    p = acme.post(
        f"{SEG}/preview", json={"rules": {"stages": ["registered"], "active_days": {"max": 59}}}
    ).json()
    assert p["total"] == 1 and p["sample"][0]["email"] == "reg@example.com"
    p = acme.post(f"{SEG}/preview", json={"rules": {"active_days": {"min": 60, "max": 119}}})
    assert [c["email"] for c in p.json()["sample"]] == ["again@example.com"]

    # Save as a tag: the tag lands on the matching contacts, with the offer code.
    r = acme.post(
        SEG,
        json={"name": "New, not installed", "tag": "Not Installed 60d",
              "rules": {"stages": ["not_installed"], "active_days": {"max": 59}},
              "offer_code": "INSTALL30", "offer": "30% OFF"},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    seg = r.json()
    assert seg["tag"] == "not installed 60d" and seg["contacts"] == 1 and seg["live"]
    assert "not installed 60d" in _tags(admin, "notinst@example.com")
    assert _attrs(admin, "notinst@example.com") == {"offer_code": "INSTALL30", "offer": "30% OFF"}
    assert acme.get(f"{API}/tags").json() == ["not installed 60d"]
    # The same name again, or a tag already set by hand, is refused.
    assert acme.post(SEG, json={"name": "x", "tag": "not installed 60d"}).status_code == 422

    # A campaign to the tag: the estimate counts it; once the person installs and starts the
    # plan, the live tag drops them before counting.
    est = acme.post(f"{API}/estimate", json={"audience": {"tags": ["not installed 60d"]}})
    assert est.json()["matching"] == 1
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        s = db.scalar(
            select(CustomerService)
            .join(Customer, Customer.id == CustomerService.customer_id)
            .where(Customer.email == "notinst@example.com")
        )
        assert s is not None
        s.activated_at, s.status = NOW, "active"
        db.commit()
    r = acme.post(f"{SEG}/{seg['id']}/build")
    assert (
        r.status_code == 200 and r.json()["removed"] == 1 and r.json()["segment"]["contacts"] == 0
    )
    assert "not installed 60d" not in _tags(admin, "notinst@example.com")

    # Changing the rules builds it again.
    r = acme.put(f"{SEG}/{seg['id']}", json={"rules": {"stages": ["installed", "not_installed"]}})
    assert r.status_code == 200 and r.json()["contacts"] == 1
    assert "not installed 60d" in _tags(admin, "inst@example.com")

    # Deleting takes the tag off.
    assert acme.delete(f"{SEG}/{seg['id']}").status_code == 204
    assert _tags(admin, "inst@example.com") == []
    assert acme.get(SEG).json() == []


def test_scenarios_and_campaign_plan(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    globex_id, globex = partner_with_admin(admin, "Globex")
    _enable(admin, globex_id)
    _person(admin, acme_id, "reg@example.com", days_ago=10)
    _person(admin, acme_id, "cold@example.com", days_ago=150)
    _person(admin, acme_id, "again@example.com", days_ago=90, plans=2, used=True)

    sc = acme.get(f"{SEG}/scenarios").json()
    assert len(sc["scenarios"]) == 9 and {g["key"] for g in sc["groups"]} == {
        "last_60", "d60_120", "d120"}  # fmt: skip
    assert {f["key"] for f in sc["follow_ups"]} == {"year_end", "last_chance", "final_48h"}
    keys = [s["key"] for s in sc["scenarios"]]
    r = acme.post(f"{SEG}/from-scenarios", json={"keys": keys})
    assert r.status_code == 201, r.text
    segs = {s["scenario"]: s for s in r.json()}
    assert segs["eoy_60_registered"]["contacts"] == 1
    assert segs["eoy_120p_registered"]["contacts"] == 1
    assert segs["eoy_120_repeat"]["contacts"] == 1
    assert _attrs(admin, "cold@example.com")["offer_code"] == "EOYBACK-FIRST50"
    # Running it again reuses the saved ones.
    again = acme.post(f"{SEG}/from-scenarios", json={"keys": keys[:1]}).json()
    assert again[0]["id"] == segs[keys[0]]["id"]
    assert acme.get(f"{SEG}/scenarios").json()["scenarios"][0]["saved_id"] == again[0]["id"]

    # Plan: one draft per data tag on its wave's day, then the follow-ups to all of them.
    start = datetime(2026, 12, 22, 9, 0, tzinfo=UTC)
    end = datetime(2026, 12, 31, 23, 0, tzinfo=UTC)
    r = acme.post(
        f"{SEG}/plan",
        json={"segment_ids": [s["id"] for s in segs.values()],
              "follow_ups": ["last_chance", "final_48h"], "start_at": start.isoformat(),
              "end_at": end.isoformat(), "timezone": "Europe/London"},
    )  # fmt: skip
    assert r.status_code == 201, r.text
    plan = r.json()
    assert len(plan) == 11
    assert [p["wave"] for p in plan] == [1] * 5 + [2] * 3 + [3, 4, 5]
    w3 = plan[8]
    assert w3["tags"] == ["eoy 120d+ registered"]
    assert w3["scheduled_at"].startswith("2026-12-26T09:00")
    assert plan[9]["scheduled_at"].startswith("2026-12-28T09:00")
    assert plan[10]["scheduled_at"].startswith("2026-12-29T23:00")
    assert len(plan[10]["tags"]) == 9
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        c = db.get(Campaign, plan[0]["id"])
        assert c is not None and c.status == "draft" and c.template_id is None
        assert c.subject.startswith("50% OFF your first eSIM")
        assert c.preheader == "You've signed up, but your travel adventures haven't started yet!"
    # The draft's audience counts the tag.
    est = acme.post(f"{API}/estimate", json={"audience": {"tags": ["eoy 60d registered"]}})
    assert est.json()["reachable"] == 1

    # Another partner can't see or use them.
    assert globex.get(SEG).json() == []
    seg_id = segs[keys[0]]["id"]
    assert globex.post(f"{SEG}/{seg_id}/build").status_code == 404
    bad = globex.post(f"{SEG}/plan", json={"segment_ids": [seg_id], "start_at": start.isoformat()})
    assert bad.status_code == 404
    # The platform sees the partner's data tags.
    assert len(admin.get(SEG).json()) == 9
