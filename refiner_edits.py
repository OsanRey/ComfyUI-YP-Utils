"""Conservative checks for mixed reference edits. No state shared between executions."""
import re

# Match only bounded phrases. No substitutions inside inscriptions, model tokens or credits.
LITERAL = re.compile(r'"[^"\n]*"|«[^»]*»|“[^”]*”|<[^>]*>|\([^()]*:[+-]?[\d.]+\)|@[\w.-]+')
NEGATIVE = re.compile(r"\b(?:without|no|not|avoid|exclude|без|не|нет|убери\w*|удали\w*)\b[^,;.!?\n]*", re.I)
MULTI = re.compile(r"\b(?:couple|people|women|men|girls|boys|characters|subjects|[2-9]\+?(?:girls|boys)|"
                   r"(?:another|other|second) (?:woman|man|girl|boy|person)|две|два|обе|оба|втор\w*)\b", re.I)
REPLACE = re.compile(r"\b(?:replace|swap|change|замени\w*|поменя\w*|смени\w*)\s+([^,;.!?\n]{1,100}?)\s+(?:with|for|to|на)\s+", re.I)
INSTEAD = re.compile(r"\b(?:instead of|rather than|вместо)\s+([^,;.!?\n]*)", re.I)


# Replace source-side mentions only for candidate extraction. The model sees the complete request.
def target_text(text):
    clean = LITERAL.sub(lambda m: m[0] if m[0].startswith(("@", "(", "<")) else " ", text)
    clean = REPLACE.sub("", clean)
    clean = INSTEAD.sub("", clean)
    return clean


HAIR = {
    "black": "черн", "blue": "син|голуб", "red": "рыж|красн", "blonde": "светл|белокур",
    "white": "бел", "silver": "серебрист", "pink": "розов", "green": "зелен",
    "purple": "фиолетов", "brown": "каштанов|коричнев", "grey": "сед|сер", "dark": "темн",
}
HAIR_COLOR = "|".join(HAIR) + "|blond|gray|auburn|brunette|orange|violet"
COLOR = HAIR_COLOR + "|yellow|gold|beige|navy|burgundy|crimson|turquoise"
DRESS = r"qipao|cheongsam|china dress|chinese dress|gown|dress"
GARMENTS = DRESS + "|coat|jacket|blouse|shirt|sweater|hoodie|kimono|suit|uniform|skirt|jeans|trousers|pants|shorts"
FABRIC = "satin|silk|velvet|leather|cotton|denim|linen|lace|wool"
GARMENT = re.compile(rf"\b(?:(?:{COLOR}|{FABRIC}|long|short|fitted|floral|embroidered|traditional|sleeveless) +){{0,5}}(?P<head>{GARMENTS})\b", re.I)
HAIR_PHRASE = re.compile(rf"\b({HAIR_COLOR})(?=(?: (?:long|short|straight|curly|wavy|braided|silky|thick)){{0,3}}[ -]hair(?:ed)?\b)", re.I)
WORDS = {
    "pose": {
        "sitting": r"sit(?:s|ting)?|seated|сидит|сидя|сидящ\w*|сидяч\w*|посади\w*|садится",
        "standing": r"stand(?:s|ing)?|стоит|стоя|стоящ\w*",
        "kneeling": r"kneel(?:s|ing)?|на коленях",
        "lying": r"lies|lying|prone|supine|лежит|лежа|лежач\w*",
        "running": r"runs?|running|бежит",
    },
    "orientation": {
        "stomach": r"on (?:(?:her|his|their|the) )?(?:stomach|belly)|prone|face down|на животе",
        "back": r"on (?:(?:her|his|their|the) )?back|supine|face up|на спине",
        "side": r"on (?:(?:her|his|their|the) )?side|на боку",
    },
    "support": {
        "bed": r"(?:on|in) (?:(?:a|the|her|his|their) )?(?:\w+ ){0,2}bed|на кровати",
        "sofa": r"on (?:(?:a|the) )?(?:sofa|couch)|на диване",
        "floor": r"on (?:the )?floor|на полу",
        "ground": r"on (?:the )?ground|на земле",
        "chair": r"(?:on|in) (?:(?:a|the) )?chair|на стуле",
    },
    "gaze": {
        "viewer": r"(?:look(?:s|ing)?|gaz(?:es|ing)) (?:directly )?(?:at|toward) (?:the )?(?:viewer|camera)|смотрит в камеру",
        "away": r"look(?:s|ing)? away|смотрит в сторону",
    },
    "expression": {
        "smile": r"smile[sd]?|smiling|улыб\w*",
        "serious": r"serious|stern|серьезн\w*",
        "neutral": r"neutral|expressionless|нейтральн\w*|бесстрастн\w*",
        "sad": r"sad|грустн\w*|печальн\w*",
        "angry": r"angry|злое|сердит\w*",
        "frown": r"frown(?:s|ing)?|хмур\w*",
    },
    "elevation": {
        "from above": r"from above|high[ -]angle(?: view)?|overhead view|вид сверху|сверху",
        "from below": r"from below|low[ -]angle(?: view)?|вид снизу|снизу",
        "eye level": r"(?:at )?eye[ -]level|на уровне глаз",
    },
    "view": {
        "from behind": r"from behind|rear view|back view|со спины|сзади",
        "from side": r"from (?:the )?side|side view|(?:in )?profile|в профиль|сбоку",
        "front view": r"from (?:the )?front|front(?:al)? view|front[ -]facing|анфас|спереди",
    },
    "setting": {
        "beach": r"beach|пляж\w*", "forest": r"forest|лес[ауе]?", "street": r"street|улиц\w*",
        "garden": r"garden|сад[ауе]?", "park": r"park|парк[ауе]?", "studio": r"studio|студи[яию]",
        "bedroom": r"bedroom|спальн[яюеи]", "library": r"library|библиотек\w*",
        "desert": r"desert|пустын\w*", "city": r"city(?:scape)?|город[аеу]?",
    },
}
PATTERNS = {facet: {key: re.compile(r"\b(?:" + regex + r")\b", re.I)
                    for key, regex in values.items()} for facet, values in WORDS.items()}
RU_CLOTHES = {"dress":"плать", "jacket":"куртк|пиджак|курточ", "coat":"пальто",
              "shirt":"рубаш", "blouse":"блуз", "jeans":"джинс", "suit":"костюм",
              "sweater":"свитер", "pants":"брюк", "skirt":"юбк", "hoodie":"худи", "kimono":"кимоно"}


def simple(text):
    return text.lower().replace("_", " ").replace("ё", "е")


def garment_type(head):
    return "dress" if re.fullmatch(DRESS, head) else head


def attributes(text):
    result = {}
    for facet, patterns in PATTERNS.items():
        values = {name for name, pattern in patterns.items() if pattern.search(text)}
        if values:
            result[facet] = values
    hair = {normalize_color(m[1]) for m in HAIR_PHRASE.finditer(text)}
    if hair:
        result["hair"] = hair
    for m in GARMENT.finditer(text):
        head = garment_type(m["head"])
        result.setdefault("clothes", set()).add(head)
        color = re.search(rf"\b({COLOR})\b", m[0])
        if color:
            result.setdefault(head + " color", set()).add(color[1])
    return result


def normalize_color(color):
    return {"blonde":"blond", "gray":"grey"}.get(color, color)


def requested(text):
    clean = simple(NEGATIVE.sub("", LITERAL.sub("", text)))
    clean = re.sub(r"\b(?:light|lighting|sunlight|sun|lit|свет|освещение) (?:from )?(?:above|below|сверху|снизу)\b", "", clean)
    clean = re.sub(r"\b(?:forest|olive) green\b", "green", clean)
    clean = re.sub(rf"\bhair(?: color)? (?:to |is )?({HAIR_COLOR})\b", r"\1 hair", clean)
    result = attributes(clean)
    for color, roots in HAIR.items():
        adjective = rf"(?:{roots})[а-я]*"
        if re.search(rf"\b(?:{adjective} волос[а-я]*|волос[а-я]* (?:на |в )?{adjective})\b", clean):
            result.setdefault("hair", set()).add("blond" if color == "blonde" else color)
    if re.search(r"\bблондин\w*", clean):
        result.setdefault("hair", set()).add("blond")
    for head, stem in RU_CLOTHES.items():
        match = re.search(rf"\b(?:(\w+) )?(?:{stem})[а-я]*\b", clean)
        if match:
            result.setdefault("clothes", set()).add(head)
            for color, roots in HAIR.items():
                if re.fullmatch(rf"(?:{roots})[а-я]*", match[1] or ""):
                    result.setdefault(head + " color", set()).add(color)
    return result


def single(targets, facet):
    values = targets.get(facet, ())
    return next(iter(values)) if len(values) == 1 else None


ACCESSORIES = {"hat":"шляп", "earrings":"серег|серьг", "glasses":"очк", "necklace":"ожерел",
               "scarf":"шарф", "bracelet":"браслет", "cap":"кепк", "gloves":"перчат"}
VIEWS = {"from side":"side", "from behind":"rear", "from below":"low-angle",
         "from above":"high-angle", "eye level":"eye-level", "front view":"front"}
VERBS = {"sitting":"sits", "standing":"stands", "lying":"lies", "kneeling":"kneels", "running":"runs"}
SURFACE = {"bed":"on a bed", "sofa":"on a sofa", "floor":"on the floor",
           "ground":"on the ground", "chair":"on a chair"}
SUBJECT = r"1girl|1boy|she|he|woman|man|girl|boy|subject|person|model|figure"
POSTURE = re.compile(rf"\b(?P<subject>{SUBJECT})(?P<detail> (?:with|in|wearing) (?:[\w-]+ ){{0,12}}[\w-]+?)?"
                     r"\s+(?P<verb>stands|sits|lies|kneels|runs|"
                     r"(?:is )?(?:standing|sitting|seated|lying|kneeling|running))\b", re.I)
QUALIFIERS = re.compile(r"(?: (?:upright|centered|tall))?"
                        r"(?: (?:on (?:her |his |their |the )?(?:stomach|back|side|belly)|face down|face up|"
                        r"(?:on|in) (?:a |the |her |his )?(?:[\w-]+ ){0,2}(?:bed|sofa|couch|floor|ground|chair)))"
                        r"{0,2}(?!\w)", re.I)


def pose_phrase(targets, pronoun="their", participle=False):
    pose = single(targets, "pose")
    if not pose:
        return ""
    parts = [pose if participle else VERBS[pose]]
    orientation = single(targets, "orientation")
    if pose == "lying" and orientation:
        parts.append(f"on {pronoun} {orientation}")
    surface = single(targets, "support")
    if surface:
        parts.append(SURFACE[surface])
    return " ".join(parts)


def pose_instruction(text):
    targets = requested(target_text(text))
    phrase = pose_phrase(targets)
    if not phrase or MULTI.search(text):
        return ""
    view = single(targets, "view")
    gaze = single(targets, "gaze")
    if gaze:
        phrase += ", looking " + ("at the viewer" if gaze == "viewer" else "away")
    if view:
        phrase += ", " + VIEWS[view] + " view"
    return ("Start the description with this required final arrangement in natural English: the subject "
            + phrase + ". Use a noun, never a count tag such as 1girl in prose. "
            "Adapt the limbs and surroundings to this pose. Do not copy incompatible reference geometry.")


def align_pose(fragment, targets):
    pose = single(targets, "pose")
    surface = single(targets, "support")
    orientation = single(targets, "orientation") if pose == "lying" else None
    gaze = single(targets, "gaze")
    match = POSTURE.search(fragment)
    if not pose or not match:
        return fragment
    end = match.end()
    tail = fragment[end:]
    # Consume only the old pose's local qualifiers. Keep clothes, hair and other sentences.
    qualifier = QUALIFIERS.match(tail)
    local = attributes(simple(match[0] + (qualifier[0] if qualifier else "")))
    stale = pose not in local.get("pose", ())
    missing_gaze = gaze and gaze not in attributes(simple(fragment)).get("gaze", ())
    if not stale and (not surface or surface in local.get("support", ())) and (
            not orientation or orientation in local.get("orientation", ())):
        if missing_gaze and qualifier and surface:
            end += qualifier.end()
            direction = "at the viewer" if gaze == "viewer" else "away"
            return fragment[:end] + ", looking " + direction + fragment[end:]
        return fragment
    subject = match["subject"]
    pronoun = ("her" if subject.lower() in {"1girl","she","woman","girl"} else
               "his" if subject.lower() in {"1boy","he","man","boy"} else "their")
    subject = {"1girl":"a woman", "1boy":"a man"}.get(subject.lower(), subject)
    if not match.start():
        subject = subject[0].upper() + subject[1:]
    if qualifier and (surface or orientation):
        tail = tail[qualifier.end():]
    if surface:
        tail = re.sub(r"^ (?:(?:against|in front of) (?:a |the )?(?:\w+ ){0,5}(?:background|backdrop)|in (?:a |the )?studio)\b", "", tail, flags=re.I)
    if stale and pose == "lying":
        tail = re.sub(r"^, (?:her|his|their) body turned (?:slightly )?toward the viewer\b", "", tail, flags=re.I)
        # Retain an accessory mentioned at the end of a discarded arm-position clause.
        tail = re.sub(r"\bOne hand rests [^.!?]*?while the other hangs [^.!?]*?, drawing attention to (?:the )?([^.!?]+)\.",
                      lambda m: m[1][0].upper() + m[1][1:] + " are visible.", tail, flags=re.I)
    verb = match["verb"].lower()
    phrase = pose_phrase(targets, pronoun, verb.endswith(("ing", "ed")))
    if verb.startswith("is "):
        phrase = "is " + phrase
    if missing_gaze:
        phrase += ", looking " + ("at the viewer" if gaze == "viewer" else "away")
    return fragment[:match.start()] + subject + (match["detail"] or "") + " " + phrase + tail


def align_gaze(fragment, targets):
    gaze = single(targets, "gaze")
    if not gaze:
        return fragment
    other = "away" if gaze == "viewer" else "viewer"
    direction = "at the viewer" if gaze == "viewer" else "away"
    return PATTERNS["gaze"][other].sub(lambda m: m[0].split()[0] + " " + direction, fragment)


def repair(scene, targets, removed, excluded):
    """Only replace locally identifiable stale phrases. Leave ambiguous syntax to generation."""
    def change(fragment):
        for item in excluded:
            fragment = re.sub(rf" (?:and|with|wearing) (?:a |the )?(?:(?:{COLOR}) )?{item}\b(?=[.,;]|$)",
                              "", fragment, flags=re.I)
        present = attributes(simple(fragment))
        color = single(targets, "hair")
        if color and present.get("hair", set()) - {color}:
            fragment = HAIR_PHRASE.sub("blonde" if color == "blond" else color, fragment)
        fragment = align_pose(align_gaze(fragment, targets), targets)
        for facet in ("view", "elevation"):
            value = single(targets, facet)
            if value and present.get(facet, set()) - {value}:
                for old, pattern in PATTERNS[facet].items():
                    if old == value:
                        continue
                    replacement = {"from side":"from the side", "front view":"from the front",
                                   "eye level":"at eye level"}.get(value, value)
                    def camera(match):
                        before = match.string[:match.start()].lower()
                        if re.search(r"\b(?:light|lighting|lit|sunlight|shines|glows|illuminated) $", before):
                            return match[0]
                        return VIEWS[value] + " view" if match[0].lower().endswith("view") else replacement
                    fragment = pattern.sub(camera, fragment)
        expression = single(targets, "expression")
        if expression and present.get("expression", set()) - {expression}:
            noun = expression if expression in ("smile", "frown") else expression + " expression"
            fragment = re.sub(r"\b(is|woman|man|girl|boy) (?:smiling|frowning)\b",
                              lambda m: m[1] + (" smiling" if expression == "smile" else
                                  " frowning" if expression == "frown" else " looking " + expression),
                              fragment, flags=re.I)
            fragment = re.sub(r"\b(?:warm |soft |gentle |broad )?(?:smile|frown|(?:serious|sad|neutral|angry|stern|smiling) (?:face|expression))\b",
                              noun, fragment, flags=re.I)
            fragment = re.sub(r"\b(she|he|woman|man|girl|boy) (?:smiles|frowns)\b",
                              lambda m: m[1] + " has a" + ("n " if noun.startswith("a") else " ") + noun,
                              fragment, flags=re.I)
        setting = single(targets, "setting")
        if setting and setting not in present.get("setting", set()):
            location = {"beach":"on a beach", "street":"on a street"}.get(setting, "in a " + setting)
            fragment = re.sub(r"\b(?:in|on|at|inside) (?:a |the )?(?:studio|bedroom|library|forest|garden|street|park|beach|city|desert)\b"
                              r"(?! (?:light|background|backdrop|portrait|photograph))", location, fragment, flags=re.I)
            if setting != "studio":
                fragment = re.sub(rf"\b(?:against|before|in front of) (?:a |the )?(?:(?:{COLOR}|light|warm|plain|solid|smooth|muted|simple|studio) ){{0,6}}(?:background|backdrop)\b",
                                  location, fragment, flags=re.I)
        def clothing(m):
            head = garment_type(m["head"].lower())
            new = single(targets, "clothes")
            color = single(targets, (new or head) + " color")
            if head in targets.get("clothes", ()):
                if color:
                    return re.sub(rf"\b(?:{COLOR})\b", color, m[0], flags=re.I)
            elif new and (head in removed or incompatible(head, targets["clothes"])):
                return (color + " " if color else "") + new
            return m[0]
        if "clothes" in targets:
            # Drop dependent descriptions only when the old garment is actually replaced.
            old = {h for h in present.get("clothes", ()) if h in removed or incompatible(h, targets["clothes"])}
            if old and single(targets, "clothes"):
                stale = "|".join(DRESS if h == "dress" else h for h in old)
                fragment = re.sub(rf"\s+The (?:garment|(?:traditional )?(?:{stale})) (?:has|features|includes) [^.!?\n]+[.!?]",
                                  "", fragment, flags=re.I)
                fragment = re.sub(rf"\b({stale}) (?:detailed with|featuring|trimmed with|embroidered with) [^.,;!?\n]+",
                                  r"\1", fragment, flags=re.I)
            fragment = GARMENT.sub(clothing, fragment)
        return fragment

    parts = re.split("(" + LITERAL.pattern + "|" + NEGATIVE.pattern + ")", scene, flags=re.I)
    return "".join(part if i % 2 else change(part) for i, part in enumerate(parts))


def incompatible(head, wanted):
    if head in wanted:
        return False
    # A jacket may be worn over a shirt. Do not erase compatible layers.
    for group in ({"dress", "shirt", "blouse", "sweater", "hoodie", "kimono", "suit", "uniform"},
                  {"dress", "pants", "jeans", "skirt", "shorts"}, {"coat", "jacket"}):
        if head in group and group & wanted:
            return True
    return False


class EditCheck:
    def __init__(self, text, scene):
        target = target_text(text)
        # A color-only replacement still inherits the noun from the source phrase.
        text = LITERAL.sub(" ", text)
        for match in REPLACE.finditer(text.rstrip()):
            if re.search(r"\b(?:hair|волос\w*)\b", match[1], re.I):
                color = text[match.end():].split()[0].strip(",;.!?")
                target += ", " + color + (" волосы" if re.search("[а-я]", color, re.I) else " hair")
        self.targets = requested(target)
        removed = requested(" ".join(REPLACE.findall(text) + INSTEAD.findall(text)))
        self.removed = removed.get("clothes", set()) - self.targets.get("clothes", set())
        negative = " ".join(m[0] for m in NEGATIVE.finditer(simple(text)))
        excluded = [item for item, stem in ACCESSORIES.items()
                    if re.search(rf"\b(?:{item}|(?:{stem})[а-я]*)\b", negative)]
        self.multiple = bool(MULTI.search(text + " " + scene) or
                             len(re.findall(r"\b(?:woman|man|girl|boy)\b", scene, re.I)) > 1)
        self.scene = scene if self.multiple else repair(scene, self.targets, self.removed, excluded)
        if not self.multiple and single(self.targets, "support") and single(self.targets, "view") == "from side":
            if (not PATTERNS["view"]["from side"].search(LITERAL.sub("", self.scene))
                    and re.match(r"^(?:A |An |The |She |He )", self.scene) and POSTURE.search(self.scene)):
                self.scene = "Viewed from the side, " + self.scene[0].lower() + self.scene[1:]
        self.caption = simple(NEGATIVE.sub("", LITERAL.sub("", self.scene)))
        self.visible = attributes(self.caption)

    def conflict(self, tag):
        text = simple(tag)
        if not self.multiple and single(self.targets, "support") and text not in self.caption:
            if text.endswith(" background") or (text in {"studio", "standing", "upright"}
                                                and single(self.targets, "pose") == "lying"):
                return True
        if not self.multiple and self.targets.get("clothes"):
            detail = re.search(r"\b(embroidery|collar|sleeves?|slit|neckline|bodice|hem|sleeveless|satin|silk|lace|denim)\b", text)
            if detail and not re.search(r"\b" + detail[1] + r"\b", self.caption):
                return True
        attrs = attributes(text)
        for facet, values in attrs.items():
            visible = self.visible.get(facet, set())
            wanted = self.targets.get(facet, set())
            if self.multiple:
                if visible and values.isdisjoint(visible):
                    return True
                continue
            if facet == "clothes":
                if self.removed & values or any(incompatible(head, wanted) for head in values):
                    return True
                # An explicitly replaced garment can have related tags not named in the edit.
                if self.removed and visible and values.isdisjoint(visible | wanted):
                    return True
            elif (wanted or visible) and values.isdisjoint(wanted or visible):
                return True
        if self.targets.get("setting") and "studio" not in self.targets["setting"]:
            if text.endswith(" background") and text not in self.caption:
                return True
            if text == "indoors" and self.targets["setting"] <= {"beach","forest","street","garden","park","desert"}:
                return True
        return False
