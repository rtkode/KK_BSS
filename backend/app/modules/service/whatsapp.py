"""WhatsApp webhooks: agents' messages to a bot's WhatsApp Business number.

    GET  /store-api/v1/whatsapp/{webhook_key}          Meta checks the address (hub.challenge)
    POST /store-api/v1/whatsapp/{webhook_key}          Meta Cloud API messages and statuses
    POST /store-api/v1/whatsapp/{webhook_key}/twilio   Twilio incoming messages

Each request is checked: Meta signs the body with the app secret (X-Hub-Signature-256), Twilio
signs the address and form with the auth token (X-Twilio-Signature). The work is in
services/service_whatsapp.
"""

from __future__ import annotations

import hmac
import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import PlainTextResponse, Response
from sqlalchemy import select

from app.core.deps import DbDep, SettingsDep
from app.models import ServiceWhatsApp
from app.services import service_whatsapp as wa_svc

log = logging.getLogger(__name__)
router = APIRouter(tags=["chat"], include_in_schema=False)


def _wa(db: DbDep, key: str) -> ServiceWhatsApp:
    wa = db.scalar(select(ServiceWhatsApp).where(ServiceWhatsApp.webhook_key == key))
    if wa is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    return wa


@router.get(f"{wa_svc.WEBHOOK_PATH}/{{key}}")
def meta_verify(
    key: str,
    db: DbDep,
    mode: str | None = Query(None, alias="hub.mode"),
    token: str | None = Query(None, alias="hub.verify_token"),
    challenge: str | None = Query(None, alias="hub.challenge"),
) -> Response:
    wa = _wa(db, key)
    if (
        mode == "subscribe"
        and token
        and hmac.compare_digest(token.encode(), (wa.verify_token or "").encode())
    ):
        return PlainTextResponse(challenge or "")
    raise HTTPException(status.HTTP_403_FORBIDDEN, "bad_token")


def _text_of(m: dict[str, Any]) -> str | None:
    kind = m.get("type")
    if kind == "text":
        return str((m.get("text") or {}).get("body") or "")
    if kind == "button":
        return str((m.get("button") or {}).get("text") or "")
    if kind == "interactive":
        i = m.get("interactive") or {}
        r = i.get("button_reply") or i.get("list_reply") or {}
        return str(r.get("title") or "")
    return None


@router.post(f"{wa_svc.WEBHOOK_PATH}/{{key}}")
async def meta_event(
    key: str, request: Request, db: DbDep, settings: SettingsDep
) -> dict[str, Any]:
    raw = await request.body()
    wa = _wa(db, key)
    app_secret = wa_svc.secret(settings, wa.app_secret_enc)
    if not app_secret:
        # Without it anyone who learns this address could write as an agent.
        log.warning("WhatsApp message refused: no Meta app secret saved for this bot")
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_configured")
    if not wa_svc.meta_signature_ok(app_secret, raw, request.headers.get("x-hub-signature-256")):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "bad_signature")
    try:
        payload = await request.json()
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "bad_json") from exc
    done: list[str] = []
    for entry in payload.get("entry") or []:
        for change in entry.get("changes") or []:
            value = change.get("value") or {}
            names = {
                str(c.get("wa_id")): (c.get("profile") or {}).get("name")
                for c in value.get("contacts") or []
            }
            for m in value.get("messages") or []:
                text = _text_of(m)
                sender = str(m.get("from") or "")
                if not sender:
                    continue
                if text is None:
                    text = ""
                    if m.get("type") not in ("reaction",):
                        wa_svc.send_unsupported(db, settings, wa, sender)
                    continue
                done.append(
                    wa_svc.handle_inbound(
                        db,
                        settings,
                        wa,
                        wa_svc.Inbound(
                            sender=sender,
                            text=text,
                            message_id=str(m.get("id") or ""),
                            reply_to=(m.get("context") or {}).get("id"),
                            name=names.get(sender),
                        ),
                    )
                )
            for s in value.get("statuses") or []:
                if s.get("status") == "failed":
                    errs = s.get("errors") or [{}]
                    e = errs[0]
                    wa.last_error = (
                        f"{e.get('title') or e.get('message') or 'failed'} (code {e.get('code')})"[
                            :500
                        ]
                    )
    return {"ok": True, "handled": done}


@router.post(f"{wa_svc.WEBHOOK_PATH}/{{key}}/twilio")
async def twilio_event(key: str, request: Request, db: DbDep, settings: SettingsDep) -> Response:
    wa = _wa(db, key)
    form = {k: str(v) for k, v in (await request.form()).items()}
    token = wa_svc.secret(settings, wa.twilio_auth_token_enc)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not_configured")
    urls = [str(request.url), wa_svc.webhook_url(settings, wa, str(request.base_url))]
    if request.headers.get("x-forwarded-proto") == "https":
        urls.append(str(request.url).replace("http://", "https://", 1))
    if not wa_svc.twilio_signature_ok(token, urls, form, request.headers.get("x-twilio-signature")):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "bad_signature")
    sender = form.get("From", "")
    if sender and form.get("MessageSid"):
        wa_svc.handle_inbound(
            db,
            settings,
            wa,
            wa_svc.Inbound(
                sender=sender,
                text=form.get("Body", ""),
                message_id=form["MessageSid"],
                reply_to=form.get("OriginalRepliedMessageSid") or None,
                name=form.get("ProfileName"),
            ),
        )
    # An empty TwiML answer: we reply through the API, not here.
    return Response("<Response></Response>", media_type="application/xml")
