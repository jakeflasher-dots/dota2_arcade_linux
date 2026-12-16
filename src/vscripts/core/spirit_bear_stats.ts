/** Server-only Spirit Bear setup. Capture after the owner's permanent build
 * settles, before combat buffs. Recasts use the same record until the next
 * build commit, including the second Sovereign stage. */
import { BALANCE } from "../data/balance_generated";
import { ivAllowZero } from "../items/ot_timewarped_common";
import { computeCommanderTotalAoe, queryCommanderCombatCdrPct } from "../modifiers/ot_omg_modifiers";
import { applySquadStats, type modifier_ot_squad_stats } from "../modifiers/ot_core_stat_modifiers";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import * as Relic from "../shared/legacy_relics";
import { validateNativeMana, validateProjectedAttack, validateProjectedHealth } from "../shared/native_stat";
import { multiplyDecimal } from "./numeric_text";
import { isCombatActive } from "./combat_runtime_host";
import { getTempAttrSpellAmpDeltaFrac } from "./temp_attr_ledger";
import { UnitFlag2, UnitStateSoA as S, hasUnitFlag2, safeRemoveManagedItem, uEntIdx } from "./unit_state_soa";

export { validateProjectedHealth };

export function computeLogicalHeroMaxHp(hero: CDOTA_BaseNPC_Hero, squad?: modifier_ot_squad_stats): number {
    const nativeHp = hero.GetMaxHealth();
    if (math.floor(nativeHp) !== nativeHp) return nativeHp;
    const derived = BALANCE.combat.derivedStats;
    const str = math.max(0, hero.GetStrength());
    const strResidual = math.max(0, str - math.floor(str + 0.015)) * derived.hpPerStr;
    const hasSquad = squad !== undefined && !squad.IsNull();
    const sqHp = hasSquad ? (squad.GetModifierHealthBonus() ?? 0) : 0;
    const sqFrac = sqHp > 0 ? sqHp - math.floor(sqHp) : 0;
    const muted = typeof hero.IsMuted === "function" && hero.IsMuted();
    const mult = muted ? 1 : 1 + Relic.value(Relic.worn(hero, "giant_tread"), "maxHpPct") * 0.01;
    return nativeHp + (strResidual + sqFrac) * mult;
}

export function computeLogicalHeroMaxMana(hero: CDOTA_BaseNPC_Hero, squad?: modifier_ot_squad_stats): number {
    const derived = BALANCE.combat.derivedStats;
    const nativeMp = hero.GetMaxMana();
    if (nativeMp <= 0) return 0;
    const intVal = math.max(0, hero.GetIntellect(false));
    const intResidual = math.max(0, intVal - math.floor(intVal + 0.015)) * derived.manaPerInt;
    const hasSquad = squad !== undefined && !squad.IsNull();
    const sqMp = hasSquad ? (squad.GetModifierManaBonus() ?? 0) : 0;
    const sqFrac = sqMp > 0 ? sqMp - math.floor(sqMp) : 0;
    if (math.floor(nativeMp) === nativeMp) {
        return nativeMp + intResidual + sqFrac;
    }
    return nativeMp + intResidual;
}

export function computeLogicalHeroBaseAttack(hero: CDOTA_BaseNPC_Hero): number {
    const nativeAtkAvg = 0.5 * (hero.GetBaseDamageMin() + hero.GetBaseDamageMax());
    if (math.floor(nativeAtkAvg * 2) !== nativeAtkAvg * 2) return nativeAtkAvg;
    const derived = BALANCE.combat.derivedStats;
    const str = math.max(0, hero.GetStrength());
    const agi = math.max(0, hero.GetAgility());
    const intVal = math.max(0, hero.GetIntellect(false));
    const pa = hero.GetPrimaryAttribute() as number;
    const derivedAtk =
        pa === 3
            ? (str + agi + intVal) * derived.universalDamage
            : (pa === 0 ? str : pa === 1 ? agi : intVal) * derived.primaryDamage;
    const attrResidual = math.max(0, derivedAtk - math.floor(derivedAtk));
    return nativeAtkAvg + attrResidual;
}

export function computeLogicalHeroAttack(hero: CDOTA_BaseNPC_Hero, squad?: modifier_ot_squad_stats): number {
    const nativeAtk = hero.GetAverageTrueAttackDamage(undefined);
    if (math.floor(nativeAtk * 2) !== nativeAtk * 2) return nativeAtk;
    const derived = BALANCE.combat.derivedStats;
    const str = math.max(0, hero.GetStrength());
    const agi = math.max(0, hero.GetAgility());
    const intVal = math.max(0, hero.GetIntellect(false));
    const pa = hero.GetPrimaryAttribute() as number;
    const derivedAtk =
        pa === 3
            ? (str + agi + intVal) * derived.universalDamage
            : (pa === 0 ? str : pa === 1 ? agi : intVal) * derived.primaryDamage;
    const attrResidual = math.max(0, derivedAtk - math.floor(derivedAtk));
    const hasSquad = squad !== undefined && !squad.IsNull();
    const sqAtk = hasSquad ? (squad.GetModifierPreAttack_BonusDamage() ?? 0) : 0;
    const sqFrac = sqAtk > 0 ? sqAtk - math.floor(sqAtk) : 0;
    return nativeAtk + attrResidual + sqFrac;
}

function collectPermanentEquipmentBonuses(owner: CDOTA_BaseNPC_Hero): { allDmgPct: number; debuffAmpPct: number } {
    let allDmgPct = 0;
    let debuffAmpPct = 0;
    if (!owner.HasInventory()) return { allDmgPct, debuffAmpPct };
    const seen: Record<string, boolean> = {};
    for (let i = 0; i < ACTIVE_ITEM_SLOTS.length; i++) {
        const item = owner.GetItemInSlot(ACTIVE_ITEM_SLOTS[i]);
        if (!item || item.IsNull()) continue;
        const name = item.GetAbilityName();
        if (seen[name]) continue;
        seen[name] = true;
        if (name === "item_divine_regalia") {
            allDmgPct += ivAllowZero(item, "outgoing_damage");
        } else if (name === "item_timeless_relic") {
            debuffAmpPct += ivAllowZero(item, "debuff_amp");
        } else if (name === "item_ot_tw_octarine_core") {
            debuffAmpPct += ivAllowZero(item, "debuff_duration_amp_pct");
        }
    }
    return { allDmgPct, debuffAmpPct };
}

function isTransformedForBearSnapshot(owner: CDOTA_BaseNPC_Hero): boolean {
    return (
        owner.HasModifier("modifier_lone_druid_true_form") ||
        owner.HasModifier("modifier_lone_druid_true_form_transform")
    );
}

function snapshot(owner: CDOTA_BaseNPC_Hero, index: number, inCombat = false) {
    const squad = owner.FindModifierByName("modifier_ot_squad_stats") as modifier_ot_squad_stats | undefined;
    const derived = BALANCE.combat.derivedStats;
    const tempStr = S.tempStr[index] ?? 0;
    const tempAgi = S.tempAgi[index] ?? 0;
    const tempInt = S.tempInt[index] ?? 0;
    const tempSpellAmpDeltaFrac = getTempAttrSpellAmpDeltaFrac(owner);
    const pa = owner.GetPrimaryAttribute() as number;
    const tempAtk =
        pa === 3
            ? (tempStr + tempAgi + tempInt) * derived.universalDamage
            : (pa === 0 ? tempStr : pa === 1 ? tempAgi : tempInt) * derived.primaryDamage;
    const ownerMuted = typeof owner.IsMuted === "function" && owner.IsMuted();
    const giantMult = ownerMuted ? 1 : 1 + Relic.value(Relic.worn(owner, "giant_tread"), "maxHpPct") * 0.01;
    const spread = math.max(0, owner.GetBaseDamageMax() - owner.GetBaseDamageMin());
    const attack = math.max(0, computeLogicalHeroAttack(owner, squad) - tempAtk);
    const deployedHp = hasUnitFlag2(index, UnitFlag2.MIRAGE_CLONE | UnitFlag2.ENEMY_CM_HERO)
        ? S.logicalMaxHp[index]
        : undefined;
    const hp =
        deployedHp !== undefined && deployedHp > 0
            ? deployedHp
            : math.max(1, computeLogicalHeroMaxHp(owner, squad) - tempStr * derived.hpPerStr * giantMult);
    const mana = math.max(0, computeLogicalHeroMaxMana(owner, squad) - tempInt * derived.manaPerInt);
    const equip = collectPermanentEquipmentBonuses(owner);
    const ownerTriadDr =
        owner.GetTeamNumber() === DotaTeam.BADGUYS
            ? math.min(
                  BALANCE.bodyForge.combinedDrCapPct,
                  Relic.triadReduction(Relic.equipped(owner, "triad_immunity")),
              )
            : 0;
    const ownerDr = math.min(BALANCE.bodyForge.squadDrCapPct, (S.damageReducPct[index] ?? 0) + ownerTriadDr);
    if (!inCombat) {
        S.logicalMaxHp[index] = hp;
    }
    return {
        owner, level: owner.GetLevel(), attackType: owner.GetAttackCapability(),
        bat: (owner as unknown as { GetBaseAttackTime(ignoreMods: boolean): number }).GetBaseAttackTime(false), primary: pa,
        scepter: owner.HasScepter() || owner.HasModifier("modifier_item_ultimate_scepter_consumed"),
        shard: owner.HasModifier("modifier_item_aghanims_shard"),
        upgrade: owner.HasModifier("modifier_ot_omg_spell_upgrade") ? "modifier_ot_omg_spell_upgrade" :
            owner.HasModifier("modifier_ot_external_spell_overrides") ? "modifier_ot_external_spell_overrides" : "",
        str: math.max(0, owner.GetStrength() - tempStr),
        agi: math.max(0, owner.GetAgility() - tempAgi),
        int: math.max(0, owner.GetIntellect(false) - tempInt),
        hp, mana,
        hpRegen: math.max(0, owner.GetHealthRegen() - tempStr * derived.hpRegenPerStr),
        manaRegen: math.max(0, owner.GetManaRegen() - tempInt * derived.manaRegenPerInt),
        attack, spread,
        speed: math.max(0, owner.GetDisplayAttackSpeed() - tempAgi * derived.speedPerAgi),
        range: owner.Script_GetAttackRange(),
        movement: owner.GetMoveSpeedModifier(owner.GetBaseMoveSpeed(), false),
        armor: owner.GetPhysicalArmorValue(false) - tempAgi * derived.armorPerAgi,
        mr: (owner.Script_GetMagicalArmorValue(undefined as unknown as object) - tempInt * 0.001) * 100,
        status: owner.GetStatusResistance() * 100, evasion: owner.GetEvasion() * 100,
        block: S.bonusPhysBlock[index], dr: ownerDr,
        damage: S.bonusAllDmgPct[index] + equip.allDmgPct,
        spell: (owner.GetSpellAmplification(false) - tempSpellAmpDeltaFrac) * 100, attrSpell: S.attrSpellAmpFrac[index],
        attackLs: S.attackLifestealPct[index], spellLs: S.spellLifestealPct[index],
        cdr: queryCommanderCombatCdrPct(owner), area: computeCommanderTotalAoe(owner), castRange: owner.GetCastRangeBonus(),
        buff: (squad?.GetBuffAmplification() as unknown as number | undefined) ?? 0,
        debuff: -(squad?.GetModifierStatusResistanceCaster() ?? 0) + equip.debuffAmpPct,
    };
}

export type SpiritBearBuild = ReturnType<typeof snapshot>;
export type SpiritBearAmounts = Omit<SpiritBearBuild,
    "owner" | "upgrade" | "level" | "primary" | "attackType" | "bat" | "scepter" | "shard">;

export function flushDeferredSpiritBearBuild(owner: CDOTA_BaseNPC_Hero | undefined): void {
    if (!owner || owner.IsNull() || !owner.IsAlive()) return;
    const index = uEntIdx(owner);
    if (index < 0 || !S.spiritBearBuildDirty[index] || isTransformedForBearSnapshot(owner)) return;
    commitSpiritBearBuild(owner);
}

export function canCastSpiritBear(owner: CDOTA_BaseNPC | undefined, ab?: CDOTABaseAbility): boolean {
    if (!owner || owner.IsNull() || !owner.IsAlive() || !owner.IsHero() || owner.IsIllusion()) return false;
    const index = uEntIdx(owner);
    if (index < 0 || hasUnitFlag2(index, UnitFlag2.SPIRIT_BEAR)) return false;
    const skill = ab ?? owner.FindAbilityByName("ot_lone_druid_spirit_bear");
    if (!skill || skill.IsNull() || !skill.IsActivated() || skill.GetLevel() < 1) return false;
    flushDeferredSpiritBearBuild(owner as CDOTA_BaseNPC_Hero);
    if (S.spiritBearBuilds[index]?.owner !== owner) return false;
    const active = S.spiritBears[index];
    return !active || active.owner !== owner || active.body.IsNull() || !active.body.IsAlive();
}

export function commitSpiritBearBuild(owner: CDOTA_BaseNPC_Hero): void {
    const index = uEntIdx(owner);
    if (index < 0 || hasUnitFlag2(index, UnitFlag2.SPIRIT_BEAR)) return;
    if (!owner.HasAbility("ot_lone_druid_spirit_bear")) {
        S.spiritBearBuildDirty[index] = undefined;
        if (S.spiritBearBuilds[index]) {
            S.spiritBearBuilds[index] = undefined;
            S.spiritBears[index]?.release();
        }
        return;
    }
    const skill = owner.FindAbilityByName("ot_lone_druid_spirit_bear");
    if (!skill || skill.IsNull() || !skill.IsActivated()) {
        S.spiritBearBuildDirty[index] = undefined;
        S.spiritBearBuilds[index] = undefined;
        S.spiritBears[index]?.release();
        return;
    }
    // Never capture temporary True Form buffs into the permanent Bear snapshot.
    // Defer the rebuild until a clean baseline event restores the normal body.
    if (isTransformedForBearSnapshot(owner)) {
        S.spiritBearBuildDirty[index] = true;
        return;
    }
    const inCombat = isCombatActive();
    const hasTempAttr =
        (S.tempStr[index] ?? 0) !== 0 ||
        (S.tempAgi[index] ?? 0) !== 0 ||
        (S.tempInt[index] ?? 0) !== 0;
    if (inCombat && hasTempAttr && S.spiritBearBuilds[index]?.owner === owner) {
        S.spiritBearBuildDirty[index] = undefined;
        return;
    }
    S.spiritBearBuildDirty[index] = undefined;
    S.spiritBearBuilds[index] = snapshot(owner, index, inCombat);
}

export function inheritedAmounts(build: SpiritBearBuild, pct: number): SpiritBearAmounts {
    const share = pct / 100;
    const part = (value: number): number => multiplyDecimal(value, share);
    return {
        str: part(build.str), agi: part(build.agi), int: part(build.int),
        hp: part(build.hp), mana: part(build.mana), hpRegen: part(build.hpRegen), manaRegen: part(build.manaRegen),
        attack: part(build.attack), spread: part(build.spread), speed: part(build.speed), range: part(build.range),
        movement: part(build.movement), armor: part(build.armor), mr: part(build.mr),
        status: part(build.status), evasion: part(build.evasion), block: part(build.block),
        dr: part(build.dr), damage: part(build.damage), spell: part(build.spell), attrSpell: part(build.attrSpell),
        attackLs: part(build.attackLs), spellLs: part(build.spellLs),
        cdr: part(build.cdr), area: part(build.area), castRange: part(build.castRange),
        buff: part(build.buff), debuff: part(build.debuff),
    };
}

/** A real hero body derives HP, mana, attack, armor, speed and resistance
 * from attributes. Set attributes first, then grant only the difference
 * between its native contribution and the frozen target. Never recommit
 * these adjustments as invested attributes. */
export function applySpiritBearBuild(body: CDOTA_BaseNPC_Hero, build: SpiritBearBuild, pct: number): SpiritBearAmounts {
    const n = inheritedAmounts(build, pct);
    const idx = uEntIdx(body);
    if (idx < 0) error("Spirit Bear needs a live body");
    body.SetRespawnsDisabled(true);
    for (let lv = body.GetLevel(); lv < build.level; lv++) body.HeroLevelUp(false);
    body.SetAbilityPoints(0);
    // The engine can grant a TP before the spawn call returns, before the
    // bear flag exists. Later additions are rejected by the inventory filter.
    if (body.HasInventory()) {
        for (let slot = 0; slot <= 17; slot++) {
            const item = body.GetItemInSlot(slot);
            if (item && !item.IsNull()) {
                body.TakeItem(item);
                safeRemoveManagedItem(item);
            }
        }
    }
    // In particular, early enemy heroes may not have their upgrades yet.
    if (build.scepter) {
        body.AddNewModifier(build.owner, undefined, "modifier_item_ultimate_scepter_consumed", {
            bonus_all_stats: 0, bonus_health: 0, bonus_mana: 0,
        });
    }
    if (build.shard) body.AddNewModifier(build.owner, undefined, "modifier_item_aghanims_shard", {});
    // Deactivate all birth and granted skills. The mirror enables only
    // individual eligible spells, at the rank actually cast by the owner.
    const count = body.GetAbilityCount();
    for (let i = 0; i < count; i++) {
        const ab = body.GetAbilityByIndex(i);
        if (!ab || ab.IsNull()) continue;
        ab.SetActivated(false);
        ab.SetHidden(true);
        if (ab.GetLevel() > 0) ab.SetLevel(0);
        const intrinsic = ab.GetIntrinsicModifierName();
        if (intrinsic !== undefined && intrinsic !== "") body.RemoveModifierByName(intrinsic);
    }
    body.SetPrimaryAttribute(build.primary);
    body.SetBaseStrength(n.str);
    body.SetBaseAgility(n.agi);
    body.SetBaseIntellect(n.int);
    body.SetAttackCapability(build.attackType);
    body.SetBaseAttackTime(build.bat);
    body.SetBaseDamageMin(0);
    body.SetBaseDamageMax(validateProjectedAttack(n.spread, "bear attack spread"));
    body.SetBaseMagicalResistanceValue(0);
    body.CalculateStatBonus(true);
    const naturalMr = body.Script_GetMagicalArmorValue(undefined as unknown as object);
    const nativeAmp = body.GetSpellAmplification(false) * 100;
    S.attrSpellAmpFrac[idx] = n.attrSpell;
    const targetHp = validateProjectedHealth(math.max(1, n.hp), "bear health");
    const targetMana = validateNativeMana(math.max(0, n.mana), "bear mana");
    const targetAtk = validateProjectedAttack(math.max(0, n.attack), "bear damage");
    S.logicalMaxHp[idx] = targetHp;
    const attrPct = body.GetTeamNumber() === DotaTeam.GOODGUYS ? n.attrSpell * 100 : 0;
    applySquadStats(body, {
        hp: targetHp - body.GetMaxHealth(),
        mp: targetMana - body.GetMaxMana(),
        hpRegenFlat: n.hpRegen - body.GetHealthRegen(), manaRegenFlat: n.manaRegen - body.GetManaRegen(),
        atk: targetAtk - body.GetAverageTrueAttackDamage(undefined),
        as: n.speed - body.GetDisplayAttackSpeed(), atkRange: n.range - body.Script_GetAttackRange(),
        msFlat: n.movement - body.GetMoveSpeedModifier(body.GetBaseMoveSpeed(), false),
        armor: n.armor - body.GetPhysicalArmorValue(false),
        mr: naturalMr < 1 ? (n.mr - naturalMr * 100) / (1 - naturalMr) : 0,
        sp: n.spell - nativeAmp - attrPct, dr: n.dr, allDmgPct: n.damage, evasion: n.evasion,
        statusResPct: n.status, physBlock: n.block, cdrPct: n.cdr, castRangeBonus: n.castRange,
        aoeBonus: n.area, buffAmpPct: n.buff, debuffAmpPct: n.debuff,
    });
    if (!body.HasModifier("modifier_ot_squad_stats")) error("Spirit Bear stat application failed");
    if (build.upgrade !== "") body.AddNewModifier(build.owner, undefined, build.upgrade, {});
    S.buildRevision[idx] = (S.buildRevision[idx] ?? 0) + 1;
    body.CalculateStatBonus(true);
    body.SetHealth(math.min(body.GetMaxHealth(), math.max(1, math.floor(targetHp))));
    body.SetMana(body.GetMaxMana());
    return n;
}
