"""Campaign emails that come back: read from a mailbox on this computer, matched to the person and
the campaign, left out of later campaigns. No real address or mail server is involved."""

from __future__ import annotations

import imaplib
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

from app.services import campaign_bounces as cb
from tests.conftest import Session
from tests.fake_imap import Mailbox, fake_imap, report
from tests.test_campaigns import API, _approved, _customer, _enable, _run
from tests.test_mail import Inbox, setup_platform_mail, smtp  # noqa: F401
from tests.test_network import partner_with_admin

BOX = f"{API}/mail-settings/bounces"
USER, PASSWORD = "news@kkbss.example.com", "imap-secret-1"


@pytest.fixture
def mailbox(monkeypatch: pytest.MonkeyPatch) -> Iterator[Mailbox]:
    with fake_imap(USER, PASSWORD) as box:
        monkeypatch.setattr(
            cb, "open_imap", lambda b: imaplib.IMAP4(b.host, box.port, timeout=cb.TIMEOUT)
        )
        yield box


def _form(**extra: Any) -> dict[str, Any]:
    return {
        "reading": True,
        "same_login": False,
        "host": "127.0.0.1",
        "port": 993,
        "username": USER,
        "password": PASSWORD,
        **extra,
    }


def _send(s: Session, admin: Session, template: dict[str, Any], name: str) -> str:
    camp = s.post(API, json={"name": name, "template_id": template["id"]}).json()
    r = s.post(f"{API}/{camp['id']}/schedule", json={})
    assert r.status_code == 200, r.text
    _run(admin)
    return str(camp["id"])


def _contacts(s: Session, **q: str) -> dict[str, dict[str, Any]]:
    return {c["email"]: c for c in s.get(f"{API}/contacts", params=q).json()["items"]}


def _me(admin: Session) -> str:
    return str(admin.get("/api/v1/auth/me").json()["tenant_id"])


def test_bounces_are_marked_and_left_out(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
    mailbox: Mailbox,
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    me = _me(admin)
    for name in ("ana", "fake", "full", "slow"):
        _customer(admin, me, f"{name}@example.com", True)
    tpl = _approved(admin)
    cid = _send(admin, admin, tpl, "First")

    rep = admin.get(f"{API}/{cid}/report").json()
    assert rep["campaign"]["sent"] == 4 and rep["bounce_reading"] is False

    def came_back(to: str, **kw: str) -> None:
        mailbox.add(report(inbox.to(to)[-1].as_string(), to, **kw))

    # The mailbox also has ordinary mail, never opened.
    mailbox.add("From: Eva <eva@example.com>\nSubject: Hello\n\nPrivate words\n")
    came_back("fake@example.com")
    came_back("full@example.com", said="552-5.2.2 The recipient's inbox is out of storage space.")
    came_back("slow@example.com", said="421 4.4.2 timed out", status="4.4.2", action="delayed")

    r = admin.put(BOX, json=_form())
    assert r.status_code == 200, r.text
    assert r.json()["reading"] and r.json()["password_set"] and PASSWORD not in r.text
    r = admin.post(f"{BOX}/check")
    assert r.json() == {"ok": True, "error": None, "new": 2}

    rep = admin.get(f"{API}/{cid}/report").json()
    assert (rep["campaign"]["sent"], rep["campaign"]["bounced"]) == (2, 2)
    assert rep["delivery_rate"] == 50.0 and rep["bounce_reading"] is True
    assert rep["bounces"] == {"no_address": 1, "full": 1}
    rows = admin.get(f"{API}/{cid}/recipients", params={"status": "bounced"}).json()["items"]
    assert {x["email"]: x["bounce_kind"] for x in rows} == {
        "fake@example.com": "no_address",
        "full@example.com": "full",
    }
    assert "does not exist" in next(x["error"] for x in rows if x["bounce_kind"] == "no_address")

    # Only the address that doesn't exist is left out from now on; a full mailbox isn't.
    assert set(_contacts(admin, subscribed="bounced")) == {"fake@example.com"}
    assert "fake@example.com" not in _contacts(admin, subscribed="yes")
    est = admin.post(f"{API}/estimate", json={"audience": {}}).json()
    assert (est["reachable"], est["bounced"]) == (3, 1)
    before = len(inbox.to("fake@example.com"))
    second = _send(admin, admin, tpl, "Second")
    assert admin.get(f"{API}/{second}/report").json()["campaign"]["total"] == 3
    assert len(inbox.to("fake@example.com")) == before
    assert len(inbox.to("full@example.com")) == 2

    # Looking again finds nothing new, and nothing in the mailbox was opened for writing.
    mailbox.log.clear()
    assert admin.post(f"{BOX}/check").json()["new"] == 0
    assert not any("BODY.PEEK[]" in x for x in mailbox.log)
    assert any(x.startswith("EXAMINE") for x in mailbox.log)
    assert not any(x.startswith(("SELECT", "STORE", "UID STORE", "EXPUNGE")) for x in mailbox.log)
    assert admin.get(BOX).json()["found"] == 2

    # The address works after all: it gets emails again.
    contact = _contacts(admin, subscribed="bounced")["fake@example.com"]
    d = admin.get(f"{API}/contacts/{contact['id']}").json()
    assert d["bounce_kind"] == "no_address"
    assert {m["status"] for m in d["mails"]} == {"bounced"}
    r = admin.post(f"{API}/contacts/{contact['id']}/clear-bounce")
    assert r.status_code == 200 and r.json()["bounced_at"] is None
    assert admin.post(f"{API}/estimate", json={"audience": {}}).json()["reachable"] == 4


def test_only_mail_that_was_ours_counts(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
    mailbox: Mailbox,
) -> None:
    """Partners send through the platform's server, so their bounces arrive there. A made-up
    report, or one a partner's own mailbox gets about somebody else's campaign, does nothing."""
    port, inbox = smtp
    setup_platform_mail(admin, port)
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    _customer(admin, acme_id, "gone@example.com", True)
    _customer(admin, acme_id, "ana@example.com", True)
    _customer(admin, _me(admin), "top@example.com", True)
    cid = _send(acme, admin, _approved(acme, admin), "Partner sale")
    returned = inbox.to("gone@example.com")[-1].as_string()
    top = _send(admin, admin, _approved(admin), "Platform sale")

    # The partner can't read the mailbox of the account above.
    out = acme.get(BOX).json()
    assert out["mailbox"] == "above" and out["reading"] is False
    assert acme.put(BOX, json=_form()).status_code == 422

    mailbox.add(report(returned, "gone@example.com"))
    forged = "From: news@kkbss.example.com\nTo: ana@example.com\nSubject: x\n\nhi"
    mailbox.add(report(forged, "ana@example.com"))
    wrong = forged.replace(
        "Subject", f"List-Unsubscribe: <https://x/api/v1/c/u/{'a' * 32}>\nSubject"
    )
    mailbox.add(report(wrong, "ana@example.com"))
    assert admin.put(BOX, json=_form()).status_code == 200
    assert admin.post(f"{BOX}/check").json()["new"] == 1
    assert acme.get(f"{API}/{cid}/report").json()["campaign"]["bounced"] == 1
    assert acme.get(BOX).json()["reading"] is True
    assert set(_contacts(acme, subscribed="bounced")) == {"gone@example.com"}

    # A mailbox of the partner's own could never touch somebody else's campaign.
    app = admin.client.app  # type: ignore[attr-defined]
    raw = report(inbox.to("top@example.com")[-1].as_string(), "top@example.com").encode()
    with app.state.database.session() as db:
        assert cb.apply(db, uuid.UUID(acme_id), cb.parse(raw)) == 0
    assert admin.get(f"{API}/{top}/report").json()["campaign"]["bounced"] == 0


def test_settings_keep_the_password_safe(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
    mailbox: Mailbox,
) -> None:
    assert admin.get(BOX).json()["mailbox"] == "none"
    assert admin.put(BOX, json=_form()).status_code == 422
    setup_platform_mail(admin, smtp[0])
    # The test server's login isn't a mailbox at a known provider: it needs its own.
    assert admin.get(BOX).json()["same_login_host"] is None
    assert admin.put(BOX, json={"same_login": True}).status_code == 422
    assert admin.post(f"{BOX}/test", json=_form()).json()["ok"] is True
    r = admin.post(f"{BOX}/test", json=_form(password="wrong-one"))
    assert r.json()["ok"] is False and "refused the user name" in r.json()["error"]
    assert "wrong-one" not in r.text
    assert admin.get(BOX).json()["reading"] is False  # testing saves nothing

    assert admin.put(BOX, json=_form()).status_code == 200
    # The saved password is reused for the same mailbox only, never sent to another server.
    assert admin.post(f"{BOX}/test", json=_form(password=None)).json()["ok"] is True
    for change in ({"host": "evil.example.com"}, {"username": "other@example.com"}):
        r = admin.put(BOX, json=_form(password=None, **change))
        assert r.status_code == 422 and "password again" in r.text

    # A password changed at the provider: the page says so, and the next rounds wait.
    mailbox.password = "changed"
    r = admin.post(f"{BOX}/check").json()
    assert r["ok"] is False and admin.get(BOX).json()["last_error"] == r["error"]
    app = admin.client.app  # type: ignore[attr-defined]
    worker = cb.Worker(app.state, app.state.settings)
    mailbox.log.clear()
    assert worker.tick() == 0 and mailbox.log == []

    r = admin.put(BOX, json={"reading": False})
    assert r.status_code == 200 and r.json()["reading"] is False
    assert admin.post(f"{BOX}/check").json()["ok"] is False


def test_reading_starts_over_when_the_mailbox_is_renumbered(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
    mailbox: Mailbox,
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    _customer(admin, _me(admin), "fake@example.com", True)
    cid = _send(admin, admin, _approved(admin), "One")
    assert admin.put(BOX, json=_form()).status_code == 200
    for _ in range(5):
        mailbox.add("From: Eva <eva@example.com>\nSubject: Hello\n\nhi\n")
    app = admin.client.app  # type: ignore[attr-defined]
    worker = cb.Worker(app.state, app.state.settings)
    assert worker.tick() == 0
    mailbox.mails, mailbox.validity = {}, 8
    mailbox.mails[1] = report(
        inbox.to("fake@example.com")[-1].as_string(), "fake@example.com"
    ).encode()
    assert worker.tick() == 1
    assert admin.get(f"{API}/{cid}/report").json()["campaign"]["bounced"] == 1


@pytest.mark.parametrize(
    ("status", "said", "kind"),
    [
        ("5.1.1", "550-5.1.1 The email account you tried to reach does not exist.", "no_address"),
        ("5.0.0", "550 No such user here", "no_address"),
        ("5.4.1", "550 5.4.1 Recipient address rejected: Access denied.", "no_address"),
        ("4.0.0", "DNS Error: DNS type 'mx' lookup of nope.example responded with code NXDOMAIN "
                  "Domain name not found: nope.example", "no_domain"),
        ("5.2.1", "550-5.2.1 The email account that you tried to reach is inactive.", "disabled"),
        ("5.2.2", "552-5.2.2 The recipient's inbox is out of storage space", "full"),
        ("5.0.0", "550-5.7.26 Unauthenticated email is not accepted: DMARC policy", "blocked"),
        ("5.7.1", "550 5.7.1 Message rejected as spam by Content Filtering.", "blocked"),
        ("4.4.1", "The recipient server did not accept our requests to connect. 10.4.3.2 timed out",
         "gave_up"),
        ("5.0.0", "554 transaction failed", "other"),
    ],
)  # fmt: skip
def test_reasons(status: str, said: str, kind: str) -> None:
    assert cb.why(status, said) == kind


def test_reports_in_words_only() -> None:
    """Exim: no machine-readable part, the returned email pasted below."""
    token = "Ab_-" * 8
    raw = f"""From: Mail Delivery System <Mailer-Daemon@mx.example.com>
To: news@kkbss.example.com
X-Failed-Recipients: fake@example.com
Content-Type: text/plain; charset=us-ascii

A message that you sent could not be delivered. This is a permanent error.

  fake@example.com
    host mx.example.com [192.0.2.1]
    SMTP error from remote mail server after RCPT TO:<fake@example.com>:
    550 5.1.1 User unknown

------ This is a copy of the message, including all the headers. ------

From: News <news@kkbss.example.com>
To: fake@example.com
Subject: Your mailbox is full of spam? Not with us
List-Unsubscribe: <https://app.example.com/api/v1/c/u/{token}>

Hi
"""
    [b] = cb.parse(raw.encode())
    assert (b.email, b.token, b.kind) == ("fake@example.com", token, "no_address")
    assert b.said == "550 5.1.1 User unknown"
    # An out-of-office reply that quotes the email is no bounce.
    reply = raw.replace("X-Failed-Recipients: fake@example.com\n", "").split("A message that")[0]
    assert cb.parse(f"{reply}I am away.\n\n/api/v1/c/u/{token}\n".encode()) == []


def test_sending_login_is_only_used_at_the_same_provider() -> None:
    assert cb.imap_host("smtp.gmail.com") == "imap.gmail.com"
    assert cb.imap_host("smtp.zoho.example") == "imap.zoho.example"
    assert cb.imap_host("email-smtp.eu-west-1.amazonaws.example") is None
