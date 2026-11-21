"""Setup wizard: nothing works until a MySQL connection is verified and saved."""

from __future__ import annotations

from dataclasses import asdict
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.instance import DatabaseConfig, load_database_config
from app.main import create_app
from tests.conftest import login, make_settings

TOKEN = {"X-Setup-Token": "test-setup-token"}


def _form(cfg: DatabaseConfig, **override: object) -> dict[str, object]:
    data = asdict(cfg)
    data.update(override)
    return data


def test_unconfigured_app_only_serves_setup(tmp_path: Path, fresh_db: DatabaseConfig) -> None:
    app = create_app(make_settings(tmp_path, with_db=False))
    with TestClient(app) as c:
        assert c.get("/api/v1/health").json() == {"status": "ok", "configured": False}
        assert c.get("/api/v1/setup/status").json()["configured"] is False
        r = c.get("/api/v1/auth/me")
        assert r.status_code == 503
        assert r.json()["detail"] == "setup_required"
        assert c.get("/api/v1/branding/public").status_code == 503


def test_setup_requires_token(tmp_path: Path, fresh_db: DatabaseConfig) -> None:
    with TestClient(create_app(make_settings(tmp_path, with_db=False))) as c:
        r = c.post("/api/v1/setup/database/test", json=_form(fresh_db))
        assert r.status_code == 403
        r = c.post(
            "/api/v1/setup/database/test",
            json=_form(fresh_db),
            headers={"X-Setup-Token": "wrong"},
        )
        assert r.status_code == 403


def test_bad_credentials_are_reported_without_echoing_password(
    tmp_path: Path, fresh_db: DatabaseConfig
) -> None:
    with TestClient(create_app(make_settings(tmp_path, with_db=False))) as c:
        r = c.post(
            "/api/v1/setup/database/test",
            json=_form(fresh_db, password="Wr0ng-Secret-XYZ"),
            headers=TOKEN,
        )
        body = r.json()
        assert r.status_code == 200
        assert body["ok"] is False
        assert "Wr0ng-Secret-XYZ" not in (body["error"] or "")


def test_full_setup_flow(tmp_path: Path, fresh_db: DatabaseConfig) -> None:
    settings = make_settings(tmp_path, with_db=False)
    with TestClient(create_app(settings)) as c:
        r = c.post("/api/v1/setup/database/test", json=_form(fresh_db), headers=TOKEN)
        assert r.json()["ok"] is True, r.json()
        assert r.json()["server_version"]

        r = c.post("/api/v1/setup/database/save", json=_form(fresh_db), headers=TOKEN)
        assert r.status_code == 200 and r.json()["ok"] is True, r.text

        status = c.get("/api/v1/setup/status").json()
        assert status == {"configured": True, "super_admin_configured": True}
        # The setup wizard is closed now.
        r = c.post("/api/v1/setup/database/save", json=_form(fresh_db), headers=TOKEN)
        assert r.status_code == 409
        # The app works and the bootstrap Super Admin can sign in.
        assert login(c).json()["status"] == "password_change_required"

    # Saved config is encrypted on disk and survives a restart.
    saved = (settings.instance_dir / "database.json.enc").read_text()
    assert fresh_db.password not in saved
    assert load_database_config(settings) == fresh_db
    with TestClient(create_app(settings)) as c:
        assert c.get("/api/v1/health").json()["configured"] is True
