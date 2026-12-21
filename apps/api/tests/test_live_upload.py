"""The Live Room's home-upload estimate (fork): starts at 20,000, learns up
to 35,000 only from extra traffic actually carried cleanly, drops on shared
congestion (below the start if need be), and isn't fooled by one person's
network, by the source, by gaps in the reports or by one good sample."""

from apps.api.services import live_upload as up

START, TOP = 20_000, 35_000
HD_STEP = 6_400  # one viewer from Data saver to HD (8,000 - 1,600)


def people(n, down, bad=0, lan=0, bad_lan=0, windows=1):
    """n people outside the home, `down` kbps each (split over `windows`
    windows), the first `bad` in trouble; `lan` people at home."""
    out = []
    for i in range(n):
        for w in range(windows):
            out.append({"who": f"p{i}", "device": f"p{i}-{w}", "h": {"down": down / windows, "loss": 8 if i < bad else 0}})
    for i in range(lan):
        out.append({"who": f"h{i}", "device": f"h{i}", "h": {"lan": True, "down": 9000, "strained": i < bad_lan}})
    return out


def run(state, sessions, t0, seconds, want=None, every=2):
    """Fresh observations every `every` s for `seconds`."""
    t = t0
    while t < t0 + seconds:
        for s in sessions:
            s["at"] = t
        state = up.step(state, up.observe(sessions, t), t, START, TOP, want)
        t += every
    return state, t


def probing(load=14_000, want=HD_STEP):
    """Five people carrying `load` in all, asking for an HD step: a probe."""
    s, t = run(up.fresh(START), people(5, load / 5), 0, 62, want=want)
    assert s["why"] == "probing", s
    return s, t


def test_starts_at_the_configured_figure():
    s = up.fresh(START)
    assert up.budget(s) == START and s["why"] == "start"


def test_no_rise_without_demand():
    s, _ = run(up.fresh(START), people(3, 700), 0, 3600)
    assert up.budget(s) == START


def test_sustained_demand_without_more_traffic_learns_nothing():
    """Codex's case: 14 Mbps throughout, upgrades asked for all along, no
    more traffic ever carried: still 20,000 after hours, not 35,000."""
    s, _ = run(up.fresh(START), people(5, 2800), 0, 3 * 3600, want=HD_STEP)
    assert s["confirmed"] == START


def test_a_probe_is_sized_for_a_whole_quality_step():
    s, _ = probing()
    # (14,000 + 1.2 x 6,400) / 0.85 = 25,506: room for the HD step to fit.
    to = s["probe"]["to"]
    assert to * 0.85 >= 14_000 + 1.2 * HD_STEP
    assert to <= START * 1.3


def test_the_extra_actually_carried_cleanly_is_what_is_learned():
    s, t = probing()
    # The HD step happens: 20,400 in all, carried cleanly for a minute and more.
    s, t = run(s, people(5, (14_000 + HD_STEP) / 5), t, up.CARRY_S + 4)
    assert s["probe"] is None and s["why"] == "learned"
    assert s["confirmed"] == 24_000  # 20,400 / 0.85, not the 26,000 allowed


def test_never_past_the_maximum():
    s = up.fresh(START)
    s["confirmed"] = 34_000
    s, t = run(s, people(6, 28_000 / 6), 0, 62, want=HD_STEP)
    assert s["probe"]["to"] <= TOP
    s, t = run(s, people(6, 29_700 / 6), t, up.CARRY_S + 4)
    assert s["confirmed"] <= TOP


def test_a_probe_with_no_extra_traffic_lapses_and_waits():
    s, t = probing()
    s, t = run(s, people(5, 2800), t, up.PROBE_MAX_S + 4, want=HD_STEP)
    assert s["probe"] is None and s["confirmed"] == START
    assert s["hold_until"] > t - 4


def test_an_overnight_gap_then_one_sample_confirms_nothing():
    """Codex's case: a probe, 12 hours of silence, one 2 Mbps sample."""
    s, t = probing()
    later = t + 12 * 3600
    one = people(1, 2_000)
    for x in one:
        x["at"] = later
    s = up.step(s, up.observe(one, later), later, START, TOP, None)
    assert s["probe"] is None and s["confirmed"] == START


def test_an_empty_room_ends_a_probe():
    s, t = probing()
    s = up.step(s, up.observe([], t), t, START, TOP, None)
    assert s["probe"] is None and s["confirmed"] == START


def test_stale_reports_are_no_evidence():
    s, t = probing()
    stale = people(5, 20_400 / 5)
    for x in stale:
        x["at"] = t - 60
    for k in range(60):
        s = up.step(s, up.observe(stale, t + 2 * k), t + 2 * k, START, TOP, None)
    assert s["confirmed"] == START


def test_trouble_then_one_good_sample_does_not_confirm():
    s, t = probing()
    # Trouble with no extra in flight: not the probe's doing, but the count restarts.
    s, t = run(s, people(5, 2800, bad=1), t, 40)
    assert s["probe"] is not None and s["probe"]["extra_s"] == 0
    # One good sample with the extra: far from a minute's worth.
    s, t = run(s, people(5, 20_400 / 5), t, 2)
    assert s["probe"] is not None and s["confirmed"] == START


def test_trouble_while_the_extra_is_in_flight_undoes_the_probe():
    s, t = probing()
    s, t = run(s, people(5, 20_400 / 5), t, 30)
    s, t = run(s, people(5, 20_400 / 5, bad=1), t, 2)
    assert s["probe"] is None and s["confirmed"] == START and s["why"] == "congested"
    assert s["backoff_s"] == up.BACKOFF_BASE_S * 2


def test_one_to_one_director_session_fails_the_probe_against_the_confirmed_figure():
    """Codex's case: one viewer outside, 14 Mbps, struggling. Against 20,000
    that's congestion; it stays so while a 26,000 probe is running."""
    s, t = run(up.fresh(START), people(1, 14_000), 0, 62, want=HD_STEP)
    assert s["why"] == "probing" and up.budget(s) > START
    s, t = run(s, people(1, 14_000, bad=1), t, 2)
    assert s["probe"] is None and up.budget(s) == START and s["why"] == "congested"


def test_one_persons_two_windows_are_one_piece_of_evidence():
    # Five people; one of them has two struggling windows: their own network.
    s, _ = run(up.fresh(START), people(5, 3000, bad=1, windows=2), 0, 120)
    assert s["confirmed"] == START
    obs = up.observe(people(3, 3000, bad=1, windows=2), 0)
    assert obs["people"] == 3 and obs["people_trouble"] == 1
    assert obs["used"] == 9000  # every window's traffic still counts
    # Two people, but only one of them in trouble (in both windows): not shared.
    assert not up.congested(up.observe(people(2, 3000, bad=1, windows=2), 0), START)


def test_shared_congestion_drops_below_the_start_and_recovers_step_by_step():
    s = up.step(up.fresh(START), up.observe(people(5, 2800, bad=4), 0), 0, START, TOP, None)
    assert s["confirmed"] < START and s["why"] == "congested"
    low = s["confirmed"]
    s, t = run(s, people(5, 2000), 2, up.BACKOFF_BASE_S + up.RECOVER_EVERY_S + 2)
    assert low < s["confirmed"] <= low + up.RECOVER_STEP_KBPS
    s, t = run(s, people(5, 2000), t, 15 * 60)
    assert s["confirmed"] == START and s["why"] == "start"


def test_one_persons_network_is_not_the_upload():
    s, _ = run(up.fresh(START), people(5, 3000, bad=1), 0, 600)
    assert s["confirmed"] == START


def test_trouble_at_home_too_is_the_source_not_the_upload():
    s, _ = run(up.fresh(START), people(4, 4000, bad=4, lan=2, bad_lan=2), 0, 120)
    assert s["confirmed"] == START


def test_drops_are_paced_so_the_load_can_fall_first():
    s = up.step(up.fresh(START), up.observe(people(4, 4000, bad=4), 0), 0, START, TOP, None)
    first = s["confirmed"]
    s = up.step(s, up.observe(people(4, 3000, bad=4), 4), 4, START, TOP, None)
    assert s["confirmed"] == first
    s = up.step(s, up.observe(people(4, 3000, bad=4), 12), 12, START, TOP, None)
    assert s["confirmed"] < first


def test_never_below_the_floor():
    s = up.fresh(START)
    for t in range(0, 600, 12):
        s = up.step(s, up.observe(people(4, 200, bad=4), t), t, START, TOP, None)
    assert s["confirmed"] >= up.FLOOR_KBPS


def test_a_state_from_the_first_version_starts_over():
    s = up.step({"kbps": 35_000, "why": "learned"}, up.observe(people(2, 1000), 0), 0, START, TOP, None)
    assert s["confirmed"] == START


# ── Shedding, one step at a time ───────────────────────────────────────────


def room(cams=(), viewers=()):
    """cams at home: (device, up, profile); viewers outside: (device, down, level)."""
    out = [{"who": d, "device": d, "h": {"cam_profile": p, "up": u, "lan": True}} for d, u, p in cams]
    out += [{"who": d, "device": d, "h": {"down": dn, "level": lv}} for d, dn, lv in viewers]
    return out


def test_nothing_sheds_under_the_ceiling():
    r = room(viewers=[("v1", 8000, 0)])
    assert up.choose_shed(r, up.observe(r, 0), START, 0, None, {}) is None


def test_webcams_shed_first_the_costliest_one_step_at_a_time_then_programs():
    r = room(cams=[("c1", 400, "standard"), ("c2", 1500, "high")], viewers=[("v1", 9000, 0), ("v2", 9000, 0)])
    obs = up.observe(r, 0)  # 18,000 of 20,000: over 85%
    first = up.choose_shed(r, obs, START, 0, None, {})
    assert first["kind"] == "camera" and first["device"] == "c2"
    # Time for the numbers to show it before anything else.
    assert up.choose_shed(r, obs, START, 5, first, {"c2": 0}) is None
    second = up.choose_shed(r, obs, START, 11, first, {"c2": 0})
    assert second["kind"] == "camera" and second["device"] == "c1"
    # Then one program feed outside the home, the heaviest.
    third = up.choose_shed(r, obs, START, 22, second, {"c2": 0, "c1": 11})
    assert third["kind"] == "program" and third["device"] in ("v1", "v2")
    fourth = up.choose_shed(r, obs, START, 33, third, {"c2": 0, "c1": 11, third["device"]: 22})
    assert fourth["kind"] == "program" and fourth["device"] != third["device"]


def test_recovery_once_the_savings_show():
    r = room(viewers=[("v1", 7000, 0), ("v2", 7000, 1)])
    assert up.choose_shed(r, up.observe(r, 0), START, 100, {"at": 0}, {}) is None


def test_the_lowest_levels_are_never_asked_to_shed():
    r = room(cams=[("c1", 150, "economy")], viewers=[("v1", 18_000, 2)])
    assert up.choose_shed(r, up.observe(r, 0), START, 0, None, {}) is None


def test_severe_congestion_is_everyone_at_once():
    assert up.severe(up.observe(people(4, 5000, bad=4), 0), START)
    assert not up.severe(up.observe(people(4, 3000, bad=2), 0), START)


# ── Codex's second review ──────────────────────────────────────────────────


def test_a_probe_ends_on_its_own_even_while_someone_struggles():
    """Three people at 4,500 each, one of them struggling (their own network,
    not congestion): the allowance must not stand for ten minutes."""
    s, t = run(up.fresh(START), people(3, 4_500), 0, 62, want=HD_STEP)
    assert s["probe"] is not None
    s, t = run(s, people(3, 4_500, bad=1), t, 10 * 60)
    assert s["probe"] is None and up.budget(s) == START


def test_a_probe_has_a_clock_limit_too():
    s, t = probing()
    p = dict(s["probe"])
    p["since"] = t - up.PROBE_HARD_S
    s = {**s, "probe": p}
    s, t = run(s, people(5, 2800), t, 2)
    assert s["probe"] is None


def test_stale_traffic_never_proves_capacity():
    """Codex's case: 56 s of healthy 20,400, then one of two viewers' reports
    goes 12 s old: the minute isn't completed by the stale one."""
    s, t = run(up.fresh(START), people(2, 7_000), 0, 62, want=HD_STEP)
    assert s["probe"] is not None
    s, t = run(s, people(2, 10_200), t, 56)
    two = people(2, 10_200)
    for k in range(2):
        two[0]["at"] = t
        two[1]["at"] = t - 12  # stale
        s = up.step(s, up.observe(two, t), t, START, TOP, None)
        t += 2
    assert s["confirmed"] == START
    # Stale traffic still counts as in use (conservative).
    obs = up.observe(two, t)
    assert obs["used"] == 20_400 and obs["used_fresh"] == 10_200


def test_a_lowered_maximum_applies_at_once():
    s = up.fresh(START)
    s["confirmed"] = 24_000
    s["why"] = "learned"
    c = up.clamp(s, START, 21_000)
    assert up.budget(c) == 21_000
    # A probe in progress, too; one no higher than confirmed is dropped.
    s["probe"] = {"to": 26_000, "base_used": 0, "age_s": 0, "min_extra": 1000, "healthy_s": 0, "extra_s": 0, "carried": None, "since": 0}
    assert up.budget(up.clamp(s, START, 30_000)) == 26_000
    c = up.clamp(s, START, 21_000)
    assert c["probe"] is None and up.budget(c) == 21_000
    # And the next step keeps it there.
    c = up.step(s, up.observe(people(2, 1000), 0), 0, START, 21_000, None)
    assert up.budget(c) <= 21_000


def test_a_webcam_is_only_shed_for_its_own_rooms_viewers():
    """Codex's case: a webcam at home in project A; the only viewer outside
    is in project B. Shedding A's webcam saves nothing."""
    r = [
        {"pid": "A", "who": "host", "device": "cam-a", "h": {"lan": True, "cam_profile": "high", "up": 1500}},
        {"pid": "B", "who": "far", "device": "far-1", "h": {"down": 18_000, "level": 0}},
    ]
    pick = up.choose_shed(r, up.observe(r, 0), START, 0, None, {})
    assert pick["kind"] == "program" and pick["device"] == "far-1"
    # A viewer outside in A's room makes A's webcam the first to go.
    r.append({"pid": "A", "who": "guest", "device": "g-1", "h": {"down": 500, "level": 1}})
    assert up.choose_shed(r, up.observe(r, 0), START, 0, None, {})["device"] == "cam-a"
