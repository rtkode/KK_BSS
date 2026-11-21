"""Database connection settings: from environment, or saved (encrypted) by the setup wizard.

The saved file lives in INSTANCE_DIR/database.json.enc, readable only by the app user.
Its contents are encrypted with a key derived from APP_SECRET_KEY, so the DB password is
never stored in plain text on disk.
"""

from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass

from sqlalchemy.engine import URL

from app.core.config import Settings
from app.core.crypto import Encryptor

_FILE_NAME = "database.json.enc"


@dataclass(frozen=True)
class DatabaseConfig:
    host: str
    port: int
    user: str
    password: str
    database: str

    def url(self, *, with_database: bool = True) -> URL:
        return URL.create(
            "mysql+pymysql",
            username=self.user,
            password=self.password,
            host=self.host,
            port=self.port,
            database=self.database if with_database else None,
            query={"charset": "utf8mb4"},
        )


def _encryptor(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "instance-config")


def load_database_config(settings: Settings) -> DatabaseConfig | None:
    """Environment wins; otherwise the file saved by the setup wizard; otherwise None."""
    if settings.env_database_configured:
        assert settings.db_host and settings.db_user and settings.db_name and settings.db_password
        return DatabaseConfig(
            host=settings.db_host,
            port=settings.db_port,
            user=settings.db_user,
            password=settings.db_password.get_secret_value(),
            database=settings.db_name,
        )
    path = settings.instance_dir / _FILE_NAME
    if not path.exists():
        return None
    data = json.loads(_encryptor(settings).decrypt(path.read_text()))
    return DatabaseConfig(**data)


def save_database_config(settings: Settings, config: DatabaseConfig) -> None:
    settings.instance_dir.mkdir(parents=True, exist_ok=True)
    path = settings.instance_dir / _FILE_NAME
    tmp = path.with_suffix(".tmp")
    token = _encryptor(settings).encrypt(json.dumps(asdict(config)))
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(token)
    os.replace(tmp, path)
