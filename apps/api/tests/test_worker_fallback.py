"""Mac Studio fallback: absent Macs and failing Macs hand media to the NAS, once."""
import time
from unittest.mock import MagicMock, patch

from apps.api.services import worker_fallback as wf


class FakeRedis(dict):
    def get(self, k):
        return super().get(k)

    def set(self, k, v, ex=None):
        self[k] = v

    def delete(self, k):
        self.pop(k, None)


def test_only_mac_jobs_fall_back_and_only_once():
    r = FakeRedis({"transcode_queue:v1": "transcoding_b", "transcode_queue:v2": "transcoding"})
    with patch.object(wf, "_redis", return_value=r):
        assert wf.can_fall_back("v1")
        assert not wf.can_fall_back("v2")  # already on the NAS
        with patch("apps.api.tasks.celery_app.dispatch_transcode", return_value="t2") as dispatch:
            assert wf.fall_back("a1", "v1", "Mac Studio was offline for 6 min") == "t2"
        dispatch.assert_called_once_with("a1", "v1", queue="transcoding")
        assert r["transcode_fellback:v1"].startswith("Mac Studio was offline")
        assert not wf.can_fall_back("v1")


def test_unclaimed_time_counts_from_dispatch_until_a_worker_starts():
    now = time.time()
    r = FakeRedis({"transcode_dispatched_at:v1": str(now - 400)})
    with patch.object(wf, "_redis", return_value=r):
        assert 399 < wf.unclaimed_for("v1", now=now) < 401
        wf.mark_started("v1", "mac@studio")
        assert wf.unclaimed_for("v1", now=now) is None
        assert wf.unclaimed_for("never-sent", now=now) is None


def test_worker_status_reads_queues_from_a_ping_and_caches_it():
    r = FakeRedis()
    inspect = MagicMock()
    inspect.active_queues.return_value = {
        "mac@studio": [{"name": "transcoding_b"}],
        "celery@nas": [{"name": "transcoding"}, {"name": "maintenance"}],
    }
    app = MagicMock()
    app.control.inspect.return_value = inspect
    with patch.object(wf, "_redis", return_value=r), patch("apps.api.tasks.celery_app.celery_app", app):
        st = wf.worker_status()
        assert st["transcoding_b"] == {"online": True, "workers": ["mac@studio"]}
        assert st["transcoding"]["online"] is True
        inspect.active_queues.return_value = {}
        assert wf.worker_status()["transcoding_b"]["online"] is True  # cached
        assert wf.worker_status(force=True)["transcoding_b"]["online"] is False


def test_a_ping_nobody_answers_means_offline():
    app = MagicMock()
    app.control.inspect.return_value.active_queues.return_value = None
    with patch.object(wf, "_redis", return_value=FakeRedis()), patch("apps.api.tasks.celery_app.celery_app", app):
        st = wf.worker_status(force=True)
    assert st["transcoding_b"]["online"] is False and st["transcoding"]["online"] is False
