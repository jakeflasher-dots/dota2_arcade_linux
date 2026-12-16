import { ITEM_UI_MAP } from "./hud_catalog";
// Pure client extra-attribute aggregator (`shared/extra_stats_shared.ts`, 0 server imports, 0 $.CreatePanel).
// Uses server totals and equipped effects for the Commander.

import {
    computeAttrItemPotencyPct,
    computeAttrSpellAmpPct,
} from "../../vscripts/shared/attr_damage_scaling_shared";
import { RPG_ATTRIBUTES_GEN } from "../../vscripts/shared/rpg_attributes_generated";
import { cleanEngineFloat32, escHtml, fmtDec1, fmtDec2, parseStatNumber } from "./ui_helpers";

interface ExtraStatCell {
    readonly key: string;
    readonly labelZh: string;
    readonly valueText: string;
    readonly active: boolean;
}

export interface ExtraStatsSnapshot {
    readonly title: string;
    readonly subtitle: string;
    readonly cells: readonly ExtraStatCell[];
    readonly tooltipTitle: string;
    readonly tooltipBodyHtml: string;
}

// Compatibility with an older Forge packet that lacks a numeric stat.
// Do not use the formatted ledger as a wallet or investment input.
function ledgerStat(raw: string | undefined): number {
    return raw ? parseStatNumber(raw.replace(/(?:%|\/秒| 秒)$/, "")) ?? 0 : 0;
}

function fmtPct(v: number): string {
    return fmtFlat(v) + "%";
}

function fmtFlat(v: number): string {
    const s = fmtDec1(v);
    return s.startsWith("-") ? s : "+" + s;
}

function fmtFlatAndPct(flat: number, pct: number): string {
    if (pct === 0) return fmtFlat(flat);
    return flat === 0 ? fmtPct(pct) : fmtFlat(flat) + "/" + fmtPct(pct);
}

type ForgeSnapshot = NetworkedData<OtBodyForgeNetTable> | null | undefined;

/** Signed seconds with two decimals, e.g. `-0.30s`. */
function fmtBatSec(v: number): string {
    const s = v.toFixed(2);
    return (v > 0 ? "+" : "") + s + "s";
}

const BAT_SOURCE_ORDER: readonly OtBatSourceKey[] = ["forge", "butterfly", "fury_body", "other"];
const BAT_SOURCE_NAMES: Record<OtBatSourceKey, string> = {
    forge: "锻体",
    butterfly: ITEM_UI_MAP.item_ot_tw_butterfly.name,
    fury_body: ITEM_UI_MAP.item_ot_boss_fury_body.name,
    other: "其他",
};

/** Hover line: base → adjusted BAT, per-source grants and the current seconds per attack. */
function batBreakdownLine(forge: ForgeSnapshot, batAdjust: number): string {
    if (batAdjust === 0) return "";
    const base = forge?.cmd_bat_base ?? 0;
    const eff = forge?.cmd_bat_effective ?? 0;
    const interval = forge?.cmd_attack_interval ?? 0;
    const srcMap = forge?.cmd_bat_sources;
    const parts: string[] = [];
    for (const key of BAT_SOURCE_ORDER) {
        const amt = srcMap?.[key] ?? 0;
        if (amt !== 0) parts.push(`${BAT_SOURCE_NAMES[key]} ${(-amt).toFixed(2)}`);
    }
    const head = base > 0
        ? `基础攻击间隔 ${base.toFixed(2)} → <font color='#E8C67A'>${eff.toFixed(2)} 秒</font>`
        : `基础攻击间隔 <font color='#E8C67A'>${(-batAdjust).toFixed(2)} 秒</font>`;
    const total = `<font color='#E8C67A'>${(-batAdjust).toFixed(2)} 秒</font>`;
    let line = `攻击间隔：${head}（${parts.length > 0 ? `${parts.join(" · ")} = ` : ""}${total}）`;
    if (interval > 0) line += ` · 每次攻击 ${interval.toFixed(2)} 秒`;
    const mutable = forge?.cmd_bat_mutable_adjust ?? 0;
    if (mutable !== 0) line += `<br><font color='#9C9488'>物品被禁用时，装备与遗物的 ${(-mutable).toFixed(2)} 秒失效。</font>`;
    return line;
}

function runeRelicBonuses(forge: ForgeSnapshot, fallbackRunes = 0): { spell: number; cdr: number } {
    if (forge?.keystones?.rubick_legacy !== 1) return { spell: 0, cdr: 0 };
    const scaled = forge.legacy_relic_values;
    const base = ITEM_UI_MAP.item_ot_boss_rubick_legacy.base;
    const maxRunes = scaled?.maxRunes ?? base.maxRunes;
    const runes = Math.max(0, Math.min(maxRunes, forge.rubick_runes ?? fallbackRunes));
    return {
        spell: runes * (scaled?.spellAmpPerRunePct ?? base.spellAmpPerRunePct),
        cdr: runes * (scaled?.cdrPerRunePct ?? base.cdrPerRunePct),
    };
}

export function computeExtraStatsSnapshot(params: {
    forge: NetworkedData<OtBodyForgeNetTable> | null | undefined;
    upg: NetworkedData<OtOmgUpgradesNetTable> | null | undefined;
    rpgAlloc?: NetworkedData<OtRpgAllocWire> | null | undefined;
    heroNpc?: string;
}): ExtraStatsSnapshot {
    const { forge, upg, rpgAlloc, heroNpc } = params;
    const led = forge?.ledger;
    const equipped = forge?.keystones;
    const scaled = forge?.legacy_relic_values;

    const primary = forge?.cmd_primary_attr ?? 0;
    const investedStr = forge?.cmd_scaling_str ?? 0;
    const investedAgi = forge?.cmd_scaling_agi ?? 0;
    const investedInt = forge?.cmd_scaling_int ?? 0;
    const attrSpellAmpPct = forge?.attr_spell_amp_pct ??
        computeAttrSpellAmpPct(primary, investedStr, investedAgi, investedInt);
    const attrItemPotencyPct = forge?.attr_item_potency_pct ??
        computeAttrItemPotencyPct(primary, investedStr, investedAgi, investedInt);
    const forgedItemPotencyPct = forge?.forged_item_potency_pct ?? 0;
    const equipItemPotencyPct = forge?.equip_item_potency_pct ?? 0;
    const itemPotencyPct = forge?.total_item_potency_pct ??
        (attrItemPotencyPct + forgedItemPotencyPct + equipItemPotencyPct);
    const runes = runeRelicBonuses(forge, upg?.rubick_runes);

    // Keep game-owned values intact, including negative resistance and
    // sub-point amounts. Fallbacks only apply to older packets.
    const str = forge?.cmd_bonus_str ?? ledgerStat(led?.str);
    const agi = forge?.cmd_bonus_agi ?? ledgerStat(led?.agi);
    const intStat = forge?.cmd_bonus_int ?? ledgerStat(led?.int);
    const hpFlat = forge?.cmd_bonus_hp ?? ledgerStat(led?.hp);
    const hpPct = equipped?.giant_tread ? (scaled?.maxHpPct ?? ITEM_UI_MAP.item_ot_boss_giant_tread.base.maxHpPct) : 0;
    const armor = cleanEngineFloat32(forge?.cmd_bonus_armor ?? ledgerStat(led?.armor));
    const mrPct = cleanEngineFloat32(forge?.cmd_mr_pct ?? 0);
    const statusResPct = cleanEngineFloat32(forge?.cmd_status_res_pct ?? 0);
    const evasionPct = cleanEngineFloat32(forge?.cmd_evasion_pct ?? ledgerStat(led?.evasion));
    const atkFlat = forge?.cmd_bonus_atk ?? ledgerStat(led?.atk);
    const allDmgPct = equipped?.interlaced ? (scaled?.bothAllDmgPct ?? ITEM_UI_MAP.item_ot_boss_interlaced.base.bothAllDmgPct) : 0;
    const asFlat = forge?.cmd_bonus_as ?? ledgerStat(led?.atk_speed);
    const spellAmpPct = forge?.cmd_total_spell_amp_pct ?? (attrSpellAmpPct + runes.spell);
    const cdrPct = forge?.cmd_total_cdr_pct ?? runes.cdr;
    const aoeBonus = forge?.cmd_total_aoe ?? ledgerStat(led?.aoe_effect);
    const attackLeech = forge?.cmd_attack_lifesteal_pct ?? 0;
    const spellLeech = forge?.cmd_spell_lifesteal_pct ?? 0;
    const msFlat = forge?.cmd_bonus_ms ?? ledgerStat(led?.move_speed);
    const mpFlat = forge?.cmd_bonus_mp ?? ledgerStat(led?.mp);
    const hpRegenFlat = cleanEngineFloat32(forge?.cmd_hp_regen ?? ledgerStat(led?.hp_regen));
    const manaRegenFlat = cleanEngineFloat32(forge?.cmd_mana_regen ?? ledgerStat(led?.mana_regen));
    const atkRangeBonus = forge?.cmd_atk_range_bonus ?? ledgerStat(led?.attack_range);
    const castRangeBonus = forge?.cmd_cast_range_bonus ?? ledgerStat(led?.cast_range);
    // Committed flat BAT grants from every source (positive = shorter BAT); older packets carry Forge only.
    const batAdjust = forge?.cmd_bat_total_adjust ?? forge?.cmd_bat_adjust ?? Math.abs(ledgerStat(led?.bat_reduction));
    const msCapBonus = forge?.cmd_ms_cap_bonus ?? ledgerStat(led?.movespeed_max);
    const buffDurPct = forge?.eff_buff_dur_pct ?? ledgerStat(led?.buff_duration);
    const debuffDurPct = forge?.eff_debuff_dur_pct ?? ledgerStat(led?.debuff_duration);
    const drPct = forge?.cmd_dr_pct ?? 0;

    const title = "主帅属性与加成";
    const srcTags: string[] = [];
    const totalForges = forge?.total_forges ?? 0;
    const furnaceLv = forge?.furnace_tier ?? 1;
    if (totalForges > 0) srcTags.push(`锻体 ${furnaceLv}阶 · ${totalForges} 次`);
    if (forge?.owned_keystones_csv) srcTags.push("首领遗物");
    const subtitle = srcTags.length > 0 ? srcTags.join(" · ") : "锻体 · 装备 · 属性转化";

    const hpText = fmtFlatAndPct(hpFlat, hpPct);
    const atkText = fmtFlat(atkFlat);
    const armorText = fmtFlat(armor);

    const cells: ExtraStatCell[] = [
        { key: "str", labelZh: "力量", valueText: fmtFlat(str), active: str !== 0 },
        { key: "agi", labelZh: "敏捷", valueText: fmtFlat(agi), active: agi !== 0 },
        { key: "int", labelZh: "智力", valueText: fmtFlat(intStat), active: intStat !== 0 },
        { key: "hp", labelZh: "生命", valueText: hpText, active: hpFlat !== 0 || hpPct !== 0 },
        { key: "armor", labelZh: "额外护甲", valueText: armorText, active: armor !== 0 },
        { key: "mr", labelZh: "魔抗", valueText: `${fmtDec1(mrPct)}%`, active: mrPct !== 0 },
        { key: "status_res", labelZh: "状抗", valueText: `${fmtDec1(statusResPct)}%`, active: statusResPct !== 0 },
        { key: "evasion", labelZh: "闪避", valueText: `${fmtDec1(evasionPct)}%`, active: evasionPct !== 0 },
        { key: "damage", labelZh: "攻击", valueText: atkText, active: atkFlat !== 0 },
        {
            key: "attack_speed",
            labelZh: "攻速",
            valueText: batAdjust !== 0 ? `${fmtFlat(asFlat)}/${fmtBatSec(-batAdjust)}` : fmtFlat(asFlat),
            active: asFlat !== 0 || batAdjust !== 0,
        },
        { key: "spell_amp", labelZh: "技强", valueText: fmtPct(spellAmpPct), active: spellAmpPct !== 0 },
        { key: "item_potency", labelZh: "器威", valueText: fmtPct(itemPotencyPct), active: itemPotencyPct !== 0 },
        { key: "cooldown", labelZh: "冷却", valueText: fmtPct(cdrPct), active: cdrPct !== 0 },
        { key: "aoe", labelZh: "范围", valueText: fmtFlat(aoeBonus), active: aoeBonus !== 0 },
        { key: "omnivamp", labelZh: "吸血", valueText: `${fmtDec1(attackLeech)}/${fmtDec1(spellLeech)}%`, active: attackLeech !== 0 || spellLeech !== 0 },
        { key: "movespeed", labelZh: "移速", valueText: fmtFlat(msFlat), active: msFlat !== 0 },
    ];

    const secRes = [
        `普攻吸血 <font color='#8ED2A6'>${fmtDec1(attackLeech)}%</font>`,
        `技能吸血 <font color='#8ED2A6'>${fmtDec1(spellLeech)}%</font>`,
    ];
    if (mpFlat !== 0) secRes.push(`最大法力 <font color='#9ECAEF'>${fmtFlat(mpFlat)}</font>`);
    if (hpRegenFlat !== 0) secRes.push(`生命恢复 <font color='#8ED2A6'>${fmtFlat(hpRegenFlat)}/秒</font>`);
    if (manaRegenFlat !== 0) secRes.push(`法力恢复 <font color='#9ECAEF'>${fmtFlat(manaRegenFlat)}/秒</font>`);
    if (drPct !== 0) secRes.push(`所受伤害 <font color='#ACCFE4'>${fmtDec1(-drPct)}%</font>`);

    const secUtil: string[] = [];
    if (allDmgPct !== 0) secUtil.push(`${ITEM_UI_MAP.item_ot_boss_interlaced.name} · 全伤害 <font color='#E8C67A'>${fmtFlat(allDmgPct)}%</font>`);
    if (atkRangeBonus !== 0) secUtil.push(`攻击距离 <font color='#AAD6B6'>${fmtFlat(atkRangeBonus)} 码</font>`);
    if (castRangeBonus !== 0) secUtil.push(`施法距离 <font color='#AAD6B6'>${fmtFlat(castRangeBonus)} 码</font>`);
    if (msCapBonus !== 0) secUtil.push(`移速上限 <font color='#AAD6B6'>${fmtFlat(msCapBonus)}</font>`);
    if (buffDurPct !== 0) secUtil.push(`增益时长 <font color='#AAD6B6'>${fmtFlat(buffDurPct)}%</font>`);
    if (debuffDurPct !== 0) secUtil.push(`减益时长 <font color='#D2B6EC'>${fmtFlat(debuffDurPct)}%</font>`);

    const lines: string[] = [];
    lines.push(`<font color='#9C9488'>${escHtml(subtitle)}</font>`);
    if (RPG_ATTRIBUTES_GEN.enabled && rpgAlloc) {
        const p2 = RPG_ATTRIBUTES_GEN.pool2;
        const zeroStr = !!heroNpc && RPG_ATTRIBUTES_GEN.zeroStrHeroes.indexOf(heroNpc) >= 0;
        const strG = zeroStr ? 0 : p2.str_g.floor + (rpgAlloc.str_g ?? p2.str_g.defaultPoints) * p2.str_g.step;
        const agiG = p2.agi_g.floor + (rpgAlloc.agi_g ?? p2.agi_g.defaultPoints) * p2.agi_g.step;
        const intG = p2.int_g.floor + (rpgAlloc.int_g ?? p2.int_g.defaultPoints) * p2.int_g.step;
        lines.push(
            `成长：力量 <font color='#F2AFA3'>+${fmtDec2(strG)}/级</font> · 敏捷 <font color='#8ED2A6'>+${fmtDec2(agiG)}/级</font> · 智力 <font color='#96C6EE'>+${fmtDec2(intG)}/级</font>`,
        );
    }
    lines.push(
        `属性：力量 <font color='#F2AFA3'>${fmtFlat(str)}</font> · 敏捷 <font color='#8ED2A6'>${fmtFlat(agi)}</font> · 智力 <font color='#96C6EE'>${fmtFlat(intStat)}</font> · 生命 <font color='#8ED2A6'>${hpText}</font>`,
    );
    lines.push(
        `防御：额外护甲 <font color='#D6DEE8'>${armorText}</font> · 魔抗 <font color='#96C6EE'>${fmtDec1(mrPct)}%</font> · 状抗 <font color='#D2B6EC'>${fmtDec1(statusResPct)}%</font> · 闪避 <font color='#A4D8D2'>${fmtDec1(evasionPct)}%</font>`,
    );
    lines.push(
        `进攻：攻击力 <font color='#ECB88A'>${atkText}</font> · 攻速 <font color='#E8C67A'>${fmtFlat(asFlat)}</font> · 技强 <font color='#96C6EE'>${fmtPct(spellAmpPct)}</font> · 器威 <font color='#ECCE86'>${fmtPct(itemPotencyPct)}</font>`,
    );
    const batLine = batBreakdownLine(forge, batAdjust);
    if (batLine) lines.push(batLine);
    lines.push(
        `冷却缩减 <font color='#ACCFE4'>${fmtPct(cdrPct)}</font> · 作用范围 <font color='#96C6EE'>${fmtFlat(aoeBonus)} 码</font> · 移速 <font color='#AAD6B6'>${fmtFlat(msFlat)}</font>`,
    );
    if (forge?.cmd_total_armor !== undefined) lines.push(`当前总护甲：${fmtDec1(cleanEngineFloat32(forge.cmd_total_armor))}`);
    const potencySources =
        `属性 <font color='#ECCE86'>+${fmtDec1(attrItemPotencyPct)}%</font>` +
        (forgedItemPotencyPct !== 0 ? ` · 锻体 <font color='#ECCE86'>${fmtPct(forgedItemPotencyPct)}</font>` : "") +
        ` · 装备 <font color='#ECCE86'>${fmtPct(equipItemPotencyPct)}</font>`;
    lines.push(
        `投入属性提供 <font color='#96C6EE'>+${fmtDec1(attrSpellAmpPct)}%</font> 技强。器威与技强分开计算，不叠加乘算。`,
        `器威来源：${potencySources}`,
    );
    if (secRes.length > 0) lines.push(`续航：${secRes.join(" · ")}`);
    if (secUtil.length > 0) lines.push(`其他加成：${secUtil.join(" · ")}`);

    return {
        title,
        subtitle,
        cells,
        tooltipTitle: title,
        tooltipBodyHtml: lines.join("<br>"),
    };
}
