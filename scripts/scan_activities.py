#!/usr/bin/env python3
"""Scan each spawnable model's embedded sequences (source2viewer-cli -b ASEQ) for activity tags.

Writes scripts/activities.json: { "<model path>": {"plainIdle": bool, "idleMods": [...], "loop": "<seq>"} }
- plainIdle: some sequence is tagged ACT_DOTA_IDLE with no extra activity modifier.
- idleMods: when there is no plain idle, the modifiers of the first non-"dire" ACT_DOTA_IDLE sequence
  (the unit must AddActivityModifier() these or it shows only its bind pose, e.g. the Monster Hunter monsters).
- loop: first looping sequence name, used as a SetSequence fallback when the model has no ACT_DOTA_IDLE at all.
Reads compiled models already extracted under research/lotus-neutral/scans/.
"""
import concurrent.futures as cf
import json
import re
import subprocess
from pathlib import Path
import sys

ADDON = Path(__file__).resolve().parent.parent
REPO_ROOT = ADDON.parent.parent
if str(REPO_ROOT / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "src"))

from arcade_linux.steam_locator import locate_native_game_dir
from patch_creep_models import BUNDLED_MODEL_REMAP, RUNTIME_MODEL_REMAP

RESEARCH = REPO_ROOT / "research" / "lotus-neutral"
SCANS = RESEARCH / "scans"
SRC = RESEARCH / "unique_models.json"
OUT = ADDON / "scripts" / "activities.json"
S2V = "/usr/bin/source2viewer-cli"
MAIN_VPK = locate_native_game_dir() / "dota" / "pak01_dir.vpk"


def parse(text):
    if "m_localS1SeqDescArray" not in text:
        return []
    body = text.split("m_localS1SeqDescArray", 1)[1]
    body = body.split("m_localMultiSeqDescArray", 1)[0]
    seqs = []
    for part in re.split(r"\n\t\t\{\s*\n\t\t\tm_sName = ", body)[1:]:
        name = part.split("\n", 1)[0].strip().strip('"')
        loop = re.search(r"m_bLooping = (\w+)", part)
        acts = []
        if "m_activityArray" in part:
            block = part.split("m_activityArray", 1)[1].split("m_footMotion", 1)[0]
            acts = re.findall(r'm_name = "([^"]+)"', block)
        seqs.append((name, bool(loop and loop.group(1) == "true"), acts))
    return seqs


def scan(p):
    remapped = RUNTIME_MODEL_REMAP.get(p)
    f = (ADDON / "game" / (remapped + "_c")) if remapped else (SCANS / (p + "_c"))
    if not f.is_file():
        return p, None
    out = subprocess.run([S2V, "-i", str(f), "-b", "ASEQ"], capture_output=True, text=True).stdout
    seqs = parse(out)
    if not seqs:
        # Handle bundled models that inherit sequences via m_refAnimIncludeModels from Main VPK
        data_out = subprocess.run([S2V, "-i", str(f), "-b", "DATA"], capture_output=True, text=True).stdout
        includes = re.findall(r'resource:"([^"]+\.vmdl)"', data_out)
        for inc in includes:
            inc_out = subprocess.run([S2V, "-i", str(MAIN_VPK), "-f", inc + "_c", "-b", "ASEQ"], capture_output=True, text=True).stdout
            seqs.extend(parse(inc_out))
    idle = [(n, a) for n, _, a in seqs if a and a[0] == "ACT_DOTA_IDLE"]
    plain = any(len(a) == 1 for _, a in idle)
    mods = []
    if idle and not plain:
        pick = next((a for _, a in idle if "dire" not in a[1:]), idle[0][1])
        mods = [m for m in pick[1:] if m != "dire"]
    loop = next((n for n, lp, _ in seqs if lp), "")
    return p, {"plainIdle": plain, "hasIdle": bool(idle), "idleMods": mods, "loop": loop}


def main():
    models = [
        m["p"] for m in json.loads(SRC.read_text())["models"]
        if m.get("availability") == "Main VPK" or m["p"] in BUNDLED_MODEL_REMAP
    ]
    res, missing = {}, []
    with cf.ThreadPoolExecutor(12) as pool:
        for p, info in pool.map(scan, sorted(set(models))):
            if info is None:
                missing.append(p)
            else:
                res[p] = info
    if missing:
        raise ValueError(f"missing compiled scan(s) for {len(missing)} model(s): {missing[:10]}")
    OUT.write_text(json.dumps(res, indent=0, sort_keys=True))
    gated = [p for p, i in res.items() if i["idleMods"]]
    noidle = [p for p, i in res.items() if not i["hasIdle"]]
    print(f"scanned {len(res)}, missing scans {len(missing)}, gated idle {len(gated)}, no ACT_DOTA_IDLE {len(noidle)}")
    for p in sorted(gated):
        print("  gated:", p, res[p]["idleMods"])
    if noidle:
        raise ValueError(f"{len(noidle)} spawnable model(s) still lack ACT_DOTA_IDLE: {noidle[:10]}")


if __name__ == "__main__":
    main()
