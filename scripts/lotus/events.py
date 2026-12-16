"""Build the read-only, five-row courier index. No courier models enter the HUD."""
from __future__ import annotations

from html import escape
import json

from arcade_linux.lotus_appearance import _items
from arcade_linux.relic_appearances import courier_variant
from arcade_linux.vpk_reader import open_vpk
from codegen_common import write_text_if_changed

from .roster import ADDON, PAK

REGIONS = ("Travelers", "Lotus Ascent", "Mount Cineris", "Twin Moon", "Drowned Stair")


def event_index(template: str, guests: dict, selected: int) -> str:
    """Resolve the same inventory art as Demo Courier, using the ordinary Radiant style."""
    rows = {name: [] for name in REGIONS}
    entries = []
    initial = 0
    with open_vpk(PAK) as pak:
        items = _items(pak, {int(key) for key in guests})
        for key, visit in sorted(guests.items(), key=lambda p: p[1]["id"]):
            index = len(entries)
            code = visit["id"]
            group = visit["region"]
            if code != f"E{index + 1:02}" or group not in rows:
                raise ValueError(f"courier_previews.json: invalid ID or region for {key}")
            if not visit["title"] or not visit["host"] or len(visit["choices"]) != 2 or not all(visit["choices"]):
                raise ValueError(f"{code} needs a title, a host and two choices")
            if (visit["event"] == "XP") != (code == "E11"):
                raise ValueError("Only Shroomy (E11) can offer event XP")
            if (visit["event"] == "Mandatory exchange") != (code in {"E15", "E20", "E29", "E37"}):
                raise ValueError(f"{code} has inconsistent exchange terms")
            definition = items.get(key)
            if not definition or definition.get("prefab") != "courier":
                raise ValueError(f"{code} requires a courier item definition")
            art = courier_variant(definition, dict(courier=int(key), team="radiant", form="ground", style=None))
            portrait = art["uri"].removeprefix("s2r://")
            if portrait + "_c" not in pak:
                raise ValueError(f"Missing courier portrait for {code}: {portrait}")
            if int(key) == selected:
                initial = index
            entries.append(dict(**visit, image=art["uri"]))
            rows[group].append(
                f'<Button id="Visit{index}" class="Visit" acceptsfocus="false" hittestchildren="false">'
                f'<Image id="Visitor{index}" scaling="stretch-to-fit-preserve-aspect" />'
                f'<Label text="{code}" /></Button>'
            )

    grid = []
    for group, tiles in rows.items():
        if len(tiles) != 8:
            raise ValueError(f"{group} needs eight visitors to fill the event index")
        grid.append(f'<Panel class="VisitRow"><Label text="{escape(group)}" />{"".join(tiles)}</Panel>')
    write_text_if_changed(ADDON / "src/panorama/generated/events.ts",
                          f"export const FIRST_EVENT = {initial};\nexport const EVENTS = "
                          + json.dumps(entries, ensure_ascii=False, separators=(",", ":")) + ";\n")
    return template.replace("<!-- visitors -->", "\n".join(grid))
