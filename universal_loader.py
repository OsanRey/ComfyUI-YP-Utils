"""Family catalog and composition of installed ComfyUI loaders."""
import json
import math
import re
from functools import lru_cache
from pathlib import Path

AUTO, OFF = "Auto", "Off"
UNKNOWN = "Не определено"
GROUPS = {"CKPT": "checkpoints", "UNET": "diffusion_models", "GGUF": "unet_gguf"}
FAMILIES = (
    ("SeedVR2", "seedvr2"), ("Krea 2", "krea2"), ("MOSS Image", "moss"),
    ("Anima", "anima"), ("Illustrious", "illust"), ("Pony", "pony"),
    ("SDXL", "sdxl|stablediffusionxl"), ("SD 1.5", "sd15|stablediffusion15"),
    ("FLUX.2", "flux2"), ("FLUX.1", "flux1|^flux$"), ("Wan", "wan2|^wan$"),
    ("Qwen Image", "qwenimage"), ("Z-Image", "zimage"),
)
# Patterns match normalized file stems. Earlier patterns take precedence.
QWEN_VAE = ("^qwenimagevae$", "qwenimage.*vae", "wan21vae")
PROFILES = {
    "Anima": ("stable_diffusion", ("qwen306b",), QWEN_VAE),
    "Krea 2": ("krea2", ("^qwen3vl4bfp8scaled$", "qwen3vl4b"), QWEN_VAE),
    "MOSS Image": ("moss_image", ("^qwen359bint8convrot$", "qwen359b"), ("flux2vaesmall", "flux2vae")),
    "SeedVR2": (None, (), ("seedvr2.*vae",)),
    "Wan": ("wan", ("umt5xxl",), ("wan21vae",)),
    "FLUX.1": ("flux", ("^clipl$",), ("^ae$|flux1vae",)),
    "SDXL": ("sdxl", ("^clipl$",), ("sdxlvae",)),
    "Illustrious": ("sdxl", ("^clipl$",), ("sdxlvae",)),
    "Pony": ("sdxl", ("^clipl$",), ("sdxlvae",)),
    "SD 1.5": ("stable_diffusion", ("^clipl$",), ("vaeftmse",)),
}
SECOND = {"flux": ("^t5xxl",), "sdxl": ("^clipg$",)}


def normalize(value):
    return re.sub(r"[^a-z0-9]", "", value.lower())


@lru_cache(maxsize=4096)
def read_base(path, mtime, size):
    if size > 8 * 1024 * 1024:
        return ""
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    for source in (data, data.get("civitai")):
        if isinstance(source, dict):
            for key in ("base_model", "baseModel"):
                value = source.get(key)
                if isinstance(value, str) and normalize(value) not in ("", "unknown", "other", "none", "na"):
                    return value.strip()[:80]
    return ""


def known_family(value):
    key = normalize(value)
    return next((label for label, pattern in FAMILIES if re.search(pattern, key)), "")


# Collapse indexed blocks and Kohya's underscore spelling into the same layer
# names as native ComfyUI / PEFT. Only full weights and LoRA A give input width.
_BLOCK = re.compile(r"_\d+_")
_WEIGHT = re.compile(r"_(?:(lora_(?:down|up|a|b))(?:_default)?_)?weight$|_lokr_w[12]$")


def tensor_family(header):
    layers = {}
    for key, tensor in header.items():
        if not isinstance(tensor, dict):
            continue
        shape = tensor.get("shape")
        if not isinstance(shape, list) or not shape or not all(type(n) is int and n > 0 for n in shape):
            continue
        key = key.lower().replace(".", "_")
        suffix = _WEIGHT.search(key)
        if not suffix and not key.endswith("head_modulation"):
            continue
        layer = _BLOCK.sub("_", key[:suffix.start()] if suffix else key)
        widths = layers.setdefault(layer, set())
        if len(shape) == 2 and suffix and suffix[0] in (
            "_weight", "_lora_a_weight", "_lora_down_weight", "_lora_a_default_weight"
        ):
            widths.add(shape[1])

    def has(end, width=None):
        return any((key == end or key.endswith("_" + end)) and (width is None or width in dims)
                   for key, dims in layers.items())

    if has("txtfusion_projector") or has("txtfusion_layerwise_blocks_attn_gate"):
        return "Krea 2"
    if has("blocks_attn_gate") and has("blocks_attn_wk") and (
        has("blocks_attn_gate", 6144) or (has("blocks_attn_wv") and has("blocks_mlp_gate"))
    ):
        return "Krea 2"
    if has("layers_proj_ffn_up_gate") and (has("shared_block_modulation") or
                                           has("layers_proj_ffn_down", 8192)):
        return "MOSS Image"
    if has("llm_adapter_blocks_cross_attn_q_proj") or (
        has("blocks_cross_attn_k_proj", 1024) and has("blocks_self_attn_q_proj", 2048)
    ):
        return "Anima"
    if has("blocks_mlp_all_proj_in_gate") or (has("blocks_mlp_vid_proj_out") and has("blocks_attn_proj_out_txt")):
        return "SeedVR2"
    if has("blocks_self_attn_q") and (has("head_modulation") or (
        has("blocks_cross_attn_k") and has("blocks_self_attn_k") and
        any(has("blocks_self_attn_q", dim) for dim in (1536, 3072, 5120))
    )):
        return "Wan"
    if has("double_stream_modulation_img_lin") or has("double_blocks_img_attn_qkv", 6144):
        return "FLUX.2"
    if has("double_blocks_img_attn_qkv", 3072) and (
        has("double_blocks_img_mod_lin") or has("single_blocks_linear1")
    ) and not has("distilled_guidance_layer_norms"):
        return "FLUX.1"
    if has("transformer_blocks_attn_to_q") and (
        has("transformer_blocks_img_mlp_net_proj") or (has("txt_norm") and has("img_in"))
        or (has("txt_in_text_norm") and has("transformer_blocks_img_mlp_gate_up"))
    ):
        return "Qwen Image"
    if (has("layers_attention_qkv", 3840) or has("layers_attention_to_q", 3840)) and (
        has("layers_feed_forward_w1", 3840) or has("cap_embedder")
    ):
        return "Z-Image"
    for width, label in ((2048, "SDXL"), (768, "SD 1.5")):
        if any(has("transformer_blocks_attn2_to_" + proj, width) for proj in ("k", "v")):
            return label
    return ""


@lru_cache(maxsize=4096)
def inspect_header(path, mtime, size):
    # Cache only the resulting label. Never deserialize weights or read the payload.
    try:
        with path.open("rb") as stream:
            length = int.from_bytes(stream.read(8), "little")
            if not 2 <= length <= min(size - 8, 100_000_000):
                return ""
            header = json.loads(stream.read(length).decode("utf-8"))
    except (OSError, ValueError, RecursionError):
        return ""
    if not isinstance(header, dict):
        return ""
    meta = header.pop("__metadata__", None)
    detected = tensor_family(header)
    if isinstance(meta, dict):
        for field in ("ss_base_model_version", "modelspec.architecture", "architecture",
                      "base_model", "baseModel", "ss_sd_model_name"):
            value = meta.get(field)
            if not isinstance(value, str):
                continue
            label = known_family(value[:512])
            if detected == "SDXL" and label in ("Illustrious", "Pony"):
                return label
            if not detected and label:
                return label
    return detected


def family(path, name):
    fallback = ""
    if path:
        for ext in (".metadata.json", ".civitai.info"):
            sidecar = Path(path).with_suffix(ext)
            try:
                stat = sidecar.stat()
                base = read_base(sidecar, stat.st_mtime_ns, stat.st_size)
            except (OSError, ValueError, AttributeError, RecursionError):
                continue
            if base:
                label = known_family(base)
                if label:
                    return label
                fallback = fallback or base
        path = Path(path)
        if path.suffix.lower() in (".safetensors", ".sft"):
            try:
                stat = path.stat()
                detected = inspect_header(path, stat.st_mtime_ns, stat.st_size)
            except OSError:
                detected = ""
            if detected == "SDXL":
                variant = known_family(name)
                if variant in ("Illustrious", "Pony"):
                    return variant
            if detected:
                return detected
    if fallback:
        return fallback
    for part in reversed(Path(name).parts):
        for label, pattern in FAMILIES:
            if re.search(pattern, normalize(part)):
                return label
    return UNKNOWN


def catalog(groups):
    import folder_paths
    entries = {}
    for prefix, folder in groups.items():
        if folder not in folder_paths.folder_names_and_paths:
            continue
        for name in folder_paths.get_filename_list(folder):
            if name.lower().endswith(".gguf") and prefix != "GGUF":
                continue
            key = f"{prefix} | {name}" if prefix else name
            entries[key] = family(folder_paths.get_full_path(folder, name), name)
    return dict(sorted(entries.items(), key=lambda item: (item[1].casefold(), item[0].casefold())))


def model_choices(models):
    """Keep the original loader key for saved workflows and duplicate filenames."""
    choices = {}
    for key, label in models.items():
        source, name = key.split(" | ", 1)
        title = f"{label} · {name}"
        if title in choices:
            title += f" ({GROUPS[source]})"
            while title in choices:
                title += " *"
        choices[title] = key
    return choices


def resolve_model(value):
    models = catalog(GROUPS)
    if value in models:
        return value
    return model_choices(models).get(value)


def encoders():
    import folder_paths
    names = set(folder_paths.get_filename_list("text_encoders"))
    if "clip_gguf" in folder_paths.folder_names_and_paths:
        names.update(folder_paths.get_filename_list("clip_gguf"))
    return sorted(names, key=lambda n: (n.lower().endswith(".gguf"), n.casefold()))


def pick(names, patterns):
    return next((n for p in patterns for n in names if re.search(p, normalize(Path(n).stem))), None)


def recommend(label, clips, vaes):
    kind, patterns, vae_patterns = PROFILES.get(label, (None, (), ()))
    return dict(clip_type=kind, clip=pick(clips, patterns), clip_2=pick(clips, SECOND.get(kind, ())),
                vae=pick(vaes, vae_patterns))


def load_encoder(nodes, first, second, kind):
    loader = "DualCLIPLoader" if second else "CLIPLoader"
    args = [first, second] if second else [first]
    if kind not in getattr(nodes, loader).INPUT_TYPES()["required"]["type"][0]:
        raise ValueError(f"Выберите clip_type для {loader}. Текущее значение — {kind or AUTO}.")
    if any(n.lower().endswith(".gguf") for n in args):
        loader += "GGUF"
    return nodes.NODE_CLASS_MAPPINGS[loader]().load_clip(*args, kind)[0]


def active_loras(lora, strength, lora_stack, lora_config=""):
    import folder_paths
    result = [] if lora == OFF else [(lora, strength, strength)]
    # Older API prompts stored the manager JSON in lora_stack.
    if isinstance(lora_stack, str):
        lora_config, lora_stack = lora_stack or lora_config, None
    if not lora_stack and not lora_config:
        return result
    items = json.loads(lora_config or "[]")
    if not isinstance(items, list):
        raise ValueError("Менеджер LoRA ожидает список.")
    available = set(folder_paths.get_filename_list("loras"))
    for item in items:
        if not isinstance(item, dict) or not isinstance(item.get("enabled", True), bool):
            raise ValueError("Некорректная запись в менеджере LoRA.")
        if not item.get("enabled", True):
            continue
        name, weight = item.get("name"), item.get("strength")
        if not isinstance(name, str) or name not in available:
            raise ValueError(f"Файл LoRA не найден — {name}")
        if type(weight) not in (int, float) or not -10 <= weight <= 10 or not math.isfinite(weight):
            raise ValueError(f"Сила LoRA должна быть от −10 до 10 — {name}")
        result.append((name, weight, weight))
    for entry in lora_stack or ():
        if not isinstance(entry, (tuple, list)) or len(entry) != 3:
            raise ValueError("LORA_STACK — ожидаются имя файла, сила MODEL и сила CLIP.")
        name, model_weight, clip_weight = entry
        if not isinstance(name, str) or name not in available:
            raise ValueError(f"Файл LoRA не найден — {name}")
        if not all(type(w) in (float, int) and math.isfinite(w) for w in (model_weight, clip_weight)):
            raise ValueError(f"Некорректная сила внешней LoRA — {name}")
        result.append((name, model_weight, clip_weight))
    return result


class UniversalLoader:
    CATEGORY = "YP Utils"
    FUNCTION = "load"
    RETURN_TYPES = ("MODEL", "CLIP", "VAE", "STRING")
    RETURN_NAMES = ("MODEL", "CLIP", "VAE", "info")
    DESCRIPTION = "Каталог моделей по семействам. Auto предпочитает встроенные компоненты. Off отключает выход."

    @classmethod
    def INPUT_TYPES(cls):
        import nodes
        models = catalog(GROUPS)
        choices = model_choices(models)
        families = {title: models[key] for title, key in choices.items()}
        loras = catalog({"": "loras"})
        clips = encoders()
        vaes = nodes.VAELoader.INPUT_TYPES()["required"]["vae_name"][0]
        types = set(nodes.CLIPLoader.INPUT_TYPES()["required"]["type"][0])
        types.update(nodes.DualCLIPLoader.INPUT_TYPES()["required"]["type"][0])
        hints = {f: recommend(f, clips, vaes) for f in set(models.values())}
        return {"required": {
            "model_name": (list(choices), {"families": families, "hints": hints, "sources": choices}),
            "clip": ([AUTO, OFF, *clips],),
            "clip_2": ([OFF, *clips], {"tooltip": "Второй текстовый энкодер для Dual CLIP. Для Krea 2 оставьте Off."}),
            "clip_type": ([AUTO, *sorted(types)],),
            "vae": ([AUTO, OFF, *vaes],),
            "lora": ([OFF, *loras], {"families": loras}),
            "strength": ("FLOAT", {"default": 1.0, "min": -10.0, "max": 10.0, "step": 0.05}),
        }, "optional": {
            "lora_config": ("STRING", {"default": ""}),
            "lora_stack": ("LORA_STACK", {"tooltip": "Внешние LoRA применяются после LoRA из менеджера."}),
            "model_catalog": ("BOOLEAN", {"default": False, "tooltip": "Вывести кнопку «Каталог моделей» на субграф."}),
            "lora_manager": ("BOOLEAN", {"default": False, "tooltip": "Вывести кнопку «Менеджер LoRA» на субграф."}),
        }}

    @classmethod
    def VALIDATE_INPUTS(cls, model_name):
        return True if resolve_model(model_name) else f"Модель не найдена — {model_name}"

    def load(self, model_name, clip=AUTO, clip_2=OFF, clip_type=AUTO, vae=AUTO, lora=OFF, strength=1.0,
             lora_stack=None, model_catalog=False, lora_manager=False, lora_config=""):
        import nodes
        import folder_paths
        stack = active_loras(lora, strength, lora_stack, lora_config)
        key = model_name if model_name.partition(" | ")[0] in GROUPS else resolve_model(model_name)
        if not key:
            raise ValueError(f"Модель не найдена — {model_name}")
        source, name = key.split(" | ", 1)
        label = family(folder_paths.get_full_path_or_raise(GROUPS[source], name), name)
        hints = recommend(label, encoders(), nodes.VAELoader.INPUT_TYPES()["required"]["vae_name"][0])
        text = decoder = None
        if source == "CKPT":
            model, text, decoder = nodes.CheckpointLoaderSimple().load_checkpoint(name)
            if getattr(decoder, "first_stage_model", None) is None:
                decoder = None
        elif source == "GGUF":
            model, = nodes.NODE_CLASS_MAPPINGS["UnetLoaderGGUF"]().load_unet(name)
        else:
            model, = nodes.UNETLoader().load_unet(name, "default")

        clip_info = vae_info = "из checkpoint"
        if clip == OFF or (clip == AUTO and label == "SeedVR2" and text is None):
            text, clip_info = None, OFF
        elif clip != AUTO or text is None or clip_2 != OFF:
            first = hints["clip"] if clip == AUTO else clip
            kind = hints["clip_type"] if clip_type == AUTO else clip_type
            second = clip_2 if clip_2 != OFF else None
            if clip == AUTO and kind in SECOND and not second:
                second = hints["clip_2"]
                if not second:
                    raise ValueError(f"{label} — выберите clip_2 для {kind}.")
            if not first:
                raise ValueError(f"{label} — выберите clip и clip_type вручную или укажите Off.")
            text = load_encoder(nodes, first, second, kind)
            clip_info = f"{kind} / {first}" + (f" + {second}" if second else "")
        if vae == OFF:
            decoder, vae_info = None, OFF
        elif vae != AUTO or decoder is None:
            vae_info = hints["vae"] if vae == AUTO else vae
            if not vae_info:
                raise ValueError(f"{label} — выберите vae вручную или укажите Off.")
            decoder, = nodes.VAELoader().load_vae(vae_info)
        applied = []
        for filename, weight, clip_weight in stack:
            model, text = nodes.LoraLoader().load_lora(model, text, filename, weight, clip_weight)
            applied.append(f"{filename} × {weight}" if weight == clip_weight else
                           f"{filename} · MODEL × {weight} · CLIP × {clip_weight}")
        lora_info = "\nLoRA — ".join(applied) or OFF
        info = f"{label} · {name}\nCLIP — {clip_info}\nVAE — {vae_info}\nLoRA — {lora_info}"
        return model, text, decoder, info
