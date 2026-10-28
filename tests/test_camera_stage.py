import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

import numpy as np

spec = importlib.util.spec_from_file_location("camera_stage", Path(__file__).resolve().parents[1] / "camera_stage.py")
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)


class CameraStageTests(unittest.TestCase):
    def render(self, **kw):
        return stage.render_scene(width=128, height=160, **kw)

    def test_depth_and_mask_contract_all_poses(self):
        for pose in ("standing", "seated", "kneeling"):
            for azimuth, elevation in ((0, 0), (90, 35), (180, -30), (-45, 85)):
                depth, preview, mask = self.render(pose=pose, azimuth=azimuth, elevation=elevation)
                self.assertEqual(depth.shape, (160, 128, 3))
                self.assertEqual(mask.shape, (160, 128))
                for array in (depth, preview, mask):
                    self.assertEqual(array.dtype, np.float32)
                    self.assertTrue(np.isfinite(array).all())
                    self.assertGreaterEqual(array.min(), 0)
                    self.assertLessEqual(array.max(), 1)
                self.assertGreater(mask.sum(), 100)
                self.assertTrue((depth[mask == 0] == 0).all())

    def test_position_zoom_and_negative_space(self):
        _, _, base = self.render()
        _, _, moved = self.render(subject_x=.3, subject_y=.2)
        by, bx = np.where(base); my, mx = np.where(moved)
        self.assertGreater(mx.mean(), bx.mean() + 10)
        self.assertLess(my.mean(), by.mean() - 10)
        _, _, small = self.render(framing="wide shot")
        _, _, big = self.render(zoom=1.15)
        self.assertLess(small.sum(), base.sum() * .5)
        self.assertGreater(big.sum(), base.sum())

    def test_subject_rotation_relative_to_view(self):
        depth, _, _ = self.render(azimuth=60)
        rotated, _, _ = self.render(subject_rotation=-60)
        np.testing.assert_allclose(depth, rotated, atol=1e-5)
        back, _, _ = self.render(azimuth=180)
        front, _, _ = self.render()
        self.assertGreater(np.abs(back-front).sum(), 1)

    def test_floor_and_roll(self):
        depth, _, mask = self.render(floor="on", elevation=20)
        self.assertGreater((depth[..., 0][mask == 0] > 0).sum(), 100)
        a, _, _ = self.render()
        b, _, _ = self.render(roll=25)
        self.assertGreater(np.abs(a-b).sum(), 100)

    def test_validation(self):
        with self.assertRaises(ValueError): stage.settings({"azimuth": float("nan")})
        with self.assertRaises(ValueError): stage.settings({"pose": "invalid"})
        self.assertEqual(stage.settings({"width": 99999})["width"], 2048)

    def test_apply_wiring_and_disabled(self):
        positive, negative, model, vae, depth = object(), object(), object(), object(), object()
        calls = []
        class Loader:
            @classmethod
            def execute(cls, **kw):
                calls.append(kw); return types.SimpleNamespace(args=["loaded"])
        class Remap:
            def remap(self, net, host, **kw):
                self_test.assertIs(host, model)
                self_test.assertEqual(net, "loaded")
                return ("remapped",)
        class Apply:
            @classmethod
            def execute(cls, **kw):
                calls.append(kw); return types.SimpleNamespace(args=[positive, negative])
        self_test = self
        registry = dict(zip(("ACN_ControlNetLoaderAdvanced", "AnimaVACEControlNetRemap", "ACN_AdvancedControlNetApply_v2"), (Loader, Remap, Apply)))
        args = dict(model=model, positive=positive, negative=negative, vae=vae, depth=depth,
                    controlnet="test", strength=.8, start_percent=0, end_percent=.85)
        with patch.dict(sys.modules, {"nodes": types.SimpleNamespace(NODE_CLASS_MAPPINGS=registry)}):
            self.assertEqual(stage.ApplyCameraStage().apply(**args), (positive, negative))
        self.assertEqual(calls[-1]["control_net"], "remapped")
        self.assertIs(calls[-1]["image"], depth)
        self.assertIs(calls[-1]["vae_optional"], vae)
        self.assertEqual(calls[-1]["strength"], .5)
        self.assertEqual(calls[-1]["end_percent"], .65)
        with patch.dict(sys.modules, {"nodes": types.SimpleNamespace(NODE_CLASS_MAPPINGS=registry)}):
            stage.ApplyCameraStage().apply(**args, control_mode="direct")
        self.assertEqual(calls[-1]["strength"], .8)
        self.assertEqual(calls[-1]["end_percent"], .85)
        self.assertEqual(stage.ApplyCameraStage().apply(**{**args, "strength": 0}), (positive, negative))


if __name__ == "__main__":
    unittest.main()
