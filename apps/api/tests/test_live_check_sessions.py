"""deploy/live_check_sessions.py (fork): the baseline's per-session rates."""

import importlib.util
import json
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "live_check_sessions", Path(__file__).resolve().parents[3] / "deploy" / "live_check_sessions.py"
)
lcs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lcs)


def sess(id_, sent, recv=0, addr="8.8.4.4:4000", state="read", path="live-media/p/abc/program"):
    return {"id": id_, "bytesSent": sent, "bytesReceived": recv, "remoteAddr": addr, "state": state, "path": path}


def ok(t, *items):
    return {"kind": "sessions", "t": t, "ok": True, "sessions": lcs.describe(items)}


def test_addresses_are_classified_and_never_kept():
    assert lcs.net_of("192.168.1.20:5000") == "local"
    assert lcs.net_of("[fe80::1]:5000") == "local"
    assert lcs.net_of("[2001:db8::1]:5000") in ("local", "remote")  # documentation range
    assert lcs.net_of("8.8.8.8:3478") == "remote"
    assert lcs.net_of("") == "unknown"
    assert lcs.net_of("nonsense") == "unknown"
    d = lcs.describe([sess("secret-id", 10, path="live-media/p/1234/cam-xyz")])[0]
    text = json.dumps(d)
    assert "8.8.4.4" not in text and "secret-id" not in text and "1234" not in text
    assert d["kind"] == "cam" and d["net"] == "remote"


def test_rates_use_the_actual_time_between_samples():
    rows, ev = lcs.intervals([ok(0, sess("a", 0)), ok(8, sess("a", 1_000_000))])
    assert rows[0]["seconds"] == 8
    assert rows[0]["remote_up_mbps"] == 1.0  # 8 Mbit over 8 s


def test_joining_leaving_and_resets():
    rows, ev = lcs.intervals(
        [
            ok(0, sess("a", 1000), sess("b", 500)),
            ok(10, sess("a", 500), sess("c", 250_000)),  # a restarted, b left, c joined
        ]
    )
    assert ev == {"samples": 2, "failed": 0, "joined": 1, "left": 1, "resets": 1}
    assert rows[0]["remote_up_mbps"] == round((500 + 250_000) * 8 / 10 / 1e6, 3)


def test_failed_samples_are_missing_not_zero_and_the_gap_is_spanned():
    recs = [
        ok(0, sess("a", 0)),
        {"kind": "sessions", "t": 10, "ok": False, "error": "ConnectError"},
        ok(20, sess("a", 2_500_000)),
    ]
    rows, ev = lcs.intervals(recs)
    assert rows[0] == {"t": 10, "missing": True}
    assert rows[1]["seconds"] == 20 and rows[1]["spans_failed_samples"] == 1
    assert rows[1]["remote_up_mbps"] == 1.0
    assert ev["failed"] == 1


def test_local_and_remote_are_kept_apart():
    rows, _ = lcs.intervals(
        [
            ok(0, sess("a", 0, addr="10.0.0.4:1"), sess("b", 0, recv=0, state="publish")),
            ok(10, sess("a", 1_250_000, addr="10.0.0.4:1"), sess("b", 0, recv=2_500_000, state="publish")),
        ]
    )
    r = rows[0]
    assert r["local_up_mbps"] == 1.0 and r["remote_up_mbps"] == 0
    assert r["remote_down_mbps"] == 2.0 and r["publishers"] == 1 and r["readers"] == 1


def test_summary_says_what_is_missing(tmp_path):
    lines = [
        json.dumps({"kind": "sessions", "t": 0, "ok": False, "error": "ConnectError"}),
        json.dumps({"kind": "host", "up": 1, "mtx_cpu": None, "if_tx": None, "if_rx": None}),
        json.dumps({"kind": "host", "up": 11, "mtx_cpu": 3.5, "if_tx": None, "if_rx": None}),
        "garbage",
    ]
    text = lcs.analyze(lines, str(tmp_path / "x.csv"))
    assert "no measurements" in text
    assert "NAS interface up: no measurements (1 missing)" in text
    assert "1 unreadable lines" in text
    assert (tmp_path / "x.csv").read_text().splitlines()[1].endswith(",yes")


def test_nas_interface_rates_and_counter_wrap():
    host = [
        {"kind": "host", "up": 0, "if_tx": 0, "if_rx": 0},
        {"kind": "host", "up": 10, "if_tx": 12_500_000, "if_rx": 1_250_000},
        {"kind": "host", "up": 20, "if_tx": 5, "if_rx": 5},  # went back: not a rate
    ]
    rates = lcs.host_rates(host)
    assert rates[0]["nas_up_mbps"] == 10.0 and rates[0]["nas_down_mbps"] == 1.0
    assert rates[1]["nas_up_mbps"] is None
