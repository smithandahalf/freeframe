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
