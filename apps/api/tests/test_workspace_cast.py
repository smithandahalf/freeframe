from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from apps.api import workspace_speakers as ws
from apps.api import workspace_cast as lib


@pytest.fixture
def library(mock_db, tmp_path, monkeypatch):
    path = tmp_path / "cast.sqlite"
    monkeypatch.setenv("FF_CAST_DB", str(path))
    user = SimpleNamespace(id=uuid4())
    project = uuid4()
    ws.app.dependency_overrides[ws.get_db] = lambda: mock_db
    ws.app.dependency_overrides[ws.get_current_user] = lambda: user
    with patch.object(lib, "require_project_role") as role, patch(
        "apps.api.routers.transcripts._asset_and_version", return_value=(SimpleNamespace(project_id=project), None)
    ):
        try:
            yield TestClient(ws.app), dict(project=str(project), owner=str(user.id)), role, path
        finally:
            ws.app.dependency_overrides.clear()


def test_cutover_requires_restored_library_and_preserves_decisions(library, monkeypatch):
    from io import BytesIO
    from tools.workspace_snapshot import snapshot

    client, base, _, path = library
    version = str(uuid4())
    cut = dict(asset=str(uuid4()), version=version, analysis='c'*64, expected=0,
               labels={'F7': 'Pilot', 'V3': 'Guide'}, moments={}, references={},
               decisions=[dict(id='F2', action='omit', name='', at=2, sample=[1, 2])])
    row = dict(id='a'*32, kind='voice', name='Guide', expected=0)
    request = dict(**base, version=version)
    original = client.post('/characters', json={**request, 'snapshot': cut, 'changes': [row]}).json()
    assert original['cuts'][0]['labels'] == cut['labels']
    backup = BytesIO()
    snapshot(path, backup, lib.decrypt_password)
    target = path.with_name('restored.sqlite')
    monkeypatch.setenv('FF_CAST_DB', str(target))
    monkeypatch.setenv('FF_CAST_REQUIRE_EXISTING', '1')
    with pytest.raises(RuntimeError, match='Cannot verify'), TestClient(ws.app):
        pytest.fail('Missing database must stop startup')
    assert not target.exists()
    target.write_bytes(backup.getvalue())
    with patch.object(lib, 'decrypt_password', side_effect=ValueError('wrong key')):
        with pytest.raises(RuntimeError, match='Cannot verify'), TestClient(ws.app):
            pytest.fail('Incompatible key must stop startup')
    with TestClient(ws.app) as restored:
        assert restored.post('/characters', json=request).json() == original
        updated = dict(row, name='Navigator', expected=1)
        assert restored.post('/characters', json={**request, 'changes': [updated]}).json()['generation'] == 2
    # Rehearse rollback without copying anything over the original.
    monkeypatch.setenv('FF_CAST_DB', str(path))
    assert client.post('/characters', json=request).json() == original


def test_old_devices_cannot_replace_newer_choices_or_resurrect_unlinks(library):
    client, base, role, path = library
    assert client.get('/health').status_code == 200
    def post(rows):
        return client.post('/characters', json={**base, 'changes': rows}).json()
    row = dict(id='a'*32, kind='voice', name='Fictional Navigator', expected=0)
    saved = post([row, dict(row,kind='face')])
    assert len(saved['links']) == saved['generation'] == 2
    assert post([row]) == saved
    assert role.call_args.args[-1] == ws.ProjectRole.editor
    assert b'Fictional Navigator' not in path.read_bytes()
    new = post([dict(row,expected=1,name='Guide')])
    assert new['generation'] == 3
    assert post([row])['conflicts'] == ['voice'+row['id']]
    post([dict(row,name='',expected=3)])
    assert post([row])['generation'] == 4
    assert next(l for l in post([])['links'] if l['kind']=='voice')['name'] == ''
    assert not client.post('/characters',json={**base,'project':str(uuid4())}).json()['links']


def test_legacy_labels_and_decisions_are_scoped_to_exact_analysis(library):
    client, base, _, _ = library
    version = str(uuid4())
    cut = dict(asset=str(uuid4()),version=version,analysis='c'*64,labels={'F0':'Pilot'},
               moments={'F0':[[0,2]]},references={},expected=0,
               decisions=[dict(id='V1',name='Captain',action='reject',at=1)])
    def post(row):
        return client.post('/characters',json={**base,'snapshot':row,'version':version})
    sample = dict(id='F0', name='', action='omit', at=2, sample=[3.25, 4.5])
    assert post(dict(cut, decisions=[dict(sample, sample=[4, 3])])).status_code == 422
    assert post(dict(cut, decisions=[dict(sample, sample=None)])).status_code == 422
    cut['decisions'].append(sample)
    saved = post(cut).json()
    assert saved['cuts'][0]['decisions']==cut['decisions']
    assert not saved['links']
    assert post(cut).json()==saved
    assert post(dict(cut,labels={'F0':'Other'})).json()['conflicts']
    assert len(post(dict(cut,analysis='d'*64)).json()['cuts'])==2
    assert not client.post('/characters',json={**base,'version':str(uuid4())}).json()['cuts']
    assert post(dict(cut,portraits=['forbidden'])).status_code==422


def test_access_is_editor_and_owner_only(library):
    client, base, role, _ = library
    assert client.post('/characters',json={**base,'owner':str(uuid4())}).status_code==403
    role.side_effect=HTTPException(403)
    assert client.post('/characters',json=base).status_code==403
    del ws.app.dependency_overrides[ws.get_current_user]
    assert client.post('/characters',json=base).status_code in (401,403)


def test_source_rows_hide_names_and_skip_retimed_and_music_tracks():
    clip = {"in": 100, "out": 123, "clip": "sample", "file": "private.mov", "src_fps": 24, "src": 500}
    sound = {"in": 102, "out": 135, "source": "private.wav", "src_sec": 3, "src_len": 10, "track": "DX"}
    cut = SimpleNamespace(project_id=uuid4(), fps=24, picture=[clip, dict(clip, speed=2)],
                          uses=[sound, dict(sound, track="MX")], tracks=[
                              {"name": "DX", "kind": "sound"}, {"name": "MX", "kind": "sound", "music": True}])
    rows = lib.source_rows(cut)
    assert [r["kind"] for r in rows] == ["picture", "sound"]
    assert "private" not in str(rows)
    assert rows == lib.source_rows(cut)
    cut.project_id = uuid4()
    assert rows != lib.source_rows(cut)


@pytest.mark.parametrize("rate", ["24", "24000/1001", "25", "30000/1001", "60000/1001"])
def test_exact_preview_on_each_side_of_edit(rate, tmp_path):
    import shutil
    import subprocess
    from fractions import Fraction
    from packages.transcoder.input_policy import upload_input_args

    if not shutil.which("ffmpeg"):
        pytest.skip("requires ffmpeg")
    path = str(tmp_path / "edit.mp4")
    subprocess.run([
        "ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
        f"color=black:s=96x64:r={rate}:d=2,drawbox=color=white:t=fill:enable='eq(n,20)'",
        "-c:v", "libx264", path,
    ], check=True)
    with patch("packages.transcoder.input_policy.upload_input_args", return_value=upload_input_args(local=True)):
        for n in (19, 20, 21):
            jpeg = lib._still(path, (n + .45) / float(Fraction(rate)))
            pixels = subprocess.check_output([
                "ffmpeg", "-loglevel", "error", "-i", "pipe:0", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1",
            ], input=jpeg)
            assert (pixels[0] > 128) == (n == 20)


def test_cast_frame_requires_editor_and_keeps_source_private(library):
    from apps.api.models.asset import AssetType
    client, base, role, _ = library
    body = dict(asset=str(uuid4()), version=str(uuid4()), target=141+1.45/24)
    asset = SimpleNamespace(project_id=uuid4(), asset_type=AssetType.video)
    media = SimpleNamespace(s3_key_download="copy", duration_seconds=300)
    with patch("apps.api.routers.assets._ready_media_file", return_value=(asset, media)), patch(
        "apps.api.services.s3_service.generate_internal_presigned_get_url", return_value="private"
    ), patch.object(lib, "_still", return_value=b"jpeg") as still:
        role.side_effect = HTTPException(403)
        assert client.post("/cast-frame", json=body).status_code == 403
        still.assert_not_called()
        role.side_effect = None
        result = client.post("/cast-frame", json=body)
        assert result.json() == {"url": "data:image/jpeg;base64,anBlZw=="}
        still.assert_called_once_with("private", body["target"])
        assert role.call_args.args[-1] == ws.ProjectRole.editor
