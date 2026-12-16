"""Gameplay catalog emitters."""

from __future__ import annotations

from ..context import CodegenContext
from .ai import emit_ai_catalog
from .balance import emit_balance_catalogs
from .items import emit_items_catalogs
from .omg import emit_omg_catalogs


def emit_ts_catalogs(ctx: CodegenContext) -> None:
    emit_balance_catalogs(ctx)
    emit_ai_catalog(ctx)
    emit_items_catalogs(ctx)
    emit_omg_catalogs(ctx)
    from ..overhauls import emit_overhauls_ts_catalog
    from ..innate_vfx import emit_innate_vfx_catalog

    emit_overhauls_ts_catalog(ctx)
    emit_innate_vfx_catalog(ctx)
