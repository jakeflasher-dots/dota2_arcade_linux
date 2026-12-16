"""One 0.8 s shield cycle. The maintained sprite restarts it while exposed."""

from __future__ import annotations

import base64
from pathlib import Path
import subprocess

from arcade_linux.mapgen.dmx_v9_codec import write_bytes_if_changed
from arcade_linux.mapgen.home_sanctuary_vmap import write_text_if_changed


SIZE = 256
# Half-gap, rotation, lift and light. The shield separates sharply, then rocks
# twice as its weight settles. The crack stays open throughout the status.
POSES = (
    (4, 1, 2, .19), (9, 2, -3, .46), (22, 6, -13, .86), (36, 10, -20, 1.0),
    (40, 11, -22, .94), (38, 10, -18, .86), (33, 9, -10, .72), (27, 8, 1, .61),
    (18, 5, 11, .43), (10, 3, 17, .30), (6, 1, 15, .22), (9, 2, 7, .27),
    (12, 3, 0, .34), (11, 3, -3, .28), (8, 2, -1, .22), (5, 1, 1, .17),
)


def _raster(source: str) -> bytes:
    try:
        result = subprocess.run(["rsvg-convert", "--width", str(SIZE), "--height", str(SIZE)],
                                input=source.encode(), capture_output=True, check=True)
    except FileNotFoundError as ex:
        raise ValueError("Install librsvg (rsvg-convert) to rasterize the guard-break marker") from ex
    except subprocess.CalledProcessError as ex:
        raise ValueError(f"Cannot render the guard-break marker: {ex.stderr.decode(errors='replace')}") from ex
    if result.stdout[16:24] != SIZE.to_bytes(4, "big") * 2:
        raise ValueError(f"Guard-break artwork must render at {SIZE} × {SIZE}")
    return result.stdout


def bake(addon: Path) -> None:
    folder = addon / "content/materials/stamina_lab/guard_break"
    folder.mkdir(parents=True, exist_ok=True)
    svg = (addon / "data/ui/guard_break.svg").read_text(encoding="utf-8")
    badge = folder.parent / "sl_tex_cracked_glyph.png"
    for token in ("BADGE_URI", "HEAT", "LEFT_POSE", "RIGHT_POSE", "<!-- MOVING_HIGHLIGHTS -->"):
        if svg.count(token) != 1:
            raise ValueError(f"data/ui/guard_break.svg must define {token} once")
    svg = svg.replace("BADGE_URI", "data:image/png;base64," + base64.b64encode(badge.read_bytes()).decode())
    manifest = ["sequence 0", "clamp-extendlastframe"]
    if len(POSES) != 16 or len(set(POSES)) != len(POSES):
        raise ValueError("Guard break needs sixteen unique poses for the 4 × 4 sheet")
    for frame, (spread, angle, rise, heat) in enumerate(POSES):
        # The halves pivot outwards. A highlight slides down the fissure and chips
        # drift away on separate short arcs before the next pulse.
        left = f"translate({-spread} {rise}) rotate({-angle} 110 364)"
        right = f"translate({spread} {rise + spread // 3}) rotate({angle} 400 364)"
        pose = svg.replace("LEFT_POSE", left).replace("RIGHT_POSE", right).replace("HEAT", str(heat))
        glint = f'<use xlink:href="#flare" transform="translate(249 {46 + 27 * frame}) scale({heat})"/>'
        for delay, sign, y in ((1, -1, 154), (2, 1, 235), (5, -1, 325), (6, 1, 115), (7, -1, 216)):
            age = frame - delay
            if 0 <= age < 8:
                dx = 249 + sign * (9 + 6 * age)
                dy = y - 21 * age + 6 * age * age
                glint += (f'<use xlink:href="#chip" opacity="{1 - age / 8:.2f}" '
                          f'transform="translate({dx} {dy}) rotate({sign * (25 + age * 29)})"/>')
        name = f"fracture_{frame:02d}.png"
        write_bytes_if_changed(folder / name, _raster(pose.replace("<!-- MOVING_HIGHLIGHTS -->", glint)))
        manifest.append(f"frame {name} 0.05")
    write_text_if_changed(folder / "fracture.mks", "\n".join(manifest) + "\n")
