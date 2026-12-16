"""Boss & Commander unit roster passes for `RosterBuilder`."""

from __future__ import annotations

from typing import TYPE_CHECKING

from arcade_linux.vpk_loadout_lib import (
    compute_prebaked_activity_modifiers,
    compute_unit_flags,
    is_non_wearable_model,
    normalize_material_group_name,
    render_model,
    render_models,
)

from .kv_helpers import (
    NIAN_PORTRAIT_URI,
    collect_unique_abilities,
    format_skin_carrier_kv,
    unpack_unit_loadout,
)
from tavern.load import EXPLICIT_HERO_SCEPTER_SHARD_GRANTS

if TYPE_CHECKING:
    from .builder import RosterBuilder


def _emit_bosses(b: RosterBuilder) -> None:
    for bs in sorted(b.bosses_rows, key=lambda x: str(x["uid"])):
        b_u_code = str(bs["uid"])
        b_st = bs.get("stats") or {}
        b_short_zh = str(bs["short_name_zh"])
        b_lo = unpack_unit_loadout(bs)
        b_combat_role = str(bs.get("combat_role") or "TANK").upper()
        b_pair_uid = str(bs.get("pair_uid") or "")
        b_arch_uid = str(bs.get("archetype_uid") or b_u_code)

        if bs.get("unit_kind") == "HERO_SKIN_UNIT":
            eid = str(bs["uid"] if not bs.get("unit_id") else bs["unit_id"])
            b.register_alias(eid, b_u_code)
            boss_abs_h = [a for a in (bs.get("abilities") or []) if a]
            boss_kit_ovr = [str(a).strip() for a in (bs.get("hero_kit_override") or []) if str(a).strip()] or None
            boss_extra_pc = [str(m).strip() for m in (bs.get("extra_precache_models") or []) if str(m).strip()] or None
            hr = b.add_hero_creature_npc(
                eid, b_u_code, b_lo, is_boss_unit=True, abilities_in=boss_abs_h,
                hero_kit_override=boss_kit_ovr,
                extra_pc_models=boss_extra_pc,
                captain_rank="BOSS",
                idle_sound_loop=str(bs.get("idle_sound_loop") or ""),
                stats_in=b_st,
            )
            b.unit_loc_zh[hr.npc_nm] = b_short_zh
            b_entry_npcs = b.collect_entry_npcs(hr.npc_nm, [], [], [])
            b.register_roster_entry({
                "uid": b_u_code, "cat": "BOSS",
                "cap_npc": hr.npc_nm, "cap_mg": hr.rig_mg_resolved or "default", "rig_bg": hr.rig_bgs_resolved,
                "w_bg": hr.w_bg_map, "w_mg": hr.w_mg_map, "hero_npc": b_lo["base_npc"], "rig_model": hr.render_rig_mdl,
                "afx": "", "wearables": hr.w_rendered, "am": hr.prebaked_am, "flags": hr.prebaked_flags,
                "extra_caps": [], "bound_summons": [], "squads": [], "scale": hr.scale_val, "hull": hr.hull,
                "rk": "BOSS", "night_rig": hr.night_rig, "night_w": hr.night_w, "npcs": b_entry_npcs,
            })
            b_wspec = b.wspec_by_uid[b_u_code]
            b.register_uid_lookup(
                b_u_code, hr.npc_nm, b_u_code, "BOSS", b_short_zh,
                "RANGED" in str(b_wspec["attack_cap"]),
                b_st["hp"], b_st["atk_min"], b_st["armor"],
                float(b_wspec["effective_padded_hull_radius"]), float(b_wspec.get("body_vis_r", 0.0)),
                base_atk_max=b_st["atk_max"], base_mana=b_st["mana"],
                base_hp_regen=b_st["hp_regen"], base_mana_regen=b_st["mana_regen"],
                unit_tier=bs["unit_tier"], combat_role=b_combat_role, pair_uid=b_pair_uid, archetype_uid=b_arch_uid,
            )
            b.boss_raw_records.append({
                "uid": b_u_code, "bossId": eid, "entryId": b_u_code, "bossNpc": hr.npc_nm,
                "combatRole": b_combat_role, "pairUid": b_pair_uid, "archetypeUid": b_arch_uid,
                "sourceHeroNpc": b_lo["base_npc"],
                "portrait": str(bs.get("splash_art") or bs.get("portrait") or ""), "titleZh": b_short_zh, "isRanged": "RANGED" in str(b_wspec["attack_cap"]),
                "scale": hr.scale_val, "hull": hr.hull, "unitAbilities": boss_abs_h, "ownNpcs": b_entry_npcs,
                "fixedMutatorIdx": int(bs.get("fixed_mutator_idx", 0)),
            })
        else:
            eid = f"boss_{bs['creep_skin_id']}"
            b.register_alias(eid, b_u_code)
            boss_abs_c = [a for a in (bs.get("abilities") or []) if a]
            c_npc, b_hull, b_scale = b.register_model_creature_npc(
                b_u_code, b_lo["rig_model"], ab_list=boss_abs_c, stats_in=b_st, is_boss_role=True, dedup_summon=True
            )
            cb_wspec = b.wspec_by_uid[b_u_code]
            bm_boss = [m for m in b_lo["models"] if not is_non_wearable_model(m)]
            if bm_boss:
                b.extend_unit_precache(c_npc, models=bm_boss)
            cb_render_mdl = render_model(b_lo["rig_model"])
            cb_mg_norm = normalize_material_group_name(
                b_lo["rig_mg"], b.mesh_meta_gt1.get(b_lo["rig_model"], {}).get("material_groups")
            ) or "default"
            cb_w_list = render_models(bm_boss)
            cb_wbg = {
                render_model(bm_m): bm_bgs
                for bm_m in bm_boss
                if (bm_bgs := b.resolve_merged_wearable_bgs(bm_m, b_lo["rig_model"]))
            }
            cb_is_melee = "MELEE" in str(cb_wspec["attack_cap"])
            b.unit_loc_zh[c_npc] = b_short_zh
            b.register_roster_entry({
                "uid": b_u_code, "cat": "BOSS",
                "cap_npc": c_npc, "cap_mg": cb_mg_norm,
                "rig_bg": b.resolve_merged_root_bgs(b_lo["rig_model"], explicit_rig_bgs=b_lo["rig_bgs"]),
                "w_bg": cb_wbg, "w_mg": {}, "hero_npc": "", "rig_model": cb_render_mdl, "afx": "", "wearables": cb_w_list,
                "am": compute_prebaked_activity_modifiers("", cb_render_mdl, cb_mg_norm, cb_w_list, b.wearable_act_mods_all, cb_is_melee),
                "flags": compute_unit_flags("", cb_render_mdl, cb_w_list, cb_is_melee),
                "extra_caps": [], "bound_summons": [], "squads": [], "scale": b_scale, "hull": b_hull,
                "rk": "BOSS", "night_rig": "", "night_w": [], "npcs": [c_npc],
            })
            b.register_uid_lookup(
                b_u_code, c_npc, b_u_code, "BOSS", b_short_zh,
                "RANGED" in str(cb_wspec["attack_cap"]),
                b_st["hp"], b_st["atk_min"], b_st["armor"],
                float(cb_wspec["effective_padded_hull_radius"]), float(cb_wspec.get("body_vis_r", 0.0)),
                base_atk_max=b_st["atk_max"], base_mana=b_st["mana"],
                base_hp_regen=b_st["hp_regen"], base_mana_regen=b_st["mana_regen"],
                unit_tier=bs["unit_tier"], combat_role=b_combat_role, pair_uid=b_pair_uid, archetype_uid=b_arch_uid,
            )
            b.boss_raw_records.append({
                "uid": b_u_code, "bossId": eid, "entryId": b_u_code, "bossNpc": c_npc,
                "combatRole": b_combat_role, "pairUid": b_pair_uid, "archetypeUid": b_arch_uid,
                "sourceHeroNpc": str(bs.get("source_name_en") or b_lo["base_npc"] or "npc_dota_goodguys_cny_beast"),
                "portrait": NIAN_PORTRAIT_URI, "titleZh": b_short_zh,
                "isRanged": "RANGED" in str(cb_wspec["attack_cap"]), "scale": b_scale, "hull": b_hull,
                "unitAbilities": collect_unique_abilities(boss_abs_c, limit=6), "ownNpcs": [c_npc],
                "fixedMutatorIdx": int(bs.get("fixed_mutator_idx", 0)),
            })


def _emit_commanders(b: RosterBuilder) -> None:
    for cm in sorted(b.commanders_rows, key=lambda x: str(x["uid"])):
        eid = str(cm["commander_id"])
        cm_lo = unpack_unit_loadout(cm)
        h_npc_cmd = cm_lo["base_npc"] or str(cm["hero_npc"])
        cmd_short = h_npc_cmd.replace("npc_dota_hero_", "", 1)
        cm_uid = str(cm["uid"])
        tier = cm.get("encounter_tier")
        if type(tier) is not int or not 1 <= tier <= 6:
            raise ValueError(f"commanders.jsonl: {cm_uid} requires encounter_tier from 1 to 6")
        rk_cm = str(cm["troop_rank"])

        b.register_alias(eid, cm_uid)
        b.register_alias(f"cmd_{cmd_short}", cm_uid)
        hr = b.add_hero_creature_npc(eid, cm_uid, cm_lo, abilities_in=list(cm.get("abilities") or []),
                                      stats_in=b.commander_body)
        cmd_hero_zh = str(cm["hero_name_zh"]).strip()
        b.unit_loc_zh[hr.npc_nm] = cmd_hero_zh
        cm_wspec = b.wspec_by_uid[cm_uid]
        b.register_uid_lookup(
            cm_uid, hr.npc_nm, cm_uid, "COMMANDER", cmd_hero_zh,
            "RANGED" in str(cm_wspec["attack_cap"]),
            b.commander_stats["hp"], b.commander_stats["attack"], b.commander_stats["armor"],
            float(cm_wspec["effective_padded_hull_radius"]), float(cm_wspec.get("body_vis_r", 0.0)),
            unit_tier=tier,
        )
        b.register_roster_entry({
            "uid": cm_uid, "cat": "CMD", "unit_tier": tier,
            "cap_npc": hr.npc_nm, "cap_mg": hr.rig_mg_resolved or "default", "rig_bg": hr.rig_bgs_resolved,
            "w_bg": hr.w_bg_map, "w_mg": hr.w_mg_map, "hero_npc": h_npc_cmd, "rig_model": hr.render_rig_mdl,
            "afx": "", "wearables": hr.w_rendered, "am": hr.prebaked_am, "flags": hr.prebaked_flags,
            "extra_caps": [], "bound_summons": [], "squads": [], "scale": hr.scale_val, "hull": hr.hull,
            "rk": rk_cm, "night_rig": hr.night_rig, "night_w": hr.night_w,
            "npcs": b.collect_entry_npcs(hr.npc_nm, [], [], []),
        })

        cmd_carrier_npc = f"npc_ot_cmd_skin_{cm_uid.lower()}"
        b.cmd_skin_carrier_blocks.append((
            cmd_carrier_npc,
            format_skin_carrier_kv(
                cmd_carrier_npc,
                f"Commander Skin Precache Carrier ({cm_uid} -> {h_npc_cmd})",
                hr.pc_models, hr.pc_particles, hr.pc_sounds, hr.pc_pfolders,
            ),
        ))
        b.unit_loc_zh[cmd_carrier_npc] = cmd_hero_zh

        p_attr = {
            "DOTA_ATTRIBUTE_STRENGTH": "STR", "DOTA_ATTRIBUTE_AGILITY": "AGI",
            "DOTA_ATTRIBUTE_INTELLECT": "INT", "DOTA_ATTRIBUTE_ALL": "ALL",
        }.get(str(cm.get("primary_attr", "")), "ALL")
        b_lay = dict(b.birth_layouts.get(h_npc_cmd, {}))
        bko = cm.get("birth_kit_override")
        if isinstance(bko, dict):
            for bk_k, bk_v in bko.items():
                if bk_v:
                    b_lay[str(bk_k)] = str(bk_v)
        slots = ("basic0", "basic1", "basic2", "ult0", "innate0")
        birth = [b_lay.get(slot) for slot in slots]
        if not all(birth):
            raise ValueError(f"{cm_uid} missing a Commander birth slot in {b_lay}")
        is_cm_melee = "MELEE" in str(cm["attack_cap"])
        ult_override_ab = str(bko.get("ult0", "")).strip() if isinstance(bko, dict) else ""
        if ult_override_ab:
            icon_ab = ult_override_ab[3:] if ult_override_ab.startswith("ot_") else ult_override_ab
            if icon_ab.endswith("_ad"):
                icon_ab = icon_ab[:-3]
        else:
            icon_ab = b.pick_verified_hero_icon_ability(h_npc_cmd)
        b.commander_records_ts.append({
            "uid": cm_uid, "heroNpc": h_npc_cmd, "commanderId": eid, "skinCarrierNpc": cmd_carrier_npc,
            "primaryAttr": p_attr, "isMelee": is_cm_melee, "birthAbilities": birth,
            "tier": tier, "iconAbility": icon_ab,
        })


def emit_all_roster_units(b: RosterBuilder) -> None:
    """Emit Boss and Commander roster units."""
    _emit_bosses(b)
    _emit_commanders(b)
