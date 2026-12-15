"""Screenplay PDFs to Fountain (fork).

`pdftotext -layout` keeps each line's indent, and screenplay format puts
each element at its own indent (Courier 12, ten characters to the inch):
scene headings and action at the left margin, dialogue about 1" in,
parentheticals about 1.6", character names about 2.2", transitions far
right. Indents are measured from the script's own left margin, so margins
that differ a little still read. Page numbers, (MORE), CONTINUED lines,
revision asterisks and scene numbers in the margins are dropped; scene
numbers are kept on their headings.
"""
from __future__ import annotations

import re
import shutil
import subprocess
import tempfile
from collections import Counter

HEADING = re.compile(r"^(?:\d+[A-Z]?\.?\s+)?((?:INT|EXT|EST|I/E|INT\./EXT|EXT\./INT|INT/EXT|EXT/INT)[\.\s].*?)(?:\s+(\d+[A-Z]?)\.?)?\s*\**$", re.I)
SCENE_NUM_LEFT = re.compile(r"^(\d+[A-Z]{0,2})\.?\s+(.*)$")
TRANSITION = re.compile(r"^[A-Z0-9 .'\-]+(TO:|OUT\.|IN:|IN\.|TO BLACK\.?)$")
NOISE = re.compile(
    r"^(\(?\s*MORE\s*\)?|\(?\s*CONTINUED\s*\)?:?|CONTINUED:?\s*(\(\d+\))?|\(CONT'D\)|\d+[A-Z]?\.?|"
    r"\*+|Page \d+( of \d+)?)$",
    re.I,
)


#: The revision line at the top of a revised page: its colour and date,
#: often with the page number ("Blue Rev. (3/12/26)      45.").
REV_HEADER = re.compile(
    r"\b(WHITE|BLUE|PINK|YELLOW|GREEN|GOLDENROD|GOLD|BUFF|SALMON|CHERRY|TAN|GR[AE]Y|IVORY|LAVENDER|ORANGE)\b"
    r"(?:\s+\d)?\s*(REV(?:ISION|ISED|S)?\.?|PAGES?|DRAFT)\b"
    r"|\b(?:DOUBLE|TRIPLE|2ND|3RD|SECOND|THIRD)\s+\w+\s+(?:REV|PAGES?|DRAFT)"
    r"|\bREV(?:ISION|ISED|\.)?\s*\(?\d{1,2}[/.\-]\d{1,2}[/.\-]\d{2,4}",
    re.I,
)


#: Two character cues on one line: dual dialogue.
DUAL_CUES = re.compile(r"^( +)([A-Z][A-Z0-9 .'\-]*(?:\([^)]*\))?)( {4,})([A-Z][A-Z0-9 .'\-]*(?:\([^)]*\))?)\s*$")


class PdfError(Exception):
    pass


class ScannedPdf(PdfError):
    """No text in it: pictures of pages. OCR can read it."""


def pdf_pages(data: bytes) -> list[str]:
    if not shutil.which("pdftotext"):
        raise PdfError("PDF reading isn't installed on this server (poppler-utils).")
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(data)
        f.flush()
        # -nodiag leaves out text set at an angle: the reader's name or
        # "CONFIDENTIAL" stamped across each page of a watermarked script.
        res = subprocess.run(["pdftotext", "-layout", "-nodiag", "-enc", "UTF-8", f.name, "-"], capture_output=True, timeout=90)
        if res.returncode != 0:  # an older poppler without -nodiag
            res = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", f.name, "-"], capture_output=True, timeout=90)
    if res.returncode != 0:
        raise PdfError("Couldn't read that PDF.")
    text = res.stdout.decode("utf-8", errors="replace")
    pages = text.split("\f")
    if not any(p.strip() for p in pages):
        raise ScannedPdf("That PDF has no text (a scan?): export the script from its writing app, or run OCR first.")
    return pages


# --- OCR, for scanned scripts ------------------------------------------------

OCR_DPI = 200


def page_count(data: bytes) -> int:
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(data)
        f.flush()
        res = subprocess.run(["pdfinfo", f.name], capture_output=True, timeout=30)
    m = re.search(rb"Pages:\s+(\d+)", res.stdout)
    return int(m.group(1)) if m else 0


def ocr_available() -> bool:
    return bool(shutil.which("tesseract") and shutil.which("pdftoppm"))


def tsv_to_layout(tsv: str, dpi: int = OCR_DPI) -> str:
    """Tesseract's word boxes back into a text page laid out like
    `pdftotext -layout`: ten characters to the inch, a line every sixth of
    an inch, so indents and blank lines read the same."""
    char_w = dpi / 10
    line_h = dpi / 6
    lines: dict[tuple, list[tuple[int, int, str]]] = {}
    for row in tsv.splitlines()[1:]:
        cols = row.split("\t")
        if len(cols) < 12 or cols[0] != "5":
            continue
        text = cols[11].strip()
        try:
            conf = float(cols[10])
        except ValueError:
            conf = -1
        if not text or conf < 20:
            continue
        key = (int(cols[2]), int(cols[3]), int(cols[4]))
        lines.setdefault(key, []).append((int(cols[6]), int(cols[7]), text))
    rows = []
    for words in lines.values():
        words.sort()
        top = sorted(w[1] for w in words)[len(words) // 2]
        rows.append((top, words))
    rows.sort(key=lambda r: r[0])
    # Merge rows tesseract split into blocks on the same baseline (e.g. two
    # dual-dialogue columns).
    merged: list[tuple[int, list]] = []
    for top, words in rows:
        if merged and abs(merged[-1][0] - top) < line_h * 0.45:
            merged[-1] = (merged[-1][0], sorted(merged[-1][1] + words))
        else:
            merged.append((top, words))
    out: list[str] = []
    last_top = None
    for top, words in merged:
        if last_top is not None:
            gap = round((top - last_top) / line_h) - 1
            out.extend([""] * max(0, min(gap, 4)))
        line = ""
        for left, _t, text in words:
            col = round(left / char_w)
            if len(line) < col:
                line += " " * (col - len(line))
            elif line:
                line += " "
            line += text
        out.append(line)
        last_top = top
    return "\n".join(out)


#: Grey lighter than this is paper (or a watermark printed behind the
#: text); type is near black.
WATERMARK_GREY = 165


def clear_watermark(png: str) -> None:
    """Whitens the light grey of a watermark (a name across the page) so
    OCR reads only the type. A watermark as dark as the type stays: reading
    with Claude handles those."""
    try:
        from PIL import Image

        im = Image.open(png).convert("L")
        im.point(lambda v: 255 if v > WATERMARK_GREY else v).save(png)
    except Exception:  # noqa: BLE001 - read it as it is
        pass


def ocr_page(data_path: str, page: int, tmp: str) -> str:
    """One page of a scanned PDF, read with tesseract, laid out as text."""
    import os
    base = os.path.join(tmp, f"p{page}")
    subprocess.run(["pdftoppm", "-r", str(OCR_DPI), "-gray", "-f", str(page), "-l", str(page), "-png", "-singlefile",
                    data_path, base], check=True, capture_output=True, timeout=120)
    clear_watermark(f"{base}.png")
    res = subprocess.run(["tesseract", f"{base}.png", "-", "--psm", "4", "tsv"], capture_output=True, timeout=180)
    try:
        os.remove(f"{base}.png")
    except OSError:
        pass
    if res.returncode != 0:
        raise PdfError(f"OCR couldn't read page {page}")
    return tsv_to_layout(res.stdout.decode("utf-8", errors="replace"))


def _indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def _strip_revision(line: str) -> str:
    # Revision marks sit at the far right; scene numbers on both sides.
    return re.sub(r"\s{3,}\*+\s*$", "", line.rstrip())


def _is_caps(s: str) -> bool:
    letters = [c for c in s if c.isalpha()]
    return bool(letters) and all(not c.islower() for c in letters)


def _clean_cue(s: str) -> str:
    return re.sub(r"\s*\((CONT'D|CONT’D|CONTINUING)\)\s*$", "", s, flags=re.I).strip()


def to_fountain(pages: list[str]) -> tuple[str, str]:
    """(fountain text, title)."""
    lines_by_page = [[_strip_revision(l) for l in p.splitlines()] for p in pages]
    # The left margin: the commonest indent of lines that start a block
    # (scene headings and action), found as the smallest common indent.
    indents = Counter(_indent(l) for page in lines_by_page for l in page if l.strip() and len(l.strip()) > 3)
    if not indents:
        return "", ""
    common = [i for i, n in indents.most_common(8) if n >= 3]
    base = min(common) if common else min(indents)

    title = ""
    out: list[str] = []
    title_lines: list[str] = []
    # A first page without a scene heading is the title page.
    body_pages = lines_by_page
    first = "\n".join(lines_by_page[0]) if lines_by_page else ""
    if len(lines_by_page) > 1 and not any(HEADING.match(l.strip()) for l in lines_by_page[0]):
        title_lines = [l.strip() for l in lines_by_page[0] if l.strip()]
        body_pages = lines_by_page[1:]
    if title_lines:
        title = title_lines[0]
        out.append(f"Title: {title}")
        rest = title_lines[1:]
        by = [l for l in rest if not re.match(r"^(written by|by|screenplay by)$", l, re.I)]
        if by:
            out.append("Credit: Written by")
            out.append(f"Author: {by[0]}")
        out.append("")

    block: list[str] = []
    kind = None  # "action" | "dialogue"

    def flush():
        nonlocal block, kind
        if block:
            # Lines wrapped by the page join back into sentences; a cue
            # and each parenthetical keep their own line.
            joined: list[str] = []
            for line in block:
                prev = joined[-1] if joined else None
                if prev is None or prev.startswith("@") or line.startswith("("):
                    joined.append(line)
                elif prev.startswith("(") and prev.endswith(")"):
                    joined.append(line)
                else:
                    joined[-1] = f"{prev} {line}"
            out.extend(joined)
            out.append("")
        block, kind = [], None

    dual: dict | None = None  # {"split": column, "left": [...], "right": [...]}

    def end_dual():
        nonlocal dual
        if dual:
            for side, mark in (("left", ""), ("right", " ^")):
                lines = dual[side]
                if not lines:
                    continue
                cue, rest = lines[0], lines[1:]
                block_lines = [f"@{_clean_cue(cue)}{mark}"]
                for line in rest:
                    if line.startswith("(") or block_lines[-1].startswith("@") or (block_lines[-1].startswith("(") and block_lines[-1].endswith(")")):
                        block_lines.append(line)
                    else:
                        block_lines[-1] += " " + line
                out.extend(block_lines)
                out.append("")
        dual = None

    for page in body_pages:
        nonblank = [i for i, l in enumerate(page) if l.strip()]
        for idx, raw in enumerate(page):
            text = raw.strip()
            if dual is not None:
                if not text:
                    end_dual()
                    continue
                # Runs of text split by 2+ spaces, sorted to a side by where they start.
                left, right = [], []
                for m in re.finditer(r"\S+(?: \S+)*", raw):
                    (left if m.start() < dual["split"] else right).append(m.group(0))
                if left:
                    dual["left"].append(" ".join(left))
                if right:
                    dual["right"].append(" ".join(right))
                continue
            two = DUAL_CUES.match(raw)
            if two and _indent(raw) - base >= 6 and _is_caps(two.group(2)) and _is_caps(two.group(4)) \
                    and len(two.group(2).strip()) < 35 and len(two.group(4).strip()) < 35:
                flush()
                start1 = len(two.group(1))
                start2 = start1 + len(two.group(2)) + len(two.group(3))
                dual = {"split": (start1 + start2) // 2, "left": [two.group(2).strip()], "right": [two.group(4).strip()]}
                continue
            if not text:
                if kind == "action":
                    flush()
                elif kind == "dialogue" and block and not block[-1].startswith("("):
                    flush()
                continue
            # Page headers and footers: a page number alone, near the top or bottom.
            edge = nonblank and (idx <= nonblank[0] + 1 or idx >= nonblank[-1] - 1)
            if NOISE.match(text) or (edge and re.match(r"^\d+\.?$", text)):
                continue
            # The revision line and page number across the top of the page.
            top = nonblank and idx <= nonblank[0] + 1
            if top and not HEADING.match(text) and (
                REV_HEADER.search(text) or re.search(r"\s{4,}\d+[A-Z]{0,2}\.?$", raw.rstrip())
            ):
                continue
            if re.match(r"^\(?MORE\)?$", text, re.I) or re.match(r"^CONTINUED", text, re.I):
                continue
            off = _indent(raw) - base
            h = HEADING.match(text)
            if off < 6 and h:
                flush()
                heading = h.group(1).strip()
                num = h.group(2)
                if not num:
                    m = SCENE_NUM_LEFT.match(text)
                    num = m.group(1) if m and HEADING.match(m.group(2)) else None
                heading = re.sub(r"\s{2,}", " ", heading).upper()
                out.append(f".{heading}" + (f" #{num}#" if num else ""))
                out.append("")
                continue
            if off >= 30 and _is_caps(text) and (TRANSITION.match(text) or text.endswith(":")):
                flush()
                out.append(f"> {text}")
                out.append("")
                continue
            if 16 <= off < 34 and _is_caps(text) and len(text) < 50 and not text.startswith("("):
                flush()
                block, kind = [f"@{_clean_cue(text)}"], "dialogue"
                continue
            if kind == "dialogue" and 6 <= off < 30:
                block.append(text)
                continue
            if off < 6:
                if kind != "action":
                    flush()
                    kind = "action"
                block.append(text if not _is_caps(text) or len(text) > 60 else f"!{text}" if not block else text)
                continue
            # Anything else (odd indents): keep as action.
            if kind != "action":
                flush()
                kind = "action"
            block.append(text)
    end_dual()
    flush()
    fountain = "\n".join(out).strip() + "\n"
    return fountain, title or (first.strip().splitlines()[0].strip() if first.strip() else "")


# --- Reading pages with Claude (fork) ------------------------------------------

CLAUDE_READ_SYSTEM = """You transcribe one page of a screenplay into Fountain.
Type exactly what is printed, in reading order, as Fountain:
- Scene headings on their own line, with the scene number kept as #23A# at
  the end (INT. DINER - NIGHT #23A#).
- Character cues in caps, parentheticals in (brackets), dialogue under them;
  dual dialogue: the second cue ends with ^.
- Transitions (CUT TO:) on their own line ending in TO: (or prefixed with >).
- Action as plain paragraphs. A blank line between elements.
Leave out: watermarks and anything stamped across or behind the page (a
person's name, an email, "CONFIDENTIAL", "PROPERTY OF"), page numbers, the
page header (such as the revision colour and date, "Blue Rev. (3/12/26)",
with the page number beside it), revision asterisks, "(MORE)", "(CONTINUED)", "CONTINUED:" and
"(CONT'D)" on cues. Don't fix or add words.
Answer JSON only: {"title": "<the title, only if this is a title page, else empty>",
"fountain": "<the page in Fountain>"}"""


def page_png(data_path: str, page: int, tmp: str, dpi: int = 110) -> bytes:
    """One page as a PNG, sized for Claude to read (about 1200 px tall)."""
    import os
    base = os.path.join(tmp, f"c{page}")
    subprocess.run(["pdftoppm", "-r", str(dpi), "-gray", "-f", str(page), "-l", str(page), "-png", "-singlefile",
                    data_path, base], check=True, capture_output=True, timeout=120)
    with open(f"{base}.png", "rb") as f:
        data = f.read()
    try:
        os.remove(f"{base}.png")
    except OSError:
        pass
    return data


def claude_page(data_path: str, page: int, tmp: str) -> tuple[str, str]:
    """(fountain, title) for one page, read by Claude from its picture."""
    import base64

    from . import ai

    png = page_png(data_path, page, tmp)
    answer = ai.ask_json(CLAUDE_READ_SYSTEM, "", f"Page {page}.", max_tokens=4000, timeout=180,
                         images=[("image/png", base64.b64encode(png).decode())])
    return str(answer.get("fountain") or "").strip(), str(answer.get("title") or "").strip()
