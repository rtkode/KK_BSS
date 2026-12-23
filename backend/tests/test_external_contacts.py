"""External contacts: people from another system loaded per activity category; one email kept
in the category furthest along (then latest activity); campaign contacts tagged for campaigns;
a "replace" load drops people missing from the file."""

from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.models import CampaignContact
from app.services import external_contacts as ext
from tests.conftest import Session
from tests.test_campaigns import API, _enable
from tests.test_network import partner_with_admin

EXT = f"{API}/external"
HEAD = "id,user_id,subscriber_id,last_activity_date,activity_category,created_at,iccid,email\n"


def _csv(*rows: tuple[str, str, str, str | None, str | None]) -> bytes:
    """rows: (email, category, last activity, subscriber id, iccid)"""
    out = [HEAD]
    for i, (email, cat, when, sub, iccid) in enumerate(rows, start=1):
        out.append(
            f'"{i}","u-{i}",{f"{chr(34)}{sub}{chr(34)}" if sub else chr(92) + "N"},"{when}",'
            f'"{cat}","2026-12-21 10:30:05",{iccid or chr(92) + "N"},"{email}"\n'
        )
    return "".join(out).encode()


def _contact(admin: Session, email: str) -> CampaignContact | None:
    with admin.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        c = db.scalar(select(CampaignContact).where(CampaignContact.email == email))
        if c is not None:
            db.expunge(c)
        return c


FILE = _csv(
    ("a@example.com", "registered_but_no_action", "2026-12-20 10:00:00", None, None),
    # Two app accounts: one bought an eSIM (not installed) -> kept as not installed.
    ("b@example.com", "registered_but_no_action", "2026-12-19 10:00:00", None, None),
    ("B@Example.com", "not_installed", "2026-12-01 10:00:00", "s-b", "8997250230001"),
    # Used beats a newer registration.
    ("c@example.com", "Used_but_never_recharged", "2026-09-01 10:00:00", "s-c", "8997250230002"),
    ("c@example.com", "registered_but_no_action", "2026-12-18 10:00:00", None, None),
    # Same step, two windows: the latest activity wins.
    ("d@example.com", "not_installed_60_120_days", "2026-09-10 10:00:00", "s-d1", "89972501"),
    ("d@example.com", "not_installed", "2026-12-10 10:00:00", "s-d2", "89972502"),
    ("e@example.com", "Recharged_60_120_days", "2026-09-01 10:00:00", "s-e", "89972503"),
    ("bad-email", "Recharged", "2026-12-01 10:00:00", None, None),
    ("f@example.com", "something_else", "2026-12-01 10:00:00", None, None),
    ("g@example.com", "registered_but_no_action_120+_days", "2026-06-01 10:00:00", None, None),
)


def test_pick_rules() -> None:
    parsed = ext.read_csv(FILE)
    assert parsed.invalid_count == 2 and len(parsed.rows) == 9
    people = ext.pick(parsed.rows)
    assert {e: p.kept.category.key for e, p in people.items()} == {
        "a@example.com": "registered_but_no_action",
        "b@example.com": "not_installed",
        "c@example.com": "used_but_never_recharged",
        "d@example.com": "not_installed",
        "e@example.com": "recharged_60_120_days",
        "g@example.com": "registered_but_no_action_120+_days",
    }
    assert people["d@example.com"].kept.subscriber_id == "s-d2"
    assert people["d@example.com"].reason == "furthest_latest"
    assert people["c@example.com"].reason == "furthest"


def test_check_load_replace_and_campaign_tags(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    files = {"file": ("promo.csv", FILE, "text/csv")}

    c = acme.post(f"{EXT}/check", files=files)
    assert c.status_code == 200, c.text
    c = c.json()
    assert (c["rows"], c["people"], c["invalid"], c["duplicates"], c["new"]) == (11, 6, 2, 3, 6)
    assert c["people_by"]["not_installed"] == 2
    assert {"categories": ["not_installed", "registered_but_no_action"],
            "kept": "not_installed", "emails": 1} in c["pairs"]  # fmt: skip
    assert acme.get(f"{EXT}/summary").json()["total"] == 0  # nothing saved by a check

    r = acme.post(f"{EXT}/import", files=files, data={"mode": "replace", "consent": "true"})
    assert r.status_code == 200, r.text
    assert r.json()["load"]["added"] == 6

    s = acme.get(f"{EXT}/summary").json()
    assert s["total"] == 6 and s["duplicates"] == 3 and s["gets_emails"] == 6
    assert s["by_category"]["not_installed"] == 2 and len(s["categories"]) == 9

    page = acme.get(EXT, params={"category": "not_installed", "dup": True}).json()
    assert page["total"] == 2
    d = next(x for x in page["items"] if x["email"] == "d@example.com")
    assert d["records"] == 2 and d["seen"][0]["category"] == "not_installed_60_120_days"
    assert acme.get(EXT, params={"category": "registered"}).json()["total"] == 2

    b = _contact(admin, "b@example.com")
    assert b is not None and b.source == "external" and b.subscribed
    assert sorted(b.tags) == ["ext.not_installed", "external"]
    assert b.attributes == {"activity_category": "not_installed", "subscriber_id": "s-b",
                            "iccid": "8997250230001", "last_activity": "2026-12-01"}  # fmt: skip

    # Campaigns find them by tag and by source.
    est = acme.post(f"{API}/estimate", json={"audience": {"tags": ["ext.not_installed"]}})
    assert est.json()["matching"] == 2
    est = acme.post(f"{API}/estimate", json={"audience": {"sources": ["external"]}})
    assert est.json()["matching"] == 6

    dup = acme.get(f"{EXT}/duplicates.csv")
    assert (
        dup.status_code == 200
        and dup.text.count("\n") == 4
        and "Used_but_never_recharged" in dup.text
    )

    # A hand-made contact keeps its own tags; next file moves b to used, drops the others.
    acme.post(f"{API}/contacts", json={"email": "a@example.com", "tags": ["vip"]})
    nxt = _csv(
        ("a@example.com", "not_installed", "2026-12-21 10:00:00", "s-a", "89972509"),
        (
            "b@example.com",
            "Used_but_never_recharged",
            "2026-12-21 09:00:00",
            "s-b",
            "8997250230001",
        ),
    )
    r = acme.post(
        f"{EXT}/import", files={"file": ("next.csv", nxt, "text/csv")}, data={"mode": "replace"}
    )
    assert r.status_code == 200, r.text
    assert (
        r.json()["load"]["added"],
        r.json()["load"]["updated"],
        r.json()["load"]["removed"],
    ) == (0, 2, 4)
    assert sorted(_contact(admin, "b@example.com").tags) == [
        "ext.used_but_never_recharged",
        "external",
    ]  # type: ignore[union-attr]
    assert _contact(admin, "c@example.com") is None  # only ever external, never mailed: gone
    assert acme.get(f"{EXT}/summary").json()["total"] == 2

    # The other system can push JSON rows ("update" keeps the rest).
    rows: list[dict[str, Any]] = [{"email": "h@example.com", "activity_category": "Recharged",
                                   "subid": "s-h", "last_activity_date": "2026-12-20"}]  # fmt: skip
    r = acme.post(f"{EXT}/rows", json={"rows": rows})
    assert r.status_code == 200, r.text
    assert acme.get(f"{EXT}/summary").json()["total"] == 3
    assert _contact(admin, "h@example.com").attributes["subscriber_id"] == "s-h"  # type: ignore[union-attr]

    # Missing columns are refused; clearing removes everyone.
    bad = acme.post(f"{EXT}/check", files={"file": ("x.csv", b"name,phone\nA,1\n", "text/csv")})
    assert bad.status_code == 422
    assert acme.delete(EXT).status_code == 204
    assert acme.get(f"{EXT}/summary").json()["total"] == 0
    a = _contact(admin, "a@example.com")
    assert a is not None and a.tags == ["vip"] and "subscriber_id" not in a.attributes


def test_big_file_in_parts(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    half = len(FILE) // 2
    r = acme.post(f"{EXT}/parts", files={"file": ("blob", FILE[:half], "text/csv")})
    assert r.status_code == 200, r.text
    up = r.json()["upload_id"]
    r = acme.post(f"{EXT}/parts", files={"file": ("blob", FILE[half:], "text/csv")},
                  data={"upload_id": up})  # fmt: skip
    assert r.json()["size"] == len(FILE)
    assert acme.post(f"{EXT}/check", data={"upload_id": up}).json()["people"] == 6
    # Someone else can't use the upload.
    bad = admin.post(f"{EXT}/check", data={"upload_id": up})
    assert bad.status_code == 422
    r = acme.post(f"{EXT}/import", data={"upload_id": up, "file_name": "promo.csv"})
    assert r.status_code == 200 and r.json()["load"]["file_name"] == "promo.csv"
    assert acme.post(f"{EXT}/check", data={"upload_id": up}).status_code == 422  # used up


def test_campaign_audience_sees_external_data(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    r = acme.post(
        f"{EXT}/import", files={"file": ("p.csv", FILE, "text/csv")}, data={"consent": "true"}
    )
    assert r.status_code == 200, r.text
    # Every external tag is offered to campaigns, also to the account above.
    for who in (acme, admin):
        tags = who.get(f"{API}/tags").json()
        assert "external" in tags and "ext.not_installed" in tags
    # The sender's summary covers the accounts below it.
    own = admin.get("/api/v1/auth/me").json()["tenant_id"]
    s = admin.get(f"{EXT}/summary", params={"tenant_id": own, "below": True}).json()
    assert s["total"] == 6
    assert admin.get(f"{EXT}/summary", params={"tenant_id": own}).json()["total"] == 0
    est = admin.post(f"{API}/estimate", json={"audience": {"tags": ["ext.not_installed"]}})
    assert est.json()["matching"] == 2


def test_campaign_on_internal_external_or_both(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    acme.post(
        f"{EXT}/import", files={"file": ("p.csv", FILE, "text/csv")}, data={"consent": "true"}
    )
    for e in ("own1@example.com", "own2@example.com"):
        assert acme.post(f"{API}/contacts", json={"email": e}).status_code == 201

    def n(**aud: Any) -> int:
        r = acme.post(f"{API}/estimate", json={"audience": aud})
        assert r.status_code == 200, r.text
        return int(r.json()["matching"])

    assert (n(), n(contacts="internal"), n(contacts="external")) == (8, 2, 6)
    assert n(contacts="external", tags=["ext.not_installed"]) == 2
    assert n(contacts="internal", tags=["ext.not_installed"]) == 0
    assert acme.post(f"{API}/estimate", json={"audience": {"contacts": "x"}}).status_code == 422


def test_bulk_actions_on_many_contacts_and_delete_external(admin: Session) -> None:
    """Many picked contacts at once are saved (the audit line once overflowed and rolled back),
    and the external system's emails can be deleted by filter, never ones linked to a customer."""
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    acme.post(
        f"{EXT}/import", files={"file": ("p.csv", FILE, "text/csv")}, data={"consent": "true"}
    )
    assert acme.post(f"{API}/contacts", json={"email": "own@example.com"}).status_code == 201
    ids = [
        c["id"] for c in acme.get(f"{API}/contacts", params={"source": "external"}).json()["items"]
    ]
    assert len(ids) == 6

    r = acme.post(f"{API}/contacts/bulk", json={"ids": ids[:4], "action": "tag", "tag": "VIP"})
    assert r.json() == {"changed": 4}
    assert acme.get(f"{API}/contacts", params={"tag": "vip"}).json()["total"] == 4
    assert "vip" in acme.get(f"{API}/tags").json()

    r = acme.post(f"{API}/contacts/bulk", json={"ids": ids[:3], "action": "unsubscribe"})
    assert r.json() == {"changed": 3}
    assert acme.get(f"{API}/contacts", params={"subscribed": "no"}).json()["total"] == 3

    # Check first: counts only, nothing removed.
    r = acme.post(
        f"{API}/contacts/delete-external", params={"check": "true", "tag": "ext.not_installed"}
    )
    assert r.json() == {"count": 2, "kept": 0}
    assert acme.get(f"{API}/contacts", params={"source": "external"}).json()["total"] == 6
    r = acme.post(f"{API}/contacts/delete-external", params={"tag": "ext.not_installed"})
    assert r.json() == {"count": 2, "kept": 0}
    assert acme.get(f"{API}/contacts", params={"source": "external"}).json()["total"] == 4
    assert acme.get(f"{EXT}/summary").json()["total"] == 4

    # A contact linked to a shop customer stays.
    with acme.client.app.state.database.session() as db:  # type: ignore[attr-defined]
        from app.models import Customer

        c = db.scalar(select(CampaignContact).where(CampaignContact.source == "external"))
        assert c is not None
        cust = db.scalar(select(Customer))
        if cust is None:
            return
        c.customer_id = cust.id
        db.commit()
    r = acme.post(f"{API}/contacts/delete-external")
    assert r.json() == {"count": 3, "kept": 1}
    assert acme.get(f"{API}/contacts").json()["total"] == 2


def test_bulk_unsubscribe_leaves_contacts_out_of_campaigns(admin: Session) -> None:
    """Picked contacts, or every contact matching the filters, set to No emails are left out of
    a campaign's audience; tagging by filter works the same way."""
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    acme.post(
        f"{EXT}/import", files={"file": ("p.csv", FILE, "text/csv")}, data={"consent": "true"}
    )

    def est() -> tuple[int, int]:
        r = acme.post(f"{API}/estimate", json={"audience": {}})
        assert r.status_code == 200, r.text
        return r.json()["reachable"], r.json()["not_subscribed"]

    assert est() == (6, 0)
    one = acme.get(f"{API}/contacts").json()["items"][0]["id"]
    r = acme.post(f"{API}/contacts/bulk", json={"ids": [one], "action": "unsubscribe"})
    assert r.json() == {"changed": 1}
    assert est() == (5, 1)

    # Every contact matching a filter (no ids): ext.not_installed has 2 people.
    r = acme.post(
        f"{API}/contacts/bulk",
        json={"match": {"tag": "ext.not_installed"}, "action": "unsubscribe"},
    )
    assert r.status_code == 200, r.text
    n = r.json()["changed"]
    assert n in (1, 2)  # the first one may already be off
    assert est() == (6 - 1 - n, 1 + n)

    r = acme.post(
        f"{API}/contacts/bulk",
        json={"match": {"source": "external"}, "action": "tag", "tag": "Wave1"},
    )
    assert r.json() == {"changed": 6}
    assert acme.get(f"{API}/contacts", params={"tag": "wave1"}).json()["total"] == 6
    assert acme.post(f"{API}/contacts/bulk", json={"action": "tag", "tag": "x"}).status_code in (
        400,
        422,
    )


def test_unsubscribe_or_delete_one_external_contact(admin: Session) -> None:
    """External contacts tab: a row's contact can be set to No emails (stays, even after the
    file is loaded again) or deleted (gone from both lists)."""
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    load = {"files": {"file": ("p.csv", FILE, "text/csv")}, "data": {"consent": "true"}}
    acme.post(f"{EXT}/import", **load)  # type: ignore[arg-type]
    rows = {r["email"]: r for r in acme.get(EXT).json()["items"]}
    a, c = rows["a@example.com"], rows["c@example.com"]

    r = acme.post(f"{API}/contacts/bulk", json={"ids": [a["contact_id"]], "action": "unsubscribe"})
    assert r.json() == {"changed": 1}
    r = acme.post(f"{API}/contacts/bulk", json={"ids": [c["contact_id"]], "action": "delete"})
    assert r.json() == {"changed": 1}

    rows = {r["email"]: r for r in acme.get(EXT).json()["items"]}
    assert rows["a@example.com"]["subscribed"] is False and "c@example.com" not in rows
    assert acme.get(f"{EXT}/summary").json()["total"] == 5

    acme.post(f"{EXT}/import", data={"consent": "true", "mode": "update"}, files=load["files"])  # type: ignore[arg-type]
    rows = {r["email"]: r for r in acme.get(EXT).json()["items"]}
    assert rows["a@example.com"]["subscribed"] is False
