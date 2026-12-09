"""Transcription (fork): captions, the dispatch to the Whisper worker, its
callback, the sweep, and the routes. Mock-DB, like conftest.

The Whisper worker itself (workers/transcriber) runs outside this stack and is
not imported here: these tests pin the contract it is held to instead, the task
name, queue, kwargs and the shape of the dict it returns.
"""
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from apps.api.models.asset import AssetType, ProcessingStatus
from apps.api.models.transcript import Transcript, TranscriptStatus
from apps.api.services.captions import to_srt, to_vtt
import apps.api.tasks.transcription_tasks as tt
import apps.api.routers.transcripts as tr

SEGMENTS = [
    {"start": 0.0, "end": 2.5, "text": "Hello there."},
    {"start": 3661.042, "end": 3662.5, "text": "An hour --> later\n\n"},
]


# ---------------------------------------------------------------- captions

def test_srt_numbers_cues_and_uses_commas():
    srt = to_srt(SEGMENTS)
    assert srt.startswith("1\n00:00:00,000 --> 00:00:02,500\nHello there.\n")
    assert "2\n01:01:01,042 --> 01:01:02,500\nAn hour -> later\n" in srt


def test_vtt_has_header_and_dots():
    vtt = to_vtt(SEGMENTS)
    assert vtt.startswith("WEBVTT\n")
    assert "00:00:00.000 --> 00:00:02.500\nHello there." in vtt
    # no blank line inside a cue
    assert "later\n\n\n" not in vtt


def test_clean_segments_drops_junk():
    raw = [
        {"start": "1.23456", "end": 2, "text": "  ok  "},
        {"start": 3, "end": 2, "text": "backwards"},
        {"start": 1, "end": 2, "text": "   "},
        {"end": 2, "text": "no start"},
        "not a dict",
    ]
    assert tt._clean_segments(raw) == [{"start": 1.235, "end": 2.0, "text": "ok"}]


# ---------------------------------------------------------------- dispatch

def _version(status=ProcessingStatus.ready):
    return SimpleNamespace(id=uuid.uuid4(), asset_id=uuid.uuid4(), processing_status=status)


def _db_for(asset, media_file, transcript=None):
    """A mock session answering Asset, MediaFile and Transcript lookups in turn."""
    db = MagicMock()
    answers = {"Asset": asset, "MediaFile": media_file, "Transcript": transcript}

    def query(model):
        q = MagicMock()
        q.filter.return_value = q
        q.first.return_value = answers.get(model.__name__)
        return q

    db.query.side_effect = query
    return db


def test_dispatch_sends_the_worker_contract():
    version = _version()
    asset = SimpleNamespace(asset_type=AssetType.video, project_id=uuid.uuid4())
    media = SimpleNamespace(s3_key_download="processed/x/download.mp4", s3_key_raw="raw/x/original.mov")
    db = _db_for(asset, media)

    with patch("apps.api.services.s3_service.generate_presigned_get_url", return_value="https://s3/x") as presign, \
         patch.object(tt.celery_app, "send_task") as send:
        transcript = tt.dispatch_transcription(db, version, requested_by="u1")

    assert presign.call_args.args[0] == "processed/x/download.mp4"
    name = send.call_args.args[0]
    kwargs = send.call_args.kwargs
    assert name == "freeframe.transcribe_audio"
    assert kwargs["queue"] == tt.settings.transcription_queue
    assert kwargs["kwargs"]["audio_url"] == "https://s3/x"
    assert set(kwargs["kwargs"]) == {"audio_url", "model", "language", "progress"}
    assert kwargs["kwargs"]["progress"] == {"version_id": str(version.id), "queue": "transcoding"}
    link = kwargs["link"]
    assert link.task == "save_transcript"
    assert link.args == (str(version.id),)
    assert link.options["queue"] == "transcoding"
    assert transcript.status == TranscriptStatus.queued


def test_dispatch_falls_back_to_the_master():
    asset = SimpleNamespace(asset_type=AssetType.audio)
    media = SimpleNamespace(s3_key_download=None, s3_key_raw="raw/x/original.wav")
    assert tt.audio_source_key(asset, media) == "raw/x/original.wav"


@pytest.mark.parametrize("asset_type,status", [
    (AssetType.image, ProcessingStatus.ready),
    (AssetType.video, ProcessingStatus.processing),
])
def test_dispatch_refuses_what_cannot_be_transcribed(asset_type, status):
    asset = SimpleNamespace(asset_type=asset_type)
    media = SimpleNamespace(s3_key_download=None, s3_key_raw="raw/x")
    with patch.object(tt.celery_app, "send_task") as send:
        with pytest.raises(tt.NotTranscribable):
            tt.dispatch_transcription(_db_for(asset, media), _version(status))
    send.assert_not_called()


def test_dispatch_records_a_broker_failure():
    asset = SimpleNamespace(asset_type=AssetType.video)
    media = SimpleNamespace(s3_key_download="d.mp4", s3_key_raw="r.mov")
    with patch("apps.api.services.s3_service.generate_presigned_get_url", return_value="https://s3/x"), \
         patch.object(tt.celery_app, "send_task", side_effect=ConnectionError("down")):
        transcript = tt.dispatch_transcription(_db_for(asset, media), _version())
    assert transcript.status == TranscriptStatus.failed
    assert "queue" in transcript.error


# ---------------------------------------------------------------- callback

def _saved(result):
    transcript = Transcript(version_id=uuid.uuid4(), status=TranscriptStatus.queued)
    db = MagicMock()
    db.query.return_value.filter.return_value.first.side_effect = [transcript, None]
    with patch.object(tt, "SessionLocal", return_value=db):
        tt.save_transcript(result, str(transcript.version_id))
    return transcript, db


def test_callback_stores_segments():
    transcript, db = _saved({"language": "en", "model": "mlx/whisper", "segments": SEGMENTS})
    assert transcript.status == TranscriptStatus.ready
    assert transcript.language == "en"
    assert transcript.segments[0] == {"start": 0.0, "end": 2.5, "text": "Hello there."}
    assert transcript.text.startswith("Hello there. An hour")
    db.commit.assert_called()
    db.close.assert_called_once()


@pytest.mark.parametrize("result", [{"error": "FFmpeg could not read the audio"}, None, "junk"])
def test_callback_records_failure(result):
    transcript, _ = _saved(result)
    assert transcript.status == TranscriptStatus.failed
    assert transcript.error


# ---------------------------------------------------------------- sweep

def test_sweep_is_a_no_op_when_disabled():
    with patch.object(tt.settings, "transcription_enabled", False), \
         patch.object(tt, "SessionLocal") as session:
        assert tt.dispatch_pending_transcriptions() == {"enabled": False}
    session.assert_not_called()


# ---------------------------------------------------------------- routes

A = uuid.uuid4()
V = uuid.uuid4()


def _asset():
    return SimpleNamespace(id=A, project_id=uuid.uuid4(), name="Hero Spot", deleted_at=None)


def test_get_transcript_uses_the_asset_gate(client, mock_db, auth_headers):
    def deny(*_a, **_k):
        raise HTTPException(status_code=403, detail="Access denied")

    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_asset_access", side_effect=deny):
        resp = client.get(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers)
    assert resp.status_code == 403


def test_get_transcript_without_one(client, mock_db, auth_headers):
    mock_db.first.return_value = None
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_asset_access"):
        resp = client.get(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.json()["status"] == "none"
    assert resp.json()["segments"] == []


def test_request_needs_editor(client, mock_db, auth_headers):
    def forbid(*_a, **_k):
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role", side_effect=forbid) as role, \
         patch.object(tt, "dispatch_transcription") as dispatch:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers)
    assert resp.status_code == 403
    assert role.call_args.args[3] == tr.ProjectRole.editor
    dispatch.assert_not_called()


def test_request_refused_when_not_set_up(client, mock_db, auth_headers):
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"), \
         patch.object(tr.settings, "transcription_enabled", False), \
         patch.object(tt, "dispatch_transcription") as dispatch:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers)
    assert resp.status_code == 409
    dispatch.assert_not_called()


def test_captions_export(client, mock_db, auth_headers):
    mock_db.first.return_value = SimpleNamespace(status=TranscriptStatus.ready, segments=SEGMENTS)
    with patch.object(tr, "_asset_and_version",
                      return_value=(_asset(), SimpleNamespace(id=V, version_number=2))), \
         patch.object(tr, "require_asset_access"):
        resp = client.get(f"/assets/{A}/versions/{V}/captions?format=vtt", headers=auth_headers)
    assert resp.status_code == 200
    assert resp.text.startswith("WEBVTT")
    assert "Hero Spot v2.vtt" in resp.headers["content-disposition"]


# ---------------------------------------------------------------- language

@pytest.mark.parametrize("picked,default,sent", [
    (tt._DEFAULT, "en", "en"),      # automatic job: the server default
    (tt._DEFAULT, "", None),        # default left empty: detect
    ("auto", "en", None),           # a person asked for detection
    ("ES", "en", "es"),             # a person picked Spanish
])
def test_language_resolution(picked, default, sent):
    with patch.object(tt.settings, "whisper_language", default):
        assert tt.resolve_language(picked) == sent


def test_language_must_be_a_code():
    with pytest.raises(ValueError):
        tt.resolve_language("english; rm -rf")


def test_picked_language_reaches_the_worker():
    asset = SimpleNamespace(asset_type=AssetType.video)
    media = SimpleNamespace(s3_key_download="d.mp4", s3_key_raw="r.mov")
    with patch("apps.api.services.s3_service.generate_presigned_get_url", return_value="https://s3/x"), \
         patch.object(tt.celery_app, "send_task") as send:
        tt.dispatch_transcription(_db_for(asset, media), _version(), language="fr")
    assert send.call_args.kwargs["kwargs"]["language"] == "fr"


def test_request_passes_the_picked_language(client, mock_db, auth_headers):
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"), \
         patch.object(tr.settings, "transcription_enabled", True), \
         patch.object(tt, "dispatch_transcription",
                      return_value=Transcript(status=TranscriptStatus.queued)) as dispatch:
        resp = client.post(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers,
                           json={"language": "auto"})
    assert resp.status_code == 202
    assert dispatch.call_args.kwargs["language"] == "auto"


def test_request_refuses_a_bad_language(client, mock_db, auth_headers):
    with patch.object(tr, "_asset_and_version", return_value=(_asset(), SimpleNamespace(id=V))), \
         patch.object(tr, "require_project_role"), \
         patch.object(tr.settings, "transcription_enabled", True), \
         patch.object(tt, "dispatch_transcription", side_effect=ValueError("Not a language code")):
        resp = client.post(f"/assets/{A}/versions/{V}/transcript", headers=auth_headers,
                           json={"language": "xx-1"})
    assert resp.status_code == 400



# ---------------------------------------------------------------- progressive lines

def _appending(transcript, segments, progress):
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = transcript
    with patch.object(tt, "SessionLocal", return_value=db):
        tt.append_transcript_segments(str(transcript.version_id), segments, progress)
    return db


def test_partial_lines_are_appended_while_queued():
    t = Transcript(version_id=uuid.uuid4(), status=TranscriptStatus.queued,
                   segments=[{"start": 0.0, "end": 4.0, "text": "First."}])
    db = _appending(t, [
        {"start": 3.0, "end": 4.0, "text": "repeat of the overlap"},
        {"start": 4.1, "end": 6.0, "text": "Second."},
    ], 0.4)
    assert [s["text"] for s in t.segments] == ["First.", "Second."]
    assert t.progress == 0.4
    assert t.text == "First. Second."
    db.commit.assert_called_once()


@pytest.mark.parametrize("status", [TranscriptStatus.ready, TranscriptStatus.failed])
def test_late_partial_lines_are_dropped(status):
    t = Transcript(version_id=uuid.uuid4(), status=status, segments=[{"start": 0.0, "end": 1.0, "text": "Done."}])
    db = _appending(t, [{"start": 2.0, "end": 3.0, "text": "late"}], 0.9)
    assert [s["text"] for s in t.segments] == ["Done."]
    db.commit.assert_not_called()


def test_final_answer_clears_progress():
    transcript, _ = _saved({"language": "en", "model": "m", "segments": SEGMENTS})
    assert transcript.progress is None


def test_repeat_loops_are_dropped():
    raw = [
        {"start": 0, "end": 2, "text": "Where were you?"},
        {"start": 2, "end": 4, "text": "where were you"},      # identical to the line before
        {"start": 5, "end": 6, "text": "Thank you."},
        {"start": 7, "end": 8, "text": "Okay."},
        {"start": 9, "end": 10, "text": "Thank you."},
        {"start": 11, "end": 12, "text": "Okay."},
        {"start": 13, "end": 14, "text": "Thank you."},         # third time in 30 s
        {"start": 60, "end": 61, "text": "Thank you."},         # much later: fine
    ]
    texts = [s["text"] for s in tt._clean_segments(raw)]
    assert texts == ["Where were you?", "Thank you.", "Okay.", "Thank you.", "Okay.", "Thank you."]
