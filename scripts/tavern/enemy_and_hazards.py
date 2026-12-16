"""Stock item primary stats, enemy 6+2 loadout validation, hero-only target abilities, and dodge hazard specs."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from codegen_common import load_jsonl

from .context import (
    CodegenContext,
    extract_kv_nums,
)

_CURATED_DODGE_HAZARDS: tuple[tuple[str, str, int, int, int, float, float, bool, bool], ...] = (
    ("mirana_arrow", "RAY", 115, 3000, 900, 0.0, 0.50, True, False),
    ("pudge_meat_hook", "RAY", 100, 1300, 1600, 0.0, 0.30, True, True),
    ("mars_spear", "RAY", 125, 1100, 1400, 0.0, 0.25, True, False),
    ("windrunner_powershot", "RAY", 125, 2600, 3000, 1.0, 0.0, False, False),
    ("magnataur_shockwave", "RAY", 200, 1200, 1200, 0.0, 0.30, False, False),
    ("lion_impale", "RAY", 140, 825, 2800, 0.0, 0.30, True, False),
    ("nyx_assassin_impale", "RAY", 140, 750, 1600, 0.0, 0.30, True, False),
    ("sandking_burrowstrike", "RAY", 150, 700, 2000, 0.0, 0.0, True, False),
    ("earthshaker_fissure", "RAY", 225, 1600, 0, 0.0, 0.69, True, False),
    ("jakiro_ice_path", "RAY", 150, 1100, 0, 0.20, 0.65, True, False),
    ("venomancer_venomous_gale", "RAY", 125, 800, 1200, 0.0, 0.0, False, False),
    ("queenofpain_sonic_wave", "RAY", 280, 900, 900, 0.0, 0.45, True, True),
    ("invoker_deafening_blast_ad", "CONE", 1000, 1000, 1100, 0.0, 0.05, True, False),
    ("hoodwink_sharpshooter_release", "RAY", 125, 3000, 2200, 0.0, 0.0, True, False),
    ("rattletrap_hookshot", "RAY", 125, 2500, 5000, 0.0, 0.30, True, True),
    ("ancient_apparition_ice_blast", "RAY", 320, 3000, 1500, 0.0, 0.01, True, True),
    ("lina_dragon_slave", "RAY", 250, 1075, 1200, 0.0, 0.35, False, False),
    ("death_prophet_carrion_swarm", "RAY", 220, 900, 1100, 0.0, 0.20, False, False),
    ("grimstroke_dark_artistry", "RAY", 150, 1400, 2000, 0.0, 0.60, False, False),
    ("monkey_king_boundless_strike", "RAY", 150, 1100, 0, 0.0, 0.40, True, False),
    ("earth_spirit_rolling_boulder", "RAY", 160, 1400, 1300, 0.60, 0.0, True, False),
    ("earth_spirit_boulder_smash", "RAY", 180, 2000, 900, 0.0, 0.0, False, False),
    ("elder_titan_earth_splitter", "RAY", 315, 2400, 1100, 3.14, 0.40, True, True),
    ("pangolier_swashbuckle", "RAY", 155, 850, 2000, 0.0, 0.15, False, True),
    ("snapfire_scatterblast", "RAY", 300, 800, 3000, 0.0, 0.40, False, False),
    ("keeper_of_the_light_illuminate", "RAY", 400, 1550, 900, 2.0, 0.0, False, False),
    ("ringmaster_impalement", "RAY", 130, 2400, 1350, 0.0, 0.30, False, False),
    ("drow_ranger_wave_of_silence", "RAY", 250, 900, 2000, 0.0, 0.25, True, False),
    ("muerta_dead_shot", "RAY", 150, 1000, 2000, 0.0, 0.15, True, False),
    ("lina_light_strike_array", "CIRCLE", 250, 700, 0, 0.50, 0.45, True, False),
    ("leshrac_split_earth", "CIRCLE", 215, 650, 0, 0.35, 0.70, True, False),
    ("kunkka_torrent", "CIRCLE", 250, 1300, 0, 1.60, 0.40, True, False),
    ("kunkka_ghostship", "CIRCLE", 450, 1000, 650, 3.10, 0.30, True, False),
    ("pugna_nether_blast", "CIRCLE", 400, 600, 0, 0.80, 0.20, False, False),
    ("bloodseeker_blood_bath", "CIRCLE", 600, 1500, 0, 2.60, 0.30, True, False),
    ("elder_titan_echo_stomp", "CIRCLE", 475, 500, 0, 1.30, 0.40, True, False),
    ("gyrocopter_call_down", "CIRCLE", 425, 1000, 0, 2.00, 0.30, False, False),
    ("skywrath_mage_mystic_flare", "CIRCLE", 170, 1200, 0, 0.15, 0.10, True, False),
    ("enigma_black_hole", "CIRCLE", 420, 275, 0, 0.0, 0.30, True, True),
    ("faceless_void_chronosphere", "CIRCLE", 500, 500, 0, 0.0, 0.35, True, True),
    ("tiny_avalanche", "CIRCLE", 355, 600, 1500, 0.20, 0.0, True, False),
    ("dark_willow_terrorize", "CIRCLE", 500, 1200, 2000, 0.40, 1.00, True, False),
    ("disruptor_static_storm", "CIRCLE", 550, 800, 0, 0.0, 0.05, True, False),
    ("warlock_rain_of_chaos", "CIRCLE", 600, 900, 0, 0.50, 0.50, True, True),
    ("abyssal_underlord_pit_of_malice", "CIRCLE", 400, 675, 0, 0.0, 0.25, True, False),
    ("abyssal_underlord_firestorm", "CIRCLE", 425, 675, 0, 0.0, 0.50, False, False),
    ("crystal_maiden_crystal_nova", "CIRCLE", 425, 700, 0, 0.25, 0.20, False, False),
    ("hoodwink_bushwhack", "CIRCLE", 275, 1000, 1200, 0.35, 0.20, True, False),
    ("largo_frogstomp", "CIRCLE", 350, 800, 0, 0.50, 0.20, True, False),
    ("bex_cosmic_horrors", "CIRCLE", 275, 900, 0, 0.75, 0.30, True, False),
    ("ringmaster_wheel", "CIRCLE", 500, 1400, 1200, 0.50, 0.20, True, False),
    ("snapfire_mortimer_kisses", "CIRCLE", 275, 3000, 1300, 0.80, 0.50, False, False),
    ("item_ot_tw_starforge", "CIRCLE", 400, 600, 0, 0.50, 0.0, True, False),
    ("item_fallen_sky", "CIRCLE", 315, 1200, 0, 0.50, 0.0, True, False),
    ("slardar_slithereen_crush", "CONE", 325, 325, 0, 0.0, 0.25, True, False),
    ("centaur_hoof_stomp", "CONE", 325, 325, 0, 0.50, 0.0, True, False),
    ("magnataur_reverse_polarity", "CONE", 430, 430, 0, 0.0, 0.30, True, True),
    ("axe_berserkers_call", "CONE", 315, 315, 0, 0.0, 0.30, True, True),
    ("tidehunter_ravage", "CONE", 1250, 1250, 725, 0.0, 0.30, True, False),
    ("queenofpain_scream_of_pain", "CONE", 525, 525, 900, 0.0, 0.0, False, False),
    ("earthshaker_echo_slam", "CONE", 700, 700, 0, 0.0, 0.0, True, False),
    ("ursa_earthshock", "CONE", 385, 385, 0, 0.25, 0.0, False, False),
    ("brewmaster_thunder_clap", "CONE", 400, 400, 0, 0.0, 0.30, False, False),
    ("treant_overgrowth", "CONE", 800, 800, 0, 0.0, 0.50, True, True),
    ("nevermore_requiem", "CONE", 1000, 1000, 700, 0.0, 1.67, True, False),
    ("ot_nevermore_shadowraze", "RAY", 250, 950, 0, 0.0, 0.45, False, False),
    ("dawnbreaker_fire_wreath", "CONE", 300, 420, 215, 0.70, 0.10, True, True),
    ("lina_laguna_blade", "UNIT_WINDUP", 120, 750, 0, 0.25, 0.30, True, False),
    ("lion_finger_of_death", "UNIT_WINDUP", 120, 900, 0, 0.25, 0.30, True, False),
    ("bane_fiends_grip", "UNIT_WINDUP", 120, 625, 0, 0.0, 0.20, True, True),
    ("doom_bringer_doom", "UNIT_WINDUP", 120, 400, 0, 0.0, 0.50, True, True),
    ("necrolyte_reapers_scythe", "UNIT_WINDUP", 120, 600, 0, 1.50, 0.45, True, False),
    ("legion_commander_duel", "UNIT_WINDUP", 150, 200, 0, 0.0, 0.30, True, True),
    ("pudge_dismember", "UNIT_WINDUP", 150, 200, 0, 0.0, 0.30, True, True),
    ("batrider_flaming_lasso", "UNIT_WINDUP", 150, 200, 0, 0.0, 0.30, True, True),
    ("beastmaster_primal_roar", "UNIT_WINDUP", 300, 600, 0, 0.0, 0.50, True, True),
    ("antimage_mana_void", "UNIT_WINDUP", 450, 600, 0, 0.0, 0.30, True, False),
    ("axe_culling_blade", "UNIT_WINDUP", 150, 175, 0, 0.0, 0.30, True, True),
    ("terrorblade_sunder", "UNIT_WINDUP", 120, 475, 0, 0.0, 0.35, True, False),
    ("winter_wyvern_winters_curse", "UNIT_WINDUP", 525, 800, 0, 0.0, 0.30, True, True),
    ("primal_beast_pulverize", "UNIT_WINDUP", 575, 200, 0, 0.0, 0.25, True, True),
    ("spirit_breaker_nether_strike", "UNIT_WINDUP", 150, 700, 0, 0.0, 1.00, True, True),
    # Mirage Boss `ot_*` Overhaul Dodge Hazards (Phase 3 & Phase 4)
    ("ot_legion_commander_duel", "CIRCLE", 450, 700, 0, 0.0, 0.20, True, False),
    ("ot_batrider_flaming_lasso", "UNIT_WINDUP", 400, 550, 0, 0.0, 0.20, True, True),
    ("ot_winter_wyvern_winters_curse", "UNIT_WINDUP", 450, 800, 0, 0.0, 0.20, True, True),
    ("ot_spirit_breaker_nether_strike", "CIRCLE", 360, 850, 0, 0.0, 0.20, True, False),
    ("ot_terrorblade_sunder", "UNIT_WINDUP", 360, 650, 0, 0.0, 0.20, True, False),
    ("ot_wisp_relocate", "CIRCLE", 425, 1200, 0, 0.0, 0.20, True, False),
    ("ot_templar_assassin_psionic_trap", "CIRCLE", 380, 1100, 0, 1.10, 0.15, True, False),
    ("ot_phoenix_supernova", "CONE", 650, 650, 0, 0.0, 0.20, True, True),
    ("ot_vengefulspirit_nether_swap", "CIRCLE", 380, 950, 0, 0.0, 0.20, True, False),
    ("ot_hoodwink_sharpshooter", "RAY", 180, 1400, 2200, 0.0, 0.20, True, False),
    ("ot_ancient_apparition_ice_blast", "CIRCLE", 450, 1400, 1500, 0.0, 0.20, True, True),
    ("ot_shredder_chakram", "CIRCLE", 300, 1000, 900, 0.0, 0.20, False, False),
    ("ot_elder_titan_echo_stomp", "CONE", 475, 475, 0, 0.0, 0.20, True, False),
    ("ringmaster_tame_the_beasts", "CIRCLE", 400, 800, 0, 0.0, 0.20, True, False),
    ("ot_dark_willow_terrorize", "CIRCLE", 425, 900, 0, 0.0, 0.20, True, False),
    ("ot_nyx_assassin_vendetta", "CIRCLE", 360, 850, 0, 0.0, 0.20, True, False),
    ("ot_tusk_snowball", "RAY", 320, 1000, 950, 0.0, 0.20, True, False),
    ("ot_puck_illusory_orb", "RAY", 320, 1100, 900, 0.0, 0.20, False, False),
    ("ot_ember_spirit_fire_remnant", "CIRCLE", 375, 1100, 1300, 0.0, 0.20, False, False),
    ("ot_monkey_king_wukongs_command", "CIRCLE", 550, 750, 0, 0.0, 0.20, False, False),
    # Redistributed `ot_*` AoE / Zone / Line Dodge Hazards
    ("ot_centaur_stampede", "CIRCLE", 600, 900, 0, 0.35, 0.30, True, True),
    ("ot_lion_mana_drain", "CIRCLE", 500, 900, 0, 0.0, 0.25, False, False),
    ("ot_undying_decay", "CIRCLE", 450, 850, 0, 0.0, 0.25, False, False),
    ("ot_marci_bodyguard", "CONE", 380, 380, 0, 0.0, 0.25, True, False),
    ("ot_dark_seer_surge", "RAY", 220, 900, 1400, 0.0, 0.20, False, False),
    ("ot_hoodwink_scurry", "RAY", 140, 750, 1600, 0.0, 0.10, False, False),
    ("ot_slardar_sprint", "CIRCLE", 300, 650, 0, 0.0, 0.10, True, False),
    ("ot_slardar_slithereen_crush", "CONE", 375, 375, 0, 0.0, 0.35, True, False),
    ("ot_wisp_overcharge", "CIRCLE", 375, 900, 0, 0.0, 0.20, True, False),
)


def _build_stock_item_primary_stats(
    ctx: CodegenContext,
) -> dict[str, dict[str, float]]:
    """One contribution per normalized stock item, including native inherited
    values. Resolve stat aliases once and exclude custom Lua equipment."""
    from .numeric_scale import exact, number

    items = {
        row["itemName"]: row for row in (*ctx.historical_items_list, *ctx.shop_timewarped_list)
    }
    equipped = {
        name for row in ctx.enemy_loadout_rows for name in (*row["items"], *row["neutralItems"])
    }
    out: dict[str, dict[str, float]] = {}
    for key in sorted(equipped):
        if key not in items or key not in ctx.item_param_maps:
            raise ValueError(f"enemy_item_loadouts.jsonl: missing item catalog or resolved KV for {key}")
        if "customLua" in items[key] or key.startswith("item_ot_"):
            continue
        sp = ctx.item_param_maps[key]

        def stat(*aliases: str):
            # A local declaration (including zero) supersedes a native alias.
            for values in (items[key]["values"], sp):
                for name in aliases:
                    if name in values:
                        return exact(values[name])
            return exact(0)

        all_stats = stat("bonus_all_stats", "all_stats", "bonus_stats", "primary_stat_universal")
        strength = stat("bonus_strength", "bonus_str", "strength") + all_stats
        agility = stat("bonus_agility", "bonus_agi", "agility") + all_stats
        intellect = stat("bonus_intellect", "bonus_intelligence", "bonus_int") + all_stats
        if key == "item_power_treads":
            strength += stat("bonus_stat")
        elif key == "item_vambrace":
            strength += stat("bonus_primary_stat")
            agility += stat("bonus_secondary_stat")
            intellect += stat("bonus_secondary_stat")
        if strength or agility or intellect:
            out[key] = {"str": number(strength), "agi": number(agility), "int": number(intellect)}
    return out


def _validate_and_index_enemy_loadouts(
    data_dir: Path,
) -> tuple[list[dict[str, Any]], list[tuple[str, int]]]:
    loadout_rows = load_jsonl(data_dir / "items" / "enemy_item_loadouts.jsonl")
    boss_rows = load_jsonl(data_dir / "units" / "units_bosses.jsonl")
    uid_to_npc_lc: dict[str, str] = {}
    for ur in boss_rows:
        uid_to_npc_lc[str(ur["uid"]).strip()] = str(ur["combat"]["npc_name"]).strip().lower()

    clean_rows: list[dict[str, Any]] = []
    key_index_pairs: list[tuple[str, int]] = []

    for idx, r in enumerate(loadout_rows):
        uid = str(r.get("uid", "")).strip()
        if uid not in uid_to_npc_lc:
            raise RuntimeError(f"[enemy_item_loadouts] Unknown non-boss UID {uid!r} (missing from units_bosses.jsonl)")
        npc_lc = uid_to_npc_lc[uid]
        clean_rows.append({
            "uid": uid,
            "role": str(r.get("role", "")).strip(),
            "items": [str(it).strip() for it in (r.get("items") or [])],
            "neutralItems": [str(it).strip() for it in (r.get("neutral_items") or [])],
        })
        key_index_pairs.append((uid, idx))
        key_index_pairs.append((npc_lc, idx))

    return clean_rows, key_index_pairs


def _build_hero_only_target_abilities(all_ab_defs: dict[str, dict[str, Any]]) -> list[str]:
    excluded_creep_or_non_unit_target: set[str] = {
        "alchemist_unstable_concoction_throw",
        "huskar_life_break",
        "slardar_amplify_damage",
        "winter_wyvern_winters_curse",
        "furion_teleportation",
    }
    out: set[str] = {
        "terrorblade_sunder",
        "vengefulspirit_nether_swap",
        "axe_culling_blade",
        "lycan_wolf_bite",
        "doom_bringer_doom",
    }
    for ab_nm, adef in all_ab_defs.items():
        if ab_nm.startswith(("item_", "special_bonus_", "seasonal_", "courier_")) or ab_nm in excluded_creep_or_non_unit_target:
            continue
        beh = {t.strip() for t in str(adef.get("AbilityBehavior", "")).split("|") if t.strip()}
        if "DOTA_ABILITY_BEHAVIOR_UNIT_TARGET" not in beh or "DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh:
            continue
        tt = str(adef.get("AbilityUnitTargetType", "")).strip()
        if (
            "DOTA_UNIT_TARGET_HERO" in tt
            and "DOTA_UNIT_TARGET_BASIC" not in tt
            and "DOTA_UNIT_TARGET_CREEP" not in tt
            and "DOTA_UNIT_TARGET_ALL" not in tt
        ):
            out.add(ab_nm)
    return sorted(out)


def _build_dodge_hazard_specs(
    data_dir: Path,
    all_ab_defs: dict[str, dict[str, Any]],
    raw_pak_items_kv: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for ab_id, kind, rad, rng, spd, dly, def_cp, is_lethal, def_bkb in _CURATED_DODGE_HAZARDS:
        kv_d = all_ab_defs.get(ab_id) or (raw_pak_items_kv.get(ab_id) if isinstance(raw_pak_items_kv.get(ab_id), dict) else None)
        cp_val = def_cp
        bkb_val = def_bkb
        if isinstance(kv_d, dict):
            cp_nums = extract_kv_nums(kv_d.get("AbilityCastPoint", ""))
            if cp_nums:
                cp_val = float(cp_nums[0])
            imm_s = str(kv_d.get("SpellImmunityType", "")).strip()
            if imm_s:
                bkb_val = "ENEMIES_YES" in imm_s
        out[ab_id] = {
            "kind": kind,
            "radius": int(rad),
            "range": int(rng),
            "speed": int(spd),
            "delay": float(dly),
            "castPoint": float(cp_val),
            "isStunOrLethal": bool(is_lethal),
            "piercesBkb": bool(bkb_val),
        }

    for ua in load_jsonl(data_dir / "units" / "ability_tuning.jsonl"):
        uid = str(ua["id"])
        tpl = str(ua["tpl"])
        vals = ua.get("vals") or {}
        u_rng = int(ua.get("rng", 0))
        if tpl == "active_linear_skillshot":
            out[uid] = {
                "kind": "RAY",
                "radius": int(vals.get("width", 150)),
                "range": u_rng if u_rng > 0 else 950,
                "speed": int(vals.get("proj_speed", 600)),
                "delay": 0.0,
                "castPoint": 0.25,
                "isStunOrLethal": float(vals.get("stun_dur", 0)) > 0,
                "piercesBkb": False,
            }
        elif tpl == "active_dash_hook_ambush":
            out[uid] = {
                "kind": "RAY",
                "radius": int(vals.get("width", 175)),
                "range": u_rng if u_rng > 0 else 750,
                "speed": 1400,
                "delay": 0.0,
                "castPoint": 0.25,
                "isStunOrLethal": True,
                "piercesBkb": False,
            }
        elif tpl == "active_telegraphed_aoe":
            out[uid] = {
                "kind": "CIRCLE",
                "radius": int(vals.get("radius", 280)),
                "range": u_rng if u_rng > 0 else 850,
                "speed": 0,
                "delay": float(vals.get("delay", 0.85)),
                "castPoint": 0.25,
                "isStunOrLethal": float(vals.get("stun_dur", 0)) > 0 or float(vals.get("damage", 0)) >= 240,
                "piercesBkb": False,
            }
        elif tpl == "custom_chrono_lock_cube":
            out[uid] = {
                "kind": "CIRCLE",
                "radius": int(vals.get("radius", 330)),
                "range": u_rng if u_rng > 0 else 800,
                "speed": 0,
                "delay": 0.0,
                "castPoint": 0.25,
                "isStunOrLethal": True,
                "piercesBkb": True,
            }
        elif tpl == "custom_olden_chrono_time_loop":
            out[uid] = {
                "kind": "CIRCLE",
                "radius": int(vals.get("radius", 220)),
                "range": u_rng if u_rng > 0 else 850,
                "speed": 0,
                "delay": 0.0,
                "castPoint": 0.25,
                "isStunOrLethal": True,
                "piercesBkb": False,
            }
        elif tpl == "active_pbaoe_crush_call":
            rad_c = int(vals.get("radius", u_rng if u_rng > 0 else 340))
            is_taunt = "taunting_iron_roar" in uid
            out[uid] = {
                "kind": "CONE",
                "radius": rad_c,
                "range": rad_c,
                "speed": 0,
                "delay": 0.0,
                "castPoint": 0.20,
                "isStunOrLethal": True,
                "piercesBkb": is_taunt,
            }

    return dict(sorted(out.items()))


def compute_enemy_and_hazard_data(ctx: CodegenContext) -> None:
    ctx.enemy_loadout_rows, ctx.enemy_loadout_key_pairs = _validate_and_index_enemy_loadouts(ctx.data_dir)
    ctx.stock_item_primary_stats = _build_stock_item_primary_stats(ctx)
    ctx.hero_only_target_abilities = _build_hero_only_target_abilities(ctx.all_ab_defs_for_compat)
    ctx.dodge_hazard_specs = _build_dodge_hazard_specs(
        ctx.data_dir, ctx.all_ab_defs_for_compat, ctx.raw_pak_items_kv
    )
