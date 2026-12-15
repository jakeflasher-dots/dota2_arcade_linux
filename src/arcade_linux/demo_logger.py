"""Native Dota 2 Hero Demo cosmetic loadout logger (`./arcade demo-logger`).

Uses Valve's official Game State Integration (`CGameIntegrationDataRenderer_Wearables_v1` in `libclient.so`)
to capture live `(item_def, style_idx)` pairs from `PlayerID 0`'s spawned `C_EconWearable` entities in
`hero_demo_main` — including unowned mix-and-match preview cosmetics, Arcanas, Personas, multi-style unlocks,
wards/summons, and zero-`.vmdl` effects — and resolves them in memory against `game/dota/pak01_dir.vpk`
into human-readable Simplified Chinese & English names plus drop-in `outworld_tavern` unit cosmetic specs,
flushing a clean `.jsonl` file when Dota 2 exits.

Lotus can also capture Demo Courier from a private, process-local Hero Demo
VScript listener. The courier is a separate entity outside GSI's wearables.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import pickle
import re
import secrets
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from typing import Any

from .local_bridge import (
    LUA_DIR,
    LogReader,
    REPO_ROOT,
    SAVE_DIR,
    build_dota_launch_command,
    find_native_dota_pids,
)
from .steam_locator import is_dota_running, locate_native_game_dir
from .vpk_reader import open_vpk

CACHE_DIR = REPO_ROOT / ".cache"
SCHEMA_CACHE_REV = 4
GSI_CFG_FILENAME = "gamestate_integration_arcade_demo_logger.cfg"
AUTOMATON_CFG_FILENAME = "arcade_demo_logger.cfg"
DEFAULT_OUTPUT_JSONL = SAVE_DIR / "hero_demo_loadouts.jsonl"


@dataclass(frozen=True)
class AutomatonPersonaSpec:
    slug: str
    aliases: tuple[str, ...]
    console_cmd: str
    hero_npc: str
    persona_def_id: int
    default_persona_defs: tuple[int, ...]
    title_zh: str
    title_en: str


# Dark Carnival (`EVENT_ID_DARK_CARNIVAL`) Automaton Personas.
# Valve placed these 5 standalone `persona_selector` items (`bundle = None`, zero non-default `*_persona_1` sets)
# inside `DOTADarkCarnivalStorePage` rather than Armory's `#PersonaSelector` for unowned accounts.
AUTOMATON_PERSONAS: tuple[AutomatonPersonaSpec, ...] = (
    AutomatonPersonaSpec(
        slug="axe",
        aliases=("axe", "npc_dota_hero_axe"),
        console_cmd="bot_axe",
        hero_npc="npc_dota_hero_axe",
        persona_def_id=31367,
        default_persona_defs=(896, 898),
        title_zh="斧王机关人身心",
        title_en="Axe Automaton Persona",
    ),
    AutomatonPersonaSpec(
        slug="lc",
        aliases=("lc", "legion", "legion_commander", "npc_dota_hero_legion_commander"),
        console_cmd="bot_lc",
        hero_npc="npc_dota_hero_legion_commander",
        persona_def_id=36191,
        default_persona_defs=(872, 850, 882),
        title_zh="军团指挥官机关人身心",
        title_en="Legion Commander Automaton Persona",
    ),
    AutomatonPersonaSpec(
        slug="oracle",
        aliases=("oracle", "npc_dota_hero_oracle"),
        console_cmd="bot_oracle",
        hero_npc="npc_dota_hero_oracle",
        persona_def_id=31357,
        default_persona_defs=(842, 844),
        title_zh="神谕者机关人身心",
        title_en="Oracle Automaton Persona",
    ),
    AutomatonPersonaSpec(
        slug="morphling",
        aliases=("morphling", "morph", "npc_dota_hero_morphling"),
        console_cmd="bot_morph",
        hero_npc="npc_dota_hero_morphling",
        persona_def_id=36193,
        default_persona_defs=(868, 870),
        title_zh="变体精灵机关人身心",
        title_en="Morphling Automaton Persona",
    ),
    AutomatonPersonaSpec(
        slug="bristleback",
        aliases=("bristleback", "bb", "npc_dota_hero_bristleback"),
        console_cmd="bot_bb",
        hero_npc="npc_dota_hero_bristleback",
        persona_def_id=36214,
        default_persona_defs=(883, 885),
        title_zh="钢背兽机关人身心",
        title_en="Bristleback Automaton Persona",
    ),
)

AUTOMATON_BY_ALIAS: dict[str, AutomatonPersonaSpec] = {
    alias: spec for spec in AUTOMATON_PERSONAS for alias in spec.aliases
}
AUTOMATON_CHOICES: tuple[str, ...] = (
    "axe",
    "lc",
    "legion_commander",
    "oracle",
    "morphling",
    "morph",
    "bristleback",
    "bb",
)

# Global stock placeholder item_defs in `items_game.txt` (`ability_effects_1..9`, `hero_effigy`, `No Pet`).
GLOBAL_STOCK_ITEM_DEFS = frozenset({*range(790, 799), 816, 8366})

# Slots excluded from counting alone as a hero visual customization or entering `homm_export.item_defs`.
# Note: `"none"` filters automatic global seasonal/event effect items (e.g. Fall 2026 / Dark Carnival effects)
# that Dota 2 attaches to every hero automatically.
NON_UNIT_COSMETIC_SLOTS = frozenset(
    {"none", "hero_effigy", "hero_effigy_persona_1", "heroic_statue", "pet_effigy", "emblem"}
)
NON_HOMM_EXPORT_SLOTS = NON_UNIT_COSMETIC_SLOTS | frozenset({"taunt", "taunt_persona_1", "action_item"})
NON_WEARABLE_MODEL_SUBSTRINGS = ("invisiblebox.vmdl", "error.vmdl", "prop_null.vmdl")

_KV_TOKEN_RE = re.compile(r'"((?:\\.|[^"\\])*)"|(\{|\})|//[^\r\n]*|([^\s"{}/]+)')
_WEARABLE_KEY_RE = re.compile(r"^wearable(\d+)$")
_ESCAPE_MAP = {'\\"': '"', "\\\\": "\\", "\\n": "\n", "\\r": "\r", "\\t": "\t"}
_ESCAPE_RE = re.compile(r'\\[\\"nrt]')

_MERGE_DICT_KEYS = frozenset({"items_game", "items", "prefabs", "item_sets", "DOTAHeroes", "Tokens", "lang"})


def _unescape_kv(s: str) -> str:
    if "\\" not in s:
        return s
    return _ESCAPE_RE.sub(lambda m: _ESCAPE_MAP.get(m.group(0), m.group(0)), s)


def parse_kv1_nested(text: str) -> dict[str, Any]:
    """Parse nested Valve KeyValues1 (`items_game.txt`, `npc_dota_hero_*.txt`), preserving duplicate subblocks."""
    root: dict[str, Any] = {}
    stack: list[tuple[dict[str, Any], str | None]] = [(root, None)]
    dup_seq = 0

    for m in _KV_TOKEN_RE.finditer(text):
        q_str, brace, bare = m.group(1), m.group(2), m.group(3)
        if q_str is not None or bare is not None:
            tok = _unescape_kv(q_str) if q_str is not None else bare
            cur_dict, pending_key = stack[-1]
            if pending_key is None:
                stack[-1] = (cur_dict, tok)
            else:
                if pending_key in cur_dict:
                    dup_seq += 1
                    cur_dict[f"{pending_key}__dup{dup_seq}"] = tok
                else:
                    cur_dict[pending_key] = tok
                stack[-1] = (cur_dict, None)
        elif brace == "{":
            cur_dict, pending_key = stack[-1]
            key = pending_key if pending_key is not None else f"__anon{dup_seq}"
            stack[-1] = (cur_dict, None)
            existing = cur_dict.get(key)
            if isinstance(existing, dict) and key in _MERGE_DICT_KEYS:
                child = existing
            else:
                child = {}
                if key in cur_dict:
                    dup_seq += 1
                    cur_dict[f"{key}__dup{dup_seq}"] = child
                else:
                    cur_dict[key] = child
            stack.append((child, None))
        elif brace == "}":
            if len(stack) > 1:
                stack.pop()
    return root


def parse_kv1_localization_tokens(text: str) -> dict[str, str]:
    """Fast flat KeyValues1 `"Tokens"` extractor mapping lowercased localization keys to UTF-8 strings."""
    tokens: dict[str, str] = {}
    depth = 0
    in_tokens_depth = 0
    pending_key: str | None = None

    for m in _KV_TOKEN_RE.finditer(text):
        q_str, brace, bare = m.group(1), m.group(2), m.group(3)
        if q_str is not None or bare is not None:
            tok = _unescape_kv(q_str) if q_str is not None else bare
            if pending_key is None:
                pending_key = tok
            else:
                if in_tokens_depth > 0 and not pending_key.startswith("["):
                    tokens[pending_key.lower()] = tok
                pending_key = None
        elif brace == "{":
            depth += 1
            if pending_key and pending_key.lower() == "tokens" and in_tokens_depth == 0:
                in_tokens_depth = depth
            pending_key = None
        elif brace == "}":
            if depth == in_tokens_depth:
                in_tokens_depth = 0
            depth = max(0, depth - 1)
            pending_key = None
    return tokens


def _base_key(k: str) -> str:
    idx = k.find("__dup")
    return k[:idx] if idx >= 0 else k


@dataclass(frozen=True)
class StyleMeta:
    style_idx: int
    name_zh: str
    name_en: str
    model_player: str
    skin: int | None
    model_player3: str = ""


@dataclass(frozen=True)
class ItemMeta:
    def_id: int
    internal_name: str
    name_zh: str
    name_en: str
    prefab: str
    slot: str
    rarity: str
    is_default: bool
    model_player: str
    styles: dict[int, StyleMeta]
    asset_modifiers: tuple[tuple[str, str, str, str], ...]  # (type, asset, modifier, style_str)
    bundle_def_id: int | None
    bundle_zh: str
    bundle_en: str
    model_player3: str = ""


@dataclass(frozen=True)
class HeroMeta:
    hero_npc: str
    hero_zh: str
    hero_en: str
    base_model: str
    model_scale: float
    slots: dict[str, tuple[str, str, int]]  # slot_lower -> (slot_zh, slot_en, slot_index)


class EconSchemaResolver:
    """In-memory `pak01_dir.vpk` cosmetic & localization resolver with `(size, mtime_ns)`-keyed `.cache` persistence."""

    def __init__(
        self,
        heroes: dict[str, HeroMeta],
        items: dict[int, ItemMeta],
        global_slots: dict[str, tuple[str, str]],
        pak_stamp: tuple[int, int],
    ) -> None:
        self.heroes = heroes
        self.items = items
        self.global_slots = global_slots
        self.pak_stamp = pak_stamp

    @classmethod
    def load(cls, game_dir: Path) -> EconSchemaResolver:
        pak_path = game_dir / "dota" / "pak01_dir.vpk"
        if not pak_path.is_file():
            raise FileNotFoundError(f"Dota 2 VPK not found: {pak_path}")

        pak_st = pak_path.stat()
        pak_stamp = (pak_st.st_size, pak_st.st_mtime_ns)
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file = CACHE_DIR / f"econ_schema_v{SCHEMA_CACHE_REV}_{pak_st.st_size}_{pak_st.st_mtime_ns}.pkl"
        if cache_file.is_file():
            try:
                with cache_file.open("rb") as f:
                    cached = pickle.load(f)
                if isinstance(cached, cls) and getattr(cached, "pak_stamp", None) == pak_stamp:
                    return cached
            except Exception:
                pass

        arc = open_vpk(pak_path)

        t0 = time.monotonic()
        print("[demo-logger] Indexing Dota 2 cosmetic schema & ZH/EN localizations from pak01_dir.vpk...", flush=True)

        def read_txt(vpk_rel: str) -> str:
            if vpk_rel not in arc:
                return ""
            return arc.read(vpk_rel).decode("utf-8-sig", errors="replace")

        items_zh = parse_kv1_localization_tokens(read_txt("resource/localization/items_schinese.txt"))
        items_en = parse_kv1_localization_tokens(read_txt("resource/localization/items_english.txt"))
        dota_zh = parse_kv1_localization_tokens(read_txt("resource/localization/dota_schinese.txt"))
        dota_en = parse_kv1_localization_tokens(read_txt("resource/localization/dota_english.txt"))
        abil_zh = parse_kv1_localization_tokens(read_txt("resource/localization/abilities_schinese.txt"))
        abil_en = parse_kv1_localization_tokens(read_txt("resource/localization/abilities_english.txt"))

        def loc_lookup(token: str, *tables: dict[str, str]) -> str:
            if not token:
                return ""
            clean = token[1:].lower() if token.startswith("#") else token.lower()
            for tbl in tables:
                if val := tbl.get(clean):
                    return val
            return ""

        # Global `#LoadoutSlot_<slot>` fallback labels
        global_slots: dict[str, tuple[str, str]] = {}
        for k, v_zh in dota_zh.items():
            if k.startswith("loadoutslot_"):
                short = k[len("loadoutslot_") :]
                global_slots[short] = (v_zh, dota_en.get(k, short))

        # Parse base `npc_heroes.txt` + per-hero `scripts/npc/heroes/npc_dota_hero_*.txt`
        merged_hero_kvs: dict[str, dict[str, Any]] = {}
        base_heroes_root = parse_kv1_nested(read_txt("scripts/npc/npc_heroes.txt")).get("DOTAHeroes", {})
        if isinstance(base_heroes_root, dict):
            for hk, hv in base_heroes_root.items():
                bk = _base_key(hk)
                if bk.startswith("npc_dota_hero_") and isinstance(hv, dict):
                    merged_hero_kvs[bk] = dict(hv)

        for entry_name in sorted(arc.entries):
            if entry_name.startswith("scripts/npc/heroes/npc_dota_hero_") and entry_name.endswith(".txt"):
                h_doc = parse_kv1_nested(read_txt(entry_name)).get("DOTAHeroes", {})
                if isinstance(h_doc, dict):
                    for hk, hv in h_doc.items():
                        bk = _base_key(hk)
                        if bk.startswith("npc_dota_hero_") and isinstance(hv, dict):
                            merged_hero_kvs.setdefault(bk, {}).update(hv)

        heroes: dict[str, HeroMeta] = {}
        for hero_npc, hv in merged_hero_kvs.items():
            if hero_npc == "npc_dota_hero_base":
                continue
            h_zh = abil_zh.get(f"{hero_npc.lower()}:n") or dota_zh.get(hero_npc.lower()) or hero_npc
            h_en = abil_en.get(f"{hero_npc.lower()}:n") or dota_en.get(hero_npc.lower()) or hero_npc
            base_model = str(hv.get("Model", "") or "")
            try:
                h_scale = float(hv.get("ModelScale", 1.0) or 1.0)
            except (TypeError, ValueError):
                h_scale = 1.0
            slot_map: dict[str, tuple[str, str, int]] = {}
            item_slots = hv.get("ItemSlots")
            if isinstance(item_slots, dict):
                for sk, sv in item_slots.items():
                    if not isinstance(sv, dict):
                        continue
                    s_name = str(sv.get("SlotName", "") or "").strip().lower()
                    if not s_name:
                        continue
                    try:
                        s_idx = int(sv.get("SlotIndex", sk if str(sk).isdigit() else 999))
                    except ValueError:
                        s_idx = 999
                    s_text = str(sv.get("SlotText", "") or "").strip()
                    if s_text.startswith("#"):
                        s_zh = loc_lookup(s_text, dota_zh, items_zh)
                        s_en = loc_lookup(s_text, dota_en, items_en)
                    elif s_text:
                        ab_tok = f"dota_tooltip_ability_{s_text.lower()}"
                        s_zh = abil_zh.get(ab_tok) or loc_lookup(s_text, dota_zh)
                        s_en = abil_en.get(ab_tok) or loc_lookup(s_text, dota_en)
                    else:
                        s_zh = s_en = ""
                    if not s_zh or not s_en:
                        fb_zh, fb_en = global_slots.get(s_name, (s_name, s_name))
                        s_zh = s_zh or fb_zh
                        s_en = s_en or fb_en
                    slot_map[s_name] = (s_zh, s_en, s_idx)
            heroes[hero_npc] = HeroMeta(
                hero_npc=hero_npc,
                hero_zh=h_zh,
                hero_en=h_en,
                base_model=base_model,
                model_scale=h_scale,
                slots=slot_map,
            )

        # Parse `scripts/items/items_game.txt`
        ig_root = parse_kv1_nested(read_txt("scripts/items/items_game.txt")).get("items_game", {})
        prefabs_raw = ig_root.get("prefabs", {}) if isinstance(ig_root, dict) else {}
        items_raw = ig_root.get("items", {}) if isinstance(ig_root, dict) else {}
        item_sets_raw = ig_root.get("item_sets", {}) if isinstance(ig_root, dict) else {}

        # Index `item_sets` store_bundle names + legacy sets
        store_bundle_names: set[str] = set()
        member_to_itemsets: dict[str, list[tuple[str, str, int]]] = {}  # item_internal_name -> [(set_zh, set_en, member_cnt)]
        if isinstance(item_sets_raw, dict):
            for _sk, sv in item_sets_raw.items():
                if not isinstance(sv, dict):
                    continue
                sb = str(sv.get("store_bundle", "") or "").strip()
                if sb:
                    store_bundle_names.add(sb)
                s_tok = str(sv.get("name", "") or "")
                s_zh = loc_lookup(s_tok, items_zh, dota_zh)
                s_en = loc_lookup(s_tok, items_en, dota_en)
                members_blk = sv.get("items")
                if isinstance(members_blk, dict) and (s_zh or s_en):
                    m_names = [_base_key(mk) for mk, mv in members_blk.items() if str(mv) == "1"]
                    for mn in m_names:
                        member_to_itemsets.setdefault(mn, []).append((s_zh or s_en, s_en or s_zh, len(m_names)))

        # First pass over `items`: collect bundle items (`"bundle" { "item_name" "1" ... }`)
        # Candidate tuple: (is_not_store_bundle, is_multi_hero, member_count, bundle_def_id, bundle_zh, bundle_en)
        member_to_bundles: dict[str, list[tuple[int, int, int, int, str, str]]] = {}
        if isinstance(items_raw, dict):
            for raw_id, iv in items_raw.items():
                b_id_str = _base_key(raw_id)
                if not b_id_str.isdigit() or not isinstance(iv, dict):
                    continue
                bundle_blk = iv.get("bundle")
                if not isinstance(bundle_blk, dict) or not bundle_blk:
                    continue
                b_def = int(b_id_str)
                b_internal = str(iv.get("name", "") or "")
                b_tok = str(iv.get("item_name", "") or "")
                b_zh = loc_lookup(b_tok, items_zh, dota_zh) or b_internal
                b_en = loc_lookup(b_tok, items_en, dota_en) or b_internal
                used_h = iv.get("used_by_heroes")
                hero_cnt = len(used_h) if isinstance(used_h, dict) else 0
                members = [_base_key(mk) for mk, mv in bundle_blk.items() if str(mv) != "0"]
                if not members:
                    continue
                cand = (
                    0 if b_internal in store_bundle_names else 1,
                    0 if hero_cnt == 1 else 1,
                    len(members),
                    b_def,
                    b_zh,
                    b_en,
                )
                for mn in members:
                    member_to_bundles.setdefault(mn, []).append(cand)

        # Second pass over `items`: build `ItemMeta`
        items: dict[int, ItemMeta] = {}
        if isinstance(items_raw, dict):
            for raw_id, iv in items_raw.items():
                id_str = _base_key(raw_id)
                if not id_str.isdigit() or not isinstance(iv, dict):
                    continue
                def_id = int(id_str)
                prefab_name = str(iv.get("prefab", "") or "").strip()
                p_dict = prefabs_raw.get(prefab_name, {}) if isinstance(prefabs_raw, dict) else {}
                if not isinstance(p_dict, dict):
                    p_dict = {}

                eff_slot = str(iv.get("item_slot") if "item_slot" in iv else p_dict.get("item_slot", "") or "").strip().lower()
                eff_rarity = str(iv.get("item_rarity") if "item_rarity" in iv else p_dict.get("item_rarity", "common") or "common").strip().lower()
                eff_baseitem = str(iv.get("baseitem") if "baseitem" in iv else p_dict.get("baseitem", "0") or "0").strip()
                is_default = (
                    prefab_name in ("default_item", "summons")
                    or eff_baseitem == "1"
                    or def_id in GLOBAL_STOCK_ITEM_DEFS
                )

                internal_name = str(iv.get("name", "") or "")
                # Never inherit dummy `item_name` (`#DOTA_Wearable_Sven_DefaultSword`) from prefab
                item_tok = str(iv.get("item_name", "") or "")
                name_zh = loc_lookup(item_tok, items_zh, dota_zh) or internal_name or f"item_{def_id}"
                name_en = loc_lookup(item_tok, items_en, dota_en) or internal_name or f"item_{def_id}"
                mp = str(iv.get("model_player", "") or "").strip()
                mp3 = str(iv.get("model_player3", "") or "").strip()

                visuals = iv.get("visuals")
                vis_dict = visuals if isinstance(visuals, dict) else {}
                styles_raw = vis_dict.get("styles")
                if not isinstance(styles_raw, dict):
                    styles_raw = iv.get("styles") if isinstance(iv.get("styles"), dict) else {}

                styles_map: dict[int, StyleMeta] = {}
                if isinstance(styles_raw, dict):
                    for st_k, st_v in styles_raw.items():
                        st_k_clean = _base_key(st_k)
                        if not st_k_clean.isdigit() or not isinstance(st_v, dict):
                            continue
                        st_idx = int(st_k_clean)
                        st_tok = str(st_v.get("name", "") or "")
                        st_zh = loc_lookup(st_tok, items_zh, dota_zh)
                        st_en = loc_lookup(st_tok, items_en, dota_en)
                        st_mp = str(st_v.get("model_player", "") or "").strip()
                        st_mp3 = str(st_v.get("model_player3", "") or "").strip()
                        raw_skin = st_v.get("skin")
                        st_skin = int(raw_skin) if raw_skin is not None and str(raw_skin).lstrip("-").isdigit() else None
                        styles_map[st_idx] = StyleMeta(
                            style_idx=st_idx,
                            name_zh=st_zh,
                            name_en=st_en,
                            model_player=st_mp,
                            skin=st_skin,
                            model_player3=st_mp3,
                        )

                asset_mods: list[tuple[str, str, str, str]] = []
                for vk, vv in vis_dict.items():
                    if not _base_key(vk).startswith("asset_modifier") or not isinstance(vv, dict):
                        continue
                    am_type = str(vv.get("type", "") or "").strip()
                    if am_type not in (
                        "courier",
                        "courier_flying",
                        "entity_model",
                        "hero_model_change",
                        "model",
                        "model_skin",
                        "additional_wearable",
                        "arcana_level",
                        "hero_scale",
                    ):
                        continue
                    if am_type == "model_skin" and vv.get("criteria"):
                        continue
                    am_asset = str(vv.get("asset", "") or "").strip()
                    if am_type == "model_skin":
                        am_mod = str(vv.get("skin", "") if "skin" in vv else vv.get("modifier", "") or "").strip()
                    else:
                        am_mod = str(
                            vv.get("modifier", "")
                            or vv.get("level", "")
                            or vv.get("ModelScale", "")
                            or ""
                        ).strip()
                    am_style = str(vv.get("style", "") if "style" in vv else "").strip()
                    asset_mods.append((am_type, am_asset, am_mod, am_style))

                bundle_def_id: int | None = None
                bundle_zh = ""
                bundle_en = ""
                if internal_name and not is_default:
                    if b_cands := member_to_bundles.get(internal_name):
                        best_b = min(b_cands)
                        bundle_def_id, bundle_zh, bundle_en = best_b[3], best_b[4], best_b[5]
                    elif s_cands := member_to_itemsets.get(internal_name):
                        best_s = min(s_cands, key=lambda x: x[2])
                        bundle_zh, bundle_en = best_s[0], best_s[1]

                items[def_id] = ItemMeta(
                    def_id=def_id,
                    internal_name=internal_name,
                    name_zh=name_zh,
                    name_en=name_en,
                    prefab=prefab_name,
                    slot=eff_slot,
                    rarity=eff_rarity,
                    is_default=is_default,
                    model_player=mp,
                    styles=styles_map,
                    asset_modifiers=tuple(asset_mods),
                    bundle_def_id=bundle_def_id,
                    bundle_zh=bundle_zh,
                    bundle_en=bundle_en,
                    model_player3=mp3,
                )

        resolver = cls(heroes=heroes, items=items, global_slots=global_slots, pak_stamp=pak_stamp)
        tmp_cache = cache_file.with_name(f".{cache_file.name}.{os.getpid()}.tmp")
        try:
            with tmp_cache.open("wb") as f:
                pickle.dump(resolver, f, protocol=pickle.HIGHEST_PROTOCOL)
            os.replace(tmp_cache, cache_file)
            for old in CACHE_DIR.glob("econ_schema_v*.pkl"):
                if old != cache_file:
                    old.unlink(missing_ok=True)
        except OSError:
            tmp_cache.unlink(missing_ok=True)

        dt = time.monotonic() - t0
        print(f"[demo-logger] Indexed {len(heroes)} heroes and {len(items)} items in {dt:.2f}s (cached).", flush=True)
        return resolver

    def resolve_slot_labels(self, hero: HeroMeta | None, slot: str) -> tuple[str, str, int]:
        slot_l = (slot or "misc").lower()
        if hero and slot_l in hero.slots:
            return hero.slots[slot_l]
        if slot_l.endswith("_persona_1"):
            base_s = slot_l[: -len("_persona_1")]
            if hero and base_s in hero.slots:
                zh, en, idx = hero.slots[base_s]
                return f"{zh} (身心)", f"{en} (Persona)", idx
            if base_s in self.global_slots:
                zh, en = self.global_slots[base_s]
                return f"{zh} (身心)", f"{en} (Persona)", 999
        if slot_l in self.global_slots:
            zh, en = self.global_slots[slot_l]
            return zh, en, 999
        return slot_l, slot_l, 999

    def build_loadout_record(
        self,
        hero_npc: str,
        hero_facet: int,
        wearable_pairs: list[tuple[int, int]],
        *,
        include_stock: bool = False,
    ) -> dict[str, Any] | None:
        """Resolve `(hero_npc, [(item_def, style_idx), ...])` into a structured `.jsonl` record (or None if stock-only)."""
        hero = self.heroes.get(hero_npc)
        hero_zh = hero.hero_zh if hero else hero_npc
        hero_en = hero.hero_en if hero else hero_npc
        rig_model = hero.base_model if hero else ""
        model_scale = hero.model_scale if hero else 1.0
        rig_material_group = ""

        # Detect whether an active non-default Persona is equipped on `persona_selector`
        has_active_persona = any(
            (im := self.items.get(def_id)) is not None and im.slot == "persona_selector" and not im.is_default
            for def_id, _ in wearable_pairs
        )

        # Collect cross-slot `type == "model"` refits (e.g. Pudge/VS Arcana refit swaps), `entity_model` overrides,
        # `hero_scale` overrides, and `additional_wearable` secondary meshes across active items matching `style_idx`.
        model_refits: dict[str, str] = {}
        entity_model_overrides: dict[str, str] = {}
        additional_wearables: list[str] = []
        active_arcana_level: int | None = None

        for def_id, style_idx in wearable_pairs:
            im = self.items.get(def_id)
            if im is None:
                continue
            if im.slot in NON_UNIT_COSMETIC_SLOTS:
                continue
            if has_active_persona and im.is_default and im.slot and not im.slot.endswith("_persona_1") and im.slot != "persona_selector":
                continue
            if not has_active_persona and im.is_default and im.slot.endswith("_persona_1"):
                continue

            for am_type, am_asset, am_mod, am_style in im.asset_modifiers:
                if am_style not in ("", str(style_idx)):
                    continue
                if am_type == "entity_model":
                    if am_asset == hero_npc and am_mod:
                        rig_model = am_mod
                    elif am_asset and am_mod and not im.is_default:
                        entity_model_overrides[am_asset] = am_mod
                elif am_type == "model_skin" and (not am_asset or am_asset == hero_npc) and am_mod != "":
                    if am_mod != "0":
                        rig_material_group = am_mod
                    elif not rig_material_group:
                        rig_material_group = ""
                elif am_type == "hero_scale" and (not am_asset or am_asset == hero_npc) and am_mod:
                    try:
                        model_scale = float(am_mod)
                    except ValueError:
                        pass
                elif am_type == "hero_model_change" and am_asset and am_mod and not im.is_default:
                    entity_model_overrides[am_asset] = am_mod
                elif am_type == "model" and am_asset and am_mod:
                    model_refits[am_asset] = am_mod
                elif am_type == "additional_wearable" and am_asset:
                    additional_wearables.append(am_asset)
                elif am_type == "arcana_level" and am_mod.isdigit():
                    active_arcana_level = int(am_mod)

        custom_items: list[dict[str, Any]] = []
        meaningful_custom_count = 0
        homm_item_defs: list[str] = []
        homm_item_styles: list[list[int]] = []
        seen_homm_defs: set[int] = set()
        raw_wearable_models: list[str] = []
        model_styles: dict[str, dict[str, Any]] = {}

        # Sort items deterministically by hero SlotIndex then def_id
        indexed_pairs: list[tuple[int, int, int, ItemMeta | None]] = []
        for def_id, style_idx in wearable_pairs:
            im = self.items.get(def_id)
            slot_name = im.slot if im else "misc"
            _, _, s_order = self.resolve_slot_labels(hero, slot_name)
            indexed_pairs.append((s_order, def_id, style_idx, im))
        indexed_pairs.sort(key=lambda t: (t[0], t[1]))

        for _s_order, def_id, style_idx, im in indexed_pairs:
            if im is None:
                if def_id not in seen_homm_defs:
                    seen_homm_defs.add(def_id)
                    homm_item_defs.append(str(def_id))
                    homm_item_styles.append([int(def_id), int(style_idx)])
                custom_items.append({
                    "slot": "unknown",
                    "slot_zh": "未知槽位",
                    "slot_en": "Unknown Slot",
                    "item_def": def_id,
                    "name_zh": f"未知饰品 #{def_id}",
                    "name_en": f"Unknown Item #{def_id}",
                    "style_idx": style_idx,
                    "style_zh": "",
                    "style_en": "",
                    "rarity": "unknown",
                    "model": "",
                    "model_kind": "unknown",
                    "bundle_def_id": None,
                    "bundle_zh": "",
                    "bundle_en": "",
                })
                meaningful_custom_count += 1
                continue

            if im.slot in NON_UNIT_COSMETIC_SLOTS:
                continue
            if has_active_persona and im.is_default and im.slot and not im.slot.endswith("_persona_1") and im.slot != "persona_selector":
                continue
            if not has_active_persona and im.is_default and im.slot.endswith("_persona_1"):
                continue

            slot_zh, slot_en, _ = self.resolve_slot_labels(hero, im.slot)
            st_meta = im.styles.get(style_idx)
            has_multi_styles = len(im.styles) > 1
            style_zh = st_meta.name_zh if (st_meta and has_multi_styles) else ""
            style_en = st_meta.name_en if (st_meta and has_multi_styles) else ""

            eff_mp = st_meta.model_player if (st_meta and st_meta.model_player) else im.model_player
            if hero_npc == "npc_dota_hero_tiny":
                eff_mp3 = st_meta.model_player3 if (st_meta and st_meta.model_player3) else im.model_player3
                if eff_mp3 and (not eff_mp or "tiny_01" in eff_mp.lower()):
                    eff_mp = eff_mp3
            if eff_mp in model_refits:
                eff_mp = model_refits[eff_mp]
            refit_nulled = bool(eff_mp and any(sub in eff_mp.lower() for sub in NON_WEARABLE_MODEL_SUBSTRINGS))
            if refit_nulled:
                eff_mp = ""

            model_kind = "hidden_by_refit" if refit_nulled else ("wearable" if eff_mp else "effect_only")
            resolved_model = eff_mp
            if not resolved_model and not refit_nulled:
                for am_type, am_asset, am_mod, am_style in im.asset_modifiers:
                    if am_style not in ("", str(style_idx)):
                        continue
                    if am_type == "entity_model" and am_asset == hero_npc and am_mod:
                        resolved_model = am_mod
                        model_kind = "rig_override"
                        break
                    if am_type in ("entity_model", "hero_model_change") and am_asset and am_mod:
                        resolved_model = am_mod
                        model_kind = f"{am_type}:{am_asset}"
                        break

            # Persona defaults can own a spell or summon even without a wearable mesh.
            include_in_homm = not im.is_default or bool(eff_mp) or (
                has_active_persona and im.slot.endswith("_persona_1")
            )
            if include_in_homm and im.slot not in NON_HOMM_EXPORT_SLOTS and def_id not in seen_homm_defs:
                seen_homm_defs.add(def_id)
                homm_item_defs.append(str(def_id))
                homm_item_styles.append([int(def_id), int(style_idx)])
                if eff_mp:
                    raw_wearable_models.append(eff_mp)
                    eff_skin = st_meta.skin if st_meta and st_meta.skin is not None else (style_idx if style_idx > 0 and st_meta else 0)
                    st_entry: dict[str, Any] = {}
                    if eff_skin and eff_skin > 0:
                        st_entry["material_group"] = str(eff_skin)
                        st_entry["econ_skin"] = int(eff_skin)
                    if active_arcana_level is not None and active_arcana_level >= 2 and "arcana" in eff_mp.lower():
                        st_entry["bodygroups"] = {"arcana": active_arcana_level}
                    if st_entry:
                        model_styles[eff_mp] = st_entry

            if not im.is_default:
                if im.slot not in ("taunt", "taunt_persona_1", "action_item"):
                    meaningful_custom_count += 1
                custom_items.append({
                    "slot": im.slot,
                    "slot_zh": slot_zh,
                    "slot_en": slot_en,
                    "item_def": def_id,
                    "name_zh": im.name_zh,
                    "name_en": im.name_en,
                    "style_idx": style_idx,
                    "style_zh": style_zh,
                    "style_en": style_en,
                    "rarity": im.rarity,
                    "model": resolved_model,
                    "model_kind": model_kind,
                    "bundle_def_id": im.bundle_def_id,
                    "bundle_zh": im.bundle_zh,
                    "bundle_en": im.bundle_en,
                })

        if meaningful_custom_count == 0 and not include_stock:
            return None

        for extra_w in additional_wearables:
            mapped_extra = model_refits.get(extra_w, extra_w)
            if mapped_extra and not any(sub in mapped_extra.lower() for sub in NON_WEARABLE_MODEL_SUBSTRINGS):
                raw_wearable_models.append(mapped_extra)

        rig_norm = rig_model.strip().lower()
        wearable_models: list[str] = []
        seen_wm: set[str] = set()
        for wm in raw_wearable_models:
            wm_l = wm.strip().lower()
            if not wm_l or wm_l == rig_norm or wm_l in seen_wm:
                continue
            if any(sub in wm_l for sub in NON_WEARABLE_MODEL_SUBSTRINGS):
                continue
            seen_wm.add(wm_l)
            wearable_models.append(wm)

        # Build concise human-readable mixture summaries + HoMM skin_name_{zh,en}
        visual_custom = [c for c in custom_items if c["slot"] not in ("taunt", "taunt_persona_1", "action_item")] or custom_items
        parts_zh = [
            f"{c['name_zh']}({c['style_zh']})" if c["style_zh"] else c["name_zh"]
            for c in visual_custom
        ]
        parts_en = [
            f"{c['name_en']} ({c['style_en']})" if c["style_en"] else c["name_en"]
            for c in visual_custom
        ]
        skin_zh = " + ".join(parts_zh) if parts_zh else "默认外观"
        skin_en = " + ".join(parts_en) if parts_en else "Default Loadout"

        sig_payload = f"{hero_npc}|" + ",".join(
            f"{c['slot']}:{c['item_def']}:{c['style_idx']}" for c in custom_items
        )

        return {
            "schema_version": 1,
            "loadout_hash": sig_payload,
            "captured_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "hero_npc": hero_npc,
            "hero_zh": hero_zh,
            "hero_en": hero_en,
            "hero_facet": hero_facet,
            "summary_zh": f"{hero_zh} · {skin_zh}",
            "summary_en": f"{hero_en} — {skin_en}",
            "custom_items": custom_items,
            "homm_export": {
                "source_hero_npc": hero_npc,
                "source_hero_zh": hero_zh,
                "source_hero_en": hero_en,
                "skin_name_zh": skin_zh,
                "skin_name_en": skin_en,
                "rig_model": rig_model,
                "model_scale": round(model_scale, 4),
                "rig_material_group": rig_material_group,
                "rig_bodygroups": {},
                "item_defs": homm_item_defs,
                "item_styles": homm_item_styles,
                "wearable_models": wearable_models,
                "model_styles": model_styles,
                "entity_model_overrides": entity_model_overrides,
            },
        }


class HeroDemoLoadoutRecorder:
    """Thread-safe GSI frame debouncer and `.jsonl` exit writer."""

    def __init__(
        self,
        resolver: EconSchemaResolver,
        auth_token: str,
        output_path: Path,
        *,
        mode: str = "auto",
        include_stock: bool = False,
        overwrite: bool = True,
        settle_sec: float = 0.40,
    ) -> None:
        self.resolver = resolver
        self.auth_token = auth_token
        self.output_path = output_path
        self.mode = mode
        self.include_stock = include_stock
        self.overwrite = overwrite
        self.settle_sec = settle_sec

        self._mu = threading.Lock()
        self._pending_sig: tuple[str, tuple[tuple[int, int], ...]] | None = None
        self._pending_facet: int = 0
        self._pending_since: float = 0.0
        self._committed_Pending_sig: tuple[str, tuple[tuple[int, int], ...]] | None = None
        self._left_demo_since_commit: bool = True

        self.records: list[dict[str, Any]] = []
        self._seen_hashes: dict[str, int] = {}
        self._last_hash: str | None = None
        self.http_posts_seen: int = 0
        self.gsi_packets_seen: int = 0
        self.demo_packets_seen: int = 0
        self._flushed_to_disk = False
        self._checkpoint_path = output_path.parent / f".{output_path.name}.session.{os.getpid()}.tmp"

    def ingest_gsi_payload(self, payload: dict[str, Any]) -> None:
        with self._mu:
            self.http_posts_seen += 1

        auth = payload.get("auth")
        if not isinstance(auth, dict) or auth.get("token") != self.auth_token:
            return

        with self._mu:
            self.gsi_packets_seen += 1

        map_blk = payload.get("map")
        hero_blk = payload.get("hero")
        wear_blk = payload.get("wearables")
        if not isinstance(map_blk, dict):
            with self._mu:
                self._pending_sig = None
                self._left_demo_since_commit = True
            return
        # Support both `hero_demo_main` ("试玩地形") and `dota` ("完整地图" FullMap Hero Demo, where matchid == "0")
        match_id_str = str(map_blk.get("matchid", "0") or "0")
        custom_gm = str(map_blk.get("customgamename", "") or "")
        if match_id_str != "0" and custom_gm != "hero_demo":
            return
        # Ensure `BuildPlayerWearablesJSON` took Branch A on a live spawned hero (not pre-spawn GC fallback)
        if not isinstance(hero_blk, dict) or "alive" not in hero_blk:
            return
        hero_npc = str(hero_blk.get("name", "") or "").strip()
        if not hero_npc.startswith("npc_dota_hero_") or not isinstance(wear_blk, dict):
            return

        indexed: list[tuple[int, int, int]] = []
        for k, v in wear_blk.items():
            m = _WEARABLE_KEY_RE.match(k)
            if not m:
                continue
            slot_i = int(m.group(1))
            try:
                def_id = int(v)
                style_idx = int(wear_blk.get(f"style{slot_i}", 0))
            except (TypeError, ValueError):
                continue
            if def_id > 0:
                indexed.append((slot_i, def_id, style_idx))
        if not indexed:
            return
        indexed.sort(key=lambda t: t[0])
        pairs = tuple((d, s) for _, d, s in indexed)
        hero_facet = int(hero_blk.get("facet", 0) or 0)
        sig = (hero_npc, pairs)

        now = time.monotonic()
        with self._mu:
            self.demo_packets_seen += 1
            self._pending_facet = hero_facet
            if sig == self._committed_Pending_sig:
                self._pending_sig = None
                return
            if sig != self._pending_sig:
                self._pending_sig = sig
                self._pending_since = now

    def poll_settle(self, *, force: bool = False) -> None:
        now = time.monotonic()
        sig_to_commit: tuple[str, tuple[tuple[int, int], ...]] | None = None
        hero_facet = 0
        left_demo = False
        with self._mu:
            if self._pending_sig is not None and (force or (now - self._pending_since) >= self.settle_sec):
                sig_to_commit = self._pending_sig
                hero_facet = self._pending_facet
                left_demo = self._left_demo_since_commit
                self._left_demo_since_commit = False
                self._committed_Pending_sig = sig_to_commit
                self._pending_sig = None

        if sig_to_commit is None:
            return

        hero_npc, pairs = sig_to_commit
        rec = self.resolver.build_loadout_record(
            hero_npc,
            hero_facet,
            list(pairs),
            include_stock=self.include_stock,
        )
        if rec is None:
            print(
                f"[demo-logger] Skipped stock default spawn for {hero_npc} (customize at least 1 piece in Armory to record).",
                flush=True,
            )
            return

        self.record(rec, left_demo)

    def record(self, rec: dict[str, Any], left_demo: bool) -> None:
        l_hash = rec["loadout_hash"]
        with self._mu:
            if self.mode == "pair":
                if l_hash == self._last_hash and not left_demo and self.records:
                    self.records[-1]["captured_at"] = rec["captured_at"]
                    return
            else:
                if l_hash in self._seen_hashes:
                    idx = self._seen_hashes[l_hash]
                    self.records[idx]["captured_at"] = rec["captured_at"]
                    self._last_hash = l_hash
                    print(f"[demo-logger] (Re-visited #{idx + 1}) {rec.get('summary_zh') or rec['summary_en']}", flush=True)
                    return

            self._last_hash = l_hash
            seq_no = len(self.records) + 1
            if self.mode == "pair":
                self._seen_hashes.setdefault(l_hash, len(self.records))
            else:
                self._seen_hashes[l_hash] = len(self.records)
            self.records.append(rec)
            self._write_checkpoint_locked()

        if rec.get("kind") == "courier":
            print(f"[demo-logger] Recorded courier #{seq_no} — {rec['summary_en']}", flush=True)
            return
        print(f"\n[demo-logger] ★ Recorded Loadout #{seq_no}: {rec['summary_zh']}", flush=True)
        print(f"              EN: {rec['summary_en']}", flush=True)
        for ci in rec["custom_items"]:
            st_sfx = f" [款式: {ci['style_zh']} / {ci['style_en']}]" if (ci["style_zh"] or ci["style_en"]) else ""
            bd_sfx = f"  (套装: {ci['bundle_zh']})" if ci["bundle_zh"] else ""
            print(
                f"                • [{ci['slot_zh']}] {ci['name_zh']} / {ci['name_en']} (def={ci['item_def']}){st_sfx}{bd_sfx}",
                flush=True,
            )

    def _write_checkpoint_locked(self) -> None:
        try:
            self.output_path.parent.mkdir(parents=True, exist_ok=True)
            body = "".join(json.dumps(r, ensure_ascii=False) + "\n" for r in self.records)
            self._checkpoint_path.write_text(body, encoding="utf-8")
        except OSError:
            pass

    def flush_final_jsonl(self, *, allow_empty_overwrite: bool = True) -> Path:
        self.poll_settle(force=True)
        with self._mu:
            if self._flushed_to_disk:
                return self.output_path
            self._flushed_to_disk = True
            self.output_path.parent.mkdir(parents=True, exist_ok=True)

            if self.records:
                existing_hashes: set[str] = set()
                existing_lines: list[str] = []
                if not self.overwrite and self.output_path.is_file():
                    for raw_line in self.output_path.read_text(encoding="utf-8", errors="replace").splitlines():
                        s = raw_line.strip()
                        if not s:
                            continue
                        try:
                            obj = json.loads(s)
                            if isinstance(obj, dict) and obj.get("loadout_hash"):
                                existing_hashes.add(str(obj["loadout_hash"]))
                        except json.JSONDecodeError:
                            pass
                        existing_lines.append(s)

                if self.mode == "pair":
                    new_lines = [json.dumps(r, ensure_ascii=False) for r in self.records]
                else:
                    new_lines = [
                        json.dumps(r, ensure_ascii=False)
                        for r in self.records
                        if self.overwrite or r["loadout_hash"] not in existing_hashes
                    ]
                all_lines = new_lines if self.overwrite else (existing_lines + new_lines)
                tmp_out = self.output_path.with_name(f".{self.output_path.name}.{os.getpid()}.tmp")
                tmp_out.write_text("".join(line + "\n" for line in all_lines), encoding="utf-8")
                os.replace(tmp_out, self.output_path)
            elif self.overwrite and allow_empty_overwrite and self.output_path.is_file():
                tmp_out = self.output_path.with_name(f".{self.output_path.name}.{os.getpid()}.tmp")
                tmp_out.write_text("", encoding="utf-8")
                os.replace(tmp_out, self.output_path)

            self._checkpoint_path.unlink(missing_ok=True)
            return self.output_path


class _GSIHandler(BaseHTTPRequestHandler):
    recorder: HeroDemoLoadoutRecorder

    def log_message(self, _format: str, *_args: Any) -> None:
        return

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if 0 < length <= 4 * 1024 * 1024 else b""
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", "2")
        self.end_headers()
        self.wfile.write(b"OK")
        if raw:
            try:
                payload = json.loads(raw.decode("utf-8", errors="replace"))
                if isinstance(payload, dict):
                    self.recorder.ingest_gsi_payload(payload)
            except json.JSONDecodeError:
                pass


def write_ephemeral_gsi_cfg(game_dir: Path, port: int, auth_token: str) -> Path:
    cfg_dir = game_dir / "dota" / "cfg" / "gamestate_integration"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = cfg_dir / GSI_CFG_FILENAME
    content = (
        '"Arcade Hero Demo Cosmetic Logger"\n'
        "{\n"
        f'\t"uri"\t\t\t"http://127.0.0.1:{port}"\n'
        '\t"timeout"\t\t"5.0"\n'
        '\t"buffer"\t\t"0.1"\n'
        '\t"throttle"\t\t"0.2"\n'
        '\t"heartbeat"\t\t"5.0"\n'
        '\t"auth"\n'
        "\t{\n"
        f'\t\t"token"\t\t"{auth_token}"\n'
        "\t}\n"
        '\t"data"\n'
        "\t{\n"
        '\t\t"provider"\t"1"\n'
        '\t\t"map"\t\t"1"\n'
        '\t\t"hero"\t\t"1"\n'
        '\t\t"wearables"\t"1"\n'
        "\t}\n"
        "}\n"
    )
    cfg_path.write_text(content, encoding="utf-8")
    return cfg_path


def write_ephemeral_automaton_cfg(game_dir: Path) -> Path:
    """Write RAM-only console aliases (`bot_store`, `bot_axe`, `bot_lc`, ...) to `cfg/arcade_demo_logger.cfg`."""
    cfg_dir = game_dir / "dota" / "cfg"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = cfg_dir / AUTOMATON_CFG_FILENAME
    lines = [
        "// Ephemeral Automaton Persona Demo shortcuts (removed automatically on exit)",
        'alias bot_store "panorama_dispatch_event DOTAShowDarkCarnivalStorePage()"',
    ]
    for spec in AUTOMATON_PERSONAS:
        lines.append(
            f'alias {spec.console_cmd} "panorama_dispatch_event DOTADemoHero(\'{spec.hero_npc}\',{spec.persona_def_id})"'
        )
    help_parts = " | ".join(f"{s.console_cmd}={s.title_zh}" for s in AUTOMATON_PERSONAS)
    lines.append(f'alias bot_help "echo [demo-logger] bot_store=暗黑狂欢机关人商店 | {help_parts}"')
    cfg_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return cfg_path


def resolve_automaton_dispatch_expr(automaton_target: str | None) -> tuple[str, str] | None:
    """Return `(panorama_event_expr, human_label)` for `--automaton <hero>`, or None."""
    if not automaton_target:
        return None
    key = automaton_target.strip().lower()
    spec = AUTOMATON_BY_ALIAS.get(key)
    if spec is None:
        valid = ", ".join(s.slug for s in AUTOMATON_PERSONAS)
        raise ValueError(f"Unknown --automaton target {automaton_target!r} (choose from: {valid})")
    return f"DOTADemoHero('{spec.hero_npc}',{spec.persona_def_id})", f"{spec.title_zh} / {spec.title_en} (def={spec.persona_def_id})"


def export_all_automaton_personas(
    *,
    game_dir: Path | None = None,
    output_path: Path | None = None,
    overwrite: bool = True,
    mode: str = "auto",
) -> Path:
    """Directly resolve and write/merge all 5 Dark Carnival Automaton Personas into `output_path`."""
    resolved_game_dir = locate_native_game_dir(game_dir)
    out_jsonl = (output_path or DEFAULT_OUTPUT_JSONL).expanduser().resolve()
    resolver = EconSchemaResolver.load(resolved_game_dir)
    recorder = HeroDemoLoadoutRecorder(resolver, auth_token="", output_path=out_jsonl, mode=mode, overwrite=overwrite)
    for spec in AUTOMATON_PERSONAS:
        pairs = [(spec.persona_def_id, 0), *((d, 0) for d in spec.default_persona_defs)]
        rec = resolver.build_loadout_record(spec.hero_npc, 0, pairs)
        if rec is not None:
            l_hash = rec["loadout_hash"]
            recorder._seen_hashes.setdefault(l_hash, len(recorder.records))
            recorder._last_hash = l_hash
            recorder.records.append(rec)
            print(
                f"[demo-logger] ★ Prepared Automaton [{l_hash}]: {rec['summary_zh']} "
                f"(rig={rec['homm_export']['rig_model']}, scale={rec['homm_export']['model_scale']}, "
                f"wearables={len(rec['homm_export']['wearable_models'])})",
                flush=True,
            )
    saved = recorder.flush_final_jsonl()
    print(f"[demo-logger] Exported {len(recorder.records)} Automaton Persona loadout(s) -> {saved}", flush=True)
    return saved


@dataclass(frozen=True)
class DemoSessionOutcome:
    exit_code: int
    interrupted: bool
    recorded_count: int
    output_path: Path


class CourierCapture:
    """Read only the local courier spawned by the launched Hero Demo."""

    def __init__(self, game: Path, folder: Path, cmd: list[str], recorder: HeroDemoLoadoutRecorder):
        wrapper = shutil.which("bwrap")
        if not wrapper:
            raise RuntimeError("Install bubblewrap for a private Hero Demo courier session.")
        script = game / "dota_addons/hero_demo/scripts/vscripts/addon_game_mode.lua"
        self.recorder = recorder
        self.reader = LogReader(game / "dota/console.log")
        # Keep all matches for models shared by multiple definitions.
        self.by_model: dict[str, set[tuple[int, str]]] = {}
        for item in recorder.resolver.items.values():
            if item.prefab != "courier":
                continue
            for kind, team, path, style in item.asset_modifiers:
                if (kind in ("courier", "courier_flying") and team.lower() in ("", "radiant")
                        and (not style or style.isdecimal())):
                    self.by_model.setdefault(path.lower(), set()).add((item.def_id, style))
        nonce = secrets.token_hex(12)
        self.marker = f"[ArcadeCourier {nonce}] ".encode()
        listener = (LUA_DIR / "demo_courier.lua").read_text().replace("@SESSION@", nonce)
        local = folder / script.name
        local.write_bytes(script.read_bytes() + b"\n" + listener.encode())
        # Bind just this copy over the entry point inside the launched process.
        # No writes or restoration of Steam's files, including on interruption.
        self.cmd = [wrapper, "--dev-bind", "/", "/", "--ro-bind", str(local), str(script), "--", *cmd]

    def _candidate(self, definition: int, style: str) -> dict[str, Any]:
        item = self.recorder.resolver.items[definition]
        name = item.name_en
        idx = int(style) if style else None
        if idx is not None:
            label = item.styles.get(idx)
            name += " — " + (label.name_en if label and label.name_en else f"Style {idx}")
        return {"summary_en": name, "item_def": definition, "style": idx}

    def drain(self) -> None:
        for line in self.reader.read():
            if self.marker not in line:
                continue
            model = line.partition(self.marker)[2].strip().decode(errors="replace").lower()
            if model in ("models/props_gameplay/donkey.vmdl", "models/props_gameplay/donkey_wings.vmdl"):
                if not self.recorder.include_stock:
                    print("[demo-logger] Skipped the default donkey (use --include-stock to capture it).", flush=True)
                    continue
                choices = [{"summary_en": "Default Courier", "item_def": 595, "style": None}]
            else:
                choices = [self._candidate(*pair) for pair in sorted(self.by_model.get(model, ()))]
            if not choices:
                print(f"[demo-logger] No installed courier matches {model}. Skipping.", flush=True)
                continue
            selection = choices[0] if len(choices) == 1 else {
                "summary_en": " / ".join(c["summary_en"] for c in choices), "candidates": choices,
            }
            self.recorder.record({
                "schema_version": 1, "kind": "courier", "model": model,
                "loadout_hash": f"courier|{model}",
                "captured_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                **selection,
            }, left_demo=True)


def serve_demo_logger_session(
    *,
    game_dir: Path | None = None,
    output_path: Path | None = None,
    mode: str = "auto",
    overwrite: bool = True,
    include_stock: bool = False,
    automaton: str | None = None,
    launch: bool = True,
    launch_mode: str = "direct",
    runtime: str = "auto",
    proton_hint: str | None = None,
    renderer: str = "auto",
    gpu: str = "auto",
    language: str = "schinese",
    port: int = 0,
    extra_args: list[str] | None = None,
    resume_cli_hint: str | None = None,
    capture_source: str = "hero",
) -> DemoSessionOutcome:
    """Capture hero wearables, spawned couriers or both until the session ends."""
    resolved_game_dir = locate_native_game_dir(game_dir)
    raw_output_arg = output_path or DEFAULT_OUTPUT_JSONL
    out_jsonl = raw_output_arg.expanduser().resolve()
    automaton_dispatch = resolve_automaton_dispatch_expr(automaton)
    heroes = capture_source in ("hero", "both")
    courier = capture_source in ("courier", "both")
    if courier and (not launch or launch_mode == "steam"):
        raise ValueError("Demo Courier requires direct launch.")

    if is_dota_running():
        raise RuntimeError(
            "Dota 2 is already running. Quit it first so demo-logger can set up capture at client startup."
        )

    resolver = EconSchemaResolver.load(resolved_game_dir)
    auth_token = secrets.token_hex(16)
    recorder = HeroDemoLoadoutRecorder(
        resolver,
        auth_token,
        out_jsonl,
        mode=mode,
        include_stock=include_stock,
        overwrite=overwrite,
    )

    httpd = None
    cfg_paths: list[Path] = []
    auto_cfg_paths: list[Path] = []
    child: subprocess.Popen | None = None
    child_pgid: int | None = None
    tracked_via_proc = False
    installed_sigterm = False
    prev_sigterm = None
    interrupted = False
    exit_code = 1
    workspace = None
    capture = None

    def _handle_sigterm(_signum: int, _frame: Any) -> None:
        raise KeyboardInterrupt

    try:
        if threading.current_thread() is threading.main_thread():
            prev_sigterm = signal.getsignal(signal.SIGTERM)
            signal.signal(signal.SIGTERM, _handle_sigterm)
            installed_sigterm = True

        if heroes:
            handler_cls = type("BoundGSIHandler", (_GSIHandler,), {"recorder": recorder})
            httpd = ThreadingHTTPServer(("127.0.0.1", port), handler_cls)
            bound_port = int(httpd.server_address[1])
            srv_thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True)
            srv_thread.start()
            cfg_paths.append(write_ephemeral_gsi_cfg(resolved_game_dir, bound_port, auth_token))
            auto_cfg_paths.append(write_ephemeral_automaton_cfg(resolved_game_dir))
            print(f"[demo-logger] GSI listener ready on http://127.0.0.1:{bound_port} -> {cfg_paths[0].name} (mode={mode})", flush=True)
        print(
            f"[demo-logger] Session output target: {out_jsonl} ({'overwrite' if overwrite else 'append'})",
            flush=True,
        )
        if courier:
            print("[demo-logger] Armory → World → Couriers → Demo Courier. Wait for the courier to spawn, then exit Dota.", flush=True)
        if heroes:
            print(
                "[demo-logger] In the Armory, customize a hero and click Demo Hero.\n"
                "              Automaton Personas in console: bot_store, bot_axe, bot_lc, bot_oracle, bot_morph, bot_bb.",
                flush=True,
            )

        if launch:
            merged_extra = ["-gamestateintegration", "+exec", AUTOMATON_CFG_FILENAME] if heroes else []
            if automaton_dispatch is not None:
                ev_expr, ev_label = automaton_dispatch
                print(f"[demo-logger] Auto-dispatching Automaton target on startup: {ev_label}", flush=True)
                merged_extra.extend(["+panorama_dispatch_event", ev_expr])
            merged_extra.extend(extra_args or [])
            cmd, env, launch_cwd, eff_game_dir, launch_desc = build_dota_launch_command(
                resolved_game_dir,
                None,
                None,
                launch_mode=launch_mode,
                runtime=runtime,
                proton_hint=proton_hint,
                renderer=renderer,
                gpu=gpu,
                language=language,
                extra_args=merged_extra,
            )
            if heroes and eff_game_dir.resolve() != resolved_game_dir.resolve():
                cfg_paths.append(write_ephemeral_gsi_cfg(eff_game_dir, bound_port, auth_token))
                auto_cfg_paths.append(write_ephemeral_automaton_cfg(eff_game_dir))
            if courier:
                workspace = tempfile.TemporaryDirectory(prefix="courier-", dir=CACHE_DIR)
                capture = CourierCapture(eff_game_dir, Path(workspace.name), cmd, recorder)
                cmd = capture.cmd
            print(f"[demo-logger] Launching Dota 2 [{launch_desc}] (language={language})...", flush=True)
            use_own_session = cmd[0] != "steam"
            child = subprocess.Popen(cmd, cwd=launch_cwd, env=env, start_new_session=use_own_session)
            if use_own_session:
                child_pgid = child.pid
            tracked_via_proc = cmd[0] == "steam"
        else:
            print("[demo-logger] Waiting for you to launch and quit Dota 2 from Steam...", flush=True)
            tracked_via_proc = True

        saw_dota_pid = False
        dota_gone_since: float | None = None
        launch_time = time.monotonic()

        while True:
            if capture:
                capture.drain()
            if heroes:
                recorder.poll_settle()
            if capture and child is not None:
                # Direct runs own their launcher. Avoid scanning every process on
                # the machine ten times a second when we have a process handle.
                if child.poll() is not None:
                    break
                time.sleep(0.25)
                continue
            live_pids = find_native_dota_pids(include_proton=True)
            if live_pids:
                saw_dota_pid = True
                dota_gone_since = None
            elif saw_dota_pid and dota_gone_since is None:
                dota_gone_since = time.monotonic()

            if child is not None and not tracked_via_proc:
                if child.poll() is not None:
                    break
                if dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.5:
                    break
            elif tracked_via_proc:
                if saw_dota_pid and not live_pids and dota_gone_since is not None and (time.monotonic() - dota_gone_since) >= 1.0:
                    break
                elif not saw_dota_pid and launch and (time.monotonic() - launch_time > 90.0):
                    raise RuntimeError("Timed out waiting 90s for Steam to start Dota 2.")
            time.sleep(0.1)

        exit_code = 0
        if capture and child is not None:
            capture.drain()
            exit_code = child.returncode or 0
            # The direct Windows client can return 1 even on Confirm Quit.
            # Require a fresh capture and a stopped game for that case.
            if (exit_code == 1 and launch_desc.startswith("proton-direct")
                    and recorder.records and not is_dota_running()):
                exit_code = 0
    except KeyboardInterrupt:
        interrupted = True
        exit_code = 130
        print("\n[demo-logger] Session interrupted (Ctrl+C / SIGTERM); flushing captured loadouts safely...", flush=True)
    finally:
        if installed_sigterm:
            signal.signal(signal.SIGTERM, prev_sigterm)
        if child is not None and child.poll() is None:
            if child_pgid is not None and child_pgid > 1:
                try:
                    os.killpg(child_pgid, signal.SIGTERM)
                except OSError:
                    child.terminate()
            else:
                child.terminate()
            try:
                child.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                if child_pgid is not None and child_pgid > 1:
                    try:
                        os.killpg(child_pgid, signal.SIGKILL)
                    except OSError:
                        child.kill()
                else:
                    child.kill()

        if httpd is not None:
            httpd.shutdown()
            httpd.server_close()
        if workspace:
            workspace.cleanup()
        for ap in auto_cfg_paths:
            ap.unlink(missing_ok=True)
        for cp in cfg_paths:
            cp.unlink(missing_ok=True)
            try:
                if cp.parent.is_dir() and not any(cp.parent.iterdir()):
                    cp.parent.rmdir()
            except OSError:
                pass

        if capture:
            capture.drain()
        saved_path = recorder.flush_final_jsonl(allow_empty_overwrite=not interrupted and not courier)
        n_rec = len(recorder.records)
        if n_rec > 0:
            print(f"\n[demo-logger] Wrote {n_rec} loadout(s) -> {saved_path}", flush=True)
        elif not heroes:
            print("[demo-logger] No courier captured. Click Demo Courier and wait for it to spawn.", flush=True)
        else:
            print(
                f"\n[demo-logger] No customized loadouts were tested during this session "
                f"(HTTP posts={recorder.http_posts_seen}, GSI frames={recorder.gsi_packets_seen}, hero_demo frames={recorder.demo_packets_seen}).",
                flush=True,
            )
        if exit_code != 0 and n_rec:
            hint = resume_cli_hint or f"./arcade demo-logger -o {raw_output_arg} -m {mode} --apply-only"
            print(
                f"[demo-logger] Skipped auto-apply. To apply the saved loadouts, run\n  {hint}",
                flush=True,
            )

    return DemoSessionOutcome(
        exit_code=exit_code,
        interrupted=interrupted,
        recorded_count=len(recorder.records),
        output_path=saved_path,
    )
