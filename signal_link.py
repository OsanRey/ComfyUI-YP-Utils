"""Workflow-local named signals backed by ordinary ComfyUI dependencies."""

from collections import defaultdict
import json
import copy
from functools import wraps


SIGNAL = "YP_Signal"
CONTROL_PANEL = "YP_SignalControlPanel"
MAX_SIGNAL_OUTPUTS = 64


def _channel(value):
    return value.strip() if isinstance(value, str) else ""


def _is_link(value):
    return isinstance(value, list) and len(value) == 2 and isinstance(value[1], int)


def _control_modes(prompt):
    modes = {}
    for node in prompt.values():
        if not isinstance(node, dict) or node.get("class_type") != CONTROL_PANEL:
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        raw = inputs.get("channels", "[]")
        try:
            rows = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError):
            continue
        if not isinstance(rows, list):
            continue
        for row in rows:
            if not isinstance(row, dict):
                continue
            name = _channel(row.get("channel"))
            if not name:
                continue
            mode = row.get("mode", "ACTIVE")
            mode = mode if mode in ("ACTIVE", "BYPASS") else "ACTIVE"
            if mode == "BYPASS" and row.get("direction") == "before":
                mode = "SKIP"
            if name in modes and modes[name] != mode:
                modes[name] = "CONFLICT"
            else:
                modes.setdefault(name, mode)
    return modes


def _skip_upstream(prompt, link):
    """Follow unique same-type inputs; never mutate a shared processing node."""
    seen = set()
    while _is_link(link) and str(link[0]) not in seen:
        node_id = str(link[0])
        seen.add(node_id)
        node = prompt.get(node_id, {})
        if node.get("class_type") in (SIGNAL, CONTROL_PANEL):
            break
        try:
            import nodes
            cls = nodes.NODE_CLASS_MAPPINGS[node["class_type"]]
            output_type = cls.RETURN_TYPES[link[1]]
            if not isinstance(output_type, str) or output_type == "*" or getattr(cls, "OUTPUT_NODE", False):
                break
            schema = cls.INPUT_TYPES()
            types = {**schema.get("required", {}), **schema.get("optional", {})}
            candidates = []
            for name, value in node.get("inputs", {}).items():
                if not _is_link(value) or types.get(name, (None,))[0] != output_type:
                    continue
                origin = nodes.NODE_CLASS_MAPPINGS[prompt[str(value[0])]["class_type"]]
                if origin.RETURN_TYPES[value[1]] == output_type:
                    candidates.append(value)
            if len(candidates) != 1 or str(candidates[0][0]) in seen:
                break
            link = candidates[0]
        except (ImportError, AttributeError, KeyError, TypeError, ValueError, IndexError):
            break
    return link


def _optional_inputs(node):
    """Look up the live ComfyUI schema; unknown inputs are treated as required."""
    try:
        import nodes

        node_class = nodes.NODE_CLASS_MAPPINGS[node["class_type"]]
        return set(node_class.INPUT_TYPES().get("optional", {}))
    except (ImportError, AttributeError, KeyError, TypeError, ValueError):
        return set()


def _prune_bypassed_branch(request, prompt, bypassed):
    """Remove bypassed receivers and nodes that cannot run without them.

    An optional input can be dropped if another live link still feeds the
    consumer. A required input cannot: the consumer and its dependents are
    removed. This runs before ComfyUI validates or queues the prompt.
    """
    removed = set(bypassed)
    optional_cache = {}
    changed = True
    while changed:
        changed = False
        for node_id, node in prompt.items():
            if node_id in removed or not isinstance(node, dict):
                continue
            inputs = node.get("inputs")
            if not isinstance(inputs, dict):
                continue
            lost = [name for name, value in inputs.items()
                    if _is_link(value) and str(value[0]) in removed]
            if not lost:
                continue
            class_type = node.get("class_type")
            if class_type not in optional_cache:
                optional_cache[class_type] = _optional_inputs(node)
            optional = optional_cache[class_type]
            live_links = any(_is_link(value) and str(value[0]) not in removed
                             for value in inputs.values())
            if not live_links or any(name not in optional for name in lost):
                removed.add(str(node_id))
                changed = True
            else:
                for name in lost:
                    inputs.pop(name)

    for node_id in removed:
        prompt.pop(node_id, None)

    targets = request.get("partial_execution_targets")
    if isinstance(targets, list):
        remaining = [target for target in targets if str(target) not in removed]
        if not remaining:
            remaining = [node_id for node_id, node in prompt.items()
                         if isinstance(node, dict)
                         and node.get("class_type") == CONTROL_PANEL]
        request["partial_execution_targets"] = remaining


def _value_name(index):
    return "value" if index == 0 else f"value_{index + 1}"


def prompt_without_signals(prompt):
    """Flatten passthrough links in a metadata copy, never in execution state."""
    if not isinstance(prompt, dict):
        return prompt
    services = {SIGNAL, CONTROL_PANEL}
    if not any(isinstance(node, dict) and node.get("class_type") in services
               for node in prompt.values()):
        return prompt

    def resolve(value, visited):
        if not _is_link(value):
            return value
        identity = str(value[0])
        node = prompt.get(identity, prompt.get(value[0]))
        if not isinstance(node, dict) or node.get("class_type") != SIGNAL:
            return value
        marker = (identity, value[1])
        if marker in visited:
            raise ValueError("Signal cycle in metadata")
        inputs = node.get("inputs", {})
        spec = _port_map(inputs)
        if spec:
            if not 0 <= value[1] < len(spec["ports"]):
                raise ValueError("Missing Signal port in metadata")
            name = spec["ports"][value[1]]["input"]
        else:
            if value[1] != 0:
                raise ValueError("Missing legacy Signal port in metadata")
            name = "value"
        if name not in inputs:
            raise ValueError("Missing Signal value in metadata")
        return resolve(inputs[name], visited | {marker})

    cleaned = copy.deepcopy(prompt)
    try:
        for identity, node in list(cleaned.items()):
            if not isinstance(node, dict):
                continue
            if node.get("class_type") in services:
                del cleaned[identity]
                continue
            node["inputs"] = {name: copy.deepcopy(resolve(value, set()))
                              for name, value in node.get("inputs", {}).items()}
    except ValueError:
        # A malformed prompt must not prevent saving the image.
        return prompt
    return cleaned


def install_signal_metadata_filter():
    """Filter only PNG prompt text, including PNGs saved by custom savers."""
    from PIL.PngImagePlugin import PngInfo
    original = PngInfo.add_text
    if getattr(original, "_yp_signal_metadata_filter", False):
        return

    @wraps(original)
    def add_text(self, key, value, *args, **kwargs):
        if key == "prompt" and isinstance(value, str):
            try:
                parsed = json.loads(value)
                cleaned = prompt_without_signals(parsed)
                if cleaned is not parsed:
                    value = json.dumps(cleaned)
            except (ValueError, TypeError, RecursionError):
                pass
        return original(self, key, value, *args, **kwargs)

    add_text._yp_signal_metadata_filter = True
    PngInfo.add_text = add_text


def _port_map(inputs):
    raw = inputs.get("port_map")
    try:
        spec = json.loads(raw) if isinstance(raw, str) else raw
    except (TypeError, ValueError):
        return None
    if not isinstance(spec, dict) or spec.get("version") != 2:
        return None
    raw_ports = spec.get("ports")
    if not isinstance(raw_ports, list) or len(raw_ports) > MAX_SIGNAL_OUTPUTS:
        return None
    ports, seen = [], set()
    names = {_value_name(i) for i in range(MAX_SIGNAL_OUTPUTS)}
    for port in raw_ports:
        if not isinstance(port, dict):
            return None
        identity, name = port.get("id"), port.get("input")
        if not isinstance(identity, str) or not identity or identity in seen or name not in names:
            return None
        seen.add(identity)
        ports.append({"id": identity, "input": name})
    return {"role": spec.get("role"), "ports": ports}


def _ensure_execution_anchor(prompt):
    """An entirely disabled local branch is a valid no-op queue request."""
    try:
        import nodes
        classes = nodes.NODE_CLASS_MAPPINGS
    except (ImportError, AttributeError):
        classes = {}
    for node in prompt.values():
        if not isinstance(node, dict):
            continue
        kind = node.get("class_type")
        if kind == CONTROL_PANEL or getattr(classes.get(kind), "OUTPUT_NODE", False):
            return None
    identity = "__yp_signal_off__"
    while identity in prompt:
        identity += "_"
    prompt[identity] = {"class_type": CONTROL_PANEL, "inputs": {"channels": "[]"},
                        "_meta": {"title": "Signal OFF"}}
    return identity


def inject_signal_links(request):
    """Resolve workflow-local channels by persistent port IDs, before validation.

    Physical links and promoted subgraph fields publish values. Receiver dependencies are
    rebuilt on every request, including when this handler is called twice.
    ComfyUI has already flattened Subgraph execution instances at this point.
    """
    prompt = request.get("prompt") if isinstance(request, dict) else None
    if not isinstance(prompt, dict):
        return request
    modes = _control_modes(prompt)
    used_outputs = {
        str(value[0])
        for node in prompt.values() if isinstance(node, dict)
        for inputs in [node.get("inputs")] if isinstance(inputs, dict)
        for value in inputs.values() if _is_link(value)
    }
    names = [_value_name(i) for i in range(MAX_SIGNAL_OUTPUTS)]
    sources, receivers = defaultdict(list), []
    local_bypassed = set()
    for node_id, node in prompt.items():
        if not isinstance(node, dict) or node.get("class_type") != SIGNAL:
            continue
        inputs = node.get("inputs")
        if not isinstance(inputs, dict):
            continue
        name = _channel(inputs.get("channel"))
        inputs["channel"] = name
        local_mode = None
        if not name:
            identity = _channel(inputs.get("bridge_id"))
            local_mode = modes.get(identity) if identity.startswith("@bridge_") else None
            local_mode = local_mode or ("BYPASS" if inputs.get("bridge_mode") == "OFF" else "ACTIVE")
            if local_mode == "BYPASS":
                local_bypassed.add(str(node_id))
        spec = _port_map(inputs)
        receiving = spec is not None and spec["role"] == "RECEIVER"
        physical = [key for key in names if _is_link(inputs.get(key))] if not receiving else []
        # ComfyUI flattens an unconnected promoted subgraph widget to a
        # literal. Only the explicitly paired field sender can publish these.
        fields = {port["input"] for port in spec["ports"]
                  if isinstance(inputs.get(port["input"]), (str, int, float, bool))
                  } if spec and spec["role"] == "INPUTS" and name else set()
        if physical or fields:
            if (local_mode if not name else modes.get(name)) == "SKIP":
                for key in physical:
                    inputs[key] = _skip_upstream(prompt, inputs[key])
            ports = spec["ports"] if spec else [{"id": "legacy", "input": "value"}]
            published = {port["id"]: index for index, port in enumerate(ports)
                         if port["input"] in physical or port["input"] in fields}
            if name:
                sources[name].append((str(node_id), published))
            inputs.pop("signal_mode", None)
            if local_mode == "CONFLICT":
                inputs["signal_mode"] = "CONFLICT"
        else:
            # Never use an old injected dependency or literal cached value.
            for key in names:
                inputs.pop(key, None)
            if str(node_id) in used_outputs or receiving:
                receivers.append((str(node_id), inputs, spec))

    bypassed = set(local_bypassed)
    for node_id, inputs, spec in receivers:
        mode = modes.get(inputs["channel"], "ACTIVE")
        if mode == "SKIP":
            mode = "ACTIVE"  # Source ports now point to the unprocessed values.
        inputs["signal_mode"] = mode
        if mode == "BYPASS":
            bypassed.add(node_id)
            continue
        if mode != "ACTIVE":
            continue
        matching = sources.get(inputs["channel"], [])
        if len(matching) != 1:
            continue
        source_id, published = matching[0]
        ports = spec["ports"] if spec else [{"id": "legacy", "input": "value"}]
        for port in ports:
            index = published.get(port["id"])
            # Loading a legacy single-value receiver against a new source is
            # unambiguous only when that source publishes exactly one value.
            if index is None and spec is None and len(published) == 1:
                index = next(iter(published.values()))
            if index is not None:
                inputs[port["input"]] = [source_id, index]
    if bypassed:
        _prune_bypassed_branch(request, prompt, bypassed)
        if local_bypassed:
            anchor = _ensure_execution_anchor(prompt)
            if anchor and request.get("partial_execution_targets") == []:
                request["partial_execution_targets"] = [anchor]
    return request


class Signal:
    @classmethod
    def INPUT_TYPES(cls):
        optional = {_value_name(i): ("*", {"forceInput": True})
                    for i in range(MAX_SIGNAL_OUTPUTS)}
        optional.update({
            "signal_mode": ("STRING", {"default": "ACTIVE", "hidden": True}),
            "port_map": ("STRING", {"default": "", "hidden": True}),
            "bridge_mode": (["ON", "OFF"], {"default": "ON", "hidden": True}),
            "bridge_id": ("STRING", {"default": "", "hidden": True}),
        })
        return {"required": {
            "channel": ("STRING", {"default": "", "multiline": False}),
        }, "optional": optional}

    # Capacity only. The frontend exposes one output per published value.
    RETURN_TYPES = ("*",) * MAX_SIGNAL_OUTPUTS
    RETURN_NAMES = tuple(_value_name(i) for i in range(MAX_SIGNAL_OUTPUTS))
    FUNCTION = "relay"
    CATEGORY = "YP Utils/Signal Link"
    _MISSING = object()

    def relay(self, channel, value=_MISSING, signal_mode="ACTIVE", port_map="", bridge_mode="ON", bridge_id="", **kwargs):
        inputs = {"port_map": port_map, **kwargs}
        if value is not self._MISSING:
            inputs["value"] = value
        spec = _port_map(inputs)
        ports = spec["ports"] if spec else [{"id": "legacy", "input": "value"}]
        result = [None] * MAX_SIGNAL_OUTPUTS  # Unexposed capacity has no value.
        for index, port in enumerate(ports):
            data = inputs.get(port["input"], self._MISSING)
            if data is self._MISSING or signal_mode == "CONFLICT":
                from comfy_execution.graph_utils import ExecutionBlocker
                reason = ("is bypassed" if signal_mode == "BYPASS" else
                          "has conflicting control modes" if signal_mode == "CONFLICT" else
                          "has no unique source for this port")
                data = ExecutionBlocker(f"Signal channel {channel!r} {reason}")
            result[index] = data
        return tuple(result)


class SignalControlPanel:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "channels": ("STRING", {"default": "[]", "multiline": True}),
        }}

    RETURN_TYPES = ()
    FUNCTION = "run"
    OUTPUT_NODE = True
    CATEGORY = "YP Utils/Signal Link"

    def run(self, channels):
        return ()
