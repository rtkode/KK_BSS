"""Languages the platform speaks.

Each language is one file in app/locales/<code>.json (en.json, es.json, ...). Adding a language
is adding a file: it shows up as a choice once the web app has a matching file in
frontend/src/i18n/locales/. A backend file only needs a "name"; anything it leaves out (an
email's wording, for example) falls back to English.

    {
      "name": "Español",
      "mail": {
        "templates": {"welcome_user": {"subject": "...", "body": "...", "button_label": "..."}},
        "layout": {"footer_text": "...", "below_footer_text": "..."}
      }
    }
"""

from __future__ import annotations

import json
import re
import uuid
from functools import cache
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

DEFAULT_LANGUAGE = "en"
LOCALES_DIR = Path(__file__).resolve().parent.parent / "locales"
_CODE_RE = re.compile(r"^[a-z]{2,3}(-[A-Z]{2})?$")


@cache
def catalog() -> dict[str, dict[str, Any]]:
    """Every language file, by code. English is always there."""
    out: dict[str, dict[str, Any]] = {DEFAULT_LANGUAGE: {"name": "English"}}
    for path in sorted(LOCALES_DIR.glob("*.json")):
        if _CODE_RE.match(path.stem):
            out[path.stem] = json.loads(path.read_text(encoding="utf-8"))
    return out


def languages() -> dict[str, str]:
    """Code -> the language's own name (e.g. "es" -> "Español")."""
    return {code: str(data.get("name") or code) for code, data in catalog().items()}


def supported(code: str | None) -> bool:
    return code is not None and code in catalog()


def normalize(code: str | None) -> str | None:
    """A supported code, or None (blank or unknown)."""
    code = (code or "").strip()
    return code if supported(code) else None


def section(language: str, *path: str) -> dict[str, Any]:
    """A nested part of a language file, e.g. section("es", "mail", "templates")."""
    node: Any = catalog().get(language, {})
    for key in path:
        node = node.get(key, {}) if isinstance(node, dict) else {}
    return node if isinstance(node, dict) else {}


def account_language(db: Session, tenant_id: uuid.UUID | None) -> str:
    """An account's default language: its own setting, else the nearest account above."""
    from app.models import Branding
    from app.services.tenancy import ancestor_ids

    if tenant_id is None:
        return DEFAULT_LANGUAGE
    for tid in [tenant_id, *ancestor_ids(db, tenant_id)]:
        b = db.get(Branding, tid)
        if b is not None and supported(b.default_language):
            return str(b.default_language)
    return DEFAULT_LANGUAGE


def user_language(db: Session, user: Any) -> str:
    """The language a user reads: their own choice, else their account's default."""
    if supported(getattr(user, "language", None)):
        return str(user.language)
    return account_language(db, getattr(user, "tenant_id", None))
