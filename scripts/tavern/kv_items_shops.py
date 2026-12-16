"""Emit `npc_items_override.txt`, `npc_items_custom.txt`, `neutral_items.txt`, `shops.txt`, and precompile item deltas."""

from __future__ import annotations

import re
from typing import Any

from codegen_common import kv_num, resolve_pct_vars, write_text_if_changed
from .boss_relics import compile_boss_relics

from .context import (
    SHOP_BANNED_OVERRIDES,
    CodegenContext,
    _fmt_ability_values_block,
    extract_item_special_map,
    merge_item_kv_entry,
    parse_kv1,
)

from .item_catalog import ENGINE_FIELDS, SHOP_TABS, resolve_policy
from .numeric_rules import exact, whole_gold


# Ignore modifiers such as IMMEDIATE or IGNORE_CHANNEL. Only the cast
# controls distinguish an active item from a proc with an internal cooldown.
_CAST_CONTROLS = {
    "NO_TARGET", "UNIT_TARGET", "POINT", "TOGGLE", "AUTOCAST", "ALT_CASTABLE", "VECTOR_TARGETING",
    "OPTIONAL_NO_TARGET", "OPTIONAL_UNIT_TARGET", "OPTIONAL_POINT",
}


def _item_behavior(ctx: CodegenContext, row: dict) -> str:
    if "customLua" in row:
        return row["customLua"]["behavior"]
    native = ctx.raw_pak_items_kv.get(row["itemName"], {})
    return row["engine"].get("AbilityBehavior", native.get("AbilityBehavior", ""))


def _cast_control(behavior: str) -> bool:
    return any(s.strip().removeprefix("DOTA_ABILITY_BEHAVIOR_") in _CAST_CONTROLS for s in behavior.split("|"))


def _neutral_slots(ctx: CodegenContext) -> dict[str, int]:
    """Classify the effective behavior used in the KV for each authored neutral."""
    slots: dict[str, int] = {}
    errors = []
    for row in ctx.neutral_items_list:
        name = row["itemName"]
        if name == "item_travel_boots_2":
            raise ValueError("neutral.json: Travel Boots II belongs to the main shop")
        behavior = _item_behavior(ctx, row)
        if not isinstance(behavior, str) or not all(
            re.fullmatch(r"DOTA_ABILITY_BEHAVIOR_[A-Z0-9_]+", flag.strip()) for flag in behavior.split("|")
        ):
            errors.append(f"{name} has malformed or missing AbilityBehavior {behavior!r}")
            continue
        flags = {s.strip().removeprefix("DOTA_ABILITY_BEHAVIOR_") for s in behavior.split("|")}
        passive = "PASSIVE" in flags
        active = _cast_control(behavior)
        if passive == active:
            errors.append(f"{name} has ambiguous AbilityBehavior {behavior!r}")
            continue
        slots[name] = 15 if passive else 16
    if errors:
        raise ValueError("neutral.json requires a passive or a cast control on each item:\n" + "\n".join(errors))
    if set(slots.values()) != {15, 16}:
        raise ValueError("neutral.json requires both passive and active neutrals")
    return slots


def _converted_pak_item_cost(pak_ikv: dict[str, Any]) -> int:
    raw_cost = pak_ikv.get("ItemCost", 0)
    return whole_gold(raw_cost, minimum=1) if raw_cost and exact(raw_cost) > 0 else 0


def _is_auto_spell_dmg_tooltip_key(key: str) -> bool:
    k_lo = key.lower()
    return "damage" in k_lo and "pct" not in k_lo and "percent" not in k_lo


def _native_item_values(
    raw_pak_items_kv: dict[str, Any],
    item_name: str,
    authored: dict[str, int | float] | None = None,
    potency_keys: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Suppress Valve's second scaling pass, preserving native 1x fields and authored zeroes."""
    merged: dict[str, Any] = dict(authored or {})
    native = raw_pak_items_kv.get(item_name)
    specials = native.get("AbilityValues") if isinstance(native, dict) else None
    if isinstance(specials, dict):
        for key, special in specials.items():
            if not isinstance(special, dict):
                continue
            flags = {
                k: "0" for k in ("apply_effectiveness", "apply_curio_bonus", "apply_curious_bonus")
                if str(special.get(k, "0")).strip() not in ("", "0")
            }
            if flags:
                current = merged.get(key, special.get("value", ""))
                merged[key] = {**(current if isinstance(current, dict) else {"value": current}), **flags}

    # Every explicit policy is attached to a numeric special by the item loader.
    # Engine cast defaults are resolved later, after the KV overrides have merged.
    for key in potency_keys or ():
        value = merged[key]
        fields = value if isinstance(value, dict) else {"value": value}
        merged[key] = {**fields, "CalculateSpellDamageTooltip": "0"}
    return merged


def _needs_friendly_item_basic_target_fix(
    raw_pak_items_kv: dict[str, Any],
    shop_banned_set: set[str],
    iname: str,
) -> bool:
    ikv = raw_pak_items_kv.get(iname)
    if not isinstance(ikv, dict) or iname in shop_banned_set or str(ikv.get("ItemRecipe", "0")) == "1":
        return False
    beh_s = str(ikv.get("AbilityBehavior", ""))
    team_s = str(ikv.get("AbilityUnitTargetTeam", ""))
    tt_s = str(ikv.get("AbilityUnitTargetType", ""))
    return (
        "UNIT_TARGET" in beh_s
        and "SUPPRESS_ASSOCIATED_CONSUMABLE" not in beh_s
        and ("FRIENDLY" in team_s or "BOTH" in team_s)
        and "DOTA_UNIT_TARGET_HERO" in tt_s
        and "DOTA_UNIT_TARGET_BASIC" not in tt_s
        and "DOTA_UNIT_TARGET_CUSTOM" not in tt_s
        and "DOTA_UNIT_TARGET_BUILDING" not in tt_s
    )


_PAK_STOCK_ZERO_KEYS: tuple[str, ...] = (
    "ItemStockMax",
    "ItemStockInitial",
    "ItemStockTime",
    "ItemInitialStockTime",
    "ItemInitialStockTimeTurbo",
)


def _pak_item_has_stock_keys(raw_pak_items_kv: dict[str, Any], item_name: str) -> bool:
    pak_ikv = raw_pak_items_kv.get(item_name)
    if not isinstance(pak_ikv, dict):
        return False
    return any("stock" in str(k).lower() for k in pak_ikv)


def _precompile_items_data(
    raw_items_kv: dict[str, Any],
    override_items_kv: dict[str, dict[str, Any]],
    custom_items_kv: dict[str, dict[str, Any]],
) -> tuple[
    dict[str, int],
    dict[str, dict[str, Any]],
]:
    merged_kv: dict[str, dict[str, Any]] = {}
    for k, v in raw_items_kv.items():
        if k.startswith("item_") and isinstance(v, dict):
            merged_kv[k] = dict(v)
    for src_kv in (override_items_kv, custom_items_kv):
        for ck, cv in src_kv.items():
            if ck.startswith("item_") and isinstance(cv, dict):
                if ck in merged_kv:
                    merge_item_kv_entry(merged_kv[ck], cv)
                else:
                    merged_kv[ck] = {nk: (dict(nv) if isinstance(nv, dict) else nv) for nk, nv in cv.items()}

    item_costs: dict[str, int] = {}
    item_param_maps: dict[str, dict[str, Any]] = {}

    for key in sorted(merged_kv):
        mkv = merged_kv[key]
        is_recipe = str(mkv.get("ItemRecipe", "0")) == "1"
        if is_recipe:
            continue
        price = mkv.get("ItemCost", 0)
        try:
            cost = exact(price)
        except ValueError as exc:
            raise ValueError(f"{key}.ItemCost: invalid native price {price!r}") from exc
        if cost.denominator != 1 or not 0 <= cost <= 2**31 - 1:
            raise ValueError(f"{key}.ItemCost: expected whole nonnegative gold, got {price!r}")
        if cost:
            item_costs[key] = cost.numerator

        sp = extract_item_special_map(key, mkv)
        pmap: dict[str, Any] = dict(sp)
        for kv_k, alias_k in ENGINE_FIELDS.items():
            if mkv.get(kv_k) is not None:
                pmap[kv_k] = mkv[kv_k]
                if alias_k not in pmap:
                    pmap[alias_k] = mkv[kv_k]
        item_param_maps[key] = pmap

    return item_costs, item_param_maps


def _fmt_custom_lua_item_block(c_entry: dict[str, Any], *, allow_neutral_slot: bool = False) -> str:
    c_iname = str(c_entry["itemName"])
    clua: dict[str, Any] = c_entry["customLua"]
    stem_c = str(
        c_entry.get("iconStem")
        or str(clua.get("texture") or c_iname).replace("item_", "", 1)
    ).strip()
    c_tex = f"item_{stem_c}"
    c_blk = [
        f'\t"{c_iname}"',
        "\t{",
        '\t\t"BaseClass"\t\t\t\t\t\t"item_lua"',
        f'\t\t"ScriptFile"\t\t\t\t\t"{clua["scriptFile"]}"',
        f'\t\t"AbilityBehavior"\t\t\t\t"{clua["behavior"]}"',
        f'\t\t"AbilityTextureName"\t\t\t"{c_tex}"',
    ]
    if clua.get("targetTeam"):
        c_blk.append(f'\t\t"AbilityUnitTargetTeam"\t\t\t"{clua["targetTeam"]}"')
    if clua.get("targetType"):
        c_blk.append(f'\t\t"AbilityUnitTargetType"\t\t\t"{clua["targetType"]}"')
    if clua.get("targetFlags"):
        c_blk.append(f'\t\t"AbilityUnitTargetFlags"\t\t"{clua["targetFlags"]}"')
    for key, value in c_entry["engine"].items():
        c_blk.append(f'\t\t"{key}"\t\t\t"{kv_num(value)}"')
    is_blessing_only = str(c_entry.get("shopTab", "")).strip() == "consumables"
    is_droppable = bool(clua.get("droppable", not is_blessing_only))
    trade = 0 if c_entry.get("bossRelic") else 1
    c_blk.extend([
        f'\t\t"ItemCost"\t\t\t\t\t\t"{c_entry["purchaseGold"]}"',
        f'\t\t"ItemPurchasable"\t\t\t\t"{trade}"',
        '\t\t"SecretShop"\t\t\t\t\t"0"',
        f'\t\t"ItemSellable"\t\t\t\t\t"{trade}"',
        f'\t\t"ItemDroppable"\t\t\t\t\t"{"1" if is_droppable else "0"}"',
        '\t\t"ItemKillable"\t\t\t\t\t"0"',
        '\t\t"ItemPermanent"\t\t\t\t\t"1"',
        '\t\t"ItemIsNeutralActiveDrop"\t\t"0"',
        '\t\t"ItemIsNeutralPassiveDrop"\t\t"0"',
        f'\t\t"SpeciallyBannedFromNeutralSlot"\t"{"0" if allow_neutral_slot else "1"}"',
        f'\t\t"SpeciallyAllowedInNeutralSlot"\t"{"1" if allow_neutral_slot else "0"}"',
        '\t\t"ItemDisassembleRule"\t\t\t"DOTA_ITEM_DISASSEMBLE_NEVER"',
    ])
    if clua.get("displayCharges") is not None:
        c_blk.append(f'\t\t"ItemDisplayCharges"\t\t\t"{int(clua["displayCharges"])}"')
    if clua.get("requiresCharges") is not None:
        c_blk.append(f'\t\t"ItemRequiresCharges"\t\t\t"{int(clua["requiresCharges"])}"')
    fmt_av = {
        key: {"value": value, "CalculateSpellDamageTooltip": "0"}
        if key in c_entry["potencyKeys"] or _is_auto_spell_dmg_tooltip_key(key) else value
        for key, value in c_entry["values"].items()
    }
    if fmt_av:
        c_blk.extend(_fmt_ability_values_block(fmt_av))
    c_blk.append("\t}")
    return "\n".join(c_blk)


def _emit_remaining_pak_item_overrides(
    ctx: CodegenContext,
    item_kv_lines: list[str],
    seen_items: set[str],
    shop_banned_set: set[str],
) -> None:
    raw_pak_items_kv = ctx.raw_pak_items_kv

    item_kv_lines.append("")
    item_kv_lines.append("\t// Stock drops outside the two Lotus neutral pools.")
    for pak_item_nm in sorted(raw_pak_items_kv):
        if (
            not pak_item_nm.startswith("item_")
            or pak_item_nm in seen_items
            or pak_item_nm in shop_banned_set
            or pak_item_nm.startswith("item_recipe_")
            or pak_item_nm.startswith("item_enhancement_")
            or pak_item_nm.endswith("_token")
        ):
            continue
        pak_ikv = raw_pak_items_kv.get(pak_item_nm)
        if not isinstance(pak_ikv, dict) or str(pak_ikv.get("ItemRecipe", "0")) == "1":
            continue
        if (
            str(pak_ikv.get("ItemIsNeutralActiveDrop", "0")) != "1"
            and str(pak_ikv.get("ItemIsNeutralPassiveDrop", "0")) != "1"
        ):
            continue
        seen_items.add(pak_item_nm)
        n_blk = [
            f'\t"{pak_item_nm}"',
            "\t{",
            '\t\t"ItemPurchasable"\t\t\t\t"0"',
            '\t\t"ItemSellable"\t\t\t\t\t"1"',
            '\t\t"ItemDroppable"\t\t\t\t\t"1"',
            '\t\t"ItemKillable"\t\t\t\t\t"0"',
            '\t\t"ItemIsNeutralActiveDrop"\t\t"0"',
            '\t\t"ItemIsNeutralPassiveDrop"\t\t"0"',
            '\t\t"SpeciallyBannedFromNeutralSlot"\t"1"',
            '\t\t"SpeciallyAllowedInNeutralSlot"\t"0"',
            '\t\t"ItemDisassembleRule"\t\t\t"DOTA_ITEM_DISASSEMBLE_NEVER"',
            '\t\t"IsObsolete"\t\t\t\t\t"0"',
        ]
        if _needs_friendly_item_basic_target_fix(raw_pak_items_kv, shop_banned_set, pak_item_nm):
            n_blk.append('\t\t"AbilityUnitTargetType"\t\t\t"DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
        converted_cost = _converted_pak_item_cost(pak_ikv)
        if converted_cost:
            n_blk.append(f'\t\t"ItemCost"\t\t\t\t\t\t"{converted_cost}"')
        pinned_extra_av = _native_item_values(raw_pak_items_kv, pak_item_nm)
        if pinned_extra_av:
            n_blk.extend(_fmt_ability_values_block(pinned_extra_av))
        n_blk.append("\t}")
        item_kv_lines.append("\n".join(n_blk))

    item_kv_lines.append("")
    item_kv_lines.append("\t// Disable ALL pak01 Recipes (`0` Combine Trees / Standalone Direct ItemCost Enforcement):")
    for pak_item_nm in sorted(raw_pak_items_kv):
        if not pak_item_nm.startswith("item_") or pak_item_nm in seen_items:
            continue
        pak_ikv = raw_pak_items_kv.get(pak_item_nm)
        if not isinstance(pak_ikv, dict):
            continue
        if pak_item_nm.startswith("item_recipe_") or str(pak_ikv.get("ItemRecipe", "0")) == "1":
            seen_items.add(pak_item_nm)
            ctx.disabled_pak_recipes_count += 1
            item_kv_lines.append(
                f'\t"{pak_item_nm}"\t\t\t\t\t{{ "ItemCost" "0" "ItemPurchasable" "0" "ItemSellable" "0" "IsObsolete" "1" "ItemRecipe" "0" "ItemResult" "" "ItemRequirements" "" }}'
            )

    item_kv_lines.append("")
    item_kv_lines.append("\t// Purge All Remaining Basic / Intermediate / Unpicked pak01 Items (`ItemPurchasable 0`):")
    for pak_item_nm in sorted(raw_pak_items_kv):
        if not pak_item_nm.startswith("item_") or pak_item_nm in seen_items:
            continue
        pak_ikv = raw_pak_items_kv.get(pak_item_nm)
        if not isinstance(pak_ikv, dict):
            continue
        seen_items.add(pak_item_nm)
        ctx.purged_basic_items_count += 1
        p_fields = ['"ItemPurchasable" "0"', '"ItemDisassembleRule" "DOTA_ITEM_DISASSEMBLE_NEVER"']
        if pak_item_nm == "item_tpscroll":
            tp_cost = whole_gold(pak_ikv.get("ItemCost") or 100, minimum=1)
            p_fields.extend([f'"ItemCost" "{tp_cost}"', '"ItemSellable" "0"', '"ItemDroppable" "0"'])
        else:
            converted_cost = _converted_pak_item_cost(pak_ikv)
            if converted_cost:
                p_fields.append(f'"ItemCost" "{converted_cost}"')
            if pak_item_nm == "item_gem":
                p_fields.append('"ItemDroppable" "0"')
        if _needs_friendly_item_basic_target_fix(raw_pak_items_kv, shop_banned_set, pak_item_nm):
            p_fields.append('"AbilityUnitTargetType" "DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"')
        item_kv_lines.append(f'\t"{pak_item_nm}"\t\t\t\t\t{{ {" ".join(p_fields)} }}')


def _emit_shops_txt(ctx: CodegenContext, shop_items_by_tab: dict[str, list[str]]) -> None:
    shops_out_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '"dota_shops"',
        "{",
    ]
    cur_shop_tab: str | None = None
    seen_shop_tabs: set[str] = set()
    tab_hdr_re = re.compile(r'^\s*"([a-zA-Z0-9_]+)"(?:\s*//.*)?\s*$')

    for raw_sline in ctx.shops_vpk_txt.splitlines():
        s_strip = raw_sline.strip()
        if not s_strip or s_strip.startswith("//") or s_strip == '"dota_shops"':
            continue
        if cur_shop_tab is None:
            m_tab = tab_hdr_re.match(raw_sline)
            if m_tab:
                cur_shop_tab = m_tab.group(1)
        else:
            if s_strip == "{":
                continue
            if s_strip == "}":
                tab_items = shop_items_by_tab.get(cur_shop_tab, []) if cur_shop_tab not in seen_shop_tabs else []
                seen_shop_tabs.add(cur_shop_tab)
                shops_out_lines.append(f'\t"{cur_shop_tab}"')
                shops_out_lines.append("\t{")
                for sit in tab_items:
                    shops_out_lines.append(f'\t\t"item"\t\t"{sit}"')
                shops_out_lines.append("\t}")
                cur_shop_tab = None

    shops_out_lines.append("}")
    shops_out_text = "\n".join(shops_out_lines) + "\n"
    shops_out_path = ctx.addon_dir / "game" / "scripts" / "shops.txt"
    write_text_if_changed(shops_out_path, shops_out_text)
    ctx.shops_out_path = shops_out_path


def _emit_neutral_and_shop_kv_blocks(
    ctx: CodegenContext,
    item_kv_lines: list[str],
    seen_items: set[str],
    shop_banned_set: set[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, list[str]]]:
    raw_pak_items_kv = ctx.raw_pak_items_kv
    custom_neutral: list[dict[str, Any]] = []
    custom_shop: list[dict[str, Any]] = []
    shop_items_by_tab: dict[str, list[str]] = {tab: [] for tab in SHOP_TABS}

    # Keep neutral entries first in shops.txt and the native override file.
    for neutral, rows, custom in (
        (True, ctx.neutral_items_list, custom_neutral),
        (False, ctx.shop_timewarped_list, custom_shop),
    ):
        if not neutral:
            item_kv_lines.extend(["", "\t// Direct purchases from the main shop"])
        for row in rows:
            name = row["itemName"]
            tab = row["shopTab"]
            seen_items.add(name)
            shop_items_by_tab[tab].append(name)
            if "customLua" in row:
                custom.append(row)
                continue

            # Only active items go into the engine neutral slot. The server
            # grants passive items slot 15 via SetTPScrollSlotItemOverride.
            neutral_slot = ctx.neutral_slot_by_item.get(name) == 16
            fields = {
                "ItemCost": row["purchaseGold"], "ItemPurchasable": 1, "SecretShop": 0,
                "ItemSellable": 1, "ItemDroppable": int(neutral or tab != "consumables"),
                "ItemKillable": 0, "ItemIsNeutralActiveDrop": 0, "ItemIsNeutralPassiveDrop": 0,
                "SpeciallyBannedFromNeutralSlot": int(not neutral_slot),
                "SpeciallyAllowedInNeutralSlot": int(neutral_slot),
                "ItemDisassembleRule": "DOTA_ITEM_DISASSEMBLE_NEVER", "IsObsolete": 0,
            }
            if neutral:
                if name == "item_necronomicon_3":
                    fields.update(ItemBaseLevel=3, MaxUpgradeLevel=3)
                else:
                    fields.update(ItemBaseLevel=1, MaxUpgradeLevel=1, MaxLevel=1)
            if _pak_item_has_stock_keys(raw_pak_items_kv, name):
                fields.update(dict.fromkeys(_PAK_STOCK_ZERO_KEYS, 0))
            if (row["engine"].get("AbilityBehavior") != "DOTA_ABILITY_BEHAVIOR_PASSIVE"
                    and _needs_friendly_item_basic_target_fix(raw_pak_items_kv, shop_banned_set, name)):
                fields["AbilityUnitTargetType"] = "DOTA_UNIT_TARGET_HERO | DOTA_UNIT_TARGET_BASIC"
            native = raw_pak_items_kv.get(name)
            if not isinstance(native, dict):
                raise ValueError(f"{name}: missing reachable native item in VPK")
            fields.update(row["engine"])
            item_kv_lines.extend([f'\t"{name}"', "\t{"])
            item_kv_lines.extend(f'\t\t"{key}"\t\t\t\t"{kv_num(value)}"' for key, value in fields.items())
            values = _native_item_values(raw_pak_items_kv, name, row["values"], row["potencyKeys"])
            if values:
                item_kv_lines.extend(_fmt_ability_values_block(values))
            item_kv_lines.append("\t}")

    ctx.pak_neutral_count = len(ctx.neutral_items_list) - len(custom_neutral)
    ctx.pak_shop_tw_count = len(ctx.shop_timewarped_list) - len(custom_shop)
    return custom_neutral, custom_shop, shop_items_by_tab


def emit_items_and_shops(ctx: CodegenContext) -> None:
    """Emit item override/custom/neutral KV + `shops.txt` and precompile item costs."""
    shop_banned_set = set(SHOP_BANNED_OVERRIDES)
    ctx.neutral_slot_by_item = _neutral_slots(ctx)

    item_kv_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '"DOTAAbilities"',
        "{",
        "\t// Passive TP neutrals and active neutrals.",
    ]
    seen_items: set[str] = set()
    custom_lua_neutral_items, custom_lua_shop_items, shop_items_by_tab = _emit_neutral_and_shop_kv_blocks(
        ctx, item_kv_lines, seen_items, shop_banned_set
    )

    ctx.custom_lua_neutral_count = len(custom_lua_neutral_items)
    ctx.custom_lua_shop_count = len(custom_lua_shop_items)

    _emit_remaining_pak_item_overrides(
        ctx, item_kv_lines, seen_items, shop_banned_set
    )

    item_kv_lines.append("}")
    items_override_text = "\n".join(item_kv_lines) + "\n"
    items_override_out = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_items_override.txt"
    write_text_if_changed(items_override_out, items_override_text)
    ctx.items_override_out = items_override_out

    custom_item_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '"DOTAAbilities"',
        "{",
        "",
        "\t// Custom `item_lua` [F4] Timewarped Final Items (`ItemPurchasable 1`, Gold Shop):",
    ]
    custom_item_lines.extend(_fmt_custom_lua_item_block(row) for row in custom_lua_shop_items)
    custom_item_lines.extend(["", "\t// Lua neutral items with special slot eligibility"])
    custom_item_lines.extend(_fmt_custom_lua_item_block(row, allow_neutral_slot=ctx.neutral_slot_by_item[row["itemName"]] == 16)
                             for row in custom_lua_neutral_items)
    ctx.boss_relics = compile_boss_relics(ctx)
    custom_item_lines.extend(_fmt_custom_lua_item_block(row) for row in ctx.boss_relics)
    custom_item_lines.append("}")
    items_custom_content = "\n".join(custom_item_lines) + "\n"
    items_custom_out = ctx.addon_dir / "game" / "scripts" / "npc" / "npc_items_custom.txt"
    write_text_if_changed(items_custom_out, items_custom_content)

    neutral_items_content = """// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND
"neutral_items"
{
\t"madstone_limits"
\t{
\t\t"madstone_no_limit_time"\t\t"999:00"
\t}
\t"neutral_tiers"
\t{
\t}
\t"item_pools"
\t{
\t}
}
"""
    write_text_if_changed(ctx.addon_dir / "game" / "scripts" / "npc" / "neutral_items.txt", neutral_items_content)

    _emit_shops_txt(ctx, shop_items_by_tab)

    ctx.item_costs, ctx.item_param_maps = _precompile_items_data(
        ctx.raw_pak_items_kv,
        parse_kv1(items_override_text).get("DOTAAbilities", {}),
        parse_kv1(items_custom_content).get("DOTAAbilities", {}),
    )
    _resolve_item_policies(ctx)


def _resolve_item_policies(ctx: CodegenContext) -> None:
    """Resolve cast defaults and validate authored references against the merged engine fields."""
    config = ctx.balance_sections["combat"]["customItemPotencyConfig"]
    cast_keys = {
        key: resolve_policy(f"castKeys.{key}", spec, config["categories"])
        for key, spec in config["castKeys"].items()
    }
    for row in (*ctx.neutral_items_list, *ctx.shop_timewarped_list):
        iname = str(row["itemName"])
        row["castable"] = _cast_control(_item_behavior(ctx, row))
        pmap = ctx.item_param_maps.get(iname)
        if not isinstance(pmap, dict):
            raise ValueError(f"{iname}: missing from item_param_maps")
        # Templates can use native and companion values from the same merged entry.
        if ("%" in re.sub(r"%[a-zA-Z_][a-zA-Z0-9_]*%|%%", "", row["desc"])
                or "{" in row["desc"] or "}" in row["desc"]):
            raise ValueError(f"items_english.json {iname}: use %key% for specials and %% for percent signs")
        row["summary"] = resolve_pct_vars(row["desc"], pmap, ctx_label=iname, keep_kv_double_pct=True)
        for key, _ in row["statLabels"]:
            if key not in pmap:
                raise ValueError(f"{iname}: stat label references unknown {key!r}")
        for key, base in row["values"].items():
            if key in pmap and pmap[key] != base:
                raise ValueError(f"{iname}.{key}: item KV value {pmap[key]!r} differs from catalog {base!r}")
        if ctx.item_costs.get(iname, 0) != row["purchaseGold"]:
            raise ValueError(f"{iname}: native ItemCost must match the exact server quote in gold")
        missing = row["values"].keys() - pmap.keys()
        if missing:
            raise ValueError(f"{iname}: missing authored engine specials {sorted(missing)}")
        policies = row["potencyKeys"]
        links = row["engineKeys"]
        for key, spec in cast_keys.items():
            if key not in links and key in pmap and float(str(pmap[key]).split()[0]) > 0:
                policies[key] = spec
        # A link inherits the source policy, including deliberately unscaled values.
        # Initial charges are restored by the armory using the linked field.
        for key, linked in links.items():
            if key not in pmap:
                raise ValueError(f"{iname}: engine link {key} is missing from the merged item")
            if linked in policies and key != "ItemInitialCharges":
                policies[key] = policies[linked]
        # Aliases exist only for display. Canonicalize their tokens once so
        # linked, fixed and default cast fields use the identical HUD policy.
        for key, alias in ENGINE_FIELDS.items():
            if alias not in row["values"] and key in pmap and pmap.get(alias) == pmap[key]:
                row["desc"] = row["desc"].replace(f"%{alias}%", f"%{key}%")
        if not policies:
            raise ValueError(f"{iname}: expected at least one scalable field")
