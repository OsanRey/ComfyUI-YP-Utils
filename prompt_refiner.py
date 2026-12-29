import json
import logging
import sys
from functools import lru_cache
from time import perf_counter
from contextlib import contextmanager
from pathlib import Path

if __package__:
    from . import refiner_edits as edits
    from . import refiner_processing as processing
    from . import refiner_tagforge as tagforge
else:
    import refiner_edits as edits
    import refiner_processing as processing
    import refiner_tagforge as tagforge


PROFILE_ERROR = ""
try:
    profiles = json.loads(Path(__file__).with_name("prompt_refiner_presets.json").read_text("utf8"))
    PROFILES = {p["name"]: p for p in map(processing.validate, profiles)}
    if not PROFILES or len(PROFILES) != len(profiles) or len({p["id"] for p in profiles}) != len(profiles):
        raise ValueError("Missing or duplicate profiles")
    if not all(isinstance(p[k], str) and p[k].strip() for p in profiles for k in ("name", "id", "text")):
        raise ValueError("Invalid name, id or instruction")
except (OSError, ValueError, TypeError, KeyError) as exc:
    PROFILE_ERROR = f"Prompt Refiner profiles: {exc}"
    logging.error(PROFILE_ERROR)
    PROFILES = {"Custom": {"id": "custom", "name": "Custom", "text": ""}}
PRESETS = {name: p["text"] for name, p in PROFILES.items()}
DEFAULT_PRESET = next(iter(PRESETS))

# Only the initial user library uses these texts. Keep factory instructions available in the editor.
try:
    INITIAL_TEXT = json.loads((Path(__file__).parent / "presets" / "refiner_instructions.json").read_text("utf8"))
    if not isinstance(INITIAL_TEXT, dict) or not all(isinstance(v, str) and v.strip() for v in INITIAL_TEXT.values()):
        raise ValueError("Invalid initial instructions")
except (OSError, ValueError) as exc:
    logging.warning("Prompt Refiner: using factory instructions (%s)", exc)
    INITIAL_TEXT = {}

MINIMAX_I2V = "MiniMax H3 · I2V"
FRIZZY_I2V = "MiniMax H3 · I2V · Frizzy"
H3_FIRST_FRAME = ("For the target video, at 0.00 seconds into the target video, "
                  "<Picture 1> (from [Shot 1]) is fully referenced.")
IMAGE_FRAME_HINT = (
    "Use the attached first frame. Begin with one short sentence describing the subject's "
    "starting pose and one clearly visible feature, such as clothing color. Then describe "
    "the requested movement from that pose in order. Avoid guesses and background details. "
    "Use complete sentences without trailing commas."
)
FIRST_FRAME_HINT = (
    "Use the requested initial state and motion. Fill unspecified details from the first frame. "
    "Describe the requested movement in order. Use complete sentences without trailing commas."
)
ANIMA = "Anima · Base + Fine-tunes"
try:
    LEGACY_KREA = Path(__file__).with_name("krea_refiner.txt").read_text(encoding="utf-8")
except (OSError, UnicodeError) as exc:
    logging.warning("Legacy Krea: %s", exc)
    LEGACY_KREA = ""
MTP = ["auto", "off", "dflash8", "dflash16", "dflash auto", "2", "3", "4", "5", "tree2s1", "tree2s2", "tree3s1", "tree4s1m8"]


@lru_cache(maxsize=1)
def mtp_choices(native):
    if native is not None:
        for field in native.define_schema().inputs:
            if field.id == "mtp":
                return list(field.options)
        return ["auto"]
    return MTP


@contextmanager
def gemma4_decode_mode(clip):
    # Gemma 4 E4B can hit CUDA error 700 during compiled token decoding.
    # Scope the workaround to this encoder, leaving ComfyUI's global flags alone.
    encoder = getattr(getattr(clip, "cond_stage_model", None), "gemma4", None)
    model = getattr(getattr(encoder, "transformer", None), "model", None)
    if (type(getattr(model, "config", None)).__name__ != "Gemma4Config"
            or getattr(model, "graph_dynamic_vbar_blocks", None) is not True):
        yield
        return

    model.graph_dynamic_vbar_blocks = False
    try:
        yield
    finally:
        model.graph_dynamic_vbar_blocks = True


class VisionCheck:
    """Verify actual tokenization without a second pass or modifying shared CLIP."""
    def __init__(self, clip, count):
        self.clip, self.count = clip, count

    def __getattr__(self, name):
        return getattr(self.clip, name)

    def tokenize(self, *args, **kwargs):
        tokens = self.clip.tokenize(*args, **kwargs)
        batches = tokens.values() if isinstance(tokens, dict) else [tokens]
        count = sum(1 for batch in batches for row in batch if isinstance(row, list)
                    for item in row if isinstance(item, tuple) and isinstance(item[0], dict)
                    and item[0].get("type") == "image")
        if count < self.count:
            raise ValueError(f"LLM accepted {count}/{self.count} images. Check vision support and default template.")
        return tokens


def generate(*, stream_id=None, **kwargs):
    from comfy_extras.nodes_textgen import TextGenerateV2

    clip = kwargs["clip"]
    if not all(callable(getattr(clip, name, None)) for name in ("tokenize", "generate", "decode")):
        raise ValueError("Incompatible LLM. Connect Generate Text compatible CLIP.")
    if kwargs.get("images"):
        count = sum(batch.shape[0] for batch in kwargs["images"].values())
        kwargs["clip"] = VisionCheck(clip, count)
    native = TextGenerateV2
    if stream_id is not None:
        from comfy_api.latest import io
        # Scope the hidden context to this execution. The namespaced address
        # keeps Comfy's generic full-answer preview off the actual graph node.
        address = "yp-thinking/" + str(stream_id).replace(":", "/")
        native = TextGenerateV2.PREPARE_CLASS_CLONE({"hidden_inputs": {io.Hidden.unique_id: address}})
    with gemma4_decode_mode(clip):
        output = native.execute(**kwargs)
    return output[0], output[1]


def format_h3_i2v(text, suffix, source="", warnings=None):
    # Small models sometimes drop the fixed envelope or return the fields inline.
    body, _, music = text.removeprefix(H3_FIRST_FRAME).partition("non_diegetic_music:")
    scene, _, sound = body.partition("overall_soundscape:")
    scene = scene.strip().removeprefix("integrated_multimodal_description:").strip()
    scene = scene.removeprefix("[Shot 1]").strip()
    if not scene:
        raise ValueError("Prompt Refiner: missing MiniMax H3 shot description.")
    if source:
        scene = processing.preserve(source.replace("<Picture 1>", ""), scene, warnings)
    if suffix.strip():
        scene = scene.rstrip(",") + " " + suffix.strip()
    return (f"{H3_FIRST_FRAME}\n\nintegrated_multimodal_description: [Shot 1] {scene}\n\n"
            f"overall_soundscape: {sound.strip() or 'N/A'}\n\n"
            f"non_diegetic_music: {music.strip() or 'N/A'}")


def prepare_prompt(prompt, preset, instructions, instruction_mode, use_default_template):
    # Old Krea workflows stored only the preset name.
    instruction = instructions
    if not instruction.strip():
        if preset not in ("Krea", "Krea2") or not LEGACY_KREA:
            raise ValueError("Prompt Refiner: select a preset or fill in instructions.")
        instruction = LEGACY_KREA
    # Preserve the original separator and trailing space even after renaming.
    has_marker = instruction.rstrip().lower().endswith(("user's input:,", "user's input:"))
    if not use_default_template or instruction_mode == "prefix" or (
        instruction_mode == "auto" and has_marker
    ):
        prefix = instruction if has_marker else instruction.strip() + "\n\nUser's input:\n"
        return prefix + prompt, ""
    return prompt, instruction


class PromptRefiner:
    CATEGORY = "YP Utils"
    FUNCTION = "execute"
    RETURN_TYPES = ("STRING",) * 5
    RETURN_NAMES = ("final_prompt", "original", "thinking", "info", "aspect_ratio")
    DESCRIPTION = "Connect a Generate Text compatible Load CLIP. Optional reference images require a vision-language model."

    @classmethod
    def INPUT_TYPES(cls):
        native = getattr(sys.modules.get("comfy_extras.nodes_textgen"), "TextGenerateV2", None)
        return {
            "required": {
                # Keep the first eight widgets in v1 serialization order.
                "prompt": ("STRING", {"multiline": True, "default": ""}),
                "enabled": ("BOOLEAN", {"default": True}),
                "preset": (list(PRESETS), {"default": DEFAULT_PRESET, "tooltip": "Select a preset to fill instructions."}),
                "max_length": ("INT", {"default": 512, "min": 1, "max": 32768,
                                       "tooltip": "Maximum output tokens, including thinking."}),
                "thinking": ("BOOLEAN", {"default": False,
                                         "tooltip": "Uses the same token budget as the answer. Leave off for short prompts and translation."}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff,
                                 "control_after_generate": True}),
                "suffix": ("STRING", {"default": "", "tooltip": "Added after generation, even when disabled."}),
                "instructions": ("STRING", {"default": PRESETS[DEFAULT_PRESET], "multiline": True,
                                            "yp_presets": PRESETS, "yp_profiles": list(PROFILES.values()),
                                            "yp_initial_text": INITIAL_TEXT,
                                            "tooltip": "Editable instruction saved in this workflow."}),
                "temperature": ("FLOAT", {"default": 0.7, "min": 0.01, "max": 2.0, "step": 0.01,
                                          "tooltip": "Sampling temperature only."}),
                "sampling": (["on", "off"], {"advanced": True}),
                "top_k": ("INT", {"default": 64, "min": 0, "max": 1000, "advanced": True}),
                "top_p": ("FLOAT", {"default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01, "advanced": True}),
                "min_p": ("FLOAT", {"default": 0.05, "min": 0.0, "max": 1.0, "step": 0.01, "advanced": True}),
                "repetition_penalty": ("FLOAT", {"default": 1.05, "min": 0.0, "max": 5.0, "step": 0.01, "advanced": True}),
                "presence_penalty": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 5.0, "step": 0.01, "advanced": True}),
                "use_default_template": ("BOOLEAN", {"default": True, "advanced": True}),
                "mtp": (mtp_choices(native), {"advanced": True}),
                "instruction_mode": (["auto", "system", "prefix"], {"advanced": True,
                                     "tooltip": "Auto uses the system role unless the instruction ends with a user input marker. Raw mode always prefixes."}),
            },
            "hidden": {"unique_id": "UNIQUE_ID"},
            "optional": {
                "llm": ("CLIP", {"lazy": True}),
                "image": ("IMAGE", {"lazy": True, "tooltip": "Optional visual reference for the prompt. For Qwen3-VL, enable use_default_template."}),
                **{f"image{i}": ("IMAGE", {"lazy": True}) for i in range(2, 5)},
                "refinement_mode": (list(processing.MODES), {"default": "Preset Default"}),
                "on_error": (["error", "original", "best_effort"], {"advanced": True}),
                "suggest_ratio": ("BOOLEAN", {"default": False, "advanced": True}),
                "profile_snapshot": ("STRING", {"default": "", "advanced": True}),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, preset):
        # ComfyUI passes None for unresolved links during queue validation.
        if preset is None:
            return True
        # Names belong to the user's library. The workflow carries the actual text.
        return True if isinstance(preset, str) else "Preset name must be a string."

    @classmethod
    def IS_CHANGED(cls, enabled=True, instructions="", profile_snapshot="", **kwargs):
        if enabled is not False and (instructions is None or profile_snapshot is None
                                     or tagforge.MARKER in instructions or "tagforge" in profile_snapshot
                                     or "\nVocabulary:\n1girl, solo," in instructions):
            try:
                return str(tagforge.stamps())
            except OSError as exc:
                return str(exc)
        return ""

    def check_lazy_status(self, prompt, enabled, **inputs):
        names = ("llm", "image", "image2", "image3", "image4")
        if enabled and (prompt.strip() or any(k in inputs for k in names[1:])):
            return [key for key in names if key in inputs and inputs[key] is None]
        return []

    def execute(self, unique_id=None, **inputs):
        values = self.refine(**inputs, stream_id=unique_id)
        return {"ui": {"yp_thinking": [values[2] if inputs.get("thinking") else ""]},
                "result": values}

    def refine(self, prompt, enabled=True, preset=DEFAULT_PRESET, max_length=512, thinking=False,
               seed=0, suffix="", instructions=None, temperature=0.7, sampling="on", top_k=64,
               top_p=0.95, min_p=0.05, repetition_penalty=1.05, presence_penalty=0.0,
               use_default_template=True, mtp="auto", instruction_mode="auto", llm=None, image=None,
               image2=None, image3=None, image4=None, refinement_mode="Preset Default",
               on_error="error", suggest_ratio=False, profile_snapshot="", stream_id=None):
        start = perf_counter()
        refs = {f"image{i}": v for i, v in enumerate((image, image2, image3, image4), 1) if v is not None}
        warnings = [PROFILE_ERROR] if PROFILE_ERROR else []
        ratio = processing.requested_ratio(prompt) if suggest_ratio else "auto"
        info = dict(profile=preset, mode=refinement_mode, references=0, warnings=warnings)
        reasoning = ""
        handling_tags_response = False

        def result(value):
            info["total_ms"] = round((perf_counter() - start) * 1000, 3)
            if warnings:
                logging.warning("Prompt Refiner: %s", " | ".join(warnings))
            return value, prompt, reasoning, json.dumps(info, ensure_ascii=False), ratio

        if not enabled or not (prompt.strip() or refs):
            if (suffix.strip() and prompt.startswith(H3_FIRST_FRAME)
                    and "integrated_multimodal_description:" in prompt):
                info["bypass"] = True
                return result(format_h3_i2v(prompt, suffix))
            info["bypass"] = True
            return result(processing.suffix_text(prompt, suffix))
        try:
            if not isinstance(preset, str):
                raise ValueError("Preset name must be a string.")
            if llm is None:
                raise ValueError("Connect a Generate Text compatible Load CLIP to llm.")
            profile = processing.validate(json.loads(profile_snapshot)) if profile_snapshot else PROFILES.get(preset, {})
            if instructions is None:
                instructions = PRESETS.get(preset, "")
            if preset == "Universal" and not instructions.strip() and "Universal · Adaptive" in PROFILES:
                profile = PROFILES["Universal · Adaptive"]
                instructions = profile["text"]
                warnings.append("Empty Universal preset migrated to Universal · Adaptive")
            if not instructions.strip() and preset not in ("Krea", "Krea2"):
                raise ValueError(PROFILE_ERROR or "Select a preset or fill in instructions.")
            post = profile.get("postprocessor", "none")
            fmt = profile.get("output_format", "plain_text")
            legacy_tags = (instructions.startswith("Write one English image prompt for Anima Base")
                           and "\nVocabulary:\n1girl, solo," in instructions)
            if post == "tagforge" and not legacy_tags and tagforge.MARKER not in instructions:
                instructions += "\nCandidate tags: " + tagforge.MARKER
            if tagforge.MARKER in instructions:
                if post not in ("none", "tagforge") or fmt == "json":
                    raise ValueError("Conflicting TagForge and profile formats")
                fmt = "tags_scene"
            labels = [name.replace("image", "Image ") for name in refs]
            if not instructions.strip():
                instructions = LEGACY_KREA
            mode = (profile.get("default_refinement_mode", refinement_mode)
                    if refinement_mode == "Preset Default" else refinement_mode)
            instructions, db = tagforge.prepare(prompt, instructions, faithful=mode in ("Faithful", "Translate"),
                                                visual=bool(refs))
            mixed = bool(refs and prompt.strip())
            instructions, mode = processing.instruction_for(instructions, profile, mode, suggest_ratio, labels,
                                                            mixed=mixed)
            if db is not None:
                fmt = "tags_scene"
                warnings.extend(db.warnings)
                info["candidates"] = len(db.offered)
            info.update(mode=mode, format=fmt, references=len(refs), id=profile.get("id"))
            request = prompt if prompt.strip() else "Describe only what is visible in the supplied references."
            if mixed and post in ("tagforge", "none") and (pose_hint := edits.pose_instruction(prompt)):
                request += "\n\n" + pose_hint
            lettering = processing.protect_lettering(prompt)
            if lettering:
                request += "\n\n" + lettering
            text, system = prepare_prompt(request, preset, instructions, instruction_mode, use_default_template)
            if refs and post == "first_frame":
                text = text.rstrip() + "\n\n" + (FIRST_FRAME_HINT if mixed else IMAGE_FRAME_HINT)
            options = dict(sampling_mode=sampling)
            if sampling == "on":
                options.update(temperature=temperature, top_k=top_k, top_p=top_p, min_p=min_p,
                               repetition_penalty=repetition_penalty, presence_penalty=presence_penalty, seed=seed)
            before = perf_counter()
            stream = {"stream_id": stream_id} if thinking and stream_id is not None else {}
            answer, reasoning = generate(**stream, clip=llm, image=None, prompt=text, system_prompt=system, max_length=max_length,
                                         sampling_mode=options, thinking=thinking, use_default_template=use_default_template,
                                         mtp=mtp, **({"images": refs} if refs else {}))
            after = perf_counter()
            handling_tags_response = fmt == "tags_scene"
            if handling_tags_response:
                logging.info("Prompt Refiner [%s] %s model response: %r", stream_id, preset,
                             processing.final_text(answer) if isinstance(answer, str) else None)
            info.update(prepare_ms=round((before-start)*1000, 3), generation_ms=round((after-before)*1000, 3))
            final, predicted = processing.parse(answer, fmt, suggest_ratio, on_error == "best_effort", warnings)
            if db is not None:
                final = tagforge.finish(final, db, info.setdefault("tagforge", {}))
            elif mixed and post == "none" and fmt == "plain_text":
                checked = edits.EditCheck(prompt, final)
                info["scene_adjusted"] = checked.scene != final
                final = checked.scene
            if post == "first_frame":
                final = final.rstrip(",").rstrip()
            if not final.strip() or processing.looks_structured(final):
                raise ValueError("Empty or structured answer after parsing")
            if post == "h3_i2v":
                final = format_h3_i2v(final, suffix, prompt, warnings)
            else:
                final = processing.suffix_text(processing.preserve(prompt, final, warnings), suffix)
            if ratio == "auto":
                ratio = predicted
            info["post_ms"] = round((perf_counter()-after)*1000, 3)
            return result(final)
        except (ValueError, TypeError, NotImplementedError) as exc:
            if any(k in str(exc).lower() for k in ("cuda", "out of memory")):
                raise
            if on_error not in ("original", "best_effort") and not (
                    handling_tags_response and isinstance(exc, ValueError)):
                raise ValueError(f"Prompt Refiner: {exc}") from exc
            warnings.append(str(exc))
            if handling_tags_response:
                warnings.append("Using original prompt" if prompt.strip() else "No original prompt, returning suffix only")
            info["fallback"] = "original"
            return result(processing.suffix_text(prompt, suffix))
