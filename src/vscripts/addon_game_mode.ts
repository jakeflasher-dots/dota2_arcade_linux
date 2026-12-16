/** @noSelfInFile */
import { AMON_PRECACHE_HEROES } from "./core/amon_director";
import { BREWMASTER_CLAP_FX, MORPHLING_STRIKE_FX, SUMMON_MODELS } from "./data/cosmetic_vfx_generated";
import { SHOP_TIMEWARPED_ITEMS, TIMEWARPED_ITEMS } from "./data/items_server_generated";
import { BOSS_RELICS } from "./shared/boss_relics";
import { GROUND_FX } from "./shared/ground_telegraph";
import { SPELLBLADE_SURGE_VFX_PRECACHE } from "./shared/innate_vfx_generated";
import { UNIT_PRECACHE_SPECS } from "units/data/precache_specs";
import type { GameMode as GameModeType } from "./GameMode";

function emitLoadError(msg: string): void {
    const warnFn = (globalThis as { Warning?: (text: string) => void }).Warning;
    if (typeof warnFn === "function") {
        warnFn(msg + "\n");
    }
    print(msg);
}

/** Retail Dota 2 runs `addon_game_mode.lua` in Precache VM (no server globals) then Server VM; lazy-load `GameMode` in `Activate()`. */
function loadServerGameMode(): { GameMode: typeof GameModeType } | undefined {
    const [ok, modOrErr] = pcall(require, "GameMode");
    if (!ok) {
        emitLoadError("[OUTWORLD_TAVERN][LOAD_ERROR] " + tostring(modOrErr));
        return undefined;
    }
    return modOrErr as { GameMode: typeof GameModeType };
}

/** Active Combat, Creature & Hero Overhaul Summon Models (Sanctuary props, pedestals, portals & dummies purged). */
const PRECACHE_MODELS: string[] = [
    "models/items/lifestealer/immortal_back/lifestealer_immortal_back_golden.vmdl",
    "models/development/invisiblebox.vmdl",
    "models/props_gameplay/dummy/dummy_large.vmdl",
    "models/items/io/dark_carnival_io/dark_carnival_io_card.vmdl",
    "models/props_gameplay/pig.vmdl",
    "models/creeps/item_creeps/i_creep_necro_warrior/necro_warrior.vmdl",
    "models/creeps/neutral_creeps/n_creep_satyr_b/n_creep_satyr_b.vmdl",
    "models/creeps/neutral_creeps/n_creep_harpy_a/n_creep_harpy_a.vmdl",
    "models/creeps/neutral_creeps/n_creep_kobold/kobold_c/n_creep_kobold_c.vmdl",
    "models/heroes/attachto_ghost/attachto_ghost.vmdl",
    "models/heroes/brewmaster/brewmaster_earthspirit.vmdl",
    "models/heroes/brewmaster/brewmaster_windspirit.vmdl",
    "models/heroes/brewmaster/brewmaster_firespirit.vmdl",
    "models/heroes/brewmaster/brewmaster_voidspirit.vmdl",
    "models/heroes/clinkz/clinkz_archer.vmdl",
    "models/heroes/warlock/warlock_demon.vmdl",
    "models/heroes/rattletrap/rattletrap_cog.vmdl",
    "models/items/ringmaster/cogliacci/whip/cogliacci_whip.vmdl",
    "models/heroes/bex/bex_ultimate.vmdl",
    "models/heroes/bex/bloblet_01.vmdl",
    "models/heroes/bex/bloblet_small_01.vmdl",
    "models/heroes/bex/bex_tentacle.vmdl",
    "models/props_gameplay/status_shield.vmdl",
    "models/props_gameplay/status_shield_broken.vmdl",
];

/** Core combat, item, overhaul, curated edict & elite/boss VFX particles (Sanctuary/wildlife/7.42/Sovereign purged). */
const PRECACHE_PARTICLES: string[] = [
    "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/lifestealer_immortal_backbone_gold_ambient.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_sanity_eclipse_area.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_sanity_eclipse_damage.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_arcane_orb.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_prison_end_dmg.vpcf",
    "particles/units/heroes/hero_obsidian_destroyer/obsidian_destroyer_matter_manasteal.vpcf",
    "particles/items_fx/aegis_respawn_spotlight.vpcf",
    "particles/items_fx/abyssal_blink_end.vpcf",
    "particles/generic_hero_status/hero_levelup.vpcf",
    "particles/items2_fx/refresher.vpcf",
    "particles/items2_fx/medallion_of_courage_friend.vpcf",
    "particles/items_fx/blink_dagger_start.vpcf",
    "particles/items_fx/immunity_sphere.vpcf",
    "particles/items_fx/immunity_sphere_buff.vpcf",
    "particles/items_fx/aura_vlads.vpcf",
    "particles/generic_gameplay/lasthit_coins.vpcf",
    "particles/generic_gameplay/lasthit_coins_local.vpcf",
    "particles/econ/items/alchemist/alchemist_midas_knuckles/alch_knuckles_lasthit_coins.vpcf",
    "particles/econ/items/alchemist/alchemist_midas_knuckles/alch_hand_of_midas.vpcf",
    "particles/generic_gameplay/generic_lifesteal.vpcf",
    "particles/generic_gameplay/rune_arcane_owner.vpcf",
    "particles/generic_gameplay/rune_doubledamage_owner.vpcf",
    "particles/generic_gameplay/rune_bounty_owner.vpcf",
    "particles/generic_gameplay/rune_haste_owner.vpcf",
    "particles/units/heroes/hero_warlock/warlock_fatal_bonds_pulse.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_explosion.vpcf",
    "particles/units/heroes/hero_treant/treant_leech_seed.vpcf",
    "particles/units/heroes/hero_treant/treant_leech_seed_projectile.vpcf",
    "particles/units/heroes/hero_ancient_apparition/ancient_ice_vortex.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_cog_ambient.vpcf",
    "particles/units/heroes/hero_undying/undying_tombstone_ambient.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_magnetic.vpcf",
    "particles/creatures/aghanim/aghanim_portal_emit.vpcf",
    "particles/creatures/aghanim/aghanim_portal_summon.vpcf",
    "particles/creatures/aghanim/aghanim_pulse_ambient.vpcf",
    "particles/creatures/aghanim/aghanim_stomp.vpcf",
    "particles/units/heroes/heroes_underlord/abbysal_underlord_darkrift_ambient.vpcf",
    "particles/units/heroes/heroes_underlord/abbysal_underlord_portal_ambient.vpcf",
    "particles/econ/items/queen_of_pain/qop_arcana/qop_arcana_blink_v2_end.vpcf",
    "particles/econ/events/ti10/hero_levelup_ti10.vpcf",
    "particles/econ/events/ti10/hero_levelup_ti10_godray.vpcf",
    "particles/econ/events/ti10/teleport/teleport_end_ti10_lvl2.vpcf",
    "particles/econ/events/fall_2021/teleport_end_fall_2021_lvl2.vpcf",
    "particles/econ/events/fall_2021/blink_dagger_fall_2021_ground_end_swirl.vpcf",
    "particles/econ/events/ti8/teleport_end_ti8.vpcf",
    "particles/econ/events/ti8/teleport_end_ti8_lvl2.vpcf",
    "particles/econ/events/ti10/blink_dagger_start_ti10.vpcf",
    "particles/econ/events/crownfall/crownfall_coin_reward.vpcf",
    "particles/econ/events/frostivus/frostivus_tree_cast_ability.vpcf",
    "particles/econ/items/monkey_king/mk_ti9_immortal/status_effect_mk_ti9_immortal_army.vpcf",
    "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/status_effect_life_stealer_immortal_rage_gold.vpcf",
    "particles/econ/items/vengeful/vengeful_arcana/status_effect_vengeful_arcana_illusion_v2.vpcf",
    "particles/status_fx/status_effect_dawnbreaker_fire_wreath_magic_immunity.vpcf",
    "particles/status_fx/status_effect_ancestral_spirit.vpcf",
    "particles/status_fx/status_effect_keeper_spirit_form.vpcf",
    "particles/status_fx/status_effect_omnislash.vpcf",
    "particles/status_fx/status_effect_swiftslash.vpcf",
    "particles/status_fx/status_effect_frost.vpcf",
    "particles/status_fx/status_effect_snow_heavy.vpcf",
    "particles/units/heroes/hero_crystalmaiden/maiden_freezing_field_snow.vpcf",
    "particles/units/heroes/hero_crystalmaiden/maiden_frostbite_buff.vpcf",
    "particles/econ/items/crystal_maiden/ti7_immortal_shoulder/cm_ti7_immortal_frostbite.vpcf",
    "particles/units/heroes/hero_crystalmaiden_persona/cm_persona_freezing_field_explosion.vpcf",
    "particles/units/heroes/hero_mars/mars_shield_of_mars.vpcf",
    "particles/items3_fx/star_emblem.vpcf",
    "particles/items3_fx/star_emblem_brokenshield.vpcf",
    "particles/items3_fx/star_emblem_friend_shield.vpcf",
    "particles/events/crownfall/fighting_game/fighting_game_guardbreak_shatter.vpcf",
    "particles/units/heroes/hero_medusa/medusa_mana_shield_shatter.vpcf",
    "particles/units/heroes/hero_invoker/invoker_ice_wall_hero_shatter.vpcf",
    "particles/units/heroes/hero_juggernaut/juggernaut_omnislash_light_scepter.vpcf",
    "particles/units/heroes/hero_juggernaut/juggernaut_omni_slash_tgt.vpcf",
    "particles/units/heroes/hero_juggernaut/juggernaut_omni_slash_trail.vpcf",
    "particles/units/heroes/hero_legion_commander/legion_commander_duel_victory.vpcf",
    "particles/units/heroes/hero_legion_commander/legion_duel_ring.vpcf",
    "particles/units/heroes/hero_necrolyte/necrolyte_scythe_start.vpcf",
    "particles/units/heroes/hero_sandking/sandking_caustic_finale_explode.vpcf",
    "particles/units/heroes/hero_axe/axe_culling_blade.vpcf",
    "particles/units/heroes/hero_axe/axe_culling_blade_kill.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_damage.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian_landing.vpcf",
    "particles/units/heroes/hero_vengeful/vengeful_nether_swap.vpcf",
    "particles/units/heroes/hero_skywrath_mage/skywrath_mage_arcane_bolt.vpcf",
    "particles/units/heroes/hero_oracle/oracle_fortune_prj.vpcf",
    "particles/units/heroes/hero_medusa/medusa_mana_shield.vpcf",
    "particles/units/heroes/hero_ogre_magi/ogre_magi_bloodlust_buff.vpcf",
    "particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace.vpcf",
    "particles/units/heroes/hero_nyx_assassin/nyx_assassin_spiked_carapace_hit.vpcf",
    "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield.vpcf",
    "particles/units/heroes/hero_abaddon/abaddon_aphotic_shield_explosion.vpcf",
    "particles/units/heroes/hero_pugna/pugna_netherblast_pre.vpcf",
    "particles/units/heroes/hero_pugna/pugna_netherblast.vpcf",
    "particles/units/heroes/hero_wisp/wisp_tether.vpcf",
    "particles/econ/items/wisp/io_carnival/io_carnival_guardian.vpcf",
    "particles/econ/items/wisp/io_carnival/io_carnival_guardian_explosion.vpcf",
    "particles/status_fx/status_effect_terrorblade_reflection.vpcf",
    "particles/ui/hud/pugna_oblivion_savant_hud.vpcf",
    "particles/status_fx/status_effect_blur.vpcf",
    "particles/units/heroes/hero_phantom_assassin/phantom_assassin_active_blur_embers.vpcf",
    "particles/units/heroes/hero_ogre_magi/ogre_magi_multicast.vpcf",
    "particles/items_fx/chain_lightning.vpcf",
    "particles/items3_fx/lotus_orb_reflect.vpcf",
    "particles/units/heroes/hero_dark_seer/dark_seer_surge.vpcf",
    "particles/units/heroes/hero_enigma/enigma_midnight_pulse.vpcf",
    "particles/econ/items/enigma/enigma_world_chasm/enigma_blackhole_ti5.vpcf",
    "particles/items_fx/revenant_brooch_projectile.vpcf",
    "particles/units/heroes/hero_necrolyte/necrolyte_pulse_enemy.vpcf",
    "particles/units/heroes/hero_lich/lich_frost_nova.vpcf",
    "particles/units/heroes/hero_grimstroke/grimstroke_soulchain.vpcf",
    "particles/units/heroes/hero_ancient_apparition/ancient_apparition_ice_blast_explode.vpcf",
    "particles/items2_fx/pavise_friend.vpcf",
    "particles/items4_fx/nullifier_proj.vpcf",
    "particles/items4_fx/nullifier_mute_debuff.vpcf",
    "particles/items4_fx/nullifier_slow.vpcf",
    "particles/items_fx/ethereal_blade.vpcf",
    "particles/items_fx/ghost.vpcf",
    "particles/status_fx/status_effect_ghost.vpcf",
    "particles/items_fx/phylactery.vpcf",
    "particles/items2_fx/ot_vanilla_phylactery.vpcf",
    "particles/items2_fx/khanda_break_projectileshot_impact.vpcf",
    "particles/items_fx/phylactery_target.vpcf",
    "particles/items_fx/revenant_brooch_buff.vpcf",
    "particles/items_fx/revenant_brooch_projectile_explosion.vpcf",
    "particles/items2_fx/mask_of_madness.vpcf",
    "particles/generic_gameplay/generic_manaburn.vpcf",
    "particles/generic_gameplay/generic_stunned.vpcf",
    "particles/generic_gameplay/generic_break.vpcf",
    "particles/items_fx/diffusal_slow.vpcf",
    "particles/items_fx/disperser_buff.vpcf",
    "particles/items_fx/generic_item_spell_caster_core_disperser_target_blast.vpcf",
    "particles/items4_fx/spirit_vessel_cast.vpcf",
    "particles/items4_fx/spirit_vessel_heal.vpcf",
    "particles/items4_fx/spirit_vessel_damage.vpcf",
    "particles/items_fx/abyssal_blade.vpcf",
    "particles/items2_fx/ot_vanilla_abyssal_blade.vpcf",
    "particles/items_fx/abyssal_blade_crimson_jugger.vpcf",
    "particles/items_fx/abyssal_blade_impact_pnt.vpcf",
    "particles/units/heroes/hero_kez/kez_vulnerable_marker.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_vision.vpcf",
    "particles/items_fx/abyssal_blink_start.vpcf",
    "particles/items3_fx/blink_arcane_start.vpcf",
    "particles/items3_fx/blink_arcane_end.vpcf",
    "particles/items_fx/black_king_bar_avatar.vpcf",
    "particles/status_fx/status_effect_avatar.vpcf",
    "particles/items2_fx/orchid.vpcf",
    "particles/items2_fx/orchid_pop.vpcf",
    "particles/items2_fx/medallion_of_courage.vpcf",
    "particles/items3_fx/gleipnir_projectile.vpcf",
    "particles/items3_fx/gleipnir_root.vpcf",
    "particles/items_fx/bloodstone_heal.vpcf",
    "particles/items3_fx/octarine_core_lifesteal.vpcf",
    "particles/items2_fx/satanic_buff.vpcf",
    "particles/status_fx/status_effect_life_stealer_rage.vpcf",
    "particles/items2_fx/radiance_owner.vpcf",
    "particles/items2_fx/radiance.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/radiance_owner_summerrewardline_2026.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/radiance_target_summerrewardline_2026.vpcf",
    "particles/units/heroes/hero_void_spirit/astral_step/void_spirit_astral_step.vpcf",
    "particles/units/heroes/hero_void_spirit/astral_step/void_spirit_astral_step_dmg.vpcf",
    "particles/units/heroes/hero_life_stealer/life_stealer_infest_emerge_bloody.vpcf",
    "particles/items_fx/aegis_respawn_timer.vpcf",
    "particles/items2_fx/shivas_guard_active.vpcf",
    "particles/items2_fx/shivas_guard_impact.vpcf",
    "particles/items_fx/dagon.vpcf",
    "particles/items2_fx/sange_maim.vpcf",
    "particles/items2_fx/butterfly_buff.vpcf",
    "particles/items4_fx/combo_breaker_buff.vpcf",
    "particles/status_fx/status_effect_combo_breaker.vpcf",
    "particles/items2_fx/eternal_shroud.vpcf",
    "particles/items3_fx/warmage.vpcf",
    "particles/items3_fx/warmage_recipient.vpcf",
    "particles/items_fx/drum_of_endurance_buff.vpcf",
    "particles/econ/items/abaddon/abaddon_alliance/abaddon_aphotic_shield_alliance.vpcf",
    "particles/items2_fx/vanguard_active.vpcf",
    "particles/items_fx/item_sheepstick.vpcf",
    "particles/units/heroes/hero_faceless_void/faceless_void_chronocube.vpcf",
    "particles/units/heroes/hero_lina/lina_overheat_explosion.vpcf",
    "particles/units/heroes/hero_tiny/tiny_craggy_hit.vpcf",
    "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse_shield.vpcf",
    "particles/units/heroes/hero_windrunner/windrunner_windrun_whirlwind.vpcf",
    "particles/units/heroes/hero_stormspirit/stormspirit_overload_discharge.vpcf",
    "particles/econ/items/terrorblade/dreadhunt/dreadhunt_skadi_projectile.vpcf",
    "particles/econ/items/drow/drow_arcana/drow_arcana_frost_arrow_debuff_v2.vpcf",
    "particles/econ/items/drow/drow_arcana/drow_arcana_status_effect_frost_arrow.vpcf",
    "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_explode_ti5.vpcf",
    "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_final_ti5.vpcf",
    "particles/econ/items/ancient_apparition/aa_blast_ti_5/ancient_apparition_ice_blast_initial_explode_ti5.vpcf",
    "particles/units/heroes/hero_ancient_apparition/ancient_apparition_ice_blast_debuff.vpcf",
    "particles/units/heroes/hero_ancient_apparition/ancient_apparition_ice_blast_death.vpcf",
    "particles/status_fx/status_effect_iceblast.vpcf",
    "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_monkey_king_bar_tgt_v2.vpcf",
    "particles/units/heroes/hero_monkey_king/monkey_king_quad_tap_hit.vpcf",
    "particles/econ/items/monkey_king/ti7_weapon/mk_10th_anniversary_strike.vpcf",
    "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_windrun_v2.vpcf",
    "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_focusfire_v2.vpcf",
    "particles/econ/items/wraith_king/wraith_king_arcana/wk_arc_reincarn.vpcf",
    "particles/econ/events/ti9/hero_levelup_ti9_flash_hit_aegis_down.vpcf",
    "particles/econ/items/lifestealer/lifestealer_immortal_backbone_gold/lifestealer_immortal_backbone_gold_rage.vpcf",
    "particles/econ/items/lifestealer/ls_ti9_immortal/ls_ti9_open_wounds_impact.vpcf",
    "particles/econ/items/drow/drow_arcana/drow_arcana_lifesteal.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mask_of_madness_v2.vpcf",
    "particles/econ/items/outworld_devourer/od_ti8/od_ti8_sanity_eclipse_damage.vpcf",
    "particles/items5_fx/revenant_brooch.vpcf",
    "particles/econ/items/medusa/medusa_ti10_immortal_tail/medusa_ti10_projectile.vpcf",
    "particles/items4_fx/hydras_breath.vpcf",
    "particles/items4_fx/hydras_breath_volley.vpcf",
    "particles/items4_fx/hydras_breath_burn_debuff.vpcf",
    "particles/econ/items/dazzle/dazzle_ti6_gold/dazzle_ti6_shallow_grave_gold.vpcf",
    "particles/econ/items/oracle/oracle_fortune_ti7/oracle_fortune_ti7_purge.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mjollnir_shield.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_maelstrom_item.vpcf",
    "particles/econ/items/void_spirit/void_spirit_immortal_2021/void_spirit_immortal_2021_astral_step.vpcf",
    "particles/econ/items/void_spirit/void_spirit_immortal_2021/void_spirit_immortal_2021_astral_step_dmg.vpcf",
    "particles/items_fx/harpoon_projectile.vpcf",
    "particles/items_fx/harpoon_pull.vpcf",
    "particles/items_fx/harpoon_projectile_impact.vpcf",
    "particles/econ/items/spectre/spectre_arcana/spectre_arcana_illusion_created_v2.vpcf",
    "particles/items2_fx/manta_phase.vpcf",
    "particles/econ/items/bounty_hunter/bounty_hunter_ti9_immortal/bh_ti9_immortal_jinada.vpcf",
    "particles/items3_fx/silver_edge.vpcf",
    "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_active.vpcf",
    "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_impact.vpcf",
    "particles/items5_fx/starforge_spell.vpcf",
    "particles/items5_fx/starforge_aoe.vpcf",
    "particles/items5_fx/starforge_burn.vpcf",
    "particles/items5_fx/starforge_debuff.vpcf",
    "particles/econ/items/invoker/invoker_apex/invoker_sun_strike_immortal1.vpcf",
    "particles/units/heroes/hero_morphling/morphling_ebb_and_flow_hero_effect.vpcf",
    "particles/items8_fx/crellas_crozier_buff.vpcf",
    "particles/items8_fx/crellas_crozier_pulses.vpcf",
    "particles/items8_fx/crellas_crozier_pulses_target.vpcf",
    "particles/econ/items/ursa/ursa_swift_claw/ursa_swift_fury_sweep_dim.vpcf",
    "particles/econ/events/ti10/mjollnir_shield_ti10.vpcf",
    "particles/neutral_fx/miniboss_minion_deflecting_shield_tether.vpcf",
    "particles/econ/events/ti10/maelstrom_ti10.vpcf",
    "particles/items3_fx/gleipnir_fizzle_endcap.vpcf",
    "particles/econ/items/zeus/arcana_chariot/zeus_arcana_thundergods_wrath.vpcf",
    "particles/econ/items/zeus/lightning_weapon_fx/zuus_lightning_bolt_immortal_lightning.vpcf",
    "particles/econ/events/seasonal_reward_line_fall_2025/lotus_orb_fallrewardline_2025_shield_fallrewardline_2025.vpcf",
    "particles/econ/items/spectre/spectre_arcana/spectre_arcana_blademail_v2.vpcf",
    "particles/econ/items/axe/ti9_jungle_axe/ti9_jungle_axe_attack_blur_counterhelix.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/force_staff_summerrewardline_2026.vpcf",
    "particles/econ/items/enchantress/enchantress_virgas/ench_impetus_virgas.vpcf",
    "particles/econ/items/earthshaker/earthshaker_arcana/earthshaker_arcana_blink_start_v2.vpcf",
    "particles/econ/items/earthshaker/earthshaker_arcana/earthshaker_arcana_blink_end_v2.vpcf",
    "particles/econ/items/queen_of_pain/qop_arcana/qop_arcana_blink_v2_start.vpcf",
    "particles/econ/items/queen_of_pain/qop_arcana/qop_arcana_blink_v2_end.vpcf",
    "particles/econ/events/seasonal_reward_line_winter_2025/blink_dagger_start_winterrewardline_2025.vpcf",
    "particles/econ/events/seasonal_reward_line_winter_2025/blink_dagger_end_winterrewardline_2025.vpcf",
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
    "particles/enemies/elite_cracks.vpcf",
    "particles/enemies/elite_front_embers.vpcf",
    "particles/enemies/elite_roar.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_spotlight_lightshaft.vpcf",
    "particles/creatures/aghanim/aghanim_self_dmg.vpcf",
    BREWMASTER_CLAP_FX,
    MORPHLING_STRIKE_FX,
    "particles/econ/items/disruptor/disruptor_2022_immortal/disruptor_2022_immortal_static_storm.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_chronosphere_no_sphere_v1.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_chronosphere_no_sphere_v2.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_dialate_combined_v2_crimson.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_dialate_v2.vpcf",
    "particles/econ/items/faceless_void/faceless_void_bracers_of_aeons/fv_bracers_of_aeons_timedialate.vpcf",
    "particles/econ/items/jakiro/jakiro_ti7_immortal_head/jakiro_ti7_immortal_head_ice_path_b.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_decrepify.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_life_drain_shard.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast.vpcf",
    "particles/econ/items/pugna/dark_carnival/pugna_carnival_netherblast_pre.vpcf",
    "particles/econ/items/storm_spirit/strom_spirit_ti8/storm_spirit_ti8_overload_active.vpcf",
    "particles/econ/items/storm_spirit/strom_spirit_ti8/storm_sprit_ti8_overload_discharge.vpcf",
    "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_portal.vpcf",
    "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_portal_crimson.vpcf",
    "particles/econ/items/visage/immortal_familiar/visage_immortal_ti5/visage_familiar_ambient_ti5.vpcf",
    "particles/econ/items/visage/immortal_familiar/visage_immortal_ti5/visage_familiar_base_attack_ti5.vpcf",
    "particles/events/crownfall/survivors/meteor_dot.vpcf",
    "particles/units/heroes/hero_witchdoctor/witchdoctor_voodoo_restoration.vpcf",
    "particles/units/heroes/hero_rattletrap/clock_overclock_buff.vpcf",
    "particles/generic_gameplay/launchpad_progress_ring.vpcf",
    "particles/generic_gameplay/winter_effects_hero.vpcf",
    "particles/ui_mouseactions/range_finder_structured_reticle_universal.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_activation.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_scepter_blood_mist_aoe_pulse.vpcf",
    "particles/units/heroes/hero_enigma/enigma_blackhole.vpcf",
    "particles/units/heroes/hero_magnataur/magnataur_reverse_polarity.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_crippling_fear_aura.vpcf",
    "particles/units/heroes/hero_oracle/oracle_fortune_aoe.vpcf",
    "particles/units/heroes/hero_primal_beast/primal_beast_onslaught_range_finder.vpcf",
    "particles/units/heroes/hero_tusk/bitter_chill_debuff.vpcf",
    "particles/units/heroes/hero_tusk/tusk_tag_team.vpcf",
    "particles/units/heroes/hero_visage/visage_stone_form.vpcf",
    "particles/units/heroes/hero_visage/visage_stoneform_blast.vpcf",
    "particles/units/heroes/hero_void_spirit/pulse/void_spirit_pulse.vpcf",
    "particles/status_fx/status_effect_grimstroke_ink_swell.vpcf",
    "particles/econ/events/fall_2022/player/fall_2022_emblem_effect_player_base.vpcf",
    "particles/econ/events/fall_2022/fall_2022_emblem_gems_player.vpcf",
    "particles/econ/items/wisp/wisp_tether_ti7.vpcf",
    "particles/econ/items/zeus/arcana_chariot/zeus_arcana_blink_start.vpcf",
    "particles/econ/items/zeus/arcana_chariot/zeus_arcana_blink_end.vpcf",
    "particles/econ/events/seasonal_reward_line_spring_2026/blink_dagger_springrewardline_2026_start.vpcf",
    "particles/econ/events/seasonal_reward_line_spring_2026/blink_dagger_springrewardline_2026_end.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/blink_dagger_summerrewardline_2026_start.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/blink_dagger_summerrewardline_2026_end.vpcf",
    "particles/econ/events/seasonal_reward_line_fall_2025/scepter_aura_fallrewardline_2025.vpcf",
    "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_start_fallrewardline_2025.vpcf",
    "particles/econ/events/seasonal_reward_line_fall_2025/blink_dagger_end_fallrewardline_2025.vpcf",
    "particles/econ/events/fall_2022/forcestaff/forcestaff_base_fall2022.vpcf",
    "particles/econ/items/ogre_magi/ogre_magi_arcana/ogre_magi_arcana_hand_of_midas.vpcf",
    "particles/items2_fx/hand_of_midas.vpcf",
    "particles/econ/items/windrunner/windranger_arcana/windranger_arcana_javelin_tgt_v2.vpcf",
    "particles/items5_fx/javelin_tgt.vpcf",
    "particles/items5_fx/monkey_king_bar_tgt.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_maelstrom_v2_item.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_mjollnir_shield_v2.vpcf",
    "particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_crimson_debuff.vpcf",
    "particles/items2_fx/orb_of_venom.vpcf",
    "particles/econ/events/fall_2022/radiance/radiance_owner_fall2022.vpcf",
    "particles/econ/events/seasonal_reward_line_winter_2025/radiance_target_winterrewardline_2025.vpcf",
    "particles/items2_fx/rod_of_atos.vpcf",
    "particles/items2_fx/rod_of_atos_attack.vpcf",
    "particles/items_fx/generic_item_spell_caster_core_euls.vpcf",
    "particles/econ/events/ti9/shivas_guard_ti9_active.vpcf",
    "particles/econ/events/ti10/shivas_guard_ti10_impact.vpcf",
    "particles/econ/items/brewmaster/brewmaster_weapon_ultiscepter/ultiscepter_passive_brewmaster_aghs.vpcf",
    "particles/econ/items/chaos_knight/chaos_knight_armlet/chaos_knight_armlet_passive.vpcf",
    "particles/econ/items/chaos_knight/chaos_knight_armlet/chaos_knight_armlet_active.vpcf",
    "particles/econ/items/phantom_lancer/phantom_lancer_diffusal_lance/phantom_lancer_diffusal_lance_passive.vpcf",
    "particles/econ/items/antimage/antimage_weapon_manta/antimage_blade_primary_manta_passive.vpcf",
    "particles/econ/items/antimage/antimage_weapon_manta/antimage_blade_offhand_manta_passive.vpcf",
    "particles/econ/items/drow/drow_head_mania/mask_of_madness_active_mania.vpcf",
    "particles/econ/events/seasonal_reward_line_fall_2025/bottle_fallrewardline_2025.vpcf",
    "particles/econ/items/abaddon/abaddon_feathers_mace/abaddon_aphotic_shield_mace.vpcf",
    "particles/econ/items/axe/axe_vanguard_armor/axe_vanguard_passive.vpcf",
    "particles/econ/items/necrolyte/necrophos_sullen_gold/necro_sullen_pulse_friend_gold.vpcf",
    "particles/econ/items/necrolyte/necrophos_sullen/necro_sullen_pulse_enemy.vpcf",
    "particles/econ/items/necrolyte/necro_ti9_immortal/necro_ti9_immortal_shroud_debuff.vpcf",
    "particles/econ/events/ti7/dagon_ti7.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/mekanism_summerrewardline_2026.vpcf",
    "particles/econ/events/fall_2022/mekanism/mekanism_recipient_fall2022.vpcf",
    "particles/econ/items/storm_spirit/storm_spirit_orchid_hat/storm_spirit_orchid.vpcf",
    "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_phylactery_v2.vpcf",
    "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_spell_lifesteal_v2.vpcf",
    "particles/econ/events/winter_major_2017/item_sheepstick_wm07.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/cyclone_summerrewardline_2026.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/teleport_start_summerrewardline_2026.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/teleport_end_summerrewardline_2026.vpcf",
    "particles/econ/events/seasonal_reward_line_summer_2026/teleport_origin_summerrewardline_2026.vpcf",
    "particles/items7_fx/medallion_of_valor_enemy_shield.vpcf",
    "particles/items_fx/abyssal_blade_jugger_golden.vpcf",
    "particles/econ/items/outworld_devourer/od_ti8/od_ti8_santies_eclipse_area.vpcf",
    "particles/econ/items/underlord/underlord_2021_immortal/underlord_2021_immortal_darkrift_ambient.vpcf",
    "particles/econ/items/juggernaut/jugg_arcana/status_effect_jugg_arcana_v2_omni.vpcf",
    "particles/econ/items/juggernaut/jugg_serrakura/juggernaut_omni_slash_trail_serrakura.vpcf",
    "particles/econ/items/juggernaut/jugg_serrakura/juggernaut_omni_slash_tgt_serrakura.vpcf",
    "particles/econ/items/nyx_assassin/nyx_ti9_immortal/nyx_ti9_carapace.vpcf",
    "particles/econ/items/pugna/pugna_ti9_immortal/pugna_ti9_immortal_netherblast_pre.vpcf",
    "particles/econ/items/pugna/pugna_ti9_immortal/pugna_ti9_immortal_netherblast.vpcf",
    "particles/econ/items/medusa/medusa_daughters/medusa_daughters_mana_shield.vpcf",
    "particles/econ/items/ogre_magi/ogre_ti8_immortal_weapon/ogre_ti8_immortal_bloodlust_buff.vpcf",
    "particles/econ/items/lich/frozen_chains_ti6/lich_frozenchains_frostnova.vpcf",
    "particles/econ/items/lich/lich_carnival/abilities/lich_carnival_frostnova.vpcf",
    "particles/units/heroes/hero_lich/lich_ice_age.vpcf",
    "particles/units/heroes/hero_lich/lich_ice_age_dmg.vpcf",
    "particles/units/heroes/hero_lich/lich_ice_age_debuff.vpcf",
    "particles/status_fx/status_effect_lich_ice_age.vpcf",
    "particles/units/heroes/hero_lich/lich_slowed_cold.vpcf",
    "particles/econ/items/skywrath_mage/skywrath_arcana/skywrath_arcana_bolt_v2.vpcf",
    "particles/econ/items/sand_king/sandking_ti7_arms/sandking_ti7_caustic_finale_explode.vpcf",
    "particles/econ/items/antimage/antimage_weapon_basher_ti5_gold/am_manaburn_basher_ti_5_gold.vpcf",
    "particles/units/heroes/hero_life_stealer/life_stealer_infest_cast.vpcf",
    "particles/items2_fx/ot_vanilla_life_stealer_infested_unit.vpcf",
    "particles/items2_fx/ot_vanilla_life_stealer_infest_emerge_bloody.vpcf",
    "particles/items2_fx/ot_vanilla_stormspirit_overload_ambient.vpcf",
    "particles/items2_fx/ot_vanilla_stormspirit_overload_discharge.vpcf",
    "particles/econ/items/ancient_apparition/ancient_apparation_ti8/ancient_ice_vortex_ti8.vpcf",
    "particles/econ/items/faceless_void/faceless_void_arcana/faceless_void_arcana_time_walk_v2_preimage.vpcf",
    "particles/econ/items/omniknight/hammer_ti6_immortal/omniknight_purification_immortal_cast.vpcf",
    "particles/econ/items/rubick/rubick_ti8_immortal/rubick_ti8_immortal_fade_bolt_head.vpcf",
    "particles/econ/items/shadow_fiend/sf_fire_arcana/sf_fire_arcana_base_attack.vpcf",
    "particles/econ/items/shadow_fiend/sf_fire_arcana/sf_fire_arcana_necro_souls.vpcf",
    "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_nether_swap_v2.vpcf",
    "particles/econ/items/vengeful/vengeful_arcana/vengeful_arcana_nether_swap_target_v2.vpcf",
    "particles/econ/items/puck/puck_fairy_wing/puck_waning_rift_fairy_wing.vpcf",
    "particles/econ/items/dark_seer/dark_seer_2022_immortal_head/dark_seer_2022_wall_duplicate.vpcf",
    "particles/econ/items/phantom_lancer/phantom_lancer_fall20_immortal/phantom_lancer_fall20_immortal_spawn.vpcf",
    "particles/econ/items/phoenix/phoenix_ti10_immortal/phoenix_ti10_fire_spirit_ground.vpcf",
    "particles/econ/items/broodmother/brood_monster/brood_monster_spiderlings_spawn.vpcf",
    "particles/units/heroes/hero_sven/sven_attack_blur.vpcf",
    "particles/units/heroes/hero_sven/sven_attack_blur_2.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_great_cleave_crit.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_great_cleave_gods_strength_crit.vpcf",
    "particles/units/heroes/hero_death_prophet/death_prophet_base_attack.vpcf",
    "particles/units/heroes/hero_enchantress/enchantress_natures_attendants_heal.vpcf",
    "particles/units/heroes/hero_wisp/wisp_guardian_.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_sunray_tgt.vpcf",
    "particles/items_fx/armlet.vpcf",
    "particles/units/heroes/hero_oracle/oracle_false_promise.vpcf",
    "particles/units/heroes/hero_oracle/oracle_false_promise_dmg.vpcf",
    "particles/items_fx/arcane_boots_recipient.vpcf",
    "particles/units/heroes/hero_legion_commander/legion_commander_courage_tgt.vpcf",
    "particles/hw_fx/greevil_orange_lava_puddle.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_great_cleave_gods_strength.vpcf",
    "particles/units/heroes/hero_pugna/pugna_ward_attack.vpcf",
    "particles/units/heroes/hero_mars/mars_spear_impact.vpcf",
    "particles/units/heroes/hero_razor/razor_static_link.vpcf",
    "particles/units/heroes/hero_slark/slark_essence_shift.vpcf",
    "particles/units/heroes/hero_slark/slark_pounce_splash.vpcf",
    "particles/units/heroes/hero_terrorblade/terrorblade_reflection_slow.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_flux_cast.vpcf",
    "particles/units/heroes/hero_arc_warden/arc_warden_wraith.vpcf",
    "particles/units/heroes/hero_batrider/batrider_firefly_ember.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodbath_heal.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodritual_explode.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodritual_impact.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodritual_ring.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_rupture.vpcf",
    "particles/units/heroes/hero_brewmaster/brewmaster_barrel_of_ale.vpcf",
    "particles/units/heroes/hero_brewmaster/brewmaster_cinder_brew_aoe.vpcf",
    "particles/units/heroes/hero_clinkz/clinkz_burning_army_ground_fire.vpcf",
    "particles/units/heroes/hero_clinkz/clinkz_searing_arrow.vpcf",
    "particles/units/heroes/hero_dark_seer/dark_seer_surge_trail.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_celestial_hammer_aoe_impact.vpcf",
    "particles/units/heroes/hero_dawnbreaker/dawnbreaker_solar_guardian.vpcf",
    "particles/units/heroes/hero_doom_bringer/doom_bringer_doom.vpcf",
    "particles/units/heroes/hero_hoodwink/hoodwink_acorn_shot_impact.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_icepath_debuff.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_fire_debuff.vpcf",
    "particles/units/heroes/hero_jakiro/jakiro_liquid_ice.vpcf",
    "particles/units/heroes/hero_lion/lion_spell_finger_of_death_ground.vpcf",
    "particles/units/heroes/hero_lion/lion_spell_voodoo.vpcf",
    "particles/units/heroes/hero_marci/marci_dispose_land_aoe.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_requiemofsouls.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_debuff.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_double.vpcf",
    "particles/units/heroes/hero_nevermore/nevermore_shadowraze_triple.vpcf",
    "particles/units/heroes/hero_night_stalker/night_stalker_void_zone.vpcf",
    "particles/units/heroes/hero_night_stalker/nightstalker_change.vpcf",
    "particles/units/heroes/hero_omniknight/omniknight_guardian_angel_aura.vpcf",
    "particles/units/heroes/hero_omniknight/omniknight_purification.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_sunray.vpcf",
    "particles/units/heroes/hero_phoenix/phoenix_sunray_beam_enemy.vpcf",
    "particles/units/heroes/hero_rattletrap/clock_overclock_buff_recharge.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare.vpcf",
    "particles/units/heroes/hero_rattletrap/rattletrap_rocket_flare_explosion.vpcf",
    "particles/units/heroes/hero_shadow_demon/shadow_demon_soul_catcher.vpcf",
    "particles/units/heroes/hero_siren/naga_siren_riptide_debuff.vpcf",
    "particles/units/heroes/hero_siren/siren_net.vpcf",
    "particles/units/heroes/hero_siren/siren_net_projectile.vpcf",
    "particles/units/heroes/hero_slardar/slardar_amp_damage.vpcf",
    "particles/units/heroes/hero_slardar/slardar_crush.vpcf",
    "particles/units/heroes/hero_slardar/slardar_crush_puddle.vpcf",
    "particles/units/heroes/hero_slardar/slardar_water_puddle.vpcf",
    "particles/units/heroes/hero_slardar/slardar_water_puddle_start_splash.vpcf",
    "particles/units/heroes/hero_snapfire/hero_snapfire_ultimate_blob_proj.vpcf",
    "particles/units/heroes/hero_snapfire/hero_snapfire_ultimate_burst.vpcf",
    "particles/units/heroes/hero_snapfire/hero_snapfire_ultimate_calldown.vpcf",
    "particles/units/heroes/hero_sniper/sniper_assassinate.vpcf",
    "particles/units/heroes/hero_sven/sven_spell_gods_strength.vpcf",
    "particles/units/heroes/hero_tidehunter/tidehunter_gush.vpcf",
    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_melee.vpcf",
    "particles/units/heroes/hero_troll_warlord/troll_warlord_whirling_axe_ranged.vpcf",
    "particles/units/heroes/hero_undying/undying_decay.vpcf",
    "particles/units/heroes/hero_venomancer/venomancer_gale_poison_debuff.vpcf",
    "particles/units/heroes/hero_venomancer/venomancer_poison_nova.vpcf",
    "particles/units/heroes/hero_void_spirit/astral_step/astral_step_portal.vpcf",
    "particles/units/heroes/hero_warlock/golem_ambient.vpcf",
    "particles/units/heroes/hero_warlock/warlock_rain_of_chaos.vpcf",
    "particles/units/heroes/hero_warlock/warlock_rain_of_chaos_explosion.vpcf",
    "particles/units/heroes/hero_wisp/wisp_relocate_marker.vpcf",
    "particles/units/heroes/hero_zuus/zuus_arc_lightning.vpcf",
    "particles/units/heroes/hero_keeper_of_the_light/keeper_of_the_light_blinding_light_aoe.vpcf",
    "particles/units/heroes/hero_keeper_of_the_light/keeper_of_the_light_blinding_light_debuff.vpcf",
    "particles/units/heroes/hero_keeper_of_the_light/keeper_of_the_light_radiant_bind_debuff.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_escape_act_target_spotlight.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_whip_crack_impact.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_wheel_dagger.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_wheel_dagger_passthru.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_dagger_target_impact.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_dagger_target_bleed.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_dagger_target_bleed_parent.vpcf",
    "particles/units/heroes/hero_ringmaster/ringmaster_hex_poof_end.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_base_attack.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cursed_cogliacci_chest_ambient.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_weapon_eye_ambient.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_wheel_dagger.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_dagger_target_impact.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_dagger_target_endcap.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_dagger_target_bleed_parent.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cursed_cogliacci_whip.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_wheel_destroy.vpcf",
    "particles/econ/items/ringmaster/cogliacci/cogliacci_wheel_miss_poof_endcap.vpcf",
    "particles/units/heroes/hero_bloodseeker/bloodseeker_bloodrage.vpcf",
    "particles/econ/items/abaddon/abaddon_alliance/abaddon_death_coil_alliance.vpcf",
    "particles/econ/items/abaddon/abaddon_alliance/abaddon_death_coil_alliance_explosion.vpcf",
    "particles/units/heroes/hero_broodmother/broodmother_poison_debuff.vpcf",
    "particles/units/heroes/hero_broodmother/broodmother_spiderlings_spawn.vpcf",
    "particles/econ/items/broodmother/broodmother_2022_immortal/broodmother_2022_immortal_web.vpcf",
    "particles/econ/items/broodmother/broodmother_2022_immortal/broodmother_2022_immortal_web_spin_cast.vpcf",
    "particles/units/heroes/hero_broodmother/broodmother_scepter_sticky_snare.vpcf",
    "particles/units/heroes/hero_witchdoctor/witchdoctor_deathward_glow.vpcf",
    "particles/units/heroes/hero_witchdoctor/witchdoctor_ward_attack.vpcf",
    "particles/units/heroes/hero_witchdoctor/witchdoctor_ward_attack_explosion.vpcf",
    "particles/units/heroes/hero_oracle/oracle_scepter_rain_of_destiny.vpcf",
    "particles/units/heroes/hero_oracle/oracle_fortune_purge.vpcf",
];

const PRECACHE_SOUNDFILES: string[] = [
    "soundevents/game_sounds_heroes/game_sounds_obsidian_destroyer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_nyx_assassin.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_pugna.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_wisp.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_terrorblade.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_abaddon.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_bloodseeker.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_abyssal_underlord.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_void_spirit.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_oracle.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_keeper_of_the_light.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_ringmaster.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_witchdoctor.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_skywrath_mage.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_ogre_magi.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_slardar.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_naga_siren.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_tidehunter.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_tusk.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_treant.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_legion_commander.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_dawnbreaker.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_vengefulspirit.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_phantom_assassin.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_lich.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_dark_seer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_ember_spirit.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_enigma.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_grimstroke.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_ancient_apparition.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_life_stealer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_faceless_void.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_lina.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_tiny.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_windrunner.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_stormspirit.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_enchantress.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_sven.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_crystalmaiden.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_mars.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_spirit_breaker.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_phantom_lancer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_bounty_hunter.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_spectre.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_shadow_demon.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_zuus.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_rattletrap.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_venomancer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_doombringer.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_omniknight.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_warlock.vsndevts",
    "soundevents/game_sounds_heroes/game_sounds_centaur.vsndevts",
    "soundevents/game_sounds_creeps.vsndevts",
    "soundevents/game_sounds_items.vsndevts",
];

const SHOWCASE_COMMANDER_HEROES: string[] = [
    "npc_dota_hero_slardar",
    "npc_dota_hero_elder_titan",
    "npc_dota_hero_sven",
    "npc_dota_hero_vengefulspirit",
    "npc_dota_hero_abaddon",
    "npc_dota_hero_magnataur",
    "npc_dota_hero_dazzle",
    "npc_dota_hero_crystal_maiden",
];

function Precache(context: CScriptPrecacheContext): void {
    PrecacheResource("particle_folder", "particles/outworld_tavern", context);
    const seenModels: Record<string, boolean | undefined> = {};
    const precacheModelOnce = (m: string): void => {
        if (m !== "" && seenModels[m] !== true) {
            seenModels[m] = true;
            PrecacheResource("model", m, context);
        }
    };
    for (let i = 0; i < PRECACHE_MODELS.length; i++) {
        precacheModelOnce(PRECACHE_MODELS[i]);
    }
    for (const name in SUMMON_MODELS) precacheModelOnce(SUMMON_MODELS[name]!);
    const unitModels = UNIT_PRECACHE_SPECS.models;
    for (let i = 0; i < unitModels.length; i++) {
        precacheModelOnce(unitModels[i]);
    }

    const seenParticles: Record<string, boolean | undefined> = {};
    const precacheParticleOnce = (p: string): void => {
        if (p !== "" && seenParticles[p] !== true) {
            seenParticles[p] = true;
            PrecacheResource("particle", p, context);
        }
    };
    for (let i = 0; i < PRECACHE_PARTICLES.length; i++) {
        precacheParticleOnce(PRECACHE_PARTICLES[i]);
    }
    for (const layer in GROUND_FX) precacheParticleOnce(GROUND_FX[layer as keyof typeof GROUND_FX]);
    const unitParticles = UNIT_PRECACHE_SPECS.particles;
    for (let i = 0; i < unitParticles.length; i++) {
        precacheParticleOnce(unitParticles[i]);
    }
    const surgeParticles = SPELLBLADE_SURGE_VFX_PRECACHE.particles;
    for (let i = 0; i < surgeParticles.length; i++) {
        precacheParticleOnce(surgeParticles[i]);
    }
    PrecacheResource("particle_folder", "particles/units/heroes/hero_invoker", context);
    PrecacheResource("particle_folder", "particles/units/heroes/hero_warlock", context);

    const seenSoundfiles: Record<string, boolean | undefined> = {};
    const precacheSoundfileOnce = (s: string): void => {
        if (s !== "" && seenSoundfiles[s] !== true) {
            seenSoundfiles[s] = true;
            PrecacheResource("soundfile", s, context);
        }
    };
    for (let i = 0; i < PRECACHE_SOUNDFILES.length; i++) {
        precacheSoundfileOnce(PRECACHE_SOUNDFILES[i]);
    }
    const unitSoundfiles = UNIT_PRECACHE_SPECS.soundfiles;
    for (let i = 0; i < unitSoundfiles.length; i++) {
        precacheSoundfileOnce(unitSoundfiles[i]);
    }
    const surgeSoundfiles = SPELLBLADE_SURGE_VFX_PRECACHE.soundfiles;
    for (let i = 0; i < surgeSoundfiles.length; i++) {
        precacheSoundfileOnce(surgeSoundfiles[i]);
    }

    const seenUnits: Record<string, boolean | undefined> = {};
    const precacheUnitOnce = (u: string): void => {
        if (u !== "" && seenUnits[u] !== true) {
            seenUnits[u] = true;
            PrecacheUnitByNameSync(u, context, undefined);
        }
    };
    for (let i = 0; i < SHOWCASE_COMMANDER_HEROES.length; i++) {
        precacheUnitOnce(SHOWCASE_COMMANDER_HEROES[i]);
    }
    for (let i = 0; i < AMON_PRECACHE_HEROES.length; i++) {
        precacheUnitOnce(AMON_PRECACHE_HEROES[i]);
    }
    for (let i = 0; i < TIMEWARPED_ITEMS.length; i++) {
        PrecacheItemByNameSync(TIMEWARPED_ITEMS[i].itemName, context);
    }
    for (let i = 0; i < SHOP_TIMEWARPED_ITEMS.length; i++) {
        PrecacheItemByNameSync(SHOP_TIMEWARPED_ITEMS[i].itemName, context);
    }
    for (const relic of BOSS_RELICS) PrecacheItemByNameSync(relic.itemName, context);
    precacheUnitOnce("npc_ot_omg_vfx_carrier");
    precacheUnitOnce("npc_ot_omg_phantom_actor");
    precacheUnitOnce("npc_ot_abpfx_common");
}

const SERVER_TIMEWARPED_ITEM_MODULES: readonly string[] = [
    "items.ot_timewarped_common",
    "items.ot_timewarped_items_a",
    "items.ot_timewarped_items_b",
    "items.ot_timewarped_items_c",
    "items.ot_timewarped_items_d",
    "items.ot_timewarped_items_e",
    "items.ot_timewarped_items_f",
    "items.ot_timewarped_items_g",
    "items.ot_forge_path_items",
    "items.ot_relic_core",
    "items.ot_boss_relics",
    "items.ot_boss_relic_modifiers",
    "items.ot_relic_openers",
    "items.ot_relic_vault",
    "items.ot_relic_outlands",
    "items.ot_relic_crossroads",
    "units.abilities.ot_olden_innates",
    "units.abilities.ot_curated_innates",
    "units.abilities.ot_overhaul_common",
    "units.abilities.ot_overhaul_batch_a",
    "units.abilities.ot_overhaul_batch_b",
    "units.abilities.ot_overhaul_batch_c",
    "units.abilities.ot_overhaul_batch_d",
    "units.abilities.ot_overhaul_batch_e1",
    "units.abilities.ot_overhaul_batch_e2",
    "units.abilities.ot_overhaul_batch_f1",
    "units.abilities.ot_overhaul_batch_f2",
    "units.abilities.ot_overhaul_innates",
    "units.abilities.ot_overhaul_phase4",
    "units.abilities.ot_overhaul_bex",
    "units.abilities.ot_overhaul_druid",
    "units.abilities.ot_overhaul_slot_bake",
    "units.abilities.ot_overhaul_redistributed",
];

function loadServerTimewarpedItems(): void {
    for (let i = 0; i < SERVER_TIMEWARPED_ITEM_MODULES.length; i++) {
        require(SERVER_TIMEWARPED_ITEM_MODULES[i]);
    }
}

function Activate(): void {
    loadServerTimewarpedItems();
    const mod = loadServerGameMode();
    if (mod !== undefined) {
        mod.GameMode.Activate();
    } else {
        emitLoadError(
            "[OUTWORLD_TAVERN][LOAD_ERROR] Activate(): GameMode failed to load — applying fallback 1P rules!",
        );
        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.GOODGUYS, 1);
        GameRules.SetCustomGameTeamMaxPlayers(DotaTeam.BADGUYS, 0);
        GameRules.SetStrategyTime(0);
        GameRules.SetShowcaseTime(0);
    }
}

const env = getfenv(1) as Record<string, unknown>;
env.Precache = Precache;
env.Activate = Activate;

/**
 * Evicts hot-reloadable server modules from `package.loaded` prior to `script_reload`,
 * intentionally keeping `core.unit_state_soa`, `units.ai.iaus_core`, and `units.ai.small_grid_nav`
 * resident so live unit SoA columns and spatial hash buckets persist cleanly across reload.
 */
const RELOAD_EVICT_MODULES: readonly string[] = [
    "GameMode",
    "data.balance_generated",
    "data.ai_cast_specs_generated",
    "data.items_server_generated",
    "data.encounters_generated",
    "data.overhauls_generated",
    "data.cosmetic_vfx_generated",
    "data.ec_passive_pool_generated",
    "data.edict_params_generated",
    "data.commanders_generated",
    "data.omg_catalog",
    "data.omg_pool_generated",
    "data.units_catalog_generated",
    "data.catalog",
    "data.omg_mutation_catalog",
    "data.hero_birth_generated",
    "shared.client_modifier_tuning_generated",
    "shared.client_carrier_modifiers",
    "shared.ability_behavior",
    "shared.equipment_slots",
    "shared.ground_telegraph",
    "shared.ice_blast",
    "shared.innate_vfx_generated",
    "shared.mutator_sources",
    "shared.ability_amounts_generated",
    "shared.ability_projections_generated",
    "shared.number_wire",
    "shared.amount_modifier",
    "shared.health_credit",
    "shared.native_stat",
    "shared.rpg_alloc_shared",
    "shared.rpg_attributes_generated",
    "shared.ability_mutator_pools_generated",
    "shared.item_traits_generated",
    "shared.item_base_values_generated",
    "shared.attr_damage_scaling_generated",
    "shared.attr_damage_scaling_shared",
    "shared.item_potency_specials_generated",
    "shared.item_potency_specials_shared",
    "shared.boss_relics_generated",
    "shared.boss_relics",
    "shared.legacy_relics",
    "shared.omg_mutation_shared",
    "game.game_constants",
    "game.game_host_types",
    "game.tavern_shop_and_court",
    "game.commander_lifecycle",
    "game.combat_round_flow",
    "game.nettable_and_doors",
    "game.selected_effects",
    "modifiers.ot_modifiers",
    "modifiers.ot_client_modifiers",
    "modifiers.ot_core_stat_modifiers",
    "modifiers.ot_boss_recovery",
    "modifiers.ot_encounter_edicts",
    "modifiers.ot_encounter_edicts_a",
    "modifiers.ot_encounter_edicts_b",
    "modifiers.ot_encounter_edicts_c",
    "modifiers.ot_encounter_unit_modifiers",
    "modifiers.ot_omg_modifiers",
    "modifiers.ot_mutator_status_modifiers",
    "modifiers.particle_bindings",
    "items.item_ambient_vfx",
    "items.ot_timewarped_common",
    "items.ot_timewarped_items_a",
    "items.ot_timewarped_items_b",
    "items.ot_timewarped_items_c",
    "items.ot_timewarped_items_d",
    "items.ot_timewarped_items_e",
    "items.ot_timewarped_items_f",
    "items.ot_timewarped_items_g",
    "items.ot_forge_path_items",
    "items.ot_relic_core",
    "items.ot_boss_relics",
    "items.ot_boss_relic_modifiers",
    "items.ot_relic_openers",
    "items.ot_relic_vault",
    "items.ot_relic_outlands",
    "items.ot_relic_crossroads",
    "units.abilities.ability_barrier",
    "units.abilities.ot_olden_innates",
    "units.abilities.ot_curated_innates",
    "units.abilities.ot_overhaul_common",
    "units.abilities.ot_overhaul_batch_a",
    "units.abilities.ot_overhaul_batch_b",
    "units.abilities.ot_overhaul_batch_c",
    "units.abilities.ot_overhaul_batch_d",
    "units.abilities.ot_overhaul_batch_e1",
    "units.abilities.ot_overhaul_batch_e2",
    "units.abilities.ot_overhaul_batch_f1",
    "units.abilities.ot_overhaul_batch_f2",
    "units.abilities.ot_overhaul_innates",
    "units.abilities.ot_overhaul_phase4",
    "units.abilities.ot_overhaul_bex",
    "units.abilities.ot_overhaul_druid",
    "units.abilities.ot_overhaul_slot_bake",
    "units.abilities.ot_overhaul_redistributed",
    "units.abilities.unit_abilities_entry",
    "units.abilities.unit_olden_abilities",
    "units.abilities.unit_ability_runtime",
    "units.abilities.unit_shared_modifiers",
    "units.abilities.unit_mod_hub_statuses",
    "units.abilities.unit_mod_common",
    "units.abilities.unit_mod_auras",
    "units.abilities.unit_mod_passives",
    "units.abilities.unit_mod_states",
    "units.abilities.unit_mod_dots_stacks",
    "ai.auto_ai",
    "units.ai.enemy_item_dispenser",
    "units.ai.unit_dodge_and_reflex",
    "units.ai.unit_item_micro",
    "units.ai.unit_ability_micro",
    "units.ai.unit_kit_drivers",
    "units.ai.round_slots",
    "units.ai.unit_tactical_ai",
    "units.ai.unit_ai_hints",
    "units.data.unit_vfx_rules",
    "units.data.wearable_idle_sequences",
    "core.ability_amounts",
    "core.commander_rpg_stats",
    "core.numeric_text",
    "core.spirit_bear_stats",
    "core.overhead_amount",
    "core.attr_amp_damping_catalog",
    "core.combat_runtime_host",
    "core.entity_lifecycle",
    "core.small_grid_spawner",
    "core.seeded_rng",
    "core.run_random_streams",
    "core.ability_loot",
    "core.bogg_roll",
    "core.commander_aegis",
    "core.commander_build_commit",
    "core.commander_inventory",
    "core.boss_relic_controller",
    "core.skill_bazaar",
    "core.mutator_offers",
    "core.attribute_bonus_ledger",
    "core.body_forge_catalog",
    "core.body_forge_engine",
    "core.fur_army_guard",
    "core.enemy_stat_baker",
    "core.enemy_kill_bounty",
    "core.hero_precache_queue",
    "core.omg_engine",
    "omg.omg_mutator_types",
    "omg.omg_mutator_common",
    "omg.omg_hooks_bridge",
    "omg.omg_arbiter",
    "omg.mutator_topology",
    "omg.mutator_kinematics_conduit",
    "omg.mutator_calculus_zones",
    "omg.mutator_damage_memory",
    "omg.mutator_lines",
    "omg.mutator_reserve",
    "omg.mutator_apex_laws",
    "omg.mutator_olden_laws",
    "core.mirage_duel_spawner",
    "core.enemy_cm_encounter_spawner",
    "core.combat_damage_hub",
    "core.arena_props",
    "core.amon_director",
    "core.inventory_lock",
    "core.nodraw_lease",
    "core.overhaul_hooks_bridge",
    "core.perf_trace",
    "core.valuation_math",
    "core.boss_valuation",
    "core.boss_rotation",
];

function evictReloadableModules(): void {
    const pkg = (globalThis as unknown as { package?: { loaded?: Record<string, unknown> } }).package;
    const loaded = pkg?.loaded;
    if (loaded === undefined) return;
    const live = (globalThis as {
        __otUnitStateSoA?: Partial<typeof import("./core/unit_state_soa").UnitStateSoA>;
    }).__otUnitStateSoA;
    if (
        live &&
        (!live.buildRevision ||
            !live.relicBindings ||
            !live.boggInheritance ||
            !live.attackBridge ||
            !live.lifestealSources ||
            !live.batAdjustSources ||
            !live.healCredits ||
            !live.spiritBears ||
            !live.spiritBearBuilds ||
            !live.slotEntity)
    ) {
        loaded["core.unit_state_soa"] = undefined;
        loaded["core/unit_state_soa"] = undefined;
    }
    for (let i = 0; i < RELOAD_EVICT_MODULES.length; i++) {
        const dotKey = RELOAD_EVICT_MODULES[i];
        loaded[dotKey] = undefined;
        const [slashKey] = string.gsub(dotKey, "%.", "/");
        if (slashKey !== dotKey) {
            loaded[slashKey] = undefined;
        }
    }
}

const g = globalThis as { GameRules?: CDOTAGameRules };
if (g.GameRules !== undefined && g.GameRules.OutworldTavern !== undefined) {
    evictReloadableModules();
    loadServerTimewarpedItems();
    const mod = loadServerGameMode();
    if (mod !== undefined) {
        g.GameRules.OutworldTavern.Reload();
    }
}
