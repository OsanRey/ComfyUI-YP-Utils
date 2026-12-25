import importlib.util
import json
import pathlib
import sys
import types
import unittest
from unittest.mock import patch


SOURCE = pathlib.Path(__file__).resolve().parents[1] / "signal_link.py"
spec = importlib.util.spec_from_file_location("yp_signal_link_test", SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def entry(class_type, **inputs):
    return {"class_type": class_type, "inputs": inputs}


class SignalLinkTests(unittest.TestCase):
    def test_subgraph_fields_publish_literals_and_links(self):
        names = ["value", "value_2", "value_3", "value_4", "value_5"]
        ports = [{"id": "field:" + name, "input": name} for name in names]
        def mapping(role):
            return json.dumps({"version": 2, "role": role, "ports": ports})
        prompt = {
            "1:2": entry(module.SIGNAL, channel="test", port_map=mapping("INPUTS"),
                         value="", value_2=False, value_3="Anima", value_4=0, value_5=["seed", 0]),
            "3:4": entry(module.SIGNAL, channel="test", port_map=mapping("RECEIVER")),
            "3:5": entry("YP_PromptRefiner", prompt=["3:4", 0], enabled=["3:4", 1],
                         preset=["3:4", 2], max_length=["3:4", 3], seed=["3:4", 4]),
        }
        for _ in range(2):
            module.inject_signal_links({"prompt": prompt})
            for index, key in enumerate(names):
                self.assertEqual(prompt["3:4"]["inputs"][key], ["1:2", index])
        self.assertEqual(module.prompt_without_signals(prompt)["3:5"]["inputs"],
                         dict(prompt="", enabled=False, preset="Anima", max_length=0, seed=["seed", 0]))

    def test_skip_upstream_preserves_shared_processing_and_stops_at_ambiguity(self):
        class ImageSource:
            RETURN_TYPES = ("IMAGE",)
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {}}

        class Transform(ImageSource):
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"image": ("IMAGE",)}}

        class Blend(ImageSource):
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"a": ("IMAGE",), "b": ("IMAGE",)}}

        registry = types.SimpleNamespace(NODE_CLASS_MAPPINGS={
            "Source": ImageSource, "Transform": Transform, "Blend": Blend})
        for channel in ("", "IMAGES"):
            prompt = {
                "source": entry("Source"),
                "edit": entry("Transform", image=["source", 0]),
                "edit2": entry("Transform", image=["edit", 0]),
                "signal": entry(module.SIGNAL, channel=channel, bridge_id="@bridge_7", value=["edit2", 0]),
                "other": entry("SaveImage", images=["edit2", 0]),
                "receiver": entry(module.SIGNAL, channel=channel or "unused"),
                "sink": entry("SaveImage", images=["receiver", 0]),
                "panel": entry(module.CONTROL_PANEL, channels=json.dumps([
                    {"channel": channel or "@bridge_7", "mode": "BYPASS", "direction": "before"}]))}
            with patch.dict(sys.modules, {"nodes": registry}):
                module.inject_signal_links({"prompt": prompt})
                self.assertEqual(prompt["signal"]["inputs"]["value"], ["source", 0])
                self.assertEqual(prompt["other"]["inputs"]["images"], ["edit2", 0])
                self.assertEqual(prompt["edit2"]["inputs"]["image"], ["edit", 0])
                if channel:
                    self.assertEqual(prompt["receiver"]["inputs"]["value"], ["signal", 0])
                module.inject_signal_links({"prompt": prompt})
                self.assertEqual(prompt["signal"]["inputs"]["value"], ["source", 0])
                prompt["blend"] = entry("Blend", a=["source", 0], b=["edit", 0])
                self.assertEqual(module._skip_upstream(prompt, ["blend", 0]), ["blend", 0])

    def test_control_panel_is_output_node_without_data_outputs(self):
        self.assertTrue(module.SignalControlPanel.OUTPUT_NODE)
        self.assertEqual(module.SignalControlPanel.RETURN_TYPES, ())
        self.assertEqual(module.SignalControlPanel().run("[]"), ())

    def test_channel_bypass_removes_virtual_link_and_restores_it(self):
        def queued(mode, source="upstream"):
            return {"prompt": {
                "upstream": entry("TestSource", value=source),
                "sender": entry(module.SIGNAL, channel="UPSCALE", value=["upstream", 0]),
                "receiver": entry(module.SIGNAL, channel="UPSCALE"),
                "receiver2": entry(module.SIGNAL, channel="UPSCALE"),
                "sink": entry("TestSink", value=["receiver", 0]),
                "sink2": entry("TestSink", value=["receiver2", 0]),
                "panel": entry(module.CONTROL_PANEL, channels=json.dumps([
                    {"channel": " UPSCALE ", "mode": mode},
                ])),
            }}

        active = queued("ACTIVE")
        module.inject_signal_links(active)
        self.assertEqual(active["prompt"]["receiver"]["inputs"]["value"], ["sender", 0])
        self.assertEqual(active["prompt"]["receiver2"]["inputs"]["value"], ["sender", 0])
        bypass = queued("BYPASS")
        module.inject_signal_links(bypass)
        self.assertNotIn("receiver", bypass["prompt"])
        self.assertNotIn("receiver2", bypass["prompt"])
        self.assertNotIn("sink", bypass["prompt"])
        self.assertNotIn("sink2", bypass["prompt"])
        self.assertIn("panel", bypass["prompt"])
        self.assertEqual(bypass["prompt"]["sender"]["inputs"]["value"], ["upstream", 0])
        restored = queued("ACTIVE", "new upstream")
        module.inject_signal_links(restored)
        self.assertEqual(restored["prompt"]["receiver"]["inputs"]["value"], ["sender", 0])
        self.assertEqual(restored["prompt"]["upstream"]["inputs"]["value"], "new upstream")

    def test_bypass_prunes_entire_exclusive_image_chain(self):
        def queued(mode):
            return {"prompt": {
                "image": entry("ImageSource"),
                "sender": entry(module.SIGNAL, channel="TEST", value=["image", 0]),
                "receiver": entry(module.SIGNAL, channel="TEST"),
                "test": entry("TestNode", image=["receiver", 0]),
                "save": entry("SaveImage", images=["test", 0]),
                "panel": entry(module.CONTROL_PANEL, channels=json.dumps([
                    {"channel": "TEST", "mode": mode},
                ])),
            }}

        on = queued("ACTIVE")
        module.inject_signal_links(on)
        self.assertEqual(on["prompt"]["receiver"]["inputs"]["value"], ["sender", 0])
        self.assertIn("save", on["prompt"])

        off = queued("BYPASS")
        module.inject_signal_links(off)
        for node_id in ("receiver", "test", "save"):
            self.assertNotIn(node_id, off["prompt"])
        self.assertIn("panel", off["prompt"])
        self.assertFalse(any(
            isinstance(value, list) and value[0] in ("receiver", "test", "save")
            for node in off["prompt"].values()
            for value in node["inputs"].values()
        ))

        again = queued("ACTIVE")
        module.inject_signal_links(again)
        self.assertIn("save", again["prompt"])

    def test_shared_optional_input_survives_with_active_branch(self):
        class Join:
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"image": ("IMAGE",)},
                        "optional": {"overlay": ("IMAGE",)}}

        fake_nodes = types.SimpleNamespace(NODE_CLASS_MAPPINGS={"Join": Join})
        prompt = {
            "sender": entry(module.SIGNAL, channel="X", value=["source", 0]),
            "receiver": entry(module.SIGNAL, channel="X"),
            "active": entry("ImageSource"),
            "join": entry("Join", image=["active", 0], overlay=["receiver", 0]),
            "save": entry("SaveImage", images=["join", 0]),
            "panel": entry(module.CONTROL_PANEL, channels='[{"channel":"X","mode":"BYPASS"}]'),
        }
        with patch.dict(sys.modules, {"nodes": fake_nodes}):
            module.inject_signal_links({"prompt": prompt})
        self.assertNotIn("receiver", prompt)
        self.assertIn("join", prompt)
        self.assertNotIn("overlay", prompt["join"]["inputs"])
        self.assertEqual(prompt["join"]["inputs"]["image"], ["active", 0])
        self.assertIn("save", prompt)

    def test_shared_required_input_is_pruned_and_partial_target_is_replaced(self):
        class Join:
            @classmethod
            def INPUT_TYPES(cls):
                return {"required": {"image": ("IMAGE",), "overlay": ("IMAGE",)}}

        fake_nodes = types.SimpleNamespace(NODE_CLASS_MAPPINGS={"Join": Join})
        request = {"prompt": {
            "sender": entry(module.SIGNAL, channel="X", value=["source", 0]),
            "receiver": entry(module.SIGNAL, channel="X"),
            "active": entry("ImageSource"),
            "join": entry("Join", image=["active", 0], overlay=["receiver", 0]),
            "save": entry("SaveImage", images=["join", 0]),
            "panel": entry(module.CONTROL_PANEL, channels='[{"channel":"X","mode":"BYPASS"}]'),
        }, "partial_execution_targets": ["save"]}
        with patch.dict(sys.modules, {"nodes": fake_nodes}):
            module.inject_signal_links(request)
        for node_id in ("receiver", "join", "save"):
            self.assertNotIn(node_id, request["prompt"])
        self.assertEqual(request["partial_execution_targets"], ["panel"])

    def test_flattened_subgraph_ids_and_other_channel_stay_independent(self):
        prompt = {
            "1:sub:sender": entry(module.SIGNAL, channel="OFF", value=["image", 0]),
            "2:sub:receiver": entry(module.SIGNAL, channel="OFF"),
            "2:sub:process": entry("Process", image=["2:sub:receiver", 0]),
            "2:sub:save": entry("Save", image=["2:sub:process", 0]),
            "3:sub:sender": entry(module.SIGNAL, channel="ON", value=["other", 0]),
            "4:sub:receiver": entry(module.SIGNAL, channel="ON"),
            "4:sub:save": entry("Save", image=["4:sub:receiver", 0]),
            "panel": entry(module.CONTROL_PANEL, channels=json.dumps([
                {"channel": "OFF", "mode": "BYPASS"},
                {"channel": "ON", "mode": "ACTIVE"},
            ])),
        }
        module.inject_signal_links({"prompt": prompt})
        for node_id in ("2:sub:receiver", "2:sub:process", "2:sub:save"):
            self.assertNotIn(node_id, prompt)
        self.assertEqual(prompt["4:sub:receiver"]["inputs"]["value"],
                         ["3:sub:sender", 0])
        self.assertIn("4:sub:save", prompt)

    def test_control_conflict_and_other_channel(self):
        prompt = {
            "a": entry(module.SIGNAL, channel="X", value=["up", 0]),
            "b": entry(module.SIGNAL, channel="X"),
            "c": entry(module.SIGNAL, channel="Y", value=["up2", 0]),
            "d": entry(module.SIGNAL, channel="Y"),
            "sink_x": entry("Sink", value=["b", 0]),
            "sink_y": entry("Sink", value=["d", 0]),
            "panel1": entry(module.CONTROL_PANEL, channels=json.dumps([
                {"channel": "X", "mode": "ACTIVE"},
            ])),
            "panel2": entry(module.CONTROL_PANEL, channels=json.dumps([
                {"channel": "X", "mode": "BYPASS"},
            ])),
        }
        module.inject_signal_links({"prompt": prompt})
        self.assertNotIn("value", prompt["b"]["inputs"])
        self.assertEqual(prompt["b"]["inputs"]["signal_mode"], "CONFLICT")
        self.assertEqual(prompt["d"]["inputs"]["value"], ["c", 0])

    def test_one_node_has_input_and_output(self):
        self.assertEqual(module.Signal.INPUT_TYPES()["optional"]["value"][0], "*")
        self.assertEqual(module.Signal.RETURN_NAMES[0], "value")
        self.assertEqual(module.Signal.RETURN_NAMES[1], "value_2")
        self.assertEqual(len(module.Signal.RETURN_TYPES), module.MAX_SIGNAL_OUTPUTS)
        self.assertTrue(all(type_ == "*" for type_ in module.Signal.RETURN_TYPES))

    def test_distinct_ports_resolve_by_identity_not_label_or_position(self):
        def mapping(role, ports):
            return json.dumps({"version": 2, "role": role, "ports": ports})
        def queued(mode):
            return {"prompt": {
                "sender": entry(module.SIGNAL, channel="X", value=["stack", 0], value_3=["words", 0],
                    port_map=mapping("SOURCE", [{"id":"stack", "input":"value"}, {"id":"words", "input":"value_3"}])),
                "receiver": entry(module.SIGNAL, channel="X", port_map=mapping("RECEIVER", [
                    {"id":"words", "input":"value"}, {"id":"stack", "input":"value_2"}])),
                "a": entry("TestSink", value=["receiver", 0]),
                "b": entry("TestSink", value=["receiver", 1]),
                "panel": entry(module.CONTROL_PANEL, channels=json.dumps([{"channel":"X", "mode":mode}])),
            }}
        active = queued("ACTIVE")
        module.inject_signal_links(active)
        self.assertEqual(active["prompt"]["receiver"]["inputs"]["value"], ["sender", 1])
        self.assertEqual(active["prompt"]["receiver"]["inputs"]["value_2"], ["sender", 0])
        module.inject_signal_links(active)  # injected inputs must not become a second source
        self.assertEqual(active["prompt"]["receiver"]["inputs"]["value"], ["sender", 1])
        bypass = queued("BYPASS")
        module.inject_signal_links(bypass)
        for node in ("receiver", "a", "b"):
            self.assertNotIn(node, bypass["prompt"])

    def test_relay_returns_separate_objects_and_no_unexposed_duplicates(self):
        stack, words, model = [("lora", 1.0)], "triggers", object()
        spec = json.dumps({"version":2,"role":"SOURCE","ports":[
            {"id":"a","input":"value"},{"id":"b","input":"value_3"},{"id":"c","input":"value_4"}]})
        result = module.Signal().relay("Lora", value=stack, value_3=words, value_4=model, port_map=spec)
        self.assertIs(result[0], stack)
        self.assertIs(result[1], words)
        self.assertIs(result[2], model)
        self.assertTrue(all(value is None for value in result[3:]))

    def test_receiver_discards_stale_literal_inputs_for_missing_port(self):
        spec = json.dumps({"version":2,"role":"RECEIVER","ports":[{"id":"removed","input":"value"}]})
        prompt = {
            "source": entry(module.SIGNAL, channel="X", value=["image",0]),
            "receiver": entry(module.SIGNAL, channel="X", value="stale", port_map=spec),
            "sink": entry("TestSink", value=["receiver",0]),
        }
        module.inject_signal_links({"prompt":prompt})
        self.assertNotIn("value", prompt["receiver"]["inputs"])

    def test_local_bridge_off_prunes_all_ports_and_adds_noop_anchor(self):
        def queued(mode):
            return {"prompt": {
                "source": entry("TestSource"),
                "bridge": entry(module.SIGNAL, channel="", bridge_mode=mode, bridge_id="@bridge_1",
                    value=["source", 0], value_2=["source", 1],
                    port_map=json.dumps({"version":2,"role":"SOURCE","ports":[
                        {"id":"a","input":"value"},{"id":"b","input":"value_2"}]})),
                "one": entry("Sink", value=["bridge", 0]),
                "two": entry("Sink", value=["bridge", 1]),
                "end": entry("Sink", value=["two", 0]),
            }, "partial_execution_targets": ["end"]}
        active = queued("ON")
        module.inject_signal_links(active)
        self.assertIn("end", active["prompt"])
        off = queued("OFF")
        module.inject_signal_links(off)
        for name in ("bridge", "one", "two", "end"):
            self.assertNotIn(name, off["prompt"])
        self.assertEqual(off["prompt"]["__yp_signal_off__"]["class_type"], module.CONTROL_PANEL)
        self.assertEqual(off["partial_execution_targets"], ["__yp_signal_off__"])
        restored = queued("ON")
        module.inject_signal_links(restored)
        self.assertEqual(restored["prompt"]["two"]["inputs"]["value"], ["bridge", 1])

    def test_local_bridge_panel_target_overrides_local_switch_independently(self):
        prompt = {
            "one": entry(module.SIGNAL, channel="", bridge_mode="ON", bridge_id="@bridge_1", value=["up", 0]),
            "two": entry(module.SIGNAL, channel="", bridge_mode="OFF", bridge_id="@bridge_2", value=["up", 1]),
            "named": entry(module.SIGNAL, channel="X", bridge_mode="OFF", bridge_id="@bridge_3", value=["up", 2]),
            "sink1": entry("Sink", value=["one", 0]),
            "sink2": entry("Sink", value=["two", 0]),
            "panel": entry(module.CONTROL_PANEL, channels=json.dumps([
                {"channel":"@bridge_1","mode":"BYPASS"},
                {"channel":"@bridge_2","mode":"ACTIVE"},
            ])),
        }
        module.inject_signal_links({"prompt":prompt})
        self.assertNotIn("one", prompt)
        self.assertNotIn("sink1", prompt)
        self.assertIn("two", prompt)
        self.assertIn("sink2", prompt)
        self.assertIn("named", prompt)

    def test_local_control_conflict_blocks_even_with_physical_value(self):
        prompt = {
            "bridge": entry(module.SIGNAL, channel="", bridge_id="@bridge_1", value=["up",0]),
            "panel1": entry(module.CONTROL_PANEL, channels='[{"channel":"@bridge_1","mode":"BYPASS"}]'),
            "panel2": entry(module.CONTROL_PANEL, channels='[{"channel":"@bridge_1","mode":"ACTIVE"}]'),
        }
        module.inject_signal_links({"prompt":prompt})
        self.assertEqual(prompt["bridge"]["inputs"]["signal_mode"], "CONFLICT")
        class Blocker:
            def __init__(self, reason): self.reason = reason
        utils = types.SimpleNamespace(ExecutionBlocker=Blocker)
        with patch.dict(sys.modules, {"comfy_execution": types.ModuleType("comfy_execution"),
                                     "comfy_execution.graph_utils": utils}):
            output = module.Signal().relay("", value=object(), signal_mode="CONFLICT")[0]
            self.assertIsInstance(output, Blocker)

    def test_one_source_fans_out_with_real_prompt_links(self):
        prompt = {
            "source": entry("TestSource"),
            "7:signal": entry(module.SIGNAL, channel="  БАНАН  ", value=["source", 0]),
            "9:signal": entry(module.SIGNAL, channel="БАНАН"),
            "10:signal": entry(module.SIGNAL, channel=" БАНАН "),
            "sink1": entry("TestSink", value=["9:signal", 0]),
            "sink2": entry("TestSink", value=["10:signal", 0]),
        }
        module.inject_signal_links({"prompt": prompt})
        self.assertEqual(prompt["9:signal"]["inputs"]["value"], ["7:signal", 0])
        self.assertEqual(prompt["10:signal"]["inputs"]["value"], ["7:signal", 0])
        self.assertEqual(prompt["7:signal"]["inputs"]["value"], ["source", 0])
        self.assertEqual(prompt["7:signal"]["inputs"]["channel"], "БАНАН")

    def test_conflict_and_source_disconnection(self):
        def queued(second_connected=True, first_connected=True):
            first = {"channel": "CAMERA"}
            second = {"channel": "CAMERA"}
            if first_connected:
                first["value"] = ["a", 0]
            if second_connected:
                second["value"] = ["b", 0]
            return {"prompt": {
                "one": entry(module.SIGNAL, **first),
                "two": entry(module.SIGNAL, **second),
                "receiver": entry(module.SIGNAL, channel="CAMERA"),
                "sink": entry("TestSink", value=["receiver", 0]),
            }}

        conflict = queued()
        module.inject_signal_links(conflict)
        self.assertNotIn("value", conflict["prompt"]["receiver"]["inputs"])

        unique = queued(second_connected=False)
        module.inject_signal_links(unique)
        self.assertEqual(unique["prompt"]["receiver"]["inputs"]["value"], ["one", 0])

        missing = queued(second_connected=False, first_connected=False)
        module.inject_signal_links(missing)
        self.assertNotIn("value", missing["prompt"]["receiver"]["inputs"])

    def test_channels_are_case_sensitive_and_request_scoped(self):
        first = {"prompt": {
            "source": entry(module.SIGNAL, channel="Camera", value=["up", 0]),
            "receiver": entry(module.SIGNAL, channel="CAMERA"),
            "sink": entry("TestSink", value=["receiver", 0]),
        }}
        second = {"prompt": {
            "receiver": entry(module.SIGNAL, channel="Camera"),
            "sink": entry("TestSink", value=["receiver", 0]),
        }}
        module.inject_signal_links(first)
        module.inject_signal_links(second)
        self.assertNotIn("value", first["prompt"]["receiver"]["inputs"])
        self.assertNotIn("value", second["prompt"]["receiver"]["inputs"])

    def test_unconnected_signal_stays_idle(self):
        prompt = {
            "source": entry(module.SIGNAL, channel="X", value=["up", 0]),
            "idle": entry(module.SIGNAL, channel="X"),
            "sink": entry("TestSink", value=["source", 0]),
        }
        module.inject_signal_links({"prompt": prompt})
        self.assertNotIn("value", prompt["idle"]["inputs"])

    def test_passthrough_identity_including_none(self):
        for value in ["text", object(), {"samples": object()}, None]:
            with self.subTest(value=value):
                result = module.Signal().relay("x", value)
                self.assertEqual(len(result), module.MAX_SIGNAL_OUTPUTS)
                self.assertIs(result[0], value)
                self.assertTrue(all(output is None for output in result[1:]))

    def test_missing_source_blocks_instead_of_reusing_value(self):
        graph_utils = types.ModuleType("comfy_execution.graph_utils")

        class Blocker:
            def __init__(self, reason):
                self.reason = reason

        graph_utils.ExecutionBlocker = Blocker
        package = types.ModuleType("comfy_execution")
        old_package = sys.modules.get("comfy_execution")
        old_utils = sys.modules.get("comfy_execution.graph_utils")
        sys.modules["comfy_execution"] = package
        sys.modules["comfy_execution.graph_utils"] = graph_utils
        try:
            result = module.Signal().relay("CAMERA")[0]
            self.assertIsInstance(result, Blocker)
            self.assertIn("CAMERA", result.reason)
        finally:
            if old_package is None:
                del sys.modules["comfy_execution"]
            else:
                sys.modules["comfy_execution"] = old_package
            if old_utils is None:
                del sys.modules["comfy_execution.graph_utils"]
            else:
                sys.modules["comfy_execution.graph_utils"] = old_utils


class SignalMetadataTests(unittest.TestCase):
    def test_multi_port_chains_are_flattened_without_mutating_execution(self):
        import copy
        spec = json.dumps({"version": 2, "role": "SOURCE", "ports": [
            {"id": "a", "input": "value_2"}, {"id": "b", "input": "value"}]})
        prompt = {
            "source": entry("LoraStacker", text="lora"),
            "sender": entry(module.SIGNAL, channel="lora", port_map=spec,
                            value=["source", 1], value_2=["source", 0]),
            "receiver": entry(module.SIGNAL, channel="lora", value=["sender", 1]),
            "sink": entry("Sink", stack=["sender", 0], text=["receiver", 0]),
            "panel": entry(module.CONTROL_PANEL, channels="[]"),
        }
        original = copy.deepcopy(prompt)
        clean = module.prompt_without_signals(prompt)
        self.assertEqual(set(clean), {"source", "sink"})
        self.assertEqual(clean["sink"]["inputs"], {"stack": ["source", 0], "text": ["source", 1]})
        self.assertEqual(prompt, original)

    def test_real_png_prompt_cleaned_workflow_preserved_and_hook_idempotent(self):
        from PIL import Image, PngImagePlugin
        import io
        prompt = {"18:1": entry("Source"),
                  "18:2": entry(module.SIGNAL, channel="image", value=["18:1", 0]),
                  "3": entry("SaveImage", images=["18:2", 0]),
                  "4": entry(module.CONTROL_PANEL, channels="[]")}
        workflow = {"nodes": [{"id": 2, "type": module.SIGNAL,
                                "widgets_values": ["image"]}]}
        with patch.object(PngImagePlugin.PngInfo, "add_text", PngImagePlugin.PngInfo.add_text):
            module.install_signal_metadata_filter()
            first = PngImagePlugin.PngInfo.add_text
            module.install_signal_metadata_filter()
            self.assertIs(first, PngImagePlugin.PngInfo.add_text)
            metadata = PngImagePlugin.PngInfo()
            metadata.add_text("prompt", json.dumps(prompt), zip=True)
            metadata.add_text("workflow", json.dumps(workflow))
            stream = io.BytesIO()
            Image.new("RGB", (8, 8)).save(stream, format="PNG", pnginfo=metadata)
            stream.seek(0)
            with Image.open(stream) as result:
                self.assertEqual(json.loads(result.info["workflow"]), workflow)
                saved = json.loads(result.info["prompt"])
                self.assertEqual(set(saved), {"18:1", "3"})
                self.assertEqual(saved["3"]["inputs"]["images"], ["18:1", 0])

    def test_non_signal_prompt_and_malformed_chain_are_preserved(self):
        ordinary = {"1": entry("Source", text="NaN")}
        self.assertIs(module.prompt_without_signals(ordinary), ordinary)
        broken = {"1": entry(module.SIGNAL, value=["1", 0]),
                  "2": entry("Sink", value=["1", 0])}
        self.assertIs(module.prompt_without_signals(broken), broken)


if __name__ == "__main__":
    unittest.main()
