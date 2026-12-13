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


#: Two character cues on one line: dual dialogue.
DUAL_CUES = re.compile(r"^( +)([A-Z][A-Z0-9 .'\-]*(?:\([^)]*\))?)( {4,})([A-Z][A-Z0-9 .'\-]*(?:\([^)]*\))?)\s*$")


class PdfError(Exception):
    pass


def pdf_pages(data: bytes) -> list[str]:
    if not shutil.which("pdftotext"):
        raise PdfError("PDF reading isn't installed on this server (poppler-utils).")
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(data)
        f.flush()
        res = subprocess.run(["pdftotext", "-layout", "-enc", "UTF-8", f.name, "-"], capture_output=True, timeout=90)
    if res.returncode != 0:
        raise PdfError("Couldn't read that PDF.")
    text = res.stdout.decode("utf-8", errors="replace")
    pages = text.split("\f")
    if not any(p.strip() for p in pages):
        raise PdfError("That PDF has no text (a scan?): export the script from its writing app, or run OCR first.")
    return pages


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
