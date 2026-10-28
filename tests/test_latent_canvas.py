import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("latent_canvas", Path(__file__).parents[1] / "latent_canvas.py")
canvas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(canvas)


class LatentCanvasTests(unittest.TestCase):
    def test_resolution_matches_selector_scale(self):
        self.assertEqual(canvas.canvas_resolution("1:1 (Square)", 1), (1024, 1024))
        self.assertEqual(canvas.canvas_resolution("3:4 (Portrait Standard)", 1), (888, 1184))

    def test_swapping_ratio_swaps_dimensions_at_all_multiples(self):
        for multiple in (8, 16, 32, 64):
            for mp in (0.25, 1, 1.5, 4, 16):
                portrait = canvas.canvas_resolution("9:16 (Portrait Widescreen)", mp, multiple)
                landscape = canvas.canvas_resolution("16:9 (Widescreen)", mp, multiple)
                self.assertEqual(portrait, landscape[::-1])
                self.assertTrue(all(side % multiple == 0 for side in portrait))

    def test_custom_size_ignores_megapixels_and_rounds_consistently(self):
        self.assertEqual(canvas.canvas_resolution("Custom", 16, 16, 1000, 1200), (1008, 1200))

    def test_every_preset_has_reverse_orientation_and_valid_dimensions(self):
        ratios = set(ratio for ratio in canvas.RATIOS.values() if ratio)
        self.assertGreaterEqual(len(ratios), 25)
        for name, ratio in canvas.RATIOS.items():
            if ratio is None:
                continue
            self.assertIn(ratio[::-1], ratios)
            for megapixels in (0.0625, 1, 16):
                width, height = canvas.canvas_resolution(name, megapixels)
                self.assertTrue(64 <= width <= 8192 and 64 <= height <= 8192)

    def test_manual_controls_are_widgets_in_required_schema(self):
        schema = canvas.LatentCanvas.INPUT_TYPES()
        for name in ("megapixels", "custom_width", "custom_height", "manual_size"):
            self.assertIn(name, schema["required"])
            self.assertFalse(schema["required"][name][1].get("forceInput", False))

    def test_invalid_api_values_fail_before_allocating(self):
        for ratio, mp, multiple, width in [
            ("invalid", 1, 8, 1024), ("1:1 (Square)", float("nan"), 8, 1024),
            ("1:1 (Square)", -1, 8, 1024), ("1:1 (Square)", 1, 3, 1024),
            ("Custom", 1, 8, 9000),
        ]:
            with self.subTest(ratio=ratio, mp=mp, multiple=multiple, width=width):
                with self.assertRaises(ValueError):
                    canvas.canvas_resolution(ratio, mp, multiple, width, 1024)

    def test_generated_latent_matches_standard_empty_latent_contract(self):
        import torch
        comfy = types.ModuleType("comfy")
        mm = types.ModuleType("comfy.model_management")
        mm.intermediate_device = lambda: torch.device("cpu")
        mm.intermediate_dtype = lambda: torch.float32
        comfy.model_management = mm
        with patch.dict(sys.modules, {"comfy": comfy, "comfy.model_management": mm}):
            result = canvas.LatentCanvas().generate("3:4 (Portrait Standard)", 1, 2)
            manual = canvas.LatentCanvas().generate("1:1 (Square)", 1, 1,
                                                    custom_width=512, custom_height=768, manual_size=True)
        latent, width, height = result["result"]
        self.assertEqual((width, height), (888, 1184))
        self.assertEqual(tuple(latent["samples"].shape), (2, 4, 148, 111))
        self.assertEqual(torch.count_nonzero(latent["samples"]).item(), 0)
        self.assertEqual(latent["downscale_ratio_spacial"], 8)
        self.assertEqual(result["ui"]["yp_latent_resolution"][0],
                         {"width": 888, "height": 1184, "batch": 2, "aspect_ratio": "3:4 (Portrait Standard)"})
        self.assertEqual(manual["result"][1:], (512, 768))


if __name__ == "__main__":
    unittest.main()
