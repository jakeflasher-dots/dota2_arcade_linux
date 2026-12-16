"""Emit `src/vscripts/shared/innate_vfx_generated.ts`: per-Commander curated/olden innate VFX themes.

Sources in `data/balance/innate_assignments.toml`:
- Generalized `[innate_vfx.<innate_id>.*]` with 2-tier build-time inheritance (`default -> hero.<hero_npc>`)
- Legacy `[spellblade_surge_vfx.*]` (kept 100% backward-compatible until Wave 2 migrates it)

The generated module has `0` imports so `@both` modifiers can resolve identical themes on Server and Client VMs.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

from codegen_common import ts_literal, ts_str, write_text_if_changed
from roster.ability_pfx_overrides import (
    AbilityPfxPlan,
    VpcfTraits,
    _collect_non_overhaul_vpcfs,
    _infer_hero_from_vpcf_path,
    _strip_ts_comments_preserve_lines,
    inspect_vpcf_traits,
    resolve_commander_ability_pfx_plan,
)

from .context import CodegenContext

_SURGE_INNATE = "ot_innate_spellblade_surge"
_SURGE_SECTION = "spellblade_surge_vfx"
_INNATE_VFX_SECTION = "innate_vfx"

_LEGACY_PARTICLE_FIELDS = ("ambient", "burst", "splash")
_LEGACY_CP_LIST_FIELDS = ("burst_target_cps", "splash_pos_cps")
_LEGACY_ALL_FIELDS = (*_LEGACY_PARTICLE_FIELDS, *_LEGACY_CP_LIST_FIELDS, "splash_radius_cp", "sound", "soundfile")

_GEN_PARTICLE_FIELDS = ("ambient", "ground_loop", "burst", "splash", "ally_burst", "projectile")
_GEN_CP_LIST_FIELDS = ("ground_loop_cps", "burst_target_cps", "splash_pos_cps", "ally_burst_target_cps")
_GEN_ALL_FIELDS = (*_GEN_PARTICLE_FIELDS, *_GEN_CP_LIST_FIELDS, "splash_radius_cp", "sound", "soundfile", "texture")

_EMPTY_GEN_THEME: dict[str, Any] = {
    "ambient": "",
    "ground_loop": "",
    "ground_loop_cps": [],
    "burst": "",
    "burst_target_cps": [],
    "splash": "",
    "splash_pos_cps": [],
    "splash_radius_cp": 0,
    "ally_burst": "",
    "ally_burst_target_cps": [],
    "projectile": "",
    "sound": "",
    "soundfile": "",
    "texture": "",
}

# Mjollnir / Relic Vault signature Overload VFX must never return as an innate VFX theme.
_BANNED_PARTICLE_PARTS = ("stormspirit_overload",)
# Overridden on disk to an infinite looping debuff (`slardar_crush_entity_tako_gold`), never safe as a one-shot burst/splash.
_BANNED_ONESHOT_EXACT = frozenset({
    "particles/units/heroes/hero_slardar/slardar_crush_entity.vpcf",
})

# Legacy `[spellblade_surge_vfx.*]` allowlist disabled in Wave 2 after migrating all 13 innates to `[innate_vfx.*]`.
_WAVE_TRANSITION_ALLOWLIST_LEGACY_SURGE = False


def _err(section: str, where: str, msg: str) -> ValueError:
    return ValueError(f"innate_assignments.toml [{section}.{where}]: {msg}")


def _check_particle(section: str, where: str, field: str, val: Any) -> str:
    if not isinstance(val, str):
        raise _err(section, where, f"{field} must be a string (\"\" disables), got {val!r}")
    path = val.strip()
    if path == "":
        return ""
    if field == "projectile" and path == "__hero_ranged__":
        return path
    if not path.startswith("particles/") or not path.endswith(".vpcf"):
        raise _err(section, where, f"{field} must be a 'particles/...vpcf' path or \"\", got {path!r}")
    for part in _BANNED_PARTICLE_PARTS:
        if part in path:
            raise _err(section, where, f"{field} {path!r} reuses Mjollnir's Overload VFX; pick a themed particle")
    if field in ("burst", "splash", "ally_burst") and path in _BANNED_ONESHOT_EXACT:
        raise _err(section, where, f"{field} {path!r} resolves to a looping debuff on disk and leaks permanently as a one-shot")
    return path


def _check_cp_list(section: str, where: str, field: str, val: Any) -> list[int]:
    if not isinstance(val, list):
        raise _err(section, where, f"{field} must be a list of control point integers 1..63, got {val!r}")
    out: list[int] = []
    for cp in val:
        if isinstance(cp, bool) or not isinstance(cp, int) or cp < 1 or cp > 63:
            raise _err(section, where, f"{field} entries must be integers 1..63, got {cp!r}")
        if cp in out:
            raise _err(section, where, f"{field} lists control point {cp} twice")
        out.append(cp)
    return out


def _resolve_theme(
    section: str,
    where: str,
    raw: dict[str, Any],
    base: dict[str, Any] | None,
    *,
    legacy_surge: bool = False,
) -> dict[str, Any]:
    allowed_fields = _LEGACY_ALL_FIELDS if legacy_surge else _GEN_ALL_FIELDS
    particle_fields = _LEGACY_PARTICLE_FIELDS if legacy_surge else _GEN_PARTICLE_FIELDS
    cp_list_fields = _LEGACY_CP_LIST_FIELDS if legacy_surge else _GEN_CP_LIST_FIELDS

    unknown = sorted(set(raw) - set(allowed_fields))
    if unknown:
        raise _err(section, where, f"unknown field(s) {unknown}; allowed: {list(allowed_fields)}")
    if legacy_surge and base is None:
        missing = [f for f in _LEGACY_ALL_FIELDS if f not in raw]
        if missing:
            raise _err(section, where, f"default theme must define every field; missing {missing}")

    merged: dict[str, Any] = dict(_EMPTY_GEN_THEME)
    if base is not None:
        merged.update(base)
    merged.update(raw)

    theme: dict[str, Any] = dict(_EMPTY_GEN_THEME)
    for field in particle_fields:
        theme[field] = _check_particle(section, where, field, merged[field])
    for field in cp_list_fields:
        theme[field] = _check_cp_list(section, where, field, merged[field])

    rad_cp = merged["splash_radius_cp"]
    if isinstance(rad_cp, bool) or not isinstance(rad_cp, int) or rad_cp < 0 or rad_cp > 63:
        raise _err(section, where, f"splash_radius_cp must be an integer 0..63 (0 disables), got {rad_cp!r}")
    if rad_cp != 0 and rad_cp in theme["splash_pos_cps"]:
        raise _err(section, where, f"splash_radius_cp {rad_cp} also appears in splash_pos_cps")
    theme["splash_radius_cp"] = rad_cp

    if theme["ground_loop"] == "" and theme["ground_loop_cps"]:
        raise _err(section, where, "ground_loop_cps needs a ground_loop particle")
    if theme["burst"] == "" and theme["burst_target_cps"]:
        raise _err(section, where, "burst_target_cps needs a burst particle")
    if theme["ally_burst"] == "" and theme["ally_burst_target_cps"]:
        raise _err(section, where, "ally_burst_target_cps needs an ally_burst particle")
    if theme["splash"] == "" and (theme["splash_pos_cps"] or rad_cp != 0):
        raise _err(section, where, "splash_pos_cps / splash_radius_cp need a splash particle")

    sound = merged["sound"]
    soundfile = merged["soundfile"]
    if not isinstance(sound, str) or not isinstance(soundfile, str):
        raise _err(section, where, "sound and soundfile must be strings")
    sound = sound.strip()
    soundfile = soundfile.strip()
    if (sound == "") != (soundfile == ""):
        raise _err(section, where, "sound and soundfile must both be set or both be \"\"")
    if soundfile and (not soundfile.startswith("soundevents/") or not soundfile.endswith(".vsndevts")):
        raise _err(section, where, f"soundfile must be a 'soundevents/...vsndevts' path, got {soundfile!r}")
    theme["sound"] = sound
    theme["soundfile"] = soundfile

    texture = merged.get("texture", "")
    if not isinstance(texture, str):
        raise _err(section, where, f"texture must be a string, got {texture!r}")
    theme["texture"] = texture.strip()
    return theme


def resolve_innate_vfx_cascade(cfg: dict[str, Any], ctx: CodegenContext | None = None) -> dict[str, dict[str, Any]]:
    """Resolve `[innate_vfx.<innate_id>.*]` (2-tier `default -> hero.<hero_npc>`) and legacy `[spellblade_surge_vfx.*]`.

    Returns `{innate_id: {"default": theme, "by_unit": {hero: theme}, "tiers": [...], "is_legacy": bool}}`.
    """
    _ = ctx
    assignments = cfg.get("assignments")
    if not isinstance(assignments, dict):
        raise ValueError("innate_assignments.toml: [assignments] must be a table")
    heroes_by_innate: dict[str, set[str]] = {}
    for raw_h, raw_ab in assignments.items():
        h_npc = str(raw_h).strip()
        ab_nm = str(raw_ab).strip()
        if h_npc and ab_nm:
            heroes_by_innate.setdefault(ab_nm, set()).add(h_npc)

    resolved: dict[str, dict[str, Any]] = {}

    # 1. Generalized `[innate_vfx.<innate_id>.*]` tables.
    raw_gen = cfg.get(_INNATE_VFX_SECTION)
    if raw_gen is not None:
        if not isinstance(raw_gen, dict):
            raise ValueError(f"innate_assignments.toml: [{_INNATE_VFX_SECTION}] must be a table")
        for innate_id in sorted(raw_gen):
            sub = raw_gen[innate_id]
            sec_label = f"{_INNATE_VFX_SECTION}.{innate_id}"
            if not isinstance(sub, dict) or not isinstance(sub.get("default"), dict):
                raise ValueError(f"innate_assignments.toml: [{sec_label}.default] theme table is required")
            assigned_heroes = heroes_by_innate.get(innate_id, set())
            if not assigned_heroes and not innate_id.startswith("ot_innate_"):
                raise ValueError(f"innate_assignments.toml: [{sec_label}] has no heroes assigned in [assignments]")

            unknown_top = [
                k for k in sorted(sub)
                if k not in ("default", "hero") and not k.startswith("npc_dota_hero_")
            ]
            if unknown_top:
                raise ValueError(
                    f"innate_assignments.toml: [{sec_label}] unknown subsection(s) {unknown_top}; "
                    "expected default, hero.<hero_npc>"
                )

            default_theme = _resolve_theme(sec_label, "default", sub["default"], None, legacy_surge=False)
            tiers: list[tuple[str, str, dict[str, Any]]] = [("default", "", default_theme)]

            # Tier 2: hero.<hero_npc> (plus optional direct npc_dota_hero_* shorthand)
            raw_hero_overrides: dict[str, dict[str, Any]] = {}
            raw_heroes = sub.get("hero")
            if raw_heroes is not None:
                if not isinstance(raw_heroes, dict):
                    raise _err(sec_label, "hero", "must be a table of hero overrides")
                for h_npc, htbl in sorted(raw_heroes.items()):
                    if not isinstance(htbl, dict):
                        raise _err(sec_label, f"hero.{h_npc}", "must be a table")
                    raw_hero_overrides[h_npc] = htbl
            for k, v in sorted(sub.items()):
                if k.startswith("npc_dota_hero_"):
                    if not isinstance(v, dict):
                        raise _err(sec_label, k, "must be a table")
                    if k in raw_hero_overrides:
                        raise _err(sec_label, k, f"duplicate hero override for {k!r} in hero.{k} and {k}")
                    raw_hero_overrides[k] = v

            for h_npc in sorted(raw_hero_overrides):
                if h_npc not in assigned_heroes:
                    raise _err(sec_label, f"hero.{h_npc}", f"hero is not assigned {innate_id!r} in [assignments]")

            by_unit: dict[str, dict[str, Any]] = {}
            for h_npc in sorted(assigned_heroes):
                if h_npc in raw_hero_overrides:
                    h_theme = _resolve_theme(
                        sec_label, f"hero.{h_npc}", raw_hero_overrides[h_npc], default_theme, legacy_surge=False
                    )
                    by_unit[h_npc] = h_theme
                    tiers.append(("hero", h_npc, h_theme))

            resolved[innate_id] = {
                "default": default_theme,
                "by_unit": by_unit,
                "tiers": tiers,
                "is_legacy": False,
            }

    # 2. Legacy `[spellblade_surge_vfx.*]` fallback (kept 100% compatible until Wave 2 migration).
    raw_legacy = cfg.get(_SURGE_SECTION)
    if _SURGE_INNATE not in resolved:
        if not isinstance(raw_legacy, dict) or not isinstance(raw_legacy.get("default"), dict):
            raise ValueError(
                f"innate_assignments.toml: [{_SURGE_SECTION}.default] or [{_INNATE_VFX_SECTION}.{_SURGE_INNATE}.default] is required"
            )
        surge_heroes = heroes_by_innate.get(_SURGE_INNATE, set())
        default_surge = _resolve_theme(_SURGE_SECTION, "default", raw_legacy["default"], None, legacy_surge=True)
        tiers_legacy: list[tuple[str, str, dict[str, Any]]] = [("default", "", default_surge)]
        by_hero: dict[str, dict[str, Any]] = {}
        for key in sorted(raw_legacy):
            if key == "default":
                continue
            raw = raw_legacy[key]
            if not isinstance(raw, dict):
                raise _err(_SURGE_SECTION, key, "must be a table")
            if key not in surge_heroes:
                raise _err(_SURGE_SECTION, key, f"hero is not assigned {_SURGE_INNATE!r} in [assignments]")
            # Merge against validated `default_surge` (fixes raw-dict inheritance bug).
            h_theme = _resolve_theme(_SURGE_SECTION, key, raw, default_surge, legacy_surge=True)
            by_hero[key] = h_theme
            tiers_legacy.append(("hero", key, h_theme))
        resolved[_SURGE_INNATE] = {
            "default": default_surge,
            "by_unit": by_hero,
            "tiers": tiers_legacy,
            "is_legacy": True,
        }

    return resolved


def validate_innate_vfx_binary_invariants(
    resolved: dict[str, dict[str, Any]],
    pak: Any,
    addon_dir: Path,
    pfx_plan: AbilityPfxPlan,
    traits_cache: dict[str, VpcfTraits],
    non_oh_vpcfs: set[str],
    overhaul_vpcfs: set[str],
) -> None:
    """Enforce all 8 binary KV3 & cross-system invariants on resolved innate VFX themes."""
    strict_errors: list[str] = []
    transition_suppressed = 0
    seen_innate_owner: dict[str, str] = {}

    for innate_id, entry in sorted(resolved.items()):
        is_legacy_allow = bool(entry.get("is_legacy")) and _WAVE_TRANSITION_ALLOWLIST_LEGACY_SURGE

        def _record(where: str, msg: str, *, force_strict: bool = False) -> None:
            nonlocal transition_suppressed
            if force_strict or not is_legacy_allow:
                strict_errors.append(f"[{innate_id}.{where}] {msg}")
            else:
                transition_suppressed += 1

        for tier_kind, tier_key, theme in entry["tiers"]:
            where = tier_kind if not tier_key else f"{tier_kind}.{tier_key}"
            sf = theme.get("soundfile", "")
            if sf and (sf + "_c") not in pak and (sf.lower() + "_c") not in pak and not (addon_dir / "game" / (sf + "_c")).is_file():
                _record(where, f"missing soundfile in pak01_dir.vpk: {sf!r}", force_strict=True)

            slot_configs = (
                ("ambient", frozenset({0}), 12),
                ("ground_loop", frozenset({0, *theme["ground_loop_cps"]}), 6),
                ("burst", frozenset({0, *theme["burst_target_cps"]}), 6),
                ("ally_burst", frozenset({0, *theme["ally_burst_target_cps"]}), 6),
                (
                    "splash",
                    frozenset({
                        0,
                        *theme["splash_pos_cps"],
                        *([theme["splash_radius_cp"]] if theme["splash_radius_cp"] > 0 else []),
                    }),
                    6,
                ),
                ("projectile", frozenset({0, 1, 2, 3, 9}), 12),
            )
            for slot_name, bound_cps, max_nodes in slot_configs:
                vpcf = theme.get(slot_name, "")
                if not vpcf or vpcf == "__hero_ranged__":
                    continue

                # Missing compiled particle or empty VPK null stub is ALWAYS fatal; missing children strict for [innate_vfx.*].
                traits = inspect_vpcf_traits(pak, vpcf, addon_dir, traits_cache)
                if traits.is_null_stub:
                    _record(
                        where,
                        f"{slot_name} {vpcf!r} resolves to an empty VPK null stub",
                        force_strict=True,
                    )
                if traits.missing_children:
                    _record(
                        where,
                        f"{slot_name} {vpcf!r} has missing enabled child particle(s) {sorted(traits.missing_children)}",
                    )

                # 1. Looping vs finite lifecycle parity.
                if slot_name in ("ambient", "ground_loop"):
                    if not traits.is_looping:
                        _record(where, f"{slot_name} {vpcf!r} must be continuous looping (is_looping=True)")
                elif slot_name in ("burst", "splash", "ally_burst"):
                    if traits.is_looping:
                        _record(where, f"{slot_name} {vpcf!r} is looping and will leak permanently as a one-shot")
                    if traits.max_finite_duration_sec > 3.5:
                        _record(
                            where,
                            f"{slot_name} {vpcf!r} finite duration {traits.max_finite_duration_sec}s exceeds 3.5s budget",
                        )
                elif slot_name == "projectile":
                    if 3 not in traits.cps_used:
                        _record(where, f"projectile {vpcf!r} missing CP3 required by Dota projectile engine")

                # 2. Ambient (`GetEffectName`) CP0-only check.
                if slot_name == "ambient":
                    bad_amb_cps = traits.cps_used - {0, 60, 61, 62}
                    if bad_amb_cps:
                        _record(
                            where,
                            f"ambient {vpcf!r} reads non-CP0 spatial CPs {sorted(bad_amb_cps)} (unsafe in GetEffectName)",
                        )

                # 3. Custom attachments, vsnap refs, and unguarded model_lock.
                if traits.custom_attachments:
                    _record(where, f"{slot_name} {vpcf!r} requires custom_attachments {sorted(traits.custom_attachments)}")
                if traits.vsnap_refs:
                    _record(where, f"{slot_name} {vpcf!r} references rig-specific .vsnap {sorted(traits.vsnap_refs)}")
                if traits.has_model_lock and (
                    tier_kind == "default"
                    or slot_name in ("ambient", "burst", "splash", "ally_burst", "ground_loop")
                ):
                    _record(where, f"{slot_name} {vpcf!r} has has_model_lock=True (unsafe on arbitrary/OMG rigs)")

                # 4. Block disk-overridden or null-stubbed vanilla paths (CM047/CM113 hijack prevention).
                if vpcf in pfx_plan.vpcf_overrides or vpcf in pfx_plan.null_stub_overrides:
                    _record(
                        where,
                        f"{slot_name} {vpcf!r} is overwritten on disk by Commander/Item override; use an unoverridden econ/seasonal path",
                    )

                # 5. Spatial CP coverage.
                if slot_name in ("ground_loop", "burst", "splash", "ally_burst"):
                    unbound_cps = (traits.cps_used - {0, 60, 61, 62}) - bound_cps
                    if unbound_cps:
                        _record(
                            where,
                            f"{slot_name} {vpcf!r} leaves spatial CPs {sorted(unbound_cps)} unbound (bound={sorted(bound_cps)})",
                        )

                # 6. Cross-hero borrowing guard.
                inferred_hero = _infer_hero_from_vpcf_path(vpcf)
                if inferred_hero:
                    if tier_kind == "default":
                        _record(
                            where,
                            f"{slot_name} {vpcf!r} is hero-owned ({inferred_hero}) and forbidden in {tier_kind} tier",
                        )
                    elif tier_kind == "hero" and inferred_hero != tier_key:
                        _record(
                            where,
                            f"{slot_name} {vpcf!r} belongs to {inferred_hero}, not {tier_key}",
                        )

                # 7. Cross-system collision & cross-innate uniqueness.
                if vpcf in non_oh_vpcfs:
                    _record(where, f"{slot_name} {vpcf!r} collides with non-overhaul VFX (items/relics/bosses/edicts)")
                if vpcf in overhaul_vpcfs:
                    _record(where, f"{slot_name} {vpcf!r} collides with an overhaul ability VFX")
                prev_innate = seen_innate_owner.get(vpcf)
                if prev_innate is not None and prev_innate != innate_id:
                    _record(where, f"{slot_name} {vpcf!r} is duplicated across innates {prev_innate!r} and {innate_id!r}")
                else:
                    seen_innate_owner[vpcf] = innate_id

                # 8. Node count budget.
                if traits.node_count > max_nodes:
                    _record(
                        where,
                        f"{slot_name} {vpcf!r} node_count={traits.node_count} exceeds budget <= {max_nodes}",
                    )

    if strict_errors:
        preview = "\n  - ".join(strict_errors[:20])
        more = f"\n  ... (+{len(strict_errors) - 20} more)" if len(strict_errors) > 20 else ""
        raise ValueError(
            f"validate_innate_vfx_binary_invariants failed ({len(strict_errors)} violation(s)):\n  - {preview}{more}"
        )
    if transition_suppressed:
        print(
            f"[wave0-transition] validate_innate_vfx_binary_invariants: "
            f"{transition_suppressed} legacy [spellblade_surge_vfx] finding(s) tracked until Wave 2 migration"
        )


def _legacy_surge_theme_ts(theme: dict[str, Any]) -> str:
    return ts_literal({
        "ambient": theme["ambient"],
        "burst": theme["burst"],
        "burstTargetCps": theme["burst_target_cps"],
        "splash": theme["splash"],
        "splashPosCps": theme["splash_pos_cps"],
        "splashRadiusCp": theme["splash_radius_cp"],
        "sound": theme["sound"],
    })


def _gen_theme_ts(theme: dict[str, Any]) -> str:
    return ts_literal({
        "ambient": theme["ambient"],
        "groundLoop": theme["ground_loop"],
        "groundLoopCps": theme["ground_loop_cps"],
        "burst": theme["burst"],
        "burstTargetCps": theme["burst_target_cps"],
        "splash": theme["splash"],
        "splashPosCps": theme["splash_pos_cps"],
        "splashRadiusCp": theme["splash_radius_cp"],
        "allyBurst": theme["ally_burst"],
        "allyBurstTargetCps": theme["ally_burst_target_cps"],
        "projectile": theme["projectile"],
        "sound": theme["sound"],
        "texture": theme["texture"],
    })


def _collect_overhaul_only_vpcfs(addon_dir: Path) -> set[str]:
    ab_dir = addon_dir / "src" / "vscripts" / "units" / "abilities"
    out: set[str] = set()
    if not ab_dir.is_dir():
        return out
    for fp in sorted(ab_dir.glob("ot_overhaul_*.ts")):
        txt = _strip_ts_comments_preserve_lines(fp.read_text(encoding="utf-8", errors="replace"))
        out.update(re.findall(r"particles/[a-zA-Z0-9_/.-]+\.vpcf", txt))
    return out


def emit_innate_vfx_catalog(ctx: CodegenContext) -> None:
    path = ctx.data_dir / "balance" / "innate_assignments.toml"
    if not path.is_file():
        raise ValueError(f"Missing required innate assignment catalog: {path}")
    with path.open("rb") as stream:
        cfg = tomllib.load(stream)

    resolved = resolve_innate_vfx_cascade(cfg, ctx)
    pfx_plan = resolve_commander_ability_pfx_plan(ctx.addon_dir, ctx.pak, ctx.commanders_rows)
    non_oh_vpcfs = _collect_non_overhaul_vpcfs(ctx.addon_dir)
    overhaul_vpcfs = _collect_overhaul_only_vpcfs(ctx.addon_dir)
    validate_innate_vfx_binary_invariants(
        resolved, ctx.pak, ctx.addon_dir, pfx_plan, pfx_plan.traits_cache, non_oh_vpcfs, overhaul_vpcfs
    )

    surge_entry = resolved[_SURGE_INNATE]
    surge_default = surge_entry["default"]
    surge_by_hero: dict[str, dict[str, Any]] = surge_entry["by_unit"]

    surge_particles: list[str] = []
    surge_soundfiles: list[str] = []
    for theme in (surge_default, *surge_by_hero.values()):
        for field in _LEGACY_PARTICLE_FIELDS:
            p = theme[field]
            if p and p not in surge_particles:
                surge_particles.append(p)
        sf = theme["soundfile"]
        if sf and sf not in surge_soundfiles:
            surge_soundfiles.append(sf)

    all_particles: list[str] = []
    all_soundfiles: list[str] = []
    for entry in resolved.values():
        for theme in (entry["default"], *entry["by_unit"].values()):
            for field in _GEN_PARTICLE_FIELDS:
                p = theme[field]
                if p and p != "__hero_ranged__" and p not in all_particles:
                    all_particles.append(p)
            sf = theme["soundfile"]
            if sf and sf not in all_soundfiles:
                all_soundfiles.append(sf)

    lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "/** `@both` Server + Client Modifier VM curated/olden innate VFX themes (`0` imports). */",
        "",
        "export interface SpellbladeSurgeVfxTheme {",
        "    readonly ambient: string;",
        "    readonly burst: string;",
        "    readonly burstTargetCps: readonly number[];",
        "    readonly splash: string;",
        "    readonly splashPosCps: readonly number[];",
        "    readonly splashRadiusCp: number;",
        "    readonly sound: string;",
        "}",
        "",
        "export interface InnateVfxTheme extends SpellbladeSurgeVfxTheme {",
        "    readonly groundLoop: string;",
        "    readonly groundLoopCps: readonly number[];",
        "    readonly allyBurst: string;",
        "    readonly allyBurstTargetCps: readonly number[];",
        "    readonly projectile: string;",
        "    readonly texture: string;",
        "}",
        "",
        "export interface InnateVfxTable {",
        "    readonly default: InnateVfxTheme;",
        "    readonly byUnit: Readonly<Record<string, InnateVfxTheme | undefined>>;",
        "}",
        "",
        f"export const SPELLBLADE_SURGE_VFX_DEFAULT: SpellbladeSurgeVfxTheme = {_legacy_surge_theme_ts(surge_default)};",
        "",
        "/** Fully resolved per-carrier Spellblade Surge themes keyed by `GetUnitName()`; unlisted carriers use the default. */",
        "export const SPELLBLADE_SURGE_VFX_BY_UNIT: Readonly<Record<string, SpellbladeSurgeVfxTheme | undefined>> = {",
    ]
    for hero, theme in sorted(surge_by_hero.items()):
        lines.append(f"    {ts_str(hero)}: {_legacy_surge_theme_ts(theme)},")
    lines.extend([
        "};",
        "",
        "export const SPELLBLADE_SURGE_VFX_PRECACHE: { readonly particles: readonly string[]; readonly soundfiles: readonly string[] } = {",
        f"    particles: {ts_literal(surge_particles)},",
        f"    soundfiles: {ts_literal(surge_soundfiles)},",
        "};",
        "",
        "/** Generalized 2-tier (`default -> hero`) innate VFX tables keyed by innate ability name. */",
        "export const INNATE_VFX_THEMES: Readonly<Record<string, InnateVfxTable | undefined>> = {",
    ])
    for innate_id, entry in sorted(resolved.items()):
        lines.append(f"    {ts_str(innate_id)}: {{")
        lines.append(f"        default: {_gen_theme_ts(entry['default'])},")
        lines.append("        byUnit: {")
        for hero, theme in sorted(entry["by_unit"].items()):
            lines.append(f"            {ts_str(hero)}: {_gen_theme_ts(theme)},")
        lines.append("        },")
        lines.append("    },")
    lines.extend([
        "};",
        "",
        f"export const SPELLBLADE_SURGE_VFX_THEMES: InnateVfxTable = INNATE_VFX_THEMES[{ts_str(_SURGE_INNATE)}]!;",
        "",
        "export const INNATE_VFX_PRECACHE: { readonly particles: readonly string[]; readonly soundfiles: readonly string[] } = {",
        f"    particles: {ts_literal(all_particles)},",
        f"    soundfiles: {ts_literal(all_soundfiles)},",
        "};",
    ])
    shared_dir = ctx.addon_dir / "src" / "vscripts" / "shared"
    write_text_if_changed(shared_dir / "innate_vfx_generated.ts", "\n".join(lines) + "\n")
