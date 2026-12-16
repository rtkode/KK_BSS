"""Partner rate cards: built from supplier costs with margins, one active card per partner,
required before a partner goes live, costs that follow suppliers, import / export, and costs
that never leak above an account."""

from __future__ import annotations

import io
from datetime import date
from typing import Any

from openpyxl import load_workbook

from tests.conftest import Session, make_suppliers_active
from tests.test_network import make_tenant, partner_with_admin
from tests.test_partners import _onboard, _start
from tests.test_supplier_rates import LIVE, _supplier
from tests.test_supplier_rates import _upload as _supplier_upload

API = "/api/v1/partners"
SUP = "/api/v1/suppliers"
TODAY = date.today()

COSTS = (
    "Country Name,Network,MCCMNC,Data/MB Rate,Per SMS Rate,Voice Call Per Min Rate,"
    "Voice MT Per Min Rate\n"
    "United States,,,0.0050,0.0010,0.0200,0.0150\n"
    "United Kingdom,,,0.0040,0.0008,,\n"
    "Germany,Vodafone,26202,0.0030,,,\n"
)


def _priced_supplier(admin: Session, content: str = COSTS, **changes: Any) -> str:
    sid = _supplier(admin, **changes)
    _publish(admin, sid, content)
    make_suppliers_active(admin, sid)
    return sid


def _publish(admin: Session, sid: str, content: str, **form: Any) -> None:
    done = _supplier_upload(admin, sid, content, apply=True, currency="USD",
                            effective_from=TODAY.isoformat(), **form).json()  # fmt: skip
    for card in done["created"]:
        r = admin.post(f"{SUP}/{sid}/rate-cards/{card['id']}/publish", json=LIVE)
        assert r.status_code == 200, r.text


def _partner(admin: Session, sid: str, name: str = "Nova Mobile", code: str = "NOVA") -> str:
    p = _start(admin, name, code)
    _onboard(admin, p["id"], f"boss@{code.lower()}.example.com", rate_card=False)
    r = admin.put(f"{API}/{p['id']}/suppliers", json={"supplier_ids": [sid]})
    assert r.status_code == 200, r.text
    return str(p["id"])


def _lines(card: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {ln["country_iso2"] + (":" + ln["network"] if ln["network"] else ""): ln
            for ln in card["lines"]}  # fmt: skip


def _create(s: Session, pid: str, **body: Any) -> dict[str, Any]:
    r = s.post(f"{API}/{pid}/rate-cards", json=body)
    assert r.status_code == 201, r.text
    return dict(r.json())


def _save(s: Session, pid: str, card: dict[str, Any], **changes: Any) -> Any:
    lines = [{"country_iso2": ln["country_iso2"], "network": ln["network"],
              "mccmnc": ln["mccmnc"], "sell": ln["sell"], "rules": ln["rules"]}
             for ln in card["lines"]]  # fmt: skip
    body = {"name": card["name"], "notes": card["notes"], "lines": lines, **changes}
    return s.put(f"{API}/{pid}/rate-cards/{card['id']}", json=body)


def test_card_from_supplier_with_margins_gates_activation(admin: Session) -> None:
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)

    d = admin.get(f"{API}/{pid}").json()
    assert {c["key"]: c["ok"] for c in d["checklist"]}["rate_card"] is False
    r = admin.post(f"{API}/{pid}/activate")
    assert r.status_code == 422 and "rate_card" in r.text
    assert admin.post(f"{API}/{pid}/steps/rates").status_code == 422
    listed = {i["id"]: i for i in admin.get(API).json()["items"]}
    assert listed[pid]["rate_card"] is None
    assert admin.get(API).json()["kpis"]["no_rate_card"] == 1

    src = admin.get(f"{API}/{pid}/rate-cards").json()
    assert src["source"] == "suppliers" and src["cards"] == [] and src["can_manage"]
    assert [(s["id"], s["lines"], s["countries"], s["currency"]) for s in src["suppliers"]] == [
        (sid, 3, 3, "USD")
    ]

    # 20 % on cost for data and SMS only, rounded to 4 decimals.
    margin = {"kind": "pct", "value": 20, "round": 4}
    card = _create(admin, pid, name="Launch", supplier_ids=[sid], margin=margin,
                   rates=["data_per_mb", "sms"])  # fmt: skip
    assert (card["status"], card["version"], card["currency"], card["source"]) == (
        "draft", 1, "USD", "suppliers",
    )  # fmt: skip
    lines = _lines(card)
    us = lines["US"]
    assert us["cost"] == {"data_per_mb": 0.005, "sms": 0.001, "voice_mo": 0.02, "voice_mt": 0.015}
    assert us["sell"] == {"data_per_mb": 0.006, "sms": 0.0012, "voice_mo": None, "voice_mt": None}
    assert us["rules"]["data_per_mb"] == {"kind": "pct", "value": 20.0, "round": 4}
    assert lines["DE:Vodafone"]["mccmnc"] == "26202"
    assert lines["DE:Vodafone"]["sell"]["data_per_mb"] == 0.0036
    # Rounding only ever moves a price to the nearest 0.0001 (UK SMS 0.00096 -> 0.0010).
    assert round(card["health"]["min_markup"], 6) == 20 and card["health"]["below_cost"] == 0
    assert _lines(card)["GB"]["sell"]["sms"] == 0.001

    # A fixed amount on voice, and the UK data price typed in under cost.
    us["sell"]["voice_mo"], us["rules"]["voice_mo"] = 0.025, {"kind": "amount", "value": 0.005}
    lines["GB"]["sell"]["data_per_mb"], lines["GB"]["rules"] = 0.0035, {}
    r = _save(admin, pid, card)
    assert r.status_code == 200, r.text
    card = r.json()
    assert card["health"]["below_cost"] == 1 and _lines(card)["GB"]["rules"] == {}

    # The browser can't change costs: they come from the supplier every time.
    tampered = _lines(card)
    tampered["US"]["cost"]["data_per_mb"] = 0.0001
    assert _lines(_save(admin, pid, card).json())["US"]["cost"]["data_per_mb"] == 0.005

    # Selling below cost has to be confirmed.
    r = admin.post(f"{API}/{pid}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 409 and "below_cost:1" in r.text
    r = admin.post(f"{API}/{pid}/rate-cards/{card['id']}/activate",
                   json={"accept_below_cost": True})  # fmt: skip
    assert r.status_code == 200 and r.json()["status"] == "active" and not r.json()["editable"]
    assert _save(admin, pid, card).status_code == 409  # active cards never change

    # Now the partner can go live.
    assert admin.post(f"{API}/{pid}/steps/rates").status_code == 200
    done = admin.post(f"{API}/{pid}/activate")
    assert done.status_code == 200, done.text
    assert done.json()["partner"]["rate_card"]["version"] == 1
    listed = {i["id"]: i for i in admin.get(API).json()["items"]}
    assert listed[pid]["rate_card"]["lines"] == 3
    assert admin.get(API).json()["kpis"]["no_rate_card"] == 0

    # A live partner always has an active card: switch to another, never just off.
    r = admin.post(f"{API}/{pid}/rate-cards/{card['id']}/deactivate")
    assert r.status_code == 409
    v2 = admin.post(f"{API}/{pid}/rate-cards/{card['id']}/copy", json={"name": "Spring"}).json()
    assert (v2["version"], v2["status"], v2["source"]) == (2, "draft", "copy")
    assert _lines(v2)["GB"]["sell"]["data_per_mb"] == 0.0035
    r = admin.post(f"{API}/{pid}/rate-cards/{v2['id']}/activate", json={"accept_below_cost": True})
    assert r.status_code == 200
    cards = {c["version"]: c for c in admin.get(f"{API}/{pid}/rate-cards").json()["cards"]}
    assert (cards[1]["status"], cards[2]["status"]) == ("inactive", "active")
    assert cards[1]["retired_at"] and cards[2]["activated_by"]

    # A card that was used is kept; a draft can go.
    assert admin.delete(f"{API}/{pid}/rate-cards/{card['id']}").status_code == 409
    assert admin.delete(f"{API}/{pid}/rate-cards/{v2['id']}").status_code == 409
    v3 = admin.post(f"{API}/{pid}/rate-cards/{v2['id']}/copy", json={}).json()
    assert admin.delete(f"{API}/{pid}/rate-cards/{v3['id']}").status_code == 204

    # Rolling back to an earlier card is allowed.
    r = admin.post(
        f"{API}/{pid}/rate-cards/{card['id']}/activate", json={"accept_below_cost": True}
    )
    assert r.status_code == 200
    audit = admin.get("/api/v1/audit-logs", params={"action": "partner.rates"}).json()
    actions = {e["action"] for e in audit["items"]}
    assert {"partner.rates.created", "partner.rates.activated", "partner.rates.retired"} <= actions


def test_costs_follow_the_supplier(admin: Session) -> None:
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)
    card = _create(admin, pid, supplier_ids=[sid], margin={"kind": "amount", "value": 0.001})
    lines = _lines(card)
    assert lines["US"]["sell"]["data_per_mb"] == 0.006 and lines["US"]["sell"]["voice_mt"] == 0.016
    # Typed price on the UK: it must not move when costs change.
    lines["GB"]["sell"]["data_per_mb"], lines["GB"]["rules"] = 0.009, {}
    card = _save(admin, pid, card).json()

    _publish(admin, sid, "Country Name,Data/MB Rate\nUnited States,0.0060\nUnited Kingdom,0.0050\n",
             mode="partial")  # fmt: skip
    card = admin.get(f"{API}/{pid}/rate-cards/{card['id']}").json()
    assert card["cost_changes"] == 2
    assert _lines(card)["US"]["cost_now"]["data_per_mb"] == 0.006
    assert _lines(card)["US"]["cost"]["data_per_mb"] == 0.005  # unchanged until refreshed

    r = admin.post(f"{API}/{pid}/rate-cards/{card['id']}/refresh-costs").json()
    assert (r["changed"], r["repriced"], r["lost_cost"]) == (2, 1, 0)
    lines = _lines(r["card"])
    assert (
        lines["US"]["cost"]["data_per_mb"] == 0.006 and lines["US"]["sell"]["data_per_mb"] == 0.007
    )
    assert lines["GB"]["sell"]["data_per_mb"] == 0.009 and r["card"]["cost_changes"] == 0


def test_import_and_export_selling_prices(admin: Session) -> None:
    sid = _priced_supplier(admin)
    pid = _partner(admin, sid)

    def up(content: str | bytes, filename: str = "prices.csv", **form: Any) -> Any:
        data = content.encode() if isinstance(content, str) else content
        fields = {k: str(v).lower() if isinstance(v, bool) else str(v) for k, v in form.items()}
        return admin.post(f"{API}/{pid}/rate-cards/import", files={"file": (filename, data)},
                          data=fields)  # fmt: skip

    bad = up("Country Name,Data/MB Rate\nAtlantis,0.01\nUnited States,abc\n").json()
    assert len(bad["errors"]) == 2 and bad["lines"] == 0
    assert up("Country Name,Data/MB Rate\nAtlantis,0.01\n", apply=True).status_code == 422

    file = ("Country Name,Data/MB Rate,Per SMS Rate\nUnited States,0.0070,0.0005\n"
            "France,0.0100,\nUnited Kingdom,,\n")  # fmt: skip
    check = up(file).json()
    assert check["errors"] == [] and check["lines"] == 2 and check["currency"] == "USD"
    assert (check["with_cost"], check["without_cost"], check["below_cost"]) == (1, 1, 1)
    msgs = {w["country"]: w["messages"] for w in check["warnings"]}
    assert msgs["United States"] == ["below_cost:SMS"] and msgs["France"] == ["no_cost"]
    assert msgs["United Kingdom"] == ["skipped_blank"]
    assert up(file, currency="EUR").status_code == 422  # costs are in USD

    done = up(file, apply=True, name="From file").json()
    card = done["created"]
    assert (card["source"], card["status"], card["source_file"]) == (
        "import",
        "draft",
        "prices.csv",
    )
    us = _lines(card)["US"]
    assert us["cost"]["data_per_mb"] == 0.005 and us["sell"]["data_per_mb"] == 0.007

    # Export has selling prices only, in a layout that imports back.
    r = admin.get(f"{API}/{pid}/rate-cards/{card['id']}/export")
    assert r.status_code == 200
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws is not None
    values = [str(c.value) for row in ws.iter_rows() for c in row if c.value is not None]
    assert "0.005" not in " ".join(values)  # no costs
    again = up(r.content, filename="back.xlsx").json()
    assert again["errors"] == [] and again["lines"] == 2
    csv = admin.get(f"{API}/{pid}/rate-cards/{card['id']}/export", params={"format": "csv"})
    assert csv.status_code == 200 and "France" in csv.text


def test_sub_partner_costs_come_from_the_parent_card(admin: Session) -> None:
    sid = _priced_supplier(admin)
    acme_id, acme = partner_with_admin(admin, "Acme")
    assert admin.put(f"{API}/{acme_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    # Acme exists but sells at nothing yet: it is flagged in the list.
    rows = {i["id"]: i for i in admin.get(API).json()["items"]}
    assert rows[acme_id]["rate_card"] is None

    acme_card = _create(admin, acme_id, margin={"kind": "pct", "value": 50})
    admin.post(f"{API}/{acme_id}/rate-cards/{acme_card['id']}/activate", json={})

    # Acme never sees its own card (that would show the platform's costs).
    assert acme.get(f"{API}/{acme_id}/rate-cards").status_code == 403
    assert acme.get(f"{API}/{acme_id}").json()["rate_card"] is None

    shop = make_tenant(acme, "Shop One")["tenant"]  # sub-partner: resellers have no rate card
    assert (
        acme.put(f"{API}/{shop['id']}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    )
    src = acme.get(f"{API}/{shop['id']}/rate-cards").json()
    assert src["source"] == "parent" and src["suppliers"][0]["lines"] == 3
    card = _create(acme, shop["id"], margin={"kind": "pct", "value": 10})
    us = _lines(card)["US"]
    # Shop's cost is Acme's selling price (0.005 + 50 %), never the supplier's 0.005.
    assert us["cost"]["data_per_mb"] == 0.0075 and us["sell"]["data_per_mb"] == 0.00825
    assert card["source"] == "parent"


def test_starting_card_needs_rates_in_force(admin: Session) -> None:
    sid = _supplier(admin)  # no rate card at all
    make_suppliers_active(admin, sid)
    pid = _partner(admin, sid)
    r = admin.post(f"{API}/{pid}/rate-cards", json={"supplier_ids": [sid]})
    assert r.status_code == 422 and "no rates" in r.text
    other = _supplier(admin, code="other-sup", name="Other Net")
    r = admin.post(f"{API}/{pid}/rate-cards", json={"supplier_ids": [other]})
    assert r.status_code == 422  # not given to this partner


def test_partner_sees_its_own_card_prices_only(admin: Session) -> None:
    """The card the account above built (supplier rates + margins) shows to the partner itself,
    view only: the prices it pays, never the costs, margins or suppliers behind them."""
    sid = _priced_supplier(admin)
    acme_id, acme = partner_with_admin(admin, "Acme")
    assert admin.put(f"{API}/{acme_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200

    # The page is in the partner's menu, never in the platform's (nobody builds it a card).
    def routes(s: Session) -> set[str]:
        return {p["route_path"] for m in s.get("/api/v1/menu").json() for p in m["pages"]}

    assert "/my-rate-card" in routes(acme)
    assert "/my-rate-card" not in routes(admin)
    assert admin.get(f"{API}/me/rate-card").json() == {"has_parent": False, "card": None}

    # No card in use yet.
    assert acme.get(f"{API}/me/rate-card").json() == {"has_parent": True, "card": None}
    assert acme.get(f"{API}/me/rate-card/export").status_code == 404

    card = _create(admin, acme_id, name="Launch", margin={"kind": "pct", "value": 20})
    # A draft is not the partner's price yet.
    assert acme.get(f"{API}/me/rate-card").json()["card"] is None
    r = admin.post(f"{API}/{acme_id}/rate-cards/{card['id']}/activate", json={})
    assert r.status_code == 200, r.text

    own = acme.get(f"{API}/me/rate-card").json()["card"]
    assert (own["id"], own["version"], own["name"], own["currency"], own["countries"]) == (
        card["id"], 1, "Launch", "USD", 3,
    )  # fmt: skip
    lines = {ln["country_iso2"] + (":" + ln["network"] if ln["network"] else ""): ln
             for ln in own["lines"]}  # fmt: skip
    assert lines["US"]["country"] == "United States"
    assert lines["US"]["rates"] == {"data_per_mb": 0.006, "sms": 0.0012, "voice_mo": 0.024,
                                    "voice_mt": 0.018}  # fmt: skip
    assert lines["DE:Vodafone"]["mccmnc"] == "26202"
    text = str(own)
    assert "cost" not in text and "rules" not in text and "supplier" not in text

    # The download has the same prices and no costs.
    csv = acme.get(f"{API}/me/rate-card/export", params={"format": "csv"})
    assert csv.status_code == 200 and "acme-rate-card-v1.csv" in csv.headers["content-disposition"]
    assert "0.006" in csv.text and "0.005," not in csv.text
    assert acme.get(f"{API}/me/rate-card/export").status_code == 200

    # The full card (costs and margins) stays out of reach, as before.
    assert acme.get(f"{API}/{acme_id}/rate-cards").status_code == 403

    # A sub-partner below Acme sees the card Acme built for it: Acme's prices plus its margin.
    shop = make_tenant(acme, "Acme North", admin_email="boss@shopone.example.com",
                       admin_name="North Boss")  # fmt: skip
    shop_id = shop["tenant"]["id"]
    assert acme.put(f"{API}/{shop_id}/suppliers", json={"supplier_ids": [sid]}).status_code == 200
    sc = _create(acme, shop_id, margin={"kind": "pct", "value": 10})
    assert acme.post(f"{API}/{shop_id}/rate-cards/{sc['id']}/activate", json={}).status_code == 200
    from tests.conftest import sign_in_new_user

    boss = sign_in_new_user(admin.client, "boss@shopone.example.com",
                            shop["admin_temporary_password"])  # fmt: skip
    r = boss.get(f"{API}/me/rate-card")
    assert r.status_code == 200, (r.text, boss.get("/api/v1/auth/me").json().get("permissions"))
    mine = r.json()["card"]
    us = next(ln for ln in mine["lines"] if ln["country_iso2"] == "US")
    assert us["rates"]["data_per_mb"] == 0.0066


def test_rate_card_overview_puts_active_cards_first(admin: Session) -> None:
    sid = _priced_supplier(admin)
    nova = _partner(admin, sid)
    zeta = _partner(admin, sid, "Zeta Travel", "ZETA")
    alfa = _partner(admin, sid, "Alfa Roam", "ALFA")
    _create(admin, zeta, supplier_ids=[sid], activate=True)
    _create(admin, nova, supplier_ids=[sid])
    r = admin.get(f"{API}/rate-card-overview")
    assert r.status_code == 200, r.text
    rows = r.json()
    by = {x["tenant_id"]: x for x in rows}
    assert [x["tenant_id"] for x in rows][:3] == [zeta, nova, alfa]
    z = by[zeta]["card"]
    assert z["status"] == "active" and z["countries"] > 0 and z["data"] > 0
    assert by[nova]["card"]["status"] == "draft" and by[nova]["drafts"] == 1
    assert by[alfa]["card"] is None
