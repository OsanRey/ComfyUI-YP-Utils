import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import refiner_tagforge as tf


class TagForgeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        (root / "tags").mkdir()
        (root / "translate").mkdir()
        self.tags = root / "tags/danbooru.csv"
        self.tags.write_text(
            '1girl,0,10,\nsolo,0,10,\nstreetcar,0,5,"tram,trolley"\nbridge,0,9,\n'
            'yellow_raincoat,0,3,\nraincoat,0,3,\nwaving,0,2,wave\ncat,0,2,\n'
            'red_hair,0,5,\nblack_hair,0,5,\nblue_coat,0,5,\ncoat,0,6,\nhair,0,5,\n'
            'lion,0,5,\nmedium,7,1,\neye_contact,0,1,looking_at_each_other\n'
            'toga_himiko,4,50,\nchild,0,100,\naged_down,0,50,\nkantoku,1,10,\n'
            'next_to,0,1,\n' + ''.join(f'example_long_name_{i},0,1,\n' for i in range(50)),
            encoding="utf8")
        (root / "tags/danbooru_e621_merged.csv").write_text("tram,7,5,\nfox,12,10,\n", encoding="utf8")
        (root / "translate/Ru_translated.csv").write_text(
            "bridge,мост\nstreetcar,трамвай\nwaving,машет рукой\n"
            "red_hair,рыжие волосы\nblack_hair,чёрные волосы\nhair,волосы\n"
            "blue_coat,синее пальто\ncoat,пальто\nlion,лев\n", encoding="utf8")
        self.enterContext(patch.object(tf, "ROOT", root))
        self.db = tf.dictionary()

    def test_select_longest_bilingual_and_alias(self):
        prompt = "1girl, solo, yellow raincoat, машет рукой, red tram, по мосту, трамвай"
        self.assertEqual(tf.candidates(prompt, self.db),
                         ["1girl", "solo", "yellow raincoat", "streetcar", "bridge"])
        self.assertEqual(tf.candidates("cat next to fox", self.db), ["cat", "fox"])
        self.assertIs(tf.dictionary(), self.db)

    def test_limits_and_old_snapshot(self):
        prompt = ", ".join(f"example_long_name_{i}" for i in range(50))
        result = tf.candidates(prompt, self.db)
        self.assertTrue(0 < len(result) <= tf.MAX_TAGS)
        self.assertLessEqual(len(", ".join(result)), tf.MAX_CHARS)
        system, _ = tf.prepare("cat", "Write one English image prompt for Anima Base\nVocabulary:\n1girl, solo, jacket\n\nDESCRIPTION.")
        self.assertNotIn("jacket", system)
        self.assertIn("cat", system)
        self.assertNotIn(tf.MARKER, system)

    def test_interaction_keeps_inflected_attributes_and_excludes_false_matches(self):
        prompt = ("слева девушка с рыжими волосами, справа парень с чёрными волосами "
                  "в синем пальто, принимает ключ левой рукой, medium shot, looking at each other")
        self.assertEqual(tf.candidates(prompt, self.db), ["red hair", "black hair", "blue coat"])
        self.assertEqual(tf.candidates("лев на мосту", self.db), ["lion", "bridge"])
        self.assertEqual(tf.candidates("в левой руке, на левом плече", self.db), [])

    def test_framing_and_gaze_are_in_caption(self):
        system, db = tf.prepare("medium shot, они смотрят друг на друга", tf.MARKER)
        self.assertIn("exact framing", system)
        self.assertIn("who looks at whom", system)
        scene = "In a medium shot, the two make eye contact."
        self.assertEqual(tf.finish("TAGS: medium, eye_contact\nSCENE: " + scene, db), scene)

    def test_validate_against_full_dictionary_and_preserve_details(self):
        system, db = tf.prepare("tram", tf.MARKER)
        self.assertNotIn("fox", system)
        result = tf.finish("TAGS: tram, streetcar, fox, glass_flower, waving\nSCENE: A fox is waving.", db)
        self.assertEqual(result, "tram, fox. A fox is waving. The scene shows glass flower.")
        self.assertEqual(tf.finish("TAGS: red tram, wet bridge\nSCENE: A red tram crosses a wet bridge.", self.db),
                         "A red tram crosses a wet bridge.")
        self.assertEqual(tf.finish("1girl, fake_tag. A girl waves.", self.db),
                         "1girl. A girl waves. The scene shows fake tag.")
        self.assertEqual(tf.finish("A cat looks outside.", db), "tram. A cat looks outside.")

    def test_screenshot_preserves_original_tags_even_for_prose_only(self):
        source = "toga himiko, child, aged down, танцует на берегу моря в синем кимоно, "
        system, db = tf.prepare(source, tf.MARKER)
        self.assertIn("Named characters in the scene: toga himiko", system)
        expected = "toga himiko, child, aged down. Toga Himiko dances."
        for prefix in ("", "TAGS:\nSCENE: ", "TAGS: child, toga_himiko, aged down\nSCENE: "):
            self.assertEqual(tf.finish(prefix + "Toga Himiko dances.", db), expected)
        self.assertEqual(tf.finish("", db), "")
        self.assertEqual(tf.dictionary().pinned, ())

    def test_artists_weights_and_character_in_prose(self):
        _, db = tf.prepare("kantoku, @kantoku, (cat:1.2), waving, Toga Himiko танцует", tf.MARKER)
        self.assertEqual(tf.finish("TAGS: @kantoku, cat, waving, toga himiko\nSCENE: She waves.", db),
                         "@kantoku, (cat:1.2), waving, toga himiko. She waves.")
        _, db = tf.prepare("@my_custom_artist, character: My OC, solo", tf.MARKER)
        self.assertEqual(tf.finish("A portrait.", db), "@my_custom_artist, My OC, solo. A portrait.")

    def test_explicit_tags_survive_candidate_limit(self):
        tags = [f"example long name {n}" for n in range(25)]
        system, db = tf.prepare(", ".join(tags), tf.MARKER)
        self.assertNotIn(tags[-1], system)
        self.assertEqual(tf.finish("The scene.", db), ", ".join(tags) + ". The scene.")

    def test_no_dictionary_or_matches(self):
        self.tags.unlink()
        with patch.object(tf, "ROOT", self.tags.parent):
            system, db = tf.prepare("unknown", tf.MARKER)
            self.assertIn("prose only", system)
            self.assertEqual(tf.finish("TAGS:\nSCENE: A tiny blue porcelain lighthouse.", db),
                             "A tiny blue porcelain lighthouse.")
            self.assertEqual(tf.finish("TAGS: black_cat\nSCENE: A black cat.", db), "A black cat.")

    def test_non_tagforge_never_reads_files(self):
        with patch.object(tf, "dictionary", side_effect=AssertionError):
            self.assertEqual(tf.prepare("test", "Krea instructions"), ("Krea instructions", None))
