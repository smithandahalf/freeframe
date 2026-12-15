"""Chat threads, pins and moments (fork)."""
import uuid
from types import SimpleNamespace

from apps.api.routers import chat


def test_a_moment_shows_with_its_time_and_label():
    out = chat._attachment_out({"type": "moment", "asset_id": "a", "project_id": "p", "name": "Cut v3", "t": 12.5,
                                "tc": "01:00:12:12", "label": "VFX AB_010"})
    assert out == {"type": "moment", "asset_id": "a", "project_id": "p", "name": "Cut v3", "t": 12.5,
                   "tc": "01:00:12:12", "label": "VFX AB_010"}


def test_a_new_message_can_be_a_reply():
    body = chat.NewMessage(body="Agreed", thread_id=uuid.uuid4())
    assert body.thread_id is not None
    assert chat.Attach(type="moment", asset_id=uuid.uuid4(), t=3.0).type == "moment"
