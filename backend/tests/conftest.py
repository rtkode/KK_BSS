"""Test fixtures. Tests run against a real MySQL server (never SQLite), so they behave like prod.

Connection comes from TEST_DB_HOST / TEST_DB_PORT / TEST_DB_USER / TEST_DB_PASSWORD /
TEST_DB_NAME. The test database is dropped and recreated for each test that needs it.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.config import Settings
from app.core.instance import DatabaseConfig
from app.main import create_app

ADMIN_EMAIL = "admin@example.com"
ADMIN_PASSWORD = "Initial-Passw0rd!"
NEW_PASSWORD = "Better-Passw0rd-2026!"


def db_config() -> DatabaseConfig:
    return DatabaseConfig(
        host=os.environ.get("TEST_DB_HOST", "127.0.0.1"),
        port=int(os.environ.get("TEST_DB_PORT", "3306")),
        user=os.environ.get("TEST_DB_USER", "kkbss"),
        password=os.environ.get("TEST_DB_PASSWORD", "kkbss_dev_pw"),
        database=os.environ.get("TEST_DB_NAME", "kkbss_test"),
    )


def reset_database(config: DatabaseConfig) -> None:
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
    reset_database(cfg)
    reset_database(DatabaseConfig(**{**asdict(cfg), "database": f"{cfg.database}_sandbox"}))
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
