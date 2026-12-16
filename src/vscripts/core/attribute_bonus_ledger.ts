import { learnedAttributeAmount } from "./ability_amounts";
import { BALANCE } from "../data/balance_generated";
import { scaledItemValue } from "../items/ot_timewarped_common";
import { ACTIVE_ITEM_SLOTS } from "../shared/equipment_slots";
import { computeHeroCurveInput, evalAttrItemPotencyPct, evalAttrSpellAmpPct } from "../shared/attr_damage_scaling_shared";
import { ITEM_BASE_VALUES } from "../shared/item_base_values_generated";
import { UnitStateSoA as S, uEntIdx } from "./unit_state_soa";

function roundHundredths(v: number): number {
    return math.floor(v * 100 + 0.5) / 100;
}

/** Rebuild from owned sources only. A dispel, attribute drain, transformation,
 * death or level's natural growth must never become part of this record.
 * The Forge ledger and the inventory are already persistent, so replaying a
 * loadout or restoring a save replaces each contribution exactly once. */
export function commitAttributeBonuses(
    hero: CDOTA_BaseNPC_Hero,
    forgeStr: number,
    forgeAgi: number,
    forgeInt: number,
    mirror = false,
    learned?: { str: number; agi: number; int: number },
): void {
    if (!IsServer() || !hero || hero.IsNull()) return;
    const idx = uEntIdx(hero);
    if (idx < 0) return;
    const primary = hero.GetPrimaryAttribute() as number;
    let str = 0;
    let agi = 0;
    let int = 0;
    let all = 0;
    let growth = 0;
    if (hero.HasModifier("modifier_ot_tw_seed_of_growth_blessing")) {
        // This special has w = 0. Only direct potency can change the purchased bonus.
        const perLevel = scaledItemValue(hero, "item_ot_tw_seed_of_growth_blessing", "attr_growth_per_level");
        growth = roundHundredths(math.max(1, hero.GetLevel()) * perLevel);
    }
    const morph = hero.FindAbilityByName("ot_morphling_morph_agi");
    if (morph && !morph.IsNull() && morph.GetLevel() > 0 && hero.HasModifier("modifier_ot_oh_morph_syntropy_passive")) {
        str += learnedAttributeAmount(morph, "bonus_str");
        agi += learnedAttributeAmount(morph, "bonus_agi");
    }
    // Only trained attributes and flat stat talents are eligible. In particular,
    // do not infer talent values from the difference between live and base stats.
    const count = hero.GetAbilityCount();
    for (let i = 0; i < count; i++) {
        const ab = hero.GetAbilityByIndex(i);
        if (!ab || ab.IsNull() || ab.GetLevel() <= 0) continue;
        const abilityName = ab.GetAbilityName();
        const name = abilityName.indexOf("ad_special_bonus_") === 0 ? abilityName.substring(3) : abilityName;
        if (name === "special_bonus_attributes") {
            all += BALANCE.combat.derivedStats.trainingPerRank * ab.GetLevel();
        } else if (name === "attribute_bonus") {
            const perRank = learnedAttributeAmount(ab, "attribute_bonus_all");
            all += perRank * ab.GetLevel();
        } else if (name.indexOf("special_bonus_all_stats_") === 0) {
            all += learnedAttributeAmount(ab, "value");
        } else if (name.indexOf("special_bonus_strength_") === 0) {
            str += learnedAttributeAmount(ab, "value");
        } else if (name.indexOf("special_bonus_agility_and_intelligence_") === 0) {
            const value = learnedAttributeAmount(ab, "value");
            agi += value;
            int += value;
        } else if (name.indexOf("special_bonus_agility_") === 0) {
            agi += learnedAttributeAmount(ab, "value");
        } else if (name.indexOf("special_bonus_intelligence_") === 0) {
            int += learnedAttributeAmount(ab, "value");
        }
    }
    if (learned) {
        learned.str = roundHundredths(str + all);
        learned.agi = roundHundredths(agi + all);
        learned.int = roundHundredths(int + all);
    }
    str += forgeStr;
    agi += forgeAgi;
    int += forgeInt;
    all += growth;
    // Enumerate the physical slots, never the ten sets of shared references.
    // Temporary mute and break never remove a slot's investment.
    let arcaneBlink = false;
    let hourglass = false;
    let seal = false;
    for (const slot of ACTIVE_ITEM_SLOTS) {
        const item = hero.GetItemInSlot(slot);
        if (!item || item.IsNull()) continue;
        const name = item.GetAbilityName();
        const v = ITEM_BASE_VALUES[name];
        if (!v) continue;
        if (name === "item_ot_tw_arcane_blink") {
            if (arcaneBlink) continue;
            arcaneBlink = true;
        } else if (name === "item_ot_tw_reality_hourglass") {
            if (hourglass) continue;
            hourglass = true;
        } else if (name === "item_ot_tw_triumvirate_seal") {
            if (seal) continue;
            seal = true;
        }
        all += v.bonus_all_stats ?? v.all_stats ?? 0;
        if (name === "item_vambrace") {
            const sec = v.bonus_secondary_stat ?? 0;
            const delta = (v.bonus_primary_stat ?? sec) - sec;
            all += sec;
            if (delta !== 0) {
                if (primary === 1) agi += delta;
                else if (primary === 2) int += delta;
                else str += delta;
            }
        }
        str += v.bonus_strength ?? v.bonus_str ?? 0;
        agi += v.bonus_agility ?? v.bonus_agi ?? 0;
        int += v.bonus_intellect ?? v.bonus_intelligence ?? v.bonus_int ?? 0;
        if (name === "item_apex") {
            if (primary === 0) str += v.primary_stat ?? 0;
            if (primary === 1) agi += v.primary_stat ?? 0;
            if (primary === 2) int += v.primary_stat ?? 0;
            if (primary === 3) all += v.primary_stat_universal ?? 0;
        }
    }
    str = roundHundredths(math.max(0, str + all));
    agi = roundHundredths(math.max(0, agi + all));
    int = roundHundredths(math.max(0, int + all));
    const input = primary >= 0 && primary <= 3 ? computeHeroCurveInput(primary, str, agi, int) : 0;
    const ampPct = mirror ? 0 : math.floor(evalAttrSpellAmpPct(input) * 10 + 0.5) / 10;
    const potencyPct = math.floor(evalAttrItemPotencyPct(input) * 10 + 0.5) / 10;
    const amp = ampPct / 100;
    const potency = potencyPct / 100;
    // The full build also includes non-attribute gear and skill changes.
    S.scalingStr[idx] = str;
    S.scalingAgi[idx] = agi;
    S.scalingInt[idx] = int;
    S.attrSpellAmpFrac[idx] = amp;
    S.attrItemPotencyFrac[idx] = potency;
    S.buildRevision[idx] = (S.buildRevision[idx] ?? 0) + 1;
}
