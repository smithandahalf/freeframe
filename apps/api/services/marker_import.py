"""Notes back from the edit (fork): read the markers an editor exports from
Media Composer or Resolve and find the FreeFrame notes they have ticked off.

The editor imports FreeFrame's markers (red/blue = open), works through them,
and turns the ones they have done green, or starts the marker text with
"done" / "✓" / "[x]". Exporting the markers again and dropping the file on
FreeFrame resolves those notes. Nothing is inferred from a missing marker:
an editor may have deleted markers for any reason.

Two formats:
- Media Composer "Export Markers" text: tab-separated
  name, timecode, track, colour, comment, duration[, ...]
- Resolve "Timeline Markers to EDL": CMX 3600 events, each followed by
  " |C:ResolveColorGreen |M:text |D:frames"
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Optional

_TC = r"\d{2}[:;]\d{2}[:;]\d{2}[:;]\d{2}"
_TC_RE = re.compile(rf"^{_TC}$")
_EDL_EVENT = re.compile(rf"^\s*\d{{3,}}\s+\S+\s+\S+\s+\S+\s+(?:\S+\s+)?({_TC})\s+({_TC})\s+({_TC})\s+({_TC})")
_EDL_MARKER = re.compile(r"\|C:(?P<color>[^|]*?)\s*\|M:(?P<text>.*?)\s*\|D:(?P<dur>\d+)")
_DONE_TEXT = re.compile(r"^\s*(?:done\b|✓|✔|☑|\[x\])|\[done\]", re.IGNORECASE)


@dataclass
class ImportedMarker:
    tc: str
    color: str
    text: str

    @property
    def done(self) -> bool:
        return "green" in self.color.lower() or bool(_DONE_TEXT.search(self.text))


def parse_markers(content: str) -> list[ImportedMarker]:
    """Every marker in an Avid marker text or a Resolve marker EDL."""
    content = content.lstrip("﻿")
    lines = content.splitlines()
    if any(_EDL_MARKER.search(line) for line in lines):
        return _parse_edl(lines)
    out = []
    for line in lines:
        fields = line.split("\t")
        if len(fields) < 5:
            continue
        tc = fields[1].strip()
        if not _TC_RE.match(tc):
            continue
        out.append(ImportedMarker(tc=tc, color=fields[3].strip(), text=fields[4].strip()))
    return out


def _parse_edl(lines: list[str]) -> list[ImportedMarker]:
    out = []
    rec_in: Optional[str] = None
    for line in lines:
        ev = _EDL_EVENT.match(line)
        if ev:
            rec_in = ev.group(3)
            continue
        m = _EDL_MARKER.search(line)
        if m and rec_in:
            out.append(ImportedMarker(tc=rec_in, color=m.group("color").strip(), text=m.group("text").strip()))
            rec_in = None
    return out


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKC", text).lower()
    text = text.replace("|", "/")
    return re.sub(r"[^\w]+", " ", text).strip()


@dataclass
class OpenNote:
    id: str
    body: str
    frame: Optional[int]  # on the marker timeline (start timecode added)


def match_done(markers: list[ImportedMarker], notes: list[OpenNote], tc_to_frames) -> list[str]:
    """Ids of the open notes that a done marker refers to.

    A marker refers to a note when its text contains the note's text (FreeFrame
    writes "Author: note", and joins notes on the same frame); among several,
    the nearest in time wins. A marker whose text matches nothing still counts
    when exactly one open note sits on its frame.
    """
    found: list[str] = []
    taken: set[str] = set()
    for mk in markers:
        if not mk.done:
            continue
        try:
            mframe = tc_to_frames(mk.tc)
        except Exception:  # noqa: BLE001
            mframe = None
        text = _norm(mk.text)
        by_text = []
        for n in notes:
            if n.id in taken:
                continue
            key = _norm(n.body)[:60]
            if key and key in text:
                by_text.append(n)
        if by_text:
            if mframe is not None:
                by_text.sort(key=lambda n: abs((n.frame if n.frame is not None else 10**9) - mframe))
            # Several notes merged into one marker are all done together.
            same_marker = [n for n in by_text if n.frame == by_text[0].frame]
            for n in same_marker:
                taken.add(n.id)
                found.append(n.id)
            continue
        if mframe is not None:
            at = [n for n in notes if n.id not in taken and n.frame is not None and abs(n.frame - mframe) <= 1]
            if len(at) == 1:
                taken.add(at[0].id)
                found.append(at[0].id)
    return found
