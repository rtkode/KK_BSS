"""SQLAlchemy engine and session management.

The engine can be created after startup: a fresh install runs in "setup mode" with no
engine until the setup wizard has verified and saved a working MySQL connection.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.core.instance import DatabaseConfig

MIN_MYSQL_VERSION = (8, 0)


class DatabaseNotConfiguredError(RuntimeError):
    pass


@dataclass
class ConnectionCheck:
    ok: bool
    version: str | None = None
    error: str | None = None


def make_engine(config: DatabaseConfig) -> Engine:
    return create_engine(
        config.url(),
        pool_pre_ping=True,
        pool_recycle=1800,
        pool_size=10,
        max_overflow=20,
    )


def check_connection(config: DatabaseConfig) -> ConnectionCheck:
    """Connect, check the server is MySQL 8+, and check we can create and drop a table."""
    engine = create_engine(config.url(), pool_pre_ping=True, connect_args={"connect_timeout": 5})
    try:
        with engine.connect() as conn:
            version = str(conn.execute(text("SELECT VERSION()")).scalar_one())
            if "mariadb" in version.lower():
                return ConnectionCheck(False, version, "MariaDB is not supported; use MySQL 8.0+.")
            major, minor = (int(p) for p in version.split("-")[0].split(".")[:2])
            if (major, minor) < MIN_MYSQL_VERSION:
                return ConnectionCheck(False, version, "MySQL 8.0 or newer is required.")
            conn.execute(text("CREATE TABLE IF NOT EXISTS _kk_setup_probe (id INT PRIMARY KEY)"))
            conn.execute(text("DROP TABLE _kk_setup_probe"))
            return ConnectionCheck(True, version)
    except Exception as exc:
        # Report the driver's message without echoing credentials back.
        msg = str(getattr(exc, "orig", exc))
        return ConnectionCheck(
            False, None, msg.replace(config.password, "***") if config.password else msg
        )
    finally:
        engine.dispose()


class Database:
    """Holds the engine; may be empty until setup completes."""

    def __init__(self) -> None:
        self._engine: Engine | None = None
        self._sessionmaker: sessionmaker[Session] | None = None

    @property
    def configured(self) -> bool:
        return self._engine is not None

    @property
    def engine(self) -> Engine:
        if self._engine is None:
            raise DatabaseNotConfiguredError
        return self._engine

    def init(self, config: DatabaseConfig) -> None:
        self.dispose()
        self._engine = make_engine(config)
        self._sessionmaker = sessionmaker(self._engine, expire_on_commit=False)

    def dispose(self) -> None:
        if self._engine is not None:
            self._engine.dispose()
        self._engine = None
        self._sessionmaker = None

    def session(self) -> Session:
        if self._sessionmaker is None:
            raise DatabaseNotConfiguredError
        return self._sessionmaker()

    def session_scope(self) -> Iterator[Session]:
        session = self.session()
        try:
            yield session
            session.commit()
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()


_DB_NAME_RE = re.compile(r"^[A-Za-z0-9_]{1,64}$")


def ensure_database(config: DatabaseConfig) -> None:
    """Create the database if it does not exist (used for the Partner API sandbox)."""
    if not _DB_NAME_RE.match(config.database):
        raise ValueError("Database names may contain only letters, digits and underscores.")
    engine = create_engine(config.url(with_database=False), connect_args={"connect_timeout": 5})
    try:
        with engine.begin() as conn:
            conn.execute(
                text(
                    f"CREATE DATABASE IF NOT EXISTS `{config.database}` "
                    "CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
                )
            )
    finally:
        engine.dispose()
