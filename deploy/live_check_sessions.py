"""Live Room measurements for deploy/live-check.sh baseline (fork).

Two modes, both reading or writing one JSON line per record:

  sample   run inside the API container: asks MediaMTX for its WebRTC
           sessions and prints one line with, per session, a short hash of
           its id, what it is (publish or read), what kind of path, whether
           the far end is on the local network or not, and its byte
           counters. No addresses, tokens or project ids are printed.
  analyze  reads the whole file (session lines and the host lines that
           live-check.sh writes) on stdin and writes per-interval rates
           (CSV) to the file named in its first argument and a summary to
           stdout.

MediaMTX runs on the host's network, so Docker's NetIO for it is
meaningless: rates here come from MediaMTX's own per-session counters,
differenced between samples over the actual time between them, and (as
context) from the NAS's own network interface, which carries everything
the NAS does, not just the Live Room.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import statistics
import sys
import time
from typing import Iterable


def net_of(remote_addr: str | None) -> str:
    """local (private, loopback, link-local), remote, or unknown."""
    if not remote_addr:
        return "unknown"
    host = remote_addr.strip()
    if host.startswith("["):
        host = host[1:].split("]", 1)[0]
    elif host.count(":") == 1:
        host = host.rsplit(":", 1)[0]
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return "unknown"
    if ip.is_loopback or ip.is_link_local or ip.is_private:
        return "local"
    return "remote"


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
    out = []
    for s in items:
        out.append(
            {
                "id": hashlib.sha256(str(s.get("id", "")).encode()).hexdigest()[:10],
                "dir": s.get("state") or "unknown",  # publish or read
                "kind": kind_of(s.get("path")),
                "net": net_of(s.get("remoteAddr")),
                "relay": "relay" in str(s.get("remoteCandidate") or "").lower(),
                "sent": int(s.get("bytesSent") or 0),
                "recv": int(s.get("bytesReceived") or 0),
            }
        )
    return out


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
    return nbytes * 8 / seconds / 1e6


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
        tot = {f"{net}_{d}": 0 for net in ("remote", "local", "unknown") for d in ("up", "down")}
        for sid, s in cur.items():
            p = prev["s"].get(sid)
            if p is None:
                ev["joined"] += 1
                ds, dr = s["sent"], s["recv"]
            else:
                ds, dr = s["sent"] - p["sent"], s["recv"] - p["recv"]
                if ds < 0 or dr < 0:  # counters started again: count from zero
                    ev["resets"] += 1
                    ds = s["sent"] if ds < 0 else ds
                    dr = s["recv"] if dr < 0 else dr
            # Seen from the NAS: sent is its upload, received its download.
            tot[f"{s['net']}_up"] += ds
            tot[f"{s['net']}_down"] += dr
        ev["left"] += sum(1 for sid in prev["s"] if sid not in cur)
        row = {
            "t": r["t"],
            "seconds": round(dt, 2),
            "spans_failed_samples": failed_since,
            "sessions": len(cur),
            "publishers": sum(1 for s in cur.values() if s["dir"] == "publish"),
            "readers": sum(1 for s in cur.values() if s["dir"] == "read"),
            "relayed": sum(1 for s in cur.values() if s["relay"]),
        }
        for k, v in tot.items():
            row[f"{k}_mbps"] = round(_mbps(v, dt), 3)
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
            row["nas_up_mbps"] = round(_mbps(tx[0] - rx[0], dt), 3)
            row["nas_down_mbps"] = round(_mbps(tx[1] - rx[1], dt), 3)
        else:
            row["nas_up_mbps"] = row["nas_down_mbps"] = None
        out.append(row)
    return out


def stats(values: list[float | None]) -> str:
    v = sorted(x for x in values if isinstance(x, (int, float)))
    missing = sum(1 for x in values if not isinstance(x, (int, float)))
    if not v:
        return f"no measurements ({missing} missing)"
    p95 = v[min(len(v) - 1, int(round(0.95 * (len(v) - 1))))]
    text = f"mean {statistics.fmean(v):.2f}, median {statistics.median(v):.2f}, p95 {p95:.2f}, max {v[-1]:.2f} (n={len(v)}"
    return text + (f", {missing} missing)" if missing else ")")


def analyze(lines: Iterable[str], csv_path: str | None = None) -> str:
    summary, csv = report(lines)
    if csv_path:
        with open(csv_path, "w") as f:
            f.write(csv)
    return summary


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
    cols = ["t", "seconds", "spans_failed_samples", "sessions", "publishers", "readers", "relayed"] + [
        f"{n}_{d}_mbps" for n in ("remote", "local", "unknown") for d in ("up", "down")
    ]
    csv = [",".join(cols + ["missing"])]
    for r in rows:
        csv.append(",".join("" if r.get(c) is None else str(r.get(c)) for c in cols) + "," + ("yes" if r.get("missing") else ""))
    good = [r for r in rows if not r.get("missing")]
    out = [
        "Live Room baseline (rates in Mbps; up = the NAS sending, down = the NAS receiving)",
        f"session samples: {ev['samples']}, failed: {ev['failed']}, intervals measured: {len(good)}",
        f"sessions joined: {ev['joined']}, left: {ev['left']} (bytes a session moved after its last sample are not counted), counter resets: {ev['resets']}",
        "",
        "From MediaMTX's own session counters:",
    ]
    for key, label in (
        ("remote_up_mbps", "to people outside the home network (internet upload)"),
        ("remote_down_mbps", "from people outside"),
        ("local_up_mbps", "to people on the home network"),
        ("local_down_mbps", "from the home network (OBS on the LAN, local cameras)"),
        ("unknown_up_mbps", "to addresses that couldn't be told apart"),
    ):
        out.append(f"  {label}: {stats([r.get(key) for r in good])}")
    out.append(f"  sessions: {stats([r.get('sessions') for r in good])}")
    out.append(f"  relayed through TURN: {stats([r.get('relayed') for r in good])}")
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
