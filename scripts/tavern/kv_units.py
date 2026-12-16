"""Open and flush `game/scripts/npc/npc_units_custom.txt` (`open_units_kv` + `flush_units_kv`)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from arcade_linux.vpk_loadout_lib import render_model
from codegen_common import load_jsonl, write_text_if_changed
from roster.ability_pfx_overrides import resolve_commander_ability_pfx_plan
from roster.kv_helpers import KV_INT_FIELDS, fmt_kv_int, format_skin_carrier_kv

from .ability_units import catalog, unit_fields
from .context import ROSTER_SKIPPED_CONSTRUCT_ROLES, CodegenContext
from .numeric_scale import combat, decimal_text, exact, rules

_OMG_CARRIER_BASE_PARTICLES: tuple[str, ...] = (
    "particles/units/heroes/hero_pugna/pugna_netherblast_pre.vpcf",
    "particles/units/heroes/hero_pugna/pugna_netherblast.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast_pre.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_decrepify.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain_shard.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_activation.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe_pulse.vpcf",
    "particles/units/heroes/hero_visage/visage_familiar_base_attack.vpcf",
    "particles/econ/items/visage/immortal_familiar/visage_immortal_ti5/visage_familiar_base_attack_ti5.vpcf",
    "particles/econ/items/visage/immortal_familiar/visage_immortal_ti5/visage_familiar_ambient_ti5.vpcf",
    "particles/units/heroes/hero_visage/visage_stone_form.vpcf",
    "particles/units/heroes/hero_visage/visage_stoneform_blast.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_sanity_eclipse_area.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_sanity_eclipse_damage.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_prison_end.vpcf",
    "particles/units/heroes/hero_wisp/wisp_tether.vpcf",
    "particles/econ/items/wisp/io_carnival/io_carnival_guardian.vpcf",
    "particles/econ/items/wisp/io_carnival/io_carnival_guardian_explosion.vpcf",
    "particles/units/heroes/hero_omniknight/omniknight_purification.vpcf",
    "particles/units/heroes/hero_legion_commander/legion_duel_ring.vpcf",
    "particles/units/heroes/hero_necrolyte/necrolyte_scythe_start.vpcf",
    "particles/units/heroes/hero_axe/axe_culling_blade_kill.vpcf",
    "particles/units/heroes/hero_treant/treant_leech_seed.vpcf",
    "particles/units/heroes/hero_treant/treant_leech_seed_projectile.vpcf",
    "particles/creatures/aghanim/aghanim_crystal_attack_telegraph.vpcf",
    "particles/items2_fx/refresher.vpcf",
    "particles/items2_fx/medallion_of_courage_friend.vpcf",
    "particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace.vpcf",
    "particles/items_fx/immunity_sphere_buff.vpcf",
    "particles/items_fx/aura_vlads.vpcf",
    "particles/generic_gameplay/rune_haste_owner.vpcf",
    "particles/items3_fx/octarine_core_lifesteal.vpcf",
    "particles/generic_gameplay/generic_lifesteal.vpcf",
    "particles/generic_hero_status/hero_levelup.vpcf",
    "particles/ui_mouseactions/range_finder_tower_aoe.vpcf",
    "particles/econ/events/fall_2022/player/fall_2022_emblem_effect_player_base.vpcf",
    "particles/econ/events/fall_2022/fall_2022_emblem_gems_player.vpcf",
    # Warlock Golem + cross-hero VFX for 18 redistributed skills & 5 slot-bake reworks
    "particles/units/heroes/hero_warlock/warlock_rain_of_chaos_start.vpcf",
    "particles/units/heroes/hero_warlock/warlock_rain_of_chaos.vpcf",
    "particles/units/heroes/hero_warlock/warlock_rain_of_chaos_explosion.vpcf",
    "particles/units/heroes/hero_warlock/golem_ambient.vpcf",
    "particles/units/heroes/hero_shadow_demon/shadow_demon_soul_catcher.vpcf",
    "particles/units/heroes/hero_zuus/zuus_arc_lightning.vpcf",
    "particles/units/heroes/hero_rattletrap/clock_overclock_buff.vpcf",
    "particles/units/heroes/hero_rattletrap/clock_overclock_buff_recharge.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare_explosion.vpcf",
    "particles/units/heroes/hero_venomancer/venomancer_gale_poison_debuff.vpcf",
    "particles/units/heroes/hero_venomancer/venomancer_poison_nova.vpcf",
    "particles/units/heroes/hero_doom_bringer/doom_bringer_doom.vpcf",
    "particles/units/heroes/hero_batrider/batrider_firefly_ember.vpcf",
    "particles/units/heroes/hero_omniknight/omniknight_guardian_angel_aura.vpcf",
    "particles/units/heroes/hero_tidehunter/tidehunter_gush.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_celestial_hammer_aoe_impact.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian.vpcf",
    "particles/units/heroes/hero_void_spirit/astral_step/astral_step_portal.vpcf",
    "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_flux_cast.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_magnetic.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_wraith.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_debuff.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_double.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_triple.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_explosion.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_debuff.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_ice.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_icepath_debuff.vpcf",
    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_ranged.vpcf",
    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_melee.vpcf",
    "particles/units/heroes/hero_siren/siren_net.vpcf",
    "particles/units/heroes/hero_siren/siren_net_projectile.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_sunray.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_sunray_beam_enemy.vpcf",
)

_TW_ITEM_CANDIDATE_PARTICLES: tuple[str, ...] = (
    "particles/generic_gameplay/generic_manaburn.vpcf",
    "particles/generic_gameplay/generic_stunned.vpcf",
    "particles/items2_fx/mask_of_madness.vpcf",
    "particles/items2_fx/medallion_of_courage.vpcf",
    "particles/items2_fx/orchid.vpcf",
    "particles/items2_fx/orchid_pop.vpcf",
    "particles/items2_fx/pavise_friend.vpcf",
    "particles/items2_fx/radiance.vpcf",
    "particles/items2_fx/radiance_owner.vpcf",
    "particles/items2_fx/sange_maim.vpcf",
    "particles/items2_fx/satanic_buff.vpcf",
    "particles/items2_fx/shivas_guard_active.vpcf",
    "particles/items2_fx/shivas_guard_impact.vpcf",
    "particles/items3_fx/blink_arcane_end.vpcf",
    "particles/items3_fx/blink_arcane_start.vpcf",
    "particles/items3_fx/gleipnir_projectile.vpcf",
    "particles/items3_fx/gleipnir_root.vpcf",
    "particles/items4_fx/nullifier_mute_debuff.vpcf",
    "particles/items4_fx/nullifier_proj.vpcf",
    "particles/items4_fx/nullifier_slow.vpcf",
    "particles/items_fx/abyssal_blade.vpcf",
    "particles/items_fx/abyssal_blink_end.vpcf",
    "particles/items_fx/abyssal_blink_start.vpcf",
    "particles/items_fx/black_king_bar_avatar.vpcf",
    "particles/items_fx/bloodstone_heal.vpcf",
    "particles/items_fx/chain_lightning.vpcf",
    "particles/items_fx/dagon.vpcf",
    "particles/items_fx/diffusal_slow.vpcf",
    "particles/items_fx/disperser_buff.vpcf",
    "particles/items_fx/generic_item_spell_caster_core_disperser_target_blast.vpcf",
    "particles/items4_fx/spirit_vessel_cast.vpcf",
    "particles/items4_fx/spirit_vessel_heal.vpcf",
    "particles/items4_fx/spirit_vessel_damage.vpcf",
    "particles/items_fx/ethereal_blade.vpcf",
    "particles/items_fx/ghost.vpcf",
    "particles/items_fx/phylactery.vpcf",
    "particles/items_fx/phylactery_target.vpcf",
    "particles/items_fx/revenant_brooch_buff.vpcf",
    "particles/status_fx/status_effect_avatar.vpcf",
    "particles/status_fx/status_effect_ghost.vpcf",
    "particles/status_fx/status_effect_life_stealer_rage.vpcf",
)


def format_unit_precache(
    pak: Any,
    rig_mdl: str,
    wearable_mdls: list[str] | None = None,
    proj_vpcf: str = "",
    hero_npc_for_sfx: str = "",
    extra_particles: tuple[str, ...] = (),
) -> str:
    entries: list[str] = []
    seen_m: set[str] = set()
    for m_path in [rig_mdl, *(wearable_mdls or [])]:
        if m_path and m_path not in seen_m and (m_path.startswith("models/ot_hitbox_units/") or (m_path + "_c") in pak):
            seen_m.add(m_path)
            entries.append(f'\t\t\t"model"\t\t\t"{m_path}"')
    for p_vpcf in ((proj_vpcf,) if proj_vpcf else ()) + extra_particles:
        if p_vpcf and (p_vpcf.startswith("particles/outworld_tavern/") or (p_vpcf + "_c") in pak):
            entries.append(f'\t\t\t"particle"\t\t"{p_vpcf}"')
    if hero_npc_for_sfx.startswith("npc_dota_hero_"):
        h_short = hero_npc_for_sfx.replace("npc_dota_hero_", "", 1)
        sfx_path = f"soundevents/game_sounds_heroes/game_sounds_{h_short}.vsndevts"
        if (sfx_path + "_c") in pak:
            entries.append(f'\t\t\t"soundfile"\t\t"{sfx_path}"')
    if not entries:
        return ""
    joined_p = "\n".join(entries)
    return f'\t\t"precache"\n\t\t{{\n{joined_p}\n\t\t}}'


def _fmt_creature_kv(
    unit_id: str,
    model: str,
    *,
    comment: str = "",
    sound_set: str = "",
    material_group: str = "",
    model_scale: str = "1.00",
    level: int | str = 1,
    is_ancient: bool = False,
    is_boss_monster: bool = False,
    considered_hero: int | str = 0,
    hull: str = "DOTA_HULL_SIZE_HUGE",
    proj_collision_size: int | str | None = None,
    pathfinding_scale: str | None = None,
    abilities: tuple[tuple[int, str], ...] = (),
    atk_cap: str = "DOTA_UNIT_CAP_MELEE_ATTACK",
    dmg_min: int | float | str,
    dmg_max: int | float | str,
    atk_rate: str = "1.40",
    atk_pt: str = "0.35",
    acq_range: int | str = 2200,
    atk_range: int | str = 150,
    proj_model: str | None = None,
    proj_speed: int | str = 1400,
    armor: int | str = 4,
    hp: int | float | str,
    hp_regen: str,
    mana: int | float | str,
    mana_regen: str | None = None,
    move_cap: str = "DOTA_UNIT_CAP_MOVE_GROUND",
    move_speed: int | str = 315,
    turn_rate: float | None = None,
    ring_radius: int | str = 55,
    hb_offset: int | str = 175,
    vision_day: int | None = None,
    vision_night: int | None = None,
    precache_block: str = "",
    wearables_block: str | None = None,
) -> str:
    lines: list[str] = []
    if comment:
        lines.append(f"\t// {comment}")
    lines.extend([
        f'\t"{unit_id}"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t"npc_dota_creature"',
        f'\t\t"Model"\t\t\t\t\t\t"{model}"',
    ])
    if material_group:
        lines.append(f'\t\t"MaterialGroup"\t\t\t\t"{material_group}"')
    if sound_set:
        lines.append(f'\t\t"SoundSet"\t\t\t\t\t"{sound_set}"')
    lines.extend([
        f'\t\t"ModelScale"\t\t\t\t"{model_scale}"',
        f'\t\t"Level"\t\t\t\t\t\t"{level}"',
    ])
    if is_ancient:
        lines.append('\t\t"IsAncient"\t\t\t\t\t"1"')
    if is_boss_monster:
        lines.append('\t\t"IsBossCreature"\t\t\t\t"1"')
    lines.extend([
        f'\t\t"ConsideredHero"\t\t\t"{considered_hero}"',
        '\t\t"CombatClassAttack"\t\t\t"DOTA_COMBAT_CLASS_ATTACK_HERO"',
        '\t\t"CombatClassDefend"\t\t\t"DOTA_COMBAT_CLASS_DEFEND_HERO"',
        '\t\t"HasInventory"\t\t\t\t"0"',
        f'\t\t"BoundsHullName"\t\t\t"{hull}"',
    ])
    if proj_collision_size is not None:
        lines.append(f'\t\t"ProjectileCollisionSize"\t"{proj_collision_size}"')
    if pathfinding_scale is not None:
        lines.append(f'\t\t"PathfindingSearchDepthScale"\t"{pathfinding_scale}"')
    lines.extend([
        '\t\t"AnimationIgnoresModelScale"\t"1"',
        '\t\t"ShouldDoFlyHeightVisual"\t"0"',
    ])
    for slot_idx, ab_name in abilities:
        lines.append(f'\t\t"Ability{slot_idx}"\t\t\t\t\t"{ab_name}"')
    lines.append(f'\t\t"AttackCapabilities"\t\t"{atk_cap}"')
    if atk_cap != "DOTA_UNIT_CAP_NO_ATTACK":
        lines.extend([
            f'\t\t"AttackDamageMin"\t\t\t"{fmt_kv_int("AttackDamageMin", dmg_min)}"',
            f'\t\t"AttackDamageMax"\t\t\t"{fmt_kv_int("AttackDamageMax", dmg_max)}"',
            f'\t\t"AttackRate"\t\t\t\t"{atk_rate}"',
            f'\t\t"AttackAnimationPoint"\t\t"{atk_pt}"',
            f'\t\t"AttackAcquisitionRange"\t"{acq_range}"',
            f'\t\t"AttackRange"\t\t\t\t"{atk_range}"',
        ])
        if proj_model:
            lines.append(f'\t\t"ProjectileModel"\t\t\t"{proj_model}"')
            lines.append(f'\t\t"ProjectileSpeed"\t\t\t"{proj_speed}"')
    lines.extend([
        f'\t\t"ArmorPhysical"\t\t\t\t"{armor}"',
        f'\t\t"MagicalResistance"\t\t\t"{decimal_text(rules()["baseMagicResistancePct"])}"',
        f'\t\t"StatusHealth"\t\t\t\t"{fmt_kv_int("StatusHealth", hp)}"',
        f'\t\t"StatusHealthRegen"\t\t\t"{hp_regen}"',
        f'\t\t"StatusMana"\t\t\t\t"{fmt_kv_int("StatusMana", mana)}"',
    ])
    if mana_regen is not None:
        lines.append(f'\t\t"StatusManaRegen"\t\t\t"{mana_regen}"')
    lines.extend([
        f'\t\t"MovementCapabilities"\t\t"{move_cap}"',
        f'\t\t"MovementSpeed"\t\t\t\t"{move_speed}"',
    ])
    if turn_rate is not None:
        lines.append(f'\t\t"MovementTurnRate"\t\t\t"{turn_rate}"')
    lines.extend([
        f'\t\t"RingRadius"\t\t\t\t"{ring_radius}"',
        f'\t\t"HealthBarOffset"\t\t\t"{hb_offset}"',
    ])
    if vision_day is not None:
        lines.append(f'\t\t"VisionDaytimeRange"\t\t"{int(vision_day)}"')
    if vision_night is not None:
        lines.append(f'\t\t"VisionNighttimeRange"\t\t"{int(vision_night)}"')
    lines.extend([
        '\t\t"BountyXP"\t\t\t\t\t"0"',
        '\t\t"BountyGoldMin"\t\t\t\t"0"',
        '\t\t"BountyGoldMax"\t\t\t\t"0"',
        precache_block,
    ])
    if wearables_block is not None:
        lines.append(wearables_block)
    lines.append("\t}")
    return "\n".join(lines)


def _emit_non_roster_constructs(ctx: CodegenContext, kv_lines: list[str]) -> None:
    pak = ctx.pak
    dh_scale_ovr: float | None = None
    dh_uid_ovr = "HT001"
    dhc_path = ctx.data_dir / "encounters" / "dire_heart_and_creeps.jsonl"
    if dhc_path.is_file():
        for drow in load_jsonl(dhc_path):
            if drow.get("kind") == "DIRE_HEART_RULES":
                dh_uid_ovr = str(drow.get("construct_uid") or "HT001").strip()
                if "model_scale" in drow:
                    dh_scale_ovr = float(drow["model_scale"])
                break

    for c_row in ctx.constructs_list:
        c_role = str(c_row["role"])
        if c_role in ROSTER_SKIPPED_CONSTRUCT_ROLES:
            continue
        c_npc = str(c_row["npc_name"])
        c_mdl = render_model(str(c_row["model"]))
        c_proj = str(c_row.get("proj_model") or "")
        extra_pfxs = tuple(str(x) for x in (c_row.get("extra_particles") or []))
        hero_sfx = str(c_row.get("hero_sfx_npc") or "")
        ld_items = c_row.get("loadout", {}).get("items", []) if isinstance(c_row.get("loadout"), dict) else []
        wearable_mdls = [str(it["model"]) for it in ld_items if isinstance(it, dict) and it.get("model")]
        c_prec = format_unit_precache(pak, c_mdl, wearable_mdls, c_proj, hero_sfx, extra_pfxs)
        c_hull = str(c_row.get("bounds_hull_name") or "DOTA_HULL_SIZE_HUGE")
        c_abs: tuple[tuple[int, str], ...] = (
            tuple((int(pair[0]), str(pair[1])) for pair in c_row["abilities"])
            if "abilities" in c_row
            else ()
        )

        v_day, v_night = (1100, 950) if c_role == "DIRE_HEART_CONSTRUCT" else (0, 0)
        c_mat = str((c_row.get("loadout") or {}).get("material_group") or "").strip()
        eff_scale = float(c_row["scale"])
        eff_hbo = int(c_row["hb_offset"])
        if (c_role == "DIRE_HEART_CONSTRUCT" or str(c_row.get("uid")) == dh_uid_ovr) and dh_scale_ovr is not None and dh_scale_ovr > 0.0:
            eff_scale = dh_scale_ovr
            unscaled_z = float((c_row.get("combat") or {}).get("unscaled_crown_z") or 486.99)
            eff_hbo = max(130, min(900, int(round(unscaled_z * eff_scale + 37.0))))
        kv_lines.append(
            _fmt_creature_kv(
                c_npc,
                c_mdl,
                comment=f"{c_role} ({c_row['uid']} · {c_row['name_zh']})",
                sound_set=str(c_row.get("sound_set") or ""),
                material_group=c_mat,
                model_scale=f"{eff_scale:.2f}",
                level=int(c_row.get("level", 1)),
                is_ancient=bool(c_row.get("is_ancient", False)),
                is_boss_monster=bool(c_row.get("is_boss_monster", False)),
                considered_hero=int(c_row.get("considered_hero", 0)),
                hull=c_hull,
                proj_collision_size=c_row.get("proj_collision_size"),
                pathfinding_scale=str(c_row["pathfinding_scale"]) if "pathfinding_scale" in c_row else None,
                abilities=c_abs,
                atk_cap=str(c_row["attack_cap"]),
                dmg_min=c_row.get("base_atk", 0),
                dmg_max=c_row.get("atk_max", 0),
                atk_rate=decimal_text(c_row.get("attack_rate", 1.35)),
                atk_pt=decimal_text(c_row.get("attack_point", 0.30)),
                acq_range=int(c_row.get("acq_range", 2000)),
                atk_range=int(c_row.get("attack_range", 0)),
                proj_model=c_proj,
                proj_speed=int(c_row.get("proj_speed", 1400)),
                armor=c_row.get("base_armor", 0),

                hp=c_row["base_hp"],
                hp_regen=decimal_text(c_row.get("hp_regen", 0)),
                mana=c_row.get("mana", 0),
                mana_regen=decimal_text(c_row["mana_regen"]) if "mana_regen" in c_row else None,
                move_cap=str(c_row.get("move_cap") or "DOTA_UNIT_CAP_MOVE_NONE"),
                move_speed=int(c_row.get("move_speed", 0)),
                turn_rate=float(c_row.get("turn_rate", 0.58)),
                ring_radius=int(c_row["ring_radius"]),
                hb_offset=eff_hbo,
                vision_day=v_day,
                vision_night=v_night,
                precache_block=c_prec,
            )
        )


def _numeric_unit_lines(raw: dict[str, Any], *, preserve_health: bool = False) -> list[str]:
    return [
        f'\t\t"{key}"\t\t"{fmt_kv_int(key, value) if key in KV_INT_FIELDS else decimal_text(value)}"'
        for key, value in unit_fields(raw, preserve_health=preserve_health).items()
    ]


def helper_unit_kv(npc: str) -> str:
    return "\n".join(_numeric_unit_lines(catalog()["helperUnits"][npc]))


def add_native_summons(ctx: CodegenContext) -> None:
    """Include engine-created families and inherited children such as book archers."""
    defs = ctx.native_unit_defs
    config = catalog()["summons"]
    roots = tuple("npc_dota_" + name for name in config["families"].split())
    preserve_health = tuple("npc_dota_" + name for key in ("hitCount", "spellHealth") for name in config[key].split())
    units = {name for name in defs if name.startswith(roots)}
    for ability in (*ctx.native_ability_sources.values(), *ctx.raw_pak_items_kv.values()):
        if not isinstance(ability, dict):
            continue
        for key in ("UnitName", "SpawnUnitName", "SummonUnitName", "NPCName"):
            npc = ability.get(key)
            if isinstance(npc, str) and npc in defs:
                units.add(npc)
    template = defs["npc_dota_units_base"]
    resolved: dict[str, dict[str, Any]] = {}

    def inherit(name: str, lineage: tuple[str, ...] = ()) -> dict[str, Any]:
        if name in lineage or name not in defs:
            raise ValueError(f"npc_units.txt: invalid summon inheritance {lineage} -> {name!r}")
        if name not in resolved:
            row = defs[name]
            parent = row.get("include_keys_from")
            base = inherit(parent, (*lineage, name)) if parent else template
            resolved[name] = {**base, **row}
        return resolved[name]

    # Definitions can inherit through multiple ranks without matching the
    # same naming pattern. Only include descendants of a participating unit.
    while True:
        children = {name for name, row in defs.items() if isinstance(row, dict)
                    and row.get("include_keys_from") in units} - units
        if not children:
            break
        units.update(children)
    for npc in sorted(units):
        source = inherit(npc)
        if npc.startswith(("npc_dota_necronomicon_", "npc_dota_demonicon_")):
            stats = unit_fields(source)
            ctx.book_summon_bases[npc] = {
                "hp": stats["StatusHealth"],
                "attackMin": stats["AttackDamageMin"],
                "attackMax": stats["AttackDamageMax"],
            }
        ctx.native_ability_targets.update(
            v for k, v in source.items() if re.fullmatch(r"Ability[0-9]+", k) and isinstance(v, str) and v
        )
        # These children have an existing override for their neutral AI.
        if npc in ("npc_dota_neutral_mud_golem_split", "npc_dota_dark_troll_warlord_skeleton_warrior"):
            continue
        ctx.units_kv_lines.extend([
            f'\t"{npc}"', "\t{", *_numeric_unit_lines(source, preserve_health=npc.startswith(preserve_health)), "\t}",
        ])

    # Ranked Warlock Golem definitions (`npc_dota_warlock_golem_1/2/3`) for `ot_centaur_stampede`
    # (`centaur_hellfire_meteor`). Dota 7.42 unifies retail KV into `npc_dota_warlock_golem` and
    # drives rank stats from `warlock_rain_of_chaos`; emit full scaled ranked units here so
    # spawned golems match `warlock_rain_of_chaos` ratios while keeping retail `"地狱火"` names.
    golem_raw = defs.get("npc_dota_warlock_golem")
    rain_def = ctx.native_ability_sources.get("warlock_rain_of_chaos")
    if not isinstance(golem_raw, dict) or not isinstance(rain_def, dict):
        raise ValueError("add_native_summons: missing npc_dota_warlock_golem or warlock_rain_of_chaos KV")
    rain_av = rain_def.get("AbilityValues")
    if not isinstance(rain_av, dict):
        raise ValueError("add_native_summons: warlock_rain_of_chaos missing AbilityValues")

    def _warlock_ranks(key: str) -> list[str]:
        raw = rain_av.get(key)
        if isinstance(raw, dict):
            raw = raw.get("value")
        toks = str(raw or "").strip().split()
        if len(toks) < 3:
            raise ValueError(f"warlock_rain_of_chaos.AbilityValues.{key}: expected >=3 ranks, got {raw!r}")
        return toks[:3]

    hp_ranks = _warlock_ranks("golem_hp")
    dmg_ranks = _warlock_ranks("golem_dmg")
    regen_ranks = _warlock_ranks("golem_health_regen")
    armor_ranks = _warlock_ranks("golem_armor")
    ms_ranks = _warlock_ranks("golem_movement_speed")

    golem_source = inherit("npc_dota_warlock_golem")
    base_dmg_min = exact(golem_source["AttackDamageMin"])
    base_dmg_max = exact(golem_source["AttackDamageMax"])
    base_rain_dmg = exact(dmg_ranks[0])
    if base_rain_dmg <= 0:
        raise ValueError(f"warlock_rain_of_chaos.AbilityValues.golem_dmg[0] must be > 0, got {dmg_ranks[0]!r}")

    for rank_idx in range(3):
        rank_npc = f"npc_dota_warlock_golem_{rank_idx + 1}"
        if rank_npc in units:
            continue
        dmg_ratio = exact(dmg_ranks[rank_idx]) / base_rain_dmg
        ranked_source = {
            **golem_source,
            "StatusHealth": hp_ranks[rank_idx],
            "StatusHealthRegen": regen_ranks[rank_idx],
            "AttackDamageMin": decimal_text(base_dmg_min * dmg_ratio),
            "AttackDamageMax": decimal_text(base_dmg_max * dmg_ratio),
        }
        numeric_lines = _numeric_unit_lines(ranked_source)
        skip_keys = set(unit_fields(ranked_source).keys()) | {
            "precache",
            "party_hat_effects",
            "wearable",
            "UnitToAbilityMap",
            "ArmorPhysical",
            "MovementSpeed",
        }
        body_lines: list[str] = []
        for k, v in golem_raw.items():
            if k in skip_keys or isinstance(v, dict):
                continue
            body_lines.append(f'\t\t"{k}"\t\t"{v}"')
        body_lines.append(f'\t\t"ArmorPhysical"\t\t"{armor_ranks[rank_idx]}"')
        body_lines.append(f'\t\t"MovementSpeed"\t\t"{ms_ranks[rank_idx]}"')
        body_lines.extend(numeric_lines)
        ctx.units_kv_lines.extend([f'\t"{rank_npc}"', "\t{", *body_lines, "\t}"])


def _emit_omg_carriers(ctx: CodegenContext, kv_lines: list[str]) -> None:
    pak = ctx.pak
    omg_carrier_particles = list(_OMG_CARRIER_BASE_PARTICLES)
    # Register addon-authored systems in the client unit manifest too. These
    # sources live outside the retail VPK scanned for hero ability particles.
    content = ctx.addon_dir / "content"
    omg_carrier_particles.extend(
        p.relative_to(content).as_posix()
        for p in sorted((content / "particles/outworld_tavern").glob("*.vpcf"))
    )
    for tw_pfx in _TW_ITEM_CANDIDATE_PARTICLES:
        if (tw_pfx + "_c") in pak and tw_pfx not in omg_carrier_particles:
            omg_carrier_particles.append(tw_pfx)
    omg_carrier_sounds = [
        "soundevents/game_sounds_heroes/game_sounds_omniknight.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_pugna.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_obsidian_destroyer.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_legion_commander.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_necrolyte.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_axe.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_visage.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_bloodseeker.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_warlock.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_centaur.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_shadow_demon.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_zuus.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_rattletrap.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_venomancer.vsndevts",
        "soundevents/game_sounds_heroes/game_sounds_doombringer.vsndevts",
        "soundevents/game_sounds_items.vsndevts",
        "soundevents/game_sounds_ui_imported.vsndevts",
    ]

    omg_carrier_models: list[str] = [
        "models/heroes/wisp/wisp.vmdl",
        "models/items/io/dark_carnival_io/dark_carnival_io_card.vmdl",
        "models/heroes/warlock/warlock_demon.vmdl",
        "models/heroes/rattletrap/rattletrap_cog.vmdl",
    ]
    plan = resolve_commander_ability_pfx_plan(ctx.addon_dir, pak, ctx.commanders_rows)
    # These are also needed when the spell is acquired without its original hero.
    omg_carrier_models.extend(sorted((plan.script_models | set(plan.summon_models.values())) - set(omg_carrier_models)))
    direct = set(plan.script_remaps.values())
    omg_carrier_particles.extend(sorted((plan.script_particles | direct) - set(omg_carrier_particles)))
    ability_sfx_hero_map: tuple[tuple[str, str], ...] = (
        (r"Ability\.Assassinate", "sniper"),
        (r"Ability\.(?:Ghostship|Torrent|Tidebringer)", "kunkka"),
        (r"Ability\.LagunaBlade", "lina"),
        (r"Ability\.(?:MoonlightShadow|Starfall)", "mirana"),
        (r"Ability\.Focusfire", "windrunner"),
        (r"hero_Crystal\.", "crystalmaiden"),
    )
    for oh_ts in sorted((ctx.addon_dir / "src" / "vscripts" / "units" / "abilities").glob("ot_overhaul_*.ts")):
        oh_txt = oh_ts.read_text(encoding="utf-8")
        for m_hs in re.finditer(r"Hero_([A-Za-z0-9_]+)\.", oh_txt):
            raw_h = m_hs.group(1)
            snake_h = raw_h.lower() if "_" in raw_h else re.sub(r"(?<!^)(?=[A-Z])", "_", raw_h).lower()
            compact_h = raw_h.lower().replace("_", "")
            for cand_slug in (snake_h, compact_h):
                cand_hsf = f"soundevents/game_sounds_heroes/game_sounds_{cand_slug}.vsndevts"
                if (cand_hsf + "_c") in pak:
                    if cand_hsf not in omg_carrier_sounds:
                        omg_carrier_sounds.append(cand_hsf)
                    break
        for ab_pat, hero_s in ability_sfx_hero_map:
            if re.search(ab_pat, oh_txt):
                cand_hsf = f"soundevents/game_sounds_heroes/game_sounds_{hero_s}.vsndevts"
                if (cand_hsf + "_c") in pak and cand_hsf not in omg_carrier_sounds:
                    omg_carrier_sounds.append(cand_hsf)

    precache_entries: list[str] = [f'\t\t\t"model"\t\t\t"{mdl}"' for mdl in omg_carrier_models]
    for pfx in omg_carrier_particles:
        precache_entries.append(f'\t\t\t"particle"\t\t"{pfx}"')
    for sfx in omg_carrier_sounds:
        precache_entries.append(f'\t\t\t"soundfile"\t\t"{sfx}"')
    precache_block = "\n".join(precache_entries)

    kv_lines.append(
        f"""\t// Dummy Precache Carrier for OMG & Sovereign FX
\t"npc_ot_omg_vfx_carrier"
\t{{
\t\t"BaseClass"					"npc_dota_creature"
\t\t"Model"						"models/heroes/wisp/wisp.vmdl"
\t\t"ModelScale"				"1.0"
\t\t"Level"						"1"
\t\t"ConsideredHero"			"0"
\t\t"HasInventory"				"0"
\t\t"Ability1"					"ot_overhaul_proj_router"
\t\t"AttackCapabilities"		"DOTA_UNIT_CAP_NO_ATTACK"
\t\t"MovementCapabilities"		"DOTA_UNIT_CAP_MOVE_NONE"
\t\t"MovementSpeed"				"0"
\t\t"StatusHealth"				"1"
{helper_unit_kv("npc_ot_omg_vfx_carrier")}
\t\t"VisionDaytimeRange"		"0"
\t\t"VisionNighttimeRange"		"0"
\t\t"BountyXP"					"0"
\t\t"BountyGoldMin"				"0"
\t\t"BountyGoldMax"				"0"
\t\t"precache"
\t\t{{
{precache_block}
\t\t}}
\t}}
\t// Non-Illusion Cosmetic Phantom Actor for OMG Ability Mutators (zero illusion-spell hijack)
\t"npc_ot_omg_phantom_actor"
\t{{
\t\t"BaseClass"					"npc_dota_creature"
\t\t"Model"						"models/development/invisiblebox.vmdl"
\t\t"ModelScale"				"1.0"
\t\t"Level"						"1"
\t\t"ConsideredHero"			"0"
\t\t"HasInventory"				"0"
\t\t"BoundsHullName"			"DOTA_HULL_SIZE_SMALL"
\t\t"AttackCapabilities"		"DOTA_UNIT_CAP_NO_ATTACK"
\t\t"MovementCapabilities"		"DOTA_UNIT_CAP_MOVE_NONE"
\t\t"MovementSpeed"				"0"
{helper_unit_kv("npc_ot_omg_phantom_actor")}
\t\t"StatusHealthRegen"			"0.0"
\t\t"StatusMana"				"0"
\t\t"VisionDaytimeRange"		"0"
\t\t"VisionNighttimeRange"		"0"
\t\t"BountyXP"					"0"
\t\t"BountyGoldMin"				"0"
\t\t"BountyGoldMax"				"0"
\t}}"""
    )

    # Lightweight invisible per-ability / per-hero / innate / common extra VFX precache carriers (`npc_ot_abpfx_*`).
    for unit_name, bundle in sorted(plan.ability_extra_precache.items()):
        kv_lines.append(
            format_skin_carrier_kv(
                unit_name,
                bundle.comment,
                list(bundle.models),
                list(bundle.particles),
                list(bundle.soundfiles),
            )
        )


def open_units_kv(ctx: CodegenContext) -> None:
    """Populate initial `ctx.units_kv_lines` (constructs, OMG carriers) leaving `DOTAUnits` open."""
    kv_lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        '#base "units/npc_units_roster.kv"',
        '"DOTAUnits"',
        "{",
    ]
    _emit_non_roster_constructs(ctx, kv_lines)
    _emit_omg_carriers(ctx, kv_lines)
    from .overhauls import emit_overhaul_units_kv

    emit_overhaul_units_kv(ctx, kv_lines)
    ctx.units_kv_lines = kv_lines


def flush_units_kv(ctx: CodegenContext) -> None:
    """Append `skin_carrier_kv_blocks` from roster codegen, close `DOTAUnits`, and write `npc_units_custom.txt`."""
    ctx.units_kv_lines.extend(ctx.roster_res["skin_carrier_kv_blocks"])
    ctx.units_kv_lines.append("}")
    units_out = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_units_custom.txt"
    write_text_if_changed(units_out, "\n".join(ctx.units_kv_lines) + "\n")
    ctx.units_out = units_out
