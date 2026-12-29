"""CPU-only profile and response handling."""
import json
import re
from math import log

MODES = {
    "Preset Default": "",
    "Translate": "Translate to English with minimal normalization only. Add no visual details.",
    "Faithful": "Clarify wording and structure only. Preserve all facts and exclusions. Add nothing.",
    "Balanced": "If useful, clarify composition, setting, materials and light without contradicting the request.",
    "Creative": "Develop the idea with fitting visual details while preserving explicit constraints, counts and actions.",
}
RATIOS = "1:1 5:4 4:5 4:3 3:4 3:2 2:3 16:9 9:16 21:9".split()
FORMATS = {"plain_text": ("none", "first_frame"), "tags_scene": ("tagforge",),
           "h3_i2v": ("h3_i2v",), "json": ("none",)}
TECH = re.compile(r"<(?:lora|lyco|embedding|hypernet):[^<>\n]+>|<\|[^|\n]+\|>|"
                  r"\((?:[^()\n]|\([^()\n]*\))+?:[+-]?\d*\.?\d+\)|"
                  r"(?<!\w)@[\w.-]*[\w-]|\b(?:trigger|embedding|artist|character|автор|персонаж|триггер):[ \t]*[^,;\n]+|"
                  r"\[(?:ref|image|picture)\s*#?\d+\]|<Picture \d+>", re.I)
QUOTES = re.compile(r'"([^"\n]+)"|«([^»\n]+)»|“([^”\n]+)”')


def validate(profile):
    if not isinstance(profile, dict):
        raise ValueError("Profile must be an object")
    fmt = profile.get("output_format", "plain_text")
    if not isinstance(fmt, str) or profile.get("postprocessor", "none") not in FORMATS.get(fmt, ()):
        raise ValueError("Invalid profile format or postprocessor")
    if not isinstance(profile.get("system_prompt", ""), str):
        raise ValueError("Invalid system prompt")
    if profile.get("default_refinement_mode", "Preset Default") not in list(MODES):
        raise ValueError("Invalid default refinement mode")
    return profile


def instruction_for(text, profile, mode, suggest, refs, *, mixed=False):
    if mode not in MODES:
        raise ValueError("Invalid refinement mode")
    rules = [profile.get("system_prompt", "")]
    marker = text.rstrip().lower().endswith(("user's input:,", "user's input:"))
    if not marker:
        rules.append(text)
    if MODES[mode] and not (mixed and mode in ("Translate", "Faithful")):
        rules.append("Override expansion and length guidance only. " + MODES[mode] +
                     " Avoid padding detailed input. Keep profile format and exact inscriptions.")
    if mode in ("Translate", "Faithful") and not refs and profile.get("output_format", "plain_text") == "plain_text":
        rules.append("For a bare subject return just its English noun phrase. Example: Красный дом → A red house. No inferred style, background, lighting or quality tags.")
    if refs:
        rules.append("References in order: " + ", ".join(refs) +
                     ". Respect assigned roles. Keep subjects distinct." +
                     ("" if mixed else " Use only visible evidence."))
        if mixed:
            rules.append(
                "The user's text overrides every conflicting reference detail in every mode. "
                "Treat images as the baseline and text as instructions for the final result, even for changes "
                "that are not visible. Apply each change only to its intended subject. Keep all other visible "
                "traits, identity, proportions, accessories and style unless explicitly changed. "
                "Describe only the resulting scene in English. Omit superseded poses, clothing, hair colors, "
                "settings, camera angles, expressions and their dependent details. Do not describe the original, "
                "the editing process or a before/after comparison. Preserve requested sequences for video. "
                "Before answering, check each change and exclusion against the final description. "
                "If using TAGS and SCENE, write TAGS from the final SCENE only. Both must agree.")
            if mode in ("Translate", "Faithful"):
                rules.append("Translate faithfully. Include only requested edits and unchanged reference facts.")
    if profile.get("output_format") == "json" or suggest:
        fields = '{"prompt":"complete formatted prompt with escaped newlines"'
        if suggest:
            fields += ',"aspect_ratio":"one of ' + " ".join(RATIOS) + ' or auto"'
            rules.append("Choose canvas from original ratio, dimensions, intended use, subject and composition in that order. Ignore added details.")
        rules.append("Outer response MUST be JSON only. Apply profile formatting inside prompt. Schema: " + fields + "}")
    return "\n".join(filter(None, [*rules, text if marker else ""])), mode


def requested_ratio(prompt):
    match = re.search(r"(?<![\w.:])(\d{1,2})\s*:\s*(\d{1,2})(?!\d|\.\d|\))", prompt)
    if not match:
        match = re.search(r"(?<!\d)(\d{2,5})\s*[xх×]\s*(\d{2,5})(?!\d)", prompt, re.I)
    if match:
        w, h = map(int, match.groups())
        if w and h:
            def distance(r):
                x, y = map(int, r.split(":"))
                return abs(log(w*y/(h*x)))
            return min(RATIOS, key=distance)
    return "auto"


def looks_structured(text):
    return bool(re.match(r'^\{|^\[\s*(?:[\[{"\]]|[-\d]|true\b|false\b|null\b)', text))


def final_text(answer):
    answer = re.sub(r"(?is)<think>.*?(?:</think>|$)", "", answer).strip()
    return re.split(r"(?i)</think>", answer)[-1].strip()


def normalize_tags_scene(answer, warnings):
    # Canonical labels let TagForge validate tags even when the caption is missing.
    label = (r"(?im)^[ \t]*(?:#{1,6}\s+|[-*]\s+)?\**(tags|scene|description|caption)"
             r"\**[ \t]*(?:[:：]|[-–—](?=\s)|(?=\r?$))\**")
    answer = re.sub(label, lambda m: m[1].upper() + ":", answer)
    prefix = re.search(r"(?m)^TAGS:", answer)
    if prefix:
        answer = answer[prefix.start():]
    boundary = r"(?:^|\s)" if prefix else r"^"
    fields = re.split(boundary + r"\**(?:scene|description|caption)\**\s*[:：]\**\s*",
                      answer, maxsplit=1, flags=re.I | re.M)
    head = fields[0].removeprefix("TAGS:").strip()
    parts = re.split(r"\.\s+|\n+", head, maxsplit=1)
    candidate = parts[0].rstrip(".")
    # Only treat an unlabelled list as booru tags when it has a distinctive token.
    legacy = (re.fullmatch(r"\w+(?:,\s*\w+)+", candidate)
              and ("_" in candidate or re.search(r"\b\d+(?:girls?|boys?)\b", candidate)))
    if len(fields) == 2:
        tags = head if prefix or legacy else ""
        scene = fields[1].strip()
    elif prefix or legacy:
        tags = candidate
        scene = parts[1] if len(parts) > 1 else ""
    else:
        tags, scene = "", answer
    if not tags and not scene:
        raise ValueError("Empty TAGS and SCENE")
    if not prefix or len(fields) != 2 or not scene:
        warnings.append("Recovered nonstandard Anima response" if scene else "Missing SCENE, using tags only")
    return f"TAGS: {tags}\nSCENE: {scene}"


def parse(answer, fmt, suggest, partial, warnings):
    if not isinstance(answer, str):
        raise ValueError("Invalid Generate Text response")
    answer = final_text(answer)
    answer = re.sub(r"^\x60{3}(?:json|text|markdown)?\s*|\s*\x60{3}$", "", answer, flags=re.I).strip()
    if not answer:
        raise ValueError("No final text. Increase max_length or disable thinking.")
    ratio = "auto"
    if fmt == "json" or (suggest and fmt != "tags_scene") or looks_structured(answer):
        try:
            obj = json.loads(answer)
        except json.JSONDecodeError:
            match = re.match(r'^\{\s*"prompt"\s*:\s*', answer)
            if not partial or not match:
                raise
            value, _ = json.JSONDecoder().raw_decode(answer, match.end())
            obj = {"prompt": value}
            warnings.append("best_effort: recovered complete prompt from invalid JSON")
        if isinstance(obj, dict) and "expanded_caption" in obj and "prompt" not in obj:
            obj["prompt"] = obj["expanded_caption"]
        if fmt == "tags_scene" and isinstance(obj, dict) and "prompt" not in obj:
            fields = {k.lower(): v for k, v in obj.items()}
            tags = fields.get("tags", "")
            scene = fields.get("scene", fields.get("description", fields.get("caption", "")))
            if isinstance(tags, list) and all(isinstance(t, str) for t in tags):
                tags = ", ".join(tags)
            if isinstance(tags, str) and isinstance(scene, str) and (tags or scene):
                obj["prompt"] = f"TAGS: {tags}\nSCENE: {scene}"
                warnings.append("Recovered TAGS/SCENE from JSON")
        if not isinstance(obj, dict) or not isinstance(obj.get("prompt"), str):
            raise ValueError("Expected JSON object with a string prompt")
        answer = obj["prompt"].strip()
        if suggest:
            ratio = obj.get("aspect_ratio")
            if ratio not in [*RATIOS, "auto"]:
                warnings.append("Invalid or missing aspect_ratio")
                ratio = "auto"
    if not answer or looks_structured(answer) or re.search(r"\x60{3}|</?think>|<\|im_(start|end)\|>", answer):
        raise ValueError("Empty, nested JSON or service markup in prompt")
    if fmt == "tags_scene":
        answer = normalize_tags_scene(answer, warnings)
    if fmt == "h3_i2v" and any(answer.count(field) > 1 for field in
                               ("integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:")):
        raise ValueError("Duplicate H3 fields")
    if fmt == "h3_i2v" and (re.search(r"\{[^}]*\}", answer) or answer.count("<d>") != answer.count("</d>")):
        raise ValueError("Incomplete H3 template or dialogue")
    if answer.endswith((",", ":", "…", " and", " with")) or answer.count('"') % 2:
        warnings.append("Possibly incomplete answer. Check max_length.")
    return answer, ratio


def protect_lettering(prompt):
    # Keep the words in context and provide an unambiguous copy target.
    literals = list(dict.fromkeys(next(filter(None, m.groups())) for m in QUOTES.finditer(prompt)))
    if not literals:
        return ""
    return "Copy each quoted string verbatim in its original position, including Cyrillic. Never translate these strings: " + json.dumps(literals, ensure_ascii=False)


def preserve(source, result, warnings):
    missing = []
    # Quoted signs are verified verbatim, never moved into a tag prefix.
    for token in dict.fromkeys(TECH.findall(QUOTES.sub("", source))):
        if token.startswith("("):
            # A model may copy the full weighted field but drop its parentheses.
            bare = re.escape(token[1:-1])
            result = re.sub(r"(?<![\w(])" + bare + r"(?![\w)]|\.\d)", lambda _: token, result)
        if token not in result:
            label, sep, value = token.partition(":")
            if sep and label.lower() in ("artist", "character", "автор", "персонаж") and value.strip() in result:
                continue
            missing.append(token)
        elif result.count(token) > 1:
            head, tail = result.split(token, 1)
            result = head + token + re.sub(r"(?:,\s*)?" + re.escape(token), "", tail)
    if missing:
        warnings.append("Restored technical elements")
        result = ", ".join([*missing, result])
    for match in QUOTES.finditer(source):
        literal = next(filter(None, match.groups()))
        if literal not in result:
            raise ValueError("Quoted text changed or missing")
    return result


def suffix_text(text, suffix):
    if not suffix.strip():
        return text
    base = text.rstrip().rstrip(",")
    sep = " " if base.endswith((".", "!", "?", "。")) else ", "
    return sep.join(filter(None, (base, suffix.strip())))
