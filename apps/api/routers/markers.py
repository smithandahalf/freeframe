"""Avid markers for a cut (fork): one marker file with what the trackers
know, to import into the sequence (Tools › Markers, right-click › Import
Markers).

GET /assets/{id}/avid-markers?kinds=comments,vfx,adr,changes&track=V1

- comments: open review comments (red), on the timecode they were left at
- vfx: each VFX shot where it's cut in (cyan), its ID and description
- adr: each ADR line (yellow): number, character, the line
- changes: the picture changes against the cut before (magenta)

All on one track (V1 by default, which every sequence has). Media
Composer won't take markers that overlap on a track, so each is cut short
of the next.
"""
from __future__ import annotations

import re
import uuid
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.user import User
from ..services import comment_export

router = APIRouter(tags=["markers"])

KINDS = ("comments", "vfx", "adr", "changes", "conform")
COLORS = {"comments": "Red", "vfx": "Cyan", "adr": "Yellow", "changes": "Magenta", "conform": "Green"}


def _line(name: str, frames: int, track: str, color: str, text: str, duration: int, spec) -> tuple[int, list[str]]:
    f = comment_export._avid_field
    return frames, [f(name) or "FreeFrame", comment_export.frames_to_tc(frames, spec), track, color, f(text), str(max(1, duration))]


def merge(entries: list[tuple[int, list[str]]]) -> str:
    """Sorted, one per frame (the first), each cut short of the next (Avid
    refuses overlaps)."""
    kept: list[tuple[int, list[str]]] = []
    for frames, fields in sorted(entries, key=lambda e: e[0]):
        if kept and kept[-1][0] == frames:
            continue
        kept.append((frames, fields))
    out = []
    for i, (frames, fields) in enumerate(kept):
        if i + 1 < len(kept):
            fields = fields[:5] + [str(max(1, min(int(fields[5]), kept[i + 1][0] - frames)))]
        out.append("\t".join(fields))
    return "\n".join(out) + ("\n" if out else "")


@router.get("/assets/{asset_id}/avid-markers")
def avid_markers(
    asset_id: uuid.UUID,
    kinds: str = Query(default="comments,vfx,adr,changes"),
    track: str = Query(default="V1"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    from ..models.adr import AdrLine
    from ..models.editorial import EditImport
    from . import comments as comments_router
    from . import editorial
    from ..services.adr_follow import to_rec

    asset = editorial._asset(db, asset_id, current_user)
    want = [k for k in (x.strip() for x in kinds.split(",")) if k in KINDS]
    if not want:
        raise HTTPException(status_code=422, detail="Pick at least one of: " + ", ".join(KINDS))
    if not comment_export.avid_track_is_valid(track):
        raise HTTPException(status_code=422, detail="Track must be like V1 or A2")
    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if not isinstance(imp, EditImport):
        raise HTTPException(status_code=404, detail="Import this cut's AAF first: markers go on its timecode")
    spec = comment_export.snap_fps(imp.fps or 24) or comment_export.snap_fps(24)
    offset = int(imp.frame_offset or 0)
    entries: list[tuple[int, list[str]]] = []

    if "comments" in want:
        start = comment_export.frames_to_tc(int(imp.start_frame) - offset, spec)
        try:
            res = comments_router.export_comments(
                asset.id, format="avid", version_id=None, fps=imp.fps, start_tc=start, include_resolved=False,
                track=track, db=db, current_user=current_user,
            )
            for row in res.body.decode().splitlines():
                parts = row.split("\t")
                if len(parts) >= 6:
                    entries.append((comment_export.tc_to_frames(parts[1], spec), parts[:6]))
        except HTTPException:
            pass  # no timecoded comments

    if "vfx" in want:
        hidden = {int(x) for x in (imp.hidden_shots or [])}
        for s in imp.shots or []:
            rin = int(s.get("in", 0) or 0)
            if rin in hidden:
                continue
            text = (s.get("text") or "").strip()
            sid, _, rest = text.partition("\n")
            label = f"VFX {sid}" + (f": {' '.join(rest.split())}" if rest.strip() else "")
            entries.append(_line("VFX", rin, track, COLORS["vfx"], label, int(s.get("out", rin + 1)) - rin, spec))

    if "adr" in want:
        for x in db.query(AdrLine).filter(AdrLine.asset_id == asset.id).order_by(AdrLine.t_in).all():
            if x.status == "omit":
                continue
            a, b = to_rec(imp, x.t_in), to_rec(imp, x.t_out)
            text = " ".join(t for t in (x.number, x.character and f"{x.character}:", x.line and f"\"{x.line}\"",
                                        x.reason and f"({x.reason})") if t)
            entries.append(_line(x.actor or "ADR", a, track, COLORS["adr"], text or "ADR", b - a, spec))

    if "changes" in want:
        try:
            diff = editorial.cut_diff_list(asset.id, against=None, to=None, db=db, current_user=current_user)
        except HTTPException:
            diff = {"changes": []}
        for c in diff.get("changes") or []:
            new = c.get("new") or {}
            at = int(new.get("rec_in") if new.get("rec_in") is not None else c.get("at", 0))
            length = int((new.get("rec_out") or at + 1) - at) if new else 1
            what = c.get("kind", "changed")
            clip = (new.get("clip") or (c.get("old") or {}).get("clip") or "").strip()
            extra = ""
            if what == "trimmed" and c.get("length"):
                extra = f" ({'+' if c['length'] > 0 else ''}{c['length']} fr)"
            if what == "moved" and c.get("shift"):
                extra = f" ({'+' if c['shift'] > 0 else ''}{c['shift']} fr)"
            entries.append(_line("Changes", at, track, COLORS["changes"], f"{what.capitalize()}{extra}: {clip}".strip(": "),
                                 length, spec))

    if "conform" in want:  # the newest finished conform check (fork)
        from ..models.conform import ConformCheck

        chk = (db.query(ConformCheck).filter(ConformCheck.asset_id == asset.id, ConformCheck.status == "done")
               .order_by(ConformCheck.created_at.desc()).first())
        words = {"slip": "Slipped", "source": "Wrong source", "speed": "Speed", "missing": "Missing", "extra": "Extra",
                 "picture": "Picture differs"}
        for i in ((chk.result or {}).get("issues") or []) if chk else []:
            at = int(i["in"])  # record frames, for both kinds
            length = max(1, int(i.get("out", at + 1)) - int(i.get("in", at)))
            what = words.get(i.get("kind"), "Check")
            if i.get("frames"):
                what += f" {'+' if i['frames'] > 0 else ''}{i['frames']} fr"
            if i.get("expected") or i.get("found"):
                what += f": {i.get('expected', '')} → {i.get('found', '')}"
            entries.append(_line("Conform", at, track, COLORS["conform"], f"{what} ({i.get('clip', '')})", length, spec))

    if not entries:
        raise HTTPException(status_code=422, detail="Nothing to mark: no open comments, VFX shots, ADR lines, changes or conform issues")
    body = merge(entries)
    safe = re.sub(r"[^\w\-. ]", "_", asset.name, flags=re.ASCII).strip() or "cut"
    return Response(body, media_type="text/plain; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="{safe} markers.txt"; filename*=UTF-8\'\'{quote(asset.name + " markers.txt", safe="")}',
    })
