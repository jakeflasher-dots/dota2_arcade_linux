#!/usr/bin/env python3
"""Stamina Lab build-time validator, code generator, allowlisted helper sync, and VMAP orchestrator.

Reads authored data under `addons/stamina_lab/data/`, strictly validates every numeric bound,
cross-field invariant, analytical pacing constraint, media dependency, and localization rule
(raising explicit `ValueError`, never `assert`), then emits:
  - Allowlisted helpers (`src/vscripts/lib/{dota_ts_adapter,tstl-utils}.ts`, `src/vscripts/core/seeded_rng.ts`)
  - `src/vscripts/shared/display_types.ts` (client+server safe)
  - `src/vscripts/shared/tuning_generated.ts`
  - `src/panorama/generated/lab_ui_generated.ts`
  - `content/panorama/styles/custom_game/sl_fontsizes_generated.css`
  - `game/scripts/npc/npc_units_custom.txt` & `npc_abilities_custom.txt`
  - `game/resource/addon_schinese.txt` & `addon_english.txt`
  - `content/maps/stamina_lab.vmap` (+ arena materials & flow maps via `scripts/arena.py`)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import sys
import tomllib
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
ADDON_DIR = SCRIPTS_DIR.parent
REPO_ROOT = ADDON_DIR.parents[1]
MAPGEN_DIR = REPO_ROOT / "src" / "arcade_linux" / "mapgen"

if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

import arena as arena_builder
import fortress_carnival
import lair_highlands
import stages
import guard_badge
from perimeter import POND_DROP, pond_bounds
from arcade_linux.mapgen.hud_typography import parse_hud_fontsizes_kv
from arcade_linux.mapgen.home_sanctuary_vmap import write_text_if_changed

ZH_UNIT_NAME_RE = re.compile(r"^[\u4e00-\u9fff]{1,4}$")
PLACEHOLDER_RE = re.compile(r"\{([A-Za-z0-9_]+)\}")
FORBIDDEN_PANO_GLYPHS: frozenset[str] = frozenset({"\u2726", "\u21bb"})
TS_IMPORT_RE = re.compile(r"""(?:^|\n)\s*import\s+[^'"]*?from\s+["']([^"']+)["']""")
VPCF_LOCAL_MAT_RE = re.compile(r"""["'](materials[/\\]+stamina_lab[/\\]+[^"']+\.(?:vtex|vmat))["']""")
VPCF_CHILD_REF_RE = re.compile(r"""m_ChildRef\s*=\s*(?:resource:)?["'](particles[/\\]+stamina_lab[/\\]+[^"']+\.vpcf)["']""")
VPCF_DEAD_CREATE_SPHERE_RE = re.compile(r"""["']C_INIT_CreateWithinSphere["']""")
VPCF_BARE_ORBIT_RE = re.compile(r"""\bm_flParticlesPerOrbit\s*=\s*-?\d+(?:\.\d+)?\b""")
VPCF_DEAD_OVERRIDE_CP_RE = re.compile(r"""\bm_nOverrideCP\b""")
VPCF_ATTRACT_CLASS_RE = re.compile(r"""_class\s*=\s*["']C_OP_AttractToControlPoint["']""")
VPCF_CP_NUM_RE = re.compile(r"""\bm_nControlPointNumber\b""")
VPCF_SPRITE_RE = re.compile(r'_class\s*=\s*"C_OP_RenderSprites"')
VPCF_FIT_LIFE_RE = re.compile(r'\bm_nAnimationType\s*=\s*"ANIMATION_TYPE_FIT_LIFETIME"')
VPCF_LIFESPAN_RE = re.compile(r"\bm_flConstantLifespan\s*=\s*([^\s,}]+)")
VTEX_FILENAME_RE = re.compile(r'"m_fileName"\s+"string"\s+"([^"]+)"')
VSNDEVTS_KEY_RE = re.compile(r'^\s*"?(SL\.[A-Za-z0-9_.]+)"?\s*=\s*\{', re.MULTILINE)
VSNDEVTS_VSND_RE = re.compile(r'["\'](sounds/stamina_lab/[A-Za-z0-9_./-]+\.vsnd)["\']')
VPCF_MAX_PARTICLES_RE = re.compile(r"\bm_nMaxParticles\s*=\s*(\d+)")
VPCF_EMIT_COUNT_RE = re.compile(r"\bm_nParticlesToEmit\s*=\s*(?:\{[^}]*?m_flLiteralValue\s*=\s*([0-9.]+)|(\d+))", re.DOTALL)

EXPECTED_PARTICLE_KEYS: tuple[str, ...] = (
    "hit", "windup", "step", "read",
    "guard",
    "guard_repeat",
    "guard_reduced",
    "deflect",
    "deflect_repeat",
    "deflect_reduced",
    "cut",
    "clash_snap",
    "clash_snap_reduced",
    "rally",
    "rally_dim",
    "rally_reduced",
    "rally_cancel",
    "rally_soft",
    "rally_resolve",
    "break",
    "break_reduced",
    "exposed_badge",
    "victory",
    "reform",
    "spell_hit",
    "slow",
    "wound",
    "stun_overhead",
    "silence_overhead",
)

EXPECTED_SOUND_GROUPS: tuple[str, ...] = (
    "hit", "windup", "step", "read", "court",
    "guard",
    "deflect",
    "clash_tick",
    "rally_start",
    "rally_cancel",
    "rally_soft",
    "rally_resolve",
    "break",
    "finale",
    "reform",
    "voice_break",
    "spell_hit",
    "stun",
    "silence",
)

EXPECTED_PRESET_IDS: tuple[str, ...] = ("duel", "demo", "full", "clash", "fast", "calibration")
EXPECTED_TACTICAL_IDS: tuple[str, ...] = ("interrupt", "suppress", "spell_strike")
EXPECTED_DIAG_IDS: tuple[str, ...] = (
    "direct_magic",
    "tagged_physical",
    "dot_sequence",
    "grant_universal",
    "grant_physical",
    "grant_magical",
    "steal_stamina",
    "force_break",
)
EXPECTED_CAL_PROBE_IDS: tuple[str, ...] = (
    "rem_10",
    "exact_half",
    "drain_10",
    "drain_all",
    "magic_100",
    "scale_1_5",
    "mr_20",
    "mr_0",
    "armor_10",
    "armor_0",
    "phys_supplement",
    "cal_stun",
    "cal_silence",
)

ALLOWLISTED_HELPERS: tuple[str, ...] = (
    "lib/dota_ts_adapter.ts",
    "lib/tstl-utils.ts",
    "core/seeded_rng.ts",
)

SL_MODIFIER_NAMES: dict[str, str] = {
    "attackRecords": "modifier_sl_attack_records",
    "defense": "modifier_sl_defense",
    "staminaDisplay": "modifier_sl_stamina_display",
    "momentum": "modifier_sl_momentum",
    "deflectSlow": "modifier_sl_deflect_slow",
    "stun": "modifier_sl_stun",
    "silence": "modifier_sl_silence",
    "exposed": "modifier_sl_exposed",
    "recovery": "modifier_sl_recovery",
    "calibrationDefenses": "modifier_sl_calibration_defenses",
    "parkedInert": "modifier_sl_parked_inert",
}


# =============================================================================================
# 1. Strict Validation Primitives (explicit ValueError naming file, section, field, value, range)
# =============================================================================================
def _err(file_name: str, section: str, field: str, msg: str) -> ValueError:
    loc = f"{file_name} [{section}].{field}" if field else f"{file_name} [{section}]"
    return ValueError(f"{loc}: {msg}")


def _load_toml(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise ValueError(f"Missing required data file: {path}")
    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"{path.name}: malformed TOML — {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"{path.name}: root TOML document must be a table")
    return data


def _require_table(parent: dict[str, Any], key: str, file_name: str, section: str) -> dict[str, Any]:
    val = parent.get(key)
    if not isinstance(val, dict):
        raise _err(file_name, section, key, f"expected table, got {val!r}")
    return val


def _require_keys(tbl: dict[str, Any], expected: set[str], file_name: str, section: str) -> None:
    actual = set(tbl.keys())
    missing = sorted(expected - actual)
    unknown = sorted(actual - expected)
    if missing:
        raise _err(file_name, section, missing[0], f"missing required field(s): {missing}")
    if unknown:
        raise _err(file_name, section, unknown[0], f"unknown field(s) rejected: {unknown}")


def _req_int(tbl: dict[str, Any], key: str, lo: int, hi: int, file_name: str, section: str) -> int:
    val = tbl.get(key)
    if type(val) is not int:
        raise _err(file_name, section, key, f"expected int in [{lo}, {hi}], got {val!r} ({type(val).__name__})")
    if val < lo or val > hi:
        raise _err(file_name, section, key, f"value {val} outside permitted range [{lo}, {hi}]")
    return val


def _req_num(
    tbl: dict[str, Any],
    key: str,
    lo: float,
    hi: float,
    file_name: str,
    section: str,
    *,
    lo_strict: bool = False,
    hi_strict: bool = False,
) -> float:
    val = tbl.get(key)
    if type(val) not in (int, float):
        raise _err(file_name, section, key, f"expected finite number, got {val!r} ({type(val).__name__})")
    fval = float(val)
    if math.isnan(fval) or math.isinf(fval):
        raise _err(file_name, section, key, f"non-finite number {val!r} rejected")
    low_ok = fval > lo if lo_strict else fval >= lo
    high_ok = fval < hi if hi_strict else fval <= hi
    if not (low_ok and high_ok):
        lb = "(" if lo_strict else "["
        rb = ")" if hi_strict else "]"
        raise _err(file_name, section, key, f"value {fval} outside permitted range {lb}{lo}, {hi}{rb}")
    return fval


def _req_bool(tbl: dict[str, Any], key: str, file_name: str, section: str) -> bool:
    val = tbl.get(key)
    if type(val) is not bool:
        raise _err(file_name, section, key, f"expected boolean, got {val!r} ({type(val).__name__})")
    return val


def _req_str(
    tbl: dict[str, Any],
    key: str,
    file_name: str,
    section: str,
    *,
    nonempty: bool = True,
    allowed: set[str] | tuple[str, ...] | None = None,
) -> str:
    val = tbl.get(key)
    if type(val) is not str:
        raise _err(file_name, section, key, f"expected string, got {val!r}")
    if nonempty and not val.strip():
        raise _err(file_name, section, key, "must be a nonempty string")
    if allowed is not None and val not in allowed:
        raise _err(file_name, section, key, f"value {val!r} not in permitted set {sorted(allowed)}")
    return val


def _req_vec3(tbl: dict[str, Any], key: str, limit: float, file_name: str, section: str) -> list[float]:
    val = tbl.get(key)
    if not isinstance(val, list) or len(val) != 3:
        raise _err(file_name, section, key, f"expected 3-element coordinate list, got {val!r}")
    out: list[float] = []
    for idx, elem in enumerate(val):
        if type(elem) not in (int, float):
            raise _err(file_name, section, f"{key}[{idx}]", f"expected finite number, got {elem!r}")
        fe = float(elem)
        if math.isnan(fe) or math.isinf(fe) or abs(fe) >= limit:
            raise _err(file_name, section, f"{key}[{idx}]", f"value {fe} outside (-{limit}, +{limit})")
        out.append(fe)
    return out


def _fmt_num(val: float | int) -> str:
    if isinstance(val, int) or float(val).is_integer():
        return str(int(round(float(val))))
    return f"{float(val):.4f}".rstrip("0").rstrip(".")


# =============================================================================================
# 2. Data File Validators
# =============================================================================================
def validate_combat(raw: dict[str, Any]) -> dict[str, Any]:
    fn = "combat.toml"
    _require_keys(
        raw,
        {
            "meta",
            "units",
            "abilities",
            "attack_speed",
            "stamina",
            "recovery",
            "defense",
            "momentum",
            "clash",
            "pools",
            "tactical",
            "diagnostics",
            "rng",
        },
        fn,
        "root",
    )

    meta = _require_table(raw, "meta", fn, "root")
    _require_keys(meta, {"schema_version"}, fn, "meta")
    schema_version = _req_int(meta, "schema_version", 1, 1, fn, "meta")

    units = _require_table(raw, "units", fn, "root")
    _require_keys(
        units,
        {
            "base_hp",
            "base_hp_regen",
            "base_mana",
            "base_mana_regen",
            "base_armor",
            "base_magic_resistance_pct",
            "move_speed",
            "turn_rate",
            "base_attack_time",
            "attack_animation_point",
            "attack_acquisition_range",
            "melee_attack_range",
            "ranged_attack_range",
            "ranged_projectile_speed",
            "vision_range",
            "hull_name",
            "ring_radius",
            "health_bar_offset",
            "health_bar_style",
            "model_scale",
            "default_attack_damage",
            "min_attack_damage",
            "max_attack_damage",
            "commander",
            "enemy",
        },
        fn,
        "units",
    )
    base_hp = _req_int(units, "base_hp", 100, 1_000_000, fn, "units")
    base_hp_regen = _req_num(units, "base_hp_regen", 0.0, 1000.0, fn, "units")
    base_mana = _req_int(units, "base_mana", 0, 100_000, fn, "units")
    base_mana_regen = _req_num(units, "base_mana_regen", 0.0, 1000.0, fn, "units")
    base_armor = _req_num(units, "base_armor", -50.0, 100.0, fn, "units")
    base_mr = _req_num(units, "base_magic_resistance_pct", 0.0, 99.0, fn, "units")
    move_speed = _req_int(units, "move_speed", 100, 550, fn, "units")
    turn_rate = _req_num(units, "turn_rate", 0.1, 2.0, fn, "units")
    bat = _req_num(units, "base_attack_time", 0.2, 5.0, fn, "units")
    atk_pt = _req_num(units, "attack_animation_point", 0.05, 0.95, fn, "units")
    acq_range = _req_int(units, "attack_acquisition_range", 600, 4000, fn, "units")
    melee_range = _req_int(units, "melee_attack_range", 64, 400, fn, "units")
    ranged_range = _req_int(units, "ranged_attack_range", melee_range + 1, 1400, fn, "units")
    proj_speed = _req_int(units, "ranged_projectile_speed", move_speed + 1, 5000, fn, "units")
    vision_range = _req_int(units, "vision_range", 1200, 6000, fn, "units")
    hull_name = _req_str(
        units,
        "hull_name",
        fn,
        "units",
        allowed={"DOTA_HULL_SIZE_SMALL", "DOTA_HULL_SIZE_REGULAR", "DOTA_HULL_SIZE_HERO", "DOTA_HULL_SIZE_HUGE"},
    )
    ring_radius = _req_int(units, "ring_radius", 32, 160, fn, "units")
    hb_offset = _req_int(units, "health_bar_offset", 80, 400, fn, "units")
    hb_style = units["health_bar_style"]
    allowed_styles = (-1, 2, 3, 4, 5, 6, 7, 9, 10)
    if type(hb_style) is not int or hb_style not in allowed_styles:
        raise _err(fn, "units", "health_bar_style", f"expected integer from {allowed_styles}, got {hb_style!r}")
    model_scale = _req_num(units, "model_scale", 0.5, 3.0, fn, "units")
    min_dmg = _req_int(units, "min_attack_damage", 1, 10000, fn, "units")
    max_dmg = _req_int(units, "max_attack_damage", min_dmg, 10000, fn, "units")
    default_dmg = _req_int(units, "default_attack_damage", min_dmg, max_dmg, fn, "units")

    sides_out: dict[str, dict[str, str]] = {}
    seen_unit_ids: set[str] = set()
    for side in ("commander", "enemy"):
        stbl = _require_table(units, side, fn, "units")
        sec = f"units.{side}"
        _require_keys(
            stbl,
            {
                "display_name_zh",
                "display_name_en",
                "melee_unit_id",
                "ranged_unit_id",
                "melee_model",
                "ranged_model",
                "melee_sound_set",
                "ranged_sound_set",
                "ranged_projectile_model",
            },
            fn,
            sec,
        )
        zh_name = _req_str(stbl, "display_name_zh", fn, sec)
        if not ZH_UNIT_NAME_RE.fullmatch(zh_name):
            raise _err(fn, sec, "display_name_zh", f"must match 1..4 Simplified Chinese chars, got {zh_name!r}")
        en_name = _req_str(stbl, "display_name_en", fn, sec)
        m_id = _req_str(stbl, "melee_unit_id", fn, sec)
        r_id = _req_str(stbl, "ranged_unit_id", fn, sec)
        for uid_key, uid_val in (("melee_unit_id", m_id), ("ranged_unit_id", r_id)):
            if uid_val in seen_unit_ids:
                raise _err(fn, sec, uid_key, f"duplicate unit ID {uid_val!r}")
            seen_unit_ids.add(uid_val)
        m_mdl = _req_str(stbl, "melee_model", fn, sec)
        r_mdl = _req_str(stbl, "ranged_model", fn, sec)
        if not m_mdl.endswith(".vmdl"):
            raise _err(fn, sec, "melee_model", f"must end with .vmdl, got {m_mdl!r}")
        if not r_mdl.endswith(".vmdl"):
            raise _err(fn, sec, "ranged_model", f"must end with .vmdl, got {r_mdl!r}")
        proj_mdl = _req_str(stbl, "ranged_projectile_model", fn, sec)
        if not proj_mdl.endswith(".vpcf"):
            raise _err(fn, sec, "ranged_projectile_model", f"must end with .vpcf, got {proj_mdl!r}")
        sides_out[side] = {
            "displayNameZh": zh_name,
            "displayNameEn": en_name,
            "meleeUnitId": m_id,
            "rangedUnitId": r_id,
            "meleeModel": m_mdl,
            "rangedModel": r_mdl,
            "meleeSoundSet": _req_str(stbl, "melee_sound_set", fn, sec),
            "rangedSoundSet": _req_str(stbl, "ranged_sound_set", fn, sec),
            "rangedProjectileModel": proj_mdl,
        }

    abilities = _require_table(raw, "abilities", fn, "root")
    _require_keys(abilities, {"guard", "deflect", "scripted_damage", "control"}, fn, "abilities")
    ability_ids = {
        "guard": _req_str(abilities, "guard", fn, "abilities"),
        "deflect": _req_str(abilities, "deflect", fn, "abilities"),
        "scriptedDamage": _req_str(abilities, "scripted_damage", fn, "abilities"),
        "control": _req_str(abilities, "control", fn, "abilities"),
    }
    if len(set(ability_ids.values())) != len(ability_ids):
        raise _err(fn, "abilities", "", "ability IDs must be distinct")

    atk_spd = _require_table(raw, "attack_speed", fn, "root")
    _require_keys(
        atk_spd,
        {"engine_min_attack_speed", "min_total", "max_total", "step", "quick_choices"},
        fn,
        "attack_speed",
    )
    as_min = _req_int(atk_spd, "min_total", 20, 2000, fn, "attack_speed")
    as_engine_floor = _req_int(atk_spd, "engine_min_attack_speed", 20, as_min, fn, "attack_speed")
    as_max = _req_int(atk_spd, "max_total", as_min, 3000, fn, "attack_speed")
    as_step = _req_int(atk_spd, "step", 1, 500, fn, "attack_speed")
    if (as_max - as_min) % as_step != 0:
        raise _err(fn, "attack_speed", "step", f"(max_total - min_total)={as_max - as_min} must be divisible by step={as_step}")
    raw_quick = atk_spd.get("quick_choices")
    if not isinstance(raw_quick, list) or not raw_quick:
        raise _err(fn, "attack_speed", "quick_choices", "must be a nonempty integer list")
    quick_choices: list[int] = []
    for idx, qv in enumerate(raw_quick):
        if type(qv) is not int or qv < as_min or qv > as_max or (qv - as_min) % as_step != 0:
            raise _err(
                fn,
                "attack_speed",
                f"quick_choices[{idx}]",
                f"value {qv!r} must be an int in [{as_min}, {as_max}] aligned to step {as_step}",
            )
        if qv in quick_choices:
            raise _err(fn, "attack_speed", f"quick_choices[{idx}]", f"duplicate quick choice {qv}")
        quick_choices.append(qv)

    stam = _require_table(raw, "stamina", fn, "root")
    _require_keys(
        stam,
        {
            "base_capacity_pct",
            "capacity_pct_min",
            "capacity_pct_max",
            "capacity_pct_step",
            "absorb_share_pct",
            "bar_capacity_factors",
            "epsilon",
        },
        fn,
        "stamina",
    )
    cap_min = _req_int(stam, "capacity_pct_min", 1, 100, fn, "stamina")
    cap_max = _req_int(stam, "capacity_pct_max", cap_min, 100, fn, "stamina")
    cap_step = _req_int(stam, "capacity_pct_step", 1, 20, fn, "stamina")
    if (cap_max - cap_min) % cap_step != 0:
        raise _err(fn, "stamina", "capacity_pct_step", "range must be divisible by capacity_pct_step")
    base_cap_pct = _req_int(stam, "base_capacity_pct", cap_min, cap_max, fn, "stamina")
    absorb_pct = _req_num(stam, "absorb_share_pct", 0.0, 85.0, fn, "stamina", lo_strict=True)
    raw_factors = stam.get("bar_capacity_factors")
    if not isinstance(raw_factors, list) or len(raw_factors) != 4:
        raise _err(fn, "stamina", "bar_capacity_factors", "must contain exactly 4 strictly decreasing positive factors")
    factors: list[float] = []
    for idx, fv in enumerate(raw_factors):
        if type(fv) not in (int, float):
            raise _err(fn, "stamina", f"bar_capacity_factors[{idx}]", f"expected finite number, got {fv!r}")
        ff = float(fv)
        if math.isnan(ff) or math.isinf(ff) or ff <= 0.0 or ff > 1.0:
            raise _err(fn, "stamina", f"bar_capacity_factors[{idx}]", f"value {ff} must be in (0, 1]")
        if idx == 0 and abs(ff - 1.0) > 1e-9:
            raise _err(fn, "stamina", "bar_capacity_factors[0]", f"first capacity factor must be 1.0, got {ff}")
        if idx > 0 and ff >= factors[-1]:
            raise _err(
                fn,
                "stamina",
                f"bar_capacity_factors[{idx}]",
                f"factors must strictly decrease ({ff} >= {factors[-1]})",
            )
        factors.append(ff)
    epsilon = _req_num(stam, "epsilon", 0.0, 0.001, fn, "stamina", lo_strict=True)

    rec = _require_table(raw, "recovery", fn, "root")
    _require_keys(
        rec,
        {
            "threshold_pct",
            "window_sec",
            "gain_pct",
            "soft_interrupt_mult",
            "exposure_duration_sec", "exposure_bonus_pct",
            "hard_control_states",
            "soft_control_states",
        },
        fn,
        "recovery",
    )
    rec_thr = _req_num(rec, "threshold_pct", 0.0, 100.0, fn, "recovery", lo_strict=True, hi_strict=True)
    rec_win = _req_num(rec, "window_sec", 0.0, 30.0, fn, "recovery", lo_strict=True)
    rec_gain = _req_num(rec, "gain_pct", 0.0, 100.0, fn, "recovery")
    rec_soft_mult = _req_num(rec, "soft_interrupt_mult", 0.0, 1.0, fn, "recovery")
    exp_bonus = _req_num(rec, "exposure_bonus_pct", 0.0, 900.0, fn, "recovery")
    exp_dur = _req_num(rec, "exposure_duration_sec", 0.0, 60.0, fn, "recovery", lo_strict=True)
    hard_cc = rec.get("hard_control_states")
    soft_cc = rec.get("soft_control_states")
    if not isinstance(hard_cc, list) or not hard_cc or not all(isinstance(s, str) and s for s in hard_cc):
        raise _err(fn, "recovery", "hard_control_states", "must be a nonempty string list")
    if not isinstance(soft_cc, list) or not soft_cc or not all(isinstance(s, str) and s for s in soft_cc):
        raise _err(fn, "recovery", "soft_control_states", "must be a nonempty string list")
    if len(set(hard_cc)) != len(hard_cc) or len(set(soft_cc)) != len(soft_cc) or (set(hard_cc) & set(soft_cc)):
        raise _err(fn, "recovery", "hard_control_states", "hard and soft control states must be unique and disjoint")

    defense = _require_table(raw, "defense", fn, "root")
    _require_keys(
        defense,
        {
            "commander_total_chance_cap_pct",
            "enemy_total_chance_cap_pct",
            "commander_born_guard_pct",
            "commander_born_deflect_pct",
            "enemy_born_guard_pct",
            "enemy_born_deflect_pct",
            "guard_remaining_damage_pct",
            "guard_chip_pct",
            "guard_chip_cooldown_sec",
            "deflect_remaining_damage_pct",
            "deflect_slow_pct",
            "deflect_slow_duration_sec",
            "deflect_drain_pct",
            "deflect_drain_cooldown_sec",
        },
        fn,
        "defense",
    )
    cmd_cap = _req_int(defense, "commander_total_chance_cap_pct", 0, 100, fn, "defense")
    ene_cap = _req_int(defense, "enemy_total_chance_cap_pct", 0, 100, fn, "defense")
    cmd_bg = _req_int(defense, "commander_born_guard_pct", 0, 100, fn, "defense")
    cmd_bd = _req_int(defense, "commander_born_deflect_pct", 0, 100, fn, "defense")
    if cmd_bg + cmd_bd > cmd_cap:
        raise _err(fn, "defense", "commander_born_*", f"born total {cmd_bg + cmd_bd} exceeds cap {cmd_cap}")
    ene_bg = _req_int(defense, "enemy_born_guard_pct", 0, 100, fn, "defense")
    ene_bd = _req_int(defense, "enemy_born_deflect_pct", 0, 100, fn, "defense")
    if ene_bg + ene_bd > ene_cap:
        raise _err(fn, "defense", "enemy_born_*", f"born total {ene_bg + ene_bd} exceeds cap {ene_cap}")
    guard_rem_pct = _req_num(defense, "guard_remaining_damage_pct", 0.0, 100.0, fn, "defense")
    guard_chip_pct = _req_num(defense, "guard_chip_pct", 0.0, 100.0, fn, "defense")
    guard_chip_cd = _req_num(defense, "guard_chip_cooldown_sec", 0.0, 30.0, fn, "defense")
    deflect_rem_pct = _req_num(defense, "deflect_remaining_damage_pct", 0.0, 100.0, fn, "defense")
    slow_pct = _req_num(defense, "deflect_slow_pct", 0.0, 100.0, fn, "defense", hi_strict=True)
    slow_sec = _req_num(defense, "deflect_slow_duration_sec", 0.0, 30.0, fn, "defense")
    if slow_sec > 0 and as_min * (100.0 - slow_pct) < 100.0 * as_engine_floor:
        raise _err(fn, "defense", "deflect_slow_pct",
                   f"{slow_pct}% would reduce the minimum total attack speed {as_min} below the engine floor "
                   f"{as_engine_floor}. Lower the slow or raise attack_speed.min_total.")
    deflect_drain_pct = _req_num(defense, "deflect_drain_pct", 0.0, 100.0, fn, "defense")
    deflect_drain_cd = _req_num(defense, "deflect_drain_cooldown_sec", 0.0, 30.0, fn, "defense")

    mom = _require_table(raw, "momentum", fn, "root")
    _require_keys(
        mom,
        {"duration_sec", "max_stacks", "status_resist_pct_per_stack", "extra_stamina_erosion_pct_per_stack"},
        fn,
        "momentum",
    )
    mom_dur = _req_num(mom, "duration_sec", 0.0, 30.0, fn, "momentum", lo_strict=True)
    mom_max = _req_int(mom, "max_stacks", 0, 20, fn, "momentum")
    mom_sr = _req_num(mom, "status_resist_pct_per_stack", 0.0, 99.0, fn, "momentum")
    if mom_max * mom_sr >= 100.0:
        raise _err(
            fn,
            "momentum",
            "status_resist_pct_per_stack",
            f"max total status resistance {mom_max * mom_sr}% must be strictly below 100%",
        )
    mom_erode = _req_num(mom, "extra_stamina_erosion_pct_per_stack", 0.0, 100.0, fn, "momentum")

    clash = _require_table(raw, "clash", fn, "root")
    _require_keys(clash, {"window_sec"}, fn, "clash")
    clash_win = _req_num(clash, "window_sec", 0.0, 5.0, fn, "clash", lo_strict=True)

    pools = _require_table(raw, "pools", fn, "root")
    _require_keys(pools, {"max_live_records_per_side", "max_queued_action_groups"}, fn, "pools")
    max_rec = _req_int(pools, "max_live_records_per_side", 64, 1024, fn, "pools")
    max_q = _req_int(pools, "max_queued_action_groups", 64, 1024, fn, "pools")

    tac = _require_table(raw, "tactical", fn, "root")
    _require_keys(tac, {"shared_cooldown_sec", "stun_duration_sec", "silence_duration_sec", "spell_damage"}, fn, "tactical")
    tac_cd = _req_num(tac, "shared_cooldown_sec", 0.0, 120.0, fn, "tactical")
    tac_stun = _req_num(tac, "stun_duration_sec", 0.0, 15.0, fn, "tactical", lo_strict=True)
    tac_sil = _req_num(tac, "silence_duration_sec", 0.0, 15.0, fn, "tactical", lo_strict=True)
    tac_dmg = _req_int(tac, "spell_damage", 1, 10000, fn, "tactical")

    diag = _require_table(raw, "diagnostics", fn, "root")
    _require_keys(
        diag,
        {
            "direct_magic_damage",
            "tagged_physical_damage",
            "dot_pulse_damage",
            "dot_pulse_count",
            "dot_pulse_interval_sec",
            "on_hit_magic_damage",
            "shield_grant_pct",
            "shield_steal_pct",
            "scale_probe_damage",
            "scale_probe_multiplier",
            "magic_res_probe_pct",
            "armor_probe_value",
            "balance_rem_points",
            "balance_half_pct",
            "drain_small_points",
        },
        fn,
        "diagnostics",
    )
    diag_magic = _req_int(diag, "direct_magic_damage", 1, 10000, fn, "diagnostics")
    diag_phys = _req_int(diag, "tagged_physical_damage", 1, 10000, fn, "diagnostics")
    dot_dmg = _req_int(diag, "dot_pulse_damage", 1, 10000, fn, "diagnostics")
    dot_cnt = _req_int(diag, "dot_pulse_count", 1, 20, fn, "diagnostics")
    dot_int = _req_num(diag, "dot_pulse_interval_sec", 0.05, 10.0, fn, "diagnostics")
    on_hit_dmg = _req_int(diag, "on_hit_magic_damage", 1, 10000, fn, "diagnostics")
    grant_pct = _req_num(diag, "shield_grant_pct", 0.0, 100.0, fn, "diagnostics", lo_strict=True)
    steal_pct = _req_num(diag, "shield_steal_pct", 0.0, 100.0, fn, "diagnostics", lo_strict=True)
    scale_dmg = _req_int(diag, "scale_probe_damage", 1, 10000, fn, "diagnostics")
    scale_mult = _req_num(diag, "scale_probe_multiplier", 0.0, 10.0, fn, "diagnostics", lo_strict=True)
    mr_probe = _req_num(diag, "magic_res_probe_pct", 0.0, 99.0, fn, "diagnostics", lo_strict=True)
    armor_probe = _req_num(diag, "armor_probe_value", 0.0, 100.0, fn, "diagnostics", lo_strict=True)
    rem_pts = _req_int(diag, "balance_rem_points", 1, 1000, fn, "diagnostics")
    half_pct = _req_num(diag, "balance_half_pct", 0.0, 100.0, fn, "diagnostics", lo_strict=True, hi_strict=True)
    drain_small = _req_int(diag, "drain_small_points", 1, 10000, fn, "diagnostics")

    rng = _require_table(raw, "rng", fn, "root")
    _require_keys(rng, {"default_seed", "min_seed", "max_seed", "commander_stream_salt", "enemy_stream_salt"}, fn, "rng")
    min_seed = _req_int(rng, "min_seed", 1, 2147483645, fn, "rng")
    max_seed = _req_int(rng, "max_seed", min_seed + 1, 2147483646, fn, "rng")
    def_seed = _req_int(rng, "default_seed", min_seed, max_seed, fn, "rng")
    cmd_salt = _req_int(rng, "commander_stream_salt", 1, 2147483646, fn, "rng")
    ene_salt = _req_int(rng, "enemy_stream_salt", 1, 2147483646, fn, "rng")
    if cmd_salt == ene_salt:
        raise _err(fn, "rng", "enemy_stream_salt", "commander and enemy RNG salts must be distinct")

    return {
        "schemaVersion": schema_version,
        "units": {
            "baseHp": base_hp,
            "baseHpRegen": base_hp_regen,
            "baseMana": base_mana,
            "baseManaRegen": base_mana_regen,
            "baseArmor": base_armor,
            "baseMagicResistancePct": base_mr,
            "moveSpeed": move_speed,
            "turnRate": turn_rate,
            "baseAttackTime": bat,
            "attackAnimationPoint": atk_pt,
            "attackAcquisitionRange": acq_range,
            "meleeAttackRange": melee_range,
            "rangedAttackRange": ranged_range,
            "rangedProjectileSpeed": proj_speed,
            "visionRange": vision_range,
            "hullName": hull_name,
            "ringRadius": ring_radius,
            "healthBarOffset": hb_offset,
            "healthBarStyle": hb_style,
            "modelScale": model_scale,
            "defaultAttackDamage": default_dmg,
            "minAttackDamage": min_dmg,
            "maxAttackDamage": max_dmg,
            "commander": sides_out["commander"],
            "enemy": sides_out["enemy"],
        },
        "abilities": ability_ids,
        "attackSpeed": {
            "engineFloor": as_engine_floor,
            "minTotal": as_min,
            "maxTotal": as_max,
            "step": as_step,
            "quickChoices": quick_choices,
        },
        "stamina": {
            "baseCapacityPct": base_cap_pct,
            "capacityPctMin": cap_min,
            "capacityPctMax": cap_max,
            "capacityPctStep": cap_step,
            "absorbSharePct": absorb_pct,
            "barCapacityFactors": factors,
            "barCount": len(factors),
            "epsilon": epsilon,
        },
        "recovery": {
            "thresholdPct": rec_thr,
            "windowSec": rec_win,
            "gainPct": rec_gain,
            "softInterruptMult": rec_soft_mult,
            "softGainPct": round(rec_gain * rec_soft_mult, 6),
            "exposureDurationSec": exp_dur,
            "exposureBonusPct": exp_bonus,
            "exposureDamageMultiplier": 1.0 + exp_bonus / 100.0,
            "hardControlStates": list(hard_cc),
            "softControlStates": list(soft_cc),
        },
        "defense": {
            "commanderTotalChanceCapPct": cmd_cap,
            "enemyTotalChanceCapPct": ene_cap,
            "commanderBorn": {"guardPct": cmd_bg, "deflectPct": cmd_bd},
            "enemyBorn": {"guardPct": ene_bg, "deflectPct": ene_bd},
            "guardRemainingDamagePct": guard_rem_pct,
            "guardModifierDeltaPct": -(100.0 - guard_rem_pct),
            "guardChipPct": guard_chip_pct,
            "guardChipCooldownSec": guard_chip_cd,
            "deflectRemainingDamagePct": deflect_rem_pct,
            "deflectModifierDeltaPct": -(100.0 - deflect_rem_pct),
            "deflectSlowDurationSec": slow_sec,
            "deflectSlowPct": slow_pct,
            "deflectSpeedMultiplier": (100.0 - slow_pct) / 100.0,
            "deflectDrainPct": deflect_drain_pct,
            "deflectDrainCooldownSec": deflect_drain_cd,
        },
        "momentum": {
            "durationSec": mom_dur,
            "maxStacks": mom_max,
            "statusResistPctPerStack": mom_sr,
            "extraStaminaErosionPctPerStack": mom_erode,
        },
        "clash": {
            "windowSec": clash_win,
        },
        "pools": {
            "maxLiveRecordsPerSide": max_rec,
            "maxQueuedActionGroups": max_q,
        },
        "tactical": {
            "sharedCooldownSec": tac_cd,
            "stunDurationSec": tac_stun,
            "silenceDurationSec": tac_sil,
            "spellDamage": tac_dmg,
        },
        "diagnostics": {
            "directMagicDamage": diag_magic,
            "taggedPhysicalDamage": diag_phys,
            "dotPulseDamage": dot_dmg,
            "dotPulseCount": dot_cnt,
            "dotPulseIntervalSec": dot_int,
            "onHitMagicDamage": on_hit_dmg,
            "shieldGrantPct": grant_pct,
            "shieldStealPct": steal_pct,
            "scaleProbeDamage": scale_dmg,
            "scaleProbeMultiplier": scale_mult,
            "magicResProbePct": mr_probe,
            "armorProbeValue": armor_probe,
            "balanceRemPoints": rem_pts,
            "balanceHalfPct": half_pct,
            "drainSmallPoints": drain_small,
        },
        "rng": {
            "defaultSeed": def_seed,
            "minSeed": min_seed,
            "maxSeed": max_seed,
            "commanderStreamSalt": cmd_salt,
            "enemyStreamSalt": ene_salt,
        },
    }


def validate_arena(raw: dict[str, Any], combat: dict[str, Any]) -> dict[str, Any]:
    fn = "arena.toml"
    _require_keys(
        raw,
        {"map", "court", "anchors", "holding", "ownership", "camera", "lanterns", "lighting", "materials"},
        fn,
        "root",
    )

    m = _require_table(raw, "map", fn, "root")
    _require_keys(m, {"name", "grid_limit", "floor_z", "slab_thickness"}, fn, "map")
    map_name = _req_str(m, "name", fn, "map", allowed={"stamina_lab"})
    grid_limit = _req_int(m, "grid_limit", 2048, 16384, fn, "map")
    floor_z = _req_int(m, "floor_z", 64, 512, fn, "map")
    slab_t = _req_int(m, "slab_thickness", 16, 256, fn, "map")

    c = _require_table(raw, "court", fn, "root")
    _require_keys(
        c,
        {
            "width",
            "height",
            "perimeter_curb_width",
            "perimeter_curb_rise",
            "perimeter_step_width",
            "perimeter_step_drop",
            "clip_wall_thickness",
            "clip_wall_height",
        },
        fn,
        "court",
    )
    width = _req_int(c, "width", 1024, 4096, fn, "court")
    height = _req_int(c, "height", 1024, 4096, fn, "court")
    curb_w = _req_int(c, "perimeter_curb_width", 32, 256, fn, "court")
    _req_int(c, "perimeter_curb_rise", 2, 32, fn, "court")
    step_w = _req_int(c, "perimeter_step_width", 64, 384, fn, "court")
    step_drop = _req_int(c, "perimeter_step_drop", 4, 64, fn, "court")
    clip_t = _req_int(c, "clip_wall_thickness", 32, 256, fn, "court")
    _req_int(c, "clip_wall_height", 256, 1024, fn, "court")
    hx = width / 2.0
    hy = height / 2.0
    anc = _require_table(raw, "anchors", fn, "root")
    _require_keys(anc, {"min_anchor_separation", "west", "east", "camera_mid"}, fn, "anchors")
    min_sep = _req_int(anc, "min_anchor_separation", 64, 512, fn, "anchors")
    west = _req_vec3(anc, "west", grid_limit, fn, "anchors")
    east = _req_vec3(anc, "east", grid_limit, fn, "anchors")
    cam_mid = _req_vec3(anc, "camera_mid", grid_limit, fn, "anchors")
    for name, pt in (("west", west), ("east", east), ("camera_mid", cam_mid)):
        if abs(pt[0]) > hx - 64.0 or abs(pt[1]) > hy - 64.0 or abs(pt[2] - floor_z) > 1e-6:
            raise _err(
                fn,
                "anchors",
                name,
                f"anchor {pt} must lie inside walkable court [{-hx + 64}, {hx - 64}] x [{-hy + 64}, {hy - 64}] at z={floor_z}",
            )
    court_pts = [("west", west), ("east", east), ("camera_mid", cam_mid)]
    for i in range(len(court_pts)):
        for j in range(i + 1, len(court_pts)):
            n1, p1 = court_pts[i]
            n2, p2 = court_pts[j]
            dist = math.hypot(p1[0] - p2[0], p1[1] - p2[1])
            if dist < min_sep:
                raise _err(fn, "anchors", f"{n1}/{n2}", f"anchor separation {dist:.1f} < min_anchor_separation {min_sep}")
    initial_span = math.hypot(east[0] - west[0], east[1] - west[1])
    if initial_span > combat["units"]["rangedAttackRange"]:
        raise _err(
            fn,
            "anchors",
            "west/east",
            f"opening separation {initial_span:.1f} exceeds ranged_attack_range {combat['units']['rangedAttackRange']}",
        )

    hold = _require_table(raw, "holding", fn, "root")
    _require_keys(
        hold,
        {"center", "width", "height", "hold_hero", "hold_cmd_m", "hold_cmd_r", "hold_ene_m", "hold_ene_r"},
        fn,
        "holding",
    )
    h_ctr = _req_vec3(hold, "center", grid_limit, fn, "holding")
    h_w = _req_int(hold, "width", 512, 2048, fn, "holding")
    h_h = _req_int(hold, "height", 256, 1024, fn, "holding")
    court_outer_y = hy + curb_w + step_w + clip_t
    hold_min_y = h_ctr[1] - h_h / 2.0 - clip_t
    if hold_min_y <= court_outer_y:
        raise _err(fn, "holding", "center", f"holding area (min_y={hold_min_y}) overlaps court perimeter (max_y={court_outer_y})")
    _, _, north = pond_bounds(c)
    if h_ctr[2] >= floor_z - step_drop - POND_DROP:
        raise _err(fn, "holding", "center", "holding floor must be below the pond surface")
    if abs(h_ctr[0]) + h_w / 2 > hx or h_ctr[1] + h_h / 2 > north:
        raise _err(fn, "holding", "center", "holding floor must fit beneath the north pond")
    if h_ctr[1] - h_h / 2 <= max(hx, hy):
        raise _err(fn, "holding", "center", "holding floor must lie beyond the court minimap")
    hold_anchors: dict[str, list[float]] = {}
    for hk in ("hold_hero", "hold_cmd_m", "hold_cmd_r", "hold_ene_m", "hold_ene_r"):
        hp = _req_vec3(hold, hk, grid_limit, fn, "holding")
        if (
            abs(hp[0] - h_ctr[0]) > h_w / 2.0 - 48.0
            or abs(hp[1] - h_ctr[1]) > h_h / 2.0 - 48.0
            or abs(hp[2] - h_ctr[2]) > 1e-6
        ):
            raise _err(fn, "holding", hk, f"holding anchor {hp} outside holding pad bounds")
        hold_anchors[hk] = hp
    h_items = list(hold_anchors.items())
    for i in range(len(h_items)):
        for j in range(i + 1, len(h_items)):
            n1, p1 = h_items[i]
            n2, p2 = h_items[j]
            dist = math.hypot(p1[0] - p2[0], p1[1] - p2[1])
            if dist < 64.0:
                raise _err(fn, "holding", f"{n1}/{n2}", f"holding anchors overlap (distance {dist:.1f} < 64)")

    own = _require_table(raw, "ownership", fn, "root")
    _require_keys(own, {"hero_npc"}, fn, "ownership")
    owner_hero = _req_str(own, "hero_npc", fn, "ownership")
    if not owner_hero.startswith("npc_dota_hero_"):
        raise _err(fn, "ownership", "hero_npc", f"must be a stock npc_dota_hero_* name, got {owner_hero!r}")

    cam = _require_table(raw, "camera", fn, "root")
    _require_keys(cam, {"distance_override", "opening_pan_sec"}, fn, "camera")
    cam_dist = _req_int(cam, "distance_override", -1, -1, fn, "camera")

    lant = _require_table(raw, "lanterns", fn, "root")
    _require_keys(lant, {"positions"}, fn, "lanterns")
    l_pos = lant.get("positions")
    if not isinstance(l_pos, list) or not 1 <= len(l_pos) <= 8:
        raise _err(fn, "lanterns", "positions", "expected 1 to 8 lantern positions on the curb")
    for idx, pos in enumerate(l_pos):
        if not isinstance(pos, list) or len(pos) != 3 or not all(type(x) in (int, float) for x in pos):
            raise _err(fn, "lanterns", f"positions[{idx}]", f"expected 3-element coordinate list, got {pos!r}")
        lx, ly, lz = float(pos[0]), float(pos[1]), float(pos[2])
        if not (44 <= max(abs(lx) - hx, abs(ly) - hy) <= curb_w) or lz != floor_z:
            raise _err(fn, "lanterns", f"positions[{idx}]", f"lantern {pos} must stand on the curb at least 44 units outside the court")
        if any(math.hypot(lx - px, ly - py) < 88 for px, py, _ in l_pos[:idx]):
            raise _err(fn, "lanterns", f"positions[{idx}]", "adjacent lantern roofs need 88 units of clearance")
        if max(abs(lx), abs(ly), abs(lz)) >= grid_limit:
            raise _err(fn, "lanterns", f"positions[{idx}]", f"lantern {pos} exceeds ±{grid_limit}")

    light = _require_table(raw, "lighting", fn, "root")
    _require_keys(
        light,
        {
            "global_angles",
            "global_color",
            "global_lightscale",
            "ambient_color_1",
            "ambient_scale_1",
            "ambient_color_2",
            "ambient_scale_2",
            "specular_color",
            "specular_power",
            "mist_color", "mist_start", "mist_end", "mist_opacity",
            "fow_darkness",
        },
        fn,
        "lighting",
    )
    _req_vec3(light, "global_angles", 361.0, fn, "lighting")
    _req_str(light, "global_color", fn, "lighting")
    _req_num(light, "global_lightscale", 0.1, 10.0, fn, "lighting")
    _req_str(light, "ambient_color_1", fn, "lighting")
    _req_num(light, "ambient_scale_1", 0.0, 10.0, fn, "lighting")
    _req_str(light, "ambient_color_2", fn, "lighting")
    _req_num(light, "ambient_scale_2", 0.0, 10.0, fn, "lighting")
    _req_str(light, "specular_color", fn, "lighting")
    _req_num(light, "specular_power", 1.0, 128.0, fn, "lighting")
    mist = _req_str(light, "mist_color", fn, "lighting").split()
    if len(mist) != 3 or any(not v.isdecimal() or int(v) > 255 for v in mist):
        raise _err(fn, "lighting", "mist_color", "expected three RGB components in [0, 255]")
    start = _req_num(light, "mist_start", 1200, grid_limit, fn, "lighting")
    if _req_num(light, "mist_end", 1200, grid_limit, fn, "lighting") <= start:
        raise _err(fn, "lighting", "mist_end", "must be greater than mist_start in world units")
    _req_num(light, "mist_opacity", 0, 1, fn, "lighting")
    _req_num(light, "fow_darkness", 0.0, 5.0, fn, "lighting")

    mats = _require_table(raw, "materials", fn, "root")
    _require_keys(mats, {"skybox", "clip", "mountain", "floor", "trim", "roof", "craft", "pond",
                         "brass", "stone", "lantern"}, fn, "materials")
    for mk in mats:
        mv = _req_str(mats, mk, fn, "materials")
        if not mv.endswith(".vmat"):
            raise _err(fn, "materials", mk, f"must end with .vmat, got {mv!r}")

    # Size the live attack record pool for native ranged attacks across the court.
    court_diagonal = math.hypot(width, height)
    max_nominal_rate = combat["attackSpeed"]["maxTotal"] / (100.0 * combat["units"]["baseAttackTime"])
    max_flight_sec = (
        court_diagonal / combat["units"]["rangedProjectileSpeed"]
        + combat["units"]["attackAnimationPoint"]
    )
    required_pool = max(64, math.ceil(max_nominal_rate * max_flight_sec) + 8)
    if combat["pools"]["maxLiveRecordsPerSide"] < required_pool:
        raise _err(
            "combat.toml",
            "pools",
            "max_live_records_per_side",
            f"pool {combat['pools']['maxLiveRecordsPerSide']} is below required concurrent flight margin {required_pool} "
            f"(max_rate={max_nominal_rate:.2f}/s, max_flight={max_flight_sec:.2f}s)",
        )

    return {
        "mapName": map_name,
        "gridLimit": grid_limit,
        "floorZ": floor_z,
        "slabThickness": slab_t,
        "court": {
            "width": width,
            "height": height,
            "minX": -hx,
            "maxX": hx,
            "minY": -hy,
            "maxY": hy,
            "diagonal": round(court_diagonal, 3),
        },
        "anchors": {
            "west": {"name": "sl_west", "pos": west},
            "east": {"name": "sl_east", "pos": east},
            "cameraMid": {"name": "sl_camera_mid", "pos": cam_mid},
            "holdHero": {"name": "sl_hold_hero", "pos": hold_anchors["hold_hero"]},
            "holdCommanderMelee": {"name": "sl_hold_cmd_m", "pos": hold_anchors["hold_cmd_m"]},
            "holdCommanderRanged": {"name": "sl_hold_cmd_r", "pos": hold_anchors["hold_cmd_r"]},
            "holdEnemyMelee": {"name": "sl_hold_ene_m", "pos": hold_anchors["hold_ene_m"]},
            "holdEnemyRanged": {"name": "sl_hold_ene_r", "pos": hold_anchors["hold_ene_r"]},
        },
        "ownershipHero": owner_hero,
        "cameraDistanceOverride": cam_dist,
        "openingPanSec": _req_num(cam, "opening_pan_sec", 0, 3, fn, "camera"),
    }


# Primary impacts and the separate sustained bleeding sheet have independent budgets.
IMPACT_FRAME_COUNTS = {"guard": 64, "deflect": 128, "cut": 128, "clash": 128, "bleed": 128}


def _validate_impact_sequence(path: Path, lifespan: float) -> None:
    """Check only the authored manifest and file names. Source 2 handles the PNGs."""
    rows = [line.split() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
    if rows[:2] != [["sequence", "0"], ["clamp-extendlastframe"]]:
        raise ValueError(f"{path}: expected 'sequence 0' followed by 'clamp-extendlastframe'")
    frames = rows[2:]
    count = IMPACT_FRAME_COUNTS[path.stem]
    if len(frames) != count:
        raise ValueError(f"{path}: expected {count} frames, got {len(frames)}")
    interval = None
    total = 0.0
    for i, row in enumerate(frames):
        filename = f"{path.stem}_{i:02d}.png"
        if len(row) != 3 or row[:2] != ["frame", filename]:
            raise ValueError(f"{path}: expected 'frame {filename} <seconds>', got {row!r}")
        if not (path.parent / filename).is_file():
            raise ValueError(f"{path}: missing frame {filename}")
        try:
            seconds = float(row[2])
        except ValueError as exc:
            raise ValueError(f"{path}: invalid duration {row[2]!r} for {filename}") from exc
        if not math.isfinite(seconds) or seconds <= 0:
            raise ValueError(f"{path}: {filename} needs a positive, finite duration, got {row[2]!r}")
        if interval is not None and seconds != interval:
            raise ValueError(f"{path}: {filename} must use the same {interval}s interval as frame 00")
        interval = seconds
        total += seconds
    if not math.isclose(total, lifespan, abs_tol=1e-7):
        raise ValueError(f"{path}: total {total:g}s differs from full particle lifespan {lifespan:g}s")


def _validate_media_assets(presentation: dict[str, Any], allow_missing_media: bool) -> list[str]:
    """Validate `.vpcf` particle graphs, texture dependencies, and `.vsndevts` sound bank."""
    content_dir = ADDON_DIR / "content"
    game_dir = ADDON_DIR / "game"
    required_materials: set[str] = set()

    # Never allow raw `.ogg` or `.zip` under `content/sounds` or `game/sounds`.
    for base in (content_dir / "sounds", game_dir / "sounds"):
        if base.is_dir():
            for bad in sorted(base.rglob("*")):
                if bad.is_file() and bad.suffix.lower() in (".ogg", ".zip"):
                    raise ValueError(f"Forbidden raw sound archive/OGG file under runtime sounds/: {bad}")

    sustained_set = set(presentation["sustainedKeys"])
    max_clash_sprites = int(presentation["budgets"]["maxClashSprites"])

    def _iter_vpcf_class_blocks(txt: str, class_re: re.Pattern[str]) -> list[str]:
        blocks: list[str] = []
        for match in class_re.finditer(txt):
            start = txt.rfind("{", 0, match.start())
            if start < 0:
                continue
            depth = 0
            end = -1
            for i in range(start, len(txt)):
                ch = txt[i]
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        end = i + 1
                        break
            if end > start:
                blocks.append(txt[start:end])
        return blocks

    def _validate_vpcf_schema(rel_vpcf: str, txt: str) -> None:
        if VPCF_DEAD_CREATE_SPHERE_RE.search(txt):
            raise ValueError(
                f"{rel_vpcf}: dead vpcf66 initializer 'C_INIT_CreateWithinSphere' rejected; "
                "use 'C_INIT_CreateWithinSphereTransform'"
            )
        if VPCF_BARE_ORBIT_RE.search(txt):
            raise ValueError(
                f"{rel_vpcf}: bare numeric m_flParticlesPerOrbit rejected in vpcf66; "
                'wrap in { m_nType = "PF_TYPE_LITERAL" m_flLiteralValue = ... }'
            )
        if VPCF_DEAD_OVERRIDE_CP_RE.search(txt):
            raise ValueError(
                f"{rel_vpcf}: invalid particles.dll field 'm_nOverrideCP' rejected in vpcf66"
            )
        for attract_blk in _iter_vpcf_class_blocks(txt, VPCF_ATTRACT_CLASS_RE):
            if VPCF_CP_NUM_RE.search(attract_blk):
                raise ValueError(
                    f"{rel_vpcf}: dead vpcf66 field 'm_nControlPointNumber' inside C_OP_AttractToControlPoint; "
                    "use m_TransformInput = { m_nControlPoint = N m_bUseOrientation = false }"
                )

    def _validate_vpcf_graph(
        rel_vpcf: str, *, is_sustained: bool, is_clash: bool, stack: list[str], root_key: str = "",
    ) -> None:
        if rel_vpcf in stack:
            raise ValueError(f"{rel_vpcf}: cyclic particle child reference ({' -> '.join([*stack, rel_vpcf])})")
        vpcf_path = content_dir / rel_vpcf
        if not vpcf_path.is_file():
            if allow_missing_media:
                return
            raise ValueError(f"Missing authored particle file {vpcf_path} (chain: {' -> '.join([*stack, rel_vpcf])})")
        txt = vpcf_path.read_text(encoding="utf-8", errors="replace")
        _validate_vpcf_schema(rel_vpcf, txt)

        # Repeats play the same frames in less time. Only the full root sets the sheet duration.
        sheet = root_key.removesuffix("_repeat").removesuffix("_snap")
        if root_key in ("guard_reduced", "clash_snap_reduced"):
            sheet = root_key.split("_", maxsplit=1)[0]
        if root_key in ("wound", "slow"):
            sheet = "bleed"
        impact_texture = None
        lifespan = None
        if sheet in IMPACT_FRAME_COUNTS:
            impact_texture = f"materials/stamina_lab/sl_seq_{sheet}.vtex"
            sprites = _iter_vpcf_class_blocks(txt, VPCF_SPRITE_RE)
            if not any(impact_texture in VPCF_LOCAL_MAT_RE.findall(s) and VPCF_FIT_LIFE_RE.search(s) for s in sprites):
                raise ValueError(f"{rel_vpcf}: expected a FIT_LIFETIME sprite using {impact_texture}")
            life = VPCF_LIFESPAN_RE.search(txt)
            try:
                lifespan = float(life.group(1)) if life else 0.0
            except ValueError as exc:
                raise ValueError(f"{rel_vpcf}: expected a numeric m_flConstantLifespan") from exc
            if not math.isfinite(lifespan) or lifespan <= 0:
                raise ValueError(f"{rel_vpcf}: m_flConstantLifespan must be positive and finite")
            if lifespan > 1.2:
                raise ValueError(f"{rel_vpcf}: impact lifespan exceeds 1.2s ({lifespan:g}s)")

        for forbidden_op in (
            "C_OP_RenderDeferredLight",
            "C_OP_RenderOmni2Light",
            "C_OP_WorldTraceConstraint",
            "C_OP_PlanarConstraint",
            "C_OP_RenderModels",
        ):
            if forbidden_op in txt:
                raise ValueError(f"{rel_vpcf}: forbidden operator {forbidden_op!r} (no lights/physics/models in lab VFX)")

        if "C_OP_Decay" not in txt:
            raise ValueError(f"{rel_vpcf}: particle graph missing C_OP_Decay (unbounded particle loop rejected)")

        if not is_sustained:
            if "C_OP_ContinuousEmitter" in txt:
                raise ValueError(f"{rel_vpcf}: finite one-shot particle must not use C_OP_ContinuousEmitter")
            # Reject one-shot whose decay is gated strictly to ENDCAP_ON (would leak without explicit destroy).
            decay_blocks = re.findall(r"C_OP_Decay[^}]*\}", txt)
            if decay_blocks and all("PARTICLE_ENDCAP_ENDCAP_ON" in blk for blk in decay_blocks):
                raise ValueError(f"{rel_vpcf}: finite one-shot C_OP_Decay must not require PARTICLE_ENDCAP_ENDCAP_ON")

        if is_clash:
            if "m_ChildRef" in txt:
                raise ValueError(f"{rel_vpcf}: fast Clash particle must have zero child systems")
            m_max = VPCF_MAX_PARTICLES_RE.search(txt)
            if m_max is not None and int(m_max.group(1)) > max_clash_sprites:
                raise ValueError(
                    f"{rel_vpcf}: m_nMaxParticles={m_max.group(1)} exceeds budget max_clash_sprites={max_clash_sprites}"
                )
            total_emitted = 0.0
            for em in VPCF_EMIT_COUNT_RE.finditer(txt):
                raw_n = em.group(1) or em.group(2)
                if raw_n:
                    total_emitted += float(raw_n)
            if total_emitted > max_clash_sprites:
                raise ValueError(
                    f"{rel_vpcf}: instantaneous emitted sprite count {total_emitted:g} exceeds budget {max_clash_sprites}"
                )

        for raw_mat_rel in VPCF_LOCAL_MAT_RE.findall(txt):
            mat_rel = raw_mat_rel.replace("\\\\", "/").replace("\\", "/")
            mat_path = content_dir / mat_rel
            if not mat_path.is_file():
                if allow_missing_media:
                    continue
                raise ValueError(f"{rel_vpcf}: references missing local material/texture {mat_path}")
            required_materials.add(mat_rel)
            if mat_rel.endswith(".vtex"):
                vtex_txt = mat_path.read_text(encoding="utf-8", errors="replace")
                sources = [src.replace("\\\\", "/").replace("\\", "/") for src in VTEX_FILENAME_RE.findall(vtex_txt)]
                if mat_rel == impact_texture and sources != [f"materials/stamina_lab/sequence/{sheet}.mks"]:
                    raise ValueError(f"{mat_rel}: expected sequence/{sheet}.mks as the only input")
                for src_rel in sources:
                    src_path = content_dir / src_rel
                    if not src_path.is_file():
                        raise ValueError(f"{mat_rel}: m_fileName references missing source texture {src_path}")
                    if mat_rel == impact_texture and lifespan is not None and not root_key.endswith("_repeat"):
                        _validate_impact_sequence(src_path, lifespan)

        next_stack = [*stack, rel_vpcf]
        for raw_child in VPCF_CHILD_REF_RE.findall(txt):
            child_rel = raw_child.replace("\\\\", "/").replace("\\", "/")
            _validate_vpcf_graph(child_rel, is_sustained=is_sustained, is_clash=False, stack=next_stack)

    for key, rel_vpcf in presentation["particles"].items():
        _validate_vpcf_graph(
            rel_vpcf,
            is_sustained=(key in sustained_set),
            is_clash=(key in ("clash_snap", "clash_snap_reduced")),
            stack=[],
            root_key=key,
        )

    # Also enforce vpcf66 schema guards across every `.vpcf` file under `content/particles/stamina_lab/`.
    sl_particles_dir = content_dir / "particles" / "stamina_lab"
    if sl_particles_dir.is_dir():
        for vf in sorted(sl_particles_dir.rglob("*.vpcf")):
            rel_vf = vf.relative_to(content_dir).as_posix()
            _validate_vpcf_schema(rel_vf, vf.read_text(encoding="utf-8", errors="replace"))

    soundfile_rel = str(presentation["soundeventFile"])
    vsndevts_path = content_dir / soundfile_rel
    if not vsndevts_path.is_file():
        if not allow_missing_media:
            raise ValueError(f"presentation.toml [soundevents].file: missing {vsndevts_path}")
    else:
        ev_txt = vsndevts_path.read_text(encoding="utf-8", errors="replace")
        defined_events = set(VSNDEVTS_KEY_RE.findall(ev_txt))
        for group, ev_list in presentation["sounds"].items():
            for ev_name in ev_list:
                if ev_name not in defined_events:
                    raise ValueError(
                        f"presentation.toml [sounds].{group}: sound event {ev_name!r} not defined in {soundfile_rel}"
                    )
        referenced_vsnds = sorted(set(VSNDEVTS_VSND_RE.findall(ev_txt)))
        if not referenced_vsnds:
            raise ValueError(f"{soundfile_rel}: defines no sounds/stamina_lab/*.vsnd entries")
        for vsnd_rel in referenced_vsnds:
            stem_path = (content_dir / vsnd_rel).with_suffix("")
            if not (stem_path.with_suffix(".wav").is_file() or stem_path.with_suffix(".mp3").is_file()):
                raise ValueError(
                    f"{soundfile_rel}: references {vsnd_rel!r}, but neither {stem_path}.wav nor .mp3 exists"
                )

    return sorted(required_materials)


def validate_presentation(raw: dict[str, Any], combat: dict[str, Any], allow_missing_media: bool) -> dict[str, Any]:
    fn = "presentation.toml"
    _require_keys(
        raw,
        {
            "soundevents",
            "rally_cosmetics",
            "particles",
            "particle_lifecycle",
            "placement",
            "cp_layout",
            "budgets",
            "sounds",
            "audio_priority",
            "defaults",
        },
        fn,
        "root",
    )

    se = _require_table(raw, "soundevents", fn, "root")
    _require_keys(se, {"file"}, fn, "soundevents")
    se_file = _req_str(se, "file", fn, "soundevents")
    if not se_file.endswith(".vsndevts"):
        raise _err(fn, "soundevents", "file", f"must end with .vsndevts, got {se_file!r}")

    # Native roots use their own entity control points and live in Dota's VPK.
    # Keep local VPCF graph and lifetime validation scoped to addon assets.
    rally = _require_table(raw, "rally_cosmetics", fn, "root")
    _require_keys(rally, {"opening", "restore"}, fn, "rally_cosmetics")
    for key, graph in (("opening", "ti10/mekanism_recipient_ti10"),
                       ("restore", "fall_2022/mekanism/mekanism_fall2022")):
        if rally[key] != f"particles/econ/events/{graph}.vpcf":
            raise _err(fn, "rally_cosmetics", key, f"expected the native {graph} graph for this attachment layout")

    pt = _require_table(raw, "particles", fn, "root")
    _require_keys(pt, set(EXPECTED_PARTICLE_KEYS), fn, "particles")
    particles_out: dict[str, str] = {}
    seen_paths: set[str] = set()
    for pk in EXPECTED_PARTICLE_KEYS:
        pv = _req_str(pt, pk, fn, "particles")
        if not pv.startswith("particles/stamina_lab/") or not pv.endswith(".vpcf"):
            raise _err(fn, "particles", pk, f"must be under particles/stamina_lab/*.vpcf, got {pv!r}")
        if pv in seen_paths:
            raise _err(fn, "particles", pk, f"duplicate particle path {pv!r}")
        seen_paths.add(pv)
        particles_out[pk] = pv

    pl = _require_table(raw, "particle_lifecycle", fn, "root")
    _require_keys(pl, {"sustained_keys"}, fn, "particle_lifecycle")
    raw_sus = pl.get("sustained_keys")
    if not isinstance(raw_sus, list) or not raw_sus:
        raise _err(fn, "particle_lifecycle", "sustained_keys", "must be a nonempty list of particle keys")
    sustained_keys: list[str] = []
    for idx, sk in enumerate(raw_sus):
        if type(sk) is not str or sk not in particles_out:
            raise _err(fn, "particle_lifecycle", f"sustained_keys[{idx}]", f"unknown particle key {sk!r}")
        if sk in sustained_keys:
            raise _err(fn, "particle_lifecycle", f"sustained_keys[{idx}]", f"duplicate sustained key {sk!r}")
        sustained_keys.append(sk)

    # These are the only effects with an owner that explicitly requests an endcap.
    sustained_slots = {"rally", "rally_dim", "rally_reduced", "exposed_badge",
                       "slow", "wound", "stun_overhead", "silence_overhead"}
    if set(sustained_keys) != sustained_slots:
        raise _err(fn, "particle_lifecycle", "sustained_keys",
                   f"expected exactly the owner-managed effects {sorted(sustained_slots)}")

    plc = _require_table(raw, "placement", fn, "root")
    _require_keys(
        plc,
        {
            "chest_height_offset",
            "impact_forward_offset",
            "max_offset_radius_ratio",
            "clash_skew_commander",
            "clash_skew_enemy",
        },
        fn,
        "placement",
    )
    placement_out = {
        "chestHeightOffset": _req_num(plc, "chest_height_offset", 20.0, 180.0, fn, "placement"),
        "impactForwardOffset": _req_num(plc, "impact_forward_offset", 0.0, 120.0, fn, "placement"),
        "maxOffsetRadiusRatio": _req_num(plc, "max_offset_radius_ratio", 0.1, 1.5, fn, "placement"),
        "clashSkewCommander": _req_num(plc, "clash_skew_commander", -10.0, 10.0, fn, "placement"),
        "clashSkewEnemy": _req_num(plc, "clash_skew_enemy", -10.0, 10.0, fn, "placement"),
    }

    cpl = _require_table(raw, "cp_layout", fn, "root")
    _require_keys(cpl, {"origin_and_forward_cp", "endpoint_cp", "params_cp"}, fn, "cp_layout")
    cp_out = {
        "originAndForwardCp": _req_int(cpl, "origin_and_forward_cp", 0, 63, fn, "cp_layout"),
        "endpointCp": _req_int(cpl, "endpoint_cp", 0, 63, fn, "cp_layout"),
        "paramsCp": _req_int(cpl, "params_cp", 0, 63, fn, "cp_layout"),
    }

    # The effect layout reserves CP0 for contact, CP1 for the endpoint and CP2.x for
    # the clash direction or recovery lifetime. Remapping one side alone loses that signal.
    if (cp_out["originAndForwardCp"], cp_out["endpointCp"], cp_out["paramsCp"]) != (0, 1, 2):
        raise _err(fn, "cp_layout", "indices", "the authored VPCF graphs require origin=0, endpoint=1, params=2")

    bdg = _require_table(raw, "budgets", fn, "root")
    _require_keys(
        bdg,
        {
            "hit_min_gap_sec", "windup_min_gap_sec", "swing_lead_sec", "gesture_min_gap_sec",
            "wide_accent_gap_sec",
            "guard_min_gap_sec",
            "deflect_min_gap_sec",
            "clash_visual_min_gap_sec",
            "clash_audio_min_gap_sec",
            "voice_min_gap_sec",
            "break_suppress_window_sec",
            "cosmetic_tail_fade_sec",
            "max_clash_sprites",
        },
        fn,
        "budgets",
    )
    budgets_out = {
        "windupMinGapSec": _req_num(bdg, "windup_min_gap_sec", 0.0, 3.0, fn, "budgets"),
        "hitMinGapSec": _req_num(bdg, "hit_min_gap_sec", 0.0, 3.0, fn, "budgets"),
        "gestureMinGapSec": _req_num(bdg, "gesture_min_gap_sec", 0.0, 3.0, fn, "budgets"),
        "swingLeadSec": _req_num(bdg, "swing_lead_sec", 0.0, 0.4, fn, "budgets"),
        "wideAccentGapSec": _req_num(bdg, "wide_accent_gap_sec", 0.0, 1.0, fn, "budgets"),
        "guardMinGapSec": _req_num(bdg, "guard_min_gap_sec", 0.0, 5.0, fn, "budgets"),
        "deflectMinGapSec": _req_num(bdg, "deflect_min_gap_sec", 0.0, 5.0, fn, "budgets"),
        "clashVisualMinGapSec": _req_num(bdg, "clash_visual_min_gap_sec", 0.0, 2.0, fn, "budgets"),
        "clashAudioMinGapSec": _req_num(bdg, "clash_audio_min_gap_sec", 0.0, 2.0, fn, "budgets"),
        "voiceMinGapSec": _req_num(bdg, "voice_min_gap_sec", 0.0, 10.0, fn, "budgets"),
        "breakSuppressWindowSec": _req_num(bdg, "break_suppress_window_sec", 0.0, 1.0, fn, "budgets"),
        "cosmeticTailFadeSec": _req_num(bdg, "cosmetic_tail_fade_sec", 0.05, 3.0, fn, "budgets"),
        "maxClashSprites": _req_int(bdg, "max_clash_sprites", 1, 7, fn, "budgets"),
    }

    snd = _require_table(raw, "sounds", fn, "root")
    _require_keys(snd, set(EXPECTED_SOUND_GROUPS), fn, "sounds")
    sounds_out: dict[str, list[str]] = {}
    seen_ev: set[str] = set()
    for sg in EXPECTED_SOUND_GROUPS:
        arr = snd.get(sg)
        if not isinstance(arr, list) or not arr:
            raise _err(fn, "sounds", sg, "must be a nonempty list of SL.* sound event names")
        clean_arr: list[str] = []
        for idx, ev in enumerate(arr):
            if type(ev) is not str or not ev.startswith("SL."):
                raise _err(fn, "sounds", f"{sg}[{idx}]", f"sound event must start with 'SL.', got {ev!r}")
            if ev in seen_ev:
                raise _err(fn, "sounds", f"{sg}[{idx}]", f"duplicate sound event {ev!r}")
            seen_ev.add(ev)
            clean_arr.append(ev)
        sounds_out[sg] = clean_arr

    prio = _require_table(raw, "audio_priority", fn, "root")
    _require_keys(prio, {"break", "finale", "rally_outcome", "clash_tick", "deflect", "guard"}, fn, "audio_priority")
    prio_out = {
        "break": _req_int(prio, "break", 1, 1000, fn, "audio_priority"),
        "finale": _req_int(prio, "finale", 1, 1000, fn, "audio_priority"),
        "rallyOutcome": _req_int(prio, "rally_outcome", 1, 1000, fn, "audio_priority"),
        "clashTick": _req_int(prio, "clash_tick", 1, 1000, fn, "audio_priority"),
        "deflect": _req_int(prio, "deflect", 1, 1000, fn, "audio_priority"),
        "guard": _req_int(prio, "guard", 1, 1000, fn, "audio_priority"),
    }

    defs = _require_table(raw, "defaults", fn, "root")
    _require_keys(defs, {"reduced_effects", "voice_enabled"}, fn, "defaults")
    defs_out = {
        "reducedEffects": _req_bool(defs, "reduced_effects", fn, "defaults"),
        "voiceEnabled": _req_bool(defs, "voice_enabled", fn, "defaults"),
    }

    guard_badge.bake(ADDON_DIR)
    pres_out = {
        "soundeventFile": se_file,
        "rallyCosmetics": rally,
        "particles": particles_out,
        "sustainedKeys": sustained_keys,
        "placement": placement_out,
        "cpLayout": cp_out,
        "budgets": budgets_out,
        "sounds": sounds_out,
        "audioPriority": prio_out,
        "defaults": defs_out,
    }
    if len(sounds_out["voice_break"]) != 2:
        raise _err(fn, "sounds", "voice_break", "expected the Commander and enemy voice, in that order")
    pres_out["requiredMaterials"] = _validate_media_assets(pres_out, allow_missing_media)
    return pres_out


def validate_presets(raw: dict[str, Any], combat: dict[str, Any], ui_zh_keys: set[str]) -> dict[str, Any]:
    fn = "presets.toml"
    _require_keys(
        raw,
        {"defaults", "presets", "tactical_actions", "diagnostic_actions", "calibration_probes"},
        fn,
        "root",
    )

    defs = _require_table(raw, "defaults", fn, "root")
    _require_keys(
        defs,
        {"opening_preset", "selected_side", "chance_step_small", "chance_step_large", "hud_max_interactive_y",
         "attack_damage_step", "attack_damage_step_large", "seed_step", "seed_step_large"},
        fn,
        "defaults",
    )
    opening_preset = _req_str(defs, "opening_preset", fn, "defaults", allowed=set(EXPECTED_PRESET_IDS))
    sel_side = _req_str(defs, "selected_side", fn, "defaults", allowed={"commander", "enemy"})
    step_sm = _req_int(defs, "chance_step_small", 1, 25, fn, "defaults")
    step_lg = _req_int(defs, "chance_step_large", step_sm, 50, fn, "defaults")
    max_y = _req_int(defs, "hud_max_interactive_y", 400, 756, fn, "defaults")

    damage_step = _req_int(defs, "attack_damage_step", 1, combat["units"]["maxAttackDamage"], fn, "defaults")
    damage_large = _req_int(defs, "attack_damage_step_large", damage_step, combat["units"]["maxAttackDamage"], fn, "defaults")
    seed_step = _req_int(defs, "seed_step", 1, combat["rng"]["maxSeed"], fn, "defaults")
    seed_large = _req_int(defs, "seed_step_large", seed_step, combat["rng"]["maxSeed"], fn, "defaults")

    as_min = combat["attackSpeed"]["minTotal"]
    as_max = combat["attackSpeed"]["maxTotal"]
    as_step = combat["attackSpeed"]["step"]
    dmg_min = combat["units"]["minAttackDamage"]
    dmg_max = combat["units"]["maxAttackDamage"]
    cap_min = combat["stamina"]["capacityPctMin"]
    cap_max = combat["stamina"]["capacityPctMax"]
    cmd_cap = combat["defense"]["commanderTotalChanceCapPct"]
    ene_cap = combat["defense"]["enemyTotalChanceCapPct"]

    raw_presets = raw.get("presets")
    if not isinstance(raw_presets, list) or len(raw_presets) != len(EXPECTED_PRESET_IDS):
        raise _err(fn, "presets", "", f"must define exactly {len(EXPECTED_PRESET_IDS)} presets: {list(EXPECTED_PRESET_IDS)}")

    presets_by_id: dict[str, dict[str, Any]] = {}
    preset_order: list[str] = []
    for idx, row in enumerate(raw_presets):
        sec = f"presets[{idx}]"
        if not isinstance(row, dict):
            raise _err(fn, sec, "", "expected table")
        _require_keys(
            row,
            {
                "id",
                "name_key",
                "subtitle_key",
                "commander_form",
                "enemy_form",
                "commander_attack_damage",
                "enemy_attack_damage",
                "commander_attack_speed",
                "enemy_attack_speed",
                "commander_guard_pct",
                "commander_deflect_pct",
                "enemy_guard_pct",
                "enemy_deflect_pct",
                "commander_pool_enabled",
                "enemy_pool_enabled",
                "infinite_hp",
                "calibration_hold",
                "stamina_base_pct",
            },
            fn,
            sec,
        )
        pid = _req_str(row, "id", fn, sec, allowed=set(EXPECTED_PRESET_IDS))
        if pid in presets_by_id:
            raise _err(fn, sec, "id", f"duplicate preset id {pid!r}")
        nk = _req_str(row, "name_key", fn, sec)
        sk = _req_str(row, "subtitle_key", fn, sec)
        if nk not in ui_zh_keys:
            raise _err(fn, sec, "name_key", f"missing localization key {nk!r} in localization_zh.toml [ui]")
        if sk not in ui_zh_keys:
            raise _err(fn, sec, "subtitle_key", f"missing localization key {sk!r} in localization_zh.toml [ui]")

        cmd_form = _req_str(row, "commander_form", fn, sec, allowed={"melee", "ranged"})
        ene_form = _req_str(row, "enemy_form", fn, sec, allowed={"melee", "ranged"})
        cmd_dmg = _req_int(row, "commander_attack_damage", dmg_min, dmg_max, fn, sec)
        ene_dmg = _req_int(row, "enemy_attack_damage", dmg_min, dmg_max, fn, sec)
        cmd_as = _req_int(row, "commander_attack_speed", as_min, as_max, fn, sec)
        ene_as = _req_int(row, "enemy_attack_speed", as_min, as_max, fn, sec)
        if (cmd_as - as_min) % as_step != 0:
            raise _err(fn, sec, "commander_attack_speed", f"{cmd_as} is not aligned to step {as_step}")
        if (ene_as - as_min) % as_step != 0:
            raise _err(fn, sec, "enemy_attack_speed", f"{ene_as} is not aligned to step {as_step}")

        cg = _req_int(row, "commander_guard_pct", 0, 100, fn, sec)
        cd = _req_int(row, "commander_deflect_pct", 0, 100, fn, sec)
        if cg + cd > cmd_cap:
            raise _err(fn, sec, "commander_*_pct", f"sum {cg + cd}% exceeds Commander cap {cmd_cap}%")

        eg = _req_int(row, "enemy_guard_pct", 0, 100, fn, sec)
        ed = _req_int(row, "enemy_deflect_pct", 0, 100, fn, sec)
        if eg + ed > ene_cap:
            raise _err(fn, sec, "enemy_*_pct", f"sum {eg + ed}% exceeds Enemy cap {ene_cap}%")

        cmd_pool = _req_bool(row, "commander_pool_enabled", fn, sec)
        ene_pool = _req_bool(row, "enemy_pool_enabled", fn, sec)
        inf_hp = _req_bool(row, "infinite_hp", fn, sec)
        cal_hold = _req_bool(row, "calibration_hold", fn, sec)
        if cal_hold != (pid == "calibration"):
            raise _err(fn, sec, "calibration_hold", "only calibration starts held, all duels must auto-attack")
        s_base = _req_int(row, "stamina_base_pct", cap_min, cap_max, fn, sec)

        presets_by_id[pid] = {
            "id": pid,
            "nameKey": nk,
            "subtitleKey": sk,
            "commanderForm": cmd_form,
            "enemyForm": ene_form,
            "commanderAttackDamage": cmd_dmg,
            "enemyAttackDamage": ene_dmg,
            "commanderAttackSpeed": cmd_as,
            "enemyAttackSpeed": ene_as,
            "commanderGuardPct": cg,
            "commanderDeflectPct": cd,
            "enemyGuardPct": eg,
            "enemyDeflectPct": ed,
            "commanderPoolEnabled": cmd_pool,
            "enemyPoolEnabled": ene_pool,
            "infiniteHp": inf_hp,
            "calibrationHold": cal_hold,
            "staminaBasePct": s_base,
        }
        preset_order.append(pid)

    if tuple(preset_order) != EXPECTED_PRESET_IDS:
        raise _err(fn, "presets", "id", f"preset order must be {list(EXPECTED_PRESET_IDS)}, got {preset_order}")

    duel = presets_by_id["duel"]
    if duel["calibrationHold"] or not (duel["commanderPoolEnabled"] and duel["enemyPoolEnabled"]):
        raise _err(fn, "presets[duel]", "calibration_hold", "require both automatic fighters with Stamina")
    # Analytical pacing validation of the `full` (全程) preset from its own data (§4.2 & §7.3).
    full_p = presets_by_id["full"]
    if not full_p["enemyPoolEnabled"] or full_p["infiniteHp"]:
        raise _err(fn, "presets[full]", "", "full preset must have enemy_pool_enabled=true and infinite_hp=false")
    if full_p["commanderPoolEnabled"] or any(
        full_p[side + tier + "Pct"] for side in ("commander", "enemy") for tier in ("Guard", "Deflect")
    ):
        raise _err(fn, "presets[full]", "proc chances", "the four-bar reference requires one enemy pool and zero procs on both fighters")
    base_hp = float(combat["units"]["baseHp"])
    bat = float(combat["units"]["baseAttackTime"])
    absorb = float(combat["stamina"]["absorbSharePct"]) / 100.0
    factors = [float(f) for f in combat["stamina"]["barCapacityFactors"]]
    rec_gain = float(combat["recovery"]["gainPct"]) / 100.0
    exp_sec = float(combat["recovery"]["exposureDurationSec"])
    cmd_dps = float(full_p["commanderAttackDamage"]) * (float(full_p["commanderAttackSpeed"]) / (100.0 * bat))
    first_bar = base_hp * (float(full_p["staminaBasePct"]) / 100.0)
    total_bar_stamina = sum(first_bar * f for f in factors)
    total_stamina_with_rec = total_bar_stamina * (1.0 + rec_gain)
    guarded_sec = total_stamina_with_rec / (cmd_dps * absorb)
    guarded_hp_bleed = cmd_dps * (1.0 - absorb) * guarded_sec
    exposed_hp_dmg = cmd_dps * exp_sec * len(factors) * combat["recovery"]["exposureDamageMultiplier"]
    remaining_hp = base_hp - (guarded_hp_bleed + exposed_hp_dmg)
    # Both fighters must survive the fourth exposure to show the floor capacity
    # refilling. Bound remaining time by assuming every later hit is guarded.
    enemy_dps = full_p["enemyAttackDamage"] * full_p["enemyAttackSpeed"] / (100.0 * bat)
    finish_sec = guarded_sec + exp_sec * len(factors) + max(remaining_hp, 0) / (cmd_dps * (1.0 - absorb))
    commander_remaining_hp = base_hp - enemy_dps * finish_sec
    if commander_remaining_hp <= 0:
        raise _err(fn, "presets[full]", "enemy_attack_damage",
                   f"Commander cannot demonstrate the capacity floor at {enemy_dps:.2f} enemy DPS over {finish_sec:.2f}s "
                   f"(projected HP {commander_remaining_hp:.2f}). Lower enemy damage or speed.")
    if remaining_hp <= 0.0:
        raise _err(
            fn,
            "presets[full]",
            "",
            f"analytical pacing check failed: enemy dies before the refill after {len(factors)} breaks "
            f"(bleed={guarded_hp_bleed:.2f} + exposed={exposed_hp_dmg:.2f} >= hp={base_hp:.0f}, rem={remaining_hp:.2f})",
        )

    def _validate_action_list(
        field_name: str,
        expected_ids: tuple[str, ...],
        extra_keys: set[str],
    ) -> list[dict[str, str]]:
        arr = raw.get(field_name)
        if not isinstance(arr, list) or len(arr) != len(expected_ids):
            raise _err(fn, field_name, "", f"must define exactly {len(expected_ids)} entries: {list(expected_ids)}")
        out: list[dict[str, str]] = []
        seen: set[str] = set()
        for i, item in enumerate(arr):
            sec = f"{field_name}[{i}]"
            if not isinstance(item, dict):
                raise _err(fn, sec, "", "expected table")
            _require_keys(item, {"id", "label_key", *extra_keys}, fn, sec)
            aid = _req_str(item, "id", fn, sec, allowed=set(expected_ids))
            if aid in seen:
                raise _err(fn, sec, "id", f"duplicate action id {aid!r}")
            seen.add(aid)
            lk = _req_str(item, "label_key", fn, sec)
            if lk not in ui_zh_keys:
                raise _err(fn, sec, "label_key", f"missing UI token {lk!r}")
            entry = {"id": aid, "labelKey": lk}
            if "desc_key" in extra_keys:
                dk = _req_str(item, "desc_key", fn, sec)
                if dk not in ui_zh_keys:
                    raise _err(fn, sec, "desc_key", f"missing UI token {dk!r}")
                entry["descKey"] = dk
            if "kind" in extra_keys:
                entry["kind"] = _req_str(item, "kind", fn, sec, allowed={"stun", "silence", "magic_damage"})
            out.append(entry)
        if tuple(e["id"] for e in out) != expected_ids:
            raise _err(fn, field_name, "id", f"order must be {list(expected_ids)}")
        return out

    tactical_actions = _validate_action_list("tactical_actions", EXPECTED_TACTICAL_IDS, {"kind", "desc_key"})
    diag_actions = _validate_action_list("diagnostic_actions", EXPECTED_DIAG_IDS, set())
    cal_probes = _validate_action_list("calibration_probes", EXPECTED_CAL_PROBE_IDS, set())

    return {
        "defaults": {
            "openingPreset": opening_preset,
            "selectedSide": sel_side,
            "attackDamageStep": damage_step,
            "attackDamageStepLarge": damage_large,
            "seedStep": seed_step,
            "seedStepLarge": seed_large,
            "chanceStepSmall": step_sm,
            "chanceStepLarge": step_lg,
            "hudMaxInteractiveY": max_y,
        },
        "presetOrder": preset_order,
        "presets": presets_by_id,
        "tacticalActions": tactical_actions,
        "diagnosticActions": diag_actions,
        "calibrationProbes": cal_probes,
        "fullPresetAnalyticalRemainingHp": round(remaining_hp, 2),
        "fullPresetCommanderHp": round(commander_remaining_hp, 2),
    }


def build_loc_vars(combat: dict[str, Any], presets_cfg: dict[str, Any]) -> dict[str, str]:
    u = combat["units"]
    rec = combat["recovery"]
    mom = combat["momentum"]
    defense = combat["defense"]
    tac = combat["tactical"]
    diag = combat["diagnostics"]
    out: dict[str, str] = {
        "commander_name_zh": u["commander"]["displayNameZh"],
        "commander_name_en": u["commander"]["displayNameEn"],
        "enemy_name_zh": u["enemy"]["displayNameZh"],
        "enemy_name_en": u["enemy"]["displayNameEn"],
        "bar_count": _fmt_num(combat["stamina"]["barCount"]),
        "bar_floor_pct": _fmt_num(combat["stamina"]["barCapacityFactors"][-1] * 100),
        "momentum_max_stacks": _fmt_num(mom["maxStacks"]),
        "momentum_duration_sec": _fmt_num(mom["durationSec"]),
        "momentum_status_resist_pct": _fmt_num(mom["statusResistPctPerStack"]),
        "momentum_extra_erosion_pct": _fmt_num(mom["extraStaminaErosionPctPerStack"]),
        "clash_window_sec": _fmt_num(combat["clash"]["windowSec"]),
        "guard_remaining_pct": _fmt_num(defense["guardRemainingDamagePct"]),
        "guard_chip_pct": _fmt_num(defense["guardChipPct"]),
        "guard_chip_cd_sec": _fmt_num(defense["guardChipCooldownSec"]),
        "deflect_slow_sec": _fmt_num(defense["deflectSlowDurationSec"]),
        "deflect_slow_pct": _fmt_num(defense["deflectSlowPct"]),
        "deflect_drain_pct": _fmt_num(defense["deflectDrainPct"]),
        "deflect_drain_cd_sec": _fmt_num(defense["deflectDrainCooldownSec"]),
        "recovery_threshold_pct": _fmt_num(rec["thresholdPct"]),
        "recovery_window_sec": _fmt_num(rec["windowSec"]),
        "recovery_gain_pct": _fmt_num(rec["gainPct"]),
        "recovery_soft_gain_pct": _fmt_num(rec["softGainPct"]),
        "exposure_duration_sec": _fmt_num(rec["exposureDurationSec"]),
        "exposure_bonus_pct": _fmt_num(rec["exposureBonusPct"]),
        "stun_duration_sec": _fmt_num(tac["stunDurationSec"]),
        "silence_duration_sec": _fmt_num(tac["silenceDurationSec"]),
        "tactical_cd_sec": _fmt_num(tac["sharedCooldownSec"]),
        "tactical_spell_damage": _fmt_num(tac["spellDamage"]),
        "direct_magic_damage": _fmt_num(diag["directMagicDamage"]),
        "tagged_physical_damage": _fmt_num(diag["taggedPhysicalDamage"]),
        "dot_pulse_count": _fmt_num(diag["dotPulseCount"]),
        "dot_pulse_damage": _fmt_num(diag["dotPulseDamage"]),
        "on_hit_magic_damage": _fmt_num(diag["onHitMagicDamage"]),
        "shield_grant_pct": _fmt_num(diag["shieldGrantPct"]),
        "shield_steal_pct": _fmt_num(diag["shieldStealPct"]),
        "scale_probe_multiplier": _fmt_num(diag["scaleProbeMultiplier"]),
        "magic_res_probe_pct": _fmt_num(diag["magicResProbePct"]),
        "armor_probe_value": _fmt_num(diag["armorProbeValue"]),
        "balance_rem_points": _fmt_num(diag["balanceRemPoints"]),
        "drain_small_points": _fmt_num(diag["drainSmallPoints"]),
    }
    form_zh = {"melee": "近", "ranged": "远"}
    for pid, p in presets_cfg["presets"].items():
        out[f"preset_{pid}_forms"] = f"{form_zh[p['commanderForm']]}/{form_zh[p['enemyForm']]}"
        out[f"preset_{pid}_dmg"] = f"{p['commanderAttackDamage']}/{p['enemyAttackDamage']}"
        spd_c, spd_e = p["commanderAttackSpeed"], p["enemyAttackSpeed"]
        out[f"preset_{pid}_speed"] = str(spd_c) if spd_c == spd_e else f"{spd_c}/{spd_e}"
        if p["commanderPoolEnabled"] and p["enemyPoolEnabled"]:
            out[f"preset_{pid}_pools"] = "双条"
        elif p["enemyPoolEnabled"]:
            out[f"preset_{pid}_pools"] = "敌条"
        elif p["commanderPoolEnabled"]:
            out[f"preset_{pid}_pools"] = "主条"
        else:
            out[f"preset_{pid}_pools"] = "无条"
    return out


def resolve_localization(
    raw: dict[str, Any],
    loc_vars: dict[str, str],
    file_name: str,
    *,
    require_ui: bool,
    enforce_zh_unit_names: bool,
) -> tuple[list[tuple[str, str]], dict[str, str]]:
    has_ui = "ui" in raw
    expected_sections = {"game", "units", "abilities", "modifiers"} | ({"ui"} if (require_ui or has_ui) else set())
    _require_keys(raw, expected_sections, file_name, "root")

    tokens: list[tuple[str, str]] = []
    seen_lower: set[str] = set()
    ui_map: dict[str, str] = {}

    def _interp(sec: str, key: str, text: Any) -> str:
        if type(text) is not str or not text.strip():
            raise _err(file_name, sec, key, f"expected nonempty string, got {text!r}")

        def _repl(match: re.Match[str]) -> str:
            tok = match.group(1)
            if tok not in loc_vars:
                raise _err(file_name, sec, key, f"unknown placeholder '{{{tok}}}'")
            return loc_vars[tok]

        resolved = PLACEHOLDER_RE.sub(_repl, text)
        for bad_glyph in FORBIDDEN_PANO_GLYPHS:
            if bad_glyph in resolved:
                raise _err(file_name, sec, key, f"contains forbidden Panorama glyph U+{ord(bad_glyph):04X}")
        return resolved

    for sec_name in ("game", "units", "abilities", "modifiers", *(["ui"] if (require_ui or has_ui) else [])):
        tbl = _require_table(raw, sec_name, file_name, "root")
        for k, v in tbl.items():
            resolved = _interp(sec_name, k, v)
            if sec_name == "units" and enforce_zh_unit_names:
                if not ZH_UNIT_NAME_RE.fullmatch(resolved):
                    raise _err(file_name, sec_name, k, f"Chinese unit name must be 1..4 Han chars, got {resolved!r}")
            kl = k.lower()
            if kl in seen_lower:
                raise _err(file_name, sec_name, k, f"duplicate localization key {k!r}")
            seen_lower.add(kl)
            if sec_name == "ui":
                ui_map[k] = resolved
            else:
                tokens.append((k, resolved))
    return tokens, ui_map


def validate_addoninfo(map_name: str) -> None:
    path = ADDON_DIR / "game" / "addoninfo.txt"
    if not path.is_file():
        raise ValueError(f"Missing required addoninfo.txt: {path}")
    txt = path.read_text(encoding="utf-8")
    m_maps = re.search(r'"maps"\s+"([^"]+)"', txt)
    if not m_maps or m_maps.group(1).strip() != map_name:
        raise ValueError(f"game/addoninfo.txt: expected maps {map_name!r}, got {m_maps.group(1) if m_maps else None!r}")
    m_play = re.search(r'"IsPlayable"\s+"([^"]+)"', txt)
    if not m_play or m_play.group(1).strip() != "1":
        raise ValueError("game/addoninfo.txt: expected IsPlayable '1'")
    m_max = re.search(r'"MaxPlayers"\s+"([^"]+)"', txt)
    if not m_max or m_max.group(1).strip() != "1":
        raise ValueError("game/addoninfo.txt: expected MaxPlayers '1'")


# =============================================================================================
# 3. Allowlisted Helper Sync (rejects any unexpected cross-addon imports)
# =============================================================================================
def sync_allowlisted_helpers() -> None:
    allowed_set = set(ALLOWLISTED_HELPERS)
    for rel in ALLOWLISTED_HELPERS:
        local = ADDON_DIR / "src" / "vscripts" / rel
        if not local.is_file():
            raise ValueError(f"Missing local helper source: {local}")
        text = local.read_text(encoding="utf-8")
        src_rel_parent = Path(rel).parent
        for imp in TS_IMPORT_RE.findall(text):
            if not imp.startswith("."):
                raise ValueError(f"Allowlisted helper {rel} has unexpected non-relative import {imp!r}")
            norm_parts: list[str] = []
            for part in (src_rel_parent / imp).parts:
                if part == ".":
                    continue
                if part == "..":
                    if not norm_parts:
                        raise ValueError(f"Allowlisted helper {rel} imports outside src/vscripts: {imp!r}")
                    norm_parts.pop()
                else:
                    norm_parts.append(part)
            resolved = "/".join(norm_parts)
            if not resolved.endswith(".ts"):
                resolved += ".ts"
            if resolved not in allowed_set:
                raise ValueError(f"Allowlisted helper {rel} imports non-allowlisted dependency {resolved!r}")


# =============================================================================================
# 4. Emitters (KV, Localization, CSS Font Tokens, TS Catalogs, VMAP)
# =============================================================================================
def write_localization_file(language: str, tokens: list[tuple[str, str]]) -> None:
    lines = ['"lang"', "{", f'\t"Language"\t\t"{language}"', '\t"Tokens"', "\t{"]
    for key, value in tokens:
        safe = value.replace('\\"', '"').replace('"', '\\"').replace("\n", " ")
        lines.append(f'\t\t"{key}"\t\t"{safe}"')
    lines.extend(["\t}", "}"])
    write_text_if_changed(ADDON_DIR / "game" / "resource" / f"addon_{language}.txt", "\n".join(lines) + "\n")


def write_units_kv(combat: dict[str, Any], encounters: dict, art: dict) -> None:
    u = combat["units"]
    ab = combat["abilities"]
    lines: list[str] = [
        "// AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py — DO NOT EDIT BY HAND",
        '"DOTAUnits"',
        "{",
        '\t"Version"\t\t"1"',
        "",
    ]
    for side in ("commander", "enemy"):
        s = u[side]
        for form in ("melee", "ranged"):
            is_ranged = form == "ranged"
            unit_id = s["rangedUnitId"] if is_ranged else s["meleeUnitId"]
            model = s["rangedModel"] if is_ranged else s["meleeModel"]
            sound_set = s["rangedSoundSet"] if is_ranged else s["meleeSoundSet"]
            atk_cap = "DOTA_UNIT_CAP_RANGED_ATTACK" if is_ranged else "DOTA_UNIT_CAP_MELEE_ATTACK"
            atk_range = u["rangedAttackRange"] if is_ranged else u["meleeAttackRange"]
            lines.extend([
                f'\t"{unit_id}"',
                "\t{",
                '\t\t"BaseClass"\t\t\t\t\t"npc_dota_creature"',
                f'\t\t"Model"\t\t\t\t\t\t"{model}"',
                f'\t\t"SoundSet"\t\t\t\t\t"{sound_set}"',
                f'\t\t"ModelScale"\t\t\t\t"{u["modelScale"]:.2f}"',
                '\t\t"Level"\t\t\t\t\t\t"1"',
                '\t\t"ConsideredHero"\t\t\t"1"',
                '\t\t"CombatClassAttack"\t\t\t"DOTA_COMBAT_CLASS_ATTACK_HERO"',
                '\t\t"CombatClassDefend"\t\t\t"DOTA_COMBAT_CLASS_DEFEND_HERO"',
                '\t\t"UnitRelationshipClass"\t\t"DOTA_NPC_UNIT_RELATIONSHIP_TYPE_DEFAULT"',
                '\t\t"HasInventory"\t\t\t\t"0"',
                f'\t\t"BoundsHullName"\t\t\t"{u["hullName"]}"',
                '\t\t"AnimationIgnoresModelScale"\t"1"',
                '\t\t"ShouldDoFlyHeightVisual"\t"0"',
                *(f'\t\t"Ability{i}"\t\t\t\t\t"{name}"' for i, name in enumerate(ab.values(), start=1)),
                f'\t\t"AttackCapabilities"\t\t"{atk_cap}"',
                '\t\t"AttackDamageType"\t\t\t"DAMAGE_TYPE_ArmorPhysical"',
                f'\t\t"AttackDamageMin"\t\t\t"{u["defaultAttackDamage"]}"',
                f'\t\t"AttackDamageMax"\t\t\t"{u["defaultAttackDamage"]}"',
                f'\t\t"AttackRate"\t\t\t\t"{u["baseAttackTime"]:.2f}"',
                f'\t\t"AttackAnimationPoint"\t\t"{u["attackAnimationPoint"]:.2f}"',
                f'\t\t"AttackAcquisitionRange"\t"{u["attackAcquisitionRange"]}"',
                f'\t\t"AttackRange"\t\t\t\t"{atk_range}"',
            ])
            if is_ranged:
                lines.extend([
                    f'\t\t"ProjectileModel"\t\t\t"{s["rangedProjectileModel"]}"',
                    f'\t\t"ProjectileSpeed"\t\t\t"{u["rangedProjectileSpeed"]}"',
                ])
            lines.extend([
                f'\t\t"ArmorPhysical"\t\t\t\t"{_fmt_num(u["baseArmor"])}"',
                f'\t\t"MagicalResistance"\t\t\t"{_fmt_num(u["baseMagicResistancePct"])}"',
                f'\t\t"StatusHealth"\t\t\t\t"{u["baseHp"]}"',
                f'\t\t"StatusHealthRegen"\t\t\t"{_fmt_num(u["baseHpRegen"])}"',
                f'\t\t"StatusMana"\t\t\t\t"{u["baseMana"]}"',
                f'\t\t"StatusManaRegen"\t\t\t"{_fmt_num(u["baseManaRegen"])}"',
                '\t\t"MovementCapabilities"\t\t"DOTA_UNIT_CAP_MOVE_GROUND"',
                f'\t\t"MovementSpeed"\t\t\t\t"{u["moveSpeed"]}"',
                f'\t\t"MovementTurnRate"\t\t\t"{_fmt_num(u["turnRate"])}"',
                f'\t\t"RingRadius"\t\t\t\t"{u["ringRadius"]}"',
                f'\t\t"HealthBarOffset"\t\t\t"{u["healthBarOffset"]}"',
            ])
            if u["healthBarStyle"] != -1:
                lines.append(f'\t\t"CustomHealthbarStyle"\t\t"{u["healthBarStyle"]}"')
            lines.extend([
                f'\t\t"VisionDaytimeRange"\t\t"{u["visionRange"]}"',
                f'\t\t"VisionNighttimeRange"\t\t"{u["visionRange"]}"',
                '\t\t"BountyXP"\t\t\t\t\t"0"',
                '\t\t"BountyGoldMin"\t\t\t\t"0"',
                '\t\t"BountyGoldMax"\t\t\t\t"0"',
                '\t\t"precache"',
                "\t\t{",
                f'\t\t\t"model"\t\t\t"{model}"',
            ])
            if is_ranged:
                lines.append(f'\t\t\t"particle"\t\t"{s["rangedProjectileModel"]}"')
            lines.extend(["\t\t}", "\t}", ""])
    lines.extend(stages.unit_lines(encounters, art))
    lines.append("}")
    write_text_if_changed(ADDON_DIR / "game" / "scripts" / "npc" / "npc_units_custom.txt", "\n".join(lines) + "\n")


def write_abilities_kv(combat: dict[str, Any]) -> None:
    # Both sides use the same four passive descriptions. Only the two diagnostic
    # entries are inflictors. All defense calculations stay in CombatGuardEngine.
    icons = {
        "guard": "mars_bulwark",
        "deflect": "kez_shodo_sai",
        "scriptedDamage": "rubick_arcane_supremacy",
        "control": "silencer_last_word",
    }
    lines: list[str] = [
        "// AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py — DO NOT EDIT BY HAND",
        '"DOTAAbilities"',
        "{",
        '\t"Version"\t\t"1"',
        "",
    ]
    for key, ab_id in combat["abilities"].items():
        icon = icons[key]
        dmg_type = "DAMAGE_TYPE_MAGICAL" if key == "scriptedDamage" else "DAMAGE_TYPE_NONE"
        lines.extend([
            f'\t"{ab_id}"',
            "\t{",
            '\t\t"BaseClass"\t\t\t\t\t"ability_lua"',
            '\t\t"ScriptFile"\t\t\t\t"abilities/lab_passives.lua"',
            '\t\t"AbilityBehavior"\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
            '\t\t"AbilityUnitTargetTeam"\t\t"DOTA_UNIT_TARGET_TEAM_ENEMY"',
            '\t\t"AbilityUnitTargetType"\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"',
            f'\t\t"AbilityUnitDamageType"\t\t"{dmg_type}"',
            f'\t\t"AbilityTextureName"\t\t"{icon}"',
            '\t\t"MaxLevel"\t\t\t\t\t"1"',
            "\t}",
            "",
        ])
    # Standalone hidden Heart projectile host — intentionally excluded from combat["abilities"] / SL_ABILITY_NAMES.
    lines.extend([
        '\t"sl_fortress_bolt"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t"ability_lua"',
        '\t\t"ScriptFile"\t\t\t\t"abilities/fortress_bolt.lua"',
        '\t\t"AbilityBehavior"\t\t\t"DOTA_ABILITY_BEHAVIOR_PASSIVE | DOTA_ABILITY_BEHAVIOR_HIDDEN | DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE"',
        '\t\t"MaxLevel"\t\t\t\t\t"1"',
        "\t}",
        "",
    ])
    lines.append("}")
    write_text_if_changed(ADDON_DIR / "game" / "scripts" / "npc" / "npc_abilities_custom.txt", "\n".join(lines) + "\n")


def write_hud_fontsizes_css() -> None:
    kv_path = ADDON_DIR / "data" / "ui" / "hud_fontsizes.kv"
    sections = parse_hud_fontsizes_kv(kv_path)
    lines = [
        "/* AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py",
        " * Source of truth: addons/stamina_lab/data/ui/hud_fontsizes.kv",
        " * Literal <N>px @define declarations (0 chained @defines).",
        " */",
        "",
    ]
    for sec_name, entries in sections:
        lines.append(f"/* --- [{sec_name}] --- */")
        for key, px in entries:
            lines.append(f"@define fs_{key}: {px}px;")
        lines.append("")
    out_css = ADDON_DIR / "content" / "panorama" / "styles" / "custom_game" / "sl_fontsizes_generated.css"
    write_text_if_changed(out_css, "\n".join(lines))


def write_display_types_ts(combat: dict[str, Any]) -> None:
    eps = combat["stamina"]["epsilon"]
    content = f"""// AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py — DO NOT EDIT BY HAND
// Client + Server shared types & pure display rounding helpers (ZERO server-only APIs).

export interface SlStaminaDisplayWire {{
    current: number;
    max: number;
    state: number;
    barIndex: number;
    rev: number;
}}

export const SL_DISPLAY_STATE_ENUM = {{
    UNENROLLED: 0,
    GUARDING: 1,
    RECOVERING: 2,
    EXPOSED: 3,
}} as const;

export const SL_MODIFIER_NAMES = {json.dumps(SL_MODIFIER_NAMES, indent=4)} as const;

export const SL_STAMINA_EPSILON = {eps};

/** Round only for native bar display: positive remainder >= 1, max >= displayed current, 0/0 when inactive. */
export function computeDisplayStaminaValues(
    current: number,
    max: number,
    active: boolean,
): {{ current: number; max: number }} {{
    if (!active || max <= SL_STAMINA_EPSILON || current <= SL_STAMINA_EPSILON) {{
        return {{ current: 0, max: 0 }};
    }}
    let dispCurrent = Math.round(current);
    if (dispCurrent < 1) {{
        dispCurrent = 1;
    }}
    let dispMax = Math.round(max);
    if (dispMax < dispCurrent) {{
        dispMax = dispCurrent;
    }}
    return {{ current: dispCurrent, max: dispMax }};
}}
"""
    write_text_if_changed(ADDON_DIR / "src" / "vscripts" / "shared" / "display_types.ts", content)


def write_tuning_generated_ts(
    combat: dict[str, Any],
    arena_cfg: dict[str, Any],
    presentation: dict[str, Any],
    presets_cfg: dict[str, Any],
    encounters: dict,
    art: dict,
) -> None:
    u = combat["units"]
    precache_units = [
        *("npc_sl_" + key for key in art),
        u["commander"]["meleeUnitId"],
        u["commander"]["rangedUnitId"],
        u["enemy"]["meleeUnitId"],
        u["enemy"]["rangedUnitId"],
    ]
    precache_models = sorted({
        *(a["model"] for a in art.values()),
        u["commander"]["meleeModel"],
        u["commander"]["rangedModel"],
        u["enemy"]["meleeModel"],
        u["enemy"]["rangedModel"],
    })
    precache_particles = sorted({
        *(a[key] for a in art.values() for key in ("shot", "death", "ambient") if a.get(key)),
        *stages.FORTRESS_VFX.values(),
        *presentation["particles"].values(),
        *presentation["rallyCosmetics"].values(),
        u["commander"]["rangedProjectileModel"],
        u["enemy"]["rangedProjectileModel"],
    })
    precache = {
        "units": precache_units,
        "models": precache_models,
        "particles": precache_particles,
        "materials": presentation["requiredMaterials"],
        "soundfiles": [
            presentation["soundeventFile"],
            "soundevents/voscripts/game_sounds_vo_announcer_killing_spree.vsndevts",
        ],
    }
    unit_names = {
        "commander": u["commander"]["displayNameZh"],
        "enemy": u["enemy"]["displayNameZh"],
    }

    structures = {key: {k: a[k] for k in ("ambient", "death", "yaw")} for key, a in art.items() if a.get("death")}
    content = (
        "// AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py — DO NOT EDIT BY HAND\n"
        "// Immutable server/shared tuning catalog derived from data/*.toml.\n\n"
        f"export const SL_STRUCTURES = {json.dumps(structures, indent=4)} as const;\n\n"
        f"export const SL_FORTRESS_VFX = {json.dumps(stages.FORTRESS_VFX, indent=4)} as const;\n\n"
        f"export const SL_FORTRESS_BOUNDS = {json.dumps(stages.FORTRESS_BOUNDS, indent=4)} as const;\n\n"
        f"export const SL_ENCOUNTERS = {json.dumps(encounters, indent=4)} as const;\n\n"
        f"export const SL_COMBAT = {json.dumps(combat, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_ABILITY_NAMES: readonly string[] = {json.dumps(list(combat['abilities'].values()))};\n\n"
        f"export const SL_ARENA = {json.dumps(arena_cfg, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_PRESENTATION = {json.dumps(presentation, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_PRESET_ORDER: readonly SlPresetId[] = {json.dumps(presets_cfg['presetOrder'])};\n\n"
        f"export const SL_PRESETS = {json.dumps(presets_cfg['presets'], ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_DEFAULTS = {json.dumps(presets_cfg['defaults'], ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_TACTICAL_ACTIONS = {json.dumps(presets_cfg['tacticalActions'], ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_DIAG_ACTIONS = {json.dumps(presets_cfg['diagnosticActions'], ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_CAL_PROBES = {json.dumps(presets_cfg['calibrationProbes'], ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_PRECACHE = {json.dumps(precache, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UNIT_DISPLAY_NAMES = {json.dumps(unit_names, ensure_ascii=False, indent=4)} as const;\n"
    )
    write_text_if_changed(ADDON_DIR / "src" / "vscripts" / "shared" / "tuning_generated.ts", content)


def write_lab_ui_generated_ts(
    combat: dict[str, Any],
    presets_cfg: dict[str, Any],
    ui_zh: dict[str, str],
    arena: dict[str, Any],
    presentation: dict[str, Any],
    encounters: dict[str, Any],
) -> None:
    ui_presets = []
    for pid in presets_cfg["presetOrder"]:
        p = presets_cfg["presets"][pid]
        ui_presets.append({
            "id": p["id"],
            "name": ui_zh[p["nameKey"]],
            "subtitle": ui_zh[p["subtitleKey"]],
            "commanderForm": p["commanderForm"],
            "enemyForm": p["enemyForm"],
            "commanderPoolEnabled": p["commanderPoolEnabled"],
            "enemyPoolEnabled": p["enemyPoolEnabled"],
            "infiniteHp": p["infiniteHp"],
            "calibrationHold": p["calibrationHold"],
        })
    ui_tactical = [
        {
            "id": a["id"],
            "kind": a["kind"],
            "label": ui_zh[a["labelKey"]],
            "desc": ui_zh[a["descKey"]],
            "sharedCooldownSec": combat["tactical"]["sharedCooldownSec"],
        }
        for a in presets_cfg["tacticalActions"]
    ]
    ui_diag = [
        {"id": a["id"], "label": ui_zh[a["labelKey"]]}
        for a in presets_cfg["diagnosticActions"]
    ]
    ui_cal = [
        {"id": a["id"], "label": ui_zh[a["labelKey"]]}
        for a in presets_cfg["calibrationProbes"]
    ]
    ui_bounds = {
        "cameraMid": arena["anchors"]["cameraMid"]["pos"],
        "openingPanSec": arena["openingPanSec"],
        "gateY": arena["court"]["maxY"],
        "views": arena["views"],
        "recoveryThresholdPct": combat["recovery"]["thresholdPct"],
        "attackDamageMin": combat["units"]["minAttackDamage"],
        "attackDamageStep": presets_cfg["defaults"]["attackDamageStep"],
        "attackDamageStepLarge": presets_cfg["defaults"]["attackDamageStepLarge"],
        "seedStep": presets_cfg["defaults"]["seedStep"],
        "seedStepLarge": presets_cfg["defaults"]["seedStepLarge"],
        "attackDamageMax": combat["units"]["maxAttackDamage"],
        "attackSpeedMin": combat["attackSpeed"]["minTotal"],
        "attackSpeedMax": combat["attackSpeed"]["maxTotal"],
        "attackSpeedStep": combat["attackSpeed"]["step"],
        "attackSpeedQuickChoices": combat["attackSpeed"]["quickChoices"],
        "staminaBasePctMin": combat["stamina"]["capacityPctMin"],
        "staminaBasePctMax": combat["stamina"]["capacityPctMax"],
        "staminaBasePctStep": combat["stamina"]["capacityPctStep"],
        "commanderChanceCapPct": combat["defense"]["commanderTotalChanceCapPct"],
        "enemyChanceCapPct": combat["defense"]["enemyTotalChanceCapPct"],
        "chanceStepSmall": presets_cfg["defaults"]["chanceStepSmall"],
        "chanceStepLarge": presets_cfg["defaults"]["chanceStepLarge"],
        "seedMin": combat["rng"]["minSeed"],
        "seedMax": combat["rng"]["maxSeed"],
        "defaultSeed": combat["rng"]["defaultSeed"],
        "barCount": combat["stamina"]["barCount"],
        "recoveryWindowSec": combat["recovery"]["windowSec"],
        "exposureDurationSec": combat["recovery"]["exposureDurationSec"],
        "hudMaxInteractiveY": presets_cfg["defaults"]["hudMaxInteractiveY"],
        "fortress": {
            **stages.FORTRESS_BOUNDS,
            "heartUnitHp": encounters["fortress"]["heart_unit_hp"],
            "defaults": {
                "difficulty": "base",
                "heroPreset": "early",
                "streakThresholds": list(encounters["fortress"]["streak_thresholds"]),
                "streakTierDamage": list(encounters["fortress"]["streak_tier_damage"]),
                "cleanupAllyAtkMult": encounters["fortress"]["cleanup_ally_atk_mult"],
                "base": {
                    "ourHeartHp": encounters["fortress"]["base"]["our_heart_hp"],
                    "enemyHeartHp": encounters["fortress"]["base"]["enemy_heart_hp"],
                    "missPenalty": encounters["fortress"]["base"]["miss_penalty"],
                    "fallbackWaveSec": encounters["fortress"]["base"]["fallback_wave_sec"],
                },
                "mega": {
                    "ourHeartHp": encounters["fortress"]["mega"]["our_heart_hp"],
                    "enemyHeartHp": encounters["fortress"]["mega"]["enemy_heart_hp"],
                    "missPenalty": encounters["fortress"]["mega"]["miss_penalty"],
                    "fallbackWaveSec": encounters["fortress"]["mega"]["fallback_wave_sec"],
                },
            },
            "heroPresets": {
                "earlyHp": encounters["fortress"]["hero_presets"]["early_hp"],
                "earlyAtk": encounters["fortress"]["hero_presets"]["early_atk"],
                "lateHp": encounters["fortress"]["hero_presets"]["late_hp"],
                "lateAtk": encounters["fortress"]["hero_presets"]["late_atk"],
                "bat": encounters["fortress"]["hero_presets"]["bat"],
                "attackSpeed": encounters["fortress"]["hero_presets"]["attack_speed"],
                "moveSpeed": encounters["fortress"]["hero_presets"]["move_speed"],
            },
        },
    }
    ui_units = {
        "commanderName": combat["units"]["commander"]["displayNameZh"],
        "enemyName": combat["units"]["enemy"]["displayNameZh"],
    }

    content = (
        "// AUTO-GENERATED by addons/stamina_lab/scripts/build_lab.py — DO NOT EDIT BY HAND\n"
        "// Static Panorama UI labels, preset metadata, probes, and bounds derived from data/*.toml.\n\n"
        f"export const SL_UI_STRINGS = {json.dumps(ui_zh, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_PRESETS = {json.dumps(ui_presets, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_TACTICAL_ACTIONS = {json.dumps(ui_tactical, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_DIAG_ACTIONS = {json.dumps(ui_diag, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_CAL_PROBES = {json.dumps(ui_cal, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_BOUNDS = {json.dumps(ui_bounds, ensure_ascii=False, indent=4)} as const;\n\n"
        f"export const SL_UI_UNITS = {json.dumps(ui_units, ensure_ascii=False, indent=4)} as const;\n"
    )
    write_text_if_changed(ADDON_DIR / "src" / "panorama" / "generated" / "lab_ui_generated.ts", content)


def orchestrate_arena_vmap(raw_arena: dict[str, Any], layout: dict, *, skip_maps: bool) -> None:
    map_name = str(raw_arena["map"]["name"])
    vmap_path = ADDON_DIR / "content" / "maps" / f"{map_name}.vmap"
    tex_dir = ADDON_DIR / "content" / "maps" / map_name
    mat_dir = ADDON_DIR / "content" / "materials" / "stamina_lab"
    required_files = [
        vmap_path,
        *fortress_carnival.outputs(),
        *lair_highlands.outputs(),
        ADDON_DIR / "game" / "resource" / "overviews" / f"{map_name}.txt",
        *(tex_dir / f"{stem}.{ext}" for stem in ("fog_opacity_map", "fog_flow_map", "water_flow_map") for ext in ("tga", "vtex")),
        *(
            mat_dir / f"{fn}"
            for fn in (
                *(f"{stem}.vmat" for stem in arena_builder.COURT_TEXTURES),
                "arena_cedar.vmat",
                "fortress_lens.vmat",
                "arena_cedar_color.png",
                "arena_slate_floor_normal.png",
                "arena_slate_floor_refl.png",
                "arena_brass_inlay.vmat",
                "arena_brass_inlay_color.png",
                "arena_stone_step.vmat",
                "arena_stone_step_color.png",
                "arena_lantern.vmat",
                "arena_lantern_color.png",
            )
        ),
    ]
    hash_inputs = [
        *fortress_carnival.inputs(),
        *lair_highlands.inputs(),
        ADDON_DIR / "data" / "arena.toml",
        ADDON_DIR / "data" / "stages.toml",
        SCRIPTS_DIR / "stages.py",
        *sorted(SCRIPTS_DIR.glob("fortress*.py")),
        *sorted(SCRIPTS_DIR.glob("lair*.py")),
        SCRIPTS_DIR / "arena.py",
        SCRIPTS_DIR / "court.py",
        SCRIPTS_DIR / "perimeter.py",
        SCRIPTS_DIR / "mountains.py",
        SCRIPTS_DIR / "garden.py",
        SCRIPTS_DIR / "belfry.py",
        SCRIPTS_DIR / "galleries.py",
        SCRIPTS_DIR / "approach.py",
        MAPGEN_DIR / "terrain_inlay.py",
        *(ADDON_DIR / "content/particles/stamina_lab" / f"{stem}.vpcf"
          for stem in ("sl_maple_drift", "sl_bank_mist", "sl_rain_ripple", "sl_lantern_light", "sl_eave_rain")),
        *(mat_dir / name for name in sorted(set(arena_builder.COURT_TEXTURES.values()))),
        MAPGEN_DIR / "dmx_v9_codec.py",
        MAPGEN_DIR / "home_sanctuary_vmap.py",
        MAPGEN_DIR / "map_helpers.py",
    ]
    digest = hashlib.sha256()
    for p in hash_inputs:
        if not p.is_file():
            if p.is_relative_to(lair_highlands.TAVERN):
                raise ValueError(f"Missing Tavern triangle source {p}. Generate ot_biome_9 with "
                                 "addons/outworld_tavern/scripts/build_dota742_maps.py first.")
            raise ValueError(f"Missing required map builder input: {p}")
        digest.update(p.name.encode("utf-8"))
        digest.update(p.read_bytes())
    hex_digest = digest.hexdigest()

    stamp_path = REPO_ROOT / ".cache" / "stamina_lab" / f"{map_name}.sha256"
    up_to_date = (
        stamp_path.is_file()
        and stamp_path.read_text(encoding="utf-8").strip() == hex_digest
        and all(f.is_file() for f in required_files)
    )
    if not up_to_date:
        if skip_maps:
            raise ValueError(
                "Stamina Lab map inputs changed or generated terrain is missing. "
                "Run `./arcade build stamina_lab --vis` to rebuild the map."
            )
        arena_builder.build_arena_vmap(raw_arena, layout, ADDON_DIR)
        write_text_if_changed(stamp_path, hex_digest + "\n")

    if skip_maps:
        compiled_vpk = ADDON_DIR / "game" / "maps" / f"{map_name}.vpk"
        if not compiled_vpk.is_file() or compiled_vpk.stat().st_mtime_ns < vmap_path.stat().st_mtime_ns:
            raise ValueError(
                f"Compiled {compiled_vpk.relative_to(REPO_ROOT)} is missing or older than "
                f"{vmap_path.relative_to(REPO_ROOT)}. Run `./arcade build stamina_lab --vis`."
            )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-maps", action="store_true", help="Skip VMAP generation if geometry is unchanged.")
    parser.add_argument(
        "--codegen-only",
        action="store_true",
        help="Validate data and emit KV/localization/CSS/TS catalogs without building or checking VMAP.",
    )
    parser.add_argument(
        "--allow-missing-media",
        action="store_true",
        help="Debug-only flag for parallel wave verification before media-artisan lands particles/audio.",
    )
    args = parser.parse_args()

    data_dir = ADDON_DIR / "data"
    raw_combat = _load_toml(data_dir / "combat.toml")
    raw_arena = _load_toml(data_dir / "arena.toml")
    raw_pres = _load_toml(data_dir / "presentation.toml")
    raw_presets = _load_toml(data_dir / "presets.toml")
    raw_loc_zh = _load_toml(data_dir / "ui" / "localization_zh.toml")
    raw_loc_en = _load_toml(data_dir / "ui" / "localization_en.toml")

    combat = validate_combat(raw_combat)
    arena_cfg = validate_arena(raw_arena, combat)
    layout = _load_toml(data_dir / "stages.toml")
    arena_cfg["views"] = stages.validate_stages(layout, raw_arena)
    arena_cfg["stages"] = layout
    validate_addoninfo(arena_cfg["mapName"])

    raw_ui_zh = _require_table(raw_loc_zh, "ui", "localization_zh.toml", "root")
    presets_cfg = validate_presets(raw_presets, combat, set(raw_ui_zh.keys()))
    encounters = _load_toml(data_dir / "encounters.toml")
    stages.validate_encounters(encounters, presets_cfg["presets"])
    art = stages.art_catalog()
    loc_vars = build_loc_vars(combat, presets_cfg)
    zh_tokens, ui_zh = resolve_localization(
        raw_loc_zh, loc_vars, "localization_zh.toml", require_ui=True, enforce_zh_unit_names=True
    )
    en_tokens, _ = resolve_localization(
        raw_loc_en, loc_vars, "localization_en.toml", require_ui=False, enforce_zh_unit_names=False
    )

    ability_tokens = {
        f"DOTA_Tooltip_ability_{name}{suffix}"
        for name in combat["abilities"].values() for suffix in ("", "_Description")
    }
    for language, tokens in (("zh", zh_tokens), ("en", en_tokens)):
        missing = ability_tokens.difference(dict(tokens))
        if missing:
            raise ValueError(f"localization_{language}.toml is missing native tooltips: {sorted(missing)}")

    presentation = validate_presentation(raw_pres, combat, allow_missing_media=args.allow_missing_media)

    sync_allowlisted_helpers()
    for key, unit in art.items():
        if not ZH_UNIT_NAME_RE.fullmatch(unit["zh"]):
            raise ValueError(f"Invalid Chinese name for {key}")
        zh_tokens.append(("npc_sl_" + key, unit["zh"]))
        en_tokens.append(("npc_sl_" + key, unit["en"]))
    if not args.codegen_only:
        orchestrate_arena_vmap(raw_arena, layout, skip_maps=args.skip_maps)
    write_units_kv(combat, encounters, art)
    write_abilities_kv(combat)
    write_localization_file("schinese", zh_tokens)
    write_localization_file("english", en_tokens)
    write_hud_fontsizes_css()
    write_display_types_ts(combat)
    write_tuning_generated_ts(combat, arena_cfg, presentation, presets_cfg, encounters, art)
    write_lab_ui_generated_ts(combat, presets_cfg, ui_zh, arena_cfg, presentation, encounters)

    print(
        f"[stamina_lab] build_lab OK: 3 stages, 4 unit forms, {len(art)} field units, {len(combat['abilities'])} lab abilities, {len(presets_cfg['presetOrder'])} presets "
        f"(full enemy HP after {combat['stamina']['barCount']} breaks ~{presets_cfg['fullPresetAnalyticalRemainingHp']:.1f}, "
        f"Commander HP lower estimate ~{presets_cfg['fullPresetCommanderHp']:.1f}), "
        f"{len(presentation['particles'])} particle roots, {sum(len(v) for v in presentation['sounds'].values())} sound events.",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except ValueError as exc:
        print(f"[stamina_lab] VALIDATION ERROR — {exc}", file=sys.stderr)
        raise SystemExit(1)
