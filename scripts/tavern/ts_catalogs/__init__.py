"""Server-lean (`src/vscripts/data/*_generated.ts`) & Panorama-slim (`src/panorama/generated/*.ts`) catalog emitters."""

from __future__ import annotations

from ..context import CodegenContext
from .ai import emit_ai_catalog
from .balance import emit_balance_catalogs
from .icons import emit_icon_fallbacks_ui_catalog
from .items import emit_items_catalogs
from .omg import emit_omg_catalogs


def emit_ts_catalogs(ctx: CodegenContext) -> None:
    (ctx.addon_dir / "src" / "panorama" / "generated").mkdir(parents=True, exist_ok=True)
    emit_balance_catalogs(ctx)
    emit_ai_catalog(ctx)
    emit_items_catalogs(ctx)
    emit_omg_catalogs(ctx)
    emit_icon_fallbacks_ui_catalog(ctx)
    from ..overhauls import emit_overhauls_ts_catalog
    from ..innate_vfx import emit_innate_vfx_catalog

    emit_overhauls_ts_catalog(ctx)
    emit_innate_vfx_catalog(ctx)
