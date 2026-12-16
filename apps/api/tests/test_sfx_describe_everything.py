"""Describing the whole library (fork): a maker's description is kept and
Claude's keywords join the maker's; sounds without one get Claude's words."""
from types import SimpleNamespace

from apps.api.tasks.sfx_tasks import _apply, _line, _merge_keywords


def _f(**kw):
    base = dict(name="DOOR_Wood_Creak_01", ext="wav", library="Lib", folder="Doors",
                description="", keywords="", category="", subcategory="", tagged_by="")
    base.update(kw)
    return SimpleNamespace(**base)


def test_merge_keywords_keeps_order_and_drops_repeats():
    assert _merge_keywords("door, Creak", "creak, wood, hinge") == "door, Creak, wood, hinge"


def test_makers_description_is_kept_and_keywords_join():
    f = _f(description="Old oak door creaks open", keywords="door, oak")
    _apply(f, {"description": "Door opens", "keywords": "creak, hinge, door", "category": "doors"}, picked=False)
    assert f.description == "Old oak door creaks open"
    assert f.keywords == "door, oak, creak, hinge"
    assert f.category == "DOORS"
    assert f.tagged_by == "claude"


def test_no_description_gets_claudes():
    f = _f()
    _apply(f, {"description": "Wooden door creaks", "keywords": "door, creak", "category": "DOORS"}, picked=False)
    assert f.description == "Wooden door creaks"
    assert f.keywords == "door, creak"


def test_picked_sounds_are_rewritten():
    f = _f(description="Old text", keywords="old", category="MISC")
    _apply(f, {"description": "New text", "keywords": "new", "category": "DOORS"}, picked=True)
    assert (f.description, f.keywords, f.category) == ("New text", "new", "DOORS")


def test_the_makers_description_goes_to_claude():
    assert _line(1, _f(description="Old  oak\ndoor")).endswith("\tOld oak door")
    assert _line(1, _f()).count("\t") == 2
    # Claude's own words aren't sent back as the maker's.
    assert _line(1, _f(description="Mine", tagged_by="claude")).count("\t") == 2
