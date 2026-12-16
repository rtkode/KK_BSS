"""Campaigns: contacts (master data), the account tree, templates and their approval, sending
now and on schedule, opens, clicks, unsubscribing and the results. A local SMTP server stands
in for the real mail server."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select

from app.models import Campaign, Customer, CustomerService
from app.services import campaigns as svc
from tests.conftest import Session
from tests.test_mail import Inbox, html_part, setup_platform_mail, smtp, text_part  # noqa: F401
from tests.test_network import make_tenant, partner_with_admin

API = "/api/v1/campaigns"
MODS = {"support": "full", "notifications": "full"}


def design(**hero: Any) -> dict[str, Any]:
    return {
        "settings": {"button_color": "#E11D48"},
        "blocks": [
            {"id": "h", "type": "header", "props": {"text": "Acme Mobile"}},
            {
                "id": "b",
                "type": "hero",
                "props": {
                    "title": "Hi {{first_name|traveller}}, 20% off Europe",
                    "subtitle": "Ends Sunday",
                    "button_label": "Get the deal",
                    "button_url": "https://shop.example.com/europe?src=mail",
                    **hero,
                },
            },
            {
                "id": "t",
                "type": "text",
                "props": {
                    "text": "**Fast** data in 40 countries. [See plans](https://shop.example.com/plans)"
                },
            },
            {"id": "o", "type": "offer", "props": {"title": "Your code", "code": "EURO20"}},
            {
                "id": "s",
                "type": "social",
                "props": {"links": [{"network": "instagram", "url": "https://instagram.com/acme"}]},
            },
        ],
    }


def _enable(admin: Session, pid: str) -> None:
    r = admin.put(f"/api/v1/partners/{pid}/access", json={"modules": MODS})
    assert r.status_code == 200, r.text


def _customer(
    admin: Session, tenant_id: str, email: str, opt_in: bool, live: bool = False, **extra: Any
) -> str:
    database = admin.client.app.state.database  # type: ignore[attr-defined]
    with database.session() as db:
        c = Customer(
            id=str(uuid.uuid4()),
            tenant_id=uuid.UUID(tenant_id),
            email=email,
            marketing_opt_in=opt_in,
            extra={},
            **extra,
        )
        db.add(c)
        db.flush()
        if live:
            db.add(
                CustomerService(
                    id=str(uuid.uuid4()),
                    tenant_id=c.tenant_id,
                    customer_id=c.id,
                    plan_name="Europe 10 GB",
                    status="active",
                    countries=[],
                )
            )
        db.commit()
        return c.id


def _approved(s: Session, approver: Session | None = None, **params: Any) -> dict[str, Any]:
    r = s.post(
        f"{API}/templates",
        params=params,
        json={
            "name": "Europe sale",
            "category": "offer",
            "subject": "{{first_name|Hello}}, 20% off",
            "preheader": "Only this week",
            "design": design(),
        },
    )
    assert r.status_code == 201, r.text
    t = r.json()
    assert t["status"] == "draft" and "first_name" in t["tags_used"]
    r = s.post(f"{API}/templates/{t['id']}/submit")
    assert r.status_code == 200 and r.json()["status"] == "pending", r.text
    r = (approver or s).post(f"{API}/templates/{t['id']}/review", json={"decision": "approve"})
    assert r.status_code == 200 and r.json()["status"] == "approved", r.text
    return dict(r.json())


def _run(admin: Session, minutes: int = 0) -> int:
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        n = svc.run_due(db, app.state.settings, now=datetime.now(UTC) + timedelta(minutes=minutes))
        db.commit()
        return n


def test_contacts_follow_the_tree_and_shop_consent(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    sub = make_tenant(acme, "Acme North")["tenant"]["id"]
    globex_id, _ = partner_with_admin(admin, "Globex")
    _enable(admin, globex_id)
    _customer(
        admin, acme_id, "ana@example.com", True, live=True, first_name="Ana", country_iso2="ES"
    )
    _customer(admin, acme_id, "bob@example.com", False)
    _customer(admin, sub, "cleo@example.com", True)
    _customer(admin, globex_id, "dan@example.com", True)

    # Shop customers come in by themselves; consent and "live customer" come from the shop.
    page = acme.get(f"{API}/contacts").json()
    rows = {c["email"]: c for c in page["items"]}
    assert set(rows) == {"ana@example.com", "bob@example.com", "cleo@example.com"}
    assert rows["ana@example.com"]["subscribed"] and rows["ana@example.com"]["is_active"]
    assert rows["ana@example.com"]["customer_state"] == "active"
    assert rows["bob@example.com"]["customer_state"] == "none"  # an account, no plan bought
    assert not rows["bob@example.com"]["subscribed"] and not rows["bob@example.com"]["is_active"]
    assert rows["cleo@example.com"]["tenant_name"] == "Acme North"
    assert page["total"] == 3 and page["subscribed"] == 2 and page["active"] == 1
    assert page["never"] == 2 and page["expired"] == 0
    # The platform sees everyone; a partner never sees another partner's contacts.
    assert admin.get(f"{API}/contacts").json()["total"] == 4
    dan = admin.get(f"{API}/contacts", params={"q": "dan@"}).json()["items"][0]
    assert acme.get(f"{API}/contacts/{dan['id']}").status_code == 404
    assert acme.get(f"{API}/contacts", params={"tenant_id": globex_id}).status_code == 404
    # Filters.
    assert acme.get(f"{API}/contacts", params={"subscribed": "no"}).json()["total"] == 1
    assert acme.get(f"{API}/contacts", params={"state": "active"}).json()["total"] == 1
    assert acme.get(f"{API}/contacts", params={"tenant_id": sub}).json()["total"] == 1

    # Add by hand and import.
    r = acme.post(
        f"{API}/contacts",
        json={
            "email": "Eve@Example.com",
            "first_name": "Eve",
            "tags": ["VIP", " vip "],
            "country": "fr",
        },
    )
    assert r.status_code == 201, r.text
    assert r.json()["email"] == "eve@example.com" and r.json()["tags"] == ["vip"]
    # The same email again fills in the contact instead of adding it twice.
    r = acme.post(f"{API}/contacts", json={"email": "eve@example.com", "last_name": "Ray"})
    assert r.status_code == 201 and r.json()["merged"] and r.json()["id"] == r.json()["id"]
    assert r.json()["first_name"] == "Eve" and r.json()["last_name"] == "Ray"
    r = acme.post(
        f"{API}/contacts/import",
        json={
            "consent": True,
            "tags": ["fair-2026"],
            "rows": [
                {
                    "email": "fay@example.com",
                    "first_name": "Fay",
                    "country": "Spain",
                    "tags": "vip;b2b",
                },
                {"email": "not-an-email"},
                {"email": "eve@example.com", "last_name": "Stone"},
                {"email": "gus@example.com", "subscribed": "no"},
            ],
        },
    )
    assert r.status_code == 200, r.text
    assert (r.json()["added"], r.json()["updated"], len(r.json()["invalid"])) == (2, 1, 1)
    fay = acme.get(f"{API}/contacts", params={"q": "fay@"}).json()["items"][0]
    assert (
        fay["country"] == "ES"
        and fay["subscribed"]
        and set(fay["tags"]) == {"vip", "b2b", "fair-2026"}
    )
    gus = acme.get(f"{API}/contacts", params={"q": "gus@"}).json()["items"][0]
    assert not gus["subscribed"]
    assert "vip" in acme.get(f"{API}/tags").json()
    assert acme.get(f"{API}/contacts", params={"tag": "vip"}).json()["total"] == 2
    csv_text = acme.get(f"{API}/contacts/export.csv").text
    assert "fay@example.com" in csv_text and "dan@example.com" not in csv_text

    # Shop customers can't be deleted (they'd come back); others can.
    ana = rows["ana@example.com"]
    assert acme.delete(f"{API}/contacts/{ana['id']}").status_code == 422
    assert acme.delete(f"{API}/contacts/{gus['id']}").status_code == 204

    # Unsubscribing by hand clears the shop customer's consent too, and is remembered.
    r = acme.post(
        f"{API}/contacts/{ana['id']}/subscription",
        json={"subscribed": False, "reason": "asked by phone"},
    )
    assert r.status_code == 200 and not r.json()["subscribed"], r.text
    assert r.json()["unsubscribed_from"] == ["Acme"]
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        assert (
            db.scalar(select(Customer.marketing_opt_in).where(Customer.email == "ana@example.com"))
            is False
        )
    assert acme.get(f"{API}/unsubscribes").json()[0]["email"] == "ana@example.com"
    r = acme.post(f"{API}/contacts/bulk", json={"ids": [fay["id"]], "action": "tag", "tag": "Gold"})
    assert r.json()["changed"] == 1

    accounts = {a["name"]: a for a in acme.get(f"{API}/accounts").json()}
    assert set(accounts) == {"Acme", "Acme North"} and accounts["Acme"]["own"]


def test_templates_approval_sharing_and_preview(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    r = acme.post(f"{API}/templates", json={"name": "Empty", "design": {"blocks": []}})
    t = r.json()
    assert t["problems"]
    # Can't send an empty design or one without a subject for approval.
    assert acme.post(f"{API}/templates/{t['id']}/submit").status_code == 422
    bad = acme.put(
        f"{API}/templates/{t['id']}",
        json={"design": {"blocks": [{"id": "x", "type": "nope", "props": {}}]}},
    )
    assert bad.status_code == 422

    tpl = _approved(acme)
    assert tpl["history"][-1]["action"] == "approved"
    # Rejecting needs a reason; a change after approval sends it back to draft, new version.
    r = acme.put(f"{API}/templates/{tpl['id']}", json={"subject": "New subject"})
    assert r.json()["status"] == "draft" and r.json()["version"] == 2
    acme.post(f"{API}/templates/{tpl['id']}/submit")
    assert (
        acme.post(f"{API}/templates/{tpl['id']}/review", json={"decision": "reject"}).status_code
        == 422
    )
    r = acme.post(
        f"{API}/templates/{tpl['id']}/review", json={"decision": "reject", "note": "Logo too small"}
    )
    assert r.json()["status"] == "rejected" and r.json()["review_note"] == "Logo too small"

    # Partners without the approval part wait for the platform to approve.
    r = admin.put(
        f"/api/v1/partners/{acme_id}/access",
        json={"modules": MODS, "parts": {"notifications.approve": False}},
    )
    assert r.status_code == 200, r.text
    r = acme.post(f"{API}/templates/{tpl['id']}/submit")
    assert r.json()["status"] == "pending" and not r.json()["can_approve"]
    assert (
        acme.post(f"{API}/templates/{tpl['id']}/review", json={"decision": "approve"}).status_code
        == 403
    )
    pending = admin.get(f"{API}/templates", params={"status": "pending"}).json()["items"]
    assert [p["id"] for p in pending] == [tpl["id"]]
    r = admin.post(f"{API}/templates/{tpl['id']}/review", json={"decision": "approve"})
    assert r.json()["status"] == "approved" and r.json()["reviewed_by"] == "admin@example.com"

    # The platform shares a template; partners see it in the library and can copy it.
    plat = _approved(admin)
    assert acme.get(f"{API}/templates").json()["library"] == []
    assert (
        admin.post(f"{API}/templates/{plat['id']}/share", json={"shared": True}).status_code == 200
    )
    lib = acme.get(f"{API}/templates").json()["library"]
    assert [x["id"] for x in lib] == [plat["id"]] and not lib[0]["can_edit"]
    assert acme.put(f"{API}/templates/{plat['id']}", json={"name": "x"}).status_code == 404
    r = acme.post(f"{API}/templates", json={"name": "My copy", "copy_from": plat["id"]})
    assert r.status_code == 201 and r.json()["status"] == "draft" and r.json()["blocks"] == 5

    # Preview: the real email, with sample values and the unsubscribe link.
    r = acme.post(f"{API}/templates/preview", json={"design": design(), "subject": "Hi"})
    assert r.status_code == 200, r.text
    page = r.json()["html"]
    assert "Hi Alex, 20% off Europe" in page and "EURO20" in page and "Unsubscribe" in page
    assert (
        "<script"
        not in acme.post(
            f"{API}/templates/preview",
            json={
                "design": {
                    "blocks": [
                        {
                            "id": "h",
                            "type": "html",
                            "props": {"html": "<p onclick='x()'>Hi</p><script>bad()</script>"},
                        },
                    ]
                }
            },
        ).json()["html"]
    )


def test_campaign_send_track_unsubscribe(admin: Session, smtp: tuple[int, Inbox]) -> None:  # noqa: F811
    port, inbox = smtp
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    sub = make_tenant(acme, "Acme North")["tenant"]["id"]
    _customer(admin, acme_id, "ana@example.com", True, live=True, first_name="Ana")
    _customer(admin, acme_id, "bob@example.com", False)
    _customer(admin, sub, "cleo@example.com", True)
    tpl = _approved(acme)

    draft = acme.post(
        f"{API}/templates", json={"name": "Not approved", "subject": "x", "design": design()}
    ).json()
    # A partner can't aim a campaign at accounts outside its own tree.
    globex_id, _ = partner_with_admin(admin, "Globex")
    r = acme.post(
        API, json={"name": "Bad", "template_id": tpl["id"], "audience": {"tenant_ids": [globex_id]}}
    )
    assert r.status_code == 422

    r = acme.post(API, json={"name": "Europe sale", "template_id": draft["id"]})
    camp = r.json()
    assert r.status_code == 201 and camp["estimate"]["reachable"] == 2
    assert camp["estimate"]["not_subscribed"] == 1
    # Only approved templates go out, and only with a mail server.
    assert acme.post(f"{API}/{camp['id']}/schedule", json={}).status_code == 422
    acme.put(f"{API}/{camp['id']}", json={"template_id": tpl["id"]})
    r = acme.post(f"{API}/{camp['id']}/schedule", json={})
    assert r.status_code == 422 and "mail server" in r.text
    setup_platform_mail(admin, port)

    # Send now.
    r = acme.post(f"{API}/{camp['id']}/schedule", json={})
    assert r.status_code == 200, r.text
    assert r.json()["total"] == 2
    _run(admin)
    camp = acme.get(f"{API}/{camp['id']}").json()
    assert camp["status"] == "sent" and camp["sent"] == 2, camp
    assert {m["To"].split("<")[-1].rstrip(">") for m in inbox.messages} == {
        "ana@example.com",
        "cleo@example.com",
    }
    msg = inbox.to("ana@example.com")[0]
    assert msg["Subject"] == "Ana, 20% off"
    assert msg["List-Unsubscribe-Post"] == "List-Unsubscribe=One-Click"
    body = html_part(msg)
    assert "Hi Ana, 20% off Europe" in body and "shop.example.com" not in body  # links tracked
    assert "Fast" in text_part(msg)
    cleo_body = html_part(inbox.to("cleo@example.com")[0])
    assert "Hi traveller, 20% off Europe" in cleo_body  # fallback for an empty first name

    # Opens and clicks.
    open_url = re.search(r'src="[^"]*(/api/v1/c/o/[^"]+\.gif)"', body).group(1)  # type: ignore[union-attr]
    assert admin.client.get(open_url).headers["content-type"] == "image/gif"
    admin.client.get(open_url)
    link = re.search(r'href="[^"]*(/api/v1/c/c/[^"]+/0)"', body).group(1)  # type: ignore[union-attr]
    r = admin.client.get(link, follow_redirects=False)
    assert (
        r.status_code == 302 and r.headers["location"] == "https://shop.example.com/europe?src=mail"
    )
    assert admin.client.get(link.replace("/0", "/99"), follow_redirects=False).status_code == 404
    view = re.search(r'href="[^"]*(/api/v1/c/v/[^"]+)"', body).group(1)  # type: ignore[union-attr]
    assert "Hi Ana" in admin.client.get(view).text

    rep = acme.get(f"{API}/{camp['id']}/report").json()
    assert rep["campaign"]["opened"] == 1 and rep["opens"] == 2 and rep["campaign"]["clicked"] == 1
    assert rep["open_rate"] == 50.0 and rep["delivery_rate"] == 100.0
    assert rep["links"][0]["url"] == "https://shop.example.com/europe?src=mail"
    assert {a["tenant_name"] for a in rep["accounts"]} == {"Acme", "Acme North"}
    assert (
        acme.get(f"{API}/{camp['id']}/recipients", params={"status": "opened"}).json()["total"] == 1
    )

    # Unsubscribe: the page asks first; the button (or the mail app's one-click) does it.
    unsub = re.search(r'href="[^"]*(/api/v1/c/u/[^"]+)"', body).group(1)  # type: ignore[union-attr]
    assert "Stop receiving" in admin.client.get(unsub).text
    r = admin.client.post(unsub, data={"reason": "Too many"})
    assert "unsubscribed" in r.text
    ana = acme.get(f"{API}/contacts", params={"q": "ana@"}).json()["items"][0]
    assert not ana["subscribed"] and ana["emails_sent"] == 1 and ana["emails_opened"] == 1
    assert acme.get(f"{API}/{camp['id']}/report").json()["campaign"]["unsubscribed"] == 1
    cleo_unsub = re.search(r'(/api/v1/c/u/[^"]+)"', cleo_body).group(1)  # type: ignore[union-attr]
    r = admin.client.post(cleo_unsub, data={"List-Unsubscribe": "One-Click"})
    assert r.status_code == 200

    # A second campaign skips both (unsubscribed from Acme), so nobody can be emailed.
    r = acme.post(f"{API}/{camp['id']}/duplicate")
    again = r.json()
    assert again["estimate"]["reachable"] == 0
    # Subscribing again from the page works.
    r = admin.client.post(f"{unsub}/again")
    assert "Welcome back" in r.text
    assert acme.post(f"{API}/estimate", json={"audience": {}}).json()["reachable"] == 1

    ov = acme.get(f"{API}/overview").json()
    assert ov["totals"]["mails_sent"] == 2 and ov["totals"]["opened"] == 1
    assert ov["recent"][0]["id"] == camp["id"]
    # The platform sees the partner's campaign; another partner doesn't.
    assert any(c["id"] == camp["id"] for c in admin.get(API).json())


def test_scheduled_campaign_pause_resume_and_audience(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    for i in range(6):
        _customer(
            admin,
            acme_id,
            f"p{i}@example.com",
            True,
            live=i < 2,
            country_iso2="ES" if i % 2 else "FR",
        )
    tpl = _approved(acme)
    acme.post(
        f"{API}/contacts/import",
        json={
            "consent": True,
            "rows": [{"email": "vip@example.com", "tags": "vip", "country": "ES"}],
        },
    )
    est = acme.post(f"{API}/estimate", json={"audience": {"countries": ["ES"]}}).json()
    assert est["reachable"] == 4
    est = acme.post(f"{API}/estimate", json={"audience": {"status": "active"}}).json()
    assert est["reachable"] == 2  # the two live shop customers; the import never bought
    est = acme.post(f"{API}/estimate", json={"audience": {"status": "inactive"}}).json()
    assert est["reachable"] == 5
    est = acme.post(f"{API}/estimate", json={"audience": {"tags": ["vip"]}}).json()
    assert est["reachable"] == 1
    est = acme.post(f"{API}/estimate", json={"audience": {"exclude_tags": ["vip"]}}).json()
    assert est["reachable"] == 6

    r = acme.post(
        API,
        json={
            "name": "Spain",
            "template_id": tpl["id"],
            "rate_per_minute": 10,
            "audience": {"exclude_tags": ["nobody"]},
        },
    )
    cid = r.json()["id"]
    when = (datetime.now(UTC) + timedelta(hours=2)).isoformat()
    assert (
        acme.post(f"{API}/{cid}/schedule", json={"send_at": "2026-12-25T10:00:00"}).status_code
        == 422
    )
    r = acme.post(f"{API}/{cid}/schedule", json={"send_at": when, "timezone": "Europe/Madrid"})
    assert r.json()["status"] == "scheduled", r.text
    assert acme.put(f"{API}/{cid}", json={"name": "Spain sale"}).json()["name"] == "Spain sale"
    _run(admin)
    assert acme.get(f"{API}/{cid}").json()["status"] == "scheduled"
    _run(admin, minutes=121)  # its time has come: starts, first batch (10/min: 5 a round)
    c = acme.get(f"{API}/{cid}").json()
    assert c["status"] == "sending" and c["total"] == 7 and c["sent"] == 5 and c["queued"] == 2
    assert acme.post(f"{API}/{cid}/pause").json()["status"] == "paused"
    _run(admin)  # paused: nothing goes out
    assert acme.get(f"{API}/{cid}").json()["sent"] == 5
    assert acme.post(f"{API}/{cid}/resume").json()["status"] == "sending"
    _run(admin)
    c = acme.get(f"{API}/{cid}").json()
    assert c["status"] == "sent" and c["sent"] == 7
    assert len([m for m in inbox.messages if m["X-Campaign-Id"] == cid]) == 7
    assert acme.delete(f"{API}/{cid}").status_code == 422  # sent campaigns stay

    # Cancelling a scheduled one; deleting a draft.
    r = acme.post(API, json={"name": "Later", "template_id": tpl["id"]})
    later = r.json()["id"]
    acme.post(f"{API}/{later}/schedule", json={"send_at": when})
    assert acme.post(f"{API}/{later}/cancel").json()["status"] == "cancelled"
    r = acme.post(API, json={"name": "Draft"})
    assert acme.delete(f"{API}/{r.json()['id']}").status_code == 204


def test_campaign_rights(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    # Module off: nothing.
    assert acme.get(f"{API}/contacts").status_code == 403
    _enable(admin, acme_id)
    assert acme.get(f"{API}/contacts").status_code == 200
    r = admin.put(
        f"/api/v1/partners/{acme_id}/access",
        json={"modules": {"support": "full", "notifications": "view"}},
    )
    assert r.status_code == 200, r.text
    assert acme.get(f"{API}/templates").status_code == 200
    assert acme.post(f"{API}/templates", json={"name": "x"}).status_code == 403
    assert acme.post(f"{API}/contacts", json={"email": "a@example.com"}).status_code == 403
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        assert db.scalar(select(Campaign.id)) is None


def test_library_keeps_one_contact_per_email_through_the_customer_life(admin: Session) -> None:
    """Imported first, then they buy, then the plan ends: always the same contact, whose
    customer status follows the shop, and campaigns can pick people by that status."""
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    r = acme.post(
        f"{API}/contacts/import",
        json={
            "consent": True,
            "rows": [
                {
                    "email": "Rajiv@Example.com",
                    "first_name": "Rajiv",
                    "attributes": {"city": "Pune"},
                },
                {"email": "lea@example.com"},
            ],
        },
    )
    assert r.status_code == 200 and r.json()["added"] == 2, r.text

    def contact() -> dict[str, Any]:
        items = acme.get(f"{API}/contacts", params={"q": "rajiv@"}).json()["items"]
        assert len(items) == 1
        return dict(items[0])

    c = contact()
    assert c["customer_state"] == "none" and not c["is_active"] and c["customer_id"] is None
    assert acme.get(f"{API}/contacts", params={"state": "none"}).json()["total"] == 2

    # They buy a plan in the shop: same contact, now linked, active, details filled in.
    cust = _customer(
        admin, acme_id, "rajiv@example.com", False, live=True, last_name="Tomer", phone="+34600"
    )
    c2 = contact()
    assert c2["id"] == c["id"] and c2["customer_id"] == cust and c2["source"] == "import"
    assert c2["customer_state"] == "active" and c2["is_active"]
    assert (c2["first_name"], c2["last_name"], c2["phone"]) == ("Rajiv", "Tomer", "+34600")
    assert c2["subscribed"]  # their consent from the import stays
    page = acme.get(f"{API}/contacts").json()
    assert page["total"] == 2 and page["active"] == 1 and page["never"] == 1

    # The plan ends: still a customer, no longer active.
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        for s in db.scalars(select(CustomerService).where(CustomerService.customer_id == cust)):
            s.status = "expired"
            s.ended_at = datetime(2026, 11, 30, tzinfo=UTC)
        db.commit()
    c3 = contact()
    assert c3["customer_state"] == "expired" and not c3["is_active"]
    assert c3["plan_ended_at"].startswith("2026-11-30")
    assert acme.get(f"{API}/contacts", params={"state": "expired"}).json()["total"] == 1
    assert acme.get(f"{API}/contacts", params={"state": "inactive"}).json()["total"] == 2

    # Campaigns can go only to people whose plan ended, or only to those who never bought.
    est = lambda **a: acme.post(f"{API}/estimate", json={"audience": a}).json()  # noqa: E731
    assert est(customer=["expired"])["reachable"] == 1
    assert est(customer=["none"])["reachable"] == 1
    assert est(customer=["active"])["reachable"] == 0
    assert est(customer=["none", "expired"])["reachable"] == 2


def test_import_splits_full_names_and_takes_big_files(admin: Session) -> None:
    from app.modules.campaigns.router import split_name

    assert split_name("Ana María  García", "first_rest") == ("Ana", "María García")
    assert split_name("Ana María García", "rest_last") == ("Ana María", "García")
    assert split_name("Tomer, Rajiv", "first_rest") == ("Rajiv", "Tomer")
    assert split_name("Cher", "rest_last") == ("Cher", None)
    assert split_name("  ", "first_rest") == (None, None)

    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    rows: list[dict[str, Any]] = [
        {"email": f"p{i}@example.com", "full_name": f"Person Number{i}"} for i in range(25_000)
    ]
    rows[0] = {"email": "rajiv@example.com", "full_name": "Rajiv Kumar Tomer"}
    rows[1] = {"email": "kept@example.com", "full_name": "Ignored Name", "first_name": "Kept"}
    rows[2] = {"email": "bad-email", "full_name": "Nobody"}
    r = acme.post(
        f"{API}/contacts/import",
        json={"rows": rows, "consent": True, "name_split": "rest_last", "first_row": 2},
    )
    assert r.status_code == 200, r.text
    assert r.json()["added"] == 24_999 and r.json()["invalid"] == ["Row 4: bad-email"]
    c = acme.get(f"{API}/contacts", params={"q": "rajiv@"}).json()["items"][0]
    assert (c["first_name"], c["last_name"]) == ("Rajiv Kumar", "Tomer")
    k = acme.get(f"{API}/contacts", params={"q": "kept@"}).json()["items"][0]
    assert (k["first_name"], k["last_name"]) == ("Kept", None)


def test_marketing_roles_give_only_the_marketing_section(admin: Session) -> None:
    from tests.conftest import sign_in_new_user

    pid, acme = partner_with_admin(admin, "Acme")
    _enable(admin, pid)

    def user(boss: Session, tenant_id: str | None, email: str, key: str) -> Session:
        params = {"tenant_id": tenant_id} if tenant_id else {}
        roles = boss.get("/api/v1/roles", params=params).json()
        role = next(r for r in roles if r["key"] == key)
        assert role["grantable"], role
        body: dict[str, Any] = {
            "email": email,
            "full_name": "Mia Marketing",
            "role_ids": [role["id"]],
        }
        if tenant_id:
            body["tenant_id"] = tenant_id
        r = boss.post("/api/v1/users", json=body)
        assert r.status_code == 201, r.text
        return sign_in_new_user(boss.client, email, r.json()["temporary_password"])

    # A partner's marketing person: the Marketing pages and nothing else.
    mia = user(acme, pid, "mia@acme.example.com", "marketing_user")
    pages = {p["route_path"] for m in mia.get("/api/v1/menu").json() for p in m["pages"]}
    assert pages - {"/settings"} and all(
        p.startswith(("/campaigns", "/marketing")) for p in pages - {"/settings"}
    ), pages
    assert mia.get(f"{API}/contacts").status_code == 200
    assert mia.get("/api/v1/customers").status_code == 403
    assert mia.get("/api/v1/users").status_code == 403

    # The platform can make one too; the manager role also approves templates.
    boss = user(admin, None, "lea@platform.example.com", "marketing_manager")
    perms = set(boss.get("/api/v1/auth/me").json()["permissions"])
    assert perms == {
        "campaigns.view",
        "campaigns.contacts",
        "campaigns.manage",
        "campaigns.approve",
    }
