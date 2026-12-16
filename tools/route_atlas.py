"""Publish the route design atlas. Reads authored graphs only, independent of Dota."""
from __future__ import annotations

import argparse
from collections import Counter
from fractions import Fraction
import json
from pathlib import Path
import tomllib

from atlas_print import CHAPTERS, plate
from route_graph import Graph, read_graph

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data/topology"
OUT = ROOT.parents[1] / ".cache/lotus_ascent/switchbacks"


def corridors(g: Graph):
    """Count complete paths that actually traverse the named flank switches."""
    windows = tomllib.loads((DATA / "review.toml").read_text())["traversals"]
    keys = {v: (i, j) for i, row in enumerate(g.rows) for j,v in enumerate(row)}
    prefix, suffix = g.counts()
    pins, totals = {}, []
    for path in windows:
        x = [Fraction(keys[v][1], len(g.rows[keys[v][0]])-1) for v in path]
        if {x[0],x[-1]} != {0,1} or any((b-a)*(x[-1]-x[0]) <= 0 for a,b in zip(x,x[1:])):
            raise ValueError(f"{path} must advance monotonically from one flank to the other")
        if any(b not in g.edges[a] for a,b in zip(path,path[1:])):
            raise ValueError(f"Missing link in {path}")
        for v in path:
            if pins.setdefault(keys[v][0], v) != v:
                raise ValueError("The featured traversals must be compatible")
        totals.append(prefix[path[0]]*suffix[path[-1]])
    selected = Counter(S=1)
    sample = {"S": ["S"]}
    for i, row in enumerate(g.rows):
        for v in row:
            if i in pins and v != pins[i]:
                continue
            for w in g.edges[v]:
                selected[w] += selected[v]
                if selected[v] and w not in sample:
                    sample[w] = sample[v]+[w]
    if not selected["T"]:
        raise ValueError("No complete path joins all featured traversals")
    return {"paths":windows, "counts":totals, "combined":selected["T"], "example": sample["T"]}


def publish_view(output, graph, traversals):
    template = Path(__file__).with_name("atlas_view.html.in").read_text()
    page = Path(__file__).with_name("atlas_page.html.in").read_text()
    if template.count("__ATLAS__") != 1 or page.count("__VIEW__") != 1:
        raise ValueError("Both atlas templates require a single insertion point")
    data = {k: graph[k] for k in ("rows", "links", "regions", "examples")}
    data["districts"] = CHAPTERS
    packed = json.dumps({"graph": data, "traversals": traversals}, separators=(",",":"))
    view = template.replace("__ATLAS__", packed.replace("<", "\\u003c"))
    (output / "switchbacks.html").write_text(view)
    (output / "index.html").write_text(page.replace("__VIEW__", view))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, default=OUT)
    cli.add_argument("--graph", type=Path, help="Draw and analyze an independent graph without the demo presets")
    options = cli.parse_args()
    options.out.mkdir(parents=True, exist_ok=True)
    proposal = read_graph(options.graph or DATA / "switchback24.json")
    comparison = corridors(proposal) if not options.graph else {"paths": []}
    report = {"traversals": comparison, "graphs": {}}
    graphs = [proposal] if options.graph else [proposal, read_graph(DATA / "legacy20.json"), read_graph(DATA / "ridge24.json")]
    for g in graphs:
        s = g.analysis()
        (options.out / f"{g.key}.svg").write_text(plate(g, comparison["paths"] if g is proposal else []))
        examples = [g.example(seed) for seed in ("lotus-A", "lotus-B")] if int(s["type_assignments"]) else []
        report["graphs"][g.key] = {**s, "rows": g.rows, "regions": g.regions, "links": g.edges,
                                   "examples": examples}
        print(g.key, {k:s[k] for k in ("nodes","edges","routes","forks","forced","switches")})
    if not options.graph:
        print("Flank changes", comparison)
        publish_view(options.out, report["graphs"][proposal.key], comparison)
    (options.out / "review.json").write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n")


if __name__ == "__main__":
    main()
