"""Review copies with burn-ins: timing of notes, the filter chain, the API."""
import json
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.tasks import review_copy_tasks as rc


def test_notes_never_stack_and_stay_long_enough():
    w = rc.note_windows([(10.0, None, "b"), (2.0, None, "a"), (11.0, 20.0, "c")], duration=15.0)
    assert w == [(2.0, 6.0, "a"), (10.0, 11.0, "b"), (11.0, 15.0, "c")]


def test_filters_put_text_in_files(tmp_path):
    vf = rc.build_filters(
        tmp=str(tmp_path), fps=23.976, start_tc="01:00:00:00", title="Cut: v5, final's",
        watermark="CONFIDENTIAL", notes=[(1.0, 5.0, "Dana: trim, here")],
    )
    joined = ",".join(vf)
    assert "timecode='01\\:00\\:00\\:00'" in joined and "timecode_rate=23.976" in joined
    assert "Cut:" not in joined  # the title went to a file
    assert (tmp_path / "title.txt").read_text() == "Cut: v5, final's"
    assert (tmp_path / "note0.txt").read_text() == "Dana: trim, here"
    assert "between(t\\,1.0\\,5.0)" in joined
    assert vf[0].startswith("scale=") and vf[-1].startswith("pad=")


def test_wrap_caps_lines():
    assert rc._wrap("word " * 100, width=20, lines=2).count("\n") == 1


class _R:
    def __init__(self):
        self.d = {}

    def get(self, k):
        return self.d.get(k)

    def set(self, k, v, ex=None):
        self.d[k] = v


def test_start_queues_a_job_and_only_its_owner_can_read_it():
    from apps.api.models.asset import AssetType
    from apps.api.routers import review_copy as api

    aid, vid = uuid.uuid4(), uuid.uuid4()
    asset = SimpleNamespace(id=aid, project_id=uuid.uuid4(), asset_type=AssetType.video)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.side_effect = [asset, SimpleNamespace(id=vid), SimpleNamespace(fps=24)]
    user = SimpleNamespace(id=uuid.uuid4())
    r = _R()
    with patch.object(api, "require_asset_access"), \
         patch("apps.api.services.redis_service.get_redis", return_value=r), \
         patch("apps.api.services.worker_fallback.worker_status", return_value={"transcoding_b": {"online": True}}), \
         patch.object(rc.render_review_copy, "apply_async") as delay:
        out = api.start_review_copy(aid, vid, api.ReviewCopyRequest(watermark="CLIENT"), db=db, current_user=user)
    job = out["job_id"]
    args = delay.call_args.kwargs["args"]
    assert args[0] == job and args[1] == str(vid) and args[2]["watermark"] == "CLIENT"
    assert delay.call_args.kwargs["queue"] == "transcoding_b" and out["worker"] == "Mac Studio"

    r.d[rc.job_key(job)] = json.dumps({"status": "ready", "user_id": str(user.id), "key": "k", "filename": "x.mp4"})
    with patch("apps.api.services.redis_service.get_redis", return_value=r), \
         patch("apps.api.services.s3_service.generate_presigned_get_url", return_value="https://u"):
        assert api.review_copy_status(job, current_user=user)["url"] == "https://u"
        with pytest.raises(HTTPException):
            api.review_copy_status(job, current_user=SimpleNamespace(id=uuid.uuid4()))


def test_watermark_and_title_lines():
    assert rc.watermark_text({"watermark_name": " Pat  Lee ", "watermark_company": "Acme VFX", "watermark_date": True}, "Dec 10, 2026") == "Pat Lee\nAcme VFX\nDec 10, 2026"
    assert rc.watermark_text({"watermark_date": True}, "Dec 10, 2026") is None
    assert rc.title_text({"show_project": True}, "Cut.mov", 5, "DDD", "x") == "Cut.mov  ·  v5  ·  DDD"
    assert rc._filename("Cut.mov", 5, {"watermark_name": "Pat Lee"}) == "Cut_v5_for_Pat_Lee.mp4"


def test_tiled_watermark_and_corners(tmp_path):
    vf = rc.build_filters(
        tmp=str(tmp_path), fps=24, start_tc="01:00:00:00", title="Cut", watermark="Pat Lee",
        notes=[], timecode_corner="top_left", title_corner="top_left", watermark_position="tiled",
    )
    joined = ",".join(vf)
    assert joined.count("watermark.txt") == 5
    # The title moved off the timecode's corner.
    title = next(f for f in vf if "title.txt" in f)
    assert "x=w-tw-24" in title


def test_an_unclaimed_mac_job_goes_to_the_nas():
    import time as _t
    from apps.api.routers import review_copy as api

    r = _R()
    user = SimpleNamespace(id=uuid.uuid4())
    r.d[rc.job_key("j")] = json.dumps({
        "status": "queued", "user_id": str(user.id), "queue": "transcoding_b",
        "queued_at": _t.time() - 200, "version_id": "v", "options": {},
    })
    with patch("apps.api.services.redis_service.get_redis", return_value=r), \
         patch.object(rc.render_review_copy, "apply_async") as send:
        out = api.review_copy_status("j", current_user=user)
    assert send.call_args.kwargs["queue"] == "transcoding" and out["worker"] == "NAS"
