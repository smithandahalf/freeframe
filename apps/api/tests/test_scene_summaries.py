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
