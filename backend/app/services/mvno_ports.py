"""Numbers moving in and out of the MVNO.

  port in   the customer brings a number: the old operator's name, and the code or account number
            it gave them. Done: the subscription's SIM carries that number.
  port out  the customer leaves with their number: we give them a code for the new operator.
            Done: the subscription ends and the number is gone.

  requested -> submitted (with the network) -> scheduled (a date is known) -> completed
  and from any open step: rejected (with why) or cancelled

Asked for on the customer's own portal, from the customer's profile, or by customer care on a
ticket. The networks' own porting systems aren't connected, so people move a request on by hand.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.crypto import Encryptor
from app.models import MvnoPortRequest, MvnoSim, MvnoSubscription
from app.models.base import utcnow
from app.models.mvno import PORT_KINDS, PORT_OPEN, PORT_SOURCES
from app.services import mvno_billing as billing
from app.services.mvno import MvnoError
from app.services.mvno_sims import number

NEXT: dict[str, tuple[str, ...]] = {
    "requested": ("submitted", "scheduled", "completed", "rejected", "cancelled"),
    "submitted": ("scheduled", "completed", "rejected", "cancelled"),
    "scheduled": ("completed", "rejected", "cancelled"),
}
WORDS = {
    "requested": "We have your request",
    "submitted": "We've sent it to the network",
    "scheduled": "A date is set",
    "completed": "Done",
    "rejected": "It couldn't be done",
    "cancelled": "Cancelled",
}


def crypto(settings: Settings) -> Encryptor:
    return Encryptor(settings.app_secret_key.get_secret_value(), "mvno-ports")


def code_of(settings: Settings, p: MvnoPortRequest) -> str | None:
    return crypto(settings).decrypt(p.code_enc) if p.code_enc else None


def _text(v: Any, n: int) -> str | None:
    return (str(v).strip()[:n] or None) if v is not None else None


def request(db: Session, settings: Settings, s: MvnoSubscription, kind: str, *, source: str,
            actor: str, msisdn: str | None = None, operator: str | None = None,
            account_number: str | None = None, code: str | None = None,
            wanted_on: date | None = None, note: str | None = None,
            ticket_id: str | None = None) -> MvnoPortRequest:  # fmt: skip
    if kind not in PORT_KINDS or source not in PORT_SOURCES:
        raise MvnoError("Pick port in or port out.")
    if s.status not in ("pending_payment", "pending_kyc", "awaiting_sim", "shipping", "active",
                        "past_due", "suspended"):  # fmt: skip
        raise MvnoError("This subscription has ended.")
    if db.scalar(select(MvnoPortRequest.id).where(
        MvnoPortRequest.subscription_id == s.id, MvnoPortRequest.status.in_(PORT_OPEN))
    ):  # fmt: skip
        raise MvnoError("A number transfer is already under way for this subscription.")
    if wanted_on is not None and wanted_on < date.today():
        raise MvnoError("The date you want can't be in the past.")
    operator, account_number, code = _text(operator, 80), _text(account_number, 60), _text(code, 60)
    if kind == "in":
        phone = number(msisdn)
        if phone == s.msisdn:
            raise MvnoError("The subscription has this number already.")
        if not operator:
            raise MvnoError("Which operator is the number with now?")
        if not code and not account_number:
            raise MvnoError("Enter the transfer code or account number from the old operator.")
        _number_free(db, phone, s)
    else:
        if not s.msisdn:
            raise MvnoError("This subscription has no number yet.")
        phone = s.msisdn
        code = None  # ours to give, not the customer's
    p = MvnoPortRequest(
        id=str(uuid.uuid4()), tenant_id=s.tenant_id, subscription_id=s.id, kind=kind,
        status="requested", msisdn=phone, operator=operator, account_number=account_number,
        code_enc=crypto(settings).encrypt(code) if code else None, source=source,
        ticket_id=ticket_id, wanted_on=wanted_on, note=_text(note, 500), created_by=actor,
        updated_by=actor,
    )  # fmt: skip
    db.add(p)
    where = {"portal": "the customer's portal", "customer_profile": "the customer profile",
             "customer_care": "customer care"}[source]  # fmt: skip
    billing.event(db, s, "port", f"Port {kind} of {phone} asked for from {where}.", actor)
    db.flush()
    return p


def _number_free(db: Session, phone: str, s: MvnoSubscription) -> None:
    held = db.scalar(select(MvnoSim).where(MvnoSim.msisdn == phone))
    if held is not None and held.id != s.sim_id and held.status not in ("ported_out", "terminated"):
        raise MvnoError(f"{phone} is already on another SIM here.")
    other = db.scalar(select(MvnoPortRequest.id).where(
        MvnoPortRequest.msisdn == phone, MvnoPortRequest.kind == "in",
        MvnoPortRequest.status.in_(PORT_OPEN), MvnoPortRequest.subscription_id != s.id,
    ))  # fmt: skip
    if other is not None:
        raise MvnoError(f"{phone} is already being brought in.")


def move(db: Session, settings: Settings, send: billing.Send, p: MvnoPortRequest,
         s: MvnoSubscription, status: str, *, actor: str, scheduled_on: date | None = None,
         code: str | None = None, note: str | None = None, base_url: str = "") -> None:  # fmt: skip
    """The next step of a request. Completing it changes the number, or ends the subscription."""
    same = status == p.status and status in PORT_OPEN  # a new date, code or note only
    if not same and status not in NEXT.get(p.status, ()):
        raise MvnoError(f"This transfer is {p.status} and can't be set to {status}.")
    note = _text(note, 500)
    if status == "rejected" and not note:
        raise MvnoError("Say why it was rejected: the customer is told.")
    if status == "scheduled" and scheduled_on is None and p.scheduled_on is None:
        raise MvnoError("Enter the date of the transfer.")
    if scheduled_on is not None:
        p.scheduled_on = scheduled_on
    if code := _text(code, 60):
        p.code_enc = crypto(settings).encrypt(code)
    p.note, p.updated_by = note or p.note, actor
    if status == "completed":
        if s.status == "pending_payment":
            raise MvnoError("The subscription isn't paid yet.")
        if p.kind == "in":
            _in(db, p, s, actor)
        else:
            billing.just_paid(db, settings, s)  # nobody should pay for it after today
            _out(db, p, s, actor)
    p.status = status
    if status not in PORT_OPEN:
        p.closed_at = utcnow()
    billing.event(db, s, "port", f"Port {p.kind} of {p.msisdn}: {status}."
                  + (f" {note}" if note else ""), actor)  # fmt: skip
    db.flush()
    billing.mail_to(
        db, settings, send, s, "customer_mvno_port", base_url, phone_number=p.msisdn,
        transfer="Bringing your number" if p.kind == "in" else "Taking your number with you",
        status=WORDS[status], details=_details(settings, p),
    )  # fmt: skip


def _details(settings: Settings, p: MvnoPortRequest) -> str:
    out = []
    if p.status == "scheduled" and p.scheduled_on:
        out.append(f"Date: {p.scheduled_on.strftime('%-d %b %Y')}.")
    if p.kind == "out" and p.status in PORT_OPEN and p.code_enc:
        out.append("Your transfer code is in your account. Give it to your new operator.")
    if p.note and p.status in ("rejected", "cancelled"):
        out.append(p.note)
    if p.status == "completed":
        out.append("Your number works on your new SIM now." if p.kind == "in" else
                   "Your number has moved and your subscription has ended.")  # fmt: skip
    return " ".join(out)


def _in(db: Session, p: MvnoPortRequest, s: MvnoSubscription, actor: str) -> None:
    sim = db.get(MvnoSim, s.sim_id) if s.sim_id else None
    if sim is None:
        raise MvnoError("The subscription has no SIM yet, so there is nothing to put the number"
                        " on.")  # fmt: skip
    _number_free(db, p.msisdn, s)
    old = db.scalar(select(MvnoSim).where(MvnoSim.msisdn == p.msisdn, MvnoSim.id != sim.id))
    if old is not None:  # it left us once and comes back
        old.msisdn = None
        db.flush()
    billing.event(db, s, "number", f"Number changed from {s.msisdn} to {p.msisdn}.", actor)
    sim.msisdn = s.msisdn = p.msisdn


def _out(db: Session, p: MvnoPortRequest, s: MvnoSubscription, actor: str) -> None:
    where = f" to {p.operator}" if p.operator else ""
    billing.end(db, s, "ported_out", f"The customer took {p.msisdn}{where}.", actor)
