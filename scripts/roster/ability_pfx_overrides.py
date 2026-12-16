#!/usr/bin/env python3
"""Extract authoritative `CM002..137` Immortal & Arcana ability `.vpcf_c` and `.vsnap_c` overrides from `pak01_dir.vpk`.

Writes compiled Source 2 binaries directly into gitignored `addons/outworld_tavern/game/particles/{units,status_fx,models,particle_snapshots}/`
plus a deterministic manifest sentinel at `game/particles/units/.ot_econ_pfx_manifest.json`, with zero `resourcecompiler.exe` overhead.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
import json
from pathlib import Path
import re
import struct
import sys
import tomllib
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = SCRIPTS_DIR.parents[2]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.skinchanger_capture import parse_kv1_nested
from arcade_linux.vpk_loadout_lib import (
    decode_kv3_plain, decode_typed_kv3, extract_unit_loadout, kvnode_to_plain, load_jsonl, load_vpk_cache_jsonl,
    parse_resource_container, serialize_resource_container,
)
from arcade_linux.vpk_reader import open_vpk
from codegen_common import write_text_if_changed

from roster.econ_visuals import EconVisuals, load_econ_visuals
from roster.vfx_resolver import infer_econ_rig_style

MANIFEST_SCHEMA_VERSION = 1
MANAGED_PARTICLE_SUBDIRS: tuple[str, ...] = (
    "units",
    "status_fx",
    "models",
    "particle_snapshots",
    "items_fx",
    "items2_fx",
    "items3_fx",
    "items4_fx",
    "items5_fx",
    "items6_fx",
    "items7_fx",
    "items8_fx",
    "generic_gameplay",
    "generic_hero_status",
)
MANIFEST_REL_POSIX = "units/.ot_econ_pfx_manifest.json"
NULL_STUB_VPK_CANDIDATES: tuple[str, ...] = (
    "particles/dev/empty_particle.vpcf_c",
    "particles/error/null.vpcf_c",
)

# VPK-verified Arcana / Immortal / Seasonal Pass binary overrides for C++ item & generic status particles:
ITEM_VFX_OVERRIDES: tuple[tuple[str, str], ...] = (
    (
        "particles/items2_fx/skadi_projectile.vpcf",
        "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile.vpcf",
    ),
    (
        "particles/items5_fx/monkey_king_bar_tgt.vpcf",
        "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_monkey_king_bar_tgt_v2.vpcf",
    ),
    (
        "particles/items5_fx/javelin_tgt.vpcf",
        "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_javelin_tgt_v2.vpcf",
    ),
    (
        "particles/items2_fx/mjollnir_shield.vpcf",
        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mjollnir_shield_v2.vpcf",
    ),
    (
        "particles/items_fx/chain_lightning.vpcf",
        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_maelstrom_item.vpcf",
    ),
    (
        "particles/items_fx/battlefury_cleave.vpcf",
        "particles/econ/items/faceless_void/faceless_void_weapon_bfury/faceless_void_weapon_bfury_cleave.vpcf",
    ),
    (
        "particles/items_fx/desolator_projectile.vpcf",
        "particles/econ/items/shadow_fiend/sf_desolation/sf_base_attack_desolation_desolator.vpcf",
    ),
    (
        "particles/items2_fx/orb_of_venom.vpcf",
        "particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_crimson_debuff.vpcf",
    ),
    (
        "particles/items4_fx/scepter_aura.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/scepter_aura_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items2_fx/mask_of_madness.vpcf",
        "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mask_of_madness_v2.vpcf",
    ),
    (
        "particles/items3_fx/lotus_orb_shield.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/lotus_orb_fallrewardline_2025_shield_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items_fx/blademail.vpcf",
        "particles/econ/items/spectre/spectre_arcana/spectre_arcana_blademail_v2.vpcf",
    ),
    (
        "particles/items_fx/force_staff.vpcf",
        "particles/econ/events/fall_2022/forcestaff/forcestaff_base_fall2022.vpcf",
    ),
    (
        "particles/items_fx/bottle.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/bottle_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items_fx/cyclone.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/cyclone_summerrewardline_2026.vpcf",
    ),
    (
        "particles/items_fx/generic_item_spell_caster_core_euls.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/generic_item_spell_caster_core_euls_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items_fx/generic_item_spell_caster_core_windwaker.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/generic_item_spell_caster_core_windwaker_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items2_fx/teleport_start.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/teleport_start_summerrewardline_2026.vpcf",
    ),
    (
        "particles/items2_fx/teleport_end.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/teleport_end_summerrewardline_2026.vpcf",
    ),
    (
        "particles/items2_fx/teleport_origin.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/teleport_origin_summerrewardline_2026.vpcf",
    ),
    (
        "particles/items_fx/blink_dagger_start.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items_fx/blink_dagger_end.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_overwhelming_start.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_overwhelming_end.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_swift_start.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_swift_end.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_arcane_start.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items3_fx/blink_arcane_end.vpcf",
        "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
    ),
    (
        "particles/items2_fx/radiance_owner.vpcf",
        "particles/econ/events/fall_2022/radiance/radiance_owner_fall2022.vpcf",
    ),
    (
        "particles/items2_fx/radiance.vpcf",
        "particles/econ/events/seasonal_reward_line_winter_2025/radiance_target_winterrewardline_2025.vpcf",
    ),
    (
        "particles/items2_fx/shivas_guard_active.vpcf",
        "particles/econ/events/ti9/shivas_guard_ti9_active.vpcf",
    ),
    (
        "particles/items2_fx/shivas_guard_impact.vpcf",
        "particles/econ/events/ti10/shivas_guard_ti10_impact.vpcf",
    ),
    (
        "particles/items2_fx/mekanism.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/mekanism_summerrewardline_2026.vpcf",
    ),
    (
        "particles/items2_fx/mekanism_recipient.vpcf",
        "particles/econ/events/fall_2022/mekanism/mekanism_recipient_fall2022.vpcf",
    ),
    (
        "particles/items_fx/dagon.vpcf",
        "particles/econ/events/ti7/dagon_ti7.vpcf",
    ),
    (
        "particles/items2_fx/rod_of_atos.vpcf",
        "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_rod_of_atos_v2.vpcf",
    ),
    (
        "particles/items2_fx/rod_of_atos_attack.vpcf",
        "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_rod_of_atos_projectile_v2.vpcf",
    ),
    (
        "particles/items2_fx/rod_of_atos_debuff.vpcf",
        "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_rod_of_atos_debuff.vpcf",
    ),
    (
        "particles/items2_fx/orchid.vpcf",
        "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/storm_spirit_orchid.vpcf",
    ),
    (
        "particles/items_fx/phylactery.vpcf",
        "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_phylactery_v2.vpcf",
    ),
    (
        "particles/items_fx/item_sheepstick.vpcf",
        "particles/econ/events/winter_major_2017/item_sheepstick_wm07.vpcf",
    ),
    (
        "particles/items2_fx/hand_of_midas.vpcf",
        "particles/econ/items/ogre_magi/ogre_magi_arcana/ogre_magi_arcana_hand_of_midas.vpcf",
    ),
    (
        "particles/items_fx/abyssal_blade.vpcf",
        "particles/items_fx/abyssal_blade_jugger_golden.vpcf",
    ),
    (
        "particles/generic_gameplay/generic_lifesteal.vpcf",
        "particles/econ/items/drow/drow_arcana/drow_arcana_lifesteal.vpcf",
    ),
    (
        "particles/items3_fx/octarine_core_lifesteal.vpcf",
        "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf",
    ),
    (
        "particles/generic_hero_status/hero_levelup.vpcf",
        "particles/econ/events/seasonal_reward_line_summer_2026/hero_levelup_summerrewardline_2026.vpcf",
    ),
)

# Untouched vanilla `pak01_dir.vpk` `.vpcf_c` aliases emitted under managed `items2_fx/` so item runtime VFX
# stay vanilla when hero overrides (`CM047`, `CM126`) or `ITEM_VFX_OVERRIDES` replace the base particle paths:
VANILLA_ITEM_ALIAS_VPCFS: tuple[tuple[str, str], ...] = (
    (
        "particles/items2_fx/ot_vanilla_generic_lifesteal.vpcf",
        "particles/generic_gameplay/generic_lifesteal.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_phylactery.vpcf",
        "particles/items_fx/phylactery.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_abyssal_blade.vpcf",
        "particles/items_fx/abyssal_blade.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_life_stealer_infested_unit.vpcf",
        "particles/units/heroes/hero_life_stealer/life_stealer_infested_unit.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_life_stealer_infest_emerge_bloody.vpcf",
        "particles/units/heroes/hero_life_stealer/life_stealer_infest_emerge_bloody.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_stormspirit_overload_ambient.vpcf",
        "particles/units/heroes/hero_stormspirit/stormspirit_overload_ambient.vpcf",
    ),
    (
        "particles/items2_fx/ot_vanilla_stormspirit_overload_discharge.vpcf",
        "particles/units/heroes/hero_stormspirit/stormspirit_overload_discharge.vpcf",
    ),
)

# Explicit deterministic direct ability VFX overrides for heroes whose Valve econ particles
# are present in `dota/pak01_dir.vpk` without `items_game` `particle_replace` entries:
HERO_DIRECT_VFX_OVERRIDES: dict[str, tuple[tuple[str, str], ...]] = {}

# Standalone donor ability VFX overrides emitted even when the original source hero has no `CM*` row
# (e.g. Dark Artistry `def: 7979` Deafening Blast Immortal VFX used by `CM083` Bounty Hunter):
STANDALONE_ABILITY_VFX_OVERRIDES: tuple[tuple[str, str, str, str], ...] = (
    (
        "particles/units/heroes/hero_invoker/invoker_deafening_blast.vpcf",
        "particles/econ/items/invoker/invoker_ti6/invoker_deafening_blast_ti6.vpcf",
        "CM083",
        "npc_dota_hero_invoker",
    ),
    (
        "particles/units/heroes/hero_invoker/invoker_deafening_blast_disarm_debuff.vpcf",
        "particles/econ/items/invoker/invoker_ti6/invoker_deafening_blast_disarm_ti6_debuff.vpcf",
        "CM083",
        "npc_dota_hero_invoker",
    ),
    (
        "particles/units/heroes/hero_invoker/invoker_deafening_blast_knockback_debuff.vpcf",
        "particles/econ/items/invoker/invoker_ti6/invoker_deafening_blast_ti6_knockback_debuff.vpcf",
        "CM083",
        "npc_dota_hero_invoker",
    ),
)

# Exclude econ hero overrides whose compiled KV3 breaks vanilla runtime parity
# (fixed-delay Nova boundary, finite->looping emitter leak without C++ DestroyParticle,
# or unbound dynamic snapshot CP). Applies only to hero p_map overrides, not ITEM_VFX_OVERRIDES.
EXCLUDED_DEFECTIVE_ECON_VPCF_SUBSTRINGS: tuple[str, ...] = (
    "oracle_monster_fortune_prj",
    "veno_2022_immortal_poison_nova",
    "bh_ti9_immortal_jinada",
    "faceless_void_arcana_time_walk_combined",
    "ls_ti10_immortal_infest_gold",
    "ls_ti9_open_wounds_gold",
    "mirana_ti8_immortal_leap_trail",
    "mirana_2021_immortal_moonlight_crimson_recipient",
    "sandking_ti7_caustic_finale_crimson_debuff",
    "gate_of_hell_disruption",
    "slardar_crush_entity_tako_gold",
)

# Vanilla hero ability particle prefixes kept untouched (retain vanilla Warlock Golem ambient):
EXCLUDED_VANILLA_VPCF_PREFIXES: tuple[str, ...] = (
    "particles/units/heroes/hero_warlock/golem_ambient.vpcf",
)

# Summon unit families whose vanilla VMDL must never be overwritten by econ item overrides:
PROTECTED_VANILLA_SUMMON_UNITS: frozenset[str] = frozenset({
    "npc_dota_warlock_golem",
    "npc_dota_warlock_major_imp",
    "npc_dota_warlock_minor_imp",
})

HERO_DIR_ALIASES: dict[str, tuple[str, ...]] = {
    "npc_dota_hero_abyssal_underlord": ("heroes_underlord", "hero_abyssal_underlord"),
    "npc_dota_hero_antimage": ("hero_antimage", "hero_antimage_female"),
    "npc_dota_hero_crystal_maiden": ("hero_crystalmaiden", "hero_crystal_maiden"),
    "npc_dota_hero_doom_bringer": ("hero_doom_bringer",),
    "npc_dota_hero_dragon_knight": ("hero_dragon_knight", "hero_dragon_knight_persona"),
    "npc_dota_hero_drow_ranger": ("hero_drow",),
    "npc_dota_hero_furion": ("hero_furion",),
    "npc_dota_hero_invoker": ("hero_invoker", "hero_invoker_kid"),
    "npc_dota_hero_life_stealer": ("hero_life_stealer",),
    "npc_dota_hero_magnataur": ("hero_magnataur",),
    "npc_dota_hero_mirana": ("hero_mirana", "hero_mirana_persona"),
    "npc_dota_hero_naga_siren": ("hero_siren",),
    "npc_dota_hero_necrolyte": ("hero_necrolyte",),
    "npc_dota_hero_nevermore": ("hero_nevermore",),
    "npc_dota_hero_night_stalker": ("hero_night_stalker",),
    "npc_dota_hero_obsidian_destroyer": ("hero_obsidian_destroyer",),
    "npc_dota_hero_outworld_destroyer": ("hero_obsidian_destroyer",),
    "npc_dota_hero_phantom_assassin": ("hero_phantom_assassin", "hero_phantom_assassin_persona"),
    "npc_dota_hero_pudge": ("hero_pudge", "hero_pudge_cute"),
    "npc_dota_hero_queenofpain": ("hero_queenofpain",),
    "npc_dota_hero_rattletrap": ("hero_rattletrap",),
    "npc_dota_hero_sand_king": ("hero_sandking",),
    "npc_dota_hero_shadow_shaman": ("hero_shadowshaman",),
    "npc_dota_hero_shredder": ("hero_shredder",),
    "npc_dota_hero_skeleton_king": ("hero_skeletonking",),
    "npc_dota_hero_treant": ("hero_treant",),
    "npc_dota_hero_vengefulspirit": ("hero_vengeful",),
    "npc_dota_hero_windrunner": ("hero_windrunner",),
    "npc_dota_hero_wisp": ("hero_wisp",),
    "npc_dota_hero_witch_doctor": ("hero_witchdoctor",),
    "npc_dota_hero_zuus": ("hero_zuus", "hero_zeus"),
}

HERO_EXCLUSIVE_STATUS_FX: dict[str, str] = {
    "particles/status_fx/status_effect_gods_strength.vpcf": "npc_dota_hero_sven",
    "particles/status_fx/status_effect_charge_of_darkness.vpcf": "npc_dota_hero_spirit_breaker",
    "particles/status_fx/status_effect_omnislash.vpcf": "npc_dota_hero_juggernaut",
    "particles/status_fx/status_effect_shaman_shackle.vpcf": "npc_dota_hero_shadow_shaman",
    "particles/status_fx/status_effect_drow_frost_arrow.vpcf": "npc_dota_hero_drow_ranger",
    "particles/status_fx/status_effect_wyvern_cold_embrace.vpcf": "npc_dota_hero_winter_wyvern",
    "particles/status_fx/status_effect_fiendsgrip.vpcf": "npc_dota_hero_bane",
}

# These keys only exist as economy inputs. They cannot be precached or
# emitted as vanilla particles, and have no effect without the owning item.
SPELL_PLACEHOLDERS = {
    "MoonlightShadowStatusEffect": "npc_dota_hero_mirana",
    "particles/ability_modifier_placeholder/axe_beserkers_call_buff.vpcf": "npc_dota_hero_axe",
}

EXCLUDED_GENERIC_STATUS_FX: frozenset[str] = frozenset({
    "frost",
    "illusion",
    "null",
    "burn",
    "poison",
    "doom",
})

_WR_ARCANA_ZINOGRE = "models/items/windrunner/windrunner_arcana/wr_arcana_zinogre_mail.vmdl"
_WR_ARCANA_BASE = "models/items/windrunner/windrunner_arcana/wr_arcana_base.vmdl"
_LC_DUALWIELD_TOKENS: tuple[str, ...] = ("voth_domosh", "dualwield", "legion_commander_sword_weapon")


UNIVERSAL_ATTACHMENTS: frozenset[str] = frozenset({
    "attach_hitloc",
    "attach_origin",
    "attach_attack1",
    "attach_attack2",
})

# Dead model-locked ITEM_VFX_OVERRIDES permanently retired in Wave 0 (`phase_boots`, `basher`).
_BANNED_DEAD_ITEM_OVERRIDE_VPCFS: frozenset[str] = frozenset({
    "particles/econ/events/seasonal_reward_line_summer_2026/phase_boots_summerrewardline_2026.vpcf",
    "particles/econ/items/antimage/antimage_weapon_basher_ti5_gold/am_basher_gold.vpcf",
})

# Audited cross-hero VFX exceptions (empty by default; any entry requires explicit review).
CROSS_HERO_VFX_ALLOWLIST: frozenset[tuple[str, str]] = frozenset()


@dataclass(frozen=True)
class VpcfTraits:
    path: str
    is_looping: bool
    max_finite_duration_sec: float
    is_null_stub: bool
    has_model_lock: bool
    custom_attachments: frozenset[str]
    vsnap_refs: frozenset[str]
    cps_used: frozenset[int]
    dynamic_snapshot_cps: frozenset[int]
    node_count: int
    missing_children: frozenset[str] = frozenset()
    has_endcap: bool = False


@dataclass(frozen=True)
class ScriptParticleSite:
    file: str
    line: int
    vpcf: str
    owner_ability: str
    owner_hero: str
    lifecycle_kind: str  # "BURST" | "MODIFIER_EFFECT" | "PROJECTILE" | "MANAGED"
    attach_kind: str  # "WORLDORIGIN" | "CUSTOMORIGIN" | "ABSORIGIN_FOLLOW" | "POINT_FOLLOW" | "MODIFIER" | "PROJECTILE" | "UNKNOWN"
    bound_cps: frozenset[int]
    uses_projectile_api: bool = False
    has_entity_bind: bool = False
    is_adhoc_release: bool = False
    is_burst_fx_api: bool = False
    is_status_fx_site: bool = False


@dataclass(frozen=True)
class PrecacheBundle:
    unit_name: str
    comment: str
    particles: tuple[str, ...]
    models: tuple[str, ...] = ()
    soundfiles: tuple[str, ...] = ()


@dataclass(frozen=True)
class AbilityPfxEntry:
    vanilla_path: str
    econ_vpk_path: str
    uid: str
    base_npc: str
    kind: str  # "vpcf" | "vpcf_composed" | "null_stub" | "vsnap"


@dataclass
class AbilityPfxPlan:
    commanders_with_overrides: int = 0
    summon_models: dict[str, str] = field(default_factory=dict)
    script_particles: set[str] = field(default_factory=set)
    script_models: set[str] = field(default_factory=set)
    script_remaps: dict[str, str] = field(default_factory=dict)
    vpcf_overrides: dict[str, AbilityPfxEntry] = field(default_factory=dict)
    null_stub_overrides: dict[str, AbilityPfxEntry] = field(default_factory=dict)
    vsnap_overrides: dict[str, AbilityPfxEntry] = field(default_factory=dict)
    hero_vfx_remaps: dict[str, dict[str, str]] = field(default_factory=dict)
    excluded_cycles: list[tuple[str, str, str, str]] = field(default_factory=list)
    ability_extra_precache: dict[str, PrecacheBundle] = field(default_factory=dict)
    ability_extra_precache_map: dict[str, str] = field(default_factory=dict)
    traits_cache: dict[str, VpcfTraits] = field(default_factory=dict)


@dataclass(frozen=True)
class AbilityPfxEmitStats:
    commanders_with_overrides: int
    vpcf_count: int
    null_stub_count: int
    vsnap_count: int
    excluded_cycles_count: int
    written_count: int
    pruned_count: int
    total_bytes: int


_PLAN_CACHE: dict[tuple[Any, ...], AbilityPfxPlan] = {}

_RARITY_APPLY_ORDER: dict[str, int] = {
    "common": 0,
    "uncommon": 1,
    "rare": 2,
    "mythical": 3,
    "legendary": 4,
    "immortal": 5,
    "arcana": 6,
}


def _norm_res_path(path_s: str) -> str:
    return path_s.strip().replace("\\", "/").lstrip("/")


def _norm_econ_res_path(path_s: str) -> str:
    norm = _norm_res_path(path_s)
    if norm.startswith("particles/_2econ/"):
        return "particles/econ/" + norm.removeprefix("particles/_2econ/")
    return norm


def parse_s2_rerl_refs(raw_bytes: bytes) -> tuple[list[str], list[str], list[str]]:
    """Parse Source 2 VRF v12 `RERL` block and return `(vpcfs, vsnaps, vmdls)`."""
    if len(raw_bytes) < 16:
        raise RuntimeError(f"Truncated Source 2 resource header ({len(raw_bytes)} bytes)")
    _fsize, hver, _ver, blk_rel_off, blk_cnt = struct.unpack_from("<IHHII", raw_bytes, 0)
    if hver != 12:
        raise RuntimeError(f"Unsupported Source 2 resource header version: {hver}")
    table_pos = 8 + blk_rel_off
    if table_pos < 0 or table_pos + blk_cnt * 12 > len(raw_bytes):
        raise RuntimeError(
            f"Corrupt Source 2 block table (table_pos={table_pos}, blk_cnt={blk_cnt}, len={len(raw_bytes)})"
        )
    rb: bytes | None = None
    for i in range(blk_cnt):
        ep = table_pos + i * 12
        btype = raw_bytes[ep : ep + 4]
        if btype == b"RERL":
            rel_off, sz = struct.unpack_from("<II", raw_bytes, ep + 4)
            abs_off = ep + 4 + rel_off
            if abs_off < 0 or abs_off + sz > len(raw_bytes):
                raise RuntimeError(
                    f"Truncated Source 2 RERL block (offset={abs_off}, size={sz}, len={len(raw_bytes)})"
                )
            rb = raw_bytes[abs_off : abs_off + sz]
            break
    if rb is None:
        return [], [], []
    if len(rb) < 8:
        raise RuntimeError(f"Truncated Source 2 RERL block header ({len(rb)} bytes)")
    rel_off, cnt = struct.unpack_from("<II", rb, 0)
    if cnt > 0 and (rel_off < 0 or rel_off + cnt * 16 > len(rb)):
        raise RuntimeError(f"Corrupt Source 2 RERL entry table (rel_off={rel_off}, cnt={cnt}, len={len(rb)})")
    vpcfs: list[str] = []
    vsnaps: list[str] = []
    vmdls: list[str] = []
    for i in range(cnt):
        ep = rel_off + i * 16
        str_rel = struct.unpack_from("<i", rb, ep + 8)[0]
        sp = ep + 8 + str_rel
        if sp < 0 or sp >= len(rb):
            raise RuntimeError(f"Corrupt Source 2 RERL string offset {sp} (len={len(rb)})")
        end = rb.find(b"\x00", sp)
        if end > sp:
            ref = _norm_res_path(rb[sp:end].decode("utf-8", errors="replace"))
            rl = ref.lower()
            if rl.endswith(".vpcf"):
                vpcfs.append(ref)
            elif rl.endswith(".vsnap"):
                vsnaps.append(ref)
            elif rl.endswith(".vmdl"):
                vmdls.append(ref)
    return vpcfs, vsnaps, vmdls


def parse_s2_rerl_vpcfs(buf: bytes) -> list[str]:
    """Parse Source 2 VRF v12 `RERL` block and return all referenced `.vpcf` paths."""
    if len(buf) < 16:
        return []
    return parse_s2_rerl_refs(buf)[0]


_CONTINUOUS_EMITTER_CLASSES: frozenset[str] = frozenset({
    "C_OP_ContinuousEmitter",
    "C_OP_NoiseEmitter",
    "C_OP_MaintainEmitter",
})
_NATURAL_DECAY_CLASSES: frozenset[str] = frozenset({
    "C_OP_Decay",
    "C_OP_FadeAndKill",
    "C_OP_FadeAndKillForTracers",
    "C_OP_AlphaDecay",
    "C_OP_RadiusDecay",
    "C_OP_Cull",
    "C_OP_DistanceCull",
    "C_OP_BoxConstraint",
    "C_OP_LifetimeDecay",
})
_ENDCAP_DECAY_CLASSES: frozenset[str] = frozenset({
    "C_OP_EndCapTimedDecay",
    "C_OP_EndCapTimedFreeze",
    "C_OP_EndCapAlphaDecay",
})
_MODEL_LOCK_CLASSES: frozenset[str] = frozenset({
    "C_INIT_CreateOnModel",
    "C_INIT_CreateOnModelAtHeight",
    "C_OP_LockToBone",
    "C_OP_SequenceFromModel",
})
_PARENT_PARTICLE_INIT_CLASSES: frozenset[str] = frozenset({
    "C_INIT_CreateFromParentParticles",
    "C_INIT_InitFromParentKilled",
})
_CP_INT_FIELD_NAMES: frozenset[str] = frozenset({
    "m_nControlPointNumber",
    "m_nControlPoint",
    "m_nCP",
    "m_nCP1",
    "m_nCP2",
    "m_nStartCP",
    "m_nEndCP",
    "m_nInputCP",
    "m_nOutputCP",
    "m_nOverrideCP",
    "m_nLocalSpaceCP",
    "m_nModelCP",
    "m_nScaleControlPoint",
    "m_nOrientationControlPoint",
    "m_nRadiusControlPoint",
    "m_nDistanceControlPoint",
    "m_nSnapshotControlPoint",
    "m_nControlPointA",
    "m_nControlPointB",
    "m_nControlPointForMask",
    "m_nPositionCP",
    "m_nTargetCP",
    "m_nSourceCP",
    "m_nRefCP1",
    "m_nRefCP2",
    "m_nMinCP",
    "m_nMaxCP",
})
_ATTACHMENT_FIELD_NAMES: frozenset[str] = frozenset({
    "m_AttachmentName",
    "m_attachmentName",
    "m_strAttachmentName",
})


_VANILLA_ALIAS_TO_SRC: dict[str, str] = {
    alias.strip().replace("\\", "/").lstrip("/").lower(): src.strip().replace("\\", "/").lstrip("/")
    for alias, src in VANILLA_ITEM_ALIAS_VPCFS
}


def _kv3_float_max(val: Any, default: float = 0.0) -> float:
    if isinstance(val, bool) or val is None:
        return default
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, dict):
        raw_ntype = val.get("m_nType")
        if isinstance(raw_ntype, str):
            ntype = raw_ntype.upper()
            if ntype and "LITERAL" not in ntype and "RANDOM" not in ntype and "CONSTANT" not in ntype:
                return default
        elif isinstance(raw_ntype, int) and not isinstance(raw_ntype, bool):
            # Source 2 ParticleFloatType_t: 0=LITERAL, 3=RANDOM_UNIFORM, 4=RANDOM_BIASED
            if raw_ntype not in (0, 3, 4):
                return default
        cands: list[float] = []
        for fk in ("m_flLiteralValue", "m_flRandomMax", "m_flRandomMin", "m_flBiasParameter"):
            fv = val.get(fk)
            if isinstance(fv, (int, float)) and not isinstance(fv, bool):
                cands.append(float(fv))
        if cands:
            return max(cands)
    return default


def _is_endcap_only_op(op: dict[str, Any]) -> bool:
    state = op.get("m_nOpEndCapState")
    if isinstance(state, int) and not isinstance(state, bool):
        return state == 1
    return str(state or "").upper() == "PARTICLE_ENDCAP_ENDCAP_ON"


def _walk_kv3_node_fields(
    obj: Any,
    cps_used: set[int],
    custom_attachments: set[str],
    vsnap_refs: set[str],
    dynamic_snapshot_cps: set[int],
) -> None:
    if isinstance(obj, list):
        for elem in obj:
            _walk_kv3_node_fields(elem, cps_used, custom_attachments, vsnap_refs, dynamic_snapshot_cps)
        return
    if not isinstance(obj, dict):
        if isinstance(obj, str) and obj.lower().endswith(".vsnap"):
            vsnap_refs.add(_norm_res_path(obj))
        return
    if obj.get("m_bDisableOperator"):
        return

    # Skip dormant control point references inside literal/invalid Source 2 parameter input wrappers.
    ntype = str(obj.get("m_nType") or "").upper() if isinstance(obj.get("m_nType"), str) else ""
    is_non_cp_typed_param = bool(
        ntype.startswith(("PF_TYPE_", "PVEC_TYPE_", "PT_TYPE_", "PMODEL_TYPE_"))
        and "CONTROL_POINT" not in ntype
        and "CP_" not in ntype
        and "_CP" not in ntype
        and "TRANSFORM" not in ntype
        and "MODEL" not in ntype
    )
    cls_name = str(obj.get("_class") or "")

    for k, v in obj.items():
        if k in _ATTACHMENT_FIELD_NAMES and isinstance(v, str):
            att = v.strip()
            if att and att.lower() != "none" and att.lower() not in UNIVERSAL_ATTACHMENTS:
                custom_attachments.add(att)
            continue
        if k in ("m_hSnapshot", "m_strSnapshotFile") and isinstance(v, str) and v.strip():
            norm_v = _norm_res_path(v)
            if norm_v.lower().endswith(".vsnap"):
                vsnap_refs.add(norm_v)
            continue
        if k == "m_nSnapshotControlPoint" and isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 63:
            # Source 2 C_OP_InstantaneousEmitter leaves a dormant editor snapshot CP when emitting a literal particle count.
            if cls_name == "C_OP_InstantaneousEmitter" and _kv3_float_max(obj.get("m_nParticlesToEmit"), 0.0) > 0.0:
                continue
            cps_used.add(v)
            if not obj.get("m_hSnapshot") and not obj.get("m_strSnapshotFile"):
                dynamic_snapshot_cps.add(v)
            continue
        if k in _CP_INT_FIELD_NAMES and isinstance(v, int) and not isinstance(v, bool):
            if not is_non_cp_typed_param and 0 <= v <= 63:
                cps_used.add(v)
                if (
                    cls_name == "C_INIT_InitFromCPSnapshot"
                    and k == "m_nControlPointNumber"
                    and not obj.get("m_hSnapshot")
                ):
                    dynamic_snapshot_cps.add(v)
            continue
        if isinstance(v, (dict, list)):
            _walk_kv3_node_fields(v, cps_used, custom_attachments, vsnap_refs, dynamic_snapshot_cps)
        elif isinstance(v, str) and v.lower().endswith(".vsnap"):
            vsnap_refs.add(_norm_res_path(v))


def _inspect_text_vpcf_fallback(
    text_path: Path,
    norm: str,
    pak: Any,
    addon_dir: Path,
    cache: dict[str, VpcfTraits],
    visiting: set[str],
    child_cache: dict[tuple[str, bool], VpcfTraits] | None = None,
) -> VpcfTraits:
    """Lightweight text-KV3 fallback for uncompiled addon-authored `particles/outworld_tavern/*.vpcf`."""
    txt = text_path.read_text(encoding="utf-8", errors="replace")
    has_cont = bool(re.search(r'"C_OP_(?:Continuous|Noise|Maintain)Emitter"', txt))
    has_inst = '"C_OP_InstantaneousEmitter"' in txt
    has_endcap = "PARTICLE_ENDCAP_ENDCAP_ON" in txt or "C_OP_EndCapTimedDecay" in txt
    is_looping = has_cont or (has_inst and has_endcap)
    has_model_lock = any(f'"{c}"' in txt for c in _MODEL_LOCK_CLASSES)
    cps_used: set[int] = set()
    for m_cp in re.finditer(r'\bm_n(?:ControlPointNumber|ControlPoint|InputCP|OutputCP|CP1|CP2)\s*=\s*(\d+)', txt):
        cp_v = int(m_cp.group(1))
        if 0 <= cp_v <= 63:
            cps_used.add(cp_v)
    if not cps_used:
        cps_used.add(0)
    custom_atts: set[str] = set()
    for m_att in re.finditer(r'\bm_[Aa]ttachmentName\s*=\s*"([^"]+)"', txt):
        att = m_att.group(1).strip()
        if att and att.lower() != "none" and att.lower() not in UNIVERSAL_ATTACHMENTS:
            custom_atts.add(att)
    vsnap_refs = {_norm_res_path(m.group(1)) for m in re.finditer(r'"(particles/[^"]+\.vsnap)"', txt)}
    node_count = 1
    max_dur = 0.0
    is_null_stub = _is_null_vpcf_target(norm) or norm.lower().endswith("empty_particle.vpcf")
    dyn_snap_cps: set[int] = set()
    c_cache = child_cache if child_cache is not None else {}
    for m_ch in re.finditer(r'm_ChildRef\s*=\s*(?:resource:)?\s*"([^"]+\.vpcf)"', txt):
        child_ref = _norm_res_path(m_ch.group(1))
        if child_ref.lower() in visiting:
            continue
        ct = _inspect_vpcf_traits_impl(
            pak, child_ref, addon_dir, cache, visiting,
            is_child=True, parent_is_looping=is_looping, child_cache=c_cache,
        )
        is_looping = is_looping or ct.is_looping
        has_endcap = has_endcap or ct.has_endcap
        max_dur = max(max_dur, ct.max_finite_duration_sec)
        is_null_stub = is_null_stub and ct.is_null_stub
        has_model_lock = has_model_lock or ct.has_model_lock
        custom_atts |= ct.custom_attachments
        vsnap_refs |= ct.vsnap_refs
        cps_used |= ct.cps_used
        dyn_snap_cps |= ct.dynamic_snapshot_cps
        node_count += ct.node_count
    traits = VpcfTraits(
        path=norm,
        is_looping=is_looping,
        max_finite_duration_sec=max_dur,
        is_null_stub=is_null_stub,
        has_model_lock=has_model_lock,
        custom_attachments=frozenset(custom_atts),
        vsnap_refs=frozenset(vsnap_refs),
        cps_used=frozenset(cps_used),
        dynamic_snapshot_cps=frozenset(dyn_snap_cps),
        node_count=node_count,
        has_endcap=has_endcap,
    )
    cache[norm.lower()] = traits
    return traits


def _inspect_vpcf_traits_impl(
    pak: Any,
    vpcf_path: str,
    addon_dir: Path,
    cache: dict[str, VpcfTraits],
    visiting: set[str],
    *,
    is_child: bool = False,
    parent_is_looping: bool = True,
    child_cache: dict[tuple[str, bool], VpcfTraits] | None = None,
) -> VpcfTraits:
    norm = _norm_res_path(vpcf_path)
    key = norm.lower()
    c_cache = child_cache if child_cache is not None else {}
    if is_child:
        cached = c_cache.get((key, parent_is_looping))
    else:
        cached = cache.get(key)
    if cached is not None:
        return cached
    if key in visiting:
        return VpcfTraits(
            path=norm,
            is_looping=False,
            max_finite_duration_sec=0.0,
            is_null_stub=False,
            has_model_lock=False,
            custom_attachments=frozenset(),
            vsnap_refs=frozenset(),
            cps_used=frozenset(),
            dynamic_snapshot_cps=frozenset(),
            node_count=0,
        )

    visiting.add(key)
    try:
        alias_src = _VANILLA_ALIAS_TO_SRC.get(key)
        inspect_norm = alias_src if alias_src is not None else norm
        inspect_key = inspect_norm.lower()
        vpk_c = inspect_norm + "_c"
        vpk_c_lo = inspect_key + "_c"
        local_c = addon_dir / "game" / vpk_c
        raw_bytes: bytes | None = None
        if vpk_c in pak:
            raw_bytes = pak[vpk_c].read()
        elif vpk_c_lo in pak:
            raw_bytes = pak[vpk_c_lo].read()
        elif local_c.is_file():
            raw_bytes = local_c.read_bytes()
        else:
            content_src = addon_dir / "content" / inspect_norm
            if inspect_norm.startswith("particles/outworld_tavern/") and content_src.is_file():
                return _inspect_text_vpcf_fallback(content_src, norm, pak, addon_dir, cache, visiting, c_cache)
            if is_child:
                missing_t = VpcfTraits(
                    path=norm,
                    is_looping=False,
                    max_finite_duration_sec=0.0,
                    is_null_stub=True,
                    has_model_lock=False,
                    custom_attachments=frozenset(),
                    vsnap_refs=frozenset(),
                    cps_used=frozenset(),
                    dynamic_snapshot_cps=frozenset(),
                    node_count=0,
                    missing_children=frozenset({norm}),
                )
                c_cache[(key, parent_is_looping)] = missing_t
                return missing_t
            raise RuntimeError(f"Missing compiled particle .vpcf_c in pak01_dir.vpk and addon game/: {norm!r}")

        _rerl_vpcfs, rerl_vsnaps, _rerl_vmdls = parse_s2_rerl_refs(raw_bytes)
        rc = parse_resource_container(raw_bytes)
        data_blk = rc["by_type"].get("DATA")
        if not data_blk:
            raise RuntimeError(f"Compiled particle missing DATA block: {norm!r}")
        _guid, kv_root = decode_typed_kv3(data_blk)
        doc = kvnode_to_plain(kv_root)
        if not isinstance(doc, dict):
            raise RuntimeError(f"Compiled particle DATA block did not decode to object: {norm!r}")

        emitters = [e for e in (doc.get("m_Emitters") or []) if isinstance(e, dict) and not e.get("m_bDisableOperator")]
        inits = [x for x in (doc.get("m_Initializers") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        ops = [x for x in (doc.get("m_Operators") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        renderers = [x for x in (doc.get("m_Renderers") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        forces = [x for x in (doc.get("m_ForceGenerators") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        constraints = [x for x in (doc.get("m_Constraints") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        pre_ops = [x for x in (doc.get("m_PreEmissionOperators") or []) if isinstance(x, dict) and not x.get("m_bDisableOperator")]
        enabled_children = [
            c for c in (doc.get("m_Children") or [])
            if isinstance(c, dict) and not c.get("m_bDisableChild") and isinstance(c.get("m_ChildRef"), str) and c.get("m_ChildRef").strip()
        ]

        init_classes = {str(x.get("_class") or "") for x in inits}
        has_parent_particle_init = bool(init_classes & _PARENT_PARTICLE_INIT_CLASSES)

        self_is_looping = False
        max_dur = 0.0
        has_natural_decay = any(
            str(op.get("_class") or "") in _NATURAL_DECAY_CLASSES and not _is_endcap_only_op(op)
            for op in ops
        )
        has_endcap_decay = any(
            str(op.get("_class") or "") in _ENDCAP_DECAY_CLASSES
            or (str(op.get("_class") or "") in _NATURAL_DECAY_CLASSES and _is_endcap_only_op(op))
            for op in ops
        )
        has_endcap = (
            has_endcap_decay
            or any(_is_endcap_only_op(op) for op in ops)
            or any(bool(ch.get("m_bEndCap")) for ch in enabled_children)
        )

        for em in emitters:
            cls = str(em.get("_class") or "")
            start_t = max(0.0, _kv3_float_max(em.get("m_flStartTime"), 0.0))
            if cls in _CONTINUOUS_EMITTER_CLASSES:
                em_dur = _kv3_float_max(em.get("m_flEmissionDuration"), 0.0)
                if em_dur <= 0.0:
                    # A child continuous emitter spawned exclusively from parent particles
                    # terminates once a finite parent stops emitting.
                    is_parent_bound = is_child and (
                        bool(em.get("m_bInitFromKilledParentParticles")) or has_parent_particle_init
                    )
                    if not (is_parent_bound and not parent_is_looping):
                        self_is_looping = True
                else:
                    max_dur = max(max_dur, start_t + em_dur)
            elif cls == "C_OP_InstantaneousEmitter":
                if has_endcap_decay and not has_natural_decay:
                    self_is_looping = True
                elif start_t > max_dur:
                    max_dur = start_t

        is_looping = self_is_looping
        has_model_lock = any(str(x.get("_class") or "") in _MODEL_LOCK_CLASSES for x in (*inits, *ops))
        cps_used: set[int] = set()
        custom_atts: set[str] = set()
        vsnap_refs: set[str] = {
            vs for vs in rerl_vsnaps
            if (vs + "_c") in pak or (vs.lower() + "_c") in pak or (addon_dir / "game" / (vs + "_c")).is_file()
        }
        local_bound_snap_cps: set[int] = set()
        for rk in ("m_hSnapshot", "m_strSnapshotFile"):
            rv = doc.get(rk)
            if isinstance(rv, str) and rv.strip():
                if rv.strip().lower().endswith(".vsnap"):
                    vsnap_refs.add(_norm_res_path(rv))
                scp = doc.get("m_nSnapshotControlPoint", 0)
                if isinstance(scp, int) and not isinstance(scp, bool) and 0 <= scp <= 63:
                    local_bound_snap_cps.add(scp)
        dyn_snap_cps: set[int] = set()

        for section in (emitters, inits, ops, renderers, forces, constraints, pre_ops):
            _walk_kv3_node_fields(section, cps_used, custom_atts, vsnap_refs, dyn_snap_cps)

        configs = doc.get("m_controlPointConfigurations") or []
        if isinstance(configs, list):
            # Only inspect explicit "game" driver configs — never PET editor "preview" configs.
            for cfg in configs:
                if not isinstance(cfg, dict) or str(cfg.get("m_name") or "").lower() != "game":
                    continue
                for drv in cfg.get("m_drivers") or []:
                    if not isinstance(drv, dict):
                        continue
                    att = str(drv.get("m_attachmentName") or "").strip()
                    if att and att.lower() != "none" and att.lower() not in UNIVERSAL_ATTACHMENTS:
                        custom_atts.add(att)
                        cp_num = drv.get("m_iControlPoint")
                        if isinstance(cp_num, int) and not isinstance(cp_num, bool) and 0 <= cp_num <= 63:
                            cps_used.add(cp_num)

        is_null_stub = (
            _is_null_vpcf_target(norm)
            or key.endswith("empty_particle.vpcf")
            or (not emitters and not renderers and not enabled_children)
        )
        node_count = 1
        missing_children: set[str] = set()

        for ch in enabled_children:
            child_ref = _norm_res_path(str(ch["m_ChildRef"]))
            if not child_ref.lower().endswith(".vpcf"):
                continue
            ct = _inspect_vpcf_traits_impl(
                pak, child_ref, addon_dir, cache, visiting,
                is_child=True, parent_is_looping=self_is_looping, child_cache=c_cache,
            )
            is_looping = is_looping or ct.is_looping
            has_endcap = has_endcap or ct.has_endcap
            max_dur = max(max_dur, ct.max_finite_duration_sec)
            is_null_stub = is_null_stub and ct.is_null_stub
            has_model_lock = has_model_lock or ct.has_model_lock
            custom_atts |= ct.custom_attachments
            vsnap_refs |= ct.vsnap_refs
            cps_used |= ct.cps_used
            dyn_snap_cps |= ct.dynamic_snapshot_cps
            node_count += ct.node_count
            missing_children |= ct.missing_children

        dyn_snap_cps -= local_bound_snap_cps

        traits = VpcfTraits(
            path=norm,
            is_looping=is_looping,
            max_finite_duration_sec=round(max_dur, 4),
            is_null_stub=is_null_stub,
            has_model_lock=has_model_lock,
            custom_attachments=frozenset(custom_atts),
            vsnap_refs=frozenset(vsnap_refs),
            cps_used=frozenset(cps_used),
            dynamic_snapshot_cps=frozenset(dyn_snap_cps),
            node_count=node_count,
            missing_children=frozenset(missing_children),
            has_endcap=has_endcap,
        )
        if is_child:
            c_cache[(key, parent_is_looping)] = traits
        else:
            cache[key] = traits
        return traits
    finally:
        visiting.discard(key)


def inspect_vpcf_traits(
    pak: Any,
    vpcf_path: str,
    addon_dir: Path | dict[str, VpcfTraits] | None = None,
    cache: dict[str, VpcfTraits] | None = None,
) -> VpcfTraits:
    """Recursively inspect compiled Source 2 `.vpcf_c` KV3/RERL traits with caching and cycle guard.

    Supports both `inspect_vpcf_traits(pak, vpcf_path, cache)` and
    `inspect_vpcf_traits(pak, vpcf_path, addon_dir, cache)`.
    """
    if isinstance(addon_dir, dict) and cache is None:
        cache = addon_dir
        resolved_addon = REPO_ROOT / "addons" / "outworld_tavern"
    else:
        resolved_addon = addon_dir if isinstance(addon_dir, Path) else (REPO_ROOT / "addons" / "outworld_tavern")
        if cache is None:
            cache = {}
    return _inspect_vpcf_traits_impl(pak, vpcf_path, resolved_addon, cache, set())


_TS_BLOCK_COMMENT_RE = re.compile(r"/\*[\s\S]*?\*/")
_TS_LINE_COMMENT_RE = re.compile(r"//[^\n]*")
_VPCF_LITERAL_RE = re.compile(r"""["'](particles/[a-zA-Z0-9_/.-]+\.vpcf)["']""")
_REG_ABILITY_RE = re.compile(r"""@registerAbility\(\s*(?:["']([^"']+)["'])?\s*\)\s*(?:export\s+)?class\s+([A-Za-z0-9_]+)""")
_SET_CP_RE = re.compile(r"""(?:SetParticleControl(?:Ent|Forward|Orientation|TransformForward)?|setPfxControlEnt(?:Attachment|Hitloc)?)\s*\([^,]+,\s*(\d+)""")
_CP_NUM_PROP_RE = re.compile(r"""(?:radiusCp|splashRadiusCp)\s*:\s*(\d+)""")
_EXTRA_CPS_PROP_RE = re.compile(r"""extraPosCps\s*:\s*\[([^\]]*)\]""")


def _strip_ts_comments_preserve_lines(text: str) -> str:
    def _keep_newlines(m: re.Match[str]) -> str:
        return "\n" * m.group(0).count("\n")

    no_block = _TS_BLOCK_COMMENT_RE.sub(_keep_newlines, text)
    return _TS_LINE_COMMENT_RE.sub("", no_block)


def _infer_hero_from_vpcf_path(vpcf: str) -> str:
    al = _norm_res_path(vpcf).lower()
    excl = HERO_EXCLUSIVE_STATUS_FX.get(al)
    if excl:
        return excl
    if al.startswith("particles/units/heroes/"):
        parts = al.split("/")
        if len(parts) >= 4:
            hdir = parts[3]
            for hero_npc, aliases in HERO_DIR_ALIASES.items():
                if hdir in aliases:
                    return hero_npc
            if hdir.startswith("hero_"):
                return "npc_dota_hero_" + hdir.removeprefix("hero_")
    return ""


def _load_overhaul_rows_for_pfx(addon_dir: Path) -> list[dict[str, Any]]:
    path = addon_dir / "data" / "balance" / "ability_overhauls.json"
    if not path.is_file():
        return []
    doc = json.loads(path.read_text(encoding="utf-8"))
    rows = doc.get("overhauls") if isinstance(doc, dict) else None
    return rows if isinstance(rows, list) else []


def _collect_non_overhaul_vpcfs(addon_dir: Path) -> set[str]:
    """Collect `.vpcf` paths owned by items, boss relics, edicts, Sovereign, mutators & combat_event_hub."""
    out: set[str] = set()
    scan_paths: list[Path] = []
    vscripts = addon_dir / "src" / "vscripts"
    for rel_sub in ("items", "relics", "encounters", "mutators"):
        sub = vscripts / rel_sub
        if sub.is_dir():
            scan_paths.extend(sorted(sub.rglob("*.ts")))
    hub = vscripts / "core" / "combat_event_hub.ts"
    if hub.is_file():
        scan_paths.append(hub)
    ab_dir = vscripts / "units" / "abilities"
    if ab_dir.is_dir():
        for fp in sorted(ab_dir.glob("*.ts")):
            if (
                fp.name.startswith("ot_overhaul_")
                or fp.name in ("ot_curated_innates.ts", "ot_olden_innates.ts")
            ):
                continue
            scan_paths.append(fp)
    data_dir = addon_dir / "data"
    for rel_sub in ("items", "encounters", "mutators"):
        sub = data_dir / rel_sub
        if sub.is_dir():
            for ext in ("*.json", "*.jsonl", "*.toml"):
                scan_paths.extend(sorted(sub.rglob(ext)))
    for fp in scan_paths:
        txt = fp.read_text(encoding="utf-8", errors="replace")
        if fp.suffix == ".ts":
            txt = _strip_ts_comments_preserve_lines(txt)
        for m in _VPCF_LITERAL_RE.finditer(txt):
            out.add(_norm_res_path(m.group(1)))
    return out


def scan_script_particle_sites(
    addon_dir: Path,
    overhaul_rows: list[dict[str, Any]] | None = None,
) -> list[ScriptParticleSite]:
    """Scan overhaul & curated/olden innate TS files and `innate_assignments.toml` for literal `.vpcf` sites."""
    rows = overhaul_rows if overhaul_rows is not None else _load_overhaul_rows_for_pfx(addon_dir)
    by_rt: dict[str, tuple[str, str]] = {}
    by_oid: dict[str, tuple[str, str]] = {}
    by_file_heroes: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        oid = str(r.get("id") or "")
        rt = str(r.get("runtime_ability") or r.get("target_ability") or "")
        tgt = str(r.get("target_ability") or "")
        hero = str(r.get("hero_npc") or "")
        sf = Path(str(r.get("script_file") or "")).stem + ".ts"
        if rt:
            by_rt[rt] = (tgt or rt, hero)
        if oid:
            by_oid[oid] = (tgt or rt, hero)
        if hero:
            by_file_heroes[sf].add(hero)

    sites: list[ScriptParticleSite] = []
    ab_dir = addon_dir / "src" / "vscripts" / "units" / "abilities"
    ts_files: list[Path] = sorted(ab_dir.glob("ot_overhaul_*.ts"))
    for extra_name in ("ot_curated_innates.ts", "ot_olden_innates.ts"):
        ef = ab_dir / extra_name
        if ef.is_file():
            ts_files.append(ef)

    for ts_path in ts_files:
        raw_text = ts_path.read_text(encoding="utf-8")
        text = _strip_ts_comments_preserve_lines(raw_text)
        lines = text.splitlines()

        # Track enclosing `@registerAbility` ranges by line number.
        ability_spans: list[tuple[int, str, str]] = []
        for m_ab in _REG_ABILITY_RE.finditer(text):
            ab_name = (m_ab.group(1) or m_ab.group(2) or "").strip()
            ln = text.count("\n", 0, m_ab.start()) + 1
            tgt_ab, hero = by_rt.get(ab_name, (ab_name, ""))
            ability_spans.append((ln, tgt_ab or ab_name, hero))
        ability_spans.sort(key=lambda x: x[0])

        for m in _VPCF_LITERAL_RE.finditer(text):
            vpcf = _norm_res_path(m.group(1))
            if vpcf in SPELL_PLACEHOLDERS:
                continue
            line_no = text.count("\n", 0, m.start()) + 1
            win_start = max(0, line_no - 6)
            win_end = min(len(lines), line_no + 12)
            pre_ctx = "\n".join(lines[win_start:line_no])
            post_ctx = "\n".join(lines[max(0, line_no - 1):win_end])
            full_ctx = "\n".join(lines[win_start:win_end])

            # Infer owning ability & hero from nearest preceding @registerAbility or getOverhaulVal call.
            owner_ab = ""
            owner_hero = ""
            for sp_ln, sp_ab, sp_hero in ability_spans:
                if sp_ln <= line_no:
                    owner_ab, owner_hero = sp_ab, sp_hero
                else:
                    break
            oid_m = re.search(r"""getOverhaulVal\([^,]+,\s*["']([^"']+)["']""", full_ctx)
            if oid_m is not None and oid_m.group(1) in by_oid:
                owner_ab, owner_hero = by_oid[oid_m.group(1)]
            if not owner_ab:
                owner_ab = "__common__" if ts_path.name == "ot_overhaul_common.ts" else ts_path.stem

            # Classify lifecycle kind & API context.
            is_proj_api = bool(
                re.search(r"""CreateTrackingProjectile|CreateLinearProjectile|launchOverhaulLinearProj""", pre_ctx)
                and re.search(r"""(?:EffectName|effectName)\s*:""", lines[line_no - 1] + "\n" + pre_ctx[-180:])
            )
            is_status_fx_site = bool(re.search(r"""GetStatusEffectName\s*\(""", pre_ctx)) or vpcf.startswith("particles/status_fx/")
            is_mod_eff = bool(re.search(r"""GetEffectName\s*\(|GetStatusEffectName\s*\(""", pre_ctx))
            is_oh_burst_fx = bool(re.search(r"""(?:\bOh\.|(?<![.\w]))burstFx\s*\(""", pre_ctx))
            is_legacy_int_burst_fx = bool(re.search(r"""\bInt\.burstFx(?:Cp\d+)?\s*\(""", pre_ctx))
            is_burst_fx_api = is_oh_burst_fx
            has_timed_burst_dur = is_oh_burst_fx and bool(
                re.search(r"""maxDurSec\s*:\s*(?:0*\.[1-9]|[1-9])""", full_ctx)
                or re.search(r"""burstFx\s*\([^)]*,[^)]*,[^)]*,[^)]*,\s*(?:0*\.[1-9]|[1-9])""", full_ctx)
            )
            is_tw_oneshot = bool(re.search(r"""\bTw\.playOneShot\w*\s*\(""", pre_ctx))
            is_managed_call = bool(
                has_timed_burst_dur
                or re.search(
                    r"""AddParticle\s*\(|DestroyParticle\s*\(|destroyTimedParticle\s*\(|releaseFxAfter\s*\(|"""
                    r"""upsertDynamicOrbit\s*\(|registerLinearFireTrailGroup\s*\(|spawnExpandingPoisonNovaRing\s*\(|"""
                    r"""playRadiusFx\s*\([^)]*,\s*[0-9.]+""",
                    full_ctx,
                )
            )
            has_release = "ReleaseParticleIndex" in post_ctx
            is_adhoc_release = False

            if is_proj_api:
                lifecycle = "PROJECTILE"
            elif is_mod_eff:
                lifecycle = "MODIFIER_EFFECT"
            elif (is_oh_burst_fx and not has_timed_burst_dur) or is_legacy_int_burst_fx or is_tw_oneshot:
                lifecycle = "BURST"
            elif has_release and not is_managed_call and re.search(r"""CreateParticle|createSpellParticle""", pre_ctx):
                lifecycle = "BURST"
                if ts_path.name not in ("ot_overhaul_common.ts", "ot_timewarped_common.ts"):
                    is_adhoc_release = True
            else:
                lifecycle = "MANAGED"

            # Determine attach kind & entity bind.
            attach_kind = "UNKNOWN"
            if is_proj_api:
                attach_kind = "PROJECTILE"
            elif is_mod_eff:
                attach_kind = "MODIFIER"
            elif "WORLDORIGIN" in full_ctx:
                attach_kind = "WORLDORIGIN"
            elif "CUSTOMORIGIN" in full_ctx:
                attach_kind = "CUSTOMORIGIN"
            elif "POINT_FOLLOW" in full_ctx:
                attach_kind = "POINT_FOLLOW"
            elif "ABSORIGIN_FOLLOW" in full_ctx or "OVERHEAD_FOLLOW" in full_ctx or "EYES_FOLLOW" in full_ctx:
                attach_kind = "ABSORIGIN_FOLLOW"

            has_ent_bind = bool(
                re.search(r"""SetParticleControlEnt|setPfxControlEnt|cp1Hitloc\s*:|ent\s*:""", full_ctx)
                or attach_kind in ("ABSORIGIN_FOLLOW", "POINT_FOLLOW", "MODIFIER", "PROJECTILE")
                or is_tw_oneshot
            )

            # Extract bound CPs in the local call window.
            bound_cps: set[int] = {0}
            for m_cp in _SET_CP_RE.finditer(post_ctx):
                bound_cps.add(int(m_cp.group(1)))
            if is_burst_fx_api:
                if (
                    "cp1Pos" in full_ctx
                    or "cp1Hitloc" in full_ctx
                    or re.search(r"""burstFx\s*\(\s*[^{][^;]*,[^;]*,[^;]*,\s*(?!undefined\b)""", full_ctx)
                ):
                    bound_cps.add(1)
                for m_rcp in _CP_NUM_PROP_RE.finditer(full_ctx):
                    bound_cps.add(int(m_rcp.group(1)))
                for m_ecp in _EXTRA_CPS_PROP_RE.finditer(full_ctx):
                    for tok in re.findall(r"\d+", m_ecp.group(1)):
                        bound_cps.add(int(tok))
            if is_legacy_int_burst_fx:
                if re.search(r"""burstFxCp4\s*\(""", pre_ctx):
                    bound_cps.add(4)
                elif re.search(r"""Int\.burstFx\s*\([^;]*,[^;]*,[^;]*,\s*(?!undefined\b)""", full_ctx):
                    bound_cps.add(1)
            if "playRadiusFx" in pre_ctx:
                bound_cps.add(1)

            sites.append(ScriptParticleSite(
                file=ts_path.name,
                line=line_no,
                vpcf=vpcf,
                owner_ability=owner_ab,
                owner_hero=owner_hero,
                lifecycle_kind=lifecycle,
                attach_kind=attach_kind,
                bound_cps=frozenset(bound_cps),
                uses_projectile_api=is_proj_api,
                has_entity_bind=has_ent_bind,
                is_adhoc_release=is_adhoc_release,
                is_burst_fx_api=is_burst_fx_api,
                is_status_fx_site=is_status_fx_site,
            ))

    # Also scan `data/balance/innate_assignments.toml` (`[spellblade_surge_vfx.*]` and `[innate_vfx.*]`).
    toml_path = addon_dir / "data" / "balance" / "innate_assignments.toml"
    if toml_path.is_file():
        with toml_path.open("rb") as fh:
            cfg = tomllib.load(fh)
        assignments = cfg.get("assignments") if isinstance(cfg.get("assignments"), dict) else {}

        def _append_toml_theme_sites(innate_id: str, scope_hero: str, tbl: dict[str, Any]) -> None:
            field_specs = (
                ("ambient", "MODIFIER_EFFECT", "MODIFIER", frozenset({0}), False),
                ("ground_loop", "MANAGED", "WORLDORIGIN", frozenset({0, *(int(x) for x in tbl.get("ground_loop_cps") or [] if isinstance(x, int))}), False),
                ("burst", "BURST", "ABSORIGIN_FOLLOW", frozenset({0, *(int(x) for x in tbl.get("burst_target_cps") or [] if isinstance(x, int))}), False),
                ("ally_burst", "BURST", "ABSORIGIN_FOLLOW", frozenset({0, *(int(x) for x in tbl.get("ally_burst_target_cps") or [] if isinstance(x, int))}), False),
                (
                    "splash",
                    "BURST",
                    "WORLDORIGIN",
                    frozenset({
                        0,
                        *(int(x) for x in tbl.get("splash_pos_cps") or [] if isinstance(x, int)),
                        *([int(tbl["splash_radius_cp"])] if isinstance(tbl.get("splash_radius_cp"), int) and tbl["splash_radius_cp"] > 0 else []),
                    }),
                    False,
                ),
                ("projectile", "PROJECTILE", "PROJECTILE", frozenset({0, 1, 2, 3, 9}), True),
            )
            for fname, lkind, akind, bcps, is_proj in field_specs:
                raw_v = tbl.get(fname)
                if not isinstance(raw_v, str):
                    continue
                val = raw_v.strip()
                if not val or val == "__hero_ranged__" or not val.endswith(".vpcf"):
                    continue
                sites.append(ScriptParticleSite(
                    file="innate_assignments.toml",
                    line=1,
                    vpcf=_norm_res_path(val),
                    owner_ability=innate_id,
                    owner_hero=scope_hero,
                    lifecycle_kind=lkind,
                    attach_kind=akind,
                    bound_cps=bcps,
                    uses_projectile_api=is_proj,
                    has_entity_bind=akind in ("ABSORIGIN_FOLLOW", "MODIFIER", "PROJECTILE"),
                ))

        legacy_surge = cfg.get("spellblade_surge_vfx")
        if isinstance(legacy_surge, dict):
            for k, v in sorted(legacy_surge.items()):
                if isinstance(v, dict):
                    hero_k = k if k.startswith("npc_dota_hero_") else ""
                    _append_toml_theme_sites("ot_innate_spellblade_surge", hero_k, v)

        innate_vfx_sec = cfg.get("innate_vfx")
        if isinstance(innate_vfx_sec, dict):
            for innate_id, sub in sorted(innate_vfx_sec.items()):
                if not isinstance(sub, dict):
                    continue
                if isinstance(sub.get("default"), dict):
                    _append_toml_theme_sites(innate_id, "", sub["default"])
                heroes_tbl = sub.get("hero")
                if isinstance(heroes_tbl, dict):
                    for h_npc, htbl in sorted(heroes_tbl.items()):
                        if isinstance(htbl, dict):
                            _append_toml_theme_sites(innate_id, h_npc, htbl)
                for k, v in sorted(sub.items()):
                    if k.startswith("npc_dota_hero_") and isinstance(v, dict):
                        _append_toml_theme_sites(innate_id, k, v)
        _ = assignments

    return sites


def validate_override_behavior_parity(
    plan: AbilityPfxPlan,
    pak: Any,
    addon_dir: Path,
    script_sites: list[ScriptParticleSite],
    traits_cache: dict[str, VpcfTraits],
) -> None:
    """Strictly compare vanilla vs effective econ `VpcfTraits` across all disk & placeholder overrides."""
    # Always forbid retired dead model-lock item overrides from returning.
    for raw_ap, raw_mp in ITEM_VFX_OVERRIDES:
        mp = _norm_econ_res_path(raw_mp)
        if mp in _BANNED_DEAD_ITEM_OVERRIDE_VPCFS:
            raise ValueError(
                f"ITEM_VFX_OVERRIDES contains retired dead model-lock override {raw_ap!r} -> {mp!r}"
            )

    sites_by_vpcf: dict[str, list[ScriptParticleSite]] = defaultdict(list)
    for st in script_sites:
        sites_by_vpcf[st.vpcf].append(st)

    item_override_vanillas = {_norm_res_path(ap) for ap, _ in ITEM_VFX_OVERRIDES}
    strict_errors: list[str] = []

    # Inspect all active vpcf overrides (commanders, bosses, standalone, items, vanilla aliases).
    for ap, entry in sorted(plan.vpcf_overrides.items()):
        if entry.uid == "ITEM_VANILLA":
            continue
        mp = entry.econ_vpk_path.removesuffix("_c")
        if ap == mp or (ap + "_c") not in pak:
            continue
        van = inspect_vpcf_traits(pak, ap, addon_dir, traits_cache)
        eff = inspect_vpcf_traits(pak, mp, addon_dir, traits_cache)
        for vs in sorted(eff.vsnap_refs):
            if (vs + "_c") not in pak and (vs.lower() + "_c") not in pak and not (addon_dir / "game" / (vs + "_c")).is_file():
                strict_errors.append(
                    f"[override_parity:{entry.uid}] {ap} -> {mp} references missing snapshot {vs!r}"
                )
        new_dyn_snaps = eff.dynamic_snapshot_cps - van.dynamic_snapshot_cps
        if new_dyn_snaps:
            strict_errors.append(
                f"[override_parity:{entry.uid}] {ap} -> {mp} introduces unbound dynamic snapshot CPs {sorted(new_dyn_snaps)}"
            )
        if (
            not van.is_looping
            and not van.is_null_stub
            and not van.has_endcap
            and not ap.startswith("particles/status_fx/")
            and eff.is_looping
        ):
            strict_errors.append(
                f"[override_parity:{entry.uid}] finite->loop flip: {ap} (finite) -> {mp} (looping)"
            )
        used_sites = sites_by_vpcf.get(ap, ())
        if van.is_looping and not eff.is_looping and any(s.lifecycle_kind == "MODIFIER_EFFECT" for s in used_sites):
            strict_errors.append(
                f"[override_parity:{entry.uid}] loop->finite flip on MODIFIER_EFFECT site: {ap} -> {mp}"
            )
        new_atts = eff.custom_attachments - van.custom_attachments
        if new_atts and (used_sites or ap in item_override_vanillas):
            strict_errors.append(
                f"[override_parity:{entry.uid}] {ap} -> {mp} introduces custom_attachments {sorted(new_atts)}"
            )
        if not van.has_model_lock and eff.has_model_lock:
            unguarded_wo = [
                s for s in used_sites
                if s.attach_kind in ("WORLDORIGIN", "CUSTOMORIGIN") and not s.has_entity_bind
            ]
            if unguarded_wo:
                strict_errors.append(
                    f"[override_parity:{entry.uid}] {ap} -> {mp} introduces model_lock on WORLDORIGIN site "
                    f"({unguarded_wo[0].file}:{unguarded_wo[0].line})"
                )

    for ap, entry in sorted(plan.null_stub_overrides.items()):
        used_sites = sites_by_vpcf.get(ap, ())
        if any(s.lifecycle_kind == "MODIFIER_EFFECT" for s in used_sites):
            strict_errors.append(
                f"[override_parity:{entry.uid}] null_stub override erases MODIFIER_EFFECT site: {ap}"
            )

    for ph_key, mp in sorted(plan.script_remaps.items()):
        if ph_key not in SPELL_PLACEHOLDERS:
            continue
        eff = inspect_vpcf_traits(pak, mp, addon_dir, traits_cache)
        for vs in sorted(eff.vsnap_refs):
            if (vs + "_c") not in pak and (vs.lower() + "_c") not in pak and not (addon_dir / "game" / (vs + "_c")).is_file():
                strict_errors.append(
                    f"[override_parity:placeholder] {ph_key} -> {mp} references missing snapshot {vs!r}"
                )

    if strict_errors:
        preview = "\n  - ".join(strict_errors[:20])
        more = f"\n  ... (+{len(strict_errors) - 20} more)" if len(strict_errors) > 20 else ""
        raise ValueError(
            f"validate_override_behavior_parity failed ({len(strict_errors)} violation(s)):\n  - {preview}{more}"
        )


def validate_script_particle_lifecycles(
    plan: AbilityPfxPlan,
    pak: Any,
    addon_dir: Path,
    script_sites: list[ScriptParticleSite],
    traits_cache: dict[str, VpcfTraits],
) -> None:
    """Strictly validate every script `.vpcf` call site against its classified lifecycle & binary CP contract."""
    strict_errors: list[str] = []

    def _effective_vpcf(site: ScriptParticleSite) -> str:
        if site.owner_hero:
            scoped = plan.script_remaps.get(f"{site.owner_hero}|{site.vpcf}")
            if scoped:
                return scoped
        direct = plan.script_remaps.get(site.vpcf)
        if direct:
            return direct
        if site.vpcf in plan.null_stub_overrides:
            return plan.null_stub_overrides[site.vpcf].econ_vpk_path.removesuffix("_c")
        if site.vpcf in plan.vpcf_overrides:
            return plan.vpcf_overrides[site.vpcf].econ_vpk_path.removesuffix("_c")
        return site.vpcf

    def _record(site: ScriptParticleSite, msg: str) -> None:
        strict_errors.append(f"{site.file}:{site.line} ({site.owner_ability}): {msg}")

    for site in script_sites:
        eff_path = _effective_vpcf(site)
        eff = inspect_vpcf_traits(pak, eff_path, addon_dir, traits_cache)

        if site.is_adhoc_release:
            _record(site, f"ad-hoc CreateParticle+ReleaseParticleIndex on {site.vpcf!r}; use Oh.burstFx or Tw.playOneShot*")

        if site.lifecycle_kind == "BURST":
            if eff.is_null_stub:
                _record(site, f"BURST resolves to null_stub ({eff_path!r})")
            if eff.is_looping:
                _record(site, f"BURST leaks permanent looping particle ({site.vpcf!r} -> {eff_path!r})")
            if eff.max_finite_duration_sec > 15.0:
                _record(site, f"BURST duration {eff.max_finite_duration_sec}s > 15.0s ({eff_path!r})")
            unbound = (eff.cps_used - {0, 60, 61, 62}) - site.bound_cps
            if unbound:
                _record(site, f"BURST leaves required spatial CPs {sorted(unbound)} unbound ({eff_path!r})")
        elif site.lifecycle_kind == "MODIFIER_EFFECT":
            if eff.is_null_stub:
                _record(site, f"MODIFIER_EFFECT resolves to null_stub ({eff_path!r})")
            if not site.is_status_fx_site:
                if not eff.is_looping:
                    _record(site, f"MODIFIER_EFFECT uses finite 1-shot particle ({eff_path!r})")
                bad_cps = eff.cps_used - {0, 60, 61, 62}
                if bad_cps:
                    _record(site, f"MODIFIER_EFFECT uses non-CP0 spatial CPs {sorted(bad_cps)} ({eff_path!r})")
        elif site.lifecycle_kind == "PROJECTILE":
            if eff.is_null_stub:
                _record(site, f"PROJECTILE resolves to null_stub ({eff_path!r})")
            if not eff.is_looping and eff.max_finite_duration_sec < 1.5:
                _record(
                    site,
                    f"PROJECTILE expires too early ({eff.max_finite_duration_sec}s < 1.5s, non-looping) ({eff_path!r})",
                )
            if site.uses_projectile_api and 3 not in eff.cps_used:
                _record(
                    site,
                    f"PROJECTILE EffectName lacks CP3 (required by CreateTrackingProjectile/CreateLinearProjectile): {eff_path!r} (cps={sorted(eff.cps_used)})",
                )
        elif site.lifecycle_kind == "MANAGED":
            if eff.is_null_stub:
                _record(site, f"MANAGED site resolves to null_stub ({eff_path!r})")

        if eff.custom_attachments and site.owner_ability != "__common__":
            _record(site, f"non-universal custom_attachments {sorted(eff.custom_attachments)} ({eff_path!r})")

        if eff.has_model_lock and site.attach_kind in ("WORLDORIGIN", "CUSTOMORIGIN") and not site.has_entity_bind:
            _record(site, f"model_lock particle on {site.attach_kind} without entity bind ({eff_path!r})")

    if strict_errors:
        preview = "\n  - ".join(strict_errors[:20])
        more = f"\n  ... (+{len(strict_errors) - 20} more)" if len(strict_errors) > 20 else ""
        raise ValueError(
            f"validate_script_particle_lifecycles failed ({len(strict_errors)} violation(s)):\n  - {preview}{more}"
        )


def validate_cross_hero_duplicate_and_item_shared_vfx(
    plan: AbilityPfxPlan,
    script_sites: list[ScriptParticleSite],
    non_oh_vpcfs: set[str],
) -> None:
    """Strictly enforce global 1:1 VFX uniqueness across overhauls/innates & isolation from items/relics/bosses."""
    item_override_vanillas = {_norm_res_path(ap) for ap, _ in ITEM_VFX_OVERRIDES}
    strict_errors: list[str] = []

    def _effective_vpcf(site: ScriptParticleSite) -> str:
        if site.owner_hero:
            scoped = plan.script_remaps.get(f"{site.owner_hero}|{site.vpcf}")
            if scoped:
                return scoped
        direct = plan.script_remaps.get(site.vpcf)
        if direct:
            return direct
        if site.vpcf in plan.vpcf_overrides:
            return plan.vpcf_overrides[site.vpcf].econ_vpk_path.removesuffix("_c")
        return site.vpcf

    def _record(site: ScriptParticleSite, msg: str) -> None:
        strict_errors.append(f"{site.file}:{site.line} ({site.owner_ability}): {msg}")

    owners_by_eff: dict[str, dict[str, ScriptParticleSite]] = defaultdict(dict)

    for site in script_sites:
        eff_path = _effective_vpcf(site)
        if site.file == "ot_overhaul_common.ts":
            if site.vpcf.startswith(("particles/units/heroes/", "particles/econ/items/")):
                _record(
                    site,
                    f"cross-hero default fallback literal {site.vpcf!r} forbidden in ot_overhaul_common.ts",
                )
            continue

        owners_by_eff[eff_path].setdefault(site.owner_ability, site)

        if site.vpcf in item_override_vanillas:
            _record(site, f"references raw ITEM_VFX_OVERRIDES path {site.vpcf!r}; use VANILLA_ITEM_ALIAS_VPCFS or seasonal bank")

        if site.vpcf in non_oh_vpcfs or eff_path in non_oh_vpcfs:
            _record(site, f"collides with non-overhaul VFX (items/relics/edicts/bosses/mutators): {eff_path!r}")

        if site.owner_hero and site.owner_hero.startswith("npc_dota_hero_"):
            inferred_owner = _infer_hero_from_vpcf_path(site.vpcf)
            if (
                inferred_owner
                and inferred_owner != site.owner_hero
                and (site.owner_ability, site.vpcf) not in CROSS_HERO_VFX_ALLOWLIST
            ):
                _record(
                    site,
                    f"cross-hero VFX borrowing: {site.vpcf!r} belongs to {inferred_owner}, not {site.owner_hero}",
                )

    for eff_path, ab_map in sorted(owners_by_eff.items()):
        if len(ab_map) <= 1:
            continue
        ab_names = sorted(ab_map)
        rep_site = ab_map[ab_names[0]]
        _record(rep_site, f"duplicate effective VFX {eff_path!r} shared across {ab_names}")

    if strict_errors:
        preview = "\n  - ".join(strict_errors[:20])
        more = f"\n  ... (+{len(strict_errors) - 20} more)" if len(strict_errors) > 20 else ""
        raise ValueError(
            f"validate_cross_hero_duplicate_and_item_shared_vfx failed ({len(strict_errors)} violation(s)):\n  - {preview}{more}"
        )


def _sanitize_abpfx_slug(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9_]+", "_", raw.lower()).strip("_")
    if not slug:
        raise ValueError(f"Invalid empty npc_ot_abpfx slug from {raw!r}")
    return slug


def collect_and_validate_ability_extra_precache(
    plan: AbilityPfxPlan,
    script_sites: list[ScriptParticleSite],
    pak: Any,
    addon_dir: Path,
    overhaul_rows: list[dict[str, Any]] | None = None,
) -> tuple[dict[str, PrecacheBundle], dict[str, str]]:
    """Verify referenced assets & build per-ability / per-hero / innate / common `npc_ot_abpfx_*` PrecacheBundles."""
    rows = overhaul_rows if overhaul_rows is not None else _load_overhaul_rows_for_pfx(addon_dir)
    row_by_target: dict[str, dict[str, Any]] = {}
    row_by_runtime: dict[str, dict[str, Any]] = {}
    for r in rows:
        tgt = str(r.get("target_ability") or "")
        rt = str(r.get("runtime_ability") or tgt)
        if tgt:
            row_by_target[tgt] = r
        if rt:
            row_by_runtime[rt] = r

    def _particle_present(vpcf: str) -> bool:
        alias_src = _VANILLA_ALIAS_TO_SRC.get(vpcf.lower())
        if alias_src is not None:
            return (alias_src + "_c") in pak or (alias_src.lower() + "_c") in pak
        return (
            (vpcf + "_c") in pak
            or (vpcf.lower() + "_c") in pak
            or (addon_dir / "game" / (vpcf + "_c")).is_file()
            or (vpcf.startswith("particles/outworld_tavern/") and (addon_dir / "content" / vpcf).is_file())
        )

    def _effective_vpcf(site: ScriptParticleSite) -> str:
        if site.owner_hero:
            scoped = plan.script_remaps.get(f"{site.owner_hero}|{site.vpcf}")
            if scoped:
                return scoped
        direct = plan.script_remaps.get(site.vpcf)
        if direct:
            return direct
        return site.vpcf

    def _is_extra_for_owner(vpcf: str, owner_hero: str) -> bool:
        if vpcf in plan.script_remaps.values():
            return True
        if vpcf.startswith(("particles/econ/", "particles/outworld_tavern/", "particles/items", "particles/generic_", "particles/creatures/", "particles/neutral_fx/")):
            return True
        if owner_hero and is_strict_hero_owned_vpcf(vpcf, owner_hero):
            return False
        return True

    direct_remaps_set = set(plan.script_remaps.values())
    ab_particles: dict[str, set[str]] = defaultdict(set)
    ab_sounds: dict[str, set[str]] = defaultdict(set)
    hero_innate_particles: dict[str, set[str]] = defaultdict(set)
    hero_innate_sounds: dict[str, set[str]] = defaultdict(set)
    hero_agg_particles: dict[str, set[str]] = defaultdict(set)
    hero_agg_sounds: dict[str, set[str]] = defaultdict(set)
    common_particles: set[str] = set()

    for site in script_sites:
        eff = _effective_vpcf(site)
        if not _particle_present(eff):
            raise RuntimeError(
                f"Missing referenced particle in pak01_dir.vpk/addon ({site.file}:{site.line}): {eff!r}"
            )
        # Validate transitive enabled children & vsnap refs via cached binary inspector.
        traits = inspect_vpcf_traits(pak, eff, addon_dir, plan.traits_cache)
        if traits.missing_children:
            raise RuntimeError(
                f"Missing transitive enabled child particle(s) {sorted(traits.missing_children)} "
                f"required by {eff!r} ({site.file}:{site.line})"
            )
        for vs in sorted(traits.vsnap_refs):
            if (vs + "_c") not in pak and (vs.lower() + "_c") not in pak and not (addon_dir / "game" / (vs + "_c")).is_file():
                raise RuntimeError(
                    f"Missing transitive snapshot {vs!r} required by {eff!r} ({site.file}:{site.line})"
                )

        if site.file == "ot_overhaul_common.ts" or site.owner_ability == "__common__":
            if eff.startswith(("particles/econ/", "particles/outworld_tavern/")) or eff in direct_remaps_set:
                common_particles.add(eff)
            continue

        if site.file == "innate_assignments.toml":
            if site.owner_hero:
                if _is_extra_for_owner(eff, site.owner_hero):
                    hero_innate_particles[site.owner_hero].add(eff)
                    hero_agg_particles[site.owner_hero].add(eff)
            elif site.owner_ability:
                ab_particles[site.owner_ability].add(eff)
            continue

        if _is_extra_for_owner(eff, site.owner_hero):
            ab_key = site.owner_ability
            if ab_key in row_by_runtime:
                ab_key = str(row_by_runtime[ab_key].get("target_ability") or ab_key)
            if ab_key:
                ab_particles[ab_key].add(eff)
            if site.owner_hero:
                hero_agg_particles[site.owner_hero].add(eff)

    # Also gather innate soundfiles from `data/balance/innate_assignments.toml`.
    toml_path = addon_dir / "data" / "balance" / "innate_assignments.toml"
    if toml_path.is_file():
        with toml_path.open("rb") as fh:
            cfg = tomllib.load(fh)
        assignments = cfg.get("assignments") if isinstance(cfg.get("assignments"), dict) else {}

        def _add_sf(sf_raw: Any, innate_id: str, hero_npc: str) -> None:
            if not isinstance(sf_raw, str):
                return
            sf = _norm_res_path(sf_raw)
            if not sf:
                return
            if (sf + "_c") not in pak and (sf.lower() + "_c") not in pak and not (addon_dir / "game" / (sf + "_c")).is_file():
                raise RuntimeError(f"Missing innate soundfile in pak01_dir.vpk: {sf!r}")
            if hero_npc:
                hero_innate_sounds[hero_npc].add(sf)
                hero_agg_sounds[hero_npc].add(sf)
            else:
                ab_sounds[innate_id].add(sf)

        legacy_surge = cfg.get("spellblade_surge_vfx")
        if isinstance(legacy_surge, dict):
            for k, v in sorted(legacy_surge.items()):
                if isinstance(v, dict):
                    _add_sf(v.get("soundfile"), "ot_innate_spellblade_surge", k if k.startswith("npc_dota_hero_") else "")
        innate_vfx_sec = cfg.get("innate_vfx")
        if isinstance(innate_vfx_sec, dict):
            for innate_id, sub in sorted(innate_vfx_sec.items()):
                if not isinstance(sub, dict):
                    continue
                if isinstance(sub.get("default"), dict):
                    _add_sf(sub["default"].get("soundfile"), innate_id, "")
                for h_npc, htbl in sorted((sub.get("hero") or {}).items()) if isinstance(sub.get("hero"), dict) else ():
                    if isinstance(htbl, dict):
                        _add_sf(htbl.get("soundfile"), innate_id, h_npc)
                for k, v in sorted(sub.items()):
                    if k.startswith("npc_dota_hero_") and isinstance(v, dict):
                        _add_sf(v.get("soundfile"), innate_id, k)
        # Ensure heroes assigned an innate with default extra assets also receive them in hero aggregate.
        for h_raw, ab_raw in sorted(assignments.items()):
            h_npc = str(h_raw).strip()
            inn_id = str(ab_raw).strip()
            if inn_id in ab_particles:
                hero_agg_particles[h_npc].update(ab_particles[inn_id])
            if inn_id in ab_sounds:
                hero_agg_sounds[h_npc].update(ab_sounds[inn_id])

    bundles: dict[str, PrecacheBundle] = {}
    lookup_map: dict[str, str] = {}

    if common_particles:
        u_common = "npc_ot_abpfx_common"
        bundles[u_common] = PrecacheBundle(
            unit_name=u_common,
            comment="Lazy Precache Carrier for Shared Overhaul Common VFX",
            particles=tuple(sorted(common_particles)),
        )
        lookup_map["__common__"] = u_common

    for ab_key in sorted(set(ab_particles) | set(ab_sounds)):
        pfxs = tuple(sorted(ab_particles.get(ab_key, ())))
        sfxs = tuple(sorted(ab_sounds.get(ab_key, ())))
        if not pfxs and not sfxs:
            continue
        unit_name = f"npc_ot_abpfx_{_sanitize_abpfx_slug(ab_key)}"
        bundles[unit_name] = PrecacheBundle(
            unit_name=unit_name,
            comment=f"Lazy Ability Extra VFX Carrier ({ab_key})",
            particles=pfxs,
            soundfiles=sfxs,
        )
        lookup_map[ab_key] = unit_name
        row = row_by_target.get(ab_key) or row_by_runtime.get(ab_key)
        if row is not None:
            rt = str(row.get("runtime_ability") or "")
            tgt = str(row.get("target_ability") or "")
            if rt:
                lookup_map[rt] = unit_name
            if tgt:
                lookup_map[tgt] = unit_name

    for hero_npc in sorted(set(hero_innate_particles) | set(hero_innate_sounds)):
        pfxs = tuple(sorted(hero_innate_particles.get(hero_npc, ())))
        sfxs = tuple(sorted(hero_innate_sounds.get(hero_npc, ())))
        if not pfxs and not sfxs:
            continue
        h_short = _sanitize_abpfx_slug(hero_npc.removeprefix("npc_dota_hero_"))
        unit_name = f"npc_ot_abpfx_innate_{h_short}"
        bundles[unit_name] = PrecacheBundle(
            unit_name=unit_name,
            comment=f"Lazy Hero Innate Extra VFX Carrier ({hero_npc})",
            particles=pfxs,
            soundfiles=sfxs,
        )
        lookup_map[f"{hero_npc}_innate"] = unit_name

    for hero_npc in sorted(set(hero_agg_particles) | set(hero_agg_sounds)):
        pfxs = tuple(sorted(hero_agg_particles.get(hero_npc, ())))
        sfxs = tuple(sorted(hero_agg_sounds.get(hero_npc, ())))
        if not pfxs and not sfxs:
            continue
        h_short = _sanitize_abpfx_slug(hero_npc.removeprefix("npc_dota_hero_"))
        unit_name = f"npc_ot_abpfx_hero_{h_short}"
        bundles[unit_name] = PrecacheBundle(
            unit_name=unit_name,
            comment=f"Lazy Hero Kit & Innate Extra VFX Carrier ({hero_npc})",
            particles=pfxs,
            soundfiles=sfxs,
        )
        lookup_map[hero_npc] = unit_name

    return bundles, lookup_map


def is_strict_hero_owned_vpcf(asset_vpcf: str, base_npc: str) -> bool:
    """Return True iff `asset_vpcf` strictly belongs to `base_npc`'s hero directory or 1:1 hero-exclusive status_fx."""
    ap = _norm_res_path(asset_vpcf)
    al = ap.lower()
    if not al.endswith(".vpcf"):
        return False
    base_l = base_npc.lower()
    excl_owner = HERO_EXCLUSIVE_STATUS_FX.get(al)
    if excl_owner is not None:
        return excl_owner == base_l
    short = base_l.removeprefix("npc_dota_hero_")
    allowed_dirs = set(HERO_DIR_ALIASES.get(base_l, ()))
    allowed_dirs.add(f"hero_{short}")
    allowed_dirs.add(f"hero_{short.replace('_', '')}")
    if al.startswith("particles/units/heroes/"):
        parts = al.split("/")
        return len(parts) >= 4 and parts[3] in allowed_dirs
    if al.startswith("particles/status_fx/status_effect_"):
        sfx_name = al.rsplit("/", 1)[-1].removeprefix("status_effect_").removesuffix(".vpcf")
        if sfx_name in EXCLUDED_GENERIC_STATUS_FX:
            return False
        return any(tok in sfx_name for tok in (short, short.replace("_", "")))
    return False


def _is_valid_managed_vsnap_asset(asset_vsnap: str) -> bool:
    ap = _norm_res_path(asset_vsnap).lower()
    return ap.endswith(".vsnap") and ap.startswith(("particles/models/", "particles/particle_snapshots/"))


def _is_null_vpcf_target(mod_vpcf: str) -> bool:
    ml = _norm_res_path(mod_vpcf).lower()
    return ml == "particles/error/null.vpcf" or ml.endswith("/null.vpcf") or ml.endswith("_null.vpcf")


def _particle_choices(
    visuals: EconVisuals, active_defs: list[tuple[str, str]],
) -> tuple[dict[str, str], dict[str, str]]:
    """Apply Arcana and Immortal pairs while both sides of each pairing are still available."""
    arcana_level = visuals.arcana_level(active_defs)
    candidates: dict[str, list[str]] = defaultdict(list)
    combined: dict[str, str] = {}
    snapshots: dict[str, str] = {}
    # One capture can contain an equipped summon and an extra effect item
    # targeting the same summon. Do not mix the losing rig's socket-dependent
    # ambient with the winning model (e.g. Pale Mausoleum and Direstone).
    model_owner = {
        row["asset"]: ds for ds, style in active_defs
        for row in visuals.active(ds, "entity_model", style, arcana_level)
        if row.get("asset", "").startswith("npc_dota_") and not row["asset"].startswith("npc_dota_hero_")
    }
    for ds, style in active_defs:
        shadowed = any(
            model_owner.get(row.get("asset"), ds) != ds
            for row in visuals.active(ds, "entity_model", style, arcana_level)
        )
        for kind in ("particle", "particle_combined", "particle_snapshot"):
            rows = visuals.active(ds, kind, style, arcana_level)
            # Within a single item a style-specific entry wins over its generic one.
            for row in sorted(rows, key=lambda m: m.get("style", "*") == style):
                if shadowed and not row.get("apply_when_equipped_in_ability_effects_slot"):
                    continue
                ap = _norm_res_path(row.get("asset", ""))
                mp = _norm_econ_res_path(row.get("modifier", ""))
                if not ap or not mp or ap == mp:
                    continue
                if kind == "particle":
                    candidates[ap].append(mp)
                elif kind == "particle_combined":
                    combined[ap] = mp
                elif _is_valid_managed_vsnap_asset(ap):
                    snapshots[ap] = mp

    chosen = {}
    for ap, variants in candidates.items():
        # Either item can own the combined asset. A regular replacement must
        # not erase its partner before we resolve that cross-reference.
        chosen[ap] = next((combined[v] for v in reversed(variants) if v in combined), variants[-1])
    return chosen, snapshots


def _load_econ_vfx_tables(
    units_dir: Path,
) -> tuple[dict[str, dict[str, Any]], dict[str, list[str]], set[str]]:
    econ_vfx_rows = load_vpk_cache_jsonl(units_dir, "econ_vfx.jsonl")
    econ_itemdefs_rows = load_vpk_cache_jsonl(units_dir, "econ_itemdefs.jsonl")

    items_vfx_map: dict[str, dict[str, Any]] = {}
    mp_to_defs: dict[str, list[str]] = defaultdict(list)
    wearable_ambient_vpcfs: set[str] = set()

    def _add_mp_def(mdl_raw: str, ds: str) -> None:
        ml = _norm_res_path(mdl_raw).lower()
        if ml and ds not in mp_to_defs[ml]:
            mp_to_defs[ml].append(ds)

    for row in econ_vfx_rows:
        rt = row.get("record_type")
        if rt == "item_vfx":
            ds = str(row["def_id"])
            items_vfx_map[ds] = row
            if row.get("mp"):
                _add_mp_def(str(row["mp"]), ds)
            for em in row.get("entity_models") or []:
                _add_mp_def(str(em), ds)
            if str(row.get("prefab") or "") == "default_item":
                for pc_pair in row.get("p_create") or []:
                    if pc_pair:
                        wearable_ambient_vpcfs.add(_norm_res_path(str(pc_pair[0])))
                for aps in row.get("attached_ps") or []:
                    if aps:
                        wearable_ambient_vpcfs.add(_norm_res_path(str(aps)))
        elif rt == "rig_arcana_persona_items":
            mdl = str(row.get("model") or "")
            for did in row.get("def_ids") or []:
                _add_mp_def(mdl, str(did))
        elif rt == "vmdl_embedded_vpcfs":
            mdl_l = _norm_res_path(str(row.get("model") or "")).lower()
            for vp in row.get("vpcfs") or []:
                if vp:
                    vpn = _norm_res_path(str(vp))
                    if mdl_l.startswith("models/items/") or "ambient" in vpn.lower():
                        wearable_ambient_vpcfs.add(vpn)

    for row in econ_itemdefs_rows:
        if row.get("record_type") == "mp_to_items":
            mdl = str(row.get("model") or "")
            for it in row.get("items") or []:
                did = str(it.get("def_id") or "")
                if did:
                    _add_mp_def(mdl, did)

    return items_vfx_map, mp_to_defs, wearable_ambient_vpcfs


def _resolve_commander_active_defs(
    rec: dict[str, Any],
    items_vfx_map: dict[str, dict[str, Any]],
    mp_to_defs: dict[str, list[str]],
    visuals: EconVisuals,
) -> tuple[str, str, list[tuple[str, str]]]:
    uid = str(rec.get("uid") or "")
    lo = extract_unit_loadout(rec)
    base_npc = str(lo.get("base_npc") or rec.get("hero_npc") or rec.get("source_hero_npc") or "")
    rig_mdl = _norm_res_path(str(lo.get("rig_model") or ""))
    rig_mg = str(lo.get("material_group") or "").strip()
    rig_st = infer_econ_rig_style(rig_mdl, rig_mg)

    seen_defs: dict[str, tuple[str, bool]] = {}

    def _record_def(ds: str, st_val: str, is_worn: bool, *, overwrite: bool) -> None:
        prev = seen_defs.get(ds)
        if prev is None:
            seen_defs[ds] = (st_val, is_worn)
        elif overwrite:
            seen_defs[ds] = (st_val, prev[1] or is_worn)
        elif is_worn and not prev[1]:
            seen_defs[ds] = (prev[0], True)

    def _consider_lookup_def(cand_d: str, st_val: str, is_worn: bool = True) -> None:
        iv = items_vfx_map.get(cand_d)
        if not iv or str(iv.get("prefab") or "") == "default_item":
            return
        heroes = iv.get("heroes") or []
        if not heroes or base_npc in heroes:
            _record_def(cand_d, st_val, is_worn, overwrite=False)

    for it in lo.get("items") or []:
        d_int = int(it.get("def", 0) or 0)
        st_s = str(int(it.get("style", 0) or 0))
        mdl = _norm_res_path(str(it.get("model") or ""))
        if d_int > 0:
            ds = str(d_int)
            iv = items_vfx_map.get(ds) or visuals.item_meta.get(ds)
            # Equipped persona defaults can carry spell and status replacements, including Lich's gaze.
            if iv and (iv.get("prefab") != "default_item" or "_persona_" in str(iv.get("slot") or "")):
                _record_def(ds, st_s, bool(mdl), overwrite=True)
        elif mdl:
            for cand_d in mp_to_defs.get(mdl.lower(), ()):
                _consider_lookup_def(cand_d, rig_st, is_worn=True)

    if rig_mdl:
        rl = rig_mdl.lower()
        for cand_d in mp_to_defs.get(rl, ()):
            body_style = visuals.rig_style(cand_d, rig_mg, rig_st)
            _consider_lookup_def(cand_d, body_style, is_worn=True)
            if rig_mg and seen_defs.get(cand_d) == ("0", True):
                # Empty-model hero bases frequently store the visual choice only on the rig.
                seen_defs[cand_d] = (body_style, True)
        if "monkey_king.vmdl" in rl and rig_mg in ("1", "2", "3", "4") and "9050" in items_vfx_map:
            _record_def("9050", rig_st, True, overwrite=False)
        if rl == _WR_ARCANA_ZINOGRE:
            for cand_d in mp_to_defs.get(_WR_ARCANA_BASE, ()):
                _consider_lookup_def(cand_d, rig_st, is_worn=True)

    if base_npc == "npc_dota_hero_legion_commander" and "5810" in items_vfx_map:
        for it in lo.get("items") or []:
            mdl_l = str(it.get("model") or "").lower()
            if any(tok in mdl_l for tok in _LC_DUALWIELD_TOKENS):
                _record_def("5810", rig_st, True, overwrite=False)
                break

    def _sort_key(item: tuple[str, tuple[str, bool]]) -> tuple[int, int, int]:
        ds, (_st_val, is_worn) = item
        iv = items_vfx_map.get(ds) or visuals.item_meta.get(ds, {})
        rar = str(iv.get("rarity") or "").lower()
        slot = str(iv.get("slot") or "").lower()
        d_num = int(ds) if ds.isdigit() else 0
        if not is_worn:
            # Apply ability-effect-only (`model == ""`) items first (lower rarity -> higher rarity),
            # so worn 3D models (`is_worn == True`) always take precedence on shared ability slots.
            return (0, _RARITY_APPLY_ORDER.get(rar, -1), d_num)
        is_arcana_base = 0 if rar == "arcana" and slot in ("hero_base", "head", "body_head", "") else 1
        return (1, is_arcana_base, d_num)

    ordered = [(ds, st_val) for ds, (st_val, _is_worn) in sorted(seen_defs.items(), key=_sort_key)]
    return uid, base_npc, ordered


def _select_null_stub_vpk(pak: Any) -> str:
    for cand in NULL_STUB_VPK_CANDIDATES:
        if cand in pak:
            return cand
    raise RuntimeError(f"Could not find compiled 0-particle null stub in pak01_dir.vpk ({NULL_STUB_VPK_CANDIDATES})")


# These retail parents only group children around the original spell. Morphling
# also orients the burst before emission. Keep the original root and fold in
# those siblings so engine casts and scripted casts can use the same path.
_COMPOSED_PARENTS = {
    "particles/econ/items/brewmaster/brewmaster_offhand_elixir/brewmaster_thunder_clap_elixir.vpcf",
    "particles/econ/items/faceless_void/faceless_void_weapon_bfury/faceless_void_weapon_bfury_cleave.vpcf",
    "particles/econ/items/morphling/morphling_ethereal/morphling_adaptive_strike_ethereal.vpcf",
    "particles/econ/items/phantom_assassin/phantom_assassin_arcana_elder_smith/phantom_assassin_crit_arcana_swoop.vpcf",
    "particles/econ/items/phantom_assassin/phantom_assassin_arcana_elder_smith/phantom_assassin_crit_mechanical_arcana_swoop.vpcf",
}


def _compose_particle(base_path: str, original: bytes, parent: bytes) -> bytes:
    from patch_unit_hitboxes import _encode_typed_kv3_v4, _parse_rerl_with_ids, _serialize_rerl_with_ids

    base = parse_resource_container(original)
    outer = parse_resource_container(parent)["by_type"]
    guid, root = decode_typed_kv3(base["by_type"]["DATA"])
    _, wrapper = decode_typed_kv3(outer["DATA"])
    root_fields = dict(root.val)
    fields = dict(wrapper.val)
    wrapper_children = fields["m_Children"]
    if "m_Children" in root_fields:
        children = root_fields["m_Children"]
        merged = []
        for child in wrapper_children.val:
            if dict(child.val)["m_ChildRef"].val == base_path:
                merged.extend(children.val)
            else:
                merged.append(child)
        children.val = merged
    else:
        wrapper_children.val = [
            child for child in wrapper_children.val
            if dict(child.val)["m_ChildRef"].val != base_path
        ]
        root.val.append(("m_Children", wrapper_children))
    if "m_PreEmissionOperators" in fields:
        if "m_PreEmissionOperators" in root_fields:
            root_fields["m_PreEmissionOperators"].val.extend(fields["m_PreEmissionOperators"].val)
        else:
            root.val.append(("m_PreEmissionOperators", fields["m_PreEmissionOperators"]))
    refs = _parse_rerl_with_ids(outer["RERL"])
    del refs[base_path]
    refs.update(_parse_rerl_with_ids(base["by_type"]["RERL"]))
    blocks = {"RERL": _serialize_rerl_with_ids(refs), "DATA": _encode_typed_kv3_v4(root, guid)}
    return serialize_resource_container(base["resource_version"], [
        (b["type"], blocks.get(b["type"], b["data"])) for b in base["blocks"]
    ])


def resolve_commander_ability_pfx_plan(
    addon_dir: Path,
    pak: Any,
    commanders_rows: list[dict[str, Any]] | None = None,
    *,
    use_cache: bool = True,
) -> AbilityPfxPlan:
    """Resolve the complete cycle-free `CM*` + non-CM `HERO_SKIN_UNIT` boss ability `.vpcf_c` and `.vsnap_c` override plan."""
    units_dir = addon_dir / "data" / "units"
    cmds = commanders_rows if commanders_rows is not None else load_jsonl(units_dir / "commanders.jsonl")
    cmd_hero_npcs = {str(c.get("hero_npc") or "").strip() for c in cmds if c.get("hero_npc")}
    bosses_path = units_dir / "units_bosses.jsonl"
    boss_rows = [
        b
        for b in (load_jsonl(bosses_path) if bosses_path.is_file() else [])
        if b.get("unit_kind") == "HERO_SKIN_UNIT"
        and str(b.get("source_hero_npc") or (b.get("loadout") or {}).get("base_npc") or "").strip() not in cmd_hero_npcs
    ]
    pak_path = getattr(pak, "path", None)
    pak_key = (Path(pak_path).resolve(), Path(pak_path).stat().st_mtime_ns) if pak_path is not None else id(pak)
    # A style, effect-only item or persona can change without changing the displayed skin name.
    signature = tuple(
        (rec.get("uid"), rec.get("skip_ability_pfx_override"), json.dumps(extract_unit_loadout(rec), sort_keys=True))
        for rec in [*cmds, *boss_rows]
    )
    cache_key = (addon_dir.resolve(), pak_key, signature)
    if use_cache and cache_key in _PLAN_CACHE:
        return _PLAN_CACHE[cache_key]

    visuals = load_econ_visuals(pak)
    items_vfx_map, mp_to_defs, wearable_ambient_vpcfs = _load_econ_vfx_tables(units_dir)
    null_stub_vpk = _select_null_stub_vpk(pak)

    rerl_cache: dict[str, list[str]] = {}

    def get_rerl(vpcf_path: str) -> list[str]:
        key = _norm_res_path(vpcf_path).lower()
        cached = rerl_cache.get(key)
        if cached is None:
            vc = key + "_c"
            cached = parse_s2_rerl_vpcfs(pak[vc].read()) if vc in pak else []
            rerl_cache[key] = cached
        return cached

    plan = AbilityPfxPlan()
    ab_dir = addon_dir / "src/vscripts/units/abilities"
    script_scan_sources: list[Path] = sorted(ab_dir.glob("ot_overhaul_*.ts"))
    for extra_ts in ("ot_curated_innates.ts", "ot_olden_innates.ts"):
        ef = ab_dir / extra_ts
        if ef.is_file():
            script_scan_sources.append(ef)
    innate_toml = addon_dir / "data/balance/innate_assignments.toml"
    if innate_toml.is_file():
        script_scan_sources.append(innate_toml)

    for source in script_scan_sources:
        raw_text = source.read_text(encoding="utf-8")
        if source.suffix == ".ts":
            text = _strip_ts_comments_preserve_lines(raw_text)
        else:
            text = "\n".join(ln.split("#", 1)[0] for ln in raw_text.splitlines())
        for path in re.findall(r"particles/[a-zA-Z0-9_/.-]+\.vpcf", text):
            if path in SPELL_PLACEHOLDERS:
                continue
            alias_src = _VANILLA_ALIAS_TO_SRC.get(path.lower())
            has_asset = (
                (alias_src is not None and ((alias_src + "_c") in pak or (alias_src.lower() + "_c") in pak))
                or (path + "_c") in pak
                or (path.lower() + "_c") in pak
                or (addon_dir / "game" / (path + "_c")).is_file()
                or (path.startswith("particles/outworld_tavern/") and (addon_dir / "content" / path).is_file())
            )
            if not has_asset:
                raise RuntimeError(f"Missing overhaul/innate particle in pak01_dir.vpk ({source.name}): {path!r}")
            plan.script_particles.add(path)
        if source.suffix == ".ts":
            plan.script_models.update(
                path for path in re.findall(r"models/[a-zA-Z0-9_/.-]+\.vmdl", text) if path + "_c" in pak
            )

    unit_names = parse_kv1_nested(pak["scripts/npc/npc_units.txt"].read().decode("utf-8-sig"))["DOTAUnits"]
    # The default item on a retail summon is a separate rig's ambient, not a
    # hero wearable. A scripted prop needs its replacement just like the native unit.
    summon_particles = {
        row["modifier"]
        for unit in unit_names.values() if isinstance(unit, dict) and "wearable" in unit
        for row in visuals.modifiers.get(unit["wearable"], ())
        if row["type"] == "particle_create" and "modifier" in row
    }
    wearable_ambient_vpcfs.difference_update(summon_particles | plan.script_particles)
    summon_families: dict[str, str] = {}
    raw_vpcf_candidates: dict[str, tuple[str, str, str]] = {}

    # Native paths are shared. Mirror the commander's loadout, or the primary
    # boss for boss-only kits. A twin must not patch a subset of its sibling's skin.
    resolved_heroes: set[str] = set()
    for rec in [*cmds, *boss_rows]:
        if rec.get("skip_ability_pfx_override"):
            continue
        uid, base_npc, active_defs = _resolve_commander_active_defs(rec, items_vfx_map, mp_to_defs, visuals)
        if base_npc in resolved_heroes:
            continue
        resolved_heroes.add(base_npc)
        p_map, snap_map = _particle_choices(visuals, active_defs)
        if base_npc == "npc_dota_hero_lone_druid":
            # Spirit Link has a private replacement for an otherwise shared item effect.
            lifesteal = "particles/generic_gameplay/generic_lifesteal.vpcf"
            plan.script_remaps[f"{base_npc}|{lifesteal}"] = p_map.get(
                lifesteal, "particles/items2_fx/ot_vanilla_generic_lifesteal.vpcf"
            )
        arcana_level = visuals.arcana_level(active_defs)
        for ds, style in active_defs:
            for row in visuals.active(ds, "entity_model", style, arcana_level):
                unit = row.get("asset", "")
                if (
                    unit.startswith("npc_dota_")
                    and not unit.startswith("npc_dota_hero_")
                    and unit not in PROTECTED_VANILLA_SUMMON_UNITS
                    and row.get("modifier")
                ):
                    summon_families[unit] = row["modifier"]
            for row in visuals.active(ds, "hero_model_change", style, arcana_level):
                # True Form and other transformations target a model path, not a unit name.
                if row.get("asset") in plan.script_models and row.get("modifier"):
                    plan.summon_models[row["asset"]] = row["modifier"]

        # Explicit direct hero ability VFX overrides (e.g., Ringmaster Cogliacci)
        for raw_ap, raw_mp in HERO_DIRECT_VFX_OVERRIDES.get(base_npc, ()):
            ap = _norm_res_path(raw_ap)
            mp = _norm_econ_res_path(raw_mp)
            if (ap + "_c") not in pak or (mp + "_c") not in pak:
                raise RuntimeError(
                    f"Missing configured HERO_DIRECT_VFX_OVERRIDES .vpcf_c in pak01_dir.vpk for {uid} ({base_npc}): {ap!r} -> {mp!r}"
                )
            p_map.setdefault(ap, mp)

        filtered_p: dict[str, str] = {}
        for ap, mp in p_map.items():
            if SPELL_PLACEHOLDERS.get(ap) == base_npc and not _is_null_vpcf_target(mp):
                plan.script_remaps[ap] = mp
                continue
            if ap in wearable_ambient_vpcfs:
                continue
            if "_loadout" in ap.lower():
                continue
            ap_l = ap.lower()
            if any(ap_l.startswith(pfx) for pfx in EXCLUDED_VANILLA_VPCF_PREFIXES):
                continue
            mp_l = mp.lower()
            if any(bad in mp_l for bad in EXCLUDED_DEFECTIVE_ECON_VPCF_SUBSTRINGS):
                continue
            if not is_strict_hero_owned_vpcf(ap, base_npc):
                continue
            filtered_p[ap] = mp

        hero_remaps = plan.hero_vfx_remaps.setdefault(base_npc, {})
        for ap, mp in sorted(filtered_p.items()):
            if _is_null_vpcf_target(mp):
                plan.null_stub_overrides[ap] = AbilityPfxEntry(
                    vanilla_path=ap,
                    econ_vpk_path=null_stub_vpk,
                    uid=uid,
                    base_npc=base_npc,
                    kind="null_stub",
                )
                continue
            if (mp + "_c") not in pak:
                raise RuntimeError(
                    f"Missing configured .vpcf_c in pak01_dir.vpk for {uid} ({base_npc}): {ap!r} -> {mp + '_c'!r}"
                )
            hero_remaps[ap] = mp
            raw_vpcf_candidates[ap] = (mp, uid, base_npc)

        for sa, sm in sorted(snap_map.items()):
            plan.vsnap_overrides[sa] = AbilityPfxEntry(
                vanilla_path=sa,
                econ_vpk_path=sm + "_c",
                uid=uid,
                base_npc=base_npc,
                kind="vsnap",
            )

    # Retail names include numbered levels (wolf1, ward_1), while items target the whole family.
    if "npc_dota_hero_invoker" not in resolved_heroes:
        # Enigma borrows Infernus while Invoker has no roster entry.
        for row in visuals.active("7231", "entity_model", "0", 0):
            summon_families.setdefault(row["asset"], row["modifier"])
    for name in unit_names:
        family = name.rstrip("0123456789").removesuffix("_lane").rstrip("_")
        model = summon_families.get(name) or summon_families.get(family)
        if model:
            plan.summon_models[name] = model

    # Inject standalone donor ability VFX overrides (e.g. Dark Artistry Deafening Blast for `CM083`)
    for raw_ap, raw_mp, donor_uid, donor_npc in STANDALONE_ABILITY_VFX_OVERRIDES:
        if donor_npc in resolved_heroes:
            continue
        ap = _norm_res_path(raw_ap)
        mp = _norm_econ_res_path(raw_mp)
        if (ap + "_c") not in pak or (mp + "_c") not in pak:
            raise RuntimeError(
                f"Missing configured STANDALONE_ABILITY_VFX_OVERRIDES .vpcf_c in pak01_dir.vpk ({donor_uid}): {ap!r} -> {mp!r}"
            )
        plan.hero_vfx_remaps.setdefault(donor_npc, {})[ap] = mp
        raw_vpcf_candidates[ap] = (mp, donor_uid, donor_npc)

    # Inject VPK-verified Arcana / Immortal / Seasonal Pass overrides for C++ item particles
    for raw_ap, raw_mp in ITEM_VFX_OVERRIDES:
        ap = _norm_res_path(raw_ap)
        mp = _norm_econ_res_path(raw_mp)
        if (ap + "_c") not in pak or (mp + "_c") not in pak:
            raise RuntimeError(
                f"Missing configured ITEM_VFX_OVERRIDES .vpcf_c in pak01_dir.vpk: {ap!r} -> {mp!r}"
            )
        raw_vpcf_candidates[ap] = (mp, "ITEM_ECON", "item_econ")

    # Inject untouched vanilla `pak01_dir.vpk` aliases under managed `items2_fx/` for item runtime VFX
    for raw_alias, raw_src in VANILLA_ITEM_ALIAS_VPCFS:
        alias_ap = _norm_res_path(raw_alias)
        src_mp = _norm_res_path(raw_src)
        if (src_mp + "_c") not in pak:
            raise RuntimeError(
                f"Missing configured VANILLA_ITEM_ALIAS_VPCFS .vpcf_c in pak01_dir.vpk: {alias_ap!r} -> {src_mp!r}"
            )
        raw_vpcf_candidates[alias_ap] = (src_mp, "ITEM_VANILLA", "item_vanilla")

    # Native Ebb and Flow requests the renamed path, while the shipped
    # hero-effect controller still uses the ability's internal Swell name.
    raw_vpcf_candidates["particles/units/heroes/hero_morphling/morphling_ebb_and_flow_hero_effect.vpcf"] = (
        "particles/units/heroes/hero_morphling/morphling_swell_hero_effect.vpcf",
        "CM111",
        "npc_dota_hero_morphling",
    )

    # Guard 1: Reject any override that introduces a self-cycle or mutual cycle in the active RERL DAG
    accepted_by_lower: dict[str, AbilityPfxEntry] = {}

    def _would_introduce_cycle(ap_lower: str, mp_path: str) -> bool:
        visited: set[str] = set()
        stack = [r.lower() for r in get_rerl(mp_path)]
        while stack:
            cur_l = stack.pop()
            if cur_l == ap_lower:
                return True
            if cur_l in visited:
                continue
            visited.add(cur_l)
            acc = accepted_by_lower.get(cur_l)
            eff = acc.econ_vpk_path[:-2] if acc is not None else cur_l
            for nxt in get_rerl(eff):
                nxt_l = nxt.lower()
                if nxt_l == ap_lower:
                    return True
                if nxt_l not in visited:
                    stack.append(nxt_l)
        return False

    for ap, (mp, uid, base_npc) in sorted(raw_vpcf_candidates.items()):
        ap_l = ap.lower()
        composed = mp in _COMPOSED_PARENTS and ap in get_rerl(mp)
        if composed:
            rerl_cache[mp] = [ref for ref in get_rerl(mp) if ref != ap] + get_rerl(ap)
        if _would_introduce_cycle(ap_l, mp):
            plan.excluded_cycles.append((uid, base_npc, ap, mp))
            hero_map = plan.hero_vfx_remaps.get(base_npc)
            if hero_map is not None and hero_map.get(ap) == mp:
                del hero_map[ap]
            continue
        entry = AbilityPfxEntry(
            vanilla_path=ap,
            econ_vpk_path=mp + "_c",
            uid=uid,
            base_npc=base_npc,
            kind="vpcf_composed" if composed else "vpcf",
        )
        plan.vpcf_overrides[ap] = entry
        if composed:
            plan.hero_vfx_remaps.setdefault(base_npc, {})[ap] = ap
        accepted_by_lower[ap_l] = entry

    # Emit DIRECT_SPELL_PARTICLES ONLY for excluded_cycles, SPELL_PLACEHOLDERS,
    # null_stub_overrides, and hero-scoped private remaps (lone_druid|generic_lifesteal).
    # Normal non-cycle disk overrides must NOT be duplicated here: Lua addresses the
    # vanilla path so Source 2 loads the single already-precached disk override once.
    for _, _, base, replacement in plan.excluded_cycles:
        if base in plan.script_particles:
            plan.script_remaps[base] = replacement
    for base in plan.null_stub_overrides:
        if base in plan.script_particles:
            plan.script_remaps[base] = null_stub_vpk.removesuffix("_c")

    overhaul_rows = _load_overhaul_rows_for_pfx(addon_dir)
    script_sites = scan_script_particle_sites(addon_dir, overhaul_rows)
    non_oh_vpcfs = _collect_non_overhaul_vpcfs(addon_dir)
    validate_override_behavior_parity(plan, pak, addon_dir, script_sites, plan.traits_cache)
    validate_script_particle_lifecycles(plan, pak, addon_dir, script_sites, plan.traits_cache)
    validate_cross_hero_duplicate_and_item_shared_vfx(plan, script_sites, non_oh_vpcfs)
    plan.ability_extra_precache, plan.ability_extra_precache_map = collect_and_validate_ability_extra_precache(
        plan, script_sites, pak, addon_dir, overhaul_rows
    )

    active_cm_heroes = {
        entry.base_npc
        for entry in plan.vpcf_overrides.values()
        if entry.base_npc in cmd_hero_npcs
    }
    plan.commanders_with_overrides = len(active_cm_heroes)

    if use_cache:
        _PLAN_CACHE[cache_key] = plan
    return plan


def resolve_commander_ranged_projectiles(
    addon_dir: Path,
    pak: Any,
    hero_orig_proj: dict[str, str],
    commanders_rows: list[dict[str, Any]] | None = None,
) -> dict[str, str]:
    """Return `{hero_npc: remapped_econ_attack_vpcf}` for all ranged Commanders whose base attack is remapped."""
    plan = resolve_commander_ability_pfx_plan(addon_dir, pak, commanders_rows=commanders_rows)
    out: dict[str, str] = {}
    for hero_npc, orig_proj in sorted(hero_orig_proj.items()):
        norm_orig = _norm_res_path(orig_proj)
        if not norm_orig:
            continue
        remaps = plan.hero_vfx_remaps.get(hero_npc)
        if not remaps:
            continue
        mapped = remaps.get(norm_orig)
        if mapped and (mapped + "_c") in pak:
            out[hero_npc] = mapped
    return out


def _target_rel_posix(entry: AbilityPfxEntry) -> str:
    vp = _norm_res_path(entry.vanilla_path)
    if not vp.startswith("particles/"):
        raise ValueError(f"Expected particles/ asset path, got {vp!r}")
    rel = vp.removeprefix("particles/") + "_c"
    top = rel.split("/", 1)[0]
    if top not in MANAGED_PARTICLE_SUBDIRS:
        raise ValueError(f"Refusing to emit override outside managed subdirs {MANAGED_PARTICLE_SUBDIRS}: {rel!r}")
    return rel


def _prune_stale_managed_files(particles_dir: Path, keep_rel_paths: set[str]) -> int:
    pruned = 0
    for sub in MANAGED_PARTICLE_SUBDIRS:
        sub_dir = particles_dir / sub
        if not sub_dir.is_dir():
            continue
        for fp in sorted(sub_dir.rglob("*"), reverse=True):
            if fp.is_symlink() or fp.is_file():
                rel = fp.relative_to(particles_dir).as_posix()
                if rel == MANIFEST_REL_POSIX or rel in keep_rel_paths:
                    continue
                fp.unlink(missing_ok=True)
                pruned += 1
            elif fp.is_dir():
                try:
                    fp.rmdir()
                except OSError:
                    pass
    return pruned


def _prop_sequences(pak: Any, model: str) -> dict[str, str]:
    """prop_dynamic needs actual clip names. Ignore loadout, Scepter and injured variants."""
    data = parse_resource_container(pak[model + "_c"].read())["by_type"].get("ASEQ")
    clips: dict[str, str] = {}
    if data:
        for desc in decode_kv3_plain(data).get("m_localS1SeqDescArray", ()):
            activities = desc.get("m_activityArray", ())
            if len(activities) == 1 and desc.get("m_sName"):
                activity = activities[0].get("m_name", "").upper()
                if activity in ("ACT_DOTA_IDLE", "ACT_DOTA_SPAWN", "ACT_DOTA_RUN"):
                    clips.setdefault(activity.removeprefix("ACT_DOTA_").lower(), desc["m_sName"])
    return clips


def _emit_script_particle_paths(addon_dir: Path, plan: AbilityPfxPlan, pak: Any) -> None:
    # Some Immortal roots include the vanilla particle as a child. Keep the
    # child unmodified and let scripted casts address the new root directly.
    direct = {ap: mp for _, _, ap, mp in plan.excluded_cycles}
    roots = {
        "BREWMASTER_CLAP_FX": "hero_brewmaster/brewmaster_thunder_clap",
        "MORPHLING_STRIKE_FX": "hero_morphling/morphling_adaptive_strike",
    }
    lines = ["// Script effects selected from the current hero loadouts."]
    for symbol, stem in roots.items():
        base = f"particles/units/heroes/{stem}.vpcf"
        path = direct.get(base, base)
        lines.append(f'export const {symbol} = "{path}";')
    # Dipper's head effect embeds the original Enrage. It is intentionally
    # excluded from the global overlay, but its cub layers still need CP3.
    enrage_base = "particles/units/heroes/hero_ursa/ursa_enrage_buff.vpcf"
    enrage = direct.get(enrage_base) or plan.hero_vfx_remaps.get("npc_dota_hero_ursa", {}).get(enrage_base, "")
    lines.extend([
        f'export const URSA_CUB_ENRAGE = {json.dumps(enrage.endswith("/ursa_ti10_enrage_head.vpcf"))};',
        "export const SUMMON_MODELS: Readonly<Record<string, string | undefined>> = {",
    ])
    for name, model in sorted(plan.summon_models.items()):
        lines.append(f'    "{name}": "{model}",')
    lines.extend([
        "};",
        "export function summonModel(name: string, fallback: string): string {",
        "    return SUMMON_MODELS[name] ?? SUMMON_MODELS[fallback] ?? fallback;",
        "}",
        "interface PropSequences { idle?: string; spawn?: string; run?: string }",
        "export const PROP_SEQUENCES: Readonly<Record<string, PropSequences | undefined>> = {",
    ])
    for model in sorted(plan.script_models | set(plan.summon_models.values())):
        clips = _prop_sequences(pak, model)
        if clips:
            lines.append(f'    "{model}": {json.dumps(clips)},')
    lines.append("};")
    lines.append("export const DIRECT_SPELL_PARTICLES: Readonly<Record<string, string | undefined>> = {")
    for base, path in sorted(plan.script_remaps.items()):
        lines.append(f'    "{base}": "{path}",')
    lines.append("};")
    lines.append("export const ABILITY_EXTRA_PRECACHE_GEN: Readonly<Record<string, string | undefined>> = {")
    for key, unit_name in sorted(plan.ability_extra_precache_map.items()):
        lines.append(f'    "{key}": "{unit_name}",')
    lines.append("};")
    write_text_if_changed(addon_dir / "src/vscripts/data/cosmetic_vfx_generated.ts", "\n".join(lines) + "\n")


def emit_ability_pfx_overrides(
    addon_dir: Path,
    pak: Any | None = None,
    commanders_rows: list[dict[str, Any]] | None = None,
) -> AbilityPfxEmitStats:
    """Extract all verified `CM002..137` `.vpcf_c` + `.vsnap_c` overrides into `game/particles/` and prune stale files."""
    if pak is None:
        game_dir = locate_native_game_dir()
        pak = open_vpk(game_dir / "dota" / "pak01_dir.vpk")

    plan = resolve_commander_ability_pfx_plan(addon_dir, pak, commanders_rows=commanders_rows)
    _emit_script_particle_paths(addon_dir, plan, pak)
    particles_dir = addon_dir / "game" / "particles"
    manifest_path = particles_dir / MANIFEST_REL_POSIX

    prev_files: dict[str, dict[str, Any]] = {}
    if manifest_path.is_file():
        try:
            prev_raw = json.loads(manifest_path.read_text(encoding="utf-8"))
            if (
                isinstance(prev_raw, dict)
                and prev_raw.get("schema_version") == MANIFEST_SCHEMA_VERSION
                and isinstance(prev_raw.get("files"), dict)
            ):
                prev_files = prev_raw["files"]
        except (OSError, ValueError):
            prev_files = {}

    all_entries: list[AbilityPfxEntry] = [
        *plan.vpcf_overrides.values(),
        *plan.null_stub_overrides.values(),
        *plan.vsnap_overrides.values(),
    ]
    all_entries.sort(key=_target_rel_posix)

    vpk_blob_cache: dict[str, bytes] = {}

    def _read_vpk_blob(vpk_path: str) -> bytes:
        hit = vpk_blob_cache.get(vpk_path)
        if hit is None:
            hit = pak[vpk_path].read()
            vpk_blob_cache[vpk_path] = hit
        return hit

    manifest_files: dict[str, dict[str, Any]] = {}
    keep_rel_paths: set[str] = set()
    written_count = 0
    total_bytes = 0

    for entry in all_entries:
        rel_posix = _target_rel_posix(entry)
        keep_rel_paths.add(rel_posix)
        vpk_entry = pak.entries.get(entry.econ_vpk_path)
        size = vpk_entry.total_length if vpk_entry is not None else len(_read_vpk_blob(entry.econ_vpk_path))
        composed_data = None
        if entry.kind == "vpcf_composed":
            composed_data = _compose_particle(
                entry.vanilla_path, _read_vpk_blob(entry.vanilla_path + "_c"), _read_vpk_blob(entry.econ_vpk_path)
            )
            size = len(composed_data)
        vpk_crc = vpk_entry.crc32 if vpk_entry is not None else None
        total_bytes += size

        manifest_files[rel_posix] = {
            "src_vpk": entry.econ_vpk_path,
            "uid": entry.uid,
            "base_npc": entry.base_npc,
            "kind": entry.kind,
            "size": size,
            "vpk_crc": vpk_crc,
        }

        dst_path = particles_dir / rel_posix
        prev_meta = prev_files.get(rel_posix)
        if (
            composed_data is None
            and isinstance(prev_meta, dict)
            and prev_meta.get("src_vpk") == entry.econ_vpk_path
            and prev_meta.get("size") == size
            and prev_meta.get("vpk_crc") == vpk_crc
            and dst_path.is_file()
            and not dst_path.is_symlink()
            and dst_path.stat().st_size == size
        ):
            continue

        data = composed_data if composed_data is not None else _read_vpk_blob(entry.econ_vpk_path)
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        if dst_path.is_symlink():
            dst_path.unlink()
        dst_path.write_bytes(data)
        written_count += 1

    pruned_count = _prune_stale_managed_files(particles_dir, keep_rel_paths)

    manifest_obj = {
        "schema_version": MANIFEST_SCHEMA_VERSION,
        "commanders_with_overrides": plan.commanders_with_overrides,
        "counts": {
            "vpcf": len(plan.vpcf_overrides),
            "null_stub": len(plan.null_stub_overrides),
            "vsnap": len(plan.vsnap_overrides),
            "excluded_cycles": len(plan.excluded_cycles),
            "total_bytes": total_bytes,
        },
        "excluded_cycles": [
            {"uid": u, "base_npc": h, "vanilla": ap, "econ": mp}
            for u, h, ap, mp in sorted(plan.excluded_cycles)
        ],
        "files": manifest_files,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    write_text_if_changed(manifest_path, json.dumps(manifest_obj, indent=2, ensure_ascii=False) + "\n")

    return AbilityPfxEmitStats(
        commanders_with_overrides=plan.commanders_with_overrides,
        vpcf_count=len(plan.vpcf_overrides),
        null_stub_count=len(plan.null_stub_overrides),
        vsnap_count=len(plan.vsnap_overrides),
        excluded_cycles_count=len(plan.excluded_cycles),
        written_count=written_count,
        pruned_count=pruned_count,
        total_bytes=total_bytes,
    )


def main() -> None:
    addon_dir = REPO_ROOT / "addons" / "outworld_tavern"
    stats = emit_ability_pfx_overrides(addon_dir)
    print(
        f"[ability_pfx_overrides] cm={stats.commanders_with_overrides}, "
        f"vpcf={stats.vpcf_count}, null_stubs={stats.null_stub_count}, vsnap={stats.vsnap_count}, "
        f"cycles_excluded={stats.excluded_cycles_count}, "
        f"written={stats.written_count}, pruned={stats.pruned_count}, "
        f"total={stats.total_bytes / 1048576:.2f} MiB"
    )


if __name__ == "__main__":
    main()
