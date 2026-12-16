"""Compile the Lotus legend and HUD from the same mounted Dota resources."""
from __future__ import annotations

from html import escape
import json
import re
import subprocess
import tomllib

from chart import bead
from codegen_common import write_text_if_changed

from .roster import ADDON, PAK

ATTACK = ("Attack", "AttackSpeed", "Interval", "Range")
DEFENSE = ("Armor", "MagicResist", "StatusResist", "Evasion")
CASTING = ("SpellAmp", "Potency", "Cooldown", "CastRange")

# Level sits beside the name. Keep the four remaining columns aligned.
CARD_ROWS = (
    ("Health", "HealthRegen", "Mana", "ManaRegen"),
    ("Strength", "Agility", "Intellect", "Speed"),
    ATTACK,
    DEFENSE,
    CASTING,
)
LEGEND_SECTIONS = (
    ("Vitals", ("Level", "Health", "Mana")),
    ("Stats + growth", ("Strength", "Agility", "Intellect")),
    ("Attack", (*ATTACK, "BaseAttack")),
    ("Defense", DEFENSE),
    ("Spells & items", CASTING),
    ("Recovery & speed", ("HealthRegen", "ManaRegen", "Speed")),
)


def check_resources(resources: dict[str, str]) -> None:
    """Check all mounted URIs in one manifest query. No extracted art ships in the addon."""
    result = subprocess.run(
        ["/usr/bin/source2viewer-cli", "-i", str(PAK), "-l", "-f", ",".join(resources)],
        capture_output=True, text=True,
    )
    if result.returncode:
        raise ValueError(f"Could not list Dota HUD icons: {result.stderr or result.stdout}")
    installed = {line.split()[0] for line in result.stdout.splitlines() if line.strip()}
    missing = [f"{style}: {path}" for path, style in resources.items() if path not in installed]
    if missing:
        raise ValueError("Missing Dota resources in symbols.toml: " + ", ".join(missing))


def compile_styles(catalog: dict) -> None:
    palette = catalog["palette"]
    resources = {}
    rules = []
    styles = set()
    for family in ("Route", "Badge", "State", "Modifier", "Reward", "Stat", "Event"):
        for key, entry in catalog[family].items():
            style = f"{family}_{key.replace(' ', '_')}"
            if not re.fullmatch(r"[a-zA-Z_0-9]+", style) or style in styles:
                raise ValueError(f"Invalid or repeated symbol class {style}")
            styles.add(style)
            entry["style"] = style
            color = palette.get(entry["tint"], "")
            if not re.fullmatch(r"#[\da-fA-F]{6}", color) or not entry["label"].strip():
                raise ValueError(f"Missing label or invalid tint for {style}")
            rules.append(f".Lotus Label.{style} {{ color: {color}; }}")
            # Open and Future leave the underlying stop visible.
            if family == "State" and key in ("Open", "Future"):
                if "icon" in entry:
                    raise ValueError(f"{style} must retain the encounter icon")
                continue
            icon = entry.get("icon", "")
            if not re.fullmatch(r"[a-z0-9_/]+\.v(tex|svg)", icon):
                raise ValueError(f"Invalid Panorama icon for {style}: {icon}")
            resource = f"panorama/images/{icon}"
            path = resource + "_c"
            if path in resources:
                raise ValueError(f"{style} and {resources[path]} need distinct silhouettes")
            resources[path] = style
            if family == "State":
                selector = f".Pin.{key} .Glyph"
            elif family == "Modifier":
                selector = f".{key}Flame, .Glyph.{style}"
            else:
                selector = f".Glyph.{style}"
            wash = "" if entry.get("native") else f" wash-color: {color};"
            rules.append(f'{selector} {{ background-image: url("s2r://{resource}");{wash} }}')
    check_resources(resources)
    write_text_if_changed(ADDON / "content/panorama/styles/custom_game/symbols_generated.css",
                          "\n".join(rules) + "\n")


def book_columns(left: list[str], right: list[str]) -> str:
    """Keep both columns in the layout even on a partially filled item page."""
    return (f'<Panel class="BookColumn">{"".join(left)}</Panel>'
            f'<Panel class="BookColumn SecondColumn">{"".join(right)}</Panel>')


def key_entry(entry: dict, mark: str = "") -> str:
    style = entry["style"]
    label = escape(entry.get("legend", entry["label"]))
    art = mark or f'<Panel class="Glyph {style}" />'
    return (f'<Panel class="KeyEntry"><Panel class="KeyIcon">{art}</Panel>'
            f'<Label class="{style}" text="{label}" /></Panel>')


def commander(template: str, stats: dict) -> str:
    lines = []
    for group in CARD_ROWS:
        cells = []
        for key in group:
            # The attack slot switches between average and base damage at snapshot time.
            style = stats[key]["style"] if key != "Attack" else ""
            ink = style if key in ("Health", "Mana") else ""
            cells.append(f'<Panel class="StatCell"><Panel id="{key}Symbol" class="Glyph {style}" />'
                         f'<Label id="{key}" class="{ink}" /></Panel>')
        lines.append(f'<Panel class="StatLine">{"".join(cells)}</Panel>')
    sections = [
        f'<Label class="StatHeading" text="{escape(title)}" />' + "".join(key_entry(stats[k]) for k in group)
        for title, group in LEGEND_SECTIONS
    ]
    return (template.replace("<!-- Commander stats -->", "".join(lines))
            .replace("<!-- Stat symbols -->", book_columns(sections[:3], sections[3:])))


def legend(template: str, roster: dict, visitors: dict) -> str:
    catalog = tomllib.loads((ADDON / "data/ui/symbols.toml").read_text())
    states = catalog["State"]
    if set(states) != {"Current", "Open", "Future", "Passed", "Blocked"}:
        raise ValueError("The chart needs all five route states")
    if set(catalog["Route"]) != set("CNHMEB"):
        raise ValueError("The map legend must cover the six base encounter types only")
    if set(catalog.get("Badge", {})) != {"Summit", "Commander"}:
        raise ValueError("Non-legend HUD badges must define Summit and Commander")
    if set(catalog.get("Modifier", {})) != {"Mega"}:
        raise ValueError("Encounter modifiers must define Mega")
    if len(catalog["Reward"]) > 17:
        raise ValueError("Expand the reward column before adding more symbols")
    keys = ["Level", *(key for row in CARD_ROWS for key in row)]
    legend_keys = [key for _, group in LEGEND_SECTIONS for key in group]
    if sorted(legend_keys) != sorted(catalog["Stat"]) or sorted([*keys, "BaseAttack"]) != sorted(legend_keys):
        raise ValueError("The Commander card and legend must each cover every stat and the base attack fallback once")
    for key, entry in [*visitors.items(), *roster.items()]:
        missing = set(entry.get("rewards", [])) - catalog["Reward"].keys()
        if missing or ("event" in entry and entry["event"] not in catalog["Event"]):
            raise ValueError(f"Missing legend artwork for {key} in {entry}")

    compile_styles(catalog)
    template = commander(template, catalog["Stat"])
    for family in ("Route", "Reward"):
        rows = "".join(key_entry(entry) for entry in catalog[family].values())
        template = template.replace(f"<!-- {family} symbols -->", rows)
    # Use a real chart pin for every state and the shared Mega modifier.
    markers = "".join(key_entry(entry, f'<Panel class="Pin {phase}">{bead("C")}</Panel>')
                      for phase, entry in states.items())
    mega_entry = catalog["Modifier"]["Mega"]
    markers += key_entry(mega_entry, f'<Panel class="Pin Future Mega">{bead("C", mega_slot=True)}</Panel>')

    # Only send dynamic bindings to Panorama. Art and tints stay in the stylesheet.
    bindings = []
    for family in ("Route", "Badge", "Modifier", "Event"):
        rows = {k: dict(style=v["style"], label=v["label"]) for k, v in catalog[family].items()}
        bindings.append(f"export const {family.upper()}_ICONS: Record<string, {{style: string; label: string}}> = "
                        f"{json.dumps(rows, ensure_ascii=False)};")
    rewards = {k: v["style"] for k, v in catalog["Reward"].items()}
    attacks = {k: catalog["Stat"][k]["style"] for k in ("Attack", "BaseAttack")}
    names = {k: v["label"] for k, v in states.items()}
    bindings.extend([
        f"export const REWARD_ICONS: Record<string, string> = {json.dumps(rewards)};",
        f"export const ATTACK_ICONS = {json.dumps(attacks)} as const;",
        f"export const STATE_NAMES = {json.dumps(names)} as const;",
        f"export const STATUS = {json.dumps(keys)} as const;",
    ])
    write_text_if_changed(ADDON / "src/panorama/generated/symbols.ts", "\n".join(bindings) + "\n")
    return template.replace("<!-- State symbols -->", markers)
