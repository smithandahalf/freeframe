"""Script map on whole features (fork): asked about in batches, and nothing
that was answered is asked for, or paid for, twice."""
import json
import re
import uuid

import pytest

from apps.api.services import ai, script_map as sm


class FakeRedis:
    def __init__(self):
        self.data = {}

    def get(self, key):
        return self.data.get(key)

    def set(self, key, value, ex=None, nx=False):
        if nx and key in self.data:
            return None
        self.data[key] = value
        return True

    def delete(self, key):
        self.data.pop(key, None)


@pytest.fixture
def redis(monkeypatch):
    r = FakeRedis()
    monkeypatch.setattr(sm, "_redis", lambda: r)
    monkeypatch.setattr(sm, "_wait", lambda seconds, heart: r.data.setdefault("waited", []).append(seconds))
    return r


def _script(name, count, role, sid=None):
    return {"id": sid or name, "name": name, "role": role, "scenes": [
        {"n": n, "heading": f"INT. ROOM {n} - DAY", "page": n // 2 + 1, "characters": ["MAY"], "text": f"{name} line {n}"}
        for n in range(1, count + 1)]}


def _feature():
    """214 scenes: a screenplay, pickups and a revision."""
    return [_script("Draft", 160, "original"), _script("Pickups", 14, "pickups"), _script("Blue pages", 40, "revision")]


SEGMENTS = [{"start": i * 4, "end": i * 4 + 3, "speaker": "MAY", "text": f"line {i}"} for i in range(1500)]


def _row(sid, **more):
    return {"id": sid, "status": "in_cut", "start": 10, "end": 20, "relation": "original" if sid[0] == "A" else "replaces",
            "other": None if sid[0] == "A" else "A7", "confidence": 0.9, "note": "same lines", **more}


class Claude:
    """Answers by `rule(ids, call number)`: rows, or an exception to raise."""

    def __init__(self, monkeypatch, rule=None):
        self.asked, self.contexts, self.rule = [], [], rule or (lambda ids, n: [_row(i) for i in ids])
        monkeypatch.setattr(ai, "ask_json", self)

    def __call__(self, system, context, prompt, **kwargs):
        ids = json.loads(prompt.splitlines()[-1])
        self.asked.append(ids)
        self.contexts.append((system, context))
        out = self.rule(ids, len(self.asked))
        if isinstance(out, Exception):
            raise out
        return {"scenes": out}

    @property
    def scenes_asked(self):
        return sum(map(len, self.asked))


def _all_ids(scripts):
    return [sm.scene_id(si, s["n"]) for si, sc in enumerate(scripts) for s in sc["scenes"]]


def _run(scripts, previous=None, fresh=False, segments=SEGMENTS):
    sm.run("v", scripts, segments, sm.start_state(scripts, segments, previous, fresh=fresh))
    return sm.read_state("v")


# ── a feature ────────────────────────────────────────────────────────────────

def test_a_feature_is_mapped_in_batches_with_everything_in_each(redis, monkeypatch):
    claude, scripts = Claude(monkeypatch), _feature()
    state = _run(scripts)
    assert state["status"] == "ready" and state["error"] is None
    assert (state["completed"], state["total"]) == (214, 214)
    assert [r["id"] for r in state["scenes"]] == _all_ids(scripts)
    # Each scene asked about once, some forty at a time.
    assert [i for ids in claude.asked for i in ids] == _all_ids(scripts)
    assert all(30 <= len(ids) <= 50 for ids in claude.asked)
    # The same words ahead of every question, or the cache is no use: all the
    # scripts, and all the transcript.
    [(_, context)] = set(claude.contexts)
    for part in ("[A160]", "[B14]", "[C40]", "Draft line 160", "5996|MAY|line 1499"):
        assert part in context


@pytest.mark.parametrize("count,sizes", [(0, []), (1, [1]), (40, [40]), (41, [41]), (50, [50]), (51, [26, 25]), (123, [41, 41, 41])])
def test_batches_are_much_the_same_length(count, sizes):
    assert [len(b) for b in sm.batches([f"A{i}" for i in range(count)])] == sizes


def test_relations_across_scripts_survive_the_batches(redis, monkeypatch):
    def rule(ids, _n):
        says = {"B1": ("replaces", "A150"), "B2": ("adds_to", "A3"), "B3": ("new", "A3"), "C1": ("replaces", "B2"),
                "B4": ("replaces", "C9"), "B5": ("replaces", "A999")}
        return [_row(i, relation=says[i][0], other=says[i][1]) if i in says else _row(i) for i in ids]

    Claude(monkeypatch, rule)
    rows = {r["id"]: (r["relation"], r["other"]) for r in _run(_feature())["scenes"]}
    assert rows["B1"] == ("replaces", "A150") and rows["B2"] == ("adds_to", "A3") and rows["C1"] == ("replaces", "B2")
    assert rows["B3"] == ("new", None)
    # A scene of a later script, or none at all, is no earlier scene.
    assert rows["B4"] == ("replaces", None) and rows["B5"] == ("replaces", None)
    assert rows["A7"] == ("original", None)


# ── answers that don't arrive whole ──────────────────────────────────────────

def test_a_cut_off_answer_keeps_what_arrived_and_asks_for_the_rest(redis, monkeypatch):
    def rule(ids, _n):
        if len(ids) > 25:
            text = json.dumps({"scenes": [_row(i) for i in ids[:26]]})
            return ai.AiUnreadable("Claude's answer was too long and got cut off.", text[:-40])  # into the 26th
        return [_row(i) for i in ids]

    claude, scripts = Claude(monkeypatch, rule), _feature()
    state = _run(scripts)
    assert state["status"] == "ready" and state["completed"] == 214
    # Only the ones that were cut off are asked about a second time.
    firsts = [ids for ids in claude.asked if len(ids) > 25]
    assert claude.scenes_asked == 214 + sum(len(ids) - 25 for ids in firsts)


def test_an_unreadable_answer_is_asked_for_in_halves(redis, monkeypatch):
    claude = Claude(monkeypatch, lambda ids, _n: ai.AiUnreadable("unreadable", "I can't") if len(ids) > 10 else [_row(i) for i in ids])
    assert _run([_script("Draft", 40, "original")])["completed"] == 40
    assert [len(ids) for ids in claude.asked] == [40, 20, 10, 10, 20, 10, 10]


def test_one_scene_that_never_reads_costs_only_itself(redis, monkeypatch):
    claude = Claude(monkeypatch, lambda ids, _n: ai.AiUnreadable("unreadable") if "A50" in ids else [_row(i) for i in ids])
    state = _run([_script("Draft", 120, "original")])
    assert state["status"] == "ready"
    assert [r["id"] for r in state["scenes"] if r["status"] == "unknown"] == ["A50"]
    assert "1 scene could not be mapped" in state["error"]
    assert len(claude.asked) < 20


def test_a_claude_that_never_answers_well_is_given_up_on(redis, monkeypatch):
    claude = Claude(monkeypatch, lambda ids, _n: ai.AiUnreadable("Claude's answer wasn't readable."))
    state = _run(_feature())
    assert state["status"] == "failed" and state["error"] == "Claude's answer wasn't readable."
    assert len(claude.asked) < 35


def test_a_slow_answer_is_asked_for_in_halves(redis, monkeypatch):
    claude = Claude(monkeypatch, lambda ids, _n: ai.AiTimeout("slow") if len(ids) > 20 else [_row(i) for i in ids])
    assert _run([_script("Draft", 40, "original")])["completed"] == 40
    assert [len(ids) for ids in claude.asked] == [40, 20, 20]


@pytest.mark.parametrize("text,ids", [
    ('{"scenes": [{"id": "A1", "note": "a } in it"}, {"id": "A2", "no', ["A1"]),
    ('[{"id": "A1"}, {"id": "A2"}]', ["A1", "A2"]),
    ('{"scenes": [{"id": "A1" "status"}, {"id": "A2"}]}', ["A2"]),
    ('Here you are: {"scenes": [{"id": "A1"}]} Done.', ["A1"]),
    ("", []), ("no scenes here", []), ("{{{", []),
])
def test_scenes_are_read_out_of_a_broken_answer(text, ids):
    assert [r["id"] for r in sm.read_scenes(text)] == ids


def test_ask_json_hands_on_what_was_cut_off(monkeypatch):
    monkeypatch.setattr(ai.settings, "anthropic_api_key", "test")
    monkeypatch.setattr(ai, "_record_usage", lambda *a: None)
    text = '{"scenes": [{"id": "A1", "status": "in_cut"}, {"id": "A2", "st'
    monkeypatch.setattr(ai.httpx, "post", lambda *a, **k: ai.httpx.Response(200, json={
        "stop_reason": "max_tokens", "content": [{"type": "text", "text": text}]}))
    with pytest.raises(ai.AiUnreadable, match="cut off") as err:
        ai.ask_json("s", "", "p")
    assert err.value.text == text


@pytest.mark.parametrize("status,kind,wait", [(429, ai.AiBusy, 7.0), (529, ai.AiBusy, 7.0), (500, ai.AiBusy, 7.0)])
def test_ask_json_says_when_to_try_again(monkeypatch, status, kind, wait):
    monkeypatch.setattr(ai.settings, "anthropic_api_key", "test")
    monkeypatch.setattr(ai.httpx, "post", lambda *a, **k: ai.httpx.Response(status, headers={"retry-after": "7"}, text="{}"))
    with pytest.raises(kind) as err:
        ai.ask_json("s", "", "p")
    assert err.value.retry_after == wait


# ── scenes left out ──────────────────────────────────────────────────────────

def test_scenes_left_out_are_asked_for_again_and_no_others(redis, monkeypatch):
    skipped = {"A3", "A77", "B2"}
    claude = Claude(monkeypatch, lambda ids, n: [_row(i) for i in ids if i not in skipped or len(ids) <= 3]
                    + [_row("A1" if "A1" not in ids else "A200", start=999), {"id": "ZZ", "status": "in_cut"}, "nonsense", {"id": "A2", "status": "maybe"}])
    scripts = _feature()
    state = _run(scripts)
    assert state["completed"] == 214
    assert claude.asked[-1] == ["A3", "A77", "B2"]
    assert claude.scenes_asked == 217
    # An answer about a scene that wasn't asked for changes nothing.
    assert state["scenes"][0]["start"] == 10.0


def test_scenes_never_answered_are_unsure_and_can_be_asked_for_later(redis, monkeypatch):
    claude, scripts = Claude(monkeypatch, lambda ids, _n: [_row(i) for i in ids if i != "A9"]), _feature()
    state = _run(scripts)
    assert state["status"] == "ready" and state["completed"] == 213
    assert [r["status"] for r in state["scenes"] if r["id"] == "A9"] == ["unknown"]
    claude.asked.clear()
    claude.rule = lambda ids, _n: [_row(i) for i in ids]
    assert _run(scripts, state)["completed"] == 214
    assert claude.asked == [["A9"]]


# ── jobs that stop ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("error", [ai.AiError("No API credit left this month."), RuntimeError("a bug")])
def test_a_batch_that_fails_keeps_the_ones_before_it(redis, monkeypatch, error):
    claude, scripts = Claude(monkeypatch, lambda ids, n: error if n == 3 else [_row(i) for i in ids]), _feature()
    state = _run(scripts)
    done = [i for ids in claude.asked[:2] for i in ids]
    assert state["status"] == "failed" and state["error"]
    assert [r["id"] for r in state["scenes"]] == done and state["completed"] == len(done)
    # And goes on from there.
    claude.asked.clear()
    claude.rule = lambda ids, _n: [_row(i) for i in ids]
    after = _run(scripts, state)
    assert after["status"] == "ready" and after["completed"] == 214
    assert [i for ids in claude.asked for i in ids] == _all_ids(scripts)[len(done):]


def test_a_busy_claude_is_waited_for(redis, monkeypatch):
    claude = Claude(monkeypatch, lambda ids, n: ai.AiBusy("busy", 7 if n == 2 else None) if n in (2, 3) else [_row(i) for i in ids])
    assert _run(_feature())["completed"] == 214
    assert redis.data["waited"] == [7, 20]
    assert claude.asked[1] == claude.asked[2] == claude.asked[3]


def test_a_claude_that_stays_busy_stops_the_job(redis, monkeypatch):
    Claude(monkeypatch, lambda ids, n: ai.AiBusy("Claude is busy") if n > 1 else [_row(i) for i in ids])
    state = _run(_feature())
    assert state["status"] == "failed" and state["error"] == "Claude is busy" and state["completed"] > 30


def test_a_job_the_server_dropped_can_be_gone_on_with(redis, monkeypatch):
    class Killed(BaseException):
        pass

    scripts = _feature()
    claude = Claude(monkeypatch, lambda ids, n: [_row(i) for i in ids] if n < 3 else killed())

    def killed(*_args):  # nothing is tidied up when a process is killed
        raise Killed

    with monkeypatch.context() as m:
        m.setattr(sm, "release", killed)
        with pytest.raises(Killed):
            _run(scripts)
    assert sm.read_state("v")["status"] == "running"  # its lock is still there
    redis.delete(sm.lock_key("v"))  # and runs out
    state = sm.read_state("v")
    assert state["status"] == "failed" and state["error"] == sm.INTERRUPTED and state["completed"] > 60
    before = state["completed"]
    claude.asked.clear()
    claude.rule = lambda ids, _n: [_row(i) for i in ids]
    assert _run(scripts, state)["completed"] == 214
    assert claude.scenes_asked == 214 - before


def test_two_jobs_never_run_at_once(redis, monkeypatch):
    claude = Claude(monkeypatch)
    token = sm.claim("v")
    sm.run("v", _feature(), SEGMENTS)
    assert claude.asked == [] and sm.claim("v") is None
    sm.release("v", "someone else's")
    assert sm.running("v")
    sm.release("v", token)
    assert not sm.running("v")


def test_progress_is_kept_as_it_goes(redis, monkeypatch):
    seen = []

    def rule(ids, _n):
        state = json.loads(redis.data[sm.state_key("v")])
        seen.append((state["completed"], state["step"]["first"], state["step"]["last"], len(state["scenes"])))
        return [_row(i) for i in ids]

    claude = Claude(monkeypatch, rule)
    state = _run(_feature())
    sizes = [len(ids) for ids in claude.asked]
    assert [s[0] for s in seen] == [sum(sizes[:i]) for i in range(len(sizes))] == [s[3] for s in seen]
    assert [s[1:3] for s in seen] == [(ids[0], ids[-1]) for ids in claude.asked]
    assert state["step"] is None


# ── what may be carried on with ──────────────────────────────────────────────

def test_other_scripts_roles_or_words_start_over(redis, monkeypatch):
    Claude(monkeypatch)
    scripts = _feature()
    state = _run(scripts)
    assert sm.complete(sm.start_state(scripts, SEGMENTS, state))
    changed = [
        [scripts[0], scripts[1]],
        [scripts[0], {**scripts[1], "role": "reshoots"}, scripts[2]],
        [_script("Draft", 160, "original"), scripts[1], _script("Blue pages", 41, "revision")],
    ]
    for other in changed:
        assert sm.start_state(other, SEGMENTS, state)["completed"] == 0
    assert sm.start_state(scripts, [{**SEGMENTS[0], "text": "changed"}, *SEGMENTS[1:]], state)["completed"] == 0


def test_another_choice_of_scripts_does_not_lose_the_map_before(redis, monkeypatch):
    Claude(monkeypatch)
    scripts = _feature()
    first = _run(scripts)
    _run(scripts[:1])
    assert sm.read_state("v")["total"] == 160
    assert sm.read_state("v", first["fingerprint"])["completed"] == 214


def test_mapping_again_keeps_the_old_answers_until_the_new_ones(redis, monkeypatch):
    claude, scripts = Claude(monkeypatch), _feature()
    first = _run(scripts)
    claude.asked.clear()
    claude.rule = lambda ids, n: [_row(i, start=77) for i in ids] if n == 1 else ai.AiError("No API credit left this month.")
    state = _run(scripts, first, fresh=True)
    assert state["completed"] == len(claude.asked[0]) and len(state["scenes"]) == 214
    assert {r["start"] for r in state["scenes"]} == {77.0, 10.0}


def test_a_map_from_before_is_still_shown(redis):
    """As written by the version before batches: no progress, no fingerprint."""
    redis.set(sm.state_key("v"), json.dumps({"status": "ready", "scenes": [{"id": "A1", "status": "in_cut"}], "scripts": ["Draft"]}))
    state = sm.read_state("v")
    assert state["status"] == "ready" and state["scenes"][0]["id"] == "A1"
    assert sm.start_state(_feature(), SEGMENTS, state)["completed"] == 0
    # One it left "running" when the server stopped no longer blocks the version.
    redis.set(sm.state_key("v"), json.dumps({"status": "running", "scenes": []}))
    assert sm.read_state("v")["status"] == "failed"


# ── which script is which ────────────────────────────────────────────────────

@pytest.mark.parametrize("scripts,roles", [
    ([("Film - Pickups 0507", 14), ("Film - Script - Blue", 160)], ["pickups", "original"]),
    ([("Draft", 160), ("RESHOOTS_v2", 30), ("Notes", 5)], ["original", "reshoots", "additional"]),
    ([("Pickups A", 5), ("Pickups B", 9)], ["pickups", "original"]),
    ([("The Pickup Artist", 100)], ["original"]),
])
def test_roles_are_worked_out_for_a_page_that_does_not_say(scripts, roles):
    assert sm.suggest_roles([{"name": n, "scenes": [None] * k} for n, k in scripts]) == roles


def test_the_original_is_always_script_a_and_each_says_what_it_is():
    scripts = sm.arrange([_script("Pickups", 2, "pickups"), _script("Blue", 2, "revision"), _script("Draft", 2, "original")])
    assert [sc["name"] for sc in scripts] == ["Draft", "Pickups", "Blue"]
    context = sm.build_context(scripts)
    heads = re.findall(r"=== SCRIPT (\w), ([A-Z ]+)", context)
    assert [(a, b.split()[-1]) for a, b in heads] == [("A", "SCREENPLAY"), ("B", "PICKUPS"), ("C", "REVISION")]


# ── the routes ───────────────────────────────────────────────────────────────

@pytest.fixture
def cut(redis, live_db, seed, as_user, monkeypatch):
    """A cut with a transcript, two scripts, and a signed-in editor."""
    from types import SimpleNamespace

    from apps.api.routers import ai as routes
    from apps.api.services import project_scripts

    owner = seed.user(name="Ed Editor")
    asset = seed.media(seed.project(owner), owner)
    [version] = seed.versions_of(asset)
    monkeypatch.setattr(ai.settings, "anthropic_api_key", "test")
    monkeypatch.setattr(routes, "_ready_transcript", lambda db, v: SimpleNamespace(
        segments=SEGMENTS, script_asset_ids=[], script_asset_id=None))
    draft, pickups = uuid.uuid4(), uuid.uuid4()
    long_scene = "INT. ROOM 1 - DAY\n" + "MAY\nAnd on it goes.\n" * 200 + "MAY\nThe very last line.\n"
    texts = {draft: ("Film - Blue", [long_scene, *(f"INT. ROOM {n} - DAY\nMAY\nLine {n}." for n in range(2, 101))]),
             pickups: ("Film - Pickups", [f"EXT. PIER {n} - DAY\nMAY\nPickup {n}." for n in range(1, 6)])}
    monkeypatch.setattr(project_scripts, "load_script", lambda db, project, sid, pages, kinds=None: texts[sid])
    url = f"/assets/{asset.id}/versions/{version.id}/transcript/script-map"
    return SimpleNamespace(client=as_user(owner), url=url, draft=str(draft), pickups=str(pickups), version=version)


def test_the_route_puts_the_original_first_and_maps(cut, monkeypatch):
    claude = Claude(monkeypatch)
    r = cut.client.post(cut.url, json={"script_asset_ids": [cut.pickups, cut.draft], "roles": ["pickups", "original"]})
    assert r.status_code == 202, r.text
    state = cut.client.get(cut.url).json()
    assert state["script_ids"] == [cut.draft, cut.pickups] and state["roles"] == ["original", "pickups"]
    assert state["status"] == "ready" and (state["completed"], state["total"]) == (105, 105)
    assert "The very last line." in claude.contexts[0][1]
    # Asked for again as it is, it's given as it is; `fresh` asks Claude again.
    asked = len(claude.asked)
    again = cut.client.post(cut.url, json={"script_asset_ids": [cut.draft, cut.pickups], "roles": ["original", "pickups"]})
    assert again.json()["status"] == "ready" and len(claude.asked) == asked
    cut.client.post(cut.url, json={"script_asset_ids": [cut.draft, cut.pickups], "roles": ["original", "pickups"], "fresh": True})
    assert len(claude.asked) == 2 * asked
    assert not sm.running(cut.version.id)


def test_an_older_page_that_says_no_roles_still_gets_the_order_right(cut, monkeypatch):
    Claude(monkeypatch)
    cut.client.post(cut.url, json={"script_asset_ids": [cut.pickups, cut.draft]})
    assert cut.client.get(cut.url).json()["scripts"] == ["Film - Blue", "Film - Pickups"]


@pytest.mark.parametrize("roles", [["original"], ["pickups", "pickups"], ["original", "original"], ["original", "sequel"]])
def test_there_is_one_original(cut, monkeypatch, roles):
    claude = Claude(monkeypatch)
    r = cut.client.post(cut.url, json={"script_asset_ids": [cut.pickups, cut.draft], "roles": roles})
    assert r.status_code == 422 and claude.asked == []


def test_a_running_map_is_not_started_twice(cut, monkeypatch):
    claude = Claude(monkeypatch)
    token = sm.claim(cut.version.id)
    r = cut.client.post(cut.url, json={"script_asset_ids": [cut.draft]})
    assert r.status_code == 202 and claude.asked == []
    sm.release(cut.version.id, token)
