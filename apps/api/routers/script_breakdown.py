"""A script's breakdown (fork): its scenes and what people add to them, with
no footage needed. See models/script_breakdown.py; the scenes are read with
the same rules as a cut's continuity (services/continuity.breakdown), so the
additions carry into it when it's built from the same script."""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.project import ProjectRole
from ..models.script_breakdown import ScriptBreakdown
from ..models.user import User
from ..services import ai, continuity
from ..services.permissions import require_project_role
from ..services.project_scripts import load_script

router = APIRouter(tags=["script-breakdown"])
EDIT_FIELDS = ("summary", "story_day", "notes")


def _scenes(db: Session, project_id: uuid.UUID, script_id: uuid.UUID) -> tuple[str, list[dict]]:
    from .transcripts import _script_pages

    name, pages = load_script(db, project_id, script_id, _script_pages)
    return name, continuity.breakdown(pages, name, 0)


def _doc(db: Session, project_id: uuid.UUID, script_id: uuid.UUID) -> Optional[ScriptBreakdown]:
    d = db.query(ScriptBreakdown).filter(ScriptBreakdown.project_id == project_id,
                                         ScriptBreakdown.script_id == str(script_id)).first()
    return d if isinstance(d, ScriptBreakdown) else None


def _body(name: str, scenes: list[dict], doc: Optional[ScriptBreakdown]) -> dict:
    edits = (doc.edits or {}) if doc else {}
    rows = [{
        "key": s["key"], "number": s["number"], "heading": s["heading"], "dn": continuity.day_night(s["heading"]),
        "page": s["page"], "eighths": s["eighths"], "characters": s["characters"], "action": s["action"],
        "edit": edits.get(s["key"], {}),
    } for s in scenes]
    return {"script": name, "rows": rows, "ai": ai.enabled(),
            "pages": max((s["page"] for s in scenes), default=0)}


@router.get("/projects/{project_id}/scripts/{script_id}/breakdown")
def get_breakdown(project_id: uuid.UUID, script_id: uuid.UUID, db: Session = Depends(get_db),
                  current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    name, scenes = _scenes(db, project_id, script_id)
    return _body(name, scenes, _doc(db, project_id, script_id))


class SceneEdit(BaseModel):
    key: str = Field(min_length=1, max_length=600)
    summary: Optional[str] = Field(default=None, max_length=500)
    story_day: Optional[str] = Field(default=None, max_length=40)
    notes: Optional[str] = Field(default=None, max_length=2000)


def _save(db: Session, project_id: uuid.UUID, script_id: uuid.UUID, changes: dict[str, dict]) -> ScriptBreakdown:
    doc = _doc(db, project_id, script_id)
    if doc is None:
        doc = ScriptBreakdown(project_id=project_id, script_id=str(script_id), edits={})
        db.add(doc)
    edits = dict(doc.edits or {})
    for key, fields in changes.items():
        e = dict(edits.get(key, {}))
        for f, v in fields.items():
            if v is None:
                continue
            if v.strip():
                e[f] = v.strip()
            else:
                e.pop(f, None)
        if e:
            edits[key] = e
        else:
            edits.pop(key, None)
    doc.edits = edits  # a new dict, so the change is saved
    db.commit()
    return doc


@router.patch("/projects/{project_id}/scripts/{script_id}/breakdown")
def edit_scene(project_id: uuid.UUID, script_id: uuid.UUID, body: SceneEdit, db: Session = Depends(get_db),
               current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    change = {f: getattr(body, f) for f in EDIT_FIELDS}
    if body.summary is not None:
        change["summary_by"] = ""  # typed: Rewrite leaves it alone
    doc = _save(db, project_id, script_id, {body.key: change})
    return {"edit": (doc.edits or {}).get(body.key, {})}


class SummariesRequest(BaseModel):
    #: Write Claude's summaries again too (fork); typed ones stay.
    rewrite: bool = False


@router.post("/projects/{project_id}/scripts/{script_id}/breakdown/summaries")
def write_summaries(project_id: uuid.UUID, script_id: uuid.UUID, body: Optional[SummariesRequest] = None,
                    db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """One-line summaries for the scenes without one, written by Claude."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    body = body or SummariesRequest()
    if not ai.enabled():
        raise HTTPException(status_code=409, detail="The AI connection isn't set up on this server")
    name, scenes = _scenes(db, project_id, script_id)
    doc = _doc(db, project_id, script_id)
    have = (doc.edits or {}) if doc else {}
    todo = [s for s in scenes if (body.rewrite and have.get(s["key"], {}).get("summary_by") == "claude"
                                  or not have.get(s["key"], {}).get("summary")) and s["text"]]
    notes = {k: v for k, v in have.items() if isinstance(v, dict)}
    try:
        lines = continuity.write_summaries(todo, continuity.cut_context(todo, [], [], notes))
    except ai.AiError as err:
        raise HTTPException(status_code=502, detail=str(err))
    # Marked as Claude's, so Rewrite can redo them and leave typed ones be.
    got: dict[str, dict] = {k: {"summary": v, "summary_by": "claude"} for k, v in lines.items()}
    doc = _save(db, project_id, script_id, got) if got else doc
    return _body(name, scenes, doc)


def carry_into(db: Session, project_id: uuid.UUID, scripts: list[dict], rows: list[dict], edits: dict) -> dict:
    """A cut's continuity, built from these scripts: the breakdown's additions
    for scenes the cut's continuity has none for yet. Returns the edits."""
    out = dict(edits or {})
    for i, sc in enumerate(scripts):
        doc = db.query(ScriptBreakdown).filter(ScriptBreakdown.project_id == project_id,
                                               ScriptBreakdown.script_id == str(sc["id"])).first()
        if not isinstance(doc, ScriptBreakdown) or not doc.edits:
            continue
        for r in rows:
            if r.get("script_index") != i:
                continue
            src = doc.edits.get("0|" + r["key"].split("|", 1)[1]) if "|" in r["key"] else None
            if not src:
                continue
            if src.get("summary") and not r.get("summary"):
                r["summary"] = src["summary"]
            mine = dict(out.get(r["key"], {}))
            for f in ("story_day", "notes"):
                if src.get(f) and not mine.get(f):
                    mine[f] = src[f]
            if mine:
                out[r["key"]] = mine
    return out


def copy_breakdown(db: Session, from_project: uuid.UUID, from_id, to_project: uuid.UUID, to_id) -> None:
    """A copied screenplay takes its breakdown along."""
    doc = _doc(db, from_project, from_id)
    if doc is not None and doc.edits:
        db.add(ScriptBreakdown(project_id=to_project, script_id=str(to_id), edits=dict(doc.edits)))
