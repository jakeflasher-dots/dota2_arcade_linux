# Dark Carnival fortress models

The mechanical heart is **Ancient Mainspring Ticker**, item 34471. Valve supplies two animated models. The Stygian Marshes terrain (36257) and the two tower cosmetics (37187 and 37190) are separate items. Selecting the terrain alone leaves the ordinary Ancients and towers in the map.

Use the visual faction to choose assets explicitly. Both garrisons belong to `DotaTeam.BADGUYS`. Give the two hearts identical rules and keep the real target independent of their appearance. The models are available directly from the installed game. Precache the runtime paths below and leave the compiled resources in Dota.

## Placement

The installed `maps/dota_carnival.vpk` uses scale 1.0. These rounded model-space extents at that scale describe the first render mesh. Account for yaw and scale when leaving clearance. Set hull and selection size separately.

| Structure | Runtime model | X | Y | Z |
|---|---|---:|---:|---:|
| Radiant heart | `models/props_carnival/carnival_ancient/mesh/carnival_ancient.vmdl` | −315…315 | −315…315 | 1…487 |
| Dire heart | `models/props_carnival/carnival_ancient/mesh/carnival_ancient_dire.vmdl` | −315…315 | −315…315 | 1…487 |
| Radiant tower | `models/items/world/towers/carnival_tower_radiant/carnival_tower_radiant.vmdl` | −141…115 | −114…114 | 0…447 |
| Dire tower | `models/items/world/towers/carnival_tower_dire/carnvial_tower_dire.vmdl` | −141…115 | −114…114 | 0…447 |
| Radiant melee barracks | `models/props_structures/radiant_melee_barracks001.vmdl` | −245…155 | −216…235 | −6…226 |
| Radiant ranged barracks | `models/props_structures/radiant_ranged_barracks001.vmdl` | −263…181 | −172…166 | −16…333 |
| Dire melee barracks | `models/props_structures/dire_barracks_melee001.vmdl` | −198…262 | −165…152 | −1…258 |
| Dire ranged barracks | `models/props_structures/dire_barracks_ranged001.vmdl` | −139…301 | −174…174 | −41…312 |

Keep the spelling **`carnvial`** in the Dire tower filename. The pair shares a silhouette and uses different body, cog and light materials. The faction barracks and creeps give the two lanes distinct silhouettes. Valve's fort yaws are 345° Radiant and 45° Dire. For barracks, take the heading from the base toward the lane, add 90° for melee and subtract 90° for ranged. East is 0°. Both pairs use these offsets in all three lanes.

## Animation and particles

- **Heart.** `carnival_ancient_idle` loops under `ACT_DOTA_IDLE` (165 frames at 27 fps). Use `particles/events/dark_carnival/ancient/dark_carnival_heart_ancient_ambient.vpcf` for Radiant and `dark_carnival_heart_ancient_ambient_dire.vpcf` in the same directory for Dire. Start one ambient system per living heart. Bind CP0 to its origin and the following control points to the model with `PATTACH_POINT_FOLLOW`. The particle sets colours internally. Destroy and release it on death or stage exit.

| Control point | Attachment | Control point | Attachment |
|---|---|---|---|
| 1 | `attach_window` | 11 | `attach_pipe_back` |
| 2 | `attach_heart_energy` | 12 | `attach_pipe_mid_b` |
| 3 | `attach_root_energy` | 13 | `attach_pipe_front` |

- **Tower.** Point the base down the lane. The `aim` pose keys span −1 to 1 for approximately −180° to 180° relative yaw. Update on attack or target change. The idle loop is `idle_multi_aim` (601 frames at 30 fps). `ACT_DOTA_CUSTOM_TOWER_ATTACK` selects `attack_1_short_multi_aim__normal_range` or `attack_1_short_multi_aim` (long range), both 31 frames at 30 fps. A custom unit may need explicit `ResetSequence` at attack start and a return to idle on finish or cancellation. The main model has no standard attack or death activity.
- **Shot.** Both towers expose `attach_attack1` and `attach_hitloc`. The stock tower definitions use `particles/base_attacks/ranged_tower_good.vpcf` with `Tower.Water` and `particles/base_attacks/ranged_tower_bad.vpcf` with `Tower.Fire`. Both have a reference projectile speed of 750 units/s. The cosmetics suppress the anticipation effect and keep the stock projectile.
- **Barracks.** The four main models are static. Valve pairs them with `particles/radiant_fx/good_barracks_melee001_amb.vpcf`, `particles/radiant_fx/good_barracks_ranged001_amb.vpcf`, `particles/dire_fx/barracks_bad_melee_ambient.vpcf` and `particles/dire_fx/barracks_bad_ranged_ambient.vpcf`. Radiant melee expects CP2 power and CP4 gate. Ranged expects CP2 core, CP3 power, CP4 roof and CP5 gate. Prefix each attachment with `attach_`. The Dire effects use multiple world points. Omit ambient systems if their placement cannot be supplied.

Each destruction effect includes its own animated model. Hide the intact body at the transition and fire the effect once at the saved world origin. For towers and barracks preserve the original facing at CP0 and supply the model tint at CP4, with white as (255, 255, 255). A scaled body may differ in size from the embedded death model.

| Structure | Destruction particle |
|---|---|
| Heart | `particles/events/dark_carnival/dark_carnival_ancient_heart_destruction_{side}.vpcf` |
| Tower | `particles/econ/world/towers/carnival_tower_{side}/carnival_tower_{side}_destruction.vpcf` |
| Radiant melee | `particles/radiant_fx/radiant_melee_barracks001_destruction_a.vpcf` |
| Radiant ranged | `particles/radiant_fx/radiant_ranged_barracks001_destruction.vpcf` |
| Dire melee or ranged | `particles/dire_fx/dire_barracks_{role}001_destruction.vpcf` |

## Reinforcements

Substitute `radiant` or `dire` for `{side}`. The lane model pattern is `models/creeps/lane_creeps/creep_dc_{side}/creep_dc_{side}_{role}.vmdl`. Melee and ranged variants support standard idle, run, attack and death. Siege death uses a separate particle. The following numbers are Valve's unit references for art sizing.

| Role | Radiant / Dire scale | Ranged effect under `particles/base_attacks/` |
|---|---|---|
| `melee` | 0.93 / 0.93 | — |
| `ranged` | 0.88 / 0.93 | `ranged_goodguy.vpcf` / `ranged_badguy.vpcf` |
| `siege` | 0.65 / 0.80 | `ranged_siege_good.vpcf` / `ranged_siege_bad.vpcf` |

All four lair models support idle, run, attack, death and `attach_attack1`. The troll uses `particles/base_attacks/ranged_badguy.vpcf`. The other three fight in melee. The [art catalog](../scripts/stages.py) maps roles to models and [encounters.toml](../data/encounters.toml) sets the lab's scales.

| Lair role | Runtime model | Valve reference scale |
|---|---|---:|
| Wolf | `models/creeps/neutral_creeps/n_creep_worg_small/n_creep_worg_small.vmdl` | 0.90 |
| Troll | `models/creeps/neutral_creeps/n_creep_troll_dark_a/n_creep_troll_dark_a.vmdl` | 0.70 |
| Bear | `models/creeps/neutral_creeps/n_creep_furbolg/n_creep_furbolg_disrupter.vmdl` | 0.95 |
| Centaur | `models/creeps/neutral_creeps/n_creep_centaur_lrg/n_creep_centaur_lrg.vmdl` | 1.00 |

## Evidence and limits

Checked on 16 December 2026 using Source 2 Viewer CLI against the installed `game/dota/pak01_dir.vpk` and `game/dota/maps/dota_carnival.vpk`. The references are `scripts/items/items_game.txt` (items above plus 34429, 34430, 34431, 34448), `scripts/npc/npc_units.txt`, and `maps/dota/entities/default_ents.vents_c`. Model blocks MDAT, ASEQ and ANIM supply bounds, attachments and activity names. Particle DATA includes preview bindings and colour operators. The preview bindings are a guide to manual attachment. Verify firing orientation, animation overrides, tint and death alignment in a live session.
