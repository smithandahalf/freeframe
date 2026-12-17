"""The Speakers window (fork): several speakers removed, merged or put back in one save."""
import uuid
from types import SimpleNamespace
from unittest.mock import patch

from apps.api.routers import transcripts as tr


def test_remove_and_merge_in_one_save(client, auth_headers):
    segs = [{"speaker": "Speaker 1", "text": "a"}, {"speaker": "Speaker 3", "text": "b"},
            {"speaker": "BOB", "text": "c", "speaker_confidence": 0.4}, {"speaker": "ANNA", "text": "d"}]
    t = SimpleNamespace(memory={})
    saved = {}

    def save(db, transcript, segments):
        saved["segments"] = segments
        return {"ok": True}

    with patch.object(tr, "_editable", return_value=(t, segs)), patch.object(tr, "_save", side_effect=save), \
            patch.object(tr.tm, "exclude_speaker", side_effect=lambda m, n, on: {**m, n: on}):
        a, v = uuid.uuid4(), uuid.uuid4()
        r = client.post(f"/assets/{a}/versions/{v}/transcript/speakers/batch", headers=auth_headers,
                        json={"remove": ["BOB"], "merge": ["Speaker 1", "Speaker 3"], "into": "ANNA"})
    assert r.status_code == 200
    out = saved["segments"]
    assert [s.get("speaker") for s in out] == ["ANNA", "ANNA", None, "ANNA"]
    assert out[0]["speaker_manual"] is True and "speaker_confidence" not in out[2]
    assert t.memory == {"BOB": True}


def test_merging_needs_a_name(client, auth_headers):
    with patch.object(tr, "_editable", return_value=(SimpleNamespace(memory={}), [])):
        r = client.post(f"/assets/{uuid.uuid4()}/versions/{uuid.uuid4()}/transcript/speakers/batch", headers=auth_headers,
                        json={"merge": ["Speaker 1"]})
    assert r.status_code == 422
