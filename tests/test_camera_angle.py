import ast
import json
import pathlib
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
tree = ast.parse((ROOT / "__init__.py").read_text(encoding="utf-8"))
node_class = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "CameraAngle")
namespace = {"CATEGORY": "YP Utils"}
exec(compile(ast.Module(body=[node_class], type_ignores=[]), "CameraAngle", "exec"), namespace)
CameraAngle = namespace["CameraAngle"]


class CameraAngleTests(unittest.TestCase):
    def build(self, **overrides):
        args = dict(enabled="on", text_style="prompt", x_pos=0, y_pos=0,
                    strength=1, shot_type="none", tilt="none", custom_text="", camera_mode="orbit")
        args.update(overrides)
        return CameraAngle().build(**args)[0]

    def test_subject_relative_sides_and_rear(self):
        for angle, view in [(0, "front view"), (45, "three-quarter front view from the left"),
                            (90, "profile view from the left"), (-90, "profile view from the right"),
                            (135, "three-quarter rear view from the left"), (180, "back view")]:
            self.assertTrue(self.build(azimuth=angle).startswith(view))

    def test_distance_and_explicit_shot(self):
        self.assertIn("close-up", self.build(distance=.15, shot_type="auto"))
        self.assertIn("wide shot", self.build(distance=1, shot_type="auto"))
        self.assertEqual(self.build(distance=.15), self.build(distance=1))
        self.assertEqual(self.build(distance=1), "front view, eye level")
        self.assertNotIn("close-up", self.build(distance=.15, shot_type="full body"))
        self.assertIn("full body", self.build(distance=.15, shot_type="full body"))

    def test_elevation_disabled_and_single_mode(self):
        self.assertIn("bird's-eye view", self.build(elevation=90))
        self.assertIn("worm's-eye view", self.build(elevation=-90))
        self.assertEqual(self.build(enabled="off"), "")
        self.assertEqual(CameraAngle().build("on", "natural", 1, "none", "none", ""),
                         ("seen from the front, eye level",))
        self.assertNotIn("camera_mode", CameraAngle.INPUT_TYPES()["optional"])
        self.assertNotIn("x_pos", CameraAngle.INPUT_TYPES()["required"])
        self.assertNotIn("y_pos", CameraAngle.INPUT_TYPES()["required"])
        self.assertEqual(CameraAngle.INPUT_TYPES()["required"]["shot_type"][0][0], "auto")

    def test_viewpoint_without_scene_participants(self):
        for angle in [-180, -90, -45, 0, 45, 90, 180]:
            for style in ["natural", "prompt"]:
                text = self.build(azimuth=angle, text_style=style)
                if style == "natural":
                    self.assertTrue(text.startswith("seen "))
                for word in ["camera", "viewer", "spectator", "subject", "person"]:
                    self.assertNotIn(word, text)

    def test_independent_viewpoint_plan_and_composition(self):
        self.assertEqual(self.build(viewpoint="off"), "")
        self.assertEqual(self.build(viewpoint="off", tilt="dutch angle"), "dutch angle")
        self.assertEqual(self.build(viewpoint="off", shot_type="cowboy shot"), "cowboy shot")
        self.assertEqual(self.build(viewpoint="off", shot_type="cowboy shot", tilt="dutch angle"),
                         "cowboy shot, dutch angle")
        self.assertEqual(self.build(tilt="dutch angle"), "front view, eye level, dutch angle")

    def test_deduplication_preserves_weighted_custom_text(self):
        self.assertEqual(self.build(viewpoint="off", shot_type="full body", tilt="dutch angle",
                                   custom_text="full body, DUTCH ANGLE, (soft light, warm colors:1.2)"),
                         "full body, dutch angle, (soft light, warm colors:1.2)")
        for shot in CameraAngle.INPUT_TYPES()["required"]["shot_type"][0]:
            for composition in CameraAngle.INPUT_TYPES()["required"]["tilt"][0]:
                text = self.build(shot_type=shot, tilt=composition)
                clauses = [x.strip().lower() for x in text.split(",")]
                self.assertEqual(len(clauses), len(set(clauses)))

    def test_frontend_backend_agree(self):
        # Exercise the actual JS preview against Python across all directions,
        # height/plan boundaries, explicit overrides and text styles.
        cases = []
        for angle in [-180, -135, -90, -45, 0, 22, 23, 45, 90, 135, 180]:
            for height in [-90, -75, -35, -10, 0, 10, 35, 75, 90]:
                for distance in [.15, .3, .45, .6, .8, 1]:
                    for style in ["prompt", "natural"]:
                        for shot in ["none", "auto"]:
                            cases.append(dict(azimuth=angle, elevation=height, distance=distance,
                                              text_style=style, strength=1.25, custom_text="cinematic",
                                              tilt="dutch angle", shot_type=shot))
        cases.append(dict(shot_type="full body", distance=.15, text_style="prompt"))
        for custom in ["full body, dutch angle", ",, full body,,,", "(soft light, warm colors:1.2)", "(unclosed, text"]:
            cases.append(dict(shot_type="full body", tilt="dutch angle", custom_text=custom, text_style="prompt"))
        for shot in ["none", "auto", "cowboy shot"]:
            for tilt in ["none", "dutch angle", "rule of thirds"]:
                cases.append(dict(viewpoint="off", shot_type=shot, tilt=tilt, text_style="prompt"))
        for tilt in CameraAngle.INPUT_TYPES()["required"]["tilt"][0]:
            for style in ["natural", "prompt"]:
                for mode in ["orbit", "legacy"]:
                    cases.append(dict(tilt=tilt, text_style=style, camera_mode=mode))
        script = r'''
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('web/camera_angle.js', 'utf8');
const context = {}; vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('function getWidget'),
    source.indexOf('function setEnabledAppearance')), context);
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(cases.map(values => context.buildText({widgets:
    Object.entries({camera_mode:'orbit', ...values}).map(([name,value])=>({name,value}))}))));
'''
        result = subprocess.run(["node", "-e", script], cwd=ROOT, input=json.dumps(cases),
                                text=True, capture_output=True, check=True)
        self.assertEqual(json.loads(result.stdout), [self.build(**c) for c in cases])


if __name__ == "__main__":
    unittest.main()
