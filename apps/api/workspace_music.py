"""Preview-only music organization. Existing project sources remain authoritative."""
from collections import defaultdict
from typing import Literal
from uuid import UUID, uuid4

from fastapi import Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from apps.api.database import get_db
from apps.api.middleware.auth import get_current_user
from apps.api.models.asset import Asset
from apps.api.models.editorial import MusicCue, MusicSource
from apps.api.models.project import Project, ProjectMember, ProjectRole
from apps.api.models.user import User
from apps.api.routers.editorial import MusicFileSet, _asset, with_music_file
from apps.api.routers.music_library import _copy_files, _row, music_key
from apps.api.services.permissions import require_project_role
from apps.api.services.workspace import get_workspace

SHARED = ("title", "composer", "publisher", "pro")
SLOTS = ("temp", "master")


class MusicRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset: UUID | None = None
    upload: MusicFileSet | None = None
    action: Literal["upload", "list", "favorite", "collect", "uncollect", "assign", "remove", "edit", "fill", "save"] = "list"
    project: UUID | None = None
    ids: list[UUID] = Field(default_factory=list, max_length=2000)
    target: UUID | None = None
    field: Literal["title", "composer", "publisher", "pro", "license_status", "fee", "notes"] | None = None
    value: str = Field(default="", max_length=5000)


def info(row):
    return (row.files or {}).get("organization") or {}


def mark(row, **changes):
    row.files = {**(row.files or {}), "organization": {**info(row), **changes}}


def keys(row, history=False):
    files = row.files or {}
    slots = [files.get(s) for s in SLOTS]
    if history:
        slots.extend(files.get("history") or [])
    return {f["key"] for f in slots if isinstance(f, dict) and f.get("key")}


def names(row):
    return {music_key(row.source_name), music_key(row.title)} - {""}


def catalog(library, sources, projects, used, project):
    # Rebuild associations on read, without overwriting an upload, granting access
    # to another project, or assuming two recordings with one title are identical.
    by_file, by_name, origins = defaultdict(set), defaultdict(set), defaultdict(set)
    mine = {str(m.id): m for m in library}
    for ident, m in mine.items():
        origins[info(m).get("origin")].add(ident)
        for key in keys(m, True):
            by_file[key].add(ident)
        for name in names(m):
            by_name[name].add(ident)
    # Reconnect project uploads even if the source was subsequently replaced.
    # Only a current membership can supply a project label.
    assigned, suggestions, tracks = defaultdict(set), defaultdict(list), []
    current, removed = defaultdict(set), defaultdict(set)
    for mid, m in mine.items():
        for key in keys(m, True):
            parts = key.split("/")
            if len(parts) >= 4 and parts[0] == "music-files" and parts[1] in projects:
                assigned[mid].add(parts[1])
    for src in sources:
        pid = str(src.project_id)
        if pid not in projects:
            continue
        count = used.get((src.project_id, src.source_name), 0)
        meta = info(src)
        exact = {mid for key in keys(src, True) for mid in by_file[key]}
        exact.update(origins[str(src.id)])
        if meta.get("entry") in mine:
            exact.add(meta["entry"])
        if meta.get("removed") and not count:
            for mid in exact:
                removed[mid].add(pid)
            continue
        for mid in exact:
            assigned[mid].add(pid)
            if keys(src) & keys(mine[mid]) or meta.get("entry") == mid or info(mine[mid]).get("origin") == str(src.id):
                current[mid].add(pid)
        if not exact and (count or keys(src)) and not src.hidden:
            for mid in {i for n in names(src) for i in by_name[n]}:
                suggestions[mid].append({"project": pid, "source": str(src.id), "name": src.source_name})
        if src.project_id == project:
            tracks.append({**_row(src), "fee": meta.get("fee", ""), "uses": count})
    rows = []
    for mid, m in mine.items():
        meta = info(m)
        times = [f.get("at") for f in ((m.files or {}).get(s) for s in SLOTS) if isinstance(f, dict) and f.get("at")]
        active = assigned[mid] - (removed[mid] - current[mid])
        rows.append({**_row(m), "projects": sorted(active), "historical": sorted(active - current[mid]),
                     "suggestions": suggestions[mid],
                     "favorite": bool(meta.get("favorite")), "collections": meta.get("collections", []),
                     "uploaded": max(times, default="")})
    return {"library": rows, "tracks": tracks, "projects": list(projects.values())}


def copy_shared(dst, src):
    changed = _copy_files(dst, src)
    for field in SHARED:
        if not (getattr(dst, field) or "").strip() and (getattr(src, field) or "").strip():
            setattr(dst, field, getattr(src, field))
            changed += 1
    return changed


def choose(rows, ids):
    found = {row.id: row for row in rows}
    if not ids or not set(ids).issubset(found):
        raise HTTPException(404, "Music no longer available.")
    return [found[i] for i in dict.fromkeys(ids)]


def assign(db, project, library, tracks, ids, target=None):
    selected = choose(library, ids)
    if target and len(selected) != 1:
        raise HTTPException(422)
    by_name = {row.source_name: row for row in tracks}
    for entry in selected:
        dst = choose(tracks, [target])[0] if target else by_name.get(entry.source_name)
        if dst is None:
            dst = MusicSource(project_id=project, source_name=entry.source_name)
            db.add(dst)
            by_name[entry.source_name] = dst
        # Never replace another recording or attach it solely because titles match.
        old = info(dst).get("entry")
        if old and old != str(entry.id) and not info(dst).get("removed"):
            raise HTTPException(409, "Already linked to another track.")
        for slot in SLOTS:
            a, b = ((r.files or {}).get(slot) for r in (dst, entry))
            if a and b and (a.get("key"), a.get("url")) != (b.get("key"), b.get("url")):
                raise HTTPException(409, "Different recording already present.")
        copy_shared(dst, entry)
        mark(dst, entry=str(entry.id), removed=False)
    return len(selected)


def upload_music(body, db, user):
    f = body.upload
    if not f or not body.asset or bool(f.key) == bool(f.url):
        raise HTTPException(422)
    asset = _asset(db, body.asset, user, editor=True)
    pid = asset.project_id
    if f.key and not f.key.startswith(f"music-files/{pid}/"):
        raise HTTPException(400)
    if f.url and not f.url.lower().startswith(("https://", "http://")):
        raise HTTPException(400)
    ws = get_workspace(db, user)
    if pid == ws.id:
        raise HTTPException(422)
    library = db.query(MusicSource).filter(MusicSource.project_id == ws.id).order_by(MusicSource.id).with_for_update().all()
    src = db.query(MusicSource).filter(MusicSource.project_id == pid,
                                        MusicSource.source_name == f.source_name).with_for_update().first()
    if not src:
        src = MusicSource(id=uuid4(), project_id=pid, source_name=f.source_name, title=f.source_name)
        db.add(src)
    # A new recording with the same filename in another film needs its own entry.
    entry = next((m for m in library if info(m).get("origin") == str(src.id)), None)
    if entry is None:
        same = [m for m in library if not info(m).get("origin") and keys(m) & keys(src)
                and all(key.startswith(f"music-files/{pid}/") for key in keys(m, True))]
        if len(same) == 1:
            entry = same[0]
    if entry is None:
        taken = {m.source_name for m in library}
        key = src.source_name
        if key in taken:
            key = key[:460] + " · " + str(src.id)
        entry = MusicSource(id=uuid4(), project_id=ws.id, source_name=key,
                            **{k: getattr(src, k) or "" for k in SHARED})
        db.add(entry)
    src.files = with_music_file(src.files, f, user)
    entry.files = with_music_file(entry.files, f, user)
    mark(entry, origin=str(src.id))
    mark(src, removed=False, entry=str(entry.id))
    db.commit()
    return {"changed": 1}


def music(body: MusicRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    action, project = body.action, body.project
    if action == "upload":
        return upload_music(body, db, user)
    personal = action in ("favorite", "collect", "uncollect")
    if action != "list" and not personal and not project:
        raise HTTPException(422)
    members = db.query(Project, ProjectMember.role).join(ProjectMember, ProjectMember.project_id == Project.id).filter(
        Project.workspace_of.is_(None), Project.deleted_at.is_(None),
        ProjectMember.user_id == user.id, ProjectMember.deleted_at.is_(None)).all()
    projects = {str(p.id): {"id": str(p.id), "name": p.name, "edit": role in (ProjectRole.editor, ProjectRole.owner)}
                for p, role in members}
    if project:
        role = ProjectRole.viewer if action in ("list", "save") or personal else ProjectRole.editor
        membership = require_project_role(db, project, user, role)
        if str(project) not in projects:
            p = db.query(Project).filter(Project.id == project, Project.workspace_of.is_(None)).first()
            if not p:
                raise HTTPException(404)
            projects[str(project)] = {"id": str(project), "name": p.name,
                                      "edit": membership.role in (ProjectRole.owner, ProjectRole.editor)}
    ws = get_workspace(db, user, create=action == "save")
    query = db.query(MusicSource).order_by(MusicSource.id)
    if action != "list":
        query = query.with_for_update()
    library = query.filter(MusicSource.project_id == ws.id).all() if ws else []
    if personal:
        rows = choose(library, body.ids)
        for row in rows:
            if action == "favorite":
                mark(row, favorite=body.value == "yes")
            else:
                name = body.value.strip()
                if not name or len(name) > 80:
                    raise HTTPException(422)
                tags = set(info(row).get("collections", []))
                (tags.add if action == "collect" else tags.discard)(name)
                mark(row, collections=sorted(tags))
        db.commit()
        return {"changed": len(rows)}
    scope = [UUID(pid) for pid in projects] if action == "list" else [project]
    sources = query.filter(MusicSource.project_id.in_(scope)).all()
    used = defaultdict(int)
    if action in ("list", "remove", "fill"):
        for pid, name in db.query(Asset.project_id, MusicCue.source_name).join(
                MusicCue, MusicCue.asset_id == Asset.id).filter(Asset.project_id.in_(scope), Asset.deleted_at.is_(None)).all():
            used[pid, name] += 1
    if action == "list":
        return catalog(library, sources, projects, used, project)
    changed = 0
    if action == "assign":
        changed = assign(db, project, library, sources, body.ids, body.target)
    elif action == "remove":
        for row in choose(sources, body.ids):
            if used[project, row.source_name]:
                raise HTTPException(409, "Still referenced by a cut.")
            mark(row, removed=True)
            changed += 1
    elif action == "edit":
        if len(body.ids) != 1:
            raise HTTPException(422)
        row = choose(sources, body.ids)[0]
        field = body.field
        if not field or len(body.value) > {"notes": 5000, "license_status": 100, "pro": 200}.get(field, 500):
            raise HTTPException(422)
        if field == "fee":
            mark(row, fee=body.value.strip())
        else:
            setattr(row, field, body.value.strip())
        changed = 1
    elif action == "fill":
        # Bulk fill only exact active file identities and explicit assignments.
        for src in sources:
            if src.hidden or not used[project, src.source_name]:
                continue
            matches = [m for m in library if str(m.id) == info(src).get("entry") or keys(src) & keys(m)]
            if len(matches) == 1:
                changed += int(bool(copy_shared(src, matches[0])))
    elif action == "save":
        by_name = {m.source_name: m for m in library}
        for src in sources:
            if src.hidden or info(src).get("removed"):
                continue
            dst = by_name.get(src.source_name)
            if dst is None:
                dst = MusicSource(project_id=ws.id, source_name=src.source_name)
                mark(dst, origin=str(src.id))
                db.add(dst)
                by_name[src.source_name] = dst
                changed += 1
                copy_shared(dst, src)
            elif keys(src) & keys(dst) or info(src).get("entry") == str(dst.id):
                changed += int(bool(copy_shared(dst, src)))
    db.commit()
    return {"changed": changed}
