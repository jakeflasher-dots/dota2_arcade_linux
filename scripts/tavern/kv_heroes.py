"""Discover playable heroes, emit `herolist.txt` / `npc_heroes_custom.txt` / `hero_birth_generated.ts`, and run roster codegen."""

from __future__ import annotations

from pathlib import Path
import re
import tomllib
from typing import Any

from arcade_linux.skinchanger_capture import parse_kv1_localization_tokens
from codegen_common import ts_literal, ts_str, write_text_if_changed
from roster import run_unit_roster_codegen
from roster.ability_pfx_overrides import resolve_commander_ranged_projectiles
from roster.kv_helpers import KV_INT_FIELDS, fmt_kv_int

from .context import CodegenContext, extract_kv_nums, parse_kv1
from .ability_extras import ATTRIBUTES, unit_fields
from .kv_abilities import inject_curated_innate_ab_defs, prepare_native_abilities
from .numeric_rules import decimal_text, exact, number, rules
from .kv_units import add_native_summons, flush_units_kv
from .load import (
    CHAINED_SUB_ABILITY_EXCLUDED_GRANTS,
    CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS,
    EXPLICIT_HERO_SCEPTER_SHARD_GRANTS,
    OMG_BOSS_SKIP_EXACT,
    OMG_COMPANION_PASSIVE_MAP,
    OMG_STAND_CRASH_BLACKLIST,
    collect_parent_scepter_shard_companions,
    is_minion_only_ability,
    is_scepter_granted,
    is_scepter_or_shard_gated_companion,
    is_shard_granted,
    prune_chained_companions_from_grants,
)
from .mutators import compute_compat_and_proj_specs

_INNATE_DEFAULT_FALLBACK_URI = "s2r://panorama/images/hud/facets/innate_icon_large_png.vtex"
# Native birth-slot swaps replacing one retail ability on a hero with another retail ability
# from that hero's VPK KV (no Lua wrapper).
_NATIVE_BIRTH_SLOT_OVERRIDES: dict[tuple[str, str], tuple[str, str]] = {
    ("npc_dota_hero_omniknight", "basic1"): ("omniknight_martyr", "omniknight_repel"),
}
_ATTRIBUTE_TALENT_PREFIXES: tuple[str, ...] = (
    "special_bonus_strength_",
    "special_bonus_agility_",
    "special_bonus_intelligence_",
    "special_bonus_all_stats_",
)


def _load_innate_assignments(data_dir: Path) -> dict[str, str]:
    path = data_dir / "balance" / "innate_assignments.toml"
    if not path.is_file():
        raise ValueError(f"Missing required innate assignment catalog: {path}")
    with path.open("rb") as stream:
        cfg = tomllib.load(stream)
    raw = cfg.get("assignments")
    if not isinstance(raw, dict) or not raw:
        raise ValueError(f"{path}: [assignments] must be a non-empty table mapping hero_npc -> innate_ability")
    assignments: dict[str, str] = {}
    for raw_hero, raw_innate in raw.items():
        if not isinstance(raw_hero, str) or not raw_hero.strip():
            raise ValueError(f"{path}: [assignments] hero key must be a non-empty string, got {raw_hero!r}")
        if not isinstance(raw_innate, str) or not raw_innate.strip():
            raise ValueError(
                f"{path}: [assignments].{raw_hero} must be a non-empty ability name, got {raw_innate!r}"
            )
        assignments[raw_hero.strip()] = raw_innate.strip()
    return assignments


def _record_birth_ab_meta(
    ab_defs: dict[str, dict[str, Any]],
    ability_titles: dict[str, str],
    birth_ability_meta: dict[str, dict[str, Any]],
    h_npc: str,
    ab_key: str,
    slot_cat: str,
    *,
    is_active_innate: bool = False,
) -> None:
    adef = ab_defs.get(ab_key, {})
    if not isinstance(adef, dict):
        adef = {}
    beh = str(adef.get("AbilityBehavior", ""))
    dmg_t = str(adef.get("AbilityUnitDamageType", ""))
    max_lv_raw = str(adef.get("MaxLevel", "1" if slot_cat == "INNATE" else ("3" if slot_cat == "ULTIMATE" else "4")))
    try:
        max_lv = max(1, int(max_lv_raw.split()[0]))
    except ValueError:
        max_lv = 1 if slot_cat == "INNATE" else (3 if slot_cat == "ULTIMATE" else 4)
    is_passive = ("DOTA_ABILITY_BEHAVIOR_PASSIVE" in beh) and not is_active_innate
    has_scepter = str(adef.get("HasScepterUpgrade", "0")) == "1"
    has_shard = str(adef.get("HasShardUpgrade", "0")) == "1"
    if "MAGICAL" in dmg_t:
        role_tag = "MAGICAL"
    elif "PHYSICAL" in dmg_t:
        role_tag = "PHYSICAL"
    elif "SUMMON" in ab_key.upper() or "WARD" in ab_key.upper() or "BEAR" in ab_key.upper():
        role_tag = "SUMMON_CONTROL"
    elif is_passive:
        role_tag = "TANK_AURA"
    else:
        role_tag = "UNIVERSAL"
    title = ability_titles.get(ab_key.lower(), ab_key)
    birth_ability_meta[ab_key] = {
        "cnName": title,
        "heroNpc": h_npc,
        "category": slot_cat,
        "maxLevel": max_lv,
        "isPassive": is_passive,
        "isActiveInnate": is_active_innate,
        "hasScepter": has_scepter,
        "hasShard": has_shard,
        "roleTag": role_tag,
    }


def _select_hero_birth_slots(
    h_npc: str,
    hero_abs: list[tuple[int, str, dict[str, Any]]],
    ab_defs: dict[str, dict[str, Any]],
) -> tuple[dict[str, str], bool]:
    def linked_closure(start_ab: str) -> set[str]:
        visited = {start_ab}
        stack = [start_ab]
        while stack:
            cur = stack.pop()
            cdef = ab_defs.get(cur, {})
            lk = str(cdef.get("LinkedAbility", "")).strip() if isinstance(cdef, dict) else ""
            if lk and lk not in visited:
                visited.add(lk)
                stack.append(lk)
        return visited

    ult_candidates = [
        (i, ab, adef)
        for (i, ab, adef) in hero_abs
        if "ULTIMATE" in str(adef.get("AbilityType", ""))
        and "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in str(adef.get("AbilityBehavior", ""))
        and str(adef.get("IsGrantedByScepter", "0")) != "1"
        and str(adef.get("IsGrantedByShard", "0")) != "1"
    ]
    ult0: str | None = None
    if ult_candidates:
        ult_candidates.sort(key=lambda x: (0 if x[0] == 6 else (1 if x[0] > 6 else 2), x[0]))
        ult0 = ult_candidates[0][1]

    innate_candidates = [
        (i, ab, adef)
        for (i, ab, adef) in hero_abs
        if str(adef.get("Innate", "0")) == "1"
        and ab != ult0
        and (
            "DOTA_ABILITY_BEHAVIOR_PASSIVE" in str(adef.get("AbilityBehavior", ""))
            or "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in str(adef.get("AbilityBehavior", ""))
        )
    ]
    innate0: str | None = None
    innate0_is_active = False
    if innate_candidates:
        innate_candidates.sort(
            key=lambda x: (
                0 if "DOTA_ABILITY_BEHAVIOR_PASSIVE" in str(x[2].get("AbilityBehavior", "")) else 1,
                0 if "DOTA_ABILITY_BEHAVIOR_INNATE_UI" in str(x[2].get("AbilityBehavior", "")) else 1,
                0 if "DOTA_ABILITY_BEHAVIOR_HIDDEN" not in str(x[2].get("AbilityBehavior", "")) else 1,
                x[0],
            )
        )
        innate0 = innate_candidates[0][1]
        innate0_beh = str(innate_candidates[0][2].get("AbilityBehavior", ""))
        innate0_is_active = "DOTA_ABILITY_BEHAVIOR_PASSIVE" not in innate0_beh

    used_for_slots: set[str] = set()
    if ult0:
        used_for_slots |= linked_closure(ult0)
    if innate0:
        used_for_slots |= linked_closure(innate0)

    basics: list[str] = []
    for _i, ab, adef in hero_abs:
        if ab in used_for_slots:
            continue
        atype = str(adef.get("AbilityType", ""))
        beh = str(adef.get("AbilityBehavior", ""))
        if "ULTIMATE" in atype or str(adef.get("Innate", "0")) == "1":
            continue
        if "DOTA_ABILITY_BEHAVIOR_HIDDEN" in beh or "DOTA_ABILITY_BEHAVIOR_NOT_LEARNABLE" in beh:
            continue
        if str(adef.get("IsGrantedByScepter", "0")) == "1" or str(adef.get("IsGrantedByShard", "0")) == "1":
            continue
        if str(adef.get("MaxLevel", "4")) == "0":
            continue
        basics.append(ab)
        used_for_slots |= linked_closure(ab)
        if len(basics) == 3:
            break

    layout_entry: dict[str, str] = {}
    if innate0:
        layout_entry["innate0"] = innate0
    layout_entry["basic0"] = basics[0]
    layout_entry["basic1"] = basics[1]
    layout_entry["basic2"] = basics[2]
    layout_entry["ult0"] = ult0
    return layout_entry, innate0_is_active


def _replace_birth_slots(
    layout: dict[str, str],
    abilities: list[tuple[int, str, dict[str, Any]]],
    replacements: list[dict[str, Any]],
) -> dict[str, str]:
    """Keep save IDs on the logical bar and return logical-slot -> runtime Lua ability overrides."""
    incoming = {row["birth_slot"]: row for row in replacements}
    if len(incoming) != len(replacements) or not incoming.keys() <= layout.keys():
        raise ValueError(f"Invalid or duplicated replacement slots for {layout}")
    original = {layout[key] for key in incoming}
    if original != {row["target_ability"] for row in replacements}:
        raise ValueError(f"Native ability slots changed for {sorted(original)}. Check the birth replacements.")
    positions = {i for i, name, _ in abilities if name in original}
    if len(positions) != len(original):
        raise ValueError(f"Birth slot replacement targets missing from native slots: {sorted(original)}")
    layout.update({key: row["target_ability"] for key, row in incoming.items()})
    return {key: str(row["runtime_ability"]) for key, row in incoming.items()}


def _discover_playable_heroes(ctx: CodegenContext) -> dict[str, str]:
    pak = ctx.pak
    hero_ranged_proj: dict[str, str] = {}
    ctx.base_hero_kv = parse_kv1(pak["scripts/npc/heroes/npc_dota_hero_base.txt"].read().decode("utf-8", "replace"))[
        "DOTAHeroes"
    ]["npc_dota_hero_base"]
    ctx.global_ab_kv = parse_kv1(pak["scripts/npc/npc_abilities.txt"].read().decode("utf-8", "replace")).get(
        "DOTAAbilities", {}
    )
    ability_base_kv = (
        ctx.global_ab_kv.get("ability_base", {}) if isinstance(ctx.global_ab_kv.get("ability_base"), dict) else {}
    )
    for gak, gav in ctx.global_ab_kv.items():
        if isinstance(gav, dict) and gak not in ("Version", "ability_base"):
            ctx.native_ability_sources[gak] = gav
            merged_entry = dict(ability_base_kv)
            merged_entry.update(gav)
            ctx.all_ab_defs_for_compat[gak] = merged_entry
    ctx.hero_vpk_paths = sorted(
        p for p in pak if p.startswith("scripts/npc/heroes/npc_dota_hero_") and p.endswith(".txt")
    )

    # Native English titles serve every pick, including the draft and Amon.
    # Preserve the same labels on scripted replacements and their source IDs.
    prefix = "dota_tooltip_ability_"
    localization = parse_kv1_localization_tokens(pak.read("resource/localization/abilities_english.txt").decode("utf-8-sig"))
    titles = ctx.ability_titles
    for key, value in localization.items():
        if key.startswith(prefix) and value.strip():
            titles[key.removeprefix(prefix)] = value.strip()
    custom_en = parse_kv1_localization_tokens((ctx.data_dir / "ui/english.kv.in").read_text(encoding="utf-8"))
    for key, value in custom_en.items():
        if key.startswith(prefix) and value.strip():
            titles[key.removeprefix(prefix)] = value.strip()
    with (ctx.data_dir / "ui/innates_english.toml").open("rb") as stream:
        titles.update((name, text[0]) for name, text in tomllib.load(stream).items())
    for row in ctx.overhaul_rows:
        native = row["target_ability"]
        titles[row["runtime_ability"]] = titles.get(native) or row["en"][0]

    hero_slot_abilities: set[str] = set()
    hero_scepter_shard_grants: dict[str, dict[str, list[str]]] = {}
    hero_vpk_slots: dict[str, dict[int, str]] = {}
    hero_base_mana: dict[str, int | float] = {}
    birth_slot_runtime_map: dict[str, dict[str, str]] = {}
    native_innate_slots: dict[str, tuple[int, str]] = {}
    retired_native_birth_abs: set[str] = set()
    birth_replacements: dict[str, list[dict[str, Any]]] = {}
    swapped_overhaul_targets: set[str] = set()
    for row in ctx.overhaul_rows:
        tgt_o = str(row.get("target_ability") or "").strip()
        rt_o = str(row.get("runtime_ability") or tgt_o).strip()
        if tgt_o and rt_o and rt_o != tgt_o:
            swapped_overhaul_targets.add(tgt_o)
        if "birth_slot" in row:
            birth_replacements.setdefault(row["hero_npc"], []).append(row)
    swapped_override_subs: set[str] = set()
    for grp_k in ("linkedCompanions", "heroTwinFamilyAbilities"):
        for p_ab, c_list in (ctx.omg_overrides_data or {}).get(grp_k, {}).items():
            if str(p_ab).strip() in swapped_overhaul_targets:
                for c_ab in c_list:
                    c_s = str(c_ab).strip()
                    if c_s and c_s != str(p_ab).strip():
                        swapped_override_subs.add(c_s)

    def ensure_fallback_icon(ab_key: str, ab_def: dict[str, Any] | None) -> None:
        if not ab_key or ab_key in ctx.hero_fallback_icons:
            return
        direct_vtex = f"panorama/images/spellicons/{ab_key}_png.vtex_c"
        if direct_vtex not in pak:
            alt_tex = str(ab_def.get("AbilityTextureName", "")).strip() if isinstance(ab_def, dict) else ""
            alt_vtex = f"panorama/images/spellicons/{alt_tex}_png.vtex_c" if alt_tex else ""
            if alt_vtex and alt_vtex in pak:
                ctx.hero_fallback_icons[ab_key] = f"s2r://panorama/images/spellicons/{alt_tex}_png.vtex"
            else:
                ctx.hero_fallback_icons[ab_key] = _INNATE_DEFAULT_FALLBACK_URI

    for h_path in ctx.hero_vpk_paths:
        h_npc = Path(h_path).stem
        if h_npc in ("npc_dota_hero_base", "npc_dota_hero_target_dummy", "npc_dota_hero_chen"):
            continue
        raw_hero_txt = pak[h_path].read().decode("utf-8", "replace")
        ctx.hero_kv_cache[h_npc] = raw_hero_txt
        parsed_root = parse_kv1(raw_hero_txt)
        h_block = parsed_root.get("DOTAHeroes", {}).get(h_npc, {})
        if not isinstance(h_block, dict):
            continue
        if str(h_block.get("Enabled", ctx.base_hero_kv.get("Enabled", "1"))) == "0":
            continue
        ctx.playable_heroes.append(h_npc)
        if any(row.get("hero_npc") == h_npc for row in ctx.commanders_rows):
            # Retail hero HP, mana, attack and attributes stay at vanilla 1x; override base MR
            # plus StatusHealth/StatusMana whenever numericRules differs from npc_dota_hero_base.
            base_hp_rule = rules()["baseHealth"]
            base_mana_rule = rules()["baseMana"]
            raw = {**ctx.base_hero_kv, "StatusHealth": base_hp_rule,
                   "StatusMana": base_mana_rule, **h_block}
            fields = unit_fields(raw)
            for kv_key, rule_val in (("StatusHealth", base_hp_rule), ("StatusMana", base_mana_rule)):
                if kv_key not in h_block and exact(rule_val) != exact(ctx.base_hero_kv[kv_key]):
                    fields[kv_key] = number(exact(rule_val))
            ctx.hero_unit_fields[h_npc] = fields
            ctx.hero_attributes[h_npc] = [number(exact(raw[k])) for k in ATTRIBUTES]
            hero_base_mana[h_npc] = number(exact(raw["StatusMana"]))
        atk_cap = str(h_block.get("AttackCapabilities", ctx.base_hero_kv.get("AttackCapabilities", "")))
        if "RANGED" in atk_cap:
            orig_proj = str(h_block.get("ProjectileModel", ctx.base_hero_kv.get("ProjectileModel", ""))).strip()
            if orig_proj:
                hero_ranged_proj[h_npc] = orig_proj
        try:
            ctx.hero_proj_speeds[h_npc] = int(
                float(str(h_block.get("ProjectileSpeed", ctx.base_hero_kv.get("ProjectileSpeed", "0"))).split()[0])
            )
        except ValueError:
            ctx.hero_proj_speeds[h_npc] = 0

        ab_defs: dict[str, dict[str, Any]] = {k: v for k, v in ctx.global_ab_kv.items() if isinstance(v, dict)}
        for sub_blk in (parsed_root.get("DOTAAbilities"), h_block.get("AbilityDefinitions")):
            if isinstance(sub_blk, dict):
                for k, v in sub_blk.items():
                    if isinstance(v, dict):
                        ab_defs[k] = v
                        if k != "Version":
                            ctx.native_ability_targets.add(k)
                            ctx.native_ability_sources[k] = v
                            merged_entry = dict(ctx.all_ab_defs_for_compat.get(k, ability_base_kv))
                            merged_entry.update(v)
                            ctx.all_ab_defs_for_compat[k] = merged_entry

        hero_abs: list[tuple[int, str, dict[str, Any]]] = []
        vpk_slot_map: dict[int, str] = {}
        seen_hero_ab: set[str] = set()
        for slot_i in range(1, 36):
            ab_name = str(h_block.get(f"Ability{slot_i}", ctx.base_hero_kv.get(f"Ability{slot_i}", ""))).strip()
            if ab_name:
                vpk_slot_map[slot_i] = ab_name
                ctx.native_ability_targets.add(ab_name)
            if not ab_name or ab_name == "generic_hidden" or ab_name.startswith("special_bonus_") or ab_name in seen_hero_ab:
                continue
            seen_hero_ab.add(ab_name)
            hero_slot_abilities.add(ab_name)
            ctx.ab_to_hero_for_proj[ab_name] = h_npc
            hero_abs.append((slot_i, ab_name, ab_defs.get(ab_name, {})))
        hero_vpk_slots[h_npc] = vpk_slot_map

        drafts = h_block.get("AbilityDraftAbilities")
        if isinstance(drafts, dict):
            for entry in drafts.values():
                if isinstance(entry, str):
                    ctx.native_ability_targets.update(n.strip() for n in entry.split(",") if n.strip())
        scepter_grants: list[str] = []
        shard_grants: list[str] = []
        excluded_birth_grants = CHAINED_SUB_ABILITY_EXCLUDED_GRANTS | CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS
        for _i, ab_name, adef in hero_abs:
            if ab_name in excluded_birth_grants or is_minion_only_ability(ab_name):
                continue
            if is_scepter_granted(adef) and ab_name not in scepter_grants:
                scepter_grants.append(ab_name)
            if is_shard_granted(adef) and ab_name not in shard_grants:
                shard_grants.append(ab_name)
        for _i, _ab_name, adef in hero_abs:
            ad_extra = adef.get("AbilityDraftExtraAbilities") if isinstance(adef, dict) else None
            if not isinstance(ad_extra, dict):
                continue
            for raw_ex, raw_val in sorted(ad_extra.items()):
                ex_ab = str(raw_ex).strip()
                if (
                    ex_ab not in seen_hero_ab
                    or ex_ab in excluded_birth_grants
                    or is_minion_only_ability(ex_ab)
                ):
                    continue
                val_lo = str(raw_val).strip().lower()
                if val_lo == "scepter" and ex_ab not in scepter_grants:
                    scepter_grants.append(ex_ab)
                elif val_lo == "shard" and ex_ab not in shard_grants:
                    shard_grants.append(ex_ab)
        if scepter_grants or shard_grants:
            grant_spec: dict[str, list[str]] = {}
            if scepter_grants:
                grant_spec["scepter"] = scepter_grants
            if shard_grants:
                grant_spec["shard"] = shard_grants
            hero_scepter_shard_grants[h_npc] = grant_spec

        layout_entry, innate0_is_active = _select_hero_birth_slots(h_npc, hero_abs, ab_defs)
        swapped_out_native_birth: set[str] = set()
        for (ov_hero, ov_slot), (expected_old, replacement_ab) in _NATIVE_BIRTH_SLOT_OVERRIDES.items():
            if ov_hero != h_npc:
                continue
            current_ab = layout_entry.get(ov_slot)
            if current_ab != expected_old:
                raise ValueError(
                    f"{h_npc}.{ov_slot}: expected native {expected_old!r} before override to {replacement_ab!r}, got {current_ab!r}"
                )
            if replacement_ab not in ab_defs:
                raise ValueError(
                    f"{h_npc}.{ov_slot}: native replacement {replacement_ab!r} missing from VPK ability definitions"
                )
            layout_entry[ov_slot] = replacement_ab
            swapped_out_native_birth.add(expected_old)
            retired_native_birth_abs.add(expected_old)
            ctx.native_ability_targets.add(replacement_ab)
            hero_slot_abilities.add(replacement_ab)
            ctx.ab_to_hero_for_proj[replacement_ab] = h_npc
        orig_innate0 = layout_entry.get("innate0")
        if orig_innate0:
            innate_slots = [slot_i for slot_i, ab_n, _ in hero_abs if ab_n == orig_innate0]
            if len(innate_slots) == 1:
                native_innate_slots[h_npc] = (innate_slots[0], orig_innate0)
            elif len(innate_slots) > 1:
                raise ValueError(
                    f"{h_npc}: multiple native ability slots for innate {orig_innate0!r}: {innate_slots}"
                )
        if h_npc in birth_replacements:
            birth_slot_runtime_map[h_npc] = _replace_birth_slots(layout_entry, hero_abs, birth_replacements[h_npc])
            innate_rep = next((r for r in birth_replacements[h_npc] if r.get("birth_slot") == "innate0"), None)
            if innate_rep is not None:
                innate0_is_active = "DOTA_ABILITY_BEHAVIOR_PASSIVE" not in str(innate_rep.get("behavior") or "")

        for slot_key, slot_ab in layout_entry.items():
            slot_cat = "INNATE" if slot_key == "innate0" else ("ULTIMATE" if slot_key == "ult0" else "BASIC")
            _record_birth_ab_meta(
                ab_defs,
                ctx.ability_titles,
                ctx.birth_ability_meta,
                h_npc,
                slot_ab,
                slot_cat,
                is_active_innate=(slot_key == "innate0" and innate0_is_active),
            )
            ensure_fallback_icon(slot_ab, ab_defs.get(slot_ab))

        if h_npc == "npc_dota_hero_phantom_assassin" and "phantom_assassin_blur" in seen_hero_ab:
            _record_birth_ab_meta(
                ab_defs,
                ctx.ability_titles,
                ctx.birth_ability_meta,
                h_npc,
                "phantom_assassin_blur",
                "INNATE",
                is_active_innate=True,
            )

        ctx.birth_layouts[h_npc] = layout_entry

        chosen_primary = set(layout_entry.values())
        hero_swapped_linked_subs: set[str] = set()
        for _i, p_ab, p_def in hero_abs:
            if p_ab in swapped_overhaul_targets and isinstance(p_def, dict):
                la = str(p_def.get("LinkedAbility") or "").strip()
                if la and la != p_ab:
                    hero_swapped_linked_subs.add(la)
        for _i, sub_ab, sub_def in hero_abs:
            if not isinstance(sub_def, dict):
                continue
            la = str(sub_def.get("LinkedAbility") or "").strip()
            dep = str(sub_def.get("DependentOnAbility") or "").strip()
            if la in swapped_overhaul_targets or (
                dep in swapped_overhaul_targets and str(sub_def.get("Innate", "0")).strip() != "1"
            ):
                hero_swapped_linked_subs.add(sub_ab)
        sub_list = [
            ab
            for (_i, ab, _adef) in hero_abs
            if ab not in chosen_primary
            and ab not in swapped_out_native_birth
            and ab not in CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS
            and ab not in swapped_override_subs
            and ab not in hero_swapped_linked_subs
        ]
        if sub_list:
            ctx.hero_sub_abilities[h_npc] = sub_list
            for sub_ab in sub_list:
                sub_def = ab_defs.get(sub_ab, {})
                if sub_ab not in ctx.birth_ability_meta and sub_ab.lower() in ctx.ability_titles:
                    sub_type = str(sub_def.get("AbilityType", "")) if isinstance(sub_def, dict) else ""
                    sub_cat = (
                        "ULTIMATE"
                        if "ULTIMATE" in sub_type
                        or sub_ab == "invoker_deafening_blast"
                        else "BASIC"
                    )
                    _record_birth_ab_meta(
                        ab_defs,
                        ctx.ability_titles,
                        ctx.birth_ability_meta,
                        h_npc,
                        sub_ab,
                        sub_cat,
                    )
                ensure_fallback_icon(sub_ab, sub_def)

    # Register curated custom innates before applying `data/balance/innate_assignments.toml`
    # so every assigned innate resolves against `ctx.all_ab_defs_for_compat` and gets full metadata/compat masks.
    inject_curated_innate_ab_defs(ctx)
    innate_assignments = _load_innate_assignments(ctx.data_dir)
    cmd_hero_set = {str(r.get("hero_npc") or "").strip() for r in ctx.commanders_rows if r.get("hero_npc")}

    omg_specs_by_name: dict[str, dict[str, Any]] = {
        str(sp.get("abilityName") or ""): sp
        for sp in (ctx.omg_abilities_data or {}).get("specs", [])
        if sp.get("abilityName")
    }
    replaced_native_innates: set[str] = set()
    for h_npc, assigned_innate in sorted(innate_assignments.items()):
        if h_npc not in cmd_hero_set:
            raise ValueError(
                f"innate_assignments.toml: {h_npc!r} is not a playable Commander in commanders.jsonl"
            )
        if h_npc not in ctx.birth_layouts:
            raise ValueError(
                f"innate_assignments.toml: {h_npc!r} is not a playable Commander hero in birth_layouts"
            )
        if assigned_innate not in ctx.all_ab_defs_for_compat:
            raise ValueError(
                f"innate_assignments.toml: assigned innate {assigned_innate!r} for {h_npc} is not defined"
            )
        slot_info = native_innate_slots.get(h_npc)
        if slot_info is None:
            raise ValueError(
                f"innate_assignments.toml: {h_npc} has no resolvable native innate Ability slot"
            )
        _slot_i, orig_innate0 = slot_info
        existing_rt_innate = birth_slot_runtime_map.get(h_npc, {}).get("innate0")
        if existing_rt_innate is not None:
            raise ValueError(
                f"innate_assignments.toml: innate0 for {h_npc} is already overridden to {existing_rt_innate!r}"
            )
        ctx.birth_layouts[h_npc]["innate0"] = assigned_innate
        if orig_innate0 != assigned_innate:
            replaced_native_innates.add(orig_innate0)
        _record_birth_ab_meta(
            ctx.all_ab_defs_for_compat,
            ctx.ability_titles,
            ctx.birth_ability_meta,
            h_npc,
            assigned_innate,
            "INNATE",
            is_active_innate=False,
        )
        omg_sp = omg_specs_by_name.get(assigned_innate)
        if omg_sp is not None:
            if omg_sp.get("roleTag"):
                ctx.birth_ability_meta[assigned_innate]["roleTag"] = str(omg_sp["roleTag"])
            if isinstance(omg_sp.get("heroNpc"), str):
                ctx.birth_ability_meta[assigned_innate]["heroNpc"] = omg_sp["heroNpc"]
        ensure_fallback_icon(assigned_innate, ctx.all_ab_defs_for_compat.get(assigned_innate))

    # Merge explicit custom Scepter/Shard grants (`ot_bloodseeker_blood_mist`) BEFORE slot baking
    # so they bake directly into `npc_heroes_custom.txt` (`Ability8+`) instead of runtime `AddAbility`.
    for exp_hero, exp_spec in sorted(EXPLICIT_HERO_SCEPTER_SHARD_GRANTS.items()):
        hero_bucket = hero_scepter_shard_grants.setdefault(exp_hero, {})
        for kind in ("scepter", "shard"):
            exp_list = exp_spec.get(kind, ())
            if not exp_list:
                continue
            dst_list = hero_bucket.setdefault(kind, [])
            for g_ab in exp_list:
                if g_ab not in dst_list:
                    dst_list.append(g_ab)
                sub_bucket = ctx.hero_sub_abilities.setdefault(exp_hero, [])
                if g_ab not in sub_bucket:
                    sub_bucket.append(g_ab)

    # Universal 4+2 slot baking for every playable Commander:
    #   Ability1..3 = basic0..2 (Q/W/E)
    #   Ability4    = ot_omg_empty_basic (D, empty placeholder)
    #   Ability5    = ot_omg_empty_ult   (F, empty placeholder)
    #   Ability6    = ult0 (R)
    #   Ability7    = resolved innate0 (Kez keeps A7..A11 Sai kit and moves kez_switch_weapons to A20)
    #   Ability8+   = retained hidden in-place sub-abilities & Bucket A passive grants
    #   Any remaining non-talent inherited VPK slot -> "" (clears stale handles at spawn)
    _KEZ_SAI_NATIVE_SLOTS: tuple[tuple[int, str], ...] = (
        (7, "kez_falcon_rush"),
        (8, "kez_talon_toss"),
        (9, "kez_shodo_sai"),
        (10, "kez_ravens_veil"),
        (11, "kez_shodo_sai_parry_cancel"),
    )
    for h_npc in sorted(cmd_hero_set):
        layout = ctx.birth_layouts.get(h_npc)
        if layout is None:
            continue
        rt_ov = birth_slot_runtime_map.get(h_npc, {})
        vpk_slots = hero_vpk_slots.get(h_npc, {})
        talent_slots = {idx for idx, ab in vpk_slots.items() if ab.startswith("special_bonus_")}
        baked: dict[int, str] = {
            1: rt_ov.get("basic0", layout["basic0"]),
            2: rt_ov.get("basic1", layout["basic1"]),
            3: rt_ov.get("basic2", layout["basic2"]),
            4: "ot_omg_empty_basic",
            5: "ot_omg_empty_ult",
            6: rt_ov.get("ult0", layout["ult0"]),
        }
        resolved_innate = rt_ov.get("innate0", layout.get("innate0", ""))
        retained_subs = list(ctx.hero_sub_abilities.get(h_npc, ()))
        if h_npc == "npc_dota_hero_kez":
            for k_idx, k_ab in _KEZ_SAI_NATIVE_SLOTS:
                baked[k_idx] = k_ab
            if resolved_innate:
                if 20 in talent_slots:
                    raise ValueError(f"{h_npc}: Ability20 unexpectedly collides with a talent slot")
                baked[20] = resolved_innate
        else:
            if resolved_innate:
                if 7 in talent_slots:
                    raise ValueError(f"{h_npc}: Ability7 unexpectedly collides with a talent slot")
                baked[7] = resolved_innate
            cursor = 8
            for sub_ab in retained_subs:
                if sub_ab in baked.values():
                    continue
                while cursor in talent_slots or cursor in baked:
                    cursor += 1
                if cursor > 24:
                    raise ValueError(f"{h_npc}: retained sub-abilities overflow Ability24: {retained_subs}")
                baked[cursor] = sub_ab
                cursor += 1
        for raw_idx in vpk_slots:
            if raw_idx not in talent_slots and raw_idx not in baked:
                baked[raw_idx] = ""
        ctx.birth_runtime_slots[h_npc] = baked

    still_used_birth_abs: set[str] = set()
    for blay in ctx.birth_layouts.values():
        still_used_birth_abs.update(blay.values())
    for subs in ctx.hero_sub_abilities.values():
        still_used_birth_abs.update(subs)
    for retired_ab in (replaced_native_innates | retired_native_birth_abs) - still_used_birth_abs:
        ctx.birth_ability_meta.pop(retired_ab, None)
        ctx.native_ability_targets.discard(retired_ab)
        ctx.hero_fallback_icons.pop(retired_ab, None)
        if retired_ab in retired_native_birth_abs:
            ctx.all_ab_defs_for_compat.pop(retired_ab, None)
            ctx.native_ab_defs.pop(retired_ab, None)
            ctx.native_ability_sources.pop(retired_ab, None)
            hero_slot_abilities.discard(retired_ab)

    parent_to_scepter_shard_companions = collect_parent_scepter_shard_companions(
        ctx.all_ab_defs_for_compat,
        hero_slot_abilities,
    )
    for grant_spec in hero_scepter_shard_grants.values():
        for kind in ("scepter", "shard"):
            for g_ab in grant_spec.get(kind, ()):
                ensure_fallback_icon(g_ab, ctx.all_ab_defs_for_compat.get(g_ab))
    for p_ab, grant_spec in parent_to_scepter_shard_companions.items():
        ensure_fallback_icon(p_ab, ctx.all_ab_defs_for_compat.get(p_ab))
        for kind in ("scepter", "shard"):
            for g_ab in grant_spec.get(kind, ()):
                ensure_fallback_icon(g_ab, ctx.all_ab_defs_for_compat.get(g_ab))

    setattr(ctx, "hero_base_mana", hero_base_mana)
    setattr(ctx, "hero_slot_abilities", hero_slot_abilities)
    setattr(ctx, "hero_scepter_shard_grants", dict(sorted(hero_scepter_shard_grants.items())))
    setattr(ctx, "parent_to_scepter_shard_companions", parent_to_scepter_shard_companions)
    return hero_ranged_proj


def _fmt_scepter_shard_grant_lines(grant_map: dict[str, dict[str, list[str]]]) -> list[str]:
    out: list[str] = []
    for k, spec in sorted(grant_map.items()):
        parts: list[str] = []
        scepter_abs = spec.get("scepter")
        shard_abs = spec.get("shard")
        if scepter_abs:
            parts.append(f"scepter: [{', '.join(ts_str(x) for x in scepter_abs)}]")
        if shard_abs:
            parts.append(f"shard: [{', '.join(ts_str(x) for x in shard_abs)}]")
        if parts:
            out.append(f"    {ts_str(k)}: {{ {', '.join(parts)} }},")
    return out


def _emit_ability_amounts(ctx: CodegenContext) -> None:
    """Keep the resolved flat ranks for Tavern-owned reads and enforce integer mana/damage invariants."""
    amounts: dict[str, list[int]] = {}
    invested: dict[str, dict[str, list[int | float]]] = {}
    fractional_mana: list[str] = []
    fractional_damage: list[str] = []
    attribute_talents = _ATTRIBUTE_TALENT_PREFIXES

    def ranks(raw: Any) -> list[int | float]:
        if isinstance(raw, dict):
            # A static series cannot replace an upgrade or a dynamic cost.
            if any(k.startswith(("special_bonus_", "ad_special_bonus_")) or
                   k in ("dynamic_value", "hero_levelup", "levelkey") for k in raw):
                return []
            raw = raw.get("value", "")
        return [number(exact(token)) for token in str(raw).split()]

    for name in sorted(ctx.native_ability_targets | set(ctx.overhaul_custom_ab_defs)):
        definition = ctx.all_ab_defs_for_compat.get(name, {})
        values = definition.get("AbilityValues", {})
        # A flat learned grant enters the ledger from its converted source.
        # Temporary attribute shifts have no entry in this table.
        if name == "attribute_bonus" or name.removeprefix("ad_").startswith(attribute_talents):
            key = "attribute_bonus_all" if name == "attribute_bonus" else "value"
            flat = ranks(values.get(key, ""))
            if flat:
                invested[name] = {key: flat}
        damage = ranks(definition.get("AbilityDamage", ""))
        if any(damage):
            if any(isinstance(v, float) for v in damage):
                fractional_damage.append(f"{name}={damage}")
            else:
                amounts[name] = [int(v) for v in damage]
        raw = values.get("AbilityManaCost", values.get("AbilityManacost", definition.get("AbilityManaCost", "")))
        if name.startswith("ot_") and "mana_cost" in values:
            raw = values["mana_cost"]
        mana = ranks(raw)
        if any(isinstance(v, float) for v in mana):
            fractional_mana.append(f"{name}={mana}")
    for row in ctx.overhaul_rows:
        if row["id"] == "morphling_syntropy_tide":
            values = row["vals"]
            invested[row["runtime_ability"]] = {key: ranks(values[key]) for key in ("bonus_str", "bonus_agi")}
    for name, cost in ctx.roster_res["ability_costs"].items():
        if isinstance(cost, float) and not cost.is_integer():
            fractional_mana.append(f"{name}={cost}")
    if fractional_mana:
        raise ValueError("Fractional AbilityManaCost values remain after integerization: " + ", ".join(fractional_mana))
    if fractional_damage:
        raise ValueError("Fractional AbilityDamage values remain after integerization: " + ", ".join(fractional_damage))
    amount_type = "Readonly<Record<string, readonly number[] | undefined>>"
    out = [
        "// Generated from resolved ability ranks. This table is only for Tavern-owned flat reads.",
        f"export const BASE_DAMAGE: {amount_type} = " + ts_literal(amounts) + ";",
        f"export const LEARNED_ATTRIBUTE_RANKS: Readonly<Record<string, {amount_type} | undefined>> = "
        + ts_literal(invested) + ";",
        "export const BOOK_SUMMON_BASES: Readonly<Record<string, { hp: number; attackMin: number; attackMax: number }>> = "
        + ts_literal(ctx.book_summon_bases) + ";",
        "export const GENERATED_COMPANION_TO_PARENT_MAP: Readonly<Record<string, string | undefined>> = "
        + ts_literal(ctx.companion_to_parent) + ";",
    ]
    path = ctx.addon_dir / "src/vscripts/shared/ability_amounts_generated.ts"
    write_text_if_changed(path, "\n".join(out) + "\n")


def _augment_custom_companions_and_overhaul_aliases(ctx: CodegenContext) -> None:
    """Fold custom `ot_*` linked companions and auto-derived non-prefix overhaul root aliases."""
    runtime_to_target: dict[str, str] = {}
    for row in ctx.overhaul_rows:
        rt = str(row.get("runtime_ability") or "").strip()
        tgt = str(row.get("target_ability") or "").strip()
        if rt and tgt and rt != tgt:
            runtime_to_target[rt] = tgt

    linked_comps: dict[str, list[str]] = ctx.omg_overrides_data.get("linkedCompanions", {})
    for p_key, comp_list in sorted(linked_comps.items()):
        if p_key in ctx.parent_to_companions:
            continue
        if p_key not in ctx.all_ab_defs_for_compat:
            raise ValueError(f"hero_overrides.json linkedCompanions parent {p_key!r} is not defined")
        valid_children: list[str] = []
        for raw_c in comp_list:
            c_key = str(raw_c).strip()
            if not c_key or c_key == p_key:
                continue
            if c_key not in ctx.all_ab_defs_for_compat:
                raise ValueError(f"hero_overrides.json linkedCompanions[{p_key!r}] child {c_key!r} is not defined")
            if is_minion_only_ability(c_key):
                continue
            if c_key in CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS:
                continue
            if is_scepter_or_shard_gated_companion(p_key, c_key, ctx.all_ab_defs_for_compat):
                continue
            if c_key not in valid_children:
                valid_children.append(c_key)
        if not valid_children:
            continue
        ctx.omg_keep_hidden[p_key] = list(valid_children)
        ctx.parent_to_companions[p_key] = list(valid_children)
        canonical_parent = runtime_to_target.get(p_key, p_key)
        if canonical_parent != p_key:
            ctx.companion_to_parent.setdefault(p_key, canonical_parent)
        for c_key in valid_children:
            ctx.companion_to_parent.setdefault(c_key, canonical_parent)

    for rt, tgt in sorted(runtime_to_target.items()):
        if rt.startswith("ot_") and rt != f"ot_{tgt}":
            root_tgt = tgt[:-3] if tgt.endswith("_ad") else tgt
            ctx.companion_to_parent.setdefault(rt, root_tgt)

    ctx.omg_keep_hidden = dict(sorted(ctx.omg_keep_hidden.items()))
    ctx.parent_to_companions = dict(sorted(ctx.parent_to_companions.items()))
    ctx.companion_to_parent = dict(sorted(ctx.companion_to_parent.items()))


def _emit_hero_birth_ts(ctx: CodegenContext) -> None:
    mana = getattr(ctx, "hero_base_mana", {})
    birth_ts_lines = [
        "// Auto-generated from local pak01_dir.vpk scripts/npc/heroes/npc_dota_hero_*.txt — DO NOT EDIT BY HAND",
        'export { GENERATED_COMPANION_TO_PARENT_MAP } from "../shared/ability_amounts_generated";',
        "",
        "export const HERO_BASE_MANA: Record<string, number> = " + ts_literal(mana) + ";",
        "export const HERO_NATURAL_ATTRIBUTES: Record<string, number[]> = " + ts_literal(ctx.hero_attributes) + ";",
        "export interface HeroBirthLayoutSpec {",
        "    innate0?: string;",
        "    basic0?: string;",
        "    basic1?: string;",
        "    basic2?: string;",
        "    ult0?: string;",
        "}",
        "",
        "export const GENERATED_HERO_BIRTH_LAYOUTS: Record<string, HeroBirthLayoutSpec> = {",
    ]
    for h_npc in ctx.playable_heroes:
        spec = ctx.birth_layouts[h_npc]
        parts = [f'{k}: "{spec[k]}"' for k in ("innate0", "basic0", "basic1", "basic2", "ult0") if k in spec]
        birth_ts_lines.append(f'    "{h_npc}": {{ {", ".join(parts)} }},')
    birth_ts_lines.extend([
        "};",
        "",
        "export const HERO_NATIVE_SUB_ABILITIES: Record<string, string[]> = {",
    ])
    for h_npc in sorted(ctx.hero_sub_abilities):
        subs_csv = ", ".join(f'"{s}"' for s in ctx.hero_sub_abilities[h_npc])
        birth_ts_lines.append(f'    "{h_npc}": [{subs_csv}],')
    birth_ts_lines.extend([
        "};",
        "",
        "export interface HeroBirthAbilityMetaSpec {",
        "    cnName: string;",
        "    heroNpc: string;",
        '    category: "INNATE" | "BASIC" | "ULTIMATE";',
        "    maxLevel: number;",
        "    isPassive: boolean;",
        "    isActiveInnate?: boolean;",
        "    scalesWithHeroLevel: boolean;",
        "    spawnName?: string;",
        "    hasScepter: boolean;",
        "    hasShard: boolean;",
        '    roleTag: "PHYSICAL" | "MAGICAL" | "TANK_AURA" | "SUMMON_CONTROL" | "UNIVERSAL";',
        "    compatMask: number;",
        "}",
        "",
        "export const GENERATED_HERO_BIRTH_ABILITY_META: Record<string, HeroBirthAbilityMetaSpec> = {",
    ])
    for ab_key in sorted(ctx.birth_ability_meta):
        m = ctx.birth_ability_meta[ab_key]
        escaped_title = str(m["cnName"]).replace("\\", "\\\\").replace('"', '\\"')
        act_str = ", isActiveInnate: true" if m.get("isActiveInnate") else ""
        scales_str = str(bool(m.get("scalesWithHeroLevel", False))).lower()
        spawn_str = f', spawnName: {ts_str(m["spawnName"])}' if m.get("spawnName") else ""
        cmask = int(m["compatMask"])
        birth_ts_lines.append(
            f'    "{ab_key}": {{ cnName: "{escaped_title}", heroNpc: "{m["heroNpc"]}", category: "{m["category"]}", '
            f'maxLevel: {m["maxLevel"]}, isPassive: {str(bool(m["isPassive"])).lower()}{act_str}, '
            f'scalesWithHeroLevel: {scales_str}{spawn_str}, '
            f'hasScepter: {str(bool(m.get("hasScepter", False))).lower()}, hasShard: {str(bool(m.get("hasShard", False))).lower()}, '
            f'roleTag: "{m["roleTag"]}", compatMask: {cmask} }},'
        )
    birth_ts_lines.extend([
        "};",
        "",
        "export const GENERATED_PARENT_TO_COMPANIONS_MAP: Record<string, string[]> = {",
        *(f'    "{pk}": [{", ".join(ts_str(x) for x in pv)}],' for pk, pv in ctx.parent_to_companions.items()),
        "};",
        "",
        "export const CONFLICT_SCEPTER_SHARD_EXCLUDED_ABILITIES: Readonly<Record<string, true | undefined>> = {",
        *(f"    {ts_str(ab)}: true," for ab in sorted(CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS)),
        "};",
        "",
        "export const CHAINED_SUB_ABILITY_EXCLUDED_ABILITIES: Readonly<Record<string, true | undefined>> = {",
        *(f"    {ts_str(ab)}: true," for ab in sorted(CHAINED_SUB_ABILITY_EXCLUDED_GRANTS)),
        "};",
        "",
        "export const COMPANION_PASSIVE_MAP: Readonly<Record<string, readonly string[] | undefined>> = {",
        *(
            f"    {ts_str(pk)}: [{', '.join(ts_str(x) for x in pv)}],"
            for pk, pv in sorted(OMG_COMPANION_PASSIVE_MAP.items())
        ),
        "};",
        "",
        "export const OMG_BOSS_SKIP_EXACT: Readonly<Record<string, 1 | undefined>> = {",
        *(f"    {ts_str(ab)}: 1," for ab in OMG_BOSS_SKIP_EXACT),
        "};",
        "",
        "export const OMG_STAND_CRASH_BLACKLIST: Readonly<Record<string, 1 | undefined>> = {",
        *(f"    {ts_str(ab)}: 1," for ab in OMG_STAND_CRASH_BLACKLIST),
        "};",
        "",
        "export interface HeroScepterShardGrantSpec {",
        "    readonly scepter?: readonly string[];",
        "    readonly shard?: readonly string[];",
        "}",
        "",
        "export const GENERATED_HERO_SCEPTER_SHARD_GRANTS: Record<string, HeroScepterShardGrantSpec> = {",
        *_fmt_scepter_shard_grant_lines(getattr(ctx, "hero_scepter_shard_grants", {})),
        "};",
        "",
        "export const GENERATED_PARENT_TO_SCEPTER_SHARD_COMPANIONS: Record<string, HeroScepterShardGrantSpec> = {",
        *_fmt_scepter_shard_grant_lines(getattr(ctx, "parent_to_scepter_shard_companions", {})),
        "};",
        "",
        "export const GENERATED_TOP_LEVEL_ABILITY_DAMAGE_SET: Record<string, 1> = {",
        *(f'    "{tab}": 1,' for tab in ctx.top_level_ab_dmg_list),
        "};",
        "",
        "export const PULL_RADIUS_KEY: Readonly<Record<string, string | undefined>> = {",
        *(f"    {ts_str(ab)}: {ts_str(meta['pullRadiusKey'])}," for ab, meta in sorted(ctx.birth_ability_meta.items())
          if meta.get("pullRadiusKey")),
        "};",
        "",
        "export interface GeneratedAbilityProjSpec {",
        "    readonly vpcf: string;",
        "    readonly speed: number;",
        "}",
        "",
        "export const GENERATED_ABILITY_PROJ_SPECS: Readonly<Record<string, GeneratedAbilityProjSpec | undefined>> = {",
        *(
            f'    "{pab}": {{ vpcf: "{pvpcf}", speed: {pspd} }},'
            for pab, (pvpcf, pspd) in ctx.generated_ability_proj_specs.items()
        ),
        "};",
    ])
    birth_ts_out = ctx.addon_dir / "src" / "vscripts" / "data" / "hero_birth_generated.ts"
    write_text_if_changed(birth_ts_out, "\n".join(birth_ts_lines) + "\n")


def _ability_has_nonzero_hero_levelup(ab_def: dict[str, Any] | None) -> bool:
    if not isinstance(ab_def, dict):
        return False
    av = ab_def.get("AbilityValues")
    if not isinstance(av, dict):
        return False
    for raw in av.values():
        if not isinstance(raw, dict):
            continue
        hl = raw.get("hero_levelup")
        if hl is not None and any(n != 0 for n in extract_kv_nums(str(hl).replace("=", ""))):
            return True
    return False


def emit_heroes_and_roster(ctx: CodegenContext) -> None:
    from .overhauls import inject_overhaul_and_invoker_ab_defs

    hero_ranged_proj = _discover_playable_heroes(ctx)
    add_native_summons(ctx)
    prepare_native_abilities(ctx)
    inject_overhaul_and_invoker_ab_defs(ctx)
    overhaul_rt_by_tgt = {
        str(r["target_ability"]).strip(): str(r["runtime_ability"]).strip()
        for r in ctx.overhaul_rows
        if str(r.get("runtime_ability") or r["target_ability"]).strip() != str(r["target_ability"]).strip()
    }
    for ab_key, meta in ctx.birth_ability_meta.items():
        eff_ab = str(meta.get("spawnName") or overhaul_rt_by_tgt.get(ab_key) or ab_key)
        meta["scalesWithHeroLevel"] = _ability_has_nonzero_hero_levelup(ctx.all_ab_defs_for_compat.get(eff_ab))
    ranged_proj_overrides = resolve_commander_ranged_projectiles(
        ctx.addon_dir, ctx.pak, hero_ranged_proj, ctx.commanders_rows
    )
    compute_compat_and_proj_specs(ctx)
    _augment_custom_companions_and_overhaul_aliases(ctx)
    excluded_grant_children = (
        set(ctx.companion_to_parent.keys())
        | CHAINED_SUB_ABILITY_EXCLUDED_GRANTS
        | CONFLICT_SCEPTER_SHARD_EXCLUDED_GRANTS
    )
    setattr(
        ctx,
        "hero_scepter_shard_grants",
        prune_chained_companions_from_grants(
            getattr(ctx, "hero_scepter_shard_grants", {}),
            excluded_grant_children,
        ),
    )
    setattr(
        ctx,
        "parent_to_scepter_shard_companions",
        prune_chained_companions_from_grants(
            getattr(ctx, "parent_to_scepter_shard_companions", {}),
            excluded_grant_children,
        ),
    )

    cmd_hero_set = {str(r.get("hero_npc") or "").strip() for r in ctx.commanders_rows if r.get("hero_npc")}
    playable_custom_heroes = [h_npc for h_npc in ctx.playable_heroes if h_npc in cmd_hero_set]

    missing = cmd_hero_set - set(playable_custom_heroes)
    if missing:
        raise ValueError(f"commanders.jsonl: missing hero KV for {sorted(missing)}")
    herolist_lines = ['"CustomHeroList"', "{"]
    for h_npc in playable_custom_heroes:
        herolist_lines.append(f'\t"{h_npc}"\t\t"1"')
    herolist_lines.append("}")
    write_text_if_changed(ctx.addon_dir / "game" / "scripts" / "npc" / "herolist.txt", "\n".join(herolist_lines) + "\n")

    heroes_custom_lines = [
        "// Auto-generated by scripts/gen_lotus_kv.py — DO NOT EDIT BY HAND",
        '"DOTAHeroes"',
        "{",
        '\t"Version"\t\t"1"',
    ]
    for h_npc in playable_custom_heroes:
        heroes_custom_lines.extend([
            f'\t"{h_npc}_ot"',
            "\t{",
            f'\t\t"override_hero"\t\t\t"{h_npc}"',
            '\t\t"DisableWearables"\t\t"1"',
            '\t\t"Model"\t\t\t\t\t"models/props_gameplay/dummy/dummy_large.vmdl"',
            '\t\t"Model1"\t\t\t\t""',
            '\t\t"Model2"\t\t\t\t""',
            '\t\t"Model3"\t\t\t\t""',
            '\t\t"AbilityLayout"\t\t\t"6"',
        ])
        for key, value in ctx.hero_unit_fields[h_npc].items():
            formatted = fmt_kv_int(key, value) if key in KV_INT_FIELDS else decimal_text(value)
            heroes_custom_lines.append(f'\t\t"{key}"\t\t"{formatted}"')
        for index, ability in sorted(ctx.birth_runtime_slots.get(h_npc, {}).items()):
            heroes_custom_lines.append(f'\t\t"Ability{index}"\t\t"{ability}"')
        remapped_proj = ranged_proj_overrides.get(h_npc, "")
        if remapped_proj:
            heroes_custom_lines.append(f'\t\t"ProjectileModel"\t\t"{remapped_proj}"')
            proj_spd = int(ctx.hero_proj_speeds.get(h_npc, 0) or 0)
            if proj_spd > 0:
                heroes_custom_lines.append(f'\t\t"ProjectileSpeed"\t\t"{proj_spd}"')
        if h_npc == "npc_dota_hero_wisp":
            heroes_custom_lines.append('\t\t"HealthBarOffset"\t\t"236"')
        heroes_custom_lines.append("\t}")
    heroes_custom_lines.append("}")
    write_text_if_changed(
        ctx.addon_dir / "game" / "scripts" / "npc" / "npc_heroes_custom.txt",
        "\n".join(heroes_custom_lines) + "\n",
    )

    _emit_hero_birth_ts(ctx)

    # Keep portrait skills aligned with the same slot normalization consumed
    # by the Commander runtime. Per-UID kits then win on individual slots.
    roster_layouts = {**ctx.birth_layouts, **ctx.omg_overrides_data["heroBirthNormalizationOverrides"]}
    ctx.roster_res = run_unit_roster_codegen(
        ctx.addon_dir, ctx.pak, roster_layouts, ctx.birth_ability_meta,
        ctx.balance_sections["combat"]["commanderCatalogStats"],
    )
    _emit_ability_amounts(ctx)
    flush_units_kv(ctx)
