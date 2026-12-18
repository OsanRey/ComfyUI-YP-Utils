import json
import shutil
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import moss_style as m


class MossTests(unittest.TestCase):
    def setUp(self):
        self.catalog = m.load_catalog()
        self.node = m.MOSSStyleBuilder()
        self.cfg = dict(m.EMPTY, items=[m.snapshot(self.catalog["components"]["hatch.cross"])])

    def test_all_presets(self):
        self.assertEqual(self.catalog["errors"], [])
        self.assertGreaterEqual(len(self.catalog["components"]), 200)
        self.assertEqual(set(self.catalog["families"]), {p["family"] for p in self.catalog["presets"].values()})
        for p in self.catalog["presets"].values():
            items = [m.snapshot(self.catalog["components"][i]) for i in p["items"]]
            self.assertFalse(m.conflicts(items, self.catalog["components"]))
            self.assertFalse(any(i["id"].startswith("frame.") for i in items))
            for mode in ("Теги", "Описание"):
                style, full, warnings = m.compose(dict(m.EMPTY, items=items), format=mode)
                self.assertEqual(style, full)
                self.assertTrue(style)
                self.assertFalse(warnings)
                self.assertEqual(style.endswith("."), mode == "Описание")

    def test_text(self):
        base = 'один, один,\r\n"雨" (красный:1.2), '
        self.assertEqual(m.compose(self.cfg, base)[1], base + "cross-hatching")
        self.assertEqual(m.compose(self.cfg, base, False), ("", base, []))
        self.assertEqual(m.compose(m.EMPTY, base), ("", base, []))
        self.assertEqual(m.compose(self.cfg, format="Описание")[0],
                         "Shadows are rendered with intersecting ink strokes and cross-hatching.")
        self.cfg["items"].append(dict(self.cfg["items"][0], id="hatch.old", tags=[" CROSS-HATCHING "]))
        self.cfg["extra"] = "x, x,\n {a|b}"
        self.assertEqual(m.compose(self.cfg)[0], "cross-hatching, x, x,\n {a|b}")

    def test_layout(self):
        for base in [' {"summary":{"caption":"雨"},"items":[]} ', '[{"x":1}]']:
            style, full, warnings = m.compose(self.cfg, base)
            self.assertTrue(style and warnings)
            self.assertEqual(full, base)
        self.assertEqual(m.compose(self.cfg, "{a|b}")[1], "{a|b}, cross-hatching")

    def test_api_snapshot(self):
        path = Path(__file__).parents[1] / "examples/MOSS_Style_Builder_API.json"
        inputs = json.loads(path.read_text("utf8"))["1"]["inputs"]
        result = self.node.build(**inputs)
        with patch.object(m, "load_catalog", side_effect=AssertionError):
            self.assertEqual(result, self.node.build(**inputs))
        self.assertEqual(result["ui"]["full"][0], result["result"][1])
        self.assertEqual(result["ui"]["style"][0], result["result"][0])
        for raw in ["{", "null", '{"version":2}', '{"version":1}']:
            self.assertIsInstance(self.node.VALIDATE_INPUTS(raw), str)

    def test_user_library(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "test.json"
            def change(action, **kw):
                return m.library(path, dict(action=action, revision=m.library(path)["revision"], **kw))
            config = json.loads(json.dumps(self.cfg))
            created = change("create", name="Мой", config=config)
            id = created["entries"][0]["id"]
            self.assertEqual(created, m.library(path))
            change("rename", id=id, name="Test")
            change("update", id=id, config=m.EMPTY)
            before = path.read_bytes()
            for data in [dict(name="test", config=config), dict(name="x", config=config, path="../file"),
                         dict(name="x", config={"version":2})]:
                with self.assertRaises(ValueError):
                    change("create", **data)
            with self.assertRaises(ValueError):
                m.library(path, dict(action="delete", id=id, revision=created["revision"]))
            with patch.object(m.os, "replace", side_effect=OSError), self.assertRaises(OSError):
                change("delete", id=id)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(change("delete", id=id)["entries"], [])
            self.assertEqual(m.compose(config)[0], "cross-hatching")
            path.write_bytes(b"{")
            with self.assertRaises(ValueError):
                m.library(path, {})
            self.assertEqual(path.read_bytes(), b"{")

    def test_conflicts(self):
        items = [{"id":"color.mono"}, {"id":"color.bright"}]
        self.assertEqual(len(m.conflicts(items, self.catalog["components"])), 1)

    def test_partial_catalog(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder) / "catalog"
            shutil.copytree(m.ROOT, root)
            (root / "optics.json").write_text("{", "utf8")
            catalog = m.load_catalog(root)
            self.assertTrue(catalog["errors"])
            self.assertIn("preset.vintage", catalog["presets"])
            self.assertNotIn("preset.cinema", catalog["presets"])
            self.assertEqual((root / "optics.json").read_text("utf8"), "{")

    def test_visual_prompts(self):
        path = Path(__file__).parents[1] / "examples/MOSS_Style_AB_prompts.json"
        prompts = json.loads(path.read_text("utf8"))
        for key in ("vintage", "vintage_desc", "wash", "portrait_portrait", "still_oil", "fantasy_poly"):
            scene, _, name = key.removesuffix("_desc").rpartition("_")
            base = prompts[scene + "_plain" if scene else "plain"]
            mode = "Описание" if key.endswith("_desc") else "Теги"
            preset = self.catalog["presets"]["preset." + name]
            config = dict(m.EMPTY, items=[m.snapshot(self.catalog["components"][i]) for i in preset["items"]])
            self.assertEqual(m.compose(config, base, format=mode)[1], prompts[key])
