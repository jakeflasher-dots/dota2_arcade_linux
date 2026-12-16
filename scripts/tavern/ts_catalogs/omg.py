"""Emit `src/vscripts/data/omg_pool_generated.ts` and `src/panorama/generated/omg_ui_generated.ts`."""

from __future__ import annotations

import re
from typing import Any

from codegen_common import load_jsonl, resolve_pct_vars, ts_literal, ts_num, ts_str, write_text_if_changed

from ..context import CodegenContext, extract_kv_nums, parse_kv1
from ..ability_units import currency_key, present_ability_value
from ..numeric_scale import decimal_text, exact
from ..kv_abilities import CURATED_INNATE_KV_SPECS, inject_curated_innate_ab_defs
from ..hero_tooltips import native_base
from ..overhauls import (
    DEAFENING_BLAST_DESC_ZH,
    MARCI_THROW_DESC_ZH,
    NATIVE_HERO_DISABLED_SPECIALS,
    _interpolate_known_vals,
    _parse_val_nums,
)

_TOP_LEVEL_AB_VALUE_KEYS: tuple[str, ...] = (
    "AbilityDamage",
    "AbilityDuration",
    "AbilityCastRange",
    "AbilityCooldown",
    "AbilityManaCost",
    "AbilityChannelTime",
    "AbilityCastPoint",
    "AbilityCharges",
    "AbilityChargeRestoreTime",
)
_AB_SPECIAL_META_SKIP: frozenset[str] = frozenset({
    "var_type",
    "LinkedSpecialBonus",
    "LinkedSpecialBonusField",
    "LinkedSpecialBonusOperation",
    "CalculateSpellDamageTooltip",
    "RequiresScepter",
    "RequiresShard",
    "ad_linked_abilities",
    "levelkey",
})
_H1_BLOCK_RE = re.compile(r"<h1[^>]*>.*?</h1>", re.IGNORECASE | re.DOTALL)
_BR_TAG_RE = re.compile(r"<br\s*/?>", re.IGNORECASE)
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_AB_PCT_KEY_RE = re.compile(r"%([a-zA-Z0-9_]+)%")
_NUM_PCT_RE = re.compile(r"\d+(?:\.\d+)?%")
_CLAUSE_SPLIT_RE = re.compile(r"[。！？!\n]+")
_TRAILING_PAREN_RE = re.compile(r"[（(][^）)]*[）)]$")
_BROKEN_EMPTY_UNIT_RE = re.compile(r"(?:造成|持续|提升|降低|恢复)\s+(?:点|秒|码)")
_BARE_MODE_TAG_RE = re.compile(r"^(?:被动技能|主动技能|可以开关|以矢量为目标|点目标|新技能|持续施法)[。！!.]*$")
_CONDITIONAL_LEAD_RE = re.compile(r"^(?:如果|每当|只要|每次)")
_SUB_CONDITION_LEAD_RE = re.compile(r"^(?:或者|并且|而且|如果|若|当|每当|只要|每次)")


def _fmt_lv1_num(val: float) -> str:
    return decimal_text(abs(val))


def _extract_lv1_ab_kv_map(name: str, adef: dict[str, Any] | None) -> dict[str, str]:
    out: dict[str, str] = {}
    if not isinstance(adef, dict):
        return out
    for top_k in _TOP_LEVEL_AB_VALUE_KEYS:
        nums = extract_kv_nums(adef.get(top_k, ""))
        if nums:
            out[top_k.lower()] = _fmt_lv1_num(nums[0])
    asp = adef.get("AbilitySpecial")
    if isinstance(asp, dict):
        for sub in asp.values():
            if isinstance(sub, dict):
                for ek, ev in sub.items():
                    if ek not in _AB_SPECIAL_META_SKIP and not isinstance(ev, dict):
                        nums = extract_kv_nums(ev)
                        if nums:
                            out[str(ek).lower()] = _fmt_lv1_num(nums[0])
    av = adef.get("AbilityValues")
    if isinstance(av, dict):
        for k, v in av.items():
            if str(k).startswith("special_bonus"):
                continue
            if isinstance(v, dict):
                raw = v.get("value")
                if raw is None:
                    for fk, fv in v.items():
                        if str(fk).startswith("special_bonus_") and not isinstance(fv, dict):
                            raw = fv
                            break
                nums = extract_kv_nums(raw if raw is not None else "")
            else:
                nums = extract_kv_nums(v)
            if nums:
                out[str(k).lower()] = present_ability_value(k, _fmt_lv1_num(nums[0]), name)
    return out


def _load_vpk_ability_desc_map(ctx: CodegenContext) -> dict[str, str]:
    desc_map: dict[str, str] = {}
    if ctx.pak is None:
        return desc_map
    prefix = "dota_tooltip_ability_"
    suffix = "_description"
    for loc_rel in ("resource/localization/dota_schinese.txt", "resource/localization/abilities_schinese.txt"):
        if loc_rel not in ctx.pak:
            continue
        raw_b = ctx.pak[loc_rel].read()
        raw_txt = (
            raw_b.decode("utf-16-le", "replace")
            if raw_b.startswith(b"\xff\xfe")
            else raw_b.decode("utf-8-sig", "replace")
        )
        tokens = parse_kv1(raw_txt).get("lang", {}).get("Tokens", {})
        if not isinstance(tokens, dict):
            continue
        for k, v in tokens.items():
            if not isinstance(v, str):
                continue
            k_lo = k.lower()
            if k_lo.startswith(prefix) and k_lo.endswith(suffix):
                ab_lo = k_lo[len(prefix) : -len(suffix)]
                if ab_lo and v.strip():
                    desc_map[ab_lo] = v.strip()
    loc_zh_path = ctx.data_dir / "ui" / "localization_zh.jsonl"
    if loc_zh_path.is_file():
        for row in load_jsonl(loc_zh_path):
            if row.get("vars_from") is not None:
                continue
            k_lo = str(row.get("key") or "").lower()
            val = str(row.get("val") or "").strip()
            if not val or not k_lo.startswith(prefix) or not k_lo.endswith(suffix):
                continue
            if k_lo.endswith(("_shard_description", "_scepter_description")):
                continue
            ab_lo = k_lo[len(prefix) : -len(suffix)]
            if ab_lo and not ab_lo.startswith(("item_", "ot_")):
                desc_map[ab_lo] = val
    return desc_map


def _is_incomplete_conditional_prefix(cand: str) -> bool:
    if not _CONDITIONAL_LEAD_RE.match(cand):
        return False
    parts = [p.strip() for p in re.split(r"[，；]", cand) if p.strip()]
    if len(parts) <= 1:
        return True
    return all(_SUB_CONDITION_LEAD_RE.match(p) is not None for p in parts[1:])


def _trim_concise_zh_sentence(sent: str, max_chars: int = 66) -> str:
    clean = re.sub(r"\s+", " ", sent).strip(" ，、；：。")
    if not clean:
        return ""
    limit = max_chars - 1
    if len(clean) > limit:
        no_paren = _TRAILING_PAREN_RE.sub("", clean).rstrip(" ，、；：")
        if 4 <= len(no_paren) <= limit and not _is_incomplete_conditional_prefix(no_paren):
            return f"{no_paren}。"
    if len(clean) <= limit:
        return f"{clean}。"
    best = -1
    for sep in ("；", "，"):
        scan_pos = max_chars
        while True:
            idx = clean.rfind(sep, 10, scan_pos)
            if idx < 10:
                break
            cand = clean[:idx]
            if (
                cand.count("（") == cand.count("）")
                and cand.count("(") == cand.count(")")
                and not _is_incomplete_conditional_prefix(cand)
            ):
                if idx > best:
                    best = idx
                break
            scan_pos = idx
    if best >= 10:
        return f"{clean[:best].rstrip(' ，、；：')}。"
    if _CONDITIONAL_LEAD_RE.match(clean):
        ext_cap = max_chars + 24
        if len(clean) <= ext_cap - 1:
            return f"{clean}。"
        for idx in range(10, min(len(clean), ext_cap)):
            if clean[idx] not in ("；", "，"):
                continue
            cand = clean[:idx]
            if (
                cand.count("（") == cand.count("）")
                and cand.count("(") == cand.count(")")
                and not _is_incomplete_conditional_prefix(cand)
            ):
                return f"{cand.rstrip(' ，、；：')}。"
    # Let the HUD fall back to the full native description instead of
    # showing half a word, a condition without a result or a split number.
    return ""


def _resolve_birth_ab_desc_zh(
    ab_key: str,
    desc_map: dict[str, str],
    ctx: CodegenContext,
    kv_cache: dict[str, dict[str, str]],
) -> str:
    raw_loc = desc_map.get(ab_key.lower(), "")
    if not raw_loc and ab_key.lower().endswith("_ad"):
        raw_loc = desc_map.get(ab_key[:-3].lower(), "")
    if not raw_loc:
        return ""

    parent = ctx.companion_to_parent.get(ab_key, "")
    family_keys: list[str] = []
    if parent:
        family_keys.extend(ctx.parent_to_companions.get(parent, []))
        family_keys.append(parent)
    family_keys.extend(ctx.parent_to_companions.get(ab_key, []))
    family_keys.append(ab_key)

    merged_kv: dict[str, str] = {}
    for cand_ab in family_keys:
        if cand_ab not in kv_cache:
            kv_cache[cand_ab] = _extract_lv1_ab_kv_map(cand_ab, ctx.all_ab_defs_for_compat.get(cand_ab))
        merged_kv.update(kv_cache[cand_ab])

    txt = raw_loc.replace("\\n", "\n")
    txt = _H1_BLOCK_RE.sub(" ", txt)
    txt = _BR_TAG_RE.sub("\n", txt)
    txt = _HTML_TAG_RE.sub("", txt)
    txt = _AB_PCT_KEY_RE.sub(lambda m: merged_kv.get(m.group(1).lower(), m.group(0)), txt)
    txt = txt.replace("%%", "%")

    for raw_clause in _CLAUSE_SPLIT_RE.split(txt):
        clause = raw_clause.strip(" ，、；：")
        if len(clause) < 4 or _BARE_MODE_TAG_RE.match(clause):
            continue
        if "%" in _NUM_PCT_RE.sub("", clause) or _BROKEN_EMPTY_UNIT_RE.search(clause):
            continue
        trimmed = _trim_concise_zh_sentence(clause, 66)
        if len(trimmed) >= 5 and not _BARE_MODE_TAG_RE.match(trimmed) and "%" not in _NUM_PCT_RE.sub("", trimmed):
            return trimmed
    return ""


def _extract_omg_ab_params(name: str, ab_def: dict[str, Any] | None, max_level: int) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(ab_def, dict):
        return out
    av = ab_def.get("AbilityValues")
    if isinstance(av, dict):
        for ak, aval in av.items():
            if ak.startswith("special_bonus"):
                continue
            if isinstance(aval, dict) and aval.get("hero_levelup") is not None:
                raw_val = aval.get("value")
                raw_base = str("0" if raw_val is None else raw_val).strip().lstrip("=") or "0"
                raw_hl = str(aval.get("hero_levelup", "0")).strip().lstrip("=") or "0"
                try:
                    base_q = exact(raw_base)
                    step_q = exact(raw_hl)
                except ValueError:
                    base_q = None
                    step_q = exact(0)
                if base_q is not None:
                    def fmt_hl(x: Any) -> str:
                        return present_ability_value(ak, decimal_text(x), name)
                    if step_q != 0:
                        iv_raw = aval.get("levelup_interval")
                        iv_s = str(iv_raw).strip() if iv_raw is not None else ""
                        try:
                            iv = max(1, int(exact(iv_s))) if iv_s else 1
                        except ValueError:
                            iv = 1
                        steps = max(0, (max_level - 1) // iv)
                        lv_max_raw = aval.get("levelup_max")
                        lv_max_s = str(lv_max_raw).strip() if lv_max_raw is not None else ""
                        if lv_max_s:
                            try:
                                lv_max = max(1, int(exact(lv_max_s)))
                            except ValueError:
                                lv_max = max_level
                            steps = min(steps, max(0, (lv_max - 1) // iv))
                        end_q = base_q + step_q * steps
                        lo_s, hi_s = fmt_hl(abs(base_q)), fmt_hl(abs(end_q))
                        rng_s = lo_s if lo_s == hi_s else f"{lo_s}–{hi_s}"
                        out[ak] = rng_s
                        out[f"{ak}_min"] = lo_s
                        out[f"{ak}_max"] = hi_s
                        out[f"{ak}_range"] = rng_s
                    else:
                        lo_s = fmt_hl(abs(base_q))
                        out[ak] = lo_s
                        out[f"{ak}_min"] = lo_s
                        out[f"{ak}_max"] = lo_s
                        out[f"{ak}_range"] = lo_s
                    continue
            raw_s = str(aval.get("value") if isinstance(aval, dict) else aval).strip()
            if not raw_s or raw_s == "None":
                continue
            toks = raw_s.split()
            nums: list[float] = []
            for t in toks:
                try:
                    nums.append(abs(float(t)))
                except ValueError:
                    nums = []
                    break
            if nums:
                def fmt(x: float) -> str:
                    return present_ability_value(ak, decimal_text(x), name)
                out[ak] = fmt(nums[0]) if len(nums) == 1 else "/".join(fmt(x) for x in nums)
                out[f"{ak}_min"] = fmt(nums[0])
                out[f"{ak}_max"] = fmt(nums[-1])
                out[f"{ak}_range"] = fmt(nums[0]) if nums[0] == nums[-1] else f"{fmt(nums[0])}–{fmt(nums[-1])}"
            else:
                out[ak] = raw_s
    return out


def _fmt_omg_spec_line(
    sp: dict[str, Any],
    omg_compat_masks: dict[str, int],
    ab_defs: dict[str, dict[str, Any]] | None = None,
    *,
    max_level: int,
    strip_desc: bool = False,
    strip_server_fields: bool = False,
    indent: str = "    ",
) -> str:
    ab_key = str(sp["abilityName"])
    if strip_desc:
        desc_val = ""
    else:
        merged_params = _extract_omg_ab_params(ab_key, (ab_defs or {}).get(ab_key), max_level)
        merged_params.update(sp)
        desc_val = resolve_pct_vars(str(sp["desc"]), merged_params, ctx_label=ab_key)
    cmask = int(omg_compat_masks[ab_key])
    parts = [
        f"abilityName: {ts_str(ab_key)}",
        f"label: {ts_str(sp['label'])}",
        f"category: {ts_str(sp['category'])}",
        f"tier: {int(sp['tier'])}",
        f"heroNpc: {ts_str(sp['heroNpc'])}",
        f"iconUri: {ts_str(sp['iconUri'])}",
        f"maxLevel: {int(sp['maxLevel'])}",
        f"isPassive: {'true' if sp['isPassive'] else 'false'}",
    ]
    if sp.get("isActiveInnate"):
        parts.append("isActiveInnate: true")
    if not strip_server_fields:
        if sp.get("linkedCompanions"):
            lc_csv = ", ".join(ts_str(x) for x in sp["linkedCompanions"])
            parts.append(f"linkedCompanions: [{lc_csv}]")
        if sp.get("purgeModifiers"):
            pm_csv = ", ".join(ts_str(x) for x in sp["purgeModifiers"])
            parts.append(f"purgeModifiers: [{pm_csv}]")
    parts.extend([
        f"hasScepter: {'true' if sp.get('hasScepter') else 'false'}",
        f"hasShard: {'true' if sp.get('hasShard') else 'false'}",
        f"roleTag: {ts_str(sp['roleTag'])}",
        f"synergyTag: {ts_str(sp['synergyTag'])}",
        f"compatMask: {cmask}",
        f"desc: {ts_str(desc_val)}",
    ])
    return f"{indent}{{ {', '.join(parts)} }},"


def _emit_server_omg(ctx: CodegenContext) -> None:
    vscripts_data_dir = ctx.addon_dir / "src" / "vscripts" / "data"
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    blacklisted_set = set(ctx.omg_blacklisted)
    omg_specs: list[dict[str, Any]] = [
        sp for sp in ctx.omg_abilities_data["specs"] if str(sp.get("abilityName", "")) not in blacklisted_set
    ]
    purge_mods: dict[str, list[str]] = ctx.omg_overrides_data["permanentPurgeModifiers"]
    linked_comps: dict[str, list[str]] = ctx.omg_overrides_data["linkedCompanions"]
    twin_fams: dict[str, list[str]] = ctx.omg_overrides_data["heroTwinFamilyAbilities"]
    norm_overrides: dict[str, dict[str, str]] = ctx.omg_overrides_data["heroBirthNormalizationOverrides"]
    amon_precache_heroes: list[str] = ctx.amon_skills_data["precacheHeroes"]
    amon_skills: list[dict[str, Any]] = ctx.amon_skills_data["skills"]

    merged_birth_norm: dict[str, dict[str, str]] = {k: dict(v) for k, v in ctx.birth_layouts.items()}
    for hk, hv in norm_overrides.items():
        merged_birth_norm[hk] = dict(hv)

    omg_srv_lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "import {",
        "    GENERATED_COMPANION_TO_PARENT_MAP,",
        "    GENERATED_PARENT_TO_COMPANIONS_MAP,",
        "    GENERATED_TOP_LEVEL_ABILITY_DAMAGE_SET,",
        "    HERO_NATIVE_SUB_ABILITIES,",
        '} from "./hero_birth_generated";',
        "",
        "export {",
        "    GENERATED_COMPANION_TO_PARENT_MAP,",
        "    GENERATED_PARENT_TO_COMPANIONS_MAP,",
        "    GENERATED_TOP_LEVEL_ABILITY_DAMAGE_SET,",
        "    HERO_NATIVE_SUB_ABILITIES,",
        "};",
        'import type { AmonSkillBucket, AmonSkillSpec, OmgAbilitySpec, OmgRoleTag } from "./omg_types";',
        "export type { AmonSkillBucket, AmonSkillSpec, OmgAbilitySpec, OmgRoleTag };",
        "",
        "export const NON_SPELLICON_ABILITY_FALLBACK_URIS: Record<string, string> = {",
        *(f"    {ts_str(fk)}: {ts_str(fv)}," for fk, fv in ctx.merged_fallbacks.items()),
        "};",
        "",
        "export const PERMANENT_PURGE_MODIFIERS: Record<string, string[]> = {",
        *(f"    {ts_str(pk)}: [{', '.join(ts_str(x) for x in pv)}]," for pk, pv in purge_mods.items()),
        "};",
        "",
        "export const LINKED_COMPANIONS: Record<string, string[]> = {",
        *(f"    {ts_str(lk)}: [{', '.join(ts_str(x) for x in lv)}]," for lk, lv in linked_comps.items()),
        "};",
        "",
        "export const HERO_TWIN_FAMILY_ABILITIES: Record<string, string[]> = {",
        *(f"    {ts_str(tk)}: [{', '.join(ts_str(x) for x in tv)}]," for tk, tv in twin_fams.items()),
        "};",
        "",
        "export const HERO_BIRTH_NORMALIZATION_OVERRIDES: Record<",
        "    string,",
        "    { innate0?: string; basic0?: string; basic1?: string; basic2?: string; ult0?: string }",
        "> = {",
    ]
    for h_npc in sorted(merged_birth_norm):
        bspec = merged_birth_norm[h_npc]
        bparts = [f"{sk}: {ts_str(bspec[sk])}" for sk in ("innate0", "basic0", "basic1", "basic2", "ult0") if sk in bspec]
        omg_srv_lines.append(f"    {ts_str(h_npc)}: {{ {', '.join(bparts)} }},")
    omg_srv_lines.extend([
        "};",
        "",
        "export const OMG_ABILITY_SPECS: OmgAbilitySpec[] = [",
        *(_fmt_omg_spec_line(sp, ctx.omg_compat_masks, max_level=max_level, strip_desc=True) for sp in omg_specs),
        "];",
        "",
        "export const OMG_ABILITY_MAP: Record<string, OmgAbilitySpec> = {",
        *(f"    {ts_str(sp['abilityName'])}: OMG_ABILITY_SPECS[{idx}]," for idx, sp in enumerate(omg_specs)),
        "};",
        "",
        "export const AMON_PRECACHE_HEROES: string[] = [",
        *(f"    {ts_str(ah)}," for ah in amon_precache_heroes),
        "];",
        "",
        "export const AMON_SKILL_POOL: AmonSkillSpec[] = [",
        *(
            f"    {{ abilityName: {ts_str(sk['abilityName'])}, cnLabel: {ts_str(sk['cnLabel'])}, "
            f"isPassive: {'true' if sk['isPassive'] else 'false'}, "
            f"maxLevel: {int(sk['maxLevel'])}, "
            f"tier: {int(sk['tier'])}, bucket: {ts_str(sk['bucket'])}, chassisGate: {ts_str(sk['chassisGate'])}, "
            f"hardLockout: {'true' if sk['hardLockout'] else 'false'}, "
            f"affinity: [{', '.join(ts_num(a) for a in sk['affinity'])}] }},"
            for sk in amon_skills
        ),
        "];",
    ])
    write_text_if_changed(vscripts_data_dir / "omg_pool_generated.ts", "\n".join(omg_srv_lines) + "\n")


def _emit_ui_omg(ctx: CodegenContext) -> None:
    pano_gen_dir = ctx.addon_dir / "src" / "panorama" / "generated"
    max_level = int(ctx.balance_sections["bodyForge"]["maxCommanderLevel"])
    blacklisted_set = set(ctx.omg_blacklisted)
    omg_specs: list[dict[str, Any]] = [
        sp for sp in ctx.omg_abilities_data["specs"] if str(sp.get("abilityName", "")) not in blacklisted_set
    ]

    display_defs = dict(ctx.all_ab_defs_for_compat)
    for row in ctx.overhaul_rows:
        if row["target_ability"] != row["runtime_ability"]:
            display_defs[row["target_ability"]] = ctx.all_ab_defs_for_compat[row["runtime_ability"]]
    omg_ui_lines = [
        "// Auto-generated by scripts/gen_tavern_kv.py — DO NOT EDIT BY HAND",
        "/** Slim Panorama OMG Pool & Hero Birth Meta catalog (`0` server imports, `0` IIFEs). */",
        "",
        "import {",
        "    GENERATED_COMPANION_TO_PARENT_MAP,",
        "    GENERATED_PARENT_TO_COMPANIONS_MAP,",
        "    HERO_TWIN_FAMILY_ABILITIES,",
        "    LINKED_COMPANIONS,",
        "    NON_SPELLICON_ABILITY_FALLBACK_URIS,",
        "    resolveAbilityIconUri,",
        '} from "./icon_fallbacks_ui_generated";',
        "",
        "export {",
        "    GENERATED_COMPANION_TO_PARENT_MAP,",
        "    GENERATED_PARENT_TO_COMPANIONS_MAP,",
        "    HERO_TWIN_FAMILY_ABILITIES,",
        "    LINKED_COMPANIONS,",
        "    NON_SPELLICON_ABILITY_FALLBACK_URIS,",
        "    resolveAbilityIconUri,",
        "};",
        "import type {",
        "    HeroBirthAbilityMetaSpec,",
        "    OmgAbilitySpec,",
        "    OmgRoleTag,",
        '} from "../shared/omg_ui_types";',
        "export type {",
        "    HeroBirthAbilityMetaSpec,",
        "    OmgAbilitySpec,",
        "    OmgRoleTag,",
        "};",
        "",
        "const OMG_ABILITY_SPECS: OmgAbilitySpec[] = [",
        *(
            _fmt_omg_spec_line(
                sp,
                ctx.omg_compat_masks,
                display_defs,
                max_level=max_level,
                strip_desc=False,
                strip_server_fields=True,
            )
            for sp in omg_specs
        ),
        "];",
        "",
        "export const OMG_ABILITY_MAP: Record<string, OmgAbilitySpec> = {",
        *(f"    {ts_str(sp['abilityName'])}: OMG_ABILITY_SPECS[{idx}]," for idx, sp in enumerate(omg_specs)),
        "};",
        "",
        "function birth(cnName: string, category: HeroBirthAbilityMetaSpec['category'], maxLevel: number,",
        "    isPassive: boolean, isActiveInnate: boolean, hasScepter: boolean, hasShard: boolean,",
        "    roleTag: OmgRoleTag, compatMask: number, scalesWithHeroLevel: boolean): HeroBirthAbilityMetaSpec {",
        "    return { cnName, category, maxLevel, isPassive, isActiveInnate, hasScepter, hasShard, roleTag, compatMask, scalesWithHeroLevel };",
        "}",
        "",
        "export const GENERATED_HERO_BIRTH_ABILITY_META: Readonly<Record<string, HeroBirthAbilityMetaSpec>> = {",
    ]
    birth_desc_map = _load_vpk_ability_desc_map(ctx)
    lv1_kv_cache: dict[str, dict[str, str]] = {}
    overhaul_rows = ctx.overhaul_rows
    overhaul_by_rt: dict[str, dict[str, Any]] = {}
    overhaul_ids_by_ab: dict[str, list[str]] = {}
    overhaul_runtime_by_target: dict[str, tuple[str, str]] = {}
    for orow in overhaul_rows:
        oid = str(orow["id"])
        tgt = str(orow["target_ability"])
        rt = str(orow["runtime_ability"])
        if rt != tgt or tgt in NATIVE_HERO_DISABLED_SPECIALS or tgt == "doom_bringer_lvl_pain":
            overhaul_by_rt[rt] = orow
        if rt != tgt:
            overhaul_runtime_by_target[tgt] = (rt, oid)
        if oid not in overhaul_ids_by_ab.setdefault(tgt, []):
            overhaul_ids_by_ab[tgt].append(oid)
        if rt != tgt and oid not in overhaul_ids_by_ab.setdefault(rt, []):
            overhaul_ids_by_ab[rt].append(oid)

    throw_key = "ot_marci_grapple_throw"
    overhaul_zh_desc_by_rt = {
        throw_key: resolve_pct_vars(
            MARCI_THROW_DESC_ZH,
            _extract_omg_ab_params(throw_key, ctx.all_ab_defs_for_compat.get(throw_key), max_level),
            ctx_label=throw_key,
        ),
        "invoker_deafening_blast_ad": DEAFENING_BLAST_DESC_ZH,
    }
    for rt_ab, orow in overhaul_by_rt.items():
        # The panel already names the active ability in its heading.
        body = _interpolate_known_vals(str(orow["zh"][1]), orow["vals"], max_level).replace("%%", "%")
        overhaul_zh_desc_by_rt[rt_ab] = native_base(ctx, rt_ab, 0) + body
        if rt_ab != orow["target_ability"]:
            overhaul_zh_desc_by_rt[orow["target_ability"]] = body

    for ab_key in sorted(ctx.birth_ability_meta):
        m = ctx.birth_ability_meta[ab_key]
        desc = overhaul_zh_desc_by_rt.get(ab_key) or native_base(ctx, ab_key, 0) or _resolve_birth_ab_desc_zh(
            ab_key, birth_desc_map, ctx, lv1_kv_cache
        )
        if desc:
            ctx.birth_descriptions_zh[ab_key] = desc
        flags = ", ".join(
            "true" if m.get(key) else "false" for key in ("isPassive", "isActiveInnate", "hasScepter", "hasShard")
        )
        scales_lit = "true" if m.get("scalesWithHeroLevel") else "false"
        omg_ui_lines.append(
            f"    {ts_str(ab_key)}: /* @__PURE__ */ birth({ts_str(str(m['cnName']))}, "
            f"{ts_str(str(m['category']))}, {int(m['maxLevel'])}, {flags}, "
            f"{ts_str(str(m['roleTag']))}, {int(m['compatMask'])}, {scales_lit}),"
        )
    omg_ui_lines.append("};")

    omg_ui_lines.extend([
        "",
        "export interface OverhaulUiRuntimeBinding {",
        "    readonly runtimeAbility: string;",
        "}",
        "",
        "export interface OverhaulUiSpec {",
        "    readonly titleZh: string;",
        "    readonly descZhTpl: string;",
        "    readonly vals: Readonly<Record<string, number | readonly number[]>>;",
        "}",
        "",
        "export const OVERHAUL_UI_RUNTIME_BY_TARGET: Readonly<Record<string, OverhaulUiRuntimeBinding | undefined>> = {",
        *(
            f"    {ts_str(tgt)}: {{ runtimeAbility: {ts_str(rt)} }},"
            for tgt, (rt, _oid) in sorted(overhaul_runtime_by_target.items())
        ),
        "};",
        "",
        "export const OVERHAUL_UI_SPECS_BY_ID: Readonly<Record<string, OverhaulUiSpec | undefined>> = {",
    ])
    for orow in overhaul_rows:
        oid = str(orow["id"])
        vals_raw = orow.get("vals") or {}
        val_parts: list[str] = []
        hero_levelup_vals: dict[str, Any] = {}
        for vk, vv in sorted(vals_raw.items()):
            pv = _parse_val_nums(vv)
            if isinstance(pv, list):
                val_parts.append(f"{ts_str(str(vk))}: [{', '.join(ts_num(x) for x in pv)}]")
            else:
                val_parts.append(f"{ts_str(str(vk))}: {ts_num(pv)}")
            if (
                isinstance(vv, dict)
                and vv.get("hero_levelup") is not None
                and any(n != 0 for n in extract_kv_nums(str(vv["hero_levelup"]).replace("=", "")))
            ):
                hero_levelup_vals[str(vk)] = vv
        prefix = native_base(ctx, orow["runtime_ability"], 0).replace("%", "%%")
        body_tpl = (
            _interpolate_known_vals(str(orow["zh"][1]), hero_levelup_vals, max_level)
            if hero_levelup_vals
            else str(orow["zh"][1])
        )
        desc_zh_tpl = prefix + body_tpl
        omg_ui_lines.append(
            f"    {ts_str(oid)}: {{ titleZh: {ts_str(str(orow['zh'][0]))}, descZhTpl: {ts_str(desc_zh_tpl)}, "
            f"vals: {{ {', '.join(val_parts)} }} }},"
        )
    omg_ui_lines.extend([
        "};",
        "",
        "export const OVERHAUL_UI_IDS_BY_ABILITY: Readonly<Record<string, readonly string[] | undefined>> = {",
        *(
            f"    {ts_str(ab)}: [{', '.join(ts_str(oid) for oid in oids)}],"
            for ab, oids in sorted(overhaul_ids_by_ab.items())
        ),
        "};",
    ])

    currency: dict[str, dict[str, bool]] = {}
    for ability in sorted(ctx.native_ability_targets | set(ctx.overhaul_custom_ab_defs)):
        values = ctx.all_ab_defs_for_compat.get(ability, {}).get("AbilityValues", {})
        keys = {key: True for key in values if currency_key(ability, key)}
        if keys:
            currency[ability] = keys
    for row in overhaul_rows:
        for key in row["vals"]:
            if currency_key(row["runtime_ability"], key):
                currency.setdefault(row["target_ability"], {})[key] = True
    omg_ui_lines.append("export const ABILITY_GOLD_FIELDS: Readonly<Record<string, "
                        "Readonly<Record<string, true>> | undefined>> = " + ts_literal(currency) + ";")
    write_text_if_changed(pano_gen_dir / "omg_ui_generated.ts", "\n".join(omg_ui_lines) + "\n")


def _collect_custom_ability_texture_fallbacks(ctx: CodegenContext) -> dict[str, str]:
    """Map every `ot_u_*`, `ot_*` overhaul wrapper, and intrinsic custom ability to its icon URI."""
    out: dict[str, str] = {
        "ot_u_intrinsic_air_hover0": "s2r://panorama/images/spellicons/wisp_spirits_png.vtex",
        "ot_u_intrinsic_air_z110": "s2r://panorama/images/spellicons/wisp_spirits_png.vtex",
        "ot_u_intrinsic_air_z130": "s2r://panorama/images/spellicons/wisp_spirits_png.vtex",
        "ot_u_phase_pulse_applier": "s2r://panorama/images/spellicons/wisp_spirits_png.vtex",
        "ot_overhaul_proj_router": "s2r://panorama/images/spellicons/invoker_alacrity_png.vtex",
        "ot_universal_ability_upgrade": "s2r://panorama/images/spellicons/rubick_arcane_supremacy_png.vtex",
        "ot_omg_slot_placeholder": "s2r://panorama/images/spellicons/obsidian_destroyer_astral_imprisonment_png.vtex",
        "ot_omg_empty_basic": "s2r://panorama/images/spellicons/rubick_empty1_png.vtex",
        "ot_omg_empty_ult": "s2r://panorama/images/spellicons/rubick_empty1_png.vtex",
        "ot_dummy_spell_reflect": "s2r://panorama/images/spellicons/antimage_counterspell_png.vtex",
        "ot_marci_grapple_throw": "s2r://panorama/images/spellicons/marci_grapple_png.vtex",
    }
    for spec in CURATED_INNATE_KV_SPECS:
        out[str(spec["abilityName"])] = f"s2r://panorama/images/spellicons/{spec['texture']}_png.vtex"

    def _tex_uri(tex: str) -> str:
        t = tex.strip()
        if not t:
            return ""
        if t.startswith("s2r://"):
            return t
        return f"s2r://panorama/images/spellicons/{t}_png.vtex"

    ab_tuning_p = ctx.data_dir / "units" / "ability_tuning.jsonl"
    if ab_tuning_p.is_file():
        for row in load_jsonl(ab_tuning_p):
            ab_id = str(row.get("id") or "").strip()
            icon = str(row.get("icon") or "").strip()
            if ab_id and icon and icon != ab_id:
                out[ab_id] = _tex_uri(icon)

    for row in ctx.overhaul_rows:
        rt_ab = row["runtime_ability"].strip()
        tgt_ab = row["target_ability"].strip()
        explicit_ov_tex = str(row.get("texture") or "").strip()
        tex = explicit_ov_tex or tgt_ab
        if rt_ab.startswith("ot_") and tex != rt_ab and rt_ab not in out:
            if explicit_ov_tex and explicit_ov_tex != tgt_ab:
                out[rt_ab] = _tex_uri(explicit_ov_tex)
            elif tgt_ab in ctx.omg_fallbacks_data:
                out[rt_ab] = ctx.omg_fallbacks_data[tgt_ab]
            elif tgt_ab in ctx.hero_fallback_icons:
                out[rt_ab] = ctx.hero_fallback_icons[tgt_ab]
            else:
                out[rt_ab] = _tex_uri(tex)

    return out


def emit_omg_catalogs(ctx: CodegenContext) -> None:
    inject_curated_innate_ab_defs(ctx)
    merged_fallbacks: dict[str, str] = _collect_custom_ability_texture_fallbacks(ctx)
    merged_fallbacks.update(sorted(ctx.hero_fallback_icons.items()))
    merged_fallbacks.update(ctx.omg_fallbacks_data)
    merged_fallbacks.update({
        "modifier_ot_mutator_slot_driver": "s2r://panorama/images/hud/facets/icons/chrono_cube_png.vtex",
    })
    timed_relics = {
        "nightmare_glass": "modifier_ot_boss_nightmare_silence",
        "riptide_shell": "modifier_ot_riptide_shell_slow",
        "giant_tread": "modifier_ot_keystone_giant_tread_slow",
        "armor_verdict": "modifier_ot_keystone_armor_verdict_shred",
    }
    for relic in ctx.boss_relics:
        info = relic["info"]
        prefix = "modifier_ot_keystone_" if info["legacy"] else "modifier_ot_boss_"
        merged_fallbacks[prefix + info["id"]] = info["texture"]
        if timed := timed_relics.get(info["id"]):
            merged_fallbacks[timed] = info["texture"]
    ctx.merged_fallbacks = dict(sorted(merged_fallbacks.items()))
    _emit_server_omg(ctx)
    _emit_ui_omg(ctx)
