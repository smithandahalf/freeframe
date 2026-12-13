"""Ready-made VFX shot previews (fork)."""
from types import SimpleNamespace
from unittest.mock import patch

from apps.api.services import vfx_previews as vp

ASSET = SimpleNamespace(project_id="p", id="a")
MF = SimpleNamespace(version_id="v", fps=24.0)


def test_clip_range_and_key_match_between_the_job_and_the_link():
    shot = {"start_t": 10.0 + 1 / 48, "end_t": 12.0, "handles": None}
    a, b, handles, fps = vp.shot_range(shot, {"handles": 8}, MF)
    assert handles == 8 and fps == 24.0
    assert a == round(10.0 + 1 / 48 - 1 / 48 - 8 / 24 - 0.5, 4)
    assert b == round(12.0 + 8 / 24 + 0.5, 4)
    assert vp.clip_key(ASSET, MF, a, b) == "processed/p/a/v/clips/0000009167_0003667.mp4"


def test_stale_keys_keep_wanted_clips_and_other_files():
    keep = {"processed/p/a/v/clips/1.mp4"}
    existing = ["processed/p/a/v/clips/1.mp4", "processed/p/a/v/clips/2.mp4",
                "processed/p/a/old/clips/3.mp4", "processed/p/a/v/frames/00000010.jpg"]
    assert vp.stale_keys(existing, keep) == ["processed/p/a/v/clips/2.mp4", "processed/p/a/old/clips/3.mp4"]


def test_request_does_nothing_until_confirmed():
    with patch.object(vp, "get_state", return_value={}), patch.object(vp, "set_state") as set_state:
        assert vp.request("a") == {}
        set_state.assert_not_called()


def test_request_after_confirm_queues_a_newer_job():
    store = {"confirmed": True, "gen": 3, "status": "ready", "total": 5, "done": 5}

    def set_state(_a, **c):
        store.update(c)
        return dict(store)

    with patch.object(vp, "get_state", side_effect=lambda _a: dict(store)), patch.object(vp, "set_state", side_effect=set_state), \
            patch("apps.api.tasks.vfx_preview_tasks.prepare_vfx_previews.apply_async") as go:
        vp.request("a")
    assert store["gen"] == 4 and store["status"] == "queued"
    assert go.call_args.kwargs["args"] == ["a", 4]


def test_turning_off_clears_counts_and_queues_cleanup():
    store = {"confirmed": True, "gen": 1, "status": "ready", "total": 5, "done": 5}

    def set_state(_a, **c):
        store.update(c)
        return dict(store)

    with patch.object(vp, "get_state", side_effect=lambda _a: dict(store)), patch.object(vp, "set_state", side_effect=set_state), \
            patch("apps.api.tasks.vfx_preview_tasks.prepare_vfx_previews.apply_async") as go:
        vp.request("a", confirm=False)
    assert store["confirmed"] is False and store["status"] == "off" and store["total"] == 0
    go.assert_called_once()


def test_auto_prepares_when_shared_and_synced():
    asset = SimpleNamespace(id="a", project_id="p")
    imp = SimpleNamespace(frame_offset=0)
    db = SimpleNamespace(query=lambda *_: SimpleNamespace(filter=lambda *_: SimpleNamespace(first=lambda: imp)))
    with patch.object(vp, "get_state", return_value={}), patch.object(vp, "shared_with_previews", return_value=True), \
            patch.object(vp, "request") as req:
        vp.auto(db, asset)
    req.assert_called_once_with("a", confirm=True)


def test_auto_waits_for_sync_and_respects_turn_off():
    asset = SimpleNamespace(id="a", project_id="p")
    unsynced = SimpleNamespace(query=lambda *_: SimpleNamespace(filter=lambda *_: SimpleNamespace(first=lambda: SimpleNamespace(frame_offset=None))))
    with patch.object(vp, "get_state", return_value={}), patch.object(vp, "shared_with_previews", return_value=True), \
            patch.object(vp, "request") as req:
        vp.auto(unsynced, asset)
    req.assert_not_called()
    with patch.object(vp, "get_state", return_value={"off_by_user": True}), patch.object(vp, "request") as req:
        vp.auto(unsynced, asset)
    req.assert_not_called()
