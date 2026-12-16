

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
