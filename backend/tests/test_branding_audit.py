"""Branding changes, image uploads and the audit trail they leave."""

from __future__ import annotations

from fastapi.testclient import TestClient

from tests.conftest import Session

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64

VALID = {
    "platform_name": "KK Telecom",
    "primary_color": "#112233",
    "accent_color": "#abcdef",
    "login_title": "Partner portal",
    "login_subtitle": "Sign in to manage your eSIM business",
    "support_email": "support@example.com",
}


def test_public_branding_has_defaults(client: TestClient) -> None:
    r = client.get("/api/v1/branding/public")
    assert r.status_code == 200
    assert r.json()["platform_name"] == "KK BSS"
    assert r.json()["logo_url"] is None


def test_update_branding_is_audited(admin: Session) -> None:
    r = admin.put("/api/v1/branding", json=VALID)
    assert r.status_code == 200, r.text
    assert r.json()["accent_color"] == "#ABCDEF"
    assert admin.client.get("/api/v1/branding/public").json()["platform_name"] == "KK Telecom"

    logs = admin.client.get("/api/v1/audit-logs", params={"action": "branding."}).json()
    assert logs["total"] == 1
    entry = logs["items"][0]
    assert entry["before"]["platform_name"] == "KK BSS"
    assert entry["after"]["platform_name"] == "KK Telecom"
    assert entry["actor_email"] == "admin@example.com"


def test_branding_validation(admin: Session) -> None:
    r = admin.put("/api/v1/branding", json={**VALID, "primary_color": "red"})
    assert r.status_code == 422


def test_branding_requires_signed_in_user(client: TestClient) -> None:
    assert client.put("/api/v1/branding", json=VALID).status_code == 401


def test_logo_upload_and_serving(admin: Session) -> None:
    r = admin.post("/api/v1/branding/logo", files={"file": ("logo.png", PNG, "image/png")})
    assert r.status_code == 200, r.text
    url = r.json()["logo_url"]
    assert url.startswith("/api/v1/media/") and url.endswith(".png")
    img = admin.client.get(url)
    assert img.status_code == 200
    assert img.headers["content-type"] == "image/png"
    assert img.content == PNG


def test_dark_theme_logo(admin: Session) -> None:
    r = admin.post("/api/v1/branding/logo-dark", files={"file": ("dark.png", PNG, "image/png")})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["logo_dark_url"].startswith("/api/v1/media/")
    assert out["logo_dark_url"] != out["logo_url"]
    assert (
        admin.client.get("/api/v1/branding/public").json()["logo_dark_url"] == out["logo_dark_url"]
    )
    r = admin.delete("/api/v1/branding/logo-dark")
    assert r.status_code == 200 and r.json()["logo_dark_url"] is None


def test_upload_rejects_disguised_files(admin: Session) -> None:
    # An SVG logo is never stored as SVG: it's drawn into a PNG, so a script in it can't run.
    svg = (
        b"<svg xmlns='http://www.w3.org/2000/svg' width='20' height='10'>"
        b"<script>alert(1)</script><rect width='20' height='10'/></svg>"
    )
    r = admin.post("/api/v1/branding/logo", files={"file": ("logo.png", svg, "image/png")})
    assert r.status_code == 200, r.text
    saved = admin.client.get(r.json()["logo_url"])
    assert saved.content[:8] == b"\x89PNG\r\n\x1a\n" and b"<script" not in saved.content
    r = admin.post("/api/v1/branding/favicon", files={"file": ("f.svg", svg, "image/svg+xml")})
    assert r.status_code == 422
    ico = b"\x00\x00\x01\x00" + b"\x00" * 32
    r = admin.post("/api/v1/branding/logo", files={"file": ("logo.ico", ico, "image/x-icon")})
    assert r.status_code == 422
    r = admin.post("/api/v1/branding/favicon", files={"file": ("f.ico", ico, "image/x-icon")})
    assert r.status_code == 200


def test_upload_size_limit(admin: Session) -> None:
    big = PNG + b"\x00" * 4_300_000  # logos may be up to 4 MB (animated GIFs)
    r = admin.post("/api/v1/branding/logo", files={"file": ("big.png", big, "image/png")})
    assert r.status_code == 422


def test_media_path_traversal_refused(client: TestClient) -> None:
    assert client.get("/api/v1/media/..%2F..%2Fetc%2Fpasswd").status_code == 404
    assert client.get("/api/v1/media/not-a-real-file.png").status_code == 404


def test_audit_log_records_sign_in_steps(admin: Session) -> None:
    actions = [e["action"] for e in admin.client.get("/api/v1/audit-logs").json()["items"]]
    for expected in ("auth.login", "auth.password_changed", "auth.mfa_enabled"):
        assert expected in actions


def test_system_status(admin: Session) -> None:
    body = admin.client.get("/api/v1/system/status").json()
    assert body["tenants"] == 1 and body["users"] == 1
    modules = {m["key"]: m["enabled"] for m in body["modules"]}
    assert modules["branding"] is True
    assert modules["catalogue"] is True
    assert modules["orders"] is False


def test_appearance_theme_and_login_layout(admin: Session) -> None:
    public = admin.client.get("/api/v1/branding/public").json()
    assert public["theme"] == "standard"
    assert public["login_layout"] is None

    r = admin.put(
        "/api/v1/branding/appearance", json={"theme": "minimal", "login_layout": "centered"}
    )
    assert r.status_code == 200, r.text
    public = admin.client.get("/api/v1/branding/public").json()
    assert (public["theme"], public["login_layout"]) == ("minimal", "centered")

    bad = admin.put("/api/v1/branding/appearance", json={"theme": "neon"})
    assert bad.status_code == 422

    logs = admin.client.get("/api/v1/audit-logs", params={"action": "branding."}).json()
    assert logs["items"][0]["after"] == {"theme": "minimal", "login_layout": "centered"}


def test_appearance_fonts(admin: Session) -> None:
    public = admin.client.get("/api/v1/branding/public").json()
    assert (public["font_body"], public["font_heading"]) == (None, None)

    r = admin.put(
        "/api/v1/branding/appearance",
        json={"theme": "modern", "font_body": "poppins", "font_heading": "raleway"},
    )
    assert r.status_code == 200, r.text
    public = admin.client.get("/api/v1/branding/public").json()
    assert (public["font_body"], public["font_heading"]) == ("poppins", "raleway")

    bad = admin.put("/api/v1/branding/appearance", json={"theme": "modern", "font_body": "comic"})
    assert bad.status_code == 422

    # Leaving the fonts out goes back to the theme's own fonts.
    admin.put("/api/v1/branding/appearance", json={"theme": "modern"})
    public = admin.client.get("/api/v1/branding/public").json()
    assert (public["font_body"], public["font_heading"]) == (None, None)


def test_sign_in_page_customization(admin: Session) -> None:
    assert admin.client.get("/api/v1/branding/public").json()["login_custom"] is None
    custom = {
        "frame": "none",
        "position": "left",
        "background": "image",
        "headline": "show",
        "logo_position": "top_center",
        "logo_size": "xlarge",
        "heading": "Hello again",
        "message": "Use your {name} account.",
        "button": "Sign in",
        "heading_hidden": False,
        "message_hidden": True,
    }
    r = admin.put(
        "/api/v1/branding/appearance",
        json={"theme": "standard", "login_layout": "paper", "login_custom": custom},
    )
    assert r.status_code == 200, r.text
    public = admin.client.get("/api/v1/branding/public").json()
    # `made_for`: the layout the changes were made for, unknown when the page does not say.
    assert public["login_custom"] == custom | {"made_for": None}
    assert public["login_layout"] == "paper"

    r = admin.post(
        "/api/v1/branding/login-background", files={"file": ("bg.png", PNG, "image/png")}
    )
    assert r.status_code == 200, r.text
    url = admin.client.get("/api/v1/branding/public").json()["login_bg_url"]
    assert url and admin.client.get(url).content == PNG

    bad = {**custom, "frame": "wobbly"}
    r = admin.put("/api/v1/branding/appearance", json={"theme": "standard", "login_custom": bad})
    assert r.status_code == 422

    # Everything back to the style's own choice is stored as no customization.
    too_long = {**custom, "button": "x" * 31}
    r = admin.put(
        "/api/v1/branding/appearance", json={"theme": "standard", "login_custom": too_long}
    )
    assert r.status_code == 422
    plain = {**dict.fromkeys(custom, "style"), "heading": " ", "message": None, "button": ""}
    plain |= {"heading_hidden": False, "message_hidden": False}
    admin.put("/api/v1/branding/appearance", json={"theme": "standard", "login_custom": plain})
    assert admin.client.get("/api/v1/branding/public").json()["login_custom"] is None
    assert admin.delete("/api/v1/branding/login-background").status_code == 200
    assert admin.client.get("/api/v1/branding/public").json()["login_bg_url"] is None
