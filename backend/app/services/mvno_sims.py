"""MVNO SIM stock: permanent SIMs, each with its phone number and its PIN and PUK codes.

Loaded from a file or typed in, given to partners, and handed to a subscription when it is paid.
A SIM is in this stock or in the travel eSIM stock, never both. PIN, PUK and activation codes are
kept encrypted (the same way travel SIMs' codes are, see sim_inventory).
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models import MvnoSim, SimCard, SimIccid, Supplier, Tenant, TenantType
from app.models.mvno import SIM_FORMS
from app.services import partners
from app.services import sim_inventory as inv
from app.services.mvno import MvnoError, is_mvno
from app.services.tenancy import ancestor_ids

SECRETS = ("pin1", "puk1", "pin2", "puk2", "activation_code")
CHUNK = 1000


def number(v: Any) -> str:
    """A phone number as kept: + and the country code. The + may be left out, a 0 in front not:
    the country would be a guess."""
    try:
        s = inv.clean_msisdn(v)
    except inv.Bad as e:
        raise MvnoError(f"Phone number {e}") from None
    if not s:
        raise MvnoError("Phone number is missing.")
    digits = s.lstrip("+")
    if digits.startswith("0") or not re.fullmatch(r"\d{8,15}", digits):
        raise MvnoError("Phone number: use the country code, like +44 7700 900123.")
    return f"+{digits}"


@dataclass
class Row:
    line: int
    values: dict[str, Any] = field(default_factory=dict)
    secrets: dict[str, str] = field(default_factory=dict)
    errors: list[str] = field(default_factory=list)


def parse(line: int, rec: dict[str, Any], default_form: str) -> Row:
    out = Row(line)

    def take(key: str, fn: Any, label: str) -> Any:
        try:
            return fn(rec.get(key))
        except (inv.Bad, MvnoError) as e:
            msg = str(e)
            out.errors.append(msg if msg[:1].isupper() else f"{label} {msg}")
            return None

    form = take("form_factor", inv.clean_form, "SIM type") or default_form
    out.values = {
        "iccid": take("iccid", inv.clean_iccid, "ICCID"),
        "msisdn": take("msisdn", number, "Phone number"),
        "imsi": take("imsi", lambda v: inv.clean_digits(v, 6, 16, "IMSI"), "IMSI"),
        "form": form,
    }
    for k, (lo, hi) in {"pin1": (4, 8), "pin2": (4, 8), "puk1": (8, 8), "puk2": (8, 8)}.items():
        v = take(k, lambda x, lo=lo, hi=hi, k=k: inv.clean_digits(x, lo, hi, k.upper()), k.upper())
        if v:
            out.secrets[k] = v
    code = str(rec.get("activation_code") or "").strip()
    if code:
        out.secrets["activation_code"] = code[:500]
    elif form == "esim":
        out.errors.append("Activation code is missing: an eSIM can't be installed without it.")
    if form not in SIM_FORMS:
        out.errors.append("SIM type should be eSIM or pSIM.")
    return out


def check(db: Session, rows: list[Row]) -> None:
    """Add what's wrong between rows, and with SIMs already in either stock."""
    seen: dict[tuple[str, str], int] = {}
    for r in rows:
        for k, label in (("iccid", "ICCID"), ("msisdn", "Phone number")):
            v = r.values.get(k)
            if not v:
                continue
            if (k, v) in seen:
                r.errors.append(f"{label} is also on line {seen[(k, v)]}.")
            else:
                seen[(k, v)] = r.line
    by: dict[str, dict[str, list[Row]]] = {"iccid": {}, "msisdn": {}}
    for r in rows:
        for k in by:
            if r.values.get(k):
                by[k].setdefault(r.values[k], []).append(r)

    def flag(k: str, column: Any, text: str) -> None:
        vals = list(by[k])
        for i in range(0, len(vals), CHUNK):
            for hit in db.scalars(select(column).where(column.in_(vals[i : i + CHUNK]))):
                for r in by[k].get(hit, []):
                    if text not in r.errors:
                        r.errors.append(text)

    flag("iccid", MvnoSim.iccid, "ICCID is already in the MVNO stock.")
    flag("iccid", SimCard.iccid, "ICCID is in the travel SIM stock.")
    flag("iccid", SimIccid.iccid, "ICCID is in the travel SIM stock.")
    flag("msisdn", MvnoSim.msisdn, "Phone number is already on another SIM.")


def load(db: Session, settings: Settings, supplier: Supplier, rows: list[Row], *,
         batch: str | None, partner: Tenant | None) -> int:  # fmt: skip
    """Store the rows (already parsed and checked, without errors)."""
    if "local" not in (supplier.supply_types or []):
        raise MvnoError("Pick a supplier of the MVNO type (set on the supplier's page).")
    owner = owner_of(db, supplier.id, partner)
    box = inv.crypto(settings)
    for r in rows:
        enc, fields = inv.seal(box, r.secrets)
        db.add(MvnoSim(supplier_id=supplier.id, partner_id=owner, status="available",
                       secrets_enc=enc, secret_fields=fields, batch=batch, **r.values))  # fmt: skip
    db.flush()
    return len(rows)


def owner_of(db: Session, supplier_id: str, partner: Tenant | None) -> uuid.UUID | None:
    """Whose stock SIMs given to `partner` go into (None: the platform's)."""
    if partner is None or partner.type is TenantType.PLATFORM:
        return None
    if not is_mvno(db, partner):
        raise MvnoError(f"MVNO isn't one of {partner.name}'s business types.")
    if supplier_id not in partners.assigned_supplier_ids(db, partner.id):
        raise MvnoError(f"The SIMs' supplier isn't assigned to {partner.name}.")
    return partner.id


def allocate(db: Session, sims: list[MvnoSim], partner: Tenant | None) -> int:
    """Move free SIMs to a partner's stock (None: back to the platform's)."""
    for s in sims:
        if s.status != "available":
            raise MvnoError(f"SIM {s.iccid} is in use and can't be moved.")
        s.partner_id = owner_of(db, s.supplier_id, partner)
    db.flush()
    return len(sims)


def owners(db: Session, tenant_id: uuid.UUID) -> list[uuid.UUID | None]:
    """Whose stock a sale may use, in order: the seller's, each account above, the platform's."""
    return [tenant_id, *ancestor_ids(db, tenant_id), None]


def pick(db: Session, tenant_id: uuid.UUID, supplier_id: str | None, form: str) -> MvnoSim | None:
    """The next free SIM for a sale, locked until it commits so no other sale gets it."""
    if not supplier_id:
        return None
    for owner in owners(db, tenant_id):
        sim = db.scalar(select(MvnoSim).where(
            MvnoSim.supplier_id == supplier_id, MvnoSim.form == form,
            MvnoSim.status == "available",
            MvnoSim.partner_id == owner if owner is not None else MvnoSim.partner_id.is_(None),
        ).order_by(MvnoSim.created_at, MvnoSim.iccid).limit(1)
         .with_for_update(skip_locked=True))  # fmt: skip
        if sim is not None:
            return sim
    return None


def free(db: Session, tenant_id: uuid.UUID, supplier_id: str) -> dict[str, int]:
    """Free SIMs a sale of this account could take, per form."""
    ids = [o for o in owners(db, tenant_id) if o is not None]
    rows = db.execute(select(MvnoSim.form, func.count()).where(
        MvnoSim.supplier_id == supplier_id, MvnoSim.status == "available",
        MvnoSim.partner_id.is_(None) | MvnoSim.partner_id.in_(ids),
    ).group_by(MvnoSim.form)).tuples()  # fmt: skip
    return {"esim": 0, "psim": 0, **dict(rows.all())}


def secrets_of(settings: Settings, sim: MvnoSim | None) -> dict[str, str]:
    return inv.unseal(inv.crypto(settings), sim.secrets_enc) if sim is not None else {}
