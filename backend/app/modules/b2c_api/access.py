"""Who calls the B2C API: the account's own portal, from its server, with a secret key."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from app.core.deps import DbDep
from app.models import ApiEnvironment
from app.modules.partner_api.router import PartnerApiError, PartnerContext, check_key
from app.services import business_types

B2C_API_PREFIX = "/store-api/b2c/v1"


def get_b2c(request: Request, db: DbDep) -> PartnerContext:
    token = (request.headers.get("x-api-key") or "").strip()
    if not token:
        raise PartnerApiError("missing_key", "Send your B2C API key in the X-Api-Key header.")
    who = check_key(request, db, token, "b2c")
    # Browsers name the page they call from. The key opens every subscriber of the account, so a
    # page that holds it has given it to its visitors.
    if request.headers.get("origin"):
        raise PartnerApiError(
            "server_only", "Call this API from your server. A web page must never hold the key.",
            403,
        )  # fmt: skip
    if not business_types.storefront_allowed(db, who.tenant.id):
        raise PartnerApiError("api_not_enabled", "This account doesn't sell to consumers.", 403)
    return who


B2CDep = Annotated[PartnerContext, Depends(get_b2c)]


def is_test(who: PartnerContext) -> bool:
    return who.environment is ApiEnvironment.SANDBOX
