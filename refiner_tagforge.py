"""Local TagForge lookup for Prompt Refiner. No GPU or network dependencies."""
import csv
import re
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

MARKER = "[[TAGFORGE]]"
ROOT = Path(__file__).resolve().parent.parent / "ComfyUI-YP-TagForge-Plus"
FILES = ("tags/danbooru.csv", "tags/danbooru_e621_merged.csv",
         "tags/extra-quality-tags.csv", "data/danbooru_tags.csv", "translate/Ru_translated.csv")
MAX_TAGS = 20
MAX_CHARS = 320


class TagIndex(NamedTuple):
    canonical: dict
    lookup: dict
    roles: dict
    # Only the per-request copy carries user-specified tags.
    pinned: tuple = ()


# Keep gestures, motion and positions in the caption, including valid booru actions.
PROSE = set("""waving waving_hand holding facing looking standing sitting walking running kneeling
lying leaning jumping flying smiling pointing riding hugging kissing reaching dancing waving_arms
next_to beside between underneath adjacent_to in_front_of side_by_side eye_contact medium medium_shot
left right side front behind above below background foreground from_side from_behind from_above
from_below hand_up arms_up arm_up back turned facing_away left_side right_side""".split())
STOP = set("""a an the by of as at it to with and for on or in is are was be his her he she they
from this that one single alone no not over under across out into near while next off up down
left right behind above below side beside between toward through away after перед слева справа сзади
в на и с к по у без от под за из он она не со во""".split())


def key(value):
    return " ".join(value.casefold().replace("_", " ").replace("ё", "е").split())


def prose_only(tag):
    return tag in PROSE or tag.startswith(("on_", "under_", "behind_", "above_", "below_", "in_front_of_",
                                         "looking_", "holding_", "waving_", "facing_", "standing_",
                                         "sitting_", "walking_", "running_", "pointing_", "reaching_"))


def rows(path):
    if path.is_file():
        with path.open(encoding="utf-8-sig", newline="") as stream:
            yield from csv.reader(stream)


def dictionary(root=None):
    root = root or ROOT
    paths = [root / name for name in FILES]
    return _load(tuple((path, path.stat().st_mtime_ns) for path in paths if path.is_file()))


@lru_cache(maxsize=1)
def _load(stamps):
    # Main Danbooru names and aliases take precedence over e621 equivalents.
    canonical, lookup, roles = {}, {}, {}
    for path, _ in stamps:
        if path.name == "Ru_translated.csv":
            for row in rows(path):
                if len(row) >= 2 and row[1].strip() and (tag := lookup.get(key(row[0]))):
                    lookup.setdefault(key(row[1]), tag)
            continue
        for row in rows(path):
            if len(row) < 2 or row[0] == "tag" or row[1] in {"2", "6", "13"}:
                continue
            tag = row[0].strip().lower()
            name = key(tag)
            if not name or "," in tag:
                continue
            canonical.setdefault(name, tag)
            if row[1] in {"1", "8"}:
                roles.setdefault(tag, "artist")
            elif row[1] in {"4", "11"}:
                roles.setdefault(tag, "character")
            if path.name == "danbooru.csv":
                lookup[name] = tag
            else:
                lookup.setdefault(name, tag)
            if len(row) > 3:
                for alias in row[3].split(","):
                    if alias and not alias.startswith("/"):
                        lookup.setdefault(key(alias), tag)
    return TagIndex(canonical, lookup, roles)


def source_tags(prompt, db):
    """Keep explicit fields independently of the limited candidate list."""
    pinned = {}
    for field in re.split(r"[,;\n]", prompt):
        raw = field.strip()
        if not raw:
            continue
        weight = re.fullmatch(r"\((.+):([+-]?\d*\.?\d+)\)", raw)
        value = weight[1].strip() if weight else raw
        label = re.match(r"(?i)^(@|(?:artist|автор|художник|character|персонаж)\s*:\s*)", value)
        role = None
        if label:
            role = "character" if label[0].lower().startswith(("character", "персонаж")) else "artist"
            value = value[label.end():].strip()
        name = key(value.replace(r"\(", "(").replace(r"\)", ")"))
        if not name:
            continue
        tag = db.lookup.get(name)
        if not tag and not role:
            # Also recognize named credits and multi-word characters in prose.
            for handle in re.findall(r"(?<!\w)@([\w.-]+)", value):
                handle = handle.rstrip(".")
                artist = db.lookup.get(key(handle), handle)
                pinned.setdefault(artist, ("@" + handle, "artist"))
            words = re.findall(r"[^\W_]+(?:-[^\W_]+)*", name)
            for start in range(len(words)):
                for end in range(min(start + 6, len(words)), start + 1, -1):
                    candidate = db.lookup.get(" ".join(words[start:end]))
                    if db.roles.get(candidate) == "character":
                        pinned.setdefault(candidate, (candidate.replace("_", " "), "character"))
                        break
            continue
        role = role or db.roles.get(tag)
        # A Russian action fragment is prose. Literal booru tags are intentional.
        if not role and name not in db.canonical and (name in STOP or prose_only(tag)):
            continue
        tag = tag or name.replace(" ", "_")
        rendered = value if role or weight or name in db.canonical else tag.replace("_", " ")
        if role == "artist":
            rendered = "@" + rendered
        if weight:
            rendered = f"({rendered}:{weight[2]})"
        pinned.setdefault(tag, (rendered, role))
    return tuple((tag, text, role) for tag, (text, role) in pinned.items())


def russian_forms(words):
    """Try frequent case endings, accepting only phrases in the translation file."""
    if not re.fullmatch("[а-я]+", words[-1]) or len(words[-1]) < 4:
        return
    noun = words[-1]
    bases = [noun]
    # Direction adjectives such as "левой" must never yield a noun ("лев").
    if re.fullmatch(r"(?:лев|прав)(?:ый|ая|ое|ые|ой|ую|ом|ым|ых|ыми|ого|ому)", noun):
        return
    for ending in ("ами", "ями", "ах", "ях", "ом", "ой", "ем", "ов", "е", "у", "а", "ы", "и"):
        if noun.endswith(ending):
            root = noun[:-len(ending)]
            if ending in ("ами", "ями", "ах", "ях", "ов"):
                bases.extend((root + "ы", root + "и", root + "а", root + "я", root))
            else:
                bases.extend((root, root + "а", root + "я"))
            break
    modifiers = [" ".join(words[:-1])]
    if len(words) == 2:
        stem = re.sub("(ого|его|ому|ему|ыми|ими|ым|им|ом|ой|ую|юю|ых|их|ей|ем)$", "", words[0])
        if stem != words[0]:
            modifiers.extend(stem + suffix for suffix in ("ый", "ий", "ая", "яя", "ое", "ее", "ые", "ие"))
    for modifier in modifiers:
        for base in bases:
            yield (modifier + " " + base).strip()


def candidates(prompt, db):
    lookup = db.lookup
    found = {}
    # Longest phrase wins. Never join separate comma-delimited fragments.
    for fragment in re.split(r"[,;.!?\n:]", prompt):
        words = re.findall(r"[^\W_]+(?:-[^\W_]+)*", key(fragment))
        start = 0
        while start < len(words):
            for end in range(min(start + 6, len(words)), start, -1):
                phrase = " ".join(words[start:end])
                if phrase in STOP or len(phrase) < 2:
                    continue
                tag = lookup.get(phrase)
                if not tag and end - start <= 2:
                    tag = next((lookup[s] for s in russian_forms(words[start:end]) if s in lookup), None)
                if not tag or prose_only(tag):
                    continue
                if len(tag) <= 48:
                    found.setdefault(tag, None)
                start = end
                break
            else:
                start += 1
            if len(found) >= MAX_TAGS:
                break
        if len(found) >= MAX_TAGS:
            break
    choices = []
    for tag in found:
        rendered = tag.replace("_", " ")
        if len(", ".join([*choices, rendered])) <= MAX_CHARS:
            choices.append(rendered)
    return choices


def prepare(prompt, instruction):
    # Migrate the former bundled vocabulary in saved workflow snapshots.
    if (MARKER not in instruction and instruction.startswith("Write one English image prompt for Anima Base")
            and "\nVocabulary:\n1girl, solo," in instruction):
        instruction = re.sub(r"\nVocabulary:\n[^\n]+", "\n" + MARKER, instruction, count=1)
        instruction = instruction.split("Example of the output format")[0].rstrip()
        instruction = instruction.replace("Output one paragraph with a small tag prefix followed by natural English sentences.", "")
        instruction = instruction.replace("End the prefix with a period. If nothing fits, skip the prefix.", "")
    if MARKER not in instruction:
        return instruction, None
    db = dictionary()
    db = db._replace(pinned=source_tags(prompt, db))
    choices = candidates(prompt, db)
    selection = ", ".join(choices) or "(empty list, use prose only)"
    instruction = instruction.replace(MARKER, selection, 1).replace(MARKER, "")
    if db.pinned:
        instruction += "\nThe original tags are retained automatically. Describe what they depict in SCENE."
        characters = [text for _, text, role in db.pinned if role == "character"]
        if characters:
            instruction += ("\nNamed characters in the scene: " + ", ".join(characters) +
                            ". Use these proper names directly as subjects, never as metaphors, styles or inspiration.")
        if any(role == "artist" for _, _, role in db.pinned):
            instruction += "\nArtist credits are stored separately. Do not depict artists or mention them in SCENE."
    instruction += """

Return exactly two lines without Markdown:
TAGS: a comma-separated subset of the supplied candidates, or blank if none fit
SCENE: complete English sentences describing the whole image, including EVERY detail even if absent from the tags.
Keep all gestures, poses, movements and spatial relations in SCENE only. Never invent tags.
Preserve the exact framing in the opening phrase of SCENE whenever specified. Keep camera terms intact.
State who looks at whom explicitly. Facing someone does not imply looking at them.
Keep each person's hair, clothing and hand actions attached to that person. Include the setting and weather in the caption even when tagged."""
    return instruction, db


def finish(output, db):
    if not output.strip():
        return ""
    canonical, lookup = db.canonical, db.lookup
    parts = re.split(r"(?im)(?:^|\s)\**(?:SCENE|DESCRIPTION|CAPTION)\**\s*:\**\s*", output.strip(), maxsplit=1)
    prefix = re.sub(r"(?i)^\**tags\**\s*:\**\s*", "", parts[0].strip())
    if len(parts) == 2:
        scene = parts[1].strip()
    else:
        # Some checkpoints return the older "tags. Caption" format.
        split = re.split(r"\.\s+|\n+", prefix, maxsplit=1)
        labelled = prefix != parts[0].strip()
        if not labelled:
            fields = split[0].rstrip(".").split(",")
            labelled = (any(key(t.strip().lstrip("@")) in lookup for t in fields)
                        and all(len(t.split()) <= 7 for t in fields))
        if labelled:
            prefix, scene = split[0], split[1] if len(split) > 1 else ""
        else:
            prefix, scene = "", output
    valid = [text for _, text, _ in db.pinned]
    pinned = {key(tag) for tag, _, _ in db.pinned}
    pinned.update(key(text.lstrip("@")) for text in valid)
    extra = []
    scene_words = set(re.findall(r"\w+", key(scene)))
    for raw in prefix.strip(" .").split(","):
        name = key(raw.strip().lstrip("@"))
        if name in {"", "none", "n/a", "[]", "(none)"}:
            continue
        tag = lookup.get(name)
        if name in pinned or (tag and key(tag) in pinned) or (tag and tag in db.roles):
            continue
        if tag and key(tag) in canonical and name not in STOP and not prose_only(tag):
            rendered = tag.replace("_", " ")
            if rendered not in valid:
                valid.append(rendered)
        elif name not in key(scene) and name not in extra:
            # Do not repeat dangling prepositions or details already in the caption.
            words = set(re.findall(r"\w+", name)) - {"a", "an", "the", "of", "on", "in", "at", "to"}
            if name != "next to" and words and not words.issubset(scene_words):
                extra.append(name)
    if extra:
        if scene and scene[-1] not in ".!?":
            scene += "."
        details = ", ".join(extra[:-1]) + " and " + extra[-1] if len(extra) > 1 else extra[0]
        scene = (scene + " The scene shows " + details + ".").strip()
    return ((", ".join(valid) + ". " if valid else "") + scene).strip()
