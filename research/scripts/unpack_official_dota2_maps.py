#!/usr/bin/env python3
"""
Lean Unpacker & Comprehensive Source 2 Binary Map / Landform / Prefab Decoder for:
  Official Valve Dota 2 7.42 (`dota.vpk`) + 13 Official Immortal / Crownfall / Seasonal Terrain VPKs
  + Workshop Tools Official `prefabs/*.vmap` & `tilesets/*.vmap` Catalog
  -> `research/unpacked/official_dota2_742_maps/`

Reuses the battle-tested Source 2 `RED2` / `BinaryKV3` / `EntityLump` / `WorldNode` / `VHCG` / `GNV` / `MDAT`
decoders from `unpack_2821688198_dota2_aram.py` (`0` Proton / Workshop Tools invocations required).
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

import unpack_2821688198_dota2_aram as s2dec  # type: ignore[import-not-found]
from arcade_linux.steam_locator import locate_native_game_dir

DEFAULT_OUT_DIR = REPO_ROOT / "research" / "unpacked" / "official_dota2_742_maps"
DEFAULT_TOOLS_MAPS_DIR = Path.home() / ".local/share/dota2-workshop-tools/content/dota/maps"

OFFICIAL_MAP_STEMS: tuple[str, ...] = (
    "dota",                        # Flagship Official Dota 2 7.42 Map
    "dota_crownfall",              # Crownfall Terrain
    "dota_ti10",                   # Sanctum of the Divine (TI10)
    "dota_journey",                # The King's New Journey
    "dota_reef",                   # Reef's Edge
    "dota_cavern",                 # Emerald Abyss
    "dota_coloseum",               # Immortal Gardens
    "dota_jungle",                 # Overgrown Empire
    "dota_desert",                 # Desert Terrain
    "dota_winter",                 # Seasonal Winter
    "dota_autumn",                 # Seasonal Autumn
    "dota_spring",                 # Seasonal Spring
    "dota_summer",                 # Seasonal Summer
    "modular_library_radiant_00",  # Official Valve Modular Radiant Architecture Reference
)

FULL_PLACEMENTS_DEFAULT: set[str] = {
    "dota",
    "modular_library_radiant_00",
}

ASSET_PATH_RE = re.compile(
    rb"(?:models|materials|particles|maps|sounds)/[A-Za-z0-9_./\-]+\.(?:vmdl|vmat|vpcf|vtex|vsnd|vmap)"
)
CLASSNAME_TOKEN_RE = re.compile(
    rb"\b(?:ent_dota_[a-z0-9_]+|prop_[a-z0-9_]+|env_[a-z0-9_]+|npc_dota_[a-z0-9_]+|trigger_[a-z0-9_]+|info_[a-z0-9_]+|dota_[a-z0-9_]+|ambient_creatures|water_lod_control|point_simple_obstruction)\b"
)


def scan_binary_vmap_refs(vmap_path: Path) -> dict[str, Any]:
    """Fast read-only DMX v9 string scan for Workshop Tools `.vmap` prefabs & tilesets."""
    raw = vmap_path.read_bytes()
    hdr_end = raw.find(b"-->")
    header = raw[: hdr_end + 3].decode("ascii", errors="replace").strip() if hdr_end > 0 else ""
    assets_by_ext: dict[str, list[str]] = {".vmdl": [], ".vmat": [], ".vpcf": [], ".vtex": [], ".vmap": []}
    seen: set[str] = set()
    for m in ASSET_PATH_RE.finditer(raw):
        s = m.group(0).decode("utf-8", errors="ignore")
        if s not in seen:
            seen.add(s)
            ext = "." + s.rsplit(".", 1)[1].lower()
            if ext in assets_by_ext:
                assets_by_ext[ext].append(s)
    for k in assets_by_ext:
        assets_by_ext[k].sort()
    classes = sorted({m.group(0).decode("ascii") for m in CLASSNAME_TOKEN_RE.finditer(raw)})
    return {
        "file": vmap_path.name,
        "size_bytes": len(raw),
        "dmx_header": header,
        "entity_class_tokens": classes,
        "asset_counts": {k: len(v) for k, v in assets_by_ext.items() if v},
        "assets": {k: v for k, v in assets_by_ext.items() if v},
    }


def extract_pak01_map_configs(pak01_path: Path, root_dir: Path) -> list[dict[str, Any]]:
    """Extract official `resource/overviews/*.txt` and map-related configs from `pak01_dir.vpk`."""
    extracted: list[dict[str, Any]] = []
    with s2dec.MultiChunkVPKReader(pak01_path) as reader:
        for rel_path in sorted(reader.tree.keys()):
            keep = False
            if rel_path.startswith("resource/overviews/") and rel_path.endswith(".txt"):
                keep = True
            elif rel_path in (
                "scripts/regions.txt",
                "scripts/shops.txt",
                "scripts/map_Cvars.txt",
                "scripts/weather_effects.txt",
            ):
                keep = True
            elif rel_path.startswith("scripts/") and ("terrain" in rel_path or "weather" in rel_path) and rel_path.endswith((".txt", ".kv")):
                keep = True
            if not keep:
                continue
            raw = reader.read_entry(rel_path)
            dst = root_dir / rel_path
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(raw)
            extracted.append({"path": rel_path, "size": len(raw)})
    return extracted


def unpack_official_dota2_maps(
    out_dir: Path,
    *,
    game_dir: Path | None = None,
    tools_maps_dir: Path = DEFAULT_TOOLS_MAPS_DIR,
    map_stems: list[str] | None = None,
    all_placements: bool = False,
) -> dict[str, Any]:
    t0 = time.monotonic()
    native_game = locate_native_game_dir(game_dir)
    dota_dir = native_game / "dota"
    maps_dir = dota_dir / "maps"
    pak01_path = dota_dir / "pak01_dir.vpk"

    stems = map_stems or list(OFFICIAL_MAP_STEMS)
    print(f"=== Unpacking Official Dota 2 Maps ({len(stems)} VPKs) -> {out_dir} ===", flush=True)

    if out_dir.exists():
        for child in ("root", "decoded", "vpk_file_manifest.json"):
            target = out_dir / child
            if target.is_dir():
                shutil.rmtree(target)
            elif target.is_file():
                target.unlink()

    root_dir = out_dir / "root"
    decoded_dir = out_dir / "decoded"
    maps_out_dir = decoded_dir / "maps"
    for d in (out_dir, root_dir, decoded_dir, maps_out_dir):
        d.mkdir(parents=True, exist_ok=True)

    steam_inf_txt = (dota_dir / "steam.inf").read_text(encoding="utf-8", errors="replace") if (dota_dir / "steam.inf").is_file() else ""
    if steam_inf_txt:
        (root_dir / "steam.inf").write_text(steam_inf_txt, encoding="utf-8")

    extracted_cfg = extract_pak01_map_configs(pak01_path, root_dir)

    known_keys = s2dec.load_known_entity_keys()
    map_summaries: list[dict[str, Any]] = []
    map_errors: list[dict[str, str]] = []
    all_external_assets: set[str] = set()
    total_vpk_bytes = 0

    for stem in stems:
        vpk_file = maps_dir / f"{stem}.vpk"
        if not vpk_file.is_file():
            map_errors.append({"map": stem, "error": f"Missing {vpk_file}"})
            continue
        t_m = time.monotonic()
        vpk_bytes = vpk_file.read_bytes()
        total_vpk_bytes += len(vpk_bytes)
        try:
            msum, ext_assets = s2dec.decode_nested_map_vpk_bytes(
                vpk_bytes,
                stem,
                maps_out_dir,
                known_keys,
            )
            # Prune huge per-instance `worldnode_placements.json` on secondary terrain skins unless requested,
            # keeping 100% of `worldnode_placements.json` for flagship `dota` (7.42) & `modular_library_radiant_00`!
            placements_file = maps_out_dir / stem / "worldnode_placements.json"
            if not all_placements and stem not in FULL_PLACEMENTS_DEFAULT and placements_file.is_file():
                placements_file.unlink()
                msum["full_worldnode_placements_retained"] = False
            else:
                msum["full_worldnode_placements_retained"] = placements_file.is_file()
            map_summaries.append(msum)
            all_external_assets.update(ext_assets)
            print(
                f"  [OK] {stem:28s} ({len(vpk_bytes)/1048576:5.2f} MiB) in {time.monotonic()-t_m:4.2f}s | "
                f"gridnav={msum.get('gridnav_dimensions')} walk={msum.get('gridnav_walkable_pct')}% "
                f"trees={msum.get('entity_trees_total')} scene={msum.get('worldnode_scene_objects')} "
                f"agg={msum.get('worldnode_prop_aggregate_instances')}",
                flush=True,
            )
        except Exception as exc:
            map_errors.append({"map": stem, "error": str(exc)})
            print(f"  [ERR] {stem}: {exc}", file=sys.stderr, flush=True)

    # Scan Workshop Tools official `prefabs/*.vmap` and `tilesets/*.vmap` if installed locally
    prefab_catalog: list[dict[str, Any]] = []
    tileset_catalog: list[dict[str, Any]] = []
    if tools_maps_dir.is_dir():
        prefabs_dir = tools_maps_dir / "prefabs"
        tilesets_dir = tools_maps_dir / "tilesets"
        if prefabs_dir.is_dir():
            for pf in sorted(prefabs_dir.glob("*.vmap")):
                info = scan_binary_vmap_refs(pf)
                prefab_catalog.append(info)
                for ext_list in info["assets"].values():
                    all_external_assets.update(ext_list)
        if tilesets_dir.is_dir():
            for tf in sorted(tilesets_dir.glob("*.vmap")):
                info = scan_binary_vmap_refs(tf)
                tileset_catalog.append(info)
                for ext_list in info["assets"].values():
                    all_external_assets.update(ext_list)

    (decoded_dir / "workshop_tools_prefabs_and_tilesets.json").write_text(
        json.dumps(
            {
                "tools_maps_dir": str(tools_maps_dir),
                "dota_vmap_source_exists": (tools_maps_dir / "dota.vmap").is_file(),
                "dota_vmap_source_bytes": (tools_maps_dir / "dota.vmap").stat().st_size if (tools_maps_dir / "dota.vmap").is_file() else 0,
                "prefab_count": len(prefab_catalog),
                "tileset_count": len(tileset_catalog),
                "prefabs": prefab_catalog,
                "tilesets": tileset_catalog,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    # Cross-check against pak01_dir.vpk and decode exact MDAT 3D bounds + material skins for all official .vmdl assets
    pak01_crosscheck, pak01_vmdl_bounds = s2dec.crosscheck_and_measure_pak01_assets(
        pak01_path,
        all_external_assets,
        set(),
    )
    (decoded_dir / "pak01_asset_crosscheck.json").write_text(
        json.dumps(pak01_crosscheck, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (decoded_dir / "pak01_vmdl_bounds.json").write_text(
        json.dumps(pak01_vmdl_bounds, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    (maps_out_dir / "all_nested_maps_summary.json").write_text(
        json.dumps(
            {
                "total_official_vpks": len(stems),
                "decoded_vpks": len(map_summaries),
                "decode_errors": map_errors,
                "maps": map_summaries,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    elapsed = round(time.monotonic() - t0, 2)
    unpack_summary = {
        "archive_id": "official_dota2_742_maps",
        "title": "Official Valve Dota 2 7.42 Map + 13 Immortal/Crownfall/Seasonal Terrains + Official Prefabs & Tilesets",
        "steam_inf": steam_inf_txt.strip().splitlines(),
        "elapsed_seconds": elapsed,
        "total_map_vpk_mib": round(total_vpk_bytes / 1048576, 2),
        "decoded_map_count": len(map_summaries),
        "map_decode_errors": map_errors,
        "extracted_pak01_configs": len(extracted_cfg),
        "workshop_tools_prefabs_indexed": len(prefab_catalog),
        "workshop_tools_tilesets_indexed": len(tileset_catalog),
        "pak01_crosscheck_totals": pak01_crosscheck.get("map_referenced_totals", {}),
        "pak01_vmdl_bounds_decoded": len(pak01_vmdl_bounds),
    }
    (decoded_dir / "unpack_summary.json").write_text(
        json.dumps(unpack_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    (out_dir / "vpk_file_manifest.json").write_text(
        json.dumps(
            {
                "summary": unpack_summary,
                "extracted_root_configs": extracted_cfg,
                "decoded_maps": [m["map_vpk"] for m in map_summaries],
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    print(f"[DONE] Unpacked Official Dota 2 7.42 Maps in {elapsed}s -> {out_dir}", flush=True)
    return unpack_summary


def main() -> int:
    ap = argparse.ArgumentParser(description="Unpack & decode Official Dota 2 7.42 Map + Official Terrains + Prefabs.")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT_DIR)
    ap.add_argument("--game-dir", type=Path, default=None)
    ap.add_argument("--maps", nargs="*", default=None, help="Optional subset of map stems (default: all 14 official maps)")
    ap.add_argument("--all-placements", action="store_true", help="Retain full worldnode_placements.json on all 14 maps")
    args = ap.parse_args()
    summary = unpack_official_dota2_maps(
        args.out,
        game_dir=args.game_dir,
        map_stems=args.maps,
        all_placements=args.all_placements,
    )
    return 2 if summary["map_decode_errors"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
