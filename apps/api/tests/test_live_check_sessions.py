"""deploy/live_check_sessions.py (fork): the baseline's per-session rates
and which route each session's media takes."""

import importlib.util
import json
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "live_check_sessions", Path(__file__).resolve().parents[3] / "deploy" / "live_check_sessions.py"
)
lcs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(lcs)

# Signalling reaches MediaMTX through Cloudflare, Traefik and the live-http
# forwarder, so remoteAddr is a Docker address for everyone.
PROXY = "172.18.0.7:41000"


def sess(id_, sent, recv=0, remote="host/udp/8.8.4.4/50000", local="host/udp/192.168.1.10/8189", **kw):
    s = {
        "id": id_,
        "bytesSent": sent,
        "bytesReceived": recv,
        "remoteAddr": PROXY,
        "remoteCandidate": remote,
        "localCandidate": local,
        "state": "read",
        "path": "live-media/p/abc/program",
    }
    s.update(kw)
    return s


def ok(t, *items):
    return {"kind": "sessions", "t": t, "ok": True, "sessions": lcs.describe(items)}


# Routes -----------------------------------------------------------------


def test_proxied_signalling_alone_is_unknown_not_local():
    # No selected candidate pair: only the signalling address, a private
    # Docker one, which says nothing about the media.
    assert lcs.route_of({"remoteAddr": PROXY}) == "unknown"
    assert lcs.route_of({"remoteAddr": PROXY, "remoteCandidate": "", "localCandidate": ""}) == "unknown"


def test_direct_local_connection():
    assert lcs.route_of(sess("a", 0, remote="host/udp/192.168.1.44/61234")) == "local"
    assert lcs.route_of(sess("a", 0, remote="prflx/udp/10.0.0.8/5000")) == "local"
    assert lcs.route_of(sess("a", 0, remote="host/udp/fe80::1/5000")) == "local"


def test_direct_remote_connection_despite_a_private_signalling_address():
    assert lcs.route_of(sess("a", 0, remote="srflx/udp/8.8.4.4/50000")) == "internet"
    assert lcs.route_of(sess("a", 0, remote="host/udp/2606:4700::1111/50000")) == "internet"


def test_relay_connections_either_side():
    assert lcs.route_of(sess("a", 0, remote="relay/udp/141.101.90.1/3478")) == "relay"
    assert lcs.route_of(sess("a", 0, remote="host/udp/192.168.1.44/1", local="relay/udp/1.2.3.4/3478")) == "relay"


def test_ambiguous_addresses_are_unknown():
    for remote in (
        "host/udp/3f2a-11.local/5000",  # mDNS name
        "srflx/udp/100.72.1.2/5000",  # carrier-grade NAT
        "host/udp/203.0.113.9/5000",  # documentation range
        "garbage",
    ):
        assert lcs.route_of(sess("a", 0, remote=remote)) == "unknown", remote


def test_nothing_identifying_is_kept():
    d = lcs.describe([sess("secret-id", 10, path="live-media/p/1234/cam-xyz")])[0]
    text = json.dumps(d)
    for s in ("8.8.4.4", "172.18", "192.168", "secret-id", "1234"):
        assert s not in text
    assert d["kind"] == "cam" and d["route"] == "internet"


# Counters ---------------------------------------------------------------


def test_absent_counters_are_unavailable_not_zero():
    d = lcs.describe([{"id": "a", "remoteCandidate": "host/udp/8.8.4.4/1"}])[0]
    assert d["sent"] is None and d["recv"] is None
    rows, _ = lcs.intervals([ok(0, {"id": "a"}), ok(10, {"id": "a"})])
    r = rows[0]
    assert r["sessions_without_counters"] == 1
    assert r["total_up_mbps"] is None and r["internet_up_mbps"] is None
    assert "unavailable" in lcs.stats([r["total_up_mbps"]])


def test_one_session_without_counters_is_left_out_and_counted():
    rows, _ = lcs.intervals(
        [
            ok(0, sess("a", 0), {"id": "b", "state": "read"}),
            ok(10, sess("a", 1_250_000), {"id": "b", "state": "read"}),
        ]
    )
    assert rows[0]["total_up_mbps"] == 1.0 and rows[0]["sessions_without_counters"] == 1


def test_an_empty_room_moved_nothing():
    rows, _ = lcs.intervals([ok(0), ok(10)])
    assert rows[0]["total_up_mbps"] == 0


# Rates ------------------------------------------------------------------


def test_rates_use_the_actual_time_between_samples():
    rows, _ = lcs.intervals([ok(0, sess("a", 0)), ok(8, sess("a", 1_000_000))])
    assert rows[0]["seconds"] == 8 and rows[0]["total_up_mbps"] == 1.0


def test_total_and_internet_outbound_are_reported_separately():
    local, remote = "host/udp/192.168.1.44/1", "srflx/udp/8.8.4.4/1"
    relay, unknown = "relay/udp/141.101.90.1/3478", ""
    rows, _ = lcs.intervals(
        [
            ok(0, sess("l", 0, remote=local), sess("r", 0, remote=remote), sess("t", 0, remote=relay), sess("u", 0, remote=unknown)),
            ok(
                10,
                sess("l", 1_250_000, remote=local),  # 1 Mbps on the LAN
                sess("r", 2_500_000, remote=remote),  # 2 direct to the internet
                sess("t", 3_750_000, remote=relay),  # 3 through TURN
                sess("u", 5_000_000, remote=unknown),  # 4 that can't be placed
            ),
        ]
    )
    r = rows[0]
    assert r["total_up_mbps"] == 10.0
    assert r["internet_up_mbps"] == 5.0  # direct + TURN
    assert r["internet_up_max_mbps"] == 9.0  # + the unplaced
    assert (r["local_up_mbps"], r["internet_up_mbps"], r["relay_up_mbps"], r["unknown_up_mbps"]) == (1.0, 5.0, 3.0, 4.0)
    assert r["local_sessions"] == r["relay_sessions"] == r["unknown_sessions"] == 1


def test_joining_leaving_and_resets():
    rows, ev = lcs.intervals(
        [
            ok(0, sess("a", 1000), sess("b", 500)),
            ok(10, sess("a", 500), sess("c", 250_000)),  # a restarted, b left, c joined
        ]
    )
    assert ev == {"samples": 2, "failed": 0, "joined": 1, "left": 1, "resets": 1}
    assert rows[0]["total_up_mbps"] == round((500 + 250_000) * 8 / 10 / 1e6, 3)


def test_failed_samples_are_missing_not_zero_and_the_gap_is_spanned():
    recs = [
        ok(0, sess("a", 0)),
        {"kind": "sessions", "t": 10, "ok": False, "error": "ConnectError"},
        ok(20, sess("a", 2_500_000)),
    ]
    rows, ev = lcs.intervals(recs)
    assert rows[0] == {"t": 10, "missing": True}
    assert rows[1]["seconds"] == 20 and rows[1]["spans_failed_samples"] == 1
    assert rows[1]["total_up_mbps"] == 1.0
    assert ev["failed"] == 1


def test_summary_says_what_is_missing(tmp_path):
    lines = [
        json.dumps({"kind": "sessions", "t": 0, "ok": False, "error": "ConnectError"}),
        json.dumps({"kind": "host", "up": 1, "mtx_cpu": None, "if_tx": None, "if_rx": None}),
        json.dumps({"kind": "host", "up": 11, "mtx_cpu": 3.5, "if_tx": None, "if_rx": None}),
        "garbage",
    ]
    text = lcs.analyze(lines, str(tmp_path / "x.csv"))
    assert "all Live Room outbound (every route): unavailable" in text
    assert "NAS interface up: unavailable (1 without a measurement)" in text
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
