"""A script for the transcript tools (fork): a PDF in the project, or a
screenplay written in FreeFrame. Either way: its name and its text, page by
page."""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..models.asset import Asset
from ..models.screenplay import Screenplay
from . import screenplay_text


def load_script(db: Session, project_id, sid, pdf_pages, kinds: dict | None = None, *, elements: list | None = None) -> tuple[str, list[str]]:
    """`pdf_pages(db, asset)` reads a PDF's text (routers/transcripts).
    `kinds`, if given, gets "pdf" or "screenplay" for `sid`."""
    asset = db.query(Asset).filter(Asset.id == sid, Asset.deleted_at.is_(None)).first()
    if asset is not None:
        if asset.project_id != project_id:
            raise HTTPException(status_code=404, detail="Script not found in this project")
        if kinds is not None:
            kinds[str(sid)] = "pdf"
        return getattr(asset, "name", "") or "Script", pdf_pages(db, asset)
    play = db.query(Screenplay).filter(Screenplay.id == sid, Screenplay.deleted_at.is_(None)).first()
    if play is None or play.project_id != project_id:
        raise HTTPException(status_code=404, detail="Script not found in this project")
    if kinds is not None:
        kinds[str(sid)] = "screenplay"
    if elements is not None:
        elements.extend((play.doc or {}).get("elements") or [])
    return play.title or "Screenplay", screenplay_text.pages(play.doc or {})
