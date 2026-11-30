"""Supplier credentials kept in the server's .env, not in the database.

A supplier connection stores only the NAME of an environment variable for each credential
(e.g. username -> ROAM_USERNAME, password -> ROAM_PASSWORD). The value is read when a call is
made: from the process environment first (docker-compose's env_file puts .env there), then from
the backend's .env file (local runs). The screens only ever show whether a name is set.

The platform's own settings (database, APP_SECRET_KEY...) and common system variables can not
be named here, so a supplier connection can never send them to a supplier's address.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

from dotenv import dotenv_values

from app.core.config import Settings

NAME = re.compile(r"^[A-Z][A-Z0-9_]{1,79}$")

# Never readable through a supplier connection: everything the platform itself is configured
# with, plus system / cloud credentials that may sit in the environment.
_BLOCKED_PREFIXES = (
    "DB_", "LEGACY_DB_", "MYSQL_", "APP_", "BOOTSTRAP_", "SETUP_", "AWS_", "AZURE_", "GOOGLE_",
    "GCP_", "GITHUB_", "SSH_", "DOCKER_", "KUBERNETES_",
)  # fmt: skip
_BLOCKED = {
    "PATH", "HOME", "USER", "SHELL", "PWD", "HOSTNAME", "SECRET_KEY", "DATABASE_URL",
    "PYTHONPATH", "LD_PRELOAD", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
}  # fmt: skip


def _platform_names() -> set[str]:
    return {name.upper() for name in Settings.model_fields}


def check_name(value: str | None) -> str | None:
    """A variable name as typed, checked; None when empty. Raises ValueError if not allowed."""
    if value is None:
        return None
    name = value.strip().upper()
    if not name:
        return None
    if not NAME.match(name):
        raise ValueError(
            f"'{value.strip()}' is not a variable name: use capitals, digits and _ "
            "(e.g. ROAM_PASSWORD)."
        )
    if name in _BLOCKED or name in _platform_names() or name.startswith(_BLOCKED_PREFIXES):
        raise ValueError(f"{name} is one of the platform's own settings; use a supplier name.")
    return name


def _env_file() -> Path:
    file = Settings.model_config.get("env_file") or ".env"
    return Path(str(file))


def lookup(name: str | None) -> str | None:
    """The variable's value, or None when it is not set (or set empty)."""
    if not name:
        return None
    value = os.environ.get(name)
    if value is None:
        path = _env_file()
        if path.is_file():
            value = dotenv_values(path).get(name)
    if value is None or not value.strip():
        return None
    return value


def private_key(name: str | None) -> str | None:
    """A private key from a variable: the key itself (\\n allowed for line breaks), or the path
    of a key file on the server."""
    value = lookup(name)
    if value is None:
        return None
    value = value.strip()
    if "-----BEGIN" in value:
        return value.replace("\\n", "\n")
    path = Path(value).expanduser()
    if path.is_file():
        return path.read_text(encoding="utf-8")
    return value


def is_set(name: str | None) -> bool:
    return lookup(name) is not None
