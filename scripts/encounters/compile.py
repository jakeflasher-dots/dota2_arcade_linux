"""Compile portable 6-tier Hero Encounters, enemy CM archetypes, bosses, and Mirage rules."""

from __future__ import annotations

from typing import Any

from codegen_common import load_json_object, load_jsonl
from tavern.balance_config import load_balance_section
from tavern.boss_templates import boss_bases, number
from tavern.numeric_rules import whole_gold

from .load import EncounterData


def _compile_hero_encounter_tiers(data: EncounterData) -> None:
    if not data.hero_tier_rows:
        raise ValueError("hero_encounter_tiers.jsonl must define tiers 1..6")
    for idx, row in enumerate(data.hero_tier_rows):
        ctx = f"hero_encounter_tiers.jsonl[{idx}]"
        if "roman" in row:
            raise ValueError(f"[{ctx}] Obsolete field 'roman' must be removed")
        t = row.get("tier")
        if type(t) is not int or not 1 <= t <= 6:
            raise ValueError(f"[{ctx}] Invalid tier {t!r} (expected integer 1..6)")
        if t in data.hero_tiers:
            raise ValueError(f"[{ctx}] Duplicate tier {t}")
        act_items = [int(x) for x in row["active_items_by_act"]]
        neu_rar = [int(x) for x in row["neutral_rarity_by_act"]]
        if len(act_items) != 5 or len(neu_rar) != 5:
            raise ValueError(f"[{ctx}] active_items_by_act & neutral_rarity_by_act must have length 5")
        for key in ("mut_count", "twin_mut_count"):
            if type(row[key]) is not int or not 0 <= row[key] <= 4:
                raise ValueError(f"[{ctx}] {key} must be an integer from 0 to 4")
        if type(row.get("has_assassin_twin")) is not bool:
            raise ValueError(f"[{ctx}] has_assassin_twin must be boolean")
        if type(row.get("use_champion_mut_pool")) is not bool:
            raise ValueError(f"[{ctx}] use_champion_mut_pool must be boolean")
        if not row["has_assassin_twin"] and row["twin_mut_count"]:
            raise ValueError(f"[{ctx}] twin_mut_count requires an assassin twin")
        if "level_offset" not in row or type(row["level_offset"]) is not int:
            raise ValueError(f"[{ctx}] level_offset must be an integer")
        number(row, "as_bonus")
        number(row, "spell_amp_pct")
        data.hero_tiers[t] = {
            "tier": t,
            "labelZh": str(row["label_zh"]).strip(),
            "hpMult": float(row["hp_mult"]),
            "atkMult": float(row["atk_mult"]),
            "armorBonus": row["armor_bonus"],
            "mrBonusPct": row["mr_bonus_pct"],
            "statusResPct": row["status_res_pct"],
            "asBonus": row["as_bonus"],
            "spellAmpPct": row["spell_amp_pct"],
            "levelOffset": row["level_offset"],
            "activeItemsByAct": act_items,
            "neutralSlots": int(row["neutral_slots"]),
            "neutralRarityByAct": neu_rar,
            "mutCount": row["mut_count"],
            "twinMutCount": row["twin_mut_count"],
            "useChampionMutPool": row["use_champion_mut_pool"],
            "hasAssassinTwin": row["has_assassin_twin"],
            "assassinHpMult": float(row["assassin_hp_mult"]),
            "assassinAtkMult": float(row["assassin_atk_mult"]),
            "goldMult": float(row["gold_mult"]),
            "goldBonus": whole_gold(row["gold_bonus"]),
            "forgeTokenChancePct": row["forge_token_chance_pct"],
        }
    missing_tiers = [t for t in range(1, 7) if t not in data.hero_tiers]
    if missing_tiers:
        raise ValueError(f"hero_encounter_tiers.jsonl missing tiers: {missing_tiers}")


def _compile_enemy_cm_archetype_builds(data: EncounterData) -> None:
    shop_items: set[str] = data.refs["shop_items"]
    neutral_items: dict[str, int] = data.refs["neutral_items"]
    cmd_uids: set[str] = data.refs["commander_uids"]
    if not shop_items:
        raise ValueError("Item catalog returned zero shop items")
    if not neutral_items:
        raise ValueError("Item catalog returned zero neutral items")
    if not cmd_uids:
        raise ValueError("Commander catalog returned zero commander UIDs")

    for idx, row in enumerate(data.cm_arch_rows):
        ctx = f"enemy_cm_archetype_builds.jsonl[{idx}]"
        kind = str(row.get("kind", "")).strip()
        if kind == "ARCHETYPE_BUILD":
            arch = str(row.get("archetype", "")).strip()
            if not arch:
                raise ValueError(f"[{ctx}] Empty archetype")
            if arch in data.cm_archetype_builds:
                raise ValueError(f"[{ctx}] Duplicate archetype {arch!r}")
            main_slots: list[list[str]] = []
            twin_slots: list[list[str]] = []
            for skey, dst in (("main_slots", main_slots), ("twin_slots", twin_slots)):
                raw_s = row.get(skey) or []
                if len(raw_s) != 6:
                    raise ValueError(f"[{ctx}:{arch}] {skey} must have length 6, got {len(raw_s)}")
                for s_i, pool in enumerate(raw_s):
                    clean_pool = [str(it).strip() for it in pool if str(it).strip()]
                    if not clean_pool:
                        raise ValueError(f"[{ctx}:{arch}] {skey}[{s_i}] is empty")
                    for it in clean_pool:
                        if it not in shop_items:
                            raise ValueError(f"[{ctx}:{arch}] Unknown shop item {it!r} in {skey}[{s_i}]")
                    dst.append(clean_pool)
            main_neutrals: dict[str, list[str]] = {}
            twin_neutrals: dict[str, list[str]] = {}
            for nkey, dst_n in (("main_neutrals", main_neutrals), ("twin_neutrals", twin_neutrals)):
                raw_n = row.get(nkey) or {}
                for rar in ("1", "2", "3", "4"):
                    pool_n = [str(it).strip() for it in (raw_n.get(rar) or []) if str(it).strip()]
                    if not pool_n:
                        raise ValueError(f"[{ctx}:{arch}] {nkey}[{rar}] is empty")
                    for it in pool_n:
                        if it not in neutral_items:
                            raise ValueError(f"[{ctx}:{arch}] Unknown neutral item {it!r} in {nkey}[{rar}]")
                    dst_n[rar] = pool_n
            data.cm_archetype_builds[arch] = {
                "archetype": arch,
                "mainSlots": main_slots,
                "twinSlots": twin_slots,
                "mainNeutrals": main_neutrals,
                "twinNeutrals": twin_neutrals,
            }
        elif kind == "HERO_ARCHETYPE":
            uid = str(row.get("uid", "")).strip()
            arch = str(row.get("archetype", "")).strip()
            if not uid or not arch:
                raise ValueError(f"[{ctx}] Missing uid or archetype")
            if uid in data.cm_hero_archetypes:
                raise ValueError(f"[{ctx}] Duplicate HERO_ARCHETYPE for {uid!r}")
            data.cm_hero_archetypes[uid] = arch
        else:
            raise ValueError(f"[{ctx}] Unknown kind {kind!r}")

    for uid, arch in data.cm_hero_archetypes.items():
        if arch not in data.cm_archetype_builds:
            raise ValueError(f"enemy_cm_archetype_builds.jsonl: {uid} references unknown archetype {arch!r}")
    missing_cmds = sorted(u for u in cmd_uids if u not in data.cm_hero_archetypes)
    if missing_cmds:
        raise ValueError(f"enemy_cm_archetype_builds.jsonl missing CM* archetype mappings: {missing_cmds}")


def _compile_boss_and_mirage(data: EncounterData) -> None:
    mirage_rules: dict[str, Any] | None = None
    boss_combat_rules: dict[str, Any] | None = None

    base = boss_bases(data.bg_rows)
    units = data.refs["bosses"]
    gear = load_jsonl(data.root / "data/items/enemy_item_loadouts.jsonl")
    signatures = load_json_object(data.root / "data/items/boss_relics.json")["relics"]
    if len(gear) != len(units) or {r["uid"] for r in gear} != units.keys():
        raise ValueError("Every boss body requires exactly one equipment row")
    for uid, tank in sorted(units.items()):
        if tank["combat_role"] != "TANK":
            continue
        twin = units.get(tank["pair_uid"], {})
        if (twin.get("combat_role") != "ASSASSIN" or twin["pair_uid"] != uid
                or tank["archetype_uid"] != uid or twin["archetype_uid"] != uid):
            raise ValueError(f"Invalid reciprocal boss pair for {uid}")
        data.act_bosses[uid] = dict(uid=uid, assassin_uid=twin["uid"])
    leaders = data.act_bosses.keys()
    relics = {r["relicUid"] for r in signatures}
    if (len(units) != 2 * len(leaders) or {r["bossUid"] for r in signatures} != leaders
            or len(relics) != len(leaders) or len(signatures) != len(leaders)):
        raise ValueError("Require one twin and unique signature per leader")
    kits: set[str] = set()
    for row in data.bg_rows:
        kind = row.get("kind")
        if kind == "BOSS_BASES":
            continue
        if kind == "ACT_SCALING":
            at = str(row["act_tier"]).strip()
            if at in data.act_scalings or len(row["rounds"]) != 1:
                raise ValueError(f"Require one ACT_SCALING row for {at} and one round per row")
            number(row, "ability_rank", integer=True, low=1)
            number(row, "armor")
            number(row, "gold_drop", integer=True)
            for role in base["roles"]:
                if min(number(row[role], "hpFloor"), number(row[role], "attackFloor")) <= 0:
                    raise ValueError(f"ACT_SCALING {at}.{role} requires positive HP and attack floors")
                number(row[role], "attackSpread")
                number(row[role], "hpMult")
                number(row[role], "attackMult")
            row = dict(row)
            row["gold_drop"] = whole_gold(row["gold_drop"])
            data.act_scalings[at] = row
        elif kind == "BOSS_KIT":
            uid = row["uid"]
            if uid not in leaders or uid in kits or set(row) - {"kind", "uid", "recovery", "tactic_zh", "refresh_charges"}:
                raise ValueError(f"Unknown, duplicated or invalid BOSS_KIT {uid}")
            kits.add(uid)
            if "refresh_charges" in row and (row["refresh_charges"] != "pugna_nether_blast"
                    or units[uid]["source_hero_npc"] != "npc_dota_hero_pugna"):
                raise ValueError(f"{uid}.refresh_charges requires Pugna's Nether Blast")
            if "recovery" in row:
                rec = row["recovery"]
                for key in ("intervalSec", "delaySec", "radius", "healPct"):
                    number(rec, key)
                number(rec, "uses", integer=True, low=1)
                if rec["intervalSec"] <= rec["delaySec"] or rec["healPct"] > 100:
                    raise ValueError(f"{uid} recovery needs interval > delay and at most 100% health")
            data.act_bosses[uid].update(row)
        elif kind == "MIRAGE_RULES":
            if mirage_rules is not None:
                raise ValueError("Duplicate MIRAGE_RULES in boss_and_gauntlets.jsonl")
            if number(row, "duration_sec") <= 0 or number(row, "win_score_sss_mult") <= 0:
                raise ValueError("MIRAGE_RULES requires positive duration_sec and win_score_sss_mult")
            number(row, "win_bonus_gold_pct")
            number(row, "win_extra_forge_tokens", integer=True)
            number(row, "fallback_bonus_score", integer=True)
            c_base = number(row, "consolation_base_frac")
            c_hp = number(row, "consolation_hp_frac")
            if c_base > 1.0 or c_hp > 1.0 or c_base + c_hp > 1.0:
                raise ValueError(
                    f"MIRAGE_RULES consolation_base_frac ({c_base}) and consolation_hp_frac ({c_hp}) must lie in [0, 1] with sum <= 1"
                )
            mirage_rules = row
        elif kind == "BOSS_COMBAT_RULES":
            if boss_combat_rules or number(row, "assassin_ambush_hp_pct") > 100:
                raise ValueError("Use one BOSS_COMBAT_RULES with assassin_ambush_hp_pct from 0 to 100")
            for pos_k in ("solo_commander_wave_atk_mult", "act_boss_escort_hp_mult", "act_boss_escort_atk_mult"):
                if number(row, pos_k) <= 0:
                    raise ValueError(f"BOSS_COMBAT_RULES.{pos_k} must be positive")
            for nonneg_k in (
                "act_boss_escort_armor_mult",
                "act_boss_escort_armor_cap",
                "poise_gain_per_cc_tick",
                "poise_gain_per_hp_pct",
                "poise_decay_delay_sec",
                "poise_decay_per_tick",
                "stagger_stun_sec",
                "stagger_cooldown_sec",
            ):
                number(row, nonneg_k)
            boss_combat_rules = row
        else:
            raise ValueError(f"Unknown kind {kind!r} in boss_and_gauntlets.jsonl")

    if mirage_rules is None or boss_combat_rules is None or not data.act_scalings:
        raise ValueError("boss_and_gauntlets.jsonl missing ACT_SCALING, MIRAGE_RULES, or BOSS_COMBAT_RULES")
    floors = mirage_rules.get("boss_hp_floor_by_act")
    mults = mirage_rules.get("boss_hp_mult_by_act")
    if (
        not isinstance(floors, list) or not isinstance(mults, list)
        or not floors or len(floors) != len(mults)
        or any(type(v) not in (int, float) or not v > 0 for v in (*floors, *mults))
    ):
        raise ValueError("MIRAGE_RULES boss_hp_floor_by_act and boss_hp_mult_by_act need matching nonempty positive arrays")
    data.mirage_rules = mirage_rules
    data.boss_combat_rules = boss_combat_rules


def compile_all_encounters(data: EncounterData) -> None:
    # Validate director curves independently even for standalone encounter compilation.
    load_balance_section(data.root / "data", "director")
    _compile_hero_encounter_tiers(data)
    _compile_enemy_cm_archetype_builds(data)
    _compile_boss_and_mirage(data)
