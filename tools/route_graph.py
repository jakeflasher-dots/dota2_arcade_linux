"""Shared topology reader and exact route arithmetic for the map and its design atlas."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from itertools import chain, combinations, permutations
import json
from math import log2, prod


@dataclass
class Graph:
    key: str
    rows: list[list[str]]
    regions: list[str]
    edges: dict[str, list[str]]

    def check(self):
        if self.rows[:1] != [["S"]] or self.rows[-2:] != [["B"], ["T"]] or len(self.rows) < 4:
            raise ValueError(f"{self.key} needs an entrance, encounters, boss and throne")
        if not self.key or not self.key.replace("-","").replace("_","").isalnum():
            raise ValueError("Atlas keys can contain letters, numbers, dashes and underscores")
        keys = list(chain.from_iterable(self.rows))
        if any(not isinstance(k, str) or not k for k in keys) or len(set(keys)) != len(keys):
            raise ValueError(f"{self.key} needs unique nonempty node IDs")
        if set(self.edges) != set(keys) or self.edges["T"]:
            raise ValueError("Provide one adjacency list per node and no exits from T")
        for row, following in zip(self.rows, self.rows[1:]):
            order = {k: i for i, k in enumerate(following)}
            reached = set()
            last = 0
            for node in row:
                dst = self.edges[node]
                if not dst or len(set(dst)) != len(dst) or set(dst)-order.keys():
                    raise ValueError(f"{node} needs unique destinations on the following tier")
                columns = [order[k] for k in dst]
                if columns != sorted(columns) or columns[0] < last:
                    raise ValueError(f"Unordered or crossing branch at {node}")
                last = columns[-1]
                reached.update(dst)
            if set(following) != reached:
                raise ValueError(f"Unreachable destinations {sorted(set(following)-reached)}")
        return self

    def counts(self):
        # There are no shortcuts. Each edge divides its routes into independent
        # prefix and suffix choices. Python ints keep the counts exact.
        pre, post = Counter(S=1), {"T": 1}
        for row in self.rows:
            for v in row:
                for w in self.edges[v]:
                    pre[w] += pre[v]
        for row in reversed(self.rows[:-1]):
            for v in row:
                post[v] = sum(post[w] for w in self.edges[v])
        if post["S"] != pre["T"] or any(
                sum(pre[v]*post[v] for v in row) != post["S"] for row in self.rows):
            raise ValueError("Routes must pass exactly one node on every tier")
        return pre, post

    def advance(self, nodes):
        return {child for v in nodes for child in self.edges[v]}

    def fork_profile(self):
        for row in self.rows[1:-3]:
            for v in row:
                for a, b in combinations(self.edges[v], 2):
                    left, right = {a}, {b}
                    duration = 1
                    x, y = self.advance(left), self.advance(right)
                    while not x & y:
                        duration += 1
                        x, y = self.advance(x), self.advance(y)
                    yield v, a, b, duration, self.edges[a] == self.edges[b]

    def labels(self, seed: str):
        """Stable build-time encounter layer, separate from geometry and connectivity."""
        types = "CHE"
        orders = list(permutations(types))
        labels = {}
        for row in self.rows[1:-2]:
            signature = seed + "/" + "/".join(row)
            code = int.from_bytes(sha256(signature.encode()).digest()[:8], "big")
            order = orders[code % len(orders)]
            labels.update({v: order[i % len(types)] for i,v in enumerate(row)})
        for row in self.rows[:-3]:
            for v in row:
                if len({labels[w] for w in self.edges[v]}) != len(self.edges[v]):
                    raise ValueError(f"{v} needs more distinct examples")

        return labels

    def example(self, seed: str):
        labels = self.labels(seed)
        types = "CHE"
        # A polynomial keyed by (creep, hero, courier) counts all routes with
        # that composition. Store one representative of each composition.
        choices = {"S": {(0,0,0): (1, ["S"])}}
        for row in self.rows[:-1]:
            for v in row:
                for w in self.edges[v]:
                    target = choices.setdefault(w, {})
                    for counts, (ways, path) in choices[v].items():
                        key = tuple(n + (labels.get(w)==t) for n,t in zip(counts, types))
                        if key in target:
                            prev, first = target[key]
                            target[key] = (prev+ways, first)
                        else:
                            target[key] = (ways, path+[w])
                del choices[v]
        final = choices["T"]
        if sum(n for n, _ in final.values()) != self.counts()[1]["S"]:
            raise ValueError("The annotation layer changed the route count")
        best = {}
        for i,k in enumerate(types):
            high = max(t[i] for t in final)
            # Break ties in favor of a balanced split of the other two labels.
            counts = min((t for t in final if t[i]==high), key=lambda t: (max(t)-min(t), t))
            best[k] = {"counts": counts, "path": final[counts][1],
                       "ties": sum(n for t,(n,_) in final.items() if t[i]==high)}
        return {"seed": seed, "labels": labels, "compositions": len(final), "best": best}

    def analysis(self):
        pre, post = self.counts()
        total = post["S"]
        ordinary = self.rows[1:-2]
        tiers = list(chain.from_iterable(ordinary))
        # Count paths by the number of genuine decisions. Include the choice
        # at S, omit the two fixed moves into B and T from forced stretches.
        histogram = {"B": Counter({0: 1})}
        forced = {}
        for row in reversed(self.rows[:-2]):
            for v in row:
                dst = self.edges[v]
                histogram[v] = h = Counter()
                for w in dst:
                    for n, count in histogram[w].items():
                        h[n+int(len(dst)>1)] += count
                forced[v] = [v] if len(dst)>1 or dst == ["B"] else [v, *forced[dst[0]]]
        hist = histogram["S"]
        if sum(hist.values()) != total:
            raise ValueError(f"{self.key} inconsistent decision histogram")
        # A separate reference distribution splits mass equally at each fork.
        mass = Counter(S=Fraction(1))
        entropy = 0.0
        for row in self.rows[:-1]:
            for v in row:
                k = len(self.edges[v])
                entropy += float(mass[v])*log2(k)
                for w in self.edges[v]:
                    mass[w] += mass[v]/k
        for row in ordinary:
            if sum(mass[v] for v in row) != 1:
                raise ValueError("Lost probability between tiers")
        through = {v: pre[v]*post[v] for v in tiers}
        peak = max(through, key=through.get)
        rare = min(through, key=through.get)
        branches = list(self.fork_profile())
        # Width is a property of the drawing. Normalize each tier separately
        # so a tightening path does not count as a one-hop flank switch.
        spans = []
        short = []
        position = {v: Fraction(j, len(row)-1) if len(row)>1 else Fraction(1,2)
                    for row in ordinary for j,v in enumerate(row)}
        for i, row in enumerate(ordinary[:-1]):
            spans.append(max(abs(position[v]-position[w]) for v in row for w in self.edges[v]))
            if len(row) == 1:
                continue
            for start in (row[0], row[-1]):
                forward = 1 if start == row[0] else -1
                paths = [[start]]
                for _ in ordinary[i+1:i+4]:
                    paths = [path+[w] for path in paths for w in self.edges[path[-1]]
                             if (position[w]-position[path[-1]])*forward > 0]
                    short.extend(path for path in paths if position[path[-1]] == 1-position[start])
        bands = [sum(len(self.edges[v]) for v in row) for row in ordinary[:-1]]
        pairs = [(len(a),len(b)) for a,b in zip(ordinary, ordinary[1:])]
        least = sum(max(m,n) for m,n in pairs)
        most = sum(m+n-1 for m,n in pairs)
        # Count legal independent row colorings with sibling uniqueness.
        # Ordered sibling groups are intervals, any two overlap by at most
        # one vertex. A chain of such cliques has a simple product formula.
        colors = 3
        assignments = 1
        for row in self.rows[:-3]:
            seen = set()
            for v in row:
                dst = self.edges[v]
                common = len(seen.intersection(dst))
                assignments *= prod(max(0, colors-i) for i in range(common, len(dst)))
                seen.update(dst)
        return {
            "key": self.key, "widths": list(map(len, ordinary)), "nodes": len(tiers),
            "edges": sum(map(len, self.edges.values())), "routes": total,
            "decisions": dict(sorted(hist.items())),
            "interior_edges": bands, "lateral_steps": [float(x) for x in spans], "switches": short,
            "interior_min": least, "interior_max": most,
            "interior_full": sum(m*n for m,n in pairs),
            "extra_edges": [n-max(pair) for n,pair in zip(bands,pairs)],
            "forced": max(forced.values(), key=len), "entry": [post[v] for v in ordinary[0]],
            "peak": [peak, through[peak]], "rare": [rare, through[rare]],
            "mean_shared_steps": float(sum(mass[v]**2 for v in tiers)),
            "mean_shared_uniform_routes": sum(n*n for n in through.values()) / total**2,
            "route_entropy_bits": entropy,
            "forks": sum(len(self.edges[v])>1 for v in tiers),
            "separation": dict(sorted(Counter(n for *_, n, _ in branches).items())),
            "long_splits": [p[:4] for p in branches if p[3]>=3],
            "same_next_options": sum(identical for *_, identical in branches),
            "type_assignments": str(assignments),
            "prefixes": dict(pre), "suffixes": post, "reached": {v: float(p) for v,p in mass.items()},
        }


def read_graph(file):
    raw = json.loads(file.read_text())
    if raw["schema"] != 1:
        raise ValueError(f"Unsupported atlas schema in {file}")
    rows, regions, edges = [], [], {}
    for section in raw["sections"]:
        for row in section["tiers"]:
            if not row:
                continue  # An empty band is not a progression step.
            rows.append([node["id"] for node in row])
            regions.append(section["section"])
            for node in row:
                edges[node["id"]] = node["to"]
    return Graph(raw["key"], rows, regions, edges).check()
