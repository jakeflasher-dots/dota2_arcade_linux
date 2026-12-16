#!/usr/bin/env python3
"""Generate model_viewer data: npc_units_custom.txt + Panorama MV_DATA JS.

Input: research/lotus-neutral/unique_models.json (models[]).
Only availability == "Main VPK" models are emitted (others are not loadable here).
"""
import json
from collections import Counter
from pathlib import Path

from patch_creep_models import BUNDLED_MODEL_REMAP, PATCHED_MODEL_REMAP, RUNTIME_MODEL_REMAP

ADDON = Path(__file__).resolve().parent.parent
REPO = ADDON.parent.parent
SRC = REPO / "research" / "lotus-neutral" / "unique_models.json"
HERO_RELATED = REPO / "research" / "lotus-neutral" / "hero_related.json"
EXCLUSION_LEDGER = REPO / "research" / "lotus-neutral" / "unique_exclusion_audit.json"
ATTACK_ANIMS = REPO / "research" / "lotus-neutral" / "attack_anims.json"
UNITS_OUT = ADDON / "game" / "scripts" / "npc" / "npc_units_custom.txt"
LOC_EN_OUT = ADDON / "game" / "resource" / "addon_english.txt"
LOC_ZH_OUT = ADDON / "game" / "resource" / "addon_schinese.txt"
JS_OUT = ADDON / "content" / "panorama" / "scripts" / "custom_game" / "model_viewer_data.js"
ACTS = ADDON / "scripts" / "activities.json"

# Every viewer unit is a player-controllable melee unit so move/attack orders play run/attack animations.
CONTROLLABLE = [
    ("Level", "1"),
    ("AttackCapabilities", "DOTA_UNIT_CAP_MELEE_ATTACK"),
    ("AttackDamageMin", "10"),
    ("AttackDamageMax", "10"),
    ("AttackRate", "1.0"),
    ("AttackAnimationPoint", "0.3"),
    ("AttackAcquisitionRange", "0"),
    ("AttackRange", "150"),
    ("MovementCapabilities", "DOTA_UNIT_CAP_MOVE_GROUND"),
    ("MovementSpeed", "320"),
    ("MovementTurnRate", "0.9"),
    ("StatusHealth", "1000"),
    ("BoundsHullName", "DOTA_HULL_SIZE_HERO"),
    ("HealthBarOffset", "200"),
    ("VisionDaytimeRange", "800"),
    ("VisionNighttimeRange", "800"),
    ("TeamName", "DOTA_TEAM_GOODGUYS"),
    ("ConsideredHero", "0"),
    ("UnitRelationshipClass", "DOTA_NPC_UNIT_RELATIONSHIP_TYPE_DEFAULT"),
]

DUMMY = [
    ("BaseClass", "npc_dota_creature"),
    ("Model", "models/props_gameplay/dummy/dummy_large.vmdl"),
    ("ModelScale", "1"),
    ("Level", "1"),
    ("AttackCapabilities", "DOTA_UNIT_CAP_NO_ATTACK"),
    ("MovementCapabilities", "DOTA_UNIT_CAP_MOVE_NONE"),
    ("StatusHealth", "100000"),
    ("StatusHealthRegen", "10000"),
    ("ArmorPhysical", "0"),
    ("BoundsHullName", "DOTA_HULL_SIZE_HERO"),
    ("HealthBarOffset", "220"),
    ("VisionDaytimeRange", "0"),
    ("VisionNighttimeRange", "0"),
    ("TeamName", "DOTA_TEAM_BADGUYS"),
    ("ConsideredHero", "0"),
    ("UnitRelationshipClass", "DOTA_NPC_UNIT_RELATIONSHIP_TYPE_DEFAULT"),
]


def uid_of(m):
    k = str(m.get("key") or "")
    if not k.startswith("m") or not k[1:].isdigit():
        raise ValueError(f"unexpected model key format: {k!r}")
    return f"#M_MV{k[1:]}"


def kv(s):
    return '"' + str(s).replace("\\", "\\\\").replace('"', '\\"') + '"'


def scale_of(m):
    raw = str(m.get("scale") or "").strip()
    if not raw:
        return "1"
    try:
        v = float(raw)
    except ValueError:
        raise ValueError(f"{m['key']}: bad scale {raw!r}")
    if v <= 0:
        raise ValueError(f"{m['key']}: non-positive scale {raw!r}")
    return raw


def main():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    cat_order = {c: i for i, c in enumerate(data["categories"])}
    models = [
        m for m in data["models"]
        if m.get("availability") == "Main VPK" or m["p"] in BUNDLED_MODEL_REMAP
    ]

    seen_keys, seen_paths = set(), set()
    for m in models:
        p = m.get("p") or ""
        if not p.endswith(".vmdl"):
            raise ValueError(f"{m.get('key')}: path missing .vmdl: {p!r}")
        if m["key"] in seen_keys:
            raise ValueError(f"duplicate unit name mv_{m['key']}")
        if p.lower() in seen_paths:
            raise ValueError(f"duplicate model path {p}")
        if m.get("cat") not in cat_order:
            raise ValueError(f"{m['key']}: unknown category {m.get('cat')!r}")
        seen_keys.add(m["key"])
        seen_paths.add(p.lower())

    models.sort(key=lambda m: (cat_order[m["cat"]], (m.get("name") or "").lower(), m["key"]))

    # Rules 2–6 guard: no excluded model, no courier, no flagbearer/reskin, and no non-attacking model may be spawnable.
    if not HERO_RELATED.is_file():
        raise ValueError(f"missing {HERO_RELATED} (Rule 4 hero-related list)")
    hero_paths = {str(e.get("p") or "").lower() for e in json.loads(HERO_RELATED.read_text(encoding="utf-8"))["excluded"]}
    leaked = sorted(p for p in seen_paths if p in hero_paths)
    if leaked:
        raise ValueError(f"{len(leaked)} Rule 4 hero-related models still in unique_models.json: {leaked[:10]}")
    if not EXCLUSION_LEDGER.is_file():
        raise ValueError(f"missing {EXCLUSION_LEDGER} (Rules 2-6 ledger)")
    ledger_paths = {str(e.get("p") or "").lower() for e in json.loads(EXCLUSION_LEDGER.read_text(encoding="utf-8"))["excluded"]}
    leaked_all = sorted(p for p in seen_paths if p in ledger_paths)
    if leaked_all:
        raise ValueError(f"{len(leaked_all)} excluded models still in unique_models.json: {leaked_all[:10]}")
    if not ATTACK_ANIMS.is_file():
        raise ValueError(f"missing {ATTACK_ANIMS} (Rule 5 ASEQ attack scan)")
    atk_map = json.loads(ATTACK_ANIMS.read_text(encoding="utf-8"))
    bundled_ci = {p.lower() for p in BUNDLED_MODEL_REMAP}
    no_atk = sorted(
        p for p in seen_paths
        if p not in bundled_ci and not (atk_map.get(p) or {}).get("hasAttackAct")
    )
    if no_atk:
        raise ValueError(f"{len(no_atk)} model(s) lacking verified attack animation: {no_atk[:10]}")
    crystal_lanes = sorted(p for p in seen_paths if "/lane_creeps/" in p and "crystal" in p)
    if crystal_lanes:
        raise ValueError(f"{len(crystal_lanes)} crystal lane creep(s) still in unique_models.json: {crystal_lanes[:10]}")
    bad_r6 = sorted(
        p for p in seen_paths
        if p.startswith(("models/courier/", "models/items/courier/"))
        or "flagbearer" in p
        or any(tok in p for tok in (
            "n_creep_dragonspawn_", "n_creep_gargoyle_jungle_stalker", "n_creep_frostbitten_01",
            "mega_greevil", "baby_rosh_", "yakyok", "creep_pve_bashy", "creep_dc_pve_",
            "creep_dc_dire_melee_pve_no_bat", "creep_dc_radiant_melee_mega_pve", "n_creep_beast.vmdl",
        ))
    )
    if bad_r6:
        raise ValueError(f"{len(bad_r6)} Rule 6 courier/image/reskin model(s) leaked into model_viewer: {bad_r6[:10]}")

    acts = json.loads(ACTS.read_text(encoding="utf-8"))

    # npc_units_custom.txt
    lines = ['"DOTAUnits"', "{", '\t"Version"\t"1"']
    lines.append("\t// Target dummy: enemy team, cannot die or fight back.")
    lines.append(f"\t{kv('mv_dummy')}")
    lines.append("\t{")
    for k, v in DUMMY:
        lines.append(f"\t\t{kv(k)}\t{kv(v)}")
    lines.append("\t}")
    patched_used = 0
    bundled_used = 0
    for m in models:
        runtime_mdl = RUNTIME_MODEL_REMAP.get(m["p"], m["p"])
        if m["p"] in PATCHED_MODEL_REMAP:
            patched_file = ADDON / "game" / (runtime_mdl + "_c")
            if not patched_file.is_file():
                raise ValueError(f"missing patched model {patched_file} (run patch_creep_models.py first)")
            patched_used += 1
        elif m["p"] in BUNDLED_MODEL_REMAP:
            bundled_file = ADDON / "game" / (runtime_mdl + "_c")
            if not bundled_file.is_file():
                raise ValueError(f"missing bundled model {bundled_file} (run patch_creep_models.py first)")
            bundled_used += 1
        fields = [
            ("BaseClass", "npc_dota_creature"),
            ("Model", runtime_mdl),
            ("ModelScale", scale_of(m)),
            ("MV_UID", uid_of(m)),
        ]
        skin = str(m.get("skin") or "").strip()
        if skin:
            fields.append(("skin", skin))
        fields += CONTROLLABLE
        act = acts.get(m["p"])
        if act is None:
            raise ValueError(f"{m['key']}: no activity scan for {m['p']} (run scan_activities.py)")
        if act["idleMods"]:
            fields.append(("MV_IdleMods", " ".join(act["idleMods"])))
        if not act["hasIdle"] and act["loop"]:
            fields.append(("MV_LoopSeq", act["loop"]))
        lines.append(f"\t// {(m.get('name') or '').replace(chr(10), ' ')} [{m['cat']}]")
        lines.append(f"\t{kv('mv_' + m['key'])}")
        lines.append("\t{")
        for k, v in fields:
            lines.append(f"\t\t{kv(k)}\t{kv(v)}")
        lines.append("\t}")
    lines.append("}")
    UNITS_OUT.parent.mkdir(parents=True, exist_ok=True)
    UNITS_OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")

    # Localization (so bottom HUD unit nameplate shows UID + readable name)
    for loc_path, lang in ((LOC_EN_OUT, "English"), (LOC_ZH_OUT, "schinese")):
        loc_lines = ['"lang"', "{", f'\t"Language"\t"{lang}"', '\t"Tokens"', "\t{", '\t\t"addon_game_name"\t"Model Viewer"', '\t\t"mv_dummy"\t"Target Dummy"']
        for m in models:
            label = f"{uid_of(m)} {m.get('name') or m['key']}"
            loc_lines.append(f"\t\t{kv('mv_' + m['key'])}\t{kv(label)}")
        loc_lines += ["\t}", "}"]
        loc_path.parent.mkdir(parents=True, exist_ok=True)
        loc_path.write_text("\n".join(loc_lines) + "\n", encoding="utf-8")

    # model_viewer_data.js
    js = ["// Generated by scripts/gen_viewer_data.py - do not edit.", "var MV_DATA = ["]
    rows = []
    for m in models:
        obj = {
            "k": m["key"],
            "u": "mv_" + m["key"],
            "id": uid_of(m),
            "n": m.get("name") or m["key"],
            "c": m["cat"],
            "p": m["p"],
            "s": len(m.get("anim") or []),
        }
        body = ",".join(f"{k}:{json.dumps(v, ensure_ascii=True)}" for k, v in obj.items())
        rows.append("{" + body + "}")
    js.append(",\n".join(rows))
    js.append("];")
    counts = Counter(m["cat"] for m in models)
    cats = [c for c in data["categories"] if counts[c]]
    js.append("var MV_CATS = " + json.dumps(cats, ensure_ascii=True) + ";")
    JS_OUT.parent.mkdir(parents=True, exist_ok=True)
    JS_OUT.write_text("\n".join(js) + "\n", encoding="utf-8")

    for c in cats:
        print(f"{counts[c]:5d}  {c}")
    print(
        f"{len(models):5d}  TOTAL spawnable (skipped {len(data['models']) - len(models)} unbundled Archive-only, "
        f"{patched_used} mv_patched, {bundled_used} bundled event/archive)"
    )
    print(f"wrote {UNITS_OUT.relative_to(REPO)}")
    print(f"wrote {JS_OUT.relative_to(REPO)}")


if __name__ == "__main__":
    main()
