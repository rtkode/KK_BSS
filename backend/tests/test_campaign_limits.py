"""Big campaigns and mail server limits: campaigns wait and go on, nobody is lost or mailed
twice, and the progress says what is going on."""

from __future__ import annotations

import smtplib
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select, text

from app.models import Campaign, CampaignContact
from app.services import campaign_limits as limits
from app.services import campaigns as svc
from tests.conftest import Session
from tests.test_campaigns import API, _approved
from tests.test_mail import Inbox, server_form, setup_platform_mail, smtp  # noqa: F401

QUOTA = b"5.4.5 Daily user sending limit exceeded. For more information on Gmail sending limits"


class Server:
    """A mail server that answers what the test wants."""

    def __init__(self) -> None:
        self.sent: list[str] = []
        self.logins = 0
        self.refuse: Any = None  # (address) -> exception or None

    def __call__(self, conn: Any) -> Server:
        self.logins += 1
        return self

    def send_message(self, msg: Any) -> None:
        to = str(msg["To"]).split("<")[-1].rstrip(">")
        exc = self.refuse(to) if self.refuse else None
        if exc is not None:
            raise exc
        self.sent.append(to)

    def rset(self) -> None: ...
    def quit(self) -> None: ...
    def close(self) -> None: ...


def _people(admin: Session, n: int) -> None:
    app = admin.client.app  # type: ignore[attr-defined]
    me = uuid.UUID(admin.get("/api/v1/auth/me").json()["tenant_id"])
    with app.state.database.session() as db:
        db.add_all(
            CampaignContact(
                tenant_id=me, email=f"p{i:05}@example.com", first_name=f"P{i}", source="import",
                subscribed=True, tags=[], attributes={},
            )
            for i in range(n)
        )  # fmt: skip
        db.commit()


def _started(admin: Session, monkeypatch: Any, rate: int = 60) -> str:
    """A campaign that is sending, with nothing sent yet."""
    monkeypatch.setattr(svc, "send_first", lambda *a: None)
    tpl = _approved(admin)
    r = admin.post(API, json={"name": "Big", "template_id": tpl["id"], "rate_per_minute": rate})
    assert r.status_code == 201, r.text
    cid = str(r.json()["id"])
    r = admin.post(f"{API}/{cid}/schedule", json={})
    assert r.json()["status"] == "sending", r.text
    return cid


def _round(admin: Session, server: Server, minutes: float = 0) -> int:
    app = admin.client.app  # type: ignore[attr-defined]
    now = datetime.now(UTC) + timedelta(minutes=minutes)
    with app.state.database.session() as db:
        return svc.run_due(db, app.state.settings, now=now, smtp_factory=server)


def _running(admin: Session) -> dict[str, Any]:
    rows = admin.get(f"{API}/running").json()
    assert len(rows) == 1, rows
    return dict(rows[0])


def _gmail(admin: Session, user: str = "news@acme.example.com") -> None:
    r = admin.put(
        "/api/v1/mail/settings",
        json=server_form(587, host="smtp.gmail.com", security="starttls", username=user,
                         from_email=user),
    )  # fmt: skip
    assert r.status_code == 200, r.text


def test_what_a_refusal_means() -> None:
    m = limits.meaning
    assert m(smtplib.SMTPDataError(550, QUOTA)) == "limit"
    assert m(smtplib.SMTPSenderRefused(550, QUOTA, "a@b.c")) == "limit"
    assert m(smtplib.SMTPRecipientsRefused({"x": (550, QUOTA)})) == "limit"
    assert (
        m(smtplib.SMTPDataError(454, b"Throttling failure: Daily message quota exceeded."))
        == "limit"
    )
    slow = smtplib.SMTPDataError(454, b"Throttling failure: Maximum sending rate exceeded.")
    assert m(slow) == "busy"
    assert m(smtplib.SMTPDataError(421, b"4.7.0 Try again later, closing connection.")) == "busy"
    assert m(smtplib.SMTPAuthenticationError(454, b"4.7.0 Too many login attempts")) == "busy"
    assert m(smtplib.SMTPAuthenticationError(535, b"5.7.8 BadCredentials")) == "login"
    assert m(smtplib.SMTPRecipientsRefused({"x": (550, b"5.1.1 No such user")})) == "address"
    # One person's full mailbox is about that person, not about our limit.
    assert m(smtplib.SMTPRecipientsRefused({"x": (452, b"4.2.2 over quota")})) == "later"
    assert m(smtplib.SMTPRecipientsRefused({"x": (550, b"5.7.1 Relaying denied")})) == "sender"
    assert m(smtplib.SMTPDataError(554, b"5.7.1 Message rejected as spam")) == "message"
    assert m(TimeoutError()) == m(ConnectionRefusedError()) == "down"


def test_when_a_big_campaign_is_done() -> None:
    now = datetime(2026, 12, 22, 9, tzinfo=UTC)
    free = limits.Room(None, 0)
    assert limits.finish_at(30_000, 1000, free, now) == now + timedelta(minutes=30)
    # 1,500 a day: 1,500 today, the last ones on day 20.
    gmail = limits.Room(1500, 0)
    at = limits.finish_at(30_000, 150, gmail, now)
    assert at == now + timedelta(days=19, minutes=10)
    assert limits.finish_at(1000, 100, gmail, now) == now + timedelta(minutes=10)
    # Today's share is used up: starts when there is room again.
    later = now + timedelta(hours=5)
    full = limits.Room(1500, 1500, "daily_cap", later)
    assert limits.finish_at(1500, 150, full, now) == later + timedelta(minutes=10)


def test_gmail_says_enough_and_nobody_is_lost(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 40)
    cid = _started(admin, monkeypatch)  # 60 a minute: 30 a round
    server = Server()
    server.refuse = lambda to: smtplib.SMTPDataError(550, QUOTA) if len(server.sent) == 12 else None
    assert _round(admin, server) == 12
    p = _running(admin)
    assert (p["sent"], p["failed"], p["queued"]) == (12, 0, 28)
    assert p["waiting"] == "limit" and "5.4.5" in p["waiting_error"] and p["waiting_until"]
    # It rests for an hour, without knocking on the door all the time.
    logins = server.logins
    assert _round(admin, server, 30) == 0 and server.logins == logins
    assert _round(admin, server, 61) == 0 and server.logins == logins + 1  # still full: 2 hours
    assert _round(admin, server, 61 + 119) == 0 and server.logins == logins + 1
    server.refuse = None
    assert _round(admin, server, 61 + 121) == 28  # goes on by itself
    c = admin.get(f"{API}/{cid}").json()
    assert c["status"] == "sent" and c["sent"] == 40 and c["failed"] == 0
    assert len(set(server.sent)) == len(server.sent) == 40
    assert _running(admin)["status"] == "sent"  # stays a while, finished


def test_daily_limit_stops_before_the_server_does(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    cap = admin.get(f"{API}/sending-capacity").json()
    assert cap["kind"] == "workspace" and cap["server_limit"] == 2000
    assert cap["daily_limit"] == cap["automatic"] == 1500 and cap["shared"] is True
    _gmail(admin, "someone@gmail.com")
    cap = admin.get(f"{API}/sending-capacity").json()
    assert cap["kind"] == "gmail" and cap["daily_limit"] == 350

    r = admin.put(f"{API}/mail-settings/daily-limit", json={"daily_limit": 20})
    assert r.status_code == 200 and r.json()["daily_limit"] == 20
    _people(admin, 45)
    cid = _started(admin, monkeypatch)
    server = Server()
    assert _round(admin, server) == 20
    assert _round(admin, server) == 0
    p = _running(admin)
    assert p["waiting"] == "daily_cap" and p["sent"] == p["sent_last_day"] == 20
    assert p["queued"] == 25 and p["failed"] == 0
    until = datetime.fromisoformat(p["waiting_until"])
    assert timedelta(hours=23) < until - datetime.now(UTC) <= timedelta(hours=24)
    assert datetime.fromisoformat(p["finish_at"]) > until + timedelta(hours=23)  # 25 = 2 days
    assert _round(admin, server, 60 * 23) == 0
    # Trying now doesn't get around the daily limit; raising it does, at once.
    assert admin.post(f"{API}/{cid}/try-now").status_code == 200
    assert _round(admin, server) == 0
    admin.put(f"{API}/mail-settings/daily-limit", json={"daily_limit": 100})
    assert _round(admin, server) == 25
    assert admin.get(f"{API}/{cid}").json()["status"] == "sent"


def test_wrong_password_waits_and_try_now(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 3)
    cid = _started(admin, monkeypatch)
    server = Server()

    def refused(conn: Any) -> Server:
        raise smtplib.SMTPAuthenticationError(535, b"5.7.8 Username and Password not accepted")

    assert _round(admin, refused) == 0  # type: ignore[arg-type]
    assert _running(admin)["waiting"] == "login" and _running(admin)["queued"] == 3
    assert _round(admin, server) == 0
    assert admin.post(f"{API}/{cid}/try-now").status_code == 200
    assert _round(admin, server) == 3


def test_bad_addresses_later_and_send_again(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 5)
    cid = _started(admin, monkeypatch)
    server = Server()
    answers = {
        "p00000@example.com": smtplib.SMTPRecipientsRefused({"x": (550, b"5.1.1 No such user")}),
        "p00001@example.com": smtplib.SMTPRecipientsRefused({"x": (451, b"4.3.0 greylisted")}),
        "p00002@example.com": smtplib.SMTPDataError(554, b"5.6.0 no thanks"),
    }
    server.refuse = answers.get
    p = _running(admin)  # before the first one is out
    assert p["waiting"] is None and p["queued"] == 5 and p["finish_at"]
    _round(admin, server)
    p = _running(admin)
    assert (p["sent"], p["failed"], p["queued"]) == (2, 2, 1) and p["status"] == "sending"
    # Only the one put off is left, and the header says when it is tried again.
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        rows = list(db.scalars(select(Campaign).where(Campaign.id == cid)))
        later = svc.progress(db, rows, datetime.now(UTC) + timedelta(minutes=4))[cid]
    assert later.waiting == "retrying" and later.until is not None
    del answers["p00001@example.com"]
    _round(admin, server, 5)
    assert _running(admin)["sent"] == 2
    _round(admin, server, 16)
    assert admin.get(f"{API}/{cid}").json()["status"] == "sent"
    # The refused email can go again, the address that doesn't exist not.
    assert admin.get(f"{API}/{cid}/report").json()["retryable"] == 1
    answers.clear()
    assert admin.post(f"{API}/{cid}/retry-failed").json()["status"] == "sending"
    _round(admin, server)
    c = admin.get(f"{API}/{cid}").json()
    assert c["status"] == "sent" and c["sent"] == 4 and c["failed"] == 1
    assert admin.post(f"{API}/{cid}/retry-failed").status_code == 422


def test_an_email_the_server_never_takes_pauses(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 60)
    cid = _started(admin, monkeypatch, rate=600)
    server = Server()
    server.refuse = lambda to: smtplib.SMTPDataError(554, b"5.7.1 Rejected as spam")
    assert _round(admin, server) == svc.REFUSED_IN_A_ROW
    c = admin.get(f"{API}/{cid}").json()
    assert c["status"] == "paused" and "Rejected as spam" in c["status_note"] and c["queued"] == 35


def test_worker_sends_and_pause_stops_at_once(
    admin: Session,
    smtp: tuple[int, Inbox],  # noqa: F811
    monkeypatch: Any,
) -> None:
    port, inbox = smtp
    setup_platform_mail(admin, port)
    _people(admin, 12)
    cid = _started(admin, monkeypatch, rate=2000)
    app = admin.client.app  # type: ignore[attr-defined]
    monkeypatch.setattr(svc, "TICK_S", 5)
    worker = svc.Worker(app.state, app.state.settings)
    # Another process sending: this one keeps out.
    with svc._only_one(app.state.database) as mine:
        assert mine and worker.tick() == 0
    # Paused by someone in the middle of a round.
    seen = 0
    make = svc._message

    def message(*a: Any) -> Any:
        nonlocal seen
        seen += 1
        if seen == 4:
            assert admin.post(f"{API}/{cid}/pause").status_code == 200
        return make(*a)

    monkeypatch.setattr(svc, "_message", message)
    assert worker.tick() == 4
    c = admin.get(f"{API}/{cid}").json()
    assert c["status"] == "paused" and c["sent"] == 4 and c["queued"] == 8
    admin.post(f"{API}/{cid}/resume")
    assert worker.tick() == 8
    assert admin.get(f"{API}/{cid}").json()["status"] == "sent"
    assert len({m["To"] for m in inbox.messages}) == len(inbox.messages) == 12


def test_a_limit_lowered_while_sending_counts_at_once(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 20)
    cid = _started(admin, monkeypatch, rate=600)
    server = Server()

    def lower(to: str) -> None:
        if len(server.sent) == 3:
            r = admin.put(f"{API}/mail-settings/daily-limit", json={"daily_limit": 5})
            assert r.status_code == 200, r.text

    server.refuse = lower
    assert _round(admin, server) == 5
    assert _round(admin, server) == 0
    p = _running(admin)
    assert p["waiting"] == "daily_cap" and (p["sent"], p["queued"]) == (5, 15)
    assert admin.get(f"{API}/{cid}").json()["status"] == "sending"


def test_another_database_on_the_server_does_not_block(admin: Session) -> None:
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.engine.connect() as other:
        name = {"n": svc.LOCK, "db": "some_other_database"}
        assert other.execute(text("SELECT GET_LOCK(CONCAT(:n, SHA1(:db)), 0)"), name).scalar() == 1
        with svc._only_one(app.state.database) as mine:
            assert mine
            with svc._only_one(app.state.database) as second:
                assert not second


class Slow(Server):
    """Takes a while per email and a few connections at once, like a real server."""

    def __init__(self, room: int, together: int = 0) -> None:
        super().__init__()
        # Emails wait for each other until this many are on their way, however slow the computer.
        self.together, self.all_here = together, threading.Event()
        self.room, self.open, self.busy, self.most = room, 0, 0, 0
        self.lock = threading.Lock()

    def __call__(self, conn: Any) -> Any:
        with self.lock:
            if self.open >= self.room:
                raise smtplib.SMTPConnectError(421, b"4.7.0 Too many concurrent connections")
            self.open += 1
        return super().__call__(conn)

    def send_message(self, msg: Any) -> None:
        with self.lock:
            self.busy += 1
            self.most = max(self.most, self.busy)
            if self.busy >= self.together:
                self.all_here.set()
        # The first email goes alone, to see that the server takes any.
        if self.together and self.sent:
            self.all_here.wait(20)
        time.sleep(0.05)
        with self.lock:
            self.busy -= 1
            super().send_message(msg)


@pytest.mark.parametrize(("room", "most"), [(50, 10), (4, 4)])
def test_emails_go_out_side_by_side(admin: Session, monkeypatch: Any, room: int, most: int) -> None:
    _gmail(admin)
    _people(admin, 60)
    cid = _started(admin, monkeypatch, rate=2000)
    server = Slow(room, together=most)
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get_one(Campaign, cid)
        assert svc.send_batch(db, app.state.settings, c, 60, server, lanes=10) == 60
    assert server.most == most  # as many as the server allows, nobody lost or written to twice
    assert len(set(server.sent)) == len(server.sent) == 60
    p = _running(admin)
    assert (p["sent"], p["failed"], p["waiting"]) == (60, 0, None)


def test_side_by_side_keeps_to_the_daily_limit(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 40)
    admin.put(f"{API}/mail-settings/daily-limit", json={"daily_limit": 23})
    cid = _started(admin, monkeypatch, rate=2000)
    server = Slow(50)
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get_one(Campaign, cid)
        assert svc.send_batch(db, app.state.settings, c, 40, server, lanes=10) == 23
    # The server says "enough" while several are on their way: those out count, the rest wait.
    admin.put(f"{API}/mail-settings/daily-limit", json={"daily_limit": 1000})
    server.refuse = lambda to: smtplib.SMTPDataError(550, QUOTA) if len(server.sent) > 29 else None
    with app.state.database.session() as db:
        c = db.get_one(Campaign, cid)
        assert svc.send_batch(db, app.state.settings, c, 17, server, lanes=10) == 7
    p = _running(admin)
    assert (p["sent"], p["failed"], p["queued"], p["waiting"]) == (30, 0, 10, "limit")


def test_speed_can_change_while_sending(admin: Session, monkeypatch: Any) -> None:
    _gmail(admin)
    _people(admin, 3)
    cid = _started(admin, monkeypatch)
    r = admin.post(f"{API}/{cid}/speed", json={"rate_per_minute": 900})
    assert r.status_code == 200 and r.json()["rate_per_minute"] == 900
    assert _round(admin, Server()) == 3
    assert admin.post(f"{API}/{cid}/speed", json={"rate_per_minute": 100}).status_code == 422


def test_too_many_per_second_only_slows_down(admin: Session, monkeypatch: Any) -> None:
    """Amazon SES answers like this above its rate: nobody is lost and the campaign goes on."""
    _gmail(admin)
    _people(admin, 30)
    cid = _started(admin, monkeypatch, rate=2000)
    server = Slow(50)
    times: list[float] = []

    def rate(to: str) -> Exception | None:
        now = time.monotonic()
        if len([x for x in times if now - x < 1]) >= 14:
            return smtplib.SMTPDataError(454, b"Throttling failure: Maximum sending rate exceeded.")
        times.append(now)
        return None

    server.refuse = rate
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get_one(Campaign, cid)
        assert svc.send_batch(db, app.state.settings, c, 30, server, lanes=10) == 30
    p = _running(admin)
    assert (p["sent"], p["failed"], p["waiting"]) == (30, 0, None)
    assert len(set(server.sent)) == len(server.sent) == 30


def test_a_restart_in_the_middle_loses_nobody(admin: Session, monkeypatch: Any) -> None:
    """The app is updated while a campaign goes out: emails on their way are saved, the rest go
    out afterwards, and nobody gets it twice."""
    _gmail(admin)
    _people(admin, 50)
    cid = _started(admin, monkeypatch, rate=2000)
    server, stop = Slow(50), threading.Event()
    server.refuse = lambda to: stop.set() if len(server.sent) == 20 else None
    app = admin.client.app  # type: ignore[attr-defined]
    with app.state.database.session() as db:
        c = db.get_one(Campaign, cid)
        n = svc.send_batch(db, app.state.settings, c, 50, server, lanes=10, stop=stop)
    assert 20 < n == len(server.sent) < 50 and _running(admin)["sent"] == n
    server.refuse = None
    assert _round(admin, server) == 50 - n
    assert len(set(server.sent)) == len(server.sent) == 50
    assert admin.get(f"{API}/{cid}").json()["status"] == "sent"
