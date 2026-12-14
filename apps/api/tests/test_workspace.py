"""Each user's own workspace (fork)."""
import uuid
from unittest.mock import patch

from apps.api.models.project import Project, ProjectMember, ProjectRole
from apps.api.models.screenplay import Screenplay
import apps.api.routers.screenplays as sp


def test_the_workspace_is_made_once_and_is_yours(client, mock_db, auth_headers):
    mock_db.first.return_value = None
    r = client.get("/projects/workspace/mine", headers=auth_headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["is_workspace"] is True and body["role"] == "owner" and body["name"] == "My workspace"
    added = [c.args[0] for c in mock_db.add.call_args_list]
    ws = next(a for a in added if isinstance(a, Project))
    assert ws.workspace_of is not None
    member = next(a for a in added if isinstance(a, ProjectMember))
    assert member.role == ProjectRole.owner and member.project_id == ws.id


def test_an_existing_workspace_is_reused(client, mock_db, auth_headers):
    from datetime import datetime, timezone
    from apps.api.models.project import ProjectType

    me = uuid.uuid4()
    ws = Project(id=uuid.uuid4(), name="My workspace", description=None, project_type=ProjectType.personal,
                 created_by=me, workspace_of=me, is_public=False, created_at=datetime.now(timezone.utc))
    mock_db.first.return_value = ws
    r = client.get("/projects/workspace/mine", headers=auth_headers)
    assert r.status_code == 200 and r.json()["id"] == str(ws.id)
    assert not any(isinstance(c.args[0], Project) for c in mock_db.add.call_args_list)


def test_a_screenplay_copies_into_another_project(client, mock_db, auth_headers):
    src = Screenplay(id=uuid.uuid4(), project_id=uuid.uuid4(), title="Pilot",
                     doc={"elements": [{"id": "a1", "type": "scene", "text": "INT. DINER - NIGHT"}]}, rev=7)
    target = uuid.uuid4()
    mock_db.first.return_value = src
    with patch.object(sp, "require_project_role") as role:
        r = client.post(f"/screenplays/{src.id}/copy", headers=auth_headers, json={"project_id": str(target)})
    assert r.status_code == 201, r.text
    copy = next(c.args[0] for c in mock_db.add.call_args_list if isinstance(c.args[0], Screenplay))
    assert copy.project_id == target and copy.title == "Pilot" and copy.rev == 1 and copy is not src
    assert any(c.args[1] == target and c.args[3] == ProjectRole.editor for c in role.call_args_list)


def test_asking_without_making_one(client, mock_db, auth_headers):
    mock_db.first.return_value = None
    r = client.get("/projects/workspace/mine?create=false", headers=auth_headers)
    assert r.status_code == 200 and r.json() is None
    assert not mock_db.add.called
