"""Build real optional Dota maps for controlled residency and off-camera comparisons."""
from pathlib import Path
import argparse
import json
import sys

ADDON = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ADDON / "scripts"))
from build_route import MAP, surveys_and_config, read_figures, build_landscape, guests

VARIANTS = {
    "resident": (),
    "all": (),
    "pool": ("actors",),
    "noactors": ("actors",),
    "nowildlife": ("wildlife",),
    "noparticles": ("particles",),
    "local": ("actors","wildlife","particles"),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("maps", choices=list(VARIANTS), nargs="+")
    flags = parser.parse_args()
    surveys, _, settings = surveys_and_config()
    figures = read_figures()
    directory = ADDON.parents[1] / ".cache/lotus_ascent/profiles"
    directory.mkdir(parents=True, exist_ok=True)
    for variant in flags.maps:
        stem = "lotus_"+variant
        multiple = variant in ("resident", "pool", "all")
        stages = settings["stages"] if variant in ("pool","all") else settings["stages"][:3]
        if multiple and stages[0]["map"] != MAP:
            raise ValueError("Residency comparisons require Natural first for a matched starting viewpoint")
        extras = guests(surveys, dict(settings,stages=stages)) if multiple else ()
        scene = build_landscape(ADDON/"content/maps", MAP, *surveys[MAP][:2], figures,
                                stem=stem, additional=extras, origin=stages[0]["x"] if multiple else 0,
                                omit=VARIANTS[variant], keep=settings["keep_through_tier"])
        (directory/f"{stem}.entities.json").write_text(json.dumps(scene,indent=2)+"\n")


if __name__ == "__main__":
    main()
