"""Emit `precache_specs.lua`, `ability_specs.lua`, `roster_specs.lua`, and their `.d.ts` ambient declarations."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from arcade_linux.vpk_loadout_lib import (
    DEFAULT_TINY_TREE_MODEL,
    NS_DAY_MODEL,
    NS_DEFAULT_DAY_WEARABLES,
    NS_DEFAULT_NIGHT_WEARABLES,
    NS_NIGHT_MODEL,
    PATCHED_MODEL_REMAP,
    TINY_BASE_ANIM_MODEL,
)
from codegen_common import write_text_if_changed

from .ambient_particles import ambient_driver
from .kv_helpers import (
    NON_ROSTER_CONSTRUCT_ROLES,
    emit_chunked_lua_array,
    emit_chunked_lua_map,
    fmt_construct_wargame_spec_lua,
    fmt_wargame_spec_lua,
    lua_str,
)

if TYPE_CHECKING:
    from .builder import RosterBuilder


def _fmt_bg_dict(d: dict[str, int]) -> str:
    return ("{ " + ", ".join(f"[{lua_str(k)}] = {int(v)}" for k, v in sorted(d.items())) + " }") if d else "{}"


def _fmt_nested_bg_dict(d: dict[str, dict[str, int]]) -> str:
    return ("{ " + ", ".join(f"[{lua_str(m)}] = {_fmt_bg_dict(bd)}" for m, bd in sorted(d.items()) if bd) + " }") if d else "{}"


def _fmt_str_dict(d: dict[str, str]) -> str:
    return ("{ " + ", ".join(f"[{lua_str(k)}] = {lua_str(v)}" for k, v in sorted(d.items()) if v) + " }") if d else "{}"


def _fmt_cp_num(v: float) -> str:
    fv = float(v)
    return str(int(fv)) if fv.is_integer() else f"{fv:g}"


def _fmt_opt_rk_night(obj: dict[str, Any]) -> str:
    parts: list[str] = []
    if obj.get("uid"):
        parts.append(f"uid = {lua_str(obj['uid'])}")
    if obj.get("rk"):
        parts.append(f"rk = {lua_str(obj['rk'])}")
    if obj.get("night_rig"):
        parts.append(f"night_rig = {lua_str(obj['night_rig'])}")
        parts.append(f"night_w = {{ {', '.join(lua_str(m) for m in (obj.get('night_w') or []))} }}")
    return (", " + ", ".join(parts)) if parts else ""


def _emit_precache_and_ability_lua(b: RosterBuilder) -> None:
    startup_models = sorted({
        "models/development/invisiblebox.vmdl",
        "models/props_gameplay/dummy/dummy.vmdl",
        "models/props_gameplay/dummy/dummy_large.vmdl",
        "models/creeps/roshan/roshan.vmdl",
        "models/creeps/nian/nian_creep.vmdl",
        "models/heroes/omniknight/omniknightwings.vmdl",
        "models/creeps/neutral_creeps/n_creep_golem_b/n_creep_golem_b.vmdl",
        "models/items/wraith_king/wk_ti8_creep/wk_ti8_creep_crimson.vmdl",
        "models/heroes/undying/undying_tower.vmdl",
        "models/heroes/pugna/pugna_ward.vmdl",
        "models/heroes/juggernaut/jugg_healing_ward.vmdl",
        "models/heroes/broodmother/spiderling.vmdl",
        "models/creeps/neutral_creeps/n_creep_troll_skeleton/n_creep_skeleton_melee.vmdl",
        "models/props_carnival/carnival_ancient/mesh/carnival_ancient_dire.vmdl",
        "models/props_structures/outpost.vmdl",
        "models/props_gameplay/divine_sentinel/divine_sentinel_cube.vmdl",
        "models/props_structures/dire_column001.vmdl",
        "models/items/visage/ti9_cache_visage_pit_guard_familiar/ti9_cache_visage_pit_guard_familiar.vmdl",
        "models/items/visage/immortal_familiar/immortal_familiar.vmdl",
        "models/heroes/warlock/warlock_demon.vmdl",
        "models/items/warlock/golem/puppet_summoner_golem/puppet_summoner_golem.vmdl",
        "models/items/warlock/golem/warlock_tailor_of_burning_puppet_golem/warlock_tailor_of_burning_puppet_golem.vmdl",
        "models/items/warlock/golem/ti9_cache_warlock_tribal_warlock_golem/ti9_cache_warlock_tribal_golem_alt.vmdl",
        "models/items/warlock/golem/ti_8_warlock_darkness_apostate_golem/ti_8_warlock_darkness_apostate_golem.vmdl",
        "models/items/warlock/golem/greevil_master_greevil_golem/greevil_master_greevil_golem.vmdl",
        "models/creeps/lane_creeps/creep_dc_dire/creep_dc_dire_melee.vmdl",
        "models/creeps/lane_creeps/creep_dc_dire/creep_dc_dire_melee_mega.vmdl",
        "models/creeps/lane_creeps/creep_dc_dire/creep_dc_dire_ranged.vmdl",
        "models/creeps/lane_creeps/creep_dc_dire/creep_dc_dire_siege.vmdl",
        "models/creeps/lane_creeps/creep_bird_dire/creep_bird_dire_melee.vmdl",
        "models/creeps/lane_creeps/creep_bird_dire/creep_bird_dire_melee_mega.vmdl",
        "models/creeps/lane_creeps/creep_bird_dire/creep_bird_dire_ranged.vmdl",
        "models/creeps/lane_creeps/creep_bird_dire/creep_bird_dire_ranged_mega.vmdl",
        "models/creeps/lane_creeps/creep_bird_dire/creep_bird_dire_siege.vmdl",
        DEFAULT_TINY_TREE_MODEL, TINY_BASE_ANIM_MODEL, NS_DAY_MODEL, NS_NIGHT_MODEL,
        *NS_DEFAULT_DAY_WEARABLES, *NS_DEFAULT_NIGHT_WEARABLES,
        *sorted(PATCHED_MODEL_REMAP.values()),
        *b.active_composite_vmdls,
    })

    startup_particles_set: set[str] = {
        "particles/base_attacks/generic_projectile.vpcf",
        "particles/base_attacks/ranged_badguy.vpcf",
        "particles/base_attacks/ranged_goodguy.vpcf",
        "particles/base_attacks/ranged_siege_bad.vpcf",
        "particles/base_attacks/ranged_siege_good.vpcf",
        "particles/neutral_fx/ghost_base_attack.vpcf",
        "particles/outworld_tavern/status_effect_ot_elite_rim.vpcf",
        "particles/outworld_tavern/elite_shadow_aura.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_b.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_b_start.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_d.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_e.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_f.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_end.vpcf",
        "particles/outworld_tavern/elite_shadow_aura_h.vpcf",
        "particles/outworld_tavern/elite_ground_ring.vpcf",
        "particles/outworld_tavern/elite_overhead_crest.vpcf",
        "particles/events/dark_carnival/ancient/dark_carnival_heart_ancient_ambient_dire.vpcf",
        "particles/events/dark_carnival/dark_carnival_ancient_heart_destruction_dire.vpcf",
        "particles/units/heroes/hero_omniknight/omniknight_guardian_angel_omni.vpcf",
        "particles/units/heroes/hero_omniknight/omniknight_guardian_angel_ally.vpcf",
        "particles/units/heroes/hero_omniknight/omniknight_guardian_angel_wings.vpcf",
        "particles/units/heroes/hero_omniknight/omniknight_purification.vpcf",
        "particles/units/heroes/hero_legion_commander/legion_duel_ring.vpcf",
        "particles/units/heroes/hero_zuus/zuus_thundergods_wrath_impact.vpcf",
        "particles/units/heroes/hero_warlock/golem_ambient.vpcf",
        "particles/models/items/warlock/ti10_puppet_summoner_golem/ti10_puppet_summoner_golem.vpcf",
        "particles/econ/items/warlock/warlock_cc2024_burning_puppet/warlock_cc2024_burning_puppet_golem_ambient.vpcf",
        "particles/econ/items/warlock/warlock_ti9_cache_tribal/warlock_ti9_golem_ambient.vpcf",
        "particles/econ/items/warlock/greevil_golem/greevil_golem_ambient_hands.vpcf",
        "particles/econ/items/warlock/greevil_golem/greevil_golem_ambient_fire_mouth.vpcf",
        *b.ab_vpcfs,
    }
    for csp in b.cast_atk_npc_specs.values():
        for fx_k in ("proj", "ambient_fx"):
            if csp.get(fx_k):
                startup_particles_set.add(str(csp[fx_k]))
    startup_particles = sorted(startup_particles_set)

    startup_sounds = [
        "soundevents/game_sounds_heroes/game_sounds_omniknight.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_invoker.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_warlock.vsndevts",
        "soundevents/game_sounds_items.vsndevts",
        "soundevents/game_sounds_creeps.vsndevts",
    ]

    lua_data_dir = b.game_dir / "scripts" / "vscripts" / "units" / "data"
    pc_lua_lines = [
        "-- Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "local M = {}",
        "local _models = { " + ", ".join(lua_str(m) for m in startup_models) + " }",
        "local _particles = {", *(f"  {lua_str(p)}," for p in startup_particles), "}",
        "local _soundfiles = { " + ", ".join(lua_str(s) for s in startup_sounds) + " }",
        "M.UNIT_PRECACHE_SPECS = { models = _models, particles = _particles, soundfiles = _soundfiles }",
        "return M",
    ]
    write_text_if_changed(lua_data_dir / "precache_specs.lua", "\n".join(pc_lua_lines) + "\n")

    ab_spec_pairs: list[tuple[str, str]] = []
    ab_list_items: list[str] = []
    for a in b.abilities:
        aid = a["id"]
        ab_list_items.append(lua_str(aid))
        v_entries = ", ".join(f"[{lua_str(vk)}] = {vv}" for vk, vv in sorted(a.get("vals", {}).items()))
        vfx = a.get("vfx", {})
        cp = vfx.get("cp15", [255, 255, 255])
        opt_ab_fields: list[str] = []
        if vfx.get("cpRule"):
            opt_ab_fields.append(f"cpRule = {lua_str(vfx['cpRule'])}")
        if vfx.get("fxLoop"):
            opt_ab_fields.append("fxLoop = true")
        if vfx.get("fxDir"):
            opt_ab_fields.append("fxDir = true")
        if vfx.get("statusFx"):
            opt_ab_fields.append(f"statusFx = {lua_str(vfx['statusFx'])}")
        opt_ab_suffix = (", " + ", ".join(opt_ab_fields)) if opt_ab_fields else ""
        spec_lua = (
            f"{{ tpl = {lua_str(a['tpl'])}, cast = {lua_str(a['cast'])}, dmg = {lua_str(a.get('dmg_type', 'MAGICAL'))}, "
            f"cd = {float(a.get('cd', 0))}, mc = {a['mc']}, rng = {a['rng']}, "
            f"fx = {lua_str(vfx.get('fx', ''))}, proj = {lua_str(vfx.get('proj', ''))}, "
            f"cp15 = {{ {int(cp[0])}, {int(cp[1])}, {int(cp[2])} }}, vals = {{ {v_entries} }}{opt_ab_suffix} }}"
        )
        ab_spec_pairs.append((lua_str(aid), spec_lua))

    ld_pairs: list[tuple[str, str]] = []
    for npc_k, npc_abs in sorted(b.npc_loadout_map.items()):
        if not npc_k.startswith("npc_ot_u_"):
            continue
        ld_pairs.append((lua_str(npc_k), "{ " + ", ".join(lua_str(aid) for aid in npc_abs) + " }"))

    ab_lua_lines = ["-- Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND", "local M = {}"]
    emit_chunked_lua_map(ab_lua_lines, "M.UNIT_ABILITY_SPECS", "_fill_ab_specs", ab_spec_pairs)
    emit_chunked_lua_array(ab_lua_lines, "M.UNIT_ABILITY_LIST", "_fill_ab_list", ab_list_items)
    emit_chunked_lua_map(ab_lua_lines, "M.UNIT_LOADOUTS", "_fill_unit_ld", ld_pairs)
    ab_lua_lines.append("return M")
    write_text_if_changed(lua_data_dir / "ability_specs.lua", "\n".join(ab_lua_lines) + "\n")


def _emit_roster_specs_lua(b: RosterBuilder) -> None:
    roster_lua_lines = [
        "-- Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "local M = {}",
        "M.UNIT_CAST_ATK_SPECS = {",
    ]
    for c_npc, csp in sorted(b.cast_atk_npc_specs.items()):
        roster_lua_lines.append(
            f"  [{lua_str(c_npc)}] = {{ act = {lua_str(csp['act'])}, ambient_fx = {lua_str(csp['ambient_fx'])}, muzzle_att = {lua_str(csp['muzzle_att'])} }},"
        )
    roster_lua_lines.append("}")

    cmd_by_hero_pairs = [
        (lua_str(e["hero_npc"]), lua_str(e["uid"]))
        for e in sorted(b.roster_entries, key=lambda x: str(x["uid"]))
        if e["cat"] == "CMD"
        and e.get("hero_npc")
        and not (e["hero_npc"] == "npc_dota_hero_kez" and e["uid"] != "CM022")
    ]
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_CMD_BY_HERO", "_fill_cmd_hero", cmd_by_hero_pairs)

    entry_pairs: list[tuple[str, str]] = []
    for e_uid in sorted(b.entries_by_uid.keys()):
        e = b.entries_by_uid[e_uid]
        w_s = ", ".join(lua_str(w) for w in e["wearables"])
        am_s = ", ".join(lua_str(m) for m in e.get("am", []))
        npcs_s = ", ".join(lua_str(n) for n in e.get("npcs", []))
        val_lua = (
            f"{{ cat = {lua_str(e['cat'])}, tier = {int(e.get('unit_tier') or 0)}, "
            f"cap = {lua_str(e['cap_npc'])}, mg = {lua_str(e.get('cap_mg', 'default'))}, "
            f"rbg = {_fmt_bg_dict(e.get('rig_bg', {}))}, wbg = {_fmt_nested_bg_dict(e.get('w_bg', {}))}, wmg = {_fmt_str_dict(e.get('w_mg', {}))}, "
            f"hnpc = {lua_str(e.get('hero_npc', ''))}, rig = {lua_str(e.get('rig_model', ''))}, "
            f"afx = {lua_str(e.get('afx', ''))}, scale = {e['scale']}, hull = {e['hull']}, "
            f"w = {{ {w_s} }}, am = {{ {am_s} }}, flags = {int(e.get('flags', 0))}, "
            f"npcs = {{ {npcs_s} }}{_fmt_opt_rk_night(e)} }}"
        )
        entry_pairs.append((lua_str(e_uid), val_lua))
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_ENTRIES", "_fill_entries", entry_pairs)

    alias_uid_pairs = [(lua_str(ak), lua_str(av)) for ak, av in sorted(b.alias_to_uid_map.items())]
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_ALIAS_TO_UID", "_fill_alias_to_uid", alias_uid_pairs)

    construct_wspec_pairs: list[tuple[str, str]] = []
    for c_row in b.constructs_rows:
        c_role = str(c_row["role"])
        if c_role in NON_ROSTER_CONSTRUCT_ROLES:
            c_uid = str(c_row["uid"])
            c_npc = str(c_row["npc_name"])
            construct_wspec_pairs.append((lua_str(c_npc), fmt_construct_wargame_spec_lua(c_row)))
            b.register_uid_lookup(
                c_uid, c_npc, c_uid, c_role,
                str(c_row["name_zh"]), "RANGED" in str(c_row.get("attack_cap", "")),
                c_row.get("base_hp", 0), c_row.get("base_atk", 0), c_row.get("base_armor", 0),
                float(c_row["hull_radius"]), float(c_row.get("body_vis_r", 0.0)),
            )

    wargame_spec_pairs = [
        *((lua_str(npc_k), fmt_wargame_spec_lua(ws)) for npc_k, ws in sorted(b.wspec_by_unit_npc.items())),
        *sorted(construct_wspec_pairs),
    ]
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_NPC_WARGAME_SPECS", "_fill_wargame_specs", wargame_spec_pairs)

    vpcf_drv_pairs: list[tuple[str, str]] = []
    for vp_k in sorted(b.used_vpcf_drivers):
        root_pa, root_self, points = ambient_driver(
            b.pak, vp_k, b.vpcf_drivers_all.get(vp_k), b.econ_visuals.attachments.get(vp_k, {})
        )
        cp_lua_parts = [
            f"{{ cp = {int(cp_it['cp'])}, pa = {int(cp_it['pa'])}, att = {lua_str(cp_it['att'])}, self = {int(cp_it['self'])}"
            + (f", vec = {{ {cp_it['vec'][0]}, {cp_it['vec'][1]}, {cp_it['vec'][2]} }}" if "vec" in cp_it else "")
            + " }"
            for cp_it in points
        ]
        vpcf_drv_pairs.append((lua_str(vp_k), f"{{ pa = {root_pa}, rootSelf = {root_self}, cps = {{ {', '.join(cp_lua_parts)} }} }}"))
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_VPCF_DRIVERS", "_fill_vpcf_drivers", vpcf_drv_pairs)

    amb_vfx_pairs: list[tuple[str, str]] = []
    for vfx_k, vfx_list in sorted(b.npc_ambient_vfx_map.items()):
        fx_items_lua = [
            f"{{ fx = {lua_str(fx_it['fx'])}, wi = {int(fx_it.get('wi', -1))}, mdl = {lua_str(fx_it.get('mdl', ''))}"
            + (
                f", cps = {{ {', '.join(f'{{ {int(c[0])}, {_fmt_cp_num(c[1])}, {_fmt_cp_num(c[2])}, {_fmt_cp_num(c[3])} }}' for c in fx_it['cps'])} }}"
                if fx_it.get("cps") else ""
            )
            + " }"
            for fx_it in vfx_list
        ]
        amb_vfx_pairs.append((lua_str(vfx_k), "{ " + ", ".join(fx_items_lua) + " }"))
    emit_chunked_lua_map(roster_lua_lines, "M.UNIT_NPC_AMBIENT_VFX", "_fill_npc_ambient_vfx", amb_vfx_pairs)
    roster_lua_lines.append("return M")
    write_text_if_changed(
        b.game_dir / "scripts" / "vscripts" / "units" / "data" / "roster_specs.lua",
        "\n".join(roster_lua_lines) + "\n",
    )


def _emit_units_dts(b: RosterBuilder) -> None:
    units_dts_dir = b.src_dir / "vscripts" / "units" / "data"
    write_text_if_changed(
        units_dts_dir / "roster_specs.d.ts",
        "\n".join([
            "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
            "/** @noSelfInFile */",
            "",
            "export interface UnitCastAtkSpec { readonly act: string; readonly ambient_fx: string; readonly muzzle_att: string; }",
            "export interface UnitRosterEntry {",
            '    readonly cat: "BASE_CREEP" | "BOSS" | "CREEP" | "CMD";',
            "    readonly tier?: number;",
            "    readonly cap: string; readonly mg: string;",
            "    readonly rbg: Readonly<Record<string, number>>;",
            "    readonly wbg: Readonly<Record<string, Readonly<Record<string, number>>>>;",
            "    readonly wmg: Readonly<Record<string, string>>;",
            "    readonly hnpc: string; readonly rig: string; readonly afx: string;",
            "    readonly scale: number; readonly hull: number;",
            "    readonly w: readonly string[];",
            "    readonly am: readonly string[];",
            "    readonly flags: number;",
            "    readonly npcs: readonly string[];",
            "    readonly uid: string;",
            "    readonly rk?: string;",
            "    readonly night_rig?: string;",
            "    readonly night_w?: readonly string[];",
            "}",
            'export interface UnitNpcWargameSpec { readonly tier: number; readonly pad_hull: number; readonly set_hull: number; readonly loco: "AIR" | "COMPACT" | "BASTION" | "COLOSSAL"; readonly sep: number; readonly fly_z: number; readonly body_vis_r?: number; }',
            "export declare const UNIT_NPC_WARGAME_SPECS: Readonly<Record<string, UnitNpcWargameSpec>>;",
            "export declare const UNIT_CAST_ATK_SPECS: Readonly<Record<string, UnitCastAtkSpec>>;",
            "export declare const UNIT_CMD_BY_HERO: Readonly<Record<string, string>>;",
            "export declare const UNIT_ENTRIES: Readonly<Record<string, UnitRosterEntry>>;",
            "export declare const UNIT_ALIAS_TO_UID: Readonly<Record<string, string>>;",
            "export interface UnitVpcfCpDriver { readonly cp: number; readonly pa: number; readonly att: string; readonly self: number; readonly vec?: readonly [number, number, number]; }",
            "export interface UnitVpcfDriverSpec { readonly pa: number; readonly rootSelf: number; readonly cps: readonly UnitVpcfCpDriver[]; }",
            "export interface UnitAmbientVfxItem { readonly fx: string; readonly wi: number; readonly mdl: string; readonly cps?: readonly (readonly [number, number, number, number])[]; }",
            "export declare const UNIT_VPCF_DRIVERS: Readonly<Record<string, UnitVpcfDriverSpec>>;",
            "export declare const UNIT_NPC_AMBIENT_VFX: Readonly<Record<string, readonly UnitAmbientVfxItem[]>>;",
        ]) + "\n",
    )
    write_text_if_changed(
        units_dts_dir / "ability_specs.d.ts",
        "\n".join([
            "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
            "/** @noSelfInFile */",
            "",
            "export interface UnitAbilitySpec {",
            "    readonly tpl: string;",
            "    readonly cast: string;",
            '    readonly dmg: "PHYSICAL" | "MAGICAL" | "PURE" | "NONE";',
            "    readonly cd: number;",
            "    readonly mc: number;",
            "    readonly rng: number;",
            "    readonly fx: string;",
            "    readonly proj: string;",
            "    readonly cp15: readonly [number, number, number];",
            "    readonly vals: Readonly<Record<string, number>>;",
            "    readonly cpRule?: string;",
            "    readonly fxLoop?: boolean;",
            "    readonly fxDir?: boolean;",
            "    readonly statusFx?: string;",
            "}",
            "export declare const UNIT_ABILITY_SPECS: Readonly<Record<string, UnitAbilitySpec>>;",
            "export declare const UNIT_ABILITY_LIST: readonly string[];",
            "export declare const UNIT_LOADOUTS: Readonly<Record<string, readonly string[]>>;",
        ]) + "\n",
    )
    write_text_if_changed(
        units_dts_dir / "precache_specs.d.ts",
        "\n".join([
            "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
            "/** @noSelfInFile */",
            "",
            "export declare const UNIT_PRECACHE_SPECS: {",
            "    readonly models: readonly string[];",
            "    readonly particles: readonly string[];",
            "    readonly soundfiles: readonly string[];",
            "};",
        ]) + "\n",
    )


def emit_all_lua_and_dts(b: RosterBuilder) -> None:
    _emit_precache_and_ability_lua(b)
    _emit_roster_specs_lua(b)
    _emit_units_dts(b)
