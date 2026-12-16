import { readAbilityManaCost } from "../../core/ability_amounts";
import { UnitAmountModifier, queueAmountRefresh, releaseAmount } from "../../shared/amount_modifier";
import { packNumbers, unpackNumbers } from "../../shared/number_wire";
import { getSafeBehaviorBits } from "../../shared/ability_behavior";
/**
 * `@both` (Server + Client Modifier VM; `0` server-only top-level imports, `0` `try-finally`, `0` monkey-patches)
 * Hero Ability Overhaul & Runtime Suite for `Bex and Bogg Shuggoth` (`npc_dota_hero_bex`, `CM138`):
 *  - Component A: Universal Madness Creature Bridge (`modifier_ot_bex_madness_bridge`, `modifier_ot_bex_madness_tracker`, `modifier_ot_bex_madness_debuff`)
 *  - Component B: Permanent Non-Channeling Radial `ot_bex_shriek` + `modifier_ot_bex_shriek_radial`
 *  - Component C: Spell-Mirroring `Bogg Shuggoth` Ultimate `ot_bex_howling_mass` + `modifier_ot_bex_bogg_clone` (`0` Engorge)
 */

import {
    BaseAbility,
    BaseModifier,
    registerAbility,
    registerModifier,
} from "../../lib/dota_ts_adapter";
import { OverhaulHooks } from "../../core/overhaul_hooks_bridge";
import { UnitStateSoA, type BoggInheritance, type BoggRoll } from "../../core/unit_state_soa";
import { ACTIVE_ITEM_SLOTS } from "../../shared/equipment_slots";
import { ITEM_BASE_VALUES } from "../../shared/item_base_values_generated";
import * as Tw from "../../items/ot_timewarped_common";
import * as Oh from "./ot_overhaul_common";
import { applyHeroAbilityCastEffects } from "./ot_overhaul_innates";
import { setPfxControlEntHitloc } from "../../modifiers/particle_bindings";
import { summonModel } from "../../data/cosmetic_vfx_generated";

const MOD_FILE = "units/abilities/ot_overhaul_bex.lua";

const FFI = {
    createUnit(
        this: void,
        unitName: string,
        pos: Vector,
        owner: CDOTA_BaseNPC,
        team: DotaTeam,
    ): CDOTA_BaseNPC | undefined {
        return CreateUnitByName(unitName, pos, true, owner, owner, team);
    },
    invokeLuaSpellStart(this: void, ab: CDOTABaseAbility): void {
        const luaAb = ab as CDOTA_Ability_Lua;
        if (typeof luaAb.OnSpellStart === "function") {
            luaAb.OnSpellStart();
        }
    },
};

function boggValue(key: string, ab?: CDOTABaseAbility): number {
    return Oh.getOverhaulVal(ab, "bex_bogg_clone_summon", key);
}

function boggVisual(unit: CDOTA_BaseNPC): BoggRoll | undefined {
    const idx = Oh.entIdxOf(unit);
    const roll = UnitStateSoA.boggRoll[idx];
    return roll?.body === unit && !roll.nativeAppearance && !roll.prop.IsNull() &&
        (UnitStateSoA.noDrawMask[idx] ?? 0) === 0 ? roll : undefined;
}

interface PermanentProvider extends CDOTA_Buff {
    permanentSpellAmp?(): number;
    GetModifierSpellAmplify_Percentage?(): number;
    GetModifierAoEBonusConstantStacking?(): number;
}

interface PendingMirror {
    source: CDOTABaseAbility;
    rank: number;
    waitingOn?: CDOTABaseAbility;
    dispatched?: boolean;
    target?: CDOTA_BaseNPC;
    point?: Vector;
    vector?: Vector;
    epoch: number;
    until: number;
}

interface BexPersistentState {
    activeBridgeEnts: Record<number, true | undefined>;
    activeBridgeCount: number;
    activeBoggsByOwnerIdx: Record<number, CDOTA_BaseNPC[] | undefined>;
    boggOwnerByCloneIdx: Record<number, CDOTA_BaseNPC | undefined>;
    spellMadnessIcdByKey: Record<number, number | undefined>;
}

const gBex = globalThis as unknown as { __otBexPersistentState?: BexPersistentState };
const BEX_STATE: BexPersistentState = (gBex.__otBexPersistentState ??= {
    activeBridgeEnts: {},
    activeBridgeCount: 0,
    activeBoggsByOwnerIdx: {},
    boggOwnerByCloneIdx: {},
    spellMadnessIcdByKey: {},
});

const BEX = {
    // Verified `pak01_dir.vpk` Bex summon models so `kv_units.py` auto-precaches every rig on `npc_ot_omg_vfx_carrier`:
    summonModels: [
        "models/heroes/bex/bex_ultimate.vmdl",
        "models/heroes/bex/bloblet_01.vmdl",
        "models/heroes/bex/bloblet_small_01.vmdl",
        "models/heroes/bex/bex_tentacle.vmdl",
    ] as readonly string[],
    summonUnitNames: {
        npc_ot_bex_bogg_shuggoth: true,
        npc_dota_bex_cosmic_horror: true,
        npc_dota_bex_cosmic_horror_lesser: true,
        npc_dota_bex_tendril: true,
    } as Readonly<Record<string, true | undefined>>,
    mirrorExcludedAbilities: {
        ot_bex_howling_mass: true,
        bex_howling_mass: true,
        ot_lone_druid_spirit_bear: true,
        lone_druid_spirit_bear: true,
        bex_shriek_stop: true,
        bex_engorge: true,
        kez_switch_weapons: true,
        troll_warlord_switch_stance: true,
        invoker_invoke: true,
        rubick_spell_steal: true,
        hoodwink_sharpshooter_release: true,
        alchemist_unstable_concoction_throw: true,
        kunkka_return: true,
        puck_ethereal_jaunt: true,
        ember_spirit_activate_fire_remnant: true,
        dawnbreaker_converge: true,
        shredder_return_chakram: true,
        shredder_return_chakram_2: true,
        elder_titan_return_spirit: true,
        pangolier_rollup_stop: true,
        nyx_assassin_unburrow: true,
        rattletrap_jetpack_toggle: true,
        techies_reactive_tazer_stop: true,
        snapfire_spit_creep: true,
        centaur_mount: true,
    } as Readonly<Record<string, true | undefined>>,
    madnessDebuffFuncs: undefined as ModifierFunction[] | undefined,
    madnessDebuffStates: undefined as Partial<Record<ModifierState, boolean>> | undefined,
    shriekFuncs: undefined as ModifierFunction[] | undefined,
    boggCloneFuncs: undefined as ModifierFunction[] | undefined,
};

interface MadnessTrackerMod extends CDOTA_Buff {
    addMadness(amount: number, owner: CDOTA_BaseNPC, madAb: CDOTABaseAbility | undefined, deferDamage: boolean): void;
}

interface BoggCloneModApi extends CDOTA_Buff {
    inherit(next: BoggInheritance, initial: boolean): void;
}

const Int = {
    sv(ab: CDOTABaseAbility | undefined, key: string, fb: number): number {
        if (ab === undefined || ab.IsNull()) return fb;
        const v = ab.GetSpecialValueFor(key);
        return typeof v === "number" && v > 0 ? v : fb;
    },

    val(ab: CDOTABaseAbility | undefined, overhaulId: string, key: string, fb: number): number {
        const v = Oh.getOverhaulVal(ab, overhaulId, key);
        if (v !== 0 || Oh.hasOverhaulValKey(overhaulId, key)) return v;
        return fb;
    },

    fxOwner(u: CDOTA_BaseNPC | undefined): CDOTA_BaseNPC | undefined {
        if (u === undefined || u.IsNull()) return undefined;
        return Oh.resolveIllusionOwnerHero(u) ?? u;
    },

    recomputeActiveBridgeCount(): void {
        let n = 0;
        for (const [k, v] of pairs(BEX_STATE.activeBridgeEnts)) {
            if (v === true) {
                const ent = EntIndexToHScript(k as EntityIndex) as CDOTA_BaseNPC | undefined;
                if (ent !== undefined && !ent.IsNull() && ent.HasModifier("modifier_ot_bex_madness_bridge")) {
                    n += 1;
                } else {
                    BEX_STATE.activeBridgeEnts[k] = undefined;
                }
            }
        }
        BEX_STATE.activeBridgeCount = n;
        Oh.setOverhaulDamageHookActive("bex_madness_summon_bridge", n > 0);
    },

    needsLuaMadnessFallback(
        effMadAb: CDOTABaseAbility | undefined,
        victim: CDOTA_BaseNPC,
    ): boolean {
        if (!victim.IsRealHero()) return true;
        if (victim.GetUnitName() === "npc_dota_hero_bex") return true;
        return (
            effMadAb === undefined ||
            effMadAb.IsNull() ||
            effMadAb.GetLevel() <= 0 ||
            !effMadAb.IsActivated()
        );
    },

    isMadnessBossTarget(victim: CDOTA_BaseNPC): boolean {
        if (Oh.isBossUnit(victim) || Oh.isTrainingDummyUnit(victim)) return true;
        const nm = victim.GetUnitName();
        if (nm.indexOf("npc_ot_u_eb") === 0) return true;
        return typeof victim.IsDebuffImmune === "function" && victim.IsDebuffImmune();
    },

    resolveBexSummonOwner(u: CDOTA_BaseNPC): CDOTA_BaseNPC {
        const idx = Oh.entIdxOf(u);
        if (idx >= 0) {
            const boggOwner = BEX_STATE.boggOwnerByCloneIdx[idx];
            if (boggOwner !== undefined && !boggOwner.IsNull()) {
                return boggOwner;
            }
        }
        const soaOwner = Tw.getUnitSummonOwner(u);
        if (soaOwner !== undefined && !soaOwner.IsNull() && soaOwner !== u) {
            const oIdx = Oh.entIdxOf(soaOwner);
            if (oIdx >= 0 && BEX_STATE.boggOwnerByCloneIdx[oIdx] !== undefined) {
                const root = BEX_STATE.boggOwnerByCloneIdx[oIdx];
                if (root !== undefined && !root.IsNull()) return root;
            }
            return Oh.unwrapProxyOnly(soaOwner);
        }
        const rawOwner = u.GetOwnerEntity() as CDOTA_BaseNPC | undefined;
        if (rawOwner !== undefined && !rawOwner.IsNull() && rawOwner !== u) {
            const rIdx = Oh.entIdxOf(rawOwner);
            if (rIdx >= 0 && BEX_STATE.boggOwnerByCloneIdx[rIdx] !== undefined) {
                const root = BEX_STATE.boggOwnerByCloneIdx[rIdx];
                if (root !== undefined && !root.IsNull()) return root;
            }
            return Oh.unwrapProxyOnly(rawOwner);
        }
        if (u.GetTeamNumber() === DotaTeam.GOODGUYS) {
            const cmd = Oh.getLiveMainCommander();
            if (cmd !== undefined && !cmd.IsNull()) return cmd;
        }
        return u;
    },

    findNearestMadAlly(victim: CDOTA_BaseNPC, radius: number): CDOTA_BaseNPC | undefined {
        if (!Tw.IS_SRV || victim.IsNull()) return undefined;
        const vPos = victim.GetAbsOrigin();
        const team = victim.GetTeamNumber();
        const raw = FindUnitsInRadius(
            team,
            vPos,
            undefined,
            radius,
            UnitTargetTeam.FRIENDLY,
            UnitTargetType.HERO + UnitTargetType.BASIC,
            UnitTargetFlags.NONE,
            FindOrder.CLOSEST,
            false,
        );
        for (let i = 0; i < raw.length; i++) {
            const cand = raw[i];
            if (
                cand === undefined ||
                cand === victim ||
                cand.IsNull() ||
                !cand.IsAlive() ||
                cand.IsInvulnerable() ||
                cand.IsOutOfGame() ||
                cand.IsBuilding() ||
                cand.IsOther() ||
                cand.IsAttackImmune() ||
                Oh.isUnitDefeatedOrDead(cand)
            ) {
                continue;
            }
            return cand;
        }
        return undefined;
    },

    triggerBossOverload(
        owner: CDOTA_BaseNPC,
        victim: CDOTA_BaseNPC,
        madAb: CDOTABaseAbility | undefined,
        bossDmg: number,
        deferDamage: boolean,
    ): void {
        if (!Tw.IS_SRV || owner.IsNull() || victim.IsNull() || !victim.IsAlive()) return;
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound("Hero_Bex.Madness.Trigger", victim, 0.15, 2);
        }
        const vPos = victim.GetAbsOrigin();
        const fxOwn = Int.fxOwner(owner);
        Oh.burstFx({
            path: "particles/econ/events/fall_2022/deny/deny_fall2022_bubble_warp.vpcf",
            ent: victim,
            pos: vPos,
            extraPosCps: [9],
            owner: fxOwn,
        });
        const effBossDmg = bossDmg > 0 ? bossDmg : Oh.getOverhaulVal(madAb, "bex_madness_all_foes", "boss_overload_damage");
        Oh.burstFx({
            path: "particles/econ/events/fall_2022/mekanism/mekanism_crystals_fall2022.vpcf",
            pos: vPos,
            owner: fxOwn,
        });

        if (effBossDmg <= 0) return;
        if (deferDamage) {
            Oh.scheduleOverhaulTimer(0.01, () => {
                if (!owner.IsNull() && !victim.IsNull() && victim.IsAlive()) {
                    Oh.dealOverhaulSpellDamage(owner, victim, madAb, effBossDmg, DamageTypes.MAGICAL);
                }
                return undefined;
            });
        } else {
            Oh.dealOverhaulSpellDamage(owner, victim, madAb, effBossDmg, DamageTypes.MAGICAL);
        }
    },

    applyCreatureMadness(
        owner: CDOTA_BaseNPC | undefined,
        victim: CDOTA_BaseNPC | undefined,
        madAb: CDOTABaseAbility | undefined,
        amount: number,
        deferDamage: boolean,
        resolved = false,
        forceLua = false,
    ): void {
        if (
            !Tw.IS_SRV ||
            amount <= 0 ||
            owner === undefined ||
            owner.IsNull() ||
            victim === undefined ||
            victim.IsNull() ||
            !victim.IsAlive() ||
            victim.IsInvulnerable() ||
            victim.IsOutOfGame() ||
            victim.IsBuilding() ||
            victim.IsOther() ||
            Oh.isUnitDefeatedOrDead(victim)
        ) {
            return;
        }
        if (owner.GetTeamNumber() === victim.GetTeamNumber()) return;
        const effMadAb = resolved ? madAb : madAb !== undefined && !madAb.IsNull() ? madAb : owner.FindAbilityByName("bex_madness");
        // Native C++ `bex_madness` handles non-Bex real heroes for native abilities only;
        // custom Lua Bex spells pass `forceLua = true` so real enemy heroes also receive Madness.
        if (!forceLua && !Int.needsLuaMadnessFallback(effMadAb, victim)) {
            return;
        }
        if (victim.HasModifier("modifier_ot_bex_madness_debuff") || victim.HasModifier("modifier_bex_madness_debuff")) {
            return;
        }
        const tracker = victim.AddNewModifier(owner, effMadAb, "modifier_ot_bex_madness_tracker", {
            duration: 6.0,
        }) as MadnessTrackerMod | undefined;
        if (tracker !== undefined && !tracker.IsNull() && typeof tracker.addMadness === "function") {
            tracker.addMadness(amount, owner, effMadAb, deferDamage);
        }
    },

    // The squad modifier is already the committed sum of direct and invested
    // amplification. The invested fraction below is only used for hit damping.
    snapshot(owner: CDOTA_BaseNPC): BoggInheritance {
        const source = (name: string): PermanentProvider | undefined => {
            const mod = owner.FindModifierByName(name);
            return mod && !mod.IsNull() ? mod as PermanentProvider : undefined;
        };
        const squad = source("modifier_ot_squad_stats");
        const attr = owner.GetTeamNumber() === DotaTeam.GOODGUYS
            ? UnitStateSoA.attrSpellAmpFrac[Oh.entIdxOf(owner)] ?? 0 : 0;
        let amp = squad?.GetModifierSpellAmplify_Percentage?.() ?? attr * 100;
        let area = squad?.GetModifierAoEBonusConstantStacking?.() ?? 0;
        amp += source("modifier_ot_astral_projection")?.GetModifierSpellAmplify_Percentage?.() ?? 0;
        amp += source("modifier_ot_oh_innate_carrier")?.permanentSpellAmp?.() ?? 0;
        area += source("modifier_ot_oh_hero_ability_effects")?.GetModifierAoEBonusConstantStacking?.() ?? 0;
        const bound = UnitStateSoA.relicBindings[Oh.entIdxOf(owner)];
        const powers = bound?.wearer === owner ? bound.powers : undefined;
        // Interlaced provides flat permanent Spell Amp outside the squad
        // modifier. Inherit just the number, never the relic or its other effects.
        amp += powers?.interlaced?.values.martialSpellAmpPct ?? 0;
        if (owner.GetTeamNumber() === DotaTeam.BADGUYS) {
            const runes = powers?.rubick_legacy;
            if (runes?.modifier && !runes.modifier.IsNull()) {
                amp += runes.values.spellAmpPerRunePct * math.min(runes.modifier.GetStackCount(), runes.values.maxRunes);
            }
        }
        // Every scripted equipment passive elects one primary copy. Read its
        // permanent specials without borrowing the owner's current mute state.
        if (owner.HasInventory()) {
            const seen: Record<string, true | undefined> = {};
            for (const slot of ACTIVE_ITEM_SLOTS) {
                const item = owner.GetItemInSlot(slot);
                if (!item || item.IsNull()) continue;
                const name = item.GetAbilityName();
                if (seen[name]) continue;
                seen[name] = true;
                const row = ITEM_BASE_VALUES[name];
                if ((row?.spell_amp ?? 0) > 0) amp += Tw.scaledItemValue(owner, name, "spell_amp", 0, true);
                if ((row?.bonus_spell_amp ?? 0) > 0) amp += Tw.scaledItemValue(owner, name, "bonus_spell_amp", 0, true);
                if ((row?.bonus_aoe ?? 0) > 0) area += Tw.scaledItemValue(owner, name, "bonus_aoe", 0, true);
                else if (name === "item_bloodstone") area += boggValue("native_bloodstone_area");
            }
        }
        const count = owner.GetAbilityCount();
        for (let i = 0; i < count; ++i) {
            const talent = owner.GetAbilityByIndex(i);
            if (!talent || talent.IsNull() || talent.GetLevel() <= 0) continue;
            const name = talent.GetAbilityName();
            if (name.indexOf("special_bonus_spell_amplify_") === 0 || name.indexOf("ad_special_bonus_spell_amplify_") === 0) {
                amp += talent.GetSpecialValueFor("value");
            }
        }
        return {
            owner, attr, amp: math.max(0, amp), area: math.max(0, area),
            madness: owner.FindAbilityByName("bex_madness"),
            upgrade: owner.HasModifier("modifier_ot_omg_spell_upgrade") ? "modifier_ot_omg_spell_upgrade"
                : owner.HasModifier("modifier_ot_external_spell_overrides") ? "modifier_ot_external_spell_overrides" : "",
        };
    },

    publish(owner: CDOTA_BaseNPC, defer: boolean): void {
        const idx = Oh.entIdxOf(owner);
        const clones = BEX_STATE.activeBoggsByOwnerIdx[idx];
        if (!clones || clones.length === 0 || idx < 0) return;
        const previous = UnitStateSoA.boggInheritance[idx];
        if (previous && previous.owner !== owner) return;
        if (defer && previous) {
            if (previous.queued) return;
            previous.queued = true;
            // OnDestroy can still see the outgoing modifier. A direct commit
            // supersedes this one-shot by replacing the snapshot.
            Oh.scheduleOverhaulTimer(0, () => {
                if (!owner.IsNull() && previous === UnitStateSoA.boggInheritance[idx]) Int.publish(owner, false);
                return undefined;
            });
            return;
        }
        const next = Int.snapshot(owner);
        UnitStateSoA.boggInheritance[idx] = next;
        for (const clone of clones) {
            if (!clone || clone.IsNull() || !clone.IsAlive() || BEX_STATE.boggOwnerByCloneIdx[Oh.entIdxOf(clone)] !== owner) continue;
            const mod = clone.FindModifierByName("modifier_ot_bex_bogg_clone") as BoggCloneModApi | undefined;
            if (mod && !mod.IsNull() && typeof mod.inherit === "function") mod.inherit(next, false);
        }
    },

    syncCloneSpellOverrides(clone: CDOTA_BaseNPC, next: BoggInheritance): void {
        if (next.upgrade !== "modifier_ot_omg_spell_upgrade") clone.RemoveModifierByName("modifier_ot_omg_spell_upgrade");
        if (next.upgrade !== "modifier_ot_external_spell_overrides") clone.RemoveModifierByName("modifier_ot_external_spell_overrides");
        if (next.upgrade !== "" && !clone.HasModifier(next.upgrade)) clone.AddNewModifier(next.owner, undefined, next.upgrade, {});
    },

    registerBoggClone(owner: CDOTA_BaseNPC, clone: CDOTA_BaseNPC): void {
        const oIdx = Oh.entIdxOf(owner);
        const cIdx = Oh.entIdxOf(clone);
        if (cIdx >= 0) {
            BEX_STATE.boggOwnerByCloneIdx[cIdx] = owner;
        }
        if (oIdx < 0) return;
        if (UnitStateSoA.boggInheritance[oIdx]?.owner !== owner) {
            BEX_STATE.activeBoggsByOwnerIdx[oIdx] = [];
            UnitStateSoA.boggInheritance[oIdx] = undefined;
        }
        const list = (BEX_STATE.activeBoggsByOwnerIdx[oIdx] ??= []);
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const cur = list[i];
            if (cur !== undefined && !cur.IsNull() && cur.IsAlive()) {
                list[w] = cur;
                w += 1;
            }
        }
        list.length = w;
        list.push(clone);
        const cap = boggValue("clone_cap");
        while (list.length > cap) {
            const oldest = list.shift();
            if (oldest !== undefined && !oldest.IsNull()) {
                const oldIdx = Oh.entIdxOf(oldest);
                if (oldIdx >= 0) {
                    BEX_STATE.boggOwnerByCloneIdx[oldIdx] = undefined;
                }
                if (oldest.IsAlive()) oldest.ForceKill(false);
                Oh.safeRemoveOverhaulUnit(oldest);
            }
        }
    },

    unregisterBoggClone(clone: CDOTA_BaseNPC | undefined, owner: CDOTA_BaseNPC | undefined): void {
        const cIdx = Oh.entIdxOf(clone);
        if (cIdx >= 0 && BEX_STATE.boggOwnerByCloneIdx[cIdx] === owner) {
            BEX_STATE.boggOwnerByCloneIdx[cIdx] = undefined;
        }
        const oIdx = Oh.entIdxOf(owner);
        if (oIdx < 0) return;
        const list = BEX_STATE.activeBoggsByOwnerIdx[oIdx];
        if (list === undefined) return;
        let w = 0;
        for (let i = 0; i < list.length; i++) {
            const cur = list[i];
            if (cur !== undefined && cur !== clone && !cur.IsNull() && cur.IsAlive()) {
                list[w] = cur;
                w += 1;
            }
        }
        list.length = w;
        if (w === 0) {
            BEX_STATE.activeBoggsByOwnerIdx[oIdx] = undefined;
            UnitStateSoA.boggInheritance[oIdx] = undefined;
        }
    },

    spawnShardCosmicHorror(
        clone: CDOTA_BaseNPC | undefined,
        owner: CDOTA_BaseNPC,
        ab: CDOTABaseAbility | undefined,
        spawnIdx: number,
        originPos?: Vector,
    ): void {
        if (!Tw.IS_SRV || owner.IsNull() || !Oh.isActiveCombatOrFreePractice(owner, false)) return;
        const refUnit = clone !== undefined && !clone.IsNull() ? clone : owner;
        const cp = originPos ?? refUnit.GetAbsOrigin();
        const ang = (spawnIdx * 1.9) % (2.0 * math.pi);
        const sp = GetGroundPosition(Vector(cp.x + math.cos(ang) * 48, cp.y + math.sin(ang) * 48, cp.z), refUnit);
        const [ok, horror] = pcall(FFI.createUnit, "npc_dota_bex_cosmic_horror", sp, owner, owner.GetTeamNumber());
        if (!ok || horror === undefined || horror.IsNull()) return;
        Oh.inheritOverhaulEnemyFlag(horror, owner);
        horror.SetIdleAcquire(true);
        horror.SetAcquisitionRange(1400);
        const chAb = owner.FindAbilityByName("bex_cosmic_horrors");
        const chLv = chAb !== undefined && !chAb.IsNull() ? math.max(1, chAb.GetLevel()) : 1;
        const uAb = horror.FindAbilityByName("bex_cosmic_horrors_unit");
        if (uAb !== undefined && !uAb.IsNull() && uAb.GetLevel() < chLv) {
            uAb.SetLevel(chLv);
        }
        horror.AddNewModifier(owner, ab && !ab.IsNull() ? ab : undefined, "modifier_kill", { duration: boggValue("shard_horror_duration") });
        Oh.registerTransientOverhaulEntity(horror);
        const hub = Tw.getItemEventHub();
        if (hub !== undefined) {
            hub.emitCombatSound("Hero_Bex.CosmicHorrors.Spawn", horror, 0.15, 2);
        }
    },

    provisionCloneAbility(
        clone: CDOTA_BaseNPC, abName: string, srcLv: number, spiritBear: boolean,
    ): CDOTABaseAbility | undefined {
        let cloneAb = clone.FindAbilityByName(abName);
        if (cloneAb === undefined || cloneAb.IsNull()) {
            // GetAbilityCount can report capacity on a playerless hero. Count
            // occupied handles only on first use, reserving room for native
            // helpers. Never evict a talent, a hidden slot or a live spell.
            const count = clone.GetAbilityCount();
            if (count >= 28) {
                let occupied = 0;
                for (let i = 0; i < count; i++) {
                    const existing = clone.GetAbilityByIndex(i);
                    if (!existing || existing.IsNull()) continue;
                    if (++occupied >= 28) return undefined;
                }
            }
            cloneAb = clone.AddAbility(abName);
        }
        if (cloneAb === undefined || cloneAb.IsNull() || cloneAb.IsItem() || cloneAb.GetAbilityName() !== abName) return undefined;
        const lv = math.max(1, math.min(srcLv, cloneAb.GetMaxLevel()));
        if (cloneAb.GetLevel() !== lv) {
            cloneAb.SetLevel(lv);
        }
        cloneAb.SetHidden(false);
        cloneAb.SetActivated(true);
        cloneAb.EndCooldown();
        (cloneAb as CDOTABaseAbility & { RefreshCharges?: () => void }).RefreshCharges?.();
        // The Bear's own modifier waives its mana cost. Never refill a real
        // hero body's mana or touch the owner's pool for the repeated order.
        if (spiritBear) return cloneAb;
        const manaCost = readAbilityManaCost(cloneAb, math.max(0, lv - 1));
        const needMana = math.max(Oh.hook.mirrorMinMana, manaCost + Oh.hook.mirrorManaReserve);
        if (clone.GetMaxMana() < needMana) {
            clone.SetMaxMana(needMana);
        }
        clone.SetMana(clone.GetMaxMana());
        return cloneAb;
    },

    // A vector order precedes both ground and unit casts. Use the captured
    // direction even when a queued target moved or the clone clipped its aim.
    orderMirrorVector(
        clone: CDOTA_BaseNPC, ability: CDOTABaseAbility, cast: PendingMirror,
        origin: Vector, target: Vector, aim: Vector, queue: boolean,
    ): void {
        let dx = target.x - origin.x;
        let dy = target.y - origin.y;
        let dist = math.sqrt(dx * dx + dy * dy);
        if (cast.vector) {
            const start = cast.point ?? target;
            const vx = cast.vector.x - start.x;
            const vy = cast.vector.y - start.y;
            const length = math.sqrt(vx * vx + vy * vy);
            if (length > 1) {
                dx = vx;
                dy = vy;
                dist = length;
            }
        }
        const endX = aim.x + (dist > 1 ? dx / dist : 1) * 260;
        const endY = aim.y + (dist > 1 ? dy / dist : 0) * 260;
        Oh.recordVectorTargetPosition(ability, endX, endY);
        ExecuteOrderFromTable({
            UnitIndex: clone.entindex(),
            OrderType: UnitOrder.VECTOR_TARGET_POSITION,
            Position: Vector(endX, endY, aim.z),
            AbilityIndex: ability.entindex(),
            Queue: queue,
        });
    },

    executeMirroredCast(
        clone: CDOTA_BaseNPC,
        owner: CDOTA_BaseNPC,
        cast: PendingMirror,
        spiritBear: boolean,
    ): void {
        const srcAb = cast.source;
        if (!Tw.IS_SRV || clone.IsNull() || !clone.IsAlive() || owner.IsNull() || !owner.IsAlive() || srcAb.IsNull() ||
            cast.epoch !== Tw.itemRoundEpoch() || !Oh.isActiveCombatOrFreePractice(owner, false) ||
            clone.IsStunned() || clone.IsSilenced() || clone.IsHexed() || cast.rank <= 0 || srcAb.GetLevel() <= 0) return;
        if (spiritBear) {
            const binding = UnitStateSoA.spiritBears[Oh.entIdxOf(owner)];
            if (binding?.body !== clone || binding.owner !== owner) return;
        } else if (BEX_STATE.boggOwnerByCloneIdx[Oh.entIdxOf(clone)] !== owner) return;
        const abName = srcAb.GetAbilityName();
        if (cast.waitingOn && owner.FindAbilityByName(abName) !== srcAb) return;
        const rawTgt = cast.target && !cast.target.IsNull() && cast.target.IsAlive() ? cast.target : undefined;
        const curSnapPt = cast.point;
        const cloneAb = Int.provisionCloneAbility(clone, abName, cast.rank, spiritBear);
        if (cloneAb === undefined) return;

        const beh = getSafeBehaviorBits(cloneAb);
        const tTeam = cloneAb.GetAbilityTargetTeam();
        const isUnitTarget = (beh & AbilityBehavior.UNIT_TARGET) !== 0;
        const isPoint = (beh & AbilityBehavior.POINT) !== 0;
        const isVector = (beh & AbilityBehavior.VECTOR_TARGETING) !== 0;
        const isNoTarget = (beh & AbilityBehavior.NO_TARGET) !== 0;
        const isImmediate = (beh & AbilityBehavior.IMMEDIATE) !== 0;

        // Fast-path for `ot_bex_shriek` and immediate no-target Lua spells (zero windup interruption):
        if (
            abName === "ot_bex_shriek" ||
            (isNoTarget &&
                isImmediate &&
                !isUnitTarget &&
                !isPoint &&
                typeof (cloneAb as CDOTA_Ability_Lua).OnSpellStart === "function")
        ) {
            clone.SetCursorCastTarget(undefined);
            clone.SetCursorTargetingNothing(true);
            pcall(FFI.invokeLuaSpellStart, cloneAb);
            if (
                !clone.IsNull() &&
                clone.IsAlive() &&
                typeof applyHeroAbilityCastEffects === "function" &&
                !(typeof clone.HasModifier === "function" && clone.HasModifier("modifier_ot_oh_hero_ability_casts"))
            ) {
                applyHeroAbilityCastEffects(clone, cloneAb, undefined);
            }
            return;
        }

        const anchor = Oh.resolveTangibleAllyAnchor(owner);
        const cPos = clone.GetAbsOrigin();
        const rawRange = cloneAb.GetEffectiveCastRange(cPos, rawTgt as unknown as object);
        const effRange = rawRange > 0 ? rawRange : 1200;
        const queueFlag = clone.GetCurrentActiveAbility() !== undefined || clone.IsChanneling();

        // 1. Unit-targeted spells (when not ground-cast on a dual UNIT_TARGET|POINT spell):
        if (isUnitTarget && (!isPoint || rawTgt !== undefined)) {
            const friendlyOnly =
                (tTeam & UnitTargetTeam.FRIENDLY) !== 0 && (tTeam & UnitTargetTeam.ENEMY) === 0;
            let mirrorTgt: CDOTA_BaseNPC | undefined;
            if (friendlyOnly) {
                if (rawTgt === owner || rawTgt === anchor) {
                    mirrorTgt = clone;
                } else if (rawTgt === clone) {
                    mirrorTgt = anchor !== undefined && !anchor.IsNull() && anchor.IsAlive() ? anchor : clone;
                } else if (
                    rawTgt !== undefined &&
                    !rawTgt.IsNull() &&
                    rawTgt.IsAlive() &&
                    rawTgt.GetTeamNumber() === clone.GetTeamNumber()
                ) {
                    const rp = rawTgt.GetAbsOrigin();
                    const rdx = rp.x - cPos.x;
                    const rdy = rp.y - cPos.y;
                    mirrorTgt = rdx * rdx + rdy * rdy <= (effRange + 120) * (effRange + 120) ? rawTgt : clone;
                } else {
                    mirrorTgt = clone;
                }
            } else {
                if (
                    rawTgt !== undefined &&
                    !rawTgt.IsNull() &&
                    rawTgt.IsAlive() &&
                    !rawTgt.IsInvulnerable() &&
                    !Oh.isUnitDefeatedOrDead(rawTgt) &&
                    ((tTeam & UnitTargetTeam.FRIENDLY) !== 0 || rawTgt.GetTeamNumber() !== clone.GetTeamNumber())
                ) {
                    const rp = rawTgt.GetAbsOrigin();
                    const rdx = rp.x - cPos.x;
                    const rdy = rp.y - cPos.y;
                    if (rdx * rdx + rdy * rdy <= (effRange + 120) * (effRange + 120)) {
                        mirrorTgt = rawTgt;
                    }
                }
                if (mirrorTgt === undefined) {
                    const near = Oh.queryOverhaulEnemies(clone.GetTeamNumber(), cPos, effRange + 80, false);
                    mirrorTgt = Oh.pickClosestEnemy(near, cPos.x, cPos.y);
                }
            }
            if (mirrorTgt !== undefined && !mirrorTgt.IsNull() && mirrorTgt.IsAlive()) {
                const aim = mirrorTgt.GetAbsOrigin();
                if (isVector) Int.orderMirrorVector(clone, cloneAb, cast, cPos, aim, aim, queueFlag);
                clone.SetCursorTargetingNothing(false);
                clone.SetCursorCastTarget(mirrorTgt);
                clone.SetCursorPosition(aim);
                ExecuteOrderFromTable({
                    UnitIndex: clone.entindex(),
                    OrderType: UnitOrder.CAST_TARGET,
                    TargetIndex: mirrorTgt.entindex(),
                    AbilityIndex: cloneAb.entindex(),
                    Queue: queueFlag,
                });
                return;
            }
            if (!isPoint) return;
        }

        // 2. Point / Vector-targeted spells (`bex_cosmic_horrors`, `bex_tendril`, OMG skillshots):
        if (isPoint || isVector) {
            let pt: Vector | undefined;
            if (rawTgt !== undefined && !rawTgt.IsNull() && rawTgt.IsAlive()) {
                pt = rawTgt.GetAbsOrigin();
            } else if (curSnapPt !== undefined) {
                pt = curSnapPt;
            }
            if (pt === undefined) {
                const near = Oh.queryOverhaulEnemies(clone.GetTeamNumber(), cPos, effRange + 450, false);
                const closest = Oh.pickClosestEnemy(near, cPos.x, cPos.y);
                if (closest !== undefined) {
                    pt = closest.GetAbsOrigin();
                } else {
                    const fwd = clone.GetForwardVector();
                    pt = Vector(cPos.x + fwd.x * 300, cPos.y + fwd.y * 300, cPos.z);
                }
            }
            const dx = pt.x - cPos.x;
            const dy = pt.y - cPos.y;
            const dist = math.sqrt(dx * dx + dy * dy);
            const maxDist = math.max(150, effRange - 25);
            let aimX = pt.x;
            let aimY = pt.y;
            if (dist > maxDist && dist > 1) {
                aimX = cPos.x + (dx / dist) * maxDist;
                aimY = cPos.y + (dy / dist) * maxDist;
            }
            const aimPos = GetGroundPosition(Vector(aimX, aimY, cPos.z), clone);
            if (isVector) Int.orderMirrorVector(clone, cloneAb, cast, cPos, pt, aimPos, queueFlag);
            clone.SetCursorCastTarget(undefined);
            clone.SetCursorTargetingNothing(false);
            clone.SetCursorPosition(aimPos);
            ExecuteOrderFromTable({
                UnitIndex: clone.entindex(),
                OrderType: UnitOrder.CAST_POSITION,
                Position: aimPos,
                AbilityIndex: cloneAb.entindex(),
                Queue: queueFlag,
            });
            return;
        }

        // 3. Generic No-Target spells:
        if (isNoTarget) {
            clone.SetCursorCastTarget(undefined);
            clone.SetCursorTargetingNothing(true);
            ExecuteOrderFromTable({
                UnitIndex: clone.entindex(),
                OrderType: UnitOrder.CAST_NO_TARGET,
                AbilityIndex: cloneAb.entindex(),
                Queue: queueFlag,
            });
        }
    },
};

if (Tw.IS_SRV) {
    Int.recomputeActiveBridgeCount();
    OverhaulHooks.onPermanentBuildCommitted = owner => Int.publish(owner, false);
    OverhaulHooks.onPermanentSourceChanged = owner => Int.publish(owner, true);
    Oh.registerRoundCleanupCallback("ot_overhaul_bex", () => {
        for (const [, roll] of pairs(UnitStateSoA.boggRoll)) roll?.release();
        for (const [idx] of pairs(BEX_STATE.activeBoggsByOwnerIdx)) UnitStateSoA.boggInheritance[idx] = undefined;
        BEX_STATE.activeBoggsByOwnerIdx = {};
        BEX_STATE.boggOwnerByCloneIdx = {};
        BEX_STATE.spellMadnessIcdByKey = {};
        Int.recomputeActiveBridgeCount();
    });
}

// ============================================================================
// COMPONENT A: Universal Madness Creature Bridge (`bex_madness_all_foes`)
// ============================================================================

function registerBexMadnessBridge(): void {
    @registerModifier(MOD_FILE, "modifier_ot_bex_madness_debuff")
    class modifier_ot_bex_madness_debuff extends BaseModifier {
        private atkSpeed = 150;
        private msPct = 35;
        private atkDmgPct = 35;
        private bonusMagicDmg = 0;
        private victimMadness = 10;
        private selfTickCounter = 0;
        private trackedUnit: CDOTA_BaseNPC | undefined;
        private forcedAlly: CDOTA_BaseNPC | undefined;
        private readonly txScratch: { as: number; ms: number; dp: number; bmd: number } = { as: 150, ms: 35, dp: 35, bmd: 0 };

        IsHidden(): boolean {
            return false;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "bex_madness";
        }
        GetStatusEffectName(): string {
            return Oh.spellParticle("particles/units/heroes/hero_bex/bex_madness_debuff_status_effect.vpcf");
        }
        StatusEffectPriority(): ModifierPriority {
            return ModifierPriority.HIGH;
        }
        private readVals(params?: { as?: number; ms?: number; dmgPct?: number; bmd?: number; vm?: number }): void {
            const ab = this.GetAbility();
            this.atkSpeed = params?.as ?? Int.val(ab, "bex_madness_all_foes", "attack_speed", 150);
            this.msPct = params?.ms ?? Int.val(ab, "bex_madness_all_foes", "movement_speed_pct", 35);
            this.atkDmgPct = params?.dmgPct ?? Int.val(ab, "bex_madness_all_foes", "attack_damage_pct", 35);
            this.bonusMagicDmg = params?.bmd ?? Oh.getOverhaulVal(ab, "bex_madness_all_foes", "bonus_magic_damage");
            this.victimMadness = params?.vm ?? Int.val(ab, "bex_madness_all_foes", "victim_madness_on_hit", 10);
        }
        AddCustomTransmitterData(): { as: number; ms: number; dp: number; bmd: number } {
            this.txScratch.as = this.atkSpeed;
            this.txScratch.ms = this.msPct;
            this.txScratch.dp = this.atkDmgPct;
            this.txScratch.bmd = this.bonusMagicDmg;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data?: { as?: number; ms?: number; dp?: number; bmd?: number }): void {
            const u = unpackNumbers(data);
            if (u?.as !== undefined) this.atkSpeed = u.as;
            if (u?.ms !== undefined) this.msPct = u.ms;
            if (u?.dp !== undefined) this.atkDmgPct = u.dp;
            if (u?.bmd !== undefined) this.bonusMagicDmg = u.bmd;
        }
        OnCreated(params?: { as?: number; ms?: number; dmgPct?: number; bmd?: number; vm?: number }): void {
            this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
            this.selfTickCounter = 0;
            this.forcedAlly = undefined;
            const p = this.GetParent();
            this.trackedUnit = p;
            if (p !== undefined && !p.IsNull()) {
                const _madRef = Oh.getOverhaulVal(this.GetAbility(), "bex_madness_all_foes", "debuff_duration");
                if (_madRef >= 0) {
                    const auraFx = Oh.createSpellParticle(
                        "particles/econ/events/diretide_2020/emblem/fall20_emblem_effect_darken.vpcf",
                        ParticleAttachment.ABSORIGIN_FOLLOW,
                        p,
                    );
                    ParticleManager.SetParticleControl(auraFx, 2, Vector(1, 0, 0));
                    this.AddParticle(auraFx, false, false, -1, false, false);
                }
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onMadAttackLanded, true);
                }
            }
            this.StartIntervalThink(0.25);
        }
        OnRefresh(params?: { as?: number; ms?: number; dmgPct?: number; bmd?: number; vm?: number }): void {
            this.readVals(params);
            if (Tw.IS_SRV) this.SendBuffRefreshToClients();
        }
        private onMadAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            const owner = this.GetCaster();
            if (
                p === undefined ||
                p.IsNull() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt === p ||
                owner === undefined ||
                owner.IsNull()
            ) {
                return;
            }
            if (tgt.GetTeamNumber() !== p.GetTeamNumber()) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.emitCombatSound("Hero_Bex.Madness.Attack", p, 0.25, 2);
            }
            const madAb = this.GetAbility() ?? owner.FindAbilityByName("bex_madness");
            if (this.bonusMagicDmg > 0) {
                Oh.dealOverhaulSpellDamage(owner, tgt, madAb, this.bonusMagicDmg, DamageTypes.MAGICAL);
            }
            if (!tgt.IsNull() && tgt.IsAlive() && this.victimMadness > 0) {
                Int.applyCreatureMadness(owner, tgt, madAb, this.victimMadness, false);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            const owner = this.GetCaster();
            if (p === undefined || p.IsNull() || !p.IsAlive() || owner === undefined || owner.IsNull()) {
                this.Destroy();
                return;
            }
            if (!Oh.isActiveCombatOrFreePractice(p, false)) {
                this.Destroy();
                return;
            }
            let ally = this.forcedAlly;
            if (
                ally === undefined ||
                ally === p ||
                ally.IsNull() ||
                !ally.IsAlive() ||
                ally.IsInvulnerable() ||
                ally.IsOutOfGame() ||
                ally.IsAttackImmune() ||
                Oh.isUnitDefeatedOrDead(ally)
            ) {
                ally = undefined;
            } else {
                const pp = p.GetAbsOrigin();
                const ap = ally.GetAbsOrigin();
                const dx = ap.x - pp.x;
                const dy = ap.y - pp.y;
                if (dx * dx + dy * dy > 360000) {
                    ally = undefined;
                }
            }
            if (ally === undefined) {
                ally = Int.findNearestMadAlly(p, 600);
                this.forcedAlly = ally;
            }
            if (ally !== undefined) {
                if (p.GetAttackCapability() !== UnitAttackCapability.NO_ATTACK) {
                    this.selfTickCounter = 0;
                    p.SetForceAttackTargetAlly(ally);
                    if (p.GetAttackTarget() !== ally) {
                        p.MoveToTargetToAttack(ally);
                    }
                } else {
                    // Caster creeps without a basic attack pulse madness damage directly onto their nearest ally at 2 Hz:
                    this.selfTickCounter += 1;
                    if ((this.selfTickCounter & 1) === 1) {
                        const madAb = this.GetAbility() ?? owner.FindAbilityByName("bex_madness");
                        Oh.dealOverhaulSpellDamage(owner, ally, madAb, this.bonusMagicDmg, DamageTypes.MAGICAL);
                        Int.applyCreatureMadness(owner, ally, madAb, this.victimMadness, false);
                    }
                }
            } else {
                Oh.clearForceAttackTargetAllyIfUntaunted(p, "modifier_ot_bex_madness_debuff");
                this.selfTickCounter += 1;
                if ((this.selfTickCounter & 1) === 0) {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.emitCombatSound("Hero_Bex.Madness.Attack", p, 0.35, 2);
                    }
                    const madAb = this.GetAbility() ?? owner.FindAbilityByName("bex_madness");
                    Oh.dealOverhaulSpellDamage(owner, p, madAb, this.bonusMagicDmg, DamageTypes.MAGICAL);
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.forcedAlly = undefined;
            const p = this.trackedUnit ?? this.GetParent();
            this.trackedUnit = undefined;
            if (p !== undefined && !p.IsNull()) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.unsubscribeMod(p, this);
                }
                Oh.clearForceAttackTargetAllyIfUntaunted(p, "modifier_ot_bex_madness_debuff");
                Oh.clearForceAttackTargetIfUntaunted(p, "modifier_ot_bex_madness_debuff");
            }
        }
        CheckState(): Partial<Record<ModifierState, boolean>> {
            return (BEX.madnessDebuffStates ??= {
                [ModifierState.COMMAND_RESTRICTED]: true,
                [ModifierState.TAUNTED]: true,
            });
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BEX.madnessDebuffFuncs ??= [
                ModifierFunction.ATTACKSPEED_BONUS_CONSTANT,
                ModifierFunction.MOVESPEED_BONUS_PERCENTAGE,
                ModifierFunction.ATTACK_RANGE_BONUS,
                ModifierFunction.DAMAGEOUTGOING_PERCENTAGE,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ]);
        }
        GetModifierAttackSpeedBonus_Constant(): number {
            return this.atkSpeed;
        }
        GetModifierMoveSpeedBonus_Percentage(): number {
            return this.msPct;
        }
        GetModifierAttackRangeBonus(): number {
            return 150;
        }
        GetModifierDamageOutgoing_Percentage(): number {
            return math.max(-95, this.atkDmgPct - 100);
        }
        OnTooltip(): number {
            return this.atkSpeed;
        }
        OnTooltip2(): number {
            return this.bonusMagicDmg;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_bex_madness_tracker")
    class modifier_ot_bex_madness_tracker extends UnitAmountModifier {

        IsHidden(): boolean {
            return this.amount <= 0;
        }
        IsDebuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "bex_madness";
        }
        OnCreated(): void {
            super.OnCreated();
        }
        public addMadness(
            amount: number,
            owner: CDOTA_BaseNPC,
            madAb: CDOTABaseAbility | undefined,
            deferDamage: boolean,
        ): void {
            if (!Tw.IS_SRV || amount <= 0) return;
            const victim = this.GetParent();
            if (victim === undefined || victim.IsNull() || !victim.IsAlive()) return;
            const maxMad = math.max(10, Int.val(madAb, "bex_madness_all_foes", "max_madness", 100));
            const next = this.amount + amount;
            if (next >= maxMad) {
                this.Destroy();
                if (Int.isMadnessBossTarget(victim)) {
                    const bossDmg = Oh.getOverhaulVal(madAb, "bex_madness_all_foes", "boss_overload_damage");
                    Int.triggerBossOverload(owner, victim, madAb, bossDmg, deferDamage);
                } else {
                    const hub = Tw.getItemEventHub();
                    if (hub !== undefined) {
                        hub.emitCombatSound("Hero_Bex.Madness.Trigger", victim, 0.15, 2);
                    }
                    const debuffDur = Int.val(madAb, "bex_madness_all_foes", "debuff_duration", 2.5);
                    const scaledDur = Tw.scaleEnemyDebuffDur(owner, victim, debuffDur);
                    victim.AddNewModifier(owner, madAb, "modifier_ot_bex_madness_debuff", {
                        duration: scaledDur,
                        as: Int.val(madAb, "bex_madness_all_foes", "attack_speed", 150),
                        ms: Int.val(madAb, "bex_madness_all_foes", "movement_speed_pct", 35),
                        dmgPct: Int.val(madAb, "bex_madness_all_foes", "attack_damage_pct", 35),
                        bmd: Oh.getOverhaulVal(madAb, "bex_madness_all_foes", "bonus_magic_damage"),
                        vm: Int.val(madAb, "bex_madness_all_foes", "victim_madness_on_hit", 10),
                    });
                }
                return;
            }
            this.setAmount(next);
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_bex_madness_bridge")
    class modifier_ot_bex_madness_bridge extends BaseModifier {
        private trackedEntIdx = -1;
        private trackedUnit: CDOTA_BaseNPC | undefined;

        IsHidden(): boolean {
            return true;
        }
        IsPermanent(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(): void {
            if (!Tw.IS_SRV) return;
            const p = this.GetParent();
            if (p === undefined || p.IsNull()) return;
            this.trackedUnit = p;
            this.trackedEntIdx = Oh.entIdxOf(p);
            if (this.trackedEntIdx >= 0) {
                BEX_STATE.activeBridgeEnts[this.trackedEntIdx] = true;
                Int.recomputeActiveBridgeCount();
            }
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.subscribeSource(p, "ON_ATTACK_LANDED", this, this.onOwnerAttackLanded, true);
                hub.subscribeSource(p, "ON_TAKEDAMAGE", this, this.onOwnerSpellDamage, true, true);
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            const p = this.trackedUnit ?? this.GetParent();
            this.trackedUnit = undefined;
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.unsubscribeMod(p, this);
            }
            if (this.trackedEntIdx >= 0) {
                BEX_STATE.activeBridgeEnts[this.trackedEntIdx] = undefined;
                this.trackedEntIdx = -1;
                Int.recomputeActiveBridgeCount();
            }
        }
        private onOwnerAttackLanded(params: ModifierAttackEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const tgt = params.target;
            if (
                p === undefined ||
                p.IsNull() ||
                p.PassivesDisabled() ||
                tgt === undefined ||
                tgt.IsNull() ||
                !tgt.IsAlive() ||
                tgt.GetTeamNumber() === p.GetTeamNumber()
            ) {
                return;
            }
            const madAb = this.GetAbility() ?? p.FindAbilityByName("bex_madness");
            if (!Int.needsLuaMadnessFallback(madAb, tgt)) return;
            const amt = Int.val(madAb, "bex_madness_all_foes", "madness_on_hit", 6);
            Int.applyCreatureMadness(p, tgt, madAb, amt, false);
        }
        private onOwnerSpellDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const p = this.GetParent();
            const victim = params.unit;
            const inf = params.inflictor;
            if (
                p === undefined ||
                p.IsNull() ||
                p.PassivesDisabled() ||
                victim === undefined ||
                victim.IsNull() ||
                !victim.IsAlive() ||
                victim.GetTeamNumber() === p.GetTeamNumber() ||
                inf === undefined ||
                inf.IsNull() ||
                inf.IsItem() ||
                ((params.damage_flags ?? 0) & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0
            ) {
                return;
            }
            const infNm = inf.GetAbilityName();
            if (infNm === "ot_bex_shriek" || infNm === "ot_bex_howling_mass" || infNm === "bex_madness") {
                return;
            }
            const madAb = this.GetAbility() ?? p.FindAbilityByName("bex_madness");
            if (!Int.needsLuaMadnessFallback(madAb, victim)) return;
            const vIdx = Oh.entIdxOf(victim);
            const iIdx = Oh.entIdxOf(inf);
            if (vIdx >= 0 && iIdx >= 0) {
                const key = vIdx * 32768 + iIdx;
                const now = GameRules.GetGameTime();
                if (now - (BEX_STATE.spellMadnessIcdByKey[key] ?? -99) < 0.1) return;
                BEX_STATE.spellMadnessIcdByKey[key] = now;
            }
            const baseSpellMad = Int.val(madAb, "bex_madness_all_foes", "ability_draft_spell_damage_madness", 4);
            const abSpecMad = Int.sv(inf, "madness", 0);
            const amt = abSpecMad > 0 ? math.min(35, abSpecMad) : baseSpellMad;
            Int.applyCreatureMadness(p, victim, madAb, amt, false);
        }
    }

    Oh.registerIntrinsicOverhaulHook("bex_madness", "modifier_ot_bex_madness_bridge", "bex_madness_all_foes");

    if (Tw.IS_SRV) {
        Oh.registerOverhaulHook({
            id: "bex_madness_summon_bridge",
            onDamageFilter(ev, attacker, victim, inflictor, damageFlags): boolean {
                if (
                    BEX_STATE.activeBridgeCount <= 0 ||
                    ev.damage <= 0 ||
                    attacker === undefined ||
                    attacker.IsNull() ||
                    victim.IsNull() ||
                    !victim.IsAlive() ||
                    attacker.GetTeamNumber() === victim.GetTeamNumber()
                ) {
                    return true;
                }
                if ((damageFlags & (DamageFlag.REFLECTION | DamageFlag.HPLOSS)) !== 0) {
                    return true;
                }
                const attNm = attacker.GetUnitName();
                if (BEX.summonUnitNames[attNm] !== true) {
                    return true;
                }
                if (inflictor !== undefined && !inflictor.IsNull()) {
                    if (inflictor.IsItem()) return true;
                    const infNm = inflictor.GetAbilityName();
                    if (infNm === "ot_bex_shriek" || infNm === "ot_bex_howling_mass" || infNm === "bex_madness") {
                        return true;
                    }
                }
                const owner = Int.resolveBexSummonOwner(attacker);
                if (owner.IsNull() || owner.PassivesDisabled()) return true;
                const madAb = owner.FindAbilityByName("bex_madness");
                if (madAb === undefined || madAb.IsNull() || madAb.GetLevel() <= 0 || !madAb.IsActivated()) {
                    return true;
                }
                if (!Int.needsLuaMadnessFallback(madAb, victim)) {
                    return true;
                }
                const vIdx = Oh.entIdxOf(victim);
                const srcIdx = inflictor !== undefined && !inflictor.IsNull() ? Oh.entIdxOf(inflictor) : Oh.entIdxOf(attacker);
                if (vIdx >= 0 && srcIdx >= 0) {
                    const key = vIdx * 32768 + srcIdx;
                    const now = GameRules.GetGameTime();
                    if (now - (BEX_STATE.spellMadnessIcdByKey[key] ?? -99) < 0.1) return true;
                    BEX_STATE.spellMadnessIcdByKey[key] = now;
                }
                const baseAmt =
                    inflictor !== undefined && !inflictor.IsNull()
                        ? math.min(
                              35,
                              Int.sv(
                                  inflictor,
                                  "madness",
                                  Int.val(madAb, "bex_madness_all_foes", "ability_draft_spell_damage_madness", 4),
                              ),
                          )
                        : Int.val(madAb, "bex_madness_all_foes", "madness_on_hit", 6);
                Int.applyCreatureMadness(owner, victim, madAb, baseAmt, true);
                return true;
            },
        });
        Oh.setOverhaulDamageHookActive("bex_madness_summon_bridge", BEX_STATE.activeBridgeCount > 0);
    }
}

// ============================================================================
// COMPONENT B: Ability 3 — Non-Channeling Radial `ot_bex_shriek`
// ============================================================================

function registerBexShriek(): void {
    @registerAbility("ot_bex_shriek")
    class ot_bex_shriek extends BaseAbility {
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(
                this.GetCaster(),
                Int.val(this, "bex_radial_shriek", "radial_blast_radius", 550),
            );
        }
        GetCastRange(): number {
            return this.GetAOERadius();
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;

            let carrier: CDOTA_BaseNPC = caster;
            let damageOwner: CDOTA_BaseNPC = caster;
            let damageAb: CDOTABaseAbility = this;

            if (caster.GetUnitName() === "npc_ot_bex_bogg_shuggoth") {
                // Mirrored Shriek attributes damage to the clone and cloned ability so
                // Bogg uses its own committed Spell Amp rather than the owner's live buffs.
                carrier = caster;
                damageOwner = caster;
                damageAb = this;
            } else if (Oh.isSyntheticOrProxyCast(caster)) {
                carrier = Oh.resolveTangibleAllyAnchor(caster);
                damageOwner = Oh.unwrapProxyOnly(caster);
                if (damageOwner !== caster) {
                    const ownerAb = damageOwner.FindAbilityByName("ot_bex_shriek");
                    if (ownerAb !== undefined && !ownerAb.IsNull()) {
                        damageAb = ownerAb;
                    }
                }
            }

            if (carrier === undefined || carrier.IsNull() || !carrier.IsAlive()) return;
            const dur = math.max(0.4, Int.val(damageAb, "bex_radial_shriek", "duration", 4.0));
            const baseRad = math.max(150, Int.val(damageAb, "bex_radial_shriek", "radial_blast_radius", 550));
            const rad = Tw.resolveUnitEffectiveRadius(carrier, baseRad);
            const cnt = math.max(1, math.floor(Int.val(damageAb, "bex_radial_shriek", "projectile_count", 20)));
            const waveDmg = math.max(0, Oh.getOverhaulVal(damageAb, "bex_radial_shriek", "damage"));
            const madPerWave = math.max(0, Int.val(damageAb, "bex_radial_shriek", "madness", 4));

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.emitCombatSound("Hero_Bex.Shriek.Cast", carrier, 0.12, 3);
            }
            carrier.AddNewModifier(damageOwner, damageAb, "modifier_ot_bex_shriek_radial", {
                duration: dur,
                dur,
                rad,
                cnt,
                dmg: waveDmg,
                mad: madPerWave,
            });
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_bex_shriek_radial")
    class modifier_ot_bex_shriek_radial extends BaseModifier {
        private visual?: BoggRoll;
        private ringFx?: ParticleID;
        private rad = 550;
        private waveDmg = 0;
        private madnessPerWave = 4;
        private wavesLeft = 20;
        private totalWaves = 20;
        private readonly txScratch: { dmg: number; rad: number } = { dmg: 0, rad: 550 };

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return true;
        }
        GetTexture(): string {
            return "bex_shriek";
        }
        private readVals(params?: { dur?: number; rad?: number; dmg?: number; mad?: number; cnt?: number }): number {
            const ab = this.GetAbility();
            const dur = math.max(0.4, params?.dur ?? Int.val(ab, "bex_radial_shriek", "duration", 4.0));
            const cnt = math.max(1, math.floor(params?.cnt ?? Int.val(ab, "bex_radial_shriek", "projectile_count", 20)));
            this.rad = math.max(150, params?.rad ?? Int.val(ab, "bex_radial_shriek", "radial_blast_radius", 550));
            this.waveDmg = math.max(0, params?.dmg ?? Oh.getOverhaulVal(ab, "bex_radial_shriek", "damage"));
            this.madnessPerWave = math.max(0, params?.mad ?? Int.val(ab, "bex_radial_shriek", "madness", 4));
            this.wavesLeft = cnt;
            this.totalWaves = cnt;
            return math.max(0.05, dur / cnt);
        }
        AddCustomTransmitterData(): { dmg: number; rad: number } {
            this.txScratch.dmg = this.waveDmg;
            this.txScratch.rad = this.rad;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data?: { dmg?: number; rad?: number }): void {
            const u = unpackNumbers(data);
            if (u?.dmg !== undefined) this.waveDmg = u.dmg;
            if (u?.rad !== undefined) this.rad = u.rad;
        }
        OnCreated(params?: { dur?: number; rad?: number; dmg?: number; mad?: number; cnt?: number }): void {
            const interval = this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.SetHasCustomTransmitterData(true);
            this.SendBuffRefreshToClients();
            const p = this.GetParent();
            if (p !== undefined && !p.IsNull()) {
                const ringFx = Oh.createSpellParticle(
                    "particles/econ/events/fall_2022/teleport/teleport_start_fall2022_ring.vpcf",
                    ParticleAttachment.ABSORIGIN_FOLLOW,
                    p,
                );
                ParticleManager.SetParticleControl(ringFx, 5, Vector(this.rad, 0, 0));
                this.ringFx = ringFx;
                this.AddParticle(ringFx, false, false, -1, false, false);
            }
            this.fireWave();
            if (this.wavesLeft > 0) {
                this.StartIntervalThink(interval);
            }
        }
        OnRefresh(params?: { dur?: number; rad?: number; dmg?: number; mad?: number; cnt?: number }): void {
            const interval = this.readVals(params);
            if (!Tw.IS_SRV) return;
            this.SendBuffRefreshToClients();
            if (this.ringFx !== undefined) {
                ParticleManager.SetParticleControl(this.ringFx, 5, Vector(this.rad, 0, 0));
            }
            this.fireWave();
            this.StartIntervalThink(this.wavesLeft > 0 ? interval : -1);
        }
        private fireWave(): void {
            const p = this.GetParent();
            const damageCaster = this.GetCaster();
            if (
                p === undefined ||
                p.IsNull() ||
                !p.IsAlive() ||
                damageCaster === undefined ||
                damageCaster.IsNull() ||
                !Oh.isActiveCombatOrFreePractice(p, false)
            ) {
                this.Destroy();
                return;
            }
            const center = p.GetAbsOrigin();
            const visual = boggVisual(p);
            if (this.visual !== visual) {
                this.visual?.shriek(false);
                this.visual = visual;
                visual?.shriek(true);
            }
            visual?.move(center.x, center.y, center.z);
            const madnessOwner =
                damageCaster.GetUnitName() === "npc_ot_bex_bogg_shuggoth"
                    ? Int.resolveBexSummonOwner(damageCaster)
                    : damageCaster;
            const fxOwn = Int.fxOwner(madnessOwner);
            if (this.wavesLeft === this.totalWaves || (this.wavesLeft & 1) === 0) {
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/teleport/teleport_rune_start_pulse_fall2022.vpcf",
                    pos: center,
                    owner: fxOwn,
                });
            }

            const ab = this.GetAbility();
            const madAb =
                madnessOwner.FindAbilityByName("bex_madness") ??
                UnitStateSoA.boggInheritance[Oh.entIdxOf(madnessOwner)]?.madness;
            const enemies = Oh.queryOverhaulEnemies(damageCaster.GetTeamNumber(), center, this.rad, true);
            for (let i = 0; i < enemies.length; i++) {
                const e = enemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                if (Tw.allowImpactFx(i)) {
                    Oh.burstFx({
                        path: "particles/econ/events/spring_2021/blink_dagger_spring_2021_end_lvl2_moonshard.vpcf",
                        ent: e,
                        owner: fxOwn,
                    });
                }
                Oh.dealOverhaulSpellDamage(damageCaster, e, ab, this.waveDmg, DamageTypes.MAGICAL);
                if (!e.IsNull() && e.IsAlive() && this.madnessPerWave > 0) {
                    Int.applyCreatureMadness(madnessOwner, e, madAb, this.madnessPerWave, false, false, true);
                }
            }
            if (enemies.length > 0) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.emitCombatSound("Hero_Bex.Shriek.Impact", p, 0.35, 2);
                }
            }
            this.wavesLeft -= 1;
            if (this.wavesLeft <= 0) {
                this.StartIntervalThink(-1);
            }
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            this.fireWave();
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.ringFx = undefined;
            this.visual?.shriek(false);
            this.visual = undefined;
            const p = this.GetParent();
            const hub = Tw.getItemEventHub();
            if (p !== undefined && !p.IsNull() && hub !== undefined) {
                hub.emitCombatSound("Hero_Bex.Shriek.End", p, 0.15, 2);
            }
        }
        DeclareFunctions(): ModifierFunction[] {
            return (BEX.shriekFuncs ??= [ModifierFunction.TOOLTIP, ModifierFunction.TOOLTIP2]);
        }
        OnTooltip(): number {
            return this.waveDmg;
        }
        OnTooltip2(): number {
            return this.rad;
        }
    }
}

// ============================================================================
// COMPONENT C: Ultimate — Spell-Mirroring `Bogg Shuggoth` (`ot_bex_howling_mass`)
// ============================================================================

/** Each live body owns its duplicate window and pending casts. Use the
 * actual modifier as the event-hub subscription so teardown and death
 * pruning release the listener even if the entity index is reused. */
class CastMirror {
    private running = false;
    private epoch = -1;
    private pending?: PendingMirror[];
    private lastAt?: Record<string, number | undefined>;

    constructor(
        private readonly owner: CDOTA_BaseNPC,
        private readonly clone: CDOTA_BaseNPC,
        private readonly host: CDOTA_Buff,
        private readonly spiritBear: boolean,
    ) {}

    start(): void {
        if (!Tw.IS_SRV || this.running || this.owner === this.clone || this.host.IsNull() ||
            this.clone.IsNull() || this.owner.IsNull() || this.host.GetParent() !== this.clone) return;
        const hub = Tw.getItemEventHub();
        if (!hub) return;
        this.running = true;
        this.epoch = Tw.itemRoundEpoch();
        const listener = this;
        hub.subscribeSource(this.owner, "ON_ABILITY_FULLY_CAST", this.host, function (this: CDOTA_Buff, event: ModifierAbilityEvent) {
            listener.onOwnerCast(event);
        }, true);
        hub.subscribeSource(this.clone, "ON_ABILITY_FULLY_CAST", this.host, function (this: CDOTA_Buff, event: ModifierAbilityEvent) {
            listener.onCloneCast(event);
        }, true);
    }

    stop(): void {
        if (!this.running) return;
        this.running = false;
        this.pending = undefined;
        this.lastAt = undefined;
        const hub = Tw.getItemEventHub();
        if (!hub) return;
        if (!this.owner.IsNull()) hub.unsubscribeMod(this.owner, this.host);
        if (!this.clone.IsNull()) hub.unsubscribeMod(this.clone, this.host);
    }

    private hasQueuedForAbility(abName: string): boolean {
        const list = this.pending;
        if (!list) return false;
        for (let i = 0; i < list.length; i++) {
            const item = list[i];
            if (!item.source.IsNull() && item.source.GetAbilityName() === abName) return true;
        }
        return false;
    }

    private onCloneCast(params: ModifierAbilityEvent): void {
        const ab = params?.ability;
        if ((params.unit !== undefined && params.unit !== this.clone) || !ab || ab.IsNull()) return;
        if (
            !this.clone.IsNull() &&
            this.clone.IsAlive() &&
            typeof applyHeroAbilityCastEffects === "function" &&
            !(typeof this.clone.HasModifier === "function" && this.clone.HasModifier("modifier_ot_oh_hero_ability_casts"))
        ) {
            applyHeroAbilityCastEffects(this.clone, ab, params.target);
        }
        const pending = this.pending;
        if (!pending) return;
        const abName = ab.GetAbilityName();
        for (let i = 0; i < pending.length; i++) {
            const cast = pending[i];
            if (cast.dispatched) continue;
            if (
                !cast.source.IsNull() &&
                (cast.waitingOn !== undefined ? cast.waitingOn === ab : cast.source.GetAbilityName() === abName)
            ) {
                cast.dispatched = true;
                // Let the engine finish its cooldown write before clearing it for the echo.
                Oh.scheduleOverhaulTimer(0, () => {
                    this.dispatchPending(cast, false);
                    return undefined;
                });
                return;
            }
        }
    }
    private dispatchPending(cast: PendingMirror, expired: boolean): void {
        if (expired && cast.dispatched) return;
        const list = this.pending;
        if (!list) return;
        const index = list.indexOf(cast);
        if (index < 0) return;
        list.splice(index, 1);
        cast.dispatched = true;
        const clone = this.clone;
        if (!this.running || this.host.IsNull() || clone.IsNull() || cast.source.IsNull()) return;
        if (
            cast.waitingOn !== undefined &&
            (cast.waitingOn.IsNull() || clone.FindAbilityByName(cast.source.GetAbilityName()) !== cast.waitingOn)
        ) {
            return;
        }
        if (expired) {
            // An interrupted windup can omit the completion event. Check
            // once at expiry, never repeatedly while the cast is pending.
            const active = clone.GetCurrentActiveAbility();
            if (active && !active.IsNull() && active.GetAbilityName() === cast.source.GetAbilityName()) return;
        } else if (GameRules.GetGameTime() > cast.until) return;
        Int.executeMirroredCast(clone, this.owner, cast, this.spiritBear);
    }
    private onOwnerCast(params: ModifierAbilityEvent): void {
        if (!this.running || params === undefined || this.host.IsNull() || this.epoch !== Tw.itemRoundEpoch()) return;
        const clone = this.clone;
        const owner = this.owner;
        const srcAb = params.ability;
        if (
            (params.unit !== undefined && params.unit !== owner) ||
            clone.IsNull() ||
            !clone.IsAlive() ||
            clone.IsStunned() ||
            clone.IsSilenced() ||
            clone.IsHexed() ||
            owner.IsNull() ||
            !owner.IsAlive() ||
            srcAb === undefined ||
            srcAb.IsNull()
        ) {
            return;
        }
        if (srcAb.IsItem() || srcAb.IsPassive() || srcAb.IsToggle()) return;
        if (srcAb.GetAbilityType() === AbilityTypes.ULTIMATE) return;
        const beh = getSafeBehaviorBits(srcAb);
        if ((beh & (AbilityBehavior.PASSIVE | AbilityBehavior.TOGGLE | AbilityBehavior.AURA)) !== 0) return;

        const abName = srcAb.GetAbilityName();
        const rank = srcAb.GetLevel();
        if (abName === "" || rank <= 0 || BEX.mirrorExcludedAbilities[abName] === true || abName.indexOf("item_") === 0 ||
            owner.FindAbilityByName(abName) !== srcAb) return;

        const now = GameRules.GetGameTime();
        const stampMap = (this.lastAt ??= {});
        if (stampMap[abName] !== undefined && now - stampMap[abName]! < boggValue("mirror_duplicate_window")) return;
        stampMap[abName] = now;
        const target = params.target ?? srcAb.GetCursorTarget();
        const vector = (beh & AbilityBehavior.VECTOR_TARGETING) !== 0 ? Oh.consumeVectorTargetPosition(srcAb) : undefined;
        const cp = vector && target && !target.IsNull() && (beh & AbilityBehavior.UNIT_TARGET) !== 0
            ? target.GetAbsOrigin() : srcAb.GetCursorPosition();
        const delay = boggValue("mirror_pending_duration");
        const cast: PendingMirror = {
            source: srcAb,
            rank,
            target,
            point: cp && (cp.x !== 0 || cp.y !== 0 || cp.z !== 0) ? Vector(cp.x, cp.y, cp.z) : undefined,
            vector,
            epoch: this.epoch,
            until: now + delay,
        };
        const active = clone.GetCurrentActiveAbility();
        const activeSame = active !== undefined && !active.IsNull() && active.GetAbilityName() === abName;
        if (abName !== "ot_bex_shriek" && (activeSame || this.hasQueuedForAbility(abName))) {
            cast.waitingOn = activeSame ? active : clone.FindAbilityByName(abName);
            (this.pending ??= []).push(cast);
            Oh.scheduleOverhaulTimer(delay, () => {
                this.dispatchPending(cast, true);
                return undefined;
            });
            return;
        }
        Int.executeMirroredCast(clone, this.owner, cast, this.spiritBear);
    }
}

/** The Bear receives the cast listener only. Its owning modifier controls
 * stats, mana cost and lifetime independently from Bogg. */
export class SpiritBearMirror extends CastMirror {
    constructor(owner: CDOTA_BaseNPC, bear: CDOTA_BaseNPC, host: CDOTA_Buff) {
        super(owner, bear, host, true);
    }
}

function registerBexHowlingMass(): void {
    @registerAbility("ot_bex_howling_mass")
    class ot_bex_howling_mass extends BaseAbility {
        GetAOERadius(): number {
            return Tw.resolveUnitEffectiveRadius(this.GetCaster(), boggValue("damage_radius", this));
        }
        OnSpellStart(): void {
            if (!Tw.IS_SRV) return;
            const caster = this.GetCaster();
            if (caster === undefined || caster.IsNull()) return;
            const owner = Oh.unwrapProxyOnly(caster);
            const anchor = Oh.resolveTangibleAllyAnchor(owner);
            if (anchor === undefined || anchor.IsNull()) return;

            const dur = boggValue("duration", this);
            const cloneHpPct = boggValue("clone_hp_pct", this);
            const shieldBase = boggValue("shield_base", this);
            const slowRes = boggValue("slow_resistance", this);
            const moveSpeed = boggValue("move_speed", this);
            const dmgRad = boggValue("damage_radius", this);
            const tickRate = boggValue("damage_tick_rate", this);
            const dps = boggValue("damage_per_second", this);
            const madPerSec = boggValue("madness_per_second", this);
            const shardThresh = boggValue("shard_horror_threshold", this);
            const spawnDistance = boggValue("spawn_distance");
            const aPos = anchor.GetAbsOrigin();
            const nearEnemies = Oh.queryOverhaulEnemies(owner.GetTeamNumber(), aPos, boggValue("chase_distance"), false);
            const nearEnemy = Oh.pickClosestEnemy(nearEnemies, aPos.x, aPos.y);
            let dirX: number;
            let dirY: number;
            if (nearEnemy !== undefined) {
                const ep = nearEnemy.GetAbsOrigin();
                const dx = ep.x - aPos.x;
                const dy = ep.y - aPos.y;
                const dist = math.sqrt(dx * dx + dy * dy);
                if (dist > 10) {
                    dirX = dx / dist;
                    dirY = dy / dist;
                } else {
                    const fwd = anchor.GetForwardVector();
                    dirX = fwd.x;
                    dirY = fwd.y;
                }
            } else {
                const fwd = anchor.GetForwardVector();
                dirX = fwd.x;
                dirY = fwd.y;
            }
            const rawSpawn = GetGroundPosition(Vector(aPos.x + dirX * spawnDistance, aPos.y + dirY * spawnDistance, aPos.z), anchor);
            const cloneHp = math.max(
                boggValue("minimum_hp"),
                anchor.GetMaxHealth() * (cloneHpPct * 0.01),
            );
            const effShieldBase = math.max(0, shieldBase);
            const cloneArmor = anchor.GetPhysicalArmorValue(false);
            const mrReader = anchor as unknown as { Script_GetMagicalArmorValue?: (inflictor?: object) => number };
            const floorMr = boggValue("resistance_floor");
            const rawMr = mrReader.Script_GetMagicalArmorValue?.(undefined) ?? floorMr * 0.01;
            const cloneMr = math.min(boggValue("resistance_cap"), math.max(floorMr, rawMr * 100));
            const cloneAtkMin = math.max(Oh.hook.summonMinAttack, anchor.GetBaseDamageMin());
            const cloneAtkMax = math.max(cloneAtkMin, anchor.GetBaseDamageMax());

            const clone = Oh.spawnRoundBoundSummon(
                owner,
                "npc_ot_bex_bogg_shuggoth",
                rawSpawn,
                dur,
                cloneHp,
                cloneAtkMin,
                cloneAtkMax,
                cloneArmor,
                true,
            );
            if (clone === undefined || clone.IsNull()) return;
            const cloneIdx = Oh.entIdxOf(clone);
            const ownerIdx = Oh.entIdxOf(owner);
            if (cloneIdx >= 0 && ownerIdx >= 0) {
                UnitStateSoA.summonOwnerEntIdx[cloneIdx] = ownerIdx;
            }

            Oh.inheritOverhaulEnemyFlag(clone, owner);
            const model = summonModel("npc_ot_bex_bogg_shuggoth", "models/heroes/bex/bex_ultimate.vmdl");
            if (clone.GetModelName() !== model) {
                clone.SetOriginalModel(model);
                clone.SetModel(model);
            }
            clone.SetAttackCapability(UnitAttackCapability.NO_ATTACK);
            clone.SetBaseMagicalResistanceValue(cloneMr);
            clone.SetBaseMoveSpeed(moveSpeed);
            clone.SetMaxMana(Oh.hook.boggMana);
            clone.SetMana(Oh.hook.boggMana);

            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.displaceUnitAirSafe(clone, rawSpawn, aPos);
            }
            clone.SetForwardVector(Vector(dirX, dirY, 0));

            // Sync native Madness, spell overrides, attribute Spell Amp damping & Scepter/Shard states for mirrored casts:
            let cMad = clone.FindAbilityByName("bex_madness");
            if (cMad === undefined || cMad.IsNull()) {
                cMad = clone.AddAbility("bex_madness");
            }
            if (cMad !== undefined && !cMad.IsNull() && cMad.GetLevel() < 1) {
                cMad.SetLevel(1);
            }
            const hasScepter =
                owner.HasScepter() ||
                owner.HasModifier("modifier_item_ultimate_scepter_consumed") ||
                owner.HasModifier("modifier_item_ultimate_scepter") ||
                anchor.HasScepter() ||
                anchor.HasModifier("modifier_item_ultimate_scepter_consumed") ||
                anchor.HasModifier("modifier_item_ultimate_scepter");
            if (hasScepter) {
                clone.AddNewModifier(owner, undefined, "modifier_item_ultimate_scepter_consumed", {
                    bonus_all_stats: 0,
                    bonus_health: 0,
                    bonus_mana: 0,
                });
            }
            if (owner.HasModifier("modifier_item_aghanims_shard") || anchor.HasModifier("modifier_item_aghanims_shard")) {
                clone.AddNewModifier(owner, undefined, "modifier_item_aghanims_shard", {});
            }

            Oh.burstFx({
                path: "particles/econ/events/fall_2022/teleport/teleport_fall2022_end_rune_setup_pulse.vpcf",
                pos: clone.GetAbsOrigin(),
                owner: Int.fxOwner(owner),
            });
            if (hub !== undefined) {
                hub.emitCombatSound("Hero_Bex.HowlingMass.Cast", clone, 0.15, 2);
            }

            clone.AddNewModifier(owner, this, "modifier_ot_bex_bogg_clone", {
                duration: dur,
                dr: dmgRad,
                tr: tickRate,
                dps,
                mps: madPerSec,
                sr: slowRes,
                st: shardThresh,
                sb: effShieldBase,
            });

            // Scepter fold (4+2): automatically erupt a Bex Tendril near the nearest enemy (zero D/F button).
            if (hasScepter && Oh.isActiveCombatOrFreePractice(owner, false)) {
                const tendrilPos = nearEnemy !== undefined && !nearEnemy.IsNull() && nearEnemy.IsAlive()
                    ? GetGroundPosition(nearEnemy.GetAbsOrigin(), owner)
                    : rawSpawn;
                const [tOk, tendril] = pcall(FFI.createUnit, "npc_dota_bex_tendril", tendrilPos, owner, owner.GetTeamNumber());
                if (tOk && tendril !== undefined && !tendril.IsNull()) {
                    Oh.inheritOverhaulEnemyFlag(tendril, owner);
                    tendril.SetMaximumGoldBounty(0);
                    tendril.SetMinimumGoldBounty(0);
                    tendril.SetDeathXP(0);
                    tendril.SetIdleAcquire(true);
                    const minDur = math.max(1, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_min_duration", 8));
                    const tendrilDur = math.max(minDur, dur);
                    const tendrilDmgPct = math.max(1, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_dmg_pct", 125));
                    const tendrilInterval = math.max(0.4, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_interval", 1.5));
                    const tendrilSearch = math.max(200, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_search_radius", 800));
                    const tendrilSlamRad = Tw.resolveUnitEffectiveRadius(
                        owner,
                        math.max(100, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_slam_radius", 225)),
                    );
                    const tendrilStun = math.max(0, Int.val(this, "bex_bogg_clone_summon", "scepter_tendril_stun", 0.35));
                    tendril.AddNewModifier(owner, this, "modifier_kill", { duration: tendrilDur });
                    tendril.AddNewModifier(owner, this, "modifier_ot_oh_bex_tendril_ai", {
                        duration: tendrilDur,
                        dmg: math.max(1, dps * (tendrilDmgPct * 0.01)),
                        mad: madPerSec,
                        iv: tendrilInterval,
                        sr: tendrilSearch,
                        rad: tendrilSlamRad,
                        st: tendrilStun,
                    });
                    Oh.registerTransientOverhaulEntity(tendril);
                    Oh.burstFx({
                        path: "particles/econ/events/fall_2022/forcestaff/forcestaff_ground_crack_darken_fall2022.vpcf",
                        pos: tendrilPos,
                        owner: Int.fxOwner(owner),
                    });
                }
            }
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_bex_bogg_clone")
    class modifier_ot_bex_bogg_clone extends BaseModifier {
        private dmgRad = 0;
        private tickRate = 0;
        private dps = 0;
        private madPerSec = 0;
        private slowRes = 0;
        private shardThresh = 0;
        private shardCap = 0;
        private chaseDistance = 0;
        private returnDistanceSq = 0;
        private mirrorRange = 0;
        private ownerSpellAmp = 0;
        private ownerAoeBonus = 0;
        private upgrade?: string;
        private madness?: CDOTABaseAbility;
        private mirror?: CastMirror;
        private pulseScratch?: Tw.EnemyPulse;
        private roll?: BoggRoll;
        private auraFx?: ParticleID;
        private epoch = -1;
        private barrierCur = 0;
        private barrierMax = 0;
        private shardDmgAccum = 0;
        private shardSpawnsDone = 0;
        private watchedOwner: CDOTA_BaseNPC | undefined;
        private trackedClone: CDOTA_BaseNPC | undefined;
        private readonly txScratch: { sa: number; dps: number; bm: number; bc: number; aoe: number } = {
            sa: 0,
            dps: 0,
            bm: 0,
            bc: 0,
            aoe: 0,
        };

        IsHidden(): boolean {
            return false;
        }
        IsBuff(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        GetTexture(): string {
            return "bex_howling_mass";
        }
        private effectiveDmgRad(): number {
            return math.max(100, this.dmgRad + this.ownerAoeBonus);
        }
        public inherit(next: BoggInheritance, initial: boolean): void {
            const clone = this.trackedClone;
            if (!Tw.IS_SRV || !clone || clone.IsNull() || this.watchedOwner !== next.owner) return;
            const idx = Oh.entIdxOf(clone);
            if (idx < 0) return;
            this.madness = next.madness;
            const changed = next.amp !== this.ownerSpellAmp || next.area !== this.ownerAoeBonus;
            if (initial || changed || this.upgrade !== next.upgrade || UnitStateSoA.attrSpellAmpFrac[idx] !== next.attr) {
                UnitStateSoA.attrSpellAmpFrac[idx] = next.attr;
                UnitStateSoA.buildRevision[idx] = (UnitStateSoA.buildRevision[idx] ?? 0) + 1;
            }
            this.ownerSpellAmp = next.amp;
            this.ownerAoeBonus = next.area;
            if (this.auraFx !== undefined) {
                ParticleManager.SetParticleControl(this.auraFx, 2, Vector(this.effectiveDmgRad(), 0, 0));
            }
            if (initial || this.upgrade !== next.upgrade) {
                this.upgrade = next.upgrade;
                Int.syncCloneSpellOverrides(clone, next);
            }
            if (!initial && changed) this.SendBuffRefreshToClients();
        }
        OnCreated(params?: {
            dr?: number;
            tr?: number;
            dps?: number;
            mps?: number;
            sr?: number;
            st?: number;
            sb?: number;
        }): void {
            const ab = this.GetAbility();
            this.dmgRad = params?.dr ?? boggValue("damage_radius", ab);
            this.tickRate = params?.tr ?? boggValue("damage_tick_rate", ab);
            this.dps = params?.dps ?? boggValue("damage_per_second", ab);
            this.madPerSec = params?.mps ?? boggValue("madness_per_second", ab);
            this.slowRes = params?.sr ?? boggValue("slow_resistance", ab);
            this.shardThresh = params?.st ?? boggValue("shard_horror_threshold", ab);
            this.shardCap = boggValue("shard_horror_cap");
            this.chaseDistance = boggValue("chase_distance");
            const back = boggValue("return_distance");
            this.returnDistanceSq = back * back;
            this.mirrorRange = boggValue("mirror_cast_range_bonus");
            if (!Tw.IS_SRV) return;

            this.SetHasCustomTransmitterData(true);
            const clone = this.GetParent();
            const owner = this.GetCaster();
            if (clone === undefined || clone.IsNull() || owner === undefined || owner.IsNull()) {
                this.Destroy();
                return;
            }
            this.watchedOwner = owner;
            this.trackedClone = clone;
            this.epoch = Tw.itemRoundEpoch();
            Int.registerBoggClone(owner, clone);
            const bridge = Oh.getRosterBridgeLazy();
            if (bridge && typeof bridge.mountBoggRoll === "function") {
                this.roll = bridge.mountBoggRoll(
                    clone, boggValue("roll_radius"), boggValue("roll_tumble_ratio"), boggValue("roll_start_tilt"),
                );
            }
            const idx = Oh.entIdxOf(owner);
            const next = UnitStateSoA.boggInheritance[idx] ??= Int.snapshot(owner);
            this.inherit(next, true);
            const initBarrier = math.max(0, params?.sb ?? 0);
            this.barrierCur = initBarrier;
            this.barrierMax = initBarrier;
            this.shardDmgAccum = 0;
            this.shardSpawnsDone = 0;
            this.SendBuffRefreshToClients();

            const auraFx = Oh.createSpellParticle(
                "particles/units/heroes/hero_bex/bex_howling_mass_aura.vpcf",
                ParticleAttachment.ABSORIGIN_FOLLOW,
                clone,
            );
            ParticleManager.SetParticleControl(auraFx, 2, Vector(this.effectiveDmgRad(), 0, 0));
            this.auraFx = auraFx;
            this.AddParticle(auraFx, false, false, -1, false, false);

            this.mirror = new CastMirror(owner, clone, this, false);
            this.mirror.start();
            Tw.getItemEventHub()?.subscribeTarget(clone, "ON_TAKEDAMAGE", this, this.onCloneTakeDamage, true);
            this.StartIntervalThink(this.tickRate);
        }
        AddCustomTransmitterData(): { sa: number; dps: number; bm: number; bc: number; aoe: number } {
            this.txScratch.sa = this.ownerSpellAmp;
            this.txScratch.dps = this.dps;
            this.txScratch.bc = this.barrierCur;
            this.txScratch.bm = this.barrierMax;
            this.txScratch.aoe = this.ownerAoeBonus;
            return packNumbers(this.txScratch);
        }
        HandleCustomTransmitterData(data: { sa?: number; dps?: number; bm?: number; bc?: number; aoe?: number }): void {
            data = unpackNumbers(data);
            if (data?.sa !== undefined) this.ownerSpellAmp = data.sa;
            if (data?.dps !== undefined) this.dps = data.dps;
            if (data?.bm !== undefined) this.barrierMax = data.bm;
            if (data?.bc !== undefined) this.barrierCur = data.bc;
            if (data?.aoe !== undefined) this.ownerAoeBonus = data.aoe;
        }
        private ownerHasShard(owner: CDOTA_BaseNPC): boolean {
            if (owner.HasModifier("modifier_item_aghanims_shard")) return true;
            const anchor = Oh.resolveTangibleAllyAnchor(owner);
            return anchor !== owner && !anchor.IsNull() && anchor.HasModifier("modifier_item_aghanims_shard");
        }
        private advanceShardDamage(
            clone: CDOTA_BaseNPC,
            owner: CDOTA_BaseNPC,
            dmgAmount: number,
            deferSpawn: boolean,
        ): void {
            if (dmgAmount <= 0 || this.shardThresh <= 0 || this.shardSpawnsDone >= this.shardCap || !this.ownerHasShard(owner)) return;
            this.shardDmgAccum += dmgAmount;
            if (this.shardDmgAccum < this.shardThresh) return;
            const ab = this.GetAbility();
            const originPos = clone.GetAbsOrigin();
            this.roll?.move(originPos.x, originPos.y, originPos.z);
            while (this.shardDmgAccum >= this.shardThresh && this.shardSpawnsDone < this.shardCap) {
                this.shardDmgAccum -= this.shardThresh;
                this.shardSpawnsDone += 1;
                const spawnIdx = this.shardSpawnsDone;
                if (deferSpawn) {
                    const snapPos = Vector(originPos.x, originPos.y, originPos.z);
                    const epoch = this.epoch;
                    Oh.scheduleOverhaulTimer(0.01, () => {
                        if (!owner.IsNull() && epoch === Tw.itemRoundEpoch()) {
                            Int.spawnShardCosmicHorror(clone, owner, ab, spawnIdx, snapPos);
                        }
                        return undefined;
                    });
                } else {
                    Int.spawnShardCosmicHorror(clone, owner, ab, spawnIdx, originPos);
                }
            }
        }
        private onCloneTakeDamage(params: ModifierInstanceEvent): void {
            if (!Tw.IS_SRV || params === undefined) return;
            const dmg = params.damage ?? 0;
            if (dmg <= 0) return;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined && hub.isReflectOrHpLoss(params.damage_flags)) return;
            const clone = this.GetParent();
            const owner = this.watchedOwner;
            if (clone === undefined || clone.IsNull() || owner === undefined || owner.IsNull()) return;
            this.advanceShardDamage(clone, owner, dmg, false);
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const clone = this.GetParent();
            const owner = this.watchedOwner;
            if (clone === undefined || clone.IsNull() || !clone.IsAlive()) {
                this.Destroy();
                return;
            }
            const anchor = owner !== undefined && !owner.IsNull() ? Oh.resolveTangibleAllyAnchor(owner) : undefined;
            if (
                owner === undefined ||
                owner.IsNull() ||
                !owner.IsAlive() ||
                anchor === undefined ||
                anchor.IsNull() ||
                !anchor.IsAlive() ||
                this.epoch !== Tw.itemRoundEpoch() ||
                !Oh.isActiveCombatOrFreePractice(anchor, false)
            ) {
                this.Destroy();
                if (!clone.IsNull() && clone.IsAlive()) clone.ForceKill(false);
                Oh.safeRemoveOverhaulUnit(clone);
                return;
            }

            const uPos = clone.GetAbsOrigin();
            // Reconcile forced relocations that omit a movement event.
            this.roll?.move(uPos.x, uPos.y, uPos.z);
            const canRoll = !clone.IsChanneling() && clone.GetCurrentActiveAbility() === undefined &&
                !clone.IsStunned() && !clone.IsRooted() && !clone.IsHexed();
            const effRad = this.effectiveDmgRad();
            // The outer pulse owns its scratch until all damage callbacks
            // finish. A synchronous nested pulse cannot overwrite the list.
            const pulse: Tw.EnemyPulse = this.pulseScratch ?? { targets: [] };
            this.pulseScratch = undefined;
            Oh.queryOverhaulEnemyPulse(owner.GetTeamNumber(), uPos, effRad, canRoll ? this.chaseDistance : 0, pulse);
            if (canRoll) {
                const chaseTgt = pulse.nearest;
                if (chaseTgt !== undefined) {
                    clone.MoveToPosition(chaseTgt.GetAbsOrigin());
                } else {
                    const ap = anchor.GetAbsOrigin();
                    const dx = ap.x - uPos.x;
                    const dy = ap.y - uPos.y;
                    if (dx * dx + dy * dy > this.returnDistanceSq) {
                        clone.MoveToPosition(ap);
                    }
                }
            }

            // Chew Aura attributes damage to the clone so Bogg uses its committed permanent Spell Amp snapshot.
            const ab = this.GetAbility();
            const madAb = this.madness && !this.madness.IsNull() ? this.madness : undefined;
            const tickDmg = this.dps * this.tickRate;
            const tickMad = this.madPerSec * this.tickRate;
            const fxOwn = Int.fxOwner(owner);
            const chewEnemies = pulse.targets;
            this.roll?.bite(chewEnemies.length > 0);
            for (let i = 0; i < chewEnemies.length; i++) {
                const e = chewEnemies[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                Oh.dealOverhaulSpellDamage(clone, e, ab, tickDmg, DamageTypes.MAGICAL);
                if (this.IsNull() || this.trackedClone !== clone || clone.IsNull() || owner.IsNull()) return;
                if (!e.IsNull() && Tw.allowImpactFx(i)) {
                    const ep = e.GetAbsOrigin();
                    Oh.burstFx({
                        path: "particles/units/heroes/hero_bex/bex_howling_mass_damage.vpcf",
                        pos: Vector(ep.x, ep.y, ep.z + 48),
                        extraPosCps: [1, 2],
                        owner: fxOwn,
                    });
                }
                if (!e.IsNull() && e.IsAlive() && tickMad > 0) {
                    Int.applyCreatureMadness(owner, e, madAb, tickMad, false, true, true);
                }
            }
            if (chewEnemies.length > 0) {
                const hub = Tw.getItemEventHub();
                if (hub !== undefined) {
                    hub.emitCombatSound("Hero_Bex.HowlingMass.Damage", clone, 0.45, 2);
                }
            }
            pulse.nearest = undefined;
            pulse.targets.length = 0;
            this.pulseScratch = pulse;
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            releaseAmount(this);
            const clone = this.trackedClone ?? this.GetParent();
            const owner = this.watchedOwner;
            this.auraFx = undefined;
            this.roll?.release();
            this.roll = undefined;
            this.mirror?.stop();
            this.mirror = undefined;
            this.pulseScratch = undefined;
            this.trackedClone = undefined;
            this.watchedOwner = undefined;
            this.madness = undefined;
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.unsubscribeMod(clone, this);
            }
            const idx = Oh.entIdxOf(clone);
            if (idx >= 0) {
                UnitStateSoA.attrSpellAmpFrac[idx] = 0;
                UnitStateSoA.buildRevision[idx] = (UnitStateSoA.buildRevision[idx] ?? 0) + 1;
            }
            Int.unregisterBoggClone(clone, owner);
            if (clone !== undefined && !clone.IsNull()) {
                Oh.burstFx({
                    path: "particles/econ/events/fall_2022/shivas/shivas_guard_fall2022_active_black.vpcf",
                    pos: clone.GetAbsOrigin(),
                    radiusCp: 1,
                    radius: this.effectiveDmgRad(),
                    owner: Int.fxOwner(owner),
                });
                if (hub !== undefined) {
                    hub.emitCombatSound("Hero_Bex.HowlingMass.End", clone, 0.15, 2);
                }
            }
        }
        OnUnitMoved(event: ModifierUnitEvent): void {
            // The engine supplies the position. Filter by handle before doing
            // any work, including during another Bogg's mirrored cast.
            if (event.unit !== this.trackedClone || !this.roll) return;
            const pos = event.new_pos;
            if (pos !== undefined) this.roll.move(pos.x, pos.y, pos.z);
        }
        OnStateChanged(event: ModifierUnitEvent): void {
            if (event.unit === this.trackedClone) this.roll?.syncAppearance();
        }
        DeclareFunctions(): ModifierFunction[] {
            if (BEX.boggCloneFuncs) return BEX.boggCloneFuncs;
            const funcs = [
                ModifierFunction.INCOMING_DAMAGE_CONSTANT,
                ModifierFunction.SPELL_AMPLIFY_PERCENTAGE,
                ModifierFunction.AOE_BONUS_CONSTANT_STACKING,
                ModifierFunction.SLOW_RESISTANCE_STACKING,
                ModifierFunction.CAST_RANGE_BONUS_STACKING,
                ModifierFunction.TOOLTIP,
                ModifierFunction.TOOLTIP2,
            ];
            if (Tw.IS_SRV) funcs.push(ModifierFunction.ON_UNIT_MOVED, ModifierFunction.ON_STATE_CHANGED);
            return (BEX.boggCloneFuncs = funcs);
        }
        GetModifierIncomingDamageConstant(event: ModifierAttackEvent): number {
            if (!Tw.IS_SRV) {
                const cur = this.barrierCur;
                if (cur <= 0) return 0;
                const maxBar = this.barrierMax > 0 ? math.max(this.barrierMax, cur) : cur;
                const ev = event as (ModifierAttackEvent & { report_max?: boolean | number }) | undefined;
                return ev !== undefined && ev.report_max ? maxBar : cur;
            }
            if (this.barrierCur <= 0 || event === undefined) return 0;
            const flags = event.damage_flags ?? 0;
            if ((flags & (DamageFlag.HPLOSS | DamageFlag.REFLECTION)) !== 0) return 0;
            const dmg = event.damage ?? 0;
            if (dmg <= 0) return 0;
            const absorbed = math.min(this.barrierCur, dmg);
            this.barrierCur = math.max(0, this.barrierCur - absorbed);
            queueAmountRefresh(this);
            const clone = this.GetParent();
            const owner = this.watchedOwner;
            if (absorbed > 0 && clone !== undefined && !clone.IsNull() && owner !== undefined && !owner.IsNull()) {
                this.advanceShardDamage(clone, owner, absorbed, true);
            }
            return -absorbed;
        }
        GetModifierSpellAmplify_Percentage(): number {
            return this.ownerSpellAmp;
        }
        GetModifierAoEBonusConstantStacking(): number {
            // Slot drivers currently expose no per-spell area contribution.
            // No mutable cast bonus can leak into a later or failed order.
            return this.ownerAoeBonus;
        }
        GetModifierSlowResistance_Stacking(): number {
            return this.slowRes;
        }
        GetModifierCastRangeBonusStacking(): number {
            return this.mirrorRange;
        }
        OnTooltip(): number {
            return this.dps;
        }
        OnTooltip2(): number {
            return this.ownerSpellAmp;
        }
    }

    @registerModifier(MOD_FILE, "modifier_ot_oh_bex_tendril_ai")
    class modifier_ot_oh_bex_tendril_ai extends BaseModifier {
        private slamDmg = 0;
        private madPerHit = 1;
        private searchRad = 800;
        private slamRad = 225;
        private stunDur = 0.35;

        IsHidden(): boolean {
            return true;
        }
        IsPurgable(): boolean {
            return false;
        }
        OnCreated(params?: { dmg?: number; mad?: number; iv?: number; sr?: number; rad?: number; st?: number }): void {
            if (!Tw.IS_SRV) return;
            this.slamDmg = params?.dmg !== undefined && params.dmg > 0 ? params.dmg : 0;
            this.madPerHit = params?.mad !== undefined && params.mad > 0 ? params.mad : 0;
            this.searchRad = params?.sr !== undefined && params.sr > 0 ? params.sr : 800;
            this.slamRad = params?.rad !== undefined && params.rad > 0 ? params.rad : 225;
            this.stunDur = params?.st !== undefined && params.st >= 0 ? params.st : 0.35;
            const iv = params?.iv !== undefined && params.iv >= 0.4 ? params.iv : 1.5;
            this.StartIntervalThink(iv);
            this.OnIntervalThink();
        }
        OnIntervalThink(): void {
            if (!Tw.IS_SRV) return;
            const tendril = this.GetParent();
            if (tendril === undefined || tendril.IsNull() || !tendril.IsAlive()) {
                this.StartIntervalThink(-1);
                return;
            }
            const owner = this.GetCaster();
            if (owner === undefined || owner.IsNull() || !Oh.isActiveCombatOrFreePractice(owner, false)) return;
            const origin = tendril.GetAbsOrigin();
            const near = Oh.queryOverhaulEnemies(tendril.GetTeamNumber(), origin, this.searchRad, false);
            const primary = Oh.pickClosestEnemy(near, origin.x, origin.y);
            if (primary === undefined || primary.IsNull() || !primary.IsAlive()) return;

            const tPos = primary.GetAbsOrigin();
            tendril.FaceTowards(tPos);
            tendril.StartGesture(GameActivity.DOTA_ATTACK);
            const fxOwn = Int.fxOwner(owner);
            Oh.burstFx({
                path: "particles/econ/events/fall_2022/blink/blink_dagger_fall_2022_crack_spawner_test_dark.vpcf",
                pos: tPos,
                owner: fxOwn,
            });
            const hub = Tw.getItemEventHub();
            if (hub !== undefined) {
                hub.emitCombatSound("Hero_Bex.HowlingMass.Damage", tendril, 0.35, 2);
            }

            const ab = this.GetAbility();
            const madAb = owner.FindAbilityByName("bex_madness");
            const hitTargets = Oh.queryOverhaulEnemies(tendril.GetTeamNumber(), tPos, this.slamRad, false);
            for (let i = 0; i < hitTargets.length; i++) {
                const e = hitTargets[i];
                if (e === undefined || e.IsNull() || !e.IsAlive() || e.IsInvulnerable()) continue;
                Oh.dealOverhaulSpellDamage(owner, e, ab, this.slamDmg, DamageTypes.MAGICAL);
                if (this.IsNull() || tendril.IsNull() || owner.IsNull()) return;
                if (!e.IsNull() && e.IsAlive() && !e.IsMagicImmune()) {
                    if (this.stunDur > 0) {
                        e.AddNewModifier(owner, ab, "modifier_stunned", {
                            duration: Tw.scaleEnemyDebuffDur(owner, e, this.stunDur),
                        });
                    }
                    if (this.madPerHit > 0) {
                        Int.applyCreatureMadness(owner, e, madAb, this.madPerHit, false, true, true);
                    }
                }
            }
        }
        OnDestroy(): void {
            if (!Tw.IS_SRV) return;
            this.StartIntervalThink(-1);
        }
    }
}

registerBexMadnessBridge();
registerBexShriek();
registerBexHowlingMass();
if (Tw.IS_SRV) {
    for (const [idx] of pairs(BEX_STATE.activeBoggsByOwnerIdx)) {
        const u = EntIndexToHScript(idx as EntityIndex) as CDOTA_BaseNPC | undefined;
        if (u && !u.IsNull()) Int.publish(u, false);
    }
}
