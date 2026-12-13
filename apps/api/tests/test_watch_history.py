"""Watch history (fork): sittings, play vs jumps, played ranges, devices."""
from datetime import datetime, timedelta, timezone

from apps.api.services.views import device_of, merge_ranges, step

T0 = datetime(2026, 12, 12, 21, 0, tzinfo=timezone.utc)


def test_play_counts_and_jumps_do_not():
    assert step(10.0, T0, 25.0, T0 + timedelta(seconds=15)) == (15.0, False)
    # Paused a minute, then played on a little: still play.
    assert step(25.0, T0, 30.0, T0 + timedelta(seconds=70)) == (5.0, False)
    # Moved further than the clock allows: a jump forward.
    assert step(30.0, T0, 300.0, T0 + timedelta(seconds=15)) == (0.0, True)
    # Back: a jump.
    assert step(300.0, T0, 40.0, T0 + timedelta(seconds=15)) == (0.0, True)


def test_ranges_merge():
    r = merge_ranges([], 0, 15)
    r = merge_ranges(r, 15, 30)
    r = merge_ranges(r, 100, 120)
    r = merge_ranges(r, 20, 40)
    assert r == [[0, 40], [100, 120]]


def test_device_names():
    mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    chrome_win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1"
    assert device_of(mac) == "Safari on Mac"
    assert device_of(chrome_win) == "Chrome on Windows"
    assert device_of(iphone) == "Safari on iPhone"
    assert device_of(None) is None
