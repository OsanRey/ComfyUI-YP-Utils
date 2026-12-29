"""Local TagForge lookup for Prompt Refiner. No GPU or network dependencies."""
import csv
import re
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple

if __package__:
    from . import refiner_visual as visual
    from . import refiner_edits as edits
else:
    import refiner_visual as visual
    import refiner_edits as edits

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
    offered: tuple = ()
    warnings: tuple = ()
    visual: bool = False
    excluded: frozenset = frozenset()
    edit_request: str = ""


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
            yield from csv.reader(stream, strict=True)


def stamps(root=None):
    root = root or ROOT
    paths = [root / name for name in FILES]
    return tuple((path, path.stat().st_mtime_ns, path.stat().st_size) for path in paths if path.is_file())


def dictionary(root=None):
    return _load(stamps(root))


@lru_cache(maxsize=1)
def _load(stamps):
    # Main Danbooru names and aliases take precedence over e621 equivalents.
    canonical, lookup, roles = {}, {}, {}
    invalid = 0
    for path, _, _ in stamps:
        if path.name == "Ru_translated.csv":
            for row in rows(path):
                if len(row) >= 2 and row[1].strip() and (tag := lookup.get(key(row[0]))):
                    lookup.setdefault(key(row[1]), tag)
            continue
        for row in rows(path):
            if not row or row[0] == "tag":
                continue
            if len(row) < 2 or not row[1].isdigit():
                invalid += 1
                continue
            if row[1] in {"2", "6", "13"}:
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
    warnings = [] if canonical else ["TagForge dictionary missing or empty"]
    if invalid:
        warnings.append(f"TagForge skipped {invalid} invalid rows")
    return TagIndex(canonical, lookup, roles, warnings=tuple(warnings))


NEGATIVE = re.compile(r"(?i)\b(?:without|no|not|avoid|except|exclude|excluding|negative|без|не|нет|кроме|исключить|никаких)\b([^,;.!?\n]*)")


def unquoted(prompt):
    return re.sub(r'"[^"]*"|«[^»]*»|<[^>]+>', " ", prompt)


def positive(prompt):
    # Suppress ambiguous negative spans only for lookup. Full prose still reaches the LLM.
    return NEGATIVE.sub(" ", unquoted(prompt))


def source_tags(prompt, db):
    """Keep explicit fields independently of the limited candidate list."""
    pinned = {}
    for field in re.split(r"[,;\n]", positive(prompt)):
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
        if tag and name != key(tag) and re.fullmatch(r"solo|\d+\+?(?:girls?|boys?|others?|people)", tag):
            continue
        if not tag and not role and (weight or re.fullmatch(r"[\w-]+(?:_[\w-]+)+|\d+(?:girls?|boys?|others?)|solo", value)):
            pinned.setdefault(name.replace(" ", "_"), (raw, None))
            continue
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
    for fragment in re.split(r"[,;.!?\n:]", positive(prompt)):
        words = re.findall(r"[^\W_]+(?:-[^\W_]+)*", key(fragment))
        start = 0
        while start < len(words):
            for end in range(min(start + 6, len(words)), start, -1):
                phrase = " ".join(words[start:end])
                if phrase in STOP or len(phrase) < 2:
                    continue
                tag = lookup.get(phrase)
                if not tag and end - start <= 2:
                    matches = {lookup[s] for s in russian_forms(words[start:end]) if s in lookup}
                    tag = next(iter(matches)) if len(matches) == 1 else None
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
        # Aliases such as "girl" can map to 1girl even in multi-person prose.
        # Count tags require literal evidence, never a translation or an alias.
        if re.fullmatch(r"solo|\d+\+?(?:girls?|boys?|others?|people)", tag):
            if not re.search(r"(?<!\w)" + re.escape(tag) + r"(?!\w)", positive(prompt), re.I):
                continue
        rendered = tag.replace("_", " ")
        if len(", ".join([*choices, rendered])) <= MAX_CHARS:
            choices.append(rendered)
    return choices


def prepare(prompt, instruction, *, faithful=False, visual=False):
    # Migrate the former bundled vocabulary in saved workflow snapshots.
    if (MARKER not in instruction and instruction.startswith("Write one English image prompt for Anima Base")
            and "\nVocabulary:\n1girl, solo," in instruction):
        instruction = re.sub(r"\nVocabulary:\n[^\n]+", "\n" + MARKER, instruction, count=1)
        instruction = instruction.split("Example of the output format")[0].rstrip()
        instruction = instruction.replace("Output one paragraph with a small tag prefix followed by natural English sentences.", "")
        instruction = instruction.replace("End the prefix with a period. If nothing fits, skip the prefix.", "")
    if MARKER not in instruction:
        return instruction, None
    try:
        db = dictionary()
    except (OSError, UnicodeError, csv.Error) as exc:
        db = TagIndex({}, {}, {}, warnings=(f"TagForge: {exc}",))
    mixed = visual and bool(prompt.strip())
    target = edits.target_text(prompt) if mixed else prompt
    db = db._replace(pinned=source_tags(target, db), edit_request=prompt if mixed else "")
    choices = candidates(target, db)
    if mixed:
        # Preserve the relation in "on stomach" / "on bed" instead of hinting at isolated nouns.
        covered = {tag[3:].replace("_", " ") for tag, _, _ in db.pinned if tag.startswith("on_")}
        choices = [choice for choice in choices if choice not in covered]
    excluded = frozenset(tag for span in NEGATIVE.findall(unquoted(prompt))
                         for tag in candidates(span, db)) if visual else frozenset()
    db = db._replace(offered=tuple(choices), visual=visual, excluded=excluded)
    selection = ", ".join(choices) or ("(no text hints, use the images)" if visual else "(empty list, use prose only)")
    if visual:
        # Adapt the bundled phrase in saved Anima snapshots only for this request.
        instruction = instruction.replace("Pick only exact entries that clearly apply.",
                                          "Use clear visual evidence and any matching text hints.")
    instruction = instruction.replace(MARKER, selection, 1).replace(MARKER, "")
    if db.pinned:
        instruction += "\nThe original tags are retained automatically. Describe what they depict in SCENE."
        characters = [text for _, text, role in db.pinned if role == "character"]
        if characters:
            instruction += ("\nNamed characters in the scene: " + ", ".join(characters) +
                            ". Use these proper names directly as subjects, never as metaphors, styles or inspiration.")
        if any(role == "artist" for _, _, role in db.pinned):
            instruction += "\nArtist credits are stored separately. Do not depict artists or mention them in SCENE."
    if visual:
        instruction += """

Text candidates are optional hints, NOT a whitelist. Independently select common Danbooru tags from visible evidence.
Respect the user's changes, exclusions and reference roles. Never guess identities or artists.
Use standard count tokens (1girl for one woman, 1boy for one man, solo for a lone person). Never write "1 woman" or "1 female".
Use short dictionary terms, not descriptive phrases. Prefer individual garment names, accessories, hair and background tags. Use underscores for multiword tags. Put extra modifiers, material and pattern details in SCENE.
Return exactly two lines, without Markdown or notes:
TAGS: 5 to 10 comma-separated booru tags, counts first
SCENE: a complete natural English description of the requested scene. Include every important visual detail in prose, even when already tagged or no tag exists. Describe actions, positions and interactions here."""
        if mixed:
            instruction = instruction.replace("from visible evidence.", "from the edited scene.")
            instruction = instruction.replace("(no text hints, use the images)", "(follow the user's complete text)")
            instruction += "\nUse the requested final state for both fields. Never tag a replaced reference feature."
        elif faithful:
            instruction += "\nUse only visible and explicitly requested details. Do not embellish."
        return instruction, db
    if faithful:
        instruction += """

Return exactly two lines without Markdown:
TAGS: a subset of the candidates explicitly present in the input, or blank
SCENE: restate only what the user supplied in natural English. Do not embellish or list missing details."""
        return instruction, db
    instruction += """

Return exactly two lines without Markdown:
TAGS: a comma-separated subset of the supplied candidates, or blank if none fit
SCENE: complete English sentences describing the whole image, including EVERY detail even if absent from the tags.
Keep all gestures, poses, movements and spatial relations in SCENE only. Never invent tags.
Preserve the exact framing in the opening phrase of SCENE whenever specified. Keep camera terms intact.
State who looks at whom explicitly. Facing someone does not imply looking at them.
Keep each person's hair, clothing and hand actions attached to that person. Include the setting and weather in the caption even when tagged."""
    return instruction, db


COUNT = re.compile(r"solo|(\d+)(\+?)(girl|boy|other)s?")


def conflicting_count(name, counts):
    if not COUNT.fullmatch(name):
        return False
    groups = [COUNT.fullmatch(t) for t in counts | {name} if t != "solo"]
    if len({m[3] for m in groups}) < len(groups):
        return True
    return ("solo" in counts or name == "solo") and (
        len(groups) > 1 or any(m[1] != "1" or m[2] for m in groups))


def finish(output, db, diagnostics=None):
    if not output.strip():
        return ""
    lookup = db.lookup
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
    # Keep the legacy unlabeled prefix parser limited to text-only workflows.
    labelled_tags = re.match(r"(?i)^\**tags\**\s*:", parts[0].strip())
    if db.visual and (not labelled_tags or len(parts) != 2):
        prefix, scene = "", parts[-1].strip()
    if db.visual:
        scene = re.sub(r"\n+References in order: Image [1-4](?:, Image [1-4])*(?:\. Respect assigned roles\. Keep subjects distinct\. Use only visible evidence\.)?$", "", scene).rstrip()
    proposed = [raw.strip() for raw in prefix.strip(" .").split(",") if raw.strip()]
    return select_tags(db, proposed, scene, diagnostics)


def select_tags(db, proposed, scene, diagnostics):
    if db.edit_request:
        check = edits.EditCheck(db.edit_request, scene)
        if diagnostics is not None:
            diagnostics["scene_adjusted"] = scene != check.scene
        scene = check.scene
    else:
        check = None
    valid = [text for _, text, _ in db.pinned]
    pinned = {key(tag) for tag, _, _ in db.pinned}
    pinned.update(key(text.lstrip("@")) for text in valid)
    offered = set(db.offered)
    rejected, aliases, normalized = [], {}, {}
    recovered, from_scene, sources = {}, {}, {}
    seen = set(pinned)
    counts = {key(tag) for tag, _, _ in db.pinned if COUNT.fullmatch(key(tag))}
    evidence, absent, multiple, group_counts = ({}, set(), False, {})
    if db.visual and db.canonical:
        evidence, absent, multiple, group_counts = visual.analyze(scene, db)
    multiple = multiple or any(t not in {"solo", "1girl", "1boy", "1other"} for t in counts) or (
        len(counts - {"solo"}) > 1)
    attributes = {}
    # Keep secondary dictionary synonyms from duplicating an exact primary name.
    def identity(tag):
        return key(db.lookup.get(key(tag), tag))

    def remember(tag):
        seen.add(key(tag))
        seen.add(identity(tag))
        group, value = visual.attribute(tag)
        if group:
            attributes.setdefault(group, set()).add(value)

    for tag, text, _ in db.pinned:
        remember(tag)
        sources[text] = {"field": "input", "method": "protected"}

    def accept(tag, method, raw, proof=None):
        name = key(tag)
        if name not in db.canonical:
            return "unknown_tag"
        if name in pinned or identity(tag) in pinned:
            return "already_protected"
        if tag in db.roles or (db.visual and raw.lstrip("\x60 *").startswith("@")):
            return "unrequested_identity"
        if not db.visual and (key(raw) not in offered or name not in offered):
            return "not_offered"
        if name in seen or identity(tag) in seen:
            return "duplicate"
        if check and "on " + name in pinned:
            return "already_protected"
        if db.visual:
            if any(name == t or name.endswith(" " + t) or identity(tag) == t for t in db.excluded):
                return "excluded_by_text"
            if check and check.conflict(tag):
                return "conflicting_attribute"
            if tag in absent or any(tag.endswith("_" + t) for t in absent):
                return "negated_in_scene"
            if prose_only(tag) or name in STOP:
                return "scene_only"
            if conflicting_count(name, counts) or (name == "solo" and multiple):
                return "conflicting_count"
            count = COUNT.fullmatch(name)
            if count and count[3] in group_counts and count[1] != group_counts[count[3]]:
                return "conflicting_count"
            group, value = visual.attribute(tag)
            if group in attributes and value not in attributes[group]:
                if not multiple or tag not in evidence:
                    return "conflicting_attribute"
        rendered = tag.replace("_", " ")
        remember(tag)
        if COUNT.fullmatch(name):
            counts.add(name)
        valid.append(rendered)
        source = {"field": "SCENE" if method == "scene" else "TAGS", "method": method, "source": raw}
        if proof:
            source["evidence"] = proof.phrase
        sources[rendered] = source
        return None

    # Stable passes: an alias appearing first may not displace an exact proposal.
    buckets = {"exact": [], "alias": [], "normalized": [], None: []}
    for raw in proposed:
        name = key(raw.strip("\x60 *").lstrip("@"))
        tag, method = visual.resolve(name, db)
        buckets[method].append((raw, name, tag))

    for method in ("exact", "alias", "normalized"):
        for raw, name, tag in buckets[method]:
            reason = accept(tag, method, raw)
            if method == "alias" and reason in (None, "duplicate"):
                aliases[raw] = tag
            if method == "normalized" and not reason:
                normalized[raw] = tag
            if reason:
                rejected.append({"tag": raw, "reason": reason})

    # Only use compound components supported by the same local attribute in SCENE.
    for raw, name, _ in buckets[None]:
        reason = "unknown_tag" if db.canonical else "dictionary_unavailable"
        if name in pinned:
            reason = "already_protected"
        elif db.visual and db.canonical and not raw.lstrip("\x60 *").startswith("@"):
            if " " in name and len(name) <= 96 and next(visual.phrases(name, db), None):
                reason = "unconfirmed_component"
            for proof in visual.components(name, db, evidence):
                blocked = accept(proof.tag, "compound", raw, proof)
                if blocked:
                    reason = blocked
                else:
                    recovered.setdefault(raw, []).append(proof.tag)
        if raw not in recovered:
            rejected.append({"tag": raw, "reason": reason})

    for tag, proof in evidence.items():
        if len(valid) >= MAX_TAGS or len(from_scene) >= 8:
            break
        if COUNT.fullmatch(key(tag)):
            continue
        if not accept(tag, "scene", proof.phrase):
            from_scene[tag] = proof.phrase

    if diagnostics is not None:
        diagnostics.update(visual=db.visual, offered=list(db.offered), proposed=proposed,
                           accepted=valid, rejected=rejected, aliases=aliases, normalized=normalized,
                           recovered=recovered, from_scene=from_scene, sources=sources)
    return ((", ".join(valid) + ". " if valid else "") + scene).strip()
