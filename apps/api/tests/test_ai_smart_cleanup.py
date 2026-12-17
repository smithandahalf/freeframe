"""Smart cleanup (fork): what Claude suggests is checked before it's shown."""
import pytest

from apps.api.services import ai, smart_cleanup as sc

SEGS = [
    {"start": 0, "end": 2, "text": "Rolling. Action!"},
    {"start": 2, "end": 4, "text": "Where were you last night?", "speaker": "HARRY"},
    {"start": 4, "end": 6, "text": "Out.", "speaker": "MAY", "speaker_manual": True},
    {"start": 6, "end": 8, "text": "Love is in the air, everywhere I look around"},
]


def test_suggestions_are_checked_and_trimmed():
    raw = [
        {"i": 0, "remove": True, "reason": "slate", "confidence": 0.95},
        {"i": 1, "speaker": "HARRY", "confidence": 0.9},          # already HARRY: nothing to do
        {"i": 2, "speaker": "Harry", "confidence": 0.7},          # set by hand: left alone
        {"i": 3, "speaker": "may", "remove": True, "reason": "lyrics", "confidence": 2},
        {"i": 99, "remove": True},                                # no such line
        {"i": "x", "remove": True},                               # unreadable
        {"i": 1, "speaker": "ZORRO"},                             # not in the cast
    ]
    out = sc.clean_suggestions(raw, SEGS, {"HARRY", "MAY"})
    assert [(s["i"], s["speaker"], s["remove"], s["confidence"]) for s in out] == [
        (0, None, True, 0.95),
        (3, "MAY", True, 1.0),
    ]


def test_context_lists_cast_dialogue_and_music():
    ctx = sc.build_context(
        [{"character": "HARRY", "text": "Where were you?", "page": 12}],
        [{"start": 61.5, "end": 125.0, "title": "Love is in the air"}],
    )
    assert "CAST: HARRY" in ctx
    assert "p.12 HARRY: Where were you?" in ctx
    assert "0:01:01.50–0:02:05.00 Love is in the air" in ctx


def test_answers_are_read_with_or_without_a_fence():
    assert ai.parse_json('{"lines": []}') == {"lines": []}
    assert ai.parse_json('Here:\n```json\n{"lines": [{"i": 1}]}\n```') == {"lines": [{"i": 1}]}
    with pytest.raises(ai.AiError):
        ai.parse_json("sorry, no")


def test_not_set_up_says_so(monkeypatch):
    monkeypatch.setattr(ai.settings, "anthropic_api_key", "")
    assert not ai.enabled()
    with pytest.raises(ai.AiError):
        ai.ask_json("s", "", "p")


def test_scenes_are_found_numbered_or_not():
    from apps.api.services.script_match import parse_scenes
    pages = [
        "12 INT. DINER - NIGHT 12\nHARRY\nWhere were you last night?\nMAY\nOut.\n",
        "EXT. PIER - DAY\nHARRY\nThe coin. Where is it?\n",
    ]
    scenes = parse_scenes(pages)
    assert [(s["n"], s["heading"], s["page"]) for s in scenes] == [
        (1, "INT. DINER - NIGHT", 1), (2, "EXT. PIER - DAY", 2)]
    assert scenes[0]["characters"] == ["Harry", "May"]


def test_script_map_answers_cover_every_scene():
    from apps.api.services import script_map as sm
    scripts = [
        {"name": "Script", "scenes": [{"n": 1, "heading": "INT. DINER", "page": 1, "characters": [], "text": ""},
                                      {"n": 2, "heading": "EXT. PIER", "page": 2, "characters": [], "text": ""}]},
        {"name": "Reshoots", "scenes": [{"n": 1, "heading": "INT. CAR", "page": 1, "characters": [], "text": ""}]},
    ]
    raw = [
        {"id": "A1", "status": "in_cut", "start": 10, "end": 9999, "confidence": 0.9},
        {"id": "B1", "status": "in_cut", "start": 50, "end": 80, "relation": "replaces", "other": "A2"},
        {"id": "ZZ", "status": "in_cut"},
    ]
    out = sm.tidy(raw, scripts, duration=600)
    assert [(s["id"], s["status"], s["start"], s["end"], s["relation"], s["other"]) for s in out] == [
        ("A1", "in_cut", 10.0, 600, "original", None),
        ("A2", "unknown", None, None, "original", None),
        ("B1", "in_cut", 50.0, 80.0, "replaces", "A2"),
    ]


def test_an_unreadable_answer_splits_the_chunk(monkeypatch):
    """A chunk whose answer is cut off is asked about in halves (fork); a few
    lines that still can't be read are left out, not the whole job."""
    from apps.api.services import ai, smart_cleanup

    states = []
    monkeypatch.setattr(smart_cleanup, "write_state", lambda v, s: states.append(dict(s)))
    asked = []

    def fake(system, ctx, prompt, **kw):
        n = sum(1 for ln in prompt.splitlines() if "|" in ln)
        asked.append(n)
        if n > 60:
            raise ai.AiUnreadable("cut off")
        return {"lines": []}

    monkeypatch.setattr(ai, "ask_json", fake)
    segments = [{"text": f"line {i}", "start": i, "end": i + 1, "speaker": "A"} for i in range(220)]
    smart_cleanup.run("v1", segments, [], [])
    assert states[-1]["status"] == "ready"
    # 220 -> 110 -> 55: every line is answered in a stretch Claude could read.
    assert asked == [220, 110, 55, 55, 110, 55, 55]
    assert not states[-1].get("note")
