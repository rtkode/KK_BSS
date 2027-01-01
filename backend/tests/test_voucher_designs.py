"""Voucher designs: kept per partner, with pictures checked, and remembered on the issue printed."""

from __future__ import annotations

import io
import uuid
from typing import Any

from PIL import Image

from tests.conftest import Session
from tests.test_partner_rates import _partner
from tests.test_promo_esims import P, _issue, _setup
from tests.test_storefronts import _shop_partner


def _png(w: int = 60, h: int = 30, fmt: str = "PNG") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), "#3355FF").save(out, fmt)
    return out.getvalue()


def _layout(**more: Any) -> dict[str, Any]:
    qr = {"id": "q", "type": "qr", "x": 50, "y": 10, "w": 30, "h": 30}
    return {"width": 85.6, "height": 54, "elements": [qr]} | more


def test_designs_are_kept_and_remembered(admin: Session) -> None:
    s = _setup(admin)
    nova, url = s["nova"], f"{P}/{s['pid']}/designs"
    first = nova.get(url).json()
    assert first["items"] == [] and first["sample_url"].startswith("http")
    assert first["branding"]["name"] and first["branding"]["primary"].startswith("#")

    r = nova.post(url, json={"name": "Card", "layout": _layout()})
    assert r.status_code in (200, 201), r.text
    design = r.json()
    assert design["layout"]["bleed"] == 3 and design["layout"]["width"] == 85.6
    assert nova.post(url, json={"name": "card", "layout": _layout()}).status_code in (409, 422)
    r = nova.put(f"{url}/{design['id']}", json={"name": "Card", "layout": _layout(bleed=5)})
    assert r.status_code == 200 and r.json()["layout"]["bleed"] == 5

    b = _issue(nova, s["pid"])
    codes = nova.post(f"{P}/{s['pid']}/{b['id']}/codes", json={"design_id": design["id"]}).json()
    assert [c["no"] for c in codes["codes"]] == [1, 2, 3, 4]
    assert codes["batch"]["design_id"] == design["id"]
    # A design that is gone doesn't stop the print, and the one remembered stays.
    r = nova.post(f"{P}/{s['pid']}/{b['id']}/codes", json={"design_id": str(uuid.uuid4())})
    assert r.status_code == 200 and r.json()["batch"]["design_id"] == design["id"]
    assert nova.delete(f"{url}/{design['id']}").status_code in (200, 204)
    assert nova.get(f"{P}/{s['pid']}/{b['id']}").json()["batch"]["design_id"] is None


def test_what_a_design_may_hold(admin: Session) -> None:
    pid, _ = _shop_partner(admin)
    url = f"{P}/{pid}/designs"

    def refused(**more: Any) -> bool:
        r = admin.post(url, json={"name": "x", "layout": _layout(**more)})
        return bool(r.status_code == 422)

    assert refused(width=2) and refused(bleed=90)
    pic = {"id": "i", "type": "image", "x": 0, "y": 0, "w": 9, "h": 9, "source": "file"}
    assert refused(elements=[pic])
    assert refused(elements=[pic | {"file": "../../secrets.png"}])
    assert refused(elements=[pic | {"file": f"{uuid.uuid4().hex}.png"}])
    assert refused(elements=[{"id": "t", "type": "text", "x": 0, "y": 0, "w": 9, "h": 9,
                              "text": "a", "color": "red"}])  # fmt: skip

    up = admin.post(f"{url}/pictures", files={"file": ("a.png", _png(), "image/png")})
    assert up.status_code in (200, 201), up.text
    assert (up.json()["width"], up.json()["height"]) == (60, 30)
    for bad in (b"<svg/>", _png(fmt="GIF")):
        r = admin.post(f"{url}/pictures", files={"file": ("a.png", bad, "image/png")})
        assert r.status_code == 422
    r = admin.post(url, json={"name": "Art", "layout": _layout(
        elements=[pic | {"file": up.json()["file"]}])})  # fmt: skip
    assert r.status_code in (200, 201), r.text


def test_designs_stay_with_their_partner(admin: Session) -> None:
    s = _setup(admin)
    url = f"{P}/{s['pid']}/designs"
    design = admin.post(url, json={"name": "Own", "layout": _layout()}).json()
    other = _partner(admin, s["sid"], "Zephyr", "ZEPHYR")
    assert admin.get(f"{P}/{other}/designs").json()["items"] == []
    assert admin.delete(f"{P}/{other}/designs/{design['id']}").status_code == 404
    assert s["nova"].get(f"{P}/{other}/designs").status_code in (403, 404)
    assert s["nova"].get(url).json()["items"][0]["name"] == "Own"
