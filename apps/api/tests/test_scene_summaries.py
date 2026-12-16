"""Scene summaries (fork): numbered, with what the cut itself says."""
from unittest.mock import patch

from apps.api.services import ai, continuity


def _row(key, heading, text="", start=None, end=None):
    return {"key": key, "number": key.split("|")[1], "heading": heading, "characters": ["MAYA"], "text": text,
            "start": start, "end": end}


def test_answers_come_back_by_number_not_by_key():
    rows = [_row("0|1|INT. DINER  – NIGHT", "INT. DINER  – NIGHT", "Maya waits."), _row("0|2|EXT. ROAD - DAY", "EXT. ROAD - DAY", "Jack drives.")]
    with patch.object(ai, "ask_json", return_value={"summaries": {"1": "Maya waits for Jack.", "2": "Jack drives to her."}}) as ask:
        out = continuity.write_summaries(rows)
    assert out == {rows[0]["key"]: "Maya waits for Jack.", rows[1]["key"]: "Jack drives to her."}
    assert "#1 1 INT. DINER" in ask.call_args.args[2]


def test_a_list_answer_is_read_too():
    rows = [_row("0|1|INT. A", "INT. A", "x")]
    with patch.object(ai, "ask_json", return_value={"summaries": [{"n": 1, "summary": "Something happens."}]}):
        assert continuity.write_summaries(rows) == {"0|1|INT. A": "Something happens."}


def test_the_cut_says_what_was_said_and_which_clips():
    rows = [_row("0|1|INT. A", "INT. A", "x", 10.0, 20.0), _row("0|2|INT. B", "INT. B", "y")]
    segs = [{"start": 5, "text": "before"}, {"start": 12, "text": "Where were you?"}, {"start": 19.5, "text": "Out."}, {"start": 21, "text": "after"}]
    clips = [{"a": 9, "b": 15, "clip": "1A-3"}, {"a": 15, "b": 20, "clip": "1B-2"}, {"a": 20, "b": 30, "clip": "2-1"}]
    ctx = continuity.cut_context(rows, segs, clips, {"0|2|INT. B": {"notes": "Moved earlier"}})
    assert ctx["0|1|INT. A"] == {"said": "Where were you? Out.", "clips": ["1A-3", "1B-2"]}
    assert ctx["0|2|INT. B"] == {"notes": "Moved earlier"}
    prompt = continuity.summary_prompt(rows, ctx)
    assert "In the cut: Where were you? Out." in prompt and "Clips: 1A-3, 1B-2" in prompt and "Editor's notes: Moved earlier" in prompt


def test_rows_combine_into_a_scene_of_the_cuts_own():
    rows = [
        {"key": "a", "number": "12", "heading": "INT. DINER - NIGHT", "dn": "NIGHT", "eighths": 8, "characters": ["MAYA"], "start": 10.0, "end": 20.0, "seq": 12},
        {"key": "b", "number": "80", "heading": "EXT. ROAD - DAY", "dn": "DAY", "eighths": 4, "characters": ["JACK"], "start": 20.0, "end": 26.0, "seq": 80},
        {"key": "c", "number": "13", "heading": "INT. CAR - NIGHT", "dn": "NIGHT", "eighths": 3, "characters": [], "start": 26.0, "end": 30.0, "seq": 13},
    ]
    g = {"id": "g1", "keys": ["a", "b"], "number": "12X", "summary": "Maya remembers the road."}
    out = continuity.combine(rows, [g])
    assert [r["key"] for r in out] == ["grp:g1", "c"]
    s = out[0]
    assert s["number"] == "12X" and (s["start"], s["end"]) == (10.0, 26.0) and s["eighths"] == 12
    assert s["heading"] == "INT. DINER - NIGHT / EXT. ROAD - DAY" and s["edit"]["summary"] == "Maya remembers the road."
    assert [m["number"] for m in s["members"]] == ["12", "80"]
    # No longer one after another (after a rebuild): shown as they are.
    assert [r["key"] for r in continuity.combine(rows, [{"id": "g2", "keys": ["a", "c"]}])] == ["a", "b", "c"]


def test_only_people_who_speak_are_the_cast():
    page = "\n".join([
        "12 INT. MERKE'S BATHROOM - NIGHT",
        "Rain on the window.",
        "A CRACK OF THUNDER.",
        "The lights flicker.",
        "MERKE",
        "Who's there?",
        "COLE (V.O.)",
        "Just me.",
        "H",
        "IT",
    ])
    sc = continuity.breakdown([page], "Script", 0)[0]
    assert sc["characters"] == ["Merke", "Cole"]
