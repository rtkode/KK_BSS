"""Moving the platform to a different MySQL server, one confirmed step at a time.

Steps (each started by a Super Admin, nothing happens on its own):

1. test     - connect to the new server; it must be MySQL 8+, reachable, and the target
              database must be empty. Nothing is written to the current database.
2. copy     - (password and 2FA re-checked) the platform goes read-only, the schema is
              created on the new server and every table is copied, then row counts are
              compared table by table.
3. activate - (password and 2FA re-checked again) counts are compared once more, the new
              connection is saved, the app switches to it and leaves read-only mode.
   cancel   - at any point before activate: leave read-only mode, keep using the current
              server. The new database is left as it is for the admin to drop.

The current database is never modified or deleted, so switching back is the same wizard in
reverse. The wizard state lives in memory: restarting the API cancels an unfinished move.
"""

from __future__ import annotations

import enum
import threading
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import Engine, MetaData, Table, create_engine, func, inspect, select, text

from app.core.database import check_connection
from app.core.instance import DatabaseConfig
from app.models import Base
from app.models.base import utcnow
from app.services.bootstrap import run_migrations

BATCH = 1000
SKIP_TABLES = {"alembic_version"}  # written by the migrations on the new server


class Step(enum.StrEnum):
    IDLE = "idle"
    TESTED = "tested"
    COPIED = "copied"
    DONE = "done"


class SwitchError(RuntimeError):
    pass


@dataclass
class TableCount:
    table: str
    source: int
    target: int

    @property
    def matches(self) -> bool:
        return self.source == self.target


@dataclass
class SwitchState:
    step: Step = Step.IDLE
    target: DatabaseConfig | None = None
    server_version: str | None = None
    counts: list[TableCount] = field(default_factory=list)
    started_by: str | None = None
    updated_at: datetime | None = None
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @property
    def read_only(self) -> bool:
        """The platform refuses changes from copy until activate or cancel."""
        return self.step is Step.COPIED

    def reset(self) -> None:
        self.step, self.target, self.server_version = Step.IDLE, None, None
        self.counts, self.started_by, self.updated_at = [], None, utcnow()


def engine_for(config: DatabaseConfig) -> Engine:
    return create_engine(config.url(), pool_pre_ping=True, connect_args={"connect_timeout": 10})


def same_place(a: DatabaseConfig, b: DatabaseConfig) -> bool:
    return (a.host.lower(), a.port, a.database) == (b.host.lower(), b.port, b.database)


def test_target(current: DatabaseConfig, target: DatabaseConfig) -> str:
    """Check the new server. Returns its version; raises SwitchError with a readable reason."""
    if same_place(current, target):
        raise SwitchError("That is the database the platform already uses.")
    check = check_connection(target)
    if not check.ok:
        raise SwitchError(check.error or "Could not connect.")
    engine = engine_for(target)
    try:
        tables = inspect(engine).get_table_names()
    finally:
        engine.dispose()
    if tables:
        raise SwitchError(
            f"The database '{target.database}' on the new server is not empty "
            f"({len(tables)} tables). Use a new, empty database so nothing is overwritten."
        )
    return check.version or ""


def _tables() -> list[Table]:
    return [t for t in Base.metadata.sorted_tables if t.name not in SKIP_TABLES]


def count_rows(engine: Engine) -> dict[str, int]:
    with engine.connect() as conn:
        return {
            t.name: int(conn.execute(select(func.count()).select_from(t)).scalar_one())
            for t in _tables()
        }


def compare(source: Engine, target: Engine) -> list[TableCount]:
    src, dst = count_rows(source), count_rows(target)
    return [TableCount(name, src[name], dst.get(name, -1)) for name in src]


def copy_all(source: Engine, target_config: DatabaseConfig) -> list[TableCount]:
    """Create the schema on the target and copy every table. Returns the row-count comparison."""
    target = engine_for(target_config)
    try:
        run_migrations(target)
        with source.connect() as src, target.begin() as dst:
            dst.execute(text("SET FOREIGN_KEY_CHECKS = 0"))
            for table in _tables():
                # Migrations may have seeded rows (e.g. the default menu); the source's win.
                dst.execute(table.delete())
                result = src.execution_options(stream_results=True).execute(select(table))
                while rows := result.mappings().fetchmany(BATCH):
                    dst.execute(table.insert(), [dict(r) for r in rows])
            dst.execute(text("SET FOREIGN_KEY_CHECKS = 1"))
        return compare(source, target)
    finally:
        target.dispose()


def target_metadata_matches(target_config: DatabaseConfig) -> bool:
    """The target has every table the app expects (sanity check before activating)."""
    engine = engine_for(target_config)
    try:
        meta = MetaData()
        meta.reflect(engine)
        return {t.name for t in _tables()} <= set(meta.tables)
    finally:
        engine.dispose()
