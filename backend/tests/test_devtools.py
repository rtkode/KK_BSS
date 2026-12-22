"""The super admin's local tools (update, publish, run updates): only under ./dev.sh."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import pyotp

from app.core.config import Settings
from tests.conftest import NEW_PASSWORD, Session

URL = "/api/v1/dev/update"


def test_update_button_only_under_dev_sh(
    admin: Session, settings: Settings, tmp_path: Path
) -> None:
    # A real server: no DEV_TOOLS_DIR, so no button and nothing to ask.
    assert admin.get(URL).json() == {
        "enabled": False, "state": "off", "step": "", "error": "", "commit": "", "branch": "",
        "at": None, "log": [],
    }  # fmt: skip
    assert admin.post(URL).status_code == 404

    # Under dev.sh: its folder holds status.json, and the button leaves a request file there.
    dev = tmp_path / ".dev"
    dev.mkdir()
    idle = {"state": "idle", "commit": "53e3664 Emosim", "branch": "b", "at": 1}
    (dev / "status.json").write_text(json.dumps(idle))
    settings.dev_tools_dir = str(dev)
    r = admin.get(URL).json()
    assert r["enabled"] and r["state"] == "idle" and r["commit"] == "53e3664 Emosim"
    assert admin.post(URL).status_code == 202
    assert (dev / "update-request").is_file()

    # While dev.sh is updating, a second press is refused; a failure shows the log's last lines.
    (dev / "status.json").write_text(json.dumps({"state": "updating", "step": "Pulling", "at": 2}))
    (dev / "update.log").write_text("==> Pulling\nok\n")
    assert admin.post(URL).status_code == 409
    assert admin.get(URL).json()["log"] == ["==> Pulling", "ok"]

    # Only the super admin (anyone else isn't signed in here).
    admin.client.cookies.clear()
    assert admin.client.get(URL).status_code in (401, 403)


PUBLISH = "/api/v1/dev/publish"


def test_publish_button_only_with_live_conf(
    admin: Session, settings: Settings, tmp_path: Path
) -> None:
    # A real server, or dev.sh without aws/live.conf (no publish.json): no button.
    assert admin.get(PUBLISH).json()["enabled"] is False
    assert admin.post(PUBLISH).status_code == 404
    dev = tmp_path / ".dev"
    dev.mkdir()
    (dev / "status.json").write_text(json.dumps({"state": "idle"}))
    settings.dev_tools_dir = str(dev)
    assert admin.get(PUBLISH).json()["enabled"] is False

    # dev.sh found aws/live.conf: the button asks it to publish.
    done = {"state": "done", "target": "ec2-user@1.2.3.4", "commit": "abc New",
            "published_commit": "abc New", "published_at": 5, "at": 5}  # fmt: skip
    (dev / "publish.json").write_text(json.dumps(done))
    r = admin.get(PUBLISH).json()
    assert r["enabled"] and r["state"] == "done" and r["target"] == "ec2-user@1.2.3.4"
    assert r["published_at"] == 5
    assert admin.post(PUBLISH).status_code == 202
    assert (dev / "publish-request").is_file()

    # While publishing (or while the local update runs) a second press is refused.
    (dev / "publish.json").write_text(json.dumps({"state": "publishing", "step": "Copying"}))
    (dev / "publish.log").write_text("==> Copying\n")
    assert admin.post(PUBLISH).status_code == 409
    assert admin.get(PUBLISH).json()["log"] == ["==> Copying"]
    (dev / "publish.json").write_text(json.dumps({"state": "idle"}))
    (dev / "status.json").write_text(json.dumps({"state": "updating"}))
    assert admin.post(PUBLISH).status_code == 409


PROMOTE = "/api/v1/dev/promote"


def test_promote_only_with_development_site(
    admin: Session, settings: Settings, tmp_path: Path
) -> None:
    dev = tmp_path / ".dev"
    dev.mkdir()
    (dev / "status.json").write_text(json.dumps({"state": "idle"}))
    (dev / "publish.json").write_text(json.dumps({"state": "idle"}))
    settings.dev_tools_dir = str(dev)
    # No development site in aws/live.conf (no promote.json): publish goes straight to live.
    assert admin.get(PUBLISH).json()["staged"] is False
    assert admin.get(PROMOTE).json()["enabled"] is False
    assert admin.post(PROMOTE).status_code == 404

    # With one, publish goes to development and "Make live" asks dev.sh to promote.
    (dev / "promote.json").write_text(json.dumps({"state": "idle"}))
    assert admin.get(PUBLISH).json()["staged"] is True
    assert admin.post(PROMOTE).status_code == 202
    assert (dev / "promote-request").is_file()

    # Never while a publish or a promote runs.
    (dev / "publish.json").write_text(json.dumps({"state": "publishing"}))
    assert admin.post(PROMOTE).status_code == 409
    assert admin.post(PUBLISH).status_code == 409
    (dev / "publish.json").write_text(json.dumps({"state": "idle"}))
    (dev / "promote.json").write_text(json.dumps({"state": "publishing", "step": "Copying"}))
    assert admin.post(PUBLISH).status_code == 409
    assert admin.get(PROMOTE).json()["step"] == "Copying"


SETUP = "/api/v1/dev/setup"


def _run(admin: Session, *scripts: str, password: str = NEW_PASSWORD) -> Any:
    # The next code: signing in used the current one.
    code = pyotp.TOTP(admin.totp_secret or "").at(time.time() + 30)
    body = {"scripts": list(scripts), "password": password, "code": code, "confirm": True}
    return admin.post(SETUP, json=body)


def test_run_updates_only_known_scripts_with_password(
    admin: Session, settings: Settings, tmp_path: Path
) -> None:
    # A real server, or a computer without aws/live.conf (no setup.json): nothing there.
    assert admin.get(SETUP).json()["enabled"] is False
    assert _run(admin, "https").status_code == 404
    dev = tmp_path / ".dev"
    dev.mkdir()
    settings.dev_tools_dir = str(dev)
    (dev / "status.json").write_text(json.dumps({"state": "idle"}))
    assert _run(admin, "https").status_code == 404

    (dev / "setup.json").write_text(json.dumps({"state": "idle", "at": 1}))
    r = admin.get(SETUP).json()
    assert r["enabled"] and r["state"] == "idle"
    assert [s["command"] for s in r["scripts"]] == [
        "./deploy/live/shop-domains.sh",
        "./deploy/live/https.sh",
        "./deploy/live/shop-https.sh",
    ]

    # Only names from the list, and only with the password: nothing else reaches dev.sh.
    request = dev / "setup-request"
    for bad in ("rm -rf /", "./deploy/live/https.sh", "https; id", "../x", "setup-dev", ""):
        assert _run(admin, bad).status_code == 422, bad
    assert _run(admin).status_code == 422
    assert _run(admin, "https", password="wrong").status_code == 403
    no_code = {"scripts": ["https"], "password": NEW_PASSWORD, "confirm": True}
    assert admin.post(SETUP, json=no_code).status_code == 403
    assert not request.exists()

    assert _run(admin, "shop-domains", "https", "https").status_code == 202
    assert request.read_text() == "shop-domains\nhttps\n"
    log = admin.get("/api/v1/audit-logs?action=server.setup_run")
    assert log.status_code == 200 and "shop-domains" in log.text

    # One thing at a time, both ways.
    assert _run(admin, "https").status_code == 409
    request.unlink()
    (dev / "setup.json").write_text(json.dumps({"state": "running", "current": "https", "at": 2}))
    (dev / "setup.log").write_text("$ ./deploy/live/https.sh\n==> certbot\nok\n")
    r = admin.get(SETUP).json()
    assert (r["state"], r["current"], r["step"]) == ("running", "https", "certbot")
    assert _run(admin, "https").status_code == 409
    (dev / "publish.json").write_text(json.dumps({"state": "idle"}))
    (dev / "promote.json").write_text(json.dumps({"state": "idle"}))
    for url in (URL, PUBLISH, PROMOTE):
        assert admin.post(url).json()["detail"] == "setup_running"

    # Finished: each script keeps how its last run ended.
    (dev / "setup.json").write_text(json.dumps({"state": "failed", "current": "https", "at": 3}))
    (dev / "setup-shop-domains.last").write_text("ok 5\n")
    (dev / "setup-https.last").write_text("failed 6\n")
    r = admin.get(SETUP).json()
    assert [(s["last"], s["last_at"]) for s in r["scripts"]] == [
        ("ok", 5), ("failed", 6), (None, None),
    ]  # fmt: skip
    (dev / "publish.json").write_text(json.dumps({"state": "publishing"}))
    assert _run(admin, "https").json()["detail"] == "publish_running"

    admin.client.cookies.clear()
    assert admin.client.get(SETUP).status_code in (401, 403)
