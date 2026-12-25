"""Killing a catalogue: a partner retires it for good. It goes off sale, leaves every list but
the account's Killed section, and can only be viewed or copied. It needs the name typed in and
the "authorised" tick, and plans customers already hold on it keep working."""

from __future__ import annotations

from tests.conftest import Session
from tests.test_catalogues import _body
from tests.test_promotions import _promo, _shop

API = "/api/v1/catalogues"


def test_kill_takes_a_catalogue_off_sale_into_the_killed_section(admin: Session) -> None:
    pid, asia, _india = _shop(admin)
    url = f"{API}/{asia['id']}"
    promo = admin.post("/api/v1/promotions", params={"tenant_id": pid},
                       json=_promo(catalogue_ids=[asia["id"]], scope="selected"),
                       ).json()  # fmt: skip
    assert promo.get("id"), promo

    # What it takes offline: its plans on sale, and the countries nothing else sells (China;
    # India Talk still sells India).
    imp = admin.get(f"{url}/kill").json()
    assert imp["on_sale"] and imp["plans"] == 2
    assert imp["countries"] == ["CN", "IN"] and imp["countries_lost"] == ["CN"]
    assert imp["customer_plans"] == 0

    # It needs the name typed in and the tick.
    r = admin.post(f"{url}/kill", json={"name": "Asia", "authorised": True})
    assert r.status_code == 422 and "name" in r.text
    r = admin.post(f"{url}/kill", json={"name": "asia explorer "})
    assert r.status_code == 422 and "authorised" in r.text
    assert admin.get(url).json()["status"] == "active"

    r = admin.post(f"{url}/kill", json={"name": " asia explorer", "authorised": True})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "killed"

    # Gone from the lists: only the Killed section shows it.
    listed = admin.get(API, params={"tenant_id": pid}).json()
    assert [c["name"] for c in listed["catalogues"]] == ["India Talk"]
    assert [c["name"] for c in listed["killed"]] == ["Asia Explorer"]
    assert listed["account"]["killed"] == 1 and listed["account"]["catalogues"] == 1
    acc = next(a for a in admin.get(f"{API}/accounts").json() if a["id"] == pid)
    assert (acc["catalogues"], acc["on_sale"], acc["killed"]) == (1, 1, 1)
    plans = admin.get(f"{API}/plans", params={"tenant_id": pid}).json()
    assert {p["catalogue_name"] for p in plans["items"]} == {"India Talk"}
    # Off sale: promotions no longer reach its plans.
    p = admin.get(f"/api/v1/promotions/{promo['id']}").json()
    assert p["items"] == []

    # View only: nothing about it changes, and it can't be deleted or killed again.
    assert admin.get(url).json()["name"] == "Asia Explorer"
    assert (
        admin.put(url, json=_body(asia["supplier_id"]) | {"confirm_live": True}).status_code == 422
    )
    r = admin.post(f"{url}/status", json={"status": "active", "confirm_live": True,
                                          "confirm_below_cost": True})  # fmt: skip
    assert r.status_code == 422 and "killed" in r.text
    assert admin.post(f"{url}/status", json={"status": "draft"}).status_code == 422
    assert admin.post(f"{url}/recost", json={"confirm_live": True}).status_code == 422
    assert admin.delete(url).status_code == 422
    assert admin.get(f"{url}/kill").status_code == 422
    change = {"catalogue_id": asia["id"], "bundle_id": asia["items"][0]["id"], "area": "",
              "off": True}  # fmt: skip
    r = admin.patch(f"{API}/plans", params={"tenant_id": pid},
                    json={"changes": [change], "confirm_live": True})  # fmt: skip
    assert r.status_code == 422

    # It can still be copied, as a new draft.
    copied = admin.post(f"{url}/copy")
    assert copied.status_code == 201 and copied.json()["status"] == "draft"

    # A draft can be killed too, with nothing on sale to take off.
    d = admin.post(API, params={"tenant_id": pid}, json=_body(asia["supplier_id"], name="Spare"))
    imp = admin.get(f"{API}/{d.json()['id']}/kill").json()
    assert not imp["on_sale"] and imp["plans"] == 0 and imp["countries_lost"] == []
    r = admin.post(f"{API}/{d.json()['id']}/kill", json={"name": "Spare", "authorised": True})
    assert r.status_code == 200
    listed = admin.get(API, params={"tenant_id": pid}).json()
    assert sorted(c["name"] for c in listed["killed"]) == ["Asia Explorer", "Spare"]
