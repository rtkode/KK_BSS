"""Supplier integrations: one adapter per supplier API, all offering the same kind of
operations (see base.STANDARD_OPERATIONS). Add a supplier by writing an adapter module and
listing it in ADAPTERS."""

from __future__ import annotations

from app.integrations.suppliers.base import (
    STANDARD_OPERATIONS,
    ConnectionConfig,
    InputError,
    Operation,
    OperationResult,
    Param,
    SupplierAdapter,
    SupplierApiError,
)
from app.integrations.suppliers.roamability import RoamabilityAdapter
from app.integrations.suppliers.sftp import SftpAdapter
from app.integrations.suppliers.tata import TataMoveAdapter

ADAPTERS: dict[str, type[SupplierAdapter]] = {
    a.key: a for a in (RoamabilityAdapter, SftpAdapter, TataMoveAdapter)
}


def get_adapter(key: str | None) -> type[SupplierAdapter] | None:
    return ADAPTERS.get(key or "")


__all__ = [
    "ADAPTERS",
    "STANDARD_OPERATIONS",
    "ConnectionConfig",
    "InputError",
    "Operation",
    "OperationResult",
    "Param",
    "SupplierAdapter",
    "SupplierApiError",
    "get_adapter",
]
