"""Publish the four surveyed climbs, their reachability and exact path statistics."""
from __future__ import annotations

import argparse
from collections import Counter
from itertools import chain
import json
from pathlib import Path
import tomllib

from route_graph import Graph, read_graph

ADDON = Path(__file__).resolve().parents[1]
OUT = ADDON.parents[1] / ".cache/lotus_ascent/mountains"
MOUNTAINS = {
    "lotus_ascent": ("route", "Natural", "Lotus Ascent", "Switchbacks", "05B"),
    "lotus_infernal": ("infernal", "Infernal", "Mount Cineris", "Three gates", "12A"),
    "lotus_astral": ("astral", "Astral", "Twin Moon", "One crossing", "12C"),
    "lotus_abyss": ("abyss", "Underwater", "Drowned Stair", "Reef channels", "14D"),
}


def commitment(graph: Graph, node: str) -> dict:
    """Compare the sets still available after each exit, with no route sampling."""
    frontier = [{v} for v in graph.edges[node]]
    result = {"earliest": [], "after_three": [], "lost_at_three": []}
    if not frontier:
        return result
    for step in range(1, len(graph.rows)):
        if not any(frontier):
            break
        if len(frontier) > 1 and not result["earliest"]:
            result["earliest"] = sorted(set.intersection(*frontier))
        if step == 3:
            all_options = set.union(*frontier)
            result["after_three"] = [sorted(f) for f in frontier]
            result["lost_at_three"] = [sorted(all_options-f) for f in frontier]
        if step >= 3 and (len(frontier) == 1 or result["earliest"]):
            break
        frontier = [graph.advance(f) for f in frontier]
    if len(frontier) > 1 and not result["earliest"]:
        raise ValueError(f"{graph.key}/{node} exits must eventually meet")
    return result


def segment_counts(graph: Graph, separators: list[str]) -> list[int]:
    """Factor paths at every mandatory ordinary node."""
    counts = []
    left = 0
    for end in [*separators, "B"]:
        start = graph.rows[left][0]
        right = graph.rows.index([end])
        ways = Counter({start: 1})
        for row in graph.rows[left:right]:
            for v in row:
                for w in graph.edges[v]:
                    ways[w] += ways[v]
        counts.append(ways[end])
        left = right
    return counts


def report(survey: str, theme: str, name: str, signature: str, selected: str) -> dict:
    source = tomllib.loads((ADDON / "data" / f"{survey}.toml").read_text())
    graph = read_graph(ADDON / "data/topology" / f"{source['graph']}.json")
    stats = graph.analysis()
    if selected not in graph.edges or len(graph.edges[selected]) < 2:
        raise ValueError(f"Choose an existing fork for {graph.key}")
    xyz, by_id, roads = {}, {}, {}
    for i, (row, t) in enumerate(zip(graph.rows, source["terrace"], strict=True)):
        if set(row) != set(t["sites"]):
            raise ValueError(f"{graph.key} has unsurveyed destinations on tier {i}")
        for v in row:
            x, dy, dz, bow = t["sites"][v]
            by_id[v] = i
            xyz[v] = [x, t["y"]+dy, t["z"]+dz]
            roads[v] = [bow, t["crossing"] if v in t.get("decks", row) else "cut"]
    ordinary = list(chain.from_iterable(graph.rows[1:-2]))
    mandatory = [row[0] for row in graph.rows[1:-2] if len(row) == 1]
    decisions = stats["decisions"]
    exits = Counter(len(graph.edges[v]) for v in ordinary)
    forks = [v for v in ordinary if len(graph.edges[v]) > 1]
    total = stats["routes"]
    traversals = {v: stats["prefixes"][v]*stats["suffixes"][v] for v in graph.edges}
    commitment_data = {v:commitment(graph, v) for v in graph.edges}
    depths = {v:by_id[commitment_data[v]["earliest"][0]]-by_id[v]-1 for v in forks}
    shortest = min(depths.values())
    longest = max(depths.values())
    z = [xyz[w][2]-xyz[v][2] for v in graph.edges for w in graph.edges[v]]
    if min(z) <= 0:
        raise ValueError(f"{graph.key} must ascend every step")
    seed = source["encounter_seed"]
    factors = segment_counts(graph, mandatory)
    ways = 1
    for factor in factors:
        ways *= factor
    if ways != total:
        raise ValueError(f"Mandatory tier decomposition lost a path in {graph.key}")
    # Composition counts merge permutations of the same (C, H, E) totals.
    # A full type string still distinguishes every route by its first fork.
    examples = [graph.example(seed), graph.example(seed+"/alt")]
    stats.update(
        mandatory=mandatory, route_factors=factors, ordinary_exits=exits,
        expected_decisions=1+sum(stats["reached"][v] for v in forks),
        uniform_route_decisions=sum(k*n for k,n in decisions.items())/total,
        min_decisions=min(decisions), max_decisions=max(decisions),
        longest_forced_steps=len(stats["forced"])-1, node_routes=traversals,
        fork_depths=depths, min_separation=shortest, max_separation=longest,
        deepest=[v for v in forks if depths[v] == longest],
        separated_three=sum(d>=3 for d in depths.values()),
        rise=xyz["T"][2]-xyz["S"][2], min_rise=min(z), max_rise=max(z),
        road_counts=Counter(roads[v][1] for v in graph.edges for _ in graph.edges[v]),
        comparable_density=(sum(stats["interior_edges"])-stats["interior_min"]) /
                           (stats["interior_max"]-stats["interior_min"]),
    )
    if graph.key=="astral":
        stats["exchange_routes"] = {
            f"{v}→12C→{w}":stats["prefixes"][v]*stats["suffixes"][w]
            for v in graph.rows[11] if "12C" in graph.edges[v] for w in graph.edges["12C"]
        }
    if graph.key=="switchback24":
        windows = tomllib.loads((ADDON / "data/topology/review.toml").read_text())["traversals"]
        stats["featured_routes"] = {"→".join(w):stats["prefixes"][w[0]]*stats["suffixes"][w[-1]]
                                    for w in windows}
    return dict(theme=theme, name=name, signature=signature, selected=selected, rows=graph.rows,
                links=graph.edges, xyz=xyz, tier=by_id, roads=roads, branches=commitment_data,
                examples=examples, stats=stats)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, default=OUT)
    options = cli.parse_args()
    campaign = tomllib.loads((ADDON/"data/residency.toml").read_text())["campaign"]
    if len(campaign) != len(MOUNTAINS) or set(campaign) != set(MOUNTAINS):
        raise ValueError("The campaign must visit each surveyed mountain once")
    routes = [dict(report(*MOUNTAINS[stage]), zone=list(MOUNTAINS).index(stage)) for stage in campaign]
    for route in routes:
        stats = route["stats"]
        summary = {k:v for k,v in stats.items() if k not in (
            "prefixes", "suffixes", "reached", "node_routes", "fork_depths","type_assignments",
            "switches", "lateral_steps","long_splits","extra_edges","decisions")}
        print(json.dumps(summary,ensure_ascii=False))
        for example in route["examples"]:
            print(example["seed"],example["compositions"],[v["counts"] for v in example["best"].values()])
    template = Path(__file__).with_name("mountain_atlas.html.in").read_text()
    if template.count("__ROUTES__") != 1:
        raise ValueError("The four-route page needs exactly one data slot")
    packed = json.dumps(routes,ensure_ascii=False,separators=(",",":")).replace("<","\\u003c")
    options.out.mkdir(parents=True,exist_ok=True)
    (options.out / "index.html").write_text(template.replace("__ROUTES__",packed))
    (options.out / "figures.json").write_text(json.dumps(routes,ensure_ascii=False,indent=2)+"\n")
    print(f"Published {len(routes)} routes to {options.out}")


if __name__ == "__main__":
    main()
