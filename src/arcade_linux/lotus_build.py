"""Lotus host selection, build products and the handoff to both Dota installations."""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import tempfile
import tomllib

from .steam_locator import extract_addoninfo_maps, locate_native_game_dir, parse_vdf_kv_pairs

CARAVAN = "lotus_caravan"
SANDBOX = "lotus_sandbox"
BATTLEFIELDS = "lotus_battlefields"
HOSTS = (CARAVAN, SANDBOX)
COMMON = "common"

# These are the only private VScript modules. All other authored and generated
# modules must be usable without either host's files in a cold worktree.
_PRIVATE = {
    CARAVAN: ("journey/", "environment", "scenery_generated", "shared/route_generated", "core/reforge_stage"),
    SANDBOX: ("practice/",),
}
_CARAVAN_HUD = {"encounter/" + name for name in ("campaign", "events", "preview", "reforge", "reforge_camera", "route_terms")}
_SANDBOX_HUD = {"training/" + name for name in ("actions", "drawer", "lair", "stats", "practice", "loadout")}


def resolve_host(addon: Path, requested: str | None) -> str:
    text = (addon / "game/addoninfo.txt").read_text()
    default = parse_vdf_kv_pairs(text).get("defaultmap")
    if tuple(extract_addoninfo_maps(text)) != HOSTS or default != CARAVAN:
        raise ValueError(f"{addon}/game/addoninfo.txt must declare {' '.join(HOSTS)}, with {CARAVAN} first and default")
    host = default if requested is None else requested
    if host not in HOSTS:
        raise ValueError(f"Unknown playable Lotus map {host!r}. Choose {' or '.join(HOSTS)}.")
    return host


def owner(path: Path) -> str:
    """Classify a path relative to the addon, identically in source and installed trees."""
    rel = path.as_posix()
    if rel.startswith(("src/vscripts/", "game/scripts/vscripts/")):
        name = rel.split("vscripts/", 1)[1].rsplit(".", 1)[0]
        for host, modules in _PRIVATE.items():
            if any(name.startswith(m) if m.endswith("/") else name == m for m in modules):
                return host
    if rel.startswith(("content/maps/", "game/maps/")):
        name = path.parts[2].split(".", 1)[0]
        if name in HOSTS:
            return name
    if rel.startswith(("content/panorama/", "game/panorama/", "src/panorama/")):
        if path.stem in HOSTS:
            return path.stem
        if path.name in ("campaign.css", "campaign.vcss_c"):
            return CARAVAN
        if path.name in ("sandbox.css", "sandbox.vcss_c"):
            return SANDBOX
        name = rel.split("panorama/", 1)[1].split(".", 1)[0]
        if name in _CARAVAN_HUD or name == "generated/events":
            return CARAVAN
        if name in _SANDBOX_HUD:
            return SANDBOX
    if rel.startswith(("data/topology/", "tools/", "content/materials/ot_sanctuary/", "game/materials/ot_sanctuary/")):
        return CARAVAN
    if rel in ("data/encounters/visits.toml", "data/units/courier_previews.json", "scripts/lotus/events.py",
               "data/route.toml", "data/infernal.toml", "data/astral.toml", "data/abyss.toml"):
        return CARAVAN
    if path.parent == Path("scripts") and path.name not in (
        "campaign.py", "codegen_common.py", "build_route.py", "gen_lotus_kv.py", "patch_unit_hitboxes.py", "surfaces.py"
    ):
        return CARAVAN
    if rel == "scripts/lotus/sandbox.py":
        return SANDBOX
    return COMMON


def active(path: Path, hosts: tuple[str, ...]) -> bool:
    scope = owner(path)
    return scope == COMMON or scope in hosts


def _files(directory: Path):
    for base, dirs, names in os.walk(directory):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", "node_modules", ".cache")]
        for name in names:
            yield Path(base) / name


def _stamp(path: Path) -> str:
    stat = path.stat()
    return f"{stat.st_size}/{stat.st_mtime_ns}"


def _digest(records: dict[str, str]) -> str:
    return hashlib.sha256(json.dumps(records, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def gameplay_revision(addon: Path) -> str:
    """Content identity for the common authored game, independent of host geometry and generated products."""
    root = addon.parents[1]
    records = {}
    for folder in ("data", "scripts", "src/shared", "src/vscripts", "content/particles/lotus_ascent"):
        for path in _files(addon / folder):
            rel = path.relative_to(addon)
            if (not active(rel, ()) or path.name.endswith(("_generated.ts", ".pyc", ".md"))
                    or path.name == "display_types.ts" or rel.parent == Path("src/vscripts/units/data")
                    or rel.parts[0] == "scripts" and path.suffix not in (".py", ".cpp")
                    or rel.parts[0] == "src" and path.suffix not in (".ts", ".json")):
                continue
            # Only the rival's identity/fit and saved player costumes affect the common game.
            if rel.as_posix() == "data/units/roster.json":
                value = json.loads(path.read_text())["H"]["hero"]
            elif rel.as_posix() == "data/figures.toml":
                value = json.dumps(tomllib.loads(path.read_text())["H"], sort_keys=True)
            elif rel.as_posix() == "data/units/appearances.json":
                value = json.dumps({k: v for k, v in json.loads(path.read_text()).items()
                                    if k in ("H", "P") or k.startswith("CM")}, sort_keys=True)
            else:
                value = hashlib.sha256(path.read_bytes()).hexdigest()
            records[rel.as_posix()] = value
    for p in (root / "package.json", root / "pnpm-lock.yaml", Path(__file__), Path(__file__).with_name("lotus_appearance.py"),
              Path(__file__).with_name("vpk_loadout_lib.py"), addon / "game/scripts/vscripts/modifier_lotus_traveler.lua"):
        records[p.relative_to(root).as_posix()] = hashlib.sha256(p.read_bytes()).hexdigest()
    records["Dota resources"] = _stamp(locate_native_game_dir() / "dota/pak01_dir.vpk")
    return _digest(records)


@contextmanager
def project(config: Path, hosts: tuple[str, ...]):
    if hosts == HOSTS:
        yield config
        return
    data = json.loads(config.read_text())
    excluded = data.setdefault("exclude", [])
    for host in HOSTS:
        if host not in hosts:
            excluded.extend(m + ("**/*.ts" if m.endswith("/") else ".ts") for m in _PRIVATE[host])
    # TSTL reads paths relative to its project file, including the authored Lua allowlist.
    with tempfile.NamedTemporaryFile("w", dir=config.parent, prefix=".lotus-", suffix=".json") as stream:
        json.dump(data, stream)
        stream.flush()
        yield Path(stream.name)


class LotusBuild:
    def __init__(self, addon: Path, target: str | None, tools):
        host = resolve_host(addon, target)
        self.addon = addon
        self.hosts = (host,) if target else HOSTS
        self.maps = (*self.hosts, BATTLEFIELDS)
        self.cache = addon.parents[1] / ".cache/lotus_ascent"
        self.ready = self.cache / "ready.json"
        self.tools = tools
        self.installs = {root / "game/dota_addons" / addon.name for root in (tools.dota_root, tools.root)}
        self.status = json.loads(self.ready.read_text()) if self.ready.is_file() else {}

    def includes(self, rel: Path) -> bool:
        return active(rel, self.hosts)

    def inputs(self, roots: list[Path]) -> list[Path]:
        return [p for directory in roots for p in _files(directory) if self.includes(p.relative_to(self.addon))]

    def compiler_stamps(self, inputs: list[Path], outputs: list[Path]) -> dict[str, dict[str, str]]:
        """A successful full build also populates the two single-host caches."""
        from .workshop import _stat_stamp

        def grouped(paths: list[Path]):
            groups = {scope: [] for scope in (COMMON, *self.hosts)}
            for path in paths:
                scope = owner(path.relative_to(self.addon)) if path.is_relative_to(self.addon) else COMMON
                groups[scope].append(path)
            return {scope: _stat_stamp(values) for scope, values in groups.items()}

        sources = grouped(inputs)
        products = grouped(outputs)
        return {scope: {"common": sources[COMMON], "source": sources[scope], "products": products[scope]}
                for scope in (COMMON, *self.hosts)}

    def _publish(self):
        self.cache.mkdir(parents=True, exist_ok=True)
        tmp = self.ready.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.status, sort_keys=True, indent=2) + "\n")
        os.replace(tmp, self.ready)

    def begin(self) -> None:
        # Stage-specific compiler caches are never authority to launch. Any
        # interruption invalidates the selected host, before even codegen runs.
        for host in self.hosts:
            self.status.pop(host, None)
        self._publish()
        # Retire only former generated map outputs. Art and sound use stable
        # lotus_training paths outside maps/ and remain shared dependencies.
        old = "lotus_training"
        (self.cache / f"{old}.sha256").unlink(missing_ok=True)
        for folder, suffix, exts in (("content", "vmap", ("vtex", "tga")), ("game", "vpk", ("vtex_c",))):
            maps = self.addon / folder / "maps"
            (maps / f"{old}.{suffix}").unlink(missing_ok=True)
            for tex in ("fog_opacity_map", "fog_flow_map", "water_flow_map"):
                for ext in exts:
                    (maps / old / f"{tex}.{ext}").unlink(missing_ok=True)

    def _sources(self) -> dict[str, str]:
        root = self.addon.parents[1]
        records = {scope: {} for scope in (COMMON, *self.hosts)}
        for path in self.inputs([self.addon / name for name in ("src", "scripts", "tools", "data", "content")]):
            rel = path.relative_to(self.addon)
            # Balance notes live beside the catalogs. Editing documentation
            # does not change compiled gameplay or invalidate either host.
            if path.suffix == ".md":
                continue
            if rel.parts[0] in ("scripts", "tools") and path.suffix not in (".py", ".cpp"):
                continue
            if rel.parts[:2] == ("content", "maps") and rel.parts[2].split(".", 1)[0] not in self.maps:
                continue
            if path.name.startswith(".lotus-") or path.name.endswith(".kv2.vmap"):
                continue
            scope = owner(rel)
            if rel.as_posix() in ("data/units/roster.json", "data/units/appearances.json", "data/figures.toml"):
                # The shared subset is already covered by gameplay_revision.
                if CARAVAN not in self.hosts:
                    continue
                scope = CARAVAN
            records[scope][rel.as_posix()] = _stamp(path)
        # Reuse the map generator's declared list instead of a second terrain catalog.
        deps = json.loads((self.cache / "battlefield-inputs.json").read_text())
        for name in deps:
            records[COMMON][name] = _stamp(root / name)
        for name in (self.addon / "data/stamina/neutral_resources.txt").read_text().splitlines():
            records[COMMON][f"model_viewer/{name}"] = _stamp(self.addon / "model_viewer/game" / name)
        for path in [Path(__file__).with_name("workshop.py"), *(Path(__file__).parent / "mapgen").glob("*.py"),
                     self.addon / "docs/commander-abilities.html", self.addon / "docs/hero-abilities.html",
                     self.tools.win64 / "resourcecompiler.exe"]:
            records[COMMON][str(path)] = _stamp(path)
        return {key: _digest(value) for key, value in records.items()}

    def _products(self) -> dict[str, dict[str, str]]:
        from .workshop import _is_transient_addon_path

        products = {scope: {} for scope in (COMMON, *self.hosts)}
        for path in _files(self.addon / "game"):
            rel = path.relative_to(self.addon / "game")
            if _is_transient_addon_path(rel.parts):
                continue
            scope = owner(Path("game") / rel)
            if scope in products:
                products[scope][rel.as_posix()] = _stamp(path)
        return products

    def _required(self):
        yield from ("addoninfo.txt", "resource/addon_english.txt", "scripts/npc/npc_units_custom.txt",
                    "scripts/npc/units/npc_stamina.kv", "scripts/npc/units/npc_abilities_stamina.kv",
                    "scripts/npc/units/npc_units_roster.kv",
                    "scripts/npc/npc_abilities_custom.txt", "scripts/npc/npc_items_custom.txt", "scripts/shops.txt",
                    "scripts/vscripts/modifier_lotus_traveler.lua", "scripts/vscripts/lualib_bundle.lua",
                    "scripts/vscripts/units/data/roster_specs.lua", "scripts/vscripts/addon_game_mode.lua",
                    "scripts/vscripts/addon_game_mode_client.lua", "scripts/vscripts/shared/hosts_generated.lua")
        for stem in self.maps:
            yield f"maps/{stem}.vpk"
            for name in ("fog_flow_map", "fog_opacity_map", "water_flow_map"):
                yield f"maps/{stem}/{name}.vtex_c"
        for stem in ("lotus", "commander_select", *self.hosts):
            yield f"panorama/layout/custom_game/{stem}.vxml_c"
            yield f"panorama/scripts/custom_game/{stem}.vjs_c"
        for host in self.hosts:
            yield "scripts/vscripts/" + ("journey/caravan.lua" if host == CARAVAN else "practice/sandbox.lua")
        for path in self.inputs([self.addon / "src/vscripts"]):
            if path.suffix == ".ts" and not path.name.endswith(".d.ts"):
                yield "scripts/vscripts/" + path.relative_to(self.addon / "src/vscripts").with_suffix(".lua").as_posix()
        for path in self.inputs([self.addon / "content"]):
            rel = path.relative_to(self.addon / "content")
            if rel.parts[0] == "panorama":
                if path.suffix in (".css", ".js", ".xml"):
                    yield rel.with_suffix(".v" + path.suffix[1:] + "_c").as_posix()
            elif rel.parts[0] != "maps" and path.suffix in (".vmdl", ".vmat", ".vtex", ".vpcf", ".vsndevts"):
                yield rel.as_posix() + "_c"
        yield from (self.addon / "data/stamina/neutral_resources.txt").read_text().splitlines()
        manifest = self.addon / "game/particles/units/.ot_econ_pfx_manifest.json"
        for path in json.loads(manifest.read_text())["files"]:
            yield f"particles/{path}"

    def _staged(self, products: dict[str, dict[str, str]]) -> None:
        for directory in {p.resolve() for p in self.installs}:
            for files in products.values():
                for rel, expected in files.items():
                    path = directory / rel
                    if not path.is_file() or _stamp(path) != expected:
                        raise ValueError(f"Lotus staging incomplete or mismatched: {path}")

    def finish(self, *, options: dict) -> None:
        revision = gameplay_revision(self.addon)
        generated = self.addon / "src/vscripts/shared/hosts_generated.ts"
        if f'GAMEPLAY_REVISION = "{revision}"' not in generated.read_text():
            raise ValueError("Lotus shared inputs changed during compilation. Run the build again.")
        sources = self._sources()
        products = self._products()
        for name in self._required():
            scope = owner(Path("game") / name)
            if name not in products[scope] or products[scope][name].startswith("0/"):
                raise ValueError(f"Missing Lotus build product: game/{name}")
        self._staged(products)
        for scope in (COMMON, *self.hosts):
            # Keep each host pinned to the shared HUD, art and compiler inputs
            # that produced its private modules, even after rebuilding its peer.
            self.status[scope] = dict(revision=revision, common_sources=sources[COMMON], sources=sources[scope],
                                      products=products[scope], options=options)
        self._publish()

    def stage_ready(self, *, tools_dir: Path | None, sync: bool = True) -> None:
        from .workshop import sync_repo_addon

        host, = self.hosts
        command = f"./arcade build lotus_ascent --map {host}"
        if not self.status.get(host) or not self.status.get(COMMON):
            raise ValueError(f"{host} has no completed build. Run {command}")
        revision = gameplay_revision(self.addon)
        sources = self._sources()
        products = self._products()
        for scope in (COMMON, host):
            previous = self.status[scope]
            if (previous["revision"] != revision or previous.get("common_sources") != sources[COMMON]
                    or previous["sources"] != sources[scope]):
                raise ValueError(f"Changed {scope} inputs for {host}. Run {command}")
            for name, stamp in previous["products"].items():
                if products[scope].get(name) != stamp:
                    raise ValueError(f"Missing or changed Lotus output game/{name}. Run {command}")
            if products[scope] != previous["products"]:
                raise ValueError(f"Unpublished {scope} output for {host}. Run {command}")
        if sync:
            sync_repo_addon(self.addon.name, tools_dir=tools_dir)
        self._staged(products)
