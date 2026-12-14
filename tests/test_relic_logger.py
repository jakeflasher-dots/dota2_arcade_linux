"""PYTHONPATH=src python -B -m unittest discover -s tests -p test_relic_logger.py"""
from contextlib import nullcontext, redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from arcade_linux import cli, relic_logger as logger
from arcade_linux.relic_appearances import courier_variant


def courier(model: str, image: str) -> dict:
    return {"name": model, "schinese": model, "english": model, "image_inventory": "econ/" + image,
            "visuals": {"asset_modifier": {"type": "courier", "modifier": f"models/{model}.vmdl"}}}


def choice(number: int, style: int | None = None) -> dict:
    return {"courier": number, "form": "ground", "team": "radiant", "style": style}


class RelicLoggerTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        folder = root / "addons/outworld_tavern/data/items"
        folder.mkdir(parents=True)
        self.file = folder / "relic_appearances.json"
        self.original = json.dumps({"BR001": {**choice(1), "fit": {"yaw": 40}}, "BR002": choice(2)}).encode()
        self.file.write_bytes(self.original)
        config = {"relics": [{"id": uid, "relicUid": uid, "bossUid": uid} for uid in ("BR001", "BR002")]}
        (folder / "boss_relics.json").write_text(json.dumps(config))
        entries = {"1": courier("a", "a"), "2": courier("b", "b"), "3": courier("c", "c"),
                   "4": courier("a", "c"), "5": courier("c", "b"), "6": courier("missing", "a")}
        entries["1"]["visuals"]["styles"] = {"1": {"skin": "2", "image_inventory": "econ/c"}}
        resources = {f"models/{n}.vmdl_c" for n in "abc"} | {f"panorama/images/econ/{n}_png.vtex_c" for n in "abc"}
        self.backup = root / ".cache/relic-appearance-undo.json"
        self.enterContext(patch.multiple(logger, REPO_ROOT=root, CACHE_DIR=root / ".cache",
                                         locate_native_game_dir=lambda _: root, open_vpk=lambda _: resources,
                                         _index=lambda *_: entries, AddonLock=lambda _: nullcontext()))
        self.build = self.enterContext(patch.object(logger, "build_custom_addon"))
        self.launch = self.enterContext(patch.object(cli, "serve_demo_logger_session"))
        self.addCleanup(self.launch.assert_not_called)

    def invoke(self, *args: str, reject: bool = False) -> str:
        stream = StringIO()
        with redirect_stdout(stream), redirect_stderr(stream):
            if reject:
                with self.assertRaises(SystemExit) as error:
                    cli.main(["demo-logger", "-m", "relic", *args])
                self.assertEqual(error.exception.code, 2)
            else:
                self.assertEqual(cli.main(["demo-logger", "-m", "relic", *args]), 0)
        return stream.getvalue()

    def test_preview_set_and_one_step_undo(self):
        args = ("--set", "BR001", "--courier", "3", "--no-build")
        self.assertIn("models/c.vmdl", self.invoke(*args, "--dry-run"))
        self.assertEqual(self.file.read_bytes(), self.original)
        self.assertFalse(self.backup.exists())
        self.invoke(*args)
        self.assertEqual(json.loads(self.file.read_bytes())["BR001"], choice(3))
        self.invoke("--undo", "BR002", "--no-build", reject=True)
        self.invoke("--undo", "BR001", "--no-build")
        self.assertEqual(self.file.read_bytes(), self.original)
        self.assertFalse(self.backup.exists())
        self.build.assert_not_called()

    def test_conflicts_missing_resources_and_stale_undo(self):
        for uid, number in (("BR001", "2"), ("BR002", "4"), ("BR001", "5"), ("BR001", "6")):
            self.invoke("--set", uid, "--courier", number, reject=True)
            self.assertEqual(self.file.read_bytes(), self.original)
        self.invoke("--set", "BR001", "--courier", "3", "--no-build")
        changed = self.file.read_bytes() + b"\n"
        self.file.write_bytes(changed)
        self.invoke("--undo", "BR001", reject=True)
        self.assertEqual(self.file.read_bytes(), changed)
        self.build.assert_not_called()

    def test_batch_and_mixed_hero_data(self):
        batch = self.file.with_suffix(".jsonl")
        swap = [json.dumps({"relicUid": uid, **choice(n)}) for uid, n in (("BR001", 2), ("BR002", 1))]
        for bad in (swap[0], '{"hero":"CM003"}', '{"relicUid":"BR001","relicUid":"BR002"}'):
            batch.write_text("\n".join(swap + [bad]))
            self.invoke("--batch", str(batch), reject=True)
            self.assertEqual(self.file.read_bytes(), self.original)
        batch.write_text("\n".join(swap))
        self.invoke("--batch", str(batch))
        self.build.assert_called_once_with("outworld_tavern", compile_maps=False)
        self.invoke("--undo", "BR002", "--no-build")
        self.assertEqual(self.file.read_bytes(), self.original)
        self.invoke("--show", "BR001", "--output", str(batch), reject=True)
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            cli.main(["demo-logger", "-m", "auto", "-o", str(batch), "--set", "BR001"])

    def test_failed_build_restores_only_if_current(self):
        self.build.side_effect = RuntimeError("failed")
        self.invoke("--set", "BR001", "--courier", "3", reject=True)
        self.assertEqual(self.file.read_bytes(), self.original)

        def compete(*args, **kwargs):
            self.file.write_bytes(self.original + b"\n")
            raise RuntimeError("failed")

        self.build.side_effect = compete
        self.invoke("--set", "BR001", "--courier", "3", reject=True)
        self.assertEqual(self.file.read_bytes(), self.original + b"\n")
        self.assertEqual(len(list(self.backup.parent.glob("relic-appearance-recovery-*.json"))), 2)

    def test_style_team_and_fit(self):
        self.invoke("--set", "BR001", "--courier", "1", "--style", "1", "--no-build")
        self.assertEqual(json.loads(self.file.read_bytes())["BR001"]["fit"], {"yaw": 40})
        spec = courier("base", "a")
        spec["visuals"]["asset_modifier"]["style"] = "0"
        spec["visuals"]["styles"] = {"0": {"skin": "2", "image_inventory": "econ/c"}, "1": {}}
        spec["visuals"]["asset_modifier__dup1"] = {
            "type": "courier", "style": "1", "asset": "dire", "modifier": "models/other.vmdl"}
        art = courier_variant(spec, choice(1))
        self.assertEqual(art["prop"]["skin"], 2)
        self.assertIn("/econ/c_png.vtex", art["uri"])
        with self.assertRaises(ValueError):
            courier_variant(spec, choice(1, 1))
        self.assertEqual(courier_variant(spec, {**choice(1, 1), "team": "dire"})["prop"]["model"], "models/other.vmdl")
        self.assertIn("BR001", self.invoke("--search", "4"))
        self.build.assert_not_called()
