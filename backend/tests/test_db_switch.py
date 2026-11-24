"""Moving to another database server: test, copy (read-only), verify, switch; each confirmed."""

from __future__ import annotations

import time
from collections.abc import Iterator
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.config import Settings
from app.core.instance import DatabaseConfig, load_database_config
from app.main import create_app
from tests.conftest import (
    NEW_PASSWORD,
    Session,
    complete_first_login,
    make_settings,
    reset_database,
)

API = "/api/v1"
DB = f"{API}/system/database"


@pytest.fixture
def target(fresh_db: DatabaseConfig) -> DatabaseConfig:
    cfg = replace(fresh_db, database=f"{fresh_db.database}_moved")
    reset_database(cfg)
    reset_database(replace(cfg, database=f"{cfg.database}_sandbox"))
    return cfg


@pytest.fixture
def wizard(tmp_path: Path, fresh_db: DatabaseConfig) -> Iterator[tuple[Session, Settings]]:
    """An install set up through the setup wizard (connection saved in the instance file)."""
    settings = make_settings(tmp_path, with_db=False)
    with TestClient(create_app(settings)) as c:
        r = c.post(
            f"{API}/setup/database/save",
            json=asdict(fresh_db),
            headers={"X-Setup-Token": "test-setup-token"},
        )
        assert r.status_code == 200 and r.json()["ok"], r.text
        yield complete_first_login(c), settings


def let_time_pass(cfg: DatabaseConfig) -> None:
    """Pretend a minute passed since the last 2FA code (codes can't be reused in one step)."""
    engine = create_engine(cfg.url())
    with engine.begin() as conn:
        conn.execute(text("UPDATE users SET totp_last_step = totp_last_step - 2"))
    engine.dispose()


def confirm(s: Session, offset: int = 0) -> dict[str, Any]:
    assert s.totp_secret
    code = pyotp.TOTP(s.totp_secret).at(time.time() + offset)
    return {"password": NEW_PASSWORD, "code": code, "confirm": True}


def test_not_available_when_database_comes_from_environment(
    admin: Session, target: DatabaseConfig
) -> None:
    state = admin.get(DB).json()
    assert state["managed_by_environment"] is True
    r = admin.post(f"{DB}/switch/test", json=asdict(target))
    assert r.status_code == 409 and r.json()["detail"] == "database_managed_by_environment"


def test_full_move_step_by_step(
    wizard: tuple[Session, Settings], fresh_db: DatabaseConfig, target: DatabaseConfig
) -> None:
    admin, settings = wizard
    r = admin.post(f"{API}/tenants", json={"type": "partner", "name": "Acme", "slug": "acme"})
    assert r.status_code == 201

    # Step 1: test. Same database and non-empty databases are refused.
    r = admin.post(f"{DB}/switch/test", json=asdict(fresh_db))
    assert r.status_code == 422
    engine = create_engine(target.url())
    with engine.begin() as conn:
        conn.execute(text("CREATE TABLE something (id INT PRIMARY KEY)"))
    r = admin.post(f"{DB}/switch/test", json=asdict(target))
    assert r.status_code == 422 and "not empty" in r.json()["detail"][0]
    with engine.begin() as conn:
        conn.execute(text("DROP TABLE something"))
    engine.dispose()
    # Copy can't be started before a successful test.
    assert admin.post(f"{DB}/switch/copy", json=confirm(admin)).status_code == 409
    r = admin.post(f"{DB}/switch/test", json=asdict(target))
    assert r.status_code == 200, r.text
    assert r.json()["step"] == "tested" and r.json()["read_only"] is False

    # Step 2: copy needs the password and a fresh 2FA code.
    bad = {**confirm(admin), "password": "wrong-password"}
    assert admin.post(f"{DB}/switch/copy", json=bad).status_code == 403
    let_time_pass(fresh_db)
    used = confirm(admin)
    r = admin.post(f"{DB}/switch/copy", json=used)
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["step"] == "copied" and state["read_only"] is True and state["all_match"]
    tenants = next(c for c in state["counts"] if c["table"] == "tenants")
    assert tenants["source"] == tenants["target"] == 2

    # While read-only: reads work, changes and the partner API don't.
    assert admin.get(f"{API}/tenants").status_code == 200
    r = admin.post(f"{API}/tenants", json={"type": "partner", "name": "Late", "slug": "late"})
    assert r.status_code == 503 and r.json()["detail"] == "maintenance_read_only"
    assert admin.client.get("/partner-api/v1/ping").status_code == 503

    # Step 3: switch, with a new 2FA code (the previous one can't be replayed).
    assert admin.post(f"{DB}/switch/activate", json=used).status_code == 403
    r = admin.post(f"{DB}/switch/activate", json=confirm(admin, offset=30))
    assert r.status_code == 200, r.text
    state = r.json()
    assert state["step"] == "done" and state["read_only"] is False
    assert state["current"]["database"] == target.database

    # The app now runs on the new server, the saved connection points there, and the
    # old database is untouched.
    saved = load_database_config(settings)
    assert saved is not None and saved.database == target.database
    names = [t["name"] for t in admin.get(f"{API}/tenants").json()]
    assert "Acme" in names
    r = admin.post(f"{API}/tenants", json={"type": "partner", "name": "New", "slug": "new"})
    assert r.status_code == 201
    old = create_engine(fresh_db.url())
    with old.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM tenants")).scalar_one() == 2
    old.dispose()
    actions = [e["action"] for e in admin.get(f"{API}/audit-logs").json()["items"]]
    assert "database.switched" in actions and "database.switch_copy_started" in actions


def test_cancel_leaves_read_only_mode(
    wizard: tuple[Session, Settings], fresh_db: DatabaseConfig, target: DatabaseConfig
) -> None:
    admin, _ = wizard
    admin.post(f"{DB}/switch/test", json=asdict(target))
    let_time_pass(fresh_db)
    assert admin.post(f"{DB}/switch/copy", json=confirm(admin)).json()["read_only"] is True
    r = admin.post(f"{DB}/switch/cancel")
    assert r.status_code == 200 and r.json()["step"] == "idle"
    r = admin.post(f"{API}/tenants", json={"type": "partner", "name": "Acme", "slug": "acme"})
    assert r.status_code == 201
    assert admin.get(DB).json()["current"]["database"] != target.database
