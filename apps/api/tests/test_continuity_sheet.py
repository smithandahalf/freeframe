"""The continuity sheet (fork): proposed rows on the picture's cuts, cells
people typed kept, Claude's answers only where nobody typed."""
from apps.api.services import continuity_sheet as cs


def test_heading_splits_into_cells():
    assert cs.split_heading("INT. KITCHEN - NIGHT") == {"int_ext": "INT", "location": "Kitchen", "dn": "NIGHT"}
    assert cs.split_heading("EXT./INT. CAR - DAY")["int_ext"] == "INT/EXT"
    assert cs.split_heading("I/E HALLWAY")["location"] == "Hallway"


def _placed(key, a, b, heading="INT. ROOM - DAY", number="1", **kw):
    return {"key": key, "start": a, "end": b, "heading": heading, "number": number, "characters": ["ANNA"],
            "status": "in_cut", **kw}


def test_rows_snap_to_cuts_and_gaps_are_filled():
    shots = [{"a": 0, "b": 10, "clip": "1-1"}, {"a": 10, "b": 31, "clip": "1-2"}, {"a": 31, "b": 60, "clip": "2-1"},
             {"a": 60, "b": 100, "clip": "9-1"}]
    placed = [_placed("0|1|A", 0.5, 29.5), _placed("0|2|B", 32, 58, heading="EXT. PARK - NIGHT", number="2")]
    rows = cs.propose(placed, shots, [], 100)
    assert [(r["start"], r["end"]) for r in rows] == [(0, 31), (31, 60), (60, 100)]
    assert rows[1]["int_ext"] == "EXT" and rows[1]["location"] == "Park" and rows[1]["dn"] == "NIGHT"
    # The last 40 s had no placed scene: its clip names say scene 9.
    assert rows[2]["number"] == "9" and rows[2]["by"] == {"number": "clips"}


def test_the_same_scene_again_straight_after_is_one_row():
    rows = cs.propose([_placed("k", 0, 20), _placed("k~2", 22, 40, of="k")], [], [], 40)
    assert len(rows) == 1 and rows[0]["end"] == 40


def test_nothing_placed_gives_one_row():
    rows = cs.propose([], [], [], 50)
    assert len(rows) == 1 and (rows[0]["start"], rows[0]["end"]) == (0, 50)


def test_saving_keeps_claudes_text_the_page_hadnt_seen():
    current = [cs.blank_row(0, 10, id="r1", description="Anna cooks.", by={"description": "claude"})]
    sent = [{"id": "r1", "start": 0, "end": 10, "description": "", "notes": "check props", "by": {"notes": "you"}}]
    out = cs.clean_rows(sent, current, 100)
    assert out[0]["description"] == "Anna cooks." and out[0]["notes"] == "check props"


def test_typed_cells_are_never_overwritten():
    row = cs.blank_row(0, 10, location="My kitchen", description="", by={"location": "you"})
    cs.apply_description(row, {"description": "Anna cooks.", "location": "Kitchen", "int_ext": "int", "dn": "day",
                               "characters": ["ANNA", " "]})
    assert row["location"] == "My kitchen"
    assert row["description"] == "Anna cooks." and row["int_ext"] == "INT" and row["dn"] == "DAY"
    assert row["characters"] == ["ANNA"] and row["by"]["description"] == "claude"


def test_scripts_cells_stay_unless_asked_again():
    row = cs.blank_row(0, 10, location="Room", by={"location": "script"})
    cs.apply_description(row, {"location": "Bedroom"})
    assert row["location"] == "Room"
    cs.apply_description(row, {"location": "Bedroom"}, force=True)
    assert row["location"] == "Bedroom"
