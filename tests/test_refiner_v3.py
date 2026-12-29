import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import prompt_refiner as ref
import refiner_processing as cpu
import refiner_tagforge as tags


class TestV3(unittest.TestCase):
    def setUp(self):
        self.node = ref.PromptRefiner()
        self.generate = self.enterContext(patch.object(ref, "generate", return_value=("Done.", "notes")))

    def run_node(self, prompt="test", **kwargs):
        return self.node.refine(prompt, llm=object(), preset="Universal · Adaptive", **kwargs)

    def test_lazy_image_only(self):
        self.assertEqual(self.node.check_lazy_status("", True, llm=None, image2=None), ["llm", "image2"])
        self.assertEqual(self.node.check_lazy_status("", False, llm=None, image2=None), [])
        a, b = object(), object()
        out = self.run_node("", image=a, image4=b)
        self.assertEqual(self.generate.call_args.kwargs["images"], {"image1": a, "image4": b})
        self.assertEqual(out[1], "")
        self.assertEqual(json.loads(out[3])["references"], 2)
        self.generate.assert_called_once()

    def test_missing_vision(self):
        clip = SimpleNamespace(tokenize=lambda: {"q": [[(1, 1.)]]})
        with self.assertRaisesRegex(ValueError, "vision"):
            ref.VisionCheck(clip, 1).tokenize()

    def test_protection(self):
        source = '<lora:ink:1>, @author, (red_eyes:1.2), [Ref 2], trigger:abc, «Мир»'
        self.generate.return_value = ('@author, @author, sign "Мир"', "")
        out = self.run_node(source, suffix="end")[0]
        for token in ("<lora:ink:1>", "@author", "(red_eyes:1.2)", "[Ref 2]", "trigger:abc", "Мир"):
            self.assertEqual(out.count(token), 1)
        self.assertTrue(out.endswith("end"))

    def test_quoted_text_failure(self):
        out = self.run_node('poster "Йога"', on_error="original", suffix="x")
        self.assertEqual(out[0], 'poster "Йога", x')
        self.assertEqual(json.loads(out[3])["fallback"], "original")

    def test_json_and_canvas(self):
        for prompt, ratio in [("16:9 1024x1024","16:9"), ("800х1000","4:5"), ("poster","2:3")]:
            self.generate.return_value = ('<think>secret</think>\n\x60\x60\x60json\n{"prompt":"Art","aspect_ratio":"2:3"}\n\x60\x60\x60',"")
            out = self.run_node(prompt, suggest_ratio=True)
            self.assertEqual((out[0], out[4]), ("Art", ratio))
        self.assertEqual(self.generate.call_count, 3)
        self.assertEqual(cpu.requested_ratio("(x:1.2)"), "auto")

    def test_json_profiles_and_legacy_minimax(self):
        for key in ("prompt", "expanded_caption"):
            self.generate.return_value = (json.dumps({key:"Tram."}), "")
            self.assertEqual(self.run_node(profile_snapshot='{"output_format":"json"}')[0], "Tram.")

    def test_best_effort(self):
        self.generate.return_value = ('{"prompt":"Tram.", "aspect_ratio":', "")
        self.assertEqual(self.run_node(on_error="best_effort",suggest_ratio=True)[0], "Tram.")
        self.assertEqual(self.run_node(on_error="original",suggest_ratio=True)[0], "test")

    def test_bad_answers(self):
        for answer in ("<think>only", "", '{"prompt":5}', '{"prompt":""}', '{"prompt":"{}"}', "{}", "[]"):
            self.generate.return_value = (answer,"")
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                self.run_node(suggest_ratio=True)

    def test_no_model_or_oom(self):
        out = self.node.refine("x", on_error="original")
        self.assertEqual(out[0], "x")
        self.generate.side_effect = RuntimeError("CUDA out of memory")
        with self.assertRaises(RuntimeError):
            self.run_node(on_error="original")

    def test_renamed_handler(self):
        p = dict(ref.PROFILES[ref.FRIZZY_I2V])
        p["name"] = "My profile"
        self.generate.return_value = ("Wave. overall_soundscape: Wind.", "")
        out = self.node.refine("x",preset=p["name"],instructions="Custom",profile_snapshot=json.dumps(p),llm=object())
        self.assertIn("[Shot 1] Wave.", out[0])
        self.assertIn("overall_soundscape: Wind.", out[0])

    def test_dictionary_reload_and_damage(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(tags,"ROOT",Path(temp)):
            path = Path(temp)/tags.FILES[0]
            path.parent.mkdir()
            stamp = self.node.IS_CHANGED(instructions=tags.MARKER)
            self.assertTrue(tags.dictionary().warnings)
            path.write_bytes(b"cat,0,10,\n")
            self.assertNotEqual(stamp,self.node.IS_CHANGED(instructions=tags.MARKER))
            self.assertIn("cat",tags.dictionary().lookup)
            path.write_bytes(b"\xff")
            _, db = tags.prepare("unknown_tag, @artist", tags.MARKER)
            self.assertTrue(db.warnings)
            self.assertEqual(tags.finish("TAGS: cat\nSCENE: A scene.",db),"unknown_tag, @artist. A scene.")

    def test_negative_and_generated(self):
        d = {"hat":"hat","cat":"cat","fox":"fox","шляпы":"hat","solo":"solo"}
        with patch.object(tags,"dictionary",return_value=tags.TagIndex(d,d,{})):
            _, db = tags.prepare("cat, без шляпы, no fox, not solo", tags.MARKER)
            self.assertEqual(db.offered, ("cat",))
            self.assertEqual(tags.finish("TAGS: fox, hat, solo, fake\nSCENE: Cat.",db), "cat. Cat.")

    def test_workflow(self):
        path = Path(__file__).resolve().parents[1]/"examples/Prompt_Refiner_3.json"
        n = json.loads(path.read_text("utf8"))["nodes"][0]
        self.assertEqual([o["name"] for o in n["outputs"]],list(self.node.RETURN_NAMES))
        values = n["widgets_values"]
        self.assertEqual(values.pop(6),"fixed")
        schema = self.node.INPUT_TYPES()
        keys = [*schema["required"], *list(schema["optional"])[5:]]
        args = dict(zip(keys,values,strict=True))
        result = self.node.refine(llm=object(),**args)
        self.assertEqual(json.loads(result[3])["id"],"adaptive")

    def test_legacy_universal_workflow(self):
        values = ["A tram", True, "Universal", 512, False, 0, "", "", 0.7,
                  "on", 64, 0.95, 0.05, 1.05, 0.0, True, "auto", "auto"]
        args = dict(zip(self.node.INPUT_TYPES()["required"],values,strict=True))
        out = self.node.refine(**args,llm=object())
        self.assertEqual(out[1],values[0])
        self.assertEqual(json.loads(out[3])["id"],"adaptive")

    def test_tag_count_alias_and_substitutions(self):
        lookup = {"girl":"1girl","1girl":"1girl","cat":"cat","kitten":"cat"}
        with patch.object(tags,"dictionary",return_value=tags.TagIndex(lookup,lookup,{})):
            _, db = tags.prepare("girl, a cat", tags.MARKER)
            self.assertEqual(db.offered, ("cat",))
            self.assertEqual(tags.finish("TAGS: 1girl, kitten\nSCENE: Cat.",db), "Cat.")

    def test_h3_bypass_suffix(self):
        text = ref.format_h3_i2v("She stops. overall_soundscape: Wind.", "")
        out = self.node.refine(text,enabled=False,suffix="Still.")
        self.assertIn("She stops. Still.",out[0])
        self.assertTrue(out[0].endswith("non_diegetic_music: N/A"))

    def test_malformed_profile_and_warning(self):
        with self.assertRaisesRegex(ValueError, "format"):
            self.run_node(profile_snapshot='{"output_format":"unknown"}')
        self.generate.assert_not_called()
        self.generate.return_value = ("A tram and", "")
        self.assertIn("Possibly incomplete",self.run_node()[3])

    def test_tag_json_envelope(self):
        db = tags.TagIndex({"cat":"cat"},{"cat":"cat"},{})
        with patch.object(tags,"dictionary",return_value=db):
            self.generate.return_value = (json.dumps({"prompt":"TAGS: cat\nSCENE: A cat.", "aspect_ratio":"1:1"}),"")
            result = self.node.refine("cat",llm=object(),preset=ref.ANIMA,suggest_ratio=True)
            self.assertEqual((result[0],result[4]),("cat. A cat.","1:1"))
            self.generate.assert_called_once()

    def test_anima_unusual_responses(self):
        names = {"cat": "cat"}
        self.enterContext(patch.object(tags, "dictionary", return_value=tags.TagIndex(names, names, {})))
        for answer, expected in (
            ("A cat.", "cat. A cat."),
            ("SCENE: A cat.", "cat. A cat."),
            ("TAGS: cat, fabricated", "cat."),
            ("TAGS: cat\nSCENE:", "cat."),
            ("TAGS: cat. It sleeps.", "cat. It sleeps."),
            ("cat, fabricated_tag. It sleeps.", "cat. It sleeps."),
            ("Here you go:\nTAGS: cat SCENE: It sleeps.", "cat. It sleeps."),
            ("**Tags:** cat\n### Description： It sleeps.", "cat. It sleeps."),
            ('{"TAGS":["cat"],"SCENE":"It sleeps."}', "cat. It sleeps."),
        ):
            with self.subTest(answer=answer), self.assertLogs(level="INFO") as logs:
                self.generate.return_value = ("<think>hidden</think>" + answer, "private")
                out = self.node.refine("", llm=object(), image=object(), preset=ref.ANIMA, stream_id="200:253")
                self.assertEqual(out[0], expected)
                self.assertIn("200:253", logs.output[0])
                self.assertIn(repr(answer), logs.output[0])
                self.assertNotIn("hidden", logs.output[0])
                self.assertNotIn("private", logs.output[0])

    def test_anima_unusable_answer_fallback(self):
        for answer in ("", None, "<think>only", "TAGS:\nSCENE:", '{"tags":', "[]"):
            with self.subTest(answer=answer), self.assertLogs(level="WARNING"):
                self.generate.return_value = (answer, "")
                out = self.node.refine("", llm=object(), image=object(), preset=ref.ANIMA, suffix="end")
                self.assertEqual(out[0], "end")
                self.assertEqual(json.loads(out[3])["fallback"], "original")
        self.generate.side_effect = ValueError("vision failure")
        with self.assertRaisesRegex(ValueError, "vision failure"):
            self.node.refine("", llm=object(), image=object(), preset=ref.ANIMA)

    def test_real_weight_repair(self):
        source = '@ink, (red_scarf:1.2), <lora:felt:0.7>, 29-летняя Ира слева, paper cutout, рядом с синим велосипедом, плакат «Лето». Без машин.'
        answer = '29-year-old Ira on the left, red_scarf:1.2, <lora:felt:0.7>, paper cutout, next to a blue bicycle, poster "Лето", no cars.'
        for output in (answer, "(red_scarf:1.2), " + answer):
            self.generate.return_value = (output, "")
            result = self.run_node(source)[0]
            self.assertIn("(red_scarf:1.2)",result)
            self.assertEqual(result.count("red_scarf:1.2"),1)
            self.assertIn("Лето",result)
            self.assertIn("Лето",self.generate.call_args.kwargs["prompt"].splitlines()[-1])

    def test_stream_context_is_per_execution_and_output_order_is_unchanged(self):
        result = self.node.execute(prompt="x", preset="Universal · Adaptive", llm=object(),
                                   unique_id="6:5:1", thinking=True)
        self.generate.assert_called_once()
        self.assertEqual(self.generate.call_args.kwargs["stream_id"], "6:5:1")
        self.assertEqual(result["ui"]["yp_thinking"], [result["result"][2]])
        self.assertEqual(result["result"][:3], ("Done.", "x", "notes"))
        self.assertEqual(len(result["result"]), 5)
        quiet = self.node.execute(prompt="x", preset="Universal · Adaptive", llm=object(),
                                  unique_id="7", thinking=False)
        self.assertNotIn("stream_id", self.generate.call_args.kwargs)
        self.assertEqual(quiet["ui"]["yp_thinking"], [""])
        self.assertEqual(quiet["result"][2], "notes")
        bypass = self.node.execute(prompt="x", enabled=False, thinking=True, unique_id="7")
        self.assertEqual(bypass["ui"]["yp_thinking"], [""])
        self.assertEqual(self.generate.call_count, 2)

    def test_visual_aliases_come_only_from_tags_field(self):
        canonical = {"china dress":"china_dress","double bun":"double_bun","earrings":"earrings"}
        lookup = dict(canonical, qipao="china_dress", **{"twin buns":"double_bun"})
        index = tags.TagIndex(canonical, lookup, {})
        scene = "The qipao has tiny amber stars. Her hair is in two buns."
        self.generate.return_value = ("TAGS: qipao, china_dress, twin buns, amber_stars\nSCENE: " + scene,
                                      "TAGS: earrings")
        with patch.object(tags, "dictionary", return_value=index):
            out = self.node.refine("", llm=object(), image=object(), thinking=True, preset=ref.ANIMA)
        self.generate.assert_called_once()
        self.assertEqual(out[0], "china dress, double bun. " + scene)
        self.assertEqual(out[2], "TAGS: earrings")
        info = json.loads(out[3])
        self.assertEqual(info["candidates"], 0)
        report = info["tagforge"]
        self.assertEqual(report["proposed"], ["qipao", "china_dress", "twin buns", "amber_stars"])
        self.assertEqual(report["accepted"], ["china dress", "double bun"])
        self.assertEqual(report["aliases"]["qipao"], "china_dress")
        self.assertEqual([r["reason"] for r in report["rejected"]], ["duplicate", "unknown_tag"])
        self.assertNotIn("use prose only", self.generate.call_args.kwargs["system_prompt"])

    def test_mixed_faithful_and_text_faithful_do_not_share_permissions(self):
        canonical = {k:k for k in ("dress","hat","earrings","solo","2girls","artist")}
        index = tags.TagIndex(canonical,dict(canonical, cap="hat"),{"artist":"artist"})
        self.generate.return_value = ("TAGS: dress, earrings, cap, 2girls, artist\nSCENE: A dress with earrings.", "")
        with patch.object(tags,"dictionary",return_value=index):
            for image in (None, object(), None):
                out = self.node.refine("solo, dress, no hat", preset=ref.ANIMA, llm=object(),
                                       image3=image, refinement_mode="Faithful")
                report = json.loads(out[3])["tagforge"]
                reasons = {r["tag"]:r["reason"] for r in report["rejected"]}
                self.assertEqual(report["visual"], image is not None)
                self.assertEqual(report["accepted"], ["solo","dress"] + (["earrings"] if image else []))
                if image:
                    self.assertEqual(reasons["cap"], "excluded_by_text")
                    self.assertEqual(reasons["2girls"], "conflicting_count")
                    self.assertEqual(reasons["artist"], "unrequested_identity")
                else:
                    self.assertEqual(reasons["earrings"], "not_offered")
        self.assertEqual(self.generate.call_count, 3)
        self.assertFalse(index.visual)

    def test_visual_empty_tags_use_scene_but_never_thinking(self):
        names = {"cat":"cat","dog":"dog"}
        index = tags.TagIndex(names,names,{})
        with patch.object(tags,"dictionary",return_value=index):
            self.generate.return_value = ("TAGS:\nSCENE: A cat.", "TAGS: dog")
            out = self.node.refine("", llm=object(), image=object(), preset=ref.ANIMA)
        self.assertEqual(out[0], "cat. A cat.")
        self.assertEqual(json.loads(out[3])["tagforge"]["accepted"], ["cat"])
        self.generate.assert_called_once()
