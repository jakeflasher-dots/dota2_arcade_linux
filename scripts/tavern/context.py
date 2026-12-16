"""Shared `CodegenContext`, KV1 parser, and item/type helpers for `scripts/tavern/`."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import re
from typing import Any

from codegen_common import kv_num, ts_ident_or_str

KV_TOKEN_RE = re.compile(r'//[^\r\n]*|"(?:\\.|[^"\\])*"|\{|\}|[^\s"{}]+')
ROSTER_SKIPPED_CONSTRUCT_ROLES = frozenset({"ABILITY_SUMMON", "UTILITY_UNIT"})

SHOP_BANNED_OVERRIDES: tuple[str, ...] = (
    "item_tpscroll",
    "item_helm_of_the_dominator",
    "item_recipe_helm_of_the_dominator",
    "item_helm_of_the_overlord",
    "item_recipe_helm_of_the_overlord",
    "item_rapier",
    "item_recipe_rapier",
    "item_hand_of_midas",
    "item_recipe_hand_of_midas",
    "item_infused_raindrop",
    "item_gem",
    "item_ward_observer",
    "item_ward_sentry",
    "item_ward_dispenser",
    "item_smoke_of_deceit",
    "item_dust",
    "item_branches",
    "item_bottle",
    "item_blood_grenade",
    "item_famango",
    "item_enchanted_mango",
    "item_faerie_fire",
    "item_tango",
    "item_clarity",
    "item_flask",
)


def parse_kv1(text: str) -> dict[str, Any]:
    """Lightweight deterministic Valve KeyValues1 parser (`DOTAHeroes` / `DOTAAbilities`)."""
    tokens = [tok for tok in KV_TOKEN_RE.findall(text) if not tok.startswith("//")]
    idx = 0
    n = len(tokens)

    def unq(raw: str) -> str:
        return raw[1:-1] if len(raw) >= 2 and raw[0] == '"' and raw[-1] == '"' else raw

    def read_block() -> dict[str, Any]:
        nonlocal idx
        out: dict[str, Any] = {}
        while idx < n and tokens[idx] != "}":
            if tokens[idx] == "#base":
                idx += 2
                continue
            key = unq(tokens[idx])
            idx += 1
            if idx >= n:
                break
            if tokens[idx] == "{":
                idx += 1
                val = read_block()
                if idx < n and tokens[idx] == "}":
                    idx += 1
                if key in out and isinstance(out[key], dict) and isinstance(val, dict):
                    out[key].update(val)
                else:
                    out[key] = val
            else:
                val = unq(tokens[idx])
                idx += 1
                out[key] = val
        return out

    return read_block()


def ts_widened_type(key: str, val: Any) -> str:
    """Emit ergonomic widened TypeScript types so numeric fields type as `number` rather than narrow literals."""
    if key == "furnaceOdds":
        return "readonly (readonly [number, number, number, number])[]"
    if key in ("keystoneMilestones", "rerollGold"):
        return "readonly number[]"
    if key in ("meleeOnly", "rangedOnly"):
        return "readonly string[]"
    if isinstance(val, bool):
        return "boolean"
    if isinstance(val, (int, float)):
        return "number"
    if isinstance(val, str):
        return "string"
    if isinstance(val, list):
        if not val:
            return "readonly unknown[]"
        elem_types = sorted({ts_widened_type("", v) for v in val})
        inner = elem_types[0] if len(elem_types) == 1 else f"({' | '.join(elem_types)})"
        if inner.startswith("readonly "):
            inner = f"({inner})"
        return f"readonly {inner}[]"
    if isinstance(val, dict):
        if not val:
            return "Readonly<Record<string, never>>"
        props = [f"readonly {ts_ident_or_str(str(k))}: {ts_widened_type(str(k), v)};" for k, v in val.items()]
        return "{ " + " ".join(props) + " }"
    raise TypeError(f"Unsupported TS type value for {key}: {val!r}")


def extract_kv_nums(raw_val: Any) -> list[float]:
    nums: list[float] = []
    for tok in str(raw_val).replace("/", " ").split():
        tok_clean = tok.lstrip("+")
        if tok_clean.endswith("%"):
            tok_clean = tok_clean[:-1]
        try:
            nums.append(float(tok_clean))
        except ValueError:
            pass
    return nums


_LEGACY_SPECIAL_METADATA = frozenset({
    "var_type", "LinkedSpecialBonus", "LinkedSpecialBonusField", "LinkedSpecialBonusOperation",
    "CalculateSpellDamageTooltip", "RequiresScepter", "RequiresShard", "ad_linked_abilities", "levelkey",
})


def legacy_item_values(iblk: dict[str, Any]) -> dict[str, Any]:
    """Keep whole rank strings until the merged item is projected for its HUD."""
    out = {}
    asp = iblk.get("AbilitySpecial")
    if isinstance(asp, dict):
        for sub in asp.values():
            if isinstance(sub, dict):
                for k, v in sub.items():
                    if k not in _LEGACY_SPECIAL_METADATA and isinstance(v, (str, int, float)):
                        out.setdefault(str(k), v)
    return out


def extract_item_special_map(item_name: str, iblk: dict[str, Any]) -> dict[str, float]:
    """Extract flattened numeric `AbilityValues` / `AbilitySpecial` entries for `item_name`."""
    m_lvl = re.search(r"_([2-9])$", item_name)
    lvl_idx = (int(m_lvl.group(1)) - 1) if m_lvl else 0
    out: dict[str, float] = {}

    def parse_num_str(raw_s: str) -> float:
        parts = [tok for tok in str(raw_s).replace("\t", " ").split(" ") if tok]
        if not parts:
            return 0.0
        pick = parts[min(lvl_idx, len(parts) - 1)]
        if pick.endswith("%"):
            pick = pick[:-1]
        try:
            return float(pick)
        except ValueError:
            return 0.0

    av = iblk.get("AbilityValues")
    if isinstance(av, dict):
        for k, v in av.items():
            if isinstance(v, dict):
                if "value" in v:
                    out[str(k)] = parse_num_str(str(v["value"]))
            elif isinstance(v, (str, int, float)):
                out[str(k)] = parse_num_str(str(v))

    for k, v in legacy_item_values(iblk).items():
        if k not in out:
            out[k] = parse_num_str(str(v))
    return out


def _deep_copy_kv_dict(src: dict[str, Any]) -> dict[str, Any]:
    return {k: (_deep_copy_kv_dict(v) if isinstance(v, dict) else v) for k, v in src.items()}


def fmt_ability_values_block(av_dict: dict[str, Any], indent: str = "\t\t") -> list[str]:
    """Format an `AbilityValues` KV block, emitting nested subblocks for dict entries (e.g. `apply_effectiveness`)."""
    lines = [f'{indent}"AbilityValues"', f"{indent}{{"]
    for ak, av in av_dict.items():
        if isinstance(av, dict):
            lines.append(f'{indent}\t"{ak}"')
            lines.append(f"{indent}\t{{")
            for sub_k, sub_v in av.items():
                lines.append(f'{indent}\t\t"{sub_k}"\t\t"{kv_num(sub_v)}"')
            lines.append(f"{indent}\t}}")
        else:
            lines.append(f'{indent}\t"{ak}"\t\t"{kv_num(av)}"')
    lines.append(f"{indent}}}")
    return lines


_fmt_ability_values_block = fmt_ability_values_block


def merge_item_kv_entry(dst: dict[str, Any], src: dict[str, Any]) -> None:
    """Deep-merge nested `AbilityValues` / `ItemRequirements` blocks so override KVs preserve base `items.txt` keys."""
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            nested = _deep_copy_kv_dict(dst[k])
            merge_item_kv_entry(nested, v)
            dst[k] = nested
        elif isinstance(v, dict):
            dst[k] = _deep_copy_kv_dict(v)
        else:
            dst[k] = v


@dataclass
class CodegenContext:
    repo_root: Path
    addon_dir: Path
    data_dir: Path
    pak: Any = None
    shops_vpk_txt: str = ""
    raw_pak_items_kv: dict[str, Any] = field(default_factory=dict)

    # Raw & normalized data
    balance_sections: dict[str, dict[str, Any]] = field(default_factory=dict)
    balance_ui_sections: dict[str, dict[str, Any]] = field(default_factory=dict)
    overhaul_rows: list[dict[str, Any]] = field(default_factory=list)
    hero_ability_effects: dict[str, Any] = field(default_factory=dict)
    hero_ability_text: dict[str, Any] = field(default_factory=dict)
    ai_cast_specs: list[dict[str, Any]] = field(default_factory=list)
    ai_tactical_tuning: dict[str, Any] = field(default_factory=dict)
    omg_blacklisted: list[str] = field(default_factory=list)
    omg_keep_hidden: dict[str, list[str]] = field(default_factory=dict)
    historical_items_list: list[dict[str, Any]] = field(default_factory=list)
    boss_relics: list[dict[str, Any]] = field(default_factory=list)
    shop_timewarped_list: list[dict[str, Any]] = field(default_factory=list)
    omg_abilities_data: dict[str, Any] = field(default_factory=dict)
    omg_fallbacks_data: dict[str, str] = field(default_factory=dict)
    omg_overrides_data: dict[str, Any] = field(default_factory=dict)
    mutator_params: dict[str, dict[str, Any]] = field(default_factory=dict)
    amon_skills_data: dict[str, Any] = field(default_factory=dict)
    commanders_rows: list[dict[str, Any]] = field(default_factory=list)
    constructs_list: list[dict[str, Any]] = field(default_factory=list)

    # Open `npc_units_custom.txt` lines until post-roster flush
    units_kv_lines: list[str] = field(default_factory=list)
    units_out: Path | None = None

    # Items & shops outputs
    items_override_out: Path | None = None
    shops_out_path: Path | None = None
    extra_tp_slot_items: list[str] = field(default_factory=list)
    item_costs: dict[str, int] = field(default_factory=dict)
    item_param_maps: dict[str, dict[str, Any]] = field(default_factory=dict)
    pak_historical_count: int = 0
    custom_lua_historical_count: int = 0
    pak_shop_tw_count: int = 0
    custom_lua_shop_count: int = 0
    disabled_pak_recipes_count: int = 0
    purged_basic_items_count: int = 0

    # Heroes, compat, roster
    hero_attributes: dict[str, list[float]] = field(default_factory=dict)
    hero_unit_fields: dict[str, dict[str, int | float]] = field(default_factory=dict)
    native_ability_sources: dict[str, dict[str, Any]] = field(default_factory=dict)
    native_ability_targets: set[str] = field(default_factory=set)
    native_ability_patches: dict[str, dict[str, Any]] = field(default_factory=dict)
    native_unit_defs: dict[str, dict[str, Any]] = field(default_factory=dict)
    book_summon_bases: dict[str, dict[str, int | float]] = field(default_factory=dict)
    base_hero_kv: dict[str, Any] = field(default_factory=dict)
    global_ab_kv: dict[str, Any] = field(default_factory=dict)
    all_ab_defs_for_compat: dict[str, dict[str, Any]] = field(default_factory=dict)
    native_ab_defs: dict[str, dict[str, Any]] = field(default_factory=dict)
    hero_vpk_paths: list[str] = field(default_factory=list)
    ab_schinese_map: dict[str, str] = field(default_factory=dict)
    playable_heroes: list[str] = field(default_factory=list)
    hero_proj_speeds: dict[str, int] = field(default_factory=dict)
    ab_to_hero_for_proj: dict[str, str] = field(default_factory=dict)
    birth_layouts: dict[str, dict[str, str]] = field(default_factory=dict)
    birth_runtime_slots: dict[str, dict[int, str]] = field(default_factory=dict)
    birth_ability_meta: dict[str, dict[str, Any]] = field(default_factory=dict)
    birth_descriptions_zh: dict[str, str] = field(default_factory=dict)
    hero_sub_abilities: dict[str, list[str]] = field(default_factory=dict)
    hero_fallback_icons: dict[str, str] = field(default_factory=dict)
    hero_kv_cache: dict[str, str] = field(default_factory=dict)
    parent_to_companions: dict[str, list[str]] = field(default_factory=dict)
    companion_to_parent: dict[str, str] = field(default_factory=dict)
    omg_compat_masks: dict[str, int] = field(default_factory=dict)
    top_level_ab_dmg_list: list[str] = field(default_factory=list)
    generated_ability_proj_specs: dict[str, tuple[str, int]] = field(default_factory=dict)
    roster_res: dict[str, Any] = field(default_factory=dict)

    # Enemy loadouts, hazards & TS catalogs
    stock_item_primary_stats: dict[str, dict[str, float]] = field(default_factory=dict)
    enemy_loadout_rows: list[dict[str, Any]] = field(default_factory=list)
    enemy_loadout_key_pairs: list[tuple[str, int]] = field(default_factory=list)
    hero_only_target_abilities: list[str] = field(default_factory=list)
    dodge_hazard_specs: dict[str, dict[str, Any]] = field(default_factory=dict)
    merged_fallbacks: dict[str, str] = field(default_factory=dict)

    # Icons, abilities, localization summary counters
    custom_game_pngs_count: int = 0
    abilities_custom_out: Path | None = None
    abilities_override_out: Path | None = None
    emitted_override_count: int = 0
    schinese_tokens_count: int = 0

    def print_summary(self) -> None:
        from .numeric_scale import scale
        units = scale()
        print(
            f"[numeric] combat /{units['combatDivisor']}, attributes /{units['attributeDivisor']}, "
            f"gold=vanilla 1x, "
            f"heroes={len(self.hero_unit_fields)}, native ability patches={len(self.native_ability_patches)}, "
            f"overhauls={len(self.overhaul_rows)}, purchases={len(self.shop_timewarped_list) + len(self.historical_items_list)}, "
            f"boss relics={len(self.boss_relics)}, ability shares={len(self.balance_sections['combat']['abilityAttrAmpShare'])}"
        )
        print(
            f"[gen_tavern_kv] "
            f"units={self.units_out.relative_to(self.repo_root)} (+{self.roster_res['roster_units_count']} roster + {self.roster_res['cmd_carriers_count']} cmd carriers), "
            f"abilities={self.abilities_custom_out.relative_to(self.repo_root)} (+{self.roster_res['roster_abilities_count']} unit abs) & "
            f"{self.abilities_override_out.relative_to(self.repo_root)} ({self.emitted_override_count} creature target overrides), "
            f"items={self.items_override_out.relative_to(self.repo_root)} ({self.pak_historical_count} pak01 tw + {self.custom_lua_historical_count} lua tw + {len(self.shop_timewarped_list)} F4 shop [{self.pak_shop_tw_count} pak01 + {self.custom_lua_shop_count} lua] + {self.disabled_pak_recipes_count} disabled recipes + {self.purged_basic_items_count} purged basics, "
            f"shops={self.shops_out_path.relative_to(self.repo_root)}, costs={len(self.item_costs)}), "
            f"balance={len(self.balance_sections)} sections, ai_cast_specs={len(self.ai_cast_specs)}, "
            f"schinese={self.schinese_tokens_count} tokens, heroes={len(self.playable_heroes)}, "
            f"icons={self.custom_game_pngs_count} custom UI PNGs"
        )
