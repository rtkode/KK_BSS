"""Operator commands, run on the server:

python -m app.cli migrate            apply database migrations and sync the catalog
python -m app.cli reset-mfa EMAIL    clear a user's 2FA (they set it up again at next sign-in)
python -m app.cli unlock EMAIL       clear a sign-in lockout
python -m app.cli openapi [PATH]     write the OpenAPI schema (used to generate the web client)
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from sqlalchemy import select

from app.core.config import Settings, get_settings
from app.core.database import Database
from app.core.instance import load_database_config
from app.models import AuthSession, User
from app.services import audit
from app.services.bootstrap import bootstrap


def _database(settings: Settings) -> Database:
    config = load_database_config(settings)
    if config is None:
        sys.exit("No database configured. Run the setup wizard or set DB_* variables.")
    database = Database()
    database.init(config)
    return database


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("migrate")
    for name in ("reset-mfa", "unlock"):
        sub.add_parser(name).add_argument("email")
    sub.add_parser("openapi").add_argument("path", nargs="?", default="openapi.json")
    args = parser.parse_args(argv)

    if args.cmd == "openapi":
        from app.main import create_app

        settings = Settings(_env_file=None, app_secret_key="x" * 32, app_env="development")
        schema = create_app(settings).openapi()
        Path(args.path).write_text(json.dumps(schema, indent=2) + "\n")
        print(f"Wrote {args.path}")
        return

    settings = get_settings()
    database = _database(settings)
    with database.session() as db:
        if args.cmd == "migrate":
            bootstrap(database.engine, db, settings)
            print("Database is up to date.")
            return
        user = db.scalar(select(User).where(User.email == args.email.strip().lower()))
        if user is None:
            sys.exit(f"No user with email {args.email}")
        if args.cmd == "reset-mfa":
            user.totp_enabled = False
            user.totp_secret_enc = None
            user.totp_pending_enc = None
            user.totp_last_step = None
            db.query(AuthSession).filter(AuthSession.user_id == user.id).delete()
            action = "cli.mfa_reset"
        else:
            user.locked_until = None
            user.failed_login_count = 0
            action = "cli.unlocked"
        audit.record(
            db,
            action=action,
            meta=audit.RequestMeta(),
            tenant_id=user.tenant_id,
            entity_type="user",
            entity_id=str(user.id),
            after={"email": user.email},
        )
        db.commit()
        print(f"Done: {action} for {user.email}")
    database.dispose()


if __name__ == "__main__":
    main()
