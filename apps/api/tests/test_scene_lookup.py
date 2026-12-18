"""Finding a scene from a few words (fork)."""
from apps.api.services import scene_lookup as sl

SCENES = [
    {"key": "0|12|INT. SCHOOL GYM - DAY", "number": "12", "heading": "INT. SCHOOL GYM - DAY", "page": 9,
     "action": "Kids run laps while COACH blows a whistle. Max lags behind.", "text": ""},
    {"key": "0|23|INT. HALLWAY - NIGHT", "number": "23", "heading": "INT. HALLWAY - NIGHT", "page": 20,
     "action": "Max creeps past the trophy case, flashlight in hand.", "text": "MAX: Nobody will know."},
]


def test_words_find_the_scene_and_a_line_from_it():
    got = sl.search("Trophy case scene", [("s1", "Draft 3", SCENES, {})])
    assert got[0]["number"] == "23"
    assert got[0]["summary"].startswith("Max creeps past the trophy case")
    assert got[0]["written"] is False


def test_a_written_summary_wins_and_a_number_finds_its_scene():
    edits = {"0|12|INT. SCHOOL GYM - DAY": {"summary": "Max fails the fitness test."}}
    got = sl.search("sc 12", [("s1", "Draft 3", SCENES, edits)])
    assert got[0]["summary"] == "Max fails the fitness test." and got[0]["written"] is True


def test_nothing_for_words_not_there():
    assert sl.search("spaceship", [("s1", "Draft 3", SCENES, {})]) == []
