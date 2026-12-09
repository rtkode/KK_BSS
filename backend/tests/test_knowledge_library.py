"""The standard eSIM help library: every account starts with it, it covers every problem the
chatbot's eSIM help offers, an account can edit, delete and restore it, and questions find the
right article."""

from __future__ import annotations

import uuid

import pytest

from app.models import KnowledgeArticle
from app.services import knowledge_library as lib
from app.services import service_bot as sb
from app.services import support
from app.services.support_assist import written_for
from tests.conftest import Session
from tests.test_network import partner_with_admin

API = "/api/v1/service"


def _articles() -> list[KnowledgeArticle]:
    return [KnowledgeArticle(**r) for r in lib.rows_for(uuid.uuid4())]


def test_library_covers_every_chatbot_choice() -> None:
    keys = [a.key for a in lib.ARTICLES]
    assert len(keys) == len(set(keys))
    rows = _articles()
    for name, kind, _desc, subs, *_ in support.DEFAULT_CATEGORIES:
        assert lib.CATEGORY_NAMES[kind] == name
        assert written_for(rows, name, kind, None), kind
        for sub in subs:
            mine = written_for(rows, name, kind, sub)
            assert mine and all(sub.lower() in [t.lower() for t in a.tags] for a in mine), sub
    for a in rows:
        assert len(a.title) <= 200 and a.category and len(a.category) <= 60
        assert len(a.tags) <= 20 and all(len(t) <= 40 for t in a.tags)
        # The bot answers with one paragraph: each fits the snippet.
        assert all(len(p) <= 700 for p in a.body.split("\n\n")), a.title


@pytest.mark.parametrize(
    ("question", "title"),
    [
        ("how do I set the APN", "APN settings for your eSIM"),
        ("my phone says no service", "No signal or No Service"),
        ("is my phone compatible with esim", "Does my phone support eSIM?"),
        ("I deleted my esim by mistake", "I deleted my eSIM by mistake"),
        ("can I use hotspot tethering with my laptop", "Can I share data with a hotspot?"),
        ("how do I check my phone is carrier locked", "Is my phone unlocked?"),
        (
            "install esim on samsung galaxy",
            "Install your eSIM on Android (Samsung, Pixel and others)",
        ),
        ("never got the QR code email", "I haven't received my QR code"),
        ("passport identity check kyc", "Identity check (KYC): why and how"),
        ("move esim to my new phone", "Move my eSIM to a new phone"),
        ("can I make calls and send sms", "Can I make calls and send texts with my eSIM?"),
        ("how do I top up more data", "Top up or add more data"),
        ("I was charged twice", "I was charged twice"),
    ],
)
def test_questions_find_the_right_article(question: str, title: str) -> None:
    hits = sb.search_knowledge(_articles(), question)
    assert hits and hits[0].article.title == title, [h.article.title for h in hits]
    assert hits[0].score >= 1.2  # high enough for the bot to answer with it


def test_accounts_start_with_the_library_and_can_restore_it(admin: Session) -> None:
    pid, acme = partner_with_admin(admin, "Acme")
    r = admin.put(
        f"/api/v1/partners/{pid}/access", json={"modules": {"support": "full", "service": "full"}}
    )
    assert r.status_code == 200, r.text

    kb = acme.get(f"{API}/knowledge").json()
    assert len(kb) == len(lib.ARTICLES)
    assert {a["category"] for a in kb} == set(lib.CATEGORY_NAMES.values())
    assert all(a["source"] == "library" and a["published"] for a in kb)

    by_title = {a["title"]: a for a in kb}
    apn, signal = by_title["APN settings for your eSIM"], by_title["No signal or No Service"]
    edited = {k: apn[k] for k in ("title", "category", "tags", "published")}
    r = acme.put(f"{API}/knowledge/{apn['id']}", json={**edited, "body": "Our APN is kk.net."})
    assert r.status_code == 200 and r.json()["source"] == "manual"
    assert acme.delete(f"{API}/knowledge/{signal['id']}").status_code == 204

    # Restoring puts back the deleted one and leaves the edited one alone.
    r = acme.post(f"{API}/knowledge/from-library", json={})
    assert r.status_code == 200 and r.json()["count"] == 1
    kb = acme.get(f"{API}/knowledge").json()
    assert len(kb) == len(lib.ARTICLES)
    assert next(a for a in kb if a["id"] == apn["id"])["body"] == "Our APN is kk.net."
    assert acme.post(f"{API}/knowledge/from-library", json={}).json()["count"] == 0

    # A new chatbot doesn't add a second copy.
    assert acme.post(f"{API}/bots", json={"name": "Help"}).status_code == 201
    assert len(acme.get(f"{API}/knowledge").json()) == len(lib.ARTICLES)
