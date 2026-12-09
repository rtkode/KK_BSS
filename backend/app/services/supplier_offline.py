"""What goes offline when a supplier stops: catalogues, plans, countries and shops.

A partner's catalogues are costed from its rate card, which is the supplier's rates plus the
partner's margin. With no supplier behind them they can't be sold, so a supplier that is
suspended or deactivated (for every account), or taken off a partner (for that partner and the
accounts below it), takes every catalogue built on it off sale.

That is never done quietly: `impact` lists what goes offline (catalogues on sale, their plans,
the countries hit and the shops that sell them), the caller shows it and asks for a firm
confirmation, and only then `take_offline` switches the catalogues off. A country two suppliers
sell keeps the other supplier's plans; when the stopped supplier was its default, the default is
cleared so the shop shows what is left.

Catalogues taken offline stay off when the supplier comes back: putting one on sale again is a
choice of its own (with its own live confirmation).
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.catalogue import CatalogueCountryDefault, PartnerCatalogue
from app.models.platform import Tenant
from app.models.storefront import Storefront
from app.models.supplier import Supplier
from app.services import audit
from app.services import catalogues as cat
from app.services import storefronts as shops

# A supplier in one of these can't have anything on sale.
STOPPED = ("suspended", "inactive")


class OfflineCatalogue(BaseModel):
    id: str
    name: str
    kind: str
    tenant_id: uuid.UUID
    tenant_name: str
    supplier_id: str
    supplier_name: str
    plans: int  # bundles on sale
    countries: list[str]


class OfflineCountry(BaseModel):
    iso2: str
    tenant_id: uuid.UUID
    tenant_name: str
    # Other suppliers whose plans the account still sells there; empty: nothing left to sell.
    still_sold_by: list[str]
    # The stopped supplier was the shop's pick for the country (cleared on confirm).
    was_default: bool


class OfflineShop(BaseModel):
    tenant_id: uuid.UUID
    tenant_name: str
    name: str
    # Catalogues the shop still has on sale afterwards.
    catalogues_left: int


class OfflineImpact(BaseModel):
    suppliers: list[str]  # names of the suppliers stopping
    catalogues: list[OfflineCatalogue]
    plans: int
    countries: list[OfflineCountry]
    shops: list[OfflineShop]

    @property
    def empty(self) -> bool:
        return not self.catalogues


def _countries(c: PartnerCatalogue) -> set[str]:
    out = set(c.countries or [])
    for a in cat.areas_of(c):
        out.update(a.countries)
    return out


def impact(db: Session, supplier_ids: Iterable[str],
           tenant_ids: Iterable[uuid.UUID] | None = None) -> OfflineImpact:  # fmt: skip
    """What stopping `supplier_ids` takes offline, in `tenant_ids` (None: every account)."""
    sids = set(supplier_ids)
    names = {s.id: s.name for s in db.scalars(select(Supplier).where(
        Supplier.id.in_(sids or {""})))}  # fmt: skip
    stmt = select(PartnerCatalogue).where(PartnerCatalogue.supplier_id.in_(sids or {""}),
                                          PartnerCatalogue.status == "active")  # fmt: skip
    if tenant_ids is not None:
        stmt = stmt.where(PartnerCatalogue.tenant_id.in_(list(tenant_ids) or [uuid.UUID(int=0)]))
    hit = list(db.scalars(stmt.order_by(PartnerCatalogue.tenant_id, PartnerCatalogue.name)))
    tenants = {t.id: t for t in db.scalars(select(Tenant).where(
        Tenant.id.in_({c.tenant_id for c in hit} or {uuid.UUID(int=0)})))}  # fmt: skip

    out_cats: list[OfflineCatalogue] = []
    countries: list[OfflineCountry] = []
    out_shops: list[OfflineShop] = []
    hit_ids = {c.id for c in hit}
    for tid, t in tenants.items():
        mine = [c for c in hit if c.tenant_id == tid]
        for c in mine:
            out_cats.append(OfflineCatalogue(
                id=c.id, name=c.name, kind=c.kind, tenant_id=tid, tenant_name=t.name,
                supplier_id=c.supplier_id or "", supplier_name=names.get(c.supplier_id or "", ""),
                plans=sum(1 for b in c.bundles if b.is_active),
                countries=sorted(_countries(c)),
            ))  # fmt: skip
        # What the account keeps on sale: its other live catalogues.
        left = [c for c in cat.list_catalogues(db, tid)
                if c.status == "active" and c.id not in hit_ids]  # fmt: skip
        others = {s.id: s.name for s in db.scalars(select(Supplier).where(
            Supplier.id.in_({c.supplier_id for c in left if c.supplier_id} or {""})))}  # fmt: skip
        defaults = cat.country_defaults(db, tid)
        gone = set().union(*(_countries(c) for c in mine))
        for iso in sorted(gone):
            by = sorted({others.get(c.supplier_id or "", "") or "—"
                         for c in left if iso in _countries(c)})  # fmt: skip
            countries.append(OfflineCountry(
                iso2=iso, tenant_id=tid, tenant_name=t.name, still_sold_by=by,
                was_default=defaults.get(iso) in sids,
            ))  # fmt: skip
        sf = db.get(Storefront, tid)
        if sf is not None and shops.is_open(db, shops.Shop(sf, t)):
            out_shops.append(OfflineShop(tenant_id=tid, tenant_name=t.name,
                                         name=sf.display_name or t.name,
                                         catalogues_left=len(left)))  # fmt: skip
    return OfflineImpact(
        suppliers=sorted(names.values()), catalogues=out_cats,
        plans=sum(c.plans for c in out_cats), countries=countries, shops=out_shops,
    )  # fmt: skip


def take_offline(db: Session, found: OfflineImpact, supplier_ids: Iterable[str], *,
                 meta: audit.RequestMeta, actor_id: uuid.UUID | None, actor_email: str | None,
                 reason: str) -> int:  # fmt: skip
    """Switch off the catalogues `found` lists and clear the stopped suppliers as the default
    for the countries it lists. Returns how many catalogues went offline."""
    sids = set(supplier_ids)
    n = 0
    for item in found.catalogues:
        c = db.get(PartnerCatalogue, item.id)
        if c is None or c.status != "active":
            continue
        c.status = "inactive"
        c.updated_by = actor_email
        n += 1
        audit.record(
            db, action="catalogue.supplier_offline", meta=meta, tenant_id=c.tenant_id,
            actor_user_id=actor_id, actor_email=actor_email, entity_type="partner_catalogue",
            entity_id=c.id, before={"status": "active"},
            after={"status": "inactive", "supplier_id": c.supplier_id, "reason": reason},
        )  # fmt: skip
    for country in found.countries:
        if not country.was_default:
            continue
        row = db.get(CatalogueCountryDefault, (country.tenant_id, country.iso2))
        if row is not None and row.supplier_id in sids:
            db.delete(row)
    db.flush()
    return n


def stopped_supplier(db: Session, c: PartnerCatalogue) -> Supplier | None:
    """The catalogue's supplier when it can't sell: suspended or deactivated, or no longer given
    to the catalogue's account."""
    if not c.supplier_id:
        return None
    s = db.get(Supplier, c.supplier_id)
    if s is None:
        return None
    if s.status in STOPPED:
        return s
    t = db.get(Tenant, c.tenant_id)
    if t is not None and t.parent_id is not None:
        from app.services.partners import assigned_supplier_ids

        if s.id not in assigned_supplier_ids(db, t.id):
            return s
    return None


def enforce(db: Session, supplier_ids: Iterable[str], tenant_ids: Iterable[uuid.UUID] | None,
            confirmed: bool, *, meta: audit.RequestMeta, actor_id: uuid.UUID | None,
            actor_email: str | None, reason: str) -> OfflineImpact:  # fmt: skip
    """The rule behind every way a supplier stops: when something is on sale on it, the change
    is refused with 409 ["confirm_offline", <catalogues>] until it is confirmed; once confirmed,
    those catalogues go offline."""
    from fastapi import HTTPException, status

    sids = list(supplier_ids)
    found = impact(db, sids, tenant_ids)
    if found.empty:
        return found
    if not confirmed:
        n = str(len(found.catalogues))
        raise HTTPException(status.HTTP_409_CONFLICT, ["confirm_offline", n])
    take_offline(db, found, sids, meta=meta, actor_id=actor_id, actor_email=actor_email,
                 reason=reason)  # fmt: skip
    return found
