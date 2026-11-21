"""Alembic environment.

Migrations run against the same database the app uses: the connection passed in by the app
(config.attributes["connection"]) or, from the command line, the app's configured database.
"""

from alembic import context
from sqlalchemy import Connection

from app.core.config import get_settings
from app.core.database import make_engine
from app.core.instance import load_database_config
from app.models import Base

target_metadata = Base.metadata


def _run(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connection = context.config.attributes.get("connection")
    if connection is not None:
        _run(connection)
        return
    db_config = load_database_config(get_settings())
    if db_config is None:
        raise SystemExit("No database configured. Run the setup wizard or set DB_* variables.")
    engine = make_engine(db_config)
    with engine.connect() as conn:
        _run(conn)
    engine.dispose()


run_migrations_online()
