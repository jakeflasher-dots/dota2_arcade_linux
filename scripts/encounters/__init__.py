"""Portable Encounter, Curated Edict, Boss/Mirage & Panorama UI codegen (`scripts/encounters/`)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from codegen_common import write_text_if_changed

from .compile import compile_all_encounters
from .emit_ts import render_edict_params_ts, render_encounters_ts
from .emit_ui import render_campaign_ui_ts
from .load import ADDON_DIR_DEFAULT, load_encounter_datasets


def generate_all(
    addon_dir: Path | None = None,
    pak: Any = None,
) -> dict[str, Any]:
    """Emit `encounters_generated.ts`, `edict_params_generated.ts` & `campaign_ui_generated.ts`."""
    _ = pak
    root = Path(addon_dir) if addon_dir is not None else ADDON_DIR_DEFAULT

    data = load_encounter_datasets(root)
    compile_all_encounters(data)
    enc_ts_text = render_encounters_ts(data)
    edict_params_ts_text = render_edict_params_ts(data)
    ui_ts_text = render_campaign_ui_ts(data)

    write_text_if_changed(root / "src" / "vscripts" / "data" / "encounters_generated.ts", enc_ts_text)
    write_text_if_changed(root / "src" / "vscripts" / "data" / "edict_params_generated.ts", edict_params_ts_text)
    write_text_if_changed(root / "src" / "panorama" / "generated" / "campaign_ui_generated.ts", ui_ts_text)

    return {
        "edicts_count": len(data.edicts),
        "hero_tiers_count": len(data.hero_tiers),
        "act_bosses_count": len(data.act_bosses),
        "encounters_ts_bytes": len(enc_ts_text),
        "edict_params_ts_bytes": len(edict_params_ts_text),
        "campaign_ui_ts_bytes": len(ui_ts_text),
    }


__all__ = ["generate_all"]
