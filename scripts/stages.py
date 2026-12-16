"""Compile the two encounter islands, native NPC definitions and camera targets from local data."""
from __future__ import annotations

import math
from typing import Any
from lair_relief import DECK, offset

WINGS = ("radiant", "dire")
TIERS = ("base", "mega")
CREEP_ROLES = ("melee", "flagbearer", "ranged")
STRUCTURE_NAMES = {
    "heart": ("机心", "Heart"),
    "tower": ("哨塔", "Tower"),
}
UNIT_TEMPLATES = ("heart", "tower", "melee", "ranged")
NEUTRALS = {
    "wolf": ("洞狼", "Cave Wolf", "n_creep_worg_small/n_creep_worg_small"),
    "troll": ("暗猎手", "Dark Hunter", "n_creep_troll_dark_a/n_creep_troll_dark_a"),
    "bear": ("裂爪熊", "Ripper", "n_creep_furbolg/n_creep_furbolg_disrupter"),
    "centaur": ("半人马", "Centaur", "n_creep_centaur_lrg/n_creep_centaur_lrg"),
}
RANGED = {"ranged", "tower", "troll"}

# Verified pak01_dir.vpk Crystal (Nemestice, ItemDefs 19015/19014) creep cosmetics.
# All Chinese unit names strictly <= 4 Han chars (build_lab.ZH_UNIT_NAME_RE).
CRYSTAL_CREEPS: dict[tuple[str, str, str], dict[str, Any]] = {
    ("base", "radiant", "melee"): dict(
        model="models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_crystal.vmdl",
        zh="天辉卫士", en="Radiant Guard", scale=0.93, offset=150, sound="Creep_Good_Melee",
    ),
    ("base", "radiant", "flagbearer"): dict(
        model="models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_flagbearer_crystal.vmdl",
        zh="天辉旗手", en="Radiant Flagbearer", scale=0.93, offset=150, sound="Creep_Good_Melee",
    ),
    ("base", "radiant", "ranged"): dict(
        model="models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged_crystal.vmdl",
        zh="天辉射手", en="Radiant Archer", scale=0.88, offset=150, sound="Creep_Good_Range",
    ),
    ("base", "dire", "melee"): dict(
        model="models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_crystal.vmdl",
        zh="夜魇卫士", en="Dire Guard", scale=0.93, offset=150, sound="Creep_Bad_Melee",
    ),
    ("base", "dire", "flagbearer"): dict(
        model="models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_flagbearer_crystal.vmdl",
        zh="夜魇旗手", en="Dire Flagbearer", scale=0.93, offset=150, sound="Creep_Bad_Melee",
    ),
    ("base", "dire", "ranged"): dict(
        model="models/creeps/lane_creeps/creep_bad_ranged/creep_bad_ranged_crystal.vmdl",
        zh="夜魇射手", en="Dire Archer", scale=0.93, offset=150, sound="Creep_Bad_Range",
    ),
    ("mega", "radiant", "melee"): dict(
        model="models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_mega_crystal.vmdl",
        zh="超级卫士", en="Mega Radiant Guard", scale=1.12, offset=150, sound="Creep_Good_Melee_Mega",
    ),
    ("mega", "radiant", "flagbearer"): dict(
        model="models/creeps/lane_creeps/creep_radiant_melee/radiant_melee_mega_crystal_flagbearer.vmdl",
        zh="超级旗手", en="Mega Radiant Flagbearer", scale=1.12, offset=150, sound="Creep_Good_Melee_Mega",
    ),
    ("mega", "radiant", "ranged"): dict(
        model="models/creeps/lane_creeps/creep_radiant_ranged/radiant_ranged_mega_crystal.vmdl",
        zh="超级射手", en="Mega Radiant Archer", scale=1.12, offset=200, sound="Creep_Good_Range",
    ),
    ("mega", "dire", "melee"): dict(
        model="models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_mega_crystal.vmdl",
        zh="魇超卫士", en="Mega Dire Guard", scale=1.12, offset=150, sound="Creep_Bad_Melee_Mega",
    ),
    ("mega", "dire", "flagbearer"): dict(
        model="models/creeps/lane_creeps/creep_bad_melee/creep_bad_melee_flagbearer_mega_crystal.vmdl",
        zh="魇超旗手", en="Mega Dire Flagbearer", scale=1.12, offset=150, sound="Creep_Bad_Melee_Mega",
    ),
    ("mega", "dire", "ranged"): dict(
        model="models/creeps/lane_creeps/creep_bad_ranged/creep_bad_ranged_mega_crystal.vmdl",
        zh="魇超射手", en="Mega Dire Archer", scale=1.12, offset=200, sound="Creep_Bad_Range",
    ),
}

# All 6 verified pak01_dir.vpk VFX (zero missing RERL deps).
FORTRESS_VFX: dict[str, str] = {
    "tier1Bolt": "particles/units/heroes/hero_oracle/oracle_fortune_prj.vpcf",
    "tier2Bolt": "particles/units/heroes/hero_skywrath_mage/skywrath_mage_arcane_bolt.vpcf",
    "tier3Bolt": "particles/units/heroes/hero_vengeful/vengeful_magic_missle.vpcf",
    "missBolt": "particles/units/heroes/hero_chaos_knight/chaos_knight_chaos_bolt.vpcf",
    "streak": "particles/newplayer_fx/last_hit_streak.vpcf",
    "message": "particles/newplayer_fx/last_hit_message.vpcf",
}

FORTRESS_BOUNDS: dict[str, Any] = {
    "streakThresholdMin": 1,
    "streakThresholdMax": 20,
    "streakThresholdStep": 1,
    "streakDamageMin": 100,
    "streakDamageMax": 1000,
    "streakDamageStep": 100,
    "ourHeartHpMin": 100,
    "ourHeartHpMax": 5000,
    "enemyHeartHpMin": 100,
    "enemyHeartHpMax": 10000,
    "heartHpStep": 100,
    "missPenaltyMin": 0,
    "missPenaltyMax": 1000,
    "missPenaltyStep": 100,
    "fallbackWaveMin": 5,
    "fallbackWaveMax": 60,
    "fallbackWaveStep": 1,
    "cleanupMultMin": 1.0,
    "cleanupMultMax": 5.0,
    "cleanupMultStep": 0.5,
}


def _exact(config: dict, keys: set[str], context: str) -> None:
    if not isinstance(config, dict) or set(config) != keys:
        raise ValueError(f"{context} needs exactly {sorted(keys)}")


def _number(config: dict, key: str, lo: float, hi: float, integer: bool = False) -> float:
    v = config.get(key)
    if type(v) not in ((int,) if integer else (int, float)) or not lo <= v <= hi:
        raise ValueError(f"stage {key} must be {'an integer' if integer else 'a number'} in [{lo}, {hi}], got {v!r}")
    return v


def validate_stages(raw: dict, arena: dict) -> dict:
    _exact(raw, {"fortress", "lair"}, "stages.toml")
    views = {"arena": {"camera": arena["anchors"]["camera_mid"]}}
    grid = arena["map"]["grid_limit"]
    for name, width, height, sign in (("fortress", 6016, 4480, 1), ("lair", 4096, 3584, -1)):
        cfg = raw[name]
        extra = (set(WINGS) | {"clash"}) if name == "fortress" else {"spawns", "defense_view"}
        _exact(cfg, {"width", "height", "commander", "offset", "camera"} | extra, name)
        x = _number(cfg, "offset", -grid, grid, True)
        max_offset = grid - width // 2 - 512
        if x % 128 or not 6400 <= sign * x <= max_offset:
            raise ValueError(
                f"{name}.offset must keep the island clear of the court and world edge on a 128 grid "
                f"(6400 <= {sign * x} <= {max_offset})"
            )
        _number(cfg, "width", width, width, True)
        _number(cfg, "height", height, height, True)
        hx, hy = width // 2, height // 2
        tagged_points: list[tuple[str, list[int]]] = [("commander", cfg["commander"])]
        if name == "fortress":
            check_point(cfg["commander"], hx, hy, 128)
            check_point(cfg["camera"], hx, hy, (0, 128))
            check_point(cfg["clash"], hx, hy, 0)
            tagged_points.append(("clash", cfg["clash"]))
            for wing, direction in (("radiant", -1), ("dire", 1)):
                _exact(cfg[wing], {"tower", "heart", "melee_spawn", "ranged_spawn"}, f"fortress.{wing}")
                for role, p in cfg[wing].items():
                    check_point(p, hx, hy, 128)
                    if direction * p[0] <= 0 or direction * p[1] <= 0:
                        raise ValueError(f"fortress.{wing}.{role} must stand in the {wing} quadrant, got {p}")
                    tagged_points.append((f"{wing}.{role}", p))
        else:
            check_point(cfg["defense_view"], hx, hy, DECK)
            check_point(cfg["camera"], hx, hy, DECK)
            check_point(cfg["commander"], hx, hy, DECK)
            if len(cfg["spawns"]) != 8:
                raise ValueError("The highlands require eight horde approaches")
            for idx, p in enumerate(cfg["spawns"]):
                tagged_points.append((f"spawns[{idx}]", p))

        exempt_pairs = {
            frozenset(("radiant.melee_spawn", "radiant.ranged_spawn")),
            frozenset(("dire.melee_spawn", "dire.ranged_spawn")),
        }
        for i, (tag_p, p) in enumerate(tagged_points):
            if name == "lair":
                check_point(p, hx, hy)
                terrain_z = DECK + offset(*p[:2])
                if abs(p[2] - terrain_z) > 1:
                    raise ValueError(f"Highland spawn {p} must be seated on the terrain at Z={terrain_z:.1f}")
            for tag_q, q in tagged_points[:i]:
                if name == "fortress" and frozenset((tag_p, tag_q)) in exempt_pairs:
                    continue
                if math.dist(p[:2], q[:2]) < 160:
                    raise ValueError(f"Insufficient clearance between {name} landmarks {tag_p} {p} and {tag_q} {q}")
        views[name] = dict(camera=[x + cfg["camera"][0], *cfg["camera"][1:]])
        if name == "lair":
            views[name]["start"] = [x + cfg["defense_view"][0], *cfg["defense_view"][1:]]
    return views


def check_point(p: list, hx: int, hy: int, z: int | tuple[int, ...] | None = None) -> None:
    allowed_z = (z,) if isinstance(z, int) else z
    if (
        not isinstance(p, list)
        or len(p) != 3
        or any(type(a) is not int for a in p)
        or abs(p[0]) > hx - 128
        or abs(p[1]) > hy - 128
        or (allowed_z is not None and p[2] not in allowed_z)
    ):
        level = "" if allowed_z is None else f", z in {allowed_z}"
        raise ValueError(f"Expected stage point inside ±{hx} × ±{hy}, 128 clearance{level}, got {p}")


def validate_encounters(data: dict, presets: dict) -> None:
    _exact(data, {"preset", "fortress", "lair", "unit"}, "encounters.toml")
    preset = presets.get(data["preset"])
    if not preset or preset["infiniteHp"] or preset["calibrationHold"] or not preset["commanderPoolEnabled"]:
        raise ValueError("encounters.preset requires a killable non-calibration preset with commander Stamina")
    fort, lair, units = data["fortress"], data["lair"], data["unit"]
    _exact(
        fort,
        {
            "streak_thresholds",
            "streak_tier_damage",
            "heart_unit_hp",
            "full_clear_delay_sec",
            "max_alive_per_side",
            "spawn_haste_ms",
            "radiant_spawn_haste_sec",
            "dire_spawn_haste_sec",
            "cleanup_ally_atk_mult",
            "push_reaper_ally_mult",
            "tower_damage",
            "tower_range",
            "tower_bat",
            "projectile_speed",
            "spacing",
            "base",
            "mega",
            "hero_presets",
        },
        "fortress",
    )
    thresholds = fort.get("streak_thresholds")
    if (
        not isinstance(thresholds, list)
        or len(thresholds) != 3
        or any(type(v) is not int or not (FORTRESS_BOUNDS["streakThresholdMin"] <= v <= FORTRESS_BOUNDS["streakThresholdMax"]) for v in thresholds)
        or not (thresholds[0] < thresholds[1] < thresholds[2])
    ):
        raise ValueError(f"fortress.streak_thresholds must be 3 strictly increasing ints in [1, 20], got {thresholds!r}")
    tier_dmg = fort.get("streak_tier_damage")
    if (
        not isinstance(tier_dmg, list)
        or len(tier_dmg) != 3
        or any(type(v) is not int or not (FORTRESS_BOUNDS["streakDamageMin"] <= v <= FORTRESS_BOUNDS["streakDamageMax"]) for v in tier_dmg)
        or not (tier_dmg[0] <= tier_dmg[1] <= tier_dmg[2])
    ):
        raise ValueError(f"fortress.streak_tier_damage must be 3 non-decreasing ints in [100, 1000], got {tier_dmg!r}")
    _number(fort, "heart_unit_hp", 1, 1000, True)
    _number(fort, "full_clear_delay_sec", 0.05, 10.0)
    _number(fort, "max_alive_per_side", 4, 32, True)
    _number(fort, "spawn_haste_ms", 200, 550, True)
    _number(fort, "radiant_spawn_haste_sec", 0.0, 10.0)
    _number(fort, "dire_spawn_haste_sec", 0.0, 10.0)
    _number(fort, "cleanup_ally_atk_mult", FORTRESS_BOUNDS["cleanupMultMin"], FORTRESS_BOUNDS["cleanupMultMax"])
    _number(fort, "push_reaper_ally_mult", 1.0, 10.0)
    _number(fort, "tower_damage", 1, 5000, True)
    _number(fort, "tower_range", 200, 1600, True)
    _number(fort, "tower_bat", 0.3, 5.0)
    _number(fort, "projectile_speed", 500, 5000, True)
    _number(fort, "spacing", 40, 100)

    tier_keys = {
        "our_heart_hp",
        "enemy_heart_hp",
        "miss_penalty",
        "flagbearer_miss_penalty",
        "flagbearer_bonus_bolt",
        "flagbearer_heal_our_heart",
        "fallback_wave_sec",
        "melee_count",
        "flagbearer_count",
        "ranged_count",
        "melee_hp",
        "melee_dmg_min",
        "melee_dmg_max",
        "melee_armor",
        "flagbearer_magic_resist",
        "ranged_hp",
        "ranged_dmg_min",
        "ranged_dmg_max",
        "ranged_armor",
        "ranged_pierce_mult",
    }
    for tier_name in TIERS:
        t = fort[tier_name]
        _exact(t, tier_keys, f"fortress.{tier_name}")
        _number(t, "our_heart_hp", FORTRESS_BOUNDS["ourHeartHpMin"], FORTRESS_BOUNDS["ourHeartHpMax"], True)
        _number(t, "enemy_heart_hp", FORTRESS_BOUNDS["enemyHeartHpMin"], FORTRESS_BOUNDS["enemyHeartHpMax"], True)
        _number(t, "miss_penalty", FORTRESS_BOUNDS["missPenaltyMin"], FORTRESS_BOUNDS["missPenaltyMax"], True)
        _number(t, "flagbearer_miss_penalty", 0, 2000, True)
        _number(t, "flagbearer_bonus_bolt", 0, 1000, True)
        _number(t, "flagbearer_heal_our_heart", 0, 1000, True)
        _number(t, "fallback_wave_sec", FORTRESS_BOUNDS["fallbackWaveMin"], FORTRESS_BOUNDS["fallbackWaveMax"])
        mc = _number(t, "melee_count", 0, 6, True)
        fc = _number(t, "flagbearer_count", 0, 6, True)
        rc = _number(t, "ranged_count", 0, 6, True)
        if not 1 <= mc + fc + rc <= 8:
            raise ValueError(f"fortress.{tier_name} total wave creeps must be in [1, 8]")
        _number(t, "melee_hp", 50, 5000, True)
        mmin = _number(t, "melee_dmg_min", 1, 500, True)
        mmax = _number(t, "melee_dmg_max", mmin, 500, True)
        _number(t, "melee_armor", 0, 50, True)
        _number(t, "flagbearer_magic_resist", 0, 90, True)
        _number(t, "ranged_hp", 50, 5000, True)
        rmin = _number(t, "ranged_dmg_min", 1, 500, True)
        rmax = _number(t, "ranged_dmg_max", rmin, 500, True)
        _number(t, "ranged_armor", 0, 50, True)
        _number(t, "ranged_pierce_mult", 0.5, 4.0)
        assert mmax >= mmin and rmax >= rmin

    hp_cfg = fort["hero_presets"]
    _exact(hp_cfg, {"early_hp", "early_atk", "late_hp", "late_atk", "bat", "attack_speed", "move_speed"}, "fortress.hero_presets")
    _number(hp_cfg, "early_hp", 100, 20000, True)
    _number(hp_cfg, "early_atk", 1, 2000, True)
    _number(hp_cfg, "late_hp", 100, 20000, True)
    _number(hp_cfg, "late_atk", 1, 2000, True)
    _number(hp_cfg, "bat", 0.3, 3.0)
    _number(hp_cfg, "attack_speed", 20, 700, True)
    _number(hp_cfg, "move_speed", 150, 550, True)

    _exact(lair, {"seed_salt", "duration", "waves"}, "lair")
    _number(lair, "seed_salt", 1, 2147483646, True)
    _number(lair, "duration", 5, 600, True)
    if not lair["waves"] or lair["waves"][0].get("at") != 0:
        raise ValueError("lair.waves must begin at zero")
    previous = None
    for wave in lair["waves"]:
        _exact(wave, {"at", "limit", "interval", "life", "damage", "speed", "pack"}, "lair.waves")
        _number(wave, "limit", 1, 48, True)
        _number(wave, "at", 0, lair["duration"] - 1, True)
        _number(wave, "interval", .5, 30)
        for key in ("life", "damage", "speed"):
            _number(wave, key, .5, 4)
        if previous and (
            wave["at"] <= previous["at"]
            or wave["interval"] > previous["interval"]
            or any(wave[k] < previous[k] for k in ("life", "damage", "speed", "limit"))
        ):
            raise ValueError("Lair waves must advance in time with non-decreasing threat")
        if not 1 <= len(wave["pack"]) <= 8 or any(n not in NEUTRALS for n in wave["pack"]):
            raise ValueError("Invalid pack, use 1..8 of wolf, troll, bear or centaur")
        previous = wave

    _exact(units, set(UNIT_TEMPLATES) | set(NEUTRALS), "unit")
    for name, u in units.items():
        building = name in ("heart", "tower")
        armed = name != "heart"
        keys = {"hp", "damage", "range", "speed", "interval", "point", "hull", "scale", "style"}
        if name in RANGED:
            keys.add("projectile_speed")
            _number(u, "projectile_speed", 250, 3000, True)
        _exact(u, keys, f"unit.{name}")
        _number(u, "hp", 1, 100000, True)
        _number(u, "damage", int(armed), 5000 if armed else 0, True)
        _number(u, "range", int(armed), 1600 if armed else 0, True)
        _number(u, "speed", int(not building), 0 if building else 550, True)
        _number(u, "interval", .3, 5)
        _number(u, "point", 0, min(1, u["interval"]))
        _number(u, "hull", 12, 112 if building else 32)
        _number(u, "scale", .25, 2)
        _number(u, "style", 0, 4, True)
        if u["style"] not in (0, 3, 4):
            raise ValueError(f"{name} must use native style 0, 3 or 4")

    if (
        units["tower"]["damage"] != fort["tower_damage"]
        or units["tower"]["range"] != fort["tower_range"]
        or not math.isclose(units["tower"]["interval"], fort["tower_bat"], abs_tol=1e-6)
    ):
        raise ValueError("unit.tower.{damage,range,interval} must match fortress.{tower_damage,tower_range,tower_bat}")
    if fort["spacing"] < 2 * max(units["melee"]["hull"], units["ranged"]["hull"]):
        raise ValueError("fortress.spacing needs to clear the largest lane creep's diameter")


def art_catalog() -> dict:
    assets: dict[str, dict[str, Any]] = {}
    for wing in WINGS:
        good = wing == "radiant"
        camp = "good" if good else "bad"
        models = {
            "heart": "props_carnival/carnival_ancient/mesh/carnival_ancient" + ("" if good else "_dire"),
            "tower": f"items/world/towers/carnival_tower_{wing}/"
                     + ("carnival_tower_radiant" if good else "carnvial_tower_dire"),
        }
        death = {
            "heart": f"events/dark_carnival/dark_carnival_ancient_heart_destruction_{wing}",
            "tower": f"econ/world/towers/carnival_tower_{wing}/carnival_tower_{wing}_destruction",
        }
        for role, (zh, en) in STRUCTURE_NAMES.items():
            sound = ("Tower.Water" if good else "Tower.Fire") if role == "tower" else f"Creep_{'Good' if good else 'Bad'}_Melee"
            assets[f"{wing}_{role}"] = dict(
                role=role,
                wing=wing,
                model=f"models/{models[role]}.vmdl",
                sound=sound,
                zh=("天辉" if good else "夜魇") + zh,
                en=f"{wing.title()} {en}",
                shot=f"particles/base_attacks/ranged_tower_{camp}.vpcf" if role == "tower" else "",
                death=f"particles/{death[role]}.vpcf",
                ambient=(
                    "particles/events/dark_carnival/ancient/dark_carnival_heart_ancient_ambient"
                    + ("" if good else "_dire")
                    + ".vpcf"
                ) if role == "heart" else "",
                yaw={"heart": 345 if good else 45, "tower": 45 if good else 225}[role],
            )
    for tier in TIERS:
        for wing in WINGS:
            camp = "good" if wing == "radiant" else "bad"
            for role in CREEP_ROLES:
                spec = CRYSTAL_CREEPS[(tier, wing, role)]
                assets[f"fortress_{tier}_{wing}_{role}"] = dict(
                    role=role,
                    tier=tier,
                    wing=wing,
                    model=spec["model"],
                    sound=spec["sound"],
                    zh=spec["zh"],
                    en=spec["en"],
                    scale=spec["scale"],
                    hb_offset=spec["offset"],
                    shot=f"particles/base_attacks/ranged_{camp}guy.vpcf" if role == "ranged" else "",
                    death="",
                    ambient="",
                    yaw=45 if wing == "radiant" else 225,
                )
    for role, (zh, en, model) in NEUTRALS.items():
        ranged = role in RANGED
        assets[role] = dict(
            role=role,
            model=f"models/creeps/neutral_creeps/{model}.vmdl",
            zh=zh,
            en=en,
            sound="n_creep_Ranged" if ranged else "n_creep_Melee",
            shot="particles/base_attacks/ranged_badguy.vpcf" if ranged else "",
        )
    return assets


def unit_lines(data: dict, assets: dict) -> list[str]:
    lines: list[str] = []
    fort = data["fortress"]
    for key, art in assets.items():
        role = art["role"]
        tier = art.get("tier")
        if tier is not None:
            tcfg = fort[tier]
            is_ranged = role == "ranged"
            u = data["unit"]["ranged" if is_ranged else "melee"]
            hp = tcfg["ranged_hp"] if is_ranged else tcfg["melee_hp"]
            dmg_min = tcfg["ranged_dmg_min"] if is_ranged else tcfg["melee_dmg_min"]
            dmg_max = tcfg["ranged_dmg_max"] if is_ranged else tcfg["melee_dmg_max"]
            armor = tcfg["ranged_armor"] if is_ranged else tcfg["melee_armor"]
            mr = tcfg["flagbearer_magic_resist"] if role == "flagbearer" else 0
            scale = art["scale"]
            hb_offset = art["hb_offset"]
            hull_name = "DOTA_HULL_SIZE_SMALL" if is_ranged else "DOTA_HULL_SIZE_REGULAR"
            ring_radius = 45
            atk_range = u["range"]
            acq_range = 600 if is_ranged else 500
            vis_day, vis_night = 750, 750
            atk_rate = u["interval"]
            cap = "RANGED_ATTACK" if is_ranged else "MELEE_ATTACK"
        else:
            u = data["unit"][role]
            hp = u["hp"]
            if role == "tower":
                dmg_min = dmg_max = fort["tower_damage"]
                atk_range = fort["tower_range"]
                acq_range = fort["tower_range"]
                atk_rate = fort["tower_bat"]
                vis_day, vis_night = 1900, 800
            elif role == "heart":
                dmg_min = dmg_max = 0
                atk_range = 0
                acq_range = 0
                atk_rate = u["interval"]
                vis_day, vis_night = 900, 900
            else:
                dmg_min = dmg_max = u["damage"]
                atk_range = u["range"]
                acq_range = max(u["range"], 500)
                atk_rate = u["interval"]
                vis_day = vis_night = max(u["range"], 750)
            armor = 0
            mr = 0
            scale = u["scale"]
            height = {"heart": 480, "tower": 450, "centaur": 170, "bear": 135}.get(role, 125)
            hb_offset = round(height * scale)
            hull_name = "DOTA_HULL_SIZE_REGULAR"
            ring_radius = u["hull"]
            cap = "NO_ATTACK" if not dmg_max else "RANGED_ATTACK" if art["shot"] else "MELEE_ATTACK"

        # Custom creatures keep both cosmetic factions controllable without native ancient/lane AI.
        values: dict[str, Any] = {
            "BaseClass": "npc_dota_creature",
            "Model": art["model"],
            "ModelScale": scale,
            "SoundSet": art["sound"],
            "Level": 1,
            "ConsideredHero": 0,
            "HasInventory": 0,
            "BoundsHullName": hull_name,
            "RingRadius": ring_radius,
            "HealthBarOffset": hb_offset,
            "CustomHealthbarStyle": u["style"],
        }
        if role == "heart":
            values["Ability1"] = "sl_fortress_bolt"
        values.update({
            "AttackCapabilities": f"DOTA_UNIT_CAP_{cap}",
            "AttackDamageMin": dmg_min,
            "AttackDamageMax": dmg_max,
            "AttackDamageType": "DAMAGE_TYPE_ArmorPhysical",
            "AttackRate": atk_rate,
            "AttackAnimationPoint": u["point"],
            "BaseAttackSpeed": 100,
            "AttackRange": atk_range,
            "AttackAcquisitionRange": acq_range,
            "MovementCapabilities": "DOTA_UNIT_CAP_MOVE_GROUND" if u["speed"] else "DOTA_UNIT_CAP_MOVE_NONE",
            "MovementSpeed": u["speed"],
            "MovementTurnRate": 0.9,
            "StatusHealth": hp,
            "StatusHealthRegen": 0,
            "StatusMana": 0,
            "ArmorPhysical": armor,
            "MagicalResistance": mr,
            "VisionDaytimeRange": vis_day,
            "VisionNighttimeRange": vis_night,
            "BountyGoldMin": 0,
            "BountyGoldMax": 0,
            "BountyXP": 0,
        })
        if art["shot"]:
            values.update(ProjectileModel=art["shot"], ProjectileSpeed=u["projectile_speed"])
        lines.extend((f'\t"npc_sl_{key}"', "\t{"))
        lines.extend(f'\t\t"{k}"\t\t"{v}"' for k, v in values.items())
        lines.extend(("\t}", ""))
    return lines
