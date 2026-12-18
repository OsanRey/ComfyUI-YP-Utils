import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("refiner", ROOT / "prompt_refiner.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class RefinerTests(unittest.TestCase):
    def setUp(self):
        self.node = module.PromptRefiner()
        self.generate = self.enterContext(patch.object(module, "generate", return_value=(" polished ", "notes")))

    def test_example(self):
        graph = json.loads((ROOT / "examples/Prompt_Refiner.json").read_text(encoding="utf-8"))
        refiner, final, original, loader = graph["nodes"]
        self.assertEqual(loader["type"], "CLIPLoader")
        self.assertEqual(loader["widgets_values"], ["qwen3.5_9b_int8_convrot.safetensors", "stable_diffusion", "default"])
        self.assertEqual(refiner["inputs"], [{"name": "llm", "type": "CLIP", "link": 3}])
        self.assertIn([3, loader["id"], 0, refiner["id"], 0, "CLIP"], graph["links"])
        for index, monitor in enumerate([final, original]):
            self.assertIn([index+1, refiner["id"], index, monitor["id"], 0, "STRING"], graph["links"])
        args = dict(zip(self.node.INPUT_TYPES()["required"], refiner["widgets_values"], strict=True))
        self.assertEqual(self.node.refine(**args, llm="external"), ("polished", args["prompt"], "notes"))
        self.assertEqual(self.generate.call_args.kwargs["system_prompt"], module.PRESETS["Universal"])
        self.assertEqual(self.generate.call_args.kwargs["prompt"], args["prompt"])

    def test_lazy(self):
        self.assertEqual(self.node.check_lazy_status("x", True), [])
        self.assertEqual(self.node.check_lazy_status("x", True, llm=None), ["llm"])
        self.assertEqual(self.node.check_lazy_status("x", False, llm=None), [])
        self.assertEqual(self.node.check_lazy_status(" ", True, llm=None), [])
        self.assertEqual(self.node.check_lazy_status("x", True, llm="loaded"), [])

    def test_bypass(self):
        self.assertEqual(self.node.refine("x ", enabled=False), ("x ", "x ", ""))
        self.assertEqual(self.node.refine("x", enabled=False, suffix="tag"), ("x, tag", "x", ""))
        self.assertEqual(self.node.refine(""), ("", "", ""))
        self.generate.assert_not_called()

    def test_custom_clip_and_suffix(self):
        result = self.node.refine("x", preset="Custom", instructions="Polish", suffix="tag",
                                  llm="external", seed=7, thinking=True, temperature=0.25, top_k=9,
                                  top_p=0.8, min_p=0, repetition_penalty=1.1, presence_penalty=0.4,
                                  max_length=200, mtp="off")
        self.assertEqual(result, ("polished, tag", "x", "notes"))
        self.generate.assert_called_once_with(clip="external", prompt="x", system_prompt="Polish",
            max_length=200, thinking=True, mtp="off", use_default_template=True,
            sampling_mode=dict(sampling_mode="on", seed=7, temperature=0.25, top_k=9,
                               top_p=0.8, min_p=0, repetition_penalty=1.1, presence_penalty=0.4))

    def test_suffix_after_sentence(self):
        self.generate.return_value = ("A red tram.", "")
        self.assertEqual(self.node.refine("x", llm="external", suffix="myStyle")[0], "A red tram. myStyle")

    def test_krea_legacy_widgets(self):
        old = ["x", True, "Krea", 512, False, 0, "", ""]
        self.node.refine(*old, llm="external")
        krea = (ROOT / "tests/krea_refiner.txt").read_text(encoding="utf-8")
        self.assertEqual(self.generate.call_args.kwargs["prompt"], krea + "x")
        self.assertEqual(self.generate.call_args.kwargs["system_prompt"], "")

    def test_raw_and_prefix(self):
        for options in ({"instruction_mode": "prefix"}, {"use_default_template": False}):
            self.node.refine("x", llm="external", sampling="off", **options)
            args = self.generate.call_args.kwargs
            self.assertEqual(args["sampling_mode"], {"sampling_mode": "off"})
            self.assertTrue(args["prompt"].startswith(module.PRESETS["Universal"]))
            self.assertEqual(args["system_prompt"], "")

    def test_missing_model_instructions_and_empty_response(self):
        with self.assertRaisesRegex(ValueError, "Load CLIP"):
            self.node.refine("x")
        with self.assertRaisesRegex(ValueError, "instructions"):
            self.node.refine("x", preset="Custom", llm="external")
        self.generate.return_value = ("", "notes")
        with self.assertRaisesRegex(ValueError, "max_length"):
            self.node.refine("x", llm="external")
