"""The Live Room's home-upload estimate (fork): starts at 20,000, learns up
to 35,000 only from load carried cleanly, drops on shared congestion (below
the start if need be), and isn't fooled by one person's network or by the
source."""

from apps.api.services import live_upload as up

START, TOP = 20_000, 35_000


def sess(n_remote=0, down=0.0, bad_remote=0, n_lan=0, bad_lan=0):
    out = []
    for i in range(n_remote):
        out.append({"h": {"down": down, "loss": 8 if i < bad_remote else 0}})
    for i in range(n_lan):
        out.append({"h": {"lan": True, "down": 9000, "strained": i < bad_lan}})
    return out


def run(state, sessions, t0, seconds, wanting=False, every=2):
    t = t0
    while t < t0 + seconds:
        state = up.step(state, up.observe(sessions), t, START, TOP, wanting)
        t += every
    return state, t


def test_starts_at_the_configured_figure():
    s = up.fresh(START)
    assert s["kbps"] == START and s["why"] == "start"


def test_no_speed_test_and_no_rise_without_demand():
    # A calm room using little: the estimate stays where it is, however long.
    s, _ = run(up.fresh(START), sess(3, down=2000), 0, 3600)
    assert s["kbps"] == START


def test_discovers_more_with_bounded_probationary_steps_up_to_the_maximum():
    # The room keeps asking for more (upgrades refused for room), cleanly.
    s, t = run(up.fresh(START), sess(4, down=3500), 0, 61, wanting=True)
    assert s["why"] == "probing" and s["kbps"] == 22_000  # one ~10% step
    assert s["probe_from"] == START
    # Carried cleanly through probation: it stands.
    s, t = run(s, sess(4, down=4000), t, up.PROBE_S + 2, wanting=True)
    assert s["probe_from"] is None and s["kbps"] >= 22_000
    # Over a long clean evening it climbs, a step at a time, never past 35,000.
    s, t = run(s, sess(4, down=6000), t, 4 * 3600, wanting=True)
    assert s["kbps"] == TOP


def test_a_probe_that_brings_trouble_is_undone_at_once_and_waits_longer_next_time():
    s, t = run(up.fresh(START), sess(4, down=3500), 0, 61, wanting=True)
    assert s["kbps"] == 22_000
    s = up.step(s, up.observe(sess(4, down=4600, bad_remote=3)), t, START, TOP, True)
    assert s["kbps"] == START and s["why"] == "congested" and s["probe_from"] is None
    assert s["hold_until"] == t + up.BACKOFF_BASE_S
    assert s["backoff_s"] == up.BACKOFF_BASE_S * 2
    # No new try until the hold is over, however calm.
    s2, _ = run(s, sess(4, down=3500), t + 2, up.BACKOFF_BASE_S - 4, wanting=True)
    assert s2["kbps"] == START


def test_shared_congestion_drops_below_the_start_and_recovers_step_by_step():
    # Five people outside, four in trouble, 14,000 getting through: the
    # upload is smaller than thought (an evening dip).
    s = up.step(up.fresh(START), up.observe(sess(5, down=2800, bad_remote=4)), 0, START, TOP, False)
    # The room then plans (85% of it) to a little under the 14,000 that got through.
    assert s["kbps"] == 15_000 and s["why"] == "congested"
    assert s["kbps"] * 0.85 < 14_000
    low = s["kbps"]
    # Calm again: back toward the start a step at a time, after the hold.
    s, t = run(s, sess(5, down=2000), 2, up.BACKOFF_BASE_S + 31)
    assert low < s["kbps"] <= low + up.RECOVER_STEP_KBPS
    s, t = run(s, sess(5, down=2000), t, 10 * 60)
    assert s["kbps"] == START and s["why"] == "start"


def test_one_persons_network_is_not_the_upload():
    s, _ = run(up.fresh(START), sess(5, down=3000, bad_remote=1), 0, 600)
    assert s["kbps"] == START


def test_trouble_at_home_too_is_the_source_not_the_upload():
    # Everyone in trouble, home network included: OBS, the encoder or the NAS.
    s, _ = run(up.fresh(START), sess(4, down=4000, bad_remote=4, n_lan=2, bad_lan=2), 0, 120)
    assert s["kbps"] == START


def test_one_viewer_outside_counts_only_when_the_room_sends_a_lot():
    assert not up.congested(up.observe(sess(1, down=3000, bad_remote=1)), START)
    assert up.congested(up.observe(sess(1, down=15_000, bad_remote=1)), START)


def test_drops_are_paced_so_the_load_can_fall_first():
    s = up.step(up.fresh(START), up.observe(sess(4, down=4000, bad_remote=4)), 0, START, TOP, False)
    first = s["kbps"]
    s = up.step(s, up.observe(sess(4, down=3000, bad_remote=4)), 4, START, TOP, False)
    assert s["kbps"] == first  # 4 s later: not again yet
    s = up.step(s, up.observe(sess(4, down=3000, bad_remote=4)), 12, START, TOP, False)
    assert s["kbps"] < first


def test_never_below_the_floor():
    s = up.fresh(START)
    for t in range(0, 600, 12):
        s = up.step(s, up.observe(sess(4, down=200, bad_remote=4)), t, START, TOP, False)
    assert s["kbps"] >= up.FLOOR_KBPS


def test_what_to_shed_first_webcams_then_the_program_never_sound():
    obs = up.observe(sess(4, down=4000))  # 16,000 of 20,000
    assert up.squeeze(obs, START, False) == 0
    obs = up.observe(sess(4, down=4500))  # 18,000: over 85%
    assert up.squeeze(obs, START, False) == 1
    obs = up.observe(sess(4, down=5200))  # 20,800: over the estimate
    assert up.squeeze(obs, START, False) == 2
    assert up.squeeze(up.observe(sess(4, down=1000)), START, True) == 2
