// Use the real source-unit conversion in memory. No game files or installed assets.
const {execFileSync} = require("node:child_process");
const path = require("node:path");
const root = path.join(__dirname, "../addons/outworld_tavern");
module.exports = JSON.parse(execFileSync("python3", ["-B", "-c", `
import json, sys
from pathlib import Path
sys.path.insert(0, "scripts")
from codegen_common import load_jsonl
from tavern.balance_config import load_balance_section
from tavern.encounter_units import normalize_boss_rows, normalize_encounter
data = Path("data")
rows = load_jsonl(data / "encounters/archetypes_and_edicts.jsonl")
for row in rows:
    normalize_encounter(row)
print(json.dumps({
    "director": load_balance_section(data, "director")[0],
    "combat": load_balance_section(data, "combat")[0],
    "bosses": normalize_boss_rows(load_jsonl(data / "encounters/boss_and_gauntlets.jsonl")),
    "profiles": {row["id"]: row for row in rows if row["kind"] == "STAT_PROFILE"},
    "edicts": {row["id"]: row["params"] for row in rows if row["kind"] == "EDICT"},
}))
`], {cwd: root, encoding:"utf8"}));
