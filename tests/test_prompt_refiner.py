import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("refiner", ROOT / "prompt_refiner.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class GemmaDecodeTests(unittest.TestCase):
    def setUp(self):
        self.model = SimpleNamespace(config=type("Gemma4Config", (), {})(), graph_dynamic_vbar_blocks=True)
        encoder = SimpleNamespace(transformer=SimpleNamespace(model=self.model))
        self.clip = SimpleNamespace(cond_stage_model=SimpleNamespace(gemma4=encoder))

    def test_restores_after_success_and_error(self):
        with module.gemma4_decode_mode(self.clip):
            self.assertFalse(self.model.graph_dynamic_vbar_blocks)
        self.assertTrue(self.model.graph_dynamic_vbar_blocks)
        with self.assertRaises(RuntimeError), module.gemma4_decode_mode(self.clip):
            self.assertFalse(self.model.graph_dynamic_vbar_blocks)
            raise RuntimeError("interrupted")
        self.assertTrue(self.model.graph_dynamic_vbar_blocks)

    def test_preserves_disabled_and_other_models(self):
        self.model.graph_dynamic_vbar_blocks = False
        with module.gemma4_decode_mode(self.clip):
            self.assertFalse(self.model.graph_dynamic_vbar_blocks)
        self.assertFalse(self.model.graph_dynamic_vbar_blocks)
        self.model.graph_dynamic_vbar_blocks = True
        self.model.config = object()
        with module.gemma4_decode_mode(self.clip):
            self.assertTrue(self.model.graph_dynamic_vbar_blocks)
        with module.gemma4_decode_mode(object()):
            pass


class RefinerTests(unittest.TestCase):
    def setUp(self):
        self.node = module.PromptRefiner()
        self.generate = self.enterContext(patch.object(module, "generate", return_value=(" polished ", "notes")))

    def test_example(self):
        graph = json.loads((ROOT / "examples/Prompt_Refiner.json").read_text(encoding="utf-8"))
        refiner, final, original, loader = graph["nodes"]
        self.assertEqual(loader["type"], "CLIPLoader")
        self.assertEqual(loader["widgets_values"], ["qwen3.5_9b_int8_convrot.safetensors", "stable_diffusion", "default"])
        self.assertEqual(refiner["inputs"], [{"name": "llm", "type": "CLIP", "link": 3},
                                             {"name": "image", "type": "IMAGE", "link": None}])
        self.assertIn([3, loader["id"], 0, refiner["id"], 0, "CLIP"], graph["links"])
        for index, monitor in enumerate([final, original]):
            self.assertIn([index+1, refiner["id"], index, monitor["id"], 0, "STRING"], graph["links"])
        args = dict(zip(self.node.INPUT_TYPES()["required"], refiner["widgets_values"], strict=True))
        self.assertEqual(self.node.refine(**args, llm="external")[:3], ("polished", args["prompt"], "notes"))
        self.assertEqual(self.generate.call_args.kwargs["system_prompt"], "")
        self.assertEqual(self.generate.call_args.kwargs["prompt"], module.LEGACY_KREA + args["prompt"])

    def test_linked_preset_is_checked_after_signal_execution(self):
        self.assertIs(self.node.VALIDATE_INPUTS(None), True)
        self.assertIsNot(self.node.VALIDATE_INPUTS(42), True)
        for invalid in (None, 42, False):
            with self.assertRaisesRegex(ValueError, "Preset name must be a string"):
                self.node.refine("x", preset=invalid, instructions="Edited", llm="external")
        self.generate.assert_not_called()
        self.node.refine("x", preset="My preset", instructions="Edited", llm="external")
        self.generate.assert_called_once()

    def test_saved_instructions(self):
        required = self.node.INPUT_TYPES()["required"]
        self.assertIs(required["seed"][1]["control_after_generate"], True)
        self.assertEqual(required["preset"][0], list(module.PRESETS))
        self.assertEqual(required["instructions"][1]["yp_presets"], module.PRESETS)
        self.assertEqual(required["instructions"][1]["default"], module.PRESETS[module.DEFAULT_PRESET])
        self.assertIs(self.node.VALIDATE_INPUTS("My preset"), True)
        self.assertIn("MiniMax H3 · I2V", required["preset"][0])
        for name in ("Krea2", "My preset", "Custom"):
            self.node.refine("x", preset=name, instructions="Edited", llm="external")
            self.assertEqual(self.generate.call_args.kwargs["system_prompt"], "Edited")
        self.node.refine("x", preset="Renamed", instructions=module.LEGACY_KREA, llm="external")
        self.assertEqual(self.generate.call_args.kwargs["prompt"], module.LEGACY_KREA + "x")

    def test_anima_temperature_and_saved_instructions(self):
        prompt = "centorea shianus, monster musume no iru nichijou, centaur,"
        stock = module.PRESETS[module.ANIMA]
        self.generate.return_value = ("TAGS: \nSCENE: A tram.", "")
        for mode in ("Preset Default", "Faithful"):
            systems = []
            for temp, sampling in [(0.10, "on"), (0.20, "on"), (0.21, "on"), (0.10, "off")]:
                self.node.refine(prompt, preset=module.ANIMA, instructions=stock + " Custom.",
                                 temperature=temp, sampling=sampling, llm="external", refinement_mode=mode)
                args = self.generate.call_args.kwargs
                systems.append(args["system_prompt"])
                self.assertEqual(args["prompt"], prompt)
                self.assertEqual(args["sampling_mode"].get("temperature"), temp if sampling == "on" else None)
                self.assertEqual("Do not embellish" in systems[-1], mode == "Faithful")
                self.assertIn("Custom.", systems[-1])
                self.assertNotIn("[[TAGFORGE]]", systems[-1])
            self.assertEqual(len(set(systems)), 1)

    def test_lazy(self):
        self.assertEqual(self.node.check_lazy_status("x", True, llm=None, image=None), ["llm", "image"])
        self.assertEqual(self.node.check_lazy_status("x", True, llm="loaded", image=None), ["image"])
        self.assertEqual(self.node.check_lazy_status("x", False, llm=None, image=None), [])
        self.assertEqual(self.node.check_lazy_status(" ", True, image=None), ["image"])
        self.assertEqual(self.node.check_lazy_status("x", True), [])
        self.assertEqual(self.node.check_lazy_status("x", True, llm=None), ["llm"])
        self.assertEqual(self.node.check_lazy_status("x", False, llm=None), [])
        self.assertEqual(self.node.check_lazy_status(" ", True, llm=None), [])
        self.assertEqual(self.node.check_lazy_status("x", True, llm="loaded"), [])

    def test_optional_image(self):
        self.assertEqual(self.node.INPUT_TYPES()["optional"]["image"][0], "IMAGE")
        frame = object()
        for image in (frame, None):
            args = {"image": image} if image is not None else {}
            result = self.node.refine("улыбка", preset="MiniMax H3 · I2V", llm="loaded", **args)
            self.assertIs(self.generate.call_args.kwargs.get("images", {}).get("image1"), image)
            expected = "улыбка" if image is None else "улыбка\n\n" + module.FIRST_FRAME_HINT
            self.assertEqual(self.generate.call_args.kwargs["prompt"], expected)
            self.assertEqual(result[:3], ("polished", "улыбка", "notes"))

    def test_frizzy_i2v(self):
        args = dict(preset=module.FRIZZY_I2V, llm="loaded", image=object())
        self.generate.return_value = ("She waves. overall_soundscape: Wind.", "")
        text, original, *_ = self.node.refine("wave", suffix="Static camera.", **args)
        self.assertEqual(original, "wave")
        self.assertEqual(text, module.H3_FIRST_FRAME + "\n\nintegrated_multimodal_description: "
                         "[Shot 1] She waves. Static camera.\n\noverall_soundscape: Wind."
                         "\n\nnon_diegetic_music: N/A")
        self.assertEqual(module.format_h3_i2v(text, ""), text)
        self.assertEqual(self.node.refine("wave", instructions="Custom", **args)[0],
                         text.replace(" Static camera.", ""))

    def test_frizzy_preserves_dialogue_and_music(self):
        line = "(S1) says <d>[Russian] Привет!</d>"
        output = module.format_h3_i2v(f"[Shot 1] {line}\nnon_diegetic_music: Slow piano.", "")
        self.assertIn(line, output)
        self.assertTrue(output.endswith("non_diegetic_music: Slow piano."))

    def test_first_frame_hint_respects_edits_and_original(self):
        self.generate.return_value = ("A figure waves.,", "")
        args = dict(preset=module.MINIMAX_I2V, llm="loaded", image=object())
        self.assertEqual(self.node.refine("wave,", **args)[:3], ("A figure waves.", "wave,", ""))
        self.node.refine("wave,", instructions="Translate only", **args)
        self.assertEqual(self.generate.call_args.kwargs["prompt"], "wave,\n\n" + module.FIRST_FRAME_HINT)

    def test_dynamic_tagforge_one_generation(self):
        names = {"cat": "cat", "bridge": "bridge"}
        self.generate.return_value = ("TAGS: cat, imaginary_glass_leaf\nSCENE: A cat watches.", "notes")
        index = module.tagforge.TagIndex(names, names, {})
        with patch.object(module.tagforge, "dictionary", return_value=index):
            result = self.node.refine("cat", preset="Renamed", instructions="Use [[TAGFORGE]]",
                                      suffix="custom", llm="external")
        self.generate.assert_called_once()
        kwargs = self.generate.call_args.kwargs
        self.assertIn("Use cat", kwargs["system_prompt"])
        self.assertNotIn("bridge", kwargs["system_prompt"])
        self.assertEqual(kwargs["prompt"], "cat")
        self.assertEqual(result[:3], ("cat. A cat watches. custom", "cat", "notes"))

    def test_bypass(self):
        self.assertEqual(self.node.refine("x ", enabled=False)[:3], ("x ", "x ", ""))
        self.assertEqual(self.node.refine("x", enabled=False, suffix="tag")[:3], ("x, tag", "x", ""))
        self.assertEqual(self.node.refine("")[:3], ("", "", ""))
        self.generate.assert_not_called()

    def test_custom_clip_and_suffix(self):
        result = self.node.refine("x", preset="Custom", instructions="Polish", suffix="tag",
                                  llm="external", seed=7, thinking=True, temperature=0.25, top_k=9,
                                  top_p=0.8, min_p=0, repetition_penalty=1.1, presence_penalty=0.4,
                                  max_length=200, mtp="off")
        self.assertEqual(result[:3], ("polished, tag", "x", "notes"))
        self.generate.assert_called_once_with(clip="external", image=None, prompt="x", system_prompt="Polish",
            max_length=200, thinking=True, mtp="off", use_default_template=True,
            sampling_mode=dict(sampling_mode="on", seed=7, temperature=0.25, top_k=9,
                               top_p=0.8, min_p=0, repetition_penalty=1.1, presence_penalty=0.4))

    def test_suffix_after_sentence(self):
        self.generate.return_value = ("A red tram.", "")
        self.assertEqual(self.node.refine("x", preset="Custom", llm="external", instructions="Polish", suffix="myStyle")[0], "A red tram. myStyle")

    def test_krea_legacy_widgets(self):
        old = ["x", True, "Krea", 512, False, 0, "", ""]
        self.node.refine(*old, llm="external")
        krea = (ROOT / "krea_refiner.txt").read_text(encoding="utf-8")
        self.assertEqual(self.generate.call_args.kwargs["prompt"], krea + "x")
        self.assertEqual(self.generate.call_args.kwargs["system_prompt"], "")

    def test_raw_and_prefix(self):
        for options in ({"instruction_mode": "prefix"}, {"use_default_template": False}):
            self.node.refine("x", preset="Krea2", llm="external", sampling="off", **options)
            args = self.generate.call_args.kwargs
            self.assertEqual(args["sampling_mode"], {"sampling_mode": "off"})
            self.assertTrue(args["prompt"].startswith(module.LEGACY_KREA))
            self.assertEqual(args["system_prompt"], "")

    def test_missing_model_instructions_and_empty_response(self):
        with self.assertRaisesRegex(ValueError, "Load CLIP"):
            self.node.refine("x")
        with self.assertRaisesRegex(ValueError, "instructions"):
            self.node.refine("x", preset="Custom", llm="external")
        self.generate.return_value = ("", "notes")
        with self.assertRaisesRegex(ValueError, "max_length"):
            self.node.refine("x", preset="Universal · Adaptive", llm="external")
        self.assertEqual(self.node.refine("x", preset=module.ANIMA, llm="external")[0], "x")
