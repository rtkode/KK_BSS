"""Operator commands, run on the server:

python -m app.cli migrate            apply database migrations and sync the catalog
python -m app.cli reset-mfa EMAIL    clear a user's 2FA (they set it up again at next sign-in)
python -m app.cli unlock EMAIL       clear a sign-in lockout
python -m app.cli shop-domains       list the shops' own domains (deploy/live/shop-https.sh)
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
from app.services import audit, security, storefronts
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
    sub.add_parser(
        "two-factor", help="switch two-factor sign-in on or off for everyone"
    ).add_argument("state", choices=["on", "off"])
    sub.add_parser(
        "security-reset",
        help="switch off the admin IP list, admin app rule and admin timeouts (locked out)",
    )
    sub.add_parser(
        "geoip-update", help="download the IP to country database for shop location checks"
    )
    sub.add_parser("shop-domains", help="list the shops' own domains, one per line")
    args = parser.parse_args(argv)

    if args.cmd == "openapi":
        from app.main import create_app

        settings = Settings(_env_file=None, app_secret_key="x" * 32, app_env="development")
        schema = create_app(settings).openapi()
        Path(args.path).write_text(json.dumps(schema, indent=2) + "\n")
        print(f"Wrote {args.path}")
        return

    settings = get_settings()
    if args.cmd == "geoip-update":
        from app.services import geoip

        print(f"Saved {geoip.update(settings)}")
        return
    database = _database(settings)
    with database.session() as db:
        if args.cmd == "migrate":
            bootstrap(database.engine, db, settings)
            print("Database is up to date.")
            return
        if args.cmd == "shop-domains":
            for name in storefronts.own_domains(db):
                print(name)
            return
        if args.cmd == "two-factor":
            security.set_two_factor(db, args.state == "on")
            audit.record(
                db,
                action=f"cli.two_factor_{'enabled' if args.state == 'on' else 'disabled'}",
                meta=audit.RequestMeta(),
                entity_type="setting",
                entity_id=security.TWO_FACTOR_KEY,
            )
            db.commit()
            print(f"Two-factor sign-in is now {args.state} for everyone.")
            return
        if args.cmd == "security-reset":
            from app.services import signin_policy

            policy = signin_policy.get(db)
            policy.ip_allowlist = False
            policy.app_for_admins = False
            policy.admin_timeouts = False
            signin_policy.save(db, policy)
            audit.record(
                db,
                action="cli.security_reset",
                meta=audit.RequestMeta(),
                entity_type="setting",
                entity_id=signin_policy.KEY,
            )
            db.commit()
            print("Admin IP list, admin app rule and admin timeouts are now off.")
            return
        user = db.scalar(
            select(User).where(
                User.email == args.email.strip().lower(), User.login_user_id.is_(None)
            )
        )
        if user is None:
            sys.exit(f"No user with email {args.email}")
        if args.cmd == "reset-mfa":
            security.clear_mfa(user)
            db.query(AuthSession).filter(AuthSession.user_id == user.id).delete()
            action = "cli.mfa_reset"
        else:
            user.locked_until = None
            user.self_locked_at = None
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
