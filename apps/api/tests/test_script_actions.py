from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.services.script_actions import action_scenes
from apps.api.services.continuity import breakdown
from apps.api.routers import transcripts as routes


def test_action_paragraphs_have_sheet_keys_and_exclude_dialogue():
    pages = ["12 INT. KITCHEN - DAY 12\nA cup\nfalls.\n\nPAT\n(quietly)\nOh dear.\n\nIt breaks.\n\nEXT. STREET - DAY\nRain falls."]
    scenes = list(action_scenes(pages, "Script", 0, "a"))
    original = breakdown(pages, "Script", 0)
    assert [s["key"] for s in scenes] == [s["key"] for s in original]
    assert "paragraphs" not in original[0]
    assert [b["text"] for b in scenes[0]["blocks"]] == ["A cup falls.", "It breaks."]
    assert scenes[1]["blocks"][0]["text"] == "Rain falls."
    assert scenes[0]["blocks"][0]["id"] != next(action_scenes(pages, "Other", 0, "b"))["blocks"][0]["id"]


@patch.object(routes, "require_asset_access")
@patch.object(routes, "require_project_role")
@patch.object(routes, "_asset_and_version")
def test_placement_preserves_memory_and_rejects_stale_writes(find, role, access):
    db = MagicMock()
    find.return_value = (MagicMock(), MagicMock())
    t = SimpleNamespace(memory={"excluded": ["Music"]}, updated_at=datetime.now(timezone.utc),
                        segments=[{"start": 1}], status=SimpleNamespace(value="ready"))
    db.query.return_value.filter.return_value.with_for_update.return_value.first.return_value = t
    body = routes.ActionPosition(block="a"*64, scene="scene", revision="old", line=0, after=True)
    with pytest.raises(HTTPException) as exc:
        routes.move_script_action(None, None, body, db, None)
    assert exc.value.status_code == 409
    db.commit.assert_not_called()
    body.revision = t.updated_at.isoformat()
    result = routes.move_script_action(None, None, body, db, None)
    assert result["placements"]["scene/" + body.block] == {"start": 1, "after": True}
    body.line = None
    assert routes.move_script_action(None, None, body, db, None)["placements"] == {}
    body.line = 0
    body.companions = ["b"*64]
    moved = routes.move_script_action(None, None, body, db, None)["placements"]
    assert moved == {"scene/" + key*64: {"start": 1, "after": True} for key in ["a", "b"]}
    body.line = None
    body.hidden = True
    hidden = routes.move_script_action(None, None, body, db, None)["placements"]
    assert hidden == {k: {**v, "hidden": True} for k, v in moved.items()}
    body.hidden = False
    assert routes.move_script_action(None, None, body, db, None)["placements"] == moved
    body.hidden = None
    assert not routes.move_script_action(None, None, body, db, None)["placements"]
    assert t.memory["excluded"] == ["Music"]
    assert t.segments == [{"start": 1}]
    access.assert_called_with(db, find.return_value[0], None)
    role.assert_called_with(db, find.return_value[0].project_id, None, routes.ProjectRole.editor)


def test_typed_screenplay_reads_only_action_even_when_uppercase():
    elements = [{"type": "scene", "text": "Int. Office - day"},
                {"type": "action", "text": "ALARM"},
                {"type": "character", "text": "Sam"},
                {"type": "dialogue", "text": "Hello."},
                {"type": "scene", "text": "Ext. Yard - night"},
                {"type": "action", "text": "She runs."}]
    scenes = list(action_scenes([], "Original", 0, "abc", elements))
    assert [s["key"] for s in scenes] == ["0|1|INT. OFFICE - DAY", "0|2|EXT. YARD - NIGHT"]
    assert [[b["text"] for b in s["blocks"]] for s in scenes] == [["ALARM"], ["She runs."]]


def test_map_draft_and_transcript_draft_are_independent(live_db, seed, as_user, monkeypatch):
    from apps.api.models.screenplay import Screenplay
    from apps.api.models.transcript import Transcript, TranscriptStatus
    from apps.api.services import script_map

    owner = seed.user(name="Editor")
    asset = seed.media(seed.project(owner), owner)
    [version] = seed.versions_of(asset)
    drafts = [Screenplay(project_id=asset.project_id, doc={"elements": [
        {"type": "scene", "text": "INT. OFFICE - DAY"},
        {"type": "action", "text": text},
    ]}) for text in ["First draft.", "Later draft."]]
    live_db.add_all(drafts)
    live_db.flush()
    transcript = Transcript(version_id=version.id, status=TranscriptStatus.ready,
                            script_asset_ids=[str(drafts[0].id)], memory={"excluded": ["Music"]},
                            segments=[{"start": 1, "end": 2, "text": "Hello."}])
    live_db.add(transcript)
    live_db.flush()
    monkeypatch.setattr(script_map, "read_state", lambda _: {"script_ids": [str(drafts[1].id)]})
    client = as_user(owner)
    url = f"/assets/{asset.id}/versions/{version.id}/transcript/script-actions"
    assert client.get(url).json()["scenes"][0]["blocks"][0]["text"] == "First draft."
    block = client.get(url + "?mapped=true").json()["scenes"][0]["blocks"][0]
    assert block["text"] == "Later draft."
    body = {"block": block["id"], "scene": "map-A1", "line": 0, "revision": transcript.updated_at.isoformat()}
    result = client.patch(url, json=body)
    assert result.status_code == 200, result.text
    assert client.get(url + "?mapped=true").json()["placements"]["map-A1/" + block["id"]]["start"] == 1
    assert transcript.memory["excluded"] == ["Music"]

    # Relinking a transcript cannot substitute a different script for a saved sheet.
    from apps.api.models.continuity import ContinuityDoc
    from apps.api.services.continuity_sheet import SHEET_KEY

    sheet = {"version_id": str(version.id), "script_scenes": [{"script_index": 0, "script": "Other draft"}]}
    doc = ContinuityDoc(asset_id=asset.id, project_id=asset.project_id, edits={SHEET_KEY: sheet})
    live_db.add(doc)
    live_db.flush()
    assert client.get(url).json()["scenes"] == []
    doc.edits = {SHEET_KEY: {**sheet, "action_script_ids": [str(drafts[1].id)]}}
    live_db.flush()
    assert client.get(url).json()["scenes"][0]["blocks"][0]["text"] == "Later draft."


def test_wrapped_heading_and_action_like_heading_keep_the_sheet_keys():
    from apps.api.services.screenplay_text import pages
    elements = [
        {"type": "scene", "text": "INT. THE VERY LONG HALLWAY NEXT TO THE MAIN DEPARTURE TERMINAL - DAY"},
        {"type": "action", "text": "Ext. wall glimpsed."},
        {"type": "scene", "text": "INT. ROOM - NIGHT"},
        {"type": "action", "text": "She waits."},
    ]
    source = pages({"elements": elements})
    sheet = breakdown(source, "Film", 0)
    scenes = list(action_scenes(source, "Film", 0, "draft", elements))
    assert [s["key"] for s in scenes] == [sheet[0]["key"], sheet[2]["key"]]
    assert [s["blocks"][0]["text"] for s in scenes] == ["Ext. wall glimpsed.", "She waits."]
    elements.insert(3, {"type": "action", "text": "Footsteps."})
    changed = list(action_scenes(pages({"elements": elements}), "Film", 0, "draft", elements))
    assert changed[1]["blocks"][1]["id"] == scenes[1]["blocks"][0]["id"]


def test_retranscribe_keeps_only_this_cuts_action_and_reanchors_unique_lines(monkeypatch):
    from apps.api.models.transcript import Transcript
    from apps.api.services.transcript_memory import line_anchor
    from apps.api.tasks import transcription_tasks as tasks

    side = MagicMock()
    monkeypatch.setattr(tasks, "SessionLocal", lambda: side)
    pos = {"start": 1, "after": True, "anchor": line_anchor({"text": "Tea, please."})}
    cut = Transcript(memory={"script_positions": {"a": pos}, "excluded": ["Music"]})
    for starts, expected in [([1], 1), ([1.3], 1.3), ([2, 3], None)]:
        tasks._carry_over(None, cut, [{"start": t, "text": "Tea please"} for t in starts])
        assert cut.memory["script_positions"]["a"] == {**pos, "start": expected}
        assert cut.memory["excluded"] == ["Music"]
    side.query.return_value.join.return_value.filter.return_value.order_by.return_value.first.return_value = cut
    next_cut = Transcript(memory={})
    tasks._carry_over(None, next_cut, [{"start": 1, "text": "Tea please"}])
    assert "script_positions" not in next_cut.memory
    assert next_cut.memory["excluded"] == ["Music"]


def test_pdf_reader_removes_print_artifacts_without_changing_scene_or_placement_keys():
    import hashlib

    pages = ["40 EXT. HOUSE - DAY 40\nThey walk.\nYellow Rev. (08/06/26) 32.\n\n"
             "(earnest) Thanks for doing this.\n\nH\n\nShe waits.\n\n41 OMITTED 41\n\n"
             "42 INT. CAR - DAY 42\nThe engine revs.\n\nThe omitted pages fall out."]
    first, second = action_scenes(pages, "Script", 0, "s")
    assert [b["text"] for b in first["blocks"]] == ["They walk.", "She waits."]
    original = "s|" + first["key"] + "|0|They walk. Yellow Rev. (08/06/26) 32."
    assert first["blocks"][0]["id"] == hashlib.sha256(original.encode()).hexdigest()
    assert [b["text"] for b in second["blocks"]] == ["The engine revs.", "The omitted pages fall out."]
    assert [first["key"], second["key"]] == [s["key"] for s in breakdown(pages, "Script", 0)]


@pytest.mark.parametrize("marker", ["BLUE REVISION 9A.", "Pink Rev. 8/6/26", "32. YELLOW REV. (08/06/26)",
                                    "A41 OMITTED A41", "(CONTINUED)", "CONTINUED: (2)", "(MORE)"])
def test_pdf_reader_skips_production_markers(marker):
    scene = next(action_scenes(["INT. SET - DAY\n" + marker + "\n\nA door opens."], "Script", 0, "s"))
    assert [b["text"] for b in scene["blocks"]] == ["A door opens."]


def test_dialogue_matches_ignore_shared_phrases_and_isolated_insert():
    from apps.api.services.script_actions import dialogue_starts
    common = "Are you sure you really want to leave now"
    first = "Please leave the blue notebook on the kitchen table"
    second = "Take the last train"
    third = "We will meet tomorrow"
    dialogue = {"A": [common, first], "B": [common, second, third]}
    lines = [{"start": i, "text": text} for i, text in enumerate([common, second, first, second, third])]
    assert dialogue_starts(dialogue, lines) == {"A": 2, "B": 3}
    assert dialogue_starts(dialogue, lines[:2]) == {}
    assert dialogue_starts(dialogue, lines + [{"start": 8, "text": first}]) == {"B": 3}


def test_manual_break_survives_later_sheet_saves():
    from apps.api.services.continuity_sheet import blank_row, clean_rows
    original = blank_row(1, 12)
    [moved] = clean_rows([{**original, "start": 4}], [original])
    assert moved["by"]["start"] == "you"
    [again] = clean_rows([{**moved, "notes": "Hello"}], [moved])
    assert again["by"]["start"] == "you"


@pytest.mark.parametrize("typed", [True, False])
def test_action_sources_can_anchor_to_spoken_dialogue_without_exposing_it(typed):
    from apps.api.services.script_actions import dialogue_starts
    words = "We'll take the midnight train across the border."
    elements = [{"type": "scene", "text": "INT. STATION - NIGHT"},
                {"type": "action", "text": "Snow falls."},
                {"type": "character", "text": "SAM"}, {"type": "dialogue", "text": words}]
    pages = [] if typed else ["INT. STATION - NIGHT\nSnow falls.\n\nSAM\n" + words]
    dialogue = {}
    [scene] = action_scenes(pages, "Draft", 0, "doc", elements if typed else None, dialogue=dialogue)
    assert dialogue_starts(dialogue, [{"start": 8.25, "text": words.replace("'", "’")}]) == {scene["key"]: 8.25}
    assert [block["text"] for block in scene["blocks"]] == ["Snow falls."]
    assert words not in str(scene)
