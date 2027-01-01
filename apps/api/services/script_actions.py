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


def action_scenes(pages, name, index, sid, elements=None):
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
            elif current and element.get("type") == "action":
                text = (element.get("text") or "").strip()
                if text:
                    current["paragraphs"].append([text])
    else:
        scenes = breakdown(pages, name, index, collect_actions=True)
    for scene in scenes:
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
