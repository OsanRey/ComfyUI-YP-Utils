import gc
import sys

import comfy.model_management as mm

from .signal_link import Signal, SignalControlPanel, inject_signal_links, install_signal_metadata_filter
from .camera_stage import CameraStage, ApplyCameraStage, register_stage_routes
from .prompt_translator import PromptTranslator
from .prompt_refiner import PromptRefiner
from .latent_canvas import LatentCanvas
from .masterpiece_master import MasterpieceMaster, NegativeMaster, register_masterpiece_routes
from .moss_style import MOSSStyleBuilder, register_moss_routes
from .universal_loader import UniversalLoader


CATEGORY = "YP Utils"
MAX_PROMPTS = 24


def _clear_easyuse_cache():
    for module_name, module in list(sys.modules.items()):
        if module_name.endswith(".py.libs.cache") and hasattr(module, "remove_cache"):
            try:
                module.remove_cache("*")
                return
            except Exception as e:
                print(f"[YP Utils] Easy-Use cache cleanup skipped: {e}")


def _clean_memory():
    _clear_easyuse_cache()
    gc.collect()

    try:
        import torch
        try:
            if torch.cuda.is_available():
                torch.cuda.synchronize()
        except (AttributeError, OSError, RuntimeError) as e:
            print(f"[YP Utils] CUDA synchronize skipped: {e}")
    except (ImportError, OSError, RuntimeError):
        pass

    mm.unload_all_models()
    mm.soft_empty_cache()
    gc.collect()


class ConditionalCleanVRAM:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("*", {"forceInput": True}),
                "clean_memory": (["off", "on"], {"default": "off"}),
            }
        }

    RETURN_TYPES = ("*",)
    RETURN_NAMES = ("image",)
    FUNCTION = "run"
    CATEGORY = CATEGORY

    def run(self, image, clean_memory):
        if clean_memory == "on":
            _clean_memory()
        return (image,)


class PromptMonitor:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"forceInput": True}),
                "final_prompt": ("STRING", {"multiline": True, "default": ""}),
            }
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "show"
    OUTPUT_NODE = True
    CATEGORY = CATEGORY

    def show(self, text, final_prompt=""):
        if text is None:
            text = ""
        elif not isinstance(text, str):
            text = str(text)

        return {
            "ui": {"yp_prompt_monitor": [text]},
            "result": (text,),
        }


class UniversalBridge:
    """Pass a value through unchanged; the frontend specializes its sockets."""

    # Retained for already saved workflows. New bridges use Signal in LOCAL
    # mode, which adds per-bridge controls and downstream branch pruning.
    DEPRECATED = True

    @classmethod
    def INPUT_TYPES(cls):
        # The backend wildcard admits every ComfyUI value. The companion
        # frontend extension replaces both visible slot types with the source
        # type, including across a Subgraph boundary.
        return {"required": {"value": ("*", {"forceInput": True})}}

    RETURN_TYPES = ("*",)
    RETURN_NAMES = ("out",)
    FUNCTION = "forward"
    CATEGORY = CATEGORY

    def forward(self, value):
        return (value,)


class StringFunctionPlus:
    @classmethod
    def INPUT_TYPES(cls):
        required = {
            "prompt_count": (
                "INT",
                {
                    "default": 4,
                    "min": 1,
                    "max": MAX_PROMPTS,
                    "step": 1,
                },
            ),
            "separator": (
                ["comma", "newline", "space"],
                {"default": "comma"},
            ),
        }

        # The capacity is still 24, but prompt_N are OPTIONAL.
        # The frontend physically keeps only the active ones on the node,
        # so inactive fields are absent from workflow/PNG metadata and from
        # the Subgraph Fields editor.
        optional = {
            "clip": ("CLIP", {"tooltip": "Encode the positive and negative prompts."}),
        }

        for i in range(1, MAX_PROMPTS + 1):
            optional[f"prompt_{i}"] = (
                "STRING",
                {
                    "multiline": True,
                    "default": "",
                    "dynamicPrompts": True,
                },
            )

        # Legacy API/workflow input. New nodes omit its widget and socket.
        optional["lora_triggers"] = (
            "STRING",
            {
                "multiline": True,
                "default": "",
                "dynamicPrompts": True,
            },
        )
        optional["negative_rows"] = ("STRING", {"default": ""})
        optional["disabled_rows"] = (
            "STRING",
            {"default": "", "tooltip": "Internal state for per-row prompt enable switches."},
        )

        return {
            "required": required,
            "optional": optional,
        }

    RETURN_TYPES = ("STRING", "CONDITIONING", "STRING", "CONDITIONING")
    RETURN_NAMES = ("positive_text", "positive", "negative_text", "negative")
    FUNCTION = "combine"
    CATEGORY = CATEGORY

    @staticmethod
    def _separator_value(separator_name):
        if separator_name == "newline":
            return "\n"
        if separator_name == "space":
            return " "
        return ", "

    @staticmethod
    def _clean_piece(text, separator_value):
        if text is None:
            return ""
        if not isinstance(text, str):
            text = str(text)

        text = text.strip()
        if not text:
            return ""

        if separator_value == ", ":
            return text.strip(" \t,")
        if separator_value == "\n":
            return text.strip(" \t\r\n")
        return text.strip()

    @staticmethod
    def _ordered_prompt_names(inputs):
        # ComfyUI preserves API input insertion order when building kwargs.
        # The frontend puts the prompt inputs in their visible row order.
        for name in inputs:
            if name == "lora_triggers":
                yield name
                continue
            if not name.startswith("prompt_"):
                continue
            try:
                index = int(name.split("_", 1)[1])
            except (TypeError, ValueError):
                continue
            if 1 <= index <= MAX_PROMPTS:
                yield name

    @staticmethod
    def _row_names(rows):
        valid = {f"prompt_{i}" for i in range(1, MAX_PROMPTS + 1)}
        valid.add("lora_triggers")
        return {
            name.strip()
            for name in str(rows or "").split(",")
            if name.strip() in valid
        }

    @classmethod
    def IS_CHANGED(cls, prompt_count, separator, clip=None, disabled_rows="", negative_rows="", **kwargs):
        # Input values alone do not change when the same fields are reordered.
        # Include their order in ComfyUI's cache key so combine runs again.
        order = ",".join(cls._ordered_prompt_names(kwargs))
        disabled = ",".join(sorted(cls._row_names(disabled_rows)))
        negative = ",".join(sorted(cls._row_names(negative_rows)))
        if disabled:
            order += f"|disabled:{disabled}"
        if negative:
            order += f"|negative:{negative}"
        return order

    def combine(self, prompt_count, separator, clip=None, disabled_rows="", negative_rows="", **kwargs):
        sep = self._separator_value(separator)
        disabled = self._row_names(disabled_rows)

        # The frontend serializes active prompt inputs in visible row order.
        positive, negative = [], []
        negative_names = self._row_names(negative_rows)

        for name in self._ordered_prompt_names(kwargs):
            if name in disabled:
                continue
            value = self._clean_piece(kwargs[name], sep)
            if value:
                target = negative if name in negative_names else positive
                target.append(value)

        positive_text, negative_text = sep.join(positive), sep.join(negative)
        if clip is None:
            from comfy_execution.graph_utils import ExecutionBlocker
            blocked = ExecutionBlocker("Connect CLIP to String Function + to encode conditioning")
            return positive_text, blocked, negative_text, blocked

        def encode(text):
            return clip.encode_from_tokens_scheduled(clip.tokenize(text))

        return positive_text, encode(positive_text), negative_text, encode(negative_text)


class CameraAngle:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "enabled": (["on", "off"], {"default": "on"}),
                "text_style": (
                    ["natural", "prompt"],
                    {"default": "natural"},
                ),
                "strength": (
                    "FLOAT",
                    {"default": 1.0, "min": 0.8, "max": 1.5, "step": 0.05},
                ),
                "shot_type": (
                    [
                        "auto",
                        "none",
                        "extreme close-up",
                        "close-up",
                        "headshot",
                        "upper body",
                        "medium shot",
                        "cowboy shot",
                        "full body",
                        "wide shot",
                        "extreme wide shot",
                    ],
                    {"default": "none"},
                ),
                "tilt": (
                    ["none", "rule of thirds", "centered composition", "symmetrical composition",
                     "negative space", "diagonal composition", "dutch angle",
                     "shallow depth of field", "deep focus", "silhouette", "backlighting",
                     "slight tilt", "strong tilt", "clockwise tilt", "counterclockwise tilt", "upside-down"],
                    {"default": "none"},
                ),
                "custom_text": (
                    "STRING",
                    {"multiline": False, "default": ""},
                ),
            },
            "optional": {
                "azimuth": ("FLOAT", {"default": 0.0, "min": -180.0, "max": 180.0, "step": 1.0}),
                "elevation": ("FLOAT", {"default": 0.0, "min": -90.0, "max": 90.0, "step": 1.0}),
                "distance": ("FLOAT", {"default": 0.55, "min": 0.15, "max": 1.0, "step": 0.01}),
                "viewpoint": (["on", "off"], {"default": "on"}),
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "build"
    CATEGORY = CATEGORY

    @staticmethod
    def _fmt_strength(v):
        return f"{v:.2f}".rstrip("0").rstrip(".")

    @staticmethod
    def _shot_text(shot, style):
        if style == "prompt":
            return shot
        return {
            "extreme close-up": "extreme close-up, only a small facial detail fills the frame",
            "close-up": "close-up, face and shoulders fill the frame",
            "headshot": "headshot, framed around the head and shoulders",
            "upper body": "upper body, framed from the head to the waist",
            "medium shot": "medium shot, framed from the head to the waist",
            "cowboy shot": "cowboy shot, framed from the head to mid-thigh",
            "full body": "full body, visible from head to feet",
            "wide shot": "wide shot, the figure occupies a small area within the surrounding scene",
            "extreme wide shot": "extreme wide shot, the figure is distant and the surroundings dominate the frame",
        }.get(shot, shot)

    @staticmethod
    def _unique_clauses(parts):
        result, seen = [], set()
        for part in parts:
            depth, token = 0, ""
            for char in part + ",":
                if char == "," and depth == 0:
                    value = token.strip()
                    if value and value.lower() not in seen:
                        seen.add(value.lower())
                        result.append(value)
                    token = ""
                    continue
                if char in "([":
                    depth += 1
                elif char in ")]":
                    depth = max(0, depth - 1)
                token += char
            if token:  # Preserve malformed custom brackets rather than drop user text.
                value = token[:-1].strip()
                if value and value.lower() not in seen:
                    seen.add(value.lower())
                    result.append(value)
        return result





    @staticmethod
    def _tilt_text(tilt, text_style):
        descriptions = {
            "none": ("", ""),
            "rule of thirds": ("subject positioned off-center near a vertical third of the frame", "off-center composition, rule of thirds"),
            "centered composition": ("subject centered in the composition", "centered composition"),
            "symmetrical composition": ("balanced symmetrical composition", "symmetrical composition"),
            "negative space": ("subject occupying a small part of the frame, large uncluttered empty space filling most of the composition",
                               "negative space, small subject in frame, large empty background, minimalist composition"),
            "diagonal composition": ("composition arranged along diagonal lines", "diagonal composition"),
            "shallow depth of field": ("subject in sharp focus against a softly blurred background", "shallow depth of field, blurred background"),
            "deep focus": ("foreground and background both in sharp focus", "deep focus, deep depth of field"),
            "silhouette": ("subject shown as a dark silhouette against a bright background", "silhouette, bright background"),
            "backlighting": ("light from behind the subject outlining the silhouette", "backlighting, rim light"),
            "dutch angle": ("dutch angle", "dutch angle"),
            "slight tilt": ("slightly tilted composition", "slight dutch angle"),
            "strong tilt": ("strongly tilted diagonal composition", "strong dutch angle, diagonal composition"),
            "clockwise tilt": ("composition tilted clockwise", "clockwise frame tilt"),
            "counterclockwise tilt": ("composition tilted counterclockwise", "counterclockwise frame tilt"),
            "upside-down": ("entire composition rotated upside down", "upside-down composition, rotated frame"),
        }
        return descriptions.get(tilt, ("", ""))[1 if text_style == "prompt" else 0]


    @staticmethod
    def _orbit_parts(azimuth, elevation, distance, text_style, shot_type):
        # Azimuth is relative to the subject: 0 in front, +90 on its left.
        angle = (float(azimuth) + 180) % 360 - 180
        sector = int((abs(angle) + 22.5) // 45)
        side = "left" if angle >= 0 else "right"
        views = ["front view", f"three-quarter front view from the {side}",
                 f"profile view from the {side}", f"three-quarter rear view from the {side}",
                 "back view"]
        descriptions = ["seen from the front", f"seen from the {side} at a three-quarter front angle",
                        f"seen in profile from the {side}",
                        f"seen from the {side} at a three-quarter rear angle", "seen from behind"]
        height = max(-90, min(90, float(elevation)))
        if height >= 75:
            vertical = "bird's-eye view"
        elif height >= 35:
            vertical = "from above, high angle"
        elif height >= 10:
            vertical = "high angle"
        elif height > -10:
            vertical = "eye level"
        elif height > -35:
            vertical = "low angle"
        elif height > -75:
            vertical = "from below, low angle"
        else:
            vertical = "worm's-eye view"
        radius = max(0.15, min(1.0, float(distance)))
        automatic_shot = ("close-up" if radius < 0.3 else "upper body" if radius < 0.45
                          else "medium shot" if radius < 0.6 else "full body" if radius < 0.8
                          else "wide shot")
        base = (f"{views[sector]}, {vertical}" if text_style == "prompt" else
                f"{descriptions[sector]}, {vertical}")
        parts = [base]
        if shot_type != "none":
            parts.append(CameraAngle._shot_text(automatic_shot if shot_type == "auto" else shot_type, text_style))
        return parts

    def build(self, enabled, text_style, strength, shot_type, tilt, custom_text,
              azimuth=0.0, elevation=0.0, distance=0.55, viewpoint="on", **legacy):
        if enabled == "off":
            return ("",)

        try:
            strength_value = float(strength)
        except (TypeError, ValueError):
            strength_value = 1.0

        parts = self._orbit_parts(azimuth, elevation, distance, text_style, shot_type)
        if viewpoint == "off":
            parts = parts[1:]
        tilt_text = self._tilt_text(tilt, text_style)
        if tilt_text:
            parts.append(tilt_text)
        if (custom_text or "").strip().strip(","):
            parts.append(custom_text.strip().strip(","))
        text = ", ".join(self._unique_clauses(parts))
        if not text:
            return ("",)

        if abs(strength_value - 1.0) > 1e-6:
            text = f"({text}:{self._fmt_strength(strength_value)})"

        return (text,)


NODE_CLASS_MAPPINGS = {
    "YP_UniversalLoader": UniversalLoader,
    "YP_PromptRefiner": PromptRefiner,
    "YP_MOSSStyleBuilder": MOSSStyleBuilder,
    "YP_MasterpieceMaster": MasterpieceMaster,
    "YP_NegativeMaster": NegativeMaster,
    "YP_LatentCanvas": LatentCanvas,
    "YP_PromptTranslator": PromptTranslator,
    "YP_CameraStage": CameraStage,
    "YP_ApplyCameraStage": ApplyCameraStage,
    "ConditionalCleanVRAM": ConditionalCleanVRAM,
    "YP_PromptMonitor": PromptMonitor,
    "YP_UniversalBridge": UniversalBridge,
    "YP_Signal": Signal,
    "YP_SignalControlPanel": SignalControlPanel,
    "YP_StringFunctionPlus": StringFunctionPlus,
    "YP_CameraAngle": CameraAngle,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "YP_UniversalLoader": "Universal Model Loader (YP)",
    "YP_PromptRefiner": "Prompt Refiner",
    "YP_MOSSStyleBuilder": "MOSS Style Builder",
    "YP_MasterpieceMaster": "Masterpiece Master",
    "YP_NegativeMaster": "Negative Master",
    "YP_LatentCanvas": "Latent Canvas",
    "YP_PromptTranslator": "Prompt Translator",
    "YP_CameraStage": "Camera Stage (Experimental)",
    "YP_ApplyCameraStage": "Apply Camera Stage — Anima Depth",
    "ConditionalCleanVRAM": "Conditional Clean VRAM",
    "YP_PromptMonitor": "Prompt Monitor",
    "YP_UniversalBridge": "Universal Bridge",
    "YP_Signal": "Signal",
    "YP_SignalControlPanel": "Signal Control Panel",
    "YP_StringFunctionPlus": "String Function +",
    "YP_CameraAngle": "Camera Angle",
}

WEB_DIRECTORY = "./web"


from server import PromptServer
from .image_gallery import register_gallery_routes

if PromptServer.instance is not None:
    PromptServer.instance.add_on_prompt_handler(inject_signal_links)
    register_masterpiece_routes(PromptServer.instance)
    register_gallery_routes(PromptServer.instance)
    register_stage_routes(PromptServer.instance)
    register_moss_routes(PromptServer.instance)
    install_signal_metadata_filter()
