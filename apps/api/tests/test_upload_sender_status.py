"""Remote upload status (fork): what other windows are told about a transfer
running somewhere else, concluded only from what the sender reported."""
from apps.api.routers.upload_activity import STALLED_AFTER, sender_status

NOW = 10_000.0


def report(**kw):
    base = {"at": NOW - 2, "state": "sending", "progress_at": NOW - 3, "bytes_sent": 400, "bytes_total": 1000,
            "speed": 100.0, "asleep": False}
    base.update(kw)
    return base


def test_sending_with_bytes_and_time_left():
    s = sender_status(report(), NOW)
    assert s["condition"] == "sending"
    assert s["bytes_sent"] == 400 and s["eta_s"] == 6
    assert s["last_progress_at"] == NOW - 3


def test_finalizing_waiting_and_retrying_say_so():
    assert sender_status(report(state="finalizing"), NOW)["condition"] == "finalizing"
    assert sender_status(report(state="waiting"), NOW)["condition"] == "waiting"
    assert sender_status(report(state="retrying"), NOW)["condition"] == "retrying"
    assert sender_status(report(state="finalizing"), NOW)["eta_s"] is None


def test_reports_arriving_but_nothing_moving():
    s = sender_status(report(progress_at=NOW - 120), NOW)
    assert s["condition"] == "not_moving"


def test_silence_is_only_called_sleep_when_the_sender_said_so():
    gone = NOW - STALLED_AFTER - 5
    assert sender_status(report(at=gone), NOW)["condition"] == "no_reports"
    assert sender_status(report(at=gone, asleep=True), NOW)["condition"] == "sender_asleep"
    # Said asleep, but reports since: it's back.
    assert sender_status(report(asleep=True, state="sending"), NOW)["condition"] == "sending"


def test_an_older_window_reporting_only_percent_still_reads():
    s = sender_status({"at": NOW - 1, "percent": 40, "speed": 5.0, "bytes_total": 100}, NOW)
    assert s["condition"] == "sending" and s["eta_s"] is None and s["state"] is None
