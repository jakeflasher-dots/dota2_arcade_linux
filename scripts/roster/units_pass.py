"""Pass A (unified `EC*`/`ED*` creeps) & Pass B (bosses & commanders) for `RosterBuilder`."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from arcade_linux.vpk_loadout_lib import (
    NS_DAY_MODEL,
    NS_DEFAULT_DAY_WEARABLES,
    NS_DEFAULT_NIGHT_WEARABLES,
    NS_NIGHT_MODEL,
    compute_prebaked_activity_modifiers,
    compute_unit_flags,
    is_non_wearable_model,
    normalize_material_group_name,
    render_model,
    render_models,
)

from .kv_helpers import (
    COMMANDER_SYNERGY_TAG_ZH,
    NIAN_PORTRAIT_URI,
    collect_unique_abilities,
    format_skin_carrier_kv,
    unpack_unit_loadout,
)
from tavern.load import EXPLICIT_HERO_SCEPTER_SHARD_GRANTS

if TYPE_CHECKING:
    from .builder import RosterBuilder


def _emit_creep_rosters(b: RosterBuilder) -> None:
    """Pass A: Build all unified `EC*` Elite Creeps and `ED*` Base Creeps from `units_creeps.jsonl`."""
    ordered_creeps = sorted(
        b.ec_creeps_rows,
        key=lambda x: (0 if x.get("unit_kind") == "HERO_CREEP_UNIT" else 1, str(x["uid"])),
    )
    for cr in ordered_creeps:
        csid_cr = str(cr["creep_skin_id"])
        cr_u_code = str(cr["uid"])
        cr_abs = [a for a in (cr.get("abilities") or []) if a]
        tier_i = int(cr.get("unit_tier", 1))
        cr_rk = str(cr.get("troop_rank") or ("CHAMPION" if tier_i >= 5 else ("ELITE" if tier_i >= 3 else "NORMAL")))
        cr_st = cr.get("stats") or {}
        cr_wspec = b.wspec_by_uid[cr_u_code]
        cr_zh = str(cr["short_name_zh"])
        cr_dn_swap = bool(cr.get("day_night_swap"))
        cr_lo = unpack_unit_loadout(cr)

        if cr.get("unit_kind") == "HERO_CREEP_UNIT":
            amb_fx_cr = cr_lo["afx"]
            hr = b.add_hero_creature_npc(
                csid_cr, cr_u_code, cr_lo,
                abilities_in=cr_abs, extra_pc_models=list(cr.get("extra_precache_models", [])),
                captain_rank=cr_rk, is_hero_creep=True,
                mute_sfx=bool(cr.get("mute_sfx", False)), day_night_swap=cr_dn_swap, stats_in=cr_st,
                allow_hero_creep_vfx=bool(cr_lo.get("has_ambient_vfx")),
            )
            if amb_fx_cr:
                b.extend_unit_precache(hr.npc_nm, particles=[amb_fx_cr])
            b.unit_loc_zh[hr.npc_nm] = cr_zh
            b.register_roster_entry({
                "uid": cr_u_code, "cat": "CREEP", "unit_tier": tier_i,
                "cap_npc": hr.npc_nm, "cap_mg": hr.rig_mg_resolved or "default",
                "rig_bg": hr.rig_bgs_resolved, "w_bg": hr.w_bg_map, "w_mg": hr.w_mg_map, "hero_npc": cr_lo["base_npc"],
                "rig_model": hr.render_rig_mdl, "wearables": hr.w_rendered, "am": hr.prebaked_am, "flags": hr.prebaked_flags,
                "afx": amb_fx_cr, "extra_caps": [], "bound_summons": [], "squads": [],
                "scale": hr.scale_val, "hull": hr.hull, "rk": cr_rk,
                "night_rig": hr.night_rig, "night_w": hr.night_w, "npcs": [hr.npc_nm], "_is_pure_creep": False,
            })
            eff_npc_cr = hr.npc_nm
        else:
            mdl_eff_cr = NS_DAY_MODEL if cr_dn_swap else cr_lo["rig_model"]
            raw_bm_cr = list(NS_DEFAULT_DAY_WEARABLES) if cr_dn_swap else cr_lo["models"]
            bm_list_cr = [m for m in raw_bm_cr if not is_non_wearable_model(m)]
            amb_items_cr = list(cr_lo.get("ambient_vfx_items") or [])
            is_elite_ec = str(cr.get("unit_role") or "") == "ELITE_CREEP"
            c_npc, sq_hull, sq_sc = b.register_model_creature_npc(
                cr_u_code, mdl_eff_cr, ab_list=cr_abs, bonemerge_mdls=bm_list_cr,
                extra_pc_mdls=list(cr.get("extra_precache_models", [])), stats_in=cr_st,
                day_night_swap=cr_dn_swap, is_elite_creep=is_elite_ec,
                sound_set=str(cr.get("sound_set") or ""),
                soundfile=str(cr.get("soundfile") or ""),
            )
            if amb_items_cr:
                vfx_specs_cr: list[dict[str, Any]] = []
                for it_fx in amb_items_cr:
                    fx_p = str(it_fx["fx"])
                    mdl_p = str(it_fx.get("mdl") or "")
                    b.used_vpcf_drivers.add(fx_p)
                    b.ab_vpcfs.add(fx_p)
                    b.extend_unit_precache(c_npc, particles=[fx_p])
                    vfx_specs_cr.append({"fx": fx_p, "wi": -1, "mdl": render_model(mdl_p) if mdl_p else ""})
                b.npc_ambient_vfx_map[cr_u_code] = vfx_specs_cr
            render_cr_mdl = render_model(mdl_eff_cr)
            cr_mg_norm = normalize_material_group_name(
                cr_lo["rig_mg"], b.mesh_meta_gt1.get(mdl_eff_cr, {}).get("material_groups")
            ) or "default"
            cr_rbg = b.resolve_merged_root_bgs(mdl_eff_cr, explicit_rig_bgs=cr_lo["rig_bgs"])
            cr_w_list = render_models(bm_list_cr)
            cr_wbg: dict[str, dict[str, int]] = {}
            for bm_m in bm_list_cr:
                bm_bgs = b.resolve_merged_wearable_bgs(bm_m, mdl_eff_cr)
                if bm_bgs:
                    cr_wbg[render_model(bm_m)] = bm_bgs
            if cr_dn_swap:
                for nbm in NS_DEFAULT_NIGHT_WEARABLES:
                    nbm_bgs = b.resolve_merged_wearable_bgs(nbm, NS_NIGHT_MODEL)
                    if nbm_bgs:
                        cr_wbg[render_model(nbm)] = nbm_bgs
            cr_hnpc = "npc_dota_hero_night_stalker" if cr_dn_swap else ""
            cr_is_melee = "MELEE" in str(cr_wspec["attack_cap"])
            b.unit_loc_zh[c_npc] = cr_zh
            b.register_roster_entry({
                "uid": cr_u_code, "cat": "CREEP", "unit_tier": tier_i,
                "cap_npc": c_npc, "cap_mg": cr_mg_norm, "rig_bg": cr_rbg, "w_bg": cr_wbg, "w_mg": {},
                "hero_npc": cr_hnpc, "rig_model": render_cr_mdl, "afx": "", "wearables": cr_w_list,
                "am": compute_prebaked_activity_modifiers(cr_hnpc, render_cr_mdl, cr_mg_norm, cr_w_list, b.wearable_act_mods_all, cr_is_melee),
                "flags": compute_unit_flags(cr_hnpc, render_cr_mdl, cr_w_list, cr_is_melee, day_night_swap=cr_dn_swap),
                "extra_caps": [], "bound_summons": [], "squads": [],
                "scale": sq_sc, "hull": sq_hull, "rk": cr_rk,
                "night_rig": NS_NIGHT_MODEL if cr_dn_swap else "",
                "night_w": render_models(list(NS_DEFAULT_NIGHT_WEARABLES)) if cr_dn_swap else [],
                "npcs": [c_npc], "_is_pure_creep": True,
            })
            eff_npc_cr = c_npc

        b.register_uid_lookup(
            cr_u_code, eff_npc_cr, cr_u_code, "ENEMY_CREEP",
            cr_zh, "RANGED" in str(cr_wspec["attack_cap"]),
            cr_st["hp"], cr_st["atk_min"], cr_st["armor"],
            float(cr_wspec["effective_padded_hull_radius"]), float(cr_wspec.get("body_vis_r", 0.0)),
            unit_tier=tier_i, base_atk_max=cr_st["atk_max"], base_mana=cr_st["mana"],
            base_hp_regen=cr_st["hp_regen"], base_mana_regen=cr_st["mana_regen"],
        )
        b.ec_creeps.append({
            "npc": eff_npc_cr, "uid": cr_u_code, "tier": tier_i,
            "gauntlet_role": str(cr.get("gauntlet_role") or "BRUISER"),
            "is_ranged": "RANGED" in str(cr_wspec["attack_cap"]),
            "hull": float(cr_wspec["effective_padded_hull_radius"]),
            "world_z": float(cr_wspec.get("world_z", 120.0)),
            "abilities": cr_abs,
        })

    # Emit `ED*` Base Creeps (`unit_role == "BASE_CREEP"`, `ConsideredHero "0"`)
    for ed in sorted(b.ed_base_creeps, key=lambda x: str(x["uid"])):
        ed_uid = str(ed["uid"])
        ed_tier = int(ed.get("unit_tier", 1))
        ed_st = ed.get("stats") or {}
        ed_wspec = b.wspec_by_uid[ed_uid]
        ed_zh = str(ed["short_name_zh"])
        ed_lo = unpack_unit_loadout(ed)
        ed_mdl = ed_lo["rig_model"]
        ed_abs = [a for a in (ed.get("abilities") or []) if a]
        c_npc, ed_hull, ed_sc = b.register_model_creature_npc(
            ed_uid, ed_mdl, ab_list=ed_abs, stats_in=ed_st, is_elite_creep=False,
            sound_set=str(ed.get("sound_set") or ""),
            soundfile=str(ed.get("soundfile") or ""),
        )
        render_ed_mdl = render_model(ed_mdl)
        ed_mg_norm = normalize_material_group_name(
            ed_lo["rig_mg"], b.mesh_meta_gt1.get(ed_mdl, {}).get("material_groups")
        ) or "default"
        ed_rbg = b.resolve_merged_root_bgs(ed_mdl, explicit_rig_bgs=ed_lo["rig_bgs"])
        ed_is_melee = "MELEE" in str(ed_wspec["attack_cap"])
        b.unit_loc_zh[c_npc] = ed_zh
        b.register_roster_entry({
            "uid": ed_uid, "cat": "BASE_CREEP", "unit_tier": ed_tier,
            "cap_npc": c_npc, "cap_mg": ed_mg_norm, "rig_bg": ed_rbg, "w_bg": {}, "w_mg": {},
            "hero_npc": "", "rig_model": render_ed_mdl, "afx": "", "wearables": [],
            "am": compute_prebaked_activity_modifiers("", render_ed_mdl, ed_mg_norm, [], b.wearable_act_mods_all, ed_is_melee),
            "flags": compute_unit_flags("", render_ed_mdl, [], ed_is_melee),
            "extra_caps": [], "bound_summons": [], "squads": [],
            "scale": ed_sc, "hull": ed_hull, "rk": "NORMAL",
            "night_rig": "", "night_w": [], "npcs": [c_npc], "_is_pure_creep": True,
        })
        b.register_uid_lookup(
            ed_uid, c_npc, ed_uid, "BASE_CREEP",
            ed_zh, "RANGED" in str(ed_wspec["attack_cap"]),
            ed_st["hp"], ed_st["atk_min"], ed_st["armor"],
            float(ed_wspec["effective_padded_hull_radius"]), float(ed_wspec.get("body_vis_r", 0.0)),
            unit_tier=ed_tier, base_atk_max=ed_st["atk_max"], base_mana=ed_st["mana"],
            base_hp_regen=ed_st["hp_regen"], base_mana_regen=ed_st["mana_regen"],
        )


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
        if h_npc_cmd != "npc_dota_hero_kez" or cm_uid == "CM022":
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

        raw_spec_nm = str(cm.get("unit_specialty_name") or "")
        spec_zh = raw_spec_nm.split("/", 1)[1].strip() if "/" in raw_spec_nm else raw_spec_nm.strip()
        p_attr = {
            "DOTA_ATTRIBUTE_STRENGTH": "STR", "DOTA_ATTRIBUTE_AGILITY": "AGI",
            "DOTA_ATTRIBUTE_INTELLECT": "INT", "DOTA_ATTRIBUTE_ALL": "ALL",
        }.get(str(cm.get("primary_attr", "")), "ALL")
        attr_zh = {"STR": "力量", "AGI": "敏捷", "INT": "智力", "ALL": "全才"}[p_attr]
        b_lay = dict(b.birth_layouts.get(h_npc_cmd, {}))
        bko = cm.get("birth_kit_override")
        if isinstance(bko, dict):
            for bk_k, bk_v in bko.items():
                if bk_v:
                    b_lay[str(bk_k)] = str(bk_v)
        existing_kit_abs = {str(v) for v in b_lay.values() if v}
        grants_map = EXPLICIT_HERO_SCEPTER_SHARD_GRANTS.get(h_npc_cmd, {})
        passive_extra_innates: list[str] = []
        active_extra_subs: list[str] = []
        for g_key in ("scepter", "shard"):
            for g_ab in grants_map.get(g_key, ()):
                g_str = str(g_ab).strip()
                if not g_str or g_str in existing_kit_abs:
                    continue
                existing_kit_abs.add(g_str)
                if not bool(b.birth_ability_meta.get(g_str, {}).get("isPassive", True)):
                    active_extra_subs.append(g_str)
                else:
                    passive_extra_innates.append(g_str)
        innate_abs = ([b_lay["innate0"]] if b_lay.get("innate0") else []) + passive_extra_innates
        active_kit_abs = (
            [b_lay[k] for k in ("basic0", "basic1", "basic2") if b_lay.get(k)]
            + active_extra_subs
            + ([b_lay["ult0"]] if b_lay.get("ult0") else [])
        )
        b_abs = (innate_abs + active_kit_abs)[:6]
        skinset_zh = str(cm_lo["skinset_zh"] or "默认外观")
        tag_zhs = [COMMANDER_SYNERGY_TAG_ZH[t] for t in (cm.get("synergy_tags") or []) if t in COMMANDER_SYNERGY_TAG_ZH][:2]
        spec_short_zh = " · ".join(tag_zhs) or f"{attr_zh}英雄"
        spec_desc_zh = f"{attr_zh}英雄"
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
            "heroNameZh": cmd_hero_zh, "titleZh": cmd_hero_zh, "skinsetZh": skinset_zh,
            "specialtyNameZh": spec_zh, "specialtyShortZh": spec_short_zh, "specialtyDescZh": spec_desc_zh,
            "primaryAttr": p_attr, "isMelee": is_cm_melee, "birthAbilities": b_abs, "innateCount": len(innate_abs),
            "innateAbility": b_lay.get("innate0") or "", "activeKit": active_kit_abs,
            "grantedPassives": passive_extra_innates, "tier": tier, "iconAbility": icon_ab,
        })


def emit_all_roster_units(b: RosterBuilder) -> None:
    """Run Pass A (unified `EC*`/`ED*` creeps) & Pass B (bosses & commanders)."""
    _emit_creep_rosters(b)
    _emit_bosses(b)
    _emit_commanders(b)
