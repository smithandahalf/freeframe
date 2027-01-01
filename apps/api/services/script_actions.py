"""Literal screenplay paragraphs for the transcript reader. No sheet summaries."""
import hashlib

from .continuity import breakdown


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
            identity = f"{sid}|{scene['key']}|{i}|{text}"
            blocks.append({"id": hashlib.sha256(identity.encode()).hexdigest(), "text": text})
        yield {"key": scene["key"], "script": sid, "n": scene["seq"],
               "heading": scene["heading"], "blocks": blocks}
