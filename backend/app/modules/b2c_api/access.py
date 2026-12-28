"""Who calls the B2C API: the key, and the storefront's customer when one is signed in."""

from __future__ import annotations

import base64
import hashlib
import hmac
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.deps import DbDep, client_ip
from app.models import ApiEnvironment, Customer, CustomerSim, SimCard
from app.modules.partner_api.router import PartnerApiError, PartnerContext, check_key
from app.services import api_keys, business_types
from app.services import customer_auth as auth

B2C_API_PREFIX = "/store-api/b2c/v1"
SIGNED_OUT = "Sign the customer in first, and send their token as: Authorization: Bearer <token>."


def get_b2c(request: Request, db: DbDep) -> PartnerContext:
    token = (request.headers.get("x-api-key") or "").strip()
    if not token:
        raise PartnerApiError("missing_key", "Send your B2C API key in the X-Api-Key header.")
    who = check_key(request, db, token, "b2c")
    if not api_keys.website_allowed(who.credential, request.headers.get("origin")):
        raise PartnerApiError(
            "website_not_allowed", "This website isn't on the key's list of websites.", 403
        )
    if not business_types.storefront_allowed(db, who.tenant.id):
        raise PartnerApiError("api_not_enabled", "This account doesn't sell to consumers.", 403)
    return who


B2CDep = Annotated[PartnerContext, Depends(get_b2c)]


def is_test(who: PartnerContext) -> bool:
    return who.environment is ApiEnvironment.SANDBOX


def caller(request: Request, who: PartnerContext) -> str:
    """Who to count tries for: a visitor in a browser, else the client's own server."""
    if request.headers.get("origin"):
        return f"b2c:{client_ip(request)}"
    return f"b2c:{who.credential.public_id}:{client_ip(request)}"


# ---------------------------------------------------------------- the signed-in customer


def bearer(request: Request) -> str | None:
    h = request.headers.get("authorization") or ""
    return h[7:].strip() or None if h.lower().startswith("bearer ") else None


def _sign(settings: Settings, who: PartnerContext, email: str) -> str:
    key = settings.app_secret_key.get_secret_value().encode()
    msg = f"b2c-test-customer:{who.tenant.id}:{email}".encode()
    return hmac.new(key, msg, hashlib.sha256).hexdigest()


def test_token(settings: Settings, who: PartnerContext, email: str) -> str:
    name = base64.urlsafe_b64encode(email.encode()).decode().rstrip("=")
    return f"test.{name}.{_sign(settings, who, email)}"


def test_email(request: Request, settings: Settings, who: PartnerContext) -> str:
    """The Development customer a token is for."""
    parts = (bearer(request) or "").split(".")
    if len(parts) == 3 and parts[0] == "test":
        try:
            email = base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4)).decode()
        except ValueError:
            email = ""
        if hmac.compare_digest(_sign(settings, who, email).encode(), parts[2].encode()):
            return email
    raise PartnerApiError("signed_out", SIGNED_OUT, 401)


def signed_in(request: Request, db: Session, who: PartnerContext) -> Customer:
    c = auth.current(db, who.tenant.id, bearer(request))
    if c is None:
        raise PartnerApiError("signed_out", SIGNED_OUT, 401)
    return c


def own_esims(db: Session, c: Customer, iccid: str | None = None) -> list[SimCard]:
    q = (
        select(SimCard).join(CustomerSim, CustomerSim.sim_id == SimCard.id)
        .where(CustomerSim.customer_id == c.id, CustomerSim.tenant_id == c.tenant_id,
               SimCard.form_factor == "esim")
        .order_by(CustomerSim.assigned_at.desc(), SimCard.iccid)
    )  # fmt: skip
    if iccid is not None:
        q = q.where(SimCard.iccid == iccid)
    return list(db.scalars(q.limit(100)))


def own_esim(db: Session, c: Customer, iccid: str) -> SimCard:
    found = own_esims(db, c, iccid)
    if not found:  # the same answer for someone else's eSIM as for one that doesn't exist
        raise PartnerApiError("not_found")
    return found[0]
