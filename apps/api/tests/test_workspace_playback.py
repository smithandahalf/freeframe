from types import SimpleNamespace as Obj
from unittest.mock import patch
from uuid import uuid4
import jwt
import pytest
from apps.api.services.auth_service import create_access_token
from fastapi import HTTPException
from fastapi.testclient import TestClient
from apps.api import workspace_playback as pb, workspace_speakers as ws


@pytest.fixture
def movie(mock_db):
    user = Obj(id=uuid4(), status="active", token_version=1)
    path = f"/playback/{uuid4()}/{uuid4()}/"
    ws.app.dependency_overrides[ws.get_db] = lambda: mock_db
    ws.app.dependency_overrides[ws.get_current_user] = lambda: user
    with patch.object(pb, "_ready_media_file", return_value=(Obj(asset_type=pb.AssetType.video),
              Obj(s3_key_processed="video", s3_key_download="processed/file.mp4", s3_key_raw="original"))) as check, \
         patch.object(pb, "get_user_by_id", return_value=user), patch.object(pb, "get_s3_client") as s3:
        try:
            client = TestClient(ws.app)
            client.headers["authorization"] = "Bearer " + create_access_token(str(user.id))
            res = client.post(path + "lease")
            assert res.status_code == 200
            client.headers["x-playback-ticket"] = res.headers["x-playback-ticket"]
            yield client, path, s3.return_value, check
        finally:
            ws.app.dependency_overrides.clear()


def test_each_request_checks_membership_and_scope(movie):
    client, path, s3, check = movie
    assert client.get(f"/playback/{uuid4()}/{uuid4()}/shot.mp4").status_code == 403
    check.side_effect = HTTPException(403)
    for name in ["master.m3u8", "0/seg_001.m4s", "shot.mp4"]:
        assert client.get(path + name).status_code == 403
    assert check.call_count == 4
    s3.get_object.assert_not_called()


def test_expired_or_missing(movie):
    client, path, s3, _ = movie
    token = client.headers.pop("x-playback-ticket")
    assert client.get(path+"shot.mp4").status_code == 401
    claims = jwt.decode(token, pb.settings.jwt_secret, audience=pb.AUD, algorithms=[pb.settings.jwt_algorithm])
    claims["exp"] = 1
    client.headers["x-playback-ticket"] = jwt.encode(claims, pb.settings.jwt_secret, algorithm=pb.settings.jwt_algorithm)
    assert client.get(path+"shot.mp4").status_code == 401
    s3.get_object.assert_not_called()


def test_range(movie):
    client, path, s3, _ = movie
    body = Obj(iter_chunks=lambda **kw: iter([b"ab"]), close=lambda: None)
    s3.get_object.return_value = dict(ContentLength=2, ContentRange="bytes 0-1/20", Body=body)
    res = client.get(path+"shot.mp4", headers={"Range":"bytes=0-1"})
    assert res.status_code == 206 and res.content == b"ab"
    assert res.headers["content-range"] == "bytes 0-1/20"
    assert "no-store" in res.headers["cache-control"]
    assert s3.get_object.call_args.kwargs["Key"] == "processed/file.mp4"
    assert client.get(path+"shot.mp4", headers={"Range":"bytes=0-1,9-10"}).status_code == 416
    assert client.get(path+"original.mov").status_code == 404


def test_relative_references_only(movie):
    client, path, s3, _ = movie
    for line, expected in [(b"0/playlist.m3u8",200),(b"https://example.org/movie",502),
                           (b'#EXT-X-KEY:METHOD=AES-128,URI="other"',502)]:
        s3.get_object.return_value = dict(ContentLength=len(line), Body=Obj(read=lambda:line, close=lambda:None))
        assert client.get(path+"master.m3u8").status_code == expected
    assert pb._manifest(b'#EXT-X-MAP:URI="init_0.mp4"\nseg_012.m4s', False)


def test_revoked_login_cannot_play_or_renew(movie):
    client, path, s3, _ = movie
    user = ws.app.dependency_overrides[ws.get_current_user]()
    user.token_version += 1
    assert client.post(path+"lease").status_code == 401
    assert client.get(path+"shot.mp4").status_code == 403
    s3.get_object.assert_not_called()


def test_no_raw_fallback_or_cross_version_redirect(movie):
    client, path, s3, check = movie
    obj, media = check.return_value
    for key in (None, media.s3_key_raw):
        media.s3_key_download = key
        assert client.get(path+"shot.mp4").status_code == 404
    s3.get_object.assert_not_called()
