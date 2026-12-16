# Temporary effects from earlier Tavern skills

[Engineering specification](temporary-stats.md) · [Native abilities](temporary-hero-effects.md) · [Items and relics](temporary-item-effects.md)

**Nine custom effects in Tavern `81d5b79` granted temporary attributes to a caster or its owner, and one more drained a victim.** Tavern removed the nine bonuses in `2b7a4ae` and Timber Chain's drain in `7719279`. Lotus Ascent now runs on **vanilla Dota 2 1× numeric scale** (matching those original units with no divisor framework). Under the finalized [temporary-stats.md](temporary-stats.md) specification, **two** of the nine entries — Skywrath Mage's `Shield of the Scion` (`ot_skywrath_mage_shield_of_the_scion`) and Slark's `Essence Shift` (native 7.42 C++ + 0 Hz Lua non-hero bridge) — are **Implemented**. All other legacy custom attribute bonuses, Timber Chain's drain and the remaining historical combat scripts below stay **Deferred** or **Retired**.

Values below come from Tavern `81d5b79`, the changes in `2b7a4ae` and the later redesigns inherited by Lotus. Live combat verification awaits future authorized Dota 2 testing once combat stages connect.

## Temporary attribute bonuses

The source IDs come from Tavern's `data/balance/ability_overhauls.jsonl` at `81d5b79`, or from the skill itself where there was no catalog entry. A modifier applied to the caster's owner could also be triggered through a proxy. The links show the corresponding Lotus code.

| Source ID | Trigger, benefit and end in Tavern | Current Lotus status and behavior | Implementation notes / deferral risk |
| --- | --- | --- | --- |
| Dark Seer · `dark_seer_quantum_gauntlets` | Vacuum granted +3 INT per eligible enemy in range for 12s. Each batch expired separately. The dispellable buff also enabled 30% cleave. | **Deferred.** `2b7a4ae` kept cleave alone; `0a3c6b9` removed the [custom hook](../src/vscripts/units/abilities/ot_overhaul_batch_a.ts). (Dark Seer's native `dark_seer_aggrandize` innate is separately restored.) | The old 0.25s scan counted eligible targets at cast time. If ever restored, use actual hit records, schedule only the earliest expiry and clear outstanding batches on dispel. |
| Morphling · `morphling_syntropy_tide` | Casting doubled the skill's passive STR and AGI for 5s. An automatic stun cleanse applied the same dispellable bonus for 3s. Refresh replaced the values. | **Deferred.** The active modifier became visual only, then [Changing Tides](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) gained Blade and Guard stances in `60641b4`. | Its learned passive already counts as invested. A temporary copy must stay in `temp_attr_ledger.ts` outside permanent investment, and the old stun scan conflicts with the low-health stance trigger. |
| Meepo · `meepo_pack_ambush` | Each live clone granted STR, AGI and INT to its owner. Each clone's destruction removed one share. The last removed the buff. | **Deferred.** [Pack Ambush](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) snapshots part of the owner's health, damage and armor for the clones. | Returning stats to the owner could amplify later summons unless strictly isolated from clone baselines via `deployBase*`. |
| Outworld Destroyer · `od_astral_singularity` | A hit granted 6/9/12/15 INT for 16s plus half the base, rounded down, per extra major enemy up to four. Each gain also gave 12 mana per INT. Grants expired separately. Victims kept their INT. | **Deferred.** [Gravity Well](../src/vscripts/units/abilities/ot_overhaul_batch_e1.ts) gives mana directly. Shard adds a separate refund. | Reapplying the original gain alongside the current refund would pay twice; expiry lowers max mana. |
| Phantom Lancer · `pl_phantom_rush_dash` | A dash granted +12/20/28/36 AGI and 25% evasion for 6s, even on a miss. Refresh replaced the bonus. A dispel removed both. | **Deferred.** [Lancer Charge](../src/vscripts/units/abilities/ot_overhaul_batch_f1.ts) marks foes and orders nearby lancers to charge. | The old buff preceded summon creation; summon inheritance rules would need explicit isolation before restoring. |
| Soul Harvest · `ot_innate_soul_eater_rite` | Each harvested soul added 1.8–3% primary attribute and the same number of Spell Amp points, up to 20 stacks. Universal heroes gained all three attributes. Death, round reset or removal cleared stacks. | **Deferred.** [Soul Harvest](../src/vscripts/units/abilities/ot_olden_innates.ts) fires bolts on harvest. Attacks, kills and casts drive collection. | The old code polled stats every second. Any future restoration would require frozen `deployBase*` scaling and separate direct Spell Amp tracking. |
| Skywrath Mage · `skywrath_mage_shield_of_the_scion` | The custom damage hook granted one stack per spell hit, two against hero-like targets, at most once per 0.5s. Each gave +2 INT and +1.5 armor. Hits refreshed a dispellable 12s timer, capped at 15 stacks. | **Implemented** as custom `ot_skywrath_mage_shield_of_the_scion` on `innate0` ([ability_overhauls.json](../data/balance/ability_overhauls.json), [ot_overhaul_innates.ts](../src/vscripts/units/abilities/ot_overhaul_innates.ts); `ot_innate_thaumaturgy_weave` removed from Skywrath in [innate_assignments.toml](../data/balance/innate_assignments.toml)). | 0 Hz `ON_TAKEDAMAGE` real-spell hook requires `OmgHooks.bypassDepth === 0`, filters out attacks, items, reflections, HP-loss and secondary `ot_mutator_*`/`ot_mut_helper_*`/`ot_innate_*`/`ot_boss_relic_*`/`ot_relic_*`/`ot_overhaul_proj_router` packets, and respects Break. Dispellable `modifier_ot_oh_scion_shield` grants `+2` temp INT and `+1.5` armor per stack (**no magic shield**; native barrier suppressed in [overhauls.py](../scripts/tavern/overhauls.py)), pushing exact deltas to [temp_attr_ledger.ts](../src/vscripts/core/temp_attr_ledger.ts) with 0 work on refresh at cap. |
| Slark · `slark_essence_shift` | The custom hit handler skipped real hero versus real hero. Eligible hits and Pounce added a timed AGI stack for hero attackers. Creature attackers got attack, attack speed and armor instead. Hits refreshed the timer. Round cleanup or skill removal cleared stacks. | **Implemented** via hybrid architecture: native 7.42 `slark_essence_shift` restored as Slark's birth innate (`ot_innate_execution_mark` retained solely on Bounty Hunter; Void/Pangolier reverted to native 7.42 innates), paired with restored `mod_ot_u_essence_shift_buff` (`120`-stack PvE cap; [unit_mod_hub_statuses.ts](../src/vscripts/units/abilities/unit_mod_hub_statuses.ts), [combat_event_hub.ts](../src/vscripts/units/combat_event_hub.ts)). | Native C++ owns Real Hero vs Real Hero (`+3` AGI / `-1` all stats, tracked at 0 Hz via both `modifier_slark_essence_shift_buff` and `modifier_slark_essence_shift_debuff` in `modifier_ot_temp_attr_watcher`; permanent kill buff blocked at 0 Hz in [commander.ts](../src/vscripts/commander.ts)). `applyUniversalEssenceShiftHit` restores the `attacker.IsRealHero() && target.IsRealHero()` and illusion guards so the 0 Hz Lua bridge runs strictly on non-real-hero Bosses/Elites (`120`-stack PvE cap) with zero double-credit. |
| Axe · `axe_unstoppable_army` | A fallback sampled armor every 0.5s. It granted half of positive armor as rounded STR for 1.5s while the native effect was inactive. Break or native stacks removed it. | **Deferred.** `2b7a4ae` replaced the fallback with flat attack; `aa19945` retired it. [Axe starts with Iron Retaliation](../data/balance/innate_assignments.toml). | Excluded under the strict zero-polling invariant unless every armor source change is natively observable. |

### Enemy-only attribute loss

| Source ID | Legacy effect | Current Lotus status and risk |
| --- | --- | --- |
| Timbersaw · `shredder_lifeline` | At latch and arrival, a Whirling Death pulse applied 40% of the linked skill's stat loss to eligible real heroes. It used the base primary stat, or the average of all three for Universal heroes. Stacks shared a dispellable duration. Other eligible targets took bonus damage. | **Deferred.** [Timber Chain](../src/vscripts/units/abilities/ot_overhaul_batch_a.ts) grants barriers and Reactive Armor stacks and stuns on impact. Under the finalized `clampNegativeToZero = true` rule, any future victim drain would reduce ordinary stats only and stay outside permanent investment. |

## Other temporary combat bonuses

These are separate scripts from the same historical comparison. A shared Dota spell name can hide two implementations. For example, a custom field from Tempest Simulacrum granted attack speed and evasion through its own modifier on a timer. Changing the native Magnetic Field values would leave that script absent.

The tables follow the original source files. All entries in this section remain **Deferred** or **Retired** in Lotus Ascent. **Retired** means Lotus has no equivalent custom bonus for that source; a surviving native skill or an unrelated spell with a similar name may still exist. Current designs are in the [Lotus skill catalog](../data/balance/ability_overhauls.json) and [innate assignments](../data/balance/innate_assignments.toml).

### Single casts and attack sequences

| Historical source | What started and ended the bonus | Current disposition and restoration risk |
| --- | --- | --- |
| [A](../src/vscripts/units/abilities/ot_overhaul_batch_a.ts) · `shredder_lifeline` | Latching an ally granted temporary Reactive Armor and regeneration. Refresh kept the larger stack count. | Chain hits now grant the caster barriers and learned Reactive Armor stacks. Duplicating the grant would also affect Spiked Plating. |
| `windrunner_fairwind_twine` | Shackled targets determined temporary outgoing damage. A stronger pending bonus survived a weaker refresh. | Retired. One cast can count several targets. Do not grant the entire bonus on each hit. |
| `windrunner_bladed_fletching` | Windrun shared evasion and move speed with nearby allies while its aura lasted. | A dodge now triggers a counterattack. Group evasion would change how often counters fire. |
| `techies_spare_coil` | A charged ally gained move speed until the discharge. | Retired. The later Arc Warden pylon uses a different owner and placement rule. |
| `cm_frigid_wand` | Toggling on raised both Spell Amp and mana cost until toggled off. | Retired. Restoring just one side changes the trade. Keep the two effects on one lifecycle. |
| `sven_frost_warcry` | Warcry granted damage reduction against attacks and HP regeneration for its modified duration. | Guard charges block hits and kills restore charges. A second shield would overlap the block. |
| [B](../src/vscripts/units/abilities/ot_overhaul_batch_b.ts) · `axe_bloodstained_banner` | The taunt aura granted armor. New victims added armor and extended the aura. | Additional victims still extend taunt. Counting a taunted foe twice would inflate armor and any conversion. |
| `troll_psychedelic_salts` | A controllable Battle Trance granted attack speed, move speed and status resistance until the kill-extended trance ended. | Control, slow resistance, lifesteal and survival remain. The old broad resistance would also shorten other disables. |
| `kunkka_ironsail_cutlass` | Cleave hits stacked temporary move speed and attack damage. | Retired. Each extra target could multiply the benefit from a single attack. |
| [C](../src/vscripts/units/abilities/ot_overhaul_batch_c.ts) · `largo_stomp_metronome` | Successive beats stacked armor, attack speed and Spell Amp on nearby allies. Short refreshes ended with the song or departure. | Retired. Each beat would need a bounded recipient set. |
| `marci_spring_boots` | Rebound could grant an accelerated Unleash flurry ending on the last hit or timeout. | Landing now grants empowered hits. Restoring flurry speed would compress the interval before the finishing slam. |

### Summons, movement and shared buffs

| Historical source | What started and ended the bonus | Current disposition and restoration risk |
| --- | --- | --- |
| [D](../src/vscripts/units/abilities/ot_overhaul_batch_d.ts) · `underlord_abyssal_breach` | The rift repeatedly granted brief speed and damage reduction to allies in range. | The gate supports a teleport and damaging waves. Closing it early must end any future aura. |
| `lifestealer_parasitic_frenzy` | The leap granted HP regeneration, attack speed and status resistance while the shell lasted. | Healing now feeds the burst. Extra regeneration could increase both survival and damage. |
| `furion_oldgrowth_step` | Teleport granted attack damage for the barrier window. | A limited number of attacks now bounce. A flat bonus would also increase the copied attacks. |
| `tinker_clockwork_overdrive` | Overdrive granted direct Spell Amp for the shield window. | Retired. Current Eureka separately enhances a spell after Rearm. Define whether triggered spells could inherit the boost. |
| `wisp_astral_bond` | Tether and its pulses granted move speed and damage reduction to linked allies. | Linked speed and healing remain. Adding protection would interact with shared healing and link cleanup. |
| `wisp_starfall_descent` | Landing healed allies and granted temporary attack speed. | Relocation now heals on return. A buff would need an explicit start on arrival or return. |
| `rubick_grand_mimicry` | Mimicry granted temporary Spell Amp and shared a fraction with nearby allies. | Rubick lowers enemy magic resistance and copies an effect. Restoring both would amplify the echo bolts twice through different sources. |
| `enchantress_sylvan_glade` | Glade granted allies attack speed and armor for the debuff's duration. Dryads kept theirs for their lifetime. | Range and distance damage now reward focus fire. Separate summon lifetime from the caster's buff. |
| `kez_auto_stance_weaver` | Completing an attack sequence granted short attack speed. | Stance changes now empower an attack or guard a hit. Bonus speed would accelerate the next sequence. |
| [E1](../src/vscripts/units/abilities/ot_overhaul_batch_e1.ts) · `lc_gladiators_unite` | The arena refreshed armor, lifesteal and kill-based attack damage for allies and magic resistance for Legion. These buffs faded outside the arena. | Challenges now award barriers, healing and cleave. Arena kills must remain separate from any lasting victories. |
| `mirana_solar_flare` | Nearby allies gained attack speed, attack damage, movement and evasion for the flare. | Projectile dodge, a barrier and enemy marks replace the team buff. Group evasion would overlap the new defense. |
| `dazzle_destiny_wave` | Rain pulses briefly amplified healing and regeneration on allies in range. | Unused bounces now hit enemies and heal Dazzle. A repeated hit must not compound the amplification. |
| `dazzle_false_promise_grave` | Grave granted armor and healing amplification for the protection window. | Retired. Reapplying it alongside a native healing bonus could double scale low-health recovery. |
| `wyvern_diamondize_carapace` | Physical protection lasted through the ice. Expiry granted 60% more base damage for 6s. | A barrier protects the ally. The timed attack increase returned as a **Shard** effect with a different damage property. A second expiry grant would overlap it. |
| `wyvern_rimebound_curse` | Curse pulses repeatedly sped up allied attackers near the victim. | Haste now affects enemies forced to attack the victim. Preserve the team distinction. |
| `od_astral_singularity` | Casting granted phased movement and move speed for 4s. | The surge now requires Shard. A baseline copy would bypass the upgrade. |
| `pugna_nether_veil` | Nearby allies gained speed for the curse window. | The current curse targets enemies. Reintroducing an ally search adds work per cast. |
| `void_time_manipulation` | Each enemy caught gave move and attack speed for the field duration, up to five shares. | Retired. Count distinct targets once, independent of damage pulses. |
| `void_time_zone` | The field refreshed ally attack speed, movement and cooldown recovery while occupied. | Retired. Cooldown changes need a defined cadence and exit rule. |
| `tb_soul_sever` | A dispellable caster buff reduced incoming damage during the contract. | The new contract heals and retaliates. Mitigation changes the damage available for retaliation. |
| [E2](../src/vscripts/units/abilities/ot_overhaul_batch_e2.ts) · `phoenix_solar_rebirth` | The corona protected Phoenix and a nearby ally for its duration. | A breakable barrier now determines success. Extra reduction changes which outcome occurs. |
| `windrunner_whirlwind_gale` | The caster moved faster during the volley. | Retired. A replacement needs a clear cancellation point. |
| `brood_silken_snare` | Web pulses gave nearby allies short movement and regeneration bonuses. | Webs grant free movement, turning and slow resistance. Overlaps need a single owner per bonus. |
| `brood_spotlight_hunger` | Hunger granted evasion, speed and magic resistance until the linked effect ended. | Bites now refill a barrier and heal spiderlings. Restoring all three would protect that same barrier. |

### Fields, transformations and active defenses

| Historical source | What started and ended the bonus | Current disposition and restoration risk |
| --- | --- | --- |
| [F1](../src/vscripts/units/abilities/ot_overhaul_batch_f1.ts) · `arc_tempest_simulacrum` | A field refreshed allied attack speed and evasion every 0.4s for 0.75s. | The twin's field grants a barrier. Overlapping twins must not create duplicate auras. |
| `brew_elemental_triad` | Summoning the quartet granted armor and damage reduction for the split. | The caster already stays active. Decide whether protection ends at expiry or when all spirits die. |
| `et_astral_sweep` | The spirit's return granted timed attack and armor from 1–12 hits, plus speed, magic and status resistance. | Hits now scale a barrier. Reusing the hit count could compound protection. |
| `mk_untethered_ring` | Each soldier wave briefly refreshed armor on allies in the ring. | Soldiers continue when the owner leaves. A future aura must track recipients independently. |
| `puck_fae_phase` | Phase granted speed and evasion for its duration. | Speed remains and Puck is invulnerable. Evasion during that window would be redundant. |
| `bloodseeker_blood_mist_scepter` | Active mist amplified healing until toggled off. | The new mist triggers automatically and excess healing creates a barrier. Additional healing would feed the barrier. |
| [F2](../src/vscripts/units/abilities/ot_overhaul_batch_f2.ts) · `kunkka_sea_legs` | The caster and nearby allies gained speed and armor through the wake. | Torrent and wave pulses remain. Do not grant the original cast bonus on every pulse. |
| `bane_waking_nightmare` | Attacking an afflicted unit granted the attacker 2.2s of attack speed. | Damage can now break sleep. Increasing attack speed would shorten control. |
| `dw_pixie_twilight` | Twilight granted range and evasion while active. | Damage reduction and a charged shot now define the window. More range changes release distance. |
| `riki_smoke_fan` | The dagger fan granted temporary evasion to the owner. | Standalone entry retired. A related ability must not trigger the fan multiple times per cast. |
| `bh_shadowblade_slash` | A temporary veil gave the caster and nearby allies move speed and damage reduction. | The current cloak protects its owner and sets up a leap. Restoring the group modifier could double the owner's protection. |
| `nyx_vendetta_impale` | Vendetta granted damage reduction plus percentage HP and mana regeneration during the debuff window. | Burrowing, Break and a kill refund replace that package. Regeneration would change the cost of chaining kills. |
| `clinkz_skeleton_volley` | A volley granted the caster 5s of move speed. | The volley summons archers. Keep any caster buff independent of archer lifetime. |
| `slark_depth_shroud` | Shroud granted allies regeneration, speed and evasion for its duration. | Shadow Dance uses targeted deflection, healing and cooldown refunds. Parallel avoidance rolls could interfere with deflection triggers. |
| `invoker_polar_tempest` | The caster moved faster during the ice storm. | Retired. Its former cross-hero assignment needs a new owner. |
| `pa_fan_of_knives_veil` | The fan granted temporary evasion and move speed. | Blur now spends charges to block and counter. Evasion could prevent charge consumption. |
| `doom_infernal_feast` | Devour granted timed armor, HP regeneration and magic resistance. | The next attack now spends a stored soul. Avoid extending the defensive timer whenever another soul is banked. |
| `clinkz_soul_pact` | Consuming the target granted temporary maximum HP and attack damage. | Healing and archers now replace those bonuses. Define current HP behavior when extra maximum HP expires. |
| `ns_umbral_feast` | A bite granted temporary attack speed. | Night bites now include extra strikes and healing. Distinguish the scripted strikes from ordinary attacks. |

### Innates and conditional effects

| Historical source | What started and ended the bonus | Current disposition and restoration risk |
| --- | --- | --- |
| [Old innates](../src/vscripts/units/abilities/ot_olden_innates.ts) · `ot_innate_forging_perfection` | Newly detected or mirrored buffs built up to 18 armor, base attack and Spell Amp stacks. Reset or removal cleared them. | Retired. The old implementation repeatedly scanned modifiers. Mirroring another buff also risks recursive triggers. |
| `ot_innate_thaumaturgy_weave` | Casting a different spell within 4.5s added a 1.2s Spell Amp surge. The second cast could start and refresh it. | The mana refund and cooldown reduction remain. Define whether interrupted casts or delayed projectiles can benefit. |
| [Innates](../src/vscripts/units/abilities/ot_overhaul_innates.ts) · `arc_warden_rune_surge` | Combat entry and a cast threshold granted timed attack damage, attack speed and Spell Amp. | Retired. Exclude echoed and duplicated casts from the counter. |
| `marci_sidekick_supply` | Recurring combat drops gave nearby allies short attack speed buffs. | Retired. A repeating drop requires explicit combat start and stop ownership. |
| `underlord_invading_banner` | Each fight opened with temporary speed and damage reduction. | Retired. A late spawn or reconnect must not trigger a second grant. |
| `lion_hellfire_surge` | Kills and nearby major enemy deaths granted temporary Spell Amp. | Retired. Deduplicate a single death seen by both owner and summon. |
| `ns_umbral_eclipse` | During combat night, repeated refreshes yielded 2s of move speed, attack speed and damage amplification. | Combat night remains. Rend and kill refunds replace the old bonus. Avoid a heartbeat solely to maintain the buff. |
| `dawnbreaker_solar_pulse` | Periodic healing pulses gave allies a timed critical chance. | Retired. The current Solar Pulse innate is a separate effect. Reusing its name could mislead players. |
| `slardar_abyssal_puddle` | Combat entry and Crush granted temporary speed, armor and regeneration. The old controller renewed missing puddles. | New pools apply Soaked and collapse. Entry, exit and overlap need explicit handling. |
| `cm_mobile_blizzard` | Casting the mobile storm granted armor and speed for its duration. | Retired. The old non-channeling duration cannot be assumed for another version. |
| `warlock_autonomous_upheaval` | Zone pulses granted brief attack speed to allies inside. | Retired. Define whether summoned imps benefit and when the grant ends. |
| `rubick_grand_curiosity` | Casts and eligible nearby deaths stacked Spell Amp and area for 45s or until round reset. | Retired. Changing area during a spell could change subsequent pulses or targets. |
| `storm_galvanized_core` | Major spell hits and nearby deaths stacked Spell Amp and mana regeneration for 45s or until round reset. | Retired. The old team counter and per-attacker cooldown need independent reset paths. |
| `brew_oyo_draught` | Damage or low HP triggered timed status resistance, movement and HP regeneration with a cooldown. | Retired. Healing or repeated threshold crossings must not bypass the cooldown. |
| `pb_primal_uproar` | Damage built temporary attack and armor stacks for 12s or until round reset. | Stacks now power the roar, healing and barrier. A simultaneous buff needs a rule on consumption. |
| `venge_wrath_retribution` | Low health triggered a timed outgoing damage bonus and counterattack with a cooldown. | Retired. Avoid recursive counter damage and repeated triggers below the threshold. |
| `kunkka_admirals_rum` | Below half health, gain damage reduction and speed for 6s on a 12s cooldown. | Custom fallback retired. Recheck native coverage before adding another source. |
| `weaver_threads_of_fate` | Spell hits added attack and Spell Amp stacks up to eight, with an 8s dispellable timer. | Custom stacks retired. Secondary hits could inflate the stack count. |
| `pugna_oblivion_savant` | Eligible casts added two Spell Amp points each up to 15 stacks. Leaving combat cleared the stacks. | Custom stacks retired. Keep this round counter separate from permanent Spell Amp. |
| `mars_dauntless` | Outnumbered within 850 units, gain HP regeneration until the counts change. | Custom fallback retired. The old controller repeatedly queried both teams around the hero. |
| [Canopy](../src/vscripts/units/abilities/ot_overhaul_phase4.ts) · `modifier_ot_phase4_canopy_innates` | Treant gained speed and regen amplification under cover conditions. Hoodwink gained evasion away from trees. Furion gained base damage for missing tree stacks. The controller sampled every 0.5s, clearing on Break or death. | The remaining hook serves Whirling Death. Restoring the three terrain checks would require tree and summon queries and careful exclusion of native stacks. |

## Reading the old code

At `81d5b79`, look under `addons/outworld_tavern/src/vscripts/units/abilities/`. The following symbols identify the removed behavior even where later code kept the same spell ID.

| File | Modifier or entry point |
| --- | --- |
| `ot_overhaul_batch_a.ts` | `modifier_ot_overhaul_quantum_gauntlets_buff`, `applyWhirlingRigStatLossOrBonusDmg` |
| `ot_overhaul_batch_d.ts` | `modifier_ot_oh_morph_syntropy_active`, `modifier_ot_oh_meepo_geomancy_pack`, `syncAnchorGeomancy` |
| `ot_overhaul_batch_e1.ts` and `ot_overhaul_batch_f1.ts` | `modifier_ot_oh_od_int_steal`, `modifier_ot_oh_pl_rush_agility` |
| `ot_olden_innates.ts` | `modifier_ot_innate_soul_eater_stacks`. Original ranks are in `scripts/tavern/kv_abilities.py`. |
| `ot_overhaul_innates.ts` | `modifier_ot_oh_scion_shield`, `modifier_ot_oh_axe_army_str` |
| `unit_mod_hub_statuses.ts` and `../combat_event_hub.ts` | `mod_ot_u_essence_shift_buff`, `applyUniversalEssenceShiftHit` |

## Scope and performance

All temporary modifiers stay outside the permanent [attribute ledger](../src/vscripts/core/attribute_bonus_ledger.ts) and [build commit](../src/vscripts/core/commander_build_commit.ts). Participating temporary attribute deltas route through [temp_attr_ledger.ts](../src/vscripts/core/temp_attr_ledger.ts) (`UnitStateSoA.combatRevision` + conditional `modifier_ot_temp_attr_scaling`) under strict zero live-stats polling, never leaking into permanent baselines in [spirit_bear_stats.ts](../src/vscripts/core/spirit_bear_stats.ts), [ot_overhaul_bex.ts](../src/vscripts/units/abilities/ot_overhaul_bex.ts) or [omg_arbiter.ts](../src/vscripts/omg/omg_arbiter.ts).

Implemented modifiers use native expiry or a single earliest-deadline timer (`mod_ot_u_glaives_int_buff`), perform zero ledger writes on refresh at cap, and release all sources on purge, death, skill swap (`omg_engine.ts`) and round teardown. The inventory review and native suppression catalog are tracked separately in [temporary-item-effects.md](temporary-item-effects.md) and [temporary-hero-effects.md](temporary-hero-effects.md). Permanent progression, learned passive attributes, talents, proxy stat mirroring and permanent kill rewards stay outside temporary stats.
