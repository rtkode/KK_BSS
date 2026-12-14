"""A partner's own reseller id at a supplier (rajivt rule 2026-12-14).

Picking a supplier for a partner shows the supplier's reseller id (its API connection's
"reseller_id" setting); the partner may get its own, stored per partner + supplier. The supplier
master never changes. Accounts below inherit the nearest value above; calls to the supplier's
API made for a partner use its value.
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select

from app.models import SupplierConnection
from app.services import supplier_api
from tests.conftest import Session, make_suppliers_active
from tests.test_network import partner_with_admin
from tests.test_partners import _start
from tests.test_supplier_api import FakeRoam, _roam_connection, _supplier, roam  # noqa: F401

API = "/api/v1/partners"


def _choice(d: dict[str, Any], sid: str) -> dict[str, Any]:
    return next(s for s in d["suppliers"] if s["id"] == sid)


def _master(admin: Session) -> object:
    app: Any = admin.client.app
    with app.state.database.session() as db:
        return db.scalar(select(SupplierConnection.settings))["reseller_id"]


def test_partner_reseller_id_prefills_overrides_and_inherits(
    admin: Session,
    roam: FakeRoam,  # noqa: F811
) -> None:
    sid = _supplier(admin, _roam_connection())["id"]
    make_suppliers_active(admin, sid)
    p = _start(admin, "Roamly", "ROAMLY")
    c = _choice(p, sid)
    # Shown before the supplier is picked: the supplier's own, no value of the partner's.
    assert (c["reseller_id_default"], c["reseller_id"]) == ("555001", None)

    # Picking it with the prefilled value keeps none of its own.
    body = {"supplier_ids": [sid], "reseller_ids": {sid: "555001"}}
    d = admin.put(f"{API}/{p['id']}/suppliers", json=body).json()
    assert _choice(d, sid)["reseller_id"] is None

    # Roamability takes a number only.
    body["reseller_ids"] = {sid: "abc"}
    r = admin.put(f"{API}/{p['id']}/suppliers", json=body)
    assert r.status_code == 422 and "whole number" in r.text

    body["reseller_ids"] = {sid: " 777001 "}
    d = admin.put(f"{API}/{p['id']}/suppliers", json=body).json()
    c = _choice(d, sid)
    assert (c["reseller_id_default"], c["reseller_id"]) == ("555001", "777001")
    assert _master(admin) == 555001  # the supplier master is untouched
    # Saving the list without reseller ids leaves the partner's own as it is.
    d = admin.put(f"{API}/{p['id']}/suppliers", json={"supplier_ids": [sid]}).json()
    assert _choice(d, sid)["reseller_id"] == "777001"
    log = admin.get("/api/v1/audit", params={"action": "partner.reseller_ids_changed"})
    if log.status_code == 200:
        assert "777001" in log.text

    # A partner below inherits the nearest value above, and may have its own too.
    acme_id, acme = partner_with_admin(admin, "Acme")
    admin.put(
        f"{API}/{acme_id}/suppliers",
        json={"supplier_ids": [sid], "reseller_ids": {sid: "888001"}},
    )
    kid = _start(acme, "Acme Kid", "ACMEK")
    assert _choice(kid, sid)["reseller_id_default"] == "888001"
    d = acme.put(f"{API}/{kid['id']}/suppliers", json={"supplier_ids": [sid]}).json()
    assert _choice(d, sid)["reseller_id"] is None

    # Calls made for a partner use its reseller id; without one, the supplier's own.
    app: Any = admin.client.app
    with app.state.database.session() as db:
        conn = db.scalar(select(SupplierConnection))
        assert conn is not None

        def financials(tenant: str | None) -> str:
            tid = uuid.UUID(tenant) if tenant else None
            out = supplier_api.run(
                db, app.state.settings, conn, "reseller_financials", {},
                actor_email=None, source="system", tenant_id=tid,
            )  # fmt: skip
            return str(out.result.exchanges[-1].url)

        assert financials(p["id"]).endswith("/reseller-info/777001/financials")
        assert financials(kid["id"]).endswith("/reseller-info/888001/financials")
        assert financials(None).endswith("/reseller-info/555001/financials")
        db.rollback()

    # Taking the value back to the default drops the partner's own.
    body["reseller_ids"] = {sid: ""}
    d = admin.put(f"{API}/{p['id']}/suppliers", json=body).json()
    assert _choice(d, sid)["reseller_id"] is None
