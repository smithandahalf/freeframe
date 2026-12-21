"""How much of the home upload the Live Room may use (fork), learned from
what the rooms themselves carry, with no speed tests.

The home upload isn't one number (20 to 35 Mbps on one cable line, less in
the evening). The rooms start from a cautious figure (LIVE_UPLOAD_KBPS,
20,000) and move on evidence, one figure for the whole home upload, from
every active room's viewers together:

* Confirmed capacity only rises on demonstrated traffic. When the rooms
  want more than the figure allows (an upgrade refused for room) after a
  clean minute, a probe allows a bounded amount more, sized for the upgrade
  that was refused (a quality step is a jump, not a trickle), at most 30%
  over the confirmed figure. The higher figure is learned only once the
  extra traffic has actually been carried, cleanly, for a minute of fresh
  observations; what's learned is what was carried, not what was allowed.
  If the extra never comes, or the probe is interrupted (a gap in reports,
  an empty room, a night), it lapses and nothing is learned.
* A probe fails, and is undone at once, on congestion judged against the
  confirmed figure, or on anyone outside the home in trouble while the
  extra traffic is in flight. Trouble with no extra in flight isn't the
  probe's fault, but it starts the probe's count again: a run of trouble
  followed by one good sample confirms nothing.
* Down, at once, on shared congestion: several people (not windows: one
  person's two windows are one piece of evidence) outside the home network
  in trouble together, or the only person outside in trouble while the
  rooms send a good part of the figure. It drops so that the rooms plan a
  little under what was getting through, below the start if need be, holds,
  and climbs back a step at a time on calm.
* Not the upload: one person in trouble among several is their own
  network; people on the home network in trouble too means the source.
* Calm is counted in fresh, consecutive observations, never in wall time.

Pure functions over plain dicts; the router keeps the state in Redis.
"""

from __future__ import annotations

import math

CEILING = 0.85  # the rooms plan to this share of the figure
PROBE_MAX_OVER = 0.30  # a probe allows at most this much over confirmed
PROBE_MIN_STEP = 0.10
CARRY_S = 60  # extra traffic carried cleanly this long (observed) to learn
PROBE_MAX_S = 180  # observed time a probe waits for the extra to come
PROBE_HARD_S = 300  # and never longer than this on the clock, whatever happens
CLEAN_BEFORE_PROBE_S = 60
BACKOFF_BASE_S = 120
BACKOFF_MAX_S = 30 * 60
RECOVER_STEP_KBPS = 1_000
RECOVER_EVERY_S = 30
DROP_EVERY_S = 10  # at most one drop per 10 s: the load needs time to fall
FLOOR_KBPS = 4_000
GAP_S = 10  # observations further apart than this aren't consecutive
FRESH_S = 10  # a session's report older than this says nothing about now
NEAR = 0.9  # use within 90% of the ceiling counts as wanting more
SINGLE_VIEWER_SHARE = 0.7


def fresh(start: int) -> dict:
    return {
        "confirmed": start,
        "why": "start",
        "probe": None,
        "clean_s": 0.0,
        "last_at": None,
        "hold_until": 0.0,
        "backoff_s": BACKOFF_BASE_S,
        "last_drop": None,
    }


def upgrade_old(state: dict, start: int) -> dict:
    """A state saved by the first version ({kbps, ...}): start over,
    nothing in progress and nothing learned from it."""
    return state if "confirmed" in state else fresh(start)


def clamp(state: dict, start: int, top: int) -> dict:
    """The saved state within today's settings: a lowered maximum applies at
    once, to the confirmed figure and to a probe in progress (a probe no
    higher than confirmed is no probe)."""
    s = dict(upgrade_old(state, start))
    if s["confirmed"] > top:
        s["confirmed"] = top
        s["why"] = _why_settled(s, start)
    p = s.get("probe")
    if p:
        p = dict(p)
        p["to"] = min(p["to"], top)
        s["probe"] = p if p["to"] > s["confirmed"] else None
        if s["probe"] is None:
            s["why"] = _why_settled(s, start)
    return s


def budget(state: dict) -> float:
    """What the rooms plan with now: a probe's provisional figure while one
    runs, otherwise the confirmed one."""
    p = state.get("probe")
    return float(p["to"]) if p else float(state["confirmed"])


def trouble(h: dict) -> bool:
    """A window in trouble: loss over 3%, or its player strained."""
    return bool(h.get("strained")) or float(h.get("loss", 0) or 0) > 3


def observe(sessions: list[dict], now: float) -> dict:
    """What the sessions say: {used, used_fresh, people, people_trouble,
    lan_people, lan_trouble, fresh}. used counts every window outside the
    home, stale reports too (conservative: for what's in use); used_fresh
    and the evidence of trouble come from fresh reports only (for what's
    proven), trouble by person. Unknown network counts as outside."""
    used = used_fresh = 0.0
    out_people: dict = {}
    lan_people: dict = {}
    any_fresh = False
    for s in sessions:
        h = s.get("h") or {}
        is_fresh = now - float(s.get("at", now)) <= FRESH_S
        any_fresh = any_fresh or is_fresh
        who = s.get("who") or s.get("device")
        if h.get("lan"):
            if is_fresh:
                lan_people[who] = lan_people.get(who, False) or trouble(h)
            continue
        down = float(h.get("down", 0) or 0)
        used += down
        if is_fresh:
            used_fresh += down
            out_people[who] = out_people.get(who, False) or trouble(h)
    return {
        "used": used,
        # Only fresh reports prove anything: learning uses this, never used.
        "used_fresh": used_fresh,
        "people": len(out_people),
        "people_trouble": sum(out_people.values()),
        "lan_people": len(lan_people),
        "lan_trouble": sum(lan_people.values()),
        "fresh": any_fresh,
    }


def congested(obs: dict, kbps: float) -> bool:
    """Shared congestion on the home upload, judged against kbps (not one
    person's network, not the source)."""
    people, bad = obs["people"], obs["people_trouble"]
    if bad == 0:
        return False
    # The home network in trouble too: the source, not the upload.
    if obs["lan_people"] and obs["lan_trouble"] * 2 >= obs["lan_people"]:
        return False
    if people >= 2:
        return bad >= max(2, math.ceil(people / 2))
    # One person outside (a director's one-to-one): when the rooms send a
    # good part of the figure.
    return obs["used"] >= SINGLE_VIEWER_SHARE * kbps


def severe(obs: dict, kbps: float) -> bool:
    """Congestion bad enough that everything sheds at once: most people
    outside in trouble, or the rooms over the figure itself while congested."""
    if not congested(obs, kbps):
        return False
    return obs["people_trouble"] * 4 >= obs["people"] * 3 or obs["used"] > kbps


def _why_settled(s: dict, start: int) -> str:
    c = s["confirmed"]
    return "learned" if c > start else ("start" if c == start else "recovering")


def _lapse(s: dict, start: int) -> None:
    """A probe ends without learning anything."""
    s["probe"] = None
    s["why"] = _why_settled(s, start)


def _fail(s: dict, now: float) -> None:
    s["probe"] = None
    s["hold_until"] = now + s["backoff_s"]
    s["backoff_s"] = min(BACKOFF_MAX_S, s["backoff_s"] * 2)
    s["clean_s"] = 0.0
    s["last_drop"] = now
    s["why"] = "congested"


def _round_down(k: float) -> int:
    return int(k // 500 * 500)


def _round_up(k: float) -> int:
    return int(math.ceil(k / 500) * 500)


def step(state: dict, obs: dict, now: float, start: int, top: int, want_kbps: float | None) -> dict:
    """The next state, from one observation. want_kbps: the cost of an
    upgrade refused for room lately (None: none)."""
    s = clamp(state, start, top)
    last = s.get("last_at")
    gap = last is None or now - last > GAP_S
    dt = 0.0 if gap else max(0.0, now - last)
    s["last_at"] = now

    if obs["people"] == 0 or not obs["fresh"]:
        # Nobody outside, or nothing fresh: no evidence; calm doesn't carry over.
        s["clean_s"] = 0.0
        if s.get("probe"):
            _lapse(s, start)
        return s
    if gap:
        # A break in the reports (a restart, a night): counting starts over.
        s["clean_s"] = 0.0
        if s.get("probe"):
            _lapse(s, start)
            return s

    conf = float(s["confirmed"])
    p = s.get("probe")
    if p:
        # Its expiry runs on every observation, healthy or not, and on the
        # clock: an allowance never outlives its probe.
        p["age_s"] = p.get("age_s", 0.0) + dt
        extra_in_flight = obs["used"] >= p["base_used"] + p["min_extra"] / 2
        if congested(obs, conf) or (obs["people_trouble"] and extra_in_flight):
            _fail(s, now)
            return s
        if p["age_s"] >= PROBE_MAX_S or now - p.get("since", now) >= PROBE_HARD_S:
            # The extra never came (or never cleanly): nothing learned; don't
            # ask again at once.
            _lapse(s, start)
            s["hold_until"] = now + BACKOFF_BASE_S
            return s
        if obs["people_trouble"]:
            # Trouble, but not the probe's doing: its count starts again.
            p["healthy_s"] = 0.0
            p["extra_s"] = 0.0
            p["carried"] = None
            return s
        p["healthy_s"] += dt
        # Proven only by fresh reports: stale traffic counts against the
        # upload, never as having been carried.
        if obs["used_fresh"] >= p["base_used"] + p["min_extra"]:
            p["extra_s"] += dt
            p["carried"] = obs["used_fresh"] if p["carried"] is None else min(p["carried"], obs["used_fresh"])
        else:
            p["extra_s"] = 0.0
            p["carried"] = None
        if p["extra_s"] >= CARRY_S and p["carried"] is not None:
            learned = min(float(p["to"]), _round_down(p["carried"] / CEILING))
            s["probe"] = None
            s["clean_s"] = 0.0
            if learned > conf:
                s["confirmed"] = learned
                s["backoff_s"] = max(BACKOFF_BASE_S, s["backoff_s"] / 2)
            s["why"] = _why_settled(s, start)
            return s
        return s

    if congested(obs, conf):
        s["clean_s"] = 0.0
        if s.get("last_drop") is not None and now - s["last_drop"] < DROP_EVERY_S:
            return s
        # Planning (85% of it) a little under what was getting through,
        # below the start if need be.
        target = max(FLOOR_KBPS, min(conf, obs["used"] * 0.9 / CEILING)) if obs["used"] > 0 else conf
        if target < conf:
            s["confirmed"] = _round_down(target)
            s["why"] = "congested"
        s["hold_until"] = now + s["backoff_s"]
        s["last_drop"] = now
        return s

    if obs["people_trouble"]:
        # One person's own trouble: not calm, not congestion.
        s["clean_s"] = 0.0
        return s

    if now < s.get("hold_until", 0):
        # Holding after a drop: calm only counts from the end of the hold.
        s["clean_s"] = 0.0
        return s
    s["clean_s"] = s.get("clean_s", 0.0) + dt

    if conf < start:
        if s["clean_s"] >= RECOVER_EVERY_S:
            s["confirmed"] = min(start, conf + RECOVER_STEP_KBPS)
            s["clean_s"] = 0.0
            s["why"] = "recovering" if s["confirmed"] < start else "start"
        return s

    near = obs["used"] >= NEAR * CEILING * conf
    if (want_kbps or near) and s["clean_s"] >= CLEAN_BEFORE_PROBE_S and conf < top:
        # Room for the upgrade that was refused (a whole quality step), at
        # least a 10% step, at most 30% over confirmed, never past the top.
        need = (obs["used"] + 1.2 * (want_kbps or 0)) / CEILING
        to = _round_down(min(float(top), conf * (1 + PROBE_MAX_OVER), max(conf * (1 + PROBE_MIN_STEP), _round_up(need))))
        if to > conf:
            s["probe"] = {
                "to": to,
                "base_used": obs["used"],
                "age_s": 0.0,
                "min_extra": max(1_000.0, 0.05 * conf),
                "healthy_s": 0.0,
                "extra_s": 0.0,
                "carried": None,
                "since": now,
            }
            s["why"] = "probing"
            s["clean_s"] = 0.0
    return s


SHED_EVERY_S = 10  # one shedding step, then time for the numbers to show it
SHED_REPEAT_S = 60  # the same window isn't picked again this soon


def choose_shed(sessions: list[dict], obs: dict, kbps: float, now: float, prev: dict | None, recent: dict) -> dict | None:
    """Over the ceiling: the next single thing to shed, or None. Webcams
    first (the one costing the home upload most: what it sends times the
    people outside who watch it), then one program feed outside the home
    (the heaviest). One step every SHED_EVERY_S, reassessed each time.
    Sound is never asked to shed. recent: {device: when last picked}."""
    if obs["used"] <= CEILING * kbps:
        return None
    if prev and now - float(prev.get("at", 0)) < SHED_EVERY_S:
        return None
    outside = [s for s in sessions if not (s.get("h") or {}).get("lan")]
    cams = []
    for s in sessions:
        h = s.get("h") or {}
        if h.get("cam_profile") not in ("high", "standard") or not h.get("up"):
            continue
        if now - recent.get(s["device"], -1e9) < SHED_REPEAT_S:
            continue
        # Only those who can watch it: outside the home, in the sender's own
        # room, not the sender, cameras not turned off.
        watchers = sum(
            1
            for o in outside
            if o.get("pid") == s.get("pid") and o.get("who") != s.get("who") and not (o.get("h") or {}).get("cams_off")
        )
        if watchers:
            cams.append((float(h["up"]) * watchers, s))
    if cams:
        s = max(cams, key=lambda c: c[0])[1]
        return {"device": s["device"], "kind": "camera", "at": now, "id": int(now * 1000)}
    progs = [
        (float((s.get("h") or {}).get("down", 0) or 0), s)
        for s in outside
        if (s.get("h") or {}).get("level") in (0, 1) and now - recent.get(s["device"], -1e9) >= SHED_REPEAT_S
    ]
    if progs:
        s = max(progs, key=lambda c: c[0])[1]
        return {"device": s["device"], "kind": "program", "at": now, "id": int(now * 1000)}
    return None
