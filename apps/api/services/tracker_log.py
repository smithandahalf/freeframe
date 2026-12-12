"""The trackers' change log (fork): who changed what, from the app or a
tracker link."""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Optional

from sqlalchemy.orm import Session

from ..models.tracker_link import TrackerChange


@dataclass
class Who:
    name: str
    user_id: Optional[uuid.UUID] = None
    collaborator_id: Optional[uuid.UUID] = None

    @classmethod
    def member(cls, user) -> "Who":
        return cls(name=getattr(user, "name", "") or getattr(user, "email", "") or "Someone",
                   user_id=getattr(user, "id", None))


def log_change(db: Session, project_id, area: str, target: str, field: str, old, new, who: Who) -> None:
    old = "" if old is None else str(old)
    new = "" if new is None else str(new)
    if old == new:
        return
    db.add(TrackerChange(
        project_id=project_id, area=area, target=str(target)[:500], field=field[:60],
        old=old[:5000], new=new[:5000], who=who.name[:200],
        user_id=who.user_id if isinstance(who.user_id, uuid.UUID) else None,
        collaborator_id=who.collaborator_id,
    ))
