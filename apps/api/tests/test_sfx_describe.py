"""The sound describer (fork): numbered sounds, the cheap model."""
from types import SimpleNamespace

from apps.api.services import ai
from apps.api.tasks import sfx_tasks


def test_answers_come_back_by_number(monkeypatch):
    seen = {}

    def fake(system, ctx, prompt, **kw):
        seen.update(kw, prompt=prompt)
        return {"sounds": [{"n": 2, "description": "Door creak"}, {"n": 9, "description": "nothing"}, {"n": "x"}]}

    monkeypatch.setattr(ai, "ask_json", fake)
    files = [SimpleNamespace(id=f"id{i}", name=f"S{i}", ext="wav", library="L", folder="F") for i in range(3)]
    out = sfx_tasks.describe_batch(files)
    assert out == {"id1": {"n": 2, "description": "Door creak"}}
    assert "1\tS0.wav\tL/F" in seen["prompt"] and "id0" not in seen["prompt"]
    assert seen["model"] == "claude-haiku-5-5"
