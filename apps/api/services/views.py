"""Recording "Seen by": who watched an asset version, and how far.

The player reports where it is every few seconds while playing and when it
pauses; each report moves the person's furthest point forward, never back.
A report after a long gap counts as a new sitting.
"""
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models.view import AssetView

# A gap this long between reports starts a new sitting.
NEW_SESSION_AFTER = timedelta(minutes=30)
# What a browser may call itself on a share link: the id it keeps locally.
BROWSER_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def viewer_key(
    user_id: Optional[uuid.UUID] = None,
    guest_email: Optional[str] = None,
    browser_id: Optional[str] = None,
) -> Optional[str]:
    """One key per person: the account, else the email given on the link, else
    the browser's own id. None when there is nothing to tell people apart by."""
    if user_id:
        return f"u:{user_id}"
    email = (guest_email or "").strip().lower()
    if email and "@" in email and len(email) <= 255:
        return f"g:{email}"
    if browser_id and BROWSER_ID.match(browser_id):
        return f"a:{browser_id}"
    return None


def _clean(position: float, duration: Optional[float]) -> tuple[float, Optional[float]]:
    duration = duration if duration and duration > 0 else None
    position = max(0.0, float(position or 0))
    if duration is not None:
        position = min(position, duration)
    return position, duration


def record_view(
    db: Session,
    version_id: uuid.UUID,
    key: str,
    *,
    position: float,
    duration: Optional[float],
    user_id: Optional[uuid.UUID] = None,
    name: Optional[str] = None,
    email: Optional[str] = None,
    via_share: bool = False,
) -> None:
    position, duration = _clean(position, duration)
    now = datetime.now(timezone.utc)

    def update(row: AssetView) -> None:
        last = row.last_seen_at
        if last is not None and last.tzinfo is None:
            last = last.replace(tzinfo=timezone.utc)
        if last is not None and now - last > NEW_SESSION_AFTER:
            row.sessions = (row.sessions or 1) + 1
        row.furthest_seconds = max(row.furthest_seconds or 0.0, position)
        if duration is not None:
            row.duration_seconds = duration
        if name:
            row.viewer_name = name[:255]
        if email:
            row.viewer_email = email[:255]
        if user_id:
            row.user_id = user_id
        row.last_seen_at = now

    row = db.query(AssetView).filter(AssetView.version_id == version_id, AssetView.viewer_key == key).first()
    if row:
        update(row)
        db.commit()
        return
    db.add(AssetView(
        version_id=version_id,
        viewer_key=key,
        user_id=user_id,
        viewer_name=(name or None) and name[:255],
        viewer_email=(email or None) and email[:255],
        via_share=via_share,
        furthest_seconds=position,
        duration_seconds=duration,
        sessions=1,
        first_seen_at=now,
        last_seen_at=now,
    ))
    try:
        db.commit()
    except IntegrityError:
        # Two reports raced to make the row: the other one won, so update it.
        db.rollback()
        row = db.query(AssetView).filter(AssetView.version_id == version_id, AssetView.viewer_key == key).first()
        if row:
            update(row)
            db.commit()


def watched_fraction(furthest: float, duration: Optional[float]) -> Optional[float]:
    if not duration or duration <= 0:
        return None
    return max(0.0, min(1.0, furthest / duration))
