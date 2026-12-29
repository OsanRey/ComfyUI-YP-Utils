"""Synthetic local index, no dependency on a model, network or installed CSV files."""
import unittest
from unittest.mock import patch

import refiner_tagforge as tf


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        tags = """china_dress red_dress blue_dress satin_dress dress hat black_hat red_hat
            blue_coat red_coat green_coat red_scarf green_eyes red_hair blue_hair long_hair
            brown_hair black_hair blonde_hair double_bun bracelet earrings pearl_earrings
            crystal_earrings blue_jacket leather_jacket red_jacket shirt skirt crown
            bicycle forest watercolor_(medium) american_flag black_helmet orange_suit
            solo 1girl 2girls 1boy 3girls glasses artist author special_character
            bun buns short_sleeves long_sleeves sleeveless camera watch""".split()
        canonical = {tf.key(tag):tag for tag in tags}
        lookup = dict(canonical, qipao="china_dress", cheongsam="china_dress",
                      bracelets="bracelet", buns="double_bun", cap="hat",
                      watercolor="watercolor_(medium)")
        self.index = tf.TagIndex(canonical, lookup, {"artist":"artist", "special_character":"character"})
        self.enterContext(patch.object(tf, "dictionary", return_value=self.index))

    def process(self, tags, scene, prompt="", visual=True, expected_scene=None):
        _, db = tf.prepare(prompt, tf.MARKER, visual=visual, faithful=True)
        info = {}
        out = tf.finish(f"TAGS: {tags}\nSCENE: {scene}", db, info)
        prefix = ", ".join(info["accepted"])
        self.assertEqual(out, (prefix + ". " if prefix else "") + (expected_scene or scene))
        self.assertEqual(list(info["sources"]), info["accepted"])
        return info

    def test_qipao_with_local_color_and_material(self):
        info = self.process("red_satin_qipao, cap_sleeves", "A red satin qipao with cap sleeves.")
        self.assertEqual(info["recovered"]["red_satin_qipao"], ["china_dress","red_dress","satin_dress"])
        self.assertEqual(info["sources"]["red dress"]["evidence"], "red satin qipao")
        self.assertEqual(info["rejected"], [{"tag":"cap_sleeves","reason":"unknown_tag"}])
        self.assertNotIn("hat", info["accepted"])

    def test_context_for_sleeves_and_negated_list(self):
        info = self.process("cap_sleeves, ---", "A woman without a hat, glasses or scarf, wearing a red dress with short cap sleeves. She faces the camera.")
        self.assertEqual(info["recovered"], {"cap_sleeves": ["short_sleeves"]})
        self.assertEqual(info["accepted"], ["short sleeves", "red dress"])

    def test_priority_canonical_before_alias_and_normalization(self):
        info = self.process("red_satin_qipao, blue-coats, bracelets, buns, earrings",
                            "A red satin qipao and a bicycle.", "green_eyes")
        self.assertEqual(info["accepted"][:5], ["green_eyes", "buns", "earrings", "bracelet", "blue coat"])
        self.assertEqual(info["aliases"], {"bracelets":"bracelet"})
        self.assertEqual(info["normalized"], {"blue-coats":"blue_coat"})
        self.assertEqual(info["accepted"][-1], "bicycle")

    def test_alias_and_canonical_duplicate(self):
        info = self.process("qipao, china_dress, cheongsam", "A qipao.")
        self.assertEqual(info["accepted"], ["china dress"])
        self.assertEqual(info["sources"]["china dress"]["method"], "exact")
        self.assertEqual([r["reason"] for r in info["rejected"]], ["duplicate"]*2)

    def test_wrong_object_and_wrong_owner(self):
        scene = ("Two women. On the left a woman with long red hair wears a blue coat. "
                 "On the right a woman with black hair wears a blue qipao and holds a red scarf.")
        info = self.process("red_satin_qipao, solo, 1girl, 2girls", scene)
        self.assertEqual(info["recovered"]["red_satin_qipao"], ["china_dress"])
        self.assertNotIn("red dress",info["accepted"])
        self.assertNotIn("red coat",info["accepted"])
        self.assertTrue({"2girls","red hair","black hair","long hair","blue dress","blue coat","red scarf"} <= set(info["accepted"]))
        self.assertEqual([r["reason"] for r in info["rejected"]], ["conflicting_count"]*2)

    def test_two_dresses_do_not_share_evidence(self):
        scene = "Two women, left in a red dress, right in a blue satin cheongsam."
        info = self.process("red_satin_qipao", scene)
        self.assertNotIn("red_dress", info["recovered"]["red_satin_qipao"])
        self.assertEqual(info["from_scene"]["red_dress"],"red dress")
        self.assertIn("blue dress", info["accepted"])

    def test_negation_quoted_text_and_ownership(self):
        scene = 'She wears a blue coat without glasses. The sign reads "red dress". No hat.'
        info = self.process("glasses, black_hat, red_satin_qipao", scene)
        self.assertEqual(info["accepted"], ["blue coat"])
        self.assertEqual(info["rejected"][0]["reason"], "negated_in_scene")
        self.assertFalse(info["recovered"])

    def test_user_exclusions_and_appearance_take_priority(self):
        info = self.process("red_hair, hat", "A woman with red hair and a black hat.", "black_hair, without hat",
                            expected_scene="A woman with black hair.")
        self.assertEqual(info["accepted"], ["black_hair"])
        self.assertEqual([x["reason"] for x in info["rejected"]], ["conflicting_attribute","excluded_by_text"])

    def test_visual_categories_and_fidelity(self):
        scene = ("A watercolor of a green-eyed woman with blonde hair, a leather jacket and earrings. "
                 "A bicycle in the forest. The crown of her head is visible.")
        info = self.process("earringz, @artist, special_character", scene)
        self.assertEqual(set(info["from_scene"]), {"watercolor_(medium)", "green_eyes", "blonde_hair",
                                                    "leather_jacket", "earrings", "bicycle", "forest"})
        self.assertEqual(len(info["rejected"]), 3)
        self.assertEqual(info["rejected"][0]["reason"], "unrequested_identity")

    def test_no_substring_matching_or_false_recovery(self):
        info = self.process("red_satin_qipao, bicykle, cap_sleeves", "She faces the camera.")
        self.assertEqual(info["accepted"], [])
        self.assertEqual(len(info["rejected"]), 3)

    def test_strict_text_has_no_scene_expansion(self):
        info = self.process("red_satin_qipao, blue_coat", "A red satin qipao, blue coat and green eyes.",
                            "earrings", visual=False)
        self.assertEqual(info["accepted"], ["earrings"])
        self.assertFalse(info["recovered"] or info["from_scene"])

    def test_missing_dictionary(self):
        with patch.object(tf, "dictionary", return_value=tf.TagIndex({}, {}, {})):
            info = self.process("red_satin_qipao", "Red satin qipao and earrings.", "@custom")
            self.assertEqual(info["accepted"], ["@custom"])
            self.assertEqual(info["rejected"][0]["reason"], "dictionary_unavailable")
