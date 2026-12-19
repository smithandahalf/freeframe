"""Titles and credits (fork).

GET   /projects/{id}/titles                      the list (doc + rev)
PUT   /projects/{id}/titles                      save it (409 if someone saved since)
GET   /projects/{id}/titles/versions             saved versions, newest first
POST  /projects/{id}/titles/versions             save the list as a version
GET   /projects/{id}/titles/versions/{vid}       one version's list
POST  /projects/{id}/titles/versions/{vid}/restore
DELETE /projects/{id}/titles/versions/{vid}
POST  /projects/{id}/titles/ai/tidy              pasted text -> sections
POST  /projects/{id}/titles/import               a file or Google link -> sections
POST  /projects/{id}/titles/ai/looks             a description -> looks
POST  /projects/{id}/titles/ai/check             the list -> things to look at

The doc: {"sections": [{"id", "kind", "name", "items": [{"id", "role",
"names": [...], "note", "look", "still": {"asset_id", "version_id", "t"}}]}],
"looks": [{"id", "name", "font", ...}], "crawl": {...}}. The server keeps it
whole; the web app owns its shape.
"""
from __future__ import annotations

import json
import re
import uuid
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..middleware.auth import get_current_user
from ..models.editorial import EditImportSnapshot
from ..models.project import ProjectRole
from ..models.titles import TitleList, TitleListVersion
from ..models.user import User
from ..services import ai, doc_text
from ..services.permissions import require_project_role
from ..services.tracker_log import Who, log_change

router = APIRouter(tags=["titles"])

MAX_DOC_CHARS = 1_500_000
SECTION_KINDS = ("opening", "main", "end_cards", "end_crawl", "other")
#: Fonts the web app can draw (it loads them from Google Fonts).
FONTS = (
    "Inter", "DM Sans", "Montserrat", "Raleway", "Josefin Sans", "Jost", "Space Grotesk", "Oswald",
    "Bebas Neue", "Archivo Narrow", "Playfair Display", "Cormorant Garamond", "EB Garamond",
    "Libre Baskerville", "Cinzel",
)


def empty_doc() -> dict:
    def sec(kind, name):
        return {"id": uuid.uuid4().hex[:10], "kind": kind, "name": name, "items": []}
    return {
        "sections": [
            sec("opening", "Opening titles"), sec("main", "Main title"),
            sec("end_cards", "End cards"), sec("end_crawl", "End crawl"),
        ],
        "looks": [],
        "crawl": {"seconds": 120},
    }


def _check_doc(doc: dict) -> dict:
    if not isinstance(doc, dict) or not isinstance(doc.get("sections", []), list):
        raise HTTPException(status_code=422, detail="That isn't a titles list")
    if len(json.dumps(doc)) > MAX_DOC_CHARS:
        raise HTTPException(status_code=413, detail="The titles list is too large")
    return doc


def _list(db: Session, project_id: uuid.UUID) -> Optional[TitleList]:
    return db.query(TitleList).filter(TitleList.project_id == project_id).first()


def _body(row: Optional[TitleList]) -> dict:
    if row is None:
        return {"doc": empty_doc(), "rev": 0, "updated_at": None}
    return {"doc": row.doc or empty_doc(), "rev": row.rev,
            "updated_at": row.updated_at.isoformat() if row.updated_at else None}


@router.get("/projects/{project_id}/titles")
def get_titles(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    return _body(_list(db, project_id))


class SaveTitles(BaseModel):
    doc: dict
    #: The revision this edit started from (0 for a list never saved).
    rev: int = Field(ge=0)


@router.put("/projects/{project_id}/titles")
def save_titles(
    project_id: uuid.UUID, body: SaveTitles,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    return apply_titles_save(db, project_id, body.doc, body.rev, Who.member(current_user), current_user.id)


def _credits(doc: dict) -> dict:
    out = {}
    for sec in (doc or {}).get("sections") or []:
        for it in sec.get("items") or []:
            if isinstance(it, dict) and it.get("id"):
                out[it["id"]] = f"{it.get('role', '')}: {', '.join(it.get('names') or [])}".strip(": ")
    return out


def apply_titles_save(db: Session, project_id: uuid.UUID, doc: dict, rev: int, who: Who, user_id=None) -> dict:
    """Save the list (app or tracker link), logging each credit added,
    changed or removed."""
    doc = _check_doc(doc)
    row = _list(db, project_id)
    current = row.rev if row else 0
    if rev != current:
        raise HTTPException(status_code=409, detail="Someone else saved the titles meanwhile. Reload to see their changes.")
    before, after = _credits(row.doc if row else {}), _credits(doc)
    for cid in list(before) + [c for c in after if c not in before]:
        old, new = before.get(cid, ""), after.get(cid, "")
        if old != new:
            log_change(db, project_id, "titles", (new or old).split(":")[0][:200] or "credit", "credit", old, new, who)
    if row is None:
        row = TitleList(project_id=project_id, doc=doc, rev=1, updated_by=user_id)
        db.add(row)
    else:
        row.doc = doc
        row.rev = current + 1
        row.updated_by = user_id
    db.commit()
    return {"rev": row.rev}


def _version_row(v: TitleListVersion, cut: Optional[EditImportSnapshot] = None) -> dict:
    return {
        "id": str(v.id), "label": v.label,
        "cut_id": str(v.cut_id) if v.cut_id else None,
        "cut_file": cut.file_name if cut else None,
        "created_at": v.created_at.isoformat() if v.created_at else None,
    }


@router.get("/projects/{project_id}/titles/versions")
def list_versions(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    rows = (
        db.query(TitleListVersion, EditImportSnapshot)
        .outerjoin(EditImportSnapshot, EditImportSnapshot.id == TitleListVersion.cut_id)
        .filter(TitleListVersion.project_id == project_id)
        .order_by(TitleListVersion.created_at.desc())
        .limit(200)
        .all()
    )
    return [_version_row(v, c) for v, c in rows]


class NewVersion(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    cut_id: Optional[uuid.UUID] = None


@router.post("/projects/{project_id}/titles/versions", status_code=201)
def save_version(
    project_id: uuid.UUID, body: NewVersion,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    cut = None
    if body.cut_id:
        cut = db.query(EditImportSnapshot).filter(EditImportSnapshot.id == body.cut_id).first()
        if cut is None or cut.project_id != project_id:
            raise HTTPException(status_code=404, detail="That cut isn't in this project")
    row = _list(db, project_id)
    v = TitleListVersion(
        project_id=project_id, label=body.label.strip(), cut_id=cut.id if cut else None,
        doc=(row.doc if row else empty_doc()), created_by=current_user.id,
    )
    db.add(v)
    db.commit()
    return _version_row(v, cut)


class CopyTo(BaseModel):
    project_id: uuid.UUID


@router.post("/projects/{project_id}/titles/copy-to")
def copy_titles(
    project_id: uuid.UUID, body: CopyTo,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """These titles into another project (fork), e.g. from your workspace.
    A project with no titles yet takes them as its list; one that has some
    keeps them, and gets these as a saved version to restore if wanted."""
    from ..models.project import Project

    if body.project_id == project_id:
        raise HTTPException(status_code=400, detail="That's this project")
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    require_project_role(db, body.project_id, current_user, ProjectRole.editor)
    src = _list(db, project_id)
    doc = _check_doc(src.doc if src and src.doc else empty_doc())
    target = _list(db, body.project_id)
    if target is None or not any((sec.get("items") or []) for sec in (target.doc or {}).get("sections") or []):
        apply_titles_save(db, body.project_id, doc, target.rev if target else 0, Who.member(current_user), current_user.id)
        return {"as": "list"}
    proj = db.query(Project).filter(Project.id == project_id).first()
    name = proj.name if isinstance(proj, Project) else "another project"
    db.add(TitleListVersion(project_id=body.project_id, label=f"From {name}"[:200], doc=doc, created_by=current_user.id))
    db.commit()
    return {"as": "version"}


def _version(db: Session, project_id: uuid.UUID, version_id: uuid.UUID) -> TitleListVersion:
    v = db.query(TitleListVersion).filter(TitleListVersion.id == version_id).first()
    if v is None or v.project_id != project_id:
        raise HTTPException(status_code=404, detail="Version not found")
    return v


@router.get("/projects/{project_id}/titles/versions/{version_id}")
def get_version(
    project_id: uuid.UUID, version_id: uuid.UUID,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    v = _version(db, project_id, version_id)
    return {**_version_row(v), "doc": v.doc}


@router.post("/projects/{project_id}/titles/versions/{version_id}/restore")
def restore_version(
    project_id: uuid.UUID, version_id: uuid.UUID,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Make a saved version the list again. The list as it was is saved as a
    version first, so nothing is lost."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    v = _version(db, project_id, version_id)
    row = _list(db, project_id)
    if row is not None:
        db.add(TitleListVersion(project_id=project_id, label=f"Before restoring “{v.label}”"[:200],
                                doc=row.doc, created_by=current_user.id))
        row.doc = v.doc
        row.rev += 1
        row.updated_by = current_user.id
    else:
        row = TitleList(project_id=project_id, doc=v.doc, rev=1, updated_by=current_user.id)
        db.add(row)
    db.commit()
    return _body(row)


@router.delete("/projects/{project_id}/titles/versions/{version_id}", status_code=204)
def delete_version(
    project_id: uuid.UUID, version_id: uuid.UUID,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    db.delete(_version(db, project_id, version_id))
    db.commit()


# ── AI helpers ─────────────────────────────────────────────────────────────

TIDY_SYSTEM = """You sort film credits into a structured titles list.
Input: pasted text (a credits list, a deal memo excerpt, a messy list).
Output JSON only: {"sections": [{"kind", "name", "items": [{"role", "names"}]}]}
- kind is one of: opening, main, end_cards, end_crawl, other.
- Keep every name exactly as written (spelling, accents, initials). Never
  invent names or roles. One item per role; several people in one role go in
  "names" in the order given.
- Use the role wording as given ("Directed by", "Director of Photography").
- If the text says where a credit goes, follow it; otherwise put the
  principal cast and key creative credits in opening / end cards and the
  rest in end_crawl, in the usual order."""

LOOKS_SYSTEM = """You design title card looks for a film, from a description.
Answer JSON only: {"looks": [{"name", "font", "weight", "size", "upper",
"tracking", "color", "align", "x", "y", "role_font", "role_size",
"role_color", "role_upper", "stack", "shadow"}]}
- font and role_font: one of FONT_LIST.
- weight: 300 to 800. size: name height in px on a 1920x1080 frame (24-120).
  role_size likewise (14-60). tracking: letter spacing in em (-0.02 to 0.4).
- upper / role_upper: true for capitals. color / role_color: #rrggbb.
- align: left, center or right. x, y: the block's anchor in % of the frame
  (x 5-95, y 8-92), e.g. lower third left is x 8, y 78.
- stack: "role_above" (role over names) or "inline" (role, then names on
  one line). shadow: true to keep text readable over picture.
Give the number of looks asked for, distinct from each other.""".replace("FONT_LIST", ", ".join(FONTS))

CHECK_SYSTEM = """You proofread a film's titles and credits list.
Find things a careful post supervisor would flag:
- the same person's name spelled differently in two places;
- roles that look missing for a feature (e.g. Casting, Editor, Composer,
  Production Designer, Costume Designer, Director of Photography,
  Producers, Written by, Directed by) — only when clearly absent;
- order problems in opening titles by common convention (e.g. "Directed
  by" last; Written by just before it) and inconsistent wording or casing
  ("&" vs "and", "Director Of Photography").
Be brief and concrete. Don't flag things that are fine. Guild rules vary
by contract: phrase those as "check" not "wrong".
Answer JSON only: {"issues": [{"item_id": "<id or null>", "kind":
"spelling"|"missing"|"order"|"wording", "message"}]}"""


def _ai_or_503():
    if not ai.enabled():
        raise HTTPException(status_code=503, detail="AI isn't set up on this server yet.")


def _ask(system: str, context: str, prompt: str, max_tokens: int = 8000, images=None) -> dict:
    try:
        return ai.ask_json(system, context, prompt, max_tokens=max_tokens, timeout=180, images=images)
    except ai.AiError as err:
        raise HTTPException(status_code=502, detail=str(err))


def tidy_sections(raw: dict) -> list[dict]:
    out = []
    for s in (raw.get("sections") or [])[:20]:
        if not isinstance(s, dict):
            continue
        kind = s.get("kind") if s.get("kind") in SECTION_KINDS else "other"
        items = []
        for it in (s.get("items") or [])[:1000]:
            if not isinstance(it, dict):
                continue
            names = [str(n).strip()[:200] for n in (it.get("names") or []) if str(n).strip()]
            role = str(it.get("role") or "").strip()[:200]
            if role or names:
                items.append({"id": uuid.uuid4().hex[:10], "role": role, "names": names})
        out.append({"id": uuid.uuid4().hex[:10], "kind": kind,
                    "name": str(s.get("name") or kind.replace("_", " ").title())[:100], "items": items})
    return out


class TidyRequest(BaseModel):
    text: str = Field(min_length=1, max_length=60_000)


@router.post("/projects/{project_id}/titles/ai/tidy")
def ai_tidy(
    project_id: uuid.UUID, body: TidyRequest,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    _ai_or_503()
    raw = _ask(TIDY_SYSTEM, "", "TEXT:\n" + body.text, max_tokens=16000)
    return {"sections": tidy_sections(raw)}


def _clamp(v, lo, hi, default):
    try:
        return max(lo, min(hi, float(v)))
    except (TypeError, ValueError):
        return default


def _color(v, default):
    v = str(v or "")
    return v if len(v) == 7 and v.startswith("#") and all(c in "0123456789abcdefABCDEF" for c in v[1:]) else default


def tidy_look(raw: dict) -> dict:
    font = raw.get("font") if raw.get("font") in FONTS else "Inter"
    return {
        "id": uuid.uuid4().hex[:10],
        "name": str(raw.get("name") or "Look")[:60],
        "font": font,
        "weight": int(_clamp(raw.get("weight"), 100, 900, 500)),
        "size": round(_clamp(raw.get("size"), 12, 200, 56)),
        "upper": bool(raw.get("upper")),
        "tracking": round(_clamp(raw.get("tracking"), -0.1, 1, 0.05), 3),
        "color": _color(raw.get("color"), "#ffffff"),
        "align": raw.get("align") if raw.get("align") in ("left", "center", "right") else "center",
        "x": round(_clamp(raw.get("x"), 0, 100, 50), 1),
        "y": round(_clamp(raw.get("y"), 0, 100, 50), 1),
        "role_font": raw.get("role_font") if raw.get("role_font") in FONTS else font,
        "role_size": round(_clamp(raw.get("role_size"), 8, 120, 24)),
        "role_color": _color(raw.get("role_color"), "#d4d4d8"),
        "role_upper": bool(raw.get("role_upper", True)),
        "stack": raw.get("stack") if raw.get("stack") in ("role_above", "inline") else "role_above",
        "shadow": bool(raw.get("shadow", True)),
    }


class LooksRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    count: int = Field(default=3, ge=1, le=6)


@router.post("/projects/{project_id}/titles/ai/looks")
def ai_looks(
    project_id: uuid.UUID, body: LooksRequest,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    _ai_or_503()
    raw = _ask(LOOKS_SYSTEM, "", f"Make {body.count} looks. Description: {body.prompt}", max_tokens=4000)
    return {"looks": [tidy_look(l) for l in (raw.get("looks") or [])[: body.count] if isinstance(l, dict)]}


@router.post("/projects/{project_id}/titles/ai/check")
def ai_check(project_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    require_project_role(db, project_id, current_user, ProjectRole.viewer)
    _ai_or_503()
    doc = (_list(db, project_id) or TitleList(doc=empty_doc())).doc or empty_doc()
    lines = []
    for s in doc.get("sections") or []:
        lines.append(f"## {s.get('name')} ({s.get('kind')})")
        for it in s.get("items") or []:
            lines.append(f"[{it.get('id')}] {it.get('role', '')}: {', '.join(it.get('names') or [])}")
    raw = _ask(CHECK_SYSTEM, "", "\n".join(lines)[:120_000], max_tokens=4000)
    ids = {it.get("id") for s in doc.get("sections") or [] for it in s.get("items") or []}
    issues = []
    for i in (raw.get("issues") or [])[:100]:
        if not isinstance(i, dict) or not i.get("message"):
            continue
        issues.append({
            "item_id": i.get("item_id") if i.get("item_id") in ids else None,
            "kind": i.get("kind") if i.get("kind") in ("spelling", "missing", "order", "wording") else "wording",
            "message": str(i["message"])[:400],
        })
    return {"issues": issues}


MAX_IMPORT_BYTES = 20 * 1024 * 1024


def plain_sections(text: str) -> list[dict]:
    """Without AI: one credit per line that reads "Role: names", "Role | names"
    or "Role<tab>names"; a line on its own starts a section."""
    sections: list[dict] = []
    current: dict | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        m = re.match(r"^(.{1,80}?)\s*(?:\||\t|:|\s{3,}|—|–| - )\s*(.+)$", line)
        if m:
            if current is None:
                current = {"id": uuid.uuid4().hex[:10], "kind": "end_crawl", "name": "Credits", "items": []}
                sections.append(current)
            names = [n.strip() for n in re.split(r"\s*(?:\||,|;|\t)\s*", m.group(2)) if n.strip()]
            current["items"].append({"id": uuid.uuid4().hex[:10], "role": m.group(1).strip(), "names": names})
        else:
            current = {"id": uuid.uuid4().hex[:10], "kind": "other", "name": line[:100], "items": []}
            sections.append(current)
    return [s for s in sections if s["items"]]


@router.post("/projects/{project_id}/titles/import")
async def import_titles(
    project_id: uuid.UUID,
    file: Optional[UploadFile] = File(default=None),
    url: Optional[str] = Form(default=None),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Credits from a scrappy doc: a Word, Excel, CSV, text or PDF file, or a
    Google Doc / Sheet link. Claude sorts them (names kept exactly); without
    AI, lines like "Role: name" are read as they are."""
    require_project_role(db, project_id, current_user, ProjectRole.editor)
    try:
        if file is not None:
            data = await file.read(MAX_IMPORT_BYTES + 1)
            if len(data) > MAX_IMPORT_BYTES:
                raise HTTPException(status_code=413, detail="That file is too large (20 MB at most).")
            text = doc_text.file_text(file.filename or "", data)
        elif url:
            from fastapi.concurrency import run_in_threadpool
            text = await run_in_threadpool(doc_text.url_text, url.strip())
        else:
            raise HTTPException(status_code=422, detail="Send a file or a link")
    except doc_text.DocTextError as err:
        raise HTTPException(status_code=422, detail=str(err))
    if not text.strip():
        raise HTTPException(status_code=422, detail="There's no text in that document.")
    if ai.enabled():
        from fastapi.concurrency import run_in_threadpool
        raw = await run_in_threadpool(_ask, TIDY_SYSTEM, "", "TEXT:\n" + text, 16000)
        return {"sections": tidy_sections(raw), "ai": True, "chars": len(text)}
    return {"sections": plain_sections(text), "ai": False, "chars": len(text)}



# ── Inspiration from a reference page (fork) ───────────────────────────────

INSPIRE_SYSTEM = LOOKS_SYSTEM + """
You get the text of a reference page (often a Fonts In Use entry or an
article about a film's titles: the typefaces it names, the film, the
designer). Make looks in that spirit using ONLY the fonts listed above:
pick the closest match to each typeface named (e.g. Futura -> Jost,
Helvetica -> Inter, Trajan -> Cinzel, Garamond -> EB Garamond, Didot ->
Playfair Display, condensed grotesques -> Oswald or Archivo Narrow).
Name each look after what inspired it (e.g. "Futura, after Moonrise
Kingdom") and add "note": one line on what you matched to what.
When an image of the reference is attached, recreate what you see as
closely as these fonts allow: where the text sits (x, y, align), its
case, weight, size relative to the frame, letter spacing, colours, and
whether the role sits above the name or beside it. Size the role and the
name against each other as the picture does: measure each one's height
against the frame (size and role_size are heights in px on a 1080-line
frame) and keep role_size / size the picture's ratio, even where the
absolute sizes are a guess. Make the first look the closest recreation;
the others variations on it. Art of the Title (artofthetitle.com) pages
are about a film's title sequence: the designers, how it was made, often
the typeface; where no typeface is named, judge it from the picture.
Fonts In Use (fontsinuse.com) names the typefaces and shows the titles."""

_BLOCKED_NETS = None


def _public_url(url: str) -> str:
    """Only https pages on the public internet (no local network)."""
    import ipaddress
    import socket
    from urllib.parse import urlparse

    u = urlparse(url.strip())
    if u.scheme != "https" or not u.hostname:
        raise HTTPException(status_code=422, detail="Paste an https:// link to a page")
    try:
        infos = socket.getaddrinfo(u.hostname, 443)
    except OSError:
        raise HTTPException(status_code=422, detail="That site couldn't be found")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise HTTPException(status_code=422, detail="That link points inside a private network")
    return url.strip()


def page_text(html: str, limit: int = 12_000) -> str:
    """The readable text of a page: title, description and body text."""
    import html as htmllib

    title = re.search(r"<title[^>]*>(.*?)</title>", html, re.S | re.I)
    desc = re.search(r'<meta[^>]+(?:name|property)=["\'](?:og:)?description["\'][^>]+content=["\']([^"\']+)', html, re.I)
    body = re.sub(r"(?is)<(script|style|noscript|svg|nav|footer|header)[^>]*>.*?</\1>", " ", html)
    body = re.sub(r"(?s)<[^>]+>", " ", body)
    body = re.sub(r"\s+", " ", htmllib.unescape(body)).strip()
    parts = [htmllib.unescape(title.group(1).strip()) if title else "", htmllib.unescape(desc.group(1)) if desc else "", body]
    return "\n".join(p for p in parts if p)[:limit]


class InspireRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2000)
    count: int = Field(default=3, ge=1, le=6)


@router.post("/projects/{project_id}/titles/ai/inspire")
def ai_inspire(
    project_id: uuid.UUID, body: InspireRequest,
    db: Session = Depends(get_db), current_user: User = Depends(get_current_user),
):
    """Looks inspired by a reference page (a Fonts In Use entry, an article
    on a film's titles), drawn with the fonts this app has."""
    import httpx

    require_project_role(db, project_id, current_user, ProjectRole.editor)
    _ai_or_503()
    url = _public_url(body.url)
    try:
        res = httpx.get(url, follow_redirects=False, timeout=20,
                        headers={"User-Agent": "FreeFrame titles inspiration (self-hosted)"})
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Couldn't reach that page")
    if res.status_code in (301, 302, 303, 307, 308) and res.headers.get("location", "").startswith("https://"):
        url = _public_url(res.headers["location"])
        try:
            res = httpx.get(url, follow_redirects=False, timeout=20)
        except httpx.HTTPError:
            raise HTTPException(status_code=502, detail="Couldn't reach that page")
    if res.status_code != 200 or "html" not in res.headers.get("content-type", ""):
        raise HTTPException(status_code=422, detail="That page couldn't be read")
    text = page_text(res.text)
    image_url = reference_image(res.text, url)
    images = []
    if image_url:
        got = _fetch_image(image_url)
        if got:
            images.append(got)
        else:
            image_url = None
    raw = _ask(INSPIRE_SYSTEM, "", f"Make {body.count} looks.\nPAGE ({url}):\n{text}", max_tokens=4000, images=images)
    looks = []
    for l in (raw.get("looks") or [])[: body.count]:
        if isinstance(l, dict):
            look = tidy_look(l)
            look["note"] = str(l.get("note") or "")[:200]
            look["source"] = url
            if image_url:
                look["reference"] = image_url
            looks.append(look)
    return {"looks": looks, "reference": image_url}


MAX_IMAGE_BYTES = 4 * 1024 * 1024


def reference_image(html: str, page_url: str) -> str | None:
    """The page's main picture: og:image / twitter:image, absolute https."""
    from urllib.parse import urljoin

    for pat in (r'<meta[^>]+property=["\']og:image(?::secure_url)?["\'][^>]+content=["\']([^"\']+)',
                r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']',
                r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)'):
        m = re.search(pat, html, re.I)
        if m:
            u = urljoin(page_url, m.group(1).strip())
            return u if u.startswith("https://") else None
    return None


def _fetch_image(url: str) -> tuple[str, str] | None:
    """(media type, base64) for Claude to look at, or None."""
    import base64
    import httpx

    try:
        _public_url(url)
        with httpx.stream("GET", url, follow_redirects=False, timeout=20) as r:
            kind = r.headers.get("content-type", "").split(";")[0].strip()
            if r.status_code != 200 or kind not in ("image/jpeg", "image/png", "image/webp", "image/gif"):
                return None
            data = b""
            for chunk in r.iter_bytes():
                data += chunk
                if len(data) > MAX_IMAGE_BYTES:
                    return None
        return kind, base64.b64encode(data).decode()
    except (HTTPException, httpx.HTTPError):
        return None
