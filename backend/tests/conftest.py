"""Test fixtures. Tests run against a real MySQL server (never SQLite), so they behave like prod.

Connection comes from TEST_DB_HOST / TEST_DB_PORT / TEST_DB_USER / TEST_DB_PASSWORD /
TEST_DB_NAME. Every test that needs a database starts from a newly installed one. Building it
from the migrations takes seconds, so a run does that once and later only puts the tables back.

`pytest -n auto --dist loadfile` runs the files side by side, each worker with its own database.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Connection, create_engine, text

from app.core.config import Settings
from app.core.instance import DatabaseConfig
from app.main import create_app
from app.services.bootstrap import run_migrations

ADMIN_EMAIL = "admin@example.com"
ADMIN_PASSWORD = "Initial-Passw0rd!"
NEW_PASSWORD = "Better-Passw0rd-2026!"


def db_config() -> DatabaseConfig:
    name = os.environ.get("TEST_DB_NAME", "kkbss_test")
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    return DatabaseConfig(
        host=os.environ.get("TEST_DB_HOST", "127.0.0.1"),
        port=int(os.environ.get("TEST_DB_PORT", "3306")),
        user=os.environ.get("TEST_DB_USER", "kkbss"),
        password=os.environ.get("TEST_DB_PASSWORD", "kkbss_dev_pw"),
        database=f"{name}_{worker}" if worker else name,
    )


def reset_database(config: DatabaseConfig) -> None:
    """An empty database, without tables."""
    engine = create_engine(config.url(with_database=False))
    with engine.begin() as conn:
        conn.execute(text(f"DROP DATABASE IF EXISTS `{config.database}`"))
        conn.execute(
            text(
                f"CREATE DATABASE `{config.database}` "
                "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
            )
        )
    engine.dispose()


# What the migrations leave in each database made by this run: every table with its rows.
_installed: dict[str, dict[str, list[dict[str, Any]]]] = {}


def _tables(conn: Connection) -> set[str]:
    return set(
        conn.scalars(
            text(
                "SELECT table_name FROM information_schema.tables "
                "WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'"
            )
        )
    )


def _put_back(conn: Connection, rows: dict[str, list[dict[str, Any]]]) -> bool:
    """Empty the tables a test wrote to and restore the migrations' own rows. False when the
    test changed the tables themselves, so the database has to be built again."""
    if _tables(conn) != set(rows):
        return False
    conn.execute(text("SET foreign_key_checks = 0"))
    for table, original in rows.items():
        if conn.execute(text(f"SELECT 1 FROM `{table}` LIMIT 1")).first() is not None:
            conn.execute(text(f"TRUNCATE TABLE `{table}`"))
        if original:
            names = ", ".join(f"`{c}`" for c in original[0])
            values = ", ".join(["%s"] * len(original[0]))
            conn.exec_driver_sql(
                f"INSERT INTO `{table}` ({names}) VALUES ({values})",
                [tuple(row.values()) for row in original],
            )
    conn.execute(text("SET foreign_key_checks = 1"))
    return True


def install_database(config: DatabaseConfig) -> None:
    """A newly installed database, as the migrations leave it."""
    rows = _installed.get(config.database)
    engine = create_engine(config.url())
    try:
        if rows is not None:
            with engine.begin() as conn:
                if _put_back(conn, rows):
                    return
        reset_database(config)
        run_migrations(engine)
        with engine.connect() as conn:
            _installed[config.database] = {
                table: [dict(r) for r in conn.execute(text(f"SELECT * FROM `{table}`")).mappings()]
                for table in _tables(conn)
            }
    finally:
        engine.dispose()


def make_settings(tmp_path: Path, *, with_db: bool = True, **overrides: Any) -> Settings:
    cfg = db_config()
    values: dict[str, Any] = {
        "app_env": "test",
        "app_secret_key": "test-secret-key-0123456789-abcdefghijklmnop",
        "instance_dir": tmp_path / "instance",
        "media_dir": tmp_path / "media",
        "storefront_dir": tmp_path / "storefronts",
        "install_builtin_templates": False,
        "backup_dir": tmp_path / "backups",
        "cookie_secure": False,
        "setup_token": "test-setup-token",
        "bootstrap_admin_email": ADMIN_EMAIL,
        "bootstrap_admin_password": ADMIN_PASSWORD,
        # Licensing is tested on its own (tests/test_licensing.py) with it switched on.
        "licensing_enforced": False,
        # So are the onboarding steps a shop needs (tests/test_partner_stages.py).
        "shop_onboarding_enforced": False,
    }
    if with_db:
        values.update(
            db_host=cfg.host,
            db_port=cfg.port,
            db_user=cfg.user,
            db_password=cfg.password,
            db_name=cfg.database,
        )
    values.update(overrides)
    return Settings(_env_file=None, **values)  # type: ignore[call-arg]


@pytest.fixture
def fresh_db() -> DatabaseConfig:
    cfg = db_config()
    install_database(cfg)
    install_database(replace(cfg, database=f"{cfg.database}_sandbox"))
    return cfg


@pytest.fixture
def empty_db() -> DatabaseConfig:
    """For the tests of the installation itself."""
    cfg = db_config()
    reset_database(cfg)
    reset_database(replace(cfg, database=f"{cfg.database}_sandbox"))
    return cfg


@pytest.fixture
def settings(tmp_path: Path, fresh_db: DatabaseConfig) -> Settings:
    return make_settings(tmp_path)


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    with TestClient(create_app(settings)) as c:
        yield c


@dataclass
class Session:
    client: TestClient
    csrf: str
    totp_secret: str | None = None

    def headers(self) -> dict[str, str]:
        return {"X-CSRF-Token": self.csrf}

    def post(self, url: str, **kw: Any) -> Any:
        return self.client.post(url, headers=self.headers(), **kw)

    def put(self, url: str, **kw: Any) -> Any:
        return self.client.put(url, headers=self.headers(), **kw)

    def delete(self, url: str, **kw: Any) -> Any:
        return self.client.delete(url, headers=self.headers(), **kw)

    def patch(self, url: str, **kw: Any) -> Any:
        return self.client.patch(url, headers=self.headers(), **kw)

    def get(self, url: str, **kw: Any) -> Any:
        return self.client.get(url, **kw)


def sign_in_new_user(app_client: TestClient, email: str, temporary_password: str) -> Session:
    """Sign in a user created with a temporary password, in its own browser (cookie jar)."""
    c = TestClient(app_client.app)
    r = login(c, email, temporary_password)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "password_change_required"
    s = Session(c, r.json()["csrf_token"])
    r = s.post(
        "/api/v1/auth/password",
        json={"current_password": temporary_password, "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ok", r.json()
    s.csrf = r.json()["csrf_token"]
    return s


def login(
    client: TestClient,
    email: str = ADMIN_EMAIL,
    password: str = ADMIN_PASSWORD,
    portal: str | None = None,
) -> Any:
    """Sign in. Like a person following the link they are shown, someone on the wrong sign-in
    page is sent on to their own partner's page (/p/<portal>) and tries again there."""
    body = {"email": email, "password": password, "portal": portal}
    r = client.post("/api/v1/auth/login", json=body)
    detail = r.json().get("detail") if r.status_code == 403 else None
    if portal is None and isinstance(detail, dict) and detail.get("code") == "wrong_login_page":
        url = str(detail["login_url"])
        body["portal"] = url.rsplit("/p/", 1)[1] if "/p/" in url else None
        r = client.post("/api/v1/auth/login", json=body)
    return r


def complete_first_login(client: TestClient) -> Session:
    """Walk the Super Admin through password change and 2FA enrollment."""
    r = login(client)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "password_change_required"
    s = Session(client, r.json()["csrf_token"])

    r = s.post(
        "/api/v1/auth/password",
        json={"current_password": ADMIN_PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "mfa_enrollment_required"
    s.csrf = r.json()["csrf_token"]

    r = s.post("/api/v1/auth/mfa/enroll")
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    r = s.post("/api/v1/auth/mfa/enroll/confirm", json={"code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ok"
    s.csrf = r.json()["csrf_token"]
    s.totp_secret = secret
    return s


@pytest.fixture
def admin(client: TestClient) -> Session:
    return complete_first_login(client)


def make_suppliers_active(admin: Session, *ids: str) -> None:
    """Test suppliers are left in setup; only active ones can be given to a partner."""
    from sqlalchemy import update

    from app.models import Supplier
    from app.models.base import utcnow

    with admin.client.app.state.database.session() as s:  # type: ignore[attr-defined]
        s.execute(update(Supplier).where(Supplier.id.in_(ids))
                  .values(status="active", activated_at=utcnow()))  # fmt: skip
        s.commit()
