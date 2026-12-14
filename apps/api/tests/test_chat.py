"""Chat (fork)."""
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from apps.api.models.chat import ChatChannel, ChatGuest, ChatMember, ChatMessage
from apps.api.routers import chat


def test_channel_names_are_slugs():
    assert chat._slug("VFX & Turnover!") == "vfx-turnover"
    assert chat._slug("   ") == "channel"


def test_a_message_goes_to_everyone_in_the_channel_and_keeps_only_real_mentions(client, mock_db, auth_headers):
    pid, cid = uuid.uuid4(), uuid.uuid4()
    ch = ChatChannel(id=cid, project_id=pid, kind="project", name="general", topic="")
    member, outsider = uuid.uuid4(), uuid.uuid4()
    mock_db.first.return_value = ch
    sent = []
    with patch.object(chat, "require_project_role"), \
            patch.object(chat, "_audience", return_value=[member]), \
            patch.object(chat, "publish_sync", side_effect=lambda name, t, p: sent.append((name, p))), \
            patch.object(chat, "_messages", side_effect=lambda db, ms: [{"id": str(ms[0].id), "mentions": ms[0].data.get("mentions", [])}]):
        r = client.post(f"/chat/channels/{cid}/messages", headers=auth_headers,
                        json={"body": "  look at AB_010 @Mia  ", "mentions": [str(member), str(outsider)]})
    assert r.status_code == 201, r.text
    msg = next(c.args[0] for c in mock_db.add.call_args_list if isinstance(c.args[0], ChatMessage))
    assert msg.body == "look at AB_010 @Mia" and msg.data == {"mentions": [str(member)]}
    assert {name for name, _p in sent} == {f"chat-user:{member}", f"chat-ch:{cid}"}
    assert all(p["kind"] == "message" and p["channel_id"] == str(cid) for _n, p in sent)
    assert ch.last_message_at is not None


def test_only_the_writer_changes_a_message(mock_db):
    m = ChatMessage(id=uuid.uuid4(), channel_id=uuid.uuid4(), user_id=uuid.uuid4(), body="hi", data={})
    mock_db.first.return_value = m
    try:
        chat._own(mock_db, m.id, f"u:{uuid.uuid4()}")
        raise AssertionError("should refuse")
    except chat.HTTPException as e:
        assert e.status_code == 403


def test_a_guest_needs_their_own_key(mock_db):
    invite = SimpleNamespace(id=uuid.uuid4(), channel_id=uuid.uuid4())
    ch = ChatChannel(id=invite.channel_id, project_id=uuid.uuid4(), kind="project", name="general")
    g = ChatGuest(id=uuid.uuid4(), channel_id=ch.id, invite_id=invite.id, name="Composer", key_hash=chat._hash("right"))
    with patch.object(chat, "_invite", return_value=(invite, ch)):
        mock_db.first.return_value = g
        assert chat._guest(mock_db, "tok", f"{g.id}.right")[0] is g
        for cred in (f"{g.id}.wrong", "junk", None):
            try:
                chat._guest(mock_db, "tok", cred)
                raise AssertionError("should refuse")
            except chat.HTTPException as e:
                assert e.status_code == 401
        g.removed_at = datetime.now(timezone.utc)
        try:
            chat._guest(mock_db, "tok", f"{g.id}.right")
            raise AssertionError("a removed guest is out")
        except chat.HTTPException as e:
            assert e.status_code == 401


def test_reading_moves_forward_only(mock_db):
    ch = ChatChannel(id=uuid.uuid4(), kind="project", name="general")
    user = SimpleNamespace(id=uuid.uuid4())
    later = datetime(2026, 12, 14, 10, tzinfo=timezone.utc)
    row = ChatMember(channel_id=ch.id, user_id=user.id, last_read_at=later)
    mock_db.first.return_value = row
    chat._mark_read(mock_db, ch, user, datetime(2026, 12, 14, 9, tzinfo=timezone.utc))
    assert row.last_read_at == later


def test_attachments_must_be_this_chats_files_or_this_projects_items(mock_db):
    from apps.api.models.asset import Asset

    pid = uuid.uuid4()
    ch = ChatChannel(id=uuid.uuid4(), project_id=pid, kind="project", name="general")
    ok = chat.Attach(type="file", key=f"chat/{ch.id}/x/notes.pdf", name="notes.pdf", size=10, mime="application/pdf")
    assert chat._attachments_in(mock_db, ch, [ok])[0]["key"].startswith(f"chat/{ch.id}/")
    for bad in (chat.Attach(type="file", key=f"chat/{uuid.uuid4()}/x/a.pdf"), chat.Attach(type="file", key="raw/secret.mov")):
        try:
            chat._attachments_in(mock_db, ch, [bad])
            raise AssertionError("should refuse")
        except chat.HTTPException as e:
            assert e.status_code == 422
    other = Asset(id=uuid.uuid4(), project_id=uuid.uuid4(), name="Other film cut")
    mock_db.first.return_value = other
    try:
        chat._attachments_in(mock_db, ch, [chat.Attach(type="asset", asset_id=other.id)])
        raise AssertionError("should refuse an item of another project")
    except chat.HTTPException as e:
        assert e.status_code == 422


def test_files_that_could_run_in_a_browser_only_download():
    with patch("apps.api.services.s3_service.generate_presigned_get_url", side_effect=lambda key, **kw: f"u?{kw.get('response_content_type')}"):
        page = chat._attachment_out({"type": "file", "key": "chat/x/a.html", "name": "a.html", "mime": "text/html", "size": 3})
        pic = chat._attachment_out({"type": "file", "key": "chat/x/a.png", "name": "a.png", "mime": "image/png", "size": 3})
    assert page["url"] is None and page["download"].endswith("application/octet-stream")
    assert pic["url"].endswith("image/png")
