"""Screenplays written in FreeFrame (fork).

GET    /projects/{id}/screenplays            the project's screenplays
POST   /projects/{id}/screenplays            a new one (optionally with a doc, e.g. imported)
GET    /screenplays/{sid}                    one, with its doc and revision
PUT    /screenplays/{sid}                    save (409 if someone saved since)
DELETE /screenplays/{sid}                    to the trash (soft delete)
GET    /screenplays/{sid}/versions           saved drafts
POST   /screenplays/{sid}/versions           save the current text as a draft
GET    /screenplays/{sid}/versions/{vid}     one draft
POST   /screenplays/{sid}/versions/{vid}/restore

The doc: {"title_page": {"title", "credit", "author", "source", "contact",
"draft"}, "elements": [{"id", "type", "text"}]}; types: scene, action,
character, parenthetical, dialogue, transition, shot.
"""
from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.project import ProjectRole
from ..models.screenplay import Screenplay, ScreenplayVersion
from ..models.user import User
from ..services import screenplay_text
from ..services.permissions import require_project_role

router = APIRouter(tags=["screenplays"])

MAX_DOC_CHARS = 4_000_000
TYPES = {"scene", "action", "character", "parenthetical", "dialogue", "transition", "shot"}


def empty_doc(title: str) -> dict:
    return {
        "title_page": {"title": title, "credit": "Written by", "author": "", "source": "", "contact": "", "draft": ""},
        "elements": [{"id": uuid.uuid4().hex[:10], "type": "scene", "text": ""}],
    }


def _check(doc: dict) -> dict:
    if not isinstance(doc, dict) or not isinstance(doc.get("elements", []), list):
        raise HTTPException(status_code=422, detail="That isn't a screenplay")
    for el in doc.get("elements") or []:
        if not isinstance(el, dict) or el.get("type") not in TYPES:
            raise HTTPException(status_code=422, detail="Unknown screenplay element")
    if len(json.dumps(doc)) > MAX_DOC_CHARS:
        raise HTTPException(status_code=413, detail="That screenplay is too large")
    return doc


def _summary(s: Screenplay) -> dict:
    els = (s.doc or {}).get("elements") or []
    return {
        "id": str(s.id), "project_id": str(s.project_id), "title": s.title,
        "pages": len(screenplay_text.pages(s.doc or {})),
        "scenes": sum(1 for e in els if e.get("type") == "scene"),
        "updated_at": s.updated_at.isoformat() if s.updated_at else None,
    }


def _get(db: Session, sid: uuid.UUID, user: User, role: ProjectRole) -> Screenplay:
    s = db.query(Screenplay).filter(Screenplay.id == sid, Screenplay.deleted_at.is_(None)).first()
    if s is None:
        raise HTTPException(status_code=404, detail="Screenplay not found")
    require_project_role(db, s.project_id, user, role)
    return s


@router.get("/projects/{project_id}/screenplays")
def list_screenplays(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    rows = (
        db.query(Screenplay)
        .filter(Screenplay.project_id == project_id, Screenplay.deleted_at.is_(None))
        .order_by(Screenplay.updated_at.desc())
        .all()
    )
    return [_summary(s) for s in rows]


class NewScreenplay(BaseModel):
    title: str = Field(default="Untitled", min_length=1, max_length=300)
    doc: Optional[dict] = None


MAX_PDF = 30 * 1024 * 1024


@router.post("/projects/{project_id}/screenplays/from-pdf")
def screenplay_from_pdf(
    project_id: uuid.UUID, file: UploadFile = File(...), reader: str = Form("auto"),
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """A screenplay PDF read as Fountain (fork): the page layout tells
    headings, action, characters, parentheticals, dialogue and transitions
    apart. The app turns it into a screenplay the same way as a .fountain."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    return _pdf_to_fountain(file.file.read(MAX_PDF + 1), project_id, current_user, reader=reader)


def _start_read(data: bytes, project_id: uuid.UUID, current_user: User, reader: str) -> dict:
    """Read the pages in the background: OCR on the worker, or Claude (on
    the server, where the API key is)."""
    from ..services import script_pdf
    from ..services.s3_service import put_object
    from ..tasks.script_ocr_tasks import ocr_screenplay, set_job

    job_id = uuid.uuid4().hex
    key = f"tmp/script-ocr/{job_id}.pdf"
    pages = script_pdf.page_count(data)
    try:
        put_object(key, data, content_type="application/pdf")
        set_job(job_id, status="queued", done=0, total=pages, user_id=str(current_user.id), project_id=str(project_id),
                reader=reader)
        # OCR goes to the Mac worker, which may still run an older build that
        # takes two arguments: the reader is only sent when it's Claude
        # (that runs on the server's own worker, always up to date).
        if reader == "claude":
            ocr_screenplay.apply_async(args=[job_id, key, reader], queue="maintenance")
        else:
            ocr_screenplay.apply_async(args=[job_id, key], queue="transcoding")
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=503, detail="Couldn't start reading the pages (is the worker up?)")
    return {"job_id": job_id, "pages": pages, "reader": reader}


def _pdf_to_fountain(data: bytes, project_id: uuid.UUID, current_user: User, fallback_title: str = "",
                     reader: str = "auto") -> dict:
    """{fountain, title}, or {job_id, pages} when the pages are scans read
    with OCR in the background."""
    from ..services import script_pdf

    if len(data) > MAX_PDF:
        raise HTTPException(status_code=413, detail="That PDF is over 30 MB")
    if not data.startswith(b"%PDF"):
        raise HTTPException(status_code=422, detail="That isn't a PDF")
    if reader == "claude":
        from ..services import ai

        if not ai.enabled():
            raise HTTPException(status_code=409, detail="Reading with Claude needs the API key set up on the server.")
        if not shutil.which("pdftoppm"):
            raise HTTPException(status_code=422, detail="PDF reading isn't installed on this server (poppler-utils).")
        return _start_read(data, project_id, current_user, "claude")
    try:
        fountain, title = script_pdf.to_fountain(script_pdf.pdf_pages(data))
    except script_pdf.ScannedPdf as err:
        # Pictures of pages: read them with OCR in the background.
        if not script_pdf.ocr_available():
            raise HTTPException(status_code=422, detail=f"{err} (OCR isn't installed on this server.)")
        return _start_read(data, project_id, current_user, "ocr")
    except script_pdf.PdfError as err:
        raise HTTPException(status_code=422, detail=str(err))
    if not fountain.strip():
        raise HTTPException(status_code=422, detail="No screenplay text found in that PDF")
    return {"fountain": fountain, "title": title or _title_from_name(fallback_title)}


def _title_from_name(name: str) -> str:
    """"Pilot_v3.pdf" → "Pilot_v3"."""
    return name.rsplit(".", 1)[0] if name.lower().endswith(".pdf") else name


class FromAsset(BaseModel):
    asset_id: uuid.UUID
    #: "auto" (the PDF's text, or OCR for scans) or "claude" (Claude reads the pages).
    reader: str = "auto"


@router.post("/projects/{project_id}/screenplays/from-asset")
def screenplay_from_asset(
    project_id: uuid.UUID, body: FromAsset,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """A script PDF already in the project (the ones the transcript matches
    speakers against) read as Fountain, as from-pdf does with an upload."""
    from ..config import settings
    from ..models.asset import Asset, AssetType, AssetVersion, MediaFile
    from ..services.s3_service import _get_probe_client

    require_project_role(db, project_id, current_user, ProjectRole.editor)
    asset = db.query(Asset).filter(Asset.id == body.asset_id, Asset.project_id == project_id,
                                   Asset.deleted_at.is_(None)).first()
    if asset is None:
        raise HTTPException(status_code=404, detail="That script isn't in this project")
    if asset.asset_type != AssetType.document:
        raise HTTPException(status_code=422, detail="That isn't a PDF script")
    row = (db.query(MediaFile).join(AssetVersion, AssetVersion.id == MediaFile.version_id)
           .filter(AssetVersion.asset_id == asset.id, AssetVersion.deleted_at.is_(None))
           .order_by(AssetVersion.version_number.desc()).first())
    if row is None or not row.s3_key_raw:
        raise HTTPException(status_code=409, detail="That script's file isn't uploaded yet")
    try:
        obj = _get_probe_client().get_object(Bucket=settings.s3_bucket, Key=row.s3_key_raw)
        data = obj["Body"].read(MAX_PDF + 1)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=409, detail="Couldn't read that script's file")
    return _pdf_to_fountain(data, project_id, current_user, fallback_title=asset.name, reader=body.reader)


@router.get("/screenplays/pdf-jobs/{job_id}")
def screenplay_pdf_job(job_id: str, current_user: User = Depends(get_current_user)):
    """A scanned PDF being read with OCR: progress, then the Fountain text."""
    from ..tasks.script_ocr_tasks import get_job

    if not job_id.isalnum() or len(job_id) > 64:
        raise HTTPException(status_code=404, detail="Not found")
    job = get_job(job_id)
    if not job or job.get("user_id") != str(current_user.id):
        raise HTTPException(status_code=404, detail="Not found")
    return {k: job.get(k) for k in ("status", "done", "total", "fountain", "title", "error", "reader")}


@router.post("/projects/{project_id}/screenplays", status_code=201)
def create_screenplay(
    project_id: uuid.UUID, body: NewScreenplay,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    doc = _check(body.doc) if body.doc else empty_doc(body.title.strip())
    s = Screenplay(project_id=project_id, title=body.title.strip(), doc=doc, rev=1,
                   created_by=current_user.id, updated_by=current_user.id)
    db.add(s)
    db.commit()
    db.refresh(s)
    return _summary(s)


@router.get("/screenplays/{sid}")
def get_screenplay(sid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _get(db, sid, current_user, ProjectRole.viewer)
    return {**_summary(s), "doc": s.doc, "rev": s.rev}


class SaveScreenplay(BaseModel):
    doc: dict
    rev: int = Field(ge=0)
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)


@router.put("/screenplays/{sid}")
def save_screenplay(
    sid: uuid.UUID, body: SaveScreenplay,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    s = _get(db, sid, current_user, ProjectRole.editor)
    if body.rev != s.rev:
        raise HTTPException(status_code=409, detail="Someone else saved this screenplay meanwhile. Reload to see their changes.")
    s.doc = _check(body.doc)
    if body.title:
        s.title = body.title.strip()
    s.rev += 1
    s.updated_by = current_user.id
    db.commit()
    return {"rev": s.rev}


class ScreenplayOps(BaseModel):
    """Changes since `base_rev`, merged into the script as it is now (fork)."""
    base_rev: int = Field(ge=0)
    ops: list[dict] = Field(default_factory=list, max_length=20000)
    title: Optional[str] = Field(default=None, min_length=1, max_length=300)
    #: The browser tab, so its own change isn't sent back to it.
    client: Optional[str] = Field(default=None, max_length=64)


@router.post("/screenplays/{sid}/ops")
def screenplay_ops(
    sid: uuid.UUID, body: ScreenplayOps,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Live co-writing: apply one writer's changes to the current script.
    Returns the new rev, and the whole script when others had saved since
    `base_rev` (so this writer can catch up)."""
    from ..services.screenplay_merge import apply_ops
    from .collab import changed

    s = _get(db, sid, current_user, ProjectRole.editor)
    behind = body.base_rev != s.rev
    if body.ops:
        s.doc = _check(apply_ops(dict(s.doc or {}), body.ops))
    if body.title:
        s.title = body.title.strip()
    if body.ops or body.title:
        s.rev += 1
        s.updated_by = current_user.id
        db.commit()
        changed(s.project_id, "script", extra={"sid": str(s.id), "rev": s.rev, "by": body.client})
    return {"rev": s.rev, "doc": s.doc if behind else None, "title": s.title}


@router.delete("/screenplays/{sid}", status_code=204)
def delete_screenplay(sid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _get(db, sid, current_user, ProjectRole.editor)
    s.deleted_at = datetime.now(timezone.utc)
    db.commit()


class CopyScreenplay(BaseModel):
    project_id: uuid.UUID


@router.post("/screenplays/{sid}/copy", status_code=201)
def copy_screenplay(sid: uuid.UUID, body: CopyScreenplay, db: Session = Depends(get_db),
                    current_user: User = Depends(get_current_user)):
    """A copy of this screenplay in another project (fork), e.g. from your
    workspace into the film's project. The original stays."""
    s = _get(db, sid, current_user, ProjectRole.viewer)
    require_project_role(db, body.project_id, current_user, ProjectRole.editor)
    c = Screenplay(project_id=body.project_id, title=s.title, doc=_check(dict(s.doc or {})), rev=1,
                   created_by=current_user.id, updated_by=current_user.id)
    db.add(c)
    db.flush()
    from .script_breakdown import copy_breakdown

    copy_breakdown(db, s.project_id, s.id, body.project_id, c.id)
    db.commit()
    db.refresh(c)
    return _summary(c)


def _version_row(v: ScreenplayVersion) -> dict:
    return {"id": str(v.id), "label": v.label, "created_at": v.created_at.isoformat() if v.created_at else None,
            "pages": len(screenplay_text.pages(v.doc or {}))}


@router.get("/screenplays/{sid}/versions")
def list_versions(sid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _get(db, sid, current_user, ProjectRole.viewer)
    rows = (
        db.query(ScreenplayVersion).filter(ScreenplayVersion.screenplay_id == s.id)
        .order_by(ScreenplayVersion.created_at.desc()).limit(200).all()
    )
    return [_version_row(v) for v in rows]


class NewVersion(BaseModel):
    label: str = Field(min_length=1, max_length=200)


@router.post("/screenplays/{sid}/versions", status_code=201)
def save_version(sid: uuid.UUID, body: NewVersion, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _get(db, sid, current_user, ProjectRole.editor)
    v = ScreenplayVersion(screenplay_id=s.id, label=body.label.strip(), doc=s.doc, created_by=current_user.id)
    db.add(v)
    db.commit()
    return _version_row(v)


def _version(db: Session, s: Screenplay, vid: uuid.UUID) -> ScreenplayVersion:
    v = db.query(ScreenplayVersion).filter(ScreenplayVersion.id == vid).first()
    if v is None or v.screenplay_id != s.id:
        raise HTTPException(status_code=404, detail="Draft not found")
    return v


@router.get("/screenplays/{sid}/versions/{vid}")
def get_version(sid: uuid.UUID, vid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    s = _get(db, sid, current_user, ProjectRole.viewer)
    v = _version(db, s, vid)
    return {**_version_row(v), "doc": v.doc}


@router.post("/screenplays/{sid}/versions/{vid}/restore")
def restore_version(sid: uuid.UUID, vid: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    """Make a saved draft the screenplay again; the text as it was is saved
    as a draft first."""
    s = _get(db, sid, current_user, ProjectRole.editor)
    v = _version(db, s, vid)
    db.add(ScreenplayVersion(screenplay_id=s.id, label=f"Before restoring “{v.label}”"[:200], doc=s.doc,
                             created_by=current_user.id))
    s.doc = v.doc
    s.rev += 1
    s.updated_by = current_user.id
    db.commit()
    return {**_summary(s), "doc": s.doc, "rev": s.rev}
