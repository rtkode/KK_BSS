"""Automation: monitoring agents, their report cards, issues and email alerts."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import create_engine, text

from app.core.database import Database
from app.models import StoreOrder, Tenant
from app.services import automation as svc
from tests.conftest import Session, db_config
from tests.test_network import make_tenant, partner_with_admin

API = "/api/v1/automation"


def sql(stmt: str, **params: Any) -> None:
    engine = create_engine(db_config().url())
    try:
        with engine.begin() as c:
            c.execute(text(stmt), params)
    finally:
        engine.dispose()


def agents(s: Session) -> dict[str, dict[str, Any]]:
    r = s.get(API)
    assert r.status_code == 200, r.text
    return {a["key"]: a for a in r.json()["agents"]}


def test_agents_report_cards_and_issues(admin: Session) -> None:
    # The platform has every agent, platform-only ones included; nothing has run yet.
    a = agents(admin)
    assert list(a) == [
        "customers", "support", "campaigns", "partners", "stock", "wallets", "suppliers",
        "payments", "platform", "sales",
    ]  # fmt: skip
    assert {x["lane"] for x in a.values()} == {"customers", "partners", "operations"}
    assert a["partners"]["status"] == "idle" and a["partners"]["score"] is None
    assert [c["key"] for c in a["partners"]["checks"]] == [
        "stuck_onboarding", "no_rate_card", "never_signed_in"
    ]  # fmt: skip

    # A partner stuck in onboarding for a month.
    acme_id, _acme = partner_with_admin(admin, "Acme")
    sql(
        "UPDATE tenants SET created_at = NOW() - INTERVAL 30 DAY, status = 'onboarding'"
        " WHERE slug = 'acme'"
    )
    r = admin.post(f"{API}/agents/partners/run")
    assert r.status_code == 200, r.text
    run = r.json()
    assert run["checks"]["stuck_onboarding"]["status"] == "warning"
    assert run["score"] == 90 and run["grade"] == "A" and run["stats"]["onboarding"] == 1

    page = admin.get(f"{API}/issues").json()
    assert page["total"] == 1
    issue = page["items"][0]
    assert issue["check_key"] == "stuck_onboarding" and issue["account_id"] == acme_id
    assert issue["account_name"] == "Acme" and issue["data"]["days"] >= 29
    assert issue["link"] == f"/network/{acme_id}"

    # Found again: the same issue, counted.
    admin.post(f"{API}/agents/partners/run")
    page = admin.get(f"{API}/issues").json()
    assert page["total"] == 1 and page["items"][0]["count"] == 2

    # The partner goes live without a rate card: that is critical, and the onboarding issue
    # closes by itself.
    sql("UPDATE tenants SET status = 'active' WHERE slug = 'acme'")
    run = admin.post(f"{API}/agents/partners/run").json()
    assert run["checks"]["no_rate_card"]["status"] == "critical"
    assert run["checks"]["stuck_onboarding"]["status"] == "ok"
    open_ = admin.get(f"{API}/issues").json()["items"]
    assert [i["check_key"] for i in open_] == ["no_rate_card"]
    done = admin.get(f"{API}/issues?state=resolved").json()["items"]
    assert done[0]["check_key"] == "stuck_onboarding" and done[0]["resolved_by"] is None

    ov = admin.get(API).json()
    assert ov["by_severity"]["critical"] == 1 and ov["top_accounts"][0]["name"] == "Acme"
    assert ov["agents"][3]["trend"][-1] == run["score"] and len(ov["agents"][3]["trend"]) == 3
    assert ov["can_manage"] and ov["can_handle"]

    # Acknowledge, then resolve by hand.
    crit = next(i for i in open_ if i["check_key"] == "no_rate_card")
    r = admin.post(f"{API}/issues/{crit['id']}/acknowledge", json={"note": "On it"})
    assert r.json()["status"] == "acknowledged" and r.json()["note"] == "On it"
    r = admin.post(f"{API}/issues/{crit['id']}/resolve", json={})
    assert r.json()["status"] == "resolved" and r.json()["resolved_by"] == "admin@example.com"
    # Still there on the next run: a new issue.
    admin.post(f"{API}/agents/partners/run")
    again = [
        i for i in admin.get(f"{API}/issues").json()["items"] if i["check_key"] == "no_rate_card"
    ]
    assert len(again) == 1 and again[0]["id"] != crit["id"]
    assert admin.post(f"{API}/issues/{crit['id']}/reopen", json={}).status_code == 409

    # Settings: a check switched off, limits kept in range.
    body = {
        "enabled": True,
        "interval_minutes": 30,
        "checks": {"no_rate_card": {"on": False}, "stuck_onboarding": {"limits": {"days": 9999}}},
    }
    r = admin.put(f"{API}/agents/partners", json=body)
    assert r.status_code == 200, r.text
    checks = {c["key"]: c for c in r.json()["checks"]}
    assert checks["no_rate_card"]["on"] is False and checks["no_rate_card"]["status"] == "off"
    assert checks["stuck_onboarding"]["limits"][0]["value"] == 365
    assert r.json()["interval_minutes"] == 30
    run = admin.post(f"{API}/agents/partners/run").json()
    assert run["checks"]["no_rate_card"]["status"] == "off"
    bad = {"enabled": True, "interval_minutes": 5, "checks": {"nope": {"on": True}}}
    assert admin.put(f"{API}/agents/partners", json=bad).status_code == 422

    # Switching an agent off closes its open issues.
    sql("UPDATE tenants SET created_at = NOW() - INTERVAL 400 DAY WHERE slug = 'acme'")
    sql("UPDATE tenants SET status = 'onboarding' WHERE slug = 'acme'")
    admin.post(f"{API}/agents/partners/run")
    assert admin.get(f"{API}/issues?agent=partners").json()["total"] >= 1
    r = admin.put(f"{API}/agents/partners", json={"enabled": False, "interval_minutes": 30})
    assert r.json()["status"] == "off"
    assert admin.get(f"{API}/issues?agent=partners").json()["total"] == 0

    # Run every agent at once.
    r = admin.post(f"{API}/run")
    assert r.status_code == 200 and r.json()["ran"] >= 3
    a = agents(admin)
    assert a["platform"]["status"] in ("ok", "warning", "critical")
    assert a["partners"]["status"] == "off"


def test_partner_access_and_scope(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    # Without the module: no access.
    assert acme.get(API).status_code == 403
    r = admin.put(f"/api/v1/tenants/{acme_id}/modules/automation", json={"enabled": True})
    assert r.status_code == 200, r.text
    a = agents(acme)
    # No platform-only agents for a partner.
    assert "suppliers" not in a and "platform" not in a and "partners" in a
    # Modules the partner doesn't have: the agent is shown but off.
    assert a["stock"]["available"] is False and a["stock"]["status"] == "off"
    assert acme.post(f"{API}/agents/stock/run").status_code == 409
    assert acme.post(f"{API}/agents/suppliers/run").status_code == 404

    # A partner's agents watch its own branch only.
    acme.post(
        "/api/v1/tenants", json={"type": "partner", "name": "Acme North", "slug": "acme-north"}
    )
    sql(
        "UPDATE tenants SET created_at = NOW() - INTERVAL 30 DAY, status = 'onboarding'"
        " WHERE slug = 'acme-north'"
    )
    run = acme.post(f"{API}/agents/partners/run").json()
    assert run["checks"]["stuck_onboarding"]["found"] == 1
    items = acme.get(f"{API}/issues").json()["items"]
    assert [i["account_name"] for i in items] == ["Acme North"]
    # The platform's issues are its own; the partner's issues aren't the platform's.
    admin.post(f"{API}/agents/partners/run")
    plat = admin.get(f"{API}/issues").json()["items"]
    assert "Acme North" in {i["account_name"] for i in plat}
    assert acme.post(f"{API}/issues/{plat[0]['id']}/resolve", json={}).status_code == 404
    other = str(uuid.uuid4())
    assert acme.get(f"{API}/issues?account={other}").status_code == 404

    # "Watch accounts below" switched off: only the account itself.
    r = admin.put(f"/api/v1/partners/{acme_id}/access",
                  json={"modules": {}, "parts": {"automation.network": False}})  # fmt: skip
    assert r.status_code == 200, r.text
    run = acme.post(f"{API}/agents/partners/run").json()
    assert run["checks"]["stuck_onboarding"]["found"] == 0
    assert acme.get(API).json()["settings"]["network"] is False


def test_email_alerts(admin: Session) -> None:
    r = admin.put(
        f"{API}/settings",
        json={"email_on": True, "email_min_severity": "warning", "extra_emails": ["Ops@X.io"]},
    )
    assert r.status_code == 200 and r.json()["extra_emails"] == ["ops@x.io"]
    partner_with_admin(admin, "Acme")
    sql(
        "UPDATE tenants SET created_at = NOW() - INTERVAL 30 DAY, status = 'onboarding'"
        " WHERE slug = 'acme'"
    )

    sent: list[tuple[uuid.UUID, list[tuple[str, str]], dict[str, str]]] = []
    database = admin.client.app.state.database  # type: ignore[attr-defined]
    assert isinstance(database, Database)
    with database.session() as db:
        assert svc.tick(db, lambda t, p, v: sent.append((t, p, v))) >= 3
        db.commit()
        # Nothing new next time: no second email.
        platform = db.query(Tenant).filter(Tenant.parent_id.is_(None)).one()
        assert svc.email_new_issues(db, platform, lambda t, p, v: sent.append((t, p, v))) == 0
        # Nothing is due again straight away.
        assert svc.tick(db, None) == 0
    assert len(sent) == 1
    _, people, values = sent[0]
    emails = [e for e, _ in people]
    assert "admin@example.com" in emails and "ops@x.io" in emails
    assert values["agent"] == "Partner health" and "onboarding" in values["issue"]


def test_fresh_start_groups(admin: Session) -> None:
    info = admin.get("/api/v1/system/database/cleanup").json()
    groups = {g["key"]: g for g in info["groups"]}
    assert not groups["automation"]["keep_by_default"]
    assert groups["automation_setup"]["keep_by_default"]


def test_switch_all_agents_off(admin: Session) -> None:
    partner_with_admin(admin, "Acme")
    sql("UPDATE tenants SET status = 'active' WHERE slug = 'acme'")
    assert admin.post(f"{API}/run").json()["ran"] >= 3
    assert admin.get(f"{API}/issues").json()["total"] >= 1  # Acme has no rate card
    assert admin.get(API).json()["settings"]["agents_on"] is True

    # One agent off on its own, then everything off.
    admin.put(f"{API}/agents/stock", json={"enabled": False, "interval_minutes": 15})
    r = admin.put(f"{API}/power", json={"agents_on": False})
    assert r.status_code == 200, r.text
    assert r.json()["agents_on"] is False
    ov = admin.get(API).json()
    assert ov["active"] == 0 and {a["status"] for a in ov["agents"]} == {"off"}
    assert ov["health"] is None
    # Open issues are closed, nothing runs, by hand or on schedule.
    assert admin.get(f"{API}/issues").json()["total"] == 0
    done = admin.get(f"{API}/issues?state=resolved").json()["items"]
    assert done and done[0]["note"] == "All agents switched off"
    assert admin.post(f"{API}/run").json()["ran"] == 0
    assert admin.post(f"{API}/agents/partners/run").status_code == 409
    database = admin.client.app.state.database  # type: ignore[attr-defined]
    with database.session() as db:
        platform = db.query(Tenant).filter(Tenant.parent_id.is_(None)).one()
        assert svc.due_agents(db, platform) == []

    # Back on: each agent as it was (stock stays off).
    r = admin.put(f"{API}/power", json={"agents_on": True})
    assert r.json()["agents_on"] is True
    a = agents(admin)
    assert a["stock"]["status"] == "off" and a["partners"]["status"] != "off"
    assert admin.post(f"{API}/agents/partners/run").status_code == 200
    assert admin.get(f"{API}/issues").json()["total"] >= 1


# --- daily SIM sales report -------------------------------------------------------------------


def _sale(s: Session, tenant_id: str, paid_at: datetime, *, added: bool = False,
          status: str = "paid", total: str = "10") -> None:  # fmt: skip
    database = s.client.app.state.database  # type: ignore[attr-defined]
    with database.session() as db:
        db.add(
            StoreOrder(
                number=f"T-{uuid.uuid4().hex[:8]}", tenant_id=uuid.UUID(tenant_id),
                access_key="x" * 20, status=status, email="c@example.com", bundle_id="b",
                catalogue_id="c", plan_name="Japan 5 GB", currency="USD", price=Decimal(total),
                total=Decimal(total), provider="stripe", mode="live", paid_at=paid_at,
                customer_data={}, target_sim_id=str(uuid.uuid4()) if added else None,
            )
        )  # fmt: skip
        db.commit()


def test_daily_sales_report(admin: Session) -> None:
    platform_id = admin.get("/api/v1/auth/me").json()["tenant_id"]
    acme_id, acme = partner_with_admin(admin, "Acme")
    make_tenant(admin, "Globex")
    north_id = make_tenant(acme, "Acme North")["tenant"]["id"]

    now = datetime.now(UTC)
    _sale(admin, platform_id, now)
    _sale(admin, acme_id, now)
    _sale(admin, acme_id, now, total="25")
    _sale(admin, acme_id, now, added=True)  # a plan added to an eSIM: not a new SIM
    _sale(admin, north_id, now)  # below Acme: on Acme's line
    _sale(admin, acme_id, now, status="pending")  # not paid
    _sale(admin, acme_id, now, status="refunded")  # refunded
    _sale(admin, acme_id, now - timedelta(days=1, hours=2))  # yesterday

    a = agents(admin)["sales"]
    assert a["lane"] == "partners" and [c["key"] for c in a["checks"]] == ["sims_sold"]
    assert a["report"]["send_at"] == "23:55" and a["report"]["team"] is True
    assert a["report"]["day"] == "today" and a["report"]["emails"] == []

    run = admin.post(f"{API}/agents/sales/run")
    assert run.status_code == 200, run.text
    st = run.json()["stats"]
    assert st["sims_sold"] == 4 and st["plans_added"] == 1 and st["accounts_selling"] == 2
    assert st["direct_partners"] == 2 and st["takings"] == {"USD": 65.0}
    lines = {x["name"]: x for x in st["by_account"]}
    assert len(lines) == 2 and "Globex" not in lines  # sold none: left out
    acme_line = next(x for x in st["by_account"] if not x["own"])
    assert acme_line["name"] == "Acme" and acme_line["sims"] == 3 and acme_line["plans"] == 1
    own = next(x for x in st["by_account"] if x["own"])
    assert own["sims"] == 1
    # Reports never raise issues.
    assert run.json()["checks"]["sims_sold"] == {"status": "ok", "found": 0, "value": 4}

    # Several addresses, cleaned; a bad zone or time is refused.
    body: dict[str, Any] = {
        "enabled": True, "interval_minutes": 60,
        "report": {"email_on": True, "send_at": "08:30", "day": "yesterday",
                   "timezone": "Asia/Kolkata", "team": False,
                   "emails": ["Sales@X.io", "ceo@x.io", "sales@x.io"]},
    }  # fmt: skip
    r = admin.put(f"{API}/agents/sales", json=body)
    assert r.status_code == 200, r.text
    rep = r.json()["report"]
    assert rep["emails"] == ["ceo@x.io", "sales@x.io"] and rep["recipients"] == 2
    assert rep["day"] == "yesterday" and rep["timezone"] == "Asia/Kolkata"
    bad = {**body, "report": {**body["report"], "timezone": "Mars/Base"}}
    assert admin.put(f"{API}/agents/sales", json=bad).status_code == 422
    bad = {**body, "report": {**body["report"], "send_at": "25:00"}}
    assert admin.put(f"{API}/agents/sales", json=bad).status_code == 422
    bad = {**body, "report": {**body["report"], "emails": ["not-an-email"]}}
    assert admin.put(f"{API}/agents/sales", json=bad).status_code == 422
    # Saving without "report" (the on/off switch) keeps it.
    r = admin.put(f"{API}/agents/sales", json={"enabled": True, "interval_minutes": 60})
    assert r.json()["report"]["emails"] == ["ceo@x.io", "sales@x.io"]

    # The worker sends it once a day, at its time in its zone.
    sent: list[tuple[uuid.UUID, list[tuple[str, str]], dict[str, str]]] = []
    database = admin.client.app.state.database  # type: ignore[attr-defined]
    ist = svc.zone("Asia/Kolkata")
    today = now.astimezone(ist).date()
    before = datetime(today.year, today.month, today.day, 8, 0, tzinfo=ist).astimezone(UTC)
    after = before + timedelta(minutes=45)
    with database.session() as db:
        platform = db.get(Tenant, uuid.UUID(platform_id))
        assert platform is not None
        assert svc.send_reports(db, platform, lambda t, p, v: sent.append((t, p, v)), before) == 0
        assert svc.send_reports(db, platform, lambda t, p, v: sent.append((t, p, v)), after) == 1
        assert svc.send_reports(db, platform, lambda t, p, v: sent.append((t, p, v)), after) == 0
        db.commit()
    assert len(sent) == 1
    _, people, values = sent[0]
    assert sorted(e for e, _ in people) == ["ceo@x.io", "sales@x.io"]
    assert values["period"] == "whole day, Asia/Kolkata"
    assert values["day"] == (today - timedelta(days=1)).strftime("%d %b %Y")
    assert admin.get(API).json()["agents"][-1]["report"]["last_sent"] == today.isoformat()

    # "Today" with the team: the platform's people too, and the running day so far.
    body["report"] = {**body["report"], "day": "today", "team": True, "send_at": "00:00",
                      "timezone": "UTC"}  # fmt: skip
    admin.put(f"{API}/agents/sales", json=body)
    with database.session() as db:
        platform = db.get(Tenant, uuid.UUID(platform_id))
        assert platform is not None
        assert svc.send_reports(db, platform, lambda t, p, v: sent.append((t, p, v))) == 1
        db.commit()
    _, people, values = sent[-1]
    assert "admin@example.com" in [e for e, _ in people]
    assert values["sims"] == "4" and values["plans_added"] == "1"
    assert values["takings"] == "USD 65.00" and values["period"].startswith("up to ")
    assert "Acme: 3 SIM(s), 1 plan(s) added" in values["breakdown"]
    assert "1 other partner(s): none sold" in values["breakdown"]

    # Send now, from the app.
    r = admin.post(f"{API}/agents/sales/send-report")
    assert r.status_code == 200, r.text
    assert r.json()["recipients"] >= 3
    assert admin.post(f"{API}/agents/partners/send-report").status_code == 404

    # A partner's report covers its own branch.
    admin.put(f"/api/v1/tenants/{acme_id}/modules/automation", json={"enabled": True})
    admin.put(f"/api/v1/tenants/{acme_id}/modules/storefront", json={"enabled": True})
    assert agents(acme)["sales"]["available"]
    st = acme.post(f"{API}/agents/sales/run").json()["stats"]
    assert st["sims_sold"] == 3 and st["direct_partners"] == 1
    assert [x["name"] for x in st["by_account"]] == ["Acme", "Acme North"]
