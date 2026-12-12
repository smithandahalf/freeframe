"""Who is speaking: label transcript lines with characters from a script.

A best guess, not diarization. The script's dialogue is read from the text a
PDF document asset was processed into (pages/text.json), each transcript line
is matched against the dialogue blocks by wording, and the character whose
lines match best is attached with a confidence. Lines that match nothing well
(ad-libs, background chatter, a different cut of the scene) stay unlabelled
rather than guessed.

Two script layouts are understood:

  * screenplay: a character cue on its own line in capitals (JOHN, JOHN (V.O.),
    DR. MAYA LIN (CONT'D)), then the dialogue until a blank line, skipping
    parentheticals like (beat);
  * "NAME: dialogue" lines, as in many transcripts and stage scripts.
"""
import re
from difflib import SequenceMatcher

# Below this a line is left unlabelled. Above STRONG it is shown as certain.
MIN_CONFIDENCE = 0.5
STRONG = 0.75

_STOP = frozenset(
    "the a an and or but to of in on at for with is it its i you he she we they me my your "
    "our his her them this that these those be was were are am do did does not no yes so "
    "just oh uh um okay ok well what who why how when where there here then than".split()
)
_CUE_SUFFIX = re.compile(r"\s*\((?:V\.?O\.?|O\.?S\.?|O\.?C\.?|CONT'?D|CONT\.?|CONTINUED|PRE-?LAP|ON PHONE|INTO PHONE|FILTERED)[^)]*\)\s*", re.I)
_HEADING = re.compile(r"^(?:INT\.?|EXT\.?|INT\./EXT\.?|I/E\.?|EST\.?)\s", re.I)
_TRANSITION = re.compile(r"(?:TO:|IN:|OUT\.|OUT:)$|^(?:FADE|CUT|DISSOLVE|SMASH|MATCH|BACK)\b")
_NAME_COLON = re.compile(r"^\s*([A-Z][A-Za-z0-9 .'\-]{0,30}?)\s*:\s+(\S.*)$")


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def _key_words(text: str) -> list[str]:
    return [w for w in _words(text) if len(w) > 2 and w not in _STOP]


def _display(name: str) -> str:
    name = _CUE_SUFFIX.sub(" ", name).strip(" .:-")
    name = re.sub(r"\s+", " ", name)
    # JOHN -> John, DR. MAYA LIN -> Dr. Maya Lin; mixed case is kept as written.
    return name.title() if name.isupper() else name


def _is_cue(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 45 or not re.search(r"[A-Z]", s):
        return False
    base = _CUE_SUFFIX.sub("", s).strip()
    if not base or base != base.upper() or not re.match(r"^[A-Z0-9][A-Z0-9 .'\-&]*$", base):
        return False
    if _HEADING.match(base) or _TRANSITION.search(base):
        return False
    return 1 <= len(base.split()) <= 4


def parse_script(pages: list[str]) -> list[dict]:
    """Dialogue blocks in order: {"character", "text", "page"} (page 1-based)."""
    blocks: list[dict] = []
    for page_no, page in enumerate(pages, start=1):
        lines = (page or "").splitlines()
        character = None
        buf: list[str] = []

        def flush():
            nonlocal buf
            text = " ".join(buf).strip()
            if character and text:
                blocks.append({"character": character, "text": text, "page": page_no})
            buf = []

        for raw in lines:
            line = raw.strip()
            if not line:
                flush()
                character = None
                continue
            m = _NAME_COLON.match(raw)
            if m and not _HEADING.match(line):
                flush()
                blocks.append({"character": _display(m.group(1)), "text": m.group(2).strip(), "page": page_no})
                character = None
                continue
            if _is_cue(line):
                flush()
                character = _display(line)
                continue
            if character is None:
                continue  # action lines
            if line.startswith("(") and line.endswith(")"):
                continue  # parenthetical
            if _HEADING.match(line):
                flush()
                character = None
                continue
            buf.append(line)
        flush()
    return blocks


def _similarity(seg_words: list[str], block_words: list[str]) -> float:
    """How well a transcript line matches somewhere inside a dialogue block.

    A line is usually a piece of a longer speech, so it is compared against
    windows of the block about its own length, and the best window counts.
    """
    if not seg_words or not block_words:
        return 0.0
    n = len(seg_words)
    if len(block_words) <= n * 1.5:
        return SequenceMatcher(None, seg_words, block_words, autojunk=False).ratio()
    best = 0.0
    step = max(1, n // 3)
    for i in range(0, len(block_words) - n + 1, step):
        r = SequenceMatcher(None, seg_words, block_words[i:i + n + 2], autojunk=False).ratio()
        if r > best:
            best = r
            if best > 0.95:
                break
    return best


def label_segments(segments: list[dict], blocks: list[dict]) -> list[dict]:
    """Copies of `segments` with "speaker" and "speaker_confidence" set.

    Candidates for a line are the blocks sharing its distinctive words; the
    best-matching one wins, with a nudge toward blocks just after the previous
    match, since takes usually follow the script's order.
    """
    index: dict[str, set[int]] = {}
    block_words = []
    for i, b in enumerate(blocks):
        block_words.append(_words(b["text"]))
        for w in set(_key_words(b["text"])):
            index.setdefault(w, set()).add(i)

    out = []
    prev = -1
    for seg in segments:
        seg = dict(seg)
        if seg.get("speaker_manual"):
            # A person set (or cleared) this one; a re-match leaves it alone.
            out.append(seg)
            continue
        seg.pop("speaker", None)
        seg.pop("speaker_confidence", None)
        words = _words(seg.get("text", ""))
        keys = _key_words(seg.get("text", ""))
        counts: dict[int, int] = {}
        for w in keys:
            for i in index.get(w, ()):
                counts[i] = counts.get(i, 0) + 1
        candidates = sorted(counts, key=lambda i: (-counts[i], abs(i - prev)))[:10]
        if prev >= 0:
            candidates += [i for i in range(prev, min(prev + 3, len(blocks))) if i not in candidates]

        best_i, best = -1, 0.0
        for i in candidates:
            score = _similarity(words, block_words[i])
            if 0 <= prev <= i <= prev + 3:
                score += 0.05  # in script order
            if score > best:
                best_i, best = i, score
        best = min(best, 1.0)
        # Very short lines ("Yeah.", "What?") match anything; trust them less.
        if len(words) <= 2:
            best *= 0.6
        if best_i >= 0 and best >= MIN_CONFIDENCE:
            seg["speaker"] = blocks[best_i]["character"]
            seg["speaker_confidence"] = round(best, 2)
            prev = best_i
        out.append(seg)
    return out


def speakers_of(segments: list[dict]) -> list[str]:
    return sorted({s["speaker"] for s in segments if s.get("speaker")})


def parse_scenes(pages: list[str], max_chars: int = 1800) -> list[dict]:
    """Scenes in order, split at their headings (fork), numbered or not:
    {"n", "heading", "page", "characters", "text"}. Text is trimmed to
    `max_chars` (enough to recognise a scene by its dialogue)."""
    scenes: list[dict] = []
    current: dict | None = None
    for page_no, page in enumerate(pages, start=1):
        for raw in (page or "").splitlines():
            line = raw.strip()
            bare = re.sub(r"^\d+[A-Z]?\.?\s+", "", line)  # a scene number in front
            bare = re.sub(r"\s+\d+[A-Z]?\.?$", "", bare)   # and one at the end
            if _HEADING.match(bare):
                current = {"n": len(scenes) + 1, "heading": bare, "page": page_no, "lines": [], "characters": set()}
                scenes.append(current)
                continue
            if current is None or not line:
                continue
            if _is_cue(line):
                current["characters"].add(_display(line))
            current["lines"].append(line)
    out = []
    for sc in scenes:
        text = " ".join(sc["lines"])
        out.append({
            "n": sc["n"], "heading": sc["heading"], "page": sc["page"],
            "characters": sorted(sc["characters"]),
            "text": text[:max_chars],
        })
    return out
