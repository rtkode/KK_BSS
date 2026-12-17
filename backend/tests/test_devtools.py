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
