"""Platform-wide sign-in security switches (Settings > Security)."""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.models import SystemSetting

TWO_FACTOR_KEY = "security.two_factor"


def two_factor_enabled(db: Session) -> bool:
    """On unless a Super Admin switched it off (e.g. while developing)."""
    row = db.get(SystemSetting, TWO_FACTOR_KEY)
    return not (
        row is not None and isinstance(row.value, dict) and row.value.get("enabled") is False
    )


def set_two_factor(db: Session, enabled: bool) -> None:
    row = db.get(SystemSetting, TWO_FACTOR_KEY)
    if row is None:
        db.add(SystemSetting(key=TWO_FACTOR_KEY, value={"enabled": enabled}))
    else:
        row.value = {"enabled": enabled}
    db.flush()
