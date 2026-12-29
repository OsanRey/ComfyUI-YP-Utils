"""Bounded English noun-phrase matching for TagForge. No model or extra index."""
import re
from typing import NamedTuple


COLORS = set("""red blue yellow green purple pink white black orange brown grey gray
silver gold golden blonde blond violet cyan teal turquoise beige navy burgundy
crimson lavender maroon auburn dark""".split())
MATERIALS = set("satin silk velvet lace leather denim wool cotton linen fur latex chiffon metal wooden glass".split())
CLOTHES = set("""dress qipao cheongsam gown kimono yukata saree sari hanbok uniform suit
jacket coat raincoat trenchcoat shirt blouse skirt shorts pants jeans sweater hoodie
vest cardigan cape cloak robe armor swimsuit bikini apron overalls boots shoes sneakers
socks stockings tights gloves scarf hat beret cap helmet veil tie ribbon belt bow mask""".split())
ACCESSORIES = set("""earrings earring necklace pendant bracelet bangles bangle choker brooch
glasses spectacles sunglasses goggles watch wristwatch backpack handbag umbrella headphones hairpin
headband hairband hairclip crown tiara lipstick freckles ponytail twintails braid braids""".split())
OBJECTS = set("""bicycle motorcycle car tram streetcar train bus airplane spaceship boat
sword shield camera guitar piano violin book teacup lantern bouquet rose sunflower
cat dog horse rabbit butterfly dragon castle bridge skyscraper mountain forest beach
desert ocean lake river waterfall snow rain sunset sunrise cityscape ruins garden
interior outdoors indoors night sky clouds stars street alley classroom library bedroom""".split())
STANDALONE = CLOTHES | ACCESSORIES | OBJECTS
# Generic heads require a specific modifier, never tag isolated 'hair', 'eyes', etc.
HEADS = STANDALONE | set("""hair eyes lips nails fingernails
sleeves collar embroidery background flag shuttle wings horns tail tattoo makeup
painting illustration drawing art style print sketch patch""".split())
MODIFIERS = MATERIALS | COLORS | set("""long short medium length shoulder curly wavy
straight braided twin double high low loose sleeveless striped plaid checkered floral
embroidered hooded fitted pleated full wide narrow light pale deep bright warm soft
vibrant pastel shiny glossy jeweled pearl crystal dangling mandarin chinese china
traditional flight space american japanese french cloudy starry snowy rainy simple
plain solid studio mountain city night watercolor watercolour oil digital pixel line
ink pencil charcoal anime comic pop gothic cyberpunk art nouveau deco""".split())
COLOR_HEADS = CLOTHES | ACCESSORIES | {"hair", "eyes", "lips", "nails", "background"}
HAIR_SHAPES = {"long", "short", "curly", "straight", "wavy", "braided"}
FABRICS = MATERIALS | {"pearl", "crystal"}

STYLES = ("watercolor", "watercolour", "pixel art", "oil painting", "ink drawing",
          "line art", "pencil sketch", "digital painting", "art nouveau", "art deco",
          "anime style", "cyberpunk", "cel shading", "paper cutout", "pixel art style")
STYLE_STARTS = {phrase.split()[0] for phrase in STYLES}
WORD = re.compile(r"[a-z0-9]+")
SEPARATOR = re.compile(r"[,;:.!?\n()\[\]/]|\b(?:but|whereas|while)\b")
NEGATION = re.compile(r"\b(?:no|not|never|without|neither|nor|excluding|missing|lacks?|absent|avoid|except|instead of|rather than)\b")
MULTIPLE = re.compile(r"\b(?:(?:two|three|four|five|several|multiple|[2-9])\s+(?:\w+\s+){0,2}(?:people|women|men|girls|boys|characters|persons|figures)|both subjects|the other (?:woman|man|girl|boy)|couple)\b")
PERSON = re.compile(r"\b(?:woman|man|girl|boy|lady|gentleman|person|figure)\b")
GROUP = re.compile(r"\b(two|three|four|five|[2-9])\s+(?:\w+\s+){0,2}(women|girls|men|boys)\b")
NUMBER = {"two":"2", "three":"3", "four":"4", "five":"5"}


def group_counts(scene):
    """Only constrain existing tags. Never infer a new subject count."""
    counts = {}
    for number, people in GROUP.findall(scene):
        role = "girl" if people in ("women", "girls") else "boy"
        counts.setdefault(role, set()).add(NUMBER.get(number, number))
    return {role: next(iter(values)) for role, values in counts.items() if len(values) == 1}


def attribute(tag):
    modifier, _, head = tag.partition("_")
    if modifier in COLORS and head in COLOR_HEADS:
        return ("color", head), modifier
    if modifier in FABRICS and head in STANDALONE:
        return ("material", head), modifier
    if tag in {"short_hair", "long_hair", "medium_hair", "very_long_hair"}:
        return ("length", "hair"), modifier
    if tag in {"short_sleeves", "long_sleeves", "sleeveless"}:
        return ("length", "sleeves"), tag
    return None, None


BUNS = re.compile(r"\b(?:two|twin|double)(?: (?:high|low|distinct|neat|small|hair|tight|messy)){0,3} buns\b")
PLURALS = {"dresses":"dress", "scarves":"scarf", "knives":"knife", "leaves":"leaf",
           "glasses":"glasses", "sunglasses":"sunglasses", "jeans":"jeans", "pants":"pants"}
BASES = HEADS | MATERIALS | {"lip", "eye", "sleeve", "nail", "boot", "shoe", "glove", "sock", "bangle"}


def singular(word):
    if word in PLURALS:
        return PLURALS[word]
    return word[:-1] if word.endswith("s") and word[:-1] in BASES else word


def resolve(name, db):
    """Name is case-folded and uses spaces. Never search by edit distance."""
    if name in db.canonical:
        return db.canonical[name], "exact"
    if name in db.lookup:
        return db.lookup[name], "alias"
    clean = " ".join(re.sub(r"[-‐‑–]+", " ", name).split())
    clean = re.sub(r"\bhaired$", "hair", clean)
    clean = re.sub(r"\beyed$", "eyes", clean)
    before, sep, last = clean.rpartition(" ")
    for form in (clean, before + sep + singular(last)):
        tag = db.canonical.get(form) or db.lookup.get(form)
        if tag:
            return tag, "normalized"
    return None, None


class Match(NamedTuple):
    tag: str
    phrase: str
    head: str


def phrases(fragment, db):
    """Only inspect contiguous local modifiers. Never borrow a color across nouns."""
    fragment = re.sub(r"\bhaired\b", "hair", fragment)
    fragment = re.sub(r"\beyed\b", "eyes", fragment)
    words = WORD.findall(fragment)
    for i, noun in enumerate(words):
        head = noun if noun in HEADS else singular(noun)
        if noun == "camera" and ({"faces", "facing", "toward", "towards", "at", "into"} &
                                 set(words[max(0, i-3):i])):
            continue
        if noun == "watch" and words[i+1:i+2] in (["a"], ["the"], ["her"], ["him"], ["them"]):
            continue
        if noun == "cap" and i + 1 < len(words) and words[i+1] in {"sleeve", "sleeves"}:
            if i and words[i-1] == "short":
                tag, _ = resolve("short sleeves", db)
                if tag:
                    yield Match(tag, "short cap sleeves", "sleeves")
            continue
        if noun == "crown" and words[i+1:i+2] == ["of"] and "head" in words[i+2:i+5]:
            continue
        if noun in {"cat", "dog", "rabbit", "horse"} and words[i+1:i+2] in (["ears"], ["tail"], ["print"]):
            continue
        if noun in STYLE_STARTS:
            for width in (3, 2, 1):
                chunk = " ".join(words[i:i+width])
                if chunk in STYLES:
                    tag, _ = resolve(chunk, db)
                    if tag:
                        yield Match(tag, chunk, "style")
                        break
        if head not in HEADS:
            continue
        start = i
        while start > max(0, i - 5) and words[start-1] in MODIFIERS:
            start -= 1
        chunk = " ".join(words[start:i+1])
        base, _ = resolve(noun, db)
        if not base:
            base, _ = resolve(head, db)
        # Use the dictionary's own garment family, e.g. qipao -> china_dress.
        family = head
        if base and head in CLOTHES and base.split("_")[-1] in CLOTHES:
            family = base.split("_")[-1]
        specialized = False
        for left in range(start, i):
            term = " ".join(words[left:i+1])
            tag, _ = resolve(term, db)
            if tag and tag != base:
                yield Match(tag, term, family)
                specialized = True
                break
        # A head alone can be the modifier of a different object (e.g. "cat ears").
        modifier_only = i + 1 < len(words) and words[i+1] in HEADS and noun in MODIFIERS
        if base and head in STANDALONE and not modifier_only and (not specialized or family != head):
            yield Match(base, chunk, family)
        modifiers = words[start:i]
        color = next((x for x in reversed(modifiers) if x in COLORS), None)
        if color and family in COLOR_HEADS:
            tag, _ = resolve(color + " " + family, db)
            if tag:
                yield Match(tag, chunk, family)
        if head == "hair":
            for shape in modifiers:
                if shape in HAIR_SHAPES:
                    tag, _ = resolve(shape + " hair", db)
                    if tag:
                        yield Match(tag, chunk, family)
        if head in CLOTHES:
            for material in modifiers:
                if material in MATERIALS:
                    tag, _ = resolve(material + " " + family, db)
                    if not tag:
                        tag, _ = resolve(material, db)
                    if tag:
                        yield Match(tag, chunk, family)
    if re.search(r"\b(?:hair|hairstyle|styled|updo|head)\b", fragment):
        for match in BUNS.finditer(fragment):
            tag, _ = resolve("double bun", db)
            if tag:
                yield Match(tag, match[0], "hair")


def analyze(scene, db):
    clean = re.sub(r'"[^"\n]*"|«[^»]*»|“[^”]*”|<[^>]*>|@[\w.-]+', " ; ", scene.lower())
    clean = re.sub(r"[-_‐‑–]", " ", clean)
    found, excluded, affirmative = {}, set(), []
    for clause in re.split(r"[;:.!?\n]|\b(?:but|whereas|while)\b|,\s*(?=(?:wearing|holding|dressed in|with)\b)", clean):
        # Keep a negated enumeration together, e.g. "no hat, glasses or scarf".
        neg = NEGATION.search(clause)
        if neg:
            excluded.update(m.tag for m in phrases(clause[neg.end():], db))
            clause = clause[:neg.start()]
        affirmative.append(clause)
        for part in SEPARATOR.split(clause):
            for match in phrases(part, db):
                found.setdefault(match.tag, match)
    positive = ". ".join(affirmative)
    people = PERSON.findall(positive)
    multiple = bool(MULTIPLE.search(positive) or len(set(people)) > 1
                    or ("on the left" in positive and "on the right" in positive)
                    or (len(people) > 1 and re.search(r"\b(?:another|second|other|left|right)\b", positive)))
    if not multiple and any(t.endswith("_dress") for t in found):
        # A reference to the skirt of the dress need not imply a separate garment.
        if not re.search(r"\b(?:wears?|wearing|in) (?:a |the )?skirt\b", clean):
            found.pop("skirt", None)
    # Drop bare nouns already represented by a more specific tag of the same kind.
    for match in tuple(found.values()):
        head = match.tag.rpartition("_")[2]
        if head != match.tag and head in found and found[head].head == match.head:
            found.pop(head)
    return found, excluded - found.keys(), multiple, group_counts(positive)


def components(name, db, evidence):
    """A subphrase alone isn't proof. Require a matching affirmative scene phrase."""
    if not re.fullmatch(r"[a-z0-9 -]{3,96}", name) or NEGATION.search(name):
        return
    fragment = name.replace("-", " ")
    tokens = fragment.split()
    if len(tokens) < 2:
        return
    # The scene may supply a missing modifier: "cap sleeves" inside
    # "short cap sleeves" supports short_sleeves, never a standalone cap.
    yielded = set()
    for match in phrases(fragment, db):
        proof = evidence.get(match.tag)
        if not proof or proof.head != match.head:
            continue
        # A red coat on the left cannot supply the color of a qipao on the right.
        if match.head == "dress" and {"qipao", "cheongsam"} & set(tokens):
            if match.tag != "china_dress" and not re.search(r"\b(?:qipao|cheongsam|china dress|chinese dress)\b", proof.phrase):
                continue
        if proof.tag not in yielded:
            yielded.add(proof.tag)
            yield proof
    last = tokens[-1]
    for proof in evidence.values():
        if proof.tag in yielded or proof.head != last:
            continue
        if (" " + fragment + " ") in (" " + proof.phrase + " "):
            yield proof
