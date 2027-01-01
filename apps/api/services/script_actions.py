"""Literal screenplay paragraphs for the transcript reader. No sheet summaries."""
import hashlib
import re

from .continuity import breakdown


# Only filter extracted PDF lines. Typed screenplay elements are authoritative.
# Do this after scene detection so keys, sequence numbers and saved placements
# still refer to the same source even if the visible text is cleaned up.
_PAGE = r"[A-Z]?\d+[A-Z]{0,2}\.?"
_REVISION = re.compile(
    rf"(?:{_PAGE}\s+)?(?:DOUBLE\s+)?(?:WHITE|BLUE|PINK|YELLOW|GREEN|GOLDENROD|BUFF|SALMON|CHERRY|TAN|GRAY|GREY|IVORY)?\s*REV(?:ISIONS?|ISED)?\.?"
    rf"(?:\s*\(?\d{{1,4}}[./-]\d{{1,2}}[./-]\d{{1,4}}\)?)?(?:\s+{_PAGE})?", re.I,
)
_OMITTED = re.compile(rf"(?:{_PAGE}\s+)?\(?OMITTED\)?\.?(?:\s+{_PAGE})?", re.I)
_FURNITURE = re.compile(rf"(?:{_PAGE}|\(MORE\)|\(?CONTINUED\)?:?(?:\s*\(\d+\))?|CUT TO:|FADE (?:IN|OUT)[:.]?)", re.I)


def _pdf_action(lines):
    text = []
    for raw in lines:
        line = raw.strip(" *\t")
        if _REVISION.fullmatch(line) or _OMITTED.fullmatch(line) or _FURNITURE.fullmatch(line):
            continue
        # A direction and speech can be extracted together without a cue.
        if re.match(r"^\([^()]+\)(?:\s|$)", line):
            break
        if line:
            text.append(line)
    value = " ".join(text)
    return "" if re.fullmatch("[A-Z]", value) else value


def action_scenes(pages, name, index, sid, elements=None, *, dialogue=None):
    if elements:
        # Consume the same wrapped headings as Continuity, including apparent
        # headings in action. Only typed scene elements can receive paragraphs.
        from .screenplay_text import element_lines, pages as render_pages
        headings = iter(breakdown(pages or render_pages({"elements": elements}), name, index))
        scenes = []
        current = None
        for element in elements:
            lines = element_lines(element)
            parsed = breakdown(lines, name, index)
            matches = [next(headings, None) for _ in parsed]
            if element.get("type") == "scene":
                current = None
                if matches and matches[0] and matches[0]["heading"] == parsed[0]["heading"]:
                    current = {**matches[0], "paragraphs": []}
                    scenes.append(current)
                    current["blocks"] = []
            elif current and element.get("type") == "dialogue":
                current["blocks"].append({"text": element.get("text") or ""})
            elif current and element.get("type") == "action":
                text = (element.get("text") or "").strip()
                if text:
                    current["paragraphs"].append([text])
    else:
        scenes = breakdown(pages, name, index, collect_actions=True)
    for scene in scenes:
        if dialogue is not None:
            dialogue[scene["key"]] = [b["text"] for b in scene["blocks"]]
        blocks = []
        occurrences = {}
        for paragraph in scene["paragraphs"]:
            text = " ".join(paragraph)
            i = occurrences.get(text, 0)
            occurrences[text] = i + 1
            visible = text if elements else _pdf_action(paragraph)
            if not visible:
                continue
            identity = f"{sid}|{scene['key']}|{i}|{text}"
            blocks.append({"id": hashlib.sha256(identity.encode()).hexdigest(), "text": visible})
        yield {"key": scene["key"], "script": sid, "n": scene["seq"],
               "heading": scene["heading"], "blocks": blocks}


def dialogue_starts(dialogue, segments):
    """Use phrases unique to one scene. Ignore clip names and ambiguous speech."""
    def phrases(text):
        words = re.findall(r"\w+", text.casefold().replace("’", "").replace("'", ""))
        return set(zip(words, words[1:], words[2:], words[3:]))

    owners = {}
    for key, lines in dialogue.items():
        for line in lines:
            for phrase in phrases(line):
                if owners.setdefault(phrase, key) != key:
                    owners[phrase] = None

    runs = {}
    previous = None
    for segment in sorted(segments, key=lambda s: s["start"]):
        votes = {}
        for phrase in phrases(segment.get("text") or ""):
            key = owners.get(phrase)
            if key:
                votes[key] = votes.get(key, 0) + 1
        if len(votes) != 1:
            continue
        key, count = next(iter(votes.items()))
        start = segment["start"]
        choices = runs.setdefault(key, [])
        if key != previous or start - choices[-1][-1][0] > 45:
            choices.append([])
        choices[-1].append((start, count))
        previous = key

    result = {}
    for key, choices in runs.items():
        ranked = sorted(choices, key=lambda run: sum(n for _, n in run), reverse=True)
        best = ranked[0]
        score = sum(n for _, n in best)
        if len(ranked) > 1 and score == sum(n for _, n in ranked[1]):
            continue
        if score >= 4 or len(best) >= 2:
            result[key] = best[0][0]
    return result
