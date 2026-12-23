import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from universal_loader import UniversalLoader, family, recommend, model_choices, tensor_family, UNKNOWN


class HeaderTests(unittest.TestCase):
    def setUp(self):
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.path = Path(tmp) / "opaque.safetensors"

    def write(self, tensors, meta=None):
        data = {k: {"shape": v} for k, v in tensors.items()}
        data["__metadata__"] = meta or {}
        raw = json.dumps(data).encode()
        self.path.write_bytes(len(raw).to_bytes(8, "little") + raw + b"payload")

    def test_header_only_cache_and_replacement(self):
        self.write({"model.diffusion_model.txtfusion.projector.weight": [1,12]})
        stream = self.enterContext(self.path.open("rb"))
        with patch.object(Path, "open", return_value=stream) as opened:
            with patch.object(stream,"read",wraps=stream.read) as read:
                # Call the cached reader directly to exclude sidecar lookups.
                from universal_loader import inspect_header
                stat = self.path.stat()
                for _ in range(2):
                    self.assertEqual(inspect_header(self.path,stat.st_mtime_ns,stat.st_size),"Krea 2")
                self.assertEqual([c.args[0] for c in read.call_args_list],[8,stat.st_size-15])
                opened.assert_called_once()
        self.write({"net.llm_adapter.blocks.0.cross_attn.q_proj.weight":[2048,2048]})
        self.assertEqual(family(self.path,"krea2.safetensors"),"Anima")

    def test_anonymous_loras(self):
        for expected, layers in [
            ("Krea 2", {"lora_unet_blocks_12_attn_gate.lora_down.weight":[16,6144],
                        "lora_unet_blocks_12_attn_wk.lora_down.weight":[16,6144]}),
            ("MOSS Image", {"diffusion_model.layers.3.proj.ffn_down.lora_A.weight":[64,8192],
                            "diffusion_model.layers.3.proj.ffn_up_gate.lora_A.weight":[64,3072]}),
            ("Anima", {"blocks.9.cross_attn.k_proj.lora_A.weight":[16,1024],
                       "blocks.9.self_attn.q_proj.lora_A.weight":[16,2048]}),
            ("SDXL", {"lora_unet_down_blocks_1_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight":[8,2048]}),
            ("SD 1.5", {"unet.mid_block.transformer_blocks.0.attn2.to_v.lora_A.default.weight":[8,768]}),
            ("Krea 2", {f"blocks.0.{layer}.lokr_w1":[4,4] for layer in ("attn.gate","attn.wk","attn.wv","mlp.gate")}),
        ]:
            with self.subTest(expected=expected):
                self.write(layers)
                self.assertEqual(family(self.path,self.path.name),expected)

    def test_labels_and_ambiguous_weights(self):
        self.write({"transformer_blocks.0.attn2.to_k.weight":[320,2048]}, {"ss_base_model_version":"Pony"})
        self.assertEqual(family(self.path,self.path.name),"Pony")
        self.path.with_suffix(".metadata.json").write_text('{"base_model":"Illustrious"}')
        self.assertEqual(family(self.path,self.path.name),"Illustrious")
        self.path.with_suffix(".metadata.json").write_text('{"base_model":"Unknown"}')
        self.write({}, {"modelspec.architecture":"Krea-2/lora"})
        self.assertEqual(family(self.path,self.path.name),"Krea 2")
        self.assertFalse(tensor_family({"transformer_blocks.0.attn2.to_k.lora_up.weight":{"shape":[768,2048]}}))

    def test_broken_or_empty_files_fall_back(self):
        for raw in (b"", b"\xff"*8, (2).to_bytes(8,"little")+b"[]", (3).to_bytes(8,"little")+b"bad"):
            self.path.write_bytes(raw)
            self.assertEqual(family(self.path,self.path.name),UNKNOWN)
            self.assertEqual(family(self.path,"MOSS_image.safetensors"),"MOSS Image")


class CatalogTests(unittest.TestCase):
    def test_family_titles_preserve_source(self):
        models = {"CKPT | same.safetensors": "Anima", "UNET | same.safetensors": "Anima"}
        choices = model_choices(models)
        self.assertEqual(list(choices.values()), list(models))
        self.assertTrue(all(title.startswith("Anima · same") for title in choices))
        with patch("universal_loader.catalog", return_value=models):
            for value in [*models, *choices]:
                self.assertIs(UniversalLoader.VALIDATE_INPUTS(value), True)
            self.assertIsInstance(UniversalLoader.VALIDATE_INPUTS("UNET | missing"), str)

    def test_metadata_precedence_and_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "Anima.safetensors"
            meta = path.with_suffix(".metadata.json")
            meta.write_text('{"base_model":"Krea 2 Turbo"}')
            self.assertEqual(family(path, path.name), "Krea 2")
            meta.write_text("invalid")
            self.assertEqual(family(path, path.name), "Anima")
            path.with_suffix(".civitai.info").write_text('{"baseModel":"MOSS Image"}')
            self.assertEqual(family(path, path.name), "MOSS Image")
            self.assertEqual(family(None, "plain.safetensors"), UNKNOWN)

    def test_profiles(self):
        clips = ["qwen_3_06b_base.safetensors", "qwen3vl_4b_fp8_scaled.safetensors", "qwen3.5_9b.gguf"]
        vaes = ["flux2-vae_small.safetensors", "qwen_image_vae.safetensors"]
        for label, clip, vae in [("Anima", 0, 1), ("Krea 2", 1, 1), ("MOSS Image", 2, 0)]:
            hints = recommend(label, clips, vaes)
            self.assertEqual((hints["clip"], hints["vae"]), (clips[clip], vaes[vae]))


class LoadTests(unittest.TestCase):
    def setUp(self):
        self.nodes = n = Mock()
        paths = Mock(folder_names_and_paths={})
        paths.get_filename_list.return_value = ["qwen_3_06b_base.safetensors"]
        paths.get_full_path_or_raise.return_value = "Anima.safetensors"
        n.VAELoader.INPUT_TYPES.return_value = {"required":{"vae_name":(["qwen_image_vae.safetensors"],)}}
        n.CLIPLoader.INPUT_TYPES.return_value = {"required":{"type":(["stable_diffusion"],)}}
        n.DualCLIPLoader.INPUT_TYPES.return_value = {"required":{"type":(["flux"],)}}
        n.NODE_CLASS_MAPPINGS = {"CLIPLoader":n.CLIPLoader, "DualCLIPLoader":n.DualCLIPLoader}
        n.UNETLoader.return_value.load_unet.return_value = ("model",)
        n.VAELoader.return_value.load_vae.return_value = ("vae",)
        n.CLIPLoader.return_value.load_clip.return_value = ("clip",)
        n.DualCLIPLoader.return_value.load_clip.return_value = ("dual",)
        self.enterContext(patch.dict(sys.modules, nodes=n, folder_paths=paths))

    def test_embedded(self):
        vae = Mock()
        self.nodes.CheckpointLoaderSimple.return_value.load_checkpoint.return_value = ("m", "text", vae)
        self.assertEqual(UniversalLoader().load("CKPT | Anima.safetensors")[:3], ("m", "text", vae))
        self.nodes.CLIPLoader.assert_not_called()

    def test_empty_checkpoint_components(self):
        self.nodes.CheckpointLoaderSimple.return_value.load_checkpoint.return_value = ("m", None, Mock(first_stage_model=None))
        self.assertEqual(UniversalLoader().load("CKPT | Anima.safetensors")[:3], ("m", "clip", "vae"))

    def test_manual_dual_and_lora(self):
        apply = self.nodes.LoraLoader.return_value.load_lora
        apply.return_value = ("patched", "patched clip")
        result = UniversalLoader().load("UNET | unknown", "one", "two", "flux", "Off", "test", 0.6)
        self.assertEqual(result[:3], ("patched", "patched clip", None))
        apply.assert_called_once_with("model", "dual", "test", 0.6, 0.6)

    def test_friendly_title_loads_original_file(self):
        with patch("universal_loader.catalog", return_value={"UNET | Anima.safetensors": "Anima"}):
            result = UniversalLoader().load("Anima · Anima.safetensors")
        self.nodes.UNETLoader.return_value.load_unet.assert_called_once_with("Anima.safetensors", "default")
        self.assertNotIn("UNET", result[3])
        self.assertIn("LoRA — Off", result[3])

    def test_unknown_does_not_guess(self):
        with self.assertRaisesRegex(ValueError, "clip_type"):
            UniversalLoader().load("UNET | unknown")
        self.assertEqual(UniversalLoader().load("UNET | unknown", clip="Off", vae="Off")[:3], ("model", None, None))

    def test_stack_order_and_disabled(self):
        sys.modules["folder_paths"].get_filename_list.return_value = ["a","b"]
        apply = self.nodes.LoraLoader.return_value.load_lora
        apply.side_effect = [("one",None),("two",None)]
        stack = '[{"name":"b","strength":0.7},{"name":"missing","enabled":false},{"name":"a","strength":-0.2}]'
        output = UniversalLoader().load("UNET | test",clip="Off",vae="Off",lora_stack=stack)
        self.assertEqual(output[0],"two")
        self.assertEqual([c.args for c in apply.call_args_list],
                         [("model",None,"b",0.7,0.7),("one",None,"a",-0.2,-0.2)])
        self.assertNotIn("missing",output[3])

    def test_invalid_stack_before_loading(self):
        for raw in ['[{"name":"missing","strength":1}]','[{"name":"qwen_3_06b_base.safetensors","strength":11}]']:
            with self.assertRaises(ValueError):
                UniversalLoader().load("UNET | test",lora_stack=raw)
        self.nodes.UNETLoader.assert_not_called()

    def test_external_stack_after_manager_keeps_separate_clip_weight(self):
        sys.modules["folder_paths"].get_filename_list.return_value = ["a","b"]
        apply = self.nodes.LoraLoader.return_value.load_lora
        apply.side_effect = [("one","clip1"),("two","clip2")]
        result = UniversalLoader().load("UNET | test",clip="Off",vae="Off",
            lora_config='[{"name":"a","strength":0.5}]',lora_stack=[("b",0.7,-0.1)])
        self.assertEqual([c.args for c in apply.call_args_list],
                         [("model",None,"a",0.5,0.5),("one","clip1","b",0.7,-0.1)])
        self.assertEqual(result[:2],("two","clip2"))
        self.assertIn("CLIP × -0.1",result[3])
