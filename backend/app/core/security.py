"""Password hashing (Argon2id), password policy and TOTP two-factor codes."""

from __future__ import annotations

import time

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

_hasher = PasswordHasher()  # Argon2id with the library's current recommended parameters

# A real hash of a random string, so a login for an unknown email takes as long as a real one.
_DUMMY_HASH = _hasher.hash("timing-equaliser-not-a-password")

MIN_PASSWORD_LENGTH = 12
TOTP_ISSUER_FALLBACK = "KK BSS"


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    return _hasher.check_needs_rehash(password_hash)


def password_problems(password: str, *, email: str | None = None) -> list[str]:
    """Return human-readable reasons a password is too weak (empty list = acceptable)."""
    problems: list[str] = []
    if len(password) < MIN_PASSWORD_LENGTH:
        problems.append(f"Use at least {MIN_PASSWORD_LENGTH} characters.")
    if len(password) > 128:
        problems.append("Use at most 128 characters.")
    classes = sum(
        [
            any(c.islower() for c in password),
            any(c.isupper() for c in password),
            any(c.isdigit() for c in password),
            any(not c.isalnum() for c in password),
        ]
    )
    if classes < 3:
        problems.append("Mix at least three of: lower case, upper case, digits, symbols.")
    if email and email.split("@")[0].lower() in password.lower():
        problems.append("Do not include your email name in the password.")
    return problems


def new_totp_secret() -> str:
    return pyotp.random_base32()


def totp_uri(secret: str, account: str, issuer: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(
        name=account, issuer_name=issuer or TOTP_ISSUER_FALLBACK
    )


def verify_totp(secret: str, code: str, *, last_step: int | None) -> int | None:
    """Check a 6-digit code (allowing one step of clock drift) and refuse replays.

    Returns the matched time step on success, so the caller can store it and reject the
    same code being used twice; returns None on failure.
    """
    code = code.strip().replace(" ", "")
    if not (len(code) == 6 and code.isdigit()):
        return None
    totp = pyotp.TOTP(secret)
    now_step = int(time.time()) // totp.interval
    for step in (now_step - 1, now_step, now_step + 1):
        if last_step is not None and step <= last_step:
            continue
        if totp.at(step * totp.interval) == code:
            return step
    return None
