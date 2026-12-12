"""Usage summaries shared by the CDR, customer and account pages."""

from __future__ import annotations

from decimal import Decimal

from pydantic import BaseModel


class CostOut(BaseModel):
    currency: str
    amount: Decimal


class CountryUsage(BaseModel):
    country_iso2: str | None
    records: int
    bytes_total: int
    seconds: int
    sms: int


class UsageOut(BaseModel):
    """Usage summed: data (actual bytes), call seconds, SMS. cost: the supplier's charge or its
    rate card, by currency (platform pages only); unpriced: records with neither."""

    records: int
    unmatched: int
    bytes_total: int
    seconds: int
    sms: int
    cost: list[CostOut] = []
    unpriced: int = 0
    countries: list[CountryUsage] = []
