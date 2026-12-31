"""View-only module access: a partner whose modules are set to "view" can open them but change
nothing. Every write in the admin API needs a right that a view-only module doesn't give, and
the signed-in person is told which rights their account only has to look at."""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator
from typing import Any

from fastapi import FastAPI
from fastapi.routing import APIRoute

from app.core import catalog
from tests.conftest import Session
from tests.test_network import API, partner_with_admin

PARTNERS = f"{API}/partners"
WRITES = {"POST", "PUT", "PATCH", "DELETE"}

# POSTs that only read: a preview, a quote or a test search, sent as POST for their body.
READ_ONLY_POSTS = {
    f"{API}/campaigns/estimate",
    f"{API}/campaigns/segments/preview",
    f"{API}/campaigns/templates/preview",
    f"{API}/engagement/journeys/{{key}}/preview",
    f"{API}/partners/{{tenant_id}}/invoices/preview",
    f"{API}/promotions/preview",
    f"{API}/promotions/quote",
    f"{API}/service/knowledge/try",
    f"{API}/storefronts/{{tenant_id}}/preview",
}


def _routes(app: FastAPI) -> Iterator[tuple[str, APIRoute]]:
    """Every API route with its full path (routers are included lazily in newer FastAPI)."""

    def walk(routes: list[Any], prefix: str) -> Iterator[tuple[str, APIRoute]]:
        for r in routes:
            if isinstance(r, APIRoute):
                yield prefix + r.path, r
            elif hasattr(r, "original_router"):
                ctx = getattr(r, "include_context", None)
                yield from walk(r.original_router.routes, prefix + getattr(ctx, "prefix", ""))

    yield from walk(list(app.routes), "")


def _required(route: APIRoute) -> list[str]:
    """The permissions a route's `require` / `require_any` dependencies ask for."""
    out: list[str] = []

    def walk(dep: Any) -> None:
        fn = dep.call
        if getattr(fn, "__name__", "") == "checker" and getattr(fn, "__closure__", None):
            for cell in fn.__closure__:
                v = cell.cell_contents
                if isinstance(v, str):
                    out.append(v)
                elif isinstance(v, tuple):
                    out.extend(x for x in v if isinstance(x, str))
        for d in dep.dependencies:
            walk(d)

    walk(route.dependant)
    return out


def _admin_writes(app: FastAPI) -> list[tuple[str, str, list[str]]]:
    out = []
    for path, r in _routes(app):
        if not path.startswith(f"{API}/"):
            continue
        for method in sorted((r.methods or set()) & WRITES):
            perms = _required(r)
            if perms and not (method == "POST" and path in READ_ONLY_POSTS):
                out.append((method, path, perms))
    return out


def _view_only_everywhere(admin: Session, pid: str) -> None:
    mods = admin.get(f"{PARTNERS}/{pid}").json()["modules"]
    full = {m["key"]: m["ceiling"] for m in mods if m["available"]}
    assert admin.put(f"{PARTNERS}/{pid}/access", json={"modules": full}).status_code == 200
    view = {k: ("view" if v != "off" else "off") for k, v in full.items()}
    r = admin.put(f"{PARTNERS}/{pid}/access", json={"modules": view})
    assert r.status_code == 200, r.text


def test_every_admin_write_needs_a_right_beyond_view(admin: Session) -> None:
    """A write guarded only by a *.view right would stay open to a view-only partner."""
    app = admin.client.app
    assert isinstance(app, FastAPI)
    writes = _admin_writes(app)
    assert len(writes) > 200  # the walk found the routers
    loose = [(m, p, perms) for m, p, perms in writes if all(x.endswith(".view") for x in perms)]
    assert loose == []


def test_view_only_partner_is_refused_every_write(admin: Session) -> None:
    pid, partner = partner_with_admin(admin, "Acme")
    _view_only_everywhere(admin, pid)

    me = partner.get(f"{API}/auth/me").json()
    held = set(me["permissions"])
    assert held and all(p.endswith(".view") for p in held), held
    # The screens learn which rights the account only has to look at.
    view_only = set(me["view_only_permissions"])
    assert {"service.manage", "service.agent", "tickets.work", "catalogue.manage"} <= view_only
    assert not view_only & held

    app = admin.client.app
    assert isinstance(app, FastAPI)
    open_writes = []
    for method, path, _perms in _admin_writes(app):
        url = re.sub(r"\{[^}]+\}", str(uuid.uuid4()), path)
        r = partner.client.request(method, url, headers=partner.headers(), json={})
        if r.status_code != 403:
            open_writes.append((method, path, r.status_code))
    assert open_writes == []


def test_chatbot_view_only_shows_and_refuses(admin: Session) -> None:
    """The reported case: Customer Service (chatbots) set to view only for a partner."""
    pid, partner = partner_with_admin(admin, "Acme")
    assert (
        admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"service": "full"}}).status_code
        == 200
    )
    bot = partner.post(f"{API}/service/bots", json={"name": "Acme Help"})
    assert bot.status_code == 201, bot.text
    bot_id = bot.json()["id"]
    flow = partner.post(f"{API}/service/flows", json={"name": "Welcome"})
    assert flow.status_code == 201, flow.text

    assert (
        admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"service": "view"}}).status_code
        == 200
    )
    me = partner.get(f"{API}/auth/me").json()
    service = {p for p in me["permissions"] if p.split(".")[0] in ("service", "tickets")}
    assert service == {"service.view", "tickets.view"}
    assert {"service.manage", "service.agent", "tickets.work"} <= set(me["view_only_permissions"])

    # It can still look...
    assert partner.get(f"{API}/service/bots/{bot_id}").status_code == 200
    assert partner.get(f"{API}/service/flows").status_code == 200
    # ...but not change anything.
    calls = [
        ("PUT", f"/service/bots/{bot_id}", {"name": "Changed"}),
        ("POST", f"/service/bots/{bot_id}/duplicate", None),
        ("DELETE", f"/service/bots/{bot_id}", None),
        ("POST", "/service/bots", {"name": "Another"}),
        ("PUT", f"/service/flows/{flow.json()['id']}", {"name": "Changed"}),
        ("POST", "/service/knowledge", {"title": "Hi", "body": "There"}),
        ("POST", "/service/answers", {"name": "Hi"}),
        ("PUT", "/service/ai", {"api_key": "sk-ant-x"}),
        ("POST", f"/service/conversations/{uuid.uuid4()}/summarize", None),
        ("POST", "/support/tickets", {"email": "a@example.com", "body": "Help me"}),
    ]
    for method, path, body in calls:
        r = partner.client.request(method, API + path, headers=partner.headers(), json=body)
        assert r.status_code == 403, (method, path, r.status_code, r.text)
    assert partner.get(f"{API}/service/bots/{bot_id}").json()["name"] == "Acme Help"

    # Full again: the same person can change it, and nothing is left view only.
    assert (
        admin.put(f"{PARTNERS}/{pid}/access", json={"modules": {"service": "full"}}).status_code
        == 200
    )
    assert partner.put(f"{API}/service/bots/{bot_id}", json={"name": "Changed"}).status_code == 200
    assert not {"service.manage"} & set(
        partner.get(f"{API}/auth/me").json()["view_only_permissions"]
    )


def test_platform_users_have_nothing_view_only(admin: Session) -> None:
    assert admin.get(f"{API}/auth/me").json()["view_only_permissions"] == []
    assert catalog.PLATFORM_ONLY_PERMISSIONS  # never listed for a partner either
