"""Orders of Development keys, in the sandbox database (see models.ApiTestOrder).

They look like real ones to the caller, but nothing is charged, no stock is used and nobody is
emailed. The eSIMs are made up: their activation codes point at an address that doesn't exist.
"""

from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ApiTestOrder
from app.models.base import utcnow

SMDP = "smdp.test.invalid"


def _iccid() -> str:
    return "8999" + "".join(secrets.choice("0123456789") for _ in range(15))


def made_up_esim() -> tuple[str, dict[str, str]]:
    match = f"TEST-{secrets.token_hex(6).upper()}"
    code = f"LPA:1${SMDP}${match}"
    return _iccid(), {
        "activation_code": code, "smdp_address": SMDP, "matching_id": match,
        "ios_install_url": "https://esimsetup.apple.com/esim_qrcode_provisioning?carddata="
        + quote(code, safe=""),
    }  # fmt: skip


def number() -> str:
    return "TEST-" + "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(7))


def add(db: Session, tenant_id: uuid.UUID, api: str, status: str, data: dict[str, Any],
        reference: str | None = None) -> ApiTestOrder:  # fmt: skip
    o = ApiTestOrder(id=str(uuid.uuid4()), tenant_id=tenant_id, api=api, reference=reference,
                     access_key=secrets.token_urlsafe(24), status=status, data=data)  # fmt: skip
    db.add(o)
    db.flush()
    return o


def b2b_order(db: Session, tenant_id: uuid.UUID, plan: dict[str, Any], *, reference: str,
              email: str, country: str | None, status: str) -> ApiTestOrder:  # fmt: skip
    iccid, install = made_up_esim() if status == "delivered" else (None, None)
    return add(db, tenant_id, "b2b", status, {
        "number": number(), "plan_id": plan["id"], "plan_name": plan["name"],
        "data": plan["data"], "validity_days": plan["validity_days"], "country": country,
        "price": plan["price"], "currency": plan["currency"], "customer_email": email.lower(),
        "iccid": iccid, "install": install,
    }, reference)  # fmt: skip


def by_reference(db: Session, tenant_id: uuid.UUID, api: str, ref: str) -> ApiTestOrder | None:
    return db.scalar(select(ApiTestOrder).where(
        ApiTestOrder.tenant_id == tenant_id, ApiTestOrder.api == api,
        ApiTestOrder.reference == ref))  # fmt: skip


def recent(db: Session, tenant_id: uuid.UUID, api: str, reference: str | None, limit: int,
           offset: int) -> list[ApiTestOrder]:  # fmt: skip
    q = select(ApiTestOrder).where(ApiTestOrder.tenant_id == tenant_id, ApiTestOrder.api == api)
    if reference:
        q = q.where(ApiTestOrder.reference == reference)
    return list(db.scalars(q.order_by(ApiTestOrder.created_at.desc(), ApiTestOrder.id)
                           .limit(limit).offset(offset)))  # fmt: skip


def get(db: Session, tenant_id: uuid.UUID, api: str, order_id: str) -> ApiTestOrder | None:
    o = db.get(ApiTestOrder, order_id[:36])
    return o if o is not None and o.tenant_id == tenant_id and o.api == api else None


def esim(db: Session, tenant_id: uuid.UUID, iccid: str) -> dict[str, Any] | None:
    o = db.scalar(select(ApiTestOrder).where(
        ApiTestOrder.tenant_id == tenant_id, ApiTestOrder.api == "b2b",
        ApiTestOrder.status == "delivered", ApiTestOrder.data["iccid"].as_string() == iccid
    ).limit(1))  # fmt: skip
    if o is None:
        return None
    return {"iccid": iccid, "status": "assigned", "install": o.data["install"], "plans": [{
        "order_number": o.data["number"], "plan_name": o.data["plan_name"], "status": "ready",
        "data_mb": None, "data_used_mb": None, "validity_days": o.data["validity_days"],
        "activated_at": None, "expires_at": None, "last_used_at": None,
    }]}  # fmt: skip


# ---------------------------------------------------------------- B2C customers

# A customer's saved details are a row of their own, beside the orders.
_PROFILE = "b2cme"


def of_customer(db: Session, tenant_id: uuid.UUID, email: str) -> list[ApiTestOrder]:
    """A Development customer's orders, newest first."""
    return list(db.scalars(select(ApiTestOrder).where(
        ApiTestOrder.tenant_id == tenant_id, ApiTestOrder.api == "b2c",
        ApiTestOrder.data["email"].as_string() == email,
    ).order_by(ApiTestOrder.created_at.desc(), ApiTestOrder.id).limit(200)))  # fmt: skip


def _profile_row(db: Session, tenant_id: uuid.UUID, email: str) -> ApiTestOrder | None:
    return by_reference(db, tenant_id, _PROFILE, hashlib.sha256(email.encode()).hexdigest())


def profile(db: Session, tenant_id: uuid.UUID, email: str) -> dict[str, Any]:
    row = _profile_row(db, tenant_id, email)
    return dict(row.data) if row is not None else {}


def save_profile(db: Session, tenant_id: uuid.UUID, email: str, data: dict[str, Any]) -> bool:
    """Keep what the customer said about themselves. True when they are new."""
    row = _profile_row(db, tenant_id, email)
    if row is None:
        add(db, tenant_id, _PROFILE, "customer", data,
            hashlib.sha256(email.encode()).hexdigest())  # fmt: skip
        return True
    row.data = {**row.data, **data}
    db.flush()
    return False


def usage(o: ApiTestOrder) -> dict[str, Any]:
    """A test plan's state: ready until it is activated, then active until its days are over."""
    at = datetime.fromisoformat(o.data["activated_at"]) if o.data.get("activated_at") else None
    days = o.data["validity_days"]
    end = at + timedelta(days=days) if at and days else None
    status = "ready" if at is None else "expired" if end and end < utcnow() else "active"
    return {"status": status, "data_mb": o.data.get("data_mb"),
            "data_unlimited": bool(o.data.get("data_unlimited")),
            "data_used_mb": 0.0 if at else None, "activated_at": at, "expires_at": end}  # fmt: skip
