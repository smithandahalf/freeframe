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
