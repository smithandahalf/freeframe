"""Transcript memory (fork): people's work carries over to the next transcript."""
from apps.api.services import transcript_memory as tm


def seg(text, **kw):
    return {"start": 0.0, "end": 1.0, "text": text, **kw}


OLD = [
    seg("you sing to one smile that cheers you", speaker="MAYA", speaker_manual=True, speaker_confidence=1.0),
    seg("one face that lights when it leaves you", orig_text="one face that light when it leave you", edited=True),
    seg("um okay so where were we going with this"),
    seg("the traffic on the bridge was a nightmare tonight", speaker="JOHN", speaker_confidence=0.8),
]


def test_hand_work_carries_over_to_a_recut():
    memory = tm.remember({}, OLD)
    memory = tm.note_removed(memory, [OLD[2]])
    # The new longplay: reordered, words heard slightly differently.
    new = [
        seg("the traffic on the bridge was a nightmare tonight"),
        seg("one face that light when it leaves you"),
        seg("Um, okay, so where were we going with this?"),
        seg("You sing to one smile that cheers you."),
    ]
    out, counts = tm.carry_over(new, memory)
    assert counts == {"speakers": 1, "words": 1, "removed": 1}
    assert len(out) == 3
    assert out[0].get("speaker") is None  # auto speakers are matched again, not carried
    assert out[1]["text"] == "one face that lights when it leaves you" and out[1]["edited"]
    assert out[2]["speaker"] == "MAYA" and out[2]["speaker_manual"]


def test_fresh_forgets_everything():
    memory = {**tm.remember({}, OLD), "fresh": True}
    out, counts = tm.carry_over([seg("you sing to one smile that cheers you")], memory)
    assert out[0].get("speaker") is None and not any(counts.values())


def test_removed_speakers_stay_off_and_order_is_by_use():
    memory = tm.exclude_speaker({}, "Unknown")
    out, _ = tm.carry_over([seg("hello there friend of mine", speaker="Unknown")], memory)
    assert "speaker" not in out[0]
    assert tm.speakers_by_use([seg("a", speaker="B"), seg("b", speaker="A"), seg("c", speaker="A")]) == ["A", "B"]
    assert tm.exclude_speaker(memory, "unknown", on=False)["excluded"] == []
