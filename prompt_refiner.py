import json
from contextlib import contextmanager
from pathlib import Path

if __package__:
    from . import refiner_tagforge as tagforge
else:
    import refiner_tagforge as tagforge


PRESETS = json.loads(Path(__file__).with_name("prompt_refiner_presets.json").read_text(encoding="utf-8"))
DEFAULT_PRESET = next(iter(PRESETS))
LEGACY_KREA = Path(__file__).with_name("krea_refiner.txt").read_text(encoding="utf-8")
MTP = ["auto", "off", "2", "3", "4", "5", "tree2s1", "tree2s2", "tree3s1", "tree4s1m8"]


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


def generate(**kwargs):
    from comfy_extras.nodes_textgen import TextGenerateV2

    with gemma4_decode_mode(kwargs["clip"]):
        output = TextGenerateV2.execute(**kwargs)
    return output[0], output[1]


def prepare_prompt(prompt, preset, instructions, instruction_mode, use_default_template):
    # Old Krea workflows stored only the preset name.
    instruction = instructions
    if not instruction.strip():
        if preset not in ("Krea", "Krea2"):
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
    FUNCTION = "refine"
    RETURN_TYPES = ("STRING", "STRING", "STRING")
    RETURN_NAMES = ("final_prompt", "original", "thinking")
    DESCRIPTION = "Connect a separate Load CLIP compatible with Generate Text. The image encoder stays independent."

    @classmethod
    def INPUT_TYPES(cls):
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
                                 "control_after_generate": False}),
                "suffix": ("STRING", {"default": "", "tooltip": "Added after generation, even when disabled."}),
                "instructions": ("STRING", {"default": PRESETS[DEFAULT_PRESET], "multiline": True,
                                            "yp_presets": PRESETS,
                                            "tooltip": "Editable instruction saved in this workflow."}),
                "temperature": ("FLOAT", {"default": 0.7, "min": 0.01, "max": 2.0, "step": 0.01}),
                "sampling": (["on", "off"], {"advanced": True}),
                "top_k": ("INT", {"default": 64, "min": 0, "max": 1000, "advanced": True}),
                "top_p": ("FLOAT", {"default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01, "advanced": True}),
                "min_p": ("FLOAT", {"default": 0.05, "min": 0.0, "max": 1.0, "step": 0.01, "advanced": True}),
                "repetition_penalty": ("FLOAT", {"default": 1.05, "min": 0.0, "max": 5.0, "step": 0.01, "advanced": True}),
                "presence_penalty": ("FLOAT", {"default": 0.0, "min": 0.0, "max": 5.0, "step": 0.01, "advanced": True}),
                "use_default_template": ("BOOLEAN", {"default": True, "advanced": True}),
                "mtp": (MTP, {"advanced": True}),
                "instruction_mode": (["auto", "system", "prefix"], {"advanced": True,
                                     "tooltip": "Auto uses the system role unless the instruction ends with a user input marker. Raw mode always prefixes."}),
            },
            "optional": {"llm": ("CLIP", {"lazy": True})},
        }

    @classmethod
    def VALIDATE_INPUTS(cls, preset):
        # Names belong to the user's library. The workflow carries the actual text.
        return True if isinstance(preset, str) else "Preset name must be a string."

    def check_lazy_status(self, prompt, enabled, **inputs):
        # A disconnected socket is absent. A pending link has value None.
        if enabled and prompt.strip() and "llm" in inputs and inputs["llm"] is None:
            return ["llm"]
        return []

    def refine(self, prompt, enabled=True, preset=DEFAULT_PRESET, max_length=512, thinking=False,
               seed=0, suffix="", instructions=None, temperature=0.7, sampling="on", top_k=64,
               top_p=0.95, min_p=0.05, repetition_penalty=1.05, presence_penalty=0.0,
               use_default_template=True, mtp="auto", instruction_mode="auto", llm=None):
        final, reasoning = prompt, ""
        if enabled and prompt.strip():
            if llm is None:
                raise ValueError("Prompt Refiner: connect a Generate Text compatible Load CLIP to llm.")
            if instructions is None:
                instructions = PRESETS.get(preset, "")
            instructions, dictionary = tagforge.prepare(prompt, instructions)
            text, system = prepare_prompt(prompt, preset, instructions, instruction_mode, use_default_template)
            options = dict(sampling_mode=sampling)
            if sampling == "on":
                options.update(temperature=temperature, top_k=top_k, top_p=top_p, min_p=min_p,
                               repetition_penalty=repetition_penalty, presence_penalty=presence_penalty, seed=seed)
            final, reasoning = generate(clip=llm, prompt=text, system_prompt=system, max_length=max_length,
                                        sampling_mode=options, thinking=thinking,
                                        use_default_template=use_default_template, mtp=mtp)
            final = final.strip()
            if dictionary is not None:
                final = tagforge.finish(final, dictionary)
            if not final:
                raise ValueError(f"Prompt Refiner: no final text with max_length={max_length}. "
                                 "Increase max_length or disable thinking.")
        if suffix.strip():
            base = final.rstrip().rstrip(",")
            separator = " " if base.endswith((".", "!", "?", "。")) else ", "
            final = separator.join(part for part in (base, suffix.strip()) if part)
        return final, prompt, reasoning
