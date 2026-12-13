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

from ..models.view import AssetView, AssetViewSession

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
    device: Optional[str] = None,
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
        _sitting(db, row, position, now, device)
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
        db.flush()
        fresh = db.query(AssetView).filter(AssetView.version_id == version_id, AssetView.viewer_key == key).first()
        if isinstance(fresh, AssetView):
            _sitting(db, fresh, position, now, device)
        db.commit()
    except IntegrityError:
        # Two reports raced to make the row: the other one won, so update it.
        db.rollback()
        row = db.query(AssetView).filter(AssetView.version_id == version_id, AssetView.viewer_key == key).first()
        if row:
            update(row)
            _sitting(db, row, position, now, device)
            db.commit()


def watched_fraction(furthest: float, duration: Optional[float]) -> Optional[float]:
    if not duration or duration <= 0:
        return None
    return max(0.0, min(1.0, furthest / duration))


# ── sittings (fork) ──────────────────────────────────────────────────────────

#: Slack between "seconds of video moved" and "seconds of clock passed" before
#: a move counts as a jump rather than play (reports land a little late).
PLAY_SLACK_S = 4.0


def merge_ranges(ranges: list, a: float, b: float) -> list:
    """Add [a, b] to sorted, merged ranges (touching ones join)."""
    if b <= a:
        return ranges
    out = []
    placed = False
    for x, y in sorted([list(r) for r in ranges] + [[a, b]]):
        if out and x <= out[-1][1] + 0.5:
            out[-1][1] = max(out[-1][1], y)
        else:
            out.append([x, y])
        placed = True
    return [[round(x, 2), round(y, 2)] for x, y in out] if placed else ranges


def step(last_position: float, last_at: datetime, position: float, now: datetime) -> tuple[float, bool]:
    """(seconds played, jumped) between two reports: moving forward no faster
    than the clock is play; anything else is a jump."""
    elapsed = max(0.0, (now - last_at).total_seconds())
    delta = position - last_position
    if 0 <= delta <= elapsed + PLAY_SLACK_S:
        return delta, False
    return 0.0, abs(delta) > 1.0


def device_of(user_agent: Optional[str]) -> Optional[str]:
    """A short "Chrome on Mac" from a User-Agent."""
    ua = user_agent or ""
    if not ua:
        return None
    browser = ("Edge" if "Edg/" in ua else "Chrome" if "Chrome/" in ua and "Chromium" not in ua else
               "Firefox" if "Firefox/" in ua else "Safari" if "Safari/" in ua else "Browser")
    os_ = ("iPhone" if "iPhone" in ua else "iPad" if "iPad" in ua else "Android" if "Android" in ua else
           "Mac" if "Mac OS X" in ua else "Windows" if "Windows" in ua else "Linux" if "Linux" in ua else "")
    return f"{browser} on {os_}" if os_ else browser


def _sitting(db: Session, row: AssetView, position: float, now: datetime, device: Optional[str]) -> None:
    """Extend this person's latest sitting with a report, or start one."""
    try:
        cur = (db.query(AssetViewSession).filter(AssetViewSession.view_id == row.id)
               .order_by(AssetViewSession.last_at.desc()).first())
        if not isinstance(cur, AssetViewSession):
            cur = None
        last = cur.last_at if cur else None
        if last is not None and last.tzinfo is None:
            last = last.replace(tzinfo=timezone.utc)
        if cur is None or last is None or now - last > NEW_SESSION_AFTER:
            db.add(AssetViewSession(view_id=row.id, started_at=now, last_at=now, start_position=position,
                                    last_position=position, played_seconds=0.0, ranges=[], seeks=0, reports=1,
                                    device=(device or None) and device[:120]))
            return
        played, jumped = step(cur.last_position or 0.0, last, position, now)
        if played > 0:
            cur.ranges = merge_ranges(list(cur.ranges or []), cur.last_position or 0.0, position)
            cur.played_seconds = (cur.played_seconds or 0.0) + played
        if jumped:
            cur.seeks = (cur.seeks or 0) + 1
        cur.last_position = position
        cur.last_at = now
        cur.reports = (cur.reports or 0) + 1
        if device and not cur.device:
            cur.device = device[:120]
    except Exception:  # noqa: BLE001 - history is extra; "Seen by" still records
        pass
