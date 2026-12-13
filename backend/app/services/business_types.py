"""What a partner's business is: business types picked in three layers.

* Top layer (one or both): **MVNO** (local monthly plans) and **Travel** (eSIMs/pSIMs for
  countries, recharge packages and plans: what the platform was built for).
* Second layer (one or none): **MVNE** (a supplier selling its own inventory as a partner),
  **Wholesale** (holds inventory, sells it to sub-partners), **Distributor** (many resellers
  selling its inventory), **Enterprise** (a company's own platform for its employees).
* Third layer (optional): **Retail**, which is what enables the account's own storefront. An
  account without Retail can't open a shop; its storefront pages say "not enabled".

**Affiliate** is listed but not open yet ("coming soon"), so it can't be picked.

Resellers sell; they don't have accounts below them or their own inventory to hand on, so of the
second layer only Enterprise is open to them.

`tenant_profiles.segment` (the old single choice) is kept in step with the first type picked in
the highest layer, so older reports and filters keep working.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable

from sqlalchemy.orm import Session

from app.models import Tenant, TenantProfile, TenantType

TOP = ("mvno", "travel")
SECOND = ("mvne", "wholesale", "distributor", "enterprise")
THIRD = ("retail",)
SOON = ("affiliate",)
ALL = TOP + SECOND + THIRD + SOON
# Second-layer types a reseller can't be (they need accounts below or inventory to hand on).
NOT_FOR_RESELLERS = ("mvne", "wholesale", "distributor")
LAYERS = {"top": TOP, "second": SECOND, "third": THIRD}


class BusinessTypeError(ValueError):
    pass


def clean(types: Iterable[str], *, reseller: bool = False) -> list[str]:
    """The picked types in layer order, or BusinessTypeError saying what's wrong."""
    picked = list(dict.fromkeys(str(x).strip().lower() for x in types))
    if bad := [x for x in picked if x not in ALL]:
        raise BusinessTypeError(f"Unknown business type: {', '.join(bad)}.")
    if any(x in SOON for x in picked):
        raise BusinessTypeError("Affiliate is coming soon and can't be picked yet.")
    if not any(x in TOP for x in picked):
        raise BusinessTypeError("Pick MVNO, Travel or both.")
    if len([x for x in picked if x in SECOND]) > 1:
        raise BusinessTypeError("Pick at most one of MVNE, Wholesale, Distributor and Enterprise.")
    if reseller and (no := [x for x in picked if x in NOT_FOR_RESELLERS]):
        raise BusinessTypeError(
            f"A reseller can't be {', '.join(n.upper() if n == 'mvne' else n.title() for n in no)}."
        )
    return [x for x in TOP + SECOND + THIRD if x in picked]


def segment_of(types: list[str]) -> str:
    """The single segment older code reads: the second-layer type if any, else the first."""
    second = [x for x in types if x in SECOND]
    return second[0] if second else (types[0] if types else "travel")


def from_segment(
    segment: str | None, *, has_shop: bool = False, reseller: bool = False
) -> list[str]:
    """Types for a profile saved before business types existed (one segment)."""
    s = (segment or "").lower()
    types = ["mvno"] if s == "mvno" else ["travel"]
    if s in SECOND and not (reseller and s in NOT_FOR_RESELLERS):
        types.append(s)
    if s == "retail" or has_shop:
        types.append("retail")
    return types


def types_of(p: TenantProfile | None) -> list[str]:
    if p is None:
        return []
    return list(p.business_types or []) or from_segment(p.segment)


def storefront_allowed(db: Session, tenant_id: uuid.UUID) -> bool:
    """Whether the account may have its own shop: Retail is one of its business types. Accounts
    with no partner profile (the platform) aren't limited here."""
    t = db.get(Tenant, tenant_id)
    if t is not None and t.type is TenantType.RESELLER:
        return False  # a reseller never has a shop of its own
    p = db.get(TenantProfile, tenant_id)
    return p is None or "retail" in types_of(p)
