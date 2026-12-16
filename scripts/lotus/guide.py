"""Small English equipment reference using the same special values as the item scripts."""
from __future__ import annotations

import json
import re

from codegen_common import write_text_if_changed


STAT_NAMES = {
    "str": "STR", "strength": "STR", "agi": "AGI", "agility": "AGI", "int": "INT", "intellect": "INT",
    "intelligence": "INT", "all_stats": "all stats", "health": "HP", "hp": "HP", "mana": "mana",
    "health_regen": "HP/s", "hp_regen": "HP/s", "mana_regen": "mana/s", "mp_regen": "mana/s",
    "movement": "move speed", "movement_speed": "move speed", "passive_movement": "move speed",
    "movement_speed_melee": "melee speed", "movement_speed_ranged": "ranged speed",
    "movement_speed_percent": "move speed %", "movement_speed_percent_bonus_melee": "melee speed %",
    "magical_armor": "magic resist", "spell_resist": "magic resist", "magic_resist": "magic resist",
    "magic_resistance": "magic resist", "self_mres": "magic resist", "base_magic_resist": "base magic resist",
    "self_armor": "armor", "lamp_health": "HP", "max_health": "max HP", "potency": "item potency",
    "spell_amp": "spell amp", "spell_damage": "spell damage", "attack_damage": "damage",
    "mana_regen_multiplier": "mana regen amp", "mp_regen_amp": "mana regen amp", "hp_regen_amp": "HP regen amp",
    "cooldown": "cooldown reduction", "lifesteal_percent": "lifesteal", "aoe": "area",
    "manacost_reduction": "mana cost", "base_attack_range_melee": "melee reach", "base_attack_range": "reach",
}
PERCENT = {"magic resist", "base magic resist", "spell amp", "spell lifesteal", "lifesteal", "item potency",
           "evasion", "status resistance", "cooldown reduction", "spell damage", "slow resistance",
           "mana regen amp", "HP regen amp", "base attack damage"}
CAST_FIELDS = {
    "AbilityCooldown": "Cooldown %AbilityCooldown%s",
    "AbilityManaCost": "%AbilityManaCost% mana",
    "AbilityHealthCost": "%AbilityHealthCost% HP",
    "AbilityCastRange": "Range %AbilityCastRange%",
}
FIELD = re.compile(r"%([A-Za-z_]\w*)%")


def stats(row):
    labels = dict(row["statLabels"])
    for field, owner in row["owners"].items():
        # Include the explicit passive lines on scripted gear, such as Dagon's
        # Item Potency. Conditional effects belong in the description.
        if owner != "Base stat" and field not in labels:
            continue
        key = field.removeprefix("bonus_").removesuffix("_bonus")
        label = STAT_NAMES.get(key, key.replace("_", " "))
        native = labels.get(field, "")
        percent = label in PERCENT or label.endswith((" pct", " %")) or native.startswith("%")
        amount = row["values"][field]
        if amount:
            sign = "-" if amount < 0 or native.lstrip("%").startswith("-") else "+"
            yield sign + f"%{field}%" + ("%%" if percent else "") + " " + label.removesuffix(" pct").removesuffix(" %")


def emit_guide(ctx, bases: dict, blessings: dict):
    groups = {"TP": [], "Neutral": [], "Gear": [], "Relics": []}
    for row in (*ctx.neutral_items_list, *ctx.shop_timewarped_list, *ctx.boss_relics):
        name = row["itemName"]
        values = bases[name]
        slot = ctx.neutral_slot_by_item.get(name)
        group = "TP" if slot == 15 else "Neutral" if slot == 16 else "Gear"
        cast = icon = ""
        if row.get("bossRelic"):
            group = "Relics"
            stem = row["iconStem"].rsplit("/", 1)[-1]
            if not (ctx.addon_dir / "content/panorama/images/custom_game/boss_relics" / f"{stem}.png").is_file():
                raise ValueError(f"{name} needs boss_relics/{stem}.png")
            icon = "Relic_" + stem
            bonuses, text = row["guideSummary"], row["tooltipDescZh"]
        else:
            text = row["desc"]
            # Blessings lose their handles. E.g. the unconsumed Moon Shard
            # stats do not apply on top of its permanent consumed bonus.
            bonuses = "" if name in blessings else "   ·   ".join(stats(row))
            if row["castable"] and name not in blessings:
                cast = "   ·   ".join(label for key, label in CAST_FIELDS.items() if values.get(key, 0) > 0)

        # Only ship values the card can actually show. The shared scaling
        # policies already encode the caps, weights, sign and rounding.
        fields = set(FIELD.findall(" ".join((bonuses, text, cast))))
        if "effectiveDrPct" in fields and row.get("info", {}).get("id") == "triad_immunity":
            fields.remove("effectiveDrPct")
            fields.update(("baseDrPct", "cycleDrPct"))
        if missing := fields - values.keys():
            raise ValueError(f"{name} has no guide values for {sorted(missing)}")
        groups[group].append(dict(item=name, icon=icon, title=row["name"], stats=bonuses, cast=cast,
                                  text=text, tier=row.get("rarity") or 0, blessing=name in blessings,
                                  base={k: values[k] for k in sorted(fields)}, gold=row.get("goldKeys", [])))
    for cards in groups.values():
        cards.sort(key=lambda c: (c["tier"], c["title"].casefold()))
    header = """export interface GuideItem {
    item: string; icon: string; title: string; tier: number; blessing: boolean;
    stats: string; text: string; cast: string; base: Record<string, number>; gold: string[];
}
export const EQUIPMENT: Record<"TP" | "Neutral" | "Gear" | "Relics", GuideItem[]> = """
    write_text_if_changed(ctx.addon_dir / "src/panorama/generated/equipment.ts",
                          header + json.dumps(groups, ensure_ascii=False, separators=(",", ":")) + ";\n")
