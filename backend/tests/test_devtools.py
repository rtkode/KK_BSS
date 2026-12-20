"""The super admin's "Update the app" button: on only for an API started by ./dev.sh."""

from __future__ import annotations

import json
from pathlib import Path

from app.core.config import Settings
from tests.conftest import Session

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
