"""ADR list (fork): lines to re-record, marked on the cut.

GET    /assets/{id}/adr          the cut's lines, with names used before
POST   /assets/{id}/adr          a new line (its In and Out marked on the picture)
PATCH  /adr/{line_id}            change one
DELETE /adr/{line_id}            remove one
GET    /assets/{id}/adr.csv      the list as a spreadsheet

Times are seconds into the cut's video; the page shows them as the video's
own timecode. A new line takes its scene from the cut's continuity, and its
actor from the last line of the same character.
"""
from __future__ import annotations

import csv
import io
import re
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.adr import AdrLine
from ..models.asset import Asset
from ..models.project import ProjectRole
from ..models.user import User
from ..services.permissions import require_asset_access, require_project_role

router = APIRouter(tags=["adr"])

REASONS = ("technical", "performance", "added", "changed", "walla", "other")
STATUSES = ("to_record", "scheduled", "recorded", "approved", "omit")
PRIORITIES = ("high", "normal", "low")
FIELDS = ("number", "character", "actor", "line", "reason", "scene", "status", "priority", "notes")


def _asset(db: Session, asset_id: uuid.UUID, user: User, editor: bool = False) -> Asset:
    asset = db.query(Asset).filter(Asset.id == asset_id, Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="Asset not found")
    if editor:
        require_project_role(db, asset.project_id, user, ProjectRole.editor)
    else:
        require_asset_access(db, asset, user)
    return asset


def row(x: AdrLine, private: bool = True) -> dict:
    return {
        "id": str(x.id), "number": x.number, "t_in": x.t_in, "t_out": x.t_out,
        "character": x.character, "actor": x.actor, "line": x.line, "reason": x.reason, "scene": x.scene,
        "status": x.status, "priority": x.priority, "notes": x.notes if private else "",
        "thumb_t": x.thumb_t,
        "check": getattr(x, "check", "") or "",
    }


def lines_for(db: Session, asset_id: uuid.UUID) -> list[AdrLine]:
    return db.query(AdrLine).filter(AdrLine.asset_id == asset_id).order_by(AdrLine.t_in, AdrLine.created_at).all()


def next_number(numbers: list[str]) -> str:
    """"ADR 013" after the highest number used on the cut."""
    top = 0
    for n in numbers:
        m = re.search(r"(\d+)\s*$", n or "")
        if m:
            top = max(top, int(m.group(1)))
    return f"ADR {top + 1:03d}"


def scene_at(db: Session, asset: Asset, a: float, b: float) -> str:
    """The scene the line plays in, from the cut's continuity (if built)."""
    from ..models.continuity import ContinuityDoc
    from .editorial import scene_hints

    doc = db.query(ContinuityDoc).filter(ContinuityDoc.asset_id == asset.id).first()
    if not isinstance(doc, ContinuityDoc) or not doc.rows:
        return ""
    hits = [r for r in doc.rows if r.get("start") is not None and r.get("end") is not None
            and r["start"] <= (a + b) / 2 < r["end"]]
    if not hits:
        hints = scene_hints(doc.rows, doc.edits or {}, a, b)
        return " ".join(x for x in (f"Sc {hints[0]['number']}" if hints and hints[0]["number"] else "",
                                    hints[0]["heading"] if hints else "") if x)[:300]
    r = hits[0]
    return " ".join(x for x in (f"Sc {r['number']}" if r.get("number") else "", r.get("heading") or "") if x)[:300]


def _known(db: Session, project_id: uuid.UUID) -> dict:
    rows = db.query(AdrLine.character, AdrLine.actor).filter(AdrLine.project_id == project_id).all()
    cast: dict[str, str] = {}
    for c, a in rows:
        if c and a:
            cast[c] = a
    return {"characters": sorted({c for c, _ in rows if c}), "actors": sorted({a for _, a in rows if a}), "cast": cast}


@router.get("/assets/{asset_id}/adr")
def get_adr(asset_id: uuid.UUID, cut: Optional[uuid.UUID] = None, db: Session = Depends(get_db),
            current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user)
    lines = lines_for(db, asset.id)
    base = {**_known(db, asset.project_id), "reasons": list(REASONS), "statuses": list(STATUSES),
            "priorities": list(PRIORITIES)}
    if cut is None:
        return {"lines": [row(x) for x in lines], **base}
    # An older cut of this video (fork), read only: today's lines, each
    # where its picture is in that cut; those whose picture isn't in it are
    # left out and counted.
    from ..models.editorial import EditImportSnapshot
    from ..services.adr_follow import placed_in
    from .editorial import _snap_info

    snap = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == cut, EditImportSnapshot.asset_id == asset.id).first()
    if not isinstance(snap, EditImportSnapshot):
        raise HTTPException(status_code=404, detail="That cut isn't here any more")
    shown, missing = [], 0
    for x, at in zip(lines, placed_in(lines, snap)):
        if at is None:
            missing += 1
            continue
        shown.append({**row(x), "t_in": at[0], "t_out": at[1], "check": ""})
    shown.sort(key=lambda r: r["t_in"])
    return {"lines": shown, **base, "cut": _snap_info(snap, asset.name), "not_in_cut": missing, "read_only": True}


class LineIn(BaseModel):
    t_in: Optional[float] = Field(default=None, ge=0)
    t_out: Optional[float] = Field(default=None, ge=0)
    number: Optional[str] = Field(default=None, max_length=40)
    character: Optional[str] = Field(default=None, max_length=200)
    actor: Optional[str] = Field(default=None, max_length=200)
    line: Optional[str] = Field(default=None, max_length=4000)
    reason: Optional[str] = Field(default=None, max_length=20)
    scene: Optional[str] = Field(default=None, max_length=300)
    status: Optional[str] = Field(default=None, max_length=20)
    priority: Optional[str] = Field(default=None, max_length=10)
    notes: Optional[str] = Field(default=None, max_length=4000)
    #: Seconds; a negative number clears it.
    thumb_t: Optional[float] = None
    #: "" clears a recut's note.
    check: Optional[str] = Field(default=None, max_length=200)


def apply(x: AdrLine, body: LineIn) -> None:
    for f in FIELDS:
        v = getattr(body, f)
        if v is None:
            continue
        v = v.strip()
        if f == "reason" and v and v not in REASONS:
            raise HTTPException(status_code=422, detail="Unknown reason")
        if f == "status" and v not in STATUSES:
            raise HTTPException(status_code=422, detail="Unknown status")
        if f == "priority" and v not in PRIORITIES:
            raise HTTPException(status_code=422, detail="Unknown priority")
        setattr(x, f, v)
    if body.t_in is not None:
        x.t_in = round(body.t_in, 3)
    if body.t_out is not None:
        x.t_out = round(body.t_out, 3)
    if x.t_out < x.t_in:
        x.t_in, x.t_out = x.t_out, x.t_in
    if body.thumb_t is not None:
        x.thumb_t = round(body.thumb_t, 3) if body.thumb_t >= 0 else None
    if body.check is not None:
        x.check = body.check.strip()


@router.post("/assets/{asset_id}/adr", status_code=201)
def add_line(asset_id: uuid.UUID, body: LineIn, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    asset = _asset(db, asset_id, current_user, editor=True)
    x = AdrLine(project_id=asset.project_id, asset_id=asset.id, created_by=current_user.id,
                status="to_record", priority="normal", t_in=0.0, t_out=0.0,
                number="", character="", actor="", line="", reason="", scene="", notes="", check="")
    apply(x, body)
    if not x.number:
        x.number = next_number([n for (n,) in db.query(AdrLine.number).filter(AdrLine.asset_id == asset.id).all()])
    if not x.scene and x.t_out > x.t_in:
        x.scene = scene_at(db, asset, x.t_in, x.t_out)
    if x.character and not x.actor:
        x.actor = _known(db, asset.project_id)["cast"].get(x.character, "")
    _anchor(db, asset, x)
    db.add(x)
    db.commit()
    db.refresh(x)
    return row(x)


def _anchor(db: Session, asset: Asset, x: AdrLine) -> None:
    """Remember the picture under the line, to find it again after a recut."""
    from ..models.editorial import EditImport
    from ..services.adr_follow import anchors_for

    imp = db.query(EditImport).filter(EditImport.asset_id == asset.id).first()
    if isinstance(imp, EditImport):
        x.anchor = anchors_for(imp, x.t_in, x.t_out)


def _line(db: Session, line_id: uuid.UUID, user: User) -> tuple[AdrLine, Asset]:
    x = db.query(AdrLine).filter(AdrLine.id == line_id).first()
    if x is None:
        raise HTTPException(status_code=404, detail="That line isn't here")
    return x, _asset(db, x.asset_id, user, editor=True)


@router.patch("/adr/{line_id}")
def edit_line(line_id: uuid.UUID, body: LineIn, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    x, asset = _line(db, line_id, current_user)
    had_character = x.character
    moved = body.t_in is not None or body.t_out is not None
    apply(x, body)
    if moved:
        x.check = ""
        _anchor(db, asset, x)
    if body.character is not None and x.character != had_character and x.character and not x.actor:
        x.actor = _known(db, asset.project_id)["cast"].get(x.character, "")
    db.commit()
    return row(x)


@router.delete("/adr/{line_id}", status_code=204)
def delete_line(line_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    x, _asset_row = _line(db, line_id, current_user)
    db.delete(x)
    db.commit()
    return Response(status_code=204)


def csv_text(lines: list[dict], tc) -> str:
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(["#", "TC In", "TC Out", "Duration", "Character", "Actor", "Line", "Reason", "Scene", "Status", "Priority", "Notes"])
    for x in lines:
        w.writerow([x["number"], tc(x["t_in"]), tc(x["t_out"]), f"{max(0.0, x['t_out'] - x['t_in']):.1f}s",
                    x["character"], x["actor"], x["line"], x["reason"], x["scene"], x["status"], x["priority"], x["notes"]])
    return out.getvalue()


@router.get("/assets/{asset_id}/adr.csv")
def adr_csv(asset_id: uuid.UUID, start_tc_frames: int = 0, fps: float = 24.0,
            db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """The list as CSV; the page passes the video's start timecode."""
    asset = _asset(db, asset_id, current_user)
    f = max(1.0, fps)
    nominal = round(f)

    def tc(t: float) -> str:
        n = start_tc_frames + round(t * f)
        return f"{n // (3600 * nominal):02d}:{n // (60 * nominal) % 60:02d}:{n // nominal % 60:02d}:{n % nominal:02d}"

    body = csv_text([row(x) for x in lines_for(db, asset.id)], tc)
    name = re.sub(r"[^\w .-]+", "_", asset.name).strip() or "cut"
    return Response(body, media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="{name} ADR.csv"'})
