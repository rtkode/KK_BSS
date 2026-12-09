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


def own_adapter(*names: str | None) -> type[SupplierAdapter] | None:
    """The one supplier-specific integration whose supplier these names are, if exactly one."""
    hits = [a for a in ADAPTERS.values() if a.supplier_names and a.fits(*names)]
    return hits[0] if len(hits) == 1 else None


def allowed_for(cls: type[SupplierAdapter], *names: str | None) -> bool:
    """Whether a supplier may use this integration: a generic one, its own, or (when no
    integration is the supplier's own by name) any."""
    if not cls.supplier_names:
        return True
    own = own_adapter(*names)
    return own is None or own is cls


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
    "allowed_for",
    "get_adapter",
    "own_adapter",
]
