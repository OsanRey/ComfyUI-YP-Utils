"""Local RU→EN prompt translation with explicit models and preserved syntax."""
import re
from functools import lru_cache
from pathlib import Path
from threading import RLock

MODELS = {"OPUS RU→EN": "opus-mt-ru-en", "NLLB 600M": "nllb-200-distilled-600M"}
_LOCK = RLock()
_CYRILLIC = re.compile(r"[А-Яа-яЁё]")
def translate_prompt(text, translate):
    """Translate complete paragraphs, preserving context and paragraph spacing."""
    parts = re.split(r"(\r?\n[ \t]*\r?\n)", text)
    for index in range(0, len(parts), 2):
        value = parts[index]
        if not _CYRILLIC.search(value):
            continue
        leading = value[:len(value) - len(value.lstrip())]
        trailing = value[len(value.rstrip()):]
        parts[index] = leading + translate(value.strip()) + trailing
    return "".join(parts)


def model_path(name):
    import folder_paths
    roots = [Path(folder_paths.models_dir) / "kkTranslator"]
    if "kkTranslator" in folder_paths.folder_names_and_paths:
        roots.extend(Path(path) for path in folder_paths.get_folder_paths("kkTranslator"))
    roots.extend(Path(path).parent / "kkTranslator" for path in folder_paths.get_folder_paths("checkpoints"))
    for root in roots:
        candidate = root / MODELS[name]
        if (candidate / "config.json").is_file():
            return candidate
    raise FileNotFoundError(f"Модель {MODELS[name]} не найдена в models/kkTranslator. Автозагрузка отключена.")


@lru_cache(maxsize=1)
def load_model(name):
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
    path = model_path(name)
    tokenizer = AutoTokenizer.from_pretrained(path, local_files_only=True,
        **({"src_lang": "rus_Cyrl"} if name == "NLLB 600M" else {}))
    model = AutoModelForSeq2SeqLM.from_pretrained(path, local_files_only=True).eval().to("cpu")
    return tokenizer, model


def translate_block(tokenizer, model, text, name):
    import torch
    inputs = tokenizer(text, return_tensors="pt", truncation=False)
    limit = min(512, getattr(tokenizer, "model_max_length", 512))
    if inputs["input_ids"].shape[-1] > limit:
        raise ValueError("Фрагмент слишком длинный для перевода. Разделите его пустой строкой на абзацы.")
    kwargs = {"forced_bos_token_id": tokenizer.convert_tokens_to_ids("eng_Latn")} if name == "NLLB 600M" else {}
    with torch.inference_mode():
        tokens = model.generate(**inputs, num_beams=4, do_sample=False, max_new_tokens=512, **kwargs)[0]
    eos = model.generation_config.eos_token_id
    eos_ids = eos if isinstance(eos, list) else [eos]
    if int(tokens[-1]) not in eos_ids:
        raise ValueError("Перевод достиг лимита длины. Разделите текст на более короткие фрагменты.")
    result = tokenizer.decode(tokens, skip_special_tokens=True).strip()
    if not result:
        raise ValueError("Модель вернула пустой перевод.")
    return result


class PromptTranslator:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "translate": (["RU → EN", "off"], {"default": "RU → EN"}),
            "model_name": (list(MODELS), {"default": "OPUS RU→EN", "tooltip": "Локальная модель. OPUS — русский → английский. CPU, без занятия VRAM."}),
            "prompt_text": ("STRING", {"multiline": True, "default": ""}),
        }}

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = "YP Utils/Text"

    def run(self, translate, model_name, prompt_text, **legacy):
        if translate == "off":
            result = prompt_text
        else:
            # CPU cache and generation are shared and serialized across instances.
            # Lazy loading also allows English-only prompts without model files.
            with _LOCK:
                def block(text):
                    tokenizer, model = load_model(model_name)
                    return translate_block(tokenizer, model, text, model_name)
                result = translate_prompt(prompt_text, block)
        return {"ui": {"yp_translation": [result]}, "result": (result,)}
