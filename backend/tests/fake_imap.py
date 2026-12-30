"""A small IMAP mailbox on this computer, for tests: nothing leaves it."""

from __future__ import annotations

import re
import socketserver
import threading
from collections.abc import Iterator
from contextlib import contextmanager


class Mailbox:
    def __init__(self, user: str, password: str) -> None:
        self.user, self.password = user, password
        self.validity = 7
        self.mails: dict[int, bytes] = {}
        self.port = 0
        self.log: list[str] = []  # every command, passwords left out

    def add(self, raw: bytes | str) -> int:
        data = raw.encode() if isinstance(raw, str) else raw
        uid = max(self.mails, default=100) + 1
        self.mails[uid] = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
        return uid


class _Handler(socketserver.StreamRequestHandler):
    def say(self, line: str) -> None:
        self.wfile.write(line.encode() + b"\r\n")

    def handle(self) -> None:
        box: Mailbox = self.server.box  # type: ignore[attr-defined]
        self.say("* OK ready")
        while line := self.rfile.readline().decode().rstrip("\r\n"):
            tag, _, rest = line.partition(" ")
            cmd = rest.split(" ")[0].upper()
            box.log.append(cmd if cmd == "LOGIN" else rest)
            if cmd == "CAPABILITY":
                self.say("* CAPABILITY IMAP4rev1")
            elif cmd == "LOGIN":
                if rest.split(" ", 1)[1].replace('"', "") != f"{box.user} {box.password}":
                    self.say(f"{tag} NO [AUTHENTICATIONFAILED] Invalid credentials")
                    continue
            elif cmd in ("EXAMINE", "SELECT"):
                self.say(f"* {len(box.mails)} EXISTS")
                self.say(f"* OK [UIDVALIDITY {box.validity}] ok")
            elif cmd == "UID" and "SEARCH" in rest:
                uids = sorted(box.mails)
                if m := re.search(r"UID (\d+):\*", rest[4:]):
                    # Like real servers: the newest one always comes along.
                    uids = [u for u in uids if u >= int(m.group(1))] or uids[-1:]
                self.say("* SEARCH " + " ".join(map(str, uids)))
            elif cmd == "UID":
                self.fetch(box, rest)
            elif cmd == "LOGOUT":
                self.say("* BYE")
                self.say(f"{tag} OK")
                return
            self.say(f"{tag} OK done")

    def fetch(self, box: Mailbox, rest: str) -> None:
        wanted = rest.split(" ")[2]
        head = "HEADER.FIELDS" in rest
        for n, uid in enumerate(sorted(box.mails), 1):
            if str(uid) not in wanted.split(","):
                continue
            data = box.mails[uid]
            name = "BODY[]<0>"
            if head:
                data = data.split(b"\r\n\r\n", 1)[0] + b"\r\n\r\n"
                name = "BODY[HEADER.FIELDS (FROM CONTENT-TYPE X-FAILED-RECIPIENTS)]"
            elif m := re.search(r"<0\.(\d+)>", rest):
                data = data[: int(m.group(1))]
            self.wfile.write(f"* {n} FETCH (UID {uid} {name} {{{len(data)}}}\r\n".encode())
            self.wfile.write(data + b")\r\n")


@contextmanager
def fake_imap(user: str, password: str) -> Iterator[Mailbox]:
    box = Mailbox(user, password)
    with socketserver.ThreadingTCPServer(("127.0.0.1", 0), _Handler) as server:
        server.daemon_threads = True
        server.box = box  # type: ignore[attr-defined]
        box.port = server.server_address[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield box
        finally:
            server.shutdown()


GMAIL = """From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>
To: news@kkbss.example.com
Subject: Delivery Status Notification (Failure)
Auto-Submitted: auto-replied
MIME-Version: 1.0
Content-Type: multipart/report; boundary="b1"; report-type=delivery-status

--b1
Content-Type: text/plain; charset="UTF-8"

** Address not found **

--b1
Content-Type: message/delivery-status

Reporting-MTA: dns; googlemail.com
Arrival-Date: Wed, 30 Dec 2026 01:00:00 -0800 (PST)

Final-Recipient: rfc822; {to}
Action: {action}
Status: {status}
Diagnostic-Code: smtp; {said}

--b1
Content-Type: message/rfc822

{original}

--b1--
"""


def report(
    original: str,
    to: str,
    said: str = "550-5.1.1 The email account that you tried to reach does not exist.",
    status: str = "5.1.1",
    action: str = "failed",
) -> str:
    """A delivery report the way Gmail writes it, about the returned email `original`."""
    return GMAIL.format(to=to, said=said, status=status, action=action, original=original)
