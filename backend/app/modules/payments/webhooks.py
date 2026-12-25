"""Payment events from the providers (public, signed by the provider).

`POST /store-api/v1/payments/webhooks/stripe/<account gateway id>`

Each account's webhook has its own address and signing secret, so an event can only change
that account's orders. An event whose signature doesn't match is refused with 400 (the provider
shows it as failed in its dashboard, which helps when the secret is wrong).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, HTTPException, Request, status

from app.core.deps import DbDep, MailerDep, SettingsDep
from app.models import TenantPaymentGateway
from app.services import fulfilment, mvno_billing, stripe_api, wallets
from app.services import payments as svc
from app.services.stripe_api import StripeError

log = logging.getLogger("app.payments")
router = APIRouter(tags=["store"])
MAX_EVENT_BYTES = 512 * 1024


@router.post("/store-api/v1/payments/webhooks/stripe/{tg_id}", include_in_schema=False)
async def stripe_webhook(tg_id: str, request: Request, db: DbDep, settings: SettingsDep,
                         mailer: MailerDep) -> dict[str, str]:  # fmt: skip
    tg = db.get(TenantPaymentGateway, tg_id[:36])
    if tg is None or tg.gateway.provider != "stripe":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    payload = await request.body()
    if len(payload) > MAX_EVENT_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "too_large")
    secret = svc.read_secrets(settings, tg).get("webhook_secret")
    if not secret:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "no_webhook_secret")
    try:
        event = stripe_api.verify_event(payload, request.headers.get("stripe-signature"), secret)
    except StripeError as e:
        log.warning("Stripe webhook for %s refused: %s", tg_id, e.message)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "bad_signature") from None
    # Test-mode events must not touch a live set-up and the other way round.
    if bool(event.get("livemode")) != (tg.mode == "live"):
        return {"result": "ignored (other mode)"}
    result = svc.handle_event(db, tg, event)
    wallets.send_alerts(db, mailer.send)  # a sale that took a wallet below its alert level
    # Paid orders: the customer, an eSIM from stock and the customer's emails.
    fulfilment.run(db, settings, mailer.send, mailer.fallback_url, tenant_id=tg.tenant_id)
    # MVNO bills just paid: the SIM, the next period, a saved card.
    mvno_billing.follow_up(db, settings, mailer.send, mailer.fallback_url, tenant_id=tg.tenant_id)
    return {"result": result}
