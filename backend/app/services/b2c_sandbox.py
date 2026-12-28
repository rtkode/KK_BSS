"""The B2C API's Development answers: the same shapes as services/b2c_portal, made up from the
test orders in the sandbox database. Starting a plan makes up three usage records, so a portal
can be built and tested to the end."""

from __future__ import annotations

import hashlib
import uuid
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ApiTestOrder
from app.models.base import utcnow
from app.services import api_sandbox, b2b_orders
from app.services.b2c_portal import CANNOT_START, SIM_STATES, span

API = "b2c"
STOCK = 5  # made-up eSIMs always free
_USED = ((12.5, "Test Mobile"), (30.25, "Test Mobile"), (4.0, "Sample Telecom"))  # MB, network


def _all(db: Session, tenant_id: uuid.UUID, *where: Any) -> list[ApiTestOrder]:
    return list(db.scalars(select(ApiTestOrder).where(
        ApiTestOrder.tenant_id == tenant_id, ApiTestOrder.api == API, *where
    ).order_by(ApiTestOrder.created_at, ApiTestOrder.id).limit(2000)))  # fmt: skip


def _text(key: str) -> Any:
    return ApiTestOrder.data[key].as_string()


def get(db: Session, tenant_id: uuid.UUID, plan: str, *,
        lock: bool = False) -> ApiTestOrder | None:  # fmt: skip
    o = api_sandbox.get(db, tenant_id, API, plan)
    if o is not None and lock:
        db.refresh(o, with_for_update=True)
    return o


def assign(db: Session, tenant_id: uuid.UUID, plan: dict[str, Any], *, reference: str,
           customer: dict[str, Any], iccid: str | None, status: str) -> ApiTestOrder:  # fmt: skip
    install = None
    if status == "delivered" and iccid is None:
        iccid, install = api_sandbox.made_up_esim()
    elif iccid is not None:
        held = _all(db, tenant_id, _text("iccid") == iccid, _text("email") == customer["email"])
        if not held:
            raise b2b_orders.OrderError(
                "esim_not_found", "This customer has no eSIM with this ICCID.", 404
            )
        install, status = held[0].data["install"], "delivered"
    keep = ("name", "data", "data_mb", "data_unlimited", "validity_days", "countries", "cost",
            "currency")  # fmt: skip
    return api_sandbox.add(db, tenant_id, API, status, {
        **{k: plan[k] for k in keep}, "plan_id": plan["id"], "email": customer["email"],
        "customer": customer, "iccid": iccid, "install": install,
    }, reference)  # fmt: skip


def _started(o: ApiTestOrder) -> datetime | None:
    at = o.data.get("activated_at")
    return datetime.fromisoformat(at) if at else None


def _cdrs(o: ApiTestOrder) -> list[dict[str, Any]]:
    at = _started(o)
    if at is None:
        return []
    country = next(iter(o.data["countries"]), None)
    return [{
        "id": f"{o.id}-{i}", "type": "data", "started_at": at + timedelta(seconds=i),
        "ended_at": at + timedelta(seconds=i + 1), "country": country, "network": network,
        "data_mb": mb, "voice_seconds": 0, "sms": 0,
    } for i, (mb, network) in enumerate(_USED)][::-1]  # fmt: skip


def row(o: ApiTestOrder) -> dict[str, Any]:
    d, at = o.data, _started(o)
    end = at + timedelta(days=d["validity_days"]) if at and d["validity_days"] else None
    status = o.status
    if status == "delivered":
        status = "ready" if at is None else "expired" if end and end < utcnow() else "active"
    used = sum(c["data_mb"] for c in _cdrs(o)) if at else None
    return {
        "id": o.id, "reference": o.reference, "status": status, "plan_id": d["plan_id"],
        "plan_name": d["name"], "data": d["data"], "data_mb": d["data_mb"],
        "data_unlimited": d["data_unlimited"], "data_used_mb": used,
        "data_left_mb": max(0.0, d["data_mb"] - (used or 0)) if d["data_mb"] is not None else None,
        "validity_days": d["validity_days"], "countries": d["countries"], "iccid": d["iccid"],
        "assigned_at": o.created_at, "activated_at": at, "expires_at": end,
        "last_used_at": _cdrs(o)[0]["started_at"] if at else None, "cost": d["cost"],
        "currency": d["currency"] if d["cost"] is not None else None,
    }  # fmt: skip


def listed(db: Session, tenant_id: uuid.UUID, *, reference: str | None, start: date | None,
           end: date | None, limit: int, offset: int) -> list[dict[str, Any]]:  # fmt: skip
    lo, hi = span(start, end)
    where = [
        *([ApiTestOrder.reference == reference] if reference else []),
        *([ApiTestOrder.created_at >= lo] if lo else []),
        *([ApiTestOrder.created_at < hi] if hi else []),
    ]
    return [row(o) for o in _all(db, tenant_id, *where)[::-1][offset : offset + limit]]


def start(db: Session, tenant_id: uuid.UUID, plan: str) -> dict[str, Any] | None:
    o = get(db, tenant_id, plan, lock=True)
    if o is None:
        return None
    now = row(o)["status"]
    if now == "ready":
        o.data = {**o.data, "activated_at": utcnow().isoformat()}
        db.flush()
    elif now != "active":
        raise CANNOT_START
    return row(o)


def cdrs(o: ApiTestOrder, start: date | None, end: date | None) -> list[dict[str, Any]]:
    lo, hi = span(start, end)
    return [
        c for c in _cdrs(o)
        if (lo is None or c["started_at"] >= lo) and (hi is None or c["started_at"] < hi)
    ]  # fmt: skip


def usage(o: ApiTestOrder, start: date | None, end: date | None) -> dict[str, Any]:
    rows = cdrs(o, start, end)
    total = {"records": len(rows), "data_used_mb": sum(c["data_mb"] for c in rows),
             "voice_seconds": 0, "sms": 0}  # fmt: skip
    return {
        "id": o.id, "iccid": o.data["iccid"], "plan_name": o.data["name"],
        "data_mb": o.data["data_mb"], **total,
        "first_used_at": rows[-1]["started_at"] if rows else None,
        "last_used_at": rows[0]["started_at"] if rows else None,
        "countries": [{"country": rows[0]["country"], **total}] if rows else [],
    }  # fmt: skip


# ---------------------------------------------------------------- eSIMs and subscribers


def _free(tenant_id: uuid.UUID) -> list[str]:
    """The same made-up ICCIDs each time, different for each account."""
    n = int(hashlib.sha256(tenant_id.bytes).hexdigest(), 16) % 10**12
    return [f"8999000{(n + i) % 10**12:012d}" for i in range(STOCK)]


def _esim(orders: list[ApiTestOrder]) -> dict[str, Any]:
    """An eSIM from the test orders on it, oldest first."""
    plans = [row(o) for o in orders]
    states = {p["status"] for p in plans}
    status = (
        "active" if "active" in states
        else "assigned" if "ready" in states else "terminated"
    )  # fmt: skip
    first = orders[0]
    return {"iccid": first.data["iccid"], "status": status, "active": status == "active",
            "service": "data", "use_by": None, "assigned_at": first.created_at,
            "install": first.data["install"], "plans": plans,
            "customer": orders[-1].data["customer"]}  # fmt: skip


def _given(orders: list[ApiTestOrder]) -> list[dict[str, Any]]:
    on: dict[str, list[ApiTestOrder]] = {}
    for o in orders:
        if o.data["iccid"]:
            on.setdefault(o.data["iccid"], []).append(o)
    return [_esim(x) for x in on.values()]


def _stock(iccid: str) -> dict[str, Any]:
    return {"iccid": iccid, "status": "available", "active": False, "service": "data",
            "use_by": None, "assigned_at": None, "install": None, "plans": [],
            "customer": None}  # fmt: skip


def esims(db: Session, tenant_id: uuid.UUID, *, status: str | None, active: bool | None,
          email: str | None, after: str | None, limit: int) -> list[dict[str, Any]]:  # fmt: skip
    rows = _given(_all(db, tenant_id)) + [_stock(i) for i in _free(tenant_id)]
    out = [
        {**e, "customer_email": e["customer"]["email"] if e["customer"] else None}
        for e in sorted(rows, key=lambda e: e["iccid"])
        if (status is None or e["status"] == status)
        and (active is None or (e["customer"] and e["active"] is active))
        and (not email or (e["customer"] and e["customer"]["email"] == email.strip().lower()))
        and (not after or e["iccid"] > after)
    ]
    return out[:limit]


def esim(db: Session, tenant_id: uuid.UUID, iccid: str) -> dict[str, Any] | None:
    if iccid in _free(tenant_id):
        return _stock(iccid)
    found = _given(_all(db, tenant_id, _text("iccid") == iccid))
    return found[0] if found else None


def inventory(db: Session, tenant_id: uuid.UUID,
              catalogues: list[dict[str, Any]]) -> dict[str, Any]:  # fmt: skip
    counts = dict.fromkeys(SIM_STATES, 0)
    counts["available"] = STOCK
    for e in _given(_all(db, tenant_id)):
        counts[e["status"]] += 1
    return {
        "total": sum(counts.values()),
        **counts,
        "catalogues": [{"id": c["id"], "name": c["name"], "available": STOCK} for c in catalogues],
    }


def details(db: Session, tenant_id: uuid.UUID, *, email: str | None = None,
            iccid: str | None = None,
            plan: str | None = None) -> dict[str, Any] | None:  # fmt: skip
    if plan:
        o = get(db, tenant_id, plan)
        orders = [o] if o is not None else []
    elif iccid:
        orders = _all(db, tenant_id, _text("iccid") == iccid)
    else:
        orders = _all(db, tenant_id, _text("email") == (email or "").strip().lower())
    if not orders:
        return None
    return {
        "customer": orders[-1].data["customer"], "esims": _given(orders)[::-1],
        "waiting": [row(o) for o in orders if not o.data["iccid"]][::-1],
    }  # fmt: skip
