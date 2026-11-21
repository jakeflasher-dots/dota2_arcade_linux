"""Automated Mathematical, Asset & 90%-Naive-Sandbox-Loss Corpus Tests for `outworld_tavern`."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys

REPO_ROOT = Path(__file__).resolve().parents[1]

from arcade_linux.steam_locator import locate_native_game_dir
from arcade_linux.workshop import validate_addon_kv_files


def _load_valve_vpk():
    init_py = REPO_ROOT / "research" / "repos" / "vpk" / "vpk" / "__init__.py"
    spec = importlib.util.spec_from_file_location("_valve_vpk_reader", init_py)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["_valve_vpk_reader"] = mod
    spec.loader.exec_module(mod)
    return mod


def test_outworld_tavern_kv_and_cosmetic_itemdefs_exist_in_pak01():
    valve_vpk = _load_valve_vpk()
    assert validate_addon_kv_files("outworld_tavern") == []

    units_kv = (REPO_ROOT / "addons" / "outworld_tavern" / "game" / "scripts" / "npc" / "npc_units_custom.txt").read_text(
        encoding="utf-8"
    )
    item_defs = re.findall(r'"ItemDef"\s+"(\d+)"', units_kv)
    assert len(item_defs) >= 50, "Expected verified AttachWearables ItemDef entries across units & boss"

    models = re.findall(r'"Model"\s+"([^"]+)"', units_kv)
    game_dir = locate_native_game_dir()
    pak = valve_vpk.open(str(game_dir / "dota" / "pak01_dir.vpk"))
    items_game = pak["scripts/items/items_game.txt"].read().decode("utf-8", "replace")

    for did in set(item_defs):
        assert f'"{did}"' in items_game, f"Stale ItemDef {did} missing from pak01 items_game.txt"
    for mdl in set(models):
        assert (mdl + "_c") in pak, f"Model {mdl}_c missing from pak01_dir.vpk"


def test_outworld_tavern_90pct_naive_sandbox_loss_and_synergy_win(tmp_path: Path):
    """Bundles `valuation_math.ts` + `catalog.ts` via `esbuild` and executes the 50-build deterministic corpus."""
    harness_ts = tmp_path / "sim_harness.ts"
    harness_js = tmp_path / "sim_harness.cjs"
    math_path = REPO_ROOT / "addons" / "outworld_tavern" / "src" / "vscripts" / "core" / "valuation_math.ts"
    cat_path = REPO_ROOT / "addons" / "outworld_tavern" / "src" / "vscripts" / "data" / "catalog.ts"

    harness_ts.write_text(
        f"""
import {{ computeBoardValuation, simulateDeterministicBattle, CommittedSlotSpec }} from {json.dumps(str(math_path))};
import {{ HERO_CARDS, TIMEWARPED_CARDS }} from {json.dumps(str(cat_path))};

function makeHeroSlot(idx: number, cardId: string, tier: number, opts: Partial<CommittedSlotSpec> = {{}}): CommittedSlotSpec {{
    return {{
        slotIndex: idx,
        cardId,
        isHeroUnit: true,
        isTimewarped: false,
        tier,
        golden: opts.golden ?? false,
        supply: opts.supply ?? 1,
        level: opts.level ?? 15,
        voidBrands: opts.voidBrands ?? 0,
        modules: opts.modules ?? 0,
        charges: opts.charges ?? 0,
        devourStacks: opts.devourStacks ?? 0,
        desolatorTomes: opts.desolatorTomes ?? 0,
        aegisTomes: opts.aegisTomes ?? 0,
        arcaneTomes: opts.arcaneTomes ?? 0,
        bulkTomes: opts.bulkTomes ?? 0,
    }};
}}

function makeTwSlot(idx: number, cardId: string): CommittedSlotSpec {{
    return {{
        slotIndex: idx,
        cardId,
        isHeroUnit: false,
        isTimewarped: true,
        tier: 0,
        golden: false,
        supply: 1,
        level: 1,
        voidBrands: 0,
        modules: 0,
        charges: 0,
        devourStacks: 0,
        desolatorTomes: 0,
        aegisTomes: 0,
        arcaneTomes: 0,
        bulkTomes: 0,
    }};
}}

const commanders = [
    "npc_dota_hero_sven",
    "npc_dota_hero_crystal_maiden",
    "npc_dota_hero_magnataur",
    "npc_dota_hero_abaddon",
    "npc_dota_hero_vengefulspirit",
];

// Corpus N: 50 Naive Sandbox Policies (what 90%+ of solo Sandbox players try with infinite rerolls/resources):
const naivePolicies: Array<{{ name: string; cmd: string; slots: CommittedSlotSpec[]; sigils: string[] }}> = [];

// 1-15: 6x Tier-6 Golden Max-Supply / Dreadnought / Conduit / Weaver spam across commanders:
const t6Cards = ["hero_tinker", "hero_weaver", "hero_arc_warden"];
for (let i = 0; i < 15; i++) {{
    const cid = t6Cards[i % 3];
    const cmd = commanders[i % commanders.length];
    const slots = [0, 1, 2, 3, 4, 5].map((s) =>
        makeHeroSlot(s, cid, 6, {{ golden: true, supply: 6 + (i % 5), modules: 4, charges: 4, bulkTomes: i % 3 }})
    );
    naivePolicies.push({{ name: `t6_golden_spam_${{i}}`, cmd, slots, sigils: [] }});
}}

// 16-25: Wide Undying Swarm max-population spam (triggers Oblivion Cataclysm + Projection):
for (let i = 0; i < 10; i++) {{
    const slots = [0, 1, 2, 3, 4, 5].map((s) =>
        makeHeroSlot(s, s % 2 === 0 ? "hero_broodmother" : "hero_weaver", s % 2 === 0 ? 1 : 6, {{
            golden: true,
            supply: 8 + i,
            devourStacks: 2,
        }})
    );
    naivePolicies.push({{ name: `wide_swarm_${{i}}`, cmd: commanders[i % commanders.length], slots, sigils: [] }});
}}

// 26-35: Raw Heart/Bulk Stat Hoarders (stacking bulkTomes & modules across 5-6 slots):
for (let i = 0; i < 10; i++) {{
    const slots = [0, 1, 2, 3, 4].map((s) =>
        makeHeroSlot(s, "hero_gyrocopter", 5, {{ golden: true, supply: 4, modules: 6, bulkTomes: 3 + (i % 3) }})
    );
    naivePolicies.push({{ name: `bulk_stat_hoard_${{i}}`, cmd: commanders[i % commanders.length], slots, sigils: [] }});
}}

// 36-45: Un-shredded Glass-Cannon Crit (high brands, ZERO armor shred & ZERO carapace mitigation -> dies to Prismatic Carapace!):
for (let i = 0; i < 10; i++) {{
    const slots = [0, 1, 2, 3].map((s) =>
        makeHeroSlot(s, s % 2 === 0 ? "hero_phantom_assassin" : "hero_terrorblade", s % 2 === 0 ? 4 : 5, {{
            golden: i % 2 === 0,
            supply: 3,
            voidBrands: 8,
        }})
    );
    naivePolicies.push({{ name: `glass_crit_no_shred_${{i}}`, cmd: "npc_dota_hero_crystal_maiden", slots, sigils: [] }});
}}

// 46-50: %MaxHP Poison Cheese vs Round 13 Sovereign (nullified by Sovereign Authority!):
for (let i = 0; i < 5; i++) {{
    const slots = [0, 1, 2].map((s) =>
        makeHeroSlot(s, "hero_venomancer", 2, {{ golden: true, supply: 2 + i, level: 20 }})
    );
    naivePolicies.push({{ name: `poison_cheese_${{i}}`, cmd: "npc_dota_hero_abaddon", slots, sigils: [] }});
}}

let naiveLosses = 0;
for (const p of naivePolicies) {{
    const res = simulateDeterministicBattle(p.slots, p.cmd, 18, p.sigils, 13, undefined);
    if (!res.won) naiveLosses += 1;
}}

// Corpus W: Intended Low-V, High-Synergy Puzzle Solutions (Pure-Crit Malash equivalent + Timewarped + Commander Shred!):
const winningBuilds = [
    {{
        name: "slardar_pure_crit_executioner_lean3",
        cmd: "npc_dota_hero_slardar",
        sigils: ["sigil_lean_blade", "sigil_armor_sunder"],
        slots: [
            makeHeroSlot(0, "hero_phantom_assassin", 4, {{ golden: false, supply: 2, level: 18, voidBrands: 9, desolatorTomes: 1, aegisTomes: 1 }}),
            makeTwSlot(1, "tw_essence_condenser"),
            makeTwSlot(2, "tw_chrono_prism"),
        ],
    }},
    {{
        name: "elder_titan_ascendant_chalice_lean3",
        cmd: "npc_dota_hero_elder_titan",
        sigils: ["sigil_null_refraction"],
        slots: [
            makeHeroSlot(0, "hero_phantom_assassin", 4, {{ golden: false, supply: 2, level: 18, voidBrands: 8, desolatorTomes: 1 }}),
            makeTwSlot(1, "tw_blood_chalice"),
            makeTwSlot(2, "tw_essence_condenser"),
        ],
    }},
    {{
        name: "abaddon_resonator_terrorblade_lean3",
        cmd: "npc_dota_hero_abaddon",
        sigils: ["sigil_lean_blade", "sigil_armor_sunder"],
        slots: [
            makeHeroSlot(0, "hero_terrorblade", 5, {{ golden: false, supply: 2, level: 19, voidBrands: 8, charges: 6, desolatorTomes: 2 }}),
            makeTwSlot(1, "tw_corrosive_resonator"),
            makeTwSlot(2, "tw_essence_condenser"),
        ],
    }},
];

const winResults = winningBuilds.map((w) => ({{
    name: w.name,
    ...simulateDeterministicBattle(w.slots, w.cmd, 18, w.sigils, 13, undefined),
}}));

// Monotonic V check:
const vLean = computeBoardValuation(winningBuilds[0].slots, 13).evaluatedV;
const vBloated = computeBoardValuation(naivePolicies[0].slots, 13).evaluatedV;

// Timewarped shop exclusion check:
const shopIds = HERO_CARDS.map((c) => c.id);
const twOverlap = TIMEWARPED_CARDS.filter((t) => shopIds.includes(t.id));

console.log(JSON.stringify({{
    naiveTotal: naivePolicies.length,
    naiveLosses,
    naiveLossRate: naiveLosses / naivePolicies.length,
    vLean,
    vBloated,
    twOverlapCount: twOverlap.length,
    winResults,
}}));
""",
        encoding="utf-8",
    )

    subprocess.run(
        [
            "pnpm",
            "exec",
            "esbuild",
            str(harness_ts),
            "--bundle",
            "--platform=node",
            "--format=cjs",
            f"--outfile={harness_js}",
        ],
        cwd=REPO_ROOT,
        check=True,
    )
    proc = subprocess.run(["node", str(harness_js)], cwd=REPO_ROOT, capture_output=True, text=True, check=True)
    report = json.loads(proc.stdout.strip())

    assert report["twOverlapCount"] == 0
    assert report["vLean"] <= 105, f"Expected lean build V <= 105, got {report['vLean']}"
    assert report["vBloated"] >= 300, f"Expected bloated T6 spam V >= 300, got {report['vBloated']}"
    assert report["naiveLossRate"] >= 0.90, f"Expected >= 90% naive Sandbox loss rate, got {report['naiveLossRate']} ({report['naiveLosses']}/50)"
    for wr in report["winResults"]:
        assert wr["won"] is True, f"Intended synergy build {wr['name']} failed: {wr}"
