"""Settings > Database server: the control panel."""

from __future__ import annotations

import gzip
import time
from datetime import UTC, datetime, timedelta

from app.services import db_monitor
from tests.conftest import Session
from tests.test_db_switch import confirm
from tests.test_network import partner_with_admin

API = "/api/v1/system/database"


def test_health_samples_and_graphs(admin: Session) -> None:
    r = admin.get(f"{API}/health", params={"range": "1h"})
    assert r.status_code == 200, r.text
    h = r.json()
    assert 0 <= h["score"] <= 100 and h["status"] in ("healthy", "degraded", "critical")
    assert h["now"]["max_connections"] > 0 and h["now"]["size_bytes"] > 0
    assert h["server"]["tables"] > 10 and h["server"]["version"]
    metrics = {s["metric"] for s in h["series"]}
    assert {"qps", "avg_latency_ms", "connections", "buffer_hit_pct", "size_bytes"} <= metrics
    assert h["backup"]["count"] == 0 and h["alerts"]["open"] == 0


def test_partner_admins_cannot_open_it(admin: Session) -> None:
    _, acme = partner_with_admin(admin, "Acme")
    for path in ("/health", "/queries", "/tables", "/variables", "/backups", "/alerts"):
        assert acme.get(f"{API}{path}").status_code == 403, path


def test_queries_tables_and_variables(admin: Session) -> None:
    q = admin.get(f"{API}/queries").json()
    assert q["statements"] is not None and q["running"] is not None
    for s in q["statements"]:
        assert s["count"] >= 1 and isinstance(s["hints"], list)

    tables = admin.get(f"{API}/tables").json()
    users = next(t for t in tables if t["name"] == "users")
    assert users["has_pk"] and users["indexes"] >= 1
    r = admin.post(f"{API}/tables/users/analyze")
    assert r.status_code == 200 and r.json()["messages"]
    assert admin.post(f"{API}/tables/nope/analyze").status_code == 404
    assert admin.post(f"{API}/tables/users;DROP/analyze").status_code == 404

    variables = {v["name"]: v for v in admin.get(f"{API}/variables").json()}
    assert variables["max_connections"]["editable"]
    assert not variables["version"]["editable"]
    assert admin.put(f"{API}/variables/version", json={"value": "1"}).status_code == 422
    assert admin.put(f"{API}/variables/long_query_time", json={"value": "abc"}).status_code == 422
    old = variables["long_query_time"]["value"]
    r = admin.put(f"{API}/variables/long_query_time", json={"value": "2.5"})
    assert r.status_code == 200, r.text
    assert next(v for v in r.json() if v["name"] == "long_query_time")["value"].startswith("2.5")
    admin.put(f"{API}/variables/long_query_time", json={"value": old})

    # Killing our own connection is refused; an unknown one is a conflict, not a crash.
    assert admin.post(f"{API}/queries/kill", json={"pid": 999999999}).status_code == 409


def test_alert_rules_open_and_close_alerts(admin: Session) -> None:
    a = admin.get(f"{API}/alerts").json()
    rules = {r["key"]: r for r in a["rules"]}
    assert rules["connections_pct"]["enabled"] and rules["connections_pct"]["current"] is not None

    # Out of order limits are refused.
    bad = {"connections_pct": {"enabled": True, "warning": 90, "critical": 50}}
    assert admin.put(f"{API}/alerts/rules", json={"rules": bad, "email": False}).status_code == 422

    # A limit the database is surely over opens an alert at once...
    tight = {"size_gb": {"enabled": True, "warning": 0.000001, "critical": 0.00001}}
    a = admin.put(f"{API}/alerts/rules", json={"rules": tight, "email": False}).json()
    assert not a["email"]
    alert = next(x for x in a["items"] if x["rule"] == "size_gb" and x["resolved_at"] is None)
    assert alert["severity"] == "critical"
    h = admin.get(f"{API}/health").json()
    assert h["alerts"]["critical"] == 1 and any(c["key"] == "size_gb" for c in h["checks"])

    a = admin.post(f"{API}/alerts/{alert['id']}/ack").json()
    assert next(x for x in a["items"] if x["id"] == alert["id"])["acknowledged_at"]

    # ...and switching the rule off closes it.
    off = {"size_gb": {"enabled": False, "warning": 20, "critical": 50}}
    a = admin.put(f"{API}/alerts/rules", json={"rules": off, "email": True}).json()
    assert next(x for x in a["items"] if x["id"] == alert["id"])["resolved_at"]


def test_backup_download_and_delete(admin: Session) -> None:
    b = admin.get(f"{API}/backups").json()
    assert b["tools_ok"] and b["items"] == [] and not b["schedule"]["enabled"]

    r = admin.post(f"{API}/backups", params={"wait": True})
    assert r.status_code == 202, r.text
    bid = r.json()["id"]
    item = next(x for x in admin.get(f"{API}/backups").json()["items"] if x["id"] == bid)
    assert item["status"] == "ok", item["error"]
    assert item["size_bytes"] > 1000 and item["file_present"] and item["trigger"] == "manual"

    dl = admin.get(f"{API}/backups/{bid}/download")
    assert dl.status_code == 200
    sql = gzip.decompress(dl.content).decode()
    assert "CREATE TABLE `users`" in sql
    assert "CREATE TABLE `db_backups`" not in sql  # the panel's own tables stay out

    h = admin.get(f"{API}/health").json()
    assert h["backup"]["count"] == 1 and h["backup"]["last_ok_at"]

    assert admin.delete(f"{API}/backups/{bid}").status_code == 204
    assert admin.get(f"{API}/backups/{bid}/download").status_code == 404


def test_restore_needs_the_password_and_backs_up_first(admin: Session) -> None:
    bid = admin.post(f"{API}/backups", params={"wait": True}).json()["id"]
    wrong = {**confirm(admin), "password": "wrong-password"}
    assert admin.post(f"{API}/backups/{bid}/restore", json=wrong).status_code == 403

    r = admin.post(f"{API}/backups/{bid}/restore", json=confirm(admin, 30))
    assert r.status_code == 202, r.text
    safety = r.json()["id"]
    for _ in range(120):
        time.sleep(0.5)
        if admin.get(f"{API}/job").json() is None:
            break
        # Everything else is paused while the tables are reloaded.
        assert admin.get(f"{API}/backups").status_code in (503, 200)
    items = {x["id"]: x for x in admin.get(f"{API}/backups").json()["items"]}
    assert items[safety]["status"] == "ok" and items[safety]["trigger"] == "restore"
    assert "restored" in (items[safety]["note"] or "")
    assert bid in items  # the list of backups survives the restore
    assert admin.get("/api/v1/auth/me").status_code == 200


def test_schedule() -> None:
    sched = {
        **db_monitor.DEFAULT_SCHEDULE,
        "enabled": True,
        "time": "02:30",
        "timezone": "Asia/Kolkata",
    }
    after = datetime(2026, 11, 23, 12, 0, tzinfo=UTC)  # 17:30 in India
    nxt = db_monitor.next_run(sched, after)
    assert nxt == datetime(2026, 11, 23, 21, 0, tzinfo=UTC)  # 02:30 next day, India time
    six = db_monitor.next_run({**sched, "every": "6h"}, after)
    assert six is not None and six - after <= timedelta(hours=6)
    weekly = db_monitor.next_run({**sched, "every": "weekly", "weekday": 0}, after)
    assert (
        weekly is not None and weekly.astimezone(db_monitor.ZoneInfo("Asia/Kolkata")).weekday() == 0
    )
    assert db_monitor.next_run({**sched, "enabled": False}, after) is None


def test_schedule_api(admin: Session) -> None:
    body = {
        "enabled": True,
        "every": "daily",
        "time": "03:15",
        "weekday": 6,
        "timezone": "Asia/Kolkata",
        "keep_days": 7,
        "keep_count": 5,
    }
    r = admin.put(f"{API}/backups/schedule", json=body)
    assert r.status_code == 200 and r.json()["time"] == "03:15"
    assert admin.get(f"{API}/backups").json()["next_at"]
    assert (
        admin.put(f"{API}/backups/schedule", json={**body, "timezone": "Mars/Base"}).status_code
        == 422
    )


def test_current_server_says_where_the_app_runs(admin: Session) -> None:
    # On the live server the database is MySQL on 127.0.0.1 too: the panel says it's that
    # server's own, from the address the browser used, not "your computer".
    live = admin.get(API, headers={"Referer": "http://3.25.118.87/settings/database"}).json()
    assert live["location"]["kind"] == "server" and live["location"]["address"] == "3.25.118.87"
    assert live["location"]["machine"]
    local = admin.get(API, headers={"Referer": "http://localhost:5173/settings/database"}).json()
    assert local["location"]["kind"] == "this_computer"
    assert local["location"]["database_on_same_machine"] == (
        local["current"]["host"] in ("localhost", "127.0.0.1", "::1")
    )
