"""Live co-writing (fork): two writers' element ops merge."""
from apps.api.services.screenplay_merge import apply_ops

DOC = {"title_page": {"title": "X"}, "elements": [
    {"id": "a", "type": "scene", "text": "INT. DINER - NIGHT"},
    {"id": "b", "type": "action", "text": "Rain."},
    {"id": "c", "type": "character", "text": "MAYA"},
    {"id": "d", "type": "dialogue", "text": "You said nine."},
]}


def ids(doc):
    return [e["id"] for e in doc["elements"]]


def test_two_writers_in_different_lines_both_land():
    # Writer 1 changed b; writer 2 (already saved) added e after d.
    now = apply_ops(DOC, [{"op": "upsert", "el": {"id": "e", "type": "action", "text": "She leaves."}, "after": "d"}])
    merged = apply_ops(now, [{"op": "upsert", "el": {"id": "b", "type": "action", "text": "Rain hammers the glass."}}])
    assert ids(merged) == ["a", "b", "c", "d", "e"]
    assert merged["elements"][1]["text"] == "Rain hammers the glass."


def test_insert_after_a_deleted_line_and_moves():
    now = apply_ops(DOC, [{"op": "delete", "id": "b"}])
    merged = apply_ops(now, [{"op": "upsert", "el": {"id": "x", "type": "action", "text": "New."}, "after": "b"}])
    assert "x" in ids(merged)
    moved = apply_ops(DOC, [{"op": "upsert", "el": DOC["elements"][0], "after": "d", "move": True}])
    assert ids(moved) == ["b", "c", "d", "a"]


def test_meta_and_never_empty():
    out = apply_ops(DOC, [{"op": "meta", "locked": True, "title_page": {"title": "Y"}}] + [{"op": "delete", "id": i} for i in "abcd"])
    assert out["locked"] is True and out["title_page"]["title"] == "Y"
    assert len(out["elements"]) == 1
