import json
from pathlib import Path


PRESETS = json.loads(Path(__file__).with_name("prompt_refiner_presets.json").read_text(encoding="utf-8"))
MTP = ["auto", "off", "2", "3", "4", "5", "tree2s1", "tree2s2", "tree3s1", "tree4s1m8"]


def generate(**kwargs):
    from comfy_extras.nodes_textgen import TextGenerateV2

    output = TextGenerateV2.execute(**kwargs)
    return output[0], output[1]


def prepare_prompt(prompt, preset, instructions, instruction_mode, use_default_template):
    instruction = instructions.strip() if preset == "Custom" else PRESETS[preset]
    if not instruction:
        raise ValueError("Prompt Refiner: fill in instructions for Custom.")
    # Krea originally joined its exact instruction (including the input marker)
    # to the user text. Raw tokenization ignores the system role entirely.
    if not use_default_template or instruction_mode == "prefix" or (
        instruction_mode == "auto" and preset == "Krea"
    ):
        prefix = instruction if preset == "Krea" else instruction + "\n\nUser's input:\n"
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
                "preset": ([*PRESETS, "Custom"], {"default": "Universal", "yp_presets": PRESETS}),
                "max_length": ("INT", {"default": 512, "min": 1, "max": 32768,
                                       "tooltip": "Maximum output tokens, including thinking."}),
                "thinking": ("BOOLEAN", {"default": False,
                                         "tooltip": "Uses the same token budget as the answer. Leave off for short prompts and translation."}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff,
                                 "control_after_generate": False}),
                "suffix": ("STRING", {"default": "", "tooltip": "Added after generation, even when disabled."}),
                "instructions": ("STRING", {"default": "", "multiline": True,
                                            "tooltip": "System prompt for the Custom preset."}),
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
                                     "tooltip": "Auto uses the system role except for Krea. Raw mode always prefixes."}),
            },
            "optional": {"llm": ("CLIP", {"lazy": True})},
        }

    def check_lazy_status(self, prompt, enabled, **inputs):
        # A disconnected socket is absent. A pending link has value None.
        if enabled and prompt.strip() and "llm" in inputs and inputs["llm"] is None:
            return ["llm"]
        return []

    def refine(self, prompt, enabled=True, preset="Universal", max_length=512, thinking=False,
               seed=0, suffix="", instructions="", temperature=0.7, sampling="on", top_k=64,
               top_p=0.95, min_p=0.05, repetition_penalty=1.05, presence_penalty=0.0,
               use_default_template=True, mtp="auto", instruction_mode="auto", llm=None):
        final, reasoning = prompt, ""
        if enabled and prompt.strip():
            if llm is None:
                raise ValueError("Prompt Refiner: connect a Generate Text compatible Load CLIP to llm.")
            text, system = prepare_prompt(prompt, preset, instructions, instruction_mode, use_default_template)
            options = dict(sampling_mode=sampling)
            if sampling == "on":
                options.update(temperature=temperature, top_k=top_k, top_p=top_p, min_p=min_p,
                               repetition_penalty=repetition_penalty, presence_penalty=presence_penalty, seed=seed)
            final, reasoning = generate(clip=llm, prompt=text, system_prompt=system, max_length=max_length,
                                        sampling_mode=options, thinking=thinking,
                                        use_default_template=use_default_template, mtp=mtp)
            final = final.strip()
            if not final:
                raise ValueError(f"Prompt Refiner: no final text with max_length={max_length}. "
                                 "Increase max_length or disable thinking.")
        if suffix.strip():
            base = final.rstrip().rstrip(",")
            separator = " " if base.endswith((".", "!", "?", "。")) else ", "
            final = separator.join(part for part in (base, suffix.strip()) if part)
        return final, prompt, reasoning
