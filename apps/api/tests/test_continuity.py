"""Continuity (fork): scenes from the script, placed by the transcript."""
from apps.api.services import continuity as c

ORIGINAL = ["""
1 INT. DINER - NIGHT 1
Rain against the glass. Maya waits.
MAYA
You said you'd be here at nine, and you weren't.
JOHN
The traffic on the bridge was a total nightmare tonight.

2 EXT. PIER - DAY 2
John hides the case under the boards.
JOHN
Nobody is going to find this down here, nobody at all.
""", """
3 INT. CAR - NIGHT 3
MAYA
Where were you last night when the money went missing?
JOHN
I told you already, I was at my brother's place all night.
"""]

RESHOOT = ["""
INT. CAR - DAY
MAYA
Tell me where you really were last night, John, the truth.
JOHN
Fine. I was at the pier the whole night, are you happy now?
"""]


def _seg(t, text):
    return {"start": t, "end": t + 3, "text": text}


def test_breakdown_reads_numbers_day_night_and_people():
    scenes = c.breakdown(ORIGINAL, "Script", 0)
    assert [(s["number"], s["heading"], s["dn"] if "dn" in s else c.day_night(s["heading"])) for s in scenes] == [
        ("1", "INT. DINER - NIGHT", "NIGHT"), ("2", "EXT. PIER - DAY", "DAY"), ("3", "INT. CAR - NIGHT", "NIGHT")]
    assert scenes[0]["characters"] == ["Maya", "John"]
    assert scenes[0]["action"] == "Rain against the glass. Maya waits."
    assert scenes[2]["page"] == 2


def test_cut_order_omitted_and_reshoot():
    segments = [
        _seg(10, "You said you'd be here at nine and you weren't"),
        _seg(14, "The traffic on the bridge was a total nightmare tonight"),
        _seg(40, "Tell me where you really were last night John the truth"),
        _seg(44, "Fine I was at the pier the whole night are you happy now"),
    ]
    rows = c.build([{"name": "Script", "pages": ORIGINAL}, {"name": "Reshoots", "pages": RESHOOT}], segments, 60)
    by = {(r["script_index"], r["heading"]): r for r in rows}
    assert by[(0, "INT. DINER - NIGHT")]["status"] == "in_cut"
    assert by[(0, "INT. DINER - NIGHT")]["start"] == 10 and by[(0, "INT. DINER - NIGHT")]["end"] == 40
    assert by[(0, "EXT. PIER - DAY")]["status"] == "omitted"
    assert by[(0, "INT. CAR - NIGHT")]["status"] == "omitted"
    re = by[(1, "INT. CAR - DAY")]
    assert re["status"] == "reshoot" and re["replaces"] == "3" and re["start"] == 40 and re["end"] == 60
