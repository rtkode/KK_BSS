"""Partner logos (upload, remove, shown in lists and cards, sign-in page follows while it still
has the inherited logo) and the onboarding items on each partner's dashboard."""

from __future__ import annotations

from tests.conftest import Session, sign_in_new_user
from tests.test_partners import API, _onboard, _start

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
PNG2 = b"\x89PNG\r\n\x1a\n" + b"\x01" * 64


def _logo(s: Session, pid: str, data: bytes = PNG) -> dict:  # type: ignore[type-arg]
    r = s.post(f"{API}/{pid}/logo", files={"file": ("logo.png", data, "image/png")})
    assert r.status_code == 200, r.text
    return dict(r.json())


def test_logo_upload_shows_everywhere_and_can_be_removed(admin: Session) -> None:
    p = _start(admin)
    pid = p["id"]
    assert p["logo_url"] is None
    logo = next(i for i in p["onboarding"] if i["key"] == "logo")
    assert logo == {"key": "logo", "stage": "profile", "ok": False, "required": False,
                    "target": "step:basics"}  # fmt: skip

    d = _logo(admin, pid)
    url = d["logo_url"]
    assert url.startswith("/api/v1/media/") and url.endswith(".png")
    assert admin.get(url).content == PNG
    assert next(i for i in d["onboarding"] if i["key"] == "logo")["ok"]

    # Lists and pickers carry it.
    row = next(i for i in admin.get(API).json()["items"] if i["id"] == pid)
    assert row["logo_url"] == url
    t = next(i for i in admin.get("/api/v1/tenants").json() if i["id"] == pid)
    assert t["logo_url"] == url
    root = admin.get(API).json()["items"][0]["id"]
    kids = admin.get(f"{API}/{root}").json()["children"]
    assert next(c for c in kids if c["id"] == pid)["logo_url"] == url

    # The sign-in page had no logo of its own, so it now uses this one.
    b = admin.get("/api/v1/branding", params={"tenant_id": pid}).json()
    assert b["logo_url"] == url

    # Not an image: refused.
    r = admin.post(f"{API}/{pid}/logo", files={"file": ("x.png", b"hello", "image/png")})
    assert r.status_code == 422

    d = admin.delete(f"{API}/{pid}/logo").json()
    assert d["logo_url"] is None
    # The sign-in page keeps its logo.
    assert admin.get("/api/v1/branding", params={"tenant_id": pid}).json()["logo_url"] == url


def test_own_sign_in_logo_is_not_replaced(admin: Session) -> None:
    pid = _start(admin)["id"]
    r = admin.post(
        "/api/v1/branding/logo",
        params={"tenant_id": pid},
        files={"file": ("own.png", PNG2, "image/png")},
    )
    assert r.status_code == 200, r.text
    own = r.json()["logo_url"]
    _logo(admin, pid)
    assert admin.get("/api/v1/branding", params={"tenant_id": pid}).json()["logo_url"] == own


def test_onboarding_items_follow_the_partner(admin: Session) -> None:
    p = _start(admin, "Kite", "KITE")
    pid = p["id"]
    items = {i["key"]: i for i in p["onboarding"]}
    # The same required items as activation checks, plus going live itself and (rajivt
    # 2026-12-17) a catalogue on sale, which doesn't hold up activation.
    required = {k for k, i in items.items() if i["required"]}
    assert required == {c["key"] for c in p["checklist"]} | {"activated", "catalogue"}
    assert items["basics"]["ok"] and not items["activated"]["ok"]
    # Modules the partner doesn't have add nothing to do.
    assert "stock" not in items and "live_api" not in items

    d = _onboard(admin, pid, "boss@kite.example.com", partner_api="full", catalogue="full")
    items = {i["key"]: i for i in d["onboarding"]}
    assert all(i["ok"] for i in d["onboarding"]
               if i["required"] and i["key"] not in ("activated", "catalogue"))  # fmt: skip
    assert items["access"]["ok"]
    assert not items["live_api"]["ok"] and not items["catalogue"]["ok"]
    assert {i["stage"] for i in d["onboarding"]} == {"profile", "commercial", "access", "live"}

    row = next(i for i in admin.get(API).json()["items"] if i["id"] == pid)
    assert row["onboarding_total"] == len(items)
    assert row["onboarding_done"] == sum(1 for i in items.values() if i["ok"])

    done = admin.post(f"{API}/{pid}/activate").json()
    items = {i["key"]: i for i in done["partner"]["onboarding"]}
    assert items["activated"]["ok"] and items["users"]["ok"] and not items["signed_in"]["ok"]
    sign_in_new_user(admin.client, "boss@kite.example.com", done["admin_temporary_password"])
    items = {i["key"]: i for i in admin.get(f"{API}/{pid}").json()["onboarding"]}
    assert items["signed_in"]["ok"]

    # A partner's own account shows no onboarding of itself.
    root = admin.get(API).json()["items"][0]
    assert root["onboarding_total"] == 0


def test_logo_needs_manage_rights_below(admin: Session) -> None:
    pid = _start(admin, "Wren", "WREN")["id"]
    root = admin.get(API).json()["items"][0]["id"]
    # Nobody sets a logo on their own account from here (that's Branding).
    r = admin.post(f"{API}/{root}/logo", files={"file": ("logo.png", PNG, "image/png")})
    assert r.status_code in (403, 404)
    assert admin.delete(f"{API}/{pid}/logo").status_code == 200


PNG3 = b"\x89PNG\r\n\x1a\n" + b"\x02" * 64
PNG4 = b"\x89PNG\r\n\x1a\n" + b"\x03" * 64


def _brand(s: Session, kind: str, data: bytes, pid: str | None = None) -> dict:  # type: ignore[type-arg]
    r = s.post(
        f"/api/v1/branding/{kind}",
        params={"tenant_id": pid} if pid else None,
        files={"file": ("x.png", data, "image/png")},
    )
    assert r.status_code == 200, r.text
    return dict(r.json())


def _logos(s: Session, pid: str) -> tuple[str | None, str | None]:
    b = s.get("/api/v1/branding", params={"tenant_id": pid}).json()
    return b["logo_url"], b["logo_dark_url"]


def test_partner_logo_wins_over_an_older_logo_copied_from_above(admin: Session) -> None:
    # The partner is made while the account above has one pair of logos...
    _brand(admin, "logo", PNG2)
    _brand(admin, "logo-dark", PNG3)
    pid = _start(admin)["id"]
    # ...the account above changes its own logos (an old copy stays with the partner)...
    _brand(admin, "logo", PNG3)
    _brand(admin, "logo-dark", PNG4)
    # ...and the partner's own logo, given later, still shows in light and dark themes.
    url = _logo(admin, pid)["logo_url"]
    assert _logos(admin, pid) == (url, None)
    # Viewing as the partner shows its logo, not the one from above.
    assert admin.post("/api/v1/view-as/start", json={"tenant_id": pid}).status_code == 200
    me = admin.get("/api/v1/branding/current").json()
    assert (me["logo_url"], me["logo_dark_url"]) == (url, None)


def test_accounts_below_follow_the_logos_until_they_have_their_own(admin: Session) -> None:
    first = _brand(admin, "logo", PNG2)
    a = _start(admin, "Alpha", "ALPHA")["id"]
    b = _start(admin, "Bravo", "BRAVO")["id"]
    assert _logos(admin, a)[0] == first["logo_url"]  # no logo of its own: the one from above
    own = _brand(admin, "logo", PNG4, pid=b)["logo_url"]  # Bravo picks its own under Branding

    new = _brand(admin, "logo", PNG3)
    assert _logos(admin, a) == (new["logo_url"], None)  # Alpha follows
    assert _logos(admin, b) == (own, None)  # Bravo keeps its own logo

    # Bravo's own logo stays when it is given a partner logo too (as before).
    _logo(admin, b)
    assert _logos(admin, b)[0] == own

    # Taking the logo off above: Alpha, still following, has none either.
    admin.delete("/api/v1/branding/logo")
    assert _logos(admin, a)[0] is None
