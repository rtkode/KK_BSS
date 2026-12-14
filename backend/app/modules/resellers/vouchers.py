"""Partners > Resellers > vouchers: printed QR codes for a reseller's SIMs.

A voucher carries one SIM's eSIM activation code (the QR the customer scans), its plan and the
brand of the account the reseller sells for (the nearest partner above it). The reseller and
every account above it can print (inventory.view); printing shows activation codes, so every
run is kept (ResellerVoucherPrint) and audited. A SIM's first print sets sim_cards.printed_at;
a SIM already printed is only printed again when asked for (reprint). The plan starts when
the SIM is installed (services/reseller_activation.py), not when it is printed.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.deps import DbDep, MetaDep, SessionContext, SettingsDep, require, require_any
from app.models import Branding, ResellerVoucherPrint, SimCard, Tenant
from app.models.base import utcnow
from app.services import audit, resellers, sim_inventory
from app.services import reseller_stock as svc
from app.services.fulfilment import split_code
from app.services.media import media_url
from app.services.tenancy import ancestor_ids

from .stock import _reseller

router = APIRouter(prefix="/resellers", tags=["resellers"])

# Printing marks SIMs printed (a write): the reseller's own admin (tenants.manage) or an
# account above that manages stock. The print log is readable with inventory.view.
PrintCtx = Annotated[SessionContext, Depends(require_any("tenants.manage", "inventory.manage"))]
LogCtx = Annotated[SessionContext, Depends(require("inventory.view"))]

Template = Literal["card", "sheet", "label"]
MAX_RUN = 2000


class VoucherIn(BaseModel):
    template: Template = "card"
    # Either these ICCIDs, or `count` SIMs ready to print (plan bound, not printed yet).
    iccids: list[str] = Field(default_factory=list, max_length=MAX_RUN)
    plan: str | None = Field(default=None, max_length=80)  # "<bundle_id>.<area>"
    count: int = Field(default=10, ge=1, le=MAX_RUN)
    reprint: bool = False  # also SIMs printed before (only with iccids)


class VoucherBrand(BaseModel):
    name: str
    logo_url: str | None
    color: str
    support_email: str | None


class Voucher(BaseModel):
    iccid: str
    activation_code: str
    smdp_address: str
    matching_id: str
    plan_name: str
    area_name: str
    data: str
    validity_days: int | None
    service: str | None
    voice_minutes: int | None
    sms_count: int | None
    price: Decimal | None
    currency: str | None
    reprint: bool


class VoucherSheet(BaseModel):
    print_id: str | None
    template: str
    reseller_name: str
    brand: VoucherBrand
    vouchers: list[Voucher]
    problems: list[str]


class VoucherPrintRow(BaseModel):
    id: str
    template: str
    count: int
    reprints: int
    printed_by: str | None
    created_at: datetime
    first_iccid: str | None
    last_iccid: str | None


def _brand(db: Session, t: Tenant) -> VoucherBrand:
    """The nearest account above that is not a reseller: the brand the SIMs are sold under."""
    for tid in ancestor_ids(db, t.id):
        up = db.get(Tenant, tid)
        if up is None or resellers.is_reseller(up):
            continue
        b = db.get(Branding, up.id)
        return VoucherBrand(
            name=(b.platform_name if b else None) or up.name,
            logo_url=media_url(b.logo_file if b and b.logo_file else up.logo_file),
            color=b.primary_color if b else "#2563EB",
            support_email=b.support_email if b else None,
        )
    return VoucherBrand(name=t.name, logo_url=None, color="#2563EB", support_email=None)


def _pick(db: Session, t: Tenant, form: VoucherIn) -> tuple[list[SimCard], list[str]]:
    problems: list[str] = []
    if form.iccids:
        wanted = list(dict.fromkeys(d for d in (re.sub(r"\D", "", x) for x in form.iccids) if d))
        found = {
            s.iccid: s
            for s in db.scalars(
                select(SimCard).where(SimCard.partner_id == t.id, SimCard.iccid.in_(wanted))
            )
        }
        out: list[SimCard] = []
        for iccid in wanted:
            s = found.get(iccid)
            if s is None:
                problems.append(f"{iccid}: not one of this reseller's SIMs.")
            elif s.plan_bundle_id is None:
                problems.append(f"{iccid}: has no plan yet; bind a plan first.")
            elif s.status != "available" or s.installed_at is not None:
                problems.append(f"{iccid}: already installed or in use.")
            elif s.printed_at is not None and not form.reprint:
                problems.append(f"{iccid}: printed before; tick reprint to print it again.")
            else:
                out.append(s)
        return out, problems
    stmt = select(SimCard).where(
        SimCard.partner_id == t.id,
        SimCard.status == "available",
        SimCard.plan_bundle_id.is_not(None),
        SimCard.printed_at.is_(None),
        SimCard.installed_at.is_(None),
    )
    if form.plan:
        bundle, _, area = form.plan.partition(".")
        stmt = stmt.where(SimCard.plan_bundle_id == bundle, SimCard.plan_area == area)
    sims = list(db.scalars(stmt.order_by(SimCard.iccid).limit(form.count)))
    if len(sims) < form.count:
        problems.append(f"Only {len(sims)} SIMs are ready to print (plan bound, not printed).")
    return sims, problems


@router.post("/{tenant_id}/vouchers", response_model=VoucherSheet)
def print_vouchers(
    tenant_id: uuid.UUID,
    form: VoucherIn,
    db: DbDep,
    ctx: PrintCtx,
    meta: MetaDep,
    settings: SettingsDep,
) -> VoucherSheet:
    """Vouchers (activation code + plan) for a reseller's SIMs; marks them printed."""
    t = _reseller(db, ctx, tenant_id)
    sims, problems = _pick(db, t, form)
    plans = {(p.bundle_id, p.area): p for p in svc.plans_of(db, t)}
    box = sim_inventory.crypto(settings)
    now = utcnow()
    out: list[Voucher] = []
    for s in sims:
        code = sim_inventory.unseal(box, s.secrets_enc).get("activation_code") or ""
        if not code:
            problems.append(f"{s.iccid}: no activation code in stock; ask the supplier.")
            continue
        smdp, matching = split_code(code)
        p = plans.get((s.plan_bundle_id or "", s.plan_area or ""))
        again = s.printed_at is not None
        out.append(
            Voucher(
                iccid=s.iccid,
                activation_code=code,
                smdp_address=smdp or (s.smdp_address or ""),
                matching_id=matching,
                plan_name=p.name if p else "eSIM plan",
                area_name=p.area_name if p else "",
                data=(
                    "Unlimited"
                    if p.data_unlimited
                    else f"{svc._amount(p.data_amount)} {p.data_unit}"
                )
                if p
                else "",
                validity_days=p.validity_days if p else None,
                service=p.service if p else None,
                voice_minutes=p.voice_minutes if p else None,
                sms_count=p.sms_count if p else None,
                price=p.price if p else None,
                currency=p.currency if p else None,
                reprint=again,
            )
        )
        if not again:
            s.printed_at = now
    run: ResellerVoucherPrint | None = None
    if out:
        run = ResellerVoucherPrint(
            reseller_id=t.id,
            printed_by_tenant=ctx.user.tenant_id,
            printed_by=ctx.user.email,
            template=form.template,
            iccids=[v.iccid for v in out],
            count=len(out),
            reprints=sum(1 for v in out if v.reprint),
        )
        db.add(run)
        db.flush()
        audit.record(
            db,
            action="reseller.vouchers_printed",
            meta=meta,
            tenant_id=ctx.user.tenant_id,
            actor_user_id=ctx.user.id,
            actor_email=ctx.user.email,
            entity_type="tenant",
            entity_id=str(t.id),
            after={"count": run.count, "reprints": run.reprints, "template": form.template},
        )
    db.commit()
    return VoucherSheet(
        print_id=run.id if run else None,
        template=form.template,
        reseller_name=t.name,
        brand=_brand(db, t),
        vouchers=out,
        problems=problems,
    )


@router.get("/{tenant_id}/vouchers/prints", response_model=list[VoucherPrintRow])
def voucher_prints(
    tenant_id: uuid.UUID,
    db: DbDep,
    ctx: LogCtx,
    limit: int = Query(default=50, ge=1, le=500),
) -> list[VoucherPrintRow]:
    """Every run of printed vouchers for this reseller, newest first."""
    t = _reseller(db, ctx, tenant_id)
    rows = db.scalars(
        select(ResellerVoucherPrint)
        .where(ResellerVoucherPrint.reseller_id == t.id)
        .order_by(ResellerVoucherPrint.created_at.desc())
        .limit(limit)
    )
    return [
        VoucherPrintRow(
            id=r.id,
            template=r.template,
            count=r.count,
            reprints=r.reprints,
            printed_by=r.printed_by,
            created_at=r.created_at,
            first_iccid=r.iccids[0] if r.iccids else None,
            last_iccid=r.iccids[-1] if r.iccids else None,
        )
        for r in rows
    ]
