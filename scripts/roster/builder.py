"""`RosterBuilder` class & `HeroNpcResult` dataclass orchestrating the unit roster pipeline."""

from __future__ import annotations

import copy
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from codegen_common import load_json_object, source_float, write_text_if_changed
from tavern.ability_units import ability_value, catalog as ability_units_catalog
from tavern.boss_templates import apply_boss_bases
from tavern.encounter_units import normalize_unit
from tavern.numeric_scale import decimal_text, rules

from arcade_linux.vpk_loadout_lib import (
    DEFAULT_TINY_TREE_MODEL,
    NS_DAY_MODEL,
    NS_DEFAULT_DAY_WEARABLES,
    NS_DEFAULT_NIGHT_WEARABLES,
    NS_EXTRA_PRECACHE_PARTICLES,
    NS_NIGHT_MODEL,
    PATCHED_MODEL_REMAP,
    compute_prebaked_activity_modifiers,
    compute_unit_flags,
    filter_hero_wearables,
    is_tiny_rig,
    load_econ_item_slots,
    load_jsonl,
    load_unit_scale_refs,
    load_vmdl_bboxes,
    load_vpk_cache_jsonl,
    load_wearable_act_mods,
    normalize_material_group_name,
    render_model,
    render_models,
    resolve_io_ti7_extra_assets,
    resolve_itemdef_for_wearable,
    resolve_ns_night_wearables,
    resolve_parent_rig_bodygroups,
    resolve_ta_or_io_projectile,
    resolve_wearable_bodygroups,
    split_tiny_body_and_weapon,
    sync_unit_row_scale_bounds,
)
from patch_unit_hitboxes import (
    ensure_patched_unit_hitboxes,
    prune_stale_composite_vmdls,
    synthesize_composite_hero_vmdl,
)

from .econ_visuals import load_econ_visuals
from .units_pass import emit_all_roster_units
from .kv_helpers import (
    BASE_ABILITY_VPCFS,
    HERO_BOSS_IDLE_LOOP_BY_NPC,
    NON_ROSTER_CONSTRUCT_ROLES,
    assemble_hero_unit_abilities,
    classify_mobile_cast_attack_spec,
    collect_unique_abilities,
    emit_intrinsic_datadriven_abilities,
    fmt_kv_num,
    format_creature_kv_block,
    format_kv_precache_block,
    format_kv_pure_stat_aura_modifiers_block,
    format_unit_anim_kv_lines,
    hero_soundfile_for_npc,
    is_pure_stat_kv_aura,
    load_rig_and_vfx_rules,
    render_dota_tooltip_desc,
    render_kv_modifier_tooltip_desc,
)
from .lua_specs import emit_all_lua_and_dts
from .roster_ts import emit_all_roster_ts
from .vfx_resolver import resolve_unit_cosmetic_vfx_specs, resolve_worn_activities


@dataclass
class HeroNpcResult:
    npc_nm: str
    render_rig_mdl: str
    w_rendered: list[str]
    rig_bgs_resolved: dict[str, int]
    rig_mg_resolved: str
    w_bg_map: dict[str, dict[str, int]]
    w_mg_map: dict[str, str]
    prebaked_am: list[str]
    prebaked_flags: int
    scale_val: float
    hull: float
    night_rig: str
    night_w: list[str]
    pc_models: list[str]
    pc_particles: list[str]
    pc_sounds: list[str]
    pc_pfolders: list[str]


_ED_SPECIES_SUFFIX_ZH: dict[tuple[str, str], str] = {
    ("NORMAL", "melee"): "步兵",
    ("NORMAL", "flagbearer"): "旗兵",
    ("NORMAL", "ranged"): "射手",
    ("NORMAL", "siege"): "炮车",
    ("MEGA", "melee"): "步兵",
    ("MEGA", "flagbearer"): "旗兵",
    ("MEGA", "ranged"): "射手",
    ("MEGA", "siege"): "炮车",
}


class RosterBuilder:
    def __init__(
        self,
        addon_dir: Path,
        pak: Any,
        birth_layouts: dict[str, dict[str, str]],
        birth_ability_meta: dict[str, dict[str, Any]],
        commander_stats: dict[str, int],
    ) -> None:
        self.addon_dir = addon_dir
        self.pak = pak
        self.birth_layouts = birth_layouts
        self.birth_ability_meta = birth_ability_meta
        self.commander_stats = commander_stats
        self.data_dir = addon_dir / "data" / "units"
        self.game_dir = addon_dir / "game"
        self.content_dir = addon_dir / "content"
        self.src_dir = addon_dir / "src"

        rules = load_rig_and_vfx_rules(self.data_dir)
        self.rules = rules
        self.hero_sfx_overrides: dict[str, str] = rules["hero_sfx_overrides"]
        self.hero_kv_anim: dict[str, dict[str, Any]] = rules["hero_kv_anim"]
        self.rig_kv_anim_overrides: dict[str, dict[str, Any]] = rules["rig_kv_anim_overrides"]
        self.rig_default_mg: dict[str, str] = rules["rig_default_mg"]
        self.mobile_cast_rules: list[dict[str, Any]] = rules["mobile_cast_rules"]
        self.persona_rig_substrs: tuple[str, ...] = rules["persona_rig_substrs"]
        self.body_safe_rig_vpcf_substrs: tuple[str, ...] = rules["body_safe_rig_vpcf_substrs"]
        self.lc_dualwield_substrs: tuple[str, ...] = rules["lc_dualwield_substrs"]

        # Datasets & caches populated in `_load_datasets_and_caches`
        self.constructs_rows: list[dict[str, Any]] = []
        self.bosses_rows: list[dict[str, Any]] = []
        self.creeps_rows: list[dict[str, Any]] = []
        self.commanders_rows: list[dict[str, Any]] = []
        self.construct_by_uid: dict[str, dict[str, Any]] = {}
        self.vmdl_bboxes_cache: dict[str, dict[str, Any]] = {}
        self.wspec_by_uid: dict[str, dict[str, Any]] = {}
        self.wspec_by_unit_npc: dict[str, dict[str, Any]] = {}
        self.ec_creeps_rows: list[dict[str, Any]] = []
        self.ed_base_creeps: list[dict[str, Any]] = []
        self.creeps_by_uid: dict[str, dict[str, Any]] = {}
        self.wearable_act_mods_all: dict[str, list[str]] = {}
        self.mp_to_items: dict[str, list[dict[str, Any]]] = {}
        self.econ_tables: dict[str, Any] = {}
        self.items_vfx_map: dict[str, dict[str, Any]] = {}
        self.hero_zero_mp_defaults: dict[str, list[str]] = {}
        self.rig_ap_items_map: dict[str, list[str]] = {}
        self.vmdl_embedded_vpcfs: dict[str, list[str]] = {}
        self.vpcf_drivers_all: dict[str, dict[str, Any]] = {}
        self.mesh_meta_gt1: dict[str, dict[str, Any]] = {}
        self.hero_kits_map: dict[str, dict[str, Any]] = {}
        self.creature_ovs: dict[str, dict[str, str]] = {}
        self.abilities: list[dict[str, Any]] = []
        self.ab_by_id: dict[str, dict[str, Any]] = {}

        # Mutable codegen state
        self.ability_loc_zh: list[tuple[str, str]] = []
        self.mod_loc_zh: list[tuple[str, str]] = []
        self.kv_aura_loc_zh: dict[str, str] = {}
        self.kv_aura_count = 0
        self.ab_vpcfs: set[str] = set(BASE_ABILITY_VPCFS)
        self.alias_to_uid_map: dict[str, str] = {}
        self.unit_by_uid_records: dict[str, dict[str, Any]] = {}
        self.unit_loc_zh: dict[str, str] = {}
        self.cast_atk_npc_specs: dict[str, dict[str, Any]] = {}
        self.npc_loadout_map: dict[str, list[str]] = {}
        self.npc_ambient_vfx_map: dict[str, list[dict[str, Any]]] = {}
        self.used_vpcf_drivers: set[str] = set()
        self.unit_kv_records: list[dict[str, Any]] = []
        self.unit_kv_by_name: dict[str, dict[str, Any]] = {}
        self.entries_by_uid: dict[str, dict[str, Any]] = {}
        self.roster_entries: list[dict[str, Any]] = []
        self.cmd_skin_carrier_blocks: list[tuple[str, str]] = []
        self.creep_uid_map: dict[str, str] = {}
        self.boss_raw_records: list[dict[str, Any]] = []
        self.ec_creeps: list[dict[str, Any]] = []
        self.commander_records_ts: list[dict[str, Any]] = []
        self.boss_specs_ts: list[dict[str, Any]] = []
        self.active_composite_vmdls: set[str] = set()
        self.portrait_outfits: dict[str, dict[str, Any]] = {}

    def register_alias(self, alias_raw: str, target_uid: str) -> None:
        a_s = (alias_raw or "").strip()
        if not a_s:
            return
        self.alias_to_uid_map[a_s.lower()] = target_uid
        if a_s != a_s.lower() and a_s != target_uid:
            self.alias_to_uid_map[a_s] = target_uid

    def register_uid_lookup(
        self,
        u_uid: str,
        npc_nm: str,
        entry_id: str,
        kind: str,
        title_zh: str,
        is_ranged: bool,
        base_hp: float,
        base_atk: float,
        base_armor: float,
        hull: float,
        body_vis_r: float,
        *,
        unit_tier: int = 0,
        base_atk_max: float | None = None,
        base_mana: float = 0,
        base_hp_regen: float = 0,
        base_mana_regen: float = 0,
        combat_role: str = "",
        pair_uid: str = "",
        archetype_uid: str = "",
    ) -> None:
        self.unit_by_uid_records[u_uid] = {
            "uid": u_uid, "npc": npc_nm, "entryId": entry_id, "kind": kind,
            "titleZh": title_zh, "isRanged": is_ranged, "baseHp": base_hp, "baseAtk": base_atk,
            "baseAtkMax": base_atk if base_atk_max is None else base_atk_max, "baseMana": base_mana,
            "baseHpRegen": base_hp_regen, "baseManaRegen": base_mana_regen,
            "baseArmor": base_armor, "hull": float(hull), "bodyVisR": float(body_vis_r),
            "unitTier": int(unit_tier), "combatRole": combat_role, "pairUid": pair_uid, "archetypeUid": archetype_uid,
        }

    def resolve_merged_root_bgs(
        self,
        raw_mdl: str,
        hero_npc_s: str = "",
        wearables_s: list[str] | None = None,
        explicit_rig_bgs: dict[str, int] | None = None,
    ) -> dict[str, int]:
        base_bgs = resolve_wearable_bodygroups(
            self.mesh_meta_gt1.get(raw_mdl, {}), parent_rig=raw_mdl, explicit_bgs=None, is_wearable=False
        )
        ov_bgs = resolve_parent_rig_bodygroups(
            raw_mdl, hero_npc_s, wearables_s or [], self.econ_tables, explicit_rig_bgs
        )
        return {**base_bgs, **ov_bgs}

    def resolve_merged_wearable_bgs(
        self, wm_raw: str, parent_rig_raw: str = "", explicit_bgs: dict[str, int] | None = None
    ) -> dict[str, int]:
        wm_meta = self.mesh_meta_gt1.get(wm_raw, {})
        base_bgs = resolve_wearable_bodygroups(wm_meta, parent_rig="", explicit_bgs=None, is_wearable=True)
        ov_bgs = resolve_wearable_bodygroups(wm_meta, parent_rig=parent_rig_raw, explicit_bgs=explicit_bgs, is_wearable=True)
        return {**base_bgs, **ov_bgs}

    def register_unit_kv(self, rec: dict[str, Any]) -> None:
        self.unit_kv_by_name[rec["name"]] = rec
        self.unit_kv_records.append(rec)

    def extend_unit_precache(
        self,
        npc_nm: str,
        models: list[str] | None = None,
        particles: list[str] | None = None,
        soundfiles: list[str] | None = None,
        particle_folders: list[str] | None = None,
    ) -> None:
        rec = self.unit_kv_by_name.get(npc_nm)
        if rec is None:
            return
        if models:
            rec["pc_models"].extend(render_model(m) for m in models if m)
        if particles:
            rec["pc_particles"].extend(p for p in particles if p)
        if particle_folders:
            rec.setdefault("pc_particle_folders", []).extend(pf for pf in particle_folders if pf)
        if soundfiles:
            rec["pc_soundfiles"].extend(s for s in soundfiles if s)

    def register_roster_entry(self, entry_obj: dict[str, Any]) -> None:
        e_uid = str(entry_obj["uid"])
        self.entries_by_uid[e_uid] = entry_obj
        self.roster_entries.append(entry_obj)
        self.register_alias(e_uid.lower(), e_uid)
        if entry_obj.get("cap_npc"):
            self.register_alias(str(entry_obj["cap_npc"]), e_uid)

    def collect_entry_npcs(
        self,
        cap: str,
        extra_caps: list[dict[str, Any]],
        bound_summons: list[dict[str, Any]],
        squads: list[dict[str, Any]],
    ) -> list[str]:
        out: list[str] = []
        seen: set[str] = set()
        for nm in [
            cap,
            *(ec.get("cap_npc", "") for ec in extra_caps),
            *(bs.get("npc", "") for bs in bound_summons),
            *(sq.get("npc", "") for sq in squads),
        ]:
            if nm and nm not in seen:
                seen.add(nm)
                out.append(nm)
        return out

    def pick_verified_hero_icon_ability(self, hero_npc: str) -> str:
        lay = self.birth_layouts.get(hero_npc, {})
        for sk in ("basic0", "ult0", "basic1", "basic2", "innate0"):
            ab_cand = lay.get(sk, "")
            if ab_cand and f"panorama/images/spellicons/{ab_cand}_png.vtex_c" in self.pak:
                return ab_cand
        for nat_d in self.hero_kits_map.get(hero_npc, {}).get("nat", []):
            ic = nat_d.get("icon") or nat_d.get("id")
            if ic and f"panorama/images/spellicons/{ic}_png.vtex_c" in self.pak:
                return str(ic)
        raise RuntimeError(f"Could not find VPK-verified spellicon ability for {hero_npc}")

    def _load_datasets_and_caches(self) -> None:
        self.constructs_rows = load_jsonl(self.data_dir / "units_constructs.jsonl")
        self.bosses_rows = load_jsonl(self.data_dir / "units_bosses.jsonl")
        apply_boss_bases(self.bosses_rows, load_jsonl(self.data_dir.parent / "encounters/boss_and_gauntlets.jsonl"))
        self.creeps_rows = load_jsonl(self.data_dir / "units_creeps.jsonl")
        for row in (*self.creeps_rows, *self.bosses_rows, *self.constructs_rows):
            normalize_unit(row)
        self.commanders_rows = load_jsonl(self.data_dir / "commanders.jsonl")
        unit_mech_path = self.data_dir / "unit_mechanics.toml"
        with unit_mech_path.open("rb") as stream:
            unit_mech_doc = tomllib.load(stream, parse_float=source_float)
        commander_body = unit_mech_doc.get("commander")
        if not isinstance(commander_body, dict) or not commander_body:
            raise ValueError(f"{unit_mech_path}: missing required [commander] table")
        self.commander_body = commander_body
        normalize_unit({"uid": "commander", "stats": self.commander_body})

        self.construct_by_uid = {str(r["uid"]): r for r in self.constructs_rows}

        self.vmdl_bboxes_cache = load_vmdl_bboxes(self.data_dir)
        unit_scale_refs = load_unit_scale_refs(self.data_dir)
        econ_item_slots = load_econ_item_slots(self.data_dir)

        self._synthesize_ed_base_creep_rows()

        for src_rows in (self.commanders_rows, self.creeps_rows, self.bosses_rows, self.constructs_rows):
            for r in src_rows:
                sync_unit_row_scale_bounds(r, self.vmdl_bboxes_cache, unit_scale_refs, econ_item_slots)
                cb = r.get("combat")
                if not isinstance(cb, dict) or r.get("role") in NON_ROSTER_CONSTRUCT_ROLES:
                    continue
                r_uid = str(r["uid"])
                if r_uid.startswith("EB"):
                    cb["bounds_hull_name"] = "DOTA_HULL_SIZE_HERO"
                    if str(r.get("combat_role") or "").upper() == "TANK":
                        cb["ring_radius"] = max(140, int(cb["ring_radius"]))
                    else:
                        cb["ring_radius"] = min(118, max(108, int(round(float(cb["ring_radius"]) * 0.85))))
                npc_nm = str(cb.get("npc_name") or r.get("npc_name") or "")
                self.wspec_by_uid[r_uid] = cb
                if npc_nm.startswith("npc_ot_u_"):
                    self.wspec_by_unit_npc[npc_nm] = cb

        self.ec_creeps_rows = []
        self.ed_base_creeps = []
        for cr in self.creeps_rows:
            cr_uid_s = str(cr["uid"])
            self.creeps_by_uid[cr_uid_s] = cr
            if str(cr.get("unit_role") or "") == "BASE_CREEP" or cr_uid_s.startswith("ED"):
                self.ed_base_creeps.append(cr)
            else:
                self.ec_creeps_rows.append(cr)
        self.ec_creeps = []

        self.wearable_act_mods_all, _legacy_sp = load_wearable_act_mods(self.data_dir)
        self.econ_visuals = load_econ_visuals(self.pak)
        wearable_bg_vis: dict[str, list[dict[str, Any]]] = {}
        for row in load_vpk_cache_jsonl(self.data_dir, "econ_itemdefs.jsonl"):
            rt = row.get("record_type")
            if rt == "mp_to_items":
                self.mp_to_items[str(row["model"])] = row["items"]
            elif rt == "wearable_bg_vis":
                wearable_bg_vis[str(row["model"])] = row["rules"]
        self.econ_tables = {"mp_to_items": self.mp_to_items, "wearable_bg_vis": wearable_bg_vis}

        for row in load_vpk_cache_jsonl(self.data_dir, "econ_vfx.jsonl"):
            rt = row.get("record_type")
            if rt == "item_vfx":
                self.items_vfx_map[str(row["def_id"])] = {k: v for k, v in row.items() if k not in ("record_type", "def_id")}
            elif rt == "hero_zero_mp_defaults":
                self.hero_zero_mp_defaults[str(row["hero_npc"])] = row["def_ids"]
            elif rt == "rig_arcana_persona_items":
                self.rig_ap_items_map[str(row["model"])] = row["def_ids"]
            elif rt == "vmdl_embedded_vpcfs":
                self.vmdl_embedded_vpcfs[str(row["model"])] = row["vpcfs"]
            elif rt == "vpcf_driver":
                self.vpcf_drivers_all[str(row["vpcf"])] = {k: v for k, v in row.items() if k not in ("record_type", "vpcf")}
        self.vpcf_drivers_all.update(self.rules["invoker_kid_drivers"])

        self.mesh_meta_gt1 = {
            str(row["model"]): {k: v for k, v in row.items() if k != "model"}
            for row in load_vpk_cache_jsonl(self.data_dir, "model_meshgroups.jsonl")
        }

        for row in load_vpk_cache_jsonl(self.data_dir, "hero_native_kits.jsonl"):
            rtype = row.get("record_type")
            if rtype == "hero_kit":
                self.hero_kits_map[str(row["hero_npc"])] = {k: v for k, v in row.items() if k not in ("record_type", "hero_npc")}
            elif rtype == "creature_override":
                self.creature_ovs[str(row["ability"])] = {"tt": str(row.get("tt", "")), "tf": str(row.get("tf", ""))}

        self.abilities = load_jsonl(self.data_dir / "ability_tuning.jsonl")
        # KV, generated Lua and descriptions consume this one normalized row.
        for ability in self.abilities:
            name = ability["id"]
            ability["mc"] = ability_value(name, "AbilityManaCost", ability["mc"])
            ability["vals"] = {
                k: ability_value(name, k, v, strict=True) for k, v in ability["vals"].items()
            }
        self.ab_by_id = {a["id"]: a for a in self.abilities}

        # Build-time ot_u_* / ot_ed_* ability integrity invariant:
        # 1) Keep ability_tuning.jsonl non-empty with strictly unique IDs.
        # 2) Ensure every statically referenced ability on EC* / EB* / constructs exists in ability_tuning.jsonl.
        if not self.abilities:
            raise RuntimeError("[roster] ability_tuning.jsonl must define at least one ability")
        if len(self.ab_by_id) != len(self.abilities):
            seen_ids: set[str] = set()
            dups = sorted({a["id"] for a in self.abilities if a["id"] in seen_ids or seen_ids.add(a["id"])})
            raise RuntimeError(f"[roster] ability_tuning.jsonl has duplicate ability IDs: {dups[:12]}")
        referenced_unit_abs: set[str] = set()
        for cr in self.creeps_rows:
            for ab in cr.get("abilities") or []:
                if isinstance(ab, str) and ab:
                    referenced_unit_abs.add(ab)
        for bs in self.bosses_rows:
            for ab in bs.get("abilities") or []:
                if isinstance(ab, str) and ab:
                    referenced_unit_abs.add(ab)
        for cs in self.constructs_rows:
            for ab in cs.get("abilities") or []:
                if isinstance(ab, str) and ab:
                    referenced_unit_abs.add(ab)
                elif isinstance(ab, list):
                    for item in ab:
                        if isinstance(item, str) and item:
                            referenced_unit_abs.add(item)
        known_abs = set(self.ab_by_id.keys()) | set(ability_units_catalog()["extras"].keys())
        unknown_abs = sorted(referenced_unit_abs - known_abs)
        if unknown_abs:
            raise RuntimeError(
                f"[roster] Unknown ot_u_* abilities referenced by units "
                f"({len(unknown_abs)}): {unknown_abs[:12]}"
            )

    def _synthesize_ed_base_creep_rows(self) -> None:
        """Auto-synthesize `ED*` Base Creep rows for all presets in `data/units/creep_skinsets.json`."""
        dhc_path = self.addon_dir / "data" / "encounters" / "dire_heart_and_creeps.jsonl"
        creep_rules: dict[str, Any] | None = None
        for drow in load_jsonl(dhc_path):
            if drow.get("kind") == "CREEP_TIER_PROMOTION_RULES":
                creep_rules = drow
                break
        if creep_rules is None:
            raise ValueError(f"[roster] Missing CREEP_TIER_PROMOTION_RULES in {dhc_path}")
        if "skinset_presets" in creep_rules:
            raise ValueError(
                f"[roster] {dhc_path} must not define 'skinset_presets'; use data/units/creep_skinsets.json"
            )
        skinsets_path = self.data_dir / "creep_skinsets.json"
        presets = load_json_object(skinsets_path)
        if not presets:
            raise ValueError(f"[roster] {skinsets_path} must define at least one creep skinset preset")

        if type(creep_rules.get("synthesize_mega_ed")) is not bool:
            raise ValueError(f"[roster] {dhc_path} synthesize_mega_ed must be a boolean")
        synthesize_mega = creep_rules["synthesize_mega_ed"]
        if "faction_ed_skinsets" in creep_rules or "ed_faction_passives" in creep_rules:
            raise ValueError(
                f"[roster] {dhc_path} must not define obsolete 'faction_ed_skinsets' or 'ed_faction_passives'; "
                "use flat 'active_ed_skinsets' and 'ed_base_passives'"
            )
        active_skinsets = creep_rules.get("active_ed_skinsets")
        ed_base_passives_raw = creep_rules.get("ed_base_passives")
        if not isinstance(active_skinsets, list) or not active_skinsets:
            raise ValueError(f"[roster] {dhc_path} requires a non-empty active_ed_skinsets list")
        if (
            not isinstance(ed_base_passives_raw, list)
            or not ed_base_passives_raw
            or any(not isinstance(p, str) or not p.strip() for p in ed_base_passives_raw)
        ):
            raise ValueError(f"[roster] {dhc_path} requires a non-empty ed_base_passives list of ability IDs")
        ed_base_passives = [p.strip() for p in ed_base_passives_raw]

        ordered_skinsets: list[str] = []
        for sk in active_skinsets:
            sk_s = str(sk).strip()
            if sk_s and sk_s not in ordered_skinsets:
                ordered_skinsets.append(sk_s)
        for sk_name in sorted(presets.keys()):
            if sk_name not in ordered_skinsets:
                ordered_skinsets.append(sk_name)
        skinset_to_passive: dict[str, str] = {
            sk_name: ed_base_passives[idx % len(ed_base_passives)]
            for idx, sk_name in enumerate(ordered_skinsets)
        }

        existing_keys: set[tuple[str, str, str]] = set()
        templates_by_slot: dict[tuple[str, str], dict[str, Any]] = {}
        max_ed_num = 0
        for row in self.creeps_rows:
            uid_s = str(row.get("uid") or "")
            if not (str(row.get("unit_role") or "") == "BASE_CREEP" or uid_s.startswith("ED")):
                continue
            if uid_s.startswith("ED") and uid_s[2:].isdigit():
                max_ed_num = max(max_ed_num, int(uid_s[2:]))
            sk = str(row.get("ed_skinset") or "")
            var = str(row.get("ed_variant") or "")
            sp = str(row.get("ed_species") or "")
            if sk in skinset_to_passive:
                row["abilities"] = [skinset_to_passive[sk]]
            if sk and var and sp:
                existing_keys.add((sk, var, sp))
            if var in ("NORMAL", "MEGA") and sp in ("melee", "flagbearer", "ranged", "siege"):
                templates_by_slot.setdefault((var, sp), row)

        normal_tpl_count = sum(1 for k in templates_by_slot if k[0] == "NORMAL")
        if normal_tpl_count < 4 or (synthesize_mega and len(templates_by_slot) < 8):
            raise RuntimeError(
                f"[roster] Expected baseline ED* slot templates in units_creeps.jsonl, found {len(templates_by_slot)} (normal={normal_tpl_count})"
            )

        next_ed_num = max_ed_num + 1
        for skinset_name, preset_spec in presets.items():
            if not isinstance(preset_spec, dict):
                raise ValueError(f"[roster] creep_skinsets.json preset {skinset_name!r} must be an object")
            team_style = str(preset_spec.get("team_style") or "").upper()
            if team_style not in ("DIRE", "RADIANT"):
                raise ValueError(f"[roster] creep_skinsets.json preset {skinset_name!r} invalid team_style {team_style!r}")
            prefix_zh = str(preset_spec.get("prefix_zh") or "").strip()
            if not prefix_zh:
                raise ValueError(f"[roster] creep_skinsets.json preset {skinset_name!r} missing required prefix_zh")
            ranged_proj = str(preset_spec.get("ranged_projectile") or "").strip()
            siege_proj = str(preset_spec.get("siege_projectile") or "").strip()
            if not ranged_proj or not siege_proj:
                raise ValueError(
                    f"[roster] creep_skinsets.json preset {skinset_name!r} requires ranged_projectile and siege_projectile"
                )
            skinset_title_en = " ".join(tok.capitalize() for tok in str(skinset_name).split("_") if tok)
            passive_ab = skinset_to_passive.get(skinset_name)
            variants_to_synth = (("NORMAL", "normal"), ("MEGA", "mega")) if synthesize_mega else (("NORMAL", "normal"),)

            for var_upper, var_key in variants_to_synth:
                var_map = preset_spec.get(var_key)
                if not isinstance(var_map, dict):
                    if var_key == "mega":
                        continue
                    raise ValueError(
                        f"[roster] creep_skinsets.json preset {skinset_name!r} missing {var_key!r} block"
                    )
                for sp in ("melee", "flagbearer", "ranged", "siege"):
                    if (skinset_name, var_upper, sp) in existing_keys:
                        continue
                    sp_spec = var_map.get(sp)
                    if not isinstance(sp_spec, dict) or not sp_spec.get("model"):
                        raise ValueError(
                            f"[roster] creep_skinsets.json preset {skinset_name!r}.{var_key}.{sp} missing model"
                        )
                    ed_uid = f"ED{next_ed_num:03d}"
                    next_ed_num += 1
                    ed_uid_lo = ed_uid.lower()
                    npc_nm = f"npc_ot_u_{ed_uid_lo}"
                    mdl = str(sp_spec["model"]).strip()
                    mg = str(sp_spec.get("material_group") or "").strip()
                    zh_name = f"{prefix_zh}{_ED_SPECIES_SUFFIX_ZH[(var_upper, sp)]}"
                    proj_mdl = ranged_proj if sp == "ranged" else (siege_proj if sp == "siege" else "")

                    synth = copy.deepcopy(templates_by_slot[(var_upper, sp)])
                    synth["uid"] = ed_uid
                    synth["ed_skinset"] = skinset_name
                    synth["ed_species"] = sp
                    synth["ed_variant"] = var_upper
                    synth["creep_skin_id"] = ed_uid_lo
                    synth["base_creep_id"] = ed_uid_lo
                    synth["short_name_zh"] = zh_name
                    synth["unit_title_zh"] = zh_name
                    synth["source_name_en"] = (
                        f"{skinset_title_en} - {'Mega ' if var_upper == 'MEGA' else ''}{sp.capitalize()}"
                    )
                    if passive_ab:
                        synth["abilities"] = [passive_ab]
                    else:
                        synth["abilities"] = list(synth.get("abilities") or [])

                    cb = synth["combat"]
                    cb["npc_name"] = npc_nm
                    cb["model"] = mdl
                    cb["projectile_model"] = proj_mdl
                    rig_bb = self.vmdl_bboxes_cache.get(render_model(mdl)) or self.vmdl_bboxes_cache.get(mdl)
                    if rig_bb is not None:
                        cb["vmdl_z_min"] = float(rig_bb["vmdl_z_min"])
                        cb["vmdl_z_max"] = float(rig_bb["vmdl_z_max"])
                        cb["unscaled_crown_z"] = float(rig_bb["unscaled_crown_z"])

                    lo = synth["loadout"]
                    lo["base_npc"] = ""
                    lo["skinset_zh"] = zh_name
                    lo["rig_model"] = mdl
                    lo["material_group"] = mg
                    lo["bodygroups"] = {}
                    lo["items"] = []
                    lo["ambient_vfx"] = []

                    self.creeps_rows.append(synth)
                    existing_keys.add((skinset_name, var_upper, sp))

    def _emit_unit_abilities_kv(self) -> None:
        ab_kv_lines: list[str] = [
            "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
            '"DOTAAbilities"',
            "{",
            '\t"Version"\t\t"1"',
        ]
        for a in self.abilities:
            aid = str(a["id"])
            cast = str(a["cast"])
            dmg_t = str(a.get("dmg_type", "MAGICAL"))
            cd = float(a.get("cd", 0))
            mc = decimal_text(a["mc"])
            rng = a["rng"]
            vals = dict(a.get("vals", {}))

            full_vals: dict[str, Any] = dict(vals)
            if cd > 0 and "cd" not in full_vals:
                full_vals["cd"] = int(cd) if cd.is_integer() else cd
            if rng > 0 and "rng" not in full_vals:
                full_vals["rng"] = rng
            if "radius" in full_vals and rng == 0:
                rng = full_vals["radius"]

            if cast in ("PASSIVE", "PASSIVE_AURA"):
                beh, tgt_blk, cp_str = "DOTA_ABILITY_BEHAVIOR_PASSIVE", "", "0.0"
            elif cast == "NO_TARGET":
                beh = "DOTA_ABILITY_BEHAVIOR_NO_TARGET"
                if a["tpl"] in ("active_brawl_empower_transform", "custom_blood_mana_pact", "custom_wraith_soul_ascension"):
                    beh += " | DOTA_ABILITY_BEHAVIOR_IMMEDIATE | DOTA_ABILITY_BEHAVIOR_IGNORE_PSEUDO_QUEUE"
                if a["tpl"] == "custom_blood_mana_pact":
                    beh += " | DOTA_ABILITY_BEHAVIOR_IGNORE_SILENCE"
                tgt_blk, cp_str = "", ("0.0" if "IMMEDIATE" in beh else "0.20")
            elif cast == "POINT":
                beh = "DOTA_ABILITY_BEHAVIOR_POINT" + (" | DOTA_ABILITY_BEHAVIOR_AOE" if "radius" in vals else "")
                tgt_blk = '\t\t"AbilityUnitTargetTeam"\t"DOTA_UNIT_TARGET_TEAM_ENEMY"\n\t\t"AbilityUnitTargetType"\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"\n'
                cp_str = "0.25"
            elif cast == "UNIT_TARGET":
                beh = "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET"
                tgt_blk = '\t\t"AbilityUnitTargetTeam"\t"DOTA_UNIT_TARGET_TEAM_ENEMY"\n\t\t"AbilityUnitTargetType"\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"\n'
                cp_str = "0.22"
            else:
                raise ValueError(f"Unsupported cast type {cast} on {aid}")

            dmg_enum = {"MAGICAL": "DAMAGE_TYPE_MAGICAL", "PHYSICAL": "DAMAGE_TYPE_PHYSICAL", "PURE": "DAMAGE_TYPE_PURE"}.get(dmg_t, "")
            dmg_line = f'\t\t"AbilityUnitDamageType"\t"{dmg_enum}"\n' if dmg_enum else ""
            aoe_line = f'\t\t"AOERadius"\t\t\t\t"{decimal_text(vals["radius"])}"\n' if "radius" in vals else ""
            av_lines = [
                (
                    f'\t\t\t"{vk}"\t\t{{ "value" "{fmt_kv_num(vv)}" "affected_by_aoe_increase" "1" }}'
                    if (vk == "radius" or vk.endswith("_radius") or vk == "width")
                    and isinstance(vv, (int, float))
                    and not isinstance(vv, bool)
                    and float(vv) > 0
                    else f'\t\t\t"{vk}"\t\t"{fmt_kv_num(vv)}"'
                )
                for vk, vv in full_vals.items()
            ]
            av_blk = '\t\t"AbilityValues"\n\t\t{\n' + "\n".join(av_lines) + "\n\t\t}\n" if av_lines else ""

            vfx = a.get("vfx", {})
            pc_particles: list[str] = []
            for pk in ("fx", "proj", "statusFx"):
                vp = vfx.get(pk, "")
                if vp:
                    self.ab_vpcfs.add(vp)
                    pc_particles.append(vp)
            pc_blk = format_kv_precache_block([], pc_particles, [])
            cd_fmt = decimal_text(cd)

            if is_pure_stat_kv_aura(aid):
                self.kv_aura_count += 1
                base_cls_blk = '\t\t"BaseClass"\t\t\t\t"ability_datadriven"\n'
                mods_blk = format_kv_pure_stat_aura_modifiers_block(aid, str(a["icon"]), vals)
                mod_key = f"DOTA_Tooltip_mod_{aid}_aura"
                self.kv_aura_loc_zh[mod_key] = str(a["zh"][0])
                self.kv_aura_loc_zh[f"{mod_key}_Description"] = render_kv_modifier_tooltip_desc(
                    str(a["zh"][1]), full_vals
                )
            else:
                base_cls_blk = '\t\t"BaseClass"\t\t\t\t"ability_lua"\n\t\t"ScriptFile"\t\t\t"units/abilities/unit_abilities_entry.lua"\n'
                mods_blk = ""

            ab_kv_lines.append(
                f'\t"{aid}"\n\t{{\n'
                f"{base_cls_blk}"
                f'\t\t"AbilityTextureName"\t"{a["icon"]}"\n'
                f'\t\t"MaxLevel"\t\t\t\t"1"\n'
                f'\t\t"AbilityBehavior"\t\t"{beh}"\n'
                f"{tgt_blk}{dmg_line}"
                f'\t\t"AbilityCastRange"\t\t"{rng}"\n'
                f'\t\t"AbilityCastPoint"\t\t"{cp_str}"\n'
                f'\t\t"AbilityCooldown"\t\t"{cd_fmt}"\n'
                f'\t\t"AbilityManaCost"\t\t"{mc}"\n'
                f"{aoe_line}{av_blk}{mods_blk}{pc_blk}\t}}"
            )
            self.ability_loc_zh.append((f"DOTA_Tooltip_ability_{aid}", str(a["zh"][0])))
            self.ability_loc_zh.append(
                (f"DOTA_Tooltip_ability_{aid}_Description", render_dota_tooltip_desc(a["zh"][1], full_vals))
            )

        # These single-source status tooltips share the spell's authored tuning (loaded from data/ui/unit_modifiers_zh.jsonl).
        templates = {
            row["tpl"]: row["vals"]
            for row in self.abilities
            if str(row.get("pool") or "") != "CREEP_BASE"
        }
        unit_mods_path = self.addon_dir / "data" / "ui" / "unit_modifiers_zh.jsonl"
        seen_unit_mods: set[str] = set()
        for urow in load_jsonl(unit_mods_path):
            m_id = str(urow.get("mod") or "").strip()
            z_t = str(urow.get("title_zh") or "").strip()
            z_d = str(urow.get("desc_zh") or "").strip()
            if not m_id or m_id in seen_unit_mods or not z_t or not z_d:
                raise ValueError(f"{unit_mods_path}: invalid or duplicate unit modifier entry {urow!r}")
            seen_unit_mods.add(m_id)
            template = str(urow.get("tpl") or "").strip()
            if template and template not in templates:
                raise ValueError(f"{unit_mods_path}: unknown template {template!r} on {m_id}")
            desc = render_kv_modifier_tooltip_desc(z_d, templates[template] if template else {})
            self.mod_loc_zh.append((f"DOTA_Tooltip_{m_id}", z_t))
            self.mod_loc_zh.append((f"DOTA_Tooltip_{m_id}_Description", desc))
        self.mod_loc_zh.extend(self.kv_aura_loc_zh.items())

        emit_intrinsic_datadriven_abilities(ab_kv_lines)
        ab_kv_lines.append("}")
        write_text_if_changed(
            self.game_dir / "scripts" / "npc" / "units" / "npc_abilities_units.kv",
            "\n".join(ab_kv_lines) + "\n",
        )

    def _emit_rulers_and_base_summons(self) -> None:
        ability_summon_rows = [r for r in self.constructs_rows if str(r.get("role", "")) == "ABILITY_SUMMON"]
        self.unit_loc_zh = {
            "npc_ot_u_cam_anchor": str(self.construct_by_uid["UT1"]["short_name_zh"]),
        }
        for c_row in ability_summon_rows:
            self.unit_loc_zh[str(c_row["npc_name"])] = str(c_row["short_name_zh"])

        self.register_unit_kv({
            "name": "npc_ot_u_cam_anchor",
            "pc_models": ["models/development/invisiblebox.vmdl"],
            "pc_particles": [],
            "pc_soundfiles": [],
            "body_lines": format_creature_kv_block(
                model="models/development/invisiblebox.vmdl",
                combat_hero_class=False,
                level=1,
                attack_cap="DOTA_UNIT_CAP_NO_ATTACK",
                proj_speed=None,
                move_cap="DOTA_UNIT_CAP_MOVE_NONE",
                hp=10000,  # camera infrastructure does not enter combat
                mr=rules()["baseMagicResistancePct"],
                anim_ignores_scale=False,
                min_ability_slots=0,
            ),
        })

        for c_row in ability_summon_rows:
            sm_uid = str(c_row["uid"])
            sum_nm = str(c_row["npc_name"])
            sum_mdl = str(c_row["model"])
            sum_wspec = self.wspec_by_uid[sm_uid]
            sum_hp = c_row["base_hp"]
            sum_dmin = c_row["base_atk"]
            sum_arm = c_row["base_armor"]
            sum_sfx = str(c_row.get("soundfile") or "soundevents/game_sounds_creeps.vsndevts")
            sum_move_cap = str(c_row.get("move_cap") or "DOTA_UNIT_CAP_MOVE_GROUND")
            sum_hp_regen = float(c_row["hp_regen"])
            sum_hp_regen_fmt: int | float = int(sum_hp_regen) if sum_hp_regen.is_integer() else sum_hp_regen
            has_atk = str(sum_wspec["attack_cap"]) != "DOTA_UNIT_CAP_NO_ATTACK"
            render_sum_mdl = render_model(sum_mdl)
            self.register_unit_kv({
                "name": sum_nm,
                "pc_models": [render_sum_mdl],
                "pc_particles": [],
                "pc_soundfiles": [sum_sfx],
                "body_lines": format_creature_kv_block(
                    model=render_sum_mdl,
                    wspec=sum_wspec,
                    pf_scale="0.30" if sum_wspec["pathfinding_search_depth_scale"] < 0.5 else "1.0",
                    level=int(c_row.get("level", 3)),
                    attack_cap=str(sum_wspec["attack_cap"]),
                    atk_min=sum_dmin if has_atk else None,
                    atk_max=c_row["atk_max"] if has_atk else None,
                    atk_rate=decimal_text(c_row.get("attack_rate", 1.35)) if has_atk else "",
                    atk_pt=decimal_text(c_row.get("attack_point", 0.35)) if has_atk else "",
                    atk_range=sum_wspec["attack_range"] if has_atk else None,
                    acq_range=int(c_row.get("acq_range", 950)) if has_atk else None,
                    proj_speed=1000 if has_atk else None,
                    move_cap=sum_move_cap,
                    move_speed=sum_wspec["move_speed"],
                    turn_rate=sum_wspec["turn_rate"],
                    hp=sum_hp,
                    hp_regen=sum_hp_regen_fmt,
                    armor=sum_arm,
                    mr=c_row["mag_res"],
                    min_ability_slots=0,
                ),
            })
            is_sum_melee = "MELEE" in str(sum_wspec["attack_cap"])
            self.register_roster_entry({
                "uid": sm_uid, "cat": "CREEP",
                "cap_npc": sum_nm, "cap_mg": "default", "rig_bg": self.resolve_merged_root_bgs(sum_mdl),
                "w_bg": {}, "w_mg": {}, "hero_npc": "", "rig_model": render_sum_mdl, "afx": "", "wearables": [],
                "am": compute_prebaked_activity_modifiers("", render_sum_mdl, "default", [], self.wearable_act_mods_all, is_sum_melee),
                "flags": compute_unit_flags("", render_sum_mdl, [], is_sum_melee),
                "extra_caps": [], "bound_summons": [], "squads": [],
                "scale": float(sum_wspec["new_scale"]), "hull": float(sum_wspec["set_hull_radius_arg"]),
                "rk": "NORMAL", "night_rig": "", "night_w": [], "npcs": [sum_nm], "_is_summon": True,
            })
            self.register_uid_lookup(
                sm_uid, sum_nm, sm_uid, "SUMMON", str(c_row["name_zh"]),
                "RANGED" in str(sum_wspec["attack_cap"]), sum_hp, sum_dmin, sum_arm,
                float(sum_wspec["effective_padded_hull_radius"]), float(sum_wspec.get("body_vis_r", c_row["body_vis_r"])),
            )

    def _resolve_hero_wearable_maps(
        self,
        hero_npc: str,
        eff_rig_mdl: str,
        eff_wearables: list[str],
        raw_night_w: list[str],
        night_rig: str,
        lo: dict[str, Any],
    ) -> tuple[dict[str, dict[str, int]], dict[str, str], list[str]]:
        w_bg_map: dict[str, dict[str, int]] = {}
        w_mg_map: dict[str, str] = {}
        sp_itemdef_skins = dict(lo["sp_attach"])
        exp_item_defs_set = {int(d) for d in lo["item_defs"]}

        for wm in eff_wearables:
            wm_meta = self.mesh_meta_gt1.get(wm, {})
            st_w = lo["model_styles"].get(wm, {})
            exp_bgs = dict(st_w["bodygroups"]) if isinstance(st_w.get("bodygroups"), dict) else None
            bgs_w = self.resolve_merged_wearable_bgs(wm, eff_rig_mdl, exp_bgs)
            display_wm = render_model(wm)
            mg_w = str(st_w.get("material_group", "") or "")
            if not mg_w or mg_w == "default":
                _, eskin_chk = resolve_itemdef_for_wearable(
                    wm, hero_npc, bgs_w, st_w.get("econ_skin"), self.econ_tables, sp_itemdef_skins, explicit_defs=exp_item_defs_set
                )
                ds = lo["model_defs"].get(wm, "")
                style = lo["item_styles"].get(ds, str(eskin_chk))
                skin = str(self.econ_visuals.styles.get(ds, {}).get(style, {}).get("skin", eskin_chk))
                if skin not in ("", "0", "default"):
                    mg_w = skin
            if mg_w == "1" and "/wraith_king/arcana/wraith_king_arcana_" in wm and (not exp_bgs or "arcana" not in exp_bgs):
                bgs_w = self.resolve_merged_wearable_bgs(wm, eff_rig_mdl, {**(exp_bgs or {}), "arcana": 2})
            mg_w = normalize_material_group_name(mg_w, wm_meta.get("material_groups"))
            if bgs_w:
                w_bg_map[display_wm] = bgs_w
            if mg_w and mg_w != "default":
                w_mg_map[display_wm] = mg_w

        w_rendered = render_models(eff_wearables)
        for day_wm, raw_nwm in zip(w_rendered, raw_night_w):
            disp_nwm = render_model(raw_nwm)
            # TI10 day and night arms use separate names for the same material slots.
            if raw_nwm.endswith("/ns_ti10_immortal_arms_night.vmdl") and day_wm in w_mg_map:
                w_mg_map[disp_nwm] = w_mg_map[day_wm] + "_night"
            if disp_nwm not in w_bg_map:
                nbgs = self.resolve_merged_wearable_bgs(raw_nwm, night_rig)
                if nbgs:
                    w_bg_map[disp_nwm] = nbgs
        return w_bg_map, w_mg_map, w_rendered

    def add_hero_creature_npc(
        self,
        unit_entry_id: str,
        unit_uid: str,
        lo: dict[str, Any],
        *,
        is_boss_unit: bool = False,
        abilities_in: list[str] | None = None,
        hero_kit_override: list[str] | None = None,
        extra_pc_models: list[str] | None = None,
        captain_rank: str = "",
        is_rec_troop: bool = False,
        is_hero_creep: bool = False,
        is_primary_leader: bool = False,
        mute_sfx: bool = False,
        idle_sound_loop: str = "",
        vfx_key_override: str = "",
        day_night_swap: bool = False,
        stats_in: dict[str, Any] | None = None,
        allow_hero_creep_vfx: bool = False,
    ) -> HeroNpcResult:
        npc_nm = f"npc_ot_u_{unit_uid.lower()}"
        wspec = self.wspec_by_uid[unit_uid]
        scale_val = float(wspec["new_scale"])

        hero_npc = lo["base_npc"]
        rig_mdl = lo["rig_model"]
        wearables = filter_hero_wearables(lo["models"], rig_mdl, hero_npc, econ_tables=self.econ_tables, item_defs=lo["item_defs"])

        is_tiny_unit = is_tiny_rig(hero_npc, rig_mdl)
        if is_tiny_unit:
            eff_rig_mdl, eff_wearables, tiny_anim_pc = split_tiny_body_and_weapon(rig_mdl, wearables)
        else:
            eff_rig_mdl, eff_wearables, tiny_anim_pc = rig_mdl, list(wearables), []
        render_rig_mdl = render_model(eff_rig_mdl)

        is_ns_unit = (hero_npc == "npc_dota_hero_night_stalker") and (not is_hero_creep or day_night_swap)
        night_rig = NS_NIGHT_MODEL if is_ns_unit else ""
        raw_night_w: list[str] = []
        if is_ns_unit:
            for cand_nw in resolve_ns_night_wearables(eff_wearables):
                raw_night_w.append(
                    cand_nw
                    if ((cand_nw + "_c") in self.pak or (self.game_dir / (cand_nw + "_c")).is_file())
                    else cand_nw.replace("_night.vmdl", ".vmdl")
                )
        night_w = render_models(raw_night_w)

        hero_kit_info = self.hero_kits_map.get(hero_npc)
        atk_cap = str(wspec["attack_cap"])
        is_melee_unit = "MELEE" in atk_cap
        if is_tiny_unit:
            atk_pt, proj_vpcf, proj_spd = "0.40", "", 1000
        else:
            atk_pt = "0.30" if hero_npc == "npc_dota_hero_batrider" else ("0.40" if hero_npc == "npc_dota_hero_jakiro" else "0.35")
            if "RANGED" in atk_cap:
                if wspec.get("projectile_model"):
                    proj_vpcf, proj_spd = str(wspec["projectile_model"]), int(wspec.get("projectile_speed") or 1100)
                else:
                    kit_proj = str(hero_kit_info["proj"]) if hero_kit_info and hero_kit_info.get("proj") else "particles/base_attacks/generic_projectile.vpcf"
                    kit_pspd = int(hero_kit_info["pspd"]) if hero_kit_info and int(hero_kit_info.get("pspd", 0)) > 0 else 0
                    proj_vpcf, proj_spd = resolve_ta_or_io_projectile(hero_npc, eff_wearables, kit_proj, kit_pspd)
            else:
                proj_vpcf, proj_spd = "", 1000

        rig_mg = lo["rig_mg"]
        if not rig_mg:
            for ds, style in lo["item_styles"].items():
                item = self.items_vfx_map.get(ds, {})
                if (item.get("slot") == "hero_base" and not item.get("mp")
                        and (not item.get("entity_models") or eff_rig_mdl in item["entity_models"])):
                    rig_mg = next((m["skin"] for m in self.econ_visuals.active(ds, "model_skin", style, 0)), "")
                    if rig_mg == "0":
                        rig_mg = ""
                    if rig_mg:
                        break
        rig_mg_resolved = normalize_material_group_name(
            str(rig_mg or self.rig_default_mg.get(eff_rig_mdl, "") or ""),
            self.mesh_meta_gt1.get(eff_rig_mdl, {}).get("material_groups"),
        )
        rig_bgs_resolved = self.resolve_merged_root_bgs(eff_rig_mdl, hero_npc, eff_wearables, lo["rig_bgs"])
        w_bg_map, w_mg_map, w_rendered = self._resolve_hero_wearable_maps(
            hero_npc, eff_rig_mdl, eff_wearables, raw_night_w, night_rig, lo
        )

        prebaked_am = compute_prebaked_activity_modifiers(
            hero_npc, render_rig_mdl, rig_mg_resolved or "default", w_rendered, self.wearable_act_mods_all, is_melee_unit
        )
        prebaked_am = resolve_worn_activities(self, lo, eff_rig_mdl, rig_mg_resolved, eff_wearables, prebaked_am)
        prebaked_flags = compute_unit_flags(hero_npc, render_rig_mdl, w_rendered, is_melee_unit, day_night_swap=day_night_swap)
        vfx_rig_mg_resolved = rig_mg_resolved
        if unit_uid.startswith("CM"):
            self.portrait_outfits[unit_uid] = dict(
                modifiers=[m.lower() for m in prebaked_am],
                base_rig_mdl=eff_rig_mdl, base_mg=rig_mg_resolved, base_bgs=rig_bgs_resolved,
                wearables=w_rendered, w_bg_map=w_bg_map, w_mg_map=w_mg_map,
            )
        # Original-model afterimages and the stationary Bulldoze spirit only see
        # the root mesh. Bake the equipped style into that mesh once per loadout.
        if hero_npc in (
            "npc_dota_hero_kez", "npc_dota_hero_storm_spirit",
            "npc_dota_hero_ember_spirit", "npc_dota_hero_spirit_breaker",
        ) and w_rendered:
            render_rig_mdl = synthesize_composite_hero_vmdl(
                self.pak,
                self.game_dir,
                hero_tag=hero_npc.removeprefix("npc_dota_hero_"),
                base_rig_mdl=eff_rig_mdl,
                base_mg=rig_mg_resolved,
                base_bgs=rig_bgs_resolved,
                wearables=w_rendered,
                w_bg_map=w_bg_map,
                w_mg_map=w_mg_map,
            )
            self.active_composite_vmdls.add(render_rig_mdl)
            rig_mg_resolved = ""
            rig_bgs_resolved = {}
            w_rendered = []
            w_bg_map = {}
            w_mg_map = {}

        eff_u_in = [a for a in (abilities_in or []) if a]
        if is_hero_creep:
            vis_abs, full_abs, included_native = eff_u_in, list(eff_u_in), False
        else:
            vis_abs, full_abs, included_native = assemble_hero_unit_abilities(
                hero_npc,
                eff_u_in,
                captain_rank,
                is_boss_unit,
                is_rec_troop,
                self.hero_kits_map,
                self.ab_by_id,
                hero_kit_override=hero_kit_override,
            )
        if vis_abs:
            self.npc_loadout_map[npc_nm] = list(vis_abs)

        hero_sfx = (
            ""
            if mute_sfx
            else ((str(hero_kit_info["sfx"]) if hero_kit_info and hero_kit_info.get("sfx") else "") or hero_soundfile_for_npc(hero_npc, self.hero_sfx_overrides))
        )
        air_int_h = str(wspec.get("air_intrinsic") or "")
        kv_abs_h = list(full_abs) + ([air_int_h] if air_int_h and air_int_h not in full_abs else [])

        st = stats_in or {}
        unit_lvl = int(st["level"] if is_boss_unit else st.get("level", 1 if is_hero_creep else (12 if captain_rank == "CHAMPION" else 6)))
        s_mana: str | None = None
        s_mreg: str | None = None
        if full_abs or st["mana"] > 0:
            s_mana = decimal_text(st["mana"])
            s_mreg = decimal_text(st["mana_regen"])
        vis_day, vis_night = (0, 0) if is_hero_creep else ((2500, 2200) if is_boss_unit else (1100, 950))
        eff_idle_loop = (
            ""
            if mute_sfx
            else (idle_sound_loop or (HERO_BOSS_IDLE_LOOP_BY_NPC.get(hero_npc, "") if is_boss_unit else ""))
        )

        body_lines = format_creature_kv_block(
            model=render_rig_mdl,
            wspec=wspec,
            scale=scale_val,
            considered_hero=is_boss_unit,
            is_boss_creature=is_boss_unit,
            is_ancient=is_boss_unit,
            has_inventory=bool(is_primary_leader or is_boss_unit),
            pf_scale=f"{float(wspec['pathfinding_search_depth_scale']):.2f}",
            level=unit_lvl,
            attack_cap=atk_cap,
            atk_min=st["atk_min"],
            atk_max=st["atk_max"],
            atk_rate=decimal_text(st['bat']),
            atk_pt=atk_pt,
            atk_range=wspec["attack_range"],
            acq_range=2200 if is_boss_unit else 1050,
            soundfile=hero_sfx,
            idle_sound_loop=eff_idle_loop,
            minimap_icon="minimap_roshancamp" if is_boss_unit else "",
            minimap_icon_size=275 if is_boss_unit else 0,
            proj_model=proj_vpcf,
            proj_speed=proj_spd,
            move_speed=wspec["move_speed"],
            turn_rate=wspec["turn_rate"],
            hp=st["hp"],
            hp_regen=st["hp_regen"],
            mana=s_mana,
            mana_regen=s_mreg,
            armor=st["armor"],
            mr=st["mr"],
            anim_kv_lines=format_unit_anim_kv_lines(hero_npc, render_rig_mdl, self.rig_kv_anim_overrides, self.hero_kv_anim),
            abilities=kv_abs_h,
            min_ability_slots=4,
            vision_day=vis_day,
            vision_night=vis_night,
        )

        all_pc_models, all_pc_particles, all_pc_pfolders, all_pc_sounds = self._resolve_hero_creature_precache(
            unit_entry_id=unit_entry_id,
            unit_uid=unit_uid,
            lo=lo,
            hero_npc=hero_npc,
            eff_rig_mdl=eff_rig_mdl,
            render_rig_mdl=render_rig_mdl,
            rig_mg_resolved=vfx_rig_mg_resolved,
            eff_wearables=eff_wearables,
            w_rendered=w_rendered,
            extra_pc_models=extra_pc_models,
            tiny_anim_pc=tiny_anim_pc,
            is_tiny_unit=is_tiny_unit,
            is_ns_unit=is_ns_unit,
            night_rig=night_rig,
            night_w=night_w,
            is_primary_leader=is_primary_leader,
            is_boss_unit=is_boss_unit,
            allow_hero_creep_vfx=allow_hero_creep_vfx,
            vfx_key_override=vfx_key_override,
            proj_vpcf=proj_vpcf,
            hero_kit_info=hero_kit_info,
            included_native=included_native,
            hero_sfx=hero_sfx,
        )

        self.register_unit_kv({
            "name": npc_nm, "pc_models": all_pc_models, "pc_particles": all_pc_particles,
            "pc_particle_folders": all_pc_pfolders, "pc_soundfiles": all_pc_sounds, "body_lines": body_lines,
        })
        return HeroNpcResult(
            npc_nm=npc_nm,
            render_rig_mdl=render_rig_mdl,
            w_rendered=w_rendered,
            rig_bgs_resolved=rig_bgs_resolved,
            rig_mg_resolved=rig_mg_resolved,
            w_bg_map=w_bg_map,
            w_mg_map=w_mg_map,
            prebaked_am=prebaked_am,
            prebaked_flags=prebaked_flags,
            scale_val=scale_val,
            hull=float(wspec["set_hull_radius_arg"]),
            night_rig=night_rig,
            night_w=night_w,
            pc_models=all_pc_models,
            pc_particles=all_pc_particles,
            pc_sounds=all_pc_sounds,
            pc_pfolders=all_pc_pfolders,
        )

    def _resolve_hero_creature_precache(
        self,
        *,
        unit_entry_id: str,
        unit_uid: str,
        lo: dict[str, Any],
        hero_npc: str,
        eff_rig_mdl: str,
        render_rig_mdl: str,
        rig_mg_resolved: str,
        eff_wearables: list[str],
        w_rendered: list[str],
        extra_pc_models: list[str] | None,
        tiny_anim_pc: list[str],
        is_tiny_unit: bool,
        is_ns_unit: bool,
        night_rig: str,
        night_w: list[str],
        is_primary_leader: bool,
        is_boss_unit: bool,
        allow_hero_creep_vfx: bool,
        vfx_key_override: str,
        proj_vpcf: str,
        hero_kit_info: dict[str, Any] | None,
        included_native: bool,
        hero_sfx: str,
    ) -> tuple[list[str], list[str], list[str], list[str]]:
        io_mdls, io_pfxs, io_pfolders = resolve_io_ti7_extra_assets([eff_rig_mdl, *eff_wearables])
        all_pc_models = (
            [render_rig_mdl, *w_rendered, *render_models(extra_pc_models or []), *render_models(tiny_anim_pc)]
            + ([DEFAULT_TINY_TREE_MODEL] if is_tiny_unit else [])
            + ([night_rig] if night_rig else [])
            + list(night_w)
            + io_mdls
        )
        is_cmd_preview = unit_uid.startswith("CM") or unit_entry_id.startswith("cmd_")
        is_zero_mesh_wisp = "heroes/wisp/wisp.vmdl" in eff_rig_mdl.lower() and not any(
            tok in wm.lower() for wm in eff_wearables for tok in ("io_ti7", "dark_carnival_io", "io_calavera")
        )
        allow_cosmetic_vfx = bool(is_primary_leader or is_boss_unit or is_cmd_preview or is_zero_mesh_wisp or allow_hero_creep_vfx)
        cosmetic_vfx_specs = (
            resolve_unit_cosmetic_vfx_specs(
                self, hero_npc, eff_rig_mdl, rig_mg_resolved, eff_wearables, lo
            )
            if allow_cosmetic_vfx
            else []
        )
        if not cosmetic_vfx_specs and is_zero_mesh_wisp and "particles/units/heroes/hero_wisp/wisp_ambient.vpcf" in self.vpcf_drivers_all:
            self.used_vpcf_drivers.add("particles/units/heroes/hero_wisp/wisp_ambient.vpcf")
            cosmetic_vfx_specs = [{"fx": "particles/units/heroes/hero_wisp/wisp_ambient.vpcf", "mdl": ""}]
        if cosmetic_vfx_specs:
            w_idx_by_lc: dict[str, int] = {}
            for w_i, wm_r in enumerate(w_rendered):
                w_idx_by_lc.setdefault(wm_r.lower(), w_i)
            self.npc_ambient_vfx_map[vfx_key_override or unit_uid] = [
                {**fx_it, "wi": w_idx_by_lc.get(str(fx_it.get("mdl") or "").lower(), -1) if fx_it.get("mdl") else -1}
                for fx_it in cosmetic_vfx_specs
            ]

        all_pc_particles = ([proj_vpcf] if proj_vpcf else []) + [it["fx"] for it in cosmetic_vfx_specs] + io_pfxs
        if is_tiny_unit:
            all_pc_particles.append("particles/units/heroes/hero_tiny/tiny_craggy_cleave.vpcf")
        if hero_npc == "npc_dota_hero_templar_assassin":
            all_pc_particles.extend([
                "particles/units/heroes/hero_templar_assassin/templar_assassin_ambient.vpcf",
                "particles/units/heroes/hero_templar_assassin/templar_assassin_psi_blade.vpcf",
                "particles/econ/items/templar_assassin/templar_assassin_focal/ta_focal_psi_blade.vpcf",
            ])
        if hero_npc == "npc_dota_hero_pugna" and is_boss_unit:
            all_pc_particles.extend([
                "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast.vpcf",
                "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast_pre.vpcf",
                "particles/econ/items/pugna/dark_carnival/pugna_carnival_decrepify.vpcf",
                "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain.vpcf",
                "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain_shard.vpcf",
            ])
        if hero_npc == "npc_dota_hero_bloodseeker":
            all_pc_particles.extend([
                "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe.vpcf",
                "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_activation.vpcf",
                "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe_pulse.vpcf",
            ])
        if is_ns_unit:
            all_pc_particles.extend(NS_EXTRA_PRECACHE_PARTICLES)
        if render_rig_mdl == "models/items/razor/razor_arcana/razor_arcana.vmdl":
            all_pc_particles.extend([
                "particles/econ/items/razor/razor_arcana/razor_arcana_base_attack.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_base_attack_impact.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_v2_base_attack.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_v2_base_attack_impact.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_melee_attack.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_sword_attack_swoosh_left.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_sword_attack_swoosh_left_v2.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_sword_attack_swoosh_right.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_sword_attack_swoosh_right_v2.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_whip_attack_ranged.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_v2_whip_attack_ranged.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_whip_attack_ranged_sparks_start.vpcf",
                "particles/econ/items/razor/razor_arcana/razor_arcana_v2_whip_attack_ranged_sparks_start.vpcf",
            ])
        all_pc_pfolders = list(hero_kit_info["pf"]) if (included_native and hero_kit_info) else []
        for pf_io in io_pfolders:
            if pf_io not in all_pc_pfolders:
                all_pc_pfolders.append(pf_io)
        all_pc_sounds = [hero_sfx] if hero_sfx else []
        return all_pc_models, all_pc_particles, all_pc_pfolders, all_pc_sounds

    def register_model_creature_npc(
        self,
        unit_uid: str,
        mdl: str,
        *,
        ab_list: list[str] | None = None,
        bonemerge_mdls: list[str] | None = None,
        extra_pc_mdls: list[str] | None = None,
        stats_in: dict[str, Any] | None = None,
        day_night_swap: bool = False,
        is_boss_role: bool = False,
        is_elite_creep: bool = False,
        dedup_summon: bool = False,
        sound_set: str = "",
        soundfile: str = "",
    ) -> tuple[str, float, float]:
        if dedup_summon and unit_uid in self.creep_uid_map:
            cached_nm = self.creep_uid_map[unit_uid]
            ws_c = self.wspec_by_uid[unit_uid]
            return cached_nm, float(ws_c["set_hull_radius_arg"]), float(ws_c["new_scale"])
        if day_night_swap:
            mdl = NS_DAY_MODEL
            bonemerge_mdls = list(NS_DEFAULT_DAY_WEARABLES)
            extra_pc_mdls = list(extra_pc_mdls or []) + [NS_NIGHT_MODEL, *NS_DEFAULT_NIGHT_WEARABLES]

        npc_nm = f"npc_ot_u_{unit_uid.lower()}"
        if dedup_summon:
            self.creep_uid_map[unit_uid] = npc_nm
        wspec = self.wspec_by_uid[unit_uid]
        render_mdl = render_model(mdl)
        eff_sc = float(wspec["new_scale"])
        set_hull = float(wspec["set_hull_radius_arg"])
        atk_cap = str(wspec["attack_cap"])
        pf_scale_s = (
            ("0.30" if wspec["pathfinding_search_depth_scale"] < 0.5 else "1.0")
            if dedup_summon
            else f"{float(wspec['pathfinding_search_depth_scale']):.2f}"
        )
        air_int = str(wspec.get("air_intrinsic") or "")
        mspec = classify_mobile_cast_attack_spec(mdl, self.mobile_cast_rules)
        st = stats_in or {}
        mspec_amb = ""
        if mspec is not None:
            mspec_amb = str(mspec.get("ambient_fx") or "") if is_boss_role else ""
            self.cast_atk_npc_specs[npc_nm] = {**mspec, "ambient_fx": mspec_amb}
            acq_rng, atk_rate, atk_pt = 1050, decimal_text(st['bat']), decimal_text(mspec['atk_pt'])
        else:
            acq_rng = 1050 if (not dedup_summon and int(wspec["attack_range"]) >= 700) else 1000
            raw_atk_pt = wspec.get("attack_point")
            atk_rate = decimal_text(st['bat'])
            atk_pt = decimal_text(raw_atk_pt) if raw_atk_pt is not None else "0.35"

        if "RANGED" in atk_cap:
            proj_vpcf = str(
                wspec.get("projectile_model")
                or (mspec["proj"] if mspec and mspec.get("proj") else "particles/base_attacks/generic_projectile.vpcf")
            )
            proj_spd: int | None = int(wspec.get("projectile_speed") or 1000)
        else:
            proj_vpcf = ""
            proj_spd = 1000 if (not dedup_summon or mspec is not None) else None

        abs_clean = collect_unique_abilities(list(ab_list or []), limit=6) if dedup_summon else [a for a in (ab_list or []) if a]
        if abs_clean:
            self.npc_loadout_map[npc_nm] = list(abs_clean)
        kv_abs = list(abs_clean) + ([air_int] if air_int and air_int not in abs_clean else [])

        st_lvl = int(st["level"] if is_boss_role else st.get("level", (5 if abs_clean else 3)))
        st_dmin, st_dmax = st["atk_min"], st["atk_max"]
        st_hp, st_arm = st["hp"], st["armor"]
        st_mana, st_mreg = st["mana"], st["mana_regen"]
        emit_mana = dedup_summon or bool(abs_clean) or st_mana > 0
        ns_sfx = (
            soundfile
            or (
                "soundevents/game_sounds_heroes/game_sounds_nightstalker.vsndevts"
                if day_night_swap
                else (
                    "soundevents/game_sounds_heroes/game_sounds_visage.vsndevts"
                    if unit_uid in ("EC047", "ED025", "ED026")
                    else ""
                )
            )
        )
        if proj_vpcf:
            self.ab_vpcfs.add(proj_vpcf)
        extra_unit_particles: list[str] = []
        if unit_uid == "EC047":
            extra_unit_particles.extend([
                "particles/econ/items/visage/immortal_familiar/visage_immortal_ti5/visage_familiar_ambient_ti5.vpcf",
                "particles/units/heroes/hero_visage/visage_stone_form.vpcf",
                "particles/units/heroes/hero_visage/visage_stoneform_blast.vpcf",
            ])

        body_lines = format_creature_kv_block(
            model=render_mdl,
            wspec=wspec,
            scale=eff_sc,
            considered_hero=bool(is_boss_role),
            is_boss_creature=is_boss_role,
            is_ancient=is_boss_role,
            has_inventory=is_boss_role,
            pf_scale=pf_scale_s,
            level=st_lvl,
            attack_cap=atk_cap,
            atk_min=st_dmin,
            atk_max=st_dmax,
            atk_rate=atk_rate,
            atk_pt=atk_pt,
            atk_range=wspec["attack_range"],
            acq_range=2200 if is_boss_role else acq_rng,
            sound_set=sound_set,
            soundfile=ns_sfx,
            minimap_icon="minimap_roshancamp" if is_boss_role else ("minimap_enemyicon" if is_elite_creep else ""),
            minimap_icon_size=275 if is_boss_role else (220 if is_elite_creep else 0),
            proj_model=proj_vpcf,
            proj_speed=proj_spd,
            move_speed=wspec["move_speed"],
            turn_rate=wspec["turn_rate"],
            hp=st_hp,
            hp_regen=st["hp_regen"],
            mana=st_mana if emit_mana else None,
            mana_regen=st_mreg if emit_mana else None,
            armor=st_arm,
            mr=st["mr"],
            anim_kv_lines=format_unit_anim_kv_lines("", render_mdl, self.rig_kv_anim_overrides, self.hero_kv_anim),
            abilities=kv_abs,
            min_ability_slots=0 if dedup_summon else 4,
            vision_day=2500 if is_boss_role else 0,
            vision_night=2200 if is_boss_role else 0,
        )
        self.register_unit_kv({
            "name": npc_nm,
            "pc_models": [render_mdl, *render_models(bonemerge_mdls or []), *render_models(extra_pc_mdls or [])],
            "pc_particles": [p for p in (proj_vpcf, mspec_amb) if p]
            + extra_unit_particles
            + (list(NS_EXTRA_PRECACHE_PARTICLES) if day_night_swap else []),
            "pc_soundfiles": [ns_sfx] if ns_sfx else [],
            "body_lines": body_lines,
        })
        return npc_nm, set_hull, eff_sc

    def _write_roster_kv(self) -> None:
        unit_kv_lines: list[str] = [
            "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
            '"DOTAUnits"', "{", '\t"Version"\t"1"',
        ]
        for urec in self.unit_kv_records:
            body_str = "\n".join(urec["body_lines"])
            pc_blk = format_kv_precache_block(
                urec["pc_models"], urec["pc_particles"], urec["pc_soundfiles"], urec.get("pc_particle_folders")
            )
            unit_kv_lines.append(f'\t"{urec["name"]}"\n\t{{\n{pc_blk}{body_str}\n\t}}')
        unit_kv_lines.append("}")
        write_text_if_changed(
            self.game_dir / "scripts" / "npc" / "units" / "npc_units_roster.kv",
            "\n".join(unit_kv_lines) + "\n",
        )

    def _collect_uris_and_build_result(self) -> dict[str, Any]:
        unit_loc_pairs: list[tuple[str, str]] = []
        for uk, uv in sorted(self.unit_loc_zh.items()):
            unit_loc_pairs.append((uk, uv))
            if uk.upper() != uk:
                unit_loc_pairs.append((uk.upper(), uv))

        skin_carrier_kv_blocks = [
            *(blk for _nm, blk in self.cmd_skin_carrier_blocks),
        ]
        return {
            "roster_units_count": len(self.unit_kv_records),
            "ability_costs": {row["id"]: row["mc"] for row in self.abilities},
            "roster_abilities_count": len(self.abilities),
            "kv_pure_stat_auras_count": self.kv_aura_count,
            "roster_entries_count": len(self.roster_entries),
            "ambient_vfx_keys_count": len(self.npc_ambient_vfx_map),
            "hitbox_vmdl_count": len(PATCHED_MODEL_REMAP),
            "cmd_carriers_count": len(self.cmd_skin_carrier_blocks),
            "enemy_creeps_count": len(self.creeps_rows),
            "boss_specs_count": len(self.boss_specs_ts),
            "skin_carrier_kv_blocks": skin_carrier_kv_blocks,
            "creature_overrides": self.creature_ovs,
            "ability_loc_zh": self.ability_loc_zh,
            "mod_loc_zh": self.mod_loc_zh,
            "kv_aura_loc_zh": self.kv_aura_loc_zh,
            "unit_loc_zh": unit_loc_pairs,
        }

    def run(self) -> dict[str, Any]:
        ensure_patched_unit_hitboxes(self.pak, self.game_dir)
        self._load_datasets_and_caches()
        self._emit_unit_abilities_kv()
        self._emit_rulers_and_base_summons()
        emit_all_roster_units(self)
        prune_stale_composite_vmdls(self.game_dir, self.active_composite_vmdls)
        self._write_roster_kv()
        emit_all_lua_and_dts(self)
        emit_all_roster_ts(self)
        return self._collect_uris_and_build_result()
