from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException

from apps.api.models.tracker_link import TrackerChange
from apps.api.models.editorial import MusicSource, VfxShotInfo
from apps.api.routers.tracker_links import _restorable, list_changes, undo_change


def entry(project, **values):
    data = dict(project_id=project.id, area="vfx", field="status", target="A", old="Temp",
                new="Final", who="Artist", created_at=datetime.now(timezone.utc)-timedelta(days=1))
    return TrackerChange(**{**data, **values})


@pytest.mark.parametrize("area", ["vfx", "music"])
def test_undo_logs_an_inverse_and_rechecks_access(live_db, seed, area):
    owner, viewer = seed.user(), seed.user()
    project = seed.project(owner)
    seed.member(project, viewer)
    if area == "music":
        row = MusicSource(project_id=project.id, source_name="A", title="Final")
        event = entry(project, area=area, field="title")
    else:
        row = VfxShotInfo(project_id=project.id, shot_id="A", status="Final")
        event = entry(project)
    live_db.add_all([row, event])
    live_db.flush()
    assert not list_changes(project.id, db=live_db, current_user=viewer)[0]["can_restore"]
    for pid, user, status in [(project.id, viewer, 403), (seed.project(owner).id, owner, 404)]:
        with pytest.raises(HTTPException) as err:
            undo_change(pid, event.id, live_db, user)
        assert err.value.status_code == status
    undo_change(project.id, event.id, live_db, owner)
    assert getattr(row, event.field) == "Temp"
    log = list_changes(project.id, db=live_db, current_user=owner)
    assert [c["can_restore"] for c in log] == [True, False]
    assert (log[0]["old"], log[0]["new"]) == ("Final", "Temp")
    setattr(row, event.field, "Final")
    live_db.flush()
    with pytest.raises(HTTPException) as err:
        undo_change(project.id, event.id, live_db, owner)
    assert err.value.status_code == 409


def test_stale_or_incomplete_history_is_read_only(live_db, seed):
    owner = seed.user()
    project = seed.project(owner)
    for patch in [dict(area="titles"), dict(old="x"*5000), dict(field="hidden"),
                  dict(area="music", field="notes (1)"), dict(field="project_id")]:
        assert not _restorable(entry(project, **patch))
    row = VfxShotInfo(project_id=project.id, shot_id="A", status="Newer")
    event = entry(project)
    live_db.add_all([row, event])
    live_db.flush()
    with pytest.raises(HTTPException) as err:
        undo_change(project.id, event.id, live_db, owner)
    assert err.value.status_code == 409
    assert row.status == "Newer"
