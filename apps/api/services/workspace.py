"""Each user's own workspace (fork): a project of theirs kept out of the
projects list, for scripts, titles and a music library that aren't in a film
yet. See routers/projects.py my_workspace."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models.project import Project, ProjectMember, ProjectRole, ProjectType


def get_workspace(db: Session, user, create: bool = True) -> Optional[Project]:
    ws = db.query(Project).filter(Project.workspace_of == user.id, Project.deleted_at.is_(None)).first()
    if isinstance(ws, Project) or not create:
        return ws if isinstance(ws, Project) else None
    ws = Project(id=uuid.uuid4(), name="My workspace", description="Scripts and titles that aren't in a project yet.",
                 project_type=ProjectType.personal, created_by=user.id, workspace_of=user.id,
                 is_public=False, created_at=datetime.now(timezone.utc))
    db.add(ws)
    db.flush()
    db.add(ProjectMember(project_id=ws.id, user_id=user.id, role=ProjectRole.owner))
    try:
        db.commit()
    except IntegrityError:
        # Two tabs asked at once: the other one made it.
        db.rollback()
        ws = db.query(Project).filter(Project.workspace_of == user.id).first()
    return ws
