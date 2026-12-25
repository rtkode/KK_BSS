"""The few calls we make to Stripe's API, and checking the signature on its webhooks.

Plain HTTPS with form-encoded bodies, as Stripe's API takes them, so no SDK is needed:

- `account`          who a secret key belongs to and whether it can take payments
- `create_webhook`   a webhook endpoint for payment events (returns its signing secret)
- `delete_webhook`
- `create_checkout`  a Checkout Session: Stripe's hosted payment page for one order
- `get_checkout`     a session's state, to confirm a payment without waiting for the webhook
- `expire_checkout`  close a payment page nobody finished
- `create_payment`, `confirm_payment`, `get_payment`  a charge on a customer's saved card
- `get_setup`, `get_method`  the card a customer saved
- `verify_event`     a webhook's Stripe-Signature header, then the event
"""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

API_VERSION = "2024-06-20"
TIMEOUT = 20
SIGNATURE_TOLERANCE = 300  # seconds


class StripeError(Exception):
    def __init__(self, message: str, status: int | None = None, code: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


def _flatten(data: dict[str, Any], prefix: str = "") -> list[tuple[str, str]]:
    """{"a": {"b": 1}, "c": [x, y]} -> a[b]=1, c[0]=x, c[1]=y (Stripe's form encoding)."""
    out: list[tuple[str, str]] = []
    for k, v in data.items():
        key = f"{prefix}[{k}]" if prefix else str(k)
        if v is None:
            continue
        if isinstance(v, dict):
            out += _flatten(v, key)
        elif isinstance(v, list | tuple):
            for i, item in enumerate(v):
                if isinstance(item, dict):
                    out += _flatten(item, f"{key}[{i}]")
                else:
                    out.append((f"{key}[{i}]", _str(item)))
        else:
            out.append((key, _str(v)))
    return out


def _str(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


def _call(
    base: str, secret: str, method: str, path: str, data: dict[str, Any] | None = None,
    idempotency_key: str | None = None,
) -> dict[str, Any]:  # fmt: skip
    url = base.rstrip("/") + path
    body = None
    if data and method == "GET":
        url += "?" + urllib.parse.urlencode(_flatten(data))
    elif data:
        body = urllib.parse.urlencode(_flatten(data)).encode()
    headers = {
        "Authorization": f"Bearer {secret}",
        "Stripe-Version": API_VERSION,
        "User-Agent": "KK-BSS/1.0",
    }
    if body is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    req = urllib.request.Request(url, data=body, method=method, headers=headers)  # noqa: S310
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:  # noqa: S310
            return json.loads(resp.read().decode() or "{}")  # type: ignore[no-any-return]
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read().decode()).get("error") or {}
        except (ValueError, OSError):
            err = {}
        msg = err.get("message") or f"Stripe answered {e.code}."
        if e.code == 401:
            msg = "Stripe did not accept this key. Check that it is copied in full."
        raise StripeError(msg, e.code, err.get("code")) from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise StripeError(f"Could not reach Stripe: {reason}.") from None
    except ValueError:
        raise StripeError("Stripe's answer could not be read.") from None


@dataclass
class Account:
    id: str
    name: str | None
    country: str | None
    default_currency: str | None
    charges_enabled: bool
    details_submitted: bool
    email: str | None


def account(base: str, secret: str) -> Account:
    a = _call(base, secret, "GET", "/v1/account")
    profile = a.get("business_profile") or {}
    dashboard = (a.get("settings") or {}).get("dashboard") or {}
    return Account(
        id=str(a.get("id") or ""),
        name=profile.get("name") or dashboard.get("display_name"),
        country=a.get("country"),
        default_currency=(a.get("default_currency") or "").upper() or None,
        charges_enabled=bool(a.get("charges_enabled")),
        details_submitted=bool(a.get("details_submitted")),
        email=a.get("email"),
    )


def create_webhook(base: str, secret: str, url: str, events: tuple[str, ...],
                   description: str) -> tuple[str, str]:  # fmt: skip
    """Returns (endpoint id, signing secret)."""
    w = _call(base, secret, "POST", "/v1/webhook_endpoints", {
        "url": url, "enabled_events": list(events), "description": description,
        "api_version": API_VERSION,
    })  # fmt: skip
    return str(w["id"]), str(w["secret"])


def delete_webhook(base: str, secret: str, endpoint_id: str) -> None:
    _call(base, secret, "DELETE", f"/v1/webhook_endpoints/{urllib.parse.quote(endpoint_id)}")


def create_checkout(base: str, secret: str, params: dict[str, Any],
                    idempotency_key: str) -> dict[str, Any]:  # fmt: skip
    return _call(base, secret, "POST", "/v1/checkout/sessions", params, idempotency_key)


def get_checkout(base: str, secret: str, session_id: str) -> dict[str, Any]:
    return _call(base, secret, "GET", f"/v1/checkout/sessions/{urllib.parse.quote(session_id)}")


def expire_checkout(base: str, secret: str, session_id: str) -> dict[str, Any]:
    path = f"/v1/checkout/sessions/{urllib.parse.quote(session_id)}/expire"
    return _call(base, secret, "POST", path)


def create_payment(base: str, secret: str, params: dict[str, Any],
                   idempotency_key: str) -> dict[str, Any]:  # fmt: skip
    """A PaymentIntent. Nothing is charged until it is confirmed."""
    return _call(base, secret, "POST", "/v1/payment_intents", params, idempotency_key)


def confirm_payment(base: str, secret: str, payment_id: str,
                    params: dict[str, Any]) -> dict[str, Any]:  # fmt: skip
    path = f"/v1/payment_intents/{urllib.parse.quote(payment_id)}/confirm"
    return _call(base, secret, "POST", path, params)


def get_payment(base: str, secret: str, payment_id: str) -> dict[str, Any]:
    return _call(base, secret, "GET", f"/v1/payment_intents/{urllib.parse.quote(payment_id)}")


def get_setup(base: str, secret: str, setup_id: str) -> dict[str, Any]:
    return _call(base, secret, "GET", f"/v1/setup_intents/{urllib.parse.quote(setup_id)}")


def get_method(base: str, secret: str, method_id: str) -> dict[str, Any]:
    return _call(base, secret, "GET", f"/v1/payment_methods/{urllib.parse.quote(method_id)}")


def sign(payload: bytes, secret: str, timestamp: int | None = None) -> str:
    """A Stripe-Signature header for a payload (used by tests and the local webhook check)."""
    t = int(time.time()) if timestamp is None else timestamp
    mac = hmac.new(secret.encode(), f"{t}.".encode() + payload, hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


def verify_event(payload: bytes, header: str | None, secret: str,
                 now: float | None = None) -> dict[str, Any]:  # fmt: skip
    """The event, if the signature is Stripe's and recent; StripeError otherwise."""
    if not header:
        raise StripeError("No Stripe-Signature header.")
    parts: dict[str, list[str]] = {}
    for item in header.split(","):
        k, _, v = item.strip().partition("=")
        parts.setdefault(k, []).append(v)
    try:
        t = int(parts.get("t", [""])[0])
    except ValueError:
        raise StripeError("Bad Stripe-Signature header.") from None
    expected = hmac.new(secret.encode(), f"{t}.".encode() + payload, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expected.encode(), v.encode()) for v in parts.get("v1", [])):
        raise StripeError("The signature does not match.")
    if abs((now or time.time()) - t) > SIGNATURE_TOLERANCE:
        raise StripeError("The event is too old.")
    try:
        return json.loads(payload.decode())  # type: ignore[no-any-return]
    except ValueError:
        raise StripeError("The event is not JSON.") from None
