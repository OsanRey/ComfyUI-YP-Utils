"""Deliberately stale reference captions exercise the postprocessor independently of model quality."""
import json
import unittest
from unittest.mock import patch

import prompt_refiner as ref
import refiner_tagforge as tf

SCENE = ("A woman stands in a studio, wearing a red satin qipao. She has long black hair, "
         "green eyes and pearl earrings. She smiles. Photographed from above.")
RAW = ("TAGS: standing, studio, red_satin_qipao, qipao, red_dress, satin_dress, black_hair, "
       "smile, from_above, green_eyes, pearl_earrings\nSCENE: " + SCENE)


class MixedTests(unittest.TestCase):
    def setUp(self):
        words = ("standing sitting studio forest beach indoors brown_background china_dress red_dress satin_dress "
                 "black_hair pink_hair long_hair smile sad from_above from_below green_eyes pearl_earrings "
                 "blue_jacket white_shirt black_hat hat blonde_hair red_hair gold_embroidery high_collar "
                 "from_side lying on_stomach on_bed looking_at_viewer bed stomach 1girl looking_away on_back").split()
        names = {tf.key(t): t for t in words}
        self.enterContext(patch.object(tf, "dictionary", return_value=tf.TagIndex(names, dict(names, qipao="china_dress"), {})))
        self.generate = self.enterContext(patch.object(ref, "generate", return_value=(RAW, "")))

    def run_mixed(self, text, mode="Preset Default", raw=RAW, **kw):
        self.generate.reset_mock()
        self.generate.return_value = raw, ""
        out = ref.PromptRefiner().refine(text, llm=object(), preset=ref.ANIMA, image2=object(),
                                        refinement_mode=mode, **kw)
        self.generate.assert_called_once()
        self.assertEqual(out[1], text)
        args = self.generate.call_args.kwargs
        instruction = args["system_prompt"] or args["prompt"]
        self.assertIn("user's text overrides", instruction)
        self.assertNotIn("Use only visible evidence", instruction)
        report = json.loads(out[3])["tagforge"]
        return out[0], report

    def test_each_change_independently_in_every_mode(self):
        cases = [
            ("Пусть она сидит", "stands", "sits", ["standing"]),
            ("Замени красное платье на синюю куртку", "red satin qipao", "blue jacket",
             ["china dress","red dress","satin dress","qipao"]),
            ("Смени цвет волос на розовый", "black hair", "pink hair", ["black hair"]),
            ("На пляже вместо студии", "in a studio", "on a beach", ["studio"]),
            ("Ракурс снизу", "from above", "from below", ["from above"]),
            ("Грустное выражение лица", "She smiles", "She has a sad expression", ["smile"]),
        ]
        for mode in ref.processing.MODES:
            for request, old, new, forbidden in cases:
                with self.subTest(mode=mode, request=request):
                    out, report = self.run_mixed(request, mode)
                    self.assertTrue(out.endswith(SCENE.replace(old, new)), out)
                    self.assertIn("pearl earrings", report["accepted"])
                    self.assertIn("green eyes", report["accepted"])
                    for term in forbidden:
                        self.assertNotIn(term, out.lower())

    def test_reference_pose_from_screenshot(self):
        text = "from side, lying, on stomach, on bed, looking at viewer,"
        raw = ("TAGS: 1girl, stomach, bed, standing, on_back, looking_away, brown_background\n"
               "SCENE: Angled from the side, 1girl stands centered against a plain backdrop, "
               "her body turned slightly toward the viewer. She wears a red satin qipao. "
               "One hand rests gracefully near her waist, while the other hangs loosely by her side, "
               "drawing attention to the sparkling pearl bracelets on both wrists.")
        for mode in ref.processing.MODES:
            with self.subTest(mode=mode):
                out, info = self.run_mixed(text, mode, raw=raw)
                self.assertTrue(info["scene_adjusted"])
                self.assertEqual(info["accepted"][:5], text.rstrip(",").split(", "))
                self.assertTrue(set(info["accepted"]).isdisjoint(
                    {"bed","stomach","standing","on back","looking away","brown background"}))
                self.assertIn("from the side, a woman lies on her stomach on a bed, looking at the viewer", out)
                self.assertIn("red satin qipao", out)
                self.assertIn("pearl bracelets", out)
                self.assertNotRegex(out, "stands|backdrop|hangs loosely")
                self.assertIn("lies on their stomach on a bed", self.generate.call_args.kwargs["prompt"])

    def test_pose_variants(self):
        text = "from_side, lying, on_stomach, on_bed, looking_at_viewer"
        scene = "Viewed from the side, she lies on her stomach on a soft bed, looking at the viewer."
        out, info = self.run_mixed(text, raw="TAGS:\nSCENE: " + scene)
        self.assertFalse(info["scene_adjusted"])
        self.assertTrue(out.endswith(scene))
        for stale in ("She is standing against a brown backdrop, looking away.",
                      "A woman with long hair stands in a studio.",
                      "A woman lies on her back on a bed."):
            out, info = self.run_mixed(text, raw="TAGS:\nSCENE: " + stale)
            self.assertIn("from the side", out)
            self.assertIn("on her stomach on a bed, looking at the viewer", out)
            self.assertNotRegex(out, "standing|stands|on her back|looking away")

    def test_combined_edits_and_stale_alias(self):
        out, info = self.run_mixed("Replace the dress with a blue jacket, change her hair to blonde, "
            "sitting on a beach, sad expression, from below", "Creative", instruction_mode="prefix")
        self.assertIn("long blonde hair", out)
        self.assertIn("sits on a beach", out)
        self.assertIn("blue jacket", out)
        self.assertNotIn("dress", out)
        self.assertFalse(info["recovered"])
        self.assertTrue(info["scene_adjusted"])
        self.assertNotIn("dress", info["offered"])

    def test_correct_response_and_quoted_inscription(self):
        scene = 'A woman with long blonde hair and a blue jacket. The sign reads "black hair".'
        out, info = self.run_mixed('Change black hair to blonde, replace the dress with a blue jacket, "black hair"',
                                  raw="TAGS: black_hair, qipao, red_satin_qipao\nSCENE: " + scene)
        self.assertTrue(out.endswith(scene))
        self.assertFalse(info["scene_adjusted"])
        self.assertFalse(info["recovered"])
        self.assertNotIn("black hair", info["accepted"])

    def test_two_people_keep_distinct_features(self):
        scene = "Two women. The first has pink hair. The second has black hair."
        out, info = self.run_mixed("Give the first woman pink hair.",
                                  raw="TAGS: black_hair, pink_hair, red_hair\nSCENE: " + scene)
        self.assertTrue(out.endswith(scene))
        self.assertEqual(info["accepted"], ["black hair", "pink hair"])

    def test_dependent_details_only_when_replaced(self):
        raw = ("TAGS: gold_embroidery, high_collar, red_satin_qipao, pearl_earrings\nSCENE: "
               "She wears a red satin qipao featuring gold embroidery. The garment has a high collar. "
               "She wears pearl earrings.")
        result, info = self.run_mixed("Замени платье на синюю куртку", raw=raw)
        self.assertEqual(result, "pearl earrings, blue jacket. She wears a blue jacket. She wears pearl earrings.")
        unchanged, _ = self.run_mixed("Сделай волосы белыми", raw=raw)
        self.assertTrue(unchanged.endswith(raw.split("SCENE: ")[1]))

    def test_plain_caption_and_lighting_direction(self):
        self.generate.return_value = ("A woman stands in a studio. Soft light from above.", "")
        out = ref.PromptRefiner().refine("Пусть она сидит, свет сверху", llm=object(), image=object(),
                                        preset="Universal · Adaptive", refinement_mode="Balanced")
        self.assertEqual(out[0], "A woman sits in a studio. Soft light from above.")
        self.generate.assert_called_once()

    def test_unchanged_final_state(self):
        scene = "She sits on the beach with a warm smile. She wears pearl earrings."
        out, info = self.run_mixed("Sitting on a beach, smiling", raw="TAGS: studio, standing\nSCENE: " + scene)
        self.assertTrue(out.endswith(scene))
        self.assertFalse(info["scene_adjusted"])

    def test_unmixed_and_non_tag_profiles(self):
        for prompt, image in [("сидит",None),("",object()),("сидит",object())]:
            self.generate.return_value = "A woman sits.", ""
            ref.PromptRefiner().refine(prompt, llm=object(), image=image, preset="Universal · Adaptive",
                                       refinement_mode="Translate")
            instruction = self.generate.call_args.kwargs["system_prompt"]
            self.assertEqual("user's text overrides" in instruction, bool(prompt and image))
            self.assertEqual("Use only visible evidence" in instruction, bool(image and not prompt))
