"""Chatbot automation: flow charts of questions and answers that the chatbot follows."""

from __future__ import annotations

from typing import Any

from app.services import service_flow as sf
from tests.conftest import Session
from tests.test_network import partner_with_admin
from tests.test_service import API, _bot, _enable, _last_bot, _say, _start


def _node(nid: str, kind: str, **kw: Any) -> dict[str, Any]:
    return {"id": nid, "type": kind, "x": 0, "y": 0, "text": "", **kw}


def _opt(oid: str, label: str, nxt: str | None) -> dict[str, Any]:
    return {"id": oid, "label": label, "next": nxt}


def test_pick_matches_taps_numbers_yes_no_and_words() -> None:
    yn = [_opt("y", "Yes", "a"), _opt("n", "No", "b")]
    assert sf.pick(yn, "Yes")["id"] == "y"  # type: ignore[index]
    assert sf.pick(yn, "nope, not yet")["id"] == "n"  # type: ignore[index]
    assert sf.pick(yn, "sí claro")["id"] == "y"  # type: ignore[index]
    assert sf.pick(yn, "2")["id"] == "n"  # type: ignore[index]
    menu = [_opt("a", "Buy an eSIM", None), _opt("b", "My eSIM isn't working", None)]
    assert sf.pick(menu, "I want to buy an esim please")["id"] == "a"  # type: ignore[index]
    assert sf.pick(menu, "working")["id"] == "b"  # type: ignore[index]
    assert sf.pick(menu, "what's the weather") is None


def test_clean_nodes_checks_the_chart() -> None:
    nodes = sf.clean_nodes(sf.template("menu"))
    assert sum(1 for n in nodes if n["type"] == "start") == 1
    assert sf.problems(nodes) == []
    # Links to steps that are not there are dropped; a start is required.
    out = sf.clean_nodes([_node("s", "start", next="ghost")])
    assert out[0]["next"] is None
    for bad in (
        [_node("m", "message", text="hi")],
        [_node("s", "start"), _node("q", "question", text="?", options=[])],
        [_node("s", "start"), _node("a", "action", action="link", url="ftp://x")],
    ):
        try:
            sf.clean_nodes(bad)
        except sf.FlowError:
            continue
        raise AssertionError(bad)
    p = sf.problems([_node("s", "start"), _node("m", "message", text="x")])
    assert {x["kind"] for x in p} == {"no_next", "unreached"}


def test_flow_runs_in_the_chat(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme, behaviour={"ai_enabled": False})
    key = bot["public_key"]

    # The Customer Service menu has the page, after Automated answers.
    menu = acme.get("/api/v1/menu").json()
    pages = [p["route_path"] for m in menu if m["label"] == "Customer Service" for p in m["pages"]]
    assert pages[pages.index("/service/answers") + 1] == "/service/flows"

    r = acme.post(f"{API}/flows", json={"name": "Help menu", "template": "menu"})
    assert r.status_code == 201, r.text
    flow = r.json()
    assert flow["steps"] == len(sf.template("menu")) and not flow["is_active"]
    assert flow["problem_list"] == []

    # Switching on needs a way to start it.
    body = {k: flow[k] for k in ("name", "start_on", "triggers", "priority")} | {"is_active": True}
    r = acme.put(f"{API}/flows/{flow['id']}", json=body)
    assert r.status_code == 422
    body |= {"menu_label": "Get help", "triggers": ["not working"], "bot_id": bot["id"]}
    r = acme.put(f"{API}/flows/{flow['id']}", json=body)
    assert r.status_code == 200, r.text

    # The menu button shows under the greeting.
    conv = _start(acme, key)
    assert "Get help" in conv["messages"][0]["quick_replies"]

    st = _say(acme, key, conv, "Get help")
    m = _last_bot(st)
    assert m["body"] == "Hi! What can I help you with?"
    assert m["quick_replies"] == ["Buy an eSIM", "My eSIM isn't working", "Something else"]

    # Not an answer: asked once more; then the bot answers as usual.
    st = _say(acme, key, conv, "hmm")
    assert _last_bot(st)["body"].startswith("Please choose one of the options")
    st = _say(acme, key, conv, "2")
    m = _last_bot(st)
    assert m["body"] == "Have you turned on data roaming for the eSIM?"
    assert m["quick_replies"] == ["Yes", "No"]
    st = _say(acme, key, conv, "no, I haven't")
    m = _last_bot(st)
    assert m["body"].startswith("Go to Settings") and m["body"].endswith("Is it working now?")
    st = _say(acme, key, conv, "yes!")
    assert _last_bot(st)["body"] == "Great! Enjoy your trip. ✈️"

    # Started again by words; the "Something else" answer hands the chat to a person.
    _say(acme, key, conv, "my esim is not working")
    st = _say(acme, key, conv, "Something else")
    assert st["status"] in ("waiting", "bot")

    f = acme.get(f"{API}/flows/{flow['id']}").json()
    assert f["runs"] == 2 and f["finished"] == 2 and f["handoffs"] == 1
    assert f["node_hits"]["menu"] == 2 and f["node_hits"]["menu:menuo2"] == 1
    assert acme.get(f"{API}/flows", params={"bot_id": bot["id"]}).json()[0]["id"] == f["id"]

    # Chatbot automation switched off on the chatbot: no menu button, no flow.
    r = acme.put(
        f"{API}/bots/{bot['id']}", json={"behaviour": {"ai_enabled": False, "use_flows": False}}
    )
    assert r.status_code == 200 and r.json()["behaviour"]["use_flows"] is False
    conv = _start(acme, key)
    assert "Get help" not in conv["messages"][0]["quick_replies"]
    st = _say(acme, key, conv, "Get help")
    assert _last_bot(st)["body"] != "Hi! What can I help you with?"
    assert acme.get(f"{API}/flows/{flow['id']}").json()["runs"] == 2


def test_flow_on_open_links_and_tags(admin: Session) -> None:
    acme_id, acme = partner_with_admin(admin, "Acme")
    _enable(admin, acme_id)
    bot = _bot(acme, behaviour={"ai_enabled": False})
    nodes = [
        _node("s", "start", next="q"),
        _node(
            "q",
            "question",
            text="New here?",
            options=[_opt("q1", "Yes", "t"), _opt("q2", "No", None)],
        ),
        _node("t", "action", action="tag", tag="newbie", next="l"),
        _node(
            "l",
            "action",
            action="link",
            url="https://acme.test/start",
            label="Start here",
            next="e",
        ),
        _node("e", "end", text="Welcome!"),
    ]
    r = acme.post(
        f"{API}/flows",
        json={"name": "Welcome", "start_on": "open", "is_active": True, "nodes": nodes},
    )
    assert r.status_code == 201, r.text
    flow = r.json()

    conv = _start(acme, bot["public_key"])
    assert conv["messages"][0]["quick_replies"] == []
    m = conv["messages"][-1]
    assert m["body"] == "New here?" and m["quick_replies"] == ["Yes", "No"]
    st = _say(acme, bot["public_key"], conv, "yes")
    m = _last_bot(st)
    assert m["body"] == "Welcome!"
    assert m["sources"] == [{"title": "Start here", "url": "https://acme.test/start"}]
    assert "newbie" in acme.get(f"{API}/conversations/{conv['id']}").json()["tags"]

    # A flow another flow goes to can't be deleted until that changes.
    other = acme.post(
        f"{API}/flows",
        json={"name": "Router", "nodes": [_node("s", "start", next="g"),
                                          _node("g", "action", action="flow", flow_id=flow["id"])]},
    )  # fmt: skip
    assert other.status_code == 201, other.text
    # Another account can't see them.
    bolt_id, bolt = partner_with_admin(admin, "Bolt")
    _enable(admin, bolt_id)
    assert bolt.get(f"{API}/flows/{flow['id']}").status_code == 404
    assert bolt.get(f"{API}/flows").json() == []

    assert acme.delete(f"{API}/flows/{flow['id']}").status_code == 422
    assert acme.delete(f"{API}/flows/{other.json()['id']}").status_code == 204
    assert acme.delete(f"{API}/flows/{flow['id']}").status_code == 204
