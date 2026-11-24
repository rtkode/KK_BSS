"""Master data > Countries > networks: the mobile operators in each country.

Read with masters.view; changes need masters.manage on the platform's own account (as for
countries). Suppliers' rate cards price each network separately (see supplier_rate.py).
"""

from __future__ import annotations

import re
import uuid

from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select

from app.core.deps import DbDep, MetaDep
from app.models import GeoCountry, GeoNetwork
from app.modules.geo.router import ManageCtx, ViewCtx, _record

router = APIRouter(prefix="/geo", tags=["geo"])

MCCMNC = re.compile(r"^\d{5,6}$")
TECHS = ("2G", "3G", "4G", "5G", "LTE-M", "NB-IoT")


class NetworkForm(BaseModel):
    country_iso2: str = Field(min_length=2, max_length=2)
    name: str = Field(min_length=1, max_length=80)
    mccmnc: list[str] = Field(default_factory=list, max_length=40)
    technologies: list[str] = Field(default_factory=list)
    is_active: bool = True
    notes: str | None = Field(default=None, max_length=255)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("Enter the network's name.")
        return v

    @field_validator("mccmnc")
    @classmethod
    def _codes(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for code in v:
            code = code.strip()
            if not MCCMNC.match(code):
                raise ValueError(f"{code} is not an MCC-MNC (5 or 6 digits).")
            if code not in out:
                out.append(code)
        return out

    @field_validator("technologies")
    @classmethod
    def _techs(cls, v: list[str]) -> list[str]:
        bad = [x for x in v if x not in TECHS]
        if bad:
            raise ValueError(f"Unknown technology: {', '.join(bad)}.")
        return [x for x in TECHS if x in v]


class NetworkOut(BaseModel):
    id: uuid.UUID
    country_iso2: str
    name: str
    mccmnc: list[str]
    technologies: list[str]
    is_active: bool
    notes: str | None


def _out(n: GeoNetwork) -> NetworkOut:
    return NetworkOut(
        id=n.id, country_iso2=n.country_iso2, name=n.name, mccmnc=n.mccmnc,
        technologies=n.technologies, is_active=n.is_active, notes=n.notes,
    )  # fmt: skip


def _snap(n: GeoNetwork) -> dict[str, object]:
    return {"country": n.country_iso2, "name": n.name, "mccmnc": n.mccmnc,
            "technologies": n.technologies, "is_active": n.is_active}  # fmt: skip


def _check(db: DbDep, form: NetworkForm, skip: uuid.UUID | None = None) -> str:
    iso2 = form.country_iso2.upper()
    if db.get(GeoCountry, iso2) is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ["Unknown country."])
    clash = db.scalar(
        select(GeoNetwork).where(
            GeoNetwork.country_iso2 == iso2, func.lower(GeoNetwork.name) == form.name.lower()
        )
    )
    if clash is not None and clash.id != skip:
        raise HTTPException(status.HTTP_409_CONFLICT, "network_exists")
    return iso2


@router.get("/networks", response_model=list[NetworkOut])
def list_networks(
    db: DbDep, ctx: ViewCtx, country: str | None = Query(default=None, max_length=2)
) -> list[NetworkOut]:
    stmt = select(GeoNetwork).order_by(GeoNetwork.country_iso2, GeoNetwork.name)
    if country:
        stmt = stmt.where(GeoNetwork.country_iso2 == country.upper())
    return [_out(n) for n in db.scalars(stmt)]


@router.post("/networks", response_model=NetworkOut, status_code=status.HTTP_201_CREATED)
def create_network(form: NetworkForm, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> NetworkOut:
    iso2 = _check(db, form)
    n = GeoNetwork(
        country_iso2=iso2, name=form.name, mccmnc=form.mccmnc, technologies=form.technologies,
        is_active=form.is_active, notes=form.notes,
    )  # fmt: skip
    db.add(n)
    db.flush()
    _record(db, meta, ctx, "geo.network_created", "network", str(n.id), None, _snap(n))
    return _out(n)


@router.put("/networks/{network_id}", response_model=NetworkOut)
def update_network(
    network_id: uuid.UUID, form: NetworkForm, db: DbDep, meta: MetaDep, ctx: ManageCtx
) -> NetworkOut:
    n = db.get(GeoNetwork, network_id)
    if n is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    before = _snap(n)
    n.country_iso2 = _check(db, form, skip=n.id)
    n.name, n.mccmnc, n.technologies = form.name, form.mccmnc, form.technologies
    n.is_active, n.notes = form.is_active, form.notes
    db.flush()
    _record(db, meta, ctx, "geo.network_updated", "network", str(n.id), before, _snap(n))
    return _out(n)


@router.delete("/networks/{network_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_network(network_id: uuid.UUID, db: DbDep, meta: MetaDep, ctx: ManageCtx) -> None:
    """Removes the name from the list; rate lines already priced for it keep their text."""
    n = db.get(GeoNetwork, network_id)
    if n is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "not_found")
    _record(db, meta, ctx, "geo.network_deleted", "network", str(n.id), _snap(n), None)
    db.delete(n)
