"""Live Room measurements for deploy/live-check.sh baseline (fork).

Two modes, both reading or writing one JSON line per record:

  sample   run inside the API container: asks MediaMTX for its WebRTC
           sessions and prints one line with, per session, a short hash of
           its id, what it is (publish or read), what kind of path, which
           route its media takes, and its byte counters. No addresses,
           tokens or project ids are printed.
  analyze  reads the whole file (session lines and the host lines that
           live-check.sh writes) on stdin and prints a summary; `csv`
           prints every interval instead.

Where the media goes. MediaMTX's remoteAddr is where the *signalling*
came from: here that's Cloudflare's tunnel, Traefik and the live-http
forwarder, so it's a Docker address for everyone and says nothing about
the media. The route is taken from the ICE candidate pair MediaMTX
selected (remoteCandidate, "type/protocol/address/port"):

  relay     either end is a TURN relay: the media crosses the internet
            through Cloudflare
  local     a direct route to a private, loopback or link-local address
  internet  a direct route to a public address
  unknown   no selected pair reported (MediaMTX reads it from the
            connection's receivers, which a session that only sends may
            not have), or an address that can't be placed (mDNS names,
            carrier-grade NAT, reserved ranges). Never counted as local.

Byte counters MediaMTX doesn't report are "unavailable", never zero.

MediaMTX runs on the host's network, so Docker's NetIO for it is
meaningless; the NAS's own interface is recorded as context only (it
carries everything the NAS does).
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import statistics
import sys
import time
from typing import Iterable

ROUTES = ("local", "internet", "relay", "unknown")
_NOT_NEIGHBOURS = [
    ipaddress.ip_network(n)
    for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "198.18.0.0/15", "2001:db8::/32")
]


def _place(address: str) -> str:
    try:
        ip = ipaddress.ip_address(address.strip("[]"))
    except ValueError:
        return "unknown"  # an mDNS name or garbage
    if ip.is_loopback or ip.is_link_local:
        return "local"
    if ip.version == 4 and ip in ipaddress.ip_network("100.64.0.0/10"):
        return "unknown"  # carrier-grade NAT: could be either side
    if ip.is_global:
        return "internet"
    if any(ip.version == n.version and ip in n for n in _NOT_NEIGHBOURS):
        # Documentation and benchmarking ranges: private to Python, never
        # a real neighbour.
        return "unknown"
    if ip.is_private and not ip.is_multicast and not ip.is_unspecified:
        return "local"
    return "unknown"


def parse_candidate(label: str | None) -> tuple[str, str] | None:
    """(type, address) from MediaMTX's "type/protocol/address/port"."""
    if not label:
        return None
    parts = str(label).split("/")
    if len(parts) < 4:
        return None
    return parts[0].lower(), "/".join(parts[2:-1])


def route_of(session: dict) -> str:
    """Which route a session's media takes (see the module notes)."""
    remote = parse_candidate(session.get("remoteCandidate"))
    local = parse_candidate(session.get("localCandidate"))
    if (remote and remote[0] == "relay") or (local and local[0] == "relay"):
        return "relay"
    if not remote:
        return "unknown"  # remoteAddr is the signalling's, not the media's
    return _place(remote[1])


def _counter(v) -> int | None:
    if isinstance(v, bool) or v is None:
        return None
    try:
        n = int(v)
    except (TypeError, ValueError):
        return None
    return n if n >= 0 else None


def kind_of(path: str | None) -> str:
    """The kind of path, without the project id: program, program-lite,
    program-cell, cam, or other."""
    last = (path or "").rstrip("/").rsplit("/", 1)[-1]
    if last.startswith("program"):
        return last
    if last.startswith("cam"):
        return "cam"
    return "other"


def describe(items: Iterable[dict]) -> list[dict]:
    return [
        {
            "id": hashlib.sha256(str(s.get("id", "")).encode()).hexdigest()[:10],
            "dir": s.get("state") or "unknown",  # publish or read
            "kind": kind_of(s.get("path")),
            "route": route_of(s),
            "sent": _counter(s.get("bytesSent")),
            "recv": _counter(s.get("bytesReceived")),
        }
        for s in items
    ]


def sample() -> None:  # pragma: no cover - needs the running API
    t = time.time()
    try:
        import httpx

        from apps.api.config import settings
        from apps.api.routers.live import _mtx_auth

        r = httpx.get(
            f"{settings.live_api_url}/v3/webrtcsessions/list",
            params={"itemsPerPage": 1000},
            auth=_mtx_auth(),
            timeout=3,
        )
        r.raise_for_status()
        line = {"kind": "sessions", "t": t, "ok": True, "sessions": describe(r.json().get("items", []))}
    except Exception as e:  # the error's type only: messages can carry URLs
        line = {"kind": "sessions", "t": t, "ok": False, "error": type(e).__name__}
    print(json.dumps(line))


def _mbps(nbytes: float, seconds: float) -> float:
    return round(nbytes * 8 / seconds / 1e6, 3)


def _delta(now: int | None, before: int | None, joined: bool) -> tuple[int | None, bool]:
    """Bytes in the interval (None: unavailable), and whether the counter
    started again."""
    if now is None:
        return None, False
    if joined:
        return now, False
    if before is None:
        return None, False  # no earlier value to measure from
    if now < before:
        return now, True
    return now - before, False


def intervals(records: list[dict]) -> tuple[list[dict], dict]:
    """Per-interval session rates and what happened along the way."""
    rows: list[dict] = []
    ev = {"samples": 0, "failed": 0, "joined": 0, "left": 0, "resets": 0}
    prev: dict | None = None
    failed_since = 0
    for r in sorted((r for r in records if r.get("kind") == "sessions"), key=lambda r: r["t"]):
        ev["samples"] += 1
        if not r.get("ok"):
            ev["failed"] += 1
            failed_since += 1
            rows.append({"t": r["t"], "missing": True})
            continue
        cur = {s["id"]: s for s in r.get("sessions", [])}
        if prev is None:
            prev, failed_since = {"t": r["t"], "s": cur}, 0
            continue
        dt = r["t"] - prev["t"]
        if dt <= 0:
            continue
        up = {k: 0 for k in ROUTES}
        down = {k: 0 for k in ROUTES}
        counted = 0
        uncounted = 0
        for sid, s in cur.items():
            p = prev["s"].get(sid)
            joined = p is None
            ev["joined"] += joined
            ds, reset_s = _delta(s.get("sent"), p.get("sent") if p else None, joined)
            dr, reset_r = _delta(s.get("recv"), p.get("recv") if p else None, joined)
            ev["resets"] += reset_s or reset_r
            if ds is None or dr is None:
                uncounted += 1
                continue
            route = s.get("route") if s.get("route") in ROUTES else "unknown"
            # Seen from the NAS: sent is its upload, received its download.
            up[route] += ds
            down[route] += dr
            counted += 1
        ev["left"] += sum(1 for sid in prev["s"] if sid not in cur)
        # An empty room really moved nothing; a room whose sessions all lack
        # counters is unmeasured.
        measured = counted > 0 or not cur
        row = {
            "t": r["t"],
            "seconds": round(dt, 2),
            "spans_failed_samples": failed_since,
            "sessions": len(cur),
            "publishers": sum(1 for s in cur.values() if s["dir"] == "publish"),
            "readers": sum(1 for s in cur.values() if s["dir"] == "read"),
            "sessions_without_counters": uncounted,
        }
        for k in ROUTES:
            row[f"{k}_sessions"] = sum(1 for s in cur.values() if s.get("route", "unknown") == k)
            row[f"{k}_up_mbps"] = _mbps(up[k], dt) if measured else None
        if measured:
            row["total_up_mbps"] = _mbps(sum(up.values()), dt)
            row["total_down_mbps"] = _mbps(sum(down.values()), dt)
            # Internet upload: direct to public addresses plus through TURN.
            # What couldn't be placed might be either, so it's the upper bound.
            row["internet_up_mbps"] = _mbps(up["internet"] + up["relay"], dt)
            row["internet_up_max_mbps"] = _mbps(up["internet"] + up["relay"] + up["unknown"], dt)
        else:
            for k in ("total_up_mbps", "total_down_mbps", "internet_up_mbps", "internet_up_max_mbps"):
                row[k] = None
        rows.append(row)
        prev, failed_since = {"t": r["t"], "s": cur}, 0
    return rows, ev


def host_rates(records: list[dict]) -> list[dict]:
    """The NAS interface's rates between host samples (all NAS traffic)."""
    hosts = sorted((r for r in records if r.get("kind") == "host"), key=lambda r: r["up"])
    out = []
    for a, b in zip(hosts, hosts[1:]):
        dt = b["up"] - a["up"]
        row = {k: b.get(k) for k in ("mtx_cpu", "api_cpu", "load", "encoders")}
        tx, rx = (b.get("if_tx"), b.get("if_rx")), (a.get("if_tx"), a.get("if_rx"))
        if dt > 0 and None not in tx and None not in rx and tx[0] >= rx[0] and tx[1] >= rx[1]:
            row["nas_up_mbps"] = _mbps(tx[0] - rx[0], dt)
            row["nas_down_mbps"] = _mbps(tx[1] - rx[1], dt)
        else:
            row["nas_up_mbps"] = row["nas_down_mbps"] = None
        out.append(row)
    return out


def stats(values: list[float | None]) -> str:
    v = sorted(x for x in values if isinstance(x, (int, float)) and not isinstance(x, bool))
    missing = len(values) - len(v)
    if not v:
        return f"unavailable ({missing} without a measurement)"
    p95 = v[min(len(v) - 1, int(round(0.95 * (len(v) - 1))))]
    text = f"mean {statistics.fmean(v):.2f}, median {statistics.median(v):.2f}, p95 {p95:.2f}, max {v[-1]:.2f} (n={len(v)}"
    return text + (f", {missing} unavailable)" if missing else ")")


CSV_COLUMNS = (
    ["t", "seconds", "spans_failed_samples", "sessions", "publishers", "readers", "sessions_without_counters"]
    + ["total_up_mbps", "total_down_mbps", "internet_up_mbps", "internet_up_max_mbps"]
    + [f"{k}_up_mbps" for k in ROUTES]
    + [f"{k}_sessions" for k in ROUTES]
)


def report(lines: Iterable[str]) -> tuple[str, str]:
    records = []
    bad = 0
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except ValueError:
            bad += 1
    rows, ev = intervals(records)
    host = host_rates(records)
    csv = [",".join(CSV_COLUMNS + ["missing"])]
    for r in rows:
        csv.append(
            ",".join("" if r.get(c) is None else str(r.get(c)) for c in CSV_COLUMNS)
            + ","
            + ("yes" if r.get("missing") else "")
        )
    good = [r for r in rows if not r.get("missing")]

    def col(k: str) -> list:
        return [r.get(k) for r in good]

    out = [
        "Live Room baseline (Mbps; up = the NAS sending, down = the NAS receiving)",
        f"session samples: {ev['samples']}, failed: {ev['failed']}, intervals measured: {len(good)}",
        f"sessions joined: {ev['joined']}, left: {ev['left']} (bytes a session moved after its last sample aren't counted), counter resets: {ev['resets']}",
        f"sessions without byte counters (left out, not counted as zero): {sum(r.get('sessions_without_counters') or 0 for r in good)} session-intervals",
        "",
        "Live Room traffic, from MediaMTX's own session counters:",
        f"  all Live Room outbound (every route): {stats(col('total_up_mbps'))}",
        f"  all Live Room inbound: {stats(col('total_down_mbps'))}",
        f"  estimated internet outbound (direct to public addresses + through TURN): {stats(col('internet_up_mbps'))}",
        f"  internet outbound if every unplaced session was on the internet: {stats(col('internet_up_max_mbps'))}",
        "  outbound by route (from the selected ICE candidates, not the signalling address):",
    ]
    for k, label in (
        ("local", "home network, direct"),
        ("internet", "internet, direct"),
        ("relay", "internet, through TURN"),
        ("unknown", "route not reported or not placeable"),
    ):
        out.append(f"    {label}: {stats(col(f'{k}_up_mbps'))}; sessions {stats(col(f'{k}_sessions'))}")
    out.append(f"  sessions: {stats(col('sessions'))}")
    out += ["", "From the NAS (context; the interface carries all NAS traffic, not just the Live Room):"]
    out.append(f"  NAS interface up: {stats([h.get('nas_up_mbps') for h in host])}")
    out.append(f"  NAS interface down: {stats([h.get('nas_down_mbps') for h in host])}")
    out.append(f"  MediaMTX CPU %: {stats([h.get('mtx_cpu') for h in host])}")
    out.append(f"  API CPU %: {stats([h.get('api_cpu') for h in host])}")
    out.append(f"  load average: {stats([h.get('load') for h in host])}")
    out.append(f"  encoders running: {stats([h.get('encoders') for h in host])}")
    if bad:
        out.append(f"\n{bad} unreadable lines were skipped.")
    return "\n".join(out), "\n".join(csv) + "\n"


def analyze(lines: Iterable[str], csv_path: str | None = None) -> str:
    summary, csv = report(lines)
    if csv_path:
        with open(csv_path, "w") as f:
            f.write(csv)
    return summary


if __name__ == "__main__":  # pragma: no cover
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "sample":
        sample()
    elif mode == "analyze":
        print(report(sys.stdin)[0])
    elif mode == "csv":
        sys.stdout.write(report(sys.stdin)[1])
    else:
        sys.exit("usage: live_check_sessions.py sample | analyze | csv < records")
