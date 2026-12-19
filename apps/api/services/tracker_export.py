"""Tracker exports (fork): the VFX list, music cue sheet and continuity as an
Excel workbook with a thumbnail on each row, or as a FileMaker package (an
FMPXMLRESULT file FileMaker imports into a new table, plus a folder of the
thumbnails it can import into a container field, matched by file name).

Tables are plain: a title, column names, rows of strings/numbers, and an
optional JPEG per row."""
from __future__ import annotations

import io
import re
import zipfile
from dataclasses import dataclass, field
from typing import Optional
from xml.sax.saxutils import escape


@dataclass
class Table:
    title: str
    columns: list[str]
    rows: list[list] = field(default_factory=list)
    #: Seconds into the cut for each row's thumbnail (None: no thumbnail).
    thumb_times: list[Optional[float]] = field(default_factory=list)
    thumbs: list[Optional[bytes]] = field(default_factory=list)
    #: Rows struck through (omitted scenes).
    struck: list[bool] = field(default_factory=list)


def tc(frame: Optional[int], fps: float) -> str:
    if frame is None:
        return ""
    n = round(fps) or 24
    f = int(frame)
    return f"{f // (3600 * n):02d}:{f // (60 * n) % 60:02d}:{f // n % 60:02d}:{f % n:02d}"


def _dur(seconds: Optional[float]) -> str:
    if seconds is None:
        return ""
    s = max(0, round(seconds))
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def _reel_tc(imp: dict):
    """Reel-hour timecode for a cut's record frames (fork)."""
    from .aaf_import import reel_timecode

    def at(frame: Optional[int]) -> str:
        if frame is None:
            return ""
        return reel_timecode(int(frame), imp.get("reels") or [], int(imp.get("start_frame") or 0), int(round(float(imp.get("fps") or 24))))
    return at


def vfx_table(payload: dict, title: str) -> Table:
    imp = payload.get("import") or {}
    fps = float(imp.get("fps") or 24)
    default_handles = int(payload.get("handles") or 8)
    extra_cols = [c for c in payload.get("columns") or [] if isinstance(c, dict) and c.get("key")]
    rtc = _reel_tc(imp)
    t = Table(title, ["Shot", "Reel", "Record in", "Record out", "Reel TC in", "Reel TC out", "Frames", "Handles", "Frames with handles",
                      "Description", "Status", "Vendor", "Due", "Notes", *[c.get("label") or c["key"] for c in extra_cols]])
    for s in payload.get("shots") or []:
        if s.get("hidden"):
            continue
        frames = int(s["record_out"]) - int(s["record_in"])
        h = default_handles if s.get("handles") is None else int(s["handles"])
        extra = s.get("extra") or {}
        t.rows.append([
            s.get("shot_id") or "", s.get("reel") or "", tc(s["record_in"], fps), tc(s["record_out"], fps),
            rtc(s["record_in"]), rtc(s["record_out"]), frames, h, frames + 2 * h, s.get("description") or "", s.get("status") or "", s.get("vendor") or "",
            s.get("due_date") or "", s.get("notes") or "", *[extra.get(c["key"], "") for c in extra_cols],
        ])
        t.thumb_times.append(s.get("still_t"))
    return t


def cue_table(payload: dict, title: str, clock: Optional[dict] = None) -> Table:
    imp = payload.get("import") or {}
    fps = float(imp.get("fps") or 24)
    rtc = _reel_tc(imp)
    t = Table(title, ["Cue", "Reel", "Title / source", "Composer", "Publisher", "Record in", "Record out",
                      "Reel TC in", "Reel TC out", "Duration", "Usage", "Scene", "License", "Notes"])
    for c in payload.get("cues") or []:
        if c.get("hidden"):
            continue
        a, b = c.get("record_in"), c.get("record_out")
        t.rows.append([
            c.get("cue_number") or "", c.get("reel") or "", c.get("title") or c.get("source_name") or "",
            c.get("composer") or "", c.get("publisher") or "", tc(a, fps), tc(b, fps),
            rtc(a), rtc(b), _dur((b - a) / fps) if a is not None and b is not None else "", c.get("usage") or "",
            c.get("scene") or c.get("scene_hint") or "", c.get("license_status") or "", c.get("notes") or "",
        ])
        t.thumb_times.append(
            max(0.0, (a - clock["start"]) / clock["fps"] + clock["offset"] / clock["fps"]) + 1.0
            if clock and a is not None else None
        )
    return t


STATUS_LABEL = {"in_cut": "In", "moved": "Moved", "omitted": "Omitted", "reshoot": "Reshoot", "new": "New",
                "not_in_cut": "Not in cut", "unplaced": "Not placed"}


def _eighths(n: int) -> str:
    whole, rest = divmod(int(n or 0), 8)
    return " ".join(x for x in (str(whole) if whole else "", f"{rest}/8" if rest else "") if x) or "0"


def continuity_table(body: dict, title: str, ordered_rows: list[dict], reel_at=None) -> Table:
    """`ordered_rows`: the rows in cut order (see order_continuity)."""
    imp = body.get("import") or {}
    fps = float(imp.get("fps") or 24)
    start = int(imp.get("start_frame") or 0)
    t = Table(title, ["#", "Scene", "D/N", "Summary", "Story day", "Pages", "Reel", "In", "Duration", "Status", "Notes"])
    for r in ordered_rows:
        e = r.get("edit") or {}
        status = e.get("status") or r.get("_status") or r.get("status")
        label = STATUS_LABEL.get(status, status or "")
        if r.get("replaces"):
            label += f" (replaces {r['replaces']})"
        s0, s1 = r.get("start"), r.get("end")
        t.rows.append([
            e.get("number") or r.get("number") or "", e.get("heading") or r.get("heading") or "", e.get("dn") or r.get("dn") or "",
            e.get("summary") or r.get("summary") or r.get("action") or "", e.get("story_day") or "",
            _eighths(r.get("eighths") or 0), (reel_at(s0) if reel_at and s0 is not None else "") or "",
            tc(start + round(s0 * fps), fps) if s0 is not None and imp else "",
            _dur(s1 - s0) if s0 is not None and s1 is not None else "", label, e.get("notes") or "",
        ])
        t.thumb_times.append(s0 + min(2.0, max(0.0, ((s1 or s0) - s0) / 2)) if s0 is not None else None)
        t.struck.append(status in ("omitted", "not_in_cut", "unplaced"))
    return t


def order_continuity(rows: list[dict]) -> list[dict]:
    """Cut order, as the page shows it: placed scenes by time; the rest of
    the original script after the scene the script has before them; later
    scripts' unplaced scenes at the end. Scenes out of script order get
    `_status` "moved"."""
    placed = sorted((r for r in rows if r.get("start") is not None), key=lambda r: r["start"])
    out: list[dict] = []
    max_seq = -1
    for r in placed:
        r = dict(r)
        if r.get("script_index") == 0:
            if r["seq"] < max_seq:
                r["_status"] = "moved"
            max_seq = max(max_seq, r["seq"])
        out.append(r)
    for r in sorted((r for r in rows if r.get("script_index") == 0 and r.get("start") is None), key=lambda r: r["seq"]):
        at = -1
        for s in range(r["seq"] - 1, 0, -1):
            at = next((i for i, o in enumerate(out) if o.get("script_index") == 0 and o["seq"] == s), -1)
            if at >= 0:
                break
        out.insert(at + 1, dict(r))
    out += [dict(r) for r in rows if r.get("script_index", 0) > 0 and r.get("start") is None]
    return out


# --- Excel ------------------------------------------------------------------

THUMB_W, THUMB_H = 160, 90


def _fit(jpeg: bytes) -> Optional[io.BytesIO]:
    try:
        from PIL import Image as PILImage
        im = PILImage.open(io.BytesIO(jpeg))
        im.thumbnail((THUMB_W * 2, THUMB_H * 2))
        out = io.BytesIO()
        im.convert("RGB").save(out, "JPEG", quality=82)
        out.seek(0)
        return out
    except Exception:  # noqa: BLE001 - a bad frame just leaves the cell empty
        return None


def to_xlsx(t: Table, subtitle: str = "") -> bytes:
    from openpyxl import Workbook
    from openpyxl.drawing.image import Image as XLImage
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    ws = wb.active
    ws.title = re.sub(r"[\[\]:*?/\\]", "", t.title)[:31] or "Sheet1"
    has_thumbs = any(t.thumbs)
    cols = (["Thumbnail"] if has_thumbs else []) + t.columns
    ws.append([t.title])
    ws["A1"].font = Font(bold=True, size=14)
    ws.append([subtitle])
    ws["A2"].font = Font(color="666666")
    ws.append(cols)
    head = 3
    for i in range(1, len(cols) + 1):
        c = ws.cell(row=head, column=i)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = PatternFill("solid", fgColor="2B2B33")
        c.alignment = Alignment(vertical="center")
    ws.freeze_panes = f"{'B' if has_thumbs else 'A'}{head + 1}"
    widths = [len(c) for c in cols]
    for n, row in enumerate(t.rows):
        values = ([""] if has_thumbs else []) + list(row)
        r = head + 1 + n
        for i, v in enumerate(values, start=1):
            ws.cell(row=r, column=i, value=v)
        struck = n < len(t.struck) and t.struck[n]
        for i, v in enumerate(values, start=1):
            cell = ws.cell(row=r, column=i)
            cell.alignment = Alignment(vertical="top", wrap_text=isinstance(v, str) and len(v) > 40)
            if struck:
                cell.font = Font(strike=True, color="888888")
            widths[i - 1] = max(widths[i - 1], min(60, len(str(v))))
        jpeg = t.thumbs[n] if n < len(t.thumbs) else None
        if has_thumbs:
            ws.row_dimensions[r].height = THUMB_H * 0.75 + 4
            img = _fit(jpeg) if jpeg else None
            if img is not None:
                pic = XLImage(img)
                scale = min(THUMB_W / pic.width, THUMB_H / pic.height)
                pic.width, pic.height = int(pic.width * scale), int(pic.height * scale)
                ws.add_image(pic, f"A{r}")
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = max(8, w + 2)
    if has_thumbs:
        ws.column_dimensions["A"].width = THUMB_W / 7 + 1
    ws.auto_filter.ref = f"A{head}:{get_column_letter(len(cols))}{head + len(t.rows)}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.print_title_rows = f"{head}:{head}"
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


# --- FileMaker --------------------------------------------------------------

def _field_name(name: str) -> str:
    return re.sub(r"[^\w ]+", " ", name).strip() or "Field"


def to_fmpxml(t: Table, thumb_names: list[str]) -> str:
    cols = t.columns + ["Thumbnail file"]
    names, seen = [], set()
    for c in cols:
        n = _field_name(c)
        while n in seen:
            n += " 2"
        seen.add(n)
        names.append(n)
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<FMPXMLRESULT xmlns="http://www.filemaker.com/fmpxmlresult">',
           '<ERRORCODE>0</ERRORCODE>',
           '<PRODUCT BUILD="" NAME="FreeFrame" VERSION="1"/>',
           f'<DATABASE DATEFORMAT="yyyy-MM-dd" LAYOUT="" NAME="{escape(t.title, {chr(34): "&quot;"})}" '
           f'RECORDS="{len(t.rows)}" TIMEFORMAT="HH:mm:ss"/>',
           f'<METADATA>']
    sample = t.rows[0] if t.rows else []
    for i, n in enumerate(names):
        kind = "NUMBER" if i < len(sample) and isinstance(sample[i], (int, float)) and not isinstance(sample[i], bool) else "TEXT"
        out.append(f'<FIELD EMPTYOK="YES" MAXREPEAT="1" NAME="{escape(n, {chr(34): "&quot;"})}" TYPE="{kind}"/>')
    out.append('</METADATA><RESULTSET FOUND="%d">' % len(t.rows))
    for n, row in enumerate(t.rows):
        vals = list(row) + [thumb_names[n] if n < len(thumb_names) else ""]
        out.append(f'<ROW MODID="0" RECORDID="{n + 1}">' + "".join(
            f"<COL><DATA>{escape(str(v))}</DATA></COL>" for v in vals) + "</ROW>")
    out.append("</RESULTSET></FMPXMLRESULT>")
    return "\n".join(out)


FILEMAKER_README = """{title}: FileMaker import
============================================

1. In FileMaker Pro, open the file you want this in (or File > Create a new
   one), then File > Import Records > XML Data Source, choose
   "{xml}" and pick "New Table" as the target. Every column comes in as a
   field, with the field names already set.

2. For the thumbnails, add a Container field to that table (say
   "Thumbnail"). Then File > Import Records > Folder, choose the
   "thumbnails" folder, "Picture and movie files", target the same table,
   choose "Update matching records in found set", match
   "File Name" to "Thumbnail file", and import "Image" into your Container
   field. Each row gets its own still.

The same list, with thumbnails, is also here as "{xlsx}" for Excel,
Numbers or Google Sheets.
"""


def safe_name(name: str) -> str:
    return re.sub(r"[^\w .-]+", "", name).strip()[:80] or "Export"


def to_filemaker_zip(t: Table, subtitle: str = "") -> bytes:
    base = safe_name(t.title)
    thumb_names = []
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for n in range(len(t.rows)):
            jpeg = t.thumbs[n] if n < len(t.thumbs) else None
            if jpeg:
                name = f"{n + 1:04d}.jpg"
                z.writestr(f"{base}/thumbnails/{name}", jpeg)
                thumb_names.append(name)
            else:
                thumb_names.append("")
        z.writestr(f"{base}/{base}.xml", to_fmpxml(t, thumb_names))
        z.writestr(f"{base}/{base}.xlsx", to_xlsx(t, subtitle))
        z.writestr(f"{base}/Import into FileMaker.txt",
                   FILEMAKER_README.format(title=t.title, xml=f"{base}.xml", xlsx=f"{base}.xlsx"))
    return buf.getvalue()
