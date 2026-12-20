"""Local work only: the super admin's "Update the app" button.

./dev.sh runs the API with DEV_TOOLS_DIR (its .dev/ folder) and watches that folder: a file
"update-request" makes it pull the combined branch, update packages and the database, rebuild
the Next.js shop server and restart everything. It writes its progress to status.json, which
GET /dev/update reads. Without DEV_TOOLS_DIR (every real server) the button doesn't exist and
POST answers 404.

"Publish to live" works the same way: when aws/live.conf exists on this computer, dev.sh
writes publish.json, and a file "publish-request" makes it run deploy/live/publish.sh, which
copies this computer's code to the live server and restarts it there (the live data stays).
With a development site in aws/live.conf (DEV_DOMAIN) publish goes to development, and dev.sh
also writes promote.json: "promote-request" makes it run deploy/live/promote.sh --yes, which
copies the version checked on development to live.
"""

import json
import time
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from app.core.config import Settings
from app.core.deps import SessionContext, SettingsDep
from app.modules.licenses.router import super_admin

router = APIRouter(prefix="/dev", tags=["dev"])
AdminCtx = Annotated[SessionContext, Depends(super_admin)]

State = Literal["off", "idle", "updating", "restarting", "failed"]


class UpdateStatus(BaseModel):
    enabled: bool
    state: State
    step: str = ""
    error: str = ""
    commit: str = ""
    branch: str = ""
    at: int | None = None
    log: list[str] = []


def _folder(settings: Settings) -> Path | None:
    d = settings.dev_tools_dir
    if not d:
        return None
    p = Path(d)
    return p if (p / "status.json").is_file() else None


def _read(settings: Settings) -> UpdateStatus:
    folder = _folder(settings)
    if folder is None:
        return UpdateStatus(enabled=False, state="off")
    try:
        raw = json.loads((folder / "status.json").read_text("utf-8"))
    except (OSError, ValueError):
        raw = {"state": "idle"}
    state = raw.get("state")
    out = UpdateStatus(
        enabled=True,
        state=state if state in ("idle", "updating", "restarting", "failed") else "idle",
        step=str(raw.get("step") or ""),
        error=str(raw.get("error") or ""),
        commit=str(raw.get("commit") or ""),
        branch=str(raw.get("branch") or ""),
        at=raw.get("at") if isinstance(raw.get("at"), int) else None,
    )
    if out.state in ("updating", "failed"):
        try:
            lines = (folder / "update.log").read_text("utf-8", errors="replace").splitlines()
            out.log = [ln[:300] for ln in lines[-30:]]
        except OSError:
            pass
    return out


@router.get("/update", response_model=UpdateStatus)
def update_status(ctx: AdminCtx, settings: SettingsDep) -> UpdateStatus:
    return _read(settings)


@router.post("/update", response_model=UpdateStatus, status_code=status.HTTP_202_ACCEPTED)
def start_update(ctx: AdminCtx, settings: SettingsDep) -> UpdateStatus:
    folder = _folder(settings)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    now = _read(settings)
    if now.state in ("updating", "restarting"):
        raise HTTPException(status.HTTP_409_CONFLICT, "update_running")
    (folder / "update-request").write_text(str(int(time.time())), "utf-8")
    return now


PublishState = Literal["off", "idle", "publishing", "done", "failed"]


class PublishStatus(BaseModel):
    enabled: bool
    state: PublishState
    step: str = ""
    error: str = ""
    commit: str = ""
    target: str = ""
    at: int | None = None
    published_commit: str = ""
    published_at: int | None = None
    log: list[str] = []
    # Publish goes to a development site first; promote makes its version live.
    staged: bool = False


def _publish_folder(settings: Settings, job: str = "publish") -> Path | None:
    d = settings.dev_tools_dir
    if not d:
        return None
    p = Path(d)
    return p if (p / f"{job}.json").is_file() else None


def _read_publish(settings: Settings, job: str = "publish") -> PublishStatus:
    folder = _publish_folder(settings, job)
    if folder is None:
        return PublishStatus(enabled=False, state="off")
    try:
        raw = json.loads((folder / f"{job}.json").read_text("utf-8"))
    except (OSError, ValueError):
        raw = {"state": "idle"}
    state = raw.get("state")

    def num(k: str) -> int | None:
        v = raw.get(k)
        return v if isinstance(v, int) else None

    out = PublishStatus(
        enabled=True,
        state=state if state in ("idle", "publishing", "done", "failed") else "idle",
        step=str(raw.get("step") or ""),
        error=str(raw.get("error") or ""),
        commit=str(raw.get("commit") or ""),
        target=str(raw.get("target") or ""),
        at=num("at"),
        published_commit=str(raw.get("published_commit") or ""),
        published_at=num("published_at"),
        staged=(folder / "promote.json").is_file(),
    )
    if out.state in ("publishing", "failed"):
        try:
            lines = (folder / f"{job}.log").read_text("utf-8", errors="replace").splitlines()
            out.log = [ln[:300] for ln in lines[-30:]]
        except OSError:
            pass
    return out


@router.get("/publish", response_model=PublishStatus)
def publish_status(ctx: AdminCtx, settings: SettingsDep) -> PublishStatus:
    return _read_publish(settings)


@router.post("/publish", response_model=PublishStatus, status_code=status.HTTP_202_ACCEPTED)
def start_publish(ctx: AdminCtx, settings: SettingsDep) -> PublishStatus:
    folder = _publish_folder(settings)
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    now = _read_publish(settings)
    busy = now.state == "publishing" or _read_publish(settings, "promote").state == "publishing"
    if busy or _read(settings).state in ("updating", "restarting"):
        raise HTTPException(status.HTTP_409_CONFLICT, "publish_running")
    (folder / "publish-request").write_text(str(int(time.time())), "utf-8")
    return now


@router.get("/promote", response_model=PublishStatus)
def promote_status(ctx: AdminCtx, settings: SettingsDep) -> PublishStatus:
    return _read_publish(settings, "promote")


@router.post("/promote", response_model=PublishStatus, status_code=status.HTTP_202_ACCEPTED)
def start_promote(ctx: AdminCtx, settings: SettingsDep) -> PublishStatus:
    """Make the development site's version live (only with a development site)."""
    folder = _publish_folder(settings, "promote")
    if folder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    now = _read_publish(settings, "promote")
    if now.state == "publishing" or _read_publish(settings).state == "publishing":
        raise HTTPException(status.HTTP_409_CONFLICT, "publish_running")
    (folder / "promote-request").write_text(str(int(time.time())), "utf-8")
    return now
