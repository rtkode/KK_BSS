"""The working parts of the sign-in protections (see services/signin_policy):

- known browsers (a long-lived cookie; only its hash is stored),
- the picture puzzle (CAPTCHA) asked after repeated failures,
- the "Lock my account" link sent in sign-in emails,
- counting recent failures, and describing a browser for people.
"""

from __future__ import annotations

import contextlib
import io
import json
import random
import secrets
import threading
import time
import uuid
from base64 import b64encode
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path

from cryptography.fernet import InvalidToken
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor, new_token, sha256_hex
from app.models import AuditLog, User, UserDevice
from app.models.base import utcnow
from app.services.signin_policy import SignInPolicy

DEVICE_COOKIE = "kk_device"
DEVICE_COOKIE_DAYS = 400
FAILURE_WINDOW = timedelta(minutes=15)
FAILURE_ACTIONS = ("auth.login_failed", "auth.captcha_failed")
LOCK_LINK_DAYS = 14
CAPTCHA_MINUTES = 10
_CAPTCHA_LETTERS = "ACDEFHJKMNPRTUVWXY3479"


# ---------------------------------------------------------------- known browsers


def device_hash(token: str | None) -> str | None:
    return sha256_hex(f"device:{token}") if token else None


def find_device(db: Session, user: User, token: str | None) -> UserDevice | None:
    h = device_hash(token)
    if h is None:
        return None
    return db.scalar(
        select(UserDevice).where(UserDevice.user_id == user.id, UserDevice.token_hash == h)
    )


def is_new(
    db: Session, policy: SignInPolicy, user: User, token: str | None, country: str | None
) -> bool:
    """A browser (or, with new_country, a country) this person hasn't signed in from. The very
    first sign-in of a new person isn't new: there's nothing to compare it with."""
    row = find_device(db, user, token)
    if row is None:
        has_any = db.scalar(
            select(func.count()).select_from(UserDevice).where(UserDevice.user_id == user.id)
        )
        return bool(has_any) or user.last_login_at is not None
    return bool(policy.new_country and country and row.country and row.country != country)


def remember(
    db: Session,
    user: User,
    token: str | None,
    *,
    ip: str | None,
    country: str | None,
    user_agent: str | None,
) -> str:
    """Record (or refresh) this browser for the person. Returns the cookie value to keep."""
    token = token or new_token()
    row = find_device(db, user, token)
    now = utcnow()
    if row is None:
        row = UserDevice(
            user_id=user.id, token_hash=device_hash(token) or "", created_at=now, last_seen_at=now
        )
        db.add(row)
    row.last_seen_at = now
    row.ip = ip
    row.country = country or row.country
    row.user_agent = (user_agent or "")[:255] or None
    db.flush()
    return token


# ---------------------------------------------------------------- failures and the puzzle


def recent_failures(db: Session, *, ip: str | None, email: str | None) -> int:
    """Failed sign-ins in the last 15 minutes from this address or for this email."""
    conds = []
    if ip:
        conds.append(AuditLog.ip == ip)
    if email:
        conds.append(AuditLog.actor_email == email[:254])
    if not conds:
        return 0
    return int(
        db.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(
                AuditLog.action.in_(FAILURE_ACTIONS),
                AuditLog.created_at > utcnow() - FAILURE_WINDOW,
                or_(*conds),
            )
        )
        or 0
    )


def login_failures_since(db: Session, email: str, since: datetime) -> int:
    """Wrong passwords or codes for this email since a moment (for the lockout)."""
    return int(
        db.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(
                AuditLog.action == "auth.login_failed",
                AuditLog.actor_email == email[:254],
                AuditLog.created_at > since,
            )
        )
        or 0
    )


def captcha_needed(db: Session, policy: SignInPolicy, *, ip: str | None, email: str | None) -> bool:
    if not (policy.limits and policy.captcha):
        return False
    return recent_failures(db, ip=ip, email=email) >= policy.captcha_after


@dataclass
class Captcha:
    token: str
    image: str  # data: URL of a PNG


_used: dict[str, float] = {}
_used_lock = threading.Lock()


def _captcha_crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "captcha")


def _font(size: int):  # type: ignore[no-untyped-def]
    from PIL import ImageFont

    path = Path(__file__).resolve().parent.parent / "data" / "fonts" / "Inter.ttf"
    try:
        f = ImageFont.truetype(str(path), size)
        with contextlib.suppress(Exception):  # a font without a weight axis
            f.set_variation_by_axes([700])
        return f
    except OSError:
        return ImageFont.load_default()


def new_captcha(settings: Settings) -> Captcha:
    """Five letters drawn slightly twisted on a noisy background."""
    from PIL import Image, ImageDraw, ImageFilter

    text = "".join(secrets.choice(_CAPTCHA_LETTERS) for _ in range(5))
    rnd = random.Random(secrets.randbits(64))  # noqa: S311  (noise only, not the letters)
    w, h = 220, 70
    img = Image.new("RGB", (w, h), (246, 247, 249))
    draw = ImageDraw.Draw(img)
    for _ in range(9):
        draw.line(
            [(rnd.randint(0, w), rnd.randint(0, h)), (rnd.randint(0, w), rnd.randint(0, h))],
            fill=(rnd.randint(150, 210),) * 3,
            width=rnd.choice((1, 2)),
        )
    font = _font(38)
    x = 14
    for ch in text:
        glyph = Image.new("RGBA", (50, 60), (0, 0, 0, 0))
        ImageDraw.Draw(glyph).text(
            (6, 4), ch, font=font, fill=(rnd.randint(20, 70), rnd.randint(30, 80), 110, 255)
        )
        glyph = glyph.rotate(rnd.uniform(-28, 28), resample=Image.Resampling.BICUBIC)
        img.paste(glyph, (x, rnd.randint(0, 12)), glyph)
        x += rnd.randint(36, 42)
    for _ in range(260):
        img.putpixel((rnd.randrange(w), rnd.randrange(h)), (rnd.randint(90, 200),) * 3)
    img = img.filter(ImageFilter.SMOOTH)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    payload = json.dumps({"a": text, "n": secrets.token_hex(8), "e": time.time() + 600})
    return Captcha(
        token=_captcha_crypto(settings).encrypt(payload),
        image="data:image/png;base64," + b64encode(buf.getvalue()).decode(),
    )


def check_captcha(settings: Settings, token: str | None, answer: str | None) -> bool:
    """Right answer, not expired, not used before. Each puzzle works once."""
    if not token or not answer:
        return False
    try:
        data = json.loads(_captcha_crypto(settings).decrypt(token))
    except (InvalidToken, ValueError):
        return False
    now = time.time()
    if float(data.get("e", 0)) < now:
        return False
    with _used_lock:
        for k in [k for k, exp in _used.items() if exp < now]:
            _used.pop(k, None)
        if token in _used:
            return False
        _used[token] = float(data["e"])
    return secrets.compare_digest(
        str(data.get("a", "")).upper().encode(), answer.strip().upper().replace(" ", "").encode()
    )


# ---------------------------------------------------------------- "Lock my account" link


def _lock_crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "account-lock")


def lock_token(settings: Settings, user: User) -> str:
    return _lock_crypto(settings).encrypt(json.dumps({"u": str(user.id), "t": time.time()}))


def user_for_lock(db: Session, settings: Settings, token: str) -> User | None:
    try:
        data = json.loads(_lock_crypto(settings).decrypt(token))
        user_id = uuid.UUID(data["u"])
    except (InvalidToken, ValueError, KeyError, TypeError):
        return None
    if float(data.get("t", 0)) < time.time() - LOCK_LINK_DAYS * 86400:
        return None
    return db.get(User, user_id)


# ---------------------------------------------------------------- describing a browser


def describe(user_agent: str | None) -> str:
    """'Chrome on macOS' and the like, for emails and the devices list."""
    ua = user_agent or ""
    browser = next(
        (
            name
            for key, name in (
                ("Edg/", "Edge"),
                ("OPR/", "Opera"),
                ("Firefox/", "Firefox"),
                ("Chrome/", "Chrome"),
                ("Safari/", "Safari"),
            )
            if key in ua
        ),
        None,
    )
    system = next(
        (
            name
            for key, name in (
                ("iPhone", "iPhone"),
                ("iPad", "iPad"),
                ("Android", "Android"),
                ("Windows", "Windows"),
                ("Mac OS X", "macOS"),
                ("Linux", "Linux"),
            )
            if key in ua
        ),
        None,
    )
    if browser and system:
        return f"{browser} on {system}"
    return browser or system or "Unknown browser"
