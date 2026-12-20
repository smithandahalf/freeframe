"""How much of the home upload the Live Room may use (fork), learned from
what the room itself carries, with no speed tests.

The home upload isn't one number: it moves (20 to 35 Mbps on one cable
line, more or less in the evening). The room starts from a cautious figure
(LIVE_UPLOAD_KBPS, 20,000) and moves from there on evidence:

* Down, at once, on shared congestion: several people outside the home
  network in trouble together while the room is sending a lot. Then the
  estimate drops to a little under what was getting through, below the
  starting figure if need be, and holds there a while.
* Not down when it isn't the upload: one person in trouble is their own
  network; people on the home network in trouble too means the source
  (OBS, the encoder, the NAS), which the home upload doesn't carry.
* Up, carefully, only when the room is asking for more than the estimate
  allows (an upgrade refused for room, or use near the ceiling) after a
  clean minute: one bounded step (about 10%) on probation. It stands only
  once the room has carried the extra load cleanly for the probation
  period; trouble on probation puts it straight back, and the next try
  waits twice as long. Never above LIVE_UPLOAD_MAX_KBPS (35,000).
* Back toward the starting figure, a step at a time, after a congestion
  drop, once things have been calm.

A host can fix the figure by hand; the estimate then stands aside.

Pure functions over a plain dict, so the rules can be tested without
Redis; the router keeps the state in Redis, one step at a time.
"""

from __future__ import annotations

import math

STEP_UP = 0.10  # a probe raises the estimate by this much
PROBE_S = 90  # how long the extra must be carried cleanly to stand
CLEAN_BEFORE_PROBE_S = 60
BACKOFF_BASE_S = 120
BACKOFF_MAX_S = 30 * 60
RECOVER_STEP_KBPS = 1_000
RECOVER_EVERY_S = 30
DROP_EVERY_S = 10  # at most one drop per 10 s: the load needs time to fall
FLOOR_KBPS = 4_000
# Use of the 85% ceiling counted as "near it" (asking for more).
NEAR_CEILING = 0.8


def fresh(start: int) -> dict:
    return {
        "kbps": start,
        "why": "start",
        "probe_from": None,
        "probe_until": 0.0,
        "clean_since": None,
        "hold_until": 0.0,
        "backoff_s": BACKOFF_BASE_S,
        "last_drop": None,
    }


def trouble(h: dict) -> bool:
    """A session in trouble: loss over 3%, or its player strained."""
    return bool(h.get("strained")) or float(h.get("loss", 0) or 0) > 3


def observe(sessions: list[dict]) -> dict:
    """What the sessions say this moment: {used, remote, remote_trouble,
    lan, lan_trouble}. Unknown network counts as outside."""
    used = 0.0
    remote = remote_trouble = lan = lan_trouble = 0
    for s in sessions:
        h = s.get("h") or {}
        if h.get("lan"):
            lan += 1
            lan_trouble += trouble(h)
            continue
        remote += 1
        remote_trouble += trouble(h)
        used += float(h.get("down", 0) or 0)
    return {"used": used, "remote": remote, "remote_trouble": remote_trouble, "lan": lan, "lan_trouble": lan_trouble}


def congested(obs: dict, kbps: float) -> bool:
    """Shared congestion on the home upload (not one person's network, not
    the source)."""
    remote, bad = obs["remote"], obs["remote_trouble"]
    if bad == 0:
        return False
    # The home network in trouble too: the source, not the upload.
    if obs["lan"] and obs["lan_trouble"] * 2 >= obs["lan"]:
        return False
    if remote >= 2:
        return bad >= max(2, math.ceil(remote / 2))
    # One person outside: only when the room is sending near the estimate.
    return obs["used"] >= 0.7 * kbps


def step(state: dict, obs: dict, now: float, start: int, top: int, wanting: bool) -> dict:
    """The next estimate. wanting: an upgrade was refused for room lately."""
    s = dict(state)
    kbps = float(s["kbps"])
    if obs["remote"] == 0:
        # Nobody outside: nothing to learn from; calm isn't evidence.
        s["clean_since"] = None
        return s

    if congested(obs, kbps):
        s["clean_since"] = None
        if s.get("probe_from") is not None:
            # The probe was too much: straight back, and wait longer next time.
            s["kbps"] = s["probe_from"]
            s["probe_from"] = None
            s["hold_until"] = now + s["backoff_s"]
            s["backoff_s"] = min(BACKOFF_MAX_S, s["backoff_s"] * 2)
            s["why"] = "congested"
            s["last_drop"] = now
            return s
        if s.get("last_drop") is not None and now - s["last_drop"] < DROP_EVERY_S:
            return s
        # Planning (85% of it) a little under what was getting through, below
        # the start if need be.
        target = max(FLOOR_KBPS, min(kbps, obs["used"] * 0.9 / 0.85)) if obs["used"] > 0 else kbps
        if target < kbps:
            s["kbps"] = round(target / 500) * 500
            s["why"] = "congested"
        s["hold_until"] = now + s["backoff_s"]
        s["last_drop"] = now
        return s

    if obs["remote_trouble"]:
        # One person's own trouble: not calm, not congestion.
        s["clean_since"] = None
        return s

    clean_since = s.get("clean_since")
    if clean_since is None:
        s["clean_since"] = clean_since = now
    clean_for = now - clean_since

    if s.get("probe_from") is not None:
        if now >= s["probe_until"]:
            # Carried cleanly: it stands.
            s["probe_from"] = None
            s["why"] = "learned"
            s["backoff_s"] = max(BACKOFF_BASE_S, s["backoff_s"] / 2)
            # Another clean minute before the next step.
            s["clean_since"] = now
        return s

    if now < s.get("hold_until", 0):
        # Holding after a drop: calm only counts from the end of the hold.
        s["clean_since"] = now
        return s

    # Back toward the start after a congestion drop.
    if kbps < start:
        if clean_for >= RECOVER_EVERY_S:
            s["kbps"] = min(start, kbps + RECOVER_STEP_KBPS)
            s["clean_since"] = now
            s["why"] = "recovering" if s["kbps"] < start else "start"
        return s

    near = obs["used"] >= NEAR_CEILING * 0.85 * kbps
    if (wanting or near) and clean_for >= CLEAN_BEFORE_PROBE_S and kbps < top:
        s["probe_from"] = kbps
        s["kbps"] = min(top, round(kbps * (1 + STEP_UP) / 500) * 500)
        s["probe_until"] = now + PROBE_S
        s["why"] = "probing"
    return s


def squeeze(obs: dict, kbps: float, now_congested: bool) -> int:
    """What to shed first: 0 nothing; 1 webcams (over the ceiling); 2 the
    program too (over the estimate itself, or congested now). Sound never."""
    if now_congested or obs["used"] > kbps:
        return 2
    if obs["used"] > 0.85 * kbps:
        return 1
    return 0
