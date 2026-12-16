# Ambient cosmetics on the dressed roster

An equipped item has several independent properties. Its definition chooses an effect family, its style selects a variant, the hero material can select an Arcana level, and the actual wearable model supplies attachment points. The caster and the wearable can both own parts of one particle system.

## How the roster resolves them

1. `scripts/roster/kv_helpers.py` retains style by definition and definition by physical model from `data/units/{commanders,units_bosses,units_creeps}.jsonl`. A hero base can select a style with an empty model field. An ability-effect item can also have an empty field while a different physical item occupies the slot.
2. `scripts/roster/econ_visuals.py` reads `scripts/items/items_game.txt` inside the retail `game/dota/pak01_dir.vpk` once per open archive. It preserves ordered asset modifiers, duplicate blocks, style metadata and `attribute_controlled_attached_particles`. The cached `data/units/_vpk_cache/{econ_vfx,econ_itemdefs,wearable_act_mods}.jsonl` supply candidate models, particle drivers, replacements, color controls and activity names.
3. `scripts/roster/builder.py` keeps an authored material group, then resolves unspecified skins from the item. `visuals.styles[n].skin` controls the wearable. A hero base's `model_skin` controls the rig. The activity list keeps whole-body activities for selected styles and avoids applying gesture-specific tags globally.
4. `scripts/roster/vfx_resolver.py` prefers the equipped mesh for a known definition, including refits. It applies particle replacements per source asset, then resolves preview and Arcana conditions. It emits each selected ambient path once. A fitted item's bare filename can differ from its definition's `model_player`.
5. `scripts/roster/ambient_particles.py` reads `DATA.m_modelInfo.m_keyValueText.particle_cfg_list` on models with indexed particle references and on persona pieces. Particle bindings prefer a VPCF `game` configuration. Otherwise the economy table supplies explicit gameplay points over the catalog or retail preview. The retail attachment table sets the root owner. CP0 supplies it when the table has no owner.
6. `scripts/roster/lua_specs.py` exports the root owner separately from each control point. `src/vscripts/units/unit_dresser.ts` binds the generated wearable slot, then resolves named points on their specified owner before trying another model.

The host disables native wearables. The dresser uses bonemerged props or a [composite rig](WEARABLE_ANIMATIONS.md#reading-a-model). Visibility and transformation changes suspend tracked effects and restore the saved recipe. Commanders and bosses retain their ambient recipes in crowded fights. Lightweight copies and crowded scenes can omit other cosmetics.

## Persistent effects and animation events

A model's dependency list includes attack, run, cast and spawn events. Look for an explicit `particle_cfg_list` to identify persistent model effects. The examples below describe selected loadouts and retail data. A change to the equipped definitions, style or rig can change the result.

| Loadout | Evidence from the compiled model | Result |
|---|---|---|
| CM024 Luna | `luna_attack_ti9`, `luna_attack_ti9_gold` and `luna_attack_raidforged` use different glaive events. | Keep the attack clips out of the persistent recipe for the equipped Blood Moon weapon, Burning Shadow head, Cosmic offhand and mount. |
| CM013 Skywrath Mage, CM060 Chaos Knight, CM082 Anti-Mage | `@skywrath_arcana_run_corkscrew`, `attack_crit_anim` and `basher_cast4_mana_void` carry the run trail, weapon blur and lightning. | Leave these three effects on their animation events. |
| CM098 Earthshaker | `es_arc_spawn`, `@es_arc_run_alt` and `@es_arc_run_alt_slam` reference the spawn, drumbeat and ground effect. The separate `earthshaker_arcana_arm_ambient_v2` uses hand and ring snapshots. | Keep the three event effects out of the ambient recipe. Read the arm driver from its VPCF. |
| EB001/014 Sven, EB006/019 Lifestealer, EB009/022 Oracle | The sword, claw, head and weapon models each declare a persistent system missing from the catalog. These systems are absent from the corresponding body graph's children. | Bind these systems to their wearable owners. Lifestealer has five finger branches. Oracle's weapon binds the orb and seven named cards. |

Model-less ability definitions can supply [spell and summon replacements](ABILITY_COSMETICS.md). Nature's Prophet's treant (14276), Undying's golem (32712) and Lycan's wolf (8996) each have a separate host. The Blood Moon wolf supplies five blade and eye anchors absent on the human. The golem uses model-specific finger snapshots.

## Gameplay controls and fitted pieces

- **CM010 Monkey King, CM065 Shadow Fiend, CM087 Phantom Assassin, CM107 Ancient Apparition and CM118 Arc Warden.** The retail rows add Monkey King's two eye points, Shadow Fiend's CP7 head and Arc Warden's CP3 origin. They specify the left and right ordering of Phantom Assassin's limbs and select Ancient Apparition's hit point.
- **CM021 Juggernaut, CM084 Medusa and CM096 Dazzle.** Their back, armor and miscellaneous pieces have no matching sockets. The child systems use skinned snapshots on the fitted model. Bind their inputs to its origin. Dazzle's separate back has eye names that could otherwise attract the gem glow.
- **CM047 Lifestealer, CM050 Night Stalker and CM122 Faceless Void.** The Diretide costume uses `C_INIT_CreateOnModel` and `C_OP_LockToBone` on the hero. The Black Nihility back owns the six inner and outer wing points. The refitted bracer supplies the right wrist and the Arcana's `attach_hand2` follows `wrist_L`.
- **CM024 Luna, CM026 Pangolier, CM028 Treant Protector, CM030 Batrider, CM049 Necrophos and CM062 Huskar.** The preview asks for eight sockets absent from their equipped models. No corresponding input was found in the selected child graphs. The generator omits CP5, CP2–3, CP10, CP7–8, CP2 and CP7 respectively. It retains the graphs' helmet, barrel, seed, flap, gem and eye points.
- **CM009 Mars.** Molten Bore armor (14429) requests `attach_eye_l_fx` and `attach_eye_r_fx` for CP1 and CP2 of `mars_divine_soldier_head.vpcf`. Both names are absent from the retail armor and hero. `scripts/patch_unit_hitboxes.py` adds them to the armor's `head` bone in both detail meshes. The face and armor share the same head bind frame. Transforming the two eye surfaces of `models/heroes/mars/mars.vmdl` into that frame gave centers of (2.32, 10.31, 4.59) and (2.33, 10.32, −4.47), each inside a visor opening. The two child emitters each add their own local (0, 2, 0) offset. The shield retains its separate glow.

## Cases from retail data

| Loadout | Source detail | Consequence |
|---|---|---|
| CM010 Monkey King | Definition 9050 carries style 1 without a physical model. Its `model_skin` is 2 and its particle is `monkey_king_arcana_water.vpcf`. | Resolve the water effect and matching rig through the base item. Keep the equipped crown and staff. |
| CM020 Hoodwink | Definition 23627 carries style 1 and an empty model while 22220 occupies the weapon slot. | Preserve the selected style for ability replacements. The other bow does not receive a second mesh or another weapon's ambient effect. |
| CM047 Lifestealer | Definition 9215 selects the golden Rage back model at style 1. Its styles declare different whole-body tags, `back` and `rage`. | Use the resting gold back outside Rage. Swap the mesh, activity and light together during Rage. |
| EB030 / EB034 Disruptor | Definition 23655 marks `disruptor_2022_immortal_ambient.vpcf` with `spawn_in_loadout_only=1` and the `_game` system with value 2. | Keep the in-game version. Filtering on the filename alone admits both. |
| CM098 Earthshaker | Definition 7293 separates two-sided effects at level 0 from right-only effects at level 1. Planetfall can reach level 2. | Take the highest declared refit level up to the equipped Arcana level. This keeps the right-only variant for the second Planetfall style. |
| CM115 Tidehunter | Definition 37143 uses hero material 1 for style 2. Style 1 has a different hero model. | Invert the definition's actual material mapping when the base item carries a zero style placeholder. |
| CM122 Faceless Void | Definitions 7816 and 8268 declare both ordinary and refit systems for the same style, distinguished by `required_arcana_level`. | Select the refits on the Arcana. The refit bracer glow and flare use `bracers_of_aeons_refit_fx.vsnap` on CP6. |
| CM125 Razor | Definition 23095 declares nine particle creations for style 1, including several preview-only entries. The weapon skin is 2. The authored rig material is also 2. | Keep the authored material. Choose the visible systems by flags and style. |

## Attachment evidence

The following observations come from retail model `MDAT.m_attachments`, particle `DATA.m_controlPointConfigurations`, `m_Children` and snapshot fields. The paths below are relative to the retail archive. For a compiled model or particle, append `_c`.

- **EB005 and EB018 Lich.** The Dark Carnival driver asks for `attach_eye_r` and `attach_eye_l` on CP8 and CP9. Both the rig and weapon expose `attach_eye_R` and `attach_eye_L`. The shared particle helper tries the exact name first, then the matching side's other spellings. The dresser supplies the resolved name to the engine.
- **CM007 Legion Commander.** `particles/econ/items/legion/legion_weapon_voth_domosh/legion_arcana_sword_ambient.vpcf` already contains both weapon systems as children. The parent effect owns the pair. Both the equipped helmet and shoulder have `attach_gem`, so a matching name alone cannot identify the intended piece.
- **CM014 Sven.** `particles/econ/items/sven/sven_ti7_sword/sven_ti7_sword_ambient.vpcf` reserves CP7 for its blade-edge snapshot. The driver also lists CP7 as a world-origin input without a vector. Binding it to a moving unit could overwrite that input. Vectorless secondary world-origin entries stay untouched. Explicit control vectors and item color overrides still apply.
- **CM029 Windranger.** The Zinogre hero rig and `models/items/windrunner/windrunner_arcana/wr_arcana_weapon.vmdl` both expose `bow_bot`, `bow_mid` and `bow_top`. The bowstring driver requests the wearable. Its named points follow the equipped bow first.
- **CM087 Phantom Assassin.** Retail attachment entry 364 gives `pa_arcana_blade_ambient_b.vpcf` a parent root and `attach_attack2` at CP0. `models/heroes/phantom_assassin/pa_arcana.vmdl` owns the attack and eye anchors. Its paired weapon mesh has no such named attachments.
- **CM089 Templar Assassin.** Definition 514 supplies the default ambient. Focal Resonance, 9318, replaces it with `ta_focal_base_ambient.vpcf` and supplies two wearable effects. `models/heroes/lanaya/lanaya.vmdl` owns the attack, eye and hit points. `models/items/templar_assassin/psi_blades/psi_blades_immortal.vmdl` owns the left and right blade, hand and upper-arm points. All three systems use one recipe to avoid duplicating the default blades.

## Limits

- The dresser follows the equipped items' gameplay states on Sven (God's Strength), Lifestealer (Rage), Troll Warlord (melee stance) and Slardar (Sprint). Those rules apply to the specific Commander equipment. A boss with another outfit keeps that outfit's own bindings.
- The [sandbox gallery](HUD_RENDERING.md#sandbox-review) displays each dressed model at rest. A fitting in the gallery alone cannot establish alignment during a cast, automatic transformation or material change.
- A zero-style, model-less hero base can be ambiguous. A selected rig material takes precedence when it maps to a known style. An explicit nonzero style wins for the particle selection. Authored kits remain unchanged.
- For a non-persona model with an embedded effect, include the model in the reference index or declare the effect through the economy table.
