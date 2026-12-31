"""Key figures per partner for the partner cards: what a working partner is doing this month."""

from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import UTC, datetime
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Customer, PartnerCatalogue, Storefront, StoreOrder, Tenant, TenantType


class PartnerFigures(BaseModel):
    customers: int = 0
    catalogues: int = 0  # on sale
    resellers: int = 0  # straight below
    sub_partners: int = 0  # straight below
    shop_open: bool = False
    # Paid shop orders this calendar month (UTC): live ones when there are any, else test ones.
    orders_month: int = 0
    sales_month: Decimal = Decimal(0)
    sales_currency: str | None = None
    sales_mode: str = "live"


def _counts(db: Session, stmt: object) -> dict[uuid.UUID, int]:
    return {k: int(v) for k, v in db.execute(stmt).tuples().all()}  # type: ignore[call-overload]


def figures(db: Session, ids: list[uuid.UUID]) -> dict[uuid.UUID, PartnerFigures]:
    if not ids:
        return {}
    customers = _counts(
        db,
        select(Customer.tenant_id, func.count())
        .where(Customer.tenant_id.in_(ids))
        .group_by(Customer.tenant_id),
    )
    catalogues = _counts(
        db,
        select(PartnerCatalogue.tenant_id, func.count())
        .where(PartnerCatalogue.tenant_id.in_(ids), PartnerCatalogue.status == "active")
        .group_by(PartnerCatalogue.tenant_id),
    )
    kids: dict[uuid.UUID, dict[TenantType, int]] = defaultdict(dict)
    for parent, kind, n in db.execute(
        select(Tenant.parent_id, Tenant.type, func.count())
        .where(Tenant.parent_id.in_(ids))
        .group_by(Tenant.parent_id, Tenant.type)
    ).tuples():
        if parent is not None:
            kids[parent][kind] = int(n)
    shops = set(
        db.scalars(
            select(Storefront.tenant_id).where(
                Storefront.tenant_id.in_(ids), Storefront.enabled.is_(True)
            )
        )
    )
    start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    sales: dict[uuid.UUID, dict[str, dict[str, tuple[int, Decimal]]]] = defaultdict(dict)
    for tid, mode, cur, n, total in db.execute(
        select(
            StoreOrder.tenant_id,
            StoreOrder.mode,
            StoreOrder.currency,
            func.count(),
            func.coalesce(func.sum(StoreOrder.total), 0),
        )
        .where(
            StoreOrder.tenant_id.in_(ids),
            StoreOrder.status == "paid",
            StoreOrder.channel != "promo",
            StoreOrder.paid_at >= start,
        )
        .group_by(StoreOrder.tenant_id, StoreOrder.mode, StoreOrder.currency)
    ).tuples():
        sales[tid].setdefault(mode, {})[cur] = (int(n), Decimal(total))
    out: dict[uuid.UUID, PartnerFigures] = {}
    for tid in ids:
        f = PartnerFigures(
            customers=customers.get(tid, 0),
            catalogues=catalogues.get(tid, 0),
            resellers=kids[tid].get(TenantType.RESELLER, 0) if tid in kids else 0,
            sub_partners=kids[tid].get(TenantType.PARTNER, 0) if tid in kids else 0,
            shop_open=tid in shops,
        )
        by_mode = sales.get(tid, {})
        mode = "live" if "live" in by_mode else "test" if "test" in by_mode else "live"
        rows = by_mode.get(mode, {})
        if rows:
            # One figure: the currency most of the money came in.
            cur, (_, total) = max(rows.items(), key=lambda kv: kv[1][1])
            f.orders_month = sum(n for n, _ in rows.values())
            f.sales_month, f.sales_currency, f.sales_mode = total, cur, mode
        out[tid] = f
    return out
