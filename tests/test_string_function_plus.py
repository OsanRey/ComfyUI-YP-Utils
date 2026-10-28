import ast
import pathlib
import sys
import types
import unittest
from unittest.mock import patch


SOURCE = pathlib.Path(__file__).resolve().parents[1] / "__init__.py"
module = ast.parse(SOURCE.read_text(encoding="utf-8"))
node_class = next(
    item for item in module.body
    if isinstance(item, ast.ClassDef) and item.name == "StringFunctionPlus"
)
namespace = {"MAX_PROMPTS": 24, "CATEGORY": "YP Utils"}
exec(compile(ast.Module(body=[node_class], type_ignores=[]), str(SOURCE), "exec"), namespace)
StringFunctionPlus = namespace["StringFunctionPlus"]


class StringFunctionPlusOrderTests(unittest.TestCase):
    def test_reorder_changes_output_and_cache_key(self):
        values = {
            "prompt_1": "best quality",
            "prompt_2": "subject",
            "prompt_3": "clothes",
            "prompt_4": "scene",
        }
        moved = {name: values[name] for name in ("prompt_2", "prompt_3", "prompt_4", "prompt_1")}
        original = StringFunctionPlus.IS_CHANGED(4, "comma", **values)
        reordered = StringFunctionPlus.IS_CHANGED(4, "comma", **moved)

        self.assertEqual(sorted(values.items()), sorted(moved.items()))
        self.assertNotEqual(original, reordered)
        self.assertEqual(reordered, "prompt_2,prompt_3,prompt_4,prompt_1")
        self.assertEqual(
            StringFunctionPlus().combine(4, "comma", clip=FakeClip(), **moved)[0],
            "subject, clothes, scene, best quality",
        )

    def test_same_order_keeps_cache_key(self):
        first = StringFunctionPlus.IS_CHANGED(4, "comma", prompt_2="A", prompt_1="B")
        second = StringFunctionPlus.IS_CHANGED(4, "comma", prompt_2="C", prompt_1="D")
        self.assertEqual(first, second)

    def test_linked_input_names_are_part_of_order(self):
        before = StringFunctionPlus.IS_CHANGED(
            2, "comma", prompt_1=["source", 0], prompt_2="text"
        )
        after = StringFunctionPlus.IS_CHANGED(
            2, "comma", prompt_2="text", prompt_1=["source", 0]
        )
        self.assertNotEqual(before, after)

    def test_clip_encodes_the_final_reordered_text(self):
        clip = FakeClip()
        conditioning = object()
        clip.conditioning = conditioning
        result = StringFunctionPlus().combine(
            3, "comma", clip=clip,
            prompt_3="scene,", prompt_1="quality", prompt_2="subject",
        )
        self.assertEqual(StringFunctionPlus.RETURN_TYPES, ("STRING", "CONDITIONING"))
        self.assertEqual(StringFunctionPlus.RETURN_NAMES, ("text", "conditioning"))
        self.assertEqual(StringFunctionPlus.INPUT_TYPES()["optional"]["clip"][0], "CLIP")
        self.assertEqual(result[0], "scene, quality, subject")
        self.assertIs(result[1], conditioning)
        self.assertEqual(clip.tokenized, "scene, quality, subject")

    def test_lora_triggers_follow_their_visible_row(self):
        clip = FakeClip()
        values = {
            "prompt_1": "best quality",
            "lora_triggers": "character trigger, outfit trigger",
            "prompt_2": "city background",
        }
        result = StringFunctionPlus().combine(2, "comma", clip=clip, **values)
        self.assertEqual(
            result[0],
            "best quality, character trigger, outfit trigger, city background",
        )
        self.assertEqual(clip.tokenized, result[0])
        self.assertEqual(
            StringFunctionPlus.INPUT_TYPES()["optional"]["lora_triggers"][0],
            "STRING",
        )
        moved = {
            "prompt_1": values["prompt_1"],
            "prompt_2": values["prompt_2"],
            "lora_triggers": values["lora_triggers"],
        }
        self.assertNotEqual(
            StringFunctionPlus.IS_CHANGED(2, "comma", **values),
            StringFunctionPlus.IS_CHANGED(2, "comma", **moved),
        )
        self.assertEqual(
            StringFunctionPlus().combine(2, "comma", clip=FakeClip(), **moved)[0],
            "best quality, city background, character trigger, outfit trigger",
        )

    def test_disabled_rows_keep_content_but_leave_final_text(self):
        values = {
            "prompt_1": "best quality",
            "lora_triggers": "character trigger",
            "prompt_2": "city background",
        }
        clip = FakeClip()
        text, _ = StringFunctionPlus().combine(
            2, "comma", clip=clip,
            disabled_rows="prompt_1,lora_triggers", **values,
        )
        self.assertEqual(text, "city background")
        self.assertEqual(clip.tokenized, text)
        self.assertEqual(values["prompt_1"], "best quality")
        self.assertNotEqual(
            StringFunctionPlus.IS_CHANGED(2, "comma", **values),
            StringFunctionPlus.IS_CHANGED(
                2, "comma", disabled_rows="prompt_1,lora_triggers", **values,
            ),
        )
        restored, _ = StringFunctionPlus().combine(2, "comma", clip=FakeClip(), **values)
        self.assertEqual(restored, "best quality, character trigger, city background")

    def test_text_only_blocks_unused_conditioning_output(self):
        graph_utils = types.ModuleType("comfy_execution.graph_utils")

        class ExecutionBlocker:
            def __init__(self, reason):
                self.reason = reason

        graph_utils.ExecutionBlocker = ExecutionBlocker
        package = types.ModuleType("comfy_execution")
        with patch.dict(sys.modules, {
            "comfy_execution": package,
            "comfy_execution.graph_utils": graph_utils,
        }):
            text, conditioning = StringFunctionPlus().combine(
                2, "space", prompt_1="one", prompt_2="two"
            )
        self.assertEqual(text, "one two")
        self.assertIsInstance(conditioning, ExecutionBlocker)
        self.assertIn("CLIP", conditioning.reason)


class FakeClip:
    def __init__(self):
        self.tokenized = None
        self.conditioning = object()

    def tokenize(self, text):
        self.tokenized = text
        return ("tokens", text)

    def encode_from_tokens_scheduled(self, tokens):
        assert tokens == ("tokens", self.tokenized)
        return self.conditioning


if __name__ == "__main__":
    unittest.main()
