"""Partner onboarding: profile steps, no access until activated, module access levels flowing
down, suppliers per partner, SIM stock allocation, and a partner never seeing above itself."""

from __future__ import annotations

from typing import Any

from sqlalchemy import update

from app.models import Supplier
from tests.conftest import Session, make_suppliers_active, sign_in_new_user
from tests.test_inventory import _supplier, _their_file, _upload
from tests.test_network import partner_with_admin

API = "/api/v1/partners"


def _start(
    s: Session, name: str = "Nova Mobile", code: str = "NOVA", **extra: Any
) -> dict[str, Any]:
    body = {"business_types": ["travel", "retail"], "name": name, "code": code, **extra}
    r = s.post(API, json=body)
    assert r.status_code == 201, r.text
    return dict(r.json())


def give_rate_card(s: Session, pid: str) -> None:
    """Import a one-line selling rate card and make it active (needed to go live)."""
    file = ("prices.csv", b"Country Name,Data/MB Rate\nIndia,0.01\n")
    r = s.post(f"{API}/{pid}/rate-cards/import", data={"apply": "true"}, files={"file": file})
    assert r.status_code == 200, r.text
    card = r.json()["created"]["id"]
    r = s.post(f"{API}/{pid}/rate-cards/{card}/activate", json={})
    assert r.status_code == 200, r.text


def _onboard(
    s: Session, pid: str, admin_email: str, *, rate_card: bool = True, **access: str
) -> dict[str, Any]:
    steps: list[tuple[str, dict[str, Any]]] = [
        (
            "market",
            {
                "country_iso2": "IN",
                "markets": ["IN", "AE"],
                "currency": "inr",
                "timezone": "Asia/Kolkata",
            },
        ),
        (
            "company",
            {
                "legal_name": "Nova Mobile Pvt Ltd",
                "email": "hello@nova.example.com",
                "address_line1": "1 MG Road",
                "city": "Bengaluru",
                "tax_id": "GSTIN1",
            },
        ),
        (
            "commercial",
            {
                "billing_model": "postpaid",
                "payment_terms_days": 30,
                "credit_limit": "50000",
                "commission_pct": "12.5",
            },
        ),
        (
            "contacts",
            {
                "admin_email": admin_email,
                "admin_name": "Nova Boss",
                "contacts": [
                    {"role": "billing", "name": "Asha", "email": "bills@nova.example.com"}
                ],
            },
        ),
    ]
    out: dict[str, Any] = {}
    for step, body in steps:
        r = s.put(f"{API}/{pid}/{step}", json=body)
        assert r.status_code == 200, (step, r.text)
        out = r.json()
    if access:
        r = s.put(f"{API}/{pid}/access", json={"modules": access})
        assert r.status_code == 200, r.text
        out = r.json()
    if rate_card:
        give_rate_card(s, pid)
        out = s.get(f"{API}/{pid}").json()
    return out


def test_onboarding_steps_then_activation(admin: Session) -> None:
    p = _start(admin)
    pid = p["id"]
    assert p["status"] == "onboarding" and p["profile"]["code"] == "NOVA"
    assert p["profile"]["setup_step"] == 2
    assert {c["key"] for c in p["checklist"] if not c["ok"]} >= {"country", "legal", "admin"}

    # Not ready: activation refused and says what is missing.
    r = admin.post(f"{API}/{pid}/activate")
    assert r.status_code == 422 and "country" in r.text

    # Postpaid needs payment terms.
    r = admin.put(f"{API}/{pid}/commercial", json={"billing_model": "postpaid"})
    assert r.status_code == 422

    d = _onboard(admin, pid, "boss@nova.example.com")
    prof = d["profile"]
    assert (prof["country_iso2"], prof["currency"], prof["markets"]) == ("IN", "INR", ["IN", "AE"])
    assert prof["payment_terms_days"] == 30 and prof["commission_pct"] == 12.5
    assert prof["contacts"][0]["role"] == "billing"
    assert all(c["ok"] for c in d["checklist"])
    assert d["user_count"] == 0  # the admin is only created at activation

    rows = {i["name"]: i for i in admin.get(API).json()["items"]}
    assert rows["Nova Mobile"]["status"] == "onboarding" and rows["Nova Mobile"]["code"] == "NOVA"
    assert admin.get(API).json()["kpis"]["onboarding"] == 1

    done = admin.post(f"{API}/{pid}/activate").json()
    assert done["partner"]["status"] == "active" and done["admin_temporary_password"]
    assert done["partner"]["user_count"] == 1
    assert admin.post(f"{API}/{pid}/activate").status_code == 409

    nova = sign_in_new_user(admin.client, "boss@nova.example.com", done["admin_temporary_password"])
    me = nova.get("/api/v1/auth/me").json()
    assert "partner_admin" in me["roles"]
    # The partner sees itself at the top, never the platform above it.
    items = nova.get(API).json()["items"]
    assert [i["name"] for i in items] == ["Nova Mobile"] and items[0]["depth"] == 0


def test_nobody_signs_in_while_onboarding(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    # Acme (active) starts a reseller; its admin exists only after activation.
    shop = _start(acme, "Shop One", "SHOP1", type="reseller", segment="retail")
    assert shop["parent_id"] == acme_id and shop["status"] == "onboarding"
    _onboard(acme, shop["id"], "owner@shop.example.com")
    done = acme.post(f"{API}/{shop['id']}/activate").json()
    owner = sign_in_new_user(
        admin.client, "owner@shop.example.com", done["admin_temporary_password"]
    )
    assert owner.get("/api/v1/auth/me").status_code == 200

    # Putting the partner above back into a non-active state cuts off the whole branch.
    draft = _start(admin, "Late Co", "LATE")
    assert draft["status"] == "onboarding"
    assert (
        admin.patch(f"/api/v1/tenants/{acme_id}", json={"status": "suspended"}).status_code == 200
    )
    assert owner.get("/api/v1/auth/me").status_code == 401

    # Only an onboarding partner can be discarded.
    assert admin.delete(f"{API}/{acme_id}").status_code == 409
    assert admin.delete(f"{API}/{draft['id']}").status_code == 204
    assert admin.get(f"{API}/{draft['id']}").status_code == 404


def test_module_access_levels_limit_permissions_and_flow_down(admin: Session) -> None:
    p = _start(admin, "Orbit", "ORBIT")
    _onboard(admin, p["id"], "boss@orbit.example.com", partner_api="full", audit="view")
    done = admin.post(f"{API}/{p['id']}/activate").json()
    orbit = sign_in_new_user(
        admin.client, "boss@orbit.example.com", done["admin_temporary_password"]
    )
    perms = set(orbit.get("/api/v1/auth/me").json()["permissions"])
    assert {"api.credentials.manage", "audit.view", "tenants.manage"} <= perms

    # Down to view-only: the manage permissions stop working, view ones stay.
    r = admin.put(f"{API}/{p['id']}/access", json={"modules": {"partner_api": "view"}})
    assert r.status_code == 200
    lv = {m["key"]: m["level"] for m in r.json()["modules"]}
    assert lv["partner_api"] == "view"
    perms = set(orbit.get("/api/v1/auth/me").json()["permissions"])
    assert "api.credentials.view" in perms and "api.credentials.manage" not in perms

    # Orbit can't give its own partner more than it has.
    sub = _start(orbit, "Orbit Kids", "ORBITK")
    r = orbit.put(f"{API}/{sub['id']}/access", json={"modules": {"partner_api": "full"}})
    assert r.status_code == 422
    r = orbit.put(f"{API}/{sub['id']}/access", json={"modules": {"partner_api": "view"}})
    assert r.status_code == 200
    # Switching it off above switches it off below.
    admin.put(f"{API}/{p['id']}/access", json={"modules": {"partner_api": "off"}})
    lv = {m["key"]: m["level"] for m in admin.get(f"{API}/{sub['id']}").json()["modules"]}
    assert lv["partner_api"] == "off"
    # Orbit can't see or change its own access, nor anything above.
    assert (
        orbit.put(f"{API}/{p['id']}/access", json={"modules": {"audit": "full"}}).status_code == 403
    )


def test_core_modules_and_module_parts_switch_off(admin: Session) -> None:
    p = _start(admin, "Helix", "HELIX")
    _onboard(admin, p["id"], "boss@helix.example.com", partner_api="full")
    done = admin.post(f"{API}/{p['id']}/activate").json()
    helix = sign_in_new_user(
        admin.client, "boss@helix.example.com", done["admin_temporary_password"]
    )
    perms = set(helix.get("/api/v1/auth/me").json()["permissions"])
    assert {"audit.view", "roles.manage", "api.live.approve"} <= perms

    # A core module can be switched off, not just limited.
    r = admin.put(f"{API}/{p['id']}/access", json={"modules": {"audit": "off"}})
    assert r.status_code == 200
    assert {m["key"]: m["level"] for m in r.json()["modules"]}["audit"] == "off"
    assert "audit.view" not in set(helix.get("/api/v1/auth/me").json()["permissions"])

    # Parts of a module switch off on their own; the rest of the module keeps working.
    body = {"modules": {}, "parts": {"iam.roles": False, "partner_api.live": False}}
    r = admin.put(f"{API}/{p['id']}/access", json=body)
    assert r.status_code == 200
    parts = {x["key"]: x["on"] for m in r.json()["modules"] for x in m["parts"]}
    assert parts["iam.roles"] is False and parts["iam.users"] is True
    perms = set(helix.get("/api/v1/auth/me").json()["permissions"])
    assert "roles.manage" not in perms and "users.manage" in perms
    assert "api.live.approve" not in perms and "api.credentials.manage" in perms

    # Below Helix: a new partner starts without what Helix lacks and can't be given it.
    sub = _start(helix, "Helix Kids", "HELIXK")
    lv = {m["key"]: m["level"] for m in sub["modules"]}
    assert lv["audit"] == "off"
    sub_parts = {x["key"]: x for m in sub["modules"] for x in m["parts"]}
    assert not sub_parts["iam.roles"]["on"] and not sub_parts["iam.roles"]["allowed"]
    r = helix.put(f"{API}/{sub['id']}/access", json={"modules": {}, "parts": {"iam.roles": True}})
    assert r.status_code == 422
    r = helix.put(f"{API}/{sub['id']}/access", json={"modules": {"audit": "view"}})
    assert r.status_code == 422

    # Switching a part back on above lets it be switched on below; off above cascades down.
    admin.put(f"{API}/{p['id']}/access", json={"modules": {}, "parts": {"iam.roles": True}})
    r = helix.put(f"{API}/{sub['id']}/access", json={"modules": {}, "parts": {"iam.roles": True}})
    assert r.status_code == 200
    admin.put(f"{API}/{p['id']}/access", json={"modules": {}, "parts": {"iam.roles": False}})
    sub_now = admin.get(f"{API}/{sub['id']}").json()
    assert not {x["key"]: x["on"] for m in sub_now["modules"] for x in m["parts"]}["iam.roles"]


def test_suppliers_and_sim_stock_allocation(admin: Session) -> None:
    sid = _supplier(admin)
    assert _upload(admin, sid, _their_file(1, 10), apply=True).status_code == 200
    # Only active suppliers can be given to a partner.
    assert sid not in {s["id"] for s in _start(admin, "Early", "EARLY")["suppliers"]}
    make_suppliers_active(admin, sid)
    p = _start(admin, "Roamly", "ROAMLY")
    pid = p["id"]
    choices = {s["id"]: s for s in p["suppliers"]}
    assert sid in choices and not choices[sid]["assigned"]

    # Stock can't come from a supplier the partner doesn't have.
    body = {"supplier_id": sid, "form_factor": "esim", "quantity": 4}
    assert admin.post(f"{API}/{pid}/stock/allocate", json=body).status_code == 422
    d = admin.put(f"{API}/{pid}/suppliers", json={"supplier_ids": [sid]}).json()
    assert [s["id"] for s in d["suppliers"] if s["assigned"]] == [sid]
    # A supplier it already has can stay when saving, even once no longer active.
    other = _supplier(admin, name="Other Net", code="OTHERNET", short_name="Other", aliases=[])
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        db.execute(update(Supplier).where(Supplier.id == sid).values(status="suspended"))
        db.commit()
    assert admin.put(f"{API}/{pid}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    assert (
        admin.put(f"{API}/{pid}/suppliers", json={"supplier_ids": [sid, other]}).status_code == 422
    )
    make_suppliers_active(admin, sid)

    pre = admin.post(f"{API}/{pid}/stock/allocate", json=body).json()
    assert (pre["matched"], pre["pool"], pre["applied"]) == (4, 10, False)
    done = admin.post(f"{API}/{pid}/stock/allocate", json=body | {"apply": True}).json()
    assert done["applied"] and done["partner"]["stock"][0]["available"] == 4
    assert done["partner"]["stock"][0]["free_pool"] == 6

    sims = admin.get("/api/v1/inventory/sims", params={"partner_id": pid}).json()
    assert sims["total"] == 4 and sims["items"][0]["partner_name"] == "Roamly"

    # Asking for more than is free says so.
    big = admin.post(f"{API}/{pid}/stock/allocate", json=body | {"quantity": 50}).json()
    assert big["matched"] == 6 and big["problems"]

    # Take 3 back; one given to a customer can't come back.
    first = sims["items"][0]
    admin.post(f"/api/v1/inventory/sims/{first['id']}/status", json={"status": "assigned"})
    r = admin.post(
        f"{API}/{pid}/stock/release", json={"iccids": [first["iccid"]], "apply": True}
    ).json()
    assert r["matched"] == 0 and r["problems"]
    r = admin.post(f"{API}/{pid}/stock/release", json={"quantity": 3, "apply": True}).json()
    assert r["matched"] == 3
    row = r["partner"]["stock"][0]
    assert (row["total"], row["available"], row["in_use"]) == (1, 0, 1)

    # Taking a supplier away from a partner takes it from everything below too.
    acme_id, acme = partner_with_admin(admin, "Acme")
    admin.put(f"{API}/{acme_id}/suppliers", json={"supplier_ids": [sid]})
    kid = _start(acme, "Acme Kid", "ACMEK")
    assert acme.put(f"{API}/{kid['id']}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    admin.put(f"{API}/{acme_id}/suppliers", json={"supplier_ids": []})
    k = admin.get(f"{API}/{kid['id']}").json()
    assert not any(s["assigned"] for s in k["suppliers"])
    # Partners can't allocate platform stock.
    assert acme.post(f"{API}/{kid['id']}/stock/allocate", json=body).status_code == 403


def test_partner_sees_only_its_own_sim_stock(admin: Session) -> None:
    sid = _supplier(admin)
    make_suppliers_active(admin, sid)
    assert _upload(admin, sid, _their_file(1, 10), apply=True, unit_cost="2.00").status_code == 200
    pid, partner = partner_with_admin(admin, "Stockco", modules=["inventory"])
    admin.put(f"{API}/{pid}/suppliers", json={"supplier_ids": [sid]})
    body = {"supplier_id": sid, "form_factor": "esim", "quantity": 3, "apply": True}
    assert admin.post(f"{API}/{pid}/stock/allocate", json=body).status_code == 200

    inv = "/api/v1/inventory"
    assert "inventory.view" in partner.get("/api/v1/auth/me").json()["permissions"]
    menu = partner.get("/api/v1/menu").json()
    assert "/inventory" in {p["route_path"] for m in menu for p in m["pages"]}

    # Only its own 3 SIMs, without what they cost the platform.
    page = partner.get(f"{inv}/sims").json()
    assert page["total"] == 3 and {s["partner_id"] for s in page["items"]} == {pid}
    mine = page["items"][0]
    d = partner.get(f"{inv}/sims/{mine['id']}").json()
    assert d["unit_cost"] is None and d["batch"] is None
    s = partner.get(f"{inv}/summary").json()
    assert s["total"] == 3 and s["in_stock_value"] == {} and s["recent"] == []
    # Who holds the stock: the platform sees every partner and what isn't allocated yet.
    assert [(h["partner_id"], h["by_status"]) for h in s["holdings"]] == [(pid, {"available": 3})]
    whole = admin.get(f"{inv}/summary").json()
    held = {h["partner_id"]: h["by_status"] for h in whole["holdings"] if h["supplier_id"] == sid}
    assert held == {None: {"available": 7}, pid: {"available": 3}}
    assert [p["name"] for p in whole["partners"]] == ["Stockco"]
    o = partner.get(f"{inv}/options").json()
    assert (
        o["scope"] == "partner"
        and not o["can_manage"]
        and [x["id"] for x in o["suppliers"]] == [sid]
    )

    # Everything else stays the platform's.
    other = next(x for x in admin.get(f"{inv}/sims").json()["items"] if x["partner_id"] != pid)
    assert partner.get(f"{inv}/sims/{other['id']}").status_code == 404
    assert partner.get(f"{inv}/sims/by-iccid/{other['iccid']}").status_code == 404
    assert partner.get(f"{inv}/imports").status_code == 403
    assert partner.get(f"{inv}/levels").status_code == 403
    assert (
        partner.post(f"{inv}/sims/{mine['id']}/status", json={"status": "reserved"}).status_code
        == 403
    )
    assert partner.get(f"{inv}/sims/export", params={"include_secrets": True}).status_code == 403
    assert partner.get("/api/v1/suppliers").status_code == 403

    # Switching the SIM stock part off takes it away again.
    admin.put(f"{API}/{pid}/access", json={"modules": {}, "parts": {"inventory.sims": False}})
    assert partner.get(f"{inv}/sims").status_code == 403
