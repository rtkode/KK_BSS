"""Tenant tree rules and isolation, plus password and TOTP helpers."""

from __future__ import annotations

import pyotp
import pytest
from sqlalchemy.orm import Session as DbSession

from app.core.database import Database
from app.core.instance import DatabaseConfig
from app.core.security import password_problems, verify_totp
from app.models import TenantType
from app.services.bootstrap import bootstrap
from app.services.tenancy import (
    TenantRuleError,
    ancestor_ids,
    can_access,
    create_tenant,
    platform_tenant,
    visible_tenant_ids,
)


@pytest.fixture
def db(fresh_db: DatabaseConfig, tmp_path) -> DbSession:  # type: ignore[no-untyped-def]
    from tests.conftest import make_settings

    database = Database()
    database.init(fresh_db)
    session = database.session()
    bootstrap(database.engine, session, make_settings(tmp_path))
    yield session
    session.close()
    database.dispose()


def test_partner_sees_its_subtree_but_not_siblings(db: DbSession) -> None:
    root = platform_tenant(db)
    assert root is not None
    p1 = create_tenant(db, name="Partner One", slug="p1", type=TenantType.PARTNER, parent=root)
    p2 = create_tenant(db, name="Partner Two", slug="p2", type=TenantType.PARTNER, parent=root)
    sub = create_tenant(db, name="Sub One", slug="p1-sub", type=TenantType.PARTNER, parent=p1)
    deep = create_tenant(db, name="Sub Sub", slug="p1-sub-sub", type=TenantType.PARTNER, parent=sub)
    res = create_tenant(db, name="Reseller", slug="p1-res", type=TenantType.RESELLER, parent=deep)
    db.commit()

    assert set(visible_tenant_ids(db, p1.id)) == {p1.id, sub.id, deep.id, res.id}
    assert set(visible_tenant_ids(db, root.id)) == {root.id, p1.id, p2.id, sub.id, deep.id, res.id}
    assert visible_tenant_ids(db, res.id) == [res.id]
    assert can_access(db, p1.id, res.id)
    assert not can_access(db, p2.id, res.id)
    assert not can_access(db, res.id, p1.id)
    assert ancestor_ids(db, res.id) == [deep.id, sub.id, p1.id, root.id]


def test_tree_rules(db: DbSession) -> None:
    root = platform_tenant(db)
    assert root is not None
    res = create_tenant(db, name="R", slug="r", type=TenantType.RESELLER, parent=root)
    with pytest.raises(TenantRuleError):
        create_tenant(db, name="X", slug="x", type=TenantType.PARTNER, parent=res)
    with pytest.raises(TenantRuleError):
        create_tenant(db, name="Y", slug="y", type=TenantType.PLATFORM, parent=None)
    with pytest.raises(TenantRuleError):
        create_tenant(db, name="Z", slug="Bad Slug", type=TenantType.PARTNER, parent=root)


def test_password_policy() -> None:
    assert password_problems("Better-Passw0rd-2026!") == []
    assert password_problems("short")
    assert password_problems("alllowercaseletters")
    assert password_problems("Admin-Passw0rd-1", email="admin@example.com")


def test_totp_replay_is_refused() -> None:
    secret = pyotp.random_base32()
    code = pyotp.TOTP(secret).now()
    step = verify_totp(secret, code, last_step=None)
    assert step is not None
    assert verify_totp(secret, code, last_step=step) is None
    assert verify_totp(secret, "12345a", last_step=None) is None
